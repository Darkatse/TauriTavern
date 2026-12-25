import { afterAll, expect, test } from '@rstest/core';
import { computeAccessibleName } from 'dom-accessibility-api';
import { createFrontend } from '../helpers/frontend.mjs';

const { window, load, startHost, close } = await createFrontend();
await startHost();
await load('script.js');
const $ = window.jQuery;
const script = (await load('script.js'));
const hostAvailability = await load('tauri/main/adapters/st/host-availability.js');
hostAvailability.chatCompletionSources.install('all');
hostAvailability.textCompletionTypes.install('all');
const kai = (await load('scripts/kai-settings.js'));
const textgen = (await load('scripts/textgen-settings.js'));
const power = (await load('scripts/power-user.js'));
kai.initKoboldSettings();
textgen.initTextGenSettings();

test('preset selection preserves legal context ranges and reports adjusted values once', async () => {
    power.prepareGenerationControls({ enableLabMode: false, max_context_unlocked: false });
    await power.loadPowerUserSettings({ power_user: { ...power.power_user } }, { themes: [], movingUIPresets: [], context: [] });
    const koboldPreset = { ...kai.kai_settings, temp: 1, genamt: 512, max_length: 65536, rep_pen_range: 32768 };
    const textgenPreset = { ...textgen.textgenerationwebui_settings, temp: 1, genamt: 512, max_length: 65536, rep_pen_range: 32768, dry_penalty_last_n: 32768 };
    kai.loadKoboldSettings({ koboldai_setting_names: ['Long'], koboldai_settings: [JSON.stringify(koboldPreset)] },
        { ...kai.kai_settings, preset_settings: 'Long' }, {});
    await textgen.loadTextGenSettings({ textgenerationwebui_preset_names: ['Long', 'Adjusted'], textgenerationwebui_presets: [
        JSON.stringify(textgenPreset), JSON.stringify({ ...textgenPreset, temp: 6, top_p: 2 }),
    ] }, { textgenerationwebui_settings: { ...textgen.textgenerationwebui_settings } });
    $('#settings_preset_textgenerationwebui').val('Long').trigger('change');
    expect(textgen.textgenerationwebui_settings.rep_pen_range).toBe(32768);
    expect(textgen.textgenerationwebui_settings.dry_penalty_last_n).toBe(32768);
    $('#max_context_unlocked').prop('checked', false).trigger('change');
    const presetsParent = $('#kobold_api-presets').parent();
    const parkedPresets = $('#kobold_api-presets').detach();
    try {
        parkedPresets.find('#settings_preset').val('0').trigger('change');
    } finally {
        presetsParent.prepend(parkedPresets);
    }
    expect(kai.kai_settings.preset_settings).toBe('Long');
    expect(kai.kai_settings.rep_pen_range).toBe(32768);
    expect(script.max_context).toBe(65536);
    expect($('.toast-warning').length).toBe(0);

    $('#settings_preset_textgenerationwebui').val('Adjusted').trigger('change');
    expect(textgen.textgenerationwebui_settings.temp).toBe(5);
    expect(textgen.textgenerationwebui_settings.top_p).toBe(1);
    expect($('.toast-warning').length).toBe(1);
    expect($('.toast-warning').text()).toMatch(/Text Completion/);
    expect($('.toast-warning').text()).toMatch(/6 → 5/);
    expect($('.toast-warning').text()).toMatch(/2 → 1/);
});

test('NovelAI settings saved before SillyTavern 1.13.2 restore their numeric strings as numbers', async () => {
    const nai = (await load('scripts/nai-settings.js'));
    nai.loadNovelSettings({ novelai_setting_names: [], novelai_settings: [] },
        { ...nai.nai_settings, top_k: '25', banned_tokens: '123' });
    expect(nai.nai_settings.top_k).toBe(25);
    expect(nai.nai_settings.banned_tokens).toBe('123');
});

test('Select2 keeps the field name and accepts native, generic and jQuery activation', () => {
    const source = $('#model_openrouter_select').empty().append('<option value="a">A</option><option value="b">B</option>');
    const name = computeAccessibleName(source[0], { hidden: true });
    source.select2();
    const trigger = source.next().find('.select2-selection')[0];
    expect(name && computeAccessibleName(trigger, { hidden: true }).includes(name)).toBeTruthy();
    for (const click of [element => element.click(), element => element.dispatchEvent(new window.Event('click', { bubbles: true })), element => $(element).trigger('click')]) {
        source.val('a').trigger('change');
        click(trigger);
        expect(source.data('select2').isOpen()).toBe(true);
        click($('.select2-results__option').filter((_, item) => item.textContent === 'B')[0]);
        expect(source.val()).toBe('b');
    }
    source.select2('destroy');
});

