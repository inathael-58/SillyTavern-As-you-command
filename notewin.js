// notewin.js — หน้าต่างสมุดจดแบบลอย: จดไปพร้อมกับอ่านแชท ไม่มีพื้นหลังบังจอ
// แชทหนึ่งมีสมุดได้หลายเล่ม แต่ละเล่มเปิดเป็นหน้าต่างของตัวเองได้ เปิดพร้อมกันหลายหน้าต่างก็ได้
// ลากที่หัวเพื่อย้าย · ลากมุมขวาล่างเพื่อปรับขนาด · ย่อเหลือแค่หัว · ปุ่มรูปหนังสือเปิดเล่มอื่น
// เมนูรูปหนังสือบอกบรรทัดแรกของแต่ละเล่ม (ไม่ต้องเปิดดูทีละเล่ม) และเปลี่ยนชื่อเล่มนี้ได้ที่หัวหน้าต่าง
//
// ตำแหน่งเป็น px จาก visualViewport (ไม่ใช้ % / bottom:0 / transform: <html> ของ ST มี transform ได้
// ซึ่งทำให้ position:fixed อ้างอิง <html> แทนจอ ดู skill sillytavern-extension-overlays ข้อ 1)
// เก็บขนาด/ตำแหน่งของแต่ละเล่มเป็นสัดส่วนของจอที่เห็น จึงย้ายระหว่างจอแนวตั้ง/แนวนอนได้ไม่หลุดจอ
//
// ข้อมูลในเครื่อง (settings.noteWins): { [id เล่ม]: { open, x, y, w, h, min, t } }
// สมุดเล่มแรกของทุกแชทมี id "main" จึงเปิดค้างข้ามแชทได้เหมือนเดิม เล่มอื่นจำแยกตามเล่ม

import { groupBooksByFolder } from './lib.js';

let host = null;
let wrap = null;              // <div id="ayc-notes"> ที่ครอบทุกหน้าต่าง
const wins = new Map();       // id เล่ม -> element
let zTop = 0;                 // ลำดับหน้าต่างที่แตะล่าสุด (มาก = อยู่บน)

const clamp = (v, a, b) => Math.min(Math.max(v, a), Math.max(a, b));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => `<i class="fa-solid ${name}" aria-hidden="true"></i>`;

