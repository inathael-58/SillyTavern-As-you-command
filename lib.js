// Pure prompt formatting & post-PHI injection logic for As you command.
// No DOM and no SillyTavern imports so this module runs directly under `node --test`.

export const POS = Object.freeze({
    IN_PROMPT: 0,
    IN_CHAT: 1,
    BEFORE_PROMPT: 2,
    AFTER_PHI: 3,
});

export const ROLE = Object.freeze({
    SYSTEM: 0,
    USER: 1,
    ASSISTANT: 2,
});

export const ROLE_NAME = Object.freeze({
    [ROLE.SYSTEM]: 'system',
    [ROLE.USER]: 'user',
    [ROLE.ASSISTANT]: 'assistant',
});

export function roleName(role) {
    return ROLE_NAME[Number(role)] || 'system';
}

/**
 * Normalize an optional per-item role override for Last Boss commands.
 * Returns null (= follow global role setting), ROLE.SYSTEM (0), or ROLE.USER (1).
 */
export function normBossRole(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v === 'system') return ROLE.SYSTEM;
    if (v === 'user') return ROLE.USER;
    const n = Number(v);
    if (n === ROLE.SYSTEM || n === ROLE.USER) return n;
    return null;
}

/**
 * Format non-Last-Boss items into the list body.
 * Single-line items keep the `- text` bullet; multiline items preserve their
 * internal newlines so structured directives stay intact.
 */
export function formatRegularBody(items) {
    return items.map(({ it }) => {
        const clean = String(it?.text ?? '').trim().replace(/\r\n?/g, '\n');
        return clean.includes('\n') ? clean : `- ${clean}`;
    }).filter(Boolean).join('\n');
}

/** Build the wrapped prompt string for regular (non-Last-Boss) active items. */
export function buildRegularPrompt(items, template, defaultTemplate) {
    const regular = (items || []).filter(({ it }) => !it?.lastBoss && String(it?.text ?? '').trim());
    if (!regular.length) return '';
    const body = formatRegularBody(regular);
    const tpl = template || defaultTemplate || '{{list}}';
    return tpl.includes('{{list}}') ? tpl.replace('{{list}}', body) : `${tpl}\n${body}`;
}

/**
 * Build the Chat Completion messages to splice at the end of `data.chat`
 * (after PHI and after extensions like Omega Console, before any trailing assistant prefill).
 *
 * - When global `position === POS.AFTER_PHI`, regular items are emitted first (wrapped in template).
 * - Last Boss items are always emitted after regular items, raw (no [OOC] wrapper, no `- ` prefix,
 *   newlines preserved), using each item's `bossRole` or falling back to `defaultRole`.
 * - Consecutive Last Boss items with the same resolved role are joined with `\n\n`.
 */
export function buildTailMessages(items, {
    position = POS.IN_CHAT,
    defaultRole = ROLE.SYSTEM,
    template = '',
    defaultTemplate = '{{list}}',
    substitute = (s) => s,
} = {}) {
    const out = [];
    const sub = (s) => String(substitute(s) ?? '').trim();

    if (Number(position) === POS.AFTER_PHI) {
        const reg = buildRegularPrompt(items, template, defaultTemplate);
        const content = reg ? sub(reg) : '';
        if (content) out.push({ role: roleName(defaultRole), content });
    }

    const bosses = (items || []).filter(({ it }) => !!it?.lastBoss && String(it?.text ?? '').trim());
    let lastBossMsg = null;
    for (const { it } of bosses) {
        const clean = String(it.text).trim().replace(/\r\n?/g, '\n');
        const content = sub(clean);
        if (!content) continue;
        const r = normBossRole(it.bossRole);
        const role = roleName(r === null ? defaultRole : r);
        if (lastBossMsg && lastBossMsg.role === role) {
            lastBossMsg.content += '\n\n' + content;
        } else {
            lastBossMsg = { role, content };
            out.push(lastBossMsg);
        }
    }

    return out;
}

/**
 * Find the safe post-PHI insertion index in a Chat Completion `data.chat` array:
 * strictly before any trailing `assistant` message(s) (prefill, Start Reply With,
 * thinking starter tag, or Continue).
 */
export function findTailInsertIndex(chat) {
    if (!Array.isArray(chat)) return 0;
    let idx = chat.length;
    while (idx > 0 && chat[idx - 1]?.role === 'assistant') idx--;
    return idx;
}

