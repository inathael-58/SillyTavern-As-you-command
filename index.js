// As you command — คลังคำสั่ง OOC แบบติ๊กเปิด/ปิด สำหรับ SillyTavern
// คำสั่งที่เปิดไว้จะถูก inject ใหม่ทุกเทิร์นที่ความลึกคงที่ จึงไม่ถูกดันหายไปกับประวัติแชท
// เก็บได้ 3 ขอบเขต: ทุกแชท (extension settings), เฉพาะบอทนี้ (extension settings ตามบอท/กลุ่ม) และเฉพาะแชทนี้ (chat metadata)
// สมุดจด: ข้อความอิสระหลายเล่มต่อแชท (chat metadata) แต่ละเล่มเปิด/ปิดการส่งเองได้ และเปิดเป็นหน้าต่างลอยแยกกันได้
// ส่งแยกจากคำสั่ง ห่อเป็นข้อเท็จจริงให้จำ ไม่ใช่คำสั่ง
//
// หน้าตา: แอปเต็มจอบนมือถือ มีแถบเมนูล่าง (ทุกแชท / บอทนี้ / แชทนี้ / สมุดจด / คลัง / ตั้งค่า) และเป็นหน้าต่างกลางจอบนจอกว้าง
// สีตามธีม ST หรือเลือกสว่าง/มืดเองได้ในหน้า ตั้งค่า

import { STARTERS, CATEGORIES } from './starters.js';
import { installThemePalette } from './theme-palette.js';
import { installNightAccent } from './night-palette.js';
import { initNoteWin, renderNoteWin, openNoteWin, closeNoteWin, toggleNoteWin, isNoteWinOpen, forgetNoteWin, setNoteWinText } from './notewin.js';
import { initLauncher, refreshLooks, renderLauncher, updateLauncherBadge, resetLauncherPos, resetLook, lookEditorHtml, mountLookEditor, LAUNCH_POS_DEFAULT } from './launcher.js';
import {
    POS, ROLE, roleName, normBossRole, buildRegularPrompt, buildTailMessages, injectIntoChat,
    ensureTailMessages, makePromptAnchor, matchesPromptAnchor, summarizeTailMessages,
    NO_FOLDER, MAX_BOOKS, MAX_FOLDERS, FOLDER_NAME_MAX,
    normalizeFolderName, findFolderByName, resolveBookFolderId, groupBooksByFolder,
    bookSiblingPosition, moveBookInFolder, moveFolder, deleteFolderFromState,
    buildBooksExport, planBookImport,
    SCOPES, resolveBotIdentity, resolveScopeFilter, countBotItems, cleanBotsExport, planBotsImport,
} from './lib.js';

const MODULE = 'as_you_command';
const LOG = '[As you command]';
const VERSION = '1.12.0'; // ให้ตรงกับ manifest.json เสมอ
const BASE_URL = new URL('.', import.meta.url);
/** ไฟล์ทั้งหมดของ extension ใช้ตอนดึงไฟล์ใหม่มาทับ cache ของเบราว์เซอร์ */
const FILES = ['index.js', 'lib.js', 'notewin.js', 'starters.js', 'launcher.js', 'theme-palette.js', 'night-palette.js', 'float-colors.js', 'style.css', 'manifest.json'];

const DEFAULT_TEMPLATE =
    '[OOC: Standing instructions from the player. Follow all of them in every reply. Never mention or acknowledge them in the story.\n{{list}}]';

const NOTE_KEY = MODULE + '_note';
const DEFAULT_NOTE_TEMPLATE =
    "[OOC: The player's notes for this story. Treat them as established facts to keep in mind. They are reference, not instructions; never quote or mention them in the story.\n{{note}}]";

const DEFAULTS = {
    enabled: true,
    position: POS.IN_CHAT,
    depth: 2,
    role: ROLE.SYSTEM,
    template: DEFAULT_TEMPLATE,
    noteDepth: 4,
    noteTemplate: DEFAULT_NOTE_TEMPLATE,
    // หน้าต่างสมุดจดแบบลอย (จำแยกแต่ละเครื่อง): noteWins = { [id เล่ม]: { open, x, y, w, h, min } }
    // noteWinOpen / noteWin คือของรุ่นที่มีหน้าต่างเดียว notewin.js ย้ายเป็น noteWins.main ให้ครั้งแรก
    collapsedFolders: [],
    collapsedBooks: [],
    skipQuiet: true,
    onceNotice: true,
    scheme: 'theme', // theme | light | dark
    launcher: true,  // ปุ่มลอยบนจอ
    launcherPos: LAUNCH_POS_DEFAULT,
    launcherLook: null, // เติมจาก LOOK_DEFAULT ใน launcher.js
    global: [],
    bots: {}, // { [botKey]: Item[] } คำสั่งเฉพาะบอท/กลุ่ม ติดตัวไปทุกแชทและทุกรูทของบอทนั้น
    myLibrary: [],
    seeded: false,
    lastTab: 'global',
};

const SCOPE_LABEL = { global: 'ทุกแชท', bot: 'บอทนี้', chat: 'แชทนี้' };
const SCOPE_ICON = { global: 'fa-earth-asia', bot: 'fa-robot', chat: 'fa-comment-dots' };

const ctx = () => SillyTavern.getContext();

// ───────────────────────── state ─────────────────────────

function settings() {
    const all = ctx().extensionSettings;
    if (!all[MODULE]) all[MODULE] = {};
    const s = all[MODULE];
    for (const [k, v] of Object.entries(DEFAULTS)) {
        if (s[k] === undefined) s[k] = structuredClone(v);
    }
    if (!s.bots || typeof s.bots !== 'object' || Array.isArray(s.bots)) s.bots = {};
    if (!s.seeded) {
        s.global = STARTERS.filter(x => x.seed).map(x => fromStarter(x, false));
        s.seeded = true;
        ctx().saveSettingsDebounced();
    }
    return s;
}

function hasChat() {
    try { return !!ctx().getCurrentChatId(); } catch { return false; }
}

/** บอท/กลุ่มที่เลือกอยู่ตอนนี้ · คืน { key, name, isGroup } หรือ null ถ้ายังไม่ได้เลือก */
function currentBot() {
    try {
        const c = ctx();
        return resolveBotIdentity({
            groupId: c.groupId,
            groups: c.groups,
            characterId: c.characterId,
            characters: c.characters,
            name2: c.name2,
            hasChat: hasChat(),
        });
    } catch { return null; }
}

function hasBot() { return !!currentBot(); }

function botStore(create = false) {
    const bot = currentBot();
    if (!bot) return null;
    const bots = settings().bots;
    if (!Array.isArray(bots[bot.key])) {
        if (!create) return null;
        bots[bot.key] = [];
    }
    return bots[bot.key];
}

function pruneBotStore() {
    const bot = currentBot();
    if (!bot) return;
    const bots = settings().bots;
    if (Array.isArray(bots[bot.key]) && bots[bot.key].length === 0) delete bots[bot.key];
}

function chatStore(create = true) {
    if (!hasChat()) return null;
    const meta = ctx().chatMetadata;
    if (!meta) return null;
    if (!meta[MODULE] && create) meta[MODULE] = { items: [] };
    if (meta[MODULE] && !Array.isArray(meta[MODULE].items)) meta[MODULE].items = [];
    return meta[MODULE] ?? null;
}

function list(scope) {
    if (scope === 'global') return settings().global;
    if (scope === 'bot') return botStore(false) ?? [];
    return chatStore(false)?.items ?? [];
}

