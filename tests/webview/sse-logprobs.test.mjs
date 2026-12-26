import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

async function setup() {
    const { window, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    await load('script.js');
    window.document.hasFocus = () => false;
    const { power_user } = await load('scripts/power-user.js');
    power_user.smooth_streaming = true;
    power_user.request_token_probabilities = true;

    async function collect(frames, request) {
        const body = frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('');
        window.fetch = async () => new window.Response(body);
        const stream = await request(new window.AbortController().signal);
        const texts = [];
        const tokens = [];
        for await (const { text, logprobs } of stream()) {
            texts.push(text);
            if (logprobs) tokens.push(...(Array.isArray(logprobs) ? logprobs : [logprobs]));
        }
        return { texts, tokens };
    }
    return { load, power_user, collect };
}

test('smooth chat completions count each probability batch once and keep genuine repeated tokens', async () => {
    const { load, collect } = await setup();
    const openai = await load('scripts/openai.js');
    Object.assign(openai.oai_settings, openai.normalizeChatCompletionSettingsForPromptAssembly({
        chat_completion_source: 'openai', openai_model: 'gpt-4o', stream_openai: true,
        openai_max_context: 4096, openai_max_tokens: 32, reverse_proxy: '', bias_preset_selected: '',
    }));
    const token = { token: '哈', logprob: -1, top_logprobs: [] };
    const frame = { choices: [{ index: 0, delta: { content: '哈哈' }, logprobs: { content: [token, token] } }] };
    const result = await collect([frame, frame], signal =>
        openai.sendOpenAIRequest('normal', [{ role: 'user', content: 'Hello' }], signal, { toolData: null }));
    expect(result.texts).toEqual(['哈', '哈哈', '哈哈哈', '哈哈哈哈']);
    expect(result.tokens).toEqual(Array(4).fill({ token: '哈', topLogprobs: [['哈', -1]] }));
});

test('text completion probabilities use the original token and are never replayed on another swipe', async () => {
    const { load, power_user, collect } = await setup();
    const { generateTextGenWithStreaming, textgenerationwebui_settings, textgen_types } = await load('scripts/textgen-settings.js');
    const request = signal => generateTextGenWithStreaming({}, signal);
    textgenerationwebui_settings.type = textgen_types.LLAMACPP;
    const llama = await collect([{ content: 'Hi', completion_probabilities: [{ probs: [{ tok_str: 'Hi', prob: 0.8 }] }] }], request);
    expect(llama.tokens).toEqual([{ token: 'Hi', topLogprobs: [['Hi', 0.8]] }]);

    textgenerationwebui_settings.type = textgen_types.VLLM;
    const primary = { choices: [{ index: 0, text: 'Hi', logprobs: { top_logprobs: [{ Hi: -1 }] } }] };
    const swipe = { choices: [{ index: 1, text: 'other' }] };
    for (const smooth of [true, false]) {
        power_user.smooth_streaming = smooth;
        const result = await collect([primary, swipe], request);
        expect(result.texts).toEqual(smooth ? ['H', 'Hi', 'Hi'] : ['Hi', 'Hi']);
        expect(result.tokens).toEqual([{ token: 'Hi', topLogprobs: [['Hi', -1]] }]);
    }
});

test('a NovelAI token spanning multiple characters contributes one probability entry', async () => {
    const { load, collect } = await setup();
    const { generateNovelWithStreaming } = await load('scripts/nai-settings.js');
    const frame = { token: 'Hi', logprobs: { before: [], after: [], chosen: [[[42], [0, -1]]] } };
    const result = await collect([frame], signal => generateNovelWithStreaming({}, signal));
    expect(result.texts).toEqual(['H', 'Hi']);
    expect(result.tokens).toEqual([{ token: 42, topLogprobs: [[42, -1]] }]);
});
