import { expect, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const { window, load, startHost } = await createFrontend();

await startHost();
await load('script.js');
const script = (await load('script.js'));
const openai = (await load('scripts/openai.js'));
const { macros, initRegisterMacros } = (await load('scripts/macros/macro-system.js'));
const { extension_settings } = (await load('scripts/extensions.js'));
const { power_user } = (await load('scripts/power-user.js'));
power_user.experimental_macro_engine = true;
extension_settings.variables = { global: {} };
script.chat_metadata.variables = { phase: 'live', count: '0' };
initRegisterMacros();
const ajax = window.jQuery.ajax;
window.jQuery.ajax = options => options.url?.startsWith('/api/tokenizers/openai/count-batch')
    ? Promise.resolve({ token_counts: JSON.parse(options.data).map(() => 1) })
    : ajax(options);

test('preset sampling reaches the request without dropping resolved connection keys', async () => {
    const { buildPromptAssemblySnapshot } = (await load('tauri/main/api/agent-prompt-assembly.js'));
    const { buildFrozenRunInputSnapshot, updateFrozenMacroContext } = (await load('scripts/tauritavern/agent/frozen-run-input-snapshot.js'));
    const sampling = {
        temperature: 0.37, frequency_penalty: 0.23, presence_penalty: 0.19,
        top_p: 0.41, top_k: 7, top_a: 0.42, min_p: 0.11, repetition_penalty: 1.07,
    };
    const { promptSnapshot } = await buildPromptAssemblySnapshot({
        settings: {
            ...sampling,
            chat_completion_source: 'openrouter', openrouter_model: 'preset-model',
            secret_id: 'preset-secret',
            openai_max_context: 1024, openai_max_tokens: 64,
        },
        frozenRunInputSnapshot: buildFrozenRunInputSnapshot(updateFrozenMacroContext({
            generationType: 'normal',
            promptInputs: { messages: [], messageExamples: [], worldInfoExamples: { before: [], after: [] }, extensionPrompts: {} },
            worldInfoActivation: { entries: [] },
        }, macros.captureContext())),
        agentContextPolicy: { initialChatHistoryMessages: -1, includeActivatedWorldInfo: true },
        agentSystemPrompt: 'Complete the task.',
    });
    const parameters = promptSnapshot.generationParameters;
    for (const [key, value] of Object.entries(sampling)) {
        expect(parameters[key], key).toBe(value);
    }
    expect(parameters.secret_id).toBe('preset-secret');
});

test('independent assembly shares variables across prompt, stops, prefill and parameters', async () => {
    const settings = openai.normalizeChatCompletionSettingsForPromptAssembly({
        chat_completion_source: 'claude', claude_model: 'claude-3-5-sonnet-latest',
        openai_max_context: 1024, openai_max_tokens: 64, new_chat_prompt: '',
        assistant_prefill: '{{setvar::phase::prefill}}Prefill {{getvar::count}}',
    });
    settings.prompts.find(prompt => prompt.identifier === 'main').content =
        '{{setvar::phase::prompt}}Main {{greeting::1}} / {{outlet::probe}}';
    settings.prompt_order = [{ character_id: 100001, order: ['main', 'agentSystemPrompt', 'chatHistory']
        .map(identifier => ({ identifier, enabled: true })) }];
    Object.assign(openai.getAdditionalParametersForSource(settings), {
        include_body: 'phase: {{getvar::phase}}\ncount: {{getvar::count}}',
        exclude_body: '["{{getvar::phase}}"]',
        include_headers: 'X-Model: {{model}}\nX-Budget: {{maxPrompt}}',
    });
    const savedSettings = JSON.stringify(settings);
    const source = macros.captureContext();
    source.character.alternateGreetings = ['Alternate {{getvar::phase}}'];
    source.extensionPrompts = { customWIOutlet_probe: { value: 'Captured outlet' } };
    source.settings.custom_stopping_strings = '["{{getvar::phase}}/{{incvar::count}}"]';
    source.settings.custom_stopping_strings_macro = true;
    source.state.ephemeralStoppingStrings = ['literal {{char}}'];

    for (let attempt = 0; attempt < 2; attempt++) {
        const { messages, chatCompletionPayload: payload } = await openai.assembleOpenAIChatCompletionPrompt({
            settings, model: 'claude-3-5-sonnet-latest', macroContext: source,
            promptInputs: { messages: [], messageExamples: [], extensionPrompts: source.extensionPrompts },
            agentSystemPrompt: 'Complete the task.',
        });
        expect(messages.some(message => message.content.includes('Main Alternate prompt / Captured outlet')), JSON.stringify(messages)).toBeTruthy();
        expect(Array.from(payload.stop)).toEqual(['prompt/1', 'literal {{char}}']);
        expect(payload.assistant_prefill).toBe('Prefill 1');
        expect(payload.custom_include_body).toBe('phase: prefill\ncount: 1');
        expect(payload.custom_exclude_body).toBe('["prefill"]');
        expect(payload.custom_include_headers).toBe('X-Model: claude-3-5-sonnet-latest\nX-Budget: 960');
    }
    expect(JSON.stringify(settings)).toBe(savedSettings);
    expect(source.variables.local).toEqual({ phase: 'live', count: '0' });
    expect(script.chat_metadata.variables.phase).toBe('live');
    expect(script.chat_metadata.variables.count).toBe('0');
});

test('independent assembly keeps group and example priority after live settings change', async () => {
    const originalPinExamples = power_user.pin_examples;
    const originalAjax = window.jQuery.ajax;
    try {
        power_user.pin_examples = true;
        const source = macros.captureContext();
        source.settings.isGroup = true;
        power_user.pin_examples = false;
        window.jQuery.ajax = options => options.url?.startsWith('/api/tokenizers/openai/count-batch')
            ? Promise.resolve({ token_counts: JSON.parse(options.data).map(item =>
                /(?:example|history)-priority/.test(JSON.stringify(item)) ? 60 : 1) })
            : originalAjax(options);
        const settings = openai.normalizeChatCompletionSettingsForPromptAssembly({
            chat_completion_source: 'custom', custom_model: 'test-model',
            openai_max_context: 100, openai_max_tokens: 16,
            new_chat_prompt: 'Live solo header', new_group_chat_prompt: 'Captured group header',
        });
        settings.prompt_order = [{ character_id: 100001, order: ['main', 'agentSystemPrompt', 'dialogueExamples', 'chatHistory']
            .map(identifier => ({ identifier, enabled: true })) }];
        const { messages } = await openai.assembleOpenAIChatCompletionPrompt({
            settings, macroContext: source,
            promptInputs: {
                messages: [{ role: 'user', content: 'history-priority' }],
                messageExamples: [[{ content: 'example-priority', name: 'example_user' }]],
                extensionPrompts: {},
            },
            agentSystemPrompt: 'Complete the task.',
        });
        expect(messages.some(message => message.content === 'Captured group header'), JSON.stringify(messages)).toBeTruthy();
        expect(messages.some(message => message.content === 'example-priority'), JSON.stringify(messages)).toBeTruthy();
        expect(messages.some(message => message.content === 'history-priority')).toBe(false);
    } finally {
        power_user.pin_examples = originalPinExamples;
        window.jQuery.ajax = originalAjax;
    }
});

test('empty explicit parameter templates do not execute character write macros', () => {
    const settings = openai.normalizeChatCompletionSettingsForPromptAssembly({
        chat_completion_source: 'custom', custom_model: 'test-model',
    });
    for (const engine of ['legacy', 'new']) {
        const context = macros.captureContext();
        context.engine = engine;
        context.character.persona = '{{incvar::emptyReads}}';
        context.variables.local.emptyReads = 0;
        const request = {};
        openai.applyAdditionalParametersToRequest(request, settings, { macroContext: context });
        expect(context.variables.local.emptyReads).toBe(0);
        expect(macros.evaluateWithContext('{{persona}}', context)).toBe('1');
    }
});

test('stream errors propagate provider text without rejecting Claude message events', () => {
    const response = new window.Response('', { status: 200, statusText: 'OK' });
    expect(() => openai.tryParseStreamingError(response, '{"error":"blocked"}', { quiet: true })).toThrow(/blocked/);
    expect(() => openai.tryParseStreamingError(response, '[DONE]', { quiet: true })).not.toThrow();
    expect(() => openai.tryParseStreamingError(response, JSON.stringify({
        type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] },
    }), { quiet: true })).not.toThrow();
});

