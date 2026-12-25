import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const repeatedContent = prefix => prefix + 'data:image/png;base64,' + 'QUJD'.repeat(20_000);

test('large disabled script settings remain lossless through edits, JSON save, and enable cycles', async () => {
    const { load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    const { parseSettingsSnapshot } = await load('scripts/tauri/setting/settings-disabled-script-content.js');
    const original = {
        extension_settings: {
            tavern_helper: {
                script: {
                    scripts: [
                        {
                            type: 'folder', enabled: true, name: 'Folder', id: 'folder', icon: '', color: '',
                            scripts: [
                                {
                                    type: 'script', enabled: false, name: 'Saved script', id: 'saved',
                                    content: repeatedContent('\uFEFFhigh\uD800'), info: '',
                                    button: { enabled: false, buttons: [] }, data: { selected: 'saved' },
                                    export_with: { data: false, button: false },
                                },
                            ],
                        },
                    ],
                },
            },
        },
    };
    const restored = parseSettingsSnapshot(JSON.stringify(original));
    const folder = restored.extension_settings.tavern_helper.script.scripts[0];
    const script = folder.scripts[0];

    expect(Object.keys(script)).toEqual(Object.keys(original.extension_settings.tavern_helper.script.scripts[0].scripts[0]));
    expect(script.enabled).toBe(false);
    expect(script.content).toBe(original.extension_settings.tavern_helper.script.scripts[0].scripts[0].content);
    expect(structuredClone(restored).extension_settings.tavern_helper.script.scripts[0].scripts[0].content)
        .toBe(original.extension_settings.tavern_helper.script.scripts[0].scripts[0].content);
    expect(JSON.parse(JSON.stringify(restored))).toEqual(original);

    script.content = repeatedContent('changed');
    expect(script.content).toBe(repeatedContent('changed'));
    script.enabled = true;
    expect(script.content).toBe(repeatedContent('changed'));
    script.content = repeatedContent('active');
    script.enabled = false;
    expect(script.content).toBe(repeatedContent('active'));
    expect(JSON.parse(JSON.stringify(restored)).extension_settings.tavern_helper.script.scripts[0].scripts[0].content)
        .toBe(repeatedContent('active'));
});

test('small and already-enabled scripts preserve their ordinary settings values', async () => {
    const { load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    const { parseSettingsSnapshot } = await load('scripts/tauri/setting/settings-disabled-script-content.js');
    const original = {
        extension_settings: {
            tavern_helper: { script: { scripts: [
                { type: 'script', enabled: false, content: 'short' },
                { type: 'script', enabled: true, content: repeatedContent('active') },
            ] } },
        },
    };
    const restored = parseSettingsSnapshot(JSON.stringify(original));

    expect(JSON.parse(JSON.stringify(restored))).toEqual(original);
    restored.extension_settings.tavern_helper.script.scripts[0].content = null;
    restored.extension_settings.tavern_helper.script.scripts[0].enabled = true;
    expect(restored.extension_settings.tavern_helper.script.scripts[0].content).toBeNull();
});

test('startup restores inactive script settings without changing the extension settings contract', async () => {
    const { window, fixture, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    const saved = fixture.snapshot();
    const settings = JSON.parse(saved.payload.settings);
    const content = repeatedContent('startup');
    settings.extension_settings.tavern_helper = {
        script: { scripts: [{ type: 'script', enabled: false, name: 'Saved', id: 'saved', content }] },
    };
    saved.payload.settings = JSON.stringify(settings);
    fixture.restore(saved);

    await startHost();
    await load('script.js');
    const { eventSource, event_types } = await load('scripts/events.js');
    const ready = new Promise(resolve => eventSource.once(event_types.APP_READY, resolve));
    const extensionsLoaded = new Promise(resolve => eventSource.once(event_types.EXTENSION_SETTINGS_LOADED, resolve));
    window.jQuery.holdReady(false);
    await Promise.all([ready, extensionsLoaded]);

    const { extension_settings } = await load('scripts/extensions.js');
    const script = extension_settings.tavern_helper.script.scripts[0];
    expect(script.enabled).toBe(false);
    expect(script.content).toBe(content);
    expect(JSON.parse(JSON.stringify(extension_settings.tavern_helper)).script.scripts[0].content).toBe(content);
});
