import test from 'node:test';
import assert from 'node:assert/strict';
import {
    POS,
    ROLE,
    roleName,
    normBossRole,
    formatRegularBody,
    buildRegularPrompt,
    buildTailMessages,
    findTailInsertIndex,
    injectIntoChat,
    ensureTailMessages,
    makePromptAnchor,
    matchesPromptAnchor,
    summarizeTailMessages,
    NO_FOLDER,
    normalizeFolderName,
    findFolderByName,
    resolveBookFolderId,
    groupBooksByFolder,
    bookSiblingPosition,
    moveBookInFolder,
    moveFolder,
    deleteFolderFromState,
    buildBooksExport,
    planBookImport,
    SCOPES,
    resolveBotIdentity,
    resolveScopeFilter,
    countBotItems,
    cleanBotsExport,
    planBotsImport,
} from '../lib.js';

const DEFAULT_TPL = '[OOC: Standing instructions.\n{{list}}]';

test('normBossRole normalizes system, user, numbers, and empty values', () => {
    assert.equal(normBossRole(null), null);
    assert.equal(normBossRole(undefined), null);
    assert.equal(normBossRole(''), null);
    assert.equal(normBossRole(0), ROLE.SYSTEM);
    assert.equal(normBossRole('0'), ROLE.SYSTEM);
    assert.equal(normBossRole('system'), ROLE.SYSTEM);
    assert.equal(normBossRole(1), ROLE.USER);
    assert.equal(normBossRole('1'), ROLE.USER);
    assert.equal(normBossRole('user'), ROLE.USER);
    assert.equal(normBossRole(2), null);
    assert.equal(normBossRole('assistant'), null);
});

test('formatRegularBody keeps bullets for single-line items and preserves newlines for multiline items', () => {
    const items = [
        { it: { text: 'Stay in character.' } },
        { it: { text: '[Pacing Override]\nDeepen the current beat.\nNo sudden arrivals.' } },
    ];
    assert.equal(
        formatRegularBody(items),
        '- Stay in character.\n[Pacing Override]\nDeepen the current beat.\nNo sudden arrivals.',
    );
});

test('buildRegularPrompt excludes Last Boss items completely', () => {
    const items = [
        { it: { text: 'No user control', lastBoss: false } },
        { it: { text: '[Pacing Override]\nSlow down.', lastBoss: true } },
    ];
    const out = buildRegularPrompt(items, DEFAULT_TPL, DEFAULT_TPL);
    assert.equal(out, '[OOC: Standing instructions.\n- No user control]');
    assert.equal(buildRegularPrompt([items[1]], DEFAULT_TPL, DEFAULT_TPL), '');
});

test('buildTailMessages emits only Last Boss items when global position is IN_CHAT', () => {
    const items = [
        { it: { text: 'Normal OOC', lastBoss: false } },
        { it: { text: '[Pacing Override]\nKeep {{char}} grounded.', lastBoss: true, bossRole: ROLE.USER } },
    ];
    const msgs = buildTailMessages(items, {
        position: POS.IN_CHAT,
        defaultRole: ROLE.SYSTEM,
        template: DEFAULT_TPL,
        defaultTemplate: DEFAULT_TPL,
        substitute: (s) => s.replace('{{char}}', 'Oswin'),
    });
    assert.deepEqual(msgs, [
        { role: 'user', content: '[Pacing Override]\nKeep Oswin grounded.' },
    ]);
});

test('buildTailMessages merges consecutive Last Boss items with same role and separates different roles', () => {
    const items = [
        { it: { text: '[Pacing Override]\nLine A', lastBoss: true, bossRole: ROLE.USER } },
        { it: { text: '[Scene Lock]\nLine B', lastBoss: true, bossRole: ROLE.USER } },
        { it: { text: '[System Guard]\nLine C', lastBoss: true, bossRole: ROLE.SYSTEM } },
        { it: { text: '[Fallback Role]', lastBoss: true, bossRole: null } },
    ];
    const msgs = buildTailMessages(items, {
        position: POS.IN_CHAT,
        defaultRole: ROLE.SYSTEM,
    });
    assert.deepEqual(msgs, [
        { role: 'user', content: '[Pacing Override]\nLine A\n\n[Scene Lock]\nLine B' },
        { role: 'system', content: '[System Guard]\nLine C\n\n[Fallback Role]' },
    ]);
});