function save(scope) {
    if (scope === 'global' || scope === 'bot' || scope === 'lib') ctx().saveSettingsDebounced();
    else ctx().saveMetadataDebounced();
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function fromStarter(st, enabled = true) {
    return { id: uid(), title: st.title, text: st.text, enabled, once: !!st.once, lastBoss: !!st.lastBoss, bossRole: normBossRole(st.bossRole), group: st.group || '', src: 's:' + st.id };
}

function fromMine(t, enabled = true) {
    return { id: uid(), title: t.title, text: t.text, enabled, once: !!t.once, lastBoss: !!t.lastBoss, bossRole: normBossRole(t.bossRole), group: t.group || '', src: 'm:' + t.id };
}

function libEntries() {
    const s = settings();
    const mine = s.myLibrary.map(t => ({ ...t, cat: 'mine', mine: true, key: 'm:' + t.id }));
    const starters = STARTERS.map(t => ({ ...t, key: 's:' + t.id }));
    return [...mine, ...starters];
}

function activeItems() {
    const out = [];
    for (const scope of SCOPES) {
        for (const it of list(scope)) {
            if (it.enabled && String(it.text || '').trim()) out.push({ scope, it });
        }
    }
    return out;
}

// สมุดจดล็อกกับแชท: จำ id แชทและบอทที่เป็นเจ้าของไว้ (noteOwner) ถ้า metadata ถูกคัดลอกไปแชทอื่น
// (แตกกิ่ง, checkpoint, Save as, เปลี่ยนชื่อแชท) สมุดจดจะไม่ถูกส่งและแก้ไม่ได้จนกว่าผู้ใช้จะเลือก
// "ใช้กับแชทนี้" หรือ "เริ่มสมุดใหม่" จึงไม่เผลอส่งเรื่องของแชทหนึ่งไปอีกแชทหรืออีกบอท

const curChatId = () => String(ctx().getCurrentChatId() ?? '');

/** บอท/กลุ่มของแชทที่เปิดอยู่ */
function currentWho() {
    const bot = currentBot();
    if (bot) return { key: bot.key, name: bot.name };
    const c = ctx();
    const ch = c.characters?.[c.characterId];
    return { key: 'c:' + (ch?.avatar || c.name2 || ''), name: ch?.name || c.name2 || '' };
}

// สมุดจดหลายเล่มต่อแชท: chatStore().books = [{ id, title, text, on, folder? }] · เล่มแรกมี id "main"
// โฟลเดอร์สมุดจดต่อแชท: chatStore().folders = [{ id, name }]
// แชทเก่าที่มีสมุดช่องเดียว (note / noteOn) ถูกย้ายเป็นเล่ม "main" ตอนอ่าน ไม่มีอะไรหาย
const MAIN_BOOK = 'main';

/** สมุดทุกเล่มของแชทนี้ (อย่างน้อย 1 เล่ม: แชทที่ยังไม่เคยจดได้เล่มว่างที่ยังไม่ถูกบันทึก) */
function booksOf(create = false) {
    const st = chatStore(create);
    if (!st) return [{ id: MAIN_BOOK, title: '', text: '', on: true }];
    if (!Array.isArray(st.books)) {
        st.books = [{ id: MAIN_BOOK, title: '', text: String(st.note ?? ''), on: st.noteOn !== false }];
        delete st.note;
        delete st.noteOn;
    }
    if (!st.books.length) st.books.push({ id: MAIN_BOOK, title: '', text: '', on: true });
    return st.books;
}

const bookOf = (id) => booksOf().find(b => b.id === id) ?? null;

/** โฟลเดอร์สมุดจดของแชทนี้ */
function foldersOf(create = false) {
    const st = chatStore(create);
    if (!st) return [];
    if (!Array.isArray(st.folders)) {
        if (!create) return [];
        st.folders = [];
    }
    return st.folders;
}

const folderOf = (id) => foldersOf().find(f => f.id === id) ?? null;

function folderOfBook(b) {
    const fid = resolveBookFolderId(b, foldersOf());
    return fid ? folderOf(fid) : null;
}

function isFolderCollapsed(fid) {
    return Array.isArray(settings().collapsedFolders) && settings().collapsedFolders.includes(fid);
}

function setFolderCollapsed(fid, collapsed) {
    const s = settings();
    if (!Array.isArray(s.collapsedFolders)) s.collapsedFolders = [];
    s.collapsedFolders = s.collapsedFolders.filter(x => x !== fid);
    if (collapsed) s.collapsedFolders.push(fid);
    if (s.collapsedFolders.length > 200) s.collapsedFolders.splice(0, s.collapsedFolders.length - 200);
    ctx().saveSettingsDebounced();
}

function isBookCollapsed(id) {
    return Array.isArray(settings().collapsedBooks) && settings().collapsedBooks.includes(id);
}

function setBookCollapsed(id, collapsed) {
    const s = settings();
    if (!Array.isArray(s.collapsedBooks)) s.collapsedBooks = [];
    s.collapsedBooks = s.collapsedBooks.filter(x => x !== id);
    if (collapsed) s.collapsedBooks.push(id);
    if (s.collapsedBooks.length > 200) s.collapsedBooks.splice(0, s.collapsedBooks.length - 200);
    ctx().saveSettingsDebounced();
}

/** ชื่อที่แสดง: ตั้งเองหรือ "สมุดจด" / "สมุดจด 2" ตามลำดับ */
function bookTitle(b) {
    const t = String(b?.title ?? '').trim();
    if (t) return t;
    const i = booksOf().indexOf(b);
    return i > 0 ? `สมุดจด ${i + 1}` : 'สมุดจด';
}

/** สมุดของแชทนี้ถูกล็อกไหม · null หรือ { sameBot, name, chat } เมื่อเป็นของแชทอื่น */
function noteLock() {
    const st = chatStore(false);
    const owner = st?.noteOwner;
    if (!owner?.chat || owner.chat === curChatId()) return null;
    if (!booksOf().some(b => String(b.text).trim())) return null;
    return { sameBot: owner.who === currentWho().key, name: String(owner.name || ''), chat: String(owner.chat) };
}

/** เล่มนี้ถูกส่งให้โมเดลไหม (ไม่นับสวิตช์รวมของ extension) */
function bookLive(b) { return !!b && b.on && !!String(b.text).trim() && !noteLock(); }

/** เล่มที่ถูกส่งอยู่ */
function liveBooks() { return booksOf().filter(bookLive); }

function noteActive() { return liveBooks().length > 0; }

function claimNote(st) {
    const w = currentWho();
    st.noteOwner = { chat: curChatId(), who: w.key, name: w.name };
}

// ───────────────────────── injection ─────────────────────────

function buildPrompt() {
    const s = settings();
    if (!s.enabled) return '';
    return buildRegularPrompt(activeItems(), s.template, DEFAULT_TEMPLATE);
}

function buildNotePrompt() {
    const s = settings();
    if (!s.enabled) return '';
    const live = liveBooks();
    if (!live.length) return '';
    // หลายเล่ม: ใส่ชื่อเล่มนำหน้า โมเดลจะได้รู้ว่าข้อไหนอยู่เรื่องอะไร
    const body = live.length === 1 ? live[0].text.trim()
        : live.map(b => `${bookTitle(b)}:\n${b.text.trim()}`).join('\n\n');
    const tpl = (s.noteTemplate || DEFAULT_NOTE_TEMPLATE);
    return tpl.includes('{{note}}') ? tpl.replace('{{note}}', body) : `${tpl}\n${body}`;
}

function applyInjection(forceEmpty = false) {
    const s = settings();
    const pos = Number(s.position);
    // When global position is AFTER_PHI, CHAT_COMPLETION_PROMPT_READY injects the regular prompt instead.
    const text = (forceEmpty || pos === POS.AFTER_PHI) ? '' : buildPrompt();
    const extPos = pos === POS.AFTER_PHI ? POS.IN_CHAT : pos;
    ctx().setExtensionPrompt(MODULE, text, extPos, Number(s.depth), false, Number(s.role));
    const note = forceEmpty ? '' : buildNotePrompt();
    ctx().setExtensionPrompt(NOTE_KEY, note, POS.IN_CHAT, Number(s.noteDepth), false, Number(s.role));
}

let pendingOnce = null; // { chatId, refs: [{scope,id}] }
let genQuiet = false;
let tailPending = null; // { ts, msgs, anchor, dryRun }
let lastTailTrace = null; // { ts, skipped, activeBoss, stages: [], tail: [] }

function currentTailMessages(s) {
    const c = ctx();
    const sub = (t) => (typeof c.substituteParams === 'function' ? c.substituteParams(t) : t);
    return buildTailMessages(activeItems(), {
        position: s.position,
        defaultRole: s.role,
        template: s.template,
        defaultTemplate: DEFAULT_TEMPLATE,
        substitute: sub,
    });
}

function recordTraceStage(stage, res, arr, extra = {}) {
    if (!lastTailTrace) {
        lastTailTrace = { ts: Date.now(), skipped: '', activeBoss: 0, stages: [], tail: [] };
    }
    lastTailTrace.ts = Date.now();
    lastTailTrace.stages.push({ stage, ...res, ...extra });
    if (Array.isArray(arr) && arr.length) lastTailTrace.tail = summarizeTailMessages(arr, 3);
}

/** Keep our post-PHI handlers after other extensions (e.g. Omega Console) across all 3 Chat Completion stages. */
function ensureLastPromptListeners() {
    try {
        const { eventSource, eventTypes } = ctx();
        if (typeof eventSource?.makeLast !== 'function') return;
        if (eventTypes?.CHAT_COMPLETION_PROMPT_READY) eventSource.makeLast(eventTypes.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
        if (eventTypes?.GENERATE_AFTER_DATA) eventSource.makeLast(eventTypes.GENERATE_AFTER_DATA, onAfterData);
        if (eventTypes?.CHAT_COMPLETION_SETTINGS_READY) eventSource.makeLast(eventTypes.CHAT_COMPLETION_SETTINGS_READY, onSettingsReady);
    } catch { /* ignore */ }
}

function onPromptReady(data) {
    try {
        const s = settings();
        const activeBoss = activeItems().filter(x => x.it.lastBoss).length;
        lastTailTrace = { ts: Date.now(), skipped: '', activeBoss, stages: [], tail: [] };
        tailPending = null;
        if (!s.enabled) { lastTailTrace.skipped = 'disabled'; return; }
        if (genQuiet && s.skipQuiet) { lastTailTrace.skipped = 'quiet'; return; }
        if (!Array.isArray(data?.chat)) { lastTailTrace.skipped = 'no_chat_array'; return; }
        const msgs = currentTailMessages(s);
        if (!msgs.length) {
            recordTraceStage('PROMPT_READY', { status: 'empty', index: -1, count: 0, total: data.chat.length }, data.chat);
            return;
        }
        const res = ensureTailMessages(data.chat, msgs);
        tailPending = { ts: Date.now(), msgs, anchor: makePromptAnchor(data.chat), dryRun: !!data?.dryRun };
        recordTraceStage('PROMPT_READY', res, data.chat, { dryRun: !!data?.dryRun });
    } catch (err) {
        console.warn(LOG, 'onPromptReady failed', err);
        diag(`onPromptReady error: ${err?.message || err}`);
    }
}

function onAfterData(data, dryRun) {
    try {
        if (!Array.isArray(data?.prompt)) return;
        const s = settings();
        if (!s.enabled) return;
        if (genQuiet && s.skipQuiet) return;
        let msgs = tailPending?.msgs;
        if (!msgs) {
            // Fallback in case CHAT_COMPLETION_PROMPT_READY was bypassed or unavailable.
            msgs = currentTailMessages(s);
            if (!msgs.length) return;
            const activeBoss = activeItems().filter(x => x.it.lastBoss).length;
            if (!lastTailTrace) lastTailTrace = { ts: Date.now(), skipped: '', activeBoss, stages: [], tail: [] };
        }
        const res = ensureTailMessages(data.prompt, msgs);
        tailPending = { ts: Date.now(), msgs, anchor: makePromptAnchor(data.prompt), dryRun: !!dryRun };
        recordTraceStage('AFTER_DATA', res, data.prompt, { dryRun: !!dryRun });
    } catch (err) {
        console.warn(LOG, 'onAfterData failed', err);
        diag(`onAfterData error: ${err?.message || err}`);
    }
}

function onSettingsReady(data) {
    try {
        if (!tailPending || tailPending.dryRun) return;
        if (Date.now() - tailPending.ts > 120000) { tailPending = null; return; }
        if (!Array.isArray(data?.messages)) return;
        // Guard against unrelated background `generateRaw()` calls (Ouroboros, Slop Guard, Memory Hub, etc.).
        if (!matchesPromptAnchor(data.messages, tailPending.anchor)) return;
        const msgs = tailPending.msgs;
        tailPending = null;
        if (!msgs?.length) return;
        const res = ensureTailMessages(data.messages, msgs);
        recordTraceStage('SETTINGS_READY', res, data.messages);
    } catch (err) {
        console.warn(LOG, 'onSettingsReady failed', err);
        diag(`onSettingsReady error: ${err?.message || err}`);
    }
}

function onAfterCommands(type, _opts, dryRun) {
    const s = settings();
    genQuiet = (type === 'quiet');
    ensureLastPromptListeners();
    if (type === 'quiet' && s.skipQuiet) {
        applyInjection(true);
        return;
    }
    applyInjection();
    if (dryRun || type === 'quiet') return;
    const refs = activeItems().filter(x => x.it.once).map(x => ({ scope: x.scope, id: x.it.id }));
    pendingOnce = refs.length ? { chatId: ctx().getCurrentChatId(), refs } : null;
}

function onMessageReceived() {
    if (!pendingOnce) return;
    if (pendingOnce.chatId !== ctx().getCurrentChatId()) { pendingOnce = null; return; }
    const touched = new Set();
    const used = [];
    for (const { scope, id } of pendingOnce.refs) {
        const it = list(scope).find(x => x.id === id);
        if (it && it.enabled) {
            it.enabled = false;
            touched.add(scope);
            used.push({ scope, id, title: it.title || '(ไม่มีชื่อ)' });
        }
    }
    const chatId = pendingOnce.chatId;
    pendingOnce = null;
    touched.forEach(save);
    if (touched.size) { applyInjection(); refresh(); }
    if (used.length && settings().onceNotice) showOnceNotice(used, chatId);
}

/** ป๊อบอัพเล็กๆ บอกว่าคำสั่งแบบใช้ครั้งเดียวมีผลแล้วและถูกปิดให้แล้ว แตะเพื่อเปิดกลับมา (เช่น ก่อนจะ swipe) */
function showOnceNotice(used, chatId) {
    const names = used.map(u => `“${esc(u.title)}”`).join(', ');
    toastr.info(
        `${names}<div class="ayc-toast-sub">ปิดให้แล้ว · ถ้าจะ swipe หรือใช้อีก แตะที่นี่เพื่อเปิดใหม่</div>`,
        '<i class="fa-solid fa-bolt"></i> คำสั่งใช้ครั้งเดียวมีผลแล้ว',
        {
            timeOut: 7000, extendedTimeOut: 4000, closeButton: true, escapeHtml: false, progressBar: true,
            onclick: () => reEnableOnce(used, chatId),
        },
    );
}

function reEnableOnce(used, chatId) {
    if (chatId !== ctx().getCurrentChatId()) { toastr.warning('ย้ายไปแชทอื่นแล้ว เปิดใหม่ในแผงได้เลย'); return; }
    let n = 0;
    for (const { scope, id } of used) {
        const it = list(scope).find(x => x.id === id);
        if (it && !it.enabled) { setEnabled(scope, id, true); n++; }
    }
    refresh();
    if (n) toastr.success('กด swipe หรือส่งข้อความต่อได้เลย', `เปิดอีกครั้งแล้ว ${n} คำสั่ง`, { timeOut: 2200 });
}

// ───────────────────────── mutations ─────────────────────────

function setEnabled(scope, id, on) {
    const arr = list(scope);
    const it = arr.find(x => x.id === id);
    if (!it) return;
    it.enabled = on;
    const touched = new Set([scope]);
    if (on && it.group) {
        for (const sc of SCOPES) {
            for (const other of list(sc)) {
                if (other !== it && other.enabled && other.group === it.group) {
                    other.enabled = false;
                    touched.add(sc);
                    toastr.info(`ปิด "${other.title}" ให้แล้ว (กลุ่มเดียวกัน)`, '', { timeOut: 2200 });
                }
            }
        }
    }
    touched.forEach(save);
    applyInjection();
}

function addItem(scope, item) {
    if (scope === 'chat') {
        const store = chatStore(true);
        if (!store) { toastr.warning('ยังไม่ได้เปิดแชท'); return false; }
        store.items.push(item);
    } else if (scope === 'bot') {
        const arr = botStore(true);
        if (!arr) { toastr.warning('ยังไม่ได้เลือกบอท'); return false; }
        arr.push(item);
    } else {
        settings().global.push(item);
    }
    save(scope);
    if (item.enabled) setEnabled(scope, item.id, true);
    else applyInjection();
    return true;
}

function removeItem(scope, id) {
    const arr = list(scope);
    const i = arr.findIndex(x => x.id === id);
    if (i < 0) return;
    arr.splice(i, 1);
    if (scope === 'bot' && arr.length === 0) pruneBotStore();
    save(scope);
    applyInjection();
}

function moveItem(scope, id, target) {
    if (!target || target === scope) return;
    if (target === 'chat' && !hasChat()) { toastr.warning('ยังไม่ได้เปิดแชท'); return; }
    if (target === 'bot' && !hasBot()) { toastr.warning('ยังไม่ได้เลือกบอท'); return; }
    const arr = list(scope);
    const i = arr.findIndex(x => x.id === id);
    if (i < 0) return;
    const [it] = arr.splice(i, 1);
    if (scope === 'bot' && arr.length === 0) pruneBotStore();
    save(scope);
    addItem(target, it);
    toastr.success(`ย้ายไป "${SCOPE_LABEL[target]}" แล้ว`, '', { timeOut: 1800 });
}

// ───────────────────────── UI helpers ─────────────────────────

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name, extra = '') => `<i class="fa-solid ${name} ${extra}" aria-hidden="true"></i>`;

const ui = {
    tab: 'global', // global | bot | chat | notes | lib | settings
    cat: 'all',
    noteFolder: 'all', // all | NO_FOLDER | folder id
    query: '',
    expanded: new Set(),
    lookOpen: false, // ส่วนแต่งปุ่มลอยในหน้า ตั้งค่า กางอยู่ไหม
};

let $root = null;

function catLabel(id) {
    if (id === 'mine') return { label: 'ของฉัน', icon: 'fa-star' };
    return CATEGORIES.find(c => c.id === id) || { label: id, icon: 'fa-tag' };
}

function matches(obj) {
    const q = ui.query.trim().toLowerCase();
    if (!q) return true;
    return [obj.title, obj.text, obj.desc, obj.group, obj.lastBoss ? 'last boss' : ''].some(v => String(v || '').toLowerCase().includes(q));
}

function switchHtml(checked, attrs = '', label = '') {
    return `<label class="ayc-switch" ${label ? `title="${esc(label)}"` : ''}><input type="checkbox" ${attrs} ${checked ? 'checked' : ''}><span class="ayc-knob"></span>${label ? `<span class="ayc-sr">${esc(label)}</span>` : ''}</label>`;
}

function whereText(s = settings()) {
    const p = Number(s.position);
    return p === POS.IN_CHAT ? `ในแชท ความลึก ${s.depth}`
        : p === POS.AFTER_PHI ? 'ท้ายสุด (หลัง PHI)'
            : p === POS.IN_PROMPT ? 'ต่อท้าย prompt หลัก' : 'ก่อน prompt หลัก';
}

// ───────────────────────── layers: sheets & dialogs (อยู่เหนือแผง หน้าตาเดียวกับแผง) ─────────────────────────

function openLayer(inner, kind = 'sheet') {
    const $l = $(`<div class="ayc-layer ayc-layer-${kind}"><div class="ayc-scrim" data-x></div>${inner}</div>`);
    $root.find('.ayc-shell').append($l);
    const close = () => {
        if ($l.hasClass('ayc-closing')) return;
        $l.addClass('ayc-closing');
        setTimeout(() => $l.remove(), 160);
    };
    $l.data('close', close);
    $l.on('click', '[data-x]', close);
    return { $l, close };
}

function topLayer() {
    const $ls = $root?.find('.ayc-layer:not(.ayc-closing)');
    return $ls?.length ? $ls.last() : null;
}

/** เมนูแบบแผ่นล่าง คืนค่าที่เลือก หรือ null */
function actionSheet({ title = '', sub = '', items }) {
    return new Promise(resolve => {
        const { $l, close } = openLayer(`
<div class="ayc-sheet" role="menu">
  <div class="ayc-grab"></div>
  ${title ? `<div class="ayc-sheet-title">${esc(title)}</div>` : ''}
  ${sub ? `<div class="ayc-sheet-sub">${esc(sub)}</div>` : ''}
  <div class="ayc-sheet-items">${items.map((it, i) => it === '-' ? '<div class="ayc-sep"></div>' : `
    <button class="ayc-sheet-item ${it.danger ? 'ayc-danger' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''} role="menuitem">
      ${icon(it.icon || 'fa-circle')}<span class="ayc-grow">${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</span>
    </button>`).join('')}</div>
  <button class="ayc-sheet-cancel" data-x>ยกเลิก</button>
</div>`);
        let done = false;
        const finish = v => { if (done) return; done = true; close(); resolve(v); };
        $l.off('click').on('click', '[data-x]', () => finish(null));
        $l.on('click', '[data-i]', function () { if (!this.disabled) finish(items[Number(this.dataset.i)].value); });
        $l.data('close', () => finish(null));
    });
}

/** กล่องยืนยัน คืน true/false */
function confirmBox({ title, text = '', ok = 'ตกลง', danger = false }) {
    return new Promise(resolve => {
        const { $l, close } = openLayer(`
<div class="ayc-dialog" role="alertdialog">
  <div class="ayc-dialog-title">${esc(title)}</div>
  ${text ? `<div class="ayc-dialog-text">${esc(text)}</div>` : ''}
  <div class="ayc-dialog-btns"><button class="ayc-btn" data-x>ยกเลิก</button><button class="ayc-btn ${danger ? 'ayc-btn-danger' : 'ayc-primary'}" data-ok>${esc(ok)}</button></div>
</div>`, 'dialog');
        let done = false;
        const finish = v => { if (done) return; done = true; close(); resolve(v); };
        $l.off('click').on('click', '[data-x]', () => finish(false));
        $l.on('click', '[data-ok]', () => finish(true));
        $l.data('close', () => finish(false));
        setTimeout(() => $l.find('[data-ok]').trigger('focus'), 30);
    });
}

/** กล่องกรอกข้อความในแผง (ไม่ใช้ window.prompt เพื่อให้ทำงานได้บน iOS / TauriTavern) คืนข้อความ หรือ null ถ้ายกเลิก */
function promptBox({ title, text = '', value = '', placeholder = '', ok = 'บันทึก', maxlength = FOLDER_NAME_MAX }) {
    return new Promise(resolve => {
        const { $l, close } = openLayer(`
<div class="ayc-dialog" role="dialog" aria-label="${esc(title)}">
  <div class="ayc-dialog-title">${esc(title)}</div>
  ${text ? `<div class="ayc-dialog-text">${esc(text)}</div>` : ''}
  <input class="ayc-input" type="text" data-ref="prompt-input" value="${esc(value)}" placeholder="${esc(placeholder)}" maxlength="${Number(maxlength)}" enterkeyhint="done">
  <div class="ayc-dialog-btns"><button class="ayc-btn" data-x>ยกเลิก</button><button class="ayc-btn ayc-primary" data-ok>${esc(ok)}</button></div>
</div>`, 'dialog');
        let done = false;
        const inp = $l.find('[data-ref="prompt-input"]')[0];
        const finish = v => { if (done) return; done = true; close(); resolve(v); };
        const submit = () => finish(String(inp?.value ?? ''));
        $l.off('click').on('click', '[data-x]', () => finish(null));
        $l.on('click', '[data-ok]', submit);
        $l.on('keydown', '[data-ref="prompt-input"]', e => {
            if (e.key === 'Enter') { e.preventDefault(); submit(); }
        });
        $l.data('close', () => finish(null));
        setTimeout(() => { if (inp instanceof HTMLInputElement) { inp.focus({ preventScroll: true }); inp.select(); } }, 30);
    });
}

function formSheet(title, iconName, body, foot) {
    return openLayer(`
<div class="ayc-sheet ayc-sheet-form" role="dialog" aria-label="${esc(title)}">
  <div class="ayc-grab"></div>
  <div class="ayc-sheet-head"><div class="ayc-sheet-title">${icon(iconName)}${esc(title)}</div>
    <button class="ayc-icon" data-x aria-label="ปิด">${icon('fa-xmark')}</button></div>
  <div class="ayc-sheet-body">${body}</div>
  ${foot ? `<div class="ayc-sheet-foot">${foot}</div>` : ''}
</div>`);
}

// ───────────────────────── overlay ─────────────────────────

const NAV = [
    ['global', 'fa-earth-asia', 'ทุกแชท'],
    ['bot', 'fa-robot', 'บอทนี้'],
    ['chat', 'fa-comment-dots', 'แชทนี้'],
    ['notes', 'fa-feather-pointed', 'สมุดจด'],
    ['lib', 'fa-book-bookmark', 'คลัง'],
    ['settings', 'fa-gear', 'ตั้งค่า'],
];

// หน้าตาแผง: สีตามธีม หรือสว่าง/มืดแบบตายตัวที่ไม่สนธีม (ใช้แค่สีเน้นของธีม) — ปุ่มบนหัวแผงแตะวนไปทีละแบบ แบบเดียวกับ Reverie
const SCHEMES = [
    ['theme', 'fa-palette', 'ตามธีม'],
    ['light', 'fa-sun', 'สว่าง'],
    ['dark', 'fa-moon', 'มืด'],
];

function schemeIndex(id) { return Math.max(0, SCHEMES.findIndex(x => x[0] === id)); }

function renderSchemeBtn() {
    const $b = $root?.find('[data-act="scheme"]');
    if (!$b?.length) return;
    const i = schemeIndex(settings().scheme);
    const label = `สีแผง: ${SCHEMES[i][2]} — แตะเพื่อเปลี่ยนเป็น${SCHEMES[(i + 1) % SCHEMES.length][2]}`;
    $b.html(icon(SCHEMES[i][1])).attr({ title: label, 'aria-label': label });
}

function buildOverlay() {
    $root = $(`
<div id="ayc-overlay" class="ayc-hidden" aria-hidden="true">
  <div class="ayc-shell" role="dialog" aria-label="As you command">
    <header class="ayc-head">
      <div class="ayc-logo">${icon('fa-scroll')}</div>
      <div class="ayc-headtext">
        <div class="ayc-htitle">As you command</div>
        <div class="ayc-hsub" data-ref="status"></div>
      </div>
      <div class="ayc-hactions">
        <span class="ayc-master">${switchHtml(true, 'data-act="master"', 'เปิด/ปิดทั้งหมด')}</span>
        <button class="ayc-icon" data-act="preview" title="ดูสิ่งที่โมเดลจะเห็น" aria-label="ดู prompt">${icon('fa-eye')}</button>
        <button class="ayc-icon" data-act="scheme"></button>
        <button class="ayc-icon" data-act="close" title="ปิด" aria-label="ปิด">${icon('fa-xmark')}</button>
      </div>
    </header>

    <div class="ayc-toolbar" data-ref="toolbar">
      <div class="ayc-toolrow">
        <div class="ayc-search">${icon('fa-magnifying-glass')}<input class="ayc-input" type="search" data-ref="search" placeholder="ค้นหาคำสั่ง…" autocomplete="off" enterkeyhint="search"></div>
        <button class="ayc-btn ayc-pillbtn" data-act="all-off" title="ปิดทุกคำสั่งในแท็บนี้">${icon('fa-power-off')}<span>ปิดหมด</span></button>
        <button class="ayc-btn ayc-pillbtn" data-act="folder-add" title="สร้างโฟลเดอร์สมุดจด">${icon('fa-folder-plus')}<span>โฟลเดอร์</span></button>
      </div>
      <div class="ayc-chiprow" data-ref="chips"></div>
    </div>

    <main class="ayc-body" data-ref="body"></main>

    <button class="ayc-fab" data-act="new" title="เพิ่มคำสั่ง" aria-label="เพิ่มคำสั่ง">${icon('fa-plus')}</button>

    <nav class="ayc-nav">${NAV.map(([t, ic, label]) => `
      <button class="ayc-navbtn" data-tab="${t}">${icon(ic)}<span>${label}</span><b class="ayc-navbadge" data-ref="cnt-${t}"></b></button>`).join('')}
    </nav>
  </div>
</div>`);
    $('body').append($root);

    // ไม่ปิดจาก click ที่มาไม่ถึงครึ่งวินาทีหลังเปิด (click ที่ค้างจากการแตะ/กดค้างที่เปิดแผงขึ้นมา)
    $root.on('click', (e) => { if (e.target === $root[0] && Date.now() - openedAt > 450) closeOverlay(); });
    $root.on('click', '[data-tab]', function () { goTab(String($(this).data('tab'))); });
    $root.on('input', '[data-ref="search"]', function () {
        ui.query = String($(this).val() || '');
        renderBody();
    });
    $root.on('click', '[data-cat]', function () {
        ui.cat = String($(this).data('cat'));
        renderChips();
        renderBody();
    });
    $root.on('click', '[data-folder]', function () {
        ui.noteFolder = String($(this).data('folder'));
        renderChips();
        renderBody();
    });

    // ── main actions ──
    $root.on('change', '[data-act="master"]', function () {
        settings().enabled = this.checked;
        ctx().saveSettingsDebounced();
        applyInjection();
        syncDrawer();
        render();
    });
    $root.on('click', '[data-act="close"]', closeOverlay);
    $root.on('click', '[data-act="preview"]', openPreviewSheet);
    $root.on('click', '[data-act="scheme"]', () => {
        const s = settings();
        s.scheme = SCHEMES[(schemeIndex(s.scheme) + 1) % SCHEMES.length][0];
        ctx().saveSettingsDebounced();
        render();
        renderNoteWin();
    });
    $root.on('click', '[data-act="new"]', () => {
        if (ui.tab === 'lib') openEditor({ mode: 'lib', id: null });
        else openEditor({ mode: 'item', scope: (ui.tab === 'chat' || ui.tab === 'bot') ? ui.tab : 'global', id: null });
    });
    $root.on('click', '[data-act="all-off"]', () => {
        const scopes = [ui.tab];
        let n = 0;
        for (const sc of scopes) {
            for (const it of list(sc)) if (it.enabled) { it.enabled = false; n++; }
            save(sc);
        }
        applyInjection();
        render();
        toastr.info(n ? `ปิด ${n} คำสั่ง` : 'ไม่มีคำสั่งที่เปิดอยู่', '', { timeOut: 1600 });
    });

    // ── item cards ──
    $root.on('change', '.ayc-card .ayc-switch input', function () {
        const $c = $(this).closest('.ayc-card');
        setEnabled(String($c.data('scope')), String($c.data('id')), this.checked);
        render();
    });
    $root.on('click', '.ayc-card [data-act="expand"]', function () {
        const id = String($(this).closest('[data-id]').data('id'));
        ui.expanded.has(id) ? ui.expanded.delete(id) : ui.expanded.add(id);
        $(this).closest('[data-id]').toggleClass('ayc-expanded');
    });
    $root.on('click', '.ayc-card [data-act="more"]', async function () {
        const $c = $(this).closest('.ayc-card');
        const scope = String($c.data('scope')), id = String($c.data('id'));
        const it = list(scope).find(x => x.id === id);
        if (!it) return;
        const bot = currentBot();
        const moveItems = SCOPES.filter(sc => sc !== scope).map(target => ({
            value: 'move:' + target,
            label: `ย้ายไป ${SCOPE_LABEL[target]}`,
            icon: SCOPE_ICON[target],
            disabled: (target === 'chat' && !hasChat()) || (target === 'bot' && !bot),
            hint: target === 'bot' && bot ? bot.name : '',
        }));
        const choice = await actionSheet({
            title: it.title || '(ไม่มีชื่อ)',
            sub: scope === 'bot' && bot ? `อยู่ใน บอทนี้ (${bot.name})` : `อยู่ใน ${SCOPE_LABEL[scope]}`,
            items: [
                { value: 'edit', label: 'แก้ไข', icon: 'fa-pen' },
                ...moveItems,
                { value: 'lib', label: 'บันทึกเป็นแม่แบบในคลัง', icon: 'fa-book-bookmark', hint: 'ไว้ใช้กับแชทอื่น' },
                '-',
                { value: 'delete', label: 'ลบ', icon: 'fa-trash-can', danger: true },
            ],
        });
        if (choice === 'edit') openEditor({ mode: 'item', scope, id });
        else if (choice?.startsWith('move:')) { moveItem(scope, id, choice.slice(5)); render(); }
        else if (choice === 'lib') {
            const s = settings();
            const libId = uid();
            s.myLibrary.unshift({ id: libId, title: it.title, text: it.text, once: !!it.once, lastBoss: !!it.lastBoss, bossRole: normBossRole(it.bossRole), group: it.group || '' });
            it.src = 'm:' + libId;
            save('lib'); save(scope);
            toastr.success(`เก็บ "${it.title}" ไว้ในคลังแล้ว`, '', { timeOut: 1600 });
        } else if (choice === 'delete') {
            if (!(await confirmBox({ title: `ลบคำสั่ง "${it.title}"?`, ok: 'ลบ', danger: true }))) return;
            removeItem(scope, id);
            render();
        }
    });

    // ── library ──
    $root.on('click', '.ayc-lib [data-act="expand"]', function () {
        const key = String($(this).closest('[data-key]').data('key'));
        ui.expanded.has(key) ? ui.expanded.delete(key) : ui.expanded.add(key);
        $(this).closest('[data-key]').toggleClass('ayc-expanded');
    });
    $root.on('click', '.ayc-lib [data-add]', function () {
        const scope = String($(this).data('add'));
        const key = String($(this).closest('[data-key]').data('key'));
        const entry = libEntries().find(x => x.key === key);
        if (!entry) return;
        const existing = list(scope).find(x => x.src === key);
        const where = SCOPE_LABEL[scope] || 'ทุกแชท';
        if (existing) {
            const on = !existing.enabled;
            setEnabled(scope, existing.id, on);
            toastr[on ? 'success' : 'info'](`${on ? 'เปิด' : 'ปิด'} "${entry.title}" ใน ${where} แล้ว`, '', { timeOut: 1600 });
        } else {
            const item = entry.mine ? fromMine(entry, true) : fromStarter(entry, true);
            if (!addItem(scope, item)) return;
            toastr.success(`เพิ่มและเปิด "${entry.title}" ใน ${where} แล้ว`, '', { timeOut: 1600 });
        }
        render();
    });
    $root.on('click', '.ayc-lib [data-act="lib-more"]', async function () {
        const key = String($(this).closest('[data-key]').data('key'));
        const s = settings();
        const t = s.myLibrary.find(x => 'm:' + x.id === key);
        if (!t) return;
        const choice = await actionSheet({
            title: t.title, sub: 'แม่แบบของฉัน',
            items: [{ value: 'edit', label: 'แก้แม่แบบ', icon: 'fa-pen' }, '-', { value: 'delete', label: 'ลบออกจากคลัง', icon: 'fa-trash-can', danger: true, hint: 'คำสั่งที่เพิ่มเข้าลิสต์ไปแล้วไม่หาย' }],
        });
        if (choice === 'edit') openEditor({ mode: 'lib', id: t.id });
        else if (choice === 'delete') {
            if (!(await confirmBox({ title: `ลบ "${t.title}" ออกจากคลัง?`, text: 'คำสั่งที่เพิ่มเข้าลิสต์ไปแล้วจะยังอยู่', ok: 'ลบ', danger: true }))) return;
            s.myLibrary = s.myLibrary.filter(x => x !== t);
            save('lib');
            render();
        }
    });

    // ── notes (หลายเล่ม + โฟลเดอร์) ──
    const bookId = (el) => String($(el).closest('[data-book]').data('book') ?? '');
    $root.on('input', '[data-ref="note"]', function () {
        setNote(bookId(this), String(this.value), this.dataset.chat, 'panel');
    });
    $root.on('input', '[data-ref="book-title"]', function () {
        renameBook(bookId(this), String(this.value), this.dataset.chat, 'panel');
    });
    $root.on('keydown', '[data-ref="book-title"]', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); this.blur(); }
    });
    $root.on('change', '[data-act="note-on"]', function () { setNoteOn(bookId(this), this.checked); });
    $root.on('click', '[data-act="note-adopt"]', adoptNote);
    $root.on('click', '[data-act="note-fresh"]', freshNote);
    $root.on('click', '[data-act="note-win"]', function () {
        const id = bookId(this);
        if (isNoteWinOpen(id)) { closeNoteWin(id); render(); return; }
        closeOverlay(); // หน้าต่างลอยอยู่ใต้แผง: ปิดแผงให้เห็นแชทกับหน้าต่าง
        openNoteWin(id);
    });
    $root.on('click', '[data-act="note-fold"]', function () {
        const id = bookId(this);
        if (!id) return;
        setBookCollapsed(id, !isBookCollapsed(id));
        renderBody();
    });
    $root.on('click', '[data-act="note-unfold"]', function () {
        const id = bookId(this);
        if (!id) return;
        setBookCollapsed(id, false);
        renderBody();
        requestAnimationFrame(() => $root?.find(`[data-book="${id}"] [data-ref="note"]`).trigger('focus'));
    });
    $root.on('click', '[data-act="notes-fold-all"]', () => {
        const ids = $root.find('[data-book]').map((_, el) => String($(el).data('book'))).get();
        if (!ids.length) return;
        const anyOpen = ids.some(id => !isBookCollapsed(id));
        for (const id of ids) setBookCollapsed(id, anyOpen);
        renderBody();
    });
    $root.on('click', '[data-act="note-add"]', function () {
        const explicit = String(this.dataset.fid ?? '');
        const folder = explicit || (folderOf(ui.noteFolder)?.id ?? '');
        const id = addBook({ folder });
        if (!id) return;
        render();
        requestAnimationFrame(() => focusBookTitle(id)); // ตั้งชื่อก่อน จะได้หาเจอทีหลัง (Enter = ใช้ชื่อเดิม)
    });
    $root.on('click', '[data-act="folder-add"]', async () => {
        await promptCreateFolder();
    });
    $root.on('click', '[data-act="folder-toggle"]', function () {
        const fid = String(this.dataset.fid ?? '');
        if (!fid || ui.query.trim() || ui.noteFolder !== 'all') return;
        setFolderCollapsed(fid, !isFolderCollapsed(fid));
        renderBody();
    });
    $root.on('click', '[data-act="folder-add-book"]', function () {
        const fid = String(this.dataset.fid ?? '');
        const id = addBook({ folder: fid });
        if (!id) return;
        render();
        requestAnimationFrame(() => focusBookTitle(id));
    });
    $root.on('click', '[data-act="folder-more"]', async function () {
        const fid = String(this.dataset.fid ?? '');
        await openFolderMoreSheet(fid);
    });
    $root.on('click', '[data-act="note-more"]', async function () {
        const id = bookId(this);
        const b = bookOf(id);
        if (!b) return;
        const many = booksOf().length > 1;
        const locked = !!noteLock();
        const curFolder = folderOfBook(b);
        const sib = bookSiblingPosition(booksOf(), id, foldersOf());
        const choice = await actionSheet({
            title: bookTitle(b), sub: curFolder ? `สมุดจด · โฟลเดอร์ “${curFolder.name}”` : 'สมุดจด',
            items: [
                ...(locked ? [] : [{ value: 'folder', label: 'ย้ายเข้าโฟลเดอร์…', icon: 'fa-folder-tree', hint: curFolder ? curFolder.name : 'ไม่มีโฟลเดอร์' }]),
                ...(locked ? [] : [{ value: 'rename', label: 'เปลี่ยนชื่อ', icon: 'fa-pen' }]),
                { value: 'copy', label: 'คัดลอกข้อความ', icon: 'fa-copy' },
                ...(locked ? [] : [{ value: 'dup', label: 'ทำสำเนาเป็นเล่มใหม่', icon: 'fa-clone' }]),
                ...(sib.count > 1 && !locked ? [
                    { value: 'up', label: 'เลื่อนขึ้น', icon: 'fa-arrow-up', disabled: sib.index <= 0 },
                    { value: 'down', label: 'เลื่อนลง', icon: 'fa-arrow-down', disabled: sib.index >= sib.count - 1 },
                ] : []),
                '-',
                ...(locked ? [] : [{ value: 'clear', label: 'ล้างข้อความ', icon: 'fa-eraser', danger: true }]),
                ...(many && !locked ? [{ value: 'delete', label: 'ลบเล่มนี้', icon: 'fa-trash-can', danger: true }] : []),
            ],
        });
        if (choice === 'folder') {
            await openMoveToFolderSheet(id);
        } else if (choice === 'rename') {
            focusBookTitle(id);
        } else if (choice === 'copy') {
            try { await navigator.clipboard.writeText(b.text); toastr.success('คัดลอกแล้ว', '', { timeOut: 1200 }); }
            catch {
                if (isBookCollapsed(id)) { setBookCollapsed(id, false); renderBody(); }
                $root.find(`[data-book="${id}"] [data-ref="note"]`).trigger('focus').trigger('select');
                toastr.info('เลือกข้อความไว้แล้ว กดคัดลอกเองได้เลย');
            }
        } else if (choice === 'dup') {
            const nid = addBook({ title: `${bookTitle(b)} (สำเนา)`, text: b.text, on: false, folder: resolveBookFolderId(b, foldersOf()) });
            if (nid) toastr.success('ทำสำเนาแล้ว เล่มใหม่ยังปิดการส่งไว้', '', { timeOut: 1800 });
            render();
        } else if (choice === 'up' || choice === 'down') {
            moveBook(id, choice === 'up' ? -1 : 1);
        } else if (choice === 'clear') {
            if (!b.text.trim()) return;
            if (!(await confirmBox({ title: `ล้าง “${bookTitle(b)}”?`, text: 'ข้อความทั้งหมดในเล่มนี้จะหายไป', ok: 'ล้าง', danger: true }))) return;
            setNote(id, '');
            render();
        } else if (choice === 'delete') {
            if (b.text.trim() && !(await confirmBox({ title: `ลบ “${bookTitle(b)}”?`, text: 'เล่มนี้และข้อความข้างในจะหายไป เล่มอื่นไม่เป็นอะไร', ok: 'ลบ', danger: true }))) return;
            deleteBook(id);
        }
    });

    bindSettingsView();

    $(document).on('keydown.ayc', (e) => {
        if (e.key !== 'Escape' || !$root || $root.hasClass('ayc-hidden')) return;
        const $l = topLayer();
        if ($l) { e.stopPropagation(); $l.data('close')?.(); }
        else closeOverlay();
    });
}