/**
 * Splice `messages` into `chat` in place at the safe post-PHI index.
 * Returns the insertion index, or -1 if nothing was inserted.
 */
export function injectIntoChat(chat, messages) {
    if (!Array.isArray(chat) || !Array.isArray(messages) || !messages.length) return -1;
    const idx = findTailInsertIndex(chat);
    chat.splice(idx, 0, ...messages.map(m => ({ role: m.role, content: m.content })));
    return idx;
}

function messageText(m) {
    if (typeof m?.content === 'string') return m.content;
    if (Array.isArray(m?.content)) {
        return m.content.map(p => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('\n');
    }
    return '';
}

function matchesTailBlock(chat, startIdx, messages) {
    if (startIdx < 0 || startIdx + messages.length > chat.length) return false;
    for (let i = 0; i < messages.length; i++) {
        const cur = chat[startIdx + i];
        const want = messages[i];
        if (!cur || cur.role !== want.role || messageText(cur) !== want.content) return false;
    }
    return true;
}

/**
 * Idempotently ensure `messages` sit at the true post-PHI tail of `chat`
 * (strictly before any trailing `assistant` prefill messages).
 *
 * Safe to call across multiple Chat Completion hooks (`CHAT_COMPLETION_PROMPT_READY`,
 * `GENERATE_AFTER_DATA`, `CHAT_COMPLETION_SETTINGS_READY`):
 * - If already at the exact tail → no-op (`already_at_tail`).
 * - If pushed upward because another extension appended messages after us → removes
 *   the earlier copy and re-inserts at the tail (`moved_to_tail`).
 * - If missing (not yet injected, or stripped/replaced by another extension) → inserts
 *   at the tail (`injected`).
 */
export function ensureTailMessages(chat, messages) {
    if (!Array.isArray(chat) || !Array.isArray(messages) || !messages.length) {
        return { status: 'noop', index: -1, count: 0, total: Array.isArray(chat) ? chat.length : 0 };
    }
    const tailIdx = findTailInsertIndex(chat);
    if (tailIdx >= messages.length && matchesTailBlock(chat, tailIdx - messages.length, messages)) {
        return { status: 'already_at_tail', index: tailIdx - messages.length, count: messages.length, total: chat.length };
    }

    // Remove at most one earlier copy per message (scanning from the end) so we never duplicate
    // when another extension inserts/appends after our earlier hook.
    const toRemove = new Set();
    for (let j = messages.length - 1; j >= 0; j--) {
        const want = messages[j];
        for (let i = chat.length - 1; i >= 0; i--) {
            if (toRemove.has(i)) continue;
            const cur = chat[i];
            if (cur && cur.role === want.role && messageText(cur) === want.content) {
                toRemove.add(i);
                break;
            }
        }
    }
    const foundEarlier = toRemove.size > 0;
    if (foundEarlier) {
        for (const i of [...toRemove].sort((a, b) => b - a)) chat.splice(i, 1);
    }

    const insertIdx = findTailInsertIndex(chat);
    chat.splice(insertIdx, 0, ...messages.map(m => ({ role: m.role, content: m.content })));
    return {
        status: foundEarlier ? 'moved_to_tail' : 'injected',
        index: insertIdx,
        count: messages.length,
        total: chat.length,
    };
}

/**
 * Capture a lightweight anchor from a chat prompt array so later hooks
 * (like CHAT_COMPLETION_SETTINGS_READY) can verify they are looking at the
 * same chat generation and never touch unrelated `generateRaw()` background calls.
 */
export function makePromptAnchor(messages) {
    if (!Array.isArray(messages) || !messages.length) return null;
    const first = messages[0];
    let lastUser = '';
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === 'user') {
            const t = messageText(messages[i]).trim();
            if (t) { lastUser = t.slice(0, 120); break; }
        }
    }
    return {
        ref: messages,
        firstRole: String(first?.role ?? ''),
        firstHead: messageText(first).trim().slice(0, 120),
        lastUser,
        minLen: Math.max(1, Math.min(messages.length, 3)),
    };
}