test('buildTailMessages includes regular prompt before Last Boss when global position is AFTER_PHI', () => {
    const items = [
        { it: { text: 'Write in Thai.', lastBoss: false } },
        { it: { text: '[Scene Lock]', lastBoss: true, bossRole: ROLE.USER } },
    ];
    const msgs = buildTailMessages(items, {
        position: POS.AFTER_PHI,
        defaultRole: ROLE.SYSTEM,
        template: DEFAULT_TPL,
        defaultTemplate: DEFAULT_TPL,
    });
    assert.deepEqual(msgs, [
        { role: 'system', content: '[OOC: Standing instructions.\n- Write in Thai.]' },
        { role: 'user', content: '[Scene Lock]' },
    ]);
});

test('findTailInsertIndex and injectIntoChat place messages after PHI and before trailing assistant prefill', () => {
    const chat = [
        { role: 'system', content: 'Main Prompt' },
        { role: 'user', content: 'Hello' },
        { role: 'system', content: 'Post-History Instructions' },
        { role: 'user', content: 'omega_firewall' },
        { role: 'assistant', content: '<think>\n' },
    ];
    assert.equal(findTailInsertIndex(chat), 4);
    const idx = injectIntoChat(chat, [{ role: 'user', content: '[Pacing Override]' }]);
    assert.equal(idx, 4);
    assert.deepEqual(chat.map(m => `${m.role}:${m.content}`), [
        'system:Main Prompt',
        'user:Hello',
        'system:Post-History Instructions',
        'user:omega_firewall',
        'user:[Pacing Override]',
        'assistant:<think>\n',
    ]);
});

test('injectIntoChat appends at very end when there is no assistant prefill', () => {
    const chat = [
        { role: 'system', content: 'Main' },
        { role: 'user', content: 'Hi' },
        { role: 'system', content: 'PHI' },
    ];
    const idx = injectIntoChat(chat, [{ role: 'user', content: '[Scene Lock]' }]);
    assert.equal(idx, 3);
    assert.equal(chat[3].content, '[Scene Lock]');
});

test('injectIntoChat skips multiple trailing assistant messages (Continue / prefill)', () => {
    const chat = [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Partial reply...' },
        { role: 'assistant', content: '<think>' },
    ];
    assert.equal(findTailInsertIndex(chat), 1);
    injectIntoChat(chat, [{ role: 'system', content: '[Override]' }]);
    assert.equal(chat[1].content, '[Override]');
    assert.equal(chat[2].role, 'assistant');
    assert.equal(chat[3].role, 'assistant');
});

test('roleName maps numeric roles cleanly', () => {
    assert.equal(roleName(ROLE.SYSTEM), 'system');
    assert.equal(roleName(ROLE.USER), 'user');
    assert.equal(roleName(ROLE.ASSISTANT), 'assistant');
    assert.equal(roleName(99), 'system');
});

test('normalizeFolderName trims and caps length, findFolderByName matches case-insensitively', () => {
    assert.equal(normalizeFolderName('  ตัวละคร  '), 'ตัวละคร');
    assert.equal(normalizeFolderName('a'.repeat(60)).length, 40);
    const folders = [{ id: 'f1', name: 'Arc 1' }, { id: 'f2', name: 'ตัวละคร' }];
    assert.equal(findFolderByName(folders, '  arc 1 ')?.id, 'f1');
    assert.equal(findFolderByName(folders, 'ตัวละคร')?.id, 'f2');
    assert.equal(findFolderByName(folders, 'ไม่มี'), null);
});