test('the compact preset menu exports the preset without or with its connection', async () => {
    const openai = (await load('scripts/openai.js'));
    const { eventSource, event_types } = (await load('scripts/events.js'));
    const { Popup } = (await load('scripts/popup.js'));
    const { installCompactPresetRows } = (await load('scripts/tauri/compact-rows/preset-rows.js'));
    const stored = { temperature: 0.5, chat_completion_source: 'custom', custom_model: 'stored-model', custom_url: 'http://localhost:5001/v1' };
    openai.loadOpenAISettings({ openai_setting_names: ['Exported'], openai_settings: [JSON.stringify(stored)] },
        { ...openai.oai_settings, preset_settings_openai: 'Exported' });
    installCompactPresetRows();
    const exportFrom = label => {
        const exported = new Promise(resolve => eventSource.once(event_types.OAI_PRESET_EXPORT_READY, preset => resolve({ ...preset })));
        window.document.getElementById('tt_preset_menu_openai_button').click();
        [...window.document.querySelectorAll('#tt_preset_menu_openai button')].find(item => item.textContent === label).click();
        return exported;
    };

    const withoutConnection = await exportFrom('Export preset');
    expect(withoutConnection.temperature).toBe(0.5);
    for (const field of ['chat_completion_source', 'custom_model', 'custom_url']) expect(withoutConnection).not.toHaveProperty(field);
    expect(Popup.util.popups).toHaveLength(0);

    const withConnection = exportFrom('Export preset with connection');
    await expect.poll(() => Popup.util.popups.length).toBe(1);
    // Only the sensitive-field question remains; keeping the fields exports at once.
    await Popup.util.popups[0].completeNegative();
    expect(await withConnection).toEqual(stored);
});

test('a saved key rejects on refresh failure and clears the input to avoid a duplicate write', async () => {
    const secrets = (await load('scripts/secrets.js'));
    $('#api_key_openai').val('TEST-ONLY');
    window.fetch = async url => {
        if (url === '/api/secrets/write') return window.Response.json({ id: 'saved' });
        expect(url).toBe('/api/secrets/read');
        return new window.Response('Test refresh failure', { status: 500 });
    };
    await expect(secrets.writeSecret('api_key_openai', 'TEST-ONLY', 'Test key')).rejects.toThrow(/refresh API key state/);
    expect($('#api_key_openai').val()).toBe('');
});

test('Connection Manager text completion uses quiet errors, profile api_type and host main-api availability', async () => {
    const { CONNECT_API_MAP, initDefaultSlashCommands } = (await load('scripts/slash-commands.js'));
    if (Object.keys(CONNECT_API_MAP).length === 0) {
        initDefaultSlashCommands();
    }
    const { ConnectionManagerRequestService } = (await load('scripts/extensions/shared.js'));
    const { TextCompletionService } = (await load('scripts/custom-request.js'));
    const { extension_settings } = (await load('scripts/extensions.js'));
    const previousFetch = window.fetch;
    const previousProfiles = extension_settings.connectionManager.profiles;
    const previousType = textgen.textgenerationwebui_settings.type;
    const previousOllamaModel = textgen.textgenerationwebui_settings.ollama_model;
    const previousIosPolicy = window.__TAURITAVERN__.iosPolicy;
    let seenBody;

    try {
        extension_settings.connectionManager.profiles = [
            { id: 'cm-tc', name: 'CM TC', mode: 'tc', api: 'koboldcpp', 'api-url': 'http://127.0.0.1:5001' },
            { id: 'cm-cc', name: 'CM CC', mode: 'cc', api: 'openai' },
        ];
        window.fetch = async (url, options) => {
            expect(url).toBe('/api/backends/text-completions/generate');
            seenBody = JSON.parse(options.body);
            return window.Response.json({ error: true, status: 401, response: 'Invalid API key' });
        };

        let thrown;
        try {
            await ConnectionManagerRequestService.sendRequest('cm-tc', [{ role: 'user', content: 'Hi' }], 16, { includePreset: false });
        } catch (error) {
            thrown = error;
        }
        expect(thrown?.cause?.message).toBe('Invalid API key');
        expect(seenBody?.type).toBe('quiet');

        textgen.textgenerationwebui_settings.type = textgen.textgen_types.OLLAMA;
        textgen.textgenerationwebui_settings.ollama_model = '';
        const payload = TextCompletionService.presetToGeneratePayload(
            { genamt: 32, temp: 0.5 },
            {},
            { api_type: textgen.textgen_types.KOBOLDCPP, api_server: 'http://127.0.0.1:5001', prompt: 'Hi' },
        );
        expect(payload.api_type).toBe(textgen.textgen_types.KOBOLDCPP);

        window.__TAURITAVERN__.iosPolicy = {
            scope: 'ios',
            profile: 'ios_external_beta',
            capabilities: { llm: { text_completions: { enabled: false } } },
            overridden_capabilities: [],
        };
        expect(ConnectionManagerRequestService.getSupportedProfiles().map(profile => profile.id)).toEqual(['cm-cc']);
    } finally {
        window.fetch = previousFetch;
        extension_settings.connectionManager.profiles = previousProfiles;
        textgen.textgenerationwebui_settings.type = previousType;
        textgen.textgenerationwebui_settings.ollama_model = previousOllamaModel;
        window.__TAURITAVERN__.iosPolicy = previousIosPolicy;
    }
});

