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