test('groupBooksByFolder keeps flat group when no folders exist and filters by search', () => {
    const books = [
        { id: 'main', title: 'ข้อมูลหลัก', text: 'แพ้ถั่ว', on: true },
        { id: 'b2', title: 'ไอเดีย', text: 'ไปเมืองหลวง', on: false },
    ];
    const all = groupBooksByFolder(books, [], { isLive: b => b.on });
    assert.equal(all.groups.length, 1);
    assert.equal(all.groups[0].books.length, 2);
    assert.equal(all.groups[0].liveCount, 1);

    const hit = groupBooksByFolder(books, [], { query: 'เมืองหลวง', isLive: b => b.on });
    assert.equal(hit.matchedCount, 1);
    assert.equal(hit.groups[0].books[0].id, 'b2');

    const miss = groupBooksByFolder(books, [], { query: 'ไม่เจอ' });
    assert.equal(miss.matchedCount, 0);
    assert.equal(miss.groups.length, 0);
});

test('groupBooksByFolder groups by folder order, treats orphan folder IDs as uncategorized, and searches folder names', () => {
    const folders = [
        { id: 'f1', name: 'ตัวละคร' },
        { id: 'f2', name: 'ไทม์ไลน์' },
        { id: 'f3', name: 'ว่าง' },
    ];
    const books = [
        { id: 'main', title: 'กฎหลัก', text: 'ห้ามลืม', on: true },
        { id: 'b2', title: 'คุณชาย', text: 'แผลเป็นที่ข้อมือ', on: true, folder: 'f1' },
        { id: 'b3', title: 'บทที่ 1', text: 'พบกันที่โรงเตี๊ยม', on: false, folder: 'f2' },
        { id: 'b4', title: 'สมุดหลุด', text: 'เคยอยู่โฟลเดอร์ที่ถูกลบ', on: true, folder: 'deleted_id' },
    ];

    const res = groupBooksByFolder(books, folders, { isLive: b => b.on });
    assert.deepEqual(res.groups.map(g => [g.id, g.books.map(b => b.id)]), [
        ['f1', ['b2']],
        ['f2', ['b3']],
        ['f3', []],
        [NO_FOLDER, ['main', 'b4']],
    ]);
    assert.equal(res.counts.byFolder.f1.live, 1);
    assert.equal(res.counts.byFolder.f2.live, 0);
    assert.equal(res.counts.uncategorized, 2);
    assert.equal(res.counts.uncategorizedLive, 2);

    // includeEmpty: false hides empty folders (used in floating window picker)
    const compact = groupBooksByFolder(books, folders, { includeEmpty: false });
    assert.deepEqual(compact.groups.map(g => g.id), ['f1', 'f2', NO_FOLDER]);

    // Search matches folder name too and omits non-matching empty folders
    const byFolderName = groupBooksByFolder(books, folders, { query: 'ไทม์ไลน์' });
    assert.deepEqual(byFolderName.groups.map(g => g.id), ['f2']);
    assert.equal(byFolderName.matchedCount, 1);

    // Filter to specific folder or NO_FOLDER or invalid fallback
    const onlyF1 = groupBooksByFolder(books, folders, { filter: 'f1' });
    assert.deepEqual(onlyF1.groups.map(g => g.id), ['f1']);
    const onlyUncat = groupBooksByFolder(books, folders, { filter: NO_FOLDER });
    assert.deepEqual(onlyUncat.groups.map(g => g.id), [NO_FOLDER]);
    assert.deepEqual(onlyUncat.groups[0].books.map(b => b.id), ['main', 'b4']);
    const fallback = groupBooksByFolder(books, folders, { filter: 'nonexistent' });
    assert.equal(fallback.activeFilter, 'all');
});

test('moveBookInFolder swaps only among siblings in the same folder', () => {
    const folders = [{ id: 'f1', name: 'A' }, { id: 'f2', name: 'B' }];
    const books = [
        { id: 'a1', folder: 'f1' },
        { id: 'b1', folder: 'f2' },
        { id: 'a2', folder: 'f1' },
        { id: 'u1', folder: '' },
        { id: 'a3', folder: 'f1' },
    ];
    assert.deepEqual(bookSiblingPosition(books, 'a2', folders), { index: 1, count: 3 });
    assert.equal(moveBookInFolder(books, 'a1', -1, folders), false);
    assert.equal(moveBookInFolder(books, 'a2', -1, folders), true);
    assert.deepEqual(books.map(b => b.id), ['a2', 'b1', 'a1', 'u1', 'a3']);
    assert.equal(moveBookInFolder(books, 'a1', 1, folders), true);
    assert.deepEqual(books.map(b => b.id), ['a2', 'b1', 'a3', 'u1', 'a1']);
});