/** Check whether `messages` belongs to the generation identified by `anchor`. */
export function matchesPromptAnchor(messages, anchor) {
    if (!anchor || !Array.isArray(messages) || !messages.length) return false;
    if (messages === anchor.ref) return true;
    if (messages.length < anchor.minLen) return false;
    const first = messages[0];
    if (anchor.firstHead && first?.role === anchor.firstRole && messageText(first).trim().slice(0, 120) === anchor.firstHead) {
        return true;
    }
    if (anchor.lastUser) {
        for (let i = messages.length - 1; i >= Math.max(0, messages.length - 8); i--) {
            if (messages[i]?.role === 'user' && messageText(messages[i]).trim().slice(0, 120) === anchor.lastUser) {
                return true;
            }
        }
    }
    return false;
}

/** Compact summary of the last `limit` messages in a Chat Completion array for on-screen diagnostics. */
export function summarizeTailMessages(chat, limit = 3) {
    if (!Array.isArray(chat) || !chat.length) return [];
    const n = Math.max(1, Number(limit) || 3);
    const start = Math.max(0, chat.length - n);
    const out = [];
    for (let i = start; i < chat.length; i++) {
        const m = chat[i];
        const raw = messageText(m).trim();
        const flat = raw.replace(/\s+/g, ' ');
        out.push({
            index: i,
            role: String(m?.role ?? '?'),
            chars: raw.length,
            snippet: flat.length > 96 ? `${flat.slice(0, 96)}…` : flat,
        });
    }
    return out;
}

// ───────────────────────── notebook folders ─────────────────────────

export const NO_FOLDER = '__none__';
export const MAX_BOOKS = 100;
export const MAX_FOLDERS = 30;
export const FOLDER_NAME_MAX = 40;

export function normalizeFolderName(name) {
    return String(name ?? '').trim().slice(0, FOLDER_NAME_MAX);
}

export function findFolderByName(folders, name) {
    const q = normalizeFolderName(name).toLowerCase();
    if (!q || !Array.isArray(folders)) return null;
    return folders.find(f => normalizeFolderName(f?.name).toLowerCase() === q) ?? null;
}

/** Return the book's folder ID if it still exists in `folders`, else `''`. */
export function resolveBookFolderId(book, folders) {
    const fid = String(book?.folder ?? '');
    if (!fid || !Array.isArray(folders)) return '';
    return folders.some(f => f?.id === fid) ? fid : '';
}

export function bookMatchesQuery(book, query, { titleOf = (b) => String(b?.title ?? ''), folderName = '' } = {}) {
    const q = String(query ?? '').trim().toLowerCase();
    if (!q) return true;
    return [titleOf(book), book?.text, folderName].some(v => String(v ?? '').toLowerCase().includes(q));
}

/**
 * Group and filter notebooks by folder while preserving folder and book order.
 * Orphan folder IDs on books safely fall back to uncategorized (`NO_FOLDER`).
 */