function area() {
    const vv = window.visualViewport;
    return vv ? { x: vv.offsetLeft, y: vv.offsetTop, w: vv.width, h: vv.height } : { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
}

const M = 8; // ระยะห่างจากขอบจอ
const MIN_W = 240, MIN_H = 150;
const Z_BASE = 10040, Z_SPAN = 9; // ใต้แผงหลัก (10050): เปิดแผงทับได้เสมอ
const KEEP = 100; // จำตำแหน่งของเล่มที่ปิดอยู่ไว้ได้กี่เล่ม

/** ข้อมูลหน้าต่างทั้งหมดในเครื่องนี้ (ย้ายจากรุ่นที่มีหน้าต่างเดียวให้ครั้งแรก) */
function store() {
    const s = host.settings();
    if (!s.noteWins || typeof s.noteWins !== 'object') {
        s.noteWins = {};
        const old = s.noteWin && typeof s.noteWin === 'object' ? s.noteWin : {};
        s.noteWins.main = { ...old, open: !!s.noteWinOpen };
    }
    return s.noteWins;
}

function geo(id) {
    const all = store();
    if (!all[id] || typeof all[id] !== 'object') all[id] = {};
    return all[id];
}

/** ทิ้งตำแหน่งของเล่มที่ปิดนานแล้ว ไม่ให้ settings โตไปเรื่อย ๆ */
function prune() {
    const all = store();
    const closed = Object.entries(all).filter(([id, g]) => !g?.open && id !== 'main');
    if (closed.length <= KEEP) return;
    closed.sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
    for (const [id] of closed.slice(0, closed.length - KEEP)) delete all[id];
}

/** ขนาด/ตำแหน่งเริ่มต้น: มือถือ = เต็มความกว้าง ครึ่งบนของจอ · จอกว้าง = กล่องเล็กมุมขวาบน · เล่มถัดไปเยื้องลงมา */
function defaults(a, n) {
    // มือถือเยื้องลงทีละความสูงหัวหน้าต่าง หัวของทุกบานจึงยังโผล่ให้แตะเรียกขึ้นมาข้างบนได้
    if (a.w < 640) return { w: a.w - 2 * M, h: Math.round(a.h * 0.42), left: M, top: M + 46 * (n % 5) };
    const w = 360, h = 320, step = 28 * (n % 6);
    return { w, h, left: a.w - w - 24 - step, top: 72 + step };
}

function place(el) {
    if (!el || el.hidden || el.classList.contains('ayc-nw-moving')) return;
    const a = area();
    const g = geo(el.dataset.book), d = defaults(a, Number(el.dataset.slot) || 0);
    const maxW = a.w - 2 * M, maxH = a.h - 2 * M;
    const w = Math.round(clamp(g.w != null ? g.w * a.w : d.w, Math.min(MIN_W, maxW), maxW));
    const fullH = Math.round(clamp(g.h != null ? g.h * a.h : d.h, Math.min(MIN_H, maxH), maxH));
    const h = g.min ? el.querySelector('.ayc-nw-head').offsetHeight + 2 : fullH;
    const left = clamp(g.x != null ? g.x * (a.w - w) : d.left, M, a.w - w - M);
    const top = clamp(g.y != null ? g.y * (a.h - h) : d.top, M, a.h - h - M);
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    el.style.left = `${Math.round(a.x + left)}px`;
    el.style.top = `${Math.round(a.y + top)}px`;
}

export function placeNoteWin() { for (const el of wins.values()) place(el); }

let placeTimer = 0;
function placeSoon() {
    requestAnimationFrame(placeNoteWin);
    clearTimeout(placeTimer);
    placeTimer = setTimeout(placeNoteWin, 350); // iOS บอกขนาดหลังคีย์บอร์ดเลื่อนเสร็จช้า
}

/** จำตำแหน่ง/ขนาดปัจจุบันเป็นสัดส่วนของจอที่เห็น */
function remember(el, { size = false } = {}) {
    const a = area(), r = el.getBoundingClientRect(), g = geo(el.dataset.book);
    if (size) {
        g.w = clamp(r.width / a.w, 0.1, 1);
        g.h = clamp(r.height / a.h, 0.1, 1);
    }
    g.x = clamp((r.left - a.x) / Math.max(1, a.w - r.width), 0, 1);
    g.y = clamp((r.top - a.y) / Math.max(1, a.h - r.height), 0, 1);
    host.save();
}

/** หน้าต่างที่แตะล่าสุดอยู่บนสุด (เรียง z-index ใหม่ ไม่ย้าย element ใน DOM เพื่อไม่ให้ช่องพิมพ์หลุดโฟกัส) */
function raise(el) {
    if (!el || Number(el.dataset.z) === zTop) return;
    el.dataset.z = String(++zTop);
    const order = [...wins.values()].sort((a, b) => Number(a.dataset.z || 0) - Number(b.dataset.z || 0));
    // บนสุด = Z_BASE + Z_SPAN - 1 · ถ้าเปิดเกิน Z_SPAN หน้าต่าง อันล่าง ๆ ใช้ชั้นเดียวกัน
    order.forEach((w, i) => { w.style.zIndex = String(Z_BASE + Math.max(0, Z_SPAN - (order.length - i))); });
}

// ───────────────────────── เปิด/ปิด ─────────────────────────

/** id ของเล่มในแชทนี้ที่หน้าต่างเปิดอยู่ */
function openIds() {
    const all = store();
    return host.books().map(b => b.id).filter(id => all[id]?.open);
}

export function isNoteWinOpen(id = null) {
    if (!host) return false;
    return id ? openIds().includes(id) : openIds().length > 0;
}

export function openNoteWin(id = null, { focus = true } = {}) {
    const books = host.books();
    const want = id ?? books[0]?.id;
    if (!want) return;
    const g = geo(want);
    if (!g.open) {
        g.open = true;
        g.t = Date.now();
        // เล่มที่ยังไม่เคยจำตำแหน่ง: เยื้องจากหน้าต่างที่เปิดอยู่ จะได้ไม่ซ้อนทับกันพอดี
        if (g.x == null) g.slot = openIds().length - 1;
    }
    g.min = false;
    host.save();
    renderNoteWin();
    const el = wins.get(want);
    raise(el);
    if (focus) el?.querySelector('textarea')?.focus({ preventScroll: true });
}

export function closeNoteWin(id = null) {
    const ids = id ? [id] : openIds();
    for (const x of ids) { const g = geo(x); g.open = false; g.t = Date.now(); }
    if (!id && ids.length) host.settings().noteWinsLast = ids; // เปิดกลับมาเป็นชุดเดิม
    prune();
    host.save();
    renderNoteWin();
}

export function toggleNoteWin(id = null) {
    if (id) return isNoteWinOpen(id) ? closeNoteWin(id) : openNoteWin(id);
    if (isNoteWinOpen()) return closeNoteWin();
    // เปิดชุดที่ปิดไปล่าสุด (เฉพาะเล่มที่มีในแชทนี้) ถ้าไม่มีก็เล่มแรก
    const have = new Set(host.books().map(b => b.id));
    const last = (host.settings().noteWinsLast || []).filter(x => have.has(x));
    if (!last.length) return openNoteWin();
    for (const x of last.slice(0, -1)) openNoteWin(x, { focus: false });
    openNoteWin(last.at(-1));
}

/** เล่มถูกลบ: ลืมหน้าต่างของมันด้วย */
export function forgetNoteWin(id) {
    delete store()[id];
    host.save();
    renderNoteWin();
}

// ───────────────────────── สร้างหน้าต่าง ─────────────────────────

function ensureWrap() {
    if (wrap?.isConnected) return wrap;
    wrap = document.getElementById('ayc-notes') || document.createElement('div');
    wrap.id = 'ayc-notes';
    if (!wrap.isConnected) document.body.append(wrap);
    return wrap;
}

function build(id) {
    const el = document.createElement('div');
    el.className = 'ayc-notewin';
    el.dataset.book = id;
    el.dataset.slot = String(geo(id).slot ?? 0);
    el.setAttribute('role', 'dialog');
    el.innerHTML = `
<div class="ayc-nw-head">
  <span class="ayc-nw-title">${icon('fa-feather-pointed')}<span class="ayc-nw-titletext"><b data-ref="title"></b><input class="ayc-input ayc-nw-rename" data-ref="rename" maxlength="40" enterkeyhint="done" aria-label="ชื่อเล่ม" hidden><small data-ref="who"></small></span></span>
  <label class="ayc-switch" title="ส่งให้โมเดล"><input type="checkbox" data-act="on"><span class="ayc-knob"></span><span class="ayc-sr">ส่งให้โมเดล</span></label>
  <button class="ayc-icon" data-act="books" title="สมุดเล่มอื่น" aria-label="สมุดเล่มอื่น" aria-haspopup="menu">${icon('fa-book')}</button>
  <button class="ayc-icon" data-act="min" title="ย่อ" aria-label="ย่อ">${icon('fa-window-minimize')}</button>
  <button class="ayc-icon" data-act="close" title="ปิด" aria-label="ปิด">${icon('fa-xmark')}</button>
</div>
<div class="ayc-nw-body" data-ref="body"></div>
<div class="ayc-nw-menu" data-ref="menu" role="menu" hidden></div>
<div class="ayc-nw-grip" title="ลากเพื่อปรับขนาด">${icon('fa-up-right-and-down-left-from-center')}</div>`;
    ensureWrap().append(el);
    wins.set(id, el);

    el.addEventListener('pointerdown', () => raise(el), true);
    el.addEventListener('focusin', () => raise(el));

    // ปุ่มบนหัวและในเมนู
    el.addEventListener('click', e => {
        const t = e.target instanceof Element ? e.target.closest('[data-act]') : null;
        if (!t) return;
        const act = t.dataset.act;
        const book = el.dataset.book;
        if (act === 'close') closeNoteWin(book);
        else if (act === 'min') { const g = geo(book); g.min = !g.min; host.save(); renderNoteWin(); }
        else if (act === 'books') toggleMenu(el);
        else if (act === 'pick') { closeMenu(el); toggleNoteWin(t.dataset.id); }
        else if (act === 'add') {
            closeMenu(el);
            const cur = host.books().find(x => x.id === book);
            const curFolder = host.folderOf?.(cur)?.id || '';
            const nid = host.addBook(curFolder);
            if (nid) { openNoteWin(nid, { focus: false }); startRename(wins.get(nid)); } // ตั้งชื่อก่อน Enter = ใช้ชื่อเดิม
        }
        else if (act === 'rename') { closeMenu(el); startRename(el); }
        else if (act === 'adopt') host.adopt();
        else if (act === 'fresh') host.fresh();
        else if (act === 'panel') host.openPanel();
    });
    el.addEventListener('change', e => {
        if (e.target instanceof HTMLInputElement && e.target.dataset.act === 'on') host.setOn(el.dataset.book, e.target.checked);
    });
    const ren = el.querySelector('[data-ref="rename"]');
    ren.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); endRename(el, true); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endRename(el, false); }
    });
    ren.addEventListener('blur', () => endRename(el, true));
    el.addEventListener('input', e => {
        const ta = e.target;
        if (!(ta instanceof HTMLTextAreaElement)) return;
        if (host.setText(el.dataset.book, ta.value, ta.dataset.chat)) updateMeta(el);
    });
    // แตะสองครั้งที่หัว = ย่อ/กางออก
    el.querySelector('.ayc-nw-head').addEventListener('dblclick', e => {
        if (e.target instanceof Element && e.target.closest('button, label, input')) return;
        const g = geo(el.dataset.book); g.min = !g.min; host.save(); renderNoteWin();
    });

    dragger(el, el.querySelector('.ayc-nw-head'), false);
    dragger(el, el.querySelector('.ayc-nw-grip'), true);
    return el;
}