test('moveFolder and deleteFolderFromState preserve books safely', () => {
    const folders = [{ id: 'f1', name: 'หนึ่ง' }, { id: 'f2', name: 'สอง' }, { id: 'f3', name: 'สาม' }];
    const books = [
        { id: 'b1', folder: 'f2' },
        { id: 'b2', folder: 'f1' },
        { id: 'b3', folder: 'f2' },
    ];
    assert.equal(moveFolder(folders, 'f1', -1), false);
    assert.equal(moveFolder(folders, 'f2', -1), true);
    assert.deepEqual(folders.map(f => f.id), ['f2', 'f1', 'f3']);

    const { removed, movedCount } = deleteFolderFromState(books, folders, 'f2');
    assert.equal(removed?.name, 'สอง');
    assert.equal(movedCount, 2);
    assert.deepEqual(folders.map(f => f.id), ['f1', 'f3']);
    assert.equal(books.length, 3);
    assert.equal(resolveBookFolderId(books[0], folders), '');
    assert.equal(resolveBookFolderId(books[1], folders), 'f1');
    assert.equal(resolveBookFolderId(books[2], folders), '');
});

test('buildBooksExport and planBookImport round-trip folders, deduplicate, and handle legacy backups', () => {
    const folders = [{ id: 'f1', name: 'ตัวละคร' }, { id: 'f2', name: 'ว่างไว้' }];
    const books = [
        { id: 'main', title: 'กฎหลัก', text: 'ข้อ 1', on: true },
        { id: 'b2', title: 'คุณชาย', text: 'สูง 185', on: false, folder: 'f1' },
    ];
    const exported = buildBooksExport(books, folders);
    assert.deepEqual(exported.folders, [{ name: 'ตัวละคร' }, { name: 'ว่างไว้' }]);
    assert.deepEqual(exported.books, [
        { title: 'กฎหลัก', text: 'ข้อ 1', on: true },
        { title: 'คุณชาย', text: 'สูง 185', on: false, folder: 'ตัวละคร' },
    ]);

    let seq = 0;
    const makeId = () => `id_${++seq}`;

    // Import into an empty chat (single blank book gets replaced, first book becomes main)
    const freshPlan = planBookImport(
        exported.books,
        exported.folders,
        [{ id: 'main', title: '', text: '', on: true }],
        [],
        { makeId },
    );
    assert.equal(freshPlan.replaceBlank, true);
    assert.equal(freshPlan.foldersToAdd.length, 2);
    assert.equal(freshPlan.booksToAdd.length, 2);
    assert.equal(freshPlan.booksToAdd[0].id, 'main');
    assert.equal(freshPlan.booksToAdd[0].folder, undefined);
    assert.equal(freshPlan.booksToAdd[1].folder, freshPlan.foldersToAdd[0].id);

    // Import into a chat that already has one matching folder & one duplicate book
    const mergePlan = planBookImport(
        [
            { title: 'คุณชาย', text: 'สูง 185', on: false, folder: 'ตัวละคร' },
            { title: 'แม่ทัพ', text: 'ถือหอก', on: true, folder: 'ตัวละคร' },
            { title: 'โน้ตเก่า', text: 'ไม่มีโฟลเดอร์', on: true },
        ],
        [{ name: 'ตัวละคร' }],
        [{ id: 'main', title: 'คุณชาย', text: 'สูง 185', on: true, folder: 'existing_f' }],
        [{ id: 'existing_f', name: 'ตัวละคร' }],
        { makeId },
    );
    assert.equal(mergePlan.replaceBlank, false);
    assert.equal(mergePlan.foldersToAdd.length, 0);
    assert.equal(mergePlan.skippedDup, 1);
    assert.equal(mergePlan.booksToAdd.length, 2);
    assert.equal(mergePlan.booksToAdd[0].folder, 'existing_f');
    assert.equal(mergePlan.booksToAdd[1].folder, undefined);

    // Respects maxBooks cap
    const capPlan = planBookImport(
        [
            { title: 'A', text: '1', on: true },
            { title: 'B', text: '2', on: true },
        ],
        [],
        [{ id: 'main', title: 'Exist', text: '0', on: true }],
        [],
        { maxBooks: 2, makeId },
    );
    assert.equal(capPlan.booksToAdd.length, 1);
    assert.equal(capPlan.skippedFull, 1);
});