export function groupBooksByFolder(books, folders, {
    filter = 'all',
    query = '',
    titleOf = (b) => String(b?.title ?? ''),
    isLive = () => false,
    includeEmpty = true,
} = {}) {
    const allBooks = Array.isArray(books) ? books : [];
    const allFolders = Array.isArray(folders) ? folders : [];
    const q = String(query ?? '').trim();

    const folderMap = new Map();
    for (const f of allFolders) {
        if (f?.id) folderMap.set(f.id, f);
    }

    const byFolder = new Map();
    for (const f of allFolders) byFolder.set(f.id, []);
    const uncatAll = [];

    for (const b of allBooks) {
        const fid = b?.folder && folderMap.has(b.folder) ? b.folder : '';
        if (fid) byFolder.get(fid).push(b);
        else uncatAll.push(b);
    }

    const countsByFolder = {};
    for (const f of allFolders) {
        const arr = byFolder.get(f.id) || [];
        countsByFolder[f.id] = { total: arr.length, live: arr.filter(isLive).length };
    }
    const uncatLive = uncatAll.filter(isLive).length;

    let activeFilter = filter || 'all';
    if (activeFilter !== 'all' && activeFilter !== NO_FOLDER && !folderMap.has(activeFilter)) {
        activeFilter = 'all';
    }
    if (!allFolders.length) activeFilter = 'all';

    const groups = [];
    let matchedCount = 0;

    if (!allFolders.length) {
        const matched = allBooks.filter(b => bookMatchesQuery(b, q, { titleOf, folderName: '' }));
        matchedCount = matched.length;
        if (matched.length || !q) {
            groups.push({
                id: '',
                name: '',
                isUncategorized: true,
                books: matched,
                totalCount: allBooks.length,
                liveCount: allBooks.filter(isLive).length,
            });
        }
    } else if (activeFilter === NO_FOLDER) {
        const matched = uncatAll.filter(b => bookMatchesQuery(b, q, { titleOf, folderName: '' }));
        matchedCount = matched.length;
        if (matched.length || (!q && uncatAll.length > 0)) {
            groups.push({
                id: NO_FOLDER,
                name: 'ไม่มีโฟลเดอร์',
                isUncategorized: true,
                books: matched,
                totalCount: uncatAll.length,
                liveCount: uncatLive,
            });
        }
    } else if (activeFilter !== 'all') {
        const f = folderMap.get(activeFilter);
        const arr = byFolder.get(f.id) || [];
        const matched = arr.filter(b => bookMatchesQuery(b, q, { titleOf, folderName: f.name }));
        matchedCount = matched.length;
        if (matched.length || (includeEmpty && !q)) {
            groups.push({
                id: f.id,
                name: f.name,
                isUncategorized: false,
                books: matched,
                totalCount: arr.length,
                liveCount: countsByFolder[f.id].live,
            });
        }
    } else {
        for (const f of allFolders) {
            const arr = byFolder.get(f.id) || [];
            const matched = arr.filter(b => bookMatchesQuery(b, q, { titleOf, folderName: f.name }));
            matchedCount += matched.length;
            if (matched.length || (includeEmpty && !q)) {
                groups.push({
                    id: f.id,
                    name: f.name,
                    isUncategorized: false,
                    books: matched,
                    totalCount: arr.length,
                    liveCount: countsByFolder[f.id].live,
                });
            }
        }
        const uncatMatched = uncatAll.filter(b => bookMatchesQuery(b, q, { titleOf, folderName: '' }));
        matchedCount += uncatMatched.length;
        if (uncatMatched.length) {
            groups.push({
                id: NO_FOLDER,
                name: 'ไม่มีโฟลเดอร์',
                isUncategorized: true,
                books: uncatMatched,
                totalCount: uncatAll.length,
                liveCount: uncatLive,
            });
        }
    }

    return {
        groups,
        activeFilter,
        matchedCount,
        counts: {
            all: allBooks.length,
            uncategorized: uncatAll.length,
            uncategorizedLive: uncatLive,
            byFolder: countsByFolder,
        },
    };
}

/** Return `{ index, count }` of a book among siblings in the same folder. */
export function bookSiblingPosition(books, id, folders) {
    if (!Array.isArray(books)) return { index: -1, count: 0 };
    const target = books.find(b => b?.id === id);
    if (!target) return { index: -1, count: 0 };
    const fid = resolveBookFolderId(target, folders);
    const siblings = books.filter(b => resolveBookFolderId(b, folders) === fid);
    return { index: siblings.indexOf(target), count: siblings.length };
}

/** Swap a book with its previous/next sibling within the same folder in place. */
export function moveBookInFolder(books, id, dir, folders) {
    if (!Array.isArray(books) || !dir) return false;
    const step = dir < 0 ? -1 : 1;
    const targetIdx = books.findIndex(b => b?.id === id);
    if (targetIdx < 0) return false;
    const fid = resolveBookFolderId(books[targetIdx], folders);
    const siblingIndices = [];
    for (let i = 0; i < books.length; i++) {
        if (resolveBookFolderId(books[i], folders) === fid) siblingIndices.push(i);
    }
    const pos = siblingIndices.indexOf(targetIdx);
    const nextPos = pos + step;
    if (nextPos < 0 || nextPos >= siblingIndices.length) return false;
    const a = siblingIndices[pos];
    const b = siblingIndices[nextPos];
    [books[a], books[b]] = [books[b], books[a]];
    return true;
}

/** Swap a folder up or down in `folders` in place. */
export function moveFolder(folders, id, dir) {
    if (!Array.isArray(folders) || !dir) return false;
    const i = folders.findIndex(f => f?.id === id);
    const j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= folders.length) return false;
    [folders[i], folders[j]] = [folders[j], folders[i]];
    return true;
}

/** Delete a folder while moving all its books safely to uncategorized (`''`). */
export function deleteFolderFromState(books, folders, folderId) {
    if (!Array.isArray(folders)) return { removed: null, movedCount: 0 };
    const i = folders.findIndex(f => f?.id === folderId);
    if (i < 0) return { removed: null, movedCount: 0 };
    const [removed] = folders.splice(i, 1);
    let movedCount = 0;
    if (Array.isArray(books)) {
        for (const b of books) {
            if (b && b.folder === folderId) {
                b.folder = '';
                movedCount++;
            }
        }
    }
    return { removed, movedCount };
}