// ───────────────────────── เมนูเลือกเล่ม ─────────────────────────

function closeMenu(el) {
    const m = el?.querySelector('[data-ref="menu"]');
    if (m) m.hidden = true;
}

function toggleMenu(el) {
    const m = el.querySelector('[data-ref="menu"]');
    if (!m.hidden) { m.hidden = true; return; }
    for (const w of wins.values()) if (w !== el) closeMenu(w);
    const g = geo(el.dataset.book);
    if (g.min) { g.min = false; host.save(); renderNoteWin(); } // ย่ออยู่: กางก่อน เมนูจะได้มีที่
    const info = host.info();
    const open = new Set(openIds());
    const folders = host.folders?.() || [];
    const grouped = groupBooksByFolder(host.books(), folders, {
        titleOf: host.titleOf,
        isLive: b => host.isLive(b.id),
        includeEmpty: false,
    });
    const rowHtml = (b) => {
        const on = open.has(b.id);
        const live = host.isLive(b.id);
        const peek = host.preview(b.id);
        return `<button class="ayc-nw-pick ${on ? 'ayc-on' : ''}" role="menuitemcheckbox" aria-checked="${on}" data-act="pick" data-id="${esc(b.id)}">
  ${icon(on ? 'fa-square-check' : 'fa-square')}<span class="ayc-grow ayc-nw-pickname"><span>${esc(host.titleOf(b))}</span><small class="${peek ? '' : 'ayc-nw-peek-empty'}">${esc(peek || 'ว่าง')}</small></span>${live ? `<small class="ayc-nw-sent">${icon('fa-paper-plane')} ส่งอยู่</small>` : ''}</button>`;
    };
    const rows = folders.length
        ? grouped.groups.map(grp => `<div class="ayc-nw-folderhead">${icon(grp.isUncategorized ? 'fa-inbox' : 'fa-folder')}<span>${esc(grp.name)}</span><small>${grp.books.length}</small></div>${grp.books.map(rowHtml).join('')}`).join('')
        : host.books().map(rowHtml).join('');
    const edit = info.hasChat && !info.lock;
    m.innerHTML = `<div class="ayc-nw-menuhead">เปิดหน้าต่างของเล่มไหน <small>เปิดพร้อมกันได้หลายเล่ม</small></div>${rows}
${edit ? `<div class="ayc-nw-menusep" role="separator"></div>
<button class="ayc-nw-pick" role="menuitem" data-act="rename">${icon('fa-pen')}<span class="ayc-grow">เปลี่ยนชื่อเล่มนี้</span></button>
<button class="ayc-nw-pick" role="menuitem" data-act="add">${icon('fa-plus')}<span class="ayc-grow">สมุดเล่มใหม่</span></button>` : ''}`;
    m.hidden = false;
}

