import { expect, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const { window, load, startHost } = await createFrontend();

await startHost();
await load('script.js');
const openai = await load('scripts/openai.js');
const { power_user } = await load('scripts/power-user.js');
const { macros, initRegisterMacros } = await load('scripts/macros/macro-system.js');
const { createMacroContextFromSnapshot, updateFrozenMacroContext } = await load('scripts/tauritavern/agent/frozen-run-input-snapshot.js');
initRegisterMacros();
const ajax = window.jQuery.ajax;
window.jQuery.ajax = options => options.url?.startsWith('/api/tokenizers/openai/count-batch')
    ? Promise.resolve({ token_counts: JSON.parse(options.data).map(() => 3) })
    : ajax(options);

const NOTE = [{ identifier: 'note', name: 'Note', role: 'system', content: 'note' }];
// A tool turn is inserted as one group, apart from the other injected prompts.
const TOOL_TURN = [
    {
        identifier: 'call', name: 'Call', role: 'assistant', content: '',
        fields: { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_state', arguments: {} } }] },
    },
    { identifier: 'result', name: 'Result', role: 'tool', content: 'state', fields: { tool_call_id: 'call_1' } },
];
const EXAMPLE_DIALOGUES = [[{ content: 'example a' }], [{ content: 'example b' }], [{ content: 'example c' }]];

/**
 * Captures the generation context with History Trim Step set in User Settings.
 * @param {unknown} [historyTrimStep] - Left out, as in User Settings saved before the option existed.
 */
function captureWithStep(historyTrimStep) {
    const saved = power_user.history_trim_step;
    if (historyTrimStep !== undefined) {
        power_user.history_trim_step = historyTrimStep;
    }
    try {
        return macros.captureContext();
    } finally {
        power_user.history_trim_step = saved;
    }
}

/** Rebuilds the context of an Agent Run saved before History Trim Step existed. */
function rebuildRunSavedBeforeTheStep() {
    const snapshot = updateFrozenMacroContext({}, macros.captureContext());
    delete snapshot.macroContext.settings.history_trim_step;
    return createMacroContextFromSnapshot(snapshot, { extensionPrompts: {} });
}

/**
 * Assembles a prompt for a chat of `chatLength` messages that outgrows the context.
 * @param {number} chatLength
 * @param {unknown} [historyTrimStep] - The User Settings step; left out, the saved default.
 * @param {number} [noteDepth] - Injects `entries` into the chat at this depth.
 * @param {number[]} [emptyNumbers] - Chat messages left empty, which are never sent.
 * @param {object} [macroContext] - The generation context, captured with `historyTrimStep` unless given.
 * @param {object[]} [entries] - The preset entries injected at `noteDepth`, or at a depth of their own; left out, a one-token note.
 * @returns {Promise<{ history: number[], examples: string[], entriesSent: number }>} Chat message numbers sent, oldest first, example texts sent, and how many injected entries were sent.
 */
async function assemble(chatLength, historyTrimStep, noteDepth, emptyNumbers = [], macroContext = captureWithStep(historyTrimStep), entries = NOTE) {
    const settings = openai.normalizeChatCompletionSettingsForPromptAssembly({
        chat_completion_source: 'moonshot', moonshot_model: 'kimi-k3',
        openai_max_context: 96, openai_max_tokens: 16,
    });
    const order = ['main', 'dialogueExamples', 'chatHistory'];
    if (noteDepth !== undefined) {
        for (const entry of entries) {
            settings.prompts.push({ injection_depth: noteDepth, ...entry, system_prompt: false, injection_position: 1, injection_order: 100 });
            order.push(entry.identifier);
        }
    }
    settings.prompt_order = [{
        character_id: 100001,
        order: order.map(identifier => ({ identifier, enabled: true })),
    }];
    const chat = Array.from({ length: chatLength }, (_, number) => ({
        role: number % 2 ? 'assistant' : 'user', content: emptyNumbers.includes(number) ? '' : `message ${number}`, sourceCount: 1,
    }));
    const { messages } = await openai.assembleOpenAIChatCompletionPrompt({
        settings, macroContext, agentMode: false, generationType: 'normal',
        // Prompt assembly receives the chat newest first.
        promptInputs: { messages: chat.reverse(), messageExamples: EXAMPLE_DIALOGUES, extensionPrompts: {} },
    });
    const texts = messages.map(message => String(message.content));
    return {
        history: texts.filter(text => text.startsWith('message ')).map(text => Number(text.slice('message '.length))),
        examples: texts.filter(text => text.startsWith('example ')),
        entriesSent: messages.filter(message => message.content === 'note' || message.tool_calls || message.role === 'tool').length,
    };
}

const CHAT_LENGTHS = Array.from({ length: 40 }, (_, offset) => 200 + offset);

test('without a step, the start of the history moves with every new message', async () => {
    const starts = [];
    for (const length of CHAT_LENGTHS) {
        const { history } = await assemble(length, 0);
        expect(history.at(-1)).toBe(length - 1);
        expect(history.length).toBeLessThan(length);
        starts.push(history[0]);
    }
    expect(new Set(starts).size).toBe(CHAT_LENGTHS.length);
});

test('with a step, the history starts on a multiple of the step and stays there until the chat grows past it', async () => {
    const step = 10;
    const starts = [];
    for (const length of CHAT_LENGTHS) {
        const natural = (await assemble(length, 0)).history;
        const { history } = await assemble(length, step);

        expect(history.at(-1)).toBe(length - 1);
        expect(history).toEqual(Array.from({ length: history.length }, (_, offset) => history[0] + offset));
        expect(history[0] % step).toBe(0);
        expect(history[0]).toBeGreaterThanOrEqual(natural[0]);
        expect(history[0] - natural[0]).toBeLessThan(step);
        starts.push(history[0]);
    }
    // 40 replies cross the step boundary about four times.
    expect(new Set(starts).size).toBeLessThanOrEqual(Math.ceil(CHAT_LENGTHS.length / step) + 1);
});

test('the space a step frees is not handed to the sections filled after the history', async () => {
    for (const length of CHAT_LENGTHS) {
        expect((await assemble(length, 10)).examples).toEqual((await assemble(length, 0)).examples);
    }
});

test('User Settings without a saved step trim in steps of 20', async () => {
    for (const length of CHAT_LENGTHS) {
        expect((await assemble(length)).history).toEqual((await assemble(length, 20)).history);
    }
});

test('an Agent Run saved before the step existed is rebuilt with the history it had, trimmed one message at a time', async () => {
    for (const length of CHAT_LENGTHS) {
        const { history } = await assemble(length, undefined, undefined, [], rebuildRunSavedBeforeTheStep());
        expect(history).toEqual((await assemble(length, 0)).history);
    }
});

test.each([
    ['a note', NOTE],
    ['a tool turn', TOOL_TURN],
])('%s injected where the budget runs out does not empty the history', async (_, entries) => {
    const length = 230;
    // The budget fits this many one-token messages; entries a few messages shallower are the last thing that fits.
    const fits = (await assemble(length, 0)).history.length;
    let oldestThatFits = 0;
    for (let depth = fits - 8; depth <= fits + 1; depth += 1) {
        const { history: natural, entriesSent } = await assemble(length, 0, depth, [], captureWithStep(0), entries);
        if (entriesSent === entries.length && natural[0] === length - depth) {
            oldestThatFits += 1;
        }
        const { history, entriesSent: entriesSentWithStep } = await assemble(length, 20, depth, [], captureWithStep(20), entries);
        expect(entriesSentWithStep).toBe(entriesSent);
        expect(history.length).toBeGreaterThan(0);
        expect(history.at(-1)).toBe(length - 1);
        expect(history).toEqual(Array.from({ length: history.length }, (_, offset) => history[0] + offset));
        expect(history[0] % 20 === 0 || history[0] === natural[0]).toBe(true);
    }
    expect(oldestThatFits).toBeGreaterThan(0);
});

test('the step does not send a tool result without its call', async () => {
    const [call, result] = TOOL_TURN;
    const fits = (await assemble(230, 0)).history.length;
    // The call sits among the messages the step cuts, its result among the newest ones.
    for (let depth = fits - 22; depth <= fits - 2; depth += 1) {
        for (const length of [230, 235, 239]) {
            const { entriesSent } = await assemble(length, 20, depth, [], captureWithStep(20), [call, { ...result, injection_depth: 4 }]);
            expect(entriesSent).toBe(2);
        }
    }
});

test('an empty newest message does not let the step empty the history', async () => {
    // A step larger than what fits puts the boundary on the newest message, 200, which is empty and never sent.
    const length = 201;
    const { history } = await assemble(length, 100, undefined, [length - 1]);
    expect(history.length).toBeGreaterThan(0);
    expect(history.at(-1)).toBe(length - 2);
});

test('a chat that fits the context is sent whole', async () => {
    const { history } = await assemble(12, 10);
    expect(history).toEqual(Array.from({ length: 12 }, (_, number) => number));
});

test('an invalid step stops assembly even when the chat fits the context', async () => {
    for (const step of [1.5, -1, '20']) {
        await expect(assemble(12, step)).rejects.toThrow('prompt_assembly.history_trim_step_invalid');
    }
});