/** Build JSON-safe export payload for books and their folders. */
export function buildBooksExport(books, folders, { titleOf = (b) => String(b?.title ?? '') } = {}) {
    const allFolders = Array.isArray(folders) ? folders : [];
    const nameById = new Map();
    const outFolders = [];
    for (const f of allFolders) {
        const name = normalizeFolderName(f?.name);
        if (f?.id && name) {
            nameById.set(f.id, name);
            outFolders.push({ name });
        }
    }
    const outBooks = (Array.isArray(books) ? books : []).map(b => {
        const folderName = b?.folder ? (nameById.get(b.folder) || '') : '';
        const row = { title: titleOf(b), text: String(b?.text ?? ''), on: !!b?.on };
        if (folderName) row.folder = folderName;
        return row;
    });
    return { books: outBooks, folders: outFolders };
}

/**
 * Pure import planner for notebooks + folders.
 * Deduplicates books by `title + \0 + text`, reuses existing folders by name
 * (case-insensitive), creates missing folders up to `maxFolders`, and respects
 * `maxBooks` (accounting for replacing an initial blank book).
 */
export function planBookImport(incomingBooks, incomingFolders, existingBooks, existingFolders, {
    titleOf = (b) => String(b?.title ?? ''),
    bookHasContent = (b) => !!(String(b?.text ?? '').trim() || String(b?.title ?? '').trim()),
    maxBooks = MAX_BOOKS,
    maxFolders = MAX_FOLDERS,
    makeId = () => Math.random().toString(36).slice(2, 10),
    mainBookId = 'main',
} = {}) {
    const curBooks = Array.isArray(existingBooks) ? existingBooks : [];
    const curFolders = Array.isArray(existingFolders) ? existingFolders : [];
    const inBooks = Array.isArray(incomingBooks) ? incomingBooks : [];
    const inFolders = Array.isArray(incomingFolders) ? incomingFolders : [];

    const nameToId = new Map();
    for (const f of curFolders) {
        const norm = normalizeFolderName(f?.name);
        if (f?.id && norm) nameToId.set(norm.toLowerCase(), f.id);
    }

    const foldersToAdd = [];
    let folderCount = curFolders.length;
    let skippedFoldersFull = 0;

    const ensureFolder = (rawName) => {
        const name = normalizeFolderName(rawName);
        if (!name) return '';
        const key = name.toLowerCase();
        if (nameToId.has(key)) return nameToId.get(key);
        if (folderCount >= maxFolders) {
            skippedFoldersFull++;
            return '';
        }
        const id = makeId();
        folderCount++;
        nameToId.set(key, id);
        foldersToAdd.push({ id, name });
        return id;
    };

    for (const f of inFolders) {
        ensureFolder(typeof f === 'string' ? f : f?.name);
    }

    const dedupKey = (title, text) => String(title ?? '') + '\u0000' + String(text ?? '');
    const seen = new Set(curBooks.map(b => dedupKey(titleOf(b), b?.text)));
    const blank = curBooks.length === 1 && !bookHasContent(curBooks[0]);

    const booksToAdd = [];
    let skippedDup = 0;
    let skippedFull = 0;
    let replaceBlank = false;
    let totalCount = curBooks.length;

    for (const b of inBooks) {
        if (!b || typeof b.text !== 'string' || !bookHasContent(b)) continue;
        const k = dedupKey(b.title, b.text);
        if (seen.has(k)) {
            skippedDup++;
            continue;
        }
        seen.add(k);
        const effectiveCount = replaceBlank ? totalCount : (blank ? 0 : totalCount);
        if (effectiveCount >= maxBooks) {
            skippedFull++;
            continue;
        }
        if (blank && !replaceBlank) {
            replaceBlank = true;
            totalCount = 0;
        }
        const folderId = ensureFolder(b.folder);
        const id = totalCount === 0 ? mainBookId : makeId();
        totalCount++;
        const entry = {
            id,
            title: String(b.title || '').slice(0, 40),
            text: b.text,
            on: b.on !== false,
        };
        if (folderId) entry.folder = folderId;
        booksToAdd.push(entry);
    }

    return {
        foldersToAdd,
        booksToAdd,
        replaceBlank,
        skippedDup,
        skippedFull,
        skippedFoldersFull,
    };
}

