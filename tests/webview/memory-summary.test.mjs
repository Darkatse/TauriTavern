import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

async function prepareMemory() {
    const { window, load, startHost, close } = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(close);
    await startHost();
    const script = await load('script.js');
    const { extension_settings } = await load('scripts/extensions.js');
    const { SlashCommandParser } = await load('scripts/slash-commands/SlashCommandParser.js');
    (await load('scripts/macros.js')).initMacros();
    await (await load('scripts/extensions/memory/index.js')).init();
    const requests = [];
    const settings = extension_settings.memory;
    settings.source = 'webllm';
    settings.prompt = 'Summarize';
    if (!('gpu' in window.navigator)) Object.defineProperty(window.navigator, 'gpu', { value: {} });
    window.SillyTavern.llm = {
        loadModel() {},
        getCurrentModelInfo() { return { context_size: 4096 }; },
        countTokens(text) { return text.length; },
        generateChatPrompt(messages) {
            requests.push(messages[1].content);
            // Keep the existing summary in place across automatic retries.
            return '';
        },
    };
    // The send button is already released. Run the readiness check and all
    // in-memory provider work in microtasks before the next paint.
    window.setInterval = callback => { queueMicrotask(callback); return 0; };
    async function render(message) {
        script.chat.push({ name: 'A', ...message });
        await script.eventSource.emit(script.event_types.CHARACTER_MESSAGE_RENDERED, script.chat.length - 1);
        await new Promise(requestAnimationFrame);
    }
    const force = () => SlashCommandParser.commands.summarize.callback({ quiet: 'true' }, '');
    return { window, settings, chat: script.chat, requests, render, force };
}

test('summary checks respect the initial interval, last summary, word trigger and system messages', async () => {
    const { window, settings, chat, requests, render } = await prepareMemory();
    settings.promptInterval = 4;
    settings.promptForceWords = 3;
    chat.push({ name: 'A', mes: 'old words ignored', extra: { memory: 'Earlier' } });
    await render({ mes: 'one two three' });
    expect(requests).toEqual([]);
    await render({ mes: 'new boundary', extra: { memory: 'Latest' } });
    await render({ mes: 'one two' });
    expect(requests).toEqual([]);
    await render({ mes: 'third' });
    expect(requests).toEqual(['Latest\n\nA:\none two']);
    settings.promptForceWords = 0;
    await render({ mes: 'system', is_system: true });
    expect(requests).toHaveLength(1);
    await render({ mes: 'fourth' });
    expect(requests).toEqual(['Latest\n\nA:\none two', 'Latest\n\nA:\none two\n\nA:\nthird']);

    // Restoring a summary must skip the editable final message, even on a text match.
    chat.at(-1).extra = { memory: 'Latest' };
    window.$('#memory_contents').val('Latest');
    window.$('#memory_restore').triggerHandler('click');
    expect(window.$('#memory_contents').val()).toBe('Earlier');
    expect(chat.at(-1).extra.memory).toBe('Latest');
});

test('automatic and manual summaries stop reading old messages once the trigger is decided', async () => {
    const { settings, chat, requests, render, force } = await prepareMemory();
    settings.promptInterval = 10;
    settings.promptForceWords = 0;
    settings.maxMessagesPerRequest = 1;
    let unrelatedReads = 0;
    chat.push({ name: 'A', mes: 'first' });
    for (let i = 1; i < 9999; i++) {
        chat.push({ name: 'A', get mes() { unrelatedReads++; return 'older text'; } });
    }
    await render({ mes: 'newest' });
    expect(requests).toEqual(['A:\nfirst']);
    expect(unrelatedReads).toBe(0);
    settings.promptForceWords = 1;
    await render({ mes: 'enough' });
    expect(requests).toHaveLength(2);
    expect(unrelatedReads).toBe(0);
    settings.promptInterval = 0;
    await render({ mes: 'manual only' });
    expect(requests).toHaveLength(2);
    await force();
    expect(requests).toEqual(['A:\nfirst', 'A:\nfirst', 'A:\nfirst']);
    expect(unrelatedReads).toBe(0);
});

test('manual summary keeps the token budget, previous summary and message limit independent', async () => {
    const { window, settings, chat, requests, force } = await prepareMemory();
    const counted = [];
    window.SillyTavern.llm.countTokens = text => {
        counted.push(text);
        return text.length;
    };
    settings.maxMessagesPerRequest = 2;
    chat.push(
        { name: 'A', mes: 'earlier', extra: { memory: 'Summary' } },
        { name: 'A', mes: 'first' },
        { name: 'A', mes: 'second' },
        { name: 'A', mes: 'third' },
        { name: 'A', mes: 'editing', extra: { memory: 'Draft' } },
    );
    await force();
    expect(counted).toEqual(['Summarize\n\nSummary\n\nA:\nfirst', 'Summarize\n\nSummary\n\nA:\nfirst\n\nA:\nsecond']);
    expect(requests).toEqual(['Summary\n\nA:\nfirst\n\nA:\nsecond']);
    settings.overrideResponseLength = 4096 - 64 - counted[0].length;
    await force();
    expect(requests.at(-1)).toBe('Summary\n\nA:\nfirst');
});

test('automatic interval and word settings share metrics from non-empty, non-system chat text', async () => {
    const { window, settings, chat } = await prepareMemory();
    settings.promptWords = 200;
    chat.push({ mes: 'a '.repeat(200) }, { mes: '', is_user: true }, { mes: 'b '.repeat(200) }, { mes: 'ignored '.repeat(600), is_system: true });
    await window.$('#memory_prompt_interval_auto').triggerHandler('click');
    await window.$('#memory_prompt_words_auto').triggerHandler('click');
    expect(settings.promptInterval).toBe(5);
    expect(settings.promptForceWords).toBe(1500);
});