// ───────────────────────── เปลี่ยนชื่อที่หัวหน้าต่าง ─────────────────────────

/** ชื่อบนหัวกลายเป็นช่องพิมพ์ · Enter/แตะที่อื่น = บันทึก · Esc = ยกเลิก · เว้นว่าง = ใช้ชื่อตามลำดับ */
function startRename(el) {
    if (!el) return;
    const info = host.info();
    if (!info.hasChat || info.lock) return;
    const b = host.books().find(x => x.id === el.dataset.book);
    if (!b) return;
    const g = geo(b.id);
    if (g.min) { g.min = false; host.save(); renderNoteWin(); }
    const inp = el.querySelector('[data-ref="rename"]');
    inp.value = String(b.title ?? '');
    inp.placeholder = String(b.title ?? '').trim() ? 'ชื่อเล่ม' : host.titleOf(b);
    inp.dataset.chat = info.chatId;
    el.classList.add('ayc-nw-renaming');
    inp.hidden = false;
    raise(el);
    inp.focus({ preventScroll: true });
    inp.select();
}

function endRename(el, commit) {
    const inp = el.querySelector('[data-ref="rename"]');
    if (inp.hidden) return;
    inp.hidden = true;
    el.classList.remove('ayc-nw-renaming');
    if (commit) host.rename(el.dataset.book, inp.value.trim(), inp.dataset.chat);
    renderNoteWin();
}