// ───────────────────────── bot scope ─────────────────────────

/** Ordered command scopes from broadest to most specific. */
export const SCOPES = Object.freeze(['global', 'bot', 'chat']);

/**
 * Resolve the active character or group identity for the "บอทนี้" scope.
 * Returns `{ key, name, isGroup }` or `null` when no bot/group is open.
 * Key format matches `currentWho()` (`c:<avatar>` or `g:<groupId>`).
 */
export function resolveBotIdentity({
    groupId = null,
    groups = [],
    characterId = null,
    characters = [],
    name2 = '',
    hasChat = false,
} = {}) {
    if (groupId != null && String(groupId) !== '') {
        const gid = String(groupId);
        const g = Array.isArray(groups) ? groups.find(x => String(x?.id) === gid) : null;
        return { key: 'g:' + gid, name: String(g?.name || 'แชทกลุ่ม'), isGroup: true };
    }
    const ch = characterId != null && characterId !== '' ? characters?.[characterId] : null;
    if (ch) {
        const raw = String(ch.avatar || ch.name || name2 || '').trim();
        if (!raw) return null;
        return { key: 'c:' + raw, name: String(ch.name || name2 || raw).trim(), isGroup: false };
    }
    if (hasChat) {
        const raw = String(name2 || '').trim();
        if (raw) return { key: 'c:' + raw, name: raw, isGroup: false };
    }
    return null;
}

/** Expand a scope argument (`global | bot | chat | all`) into ordered scope names. */
export function resolveScopeFilter(scope) {
    if (scope === 'global' || scope === 'bot' || scope === 'chat') return [scope];
    return [...SCOPES];
}

const isValidItem = (x) => !!(x && typeof x.text === 'string' && x.text.trim());

/** Count non-empty bots and total valid items in a `{ [botKey]: Item[] }` map. */
export function countBotItems(botsMap) {
    if (!botsMap || typeof botsMap !== 'object' || Array.isArray(botsMap)) {
        return { botCount: 0, itemCount: 0 };
    }
    let botCount = 0;
    let itemCount = 0;
    for (const [k, arr] of Object.entries(botsMap)) {
        if (!k || !Array.isArray(arr)) continue;
        const valid = arr.filter(isValidItem);
        if (valid.length) {
            botCount++;
            itemCount += valid.length;
        }
    }
    return { botCount, itemCount };
}

/** Build a clean `{ [botKey]: Item[] }` payload for JSON export, omitting empty entries. */
export function cleanBotsExport(botsMap) {
    const out = {};
    if (!botsMap || typeof botsMap !== 'object' || Array.isArray(botsMap)) return out;
    for (const [k, arr] of Object.entries(botsMap)) {
        if (!k || !Array.isArray(arr)) continue;
        const valid = arr.filter(isValidItem);
        if (valid.length) out[k] = valid;
    }
    return out;
}

/**
 * Pure import planner for per-bot commands (`{ [botKey]: Item[] }`).
 * Deduplicates items per bot by `title + \0 + text` without deleting existing entries.
 */
export function planBotsImport(incomingBots, existingBots, { asItem = (x) => ({ ...x }) } = {}) {
    const dedupKey = (x) => String(x?.title ?? '') + '\u0000' + String(x?.text ?? '');
    const entriesToAdd = [];
    let addedItems = 0;
    let skippedDup = 0;
    const cleanIn = cleanBotsExport(incomingBots);
    const curMap = existingBots && typeof existingBots === 'object' && !Array.isArray(existingBots) ? existingBots : {};

    for (const [botKey, arr] of Object.entries(cleanIn)) {
        const have = Array.isArray(curMap[botKey]) ? curMap[botKey] : [];
        const seen = new Set(have.map(dedupKey));
        const toAdd = [];
        for (const x of arr) {
            const k = dedupKey(x);
            if (seen.has(k)) {
                skippedDup++;
                continue;
            }
            seen.add(k);
            toAdd.push(asItem(x));
        }
        if (toAdd.length) {
            entriesToAdd.push({ botKey, items: toAdd });
            addedItems += toAdd.length;
        }
    }

    return {
        entriesToAdd,
        addedItems,
        touchedBots: entriesToAdd.length,
        skippedDup,
    };
}


