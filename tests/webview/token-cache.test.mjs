import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

const { window, load, startHost } = await createFrontend();

await startHost();
const { eventSource, event_types, changeMainAPI, setOnlineStatus } = await load('script.js');
const { power_user } = await load('scripts/power-user.js');
const textgen = await load('scripts/textgen-settings.js');
const tokenizers = await load('scripts/tokenizers.js');
await tokenizers.initTokenizers();

// Buckets outlive the page, so every run counts its own texts.
const nonce = window.crypto.randomUUID();
let fallback = false;
let counted = [];
const serverCounts = { 'model-a': 11, 'model-b': 29 };
let serverModels = [];
const ajax = window.jQuery.ajax;
window.jQuery.ajax = options => {
    if (options.url?.startsWith('/api/tokenizers/remote/textgenerationwebui/encode')) {
        const { text, model } = JSON.parse(options.data);
        if (!text.startsWith(nonce)) {
            return ajax(options);
        }
        serverModels.push(model);
        queueMicrotask(() => options.success({ count: serverCounts[model], ids: [], fallback: false }));
        return;
    }
    if (!options.url?.startsWith('/api/tokenizers/openai/count-batch')) {
        return ajax(options);
    }
    const messages = JSON.parse(options.data);
    counted.push(...messages.map(message => message.content.slice(nonce.length + 1)));
    return Promise.resolve({ token_counts: messages.map(() => 5), fallback });
};

/** Counts the texts in the chat in use, and returns the texts the backend counted. */
async function count(...texts) {
    counted = [];
    await tokenizers.countOpenAIMessageTokensBatchAsync(texts.map(text => ({ role: 'user', content: `${nonce} ${text}` })));
    return counted;
}

const leaveChat = () => eventSource.emit(event_types.CHAT_CHANGED, 'another chat');

test('a chat left keeps the counts it used', async () => {
    expect(await count('one', 'two')).toEqual(['one', 'two']);
    await leaveChat();
    expect(await count('one')).toEqual([]);
    expect(await count('three')).toEqual(['three']);
    await leaveChat();
    expect(await count('one', 'two', 'three')).toEqual(['two']);
});

test('long prompt estimates count UTF-8 bytes even across surrogate boundaries', () => {
    const content = ('a'.repeat(32767) + '😀中文\uD800').repeat(5) + '\uDC00';
    const bytes = new TextEncoder().encode(content).length;
    expect(tokenizers.guesstimate(content)).toBe(Math.ceil(bytes / tokenizers.BYTES_PER_TOKEN));
});

test('fallback counts are counted again', async () => {
    fallback = true;
    expect(await count('four')).toEqual(['four']);
    expect(await count('four')).toEqual(['four']);
    fallback = false;
    expect(await count('four')).toEqual(['four']);
    expect(await count('four')).toEqual([]);
});

test('iOS keeps token counts ordered across cache hits, oversized messages and a fallback batch', async () => {
    const ios = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(ios.close);
    await ios.startHost();
    await ios.load('script.js');
    const { countOpenAIMessageTokensBatchAsync: measure } = await ios.load('scripts/tokenizers.js');
    const messages = ['first', 'cached', '文'.repeat(140000), 'last', 'end']
        .map((text, index) => ({ role: 'user', content: nonce + text, index }));
    const requests = [];
    const original = ios.window.jQuery.ajax;
    ios.window.jQuery.ajax = async options => {
        if (!options.url?.startsWith('/api/tokenizers/openai/count-batch')) return original(options);
        const batch = JSON.parse(options.data);
        requests.push(batch);
        return { token_counts: batch.map(m => m.index + 10), fallback: batch[0]?.index === 2 };
    };
    await measure([messages[1]]);
    requests.length = 0;
    expect(await measure(messages)).toEqual([10, 11, 12, 13, 14]);
    expect(requests).toEqual([[messages[0]], [messages[2]], messages.slice(3)]);
    requests.length = 0;
    expect(await measure(messages)).toEqual([10, 11, 12, 13, 14]);
    expect(requests).toEqual([[messages[2]]]);
});

test('overlapping iOS counts reuse successful messages and retry fallback counts', async () => {
    const ios = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(ios.close);
    await ios.startHost();
    await ios.load('script.js');
    const { countOpenAIMessageTokensBatchAsync: measure } = await ios.load('scripts/tokenizers.js');
    const messages = Array.from({ length: 6 }, (_, index) => ({ content: nonce + ' overlap ' + index, index }));
    const requests = [];
    const original = ios.window.jQuery.ajax;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    ios.window.jQuery.ajax = async options => {
        if (!options.url?.startsWith('/api/tokenizers/openai/count-batch')) return original(options);
        const indices = JSON.parse(options.data).map(message => message.index);
        requests.push(indices);
        const fallback = indices[0] === 4 && requests.filter(batch => batch[0] === 4).length === 1;
        if (indices[0] === 0 || fallback) await gate;
        return { token_counts: indices.map(index => fallback ? 99 : index + 10), fallback };
    };
    const first = measure(messages.slice(0, 3));
    const shifted = measure(messages.slice(1, 4));
    const failed = measure([messages[4]]);
    const retry = measure([messages[4]]);
    // An unrelated request can finish while the first two ranges overlap.
    expect(await measure([messages[5]])).toEqual([15]);
    release();
    expect(await Promise.all([first, shifted, failed, retry])).toEqual([[10, 11, 12], [11, 12, 13], [99], [14]]);
    expect(requests.flat().sort()).toEqual([0, 1, 2, 3, 4, 4, 5]);
    expect(await measure(messages)).toEqual([10, 11, 12, 13, 14, 15]);
    expect(requests.flat()).toHaveLength(7);
});