test('Custom Caption uses its own source bucket and actual model', async () => {
    openai.oai_settings.chat_completion_source = 'claude';
    openai.oai_settings.claude_model = 'chat-model';
    openai.oai_settings.custom_url = 'https://caption.example/v1';
    Object.assign(openai.getAdditionalParametersForSource(openai.oai_settings, 'custom'), {
        include_body: 'model_seen: {{model}}', exclude_body: '[]', include_headers: 'X-Phase: {{getvar::phase}}',
    });
    Object.assign(openai.getAdditionalParametersForSource(openai.oai_settings, 'claude'), {
        include_headers: 'X-Wrong-Bucket: true',
    });
    extension_settings.caption = {
        multimodal_api: 'custom', multimodal_model: 'custom_custom', custom_model: 'caption-model',
    };
    let request;
    window.fetch = async (url, options) => {
        expect(url).toBe('/api/openai/caption-image');
        request = JSON.parse(options.body);
        return { ok: true, json: async () => ({ caption: 'A caption.' }) };
    };
    const { getMultimodalCaption } = (await load('scripts/extensions/shared.js'));
    await getMultimodalCaption('data:image/png;base64,AA==', 'Describe it.');
    expect(request.custom_include_body).toBe('model_seen: caption-model');
    expect(request.custom_include_headers).toBe('X-Phase: live');
});

test('the JSON editor does not replace custom parameters it cannot read', async () => {
    openai.initOpenAI();
    const { installGenerationParamsPanel } = (await load('scripts/tauri/generation-params/panel.js'));
    installGenerationParamsPanel();
    const { document } = window;
    const parameters = openai.getAdditionalParametersForSource();
    parameters.include_body = '{"seed": 1}';
    const button = document.querySelector('.tt-gp-mode');
    const text = document.querySelector('.tt-gp-json-text');
    button.click();
    await expect.poll(() => text.value).toContain('"seed"');

    const unreadable = 'dice: {{roll:20}}';
    parameters.include_body = unreadable;
    text.value = '{"seed": 2}';
    button.click();
    await expect.poll(() => document.querySelector('.tt-gp-json-status').textContent).toContain('Additional Parameters');
    expect(parameters.include_body).toBe(unreadable);
    expect(button.getAttribute('aria-expanded')).toBe('true');

    await script.eventSource.emit(script.event_types.ADDITIONAL_PARAMETERS_EDITED);
    await expect.poll(() => button.getAttribute('aria-expanded')).toBe('false');
    expect(parameters.include_body).toBe(unreadable);
});
