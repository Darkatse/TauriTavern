import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

test('discovery excludes unavailable manifests and activation preserves required renderer errors', async () => {
    const failure = new Error('Duplicate discriminator value "undefined"');
    const name = 'third-party/JS-Slash-Runner';
    const missing = 'third-party/Deleted-Extension';
    const invalid = 'third-party/LittleWhiteBox';
    const resourceUrl = (extension, path) => `/scripts/extensions/${extension}/${path}`;
    const manifest = { js: 'index.js', hooks: { activate: 'activate' } };
    const additional = Array.from({ length: 12 }, (_, i) => `third-party/fixture-${i}`);
    let pending = 0;
    let peak = 0;
    let activeExtensionActivations = 0;
    let peakExtensionActivations = 0;
    const activationCounts = new Map();
    let hookCalls = 0;
    async function activateExtra(name) {
        activeExtensionActivations++;
        peakExtensionActivations = Math.max(peakExtensionActivations, activeExtensionActivations);
        activationCounts.set(name, (activationCounts.get(name) ?? 0) + 1);
        await Promise.resolve();
        activeExtensionActivations--;
    }
    const noop = () => {};
    const jquery = {
        append() { return this; },
        css() { return this; },
        val() { return this; },
        prop() { return this; },
        on() { return this; },
        get: noop,
        toggleClass: noop,
    };
    const dependencies = {
        '../lib.js': { getHljs: noop, Popper: { createPopper: noop } },
        '../script.js': {
            CLIENT_VERSION: 'SillyTavern:1.18.0:TauriTavern',
            eventSource: { emit: noop },
            event_types: { EXTENSIONS_FIRST_LOAD: 'extensions_first_load' },
        },
        './templates.js': { renderTemplateAsync: noop },
        './util/host-identity.js': { hostPlatform: () => 'ios' },
        './popup-menu.js': { initPopupMenu: noop },
        './utils.js': {
            delay: noop,
            equalsIgnoreCaseAndAccents: (left, right) => left.toLowerCase() === right.toLowerCase(),
        },
        './i18n.js': { t: String.raw },
        './extensions/runtime/third-party-runtime.js': { createThirdPartyStylesheetResolver: () => ({}) },
        './extensions/runtime/asset-loader.js': {
            createExtensionAssetLoader: () => ({ addExtensionScript: noop, addExtensionStyle: noop }),
        },
        './extensions/runtime/resource-paths.js': {
            getExtensionResourceUrl: resourceUrl,
            isThirdPartyExtension: extension => extension.startsWith('third-party/'),
        },
        [resourceUrl(name, manifest.js)]: {
            activate() {
                hookCalls++;
                throw failure;
            },
        },
    };
    for (const fixtureName of additional) {
        dependencies[resourceUrl(fixtureName, 'index.js')] = { activate: () => activateExtra(fixtureName) };
    }

    // Load the complete frontend module with its browser and host imports stubbed.
    const source = await readFile(new URL('../src/scripts/extensions.js', import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const extensions = {};
    runInNewContext(outputText, {
        exports: extensions,
        require: specifier => dependencies[specifier] ?? {},
        console: { debug: noop, log: noop, warn: noop },
        setInterval: noop,
        document: { body: {} },
        $: () => jquery,
        fetch: async url => {
            if (url === '/api/extensions/discover') {
                return { ok: true, json: async () => [name, missing, invalid, ...additional].map(name => ({ name, type: 'local' })) };
            }
            if (url === resourceUrl(missing, 'manifest.json')) {
                return { ok: false, status: 404, statusText: 'Not Found' };
            }
            if (url === resourceUrl(invalid, 'manifest.json')) {
                return { ok: true, json: async () => null };
            }
            peak = Math.max(peak, ++pending);
            return { ok: true, json: async () => {
                await Promise.resolve();
                pending--;
                if (url === resourceUrl(name, 'manifest.json')) {
                    return { ...manifest, hooks: { ...manifest.hooks, chatSurface: 'activate' } };
                }
                return { js: 'index.js', hooks: { activate: 'activate' }, display_name: url };
            } };
        },
    });

    const discovered = await extensions.startOfflineExtensionsDiscovery();
    assert.ok(peak > 0 && peak <= 4, `iOS had ${peak} concurrent manifest reads`);
    const available = [name, ...additional];
    assert.deepEqual(Array.from(discovered, extension => extension.name), available);
    assert.deepEqual(Array.from(extensions.extensionNames), available);
    assert.deepEqual(Object.keys(extensions.extensionTypes), available);
    assert.equal(extensions.findExtension(missing), null);
    assert.equal(extensions.findExtension(invalid), null);
    await assert.rejects(extensions.activateRequiredChatSurfaceExtensions(), error => error === failure);
    assert.equal(hookCalls, 1);

    await assert.doesNotReject(extensions.activateDeferredThirdPartyExtensions());
    assert.equal(hookCalls, 2);
    assert.deepEqual(additional.map(name => activationCounts.get(name)), Array.from({ length: additional.length }, () => 1));
    assert.equal(peakExtensionActivations, 1);
});
