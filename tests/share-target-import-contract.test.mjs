import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function importFresh(relativePath) {
    const url = `${pathToFileURL(path.join(REPO_ROOT, relativePath)).href}?t=${Date.now()}-${Math.random()}`;
    return import(url);
}

test('classifySharedJson distinguishes character cards, lorebooks, OpenAI presets, and rejects ambiguous payloads', async () => {
    const { classifySharedJson } = await importFresh('src/scripts/share-target-import.js');

    assert.equal(
        classifySharedJson({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Mimi', description: 'Rainbow catgirl', character_book: { entries: [] } },
        }),
        'character',
    );
    assert.equal(
        classifySharedJson({
            spec: 'chara_card_v3',
            spec_version: '3.0',
            data: { name: 'V3 Card' },
        }),
        'character',
    );
    assert.equal(
        classifySharedJson({
            name: 'Legacy Card',
            description: 'V1 card',
            first_mes: 'Hello',
        }),
        'character',
    );
    assert.equal(
        classifySharedJson({
            char_name: 'Alice',
            char_persona: 'Guide',
            char_greeting: 'Hello',
        }),
        'character',
    );
    assert.equal(
        classifySharedJson({
            char_name: 'Bob',
            example_dialogue: '<START>\n{{user}}: Hi\n{{char}}: Hello!',
        }),
        'character',
    );
    assert.equal(
        classifySharedJson({
            name: 'Carol',
            world_scenario: 'A quiet tavern at dusk.',
        }),
        'character',
    );

    assert.equal(
        classifySharedJson({
            entries: { 0: { uid: 0, key: ['cat'], content: 'Lore entry' } },
        }),
        'lorebook',
    );
    assert.equal(classifySharedJson({ lorebookVersion: 1, entries: [] }), 'lorebook');
    assert.equal(classifySharedJson({ kind: 'memory', entries: [] }), 'lorebook');
    assert.equal(classifySharedJson({ type: 'risu', data: [] }), 'lorebook');

    assert.equal(
        classifySharedJson({
            prompts: [{ identifier: 'main', role: 'system', content: 'You are helpful.' }],
            prompt_order: [{ character_id: 100000, order: [] }],
            temperature: 0.8,
        }),
        'openai_preset',
    );
    assert.equal(
        classifySharedJson({
            openai_max_context: 32768,
            openai_max_tokens: 2048,
        }),
        'openai_preset',
    );

    // Unrecognized, empty, or ambiguous structures must fail fast as unknown.
    assert.equal(classifySharedJson(null), 'unknown');
    assert.equal(classifySharedJson([]), 'unknown');
    assert.equal(classifySharedJson({}), 'unknown');
    assert.equal(classifySharedJson({ name: 'Just a system prompt', content: 'Hello' }), 'unknown');
    assert.equal(classifySharedJson({ entries: {}, prompts: [] }), 'unknown');
    assert.equal(classifySharedJson({ name: 'Alice', first_mes: 'Hello', prompts: [] }), 'unknown');
    assert.equal(classifySharedJson({ name: 'Alice', first_mes: 'Hello', entries: {} }), 'unknown');
});

test('native share bridge queues and dispatches png, url, and json payloads with fail-fast error isolation', async () => {
    const previousWindow = globalThis.window;
    const filesById = new Map([
        ['char-1', new File([JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Alice' } })], 'alice.json', { type: 'application/json' })],
        ['lore-1', new File([JSON.stringify({ entries: { 0: { key: ['k'], content: 'v' } } })], 'world.json', { type: 'application/json' })],
        ['preset-1', new File([JSON.stringify({ prompts: [{ identifier: 'main', content: 'hi' }], temperature: 0.7 })], 'oai.json', { type: 'application/json' })],
        ['bad-1', new File(['{not-json'], 'broken.json', { type: 'application/json' })],
        ['unknown-1', new File([JSON.stringify({ foo: 'bar' })], 'misc.json', { type: 'application/json' })],
        ['preset-fail', new File([JSON.stringify({ prompts: [{ identifier: 'main', content: 'hi' }] })], 'broken-preset.json', { type: 'application/json' })],
        ['char-notified', new File([JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Busy' } })], 'busy-card.json', { type: 'application/json' })],
        ['char-unnotified', new File([JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Crash' } })], 'crash-card.json', { type: 'application/json' })],
    ]);

    const events = [];
    const errors = [];
    let resolveDone;
    const allDone = new Promise((resolve) => {
        resolveDone = resolve;
    });

    globalThis.window = {
        toastr: {
            error: (message, title) => errors.push({ message, title }),
        },
        __TAURITAVERN__: {
            api: {
                characterCards: {
                    stageSharedFile: async (id, name) => ({ path: `/staged/${id}.png`, name }),
                    readSharedJsonFile: async (id) => filesById.get(id),
                },
            },
        },
    };

    try {
        const { installNativeShareBridge } = await importFresh('src/tauri/main/share-target-bridge.js');
        const { initializeShareTargetImport, markImportErrorNotified } = await importFresh('src/scripts/share-target-import.js');

        const bridge = installNativeShareBridge();
        assert.ok(bridge);
        assert.equal(bridge.push({ kind: 'png', id: 'png-1', name: 'card.png' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'char-1', name: 'alice.json' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'char-notified', name: 'busy-card.json' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'char-unnotified', name: 'crash-card.json' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'bad-1', name: 'broken.json' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'unknown-1', name: 'misc.json' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'lore-1', name: 'world.json' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'preset-1', name: 'oai.json' }), true);
        assert.equal(bridge.push({ kind: 'json', id: 'preset-fail', name: 'broken-preset.json' }), true);
        assert.equal(bridge.push({ kind: 'url', url: 'https://chub.ai/characters/demo/card' }), true);
        assert.equal(bridge.push({ kind: 'zip', id: 'x', name: 'x.zip' }), false);

        const unsubscribe = initializeShareTargetImport({
            importFromExternalUrl: async (url) => {
                events.push(['url', url]);
                resolveDone();
            },
            processDroppedFiles: async (files) => {
                if (files[0].name === 'busy-card.json') {
                    window.toastr.error('Cannot import characters while generating.', 'Import aborted');
                    throw markImportErrorNotified(new Error('Cannot import character while generating'));
                }
                if (files[0].name === 'crash-card.json') {
                    throw new Error('Unexpected character importer crash');
                }
                events.push(['character', files[0].name]);
            },
            importWorldInfo: async (file) => {
                events.push(['lorebook', file.name]);
            },
            importOpenAiPresetFile: async (file) => {
                if (file.name === 'broken-preset.json') {
                    throw new Error('Preset save network error');
                }
                events.push(['openai_preset', file.name]);
            },
        });

        await allDone;
        unsubscribe();

        assert.deepEqual(events, [
            ['character', 'card.png'],
            ['character', 'alice.json'],
            ['lorebook', 'world.json'],
            ['openai_preset', 'oai.json'],
            ['url', 'https://chub.ai/characters/demo/card'],
        ]);
        assert.equal(errors.length, 5);
        assert.equal(errors[0].title, 'Import aborted');
        assert.match(errors[0].message, /Cannot import characters while generating/);
        assert.match(errors[1].message, /Unexpected character importer crash/);
        assert.match(errors[2].message, /Invalid JSON file: broken\.json/);
        assert.match(errors[3].message, /Unsupported or unrecognized JSON file: misc\.json/);
        assert.match(errors[4].message, /Preset save network error/);
    } finally {
        if (previousWindow === undefined) {
            delete globalThis.window;
        } else {
            globalThis.window = previousWindow;
        }
    }
});