test('iOS estimates a failed batch from the same text and multimodal parts that it sent', async () => {
    const ios = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(ios.close);
    await ios.startHost();
    await ios.load('script.js');
    const { countOpenAIMessageTokensBatchAsync, guesstimate } = await ios.load('scripts/tokenizers.js');
    const text = nonce + '原文';
    const parts = ['一', { type: 'text', text: '二' }, { type: 'image_url', image_url: { url: 'image' } }];
    const messages = [{ content: '文'.repeat(140000) }, { content: text }, { content: parts }];
    const requests = [];
    const original = ios.window.jQuery.ajax;
    ios.window.jQuery.ajax = async options => {
        if (!options.url?.startsWith('/api/tokenizers/openai/count-batch')) return original(options);
        requests.push(JSON.parse(options.data));
        if (requests.length === 1) {
            messages[1].content = 'changed';
            parts[1].text = 'changed';
            parts.push('changed again');
            return { token_counts: [42], fallback: false };
        }
        throw new Error('batch failed');
    };
    expect(await countOpenAIMessageTokensBatchAsync(messages)).toEqual([42, guesstimate(text), guesstimate('一二')]);
    expect(requests[1][0].content).toBe(text);
    expect(requests[1][1].content[1].text).toBe('二');
});

test('iOS stops expanding oversized world info prefixes at the budget even when prefix counting fails', async () => {
    const ios = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(ios.close);
    await ios.startHost();
    (await ios.load('script.js')).changeMainAPI('openai');
    const { getTokenPrefixCountsAsync, guesstimate } = await ios.load('scripts/tokenizers.js');
    const base = nonce + '文'.repeat(140000);
    const suffixes = Array(64).fill('a\n');
    const requests = [];
    const original = ios.window.jQuery.ajax;
    ios.window.jQuery.ajax = async options => {
        if (options.url?.startsWith('/api/tokenizers/openai/count-prefix-batch')) throw new Error('prefix failed');
        if (!options.url?.startsWith('/api/tokenizers/openai/count-batch')) return original(options);
        const batch = JSON.parse(options.data);
        requests.push(batch.map(message => message.content));
        if (requests.length === 1) throw new Error('batch failed');
        return { token_counts: [requests.length], fallback: false };
    };
    const first = base + suffixes[0];
    expect(await getTokenPrefixCountsAsync(base, suffixes, undefined, 3)).toEqual(Array(64).fill(guesstimate(first)));
    expect(requests).toEqual([[first]]);
    // The failed estimate was not cached. Counts equal to the limit stop subsequent windows.
    expect(await getTokenPrefixCountsAsync(base, suffixes, undefined, 3)).toEqual([2, ...Array(63).fill(3)]);
    expect(requests).toEqual([[first], [first], [first + suffixes[1]]]);
    // The native route ignores invalid limits. The fallback must not truncate these either.
    for (const limit of [-1, 1.5]) {
        expect(await getTokenPrefixCountsAsync(base, suffixes.slice(0, 3), undefined, limit)).toEqual([2, 3, 4]);
    }

    // These three prefixes fit together before escaping, but only one fits in an actual JSON request.
    const escaped = nonce + '\n'.repeat(40000);
    requests.length = 0;
    const estimate = guesstimate(escaped + 'a');
    expect(await getTokenPrefixCountsAsync(escaped, ['a', 'b', 'c'], undefined, 1)).toEqual(Array(3).fill(estimate));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual([escaped + 'a']);
});

test('the API tokenizer counts with the model the server serves, however it is selected', async () => {
    const { main_api: previousMainApi } = await load('script.js');
    const settings = textgen.textgenerationwebui_settings;
    const previous = { tokenizer: power_user.tokenizer, type: settings.type, model: settings.llamacpp_model };
    try {
        changeMainAPI('textgenerationwebui');
        settings.type = textgen.textgen_types.LLAMACPP;
        setOnlineStatus('Connected');
        for (const selection of [tokenizers.tokenizers.API_CURRENT, tokenizers.tokenizers.BEST_MATCH]) {
            power_user.tokenizer = selection;
            serverModels = [];
            const text = `${nonce} api ${selection}`;
            settings.llamacpp_model = 'model-a';
            expect(await tokenizers.getTokenCountAsync(text)).toBe(11);
            settings.llamacpp_model = 'model-b';
            expect(await tokenizers.getTokenCountAsync(text)).toBe(29);
            expect(await tokenizers.getTokenCountAsync(text)).toBe(29);
            expect(serverModels).toEqual(['model-a', 'model-b']);
        }
    } finally {
        power_user.tokenizer = previous.tokenizer;
        settings.type = previous.type;
        settings.llamacpp_model = previous.model;
        changeMainAPI(previousMainApi);
    }
});