test('SCOPES orders global, bot, chat from broadest to most specific', () => {
    assert.deepEqual(SCOPES, ['global', 'bot', 'chat']);
    assert.deepEqual(resolveScopeFilter('global'), ['global']);
    assert.deepEqual(resolveScopeFilter('bot'), ['bot']);
    assert.deepEqual(resolveScopeFilter('chat'), ['chat']);
    assert.deepEqual(resolveScopeFilter('all'), ['global', 'bot', 'chat']);
    assert.deepEqual(resolveScopeFilter(''), ['global', 'bot', 'chat']);
});

test('resolveBotIdentity handles characters, groups, fallback name2, and no selection', () => {
    assert.equal(resolveBotIdentity({}), null);
    assert.equal(resolveBotIdentity({ characterId: undefined, characters: [], name2: 'Stale', hasChat: false }), null);

    // Character selected by avatar (persists across new chats/routes for same bot)
    assert.deepEqual(
        resolveBotIdentity({
            characterId: 0,
            characters: [{ avatar: 'Remy.png', name: 'เรมี' }],
            name2: 'เรมี',
        }),
        { key: 'c:Remy.png', name: 'เรมี', isGroup: false },
    );

    // Group chat selected
    assert.deepEqual(
        resolveBotIdentity({
            groupId: 'grp-42',
            groups: [{ id: 'grp-42', name: 'แก๊งนักสืบ' }],
            characterId: 0,
            characters: [{ avatar: 'Remy.png', name: 'เรมี' }],
        }),
        { key: 'g:grp-42', name: 'แก๊งนักสืบ', isGroup: true },
    );

    // Fallback to name2 when chat is open but character list entry missing
    assert.deepEqual(
        resolveBotIdentity({ name2: 'Vesper', hasChat: true }),
        { key: 'c:Vesper', name: 'Vesper', isGroup: false },
    );
});

test('countBotItems, cleanBotsExport, and planBotsImport handle per-bot backups cleanly', () => {
    const bots = {
        'c:Remy.png': [
            { title: 'สำเนียงฝรั่งเศส', text: 'Subtle French cadence.', enabled: true },
            { title: 'ว่าง', text: '   ', enabled: true },
        ],
        'c:Empty.png': [],
        'g:grp-1': [
            { title: 'โทนเรื่อง', text: 'Keep banter sharp.', enabled: false },
        ],
    };

    assert.deepEqual(countBotItems(bots), { botCount: 2, itemCount: 2 });
    assert.deepEqual(countBotItems(null), { botCount: 0, itemCount: 0 });

    const cleaned = cleanBotsExport(bots);
    assert.deepEqual(Object.keys(cleaned), ['c:Remy.png', 'g:grp-1']);
    assert.equal(cleaned['c:Remy.png'].length, 1);

    const existing = {
        'c:Remy.png': [
            { id: 'old1', title: 'สำเนียงฝรั่งเศส', text: 'Subtle French cadence.', enabled: false },
        ],
    };
    const incoming = {
        'c:Remy.png': [
            { title: 'สำเนียงฝรั่งเศส', text: 'Subtle French cadence.', enabled: true },
            { title: 'ไม่ใจอ่อน', text: 'Stay guarded.', enabled: true },
        ],
        'g:grp-1': [
            { title: 'โทนเรื่อง', text: 'Keep banter sharp.', enabled: true },
        ],
    };

    let seq = 0;
    const plan = planBotsImport(incoming, existing, {
        asItem: (x) => ({ id: `n${++seq}`, title: x.title, text: x.text, enabled: !!x.enabled }),
    });
    assert.equal(plan.skippedDup, 1);
    assert.equal(plan.addedItems, 2);
    assert.equal(plan.touchedBots, 2);
    assert.deepEqual(plan.entriesToAdd, [
        { botKey: 'c:Remy.png', items: [{ id: 'n1', title: 'ไม่ใจอ่อน', text: 'Stay guarded.', enabled: true }] },
        { botKey: 'g:grp-1', items: [{ id: 'n2', title: 'โทนเรื่อง', text: 'Keep banter sharp.', enabled: true }] },
    ]);
});