function goTab(tab) {
    const switchingNotes = (ui.tab === 'notes') !== (tab === 'notes');
    ui.tab = tab;
    ui.cat = 'all';
    if (switchingNotes && ui.query) {
        ui.query = '';
        $root?.find('[data-ref="search"]').val('');
    }
    settings().lastTab = tab;
    ctx().saveSettingsDebounced();
    $root.find('.ayc-body').scrollTop(0);
    render(true);
}

let openedAt = 0;

/** บันทึกล่าสุดสำหรับปุ่ม ตรวจปัญหา (บนมือถือดู console ไม่ได้) */
const diagLog = [];
function diag(msg) {
    diagLog.push(`${new Date().toISOString().slice(11, 23)} ${msg}`);
    if (diagLog.length > 30) diagLog.shift();
}

/** แจ้ง error บนจอ (บนมือถือดู console ไม่ได้) */
function reportError(where, err) {
    console.error(LOG, where, err);
    diag(`ERROR ${where}: ${err?.stack || err}`);
    const msg = String(err?.message ?? err);
    try { toastr.error(`${where}: ${msg}`, 'As you command', { timeOut: 15000, extendedTimeOut: 15000 }); } catch { /* ignore */ }
}

/** ย่อชื่อ element ให้อ่านง่าย */
function elName(el) {
    if (!el) return 'null';
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return `${el.tagName?.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}`;
}

/** สไตล์ที่ทำให้ position:fixed ของแผงไม่ยึดหน้าจอ หรือซ่อนแผง */
function fixedBreakers(el) {
    const out = [];
    for (let n = el?.parentElement; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        const bad = ['transform', 'perspective', 'filter', 'backdropFilter', 'contain', 'willChange']
            .filter(k => cs[k] && !['none', 'normal', 'auto', ''].includes(cs[k]))
            .map(k => `${k}:${cs[k]}`);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') bad.push(`display:${cs.display} visibility:${cs.visibility} opacity:${cs.opacity}`);
        if (bad.length) out.push(`${elName(n)} {${bad.join('; ')}}`);
    }
    return out;
}