document.addEventListener('pointerdown', e => {
    if (!(e.target instanceof Element)) return;
    for (const el of wins.values()) {
        const m = el.querySelector('[data-ref="menu"]');
        if (m.hidden) continue;
        if (e.target.closest('[data-ref="menu"], [data-act="books"]') && el.contains(e.target)) continue;
        m.hidden = true;
    }
}, true);

/** ลากหัว = ย้าย · ลากมุม = ปรับขนาด (pointer events ใช้ได้ทั้งเมาส์และนิ้ว) */
function dragger(el, handle, resize) {
    let start = null;
    handle.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        if (!resize && e.target instanceof Element && e.target.closest('button, label, input')) return;
        const r = el.getBoundingClientRect();
        start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, w: r.width, h: r.height, id: e.pointerId, moved: false };
        try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    handle.addEventListener('pointermove', e => {
        if (!start || e.pointerId !== start.id) return;
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (!start.moved && Math.hypot(dx, dy) < 5) return;
        if (!start.moved) { start.moved = true; el.classList.add('ayc-nw-moving'); closeMenu(el); }
        e.preventDefault();
        const a = area();
        if (resize) {
            el.style.width = `${clamp(start.w + dx, MIN_W, a.x + a.w - start.left - M)}px`;
            el.style.height = `${clamp(start.h + dy, MIN_H, a.y + a.h - start.top - M)}px`;
        } else {
            el.style.left = `${clamp(start.left + dx, a.x + M, a.x + a.w - start.w - M)}px`;
            el.style.top = `${clamp(start.top + dy, a.y + M, a.y + a.h - start.h - M)}px`;
        }
    });
    const end = e => {
        if (!start || e.pointerId !== start.id) return;
        const moved = start.moved;
        start = null;
        if (!moved) return;
        el.classList.remove('ayc-nw-moving');
        remember(el, { size: resize });
        place(el);
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
}

function updateMeta(el) {
    const m = el.querySelector('[data-ref="meta"]');
    if (m) m.textContent = host.metaText(el.dataset.book);
}

// ───────────────────────── วาด ─────────────────────────

/** วาดใหม่ทุกหน้าต่าง (เปลี่ยนแชท ล็อก/ปลดล็อก เปิด/ปิด) แต่ไม่ทับช่องที่กำลังพิมพ์ */
export function renderNoteWin() {
    if (!host) return;
    const books = host.books();
    const all = store();
    const want = books.filter(b => all[b.id]?.open);
    const keep = new Set(want.map(b => b.id));
    for (const [id, el] of wins) {
        if (!keep.has(id)) { el.remove(); wins.delete(id); }
    }
    const info = host.info(); // { chatId, who, hasChat, lock, enabled }
    const scheme = host.settings().scheme || 'theme';
    for (const b of want) {
        let el = wins.get(b.id);
        if (!el) { el = build(b.id); raise(el); }
        renderOne(el, b, info, scheme);
    }
}

