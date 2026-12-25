import test from 'node:test';
import assert from 'node:assert/strict';
import { createTtsProviderRegistry, ttsProviderRegistry } from '../src/scripts/extensions/tts/provider-registry.js';

test('every built-in provider remains discoverable without eagerly loading any provider', () => {
    const names = ttsProviderRegistry.names();
    assert.deepEqual(names, [
        'AllTalk',
        'Azure',
        'Chatterbox',
        'Chutes',
        'Coqui',
        'CosyVoice (Unofficial)',
        'Edge',
        'ElevenLabs',
        'Electron Hub',
        'Google Translate',
        'Google Gemini TTS',
        'GSVI',
        'GPT-SoVITS-Adapter',
        'GPT-SoVITS-V2 (Unofficial)',
        'Grok',
        'Kokoro',
        'MiniMax',
        'MiMo',
        'Novel',
        'OpenAI',
        'OpenAI Compatible',
        'Pollinations',
        'SBVits2',
        'Silero',
        'SpeechT5',
        'System',
        'TTS WebUI',
        'VITS',
        'XTTSv2',
        'Volcengine',
    ]);
    assert.equal(new Set(names).size, names.length);
});

test('TTS registry lists providers without loading their implementation modules', async () => {
    const loaded = [];
    class SystemProvider {}
    class KokoroProvider {}
    const registry = createTtsProviderRegistry({
        System: async () => { loaded.push('System'); return SystemProvider; },
        Kokoro: async () => { loaded.push('Kokoro'); return KokoroProvider; },
    });

    assert.deepEqual(registry.names(), ['System', 'Kokoro']);
    assert.equal(registry.has('System'), true);
    assert.deepEqual(loaded, []);

    const firstLoad = registry.load('System');
    const concurrentLoad = registry.load('System');
    assert.strictEqual(await firstLoad, SystemProvider);
    assert.strictEqual(await concurrentLoad, SystemProvider);
    assert.deepEqual(loaded, ['System']);
    assert.strictEqual(await registry.load('System'), SystemProvider);
    assert.deepEqual(loaded, ['System']);
    assert.equal(registry.has('Kokoro'), true);
    assert.deepEqual(loaded, ['System']);
});

test('TTS registry preserves additional providers and rejects duplicate or unknown names', async () => {
    const registry = createTtsProviderRegistry({ System: async () => class SystemProvider {} });
    class CustomProvider {}

    registry.register('Custom', CustomProvider);
    assert.equal(registry.has('Custom'), true);
    assert.deepEqual(registry.names(), ['System', 'Custom']);
    assert.strictEqual(await registry.load('Custom'), CustomProvider);
    assert.throws(() => registry.register('System', CustomProvider), /already registered/);
    assert.throws(() => registry.register('Invalid', null), /not a valid provider class/);
    await assert.rejects(registry.load('Missing'), /not registered/);
    assert.equal(registry.has('Missing'), false);
});

test('TTS registry reports malformed lazily loaded providers without caching failure', async () => {
    let attempt = 0;
    const registry = createTtsProviderRegistry({ Broken: async () => (++attempt === 1 ? undefined : class RecoveredProvider {}) });

    await assert.rejects(registry.load('Broken'), /did not load a provider class/);
    const RecoveredProvider = await registry.load('Broken');
    assert.equal(typeof RecoveredProvider, 'function');
    assert.equal(attempt, 2);
});