/** ทดลองเปิดแผงแล้ววัดว่าเห็นจริงไหม คืนรายงานเป็นข้อความ */
async function runDiagnostics() {
    const lines = [];
    const add = (k, v) => lines.push(`${k}: ${v}`);
    add('version', `v${VERSION} (server ${remoteVersion ?? '?'})`);
    add('ua', navigator.userAgent);
    const vv = window.visualViewport;
    add('viewport', `${innerWidth}x${innerHeight} · vv ${vv ? `${Math.round(vv.width)}x${Math.round(vv.height)} @${Math.round(vv.offsetLeft)},${Math.round(vv.offsetTop)} scale ${vv.scale}` : '-'} · dpr ${devicePixelRatio}`);
    add('scroll', `window ${scrollX},${scrollY} · html ${document.documentElement.scrollTop} · body ${document.body.scrollTop}`);
    const s = settings();
    add('settings', `enabled=${s.enabled} lastTab=${s.lastTab} launcher=${s.launcher} scheme=${s.scheme} items=${s.global?.length} bots=${countBotItems(s.bots).botCount}`);
    add('jquery', `${$.fn?.jquery} sortable=${typeof $.fn.sortable}`);

    const before = diagLog.length;
    openOverlay();
    await new Promise(r => setTimeout(r, 700));
    const o = document.getElementById('ayc-overlay');
    add('overlay', o ? `inDOM=${document.body.contains(o)} parent=${elName(o.parentElement)} class="${o.className}"` : 'ไม่มี');
    if (o) {
        const cs = getComputedStyle(o);
        const r = o.getBoundingClientRect();
        add('overlay style', `display:${cs.display} visibility:${cs.visibility} opacity:${cs.opacity} position:${cs.position} z:${cs.zIndex} transform:${cs.transform}`);
        add('overlay rect', `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
        const sh = o.querySelector('.ayc-shell');
        if (sh) {
            const rs = sh.getBoundingClientRect(), css = getComputedStyle(sh);
            add('shell', `${Math.round(rs.left)},${Math.round(rs.top)} ${Math.round(rs.width)}x${Math.round(rs.height)} opacity:${css.opacity} bg:${css.backgroundColor}`);
        }
        add('body view', `${o.querySelector('[data-ref="body"]')?.children.length ?? '-'} children, ${o.querySelector('[data-ref="body"]')?.textContent.length ?? 0} chars`);
        const pts = [[0.5, 0.5], [0.5, 0.15], [0.5, 0.85]].map(([fx, fy]) => {
            const el = document.elementFromPoint(innerWidth * fx, innerHeight * fy);
            return `${Math.round(fy * 100)}%=${o.contains(el) ? 'แผง' : elName(el)}`;
        });
        add('ที่จุดบนจอ', pts.join(' · '));
        const br = fixedBreakers(o);
        add('ตัวบัง fixed', br.length ? br.join(' | ') : 'ไม่มี');
    }
    add('log', '');
    lines.push(...diagLog.slice(Math.max(0, before - 8)).map(x => '  ' + x));
    closeOverlay();
    return lines.join('\n');
}

function safeLookHtml() {
    try { return lookEditorHtml(); }
    catch (err) { reportError('ส่วนแต่งปุ่มลอยพัง', err); return `<div class="ayc-look"><small>แต่งปุ่มไม่ได้: ${esc(err?.message ?? err)}</small></div>`; }
}

function openOverlay(tab = null) {
    diag(`open(${tab ?? ''})`);
    try {
        if (!$root) {
            try { buildOverlay(); }
            catch (err) { $root?.remove(); $root = null; throw err; } // สร้างไม่ครบ อย่าเก็บตัวพังไว้
        }
        openedAt = Date.now();
        const want = tab || settings().lastTab || 'global';
        ui.tab = ['global', 'bot', 'chat', 'notes', 'lib', 'settings'].includes(want) ? want : 'global';
        ui.query = '';
        $root.find('[data-ref="search"]').val('');
        $root.find('.ayc-layer').remove();
        // โชว์แผงก่อน แล้วค่อยวาดเนื้อหา: ถ้าส่วนไหนพัง แผงยังเปิดอยู่ ไม่หายเงียบ
        $root.removeClass('ayc-hidden').attr('aria-hidden', 'false');
        $('html').addClass('ayc-noscroll');
        try { render(true); }
        catch (err) {
            reportError(`วาดแท็บ ${ui.tab} ไม่ได้`, err);
            if (ui.tab !== 'global') {
                ui.tab = 'global';
                settings().lastTab = 'global';
                ctx().saveSettingsDebounced();
                render(true);
            }
        }
    } catch (err) {
        reportError('เปิดแผงไม่ได้', err);
    }
}

function closeOverlay() {
    if (!$root) return;
    if (!$root.hasClass('ayc-hidden')) diag(`close ${Date.now() - openedAt}ms หลังเปิด · ${(new Error().stack || '').split('\n').slice(1, 4).map(x => x.trim()).join(' < ')}`);
    $root.find('.ayc-layer').remove();
    $root.addClass('ayc-hidden').attr('aria-hidden', 'true');
    $('html').removeClass('ayc-noscroll');
}

function refresh() {
    if ($root && !$root.hasClass('ayc-hidden')) render();
    renderNoteWin();
    updateWandBadge();
}

// ───────────────────────── render ─────────────────────────

function render(animate = false) {
    if (!$root) return;
    const s = settings();
    $root.attr('data-scheme', s.scheme || 'theme').attr('data-view', ui.tab);
    renderSchemeBtn();
    $root.find('.ayc-navbtn').each(function () {
        $(this).toggleClass('ayc-on', $(this).data('tab') === ui.tab);
    });
    $root.find('[data-act="master"]').prop('checked', s.enabled);
    $root.find('.ayc-shell').toggleClass('ayc-off', !s.enabled);
    const listTab = SCOPES.includes(ui.tab);
    const notesTab = ui.tab === 'notes';
    const notesChat = notesTab && hasChat();
    $root.find('[data-ref="toolbar"]').toggle(ui.tab !== 'settings' && (!notesTab || notesChat));
    $root.find('[data-act="all-off"]').toggle(listTab && list(ui.tab).some(x => x.enabled));
    $root.find('[data-act="folder-add"]').toggle(notesChat && !noteLock() && foldersOf().length < MAX_FOLDERS);
    $root.find('[data-act="new"]').toggle(ui.tab !== 'settings' && !notesTab && !(ui.tab === 'chat' && !hasChat()) && !(ui.tab === 'bot' && !hasBot()))
        .attr('title', ui.tab === 'lib' ? 'สร้างแม่แบบ' : 'เพิ่มคำสั่ง');
    $root.find('[data-ref="search"]').attr('placeholder', ui.tab === 'lib' ? 'ค้นหาในคลัง…' : notesTab ? 'ค้นหาสมุดจด…' : 'ค้นหาคำสั่ง…');
    renderStatus();
    renderChips();
    // กำลังพิมพ์สมุดจดของแชทเดิมอยู่: ไม่วาดทับ เคอร์เซอร์จะได้ไม่หลุด
    const ae = document.activeElement;
    const typing = notesTab && ae instanceof HTMLElement && $root[0].contains(ae)
        && ['note', 'book-title'].includes(ae.dataset.ref ?? '') && ae.dataset.chat === curChatId()
        && !!bookOf(String($(ae).closest('[data-book]').data('book') ?? ''));
    if (typing) updateNoteMeta();
    else renderBody(animate);
    updateWandBadge();
}

function renderStatus() {
    const s = settings();
    const g = list('global'), b = list('bot'), c = list('chat');
    const gOn = g.filter(x => x.enabled).length;
    const bOn = b.filter(x => x.enabled).length;
    const cOn = c.filter(x => x.enabled).length;
    const totalOn = gOn + bOn + cOn;
    const badge = (n) => n ? String(n) : '';
    $root.find('[data-ref="cnt-global"]').text(badge(gOn));
    $root.find('[data-ref="cnt-bot"]').text(badge(bOn));
    $root.find('[data-ref="cnt-chat"]').text(badge(cOn));
    const nLive = s.enabled ? liveBooks().length : 0;
    $root.find('[data-ref="cnt-notes"]').text(nLive > 1 ? String(nLive) : nLive ? '✓' : '');
    $root.find('[data-ref="cnt-settings"]').text(isStale() ? '!' : '').toggleClass('ayc-warnbadge', isStale());
    const note = noteActive();
    const active = activeItems();
    const bossOn = active.filter(x => x.it.lastBoss).length;
    const regOn = active.length - bossOn;
    const where = regOn && bossOn ? `${whereText(s)} · Last Boss ${bossOn}`
        : bossOn ? 'Last Boss (หลัง PHI)'
            : whereText(s);
    const txt = !s.enabled ? 'ปิดอยู่ · ไม่มีอะไรถูกส่งให้โมเดล'
        : totalOn ? `กำลังสั่ง ${totalOn} ข้อ · ${where}${note ? ` · ส่งสมุดจด${nLive > 1 ? ` ${nLive} เล่ม` : ''}` : ''}`
            : note ? `ส่งสมุดจด${nLive > 1 ? ` ${nLive} เล่ม` : ''}อยู่ · ยังไม่ได้เปิดคำสั่งไหน` : 'ยังไม่ได้เปิดคำสั่งไหน';
    $root.find('[data-ref="status"]').html(`<span class="ayc-dot ${s.enabled && (totalOn || note) ? 'ayc-dot-on' : ''}"></span><span>${esc(txt)}</span>`);
}

function renderChips() {
    const $chips = $root.find('[data-ref="chips"]');
    if (ui.tab === 'notes') {
        const folders = hasChat() ? foldersOf() : [];
        if (!folders.length) { $chips.empty().hide(); return; }
        const grouped = groupBooksByFolder(booksOf(), folders, {
            filter: ui.noteFolder,
            titleOf: bookTitle,
            isLive: bookLive,
        });
        ui.noteFolder = grouped.activeFilter;
        const items = [
            { id: 'all', label: 'ทั้งหมด', ic: 'fa-layer-group', cnt: grouped.counts.all, live: liveBooks().length },
            ...folders.map(f => ({
                id: f.id,
                label: f.name,
                ic: 'fa-folder',
                cnt: grouped.counts.byFolder[f.id]?.total || 0,
                live: grouped.counts.byFolder[f.id]?.live || 0,
            })),
            ...(grouped.counts.uncategorized > 0 ? [{
                id: NO_FOLDER,
                label: 'ไม่มีโฟลเดอร์',
                ic: 'fa-inbox',
                cnt: grouped.counts.uncategorized,
                live: grouped.counts.uncategorizedLive || 0,
            }] : []),
        ];
        $chips.html(items.map(c => `<button class="ayc-fchip ${ui.noteFolder === c.id ? 'ayc-on' : ''} ${c.live > 0 && c.id !== 'all' ? 'ayc-chip-live' : ''}" data-folder="${esc(c.id)}">${icon(c.ic)}${esc(c.label)}<b>${c.cnt}</b></button>`).join('')).show();
        return;
    }
    if (ui.tab !== 'lib') { $chips.empty().hide(); return; }
    const hasMine = settings().myLibrary.length > 0;
    const all = libEntries();
    const count = id => id === 'all' ? all.length : all.filter(e => e.cat === id).length;
    const cats = [{ id: 'all', label: 'ทั้งหมด', icon: 'fa-layer-group' }, ...(hasMine ? [{ id: 'mine', ...catLabel('mine') }] : []), ...CATEGORIES];
    $chips.html(cats.map(c => `<button class="ayc-fchip ${ui.cat === c.id ? 'ayc-on' : ''}" data-cat="${c.id}">${icon(c.icon)}${esc(c.label)}<b>${count(c.id)}</b></button>`).join('')).show();
}

function renderBody(animate = false) {
    const $body = $root.find('[data-ref="body"]');
    let html;
    if (ui.tab === 'settings') html = viewSettings();
    else if (ui.tab === 'notes') html = viewNotes();
    else if (ui.tab === 'lib') html = viewLibrary();
    else html = viewList(ui.tab);
    $body.html(`<div class="ayc-view ${animate ? 'ayc-enter' : ''}">${html}<div class="ayc-bottom-pad"></div></div>`);
    if (ui.tab === 'settings') {
        try { mountLookEditor($body.find('[data-ref="look"]')[0]); }
        catch (err) { reportError('ส่วนแต่งปุ่มลอยพัง', err); }
        $body.find('[data-ref="look-details"]').on('toggle', function () { ui.lookOpen = this.open; });
    }
    if (SCOPES.includes(ui.tab)) makeSortable($body, ui.tab);
}

function viewList(scope) {
    if (scope === 'chat' && !hasChat()) {
        return emptyState('fa-comment-slash', 'ยังไม่ได้เปิดแชท', 'เปิดแชทก่อน แล้วคำสั่งในแท็บนี้จะผูกกับแชทนั้นแชทเดียว');
    }
    if (scope === 'bot' && !hasBot()) {
        return emptyState('fa-robot', 'ยังไม่ได้เลือกบอท', 'เปิดบอทหรือแชทก่อน แล้วคำสั่งในแท็บนี้จะติดตัวบอทนั้นไปทุกแชทและทุกรูท');
    }
    const bot = scope === 'bot' ? currentBot() : null;
    const arr = list(scope);
    if (!arr.length) {
        if (scope === 'bot') {
            return emptyState('fa-robot', `บอท “${bot.name}” ยังไม่มีคำสั่งเฉพาะ`, 'คำสั่งที่ใส่ไว้ตรงนี้จะติดตัวบอทนี้ไปทุกแชทและทุกรูทใหม่ เหมาะกับกิมมิคเสียง สไตล์พูด หรือกฎประจำตัวละคร', true);
        }
        return scope === 'chat'
            ? emptyState('fa-feather', 'แชทนี้ยังไม่มีคำสั่งเฉพาะ', 'ใช้สำหรับคำสั่งที่อยากให้มีแค่ในเรื่องนี้ เช่น ทิศทางเนื้อเรื่อง หรือกฎของฉากในแชทนี้', true)
            : emptyState('fa-scroll', 'ลิสต์ว่าง', 'เลือกคำสั่งสำเร็จรูปจากคลัง หรือกดปุ่ม + เพื่อเขียนเอง', true);
    }
    const shown = arr.filter(matches);
    if (!shown.length) return emptyState('fa-magnifying-glass', 'ไม่พบคำสั่งที่ค้นหา', '');
    const on = arr.filter(x => x.enabled).length;
    const headTitle = scope === 'global' ? 'ใช้กับทุกแชท' : scope === 'bot' ? 'เฉพาะบอทนี้' : 'เฉพาะแชทนี้';
    const subPrefix = bot ? `${esc(bot.name)} · ` : '';
    const head = `<h3 class="ayc-h">${icon(SCOPE_ICON[scope])} ${headTitle}
      <small>${subPrefix}เปิด ${on} จาก ${arr.length}${!ui.query && arr.length > 1 ? ' · ลาก ⠿ เพื่อเรียง' : ''}</small></h3>`;
    return head + `<div class="ayc-list" data-ref="sortable">${shown.map(it => itemCard(scope, it)).join('')}</div>`;
}

function viewNotes() {
    if (!hasChat()) return emptyState('fa-comment-slash', 'ยังไม่ได้เปิดแชท', 'สมุดจดผูกกับแชท เปิดแชทก่อนแล้วค่อยจด');
    const books = booksOf();
    const folders = foldersOf();
    const lockInfo = noteLock();
    const who = currentWho();
    const many = books.length > 1;
    const live = liveBooks().length;
    const q = ui.query.trim();
    const grouped = groupBooksByFolder(books, folders, {
        filter: ui.noteFolder,
        query: q,
        titleOf: bookTitle,
        isLive: bookLive,
    });
    ui.noteFolder = grouped.activeFilter;
    const activeFolderObj = folderOf(ui.noteFolder);

    const lock = lockInfo ? `
  <div class="ayc-nw-lock ayc-mt" role="alert">
    <div>${icon('fa-lock')} <b>สมุดจดนี้เป็นของแชทอื่น ยังไม่ถูกส่ง</b></div>
    <small>${lockInfo.sameBot
        ? `ติดมากับแชทที่แตกกิ่ง คัดลอก หรือเปลี่ยนชื่อมาจาก “${esc(lockInfo.chat)}”`
        : `เป็นของบอท “${esc(lockInfo.name || '?')}” (แชท “${esc(lockInfo.chat)}”) ไม่ใช่บอทนี้`}</small>
    <div class="ayc-nw-lockbtns">
      <button class="ayc-btn" data-act="note-adopt">${icon('fa-lock-open')} ใช้กับแชทนี้ (ทุกเล่ม)</button>
      <button class="ayc-btn" data-act="note-fresh">${icon('fa-file')} เริ่มสมุดใหม่</button>
    </div>
  </div>` : '';
    const chat = esc(curChatId());
    const card = (b) => {
        const winOpen = isNoteWinOpen(b.id);
        const collapsed = many && isBookCollapsed(b.id);
        const peek = collapsed ? bookPreview(b.id) : '';
        return `
<div class="ayc-card-plain ayc-notebox ${bookLive(b) ? 'ayc-on' : ''} ${collapsed ? 'ayc-note-collapsed' : ''}" data-book="${esc(b.id)}">
  <div class="ayc-bookhead">
    ${many ? `<button class="ayc-icon ayc-bookfold" data-act="note-fold" title="${collapsed ? 'กางสมุดเล่มนี้' : 'ย่อสมุดเล่มนี้'}" aria-label="${collapsed ? 'กางสมุดเล่มนี้' : 'ย่อสมุดเล่มนี้'}" aria-expanded="${!collapsed}">${icon(collapsed ? 'fa-chevron-right' : 'fa-chevron-down')}</button>` : ''}
    <label class="ayc-booktitle-wrap" title="${lockInfo ? '' : 'แตะเพื่อเปลี่ยนชื่อเล่ม'}">
      <input class="ayc-input ayc-booktitle" data-ref="book-title" data-chat="${chat}" value="${esc(String(b.title ?? ''))}" placeholder="${esc(bookTitle(b))}" maxlength="40" enterkeyhint="done" aria-label="ชื่อสมุด (แตะเพื่อเปลี่ยน)" ${lockInfo ? 'readonly' : ''}>
      ${lockInfo ? '' : icon('fa-pen ayc-booktitle-pen')}
    </label>
    ${switchHtml(b.on, `data-act="note-on" ${lockInfo ? 'disabled' : ''}`, `ส่ง “${bookTitle(b)}” ให้โมเดล`)}
    <button class="ayc-icon ${winOpen ? 'ayc-on' : ''}" data-act="note-win" title="${winOpen ? 'ปิดหน้าต่างลอยของเล่มนี้' : 'เปิดเล่มนี้เป็นหน้าต่างลอย (จดไปพร้อมอ่านแชท)'}" aria-label="${winOpen ? 'ปิดหน้าต่างลอย' : 'เปิดเป็นหน้าต่างลอย'}" aria-pressed="${winOpen}">${icon(winOpen ? 'fa-window-restore' : 'fa-clone')}</button>
    <button class="ayc-icon" data-act="note-more" title="ตัวเลือก" aria-label="ตัวเลือก">${icon('fa-ellipsis-vertical')}</button>
  </div>
  ${collapsed ? `<button type="button" class="ayc-note-peek" data-act="note-unfold">
    <span class="ayc-note-peekline ${peek ? '' : 'ayc-note-peek-empty'}">${esc(peek || 'ว่าง · แตะเพื่อเปิดจด')}</span>
    <span class="ayc-notemeta" data-ref="note-meta">${esc(noteMetaText(b.id))}</span>
  </button>` : `<textarea class="ayc-input ayc-note ${many ? 'ayc-note-sm' : ''}" data-ref="note" data-chat="${chat}" rows="${many ? 5 : 12}" spellcheck="false" ${lockInfo ? 'readonly' : ''}
    placeholder="จดอะไรก็ได้ที่อยากให้บอทจำตลอด เช่น&#10;- {{user}} แพ้ถั่ว&#10;- ซ่อนกุญแจไว้ใต้กระถางหน้าบ้าน&#10;- สัญญาว่าจะกลับมาก่อนพระจันทร์เต็มดวง">${esc(b.text)}</textarea>
  <div class="ayc-notemeta" data-ref="note-meta">${esc(noteMetaText(b.id))}</div>`}
</div>`;
    };

    const shownBooks = grouped.groups.flatMap(g => g.books);
    const anyBookOpen = shownBooks.some(b => !isBookCollapsed(b.id));

    let bodyHtml;
    if (q && grouped.matchedCount === 0) {
        bodyHtml = emptyState('fa-magnifying-glass', 'ไม่พบสมุดจดที่ค้นหา', '');
    } else if (!folders.length) {
        bodyHtml = `<div class="ayc-books">${(grouped.groups[0]?.books || []).map(card).join('')}</div>`;
    } else {
        const forceOpen = !!q || ui.noteFolder !== 'all';
        bodyHtml = `<div class="ayc-folders">${grouped.groups.map(g => {
            const collapsed = !forceOpen && isFolderCollapsed(g.id);
            const summary = !g.totalCount ? 'ว่าง'
                : g.liveCount > 0 ? `ส่ง ${g.liveCount}/${g.totalCount} เล่ม`
                    : `${g.totalCount} เล่ม`;
            const canToggle = !forceOpen;
            return `
<section class="ayc-folder ${collapsed ? 'ayc-folder-collapsed' : ''} ${g.liveCount > 0 ? 'ayc-folder-live' : ''}" data-folder-sec="${esc(g.id)}">
  <div class="ayc-folder-head">
    <button type="button" class="ayc-folder-toggle" data-act="folder-toggle" data-fid="${esc(g.id)}" aria-expanded="${!collapsed}" ${canToggle ? '' : 'disabled'}>
      ${canToggle ? icon(collapsed ? 'fa-chevron-right' : 'fa-chevron-down', 'ayc-folder-chev') : ''}
      ${icon(g.isUncategorized ? 'fa-inbox' : (collapsed ? 'fa-folder' : 'fa-folder-open'), 'ayc-folder-ic')}
      <span class="ayc-folder-name">${esc(g.name)}</span>
      <small class="ayc-folder-cnt">${esc(summary)}</small>
    </button>
    ${!lockInfo && !g.isUncategorized && books.length < MAX_BOOKS ? `<button class="ayc-icon" data-act="folder-add-book" data-fid="${esc(g.id)}" title="เพิ่มสมุดในโฟลเดอร์นี้" aria-label="เพิ่มสมุดในโฟลเดอร์นี้">${icon('fa-plus')}</button>` : ''}
    ${!lockInfo && !g.isUncategorized ? `<button class="ayc-icon" data-act="folder-more" data-fid="${esc(g.id)}" title="ตัวเลือกโฟลเดอร์" aria-label="ตัวเลือกโฟลเดอร์">${icon('fa-ellipsis-vertical')}</button>` : ''}
  </div>
  ${collapsed ? '' : `<div class="ayc-folder-body">${g.books.length
                ? `<div class="ayc-books">${g.books.map(card).join('')}</div>`
                : `<div class="ayc-folder-empty">โฟลเดอร์นี้ยังไม่มีสมุด${lockInfo ? '' : ' · กด + เพื่อเพิ่มเล่มใหม่ หรือกด ⋮ บนสมุดเล่มอื่นเพื่อย้ายเข้ามา'}</div>`}</div>`}
</section>`;
        }).join('')}</div>`;
    }

    const folderMeta = folders.length ? ` · ${folders.length} โฟลเดอร์` : '';
    const addLabel = activeFolderObj ? `เพิ่มสมุดใน “${activeFolderObj.name}”` : 'เพิ่มสมุดเล่มใหม่';
    return `
<div class="ayc-hrow">
  <h3 class="ayc-h">${icon('fa-feather-pointed')} สมุดจดของแชทนี้ <small>${esc(who.name || '')} · ${many ? `ส่งอยู่ ${live} จาก ${books.length} เล่ม` : 'ส่งให้โมเดลทุกเทิร์น'}${folderMeta} · บันทึกเองขณะพิมพ์</small></h3>
  ${shownBooks.length > 1 ? `<button class="ayc-link ayc-foldall" data-act="notes-fold-all">${icon(anyBookOpen ? 'fa-compress' : 'fa-expand')} ${anyBookOpen ? 'ย่อทุกเล่ม' : 'กางทุกเล่ม'}</button>` : ''}
</div>
${lock}
${bodyHtml}
${lockInfo || books.length >= MAX_BOOKS ? '' : `<button class="ayc-btn ayc-mt ayc-wide" data-act="note-add">${icon('fa-plus')} ${esc(addLabel)}</button>`}
<div class="ayc-row ayc-mt">
  ${lockInfo || folders.length >= MAX_FOLDERS ? '' : `<button class="ayc-btn" data-act="folder-add">${icon('fa-folder-plus')} สร้างโฟลเดอร์</button>`}
  <button class="ayc-btn" data-act="export" data-only="books" ${books.some(bookHasContent) || folders.length ? '' : 'disabled'}>${icon('fa-file-export')} ส่งออกสมุด</button>
  <button class="ayc-btn" data-act="import">${icon('fa-file-import')} นำเข้า</button>
</div>
<div class="ayc-hint">จัดหมวดหมู่สมุดจดด้วย <b>โฟลเดอร์</b> ได้ (สูงสุด ${MAX_FOLDERS} โฟลเดอร์ · ${MAX_BOOKS} เล่มต่อแชท) ย่อโฟลเดอร์หรือย่อทีละเล่มได้เมื่อโน้ตเยอะ · กด ⋮ บนโฟลเดอร์เพื่อเปิด/หยุดส่งทั้งโฟลเดอร์ หรือลบโฟลเดอร์ (สมุดข้างในไม่หาย) · ปุ่ม ${icon('fa-clone')} เปิดเล่มนั้นเป็นหน้าต่างลอย เปิดหลายเล่มพร้อมกันได้ · ส่งแยกที่ความลึก ${Number(settings().noteDepth)} (ปรับได้ในตั้งค่า) · ใช้ {{char}} {{user}} ได้ · Quick Reply: <code>/ayc-note ข้อความ</code>, <code>/ayc-note folder=ชื่อโฟลเดอร์ name=ชื่อเล่ม ข้อความ</code> หรือ <code>/ayc-note folder=ชื่อโฟลเดอร์ on=false</code></div>`;
}

let noteMetaTimer = 0;
/** ข้อความใต้ช่องจดของทุกเล่มในแผง (นับโทเคนเฉพาะเล่มที่เพิ่งพิมพ์) */
function updateNoteMeta(typedId = null) {
    if (!$root) return;
    $root.find('[data-book]').each(function () {
        const id = String($(this).data('book'));
        $(this).find('[data-ref="note-meta"]').text(noteMetaText(id));
        $(this).toggleClass('ayc-on', bookLive(bookOf(id)));
    });
    clearTimeout(noteMetaTimer);
    const b = typedId ? bookOf(typedId) : null;
    if (!b || !b.text.trim() || typeof ctx().getTokenCountAsync !== 'function') return;
    noteMetaTimer = setTimeout(async () => {
        try {
            const t = await ctx().getTokenCountAsync(ctx().substituteParams(b.text.trim()));
            const meta = noteMetaText(typedId);
            $root.find(`[data-book="${typedId}"] [data-ref="note-meta"]`).text(meta.replace(' ตัวอักษร', ` ตัวอักษร ≈ ${t} tokens`));
        } catch { /* ignore */ }
    }, 600);
}

/** แก้ข้อความของเล่ม id · คืน false ถ้าแชทเปลี่ยนไปแล้ว ล็อกอยู่ หรือไม่มีเล่มนี้ */
function setNote(id, text, chatId = null, from = null) {
    if (chatId != null && chatId !== curChatId()) return false; // แชทเปลี่ยนไปแล้ว
    if (noteLock()) return false; // เป็นของแชทอื่น ต้องเลือกก่อน
    const st = chatStore(true);
    if (!st) return false;
    const b = booksOf(true).find(x => x.id === id);
    if (!b) return false;
    b.text = text;
    claimNote(st);
    save('chat');
    applyInjection();
    noteChanged(from, id);
    return true;
}

/** เปลี่ยนชื่อเล่ม · from = 'panel' (กำลังพิมพ์ในแผง ไม่วาดทับ) หรือ 'win' (หน้าต่างลอย) */
function renameBook(id, title, chatId = null, from = null) {
    if (chatId != null && chatId !== curChatId()) return false;
    if (noteLock()) return false;
    const st = chatStore(true);
    if (!st) return false;
    const b = booksOf(true).find(x => x.id === id);
    if (!b) return false;
    b.title = String(title).slice(0, 40);
    claimNote(st);
    save('chat');
    applyInjection();
    noteChanged(from, id);
    return true;
}

/** เลื่อนไปที่ช่องชื่อของเล่มนี้ในแผงแล้วเลือกข้อความไว้ พิมพ์ทับได้เลย */
function focusBookTitle(id) {
    const inp = $root?.find(`[data-book="${id}"] [data-ref="book-title"]`)[0];
    if (!(inp instanceof HTMLInputElement) || inp.readOnly) return;
    inp.scrollIntoView({ block: 'nearest' });
    inp.focus({ preventScroll: true });
    inp.select();
}

/** บรรทัดแรกที่มีข้อความของเล่ม ไว้ดูว่าเล่มไหนจดเรื่องอะไรโดยไม่ต้องเปิด */
function bookPreview(id) {
    const text = String(bookOf(id)?.text ?? '');
    const first = text.split('\n').map(l => l.trim()).find(Boolean) ?? '';
    return first.replace(/^[-*•]\s*/, '').slice(0, 120);
}

/** เพิ่มเล่มใหม่ท้ายลิสต์ · คืน id หรือ null */
function addBook({ title = '', text = '', on = true, folder = '' } = {}) {
    if (!hasChat()) { toastr.warning('ยังไม่ได้เปิดแชท'); return null; }
    if (noteLock()) { toastr.warning('สมุดของแชทนี้ติดมาจากแชทอื่น เลือก “ใช้กับแชทนี้” หรือ “เริ่มสมุดใหม่” ก่อน'); return null; }
    const books = booksOf(true);
    if (books.length >= MAX_BOOKS) { toastr.warning(`มีได้สูงสุด ${MAX_BOOKS} เล่มต่อแชท`); return null; }
    const fid = folder && folderOf(folder) ? folder : '';
    const b = { id: uid(), title, text, on, ...(fid ? { folder: fid } : {}) };
    books.push(b);
    if (fid && isFolderCollapsed(fid)) setFolderCollapsed(fid, false);
    claimNote(chatStore(true));
    save('chat');
    applyInjection();
    noteChanged();
    return b.id;
}

function deleteBook(id) {
    const books = booksOf(true);
    const i = books.findIndex(b => b.id === id);
    if (i < 0 || books.length <= 1) return;
    books.splice(i, 1);
    setBookCollapsed(id, false);
    save('chat');
    applyInjection();
    forgetNoteWin(id);
    noteChanged();
}

function moveBook(id, dir) {
    if (!moveBookInFolder(booksOf(true), id, dir, foldersOf())) return;
    save('chat');
    applyInjection();
    noteChanged();
}

// ───────────────────────── folder mutations & sheets ─────────────────────────

function addFolder(rawName) {
    if (!hasChat()) { toastr.warning('ยังไม่ได้เปิดแชท'); return null; }
    if (noteLock()) { toastr.warning('สมุดของแชทนี้ติดมาจากแชทอื่น เลือก “ใช้กับแชทนี้” หรือ “เริ่มสมุดใหม่” ก่อน'); return null; }
    const name = normalizeFolderName(rawName);
    if (!name) { toastr.warning('ใส่ชื่อโฟลเดอร์ก่อน'); return null; }
    const folders = foldersOf(true);
    if (findFolderByName(folders, name)) { toastr.warning(`มีโฟลเดอร์ “${name}” อยู่แล้ว`); return null; }
    if (folders.length >= MAX_FOLDERS) { toastr.warning(`มีได้สูงสุด ${MAX_FOLDERS} โฟลเดอร์ต่อแชท`); return null; }
    const f = { id: 'f_' + uid(), name };
    folders.push(f);
    claimNote(chatStore(true));
    save('chat');
    noteChanged();
    return f;
}

function ensureFolderByName(rawName) {
    const name = normalizeFolderName(rawName);
    if (!name) return null;
    return findFolderByName(foldersOf(), name) ?? addFolder(name);
}

function renameFolder(id, rawName) {
    if (noteLock()) return false;
    const name = normalizeFolderName(rawName);
    if (!name) { toastr.warning('ใส่ชื่อโฟลเดอร์ก่อน'); return false; }
    const folders = foldersOf(true);
    const f = folders.find(x => x.id === id);
    if (!f) return false;
    const dup = findFolderByName(folders, name);
    if (dup && dup.id !== id) { toastr.warning(`มีโฟลเดอร์ “${name}” อยู่แล้ว`); return false; }
    f.name = name;
    claimNote(chatStore(true));
    save('chat');
    noteChanged();
    return true;
}

function deleteFolder(id) {
    if (noteLock()) return null;
    const res = deleteFolderFromState(booksOf(true), foldersOf(true), id);
    if (!res.removed) return null;
    setFolderCollapsed(id, false);
    if (ui.noteFolder === id) ui.noteFolder = 'all';
    save('chat');
    noteChanged();
    return res;
}

function reorderFolder(id, dir) {
    if (noteLock()) return;
    if (!moveFolder(foldersOf(true), id, dir)) return;
    save('chat');
    noteChanged();
}

function setBookFolder(id, folderId) {
    if (noteLock()) return false;
    const st = chatStore(true);
    if (!st) return false;
    const b = booksOf(true).find(x => x.id === id);
    if (!b) return false;
    const fid = folderId && folderOf(folderId) ? folderId : '';
    if (fid) b.folder = fid;
    else delete b.folder;
    if (fid && isFolderCollapsed(fid)) setFolderCollapsed(fid, false);
    claimNote(st);
    save('chat');
    noteChanged();
    return true;
}

function setFolderBooksOn(folderId, on) {
    if (noteLock()) return 0;
    const folders = foldersOf();
    const books = booksOf(true);
    let n = 0;
    for (const b of books) {
        if (resolveBookFolderId(b, folders) === folderId && b.on !== !!on) {
            b.on = !!on;
            n++;
        }
    }
    if (!n) return 0;
    save('chat');
    applyInjection();
    noteChanged();
    return n;
}

async function promptCreateFolder(assignBookId = null) {
    const name = await promptBox({
        title: 'สร้างโฟลเดอร์ใหม่',
        placeholder: 'เช่น ตัวละคร, ไทม์ไลน์, กฎโลก, ฉากนี้',
        ok: 'สร้าง',
    });
    if (name === null) return null;
    const f = addFolder(name);
    if (!f) return null;
    if (assignBookId) {
        setBookFolder(assignBookId, f.id);
        toastr.success(`ย้ายไปโฟลเดอร์ “${f.name}” แล้ว`, '', { timeOut: 1600 });
    } else {
        if (ui.noteFolder !== 'all') { ui.noteFolder = f.id; render(); }
        toastr.success(`สร้างโฟลเดอร์ “${f.name}” แล้ว`, '', { timeOut: 1600 });
    }
    return f;
}

async function openMoveToFolderSheet(id) {
    const b = bookOf(id);
    if (!b || noteLock()) return;
    const folders = foldersOf();
    const curId = resolveBookFolderId(b, folders);
    const items = [
        ...folders.map(f => ({
            value: 'f:' + f.id,
            label: f.name,
            icon: curId === f.id ? 'fa-check' : 'fa-folder',
            hint: curId === f.id ? 'อยู่ที่นี่แล้ว' : '',
        })),
        { value: 'none', label: 'ไม่มีโฟลเดอร์', icon: !curId ? 'fa-check' : 'fa-inbox', hint: !curId ? 'อยู่ที่นี่แล้ว' : '' },
        '-',
        { value: 'new', label: 'สร้างโฟลเดอร์ใหม่แล้วใส่เลย', icon: 'fa-folder-plus', disabled: folders.length >= MAX_FOLDERS },
    ];
    const choice = await actionSheet({ title: 'ย้ายเข้าโฟลเดอร์', sub: bookTitle(b), items });
    if (!choice) return;
    if (choice === 'new') {
        await promptCreateFolder(id);
    } else if (choice === 'none') {
        if (curId) {
            setBookFolder(id, '');
            toastr.success('ย้ายออกนอกโฟลเดอร์แล้ว', '', { timeOut: 1500 });
        }
    } else if (choice.startsWith('f:')) {
        const fid = choice.slice(2);
        const f = folderOf(fid);
        if (f && fid !== curId) {
            setBookFolder(id, fid);
            toastr.success(`ย้ายไปโฟลเดอร์ “${f.name}” แล้ว`, '', { timeOut: 1500 });
        }
    }
}

async function openFolderMoreSheet(fid) {
    const f = folderOf(fid);
    if (!f || noteLock()) return;
    const folders = foldersOf();
    const books = booksOf();
    const idx = folders.findIndex(x => x.id === fid);
    const inFolder = books.filter(b => resolveBookFolderId(b, folders) === fid);
    const hasOff = inFolder.some(b => !b.on);
    const hasOn = inFolder.some(b => b.on);
    const choice = await actionSheet({
        title: f.name,
        sub: inFolder.length ? `โฟลเดอร์ · ${inFolder.length} เล่ม` : 'โฟลเดอร์ว่าง',
        items: [
            { value: 'add', label: 'เพิ่มสมุดในโฟลเดอร์นี้', icon: 'fa-plus', disabled: books.length >= MAX_BOOKS },
            { value: 'rename', label: 'เปลี่ยนชื่อโฟลเดอร์', icon: 'fa-pen' },
            ...(hasOff ? [{ value: 'all-on', label: 'เปิดส่งทุกเล่มในโฟลเดอร์', icon: 'fa-toggle-on' }] : []),
            ...(hasOn ? [{ value: 'all-off', label: 'หยุดส่งทุกเล่มในโฟลเดอร์', icon: 'fa-toggle-off' }] : []),
            ...(folders.length > 1 ? [
                { value: 'up', label: 'เลื่อนขึ้น', icon: 'fa-arrow-up', disabled: idx <= 0 },
                { value: 'down', label: 'เลื่อนลง', icon: 'fa-arrow-down', disabled: idx >= folders.length - 1 },
            ] : []),
            '-',
            { value: 'delete', label: 'ลบโฟลเดอร์', icon: 'fa-trash-can', danger: true, hint: 'สมุดจดข้างในไม่หาย จะย้ายออกมานอกโฟลเดอร์' },
        ],
    });
    if (choice === 'add') {
        const nid = addBook({ folder: fid });
        if (nid) { render(); requestAnimationFrame(() => focusBookTitle(nid)); }
    } else if (choice === 'rename') {
        const name = await promptBox({ title: 'เปลี่ยนชื่อโฟลเดอร์', value: f.name, placeholder: 'ชื่อโฟลเดอร์', ok: 'บันทึก' });
        if (name !== null && renameFolder(fid, name)) {
            toastr.success('เปลี่ยนชื่อโฟลเดอร์แล้ว', '', { timeOut: 1400 });
        }
    } else if (choice === 'all-on' || choice === 'all-off') {
        const on = choice === 'all-on';
        const n = setFolderBooksOn(fid, on);
        if (n) toastr.info(`${on ? 'เปิดส่ง' : 'หยุดส่ง'} ${n} เล่มใน “${f.name}” แล้ว`, '', { timeOut: 1800 });
    } else if (choice === 'up' || choice === 'down') {
        reorderFolder(fid, choice === 'up' ? -1 : 1);
    } else if (choice === 'delete') {
        const text = inFolder.length
            ? `สมุดจดทั้ง ${inFolder.length} เล่มข้างในจะไม่หาย แค่ย้ายไปอยู่ใน “ไม่มีโฟลเดอร์”`
            : 'โฟลเดอร์ว่างนี้จะถูกลบออก';
        if (!(await confirmBox({ title: `ลบโฟลเดอร์ “${f.name}”?`, text, ok: 'ลบ', danger: true }))) return;
        const res = deleteFolder(fid);
        if (res) toastr.info(`ลบโฟลเดอร์ “${f.name}” แล้ว${res.movedCount ? ` (ย้าย ${res.movedCount} เล่มออกนอกโฟลเดอร์)` : ''}`, '', { timeOut: 2000 });
    }
}

/** ใช้สมุดจดที่ติดมากับแชทนี้ต่อ (ย้ายเจ้าของมาเป็นแชทนี้ ทุกเล่ม) */
function adoptNote() {
    const st = chatStore(false);
    if (!st) return;
    claimNote(st);
    save('chat');
    applyInjection();
    noteChanged();
    toastr.success('สมุดจดเป็นของแชทนี้แล้ว จะถูกส่งตั้งแต่เทิร์นถัดไป', '', { timeOut: 2000 });
}

/** ทิ้งสมุดจดที่ติดมา (ทุกเล่มและโฟลเดอร์) แล้วเริ่มสมุดว่างของแชทนี้ */
async function freshNote() {
    const msg = 'ข้อความทุกเล่มและโฟลเดอร์ที่ติดมาจากแชทอื่นจะถูกลบออกจากแชทนี้ (แชทต้นทางไม่เป็นอะไร)';
    const ok = await (($root && !$root.hasClass('ayc-hidden'))
        ? confirmBox({ title: 'เริ่มสมุดใหม่?', text: msg, ok: 'เริ่มใหม่', danger: true })
        : Promise.resolve(window.confirm(`เริ่มสมุดใหม่? ${msg}`)));
    if (!ok) return;
    const st = chatStore(false);
    if (!st) return;
    st.books = [{ id: MAIN_BOOK, title: '', text: '', on: true }];
    st.folders = [];
    ui.noteFolder = 'all';
    claimNote(st);
    save('chat');
    applyInjection();
    noteChanged();
}

function setNoteOn(id, on) {
    if (noteLock()) return;
    const st = chatStore(true);
    if (!st) return;
    const b = booksOf(true).find(x => x.id === id);
    if (!b) return;
    b.on = !!on;
    save('chat');
    applyInjection();
    noteChanged();
}

/** ข้อความสั้นใต้สมุดจด: ยาวเท่าไร ถูกส่งไหม */
function noteMetaText(id) {
    const b = bookOf(id);
    const len = String(b?.text ?? '').trim().length;
    const where = noteLock() ? 'ล็อกอยู่ ไม่ถูกส่ง' : !settings().enabled ? 'ส่วนขยายปิดอยู่ ไม่ถูกส่ง'
        : !b?.on ? 'ปิดการส่งไว้ (ข้อความยังอยู่)' : len ? `ส่งทุกเทิร์น · ความลึก ${Number(settings().noteDepth)}` : 'ว่าง ไม่มีอะไรถูกส่ง';
    return `${len.toLocaleString()} ตัวอักษร · ${where}`;
}

/** สมุดจดเปลี่ยน: อัปเดตทั้งแผงและหน้าต่างลอย ยกเว้นช่องที่กำลังพิมพ์อยู่ (from) */
function noteChanged(from = null, id = null) {
    renderNoteWin(); // หน้าต่างไม่วาดทับช่องที่กำลังพิมพ์เอง และหน้าต่างของเล่มอื่นต้องเห็นสถานะส่งใหม่
    if ($root && !$root.hasClass('ayc-hidden')) {
        if (from === 'panel') { updateNoteMeta(id); renderStatus(); }
        else render();
    }
    updateWandBadge();
}

function makeSortable($body, scope) {
    if (ui.query || typeof $.fn.sortable !== 'function') return;
    $body.find('[data-ref="sortable"]').sortable({
        handle: '.ayc-grip',
        axis: 'y',
        tolerance: 'pointer',
        placeholder: 'ayc-card-placeholder',
        update: function () {
            const order = $(this).children('.ayc-card').map((_, el) => String($(el).data('id'))).get();
            const cur = list(scope);
            cur.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
            save(scope);
            applyInjection();
        },
    });
}

function tagsHtml(x) {
    const br = normBossRole(x.bossRole);
    const bossLabel = br === ROLE.USER ? 'Last Boss · User' : br === ROLE.SYSTEM ? 'Last Boss · System' : 'Last Boss';
    return [
        x.lastBoss ? `<span class="ayc-tag ayc-tag-boss">${icon('fa-crown')}${bossLabel}</span>` : '',
        x.once ? `<span class="ayc-tag ayc-tag-once">${icon('fa-bolt')}ครั้งเดียว</span>` : '',
        x.group ? `<span class="ayc-tag">${icon('fa-circle-half-stroke')}${esc(x.group)}</span>` : '',
    ].join('');
}

function itemCard(scope, it) {
    return `
<div class="ayc-card ${it.enabled ? 'ayc-on' : ''} ${it.once ? 'ayc-once' : ''} ${it.lastBoss ? 'ayc-boss' : ''} ${ui.expanded.has(it.id) ? 'ayc-expanded' : ''}" data-scope="${scope}" data-id="${esc(it.id)}">
  <span class="ayc-grip" title="ลากเพื่อเรียง">${icon('fa-grip-vertical')}</span>
  <div class="ayc-card-main" data-act="expand">
    <div class="ayc-card-top"><span class="ayc-card-title">${esc(it.title || '(ไม่มีชื่อ)')}</span>${tagsHtml(it)}</div>
    <div class="ayc-card-text">${esc(it.text)}</div>
  </div>
  ${switchHtml(it.enabled, '', it.enabled ? 'ปิดคำสั่งนี้' : 'เปิดคำสั่งนี้')}
  <button class="ayc-icon ayc-more" data-act="more" title="ตัวเลือก" aria-label="ตัวเลือก">${icon('fa-ellipsis-vertical')}</button>
</div>`;
}

function viewLibrary() {
    const entries = libEntries().filter(e => (ui.cat === 'all' || e.cat === ui.cat) && matches(e));
    if (!entries.length) return emptyState('fa-magnifying-glass', 'ไม่พบแม่แบบ', '');
    const botOk = hasBot();
    const chatOk = hasChat();
    const gSrc = new Map(list('global').map(x => [x.src, x]));
    const bSrc = new Map(list('bot').map(x => [x.src, x]));
    const cSrc = new Map(list('chat').map(x => [x.src, x]));

    const groups = [];
    if (ui.cat === 'all') {
        for (const id of ['mine', ...CATEGORIES.map(c => c.id)]) {
            const g = entries.filter(e => e.cat === id);
            if (g.length) groups.push({ id, items: g });
        }
    } else {
        groups.push({ id: ui.cat, items: entries });
    }

    const addBtn = (scope, inList, disabled) => {
        const label = SCOPE_LABEL[scope];
        if (!inList) {
            return `<button class="ayc-add" data-add="${scope}" ${disabled ? 'disabled' : ''} title="เพิ่มเข้า ${label} และเปิดทันที">${icon('fa-plus')}${label}</button>`;
        }
        const on = inList.enabled;
        return `<button class="ayc-add ayc-in ${on ? 'ayc-in-on' : ''}" data-add="${scope}" ${disabled ? 'disabled' : ''} aria-pressed="${on}"
            title="${on ? `เปิดอยู่ใน ${label} · แตะเพื่อปิด` : `อยู่ใน ${label} แต่ปิดอยู่ · แตะเพื่อเปิด`}">${icon(on ? 'fa-toggle-on' : 'fa-toggle-off')}${label}<small>${on ? 'เปิดอยู่' : 'ปิดอยู่'}</small></button>`;
    };

    return groups.map(g => {
        const c = catLabel(g.id);
        const head = `<h3 class="ayc-h">${icon(c.icon)} ${esc(c.label)} <small>${g.items.length}</small></h3>`;
        const cards = g.items.map(e => `
<div class="ayc-lib ${ui.expanded.has(e.key) ? 'ayc-expanded' : ''} ${gSrc.get(e.key)?.enabled || bSrc.get(e.key)?.enabled || cSrc.get(e.key)?.enabled ? 'ayc-on' : ''}" data-key="${esc(e.key)}">
  <div class="ayc-lib-main" data-act="expand">
    <div class="ayc-card-top"><span class="ayc-card-title">${esc(e.title)}</span>${tagsHtml(e)}</div>
    ${e.desc ? `<div class="ayc-lib-desc">${esc(e.desc)}</div>` : ''}
    <div class="ayc-card-text ayc-mono">${esc(e.text)}</div>
  </div>
  <div class="ayc-lib-actions">
    ${addBtn('global', gSrc.get(e.key), false)}
    ${addBtn('bot', bSrc.get(e.key), !botOk)}
    ${addBtn('chat', cSrc.get(e.key), !chatOk)}
    ${e.mine ? `<button class="ayc-icon ayc-more" data-act="lib-more" title="ตัวเลือก" aria-label="ตัวเลือก">${icon('fa-ellipsis-vertical')}</button>` : ''}
  </div>
</div>`).join('');
        return head + `<div class="ayc-grid">${cards}</div>`;
    }).join('');
}

function emptyState(ic, title, text, showLibLink = false) {
    return `
<div class="ayc-empty">
  <div class="ayc-empty-icon">${icon(ic)}</div>
  <div class="ayc-empty-title">${esc(title)}</div>
  ${text ? `<div class="ayc-empty-text">${esc(text)}</div>` : ''}
  ${showLibLink ? `<button class="ayc-btn ayc-primary" data-tab="lib">${icon('fa-book-bookmark')}เปิดคลังสำเร็จรูป</button>` : ''}
</div>`;
}

// ───────────────────────── settings tab ─────────────────────────

const POS_OPTIONS = [
    { v: POS.IN_CHAT, tag: '@ ความลึก', label: 'ในแชท ตามความลึก', hint: 'แนะนำ · แทรกระหว่างข้อความในแชท นับจากข้อความล่าสุดขึ้นไป' },
    { v: POS.AFTER_PHI, tag: 'หลัง PHI', label: 'ท้ายสุด (หลัง PHI)', hint: 'Chat Completion · แทรกหลัง Post-History Instructions และก่อน prefill ไม่กระทบ Prompt Cache ช่วงบน (หรือติ๊ก Last Boss แยกรายข้อแทนได้)' },
    { v: POS.IN_PROMPT, tag: 'หลัง', label: 'ต่อท้าย prompt หลัก', hint: 'อยู่ไกลจากข้อความล่าสุด โมเดลอาจให้น้ำหนักน้อยกว่า' },
    { v: POS.BEFORE_PROMPT, tag: 'ก่อน', label: 'ก่อน prompt หลัก', hint: 'อยู่บนสุดของ prompt' },
];

function viewSettings() {
    const s = settings();
    const pos = Number(s.position);
    return `
<h3 class="ayc-h">${icon('fa-location-crosshairs')} ตำแหน่งที่แทรก</h3>
<div class="ayc-card-plain">
  <div class="ayc-poslist">${POS_OPTIONS.map(o => `
    <button class="ayc-pos ${pos === o.v ? 'ayc-on' : ''}" data-set="position" data-v="${o.v}">
      <span class="ayc-pos-tag">${esc(o.tag)}</span><span class="ayc-grow"><b>${esc(o.label)}</b><small>${esc(o.hint)}</small></span>
    </button>`).join('')}</div>
  <div class="ayc-setrow ${pos === POS.IN_CHAT ? '' : 'ayc-disabled'}">
    <div class="ayc-grow"><b>ความลึก (depth)</b><small>0 = หลังข้อความล่าสุด แรงสุดแต่บอทอาจตอบสนองคำสั่งตรงๆ · 2–4 สมดุลที่สุด · ลึกเกิน 6 เริ่มลืม</small></div>
    <div class="ayc-stepper">
      <button class="ayc-icon" data-step="-1" aria-label="ลด" ${pos !== POS.IN_CHAT ? 'disabled' : ''}>${icon('fa-minus')}</button>
      <input class="ayc-input ayc-num" type="number" data-s="depth" min="0" max="50" value="${Number(s.depth)}" inputmode="numeric" ${pos !== POS.IN_CHAT ? 'disabled' : ''}>
      <button class="ayc-icon" data-step="1" aria-label="เพิ่ม" ${pos !== POS.IN_CHAT ? 'disabled' : ''}>${icon('fa-plus')}</button>
    </div>
  </div>
  <div class="ayc-setrow ayc-setcol">
    <div><b>ส่งในนาม (role)</b></div>
    <div class="ayc-seg ayc-seg3">${[[ROLE.SYSTEM, 'System'], [ROLE.USER, 'User'], [ROLE.ASSISTANT, 'Assistant']].map(([v, l]) =>
        `<button class="ayc-segbtn ${Number(s.role) === v ? 'ayc-on' : ''}" data-set="role" data-v="${v}">${l}</button>`).join('')}</div>
  </div>
</div>

<h3 class="ayc-h">${icon('fa-quote-left')} แม่แบบห่อคำสั่ง <small><code>{{list}}</code> คือที่วางรายการ</small></h3>
<div class="ayc-card-plain">
  <textarea class="ayc-input ayc-mono-input" data-s="template" rows="4">${esc(s.template)}</textarea>
  <button class="ayc-link" data-act="tpl-reset">${icon('fa-rotate-left')} คืนค่าแม่แบบเริ่มต้น</button>
</div>

<h3 class="ayc-h">${icon('fa-feather-pointed')} สมุดจด <small>ส่งแยกจากคำสั่ง ในแชทตามความลึก role เดียวกับคำสั่ง</small></h3>
<div class="ayc-card-plain">
  <div class="ayc-setrow">
    <div class="ayc-grow"><b>ความลึก (depth)</b><small>ค่าเริ่มต้น 4 · ข้อมูลอ้างอิงไม่ต้องอยู่ใกล้ข้อความล่าสุดเท่าคำสั่ง</small></div>
    <div class="ayc-stepper">
      <button class="ayc-icon" data-step="-1" data-step-key="noteDepth" aria-label="ลด">${icon('fa-minus')}</button>
      <input class="ayc-input ayc-num" type="number" data-s="noteDepth" min="0" max="50" value="${Number(s.noteDepth)}" inputmode="numeric">
      <button class="ayc-icon" data-step="1" data-step-key="noteDepth" aria-label="เพิ่ม">${icon('fa-plus')}</button>
    </div>
  </div>
  <label class="ayc-label">แม่แบบห่อสมุดจด <small><code>{{note}}</code> คือที่วางข้อความ</small></label>
  <textarea class="ayc-input ayc-mono-input" data-s="noteTemplate" rows="4">${esc(s.noteTemplate)}</textarea>
  <button class="ayc-link" data-act="note-tpl-reset">${icon('fa-rotate-left')} คืนค่าแม่แบบเริ่มต้น</button>
</div>

<h3 class="ayc-h">${icon('fa-sliders')} การทำงาน</h3>
<div class="ayc-card-plain">
  <div class="ayc-setrow">
    <div class="ayc-grow"><b>${icon('fa-bolt', 'ayc-ic-once')} แจ้งเมื่อคำสั่งใช้ครั้งเดียวมีผลแล้ว</b><small>ป๊อบอัพเล็กๆ หลังบอทตอบ บอกว่าคำสั่งไหนถูกปิดไปแล้ว แตะที่ป๊อบอัพเพื่อเปิดกลับมาก่อน swipe ได้</small></div>
    ${switchHtml(s.onceNotice, 'data-s="onceNotice"')}
  </div>
  <div class="ayc-setrow">
    <div class="ayc-grow"><b>${icon('fa-ghost')} ไม่ส่งตอน generate เบื้องหลัง</b><small>กัน OOC ปนเข้า quiet prompt ของ extension อื่น เช่น งานสรุปความจำ</small></div>
    ${switchHtml(s.skipQuiet, 'data-s="skipQuiet"')}
  </div>
</div>

<h3 class="ayc-h" data-ref="launch-head">${icon('fa-circle-dot')} ปุ่มลอย <small>ตัวเลขบนปุ่ม = คำสั่งที่มีผลอยู่ตอนนี้</small></h3>
<div class="ayc-card-plain">
  <div class="ayc-setrow">
    <div class="ayc-grow"><b>${icon('fa-hand-pointer')} แสดงปุ่มลอยบนจอ</b><small>แตะเพื่อเปิดแผง · ลากไปวางตรงไหนก็ได้ · กดค้างเพื่อแต่งปุ่ม · เก็บเข้า Quick Dock ได้</small></div>
    ${switchHtml(s.launcher, 'data-s="launcher"')}
  </div>
  <details class="ayc-lookbox" data-ref="look-details" ${ui.lookOpen ? 'open' : ''}>
    <summary>${icon('fa-paintbrush')} แต่งหน้าตาปุ่ม</summary>
    ${safeLookHtml()}
  </details>
  <div class="ayc-row ayc-mt">
    <button class="ayc-btn" data-act="launch-resetpos">${icon('fa-crosshairs')} รีเซ็ตตำแหน่ง</button>
    <button class="ayc-btn" data-act="look-reset">${icon('fa-rotate-left')} หน้าตาแบบเดิม</button>
  </div>
</div>

<h3 class="ayc-h">${icon('fa-palette')} หน้าตาแผง</h3>
<div class="ayc-card-plain">
  <div class="ayc-seg ayc-seg3">${SCHEMES.map(([k, ic, l]) =>
        `<button class="ayc-segbtn ${s.scheme === k ? 'ayc-on' : ''}" data-set="scheme" data-v="${k}">${icon(ic)} ${l}</button>`).join('')}</div>
  <div class="ayc-hint">ตามธีม = ใช้สีจากธีม ST ที่ใช้อยู่ (สีเน้นมาจาก Quote Color) · สว่าง/มืด = พื้นสว่างหรือมืดของแผงเอง ไม่ว่าธีมจะเป็นแบบไหน แต่ยังใช้สีเน้นของธีม · มืดปรับมาสำหรับเล่นในห้องมืด: ตัวอักษรไม่ขาวจ้า ขอบจาง ช่องพิมพ์มืด สีเน้นนุ่มลง · สลับเร็ว ๆ ได้ที่ปุ่ม ${icon('fa-palette')} บนหัวแผง</div>
</div>

<h3 class="ayc-h">${icon('fa-box-archive')} สำรอง / ย้ายเครื่อง <small>คำสั่ง คลัง และสมุดจด</small></h3>
<div class="ayc-card-plain">
  <div class="ayc-row">
    <button class="ayc-btn" data-act="export">${icon('fa-file-export')} ส่งออก</button>
    <button class="ayc-btn" data-act="import">${icon('fa-file-import')} นำเข้า</button>
  </div>
  <div class="ayc-hint">เลือกได้ว่าจะเอาอะไรไปบ้าง: ลิสต์ทุกแชท · คำสั่งเฉพาะบอท · คลังของฉัน · คำสั่งเฉพาะแชทนี้ · สมุดจดของแชทนี้ (ทุกเล่ม) ได้ไฟล์ JSON ไฟล์เดียว ไปกดนำเข้าในเครื่องใหม่ได้เลย ไม่ต้องสร้างใหม่ · นำเข้าแบบเพิ่มต่อ ไม่ลบของเดิม ของที่ซ้ำถูกข้าม · คำสั่งแชทนี้และสมุดจดลงแชทที่เปิดอยู่ตอนนำเข้า</div>
</div>

<h3 class="ayc-h">${icon('fa-code-branch')} เวอร์ชัน</h3>
<div class="ayc-card-plain">
  <div class="ayc-verline">ที่รันอยู่: <b>v${VERSION}</b> <span data-ayc-remote>${remoteHtml()}</span></div>
  <div class="ayc-row">
    <button class="ayc-btn" data-act="vcheck">${icon('fa-magnifying-glass')} ตรวจเวอร์ชัน</button>
    <button class="ayc-btn ${isStale() ? 'ayc-primary' : ''}" data-act="reload">${icon('fa-rotate')} โหลดเวอร์ชันล่าสุด</button>
  </div>
  <div class="ayc-hint">หลังกด Update ใน ST แล้ว เบราว์เซอร์ (โดยเฉพาะมือถือและเว็บแอปบนหน้าจอโฮม) มักยังใช้ไฟล์เก่าที่จำไว้ ปุ่มนี้ดึงไฟล์ใหม่ทั้งหมดแล้วโหลดหน้าใหม่ให้</div>
</div>`;
}

function bindSettingsView() {
    const s = () => settings();
    const after = () => { ctx().saveSettingsDebounced(); applyInjection(); renderStatus(); renderNoteWin(); };

    $root.on('click', '[data-set]', function () {
        const k = String($(this).data('set'));
        const raw = String($(this).data('v'));
        s()[k] = k === 'scheme' ? raw : Number(raw);
        after();
        render();
    });
    $root.on('click', '[data-step]', function () {
        const key = String($(this).data('step-key') || 'depth');
        const v = Math.max(0, Math.min(50, Number(s()[key]) + Number($(this).data('step'))));
        s()[key] = v;
        $root.find(`[data-s="${key}"]`).val(v);
        after();
    });
    $root.on('change input', '.ayc-body [data-s]', function (e) {
        const k = String($(this).data('s'));
        if ((k === 'template' || k === 'noteTemplate') && e.type === 'change') return;
        let v = this.type === 'checkbox' ? this.checked : $(this).val();
        if (k === 'depth' || k === 'noteDepth') {
            if (e.type === 'input' && v === '') return;
            v = Math.max(0, Math.min(50, parseInt(v) || 0));
        }
        s()[k] = v;
        after();
        if (k === 'launcher') { renderLauncher(); syncDrawer(); }
    });
    $root.on('click', '[data-act="launch-resetpos"]', () => {
        resetLauncherPos();
        syncDrawer();
        render();
        toastr.success('ย้ายปุ่มลอยกลับที่เดิมแล้ว', '', { timeOut: 1400 });
    });
    $root.on('click', '[data-act="look-reset"]', () => {
        resetLook();
        render();
        toastr.success('ปุ่มลอยกลับเป็นหน้าตาเดิมแล้ว', '', { timeOut: 1400 });
    });
    $root.on('click', '[data-act="tpl-reset"]', () => {
        s().template = DEFAULT_TEMPLATE;
        $root.find('[data-s="template"]').val(DEFAULT_TEMPLATE);
        after();
        toastr.success('คืนค่าแม่แบบแล้ว', '', { timeOut: 1400 });
    });
    $root.on('click', '[data-act="note-tpl-reset"]', () => {
        s().noteTemplate = DEFAULT_NOTE_TEMPLATE;
        $root.find('[data-s="noteTemplate"]').val(DEFAULT_NOTE_TEMPLATE);
        after();
        toastr.success('คืนค่าแม่แบบแล้ว', '', { timeOut: 1400 });
    });
    $root.on('click', '[data-act="export"]', function () {
        exportData(this.dataset.only ? new Set(String(this.dataset.only).split(',')) : null);
    });
    $root.on('click', '[data-act="import"]', pickBackupFile);
    $root.on('click', '[data-act="vcheck"]', async () => {
        const remote = await checkForNewVersion(true);
        if (!remote) toastr.warning('อ่านเวอร์ชันบนเซิร์ฟเวอร์ไม่ได้');
        else if (!newer(remote, VERSION)) toastr.success(`รัน v${VERSION} อยู่ ตรงกับที่ติดตั้งไว้แล้ว`);
        else toastr.info(`ติดตั้งไว้ v${remote} แต่หน้านี้รัน v${VERSION} กด “โหลดเวอร์ชันล่าสุด”`);
        render();
    });
    $root.on('click', '[data-act="reload"]', reloadWithFreshFiles);
}

// ───────────────────────── editor / preview sheets ─────────────────────────

function openEditor(target) {
    const s = settings();
    let data = { title: '', text: '', once: false, lastBoss: false, bossRole: null, group: '' };
    const scope = target.scope || 'global';
    if (target.mode === 'item' && target.id) {
        const it = list(target.scope).find(x => x.id === target.id);
        if (it) data = it;
    } else if (target.mode === 'lib' && target.id) {
        const t = s.myLibrary.find(x => x.id === target.id);
        if (t) data = t;
    }
    const isNew = !target.id;
    const isLib = target.mode === 'lib';
    const title = isLib ? (isNew ? 'สร้างแม่แบบในคลัง' : 'แก้แม่แบบ') : (isNew ? 'เพิ่มคำสั่ง' : 'แก้คำสั่ง');
    const groups = [...new Set([...list('global'), ...list('bot'), ...list('chat'), ...s.myLibrary, ...STARTERS].map(x => x.group).filter(Boolean))];
    const bot = currentBot();
    const botOk = !!bot;
    const chatOk = hasChat();
    const isBoss = !!data.lastBoss;
    const bossRole = normBossRole(data.bossRole);
    let pickedScope = scope === 'chat' && chatOk ? 'chat' : scope === 'bot' && botOk ? 'bot' : 'global';

    const body = `
<label class="ayc-label">ชื่อ <small>ไว้ดูเอง ไม่ถูกส่งให้โมเดล</small></label>
<input class="ayc-input" type="text" data-f="title" maxlength="80" value="${esc(data.title)}" placeholder="เช่น ห้ามพูดแทนผู้เล่น">
<label class="ayc-label">คำสั่ง <small>ข้อความที่ส่งให้โมเดล · ใช้ {{char}} {{user}} ได้</small></label>
<textarea class="ayc-input ayc-mono-input" data-f="text" rows="5" placeholder="Never write {{user}}'s actions…">${esc(data.text)}</textarea>
${!isLib && isNew ? `
<label class="ayc-label">เก็บไว้ที่${bot ? ` <small>บอทนี้: ${esc(bot.name)}</small>` : ''}</label>
<div class="ayc-seg ayc-seg3" data-ref="scope-seg">
  <button type="button" class="ayc-segbtn ${pickedScope === 'global' ? 'ayc-on' : ''}" data-scope-pick="global">${icon('fa-earth-asia')} ทุกแชท</button>
  <button type="button" class="ayc-segbtn ${pickedScope === 'bot' ? 'ayc-on' : ''}" data-scope-pick="bot" ${botOk ? '' : 'disabled'}>${icon('fa-robot')} บอทนี้</button>
  <button type="button" class="ayc-segbtn ${pickedScope === 'chat' ? 'ayc-on' : ''}" data-scope-pick="chat" ${chatOk ? '' : 'disabled'}>${icon('fa-comment-dots')} แชทนี้</button>
</div>` : ''}
<div class="ayc-card-plain ayc-mt">
  <div class="ayc-setrow">
    <div class="ayc-grow"><b>${icon('fa-crown', 'ayc-ic-boss')} Last Boss</b><small>ทำงานเฉพาะข้อนี้ · ส่งท้ายสุดหลัง PHI และก่อน prefill คงรูปแบบบรรทัดเดิม ไม่ห่อ [OOC] (Chat Completion)</small></div>
    ${switchHtml(isBoss, 'data-f="lastBoss"')}
  </div>
  <div class="ayc-setrow ayc-setcol" data-ref="boss-role-row" ${isBoss ? '' : 'hidden'}>
    <div><b>ส่ง Last Boss ในนาม (role)</b><small>เลือก User ถ้าโมเดลเมินคำสั่ง System ที่ขัดกับพรีเซ็ตเดิม</small></div>
    <div class="ayc-seg ayc-seg3">
      <button type="button" class="ayc-segbtn ${bossRole === null ? 'ayc-on' : ''}" data-boss-role="">ตามตั้งค่า</button>
      <button type="button" class="ayc-segbtn ${bossRole === ROLE.SYSTEM ? 'ayc-on' : ''}" data-boss-role="${ROLE.SYSTEM}">System</button>
      <button type="button" class="ayc-segbtn ${bossRole === ROLE.USER ? 'ayc-on' : ''}" data-boss-role="${ROLE.USER}">User</button>
    </div>
  </div>
  <div class="ayc-setrow">
    <div class="ayc-grow"><b>${icon('fa-bolt', 'ayc-ic-once')} ใช้ครั้งเดียว</b><small>ปิดเองหลังบอทตอบ 1 ข้อความ เหมาะกับข้ามเวลา เปลี่ยนฉาก หักมุม</small></div>
    ${switchHtml(data.once, 'data-f="once"')}
  </div>
  ${!isLib ? `<div class="ayc-setrow">
    <div class="ayc-grow"><b>${icon('fa-book-bookmark')} บันทึกเป็นแม่แบบในคลังด้วย</b><small>เก็บไว้ใช้กับแชทอื่นภายหลัง</small></div>
    ${switchHtml(false, 'data-f="toLib"')}
  </div>` : ''}
</div>
<label class="ayc-label">กลุ่ม <small>ไม่บังคับ · คำสั่งกลุ่มเดียวกันเปิดได้ทีละอัน</small></label>
<input class="ayc-input" type="text" data-f="group" list="ayc-groups" maxlength="30" value="${esc(data.group)}" placeholder="เช่น length, pace, pov">
<datalist id="ayc-groups">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist>`;

    const foot = `<button class="ayc-btn" data-x>ยกเลิก</button>
<button class="ayc-btn ayc-primary" data-act="editor-save">${icon('fa-check')} บันทึก</button>`;

    const { $l, close } = formSheet(title, isLib ? 'fa-book-bookmark' : 'fa-pen-to-square', body, foot);
    let pickedBossRole = bossRole;
    $l.on('click', '[data-scope-pick]', function () {
        if (this.disabled) return;
        pickedScope = String($(this).data('scope-pick'));
        $l.find('[data-scope-pick]').removeClass('ayc-on');
        $(this).addClass('ayc-on');
    });
    $l.on('change', '[data-f="lastBoss"]', function () {
        $l.find('[data-ref="boss-role-row"]').prop('hidden', !this.checked);
    });
    $l.on('click', '[data-boss-role]', function () {
        pickedBossRole = normBossRole($(this).attr('data-boss-role'));
        $l.find('[data-boss-role]').removeClass('ayc-on');
        $(this).addClass('ayc-on');
    });
    $l.on('click', '[data-act="editor-save"]', () => { if (saveEditor($l, target, pickedScope, pickedBossRole)) close(); });
    setTimeout(() => $l.find(isNew ? '[data-f="title"]' : '[data-f="text"]').trigger('focus'), 60);
}

function saveEditor($l, t, pickedScope, pickedBossRole) {
    const val = (f) => $l.find(`[data-f="${f}"]`);
    const title = String(val('title').val() || '').trim();
    const text = String(val('text').val() || '').trim();
    const once = val('once').is(':checked');
    const lastBoss = val('lastBoss').is(':checked');
    const bossRole = lastBoss ? normBossRole(pickedBossRole) : null;
    const group = String(val('group').val() || '').trim();
    if (!text) { toastr.warning('ใส่ข้อความคำสั่งก่อน'); return false; }
    const finalTitle = title || text.slice(0, 40) + (text.length > 40 ? '…' : '');
    const s = settings();

    if (t.mode === 'lib') {
        if (t.id) {
            const x = s.myLibrary.find(y => y.id === t.id);
            if (x) Object.assign(x, { title: finalTitle, text, once, lastBoss, bossRole, group });
        } else {
            s.myLibrary.unshift({ id: uid(), title: finalTitle, text, once, lastBoss, bossRole, group });
        }
        save('lib');
    } else {
        let libId = null;
        if (val('toLib').is(':checked')) {
            libId = uid();
            s.myLibrary.unshift({ id: libId, title: finalTitle, text, once, lastBoss, bossRole, group });
            save('lib');
        }
        if (t.id) {
            const it = list(t.scope).find(x => x.id === t.id);
            if (it) {
                Object.assign(it, { title: finalTitle, text, once, lastBoss, bossRole, group });
                if (libId) it.src = 'm:' + libId;
                save(t.scope);
                applyInjection();
            }
        } else {
            const item = { id: uid(), title: finalTitle, text, enabled: true, once, lastBoss, bossRole, group, src: libId ? 'm:' + libId : '' };
            if (!addItem(pickedScope, item)) return false;
            ui.tab = pickedScope;
            settings().lastTab = pickedScope;
        }
    }
    render();
    return true;
}

async function openPreviewSheet() {
    const s = settings();
    const c = ctx();
    const sub = (t) => (t ? (typeof c.substituteParams === 'function' ? c.substituteParams(t) : t) : '');
    const rLabel = (r) => r === 'user' ? 'User' : r === 'assistant' ? 'Assistant' : 'System';

    const sections = [];
    if (s.enabled) {
        const reg = sub(buildPrompt());
        if (reg) sections.push({ ic: 'fa-location-crosshairs', label: `คำสั่ง · ${whereText(s)} · ${rLabel(roleName(s.role))}`, text: reg });
        const bossMsgs = buildTailMessages(activeItems().filter(x => x.it.lastBoss), {
            position: POS.IN_CHAT,
            defaultRole: s.role,
            substitute: sub,
        });
        for (const m of bossMsgs) {
            sections.push({ ic: 'fa-crown', cls: 'ayc-ic-boss', label: `Last Boss · ท้ายสุด (หลัง PHI) · ${rLabel(m.role)}`, text: m.content });
        }
        const note = sub(buildNotePrompt());
        if (note) sections.push({ ic: 'fa-feather-pointed', label: `สมุดจด${liveBooks().length > 1 ? ` ${liveBooks().length} เล่ม` : ''} · ความลึก ${Number(s.noteDepth)} · ${rLabel(roleName(s.role))}`, text: note });
    }
    const shown = sections.map(x => x.text).join('\n\n');
    let tokens = '';
    if (shown && typeof c.getTokenCountAsync === 'function') {
        try { tokens = `≈ ${await c.getTokenCountAsync(shown)} tokens`; } catch { /* ignore */ }
    }
    const blocks = sections.map(sec => `
<div class="ayc-preview-head">${icon(sec.ic, sec.cls || '')}<span>${esc(sec.label)}</span></div>
<pre class="ayc-preview">${esc(sec.text)}</pre>`).join('');
    const traceHtml = renderTailTraceHtml();
    const body = `
<div class="ayc-meta"><span>${icon('fa-location-crosshairs')}${esc(whereText(s))}${noteActive() && s.enabled ? ` · สมุดจด${liveBooks().length > 1 ? ` ${liveBooks().length} เล่ม` : ''} ความลึก ${Number(s.noteDepth)}` : ''}</span>${tokens ? `<span>${icon('fa-coins')}${esc(tokens)}</span>` : ''}</div>
${sections.length ? blocks : emptyState('fa-moon', s.enabled ? 'ยังไม่มีคำสั่งที่เปิดอยู่' : 'ส่วนขยายปิดอยู่', 'ตอนนี้ไม่มีอะไรถูกแทรกเข้า prompt')}
${traceHtml}`;
    const foot = `${shown ? `<button class="ayc-btn" data-act="copy-preview">${icon('fa-copy')} คัดลอก</button>` : ''}
<button class="ayc-btn ayc-primary" data-x>เรียบร้อย</button>`;
    const { $l } = formSheet('สิ่งที่โมเดลจะเห็น', 'fa-eye', body, foot);
    $l.on('click', '[data-act="copy-preview"]', async () => {
        try { await navigator.clipboard.writeText(shown); toastr.success('คัดลอกแล้ว', '', { timeOut: 1200 }); }
        catch { toastr.error('คัดลอกไม่ได้'); }
    });
}

function renderTailTraceHtml() {
    const tr = lastTailTrace;
    if (!tr) return '';
    const STATUS_TH = {
        injected: 'แทรกแล้ว',
        already_at_tail: 'อยู่ท้ายสุดแล้ว',
        moved_to_tail: 'ย้ายกลับท้ายสุด (โดนแทรกทับ)',
        empty: 'ไม่มี Last Boss เปิดอยู่',
        noop: 'ข้าม',
    };
    const SKIP_TH = {
        disabled: 'ส่วนขยายปิดอยู่',
        quiet: 'ข้ามรอบ quiet',
        no_chat_array: 'ไม่พบอาเรย์ข้อความ',
    };
    const tm = new Date(tr.ts).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const stageLines = tr.skipped
        ? `<div class="ayc-trace-row"><span class="ayc-trace-k">สถานะ</span><span>${esc(SKIP_TH[tr.skipped] || tr.skipped)}</span></div>`
        : tr.stages.map(st => {
            const pos = st.index >= 0 ? `ตำแหน่ง #${st.index}/${st.total}` : `${st.total} ข้อความ`;
            const label = STATUS_TH[st.status] || st.status;
            return `<div class="ayc-trace-row"><span class="ayc-trace-k">${esc(st.stage)}</span><span>${esc(label)} · ${esc(pos)}${st.dryRun ? ' · dryRun' : ''}</span></div>`;
        }).join('');
    const tailLines = (tr.tail || []).map(m =>
        `<div class="ayc-trace-msg"><span class="ayc-trace-role">#${m.index} · ${esc(m.role)}</span><span class="ayc-trace-snip">${esc(m.snippet || '(ว่าง)')}</span></div>`
    ).join('');
    return `
<div class="ayc-preview-head">${icon('fa-satellite-dish', 'ayc-ic-boss')}<span>รอบส่งล่าสุด (${esc(tm)} · Last Boss เปิด ${tr.activeBoss} ข้อ)</span></div>
<div class="ayc-trace">
  ${stageLines}
  ${tailLines ? `<div class="ayc-trace-sub">3 ข้อความท้ายสุดก่อนส่ง API</div>${tailLines}` : ''}
</div>`;
}