test('extensions send requests with a saved model and their menus follow its channel', async () => {
    const { CONNECT_API_MAP, initDefaultSlashCommands } = await load('scripts/slash-commands.js');
    if (Object.keys(CONNECT_API_MAP).length === 0) initDefaultSlashCommands();
    const { ConnectionManagerRequestService } = await load('scripts/extensions/shared.js');
    const { extension_settings } = await load('scripts/extensions.js');
    const { secret_state } = await load('scripts/secrets.js');
    const { notifyModelsChanged } = await load('scripts/tauritavern/model-list.js');
    const previousFetch = window.fetch;
    const previousSettings = extension_settings.connectionManager;
    const relay = {
        id: 'relay', kind: 'tauritavern.modelTarget', name: 'Relay', mode: 'cc', api: 'custom', model: 'alpha',
        'api-url': 'https://relay.example/v1', 'custom-api-format': 'openai_compat', secretRef: { key: 'api_key_custom', id: 'relay-key' },
        adapterHints: { promptPostProcessing: 'merge', customIncludeHeaders: 'X-Route: relay', customIncludeBody: '', customExcludeBody: '' },
    };
    extension_settings.connectionManager = { profiles: [{ id: 'old', name: 'Old', mode: 'cc', api: 'openai' }], modelTargets: [relay] };
    const menu = window.document.createElement('select');
    menu.id = 'extension-model-menu';
    window.document.body.append(menu);
    let sent;
    window.fetch = async (_url, options) => {
        sent = JSON.parse(options.body);
        return window.Response.json({ choices: [{ message: { content: 'Hello' } }] });
    };

    try {
        const options = () => [...menu.querySelectorAll('optgroup option')].map(option => option.value).sort();
        ConnectionManagerRequestService.handleDropdown('#extension-model-menu', 'modelTarget:relay:alpha');
        expect(options()).toEqual(['modelTarget:relay:alpha', 'old']);

        relay.models = ['alpha', 'beta'];
        notifyModelsChanged();
        await expect.poll(options).toEqual(['modelTarget:relay:alpha', 'modelTarget:relay:beta', 'old']);
        expect(menu.value).toBe('modelTarget:relay:alpha');

        const reply = await ConnectionManagerRequestService.sendRequest('modelTarget:relay:beta', [{ role: 'user', content: 'Hi' }], 16);
        expect(reply.content).toBe('Hello');
        expect(sent).toMatchObject({
            chat_completion_source: 'custom', model: 'beta', custom_url: 'https://relay.example/v1', secret_id: 'relay-key',
            custom_prompt_post_processing: 'merge', custom_include_headers: 'X-Route: relay',
        });

        // Also other sources, and with the credential the channel was saved with.
        Object.assign(relay, { api: 'vertexai', 'api-url': 'global', 'custom-api-format': undefined, secretRef: { key: 'vertexai_service_account_json', id: 'account' } });
        secret_state.vertexai_service_account_json = [{ id: 'account', active: true }];
        await ConnectionManagerRequestService.sendRequest('modelTarget:relay:beta', [{ role: 'user', content: 'Hi' }], 16);
        expect(sent).toMatchObject({ chat_completion_source: 'vertexai', vertexai_auth_mode: 'full', secret_id: 'account', custom_include_headers: 'X-Route: relay' });
    } finally {
        window.fetch = previousFetch;
        extension_settings.connectionManager = previousSettings;
        delete secret_state.vertexai_service_account_json;
        menu.remove();
    }
});

afterAll(() => {
    script.cancelPendingSettingsSave();
    close();
});
