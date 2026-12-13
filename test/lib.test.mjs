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