test('ensureTailMessages is idempotent, moves back to tail after later injections, and re-injects if stripped', () => {
    const boss = [{ role: 'user', content: '[SCENE LOCK]\nNo interruptions.' }];
    const chat = [
        { role: 'system', content: 'Main' },
        { role: 'user', content: 'Hello' },
        { role: 'system', content: '<final_gate>' },
        { role: 'assistant', content: '<think>\n' },
    ];

    // Stage 1: initial injection before trailing assistant prefill
    const r1 = ensureTailMessages(chat, boss);
    assert.equal(r1.status, 'injected');
    assert.equal(r1.index, 3);
    assert.deepEqual(chat.map(m => m.content), ['Main', 'Hello', '<final_gate>', '[SCENE LOCK]\nNo interruptions.', '<think>\n']);

    // Stage 2: already at tail → no duplicate
    const r2 = ensureTailMessages(chat, boss);
    assert.equal(r2.status, 'already_at_tail');
    assert.equal(chat.length, 5);

    // Another extension appends <omega_finish> after Last Boss (before prefill)
    chat.splice(4, 0, { role: 'system', content: '<omega_finish>' });
    const r3 = ensureTailMessages(chat, boss);
    assert.equal(r3.status, 'moved_to_tail');
    assert.deepEqual(chat.map(m => m.content), ['Main', 'Hello', '<final_gate>', '<omega_finish>', '[SCENE LOCK]\nNo interruptions.', '<think>\n']);

    // Another extension strips Last Boss completely → re-injected
    chat.splice(4, 1);
    const r4 = ensureTailMessages(chat, boss);
    assert.equal(r4.status, 'injected');
    assert.deepEqual(chat.map(m => m.content), ['Main', 'Hello', '<final_gate>', '<omega_finish>', '[SCENE LOCK]\nNo interruptions.', '<think>\n']);
});

test('makePromptAnchor and matchesPromptAnchor accept copies of the same chat prompt and reject unrelated generateRaw calls', () => {
    const chat = [
        { role: 'system', content: 'You are the Narrator — main system prompt...' },
        { role: 'user', content: 'Hi Silver!' },
        { role: 'system', content: '<final_gate>' },
    ];
    const anchor = makePromptAnchor(chat);
    assert.equal(matchesPromptAnchor(chat, anchor), true);
    const cloned = chat.map(m => ({ ...m }));
    assert.equal(matchesPromptAnchor(cloned, anchor), true);
    const rawJob = [
        { role: 'system', content: 'You are a background story architect.' },
        { role: 'user', content: 'Analyze recent messages and return JSON.' },
    ];
    assert.equal(matchesPromptAnchor(rawJob, anchor), false);
});

test('summarizeTailMessages returns compact snippets of the last N messages', () => {
    const chat = [
        { role: 'system', content: 'First' },
        { role: 'user', content: 'Line 1\nLine 2' },
        { role: 'system', content: 'A'.repeat(120) },
    ];
    const sum = summarizeTailMessages(chat, 2);
    assert.equal(sum.length, 2);
    assert.equal(sum[0].index, 1);
    assert.equal(sum[0].role, 'user');
    assert.equal(sum[0].snippet, 'Line 1 Line 2');
    assert.equal(sum[1].index, 2);
    assert.equal(sum[1].chars, 120);
    assert.ok(sum[1].snippet.endsWith('…'));
});