function renderOne(el, b, info, scheme) {
    el.hidden = false;
    el.dataset.scheme = scheme;
    const g = geo(b.id);
    const title = host.titleOf(b);
    el.setAttribute('aria-label', `สมุดจด: ${title}`);
    el.classList.toggle('ayc-nw-min', !!g.min);
    const minBtn = el.querySelector('[data-act="min"]');
    minBtn.innerHTML = icon(g.min ? 'fa-window-maximize' : 'fa-window-minimize');
    minBtn.title = g.min ? 'กางออก' : 'ย่อ';
    minBtn.setAttribute('aria-label', minBtn.title);

    el.querySelector('[data-ref="title"]').textContent = title;
    const who = el.querySelector('[data-ref="who"]');
    const folder = host.folderOf?.(b) || null;
    who.textContent = info.hasChat ? (folder ? `${info.who} · ${folder.name}` : info.who) : 'ยังไม่ได้เปิดแชท';
    who.title = info.hasChat ? `ผูกกับแชท: ${info.chatId}${folder ? ` · โฟลเดอร์: ${folder.name}` : ''}` : '';
    const sw = el.querySelector('[data-act="on"]');
    sw.checked = b.on;
    sw.disabled = !info.hasChat || !!info.lock;
    el.classList.toggle('ayc-nw-live', host.isLive(b.id));

    const body = el.querySelector('[data-ref="body"]');
    const ta = body.querySelector('textarea');
    const typing = ta && document.activeElement === ta && ta.dataset.chat === info.chatId && !info.lock;
    if (typing) { updateMeta(el); place(el); return; }

    if (!info.hasChat) {
        body.innerHTML = `<div class="ayc-nw-empty">${icon('fa-comment-slash')}<span>สมุดจดผูกกับแชท เปิดแชทก่อนแล้วค่อยจด</span></div>`;
    } else {
        const lock = info.lock;
        body.innerHTML = `
${lock ? `<div class="ayc-nw-lock" role="alert">
  <div>${icon('fa-lock')} <b>สมุดจดนี้เป็นของแชทอื่น ยังไม่ถูกส่ง</b></div>
  <small>${lock.sameBot
        ? `ติดมากับแชทที่แตกกิ่ง คัดลอก หรือเปลี่ยนชื่อมาจาก “${esc(lock.chat)}”`
        : `เป็นของบอท “${esc(lock.name || '?')}” (แชท “${esc(lock.chat)}”) ไม่ใช่บอทนี้`}</small>
  <div class="ayc-nw-lockbtns">
    <button class="ayc-btn" data-act="adopt">${icon('fa-lock-open')} ใช้กับแชทนี้</button>
    <button class="ayc-btn" data-act="fresh">${icon('fa-file')} เริ่มสมุดใหม่</button>
  </div>
</div>` : ''}
<textarea class="ayc-input ayc-nw-text" data-chat="${esc(info.chatId)}" spellcheck="false" ${lock ? 'readonly' : ''}
  placeholder="จดอะไรก็ได้ที่อยากให้บอทจำตลอด&#10;เช่น - {{user}} แพ้ถั่ว">${esc(b.text)}</textarea>
<div class="ayc-nw-foot"><span data-ref="meta"></span><button class="ayc-link" data-act="panel" title="เปิดในแผง As you command">${icon('fa-up-right-from-square')} แผง</button></div>`;
        updateMeta(el);
    }
    place(el);
}

/** ใส่ข้อความใหม่ลงหน้าต่างของเล่มนี้ แม้ช่องกำลังโฟกัสอยู่ (เช่น /ayc-note ต่อท้ายบรรทัด) */
export function setNoteWinText(id, text) {
    const ta = wins.get(id)?.querySelector('textarea');
    if (ta) ta.value = text;
    const el = wins.get(id);
    if (el) updateMeta(el);
}

export function initNoteWin(h) {
    host = h;
    window.addEventListener('resize', placeSoon);
    window.visualViewport?.addEventListener('resize', placeSoon);
    window.visualViewport?.addEventListener('scroll', () => placeNoteWin());
    renderNoteWin();
}
