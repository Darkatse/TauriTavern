import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const repeatedContent = prefix => prefix + 'data:image/png;base64,' + 'QUJD'.repeat(20_000);

test('projected scripts keep inline assets and edits intact, and a missing source blocks save', async () => {
    const { window, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    const { parseSettingsSnapshot } = await load('scripts/tauri/setting/settings-disabled-script-content.js');
    const { captureSettingsSaveState, saveSettingsSnapshot } = await load('scripts/tauri/setting/settings-persistence.js');
    const references = [0, 1, 2, 3, 4].map(index => ({ path: [0, index], key: String(index).repeat(32), byteLength: 2 }));
    const scripts = references.map((_, index) => ({ id: 'same', type: 'script', enabled: index >= 3, content: null, extra: { keep: true } }));
    const folder = { type: 'folder', scripts };
    const wire = JSON.stringify({ extension_settings: { tavern_helper: { script: { scripts: [folder] } } } });
    const first = repeatedContent('\uFEFFsaved') + '\ud800';
    const last = repeatedContent('last');
    const active = 'const src = "' + repeatedContent('') + '"; const bytes = atob(src.split(",")[1]);';
    const sources = new Map([[references[0].key, first], [references[3].key, active]]);
    const encode = content => new window.TextEncoder().encode(JSON.stringify(content));
    references[0].byteLength = encode(first).byteLength;
    references[2].byteLength = encode(last).byteLength;
    references[3].byteLength = encode(active).byteLength;
    const reads = [];
    window.XMLHttpRequest = class {
        open(method, url, async) {
            expect(url).toBe('tauri://localhost/_tt/settings/script');
            expect(async).toBe(method === 'DELETE');
            this.method = method;
        }
        setRequestHeader(_name, key) { this.key = key; }
        getResponseHeader() { return this.key; }
        send() {
            if (this.method === 'DELETE') return sources.delete(this.key);
            reads.push(this.key);
            this.status = sources.has(this.key) ? 200 : 404;
            this.responseText = JSON.stringify(sources.get(this.key));
        }
    };
    const invoke = window.__TAURI__.core.invoke;
    const readSnapshot = async () => new window.Response(await invoke('get_sillytavern_settings')).json();
    const initial = await readSnapshot();
    const appended = [];
    window.__TAURI__.core.invoke = async (command, args, options) => {
        if (command !== 'append_settings_commit_script') return invoke(command, args, options);
        if (!sources.has(args.key)) throw { NotFound: 'Expired script' };
        appended.push(args.key);
        return invoke('append_settings_commit_chunk', encode(sources.get(args.key)), {
            headers: { 'session-id': args.sessionId, offset: String(args.offset) },
        });
    };
    const settings = parseSettingsSnapshot(wire, references);
    captureSettingsSaveState(settings, initial.tauritavern_settings_revision);
    const children = settings.extension_settings.tavern_helper.script.scripts[0].scripts;
    expect(Object.keys(children[0])).toEqual(Object.keys(scripts[0]));
    children[1].content = 'replacement';
    children[4].content = 'active replacement';
    expect(reads).toEqual([]);
    expect(children[3].content).toBe(active);
    expect(JSON.parse(JSON.stringify(children[3])).content).toBe(active);
    children[3].enabled = false;
    expect(children[3].content).toBe(active);
    children[3].enabled = true;
    expect(children[3].content).toBe(active);
    children[3].content = active + ' // edited';
    expect(children[3].content).toBe(active + ' // edited');
    children[0].enabled = true;
    expect(children[0].content).toBe(first);
    children[0].enabled = false;
    expect(children[0].content).toBe(first);
    expect(reads).toEqual([references[3].key, references[0].key]);
    expect(() => { children[2].enabled = true; }).toThrow();
    expect(children[2].enabled).toBe(false);
    await expect(saveSettingsSnapshot(settings, {})).rejects.toThrow();
    expect((await readSnapshot()).settings).toBe(initial.settings);
    expect(reads.filter(key => key === references[2].key)).toHaveLength(1);
    sources.set(references[2].key, last);
    children[2].name = 'renamed';
    children.reverse();
    appended.length = 0;
    await saveSettingsSnapshot(settings, {});
    await saveSettingsSnapshot(settings, {});
    expect(appended).toEqual([2, 0, 2, 0].map(index => references[index].key));
    expect(reads.filter(key => key === references[2].key)).toHaveLength(1);
    const saved = JSON.parse((await readSnapshot()).settings);
    const expected = [
        { ...scripts[4], content: 'active replacement' },
        { ...scripts[3], content: active + ' // edited' },
        { ...scripts[2], content: last, name: 'renamed' },
        { ...scripts[1], content: 'replacement' },
        { ...scripts[0], content: first },
    ];
    expect(saved.extension_settings.tavern_helper.script.scripts[0].scripts).toEqual(expected);
    expect(structuredClone(children)).toEqual(expected);
    expect(JSON.parse(JSON.stringify(children))).toEqual(expected);
    expect(reads.filter(key => key === references[3].key)).toHaveLength(1);
    expect(sources.size).toBe(2);
});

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
