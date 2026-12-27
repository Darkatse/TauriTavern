import { expect, test } from '@rstest/core';
import { captureBrowserErrors, createFrontend } from '../helpers/frontend.mjs';

const { window, load, startHost } = await createFrontend();
const { errors, failed } = captureBrowserErrors(window);
await startHost();
await load('script.js');
const { eventSource, event_types } = await load('scripts/events.js');
const { extension_settings } = await load('scripts/extensions.js');
const tts = await load('scripts/extensions/tts/index.js');
const started = [event_types.APP_READY, event_types.SETTINGS_UPDATED, event_types.EXTENSION_SETTINGS_LOADED]
    .map(event => new Promise(resolve => eventSource.once(event, resolve)));
window.jQuery.holdReady(false);
await Promise.race([Promise.all(started), failed]);

let synthesize;
tts.registerTtsProvider('Test', class {
    settingsHtml = '';
    async loadSettings(settings) { this.settings = settings; }
    async checkReady() {}
    async fetchTtsVoiceObjects() { return [{ name: 'Voice', voice_id: 'voice', lang: 'en' }]; }
    async getVoice() { return { voice_id: 'voice' }; }
    generateTts() { return synthesize(); }
});
extension_settings.tts = { enabled: true, currentProvider: 'Test', auto_generation: false, playback_rate: 1, Test: { voiceMap: { Review: 'Voice' } } };
await tts.init();

const { document } = window;
const player = document.getElementById('tts_audio');
const narrate = () => document.querySelector('#chat .mes[mesid="0"] .mes_narrate').click();
const stop = () => document.getElementById('ttsExtensionMenuItem').click();

const SILENT_WAV = 'UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
const clip = name => `data:audio/wav;name=${name};base64,${SILENT_WAV}`;

test('audio that is ready plays while the provider still synthesizes the rest', async () => {
    const [first, second] = [clip('first'), clip('second')];
    const rest = Promise.withResolvers();
    synthesize = async function* () {
        yield first;
        await rest.promise;
        yield second;
    };
    narrate();
    await expect.poll(() => player.src).toBe(first);
    rest.resolve();
    await expect.poll(() => player.src).toBe(second);
    expect(errors).toEqual([]);
});

test('audio that arrives after narration was stopped is dropped', async () => {
    const ready = [];
    eventSource.on(event_types.TTS_AUDIO_READY, ({ audio }) => ready.push(audio));
    const requested = Promise.withResolvers();
    const response = Promise.withResolvers();
    synthesize = () => { requested.resolve(); return response.promise; };
    const completed = new Promise(resolve => eventSource.once(event_types.TTS_JOB_COMPLETE, resolve));
    narrate();
    await requested.promise;
    stop();
    response.resolve(clip('late'));
    await completed;
    expect(ready).toEqual([]);
    expect(errors).toEqual([]);
});