// ───────────────────────── export / import ─────────────────────────
//
// ไฟล์สำรองเลือกได้ว่าจะเอาอะไรไปบ้าง: ลิสต์ทุกแชท คำสั่งเฉพาะบอท คลังของฉัน คำสั่งเฉพาะแชทนี้ สมุดจดของแชทนี้
// ย้ายเครื่องแล้วนำเข้าได้เลยไม่ต้องสร้างใหม่ · นำเข้าแบบเพิ่มต่อ ไม่ลบของเดิม ข้ามรายการที่ซ้ำ (ชื่อ + ข้อความตรงกัน)
// คำสั่งแชทนี้และสมุดจดลงแชทที่เปิดอยู่ตอนนำเข้า (version 1–2 ไม่มี bots ยังนำเข้าได้ปกติ)

const PARTS = [
    ['global', 'fa-earth-asia', 'ลิสต์ทุกแชท', 'คำสั่ง'],
    ['bots', 'fa-robot', 'คำสั่งเฉพาะบอท', 'คำสั่ง'],
    ['myLibrary', 'fa-book-bookmark', 'คลังของฉัน', 'แม่แบบ'],
    ['chat', 'fa-comment-dots', 'คำสั่งเฉพาะแชทนี้', 'คำสั่ง'],
    ['books', 'fa-feather-pointed', 'สมุดจดของแชทนี้', 'เล่ม'],
];
const CHAT_PARTS = new Set(['chat', 'books']);
const bookHasContent = (b) => !!(String(b?.text ?? '').trim() || String(b?.title ?? '').trim());

