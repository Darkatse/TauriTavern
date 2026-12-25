import { afterAll, beforeEach, expect, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const { window, load, startHost, close } = await createFrontend();
await startHost();
await load('script.js');
const $ = window.jQuery;
(await load('tauri/main/adapters/st/host-availability.js')).chatCompletionSources.install('all');
const openai = await load('scripts/openai.js');
const { initPresetManager } = await load('scripts/preset-manager.js');
const { Popup } = await load('scripts/popup.js');
const { applyRequestHints, claimRequestHints, getCustomEndpoint } = await load('scripts/extensions/connection-manager/request-hints.js');
const live = openai.oai_settings;
openai.initOpenAI();
await initPresetManager();
afterAll(close);

const STORED = { temperature: 0.3, azure_base_url: 'https://preset.test', chat_completion_source: 'openai', openai_model: 'stored-model' };
const LIVE_CONNECTION = { chat_completion_source: 'custom', custom_url: 'http://localhost:5001/v1', custom_model: 'live-model' };
let owned;
let saved;

beforeEach(() => {
    owned = false;
    saved = {};
    openai.setConnectionOwner(() => owned);
    openai.loadOpenAISettings({ openai_setting_names: ['Other', 'Writer'], openai_settings: [JSON.stringify({ temperature: 1 }), JSON.stringify(STORED)] },
        { ...live, preset_settings_openai: 'Other', bind_preset_to_connection: true });
    window.fetch = async (url, options) => {
        const body = JSON.parse(options?.body ?? '{}');
        if (url === '/api/presets/save') saved[body.name] = body.preset;
        return window.Response.json({ name: body.name, fileName: body.fileName });
    };
});

async function selectWriter() {
    $('#settings_preset_openai option').filter((_, option) => option.textContent === 'Writer').prop('selected', true);
    $('#settings_preset_openai').trigger('change');
    await openai.getPresetApplicationPromise();
}

test('an owned connection survives loading a preset, and saving the preset keeps the connection it stored', async () => {
    owned = true;
    Object.assign(live, LIVE_CONNECTION);
    await selectWriter();
    expect(live.temp_openai).toBe(0.3);
    expect(live).toMatchObject(LIVE_CONNECTION);

    // No saved model records it, so it stays with the preset.
    expect(live.azure_base_url).toBe('https://preset.test');

    live.temp_openai = 0.7;
    live.azure_base_url = 'https://edited.test';
    $('#update_oai_preset').trigger('click');
    await expect.poll(() => saved.Writer?.temperature).toBe(0.7);
    expect(saved.Writer).toMatchObject({ chat_completion_source: 'openai', openai_model: 'stored-model', azure_base_url: 'https://edited.test' });
    expect(saved.Writer).not.toHaveProperty('custom_url');
});

test('presets unbound from the connection keep the one they stored when saved and renamed', async () => {
    // A rename also retargets the Agent Profiles and Skills that refer to the preset.
    window.__TAURITAVERN__.api = { agent: { profiles: { retargetPresetRefs: async () => null } }, skill: { retargetScope: async () => {} } };
    live.bind_preset_to_connection = false;
    Object.assign(live, LIVE_CONNECTION);
    await selectWriter();
    $('[data-preset-manager-rename="openai"]').trigger('click');
    await expect.poll(() => Popup.util.popups.length).toBe(1);
    // Also when the connection it stored is only saved at the second try.
    const { fetch } = window;
    let isRefused = false;
    window.fetch = async (url, options) => {
        if (isRefused || url !== '/api/presets/save' || JSON.parse(options.body).preset.temperature === undefined) return fetch(url, options);
        isRefused = true;
        return new window.Response('', { status: 500 });
    };
    Popup.util.popups[0].mainInput.value = 'Renamed';
    await Popup.util.popups[0].completeAffirmative();
    await expect.poll(() => isRefused).toBe(true);
    await expect.poll(() => live.preset_settings_openai).toBe('Renamed');
    $('#update_oai_preset').trigger('click');
    await expect.poll(() => saved.Renamed?.temperature).toBe(0.3);
    expect(saved.Renamed).toMatchObject({ chat_completion_source: 'openai', openai_model: 'stored-model' });
    expect(saved.Renamed).not.toHaveProperty('custom_url');
});

test('custom headers stay with their endpoint', () => {
    const headers = () => openai.getAdditionalParametersForSource(live).include_headers;
    const enter = item => {
        const before = getCustomEndpoint();
        live.custom_url = item['api-url'];
        applyRequestHints(item, before);
    };
    const a = { name: 'A', api: 'custom', 'api-url': 'http://a.test/v1' };
    const b = { name: 'B', api: 'custom', 'api-url': 'http://b.test/v1' };
    Object.assign(live, { chat_completion_source: 'custom', custom_api_format: 'openai_compat', custom_url: a['api-url'] });
    openai.getAdditionalParametersForSource(live).include_headers = 'Authorization: TEST-ONLY';

    enter(a);
    expect(headers()).toBe('Authorization: TEST-ONLY');
    expect(claimRequestHints([a, b], a)).toBe(true);
    expect(b.adapterHints).toBeUndefined();
    enter(b);
    expect(headers()).toBe('');
    enter(a);
    expect(headers()).toBe('Authorization: TEST-ONLY');
});

test('items saved by an earlier version take over the parameters that are surely theirs', () => {
    Object.assign(live, {
        chat_completion_source: 'openai', custom_api_format: 'openai_compat', custom_url: 'http://a.test/v1',
        additional_parameters_by_source: {
            openai: { include_body: 'seed: 1' },
            custom: { include_headers: 'X-Key: a' },
            custom_claude_messages: { include_headers: 'X-Key: claude' },
        },
    });
    const saved = (api, url, format, more) => ({ name: url, kind: 'tauritavern.modelTarget', mode: 'cc', api, 'api-url': url, 'custom-api-format': format, ...more });
    const a = saved('custom', 'http://a.test/v1', 'openai_compat');
    const b = saved('custom', 'http://b.test/v1', 'openai_compat');
    const claude = saved('custom', 'http://claude.test', 'claude_messages');
    const openaiChannel = saved('openai');
    const profile = { name: 'P', mode: 'cc', api: 'openai' };
    const recorded = saved('custom', 'http://a.test/v1', 'openai_compat', { adapterHints: { customIncludeHeaders: 'own' } });
    const items = [a, b, claude, openaiChannel, profile, recorded];
    expect(claimRequestHints(items, openaiChannel)).toBe(true);
    expect(a.adapterHints.customIncludeHeaders).toBe('X-Key: a');
    expect(b.adapterHints).toBeUndefined();
    expect(claude.adapterHints.customIncludeHeaders).toBe('X-Key: claude');
    expect(openaiChannel.adapterHints.customIncludeBody).toBe('seed: 1');
    expect(profile.adapterHints).toBeUndefined();
    expect(recorded.adapterHints.customIncludeHeaders).toBe('own');
    expect(claimRequestHints(items, openaiChannel)).toBe(false);
});

test('the limits of a model do not outlast it, and never reach the preset', async () => {
    owned = true;
    const useModel = model => {
        $('#model_google_select').append(new window.Option(model, model)).val(model).trigger('change');
        return expect.poll(() => live.google_model).toBe(model);
    };
    openai.loadOpenAISettings({
        openai_setting_names: ['Other', 'Writer'],
        openai_settings: [JSON.stringify({ temperature: 1 }), JSON.stringify({ temperature: 1.5 })],
    }, { ...live, chat_completion_source: 'makersuite', google_model: 'gemini-a', temp_openai: 1.8, preset_settings_openai: 'Other' });
    await useModel('gemma-a');
    expect(live.temp_openai).toBe(1);
    await useModel('gemini-a');
    expect(live.temp_openai).toBe(1.8);

    // Nor when a preset that says nothing about the setting is loaded meanwhile.
    openai.openai_settings[1] = {};
    await useModel('gemma-a');
    await selectWriter();
    await useModel('gemini-a');
    expect(live.temp_openai).toBe(1.8);
    openai.openai_settings[1] = { temperature: 1.5 };

    // A preset loaded under a limited model is held to it, and saved with its own value.
    await useModel('gemma-a');
    await selectWriter();
    expect(live.temp_openai).toBe(1);
    $('#update_oai_preset').trigger('click');
    await expect.poll(() => saved.Writer?.temperature).toBe(1.5);
    await openai.getPresetApplicationPromise();
    await useModel('gemini-a');
    expect(live.temp_openai).toBe(1.5);

    // What the user sets under the limit stays.
    await useModel('gemma-a');
    $('#temp_openai').val(0.5).trigger('input');
    await useModel('gemini-a');
    expect(live.temp_openai).toBe(0.5);

    // Also when it ends up at the limit itself.
    $('#temp_openai').val(1.8).trigger('input');
    await useModel('gemma-a');
    $('#temp_openai').val(0.5).trigger('input').val(1).trigger('input');
    await useModel('gemini-a');
    expect(live.temp_openai).toBe(1);
});

test('no model shortens the context length, also when the preset still asks for it', async () => {
    openai.loadOpenAISettings({
        openai_setting_names: ['Other', 'Writer'],
        openai_settings: [JSON.stringify({ temperature: 1 }), JSON.stringify({ openai_max_context: 100000, max_context_unlocked: false })],
    }, { ...live, chat_completion_source: 'openai', openai_model: 'gpt-4o', preset_settings_openai: 'Other' });
    await selectWriter();
    $('#model_openai_select').append(new window.Option('gpt-4', 'gpt-4')).val('gpt-4').trigger('change');
    await expect.poll(() => live.openai_model).toBe('gpt-4');
    expect(live.openai_max_context).toBe(100000);
});