/** แผ่นเลือกส่วนที่จะส่งออก/นำเข้า · คืน Set ของส่วนที่เลือก หรือ null ถ้ายกเลิก */
function partsSheet({ title, iconName, counts, countText = null, reason, hint = '', top = '', ok, pre = null }) {
    return new Promise(resolve => {
        const rows = PARTS.map(([k, ic, label, unit]) => {
            const why = reason(k);
            const on = !why && (!pre || pre.has(k));
            const sub = countText?.[k] ?? (counts[k] ? `${counts[k]} ${unit}` : '');
            return `<div class="ayc-setrow ${why ? 'ayc-disabled' : ''}">
    <div class="ayc-grow"><b>${icon(ic)} ${label}</b><small>${esc(sub)}${sub && why ? ' · ' : ''}${esc(why)}</small></div>
    ${switchHtml(on, `data-part="${k}" ${why ? 'disabled' : ''}`, label)}
  </div>`;
        }).join('');
        const body = `${top}<div class="ayc-card-plain">${rows}</div>${hint ? `<div class="ayc-hint">${hint}</div>` : ''}`;
        const foot = `<button class="ayc-btn" data-x>ยกเลิก</button>
<button class="ayc-btn ayc-primary" data-act="parts-ok">${icon(iconName)} ${esc(ok)}</button>`;
        const { $l, close } = formSheet(title, iconName, body, foot);
        let done = false;
        const finish = v => { if (done) return; done = true; close(); resolve(v); };
        const sync = () => $l.find('[data-act="parts-ok"]').prop('disabled', !$l.find('[data-part]:checked').length);
        $l.off('click').on('click', '[data-x]', () => finish(null));
        $l.on('change', '[data-part]', sync);
        $l.on('click', '[data-act="parts-ok"]', () => {
            const picked = new Set($l.find('[data-part]:checked').map((_, el) => String(el.dataset.part)).get());
            if (picked.size) finish(picked);
        });
        $l.data('close', () => finish(null));
        sync();
    });
}

function fileSafe(name) {
    return String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function downloadJson(data, filename) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** pre = ส่วนที่ติ๊กไว้ก่อน (เช่นกดจากแท็บสมุดจด = เฉพาะสมุดจด) */
async function exportData(pre = null) {
    const s = settings();
    const chatOk = hasChat();
    const books = chatOk ? booksOf().filter(bookHasContent) : [];
    const folders = chatOk ? foldersOf() : [];
    const botStats = countBotItems(s.bots);
    const counts = { global: s.global.length, bots: botStats.itemCount, myLibrary: s.myLibrary.length, chat: chatOk ? list('chat').length : 0, books: books.length || folders.length };
    const botsSub = botStats.itemCount ? `${botStats.itemCount} คำสั่ง · ${botStats.botCount} บอท` : '';
    const bookSub = [books.length ? `${books.length} เล่ม` : '', folders.length ? `${folders.length} โฟลเดอร์` : ''].filter(Boolean).join(' · ');
    const who = chatOk ? currentWho() : null;
    const picked = await partsSheet({
        title: 'ส่งออก', iconName: 'fa-file-export', ok: 'ส่งออก', counts,
        countText: { bots: botsSub, books: bookSub }, pre,
        reason: k => (CHAT_PARTS.has(k) && !chatOk ? 'ยังไม่ได้เปิดแชท' : !counts[k] ? 'ว่าง' : ''),
        hint: `ได้ไฟล์ JSON ไฟล์เดียว ย้ายไปเครื่องอื่นแล้วกด <b>นำเข้า</b> ได้เลย · คำสั่งเฉพาะบอทรวมทุกบอทที่ตั้งไว้ให้ครบ · คำสั่งแชทนี้และสมุดจด (พร้อมโฟลเดอร์) เอามาจากแชทที่เปิดอยู่${who?.name ? ` (${esc(who.name)})` : ''} ตอนนำเข้าจะลงแชทที่เปิดอยู่ในเครื่องนั้น`,
    });
    if (!picked) return;
    const data = { format: 'as-you-command', version: 3, exported: new Date().toISOString() };
    if (picked.has('global')) data.global = s.global;
    if (picked.has('bots')) data.bots = cleanBotsExport(s.bots);
    if (picked.has('myLibrary')) data.myLibrary = s.myLibrary;
    if (picked.has('chat')) data.chat = list('chat');
    if (picked.has('books')) {
        const exp = buildBooksExport(books, folders, { titleOf: bookTitle });
        data.books = exp.books;
        if (exp.folders.length) data.folders = exp.folders;
    }
    const fromChat = picked.has('chat') || picked.has('books');
    if (fromChat) data.from = { chat: curChatId(), bot: who?.name || '' };
    const date = new Date().toISOString().slice(0, 10);
    const tag = fromChat ? fileSafe(who?.name) : '';
    downloadJson(data, `as-you-command${tag ? '-' + tag : ''}-${date}.json`);
    const parts = PARTS.filter(([k]) => picked.has(k)).map(([k, , label]) => label);
    toastr.success(parts.join(' · '), 'ส่งออกแล้ว', { timeOut: 2200 });
}

/** เลือกไฟล์สำรองจากเครื่อง (input เดียวใช้ร่วมกันทุกแท็บ) */
function pickBackupFile() {
    let inp = document.getElementById('ayc-import-file');
    if (!(inp instanceof HTMLInputElement)) {
        inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = '.json,application/json';
        inp.id = 'ayc-import-file';
        inp.hidden = true;
        document.body.appendChild(inp);
        inp.addEventListener('change', () => {
            const f = inp.files?.[0];
            inp.value = '';
            if (f) importData(f);
        });
    }
    inp.click();
}

async function importData(file) {
    let data;
    try {
        data = JSON.parse(await file.text());
        if (data?.format !== 'as-you-command') throw new Error('not ours');
    } catch (err) {
        console.error(LOG, err);
        toastr.error('ไฟล์ไม่ใช่ข้อมูลของ As you command');
        return;
    }
    const clean = (arr) => (Array.isArray(arr) ? arr : []).filter(x => x && typeof x.text === 'string' && x.text.trim());
    const inFolders = Array.isArray(data.folders) ? data.folders.filter(f => normalizeFolderName(typeof f === 'string' ? f : f?.name)) : [];
    const inBots = cleanBotsExport(data.bots);
    const botStats = countBotItems(inBots);
    const got = {
        global: clean(data.global),
        bots: inBots,
        myLibrary: clean(data.myLibrary),
        chat: clean(data.chat),
        books: (Array.isArray(data.books) ? data.books : []).filter(b => b && typeof b.text === 'string' && bookHasContent(b)),
    };
    const counts = Object.fromEntries(PARTS.map(([k]) => [k, k === 'books' ? (got.books.length || inFolders.length) : k === 'bots' ? botStats.itemCount : got[k].length]));
    const botsSub = botStats.itemCount ? `${botStats.itemCount} คำสั่ง · ${botStats.botCount} บอท` : '';
    const bookSub = [got.books.length ? `${got.books.length} เล่ม` : '', inFolders.length ? `${inFolders.length} โฟลเดอร์` : ''].filter(Boolean).join(' · ');
    if (!Object.values(counts).some(Boolean)) { toastr.warning('ไฟล์นี้ไม่มีคำสั่งหรือสมุดจด'); return; }
    if (!$root || $root.hasClass('ayc-hidden')) openOverlay();

    const chatOk = hasChat();
    const locked = chatOk && !!noteLock();
    const who = chatOk ? currentWho() : null;
    const from = data.from && typeof data.from === 'object' ? String(data.from.bot || '') : '';
    const hasChatParts = counts.chat || counts.books;
    const picked = await partsSheet({
        title: 'นำเข้า', iconName: 'fa-file-import', ok: 'นำเข้า', counts,
        countText: { bots: botsSub, books: bookSub },
        reason: k => (!counts[k] ? 'ไม่มีในไฟล์'
            : CHAT_PARTS.has(k) && !chatOk ? 'เปิดแชทที่จะใส่ก่อน แล้วนำเข้าอีกครั้ง'
                : k === 'books' && locked ? 'สมุดของแชทนี้ติดมาจากแชทอื่น เลือก “ใช้กับแชทนี้” หรือ “เริ่มสมุดใหม่” ก่อน' : ''),
        top: hasChatParts && chatOk ? `<div class="ayc-hint ayc-mb">${icon('fa-circle-info')} คำสั่งแชทนี้และสมุดจด${from ? `จาก “${esc(from)}”` : ''} จะลงแชทที่เปิดอยู่ตอนนี้${who?.name ? ` (${esc(who.name)})` : ''}</div>` : '',
        hint: `เพิ่มต่อจากของเดิม ไม่ลบอะไร · รายการที่ชื่อและข้อความตรงกับที่มีอยู่แล้วจะถูกข้าม · สมุดจดมีได้สูงสุด ${MAX_BOOKS} เล่ม / ${MAX_FOLDERS} โฟลเดอร์ต่อแชท`,
    });
    if (!picked) return;

    const s = settings();
    const key = (x) => String(x.title ?? '') + '\u0000' + x.text;
    const done = [];
    let dup = 0;
    const take = (arr, have, push) => {
        const seen = new Set(have.map(key));
        let n = 0;
        for (const x of arr) {
            if (seen.has(key(x))) { dup++; continue; }
            seen.add(key(x));
            push(x);
            n++;
        }
        return n;
    };
    const asItem = (x) => ({ id: uid(), title: String(x.title || ''), text: x.text, enabled: !!x.enabled, once: !!x.once, lastBoss: !!x.lastBoss, bossRole: normBossRole(x.bossRole), group: String(x.group || ''), src: String(x.src || '') });

    if (picked.has('global')) {
        const n = take(got.global, s.global, x => s.global.push(asItem(x)));
        if (n) done.push(`ทุกแชท ${n}`);
    }
    if (picked.has('bots')) {
        const plan = planBotsImport(got.bots, s.bots, { asItem });
        for (const { botKey, items } of plan.entriesToAdd) {
            if (!Array.isArray(s.bots[botKey])) s.bots[botKey] = [];
            s.bots[botKey].push(...items);
        }
        dup += plan.skippedDup;
        if (plan.addedItems) done.push(`เฉพาะบอท ${plan.addedItems}`);
    }
    if (picked.has('myLibrary')) {
        const have = new Set(s.myLibrary.map(t => t.id));
        const n = take(got.myLibrary, s.myLibrary, x => {
            const id = x.id && !have.has(String(x.id)) ? String(x.id) : uid();
            have.add(id);
            s.myLibrary.push({ id, title: String(x.title || ''), text: x.text, once: !!x.once, lastBoss: !!x.lastBoss, bossRole: normBossRole(x.bossRole), group: String(x.group || '') });
        });
        if (n) done.push(`คลัง ${n}`);
    }
    if (picked.has('global') || picked.has('bots') || picked.has('myLibrary')) ctx().saveSettingsDebounced();

    let full = 0;
    if (chatOk && (picked.has('chat') || picked.has('books'))) {
        const st = chatStore(true);
        if (picked.has('chat') && st) {
            const n = take(got.chat, st.items, x => st.items.push(asItem(x)));
            if (n) done.push(`แชทนี้ ${n}`);
        }
        if (picked.has('books') && st && !noteLock()) {
            const books = booksOf(true);
            const folders = foldersOf(true);
            const plan = planBookImport(got.books, inFolders, books, folders, {
                titleOf: bookTitle,
                bookHasContent,
                maxBooks: MAX_BOOKS,
                maxFolders: MAX_FOLDERS,
                makeId: () => uid(),
                mainBookId: MAIN_BOOK,
            });
            for (const f of plan.foldersToAdd) folders.push({ id: 'f_' + f.id, name: f.name });
            const remap = new Map(plan.foldersToAdd.map(f => [f.id, 'f_' + f.id]));
            if (plan.replaceBlank) books.length = 0;
            for (const b of plan.booksToAdd) {
                if (b.folder && remap.has(b.folder)) b.folder = remap.get(b.folder);
                books.push(b);
            }
            dup += plan.skippedDup;
            full += plan.skippedFull;
            if (plan.booksToAdd.length) done.push(`สมุดจด ${plan.booksToAdd.length} เล่ม`);
            if (plan.foldersToAdd.length) done.push(`โฟลเดอร์ ${plan.foldersToAdd.length}`);
            claimNote(st);
        }
        save('chat');
    }

    applyInjection();
    noteChanged();
    render();
    if (done.length) {
        const extra = [dup ? `ข้ามที่ซ้ำ ${dup}` : '', full ? `สมุดเต็ม ${MAX_BOOKS} เล่ม ไม่ได้เพิ่ม ${full}` : ''].filter(Boolean).join(' · ');
        toastr.success(done.join(' · ') + (extra ? `<br><small>${extra}</small>` : ''), 'นำเข้าแล้ว', { escapeHtml: false, timeOut: 3000 });
    } else {
        toastr.info(full ? `สมุดจดของแชทนี้เต็ม ${MAX_BOOKS} เล่มแล้ว` : 'ไม่มีรายการใหม่ (ซ้ำทั้งหมด)');
    }
}

// ───────────────────────── version check + hard refresh ─────────────────────────
//
// ST โหลดไฟล์ extension จาก URL เดิมทุกครั้ง เบราว์เซอร์ (และเว็บแอปบนหน้าจอโฮมของ iOS ที่แทบไม่โหลดใหม่จริง)
// จึงมักยังใช้ไฟล์เก่าที่ cache ไว้หลังกด Update เทียบกับ manifest บนเซิร์ฟเวอร์ ถ้าใหม่กว่าก็บอก
// และให้กดดึงไฟล์ใหม่ทุกไฟล์แล้วโหลดหน้าใหม่

let remoteVersion = '';
let versionCheckedAt = 0;
let versionToastShown = false;

function newer(a, b) {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
}
const isStale = () => !!remoteVersion && newer(remoteVersion, VERSION);

async function fetchRemoteVersion() {
    try {
        const res = await fetch(new URL('manifest.json', BASE_URL), { cache: 'no-store' });
        if (!res.ok) return '';
        return String((await res.json())?.version ?? '');
    } catch { return ''; }
}

function remoteHtml() {
    if (!remoteVersion) return '';
    return isStale()
        ? `· ติดตั้งไว้ <b>v${esc(remoteVersion)}</b> <span class="ayc-stale">ยังไม่ได้โหลด กด “โหลดเวอร์ชันล่าสุด”</span>`
        : '· เป็นเวอร์ชันล่าสุดที่ติดตั้งไว้แล้ว';
}

function showRemote() {
    document.querySelectorAll('[data-ayc-remote]').forEach(el => { el.innerHTML = remoteHtml(); });
    if ($root) renderStatus();
}

async function checkForNewVersion(force = false) {
    if (!force && Date.now() - versionCheckedAt < 10 * 60_000) return remoteVersion;
    versionCheckedAt = Date.now();
    remoteVersion = await fetchRemoteVersion();
    showRemote();
    if (isStale() && !versionToastShown) {
        versionToastShown = true;
        toastr.info(`ติดตั้ง v${esc(remoteVersion)} ไว้แล้ว แต่หน้านี้ยังรัน v${VERSION} อยู่<br>แตะที่นี่เพื่อโหลดเวอร์ชันใหม่`, 'As you command', {
            timeOut: 0, extendedTimeOut: 0, closeButton: true, escapeHtml: false, onclick: () => reloadWithFreshFiles(),
        });
    }
    return remoteVersion;
}

async function reloadWithFreshFiles() {
    try {
        toastr.info('กำลังดึงไฟล์ใหม่…', 'As you command', { timeOut: 2000 });
        const c = ctx();
        // บันทึกที่ค้างอยู่ก่อนโหลดหน้าใหม่ (save แบบ debounce รอ ~1 วินาที)
        const pending = [
            typeof c.saveSettings === 'function' ? c.saveSettings() : new Promise(r => setTimeout(r, 1200)),
            typeof c.saveMetadata === 'function' && hasChat() ? c.saveMetadata() : null,
        ];
        // cache: 'reload' ดึงจากเซิร์ฟเวอร์แล้วเขียนทับสำเนาใน cache ของเบราว์เซอร์ หน้าที่โหลดใหม่จึงได้ไฟล์ใหม่
        await Promise.all([
            ...pending.map(p => Promise.resolve(p).catch(() => null)),
            ...FILES.map(f => fetch(new URL(f, BASE_URL), { cache: 'reload' }).catch(() => null)),
        ]);
    } finally {
        location.reload();
    }
}

// ───────────────────────── wand menu + settings drawer ─────────────────────────

function updateWandBadge() {
    const n = settings().enabled ? activeItems().length : 0;
    $('#ayc_wand .ayc-wand-badge').text(n || '').toggle(n > 0);
    updateLauncherBadge();
}

/** เปิดแผงที่หน้า ตั้งค่า ตรงส่วนแต่งปุ่มลอย (กดค้างที่ปุ่ม / ปุ่มในหน้า Extensions) */
function openCustomize() {
    ui.lookOpen = true;
    openOverlay('settings');
    const head = $root.find('[data-ref="launch-head"]')[0];
    if (head) setTimeout(() => head.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
}

function syncDrawer() {
    $('#ayc_enabled_cb').prop('checked', settings().enabled);
    $('#ayc_launcher_cb').prop('checked', !!settings().launcher);
}

function mountMenus() {
    const $wand = $(`
<div id="ayc_wand" class="list-group-item flex-container flexGap5 interactable" tabindex="0" title="คลังคำสั่ง OOC">
  <div class="fa-solid fa-scroll extensionsMenuExtensionButton"></div>
  <span>As you command</span><b class="ayc-wand-badge"></b>
</div>`);
    $wand.on('click', () => openOverlay());
    const $noteItem = $(`
<div id="ayc_wand_note" class="list-group-item flex-container flexGap5 interactable" tabindex="0" title="เปิด/ปิดสมุดจดแบบหน้าต่างลอย">
  <div class="fa-solid fa-feather-pointed extensionsMenuExtensionButton"></div>
  <span>สมุดจด</span>
</div>`);
    $noteItem.on('click', () => { toggleNoteWin(); refresh(); });
    $('#extensionsMenu').append($wand, $noteItem);

    if (document.getElementById('ayc_settings')) return;
    const $panel = $(`
<div id="ayc_settings" class="ayc-settings-panel">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b><i class="fa-solid fa-scroll"></i> As you command <small class="ayc-vertag">v${VERSION}</small></b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content"><div class="ayc-drawer-inner">
      <label class="checkbox_label"><input type="checkbox" id="ayc_enabled_cb"><span>เปิดใช้งาน</span></label>
      <label class="checkbox_label"><input type="checkbox" id="ayc_launcher_cb"><span>ปุ่มลอยบนจอ (ตัวเลข = คำสั่งที่มีผลอยู่)</span></label>
      <div class="ayc-drawer-btns">
        <div class="menu_button" data-ayc-open="global"><i class="fa-solid fa-scroll"></i> เปิดแผงคำสั่ง</div>
        <div class="menu_button" data-ayc-notewin title="เปิด/ปิดสมุดจดแบบหน้าต่างลอย"><i class="fa-solid fa-feather-pointed"></i> สมุดจด</div>
        <div class="menu_button" data-ayc-open="lib"><i class="fa-solid fa-book-bookmark"></i> คลัง</div>
        <div class="menu_button" data-ayc-open="settings"><i class="fa-solid fa-gear"></i> ตั้งค่า</div>
        <div class="menu_button" data-ayc-look><i class="fa-solid fa-paintbrush"></i> แต่งปุ่มลอย</div>
        <div class="menu_button" data-ayc-diag title="ทดลองเปิดแผงแล้ววัดว่าเกิดอะไรขึ้น ได้รายงานไว้คัดลอกส่งให้คนแก้"><i class="fa-solid fa-stethoscope"></i> ตรวจปัญหา</div>
        <div class="menu_button" data-ayc-reload title="ดึงไฟล์ของ As you command จากเซิร์ฟเวอร์ใหม่ทั้งหมดแล้วโหลดหน้าใหม่"><i class="fa-solid fa-rotate"></i> โหลดเวอร์ชันล่าสุด</div>
      </div>
      <div class="ayc-verline">ที่รันอยู่: <b>v${VERSION}</b> <span data-ayc-remote></span></div>
      <div class="ayc-diagbox" data-ayc-diagbox hidden>
        <textarea class="text_pole" readonly rows="10"></textarea>
        <div class="menu_button" data-ayc-diagcopy><i class="fa-solid fa-copy"></i> คัดลอกรายงาน</div>
      </div>
      <small>คลังคำสั่ง OOC ติ๊กเปิด/ปิดได้ คำสั่งที่เปิดจะถูกแทรกทุกเทิร์น บอทจึงไม่ลืม · เปิดแผงจากเมนูไม้กายสิทธิ์ <i class="fa-solid fa-wand-magic-sparkles"></i> หรือพิมพ์ <code>/ayc</code></small>
    </div></div>
  </div>
</div>`);
    $panel.find('#ayc_enabled_cb').prop('checked', settings().enabled).on('change', function () {
        settings().enabled = this.checked;
        ctx().saveSettingsDebounced();
        applyInjection();
        refresh();
    });
    $panel.find('#ayc_launcher_cb').prop('checked', !!settings().launcher).on('change', function () {
        settings().launcher = this.checked;
        ctx().saveSettingsDebounced();
        renderLauncher();
        refresh();
    });
    $panel.on('click', '[data-ayc-open]', function () { openOverlay(String($(this).data('ayc-open'))); });
    $panel.on('click', '[data-ayc-look]', openCustomize);
    $panel.on('click', '[data-ayc-notewin]', () => { toggleNoteWin(); refresh(); });
    $panel.on('click', '[data-ayc-reload]', reloadWithFreshFiles);
    $panel.on('click', '[data-ayc-diag]', async () => {
        const $box = $panel.find('[data-ayc-diagbox]');
        let text;
        try { text = await runDiagnostics(); } catch (err) { text = `ตรวจไม่สำเร็จ: ${err?.stack || err}\n${diagLog.join('\n')}`; }
        $box.prop('hidden', false).find('textarea').val(text);
    });
    $panel.on('click', '[data-ayc-diagcopy]', async () => {
        const ta = $panel.find('[data-ayc-diagbox] textarea')[0];
        try { await navigator.clipboard.writeText(ta.value); toastr.success('คัดลอกรายงานแล้ว', '', { timeOut: 1500 }); }
        catch { ta.focus(); ta.select(); toastr.info('เลือกข้อความไว้แล้ว กดคัดลอกเองได้เลย'); }
    });
    $('#extensions_settings2').append($panel);
}

// ───────────────────────── slash commands ─────────────────────────

function findItems(query, scope) {
    const q = String(query || '').trim().toLowerCase();
    const scopes = resolveScopeFilter(scope);
    const hits = [];
    for (const sc of scopes) for (const it of list(sc)) {
        const t = String(it.title || '').toLowerCase();
        if (t === q) return [{ scope: sc, it }];
        if (t.includes(q)) hits.push({ scope: sc, it });
    }
    return hits;
}

function registerCommands() {
    const c = ctx();
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE } = c;
    if (!SlashCommandParser || !SlashCommand) return;

    const scopeArg = () => SlashCommandNamedArgument.fromProps({
        name: 'scope', description: 'global | bot | chat | all', typeList: [ARGUMENT_TYPE.STRING],
        defaultValue: 'all', enumList: ['all', 'global', 'bot', 'chat'],
    });
    const titleArg = () => SlashCommandArgument.fromProps({
        description: 'ชื่อคำสั่ง (ตรงทั้งหมด หรือบางส่วนที่ไม่ซ้ำ)', typeList: [ARGUMENT_TYPE.STRING], isRequired: true,
    });

    const toggleCmd = (name, mode, help) => SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name,
        returns: 'ชื่อคำสั่งที่เปลี่ยน',
        namedArgumentList: [scopeArg()],
        unnamedArgumentList: [titleArg()],
        helpString: help,
        callback: (args, value) => {
            const hits = findItems(value, args.scope);
            if (!hits.length) { toastr.warning(`ไม่พบคำสั่ง "${value}"`); return ''; }
            if (hits.length > 1) { toastr.warning(`"${value}" ตรงกับหลายคำสั่ง: ${hits.map(h => h.it.title).join(', ')}`); return ''; }
            const { scope, it } = hits[0];
            const on = mode === 'toggle' ? !it.enabled : mode === 'on';
            setEnabled(scope, it.id, on);
            refresh();
            toastr.info(`${on ? 'เปิด' : 'ปิด'} "${it.title}"`, '', { timeOut: 1400 });
            return it.title;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'ayc',
        helpString: 'เปิดแผง As you command',
        callback: () => { openOverlay(); return ''; },
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'ayc-debug',
        helpString: 'ตรวจปัญหาแผง As you command แล้วคืนรายงาน (ดูหรือคัดลอกได้จาก Extensions → As you command → ตรวจปัญหา)',
        callback: async () => runDiagnostics(),
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'ayc-note',
        returns: 'ข้อความในสมุดจดเล่มนั้น',
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'folder', description: 'ชื่อโฟลเดอร์ (สร้างให้ถ้ายังไม่มี · ใช้กับ on=true/false โดยไม่ใส่ name เพื่อเปิด/ปิดส่งทั้งโฟลเดอร์)', typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'name', description: 'ชื่อเล่ม (ไม่ใส่ = เล่มแรก) ถ้ายังไม่มีเล่มชื่อนี้และใส่ข้อความด้วย จะสร้างเล่มใหม่ให้', typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'on', description: 'true = ส่งเล่มนี้ให้โมเดล · false = หยุดส่ง (ข้อความยังอยู่)', typeList: [ARGUMENT_TYPE.BOOLEAN] }),
        ],
        unnamedArgumentList: [SlashCommandArgument.fromProps({ description: 'ข้อความที่จะเพิ่มเป็นบรรทัดใหม่ (ไม่ใส่ = เปิด/ปิดหน้าต่าง)', typeList: [ARGUMENT_TYPE.STRING] })],
        helpString: 'ไม่ใส่อะไร = เปิด/ปิดหน้าต่างสมุดจดแบบลอย · <code>name=ชื่อเล่ม</code> = เปิด/ปิดหน้าต่างของเล่มนั้น · <code>folder=ชื่อโฟลเดอร์</code> = เปิดแท็บสมุดจดกรองตามโฟลเดอร์ หรือใช้กับ <code>on=false</code> เพื่อหยุดส่งทั้งโฟลเดอร์ · ใส่ข้อความ = เพิ่มเป็นบรรทัดใหม่ท้ายเล่ม เช่น <code>/ayc-note folder=ตัวละคร name=คุณชาย มีแผลเป็นที่ข้อมือ</code>',
        callback: (args, value) => {
            const line = String(value ?? '').trim();
            const name = String(args?.name ?? '').trim();
            const folderName = normalizeFolderName(args?.folder ?? '');
            const onArg = args?.on == null || args.on === '' ? null : !['false', 'off', '0', 'no'].includes(String(args.on).toLowerCase());
            if (!hasChat()) {
                if (!line && !name && !folderName && onArg === null) { toggleNoteWin(); refresh(); return ''; }
                toastr.warning('ยังไม่ได้เปิดแชท'); return '';
            }
            const findFolder = () => {
                if (!folderName) return null;
                const all = foldersOf();
                const exact = findFolderByName(all, folderName);
                if (exact) return exact;
                const q = folderName.toLowerCase();
                return all.find(f => String(f.name || '').toLowerCase().includes(q)) ?? null;
            };
            // folder-only actions: open folder view, or toggle all books in folder on/off
            if (folderName && !name && !line) {
                const f = findFolder();
                if (!f) { toastr.warning(`ไม่พบโฟลเดอร์ “${folderName}”`); return ''; }
                if (onArg === null) {
                    ui.noteFolder = f.id;
                    openOverlay('notes');
                    return f.name;
                }
                if (noteLock()) { toastr.warning('สมุดจดของแชทนี้ติดมาจากแชทอื่น เปิดสมุดจดแล้วเลือก “ใช้กับแชทนี้” หรือ “เริ่มสมุดใหม่” ก่อน'); openNoteWin(); return ''; }
                const n = setFolderBooksOn(f.id, onArg);
                toastr.info(n ? `${onArg ? 'เปิดส่ง' : 'หยุดส่ง'} ${n} เล่มในโฟลเดอร์ “${f.name}” แล้ว` : `โฟลเดอร์ “${f.name}” ${onArg ? 'เปิดส่งอยู่แล้ว' : 'หยุดส่งอยู่แล้ว'}`, '', { timeOut: 1600 });
                return f.name;
            }
            const existingFolder = findFolder();
            const find = () => {
                const all = booksOf();
                if (folderName) {
                    if (!existingFolder) return null;
                    const inFolder = all.filter(b => resolveBookFolderId(b, foldersOf()) === existingFolder.id);
                    if (!name) return inFolder[0] ?? null;
                    const n = name.toLowerCase();
                    return inFolder.find(b => bookTitle(b).toLowerCase() === n)
                        ?? inFolder.find(b => bookTitle(b).toLowerCase().includes(n))
                        ?? null;
                }
                if (!name) return all[0];
                const n = name.toLowerCase();
                return all.find(b => bookTitle(b).toLowerCase() === n)
                    ?? all.find(b => bookTitle(b).toLowerCase().includes(n))
                    ?? null;
            };
            let b = find();
            if (!line && onArg === null) {
                if (!b) { toastr.warning(`ไม่พบสมุดเล่ม “${name}”`); return ''; }
                toggleNoteWin(name ? b.id : null); refresh();
                return b.text;
            }
            if (noteLock()) { toastr.warning('สมุดจดของแชทนี้ติดมาจากแชทอื่น เปิดสมุดจดแล้วเลือก “ใช้กับแชทนี้” หรือ “เริ่มสมุดใหม่” ก่อน'); openNoteWin(); return ''; }
            if (!b) {
                if (!line) { toastr.warning(`ไม่พบสมุดเล่ม “${name}”`); return ''; }
                const targetFolder = folderName ? (existingFolder ?? ensureFolderByName(folderName)) : null;
                const id = addBook({ title: name || folderName, folder: targetFolder?.id || '' });
                if (!id) return '';
                b = bookOf(id);
            }
            if (onArg !== null) setNoteOn(b.id, onArg);
            if (line) {
                const cur = b.text.replace(/\s+$/, '');
                if (!setNote(b.id, cur ? `${cur}\n${line}` : line)) return '';
                // แผงหรือหน้าต่างที่เปิดค้างอยู่เห็นบรรทัดใหม่ทันที แม้ช่องกำลังโฟกัส
                $root?.find(`[data-book="${b.id}"] [data-ref="note"]`).val(b.text);
                setNoteWinText(b.id, b.text);
                toastr.success(`เพิ่มลง “${bookTitle(b)}” แล้ว`, '', { timeOut: 1400 });
            } else {
                toastr.info(`${onArg ? 'ส่ง' : 'หยุดส่ง'} “${bookTitle(b)}” แล้ว`, '', { timeOut: 1400 });
            }
            return b.text;
        },
    }));
    toggleCmd('ayc-on', 'on', 'เปิดคำสั่ง OOC ตามชื่อ เช่น <code>/ayc-on ตอบสั้น</code>');
    toggleCmd('ayc-off', 'off', 'ปิดคำสั่ง OOC ตามชื่อ');
    toggleCmd('ayc-toggle', 'toggle', 'สลับเปิด/ปิดคำสั่ง OOC ตามชื่อ');

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'ayc-add',
        returns: 'id ของคำสั่งใหม่',
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'scope', description: 'global | bot | chat', typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'chat', enumList: ['chat', 'bot', 'global'] }),
            SlashCommandNamedArgument.fromProps({ name: 'title', description: 'ชื่อ (ไม่บังคับ)', typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'once', description: 'ใช้ครั้งเดียว', typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: ['true', 'false'] }),
            SlashCommandNamedArgument.fromProps({ name: 'boss', description: 'Last Boss (ส่งท้ายสุดหลัง PHI เฉพาะข้อนี้)', typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: ['true', 'false'] }),
            SlashCommandNamedArgument.fromProps({ name: 'role', description: 'role สำหรับ Last Boss (system | user)', typeList: [ARGUMENT_TYPE.STRING], enumList: ['system', 'user'] }),
        ],
        unnamedArgumentList: [SlashCommandArgument.fromProps({ description: 'ข้อความคำสั่ง', typeList: [ARGUMENT_TYPE.STRING], isRequired: true })],
        helpString: 'เพิ่มคำสั่ง OOC แล้วเปิดทันที (ค่าเริ่มต้นเก็บในแชทนี้) เช่น <code>/ayc-add scope=bot น้ำเสียงสุภาพ</code>, <code>/ayc-add once=true ให้ฝนตกในฉากถัดไป</code> หรือ <code>/ayc-add boss=true role=user Stay in this moment</code>',
        callback: (args, value) => {
            const text = String(value || '').trim();
            if (!text) return '';
            const scope = args.scope === 'global' ? 'global' : args.scope === 'bot' ? 'bot' : 'chat';
            const title = String(args.title || '').trim() || text.slice(0, 40) + (text.length > 40 ? '…' : '');
            const lastBoss = String(args.boss) === 'true';
            const bossRole = lastBoss ? normBossRole(String(args.role || '').toLowerCase()) : null;
            const item = { id: uid(), title, text, enabled: true, once: String(args.once) === 'true', lastBoss, bossRole, group: '', src: '' };
            if (!addItem(scope, item)) return '';
            refresh();
            return item.id;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'ayc-clear',
        namedArgumentList: [scopeArg()],
        helpString: 'ปิดทุกคำสั่ง OOC (scope=global|bot|chat|all)',
        callback: (args) => {
            const scopes = resolveScopeFilter(args.scope);
            for (const sc of scopes) { list(sc).forEach(x => { x.enabled = false; }); save(sc); }
            applyInjection();
            refresh();
            return '';
        },
    }));
}

// ───────────────────────── boot ─────────────────────────

window.addEventListener('error', e => {
    if (String(e.filename || '').startsWith(BASE_URL.href)) diag(`window error ${e.message} @${String(e.filename).slice(BASE_URL.href.length)}:${e.lineno}`);
});
window.addEventListener('unhandledrejection', e => {
    if (String(e.reason?.stack || '').includes(BASE_URL.href)) diag(`unhandled ${e.reason?.message ?? e.reason}`);
});

jQuery(async () => {
    // สีที่อ่านออกเสมอ (ดู theme-palette.js): โหมดตามธีมใช้ทั้งชุด · โหมดสว่าง/มืดที่เลือกเองใช้แค่สีเน้นที่ตัดกับพื้นของโหมดนั้น
    // ปุ่มลอยแบบ "ปรับตามธีม" ก็ดึงสีจากชุดนี้ (float-colors.js) แล้ววาดใหม่เมื่อเปลี่ยนธีม
    let palette = null;
    try {
        palette = installThemePalette({ prefix: 'ayc', surfaces: { light: '#f6f4f1', dark: '#15151b' } });
        palette.onChange(() => refreshLooks());
        installNightAccent(palette, 'ayc');
    } catch (err) { console.warn(LOG, 'theme palette', err); }
    try {
        settings();
        mountMenus();
        registerCommands();
        initLauncher({
            settings,
            save: () => ctx().saveSettingsDebounced(),
            open: () => openOverlay(),
            customize: openCustomize,
            count: () => activeItems().length,
            enabled: () => !!settings().enabled,
            palette: () => palette?.current ?? null,
        });
        renderLauncher();
        initNoteWin({
            settings,
            save: () => ctx().saveSettingsDebounced(),
            info: () => {
                const ok = hasChat();
                return { hasChat: ok, chatId: ok ? curChatId() : '', who: ok ? (currentWho().name || curChatId()) : '', lock: ok ? noteLock() : null };
            },
            books: () => booksOf(),
            folders: () => foldersOf(),
            folderOf: folderOfBook,
            titleOf: bookTitle,
            preview: bookPreview,
            rename: (id, title, chatId) => renameBook(id, title, chatId, 'win'),
            isLive: (id) => settings().enabled && bookLive(bookOf(id)),
            addBook: (folder = '') => addBook({ folder }),
            setText: (id, text, chatId) => setNote(id, text, chatId, 'win'),
            setOn: setNoteOn,
            adopt: adoptNote,
            fresh: freshNote,
            metaText: noteMetaText,
            openPanel: () => openOverlay('notes'),
        });

        const { eventSource, eventTypes } = ctx();
        const bindLast = (ev, fn) => {
            if (!ev) return;
            if (typeof eventSource.makeLast === 'function') eventSource.makeLast(ev, fn);
            else eventSource.on(ev, fn);
        };
        eventSource.on(eventTypes.CHAT_CHANGED, () => { pendingOnce = null; genQuiet = false; tailPending = null; ui.noteFolder = 'all'; applyInjection(); refresh(); renderNoteWin(); checkForNewVersion(); });
        if (eventTypes.GENERATION_STARTED) eventSource.on(eventTypes.GENERATION_STARTED, (type) => { genQuiet = (type === 'quiet'); ensureLastPromptListeners(); });
        eventSource.on(eventTypes.GENERATION_AFTER_COMMANDS, onAfterCommands);
        bindLast(eventTypes.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
        bindLast(eventTypes.GENERATE_AFTER_DATA, onAfterData);
        bindLast(eventTypes.CHAT_COMPLETION_SETTINGS_READY, onSettingsReady);
        eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessageReceived);
        eventSource.on(eventTypes.GENERATION_STOPPED, () => { pendingOnce = null; genQuiet = false; tailPending = null; });
        eventSource.on(eventTypes.GENERATION_ENDED, () => { genQuiet = false; tailPending = null; applyInjection(); });

        applyInjection();
        updateWandBadge();
        setTimeout(() => checkForNewVersion(true), 3000);
        globalThis.AsYouCommand = { open: openOverlay, customize: openCustomize, version: VERSION, remote: () => remoteVersion, isStale, reload: reloadWithFreshFiles, lastTrace: () => lastTailTrace };
        console.log(LOG, `v${VERSION} ready`);
    } catch (err) {
        console.error(LOG, 'failed to load', err);
    }
});
