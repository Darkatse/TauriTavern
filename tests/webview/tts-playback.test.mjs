import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

async function preparePlayback(generate) {
    const { window, load, startHost, close } = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(close);
    await startHost();
    const script = await load('script.js');
    const { extension_settings } = await load('scripts/extensions.js');
    const tts = await load('scripts/extensions/tts/index.js');
    const clip = new window.Blob(['audio bytes'], { type: 'audio/mpeg' });
    const providerUrl = window.URL.createObjectURL(clip);
    const narrated = [];
    tts.registerTtsProvider('Fixture', class {
        loadSettings() {}
        checkReady() {}
        fetchTtsVoiceObjects() { return [{ name: 'voice' }]; }
        getVoice() { return { voice_id: 'voice' }; }
        generateTts(text) {
            narrated.push(text);
            if (generate) return generate(text, clip);
            return text === 'external' ? providerUrl : new window.Response(clip);
        }
    });
    script.setCharacterName('Narrator');
    extension_settings.tts = {
        enabled: true,
        currentProvider: 'Fixture',
        narrate_translated_only: true,
        Fixture: { voiceMap: { Narrator: 'voice' } },
    };
    // The wand menu normally mounts before TTS is initialized.
    window.$('body').append('<div id="tts_wand_container"></div>');
    // A tick runs only callbacks that are still registered in this application frame.
    const timers = new Map();
    let nextId = 1;
    window.setInterval = callback => {
        const id = nextId++;
        timers.set(id, callback);
        return id;
    };
    window.clearInterval = id => timers.delete(id);
    await tts.init();
    await tts.initVoiceMap();
    const audio = window.document.querySelector('#tts_audio');
    let src;
    Object.defineProperty(audio, 'src', { get() { return src; }, set(value) { src = value; } });
    async function advance(seconds) {
        for (let i = 0; i < seconds; i++) {
            await Promise.all([...timers.values()].map(tick => tick()));
        }
    }
    onTestFinished(() => window.URL.revokeObjectURL(providerUrl));
    return { window, load, script, narrated, providerUrl, audio, advance, timers, tts, settings: extension_settings.tts };
}

test('narration polls only runnable queues and resumes after disabling, stopping and automatic enqueue', async () => {
    const { window, script, settings, narrated, audio, advance, timers, tts } = await preparePlayback();
    const control = window.$('#ttsExtensionMenuItem');
    const icon = window.$('#tts_media_control');
    const toggle = window.document.querySelector('#tts_enabled');
    script.characters.push({ name: 'Narrator', avatar: 'Narrator.png', chat: 'narration' });
    script.setCharacterId(script.characters.length - 1);
    script.chat.push({ name: 'Narrator', mes: 'manual' });
    expect(timers.size).toBe(0);
    expect(icon.hasClass('fa-circle-play')).toBe(true);
    control.triggerHandler('click');
    expect(timers.size).toBe(1);
    expect(icon.hasClass('fa-stop-circle')).toBe(true);
    toggle.click();
    expect(timers.size).toBe(0);
    expect(control.css('display')).toBe('none');
    toggle.click();
    await tts.initVoiceMap();
    await advance(3);
    expect(narrated).toEqual(['manual']);
    expect(timers.size).toBe(0);
    expect(icon.hasClass('fa-stop-circle')).toBe(true);
    audio.dispatchEvent(new window.Event('ended'));
    expect(icon.hasClass('fa-circle-play')).toBe(true);
    control.triggerHandler('click');
    control.triggerHandler('click');
    expect(timers.size).toBe(0);
    expect(icon.hasClass('fa-circle-play')).toBe(true);

    settings.auto_generation = true;
    settings.narrate_translated_only = false;
    script.chat[0].mes = 'auto';
    await script.eventSource.emit(script.event_types.CHARACTER_MESSAGE_RENDERED, 0);
    await advance(3);
    expect(narrated).toEqual(['manual', 'auto']);
    expect(timers.size).toBe(0);
    await script.eventSource.emit(script.event_types.MESSAGE_SWIPED, 0);
    expect(icon.hasClass('fa-circle-play')).toBe(true);
});

test('queued narration wakes after provider loading and audio can play while a plugin handles it', async () => {
    const { window, tts, script, settings, audio, advance, timers } = await preparePlayback();
    const loading = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const handled = Promise.withResolvers();
    tts.registerTtsProvider('Loading', class {
        loadSettings() { return loading.promise; }
        checkReady() {}
        fetchTtsVoiceObjects() { return [{ name: 'voice' }]; }
        getVoice() { return { voice_id: 'voice' }; }
        generateTts() { return 'audio'; }
    });
    settings.Loading = { voiceMap: { Narrator: 'voice' } };
    script.eventSource.on(script.event_types.TTS_AUDIO_READY, () => {
        ready.resolve();
        return handled.promise;
    });
    const selected = window.$('#tts_provider').val('Loading').triggerHandler('change');
    script.chat.push({ name: 'Narrator', mes: 'queued' });
    await window.playFullConversation();
    expect(timers.size).toBe(0);
    loading.resolve();
    await selected;
    expect(timers.size).toBe(1);
    const pending = advance(2);
    await ready.promise;
    await advance(1);
    expect(audio.src).toBe('audio');
    expect(timers.size).toBe(0);
    audio.dispatchEvent(new window.Event('ended'));
    handled.resolve();
    await pending;
    expect(timers.size).toBe(0);
    expect(window.$('#tts_media_control').hasClass('fa-circle-play')).toBe(true);
});

test('iOS narration snapshots text and releases only the audio URLs it owns', async () => {
    const { window, script, narrated, providerUrl, audio, advance } = await preparePlayback();
    const revoked = [];
    const revoke = window.URL.revokeObjectURL.bind(window.URL);
    window.URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };

    const message = {
        name: 'Narrator', mes: 'original',
        extra: { display_text: 'translated', get pluginData() { throw new Error('Unrelated plugin state accessed'); } },
    };
    script.chat.push(message);
    const play = async text => {
        message.extra.display_text = text;
        await window.playFullConversation();
        message.extra.display_text = 'edited after enqueue';
        await advance(3);
        return audio.src;
    };

    const first = await play('translated');
    expect(first).toMatch(/^blob:/);
    expect(await (await window.fetch(first)).text()).toBe('audio bytes');
    const lateEnd = audio.onended;
    const second = await play('again');
    expect(revoked).toEqual([first]);
    lateEnd();
    expect(revoked).toEqual([first]);
    audio.dispatchEvent(new window.Event('ended'));
    expect(revoked).toEqual([first, second]);
    expect(audio.onended).toBeNull();
    expect(audio.onerror).toBeNull();

    expect(await play('external')).toBe(providerUrl);
    audio.dispatchEvent(new window.Event('ended'));
    expect(revoked).toEqual([first, second]);
    expect(narrated).toEqual(['translated', 'again', 'external']);
});

test('iOS limits queued audio and continues in order after a playback error', async () => {
    const { window, script, narrated, audio, advance } = await preparePlayback();
    const ready = [];
    const errors = [];
    window.toastr.error = message => errors.push(message);
    script.eventSource.on(script.event_types.TTS_AUDIO_READY, ({ messageId, characterName, text, audio, mimeType }) => {
        ready.push([messageId, characterName, text, audio.size, mimeType]);
    });
    const texts = ['one', 'two', 'three', 'four'];
    script.chat.push(...texts.map(mes => ({ name: 'Narrator', mes })));
    await window.playFullConversation();
    await advance(12);
    expect(narrated).toEqual(['one', 'two', 'three']);
    const failed = audio.src;
    audio.dispatchEvent(new window.Event('error'));
    expect(errors).toHaveLength(1);
    expect(audio.src).not.toBe(failed);
    await advance(5);
    expect(narrated).toEqual(texts);
    expect(ready).toEqual(texts.map((text, index) => [index, 'Narrator', text, 11, 'audio/mpeg']));

    const second = audio.src;
    audio.play = () => { throw new Error('Playback blocked'); };
    audio.dispatchEvent(new window.Event('canplay'));
    expect(errors).toHaveLength(2);
    expect(audio.src).not.toBe(second);
});

test('iOS pulls a long narration stream only as playback frees a slot', async () => {
    const pulls = [];
    const chunks = ['one', 'two', 'three', 'four', 'five'];
    const ready = chunks.map(() => Promise.withResolvers());
    const { window, script, audio, advance } = await preparePlayback(async function* () {
        for (const chunk of chunks) {
            pulls.push(chunk);
            yield chunk;
        }
    });
    script.eventSource.on(script.event_types.TTS_AUDIO_READY, ({ audio }) => ready[chunks.indexOf(audio)].resolve());
    script.chat.push({ name: 'Narrator', mes: 'stream' });
    await window.playFullConversation();
    const synthesis = advance(2);
    await ready[2].promise;
    await advance(3);
    expect(audio.src).toBe('one');
    expect(pulls).toEqual(chunks.slice(0, 3));
    for (let index = 1; index < chunks.length; index++) {
        audio.dispatchEvent(new window.Event('ended'));
        if (ready[index + 2]) await ready[index + 2].promise;
        expect(audio.src).toBe(chunks[index]);
        expect(pulls).toEqual(chunks.slice(0, index + 3));
    }
    await synthesis;
    audio.dispatchEvent(new window.Event('ended'));
    expect(audio.onended).toBeNull();
});

test('a full stream queue cannot start playback while disabled and resumes in order', async () => {
    const { window, script, audio, advance, tts, timers } = await preparePlayback(async function* () {
        yield 'one';
        yield 'two';
    });
    const toggle = window.document.querySelector('#tts_enabled');
    const paused = Promise.withResolvers();
    script.eventSource.on(script.event_types.TTS_AUDIO_READY, ({ audio }) => {
        if (audio === 'two') {
            toggle.click();
            paused.resolve();
        }
    });
    script.chat.push({ name: 'Narrator', mes: 'stream' });
    await window.playFullConversation();
    const synthesis = advance(2);
    await paused.promise;
    await new Promise(requestAnimationFrame);
    expect(audio.src).toBeUndefined();
    expect(timers.size).toBe(0);

    toggle.click();
    await tts.initVoiceMap();
    await advance(1);
    await synthesis;
    expect(audio.src).toBe('one');
    audio.dispatchEvent(new window.Event('ended'));
    expect(audio.src).toBe('two');
    toggle.click();
    expect(audio.oncanplay).toBeNull();
    expect(audio.onended).toBeNull();
    expect(timers.size).toBe(0);
});

test('reset wakes a paused stream and late blobs cannot replace a new narration', async () => {
    const full = Promise.withResolvers();
    const reading = Promise.withResolvers();
    const stale = Promise.withResolvers();
    const next = Promise.withResolvers();
    const started = Promise.withResolvers();
    let closed = false;
    async function* stream() {
        try {
            yield 'one';
            yield 'two';
            yield 'three';
            yield 'four';
        } finally {
            closed = true;
        }
    }
    const { window, script, audio, advance } = await preparePlayback((text, clip) => {
        if (text === 'stream') return stream();
        if (text === 'stale') return { blob() { reading.resolve(); return stale.promise.then(() => clip); } };
        started.resolve();
        return next.promise;
    });
    const ready = [];
    const complete = [];
    script.eventSource.on(script.event_types.TTS_AUDIO_READY, ({ audio }) => {
        ready.push(audio);
        if (audio === 'three') full.resolve();
    });
    script.eventSource.on(script.event_types.TTS_JOB_COMPLETE, ({ messageId }) => complete.push(messageId));
    const play = async mes => {
        script.chat.splice(0, script.chat.length, { name: 'Narrator', mes });
        await window.playFullConversation();
        await advance(2);
    };
    const paused = play('stream');
    await full.promise;
    await advance(3);
    const previous = play('stale');
    await paused;
    expect(closed).toBe(true);
    await reading.promise;
    const latest = play('latest');
    await started.promise;
    stale.resolve();
    await previous;
    next.resolve('new audio');
    await latest;
    await advance(1);
    expect(ready).toEqual(['one', 'two', 'three', 'new audio']);
    expect(complete).toEqual([0]);
    expect(audio.src).toBe('new audio');
});

test('a failed provider keeps its endpoint editable and only the current provider follows Extras', async () => {
    const { window, script, settings, timers, load } = await preparePlayback();
    const { extension_settings } = await load('scripts/extensions.js');
    extension_settings.apiUrl = 'https://extras.example';
    const fixed = 'https://voice.example/tts';
    window.fetch = async endpoint => {
        if (String(endpoint).endsWith('/speakers') && endpoint !== fixed + '/speakers') {
            return window.Response.json('offline', { status: 503 });
        }
        return window.Response.json([{ name: 'recovered voice' }]);
    };
    const select = name => window.$('#tts_provider').val(name).triggerHandler('change');
    await select('Silero');
    expect(window.$('#tts_status').text()).toContain('offline');
    window.$('#silero_tts_endpoint').val(fixed).trigger('input');
    expect(settings.Silero.provider_endpoint).toBe(fixed);
    await window.$('#tts_refresh').triggerHandler('click');
    expect(window.$('#tts_voicemap_block').text()).toContain('recovered voice');
    expect(timers.size).toBe(0);

    settings.XTTSv2 = { provider_endpoint: fixed };
    await select('XTTSv2');
    await script.eventSource.emit(script.event_types.EXTRAS_CONNECTED, ['tts']);
    expect(window.$('#xtts_tts_endpoint').val()).toBe('https://extras.example/api/tts');
    expect(settings.Silero.provider_endpoint).toBe(fixed);
    expect(timers.size).toBe(0);
});

test('a slow voice list cannot overwrite a new provider and failed settings can be retried', async () => {
    const { window, tts, settings } = await preparePlayback();
    const entered = Promise.withResolvers();
    const delayed = Promise.withResolvers();
    let disposed = 0;
    let attempts = 0;
    tts.registerTtsProvider('Slow', class {
        loadSettings() {}
        checkReady() {}
        fetchTtsVoiceObjects() { entered.resolve(); return delayed.promise; }
        dispose() { disposed++; }
    });
    tts.registerTtsProvider('Retry', class {
        loadSettings() {
            if (++attempts === 1) throw new Error('settings unavailable');
        }
        checkReady() {}
        fetchTtsVoiceObjects() { return [{ name: 'latest voice' }]; }
    });
    settings.Slow = { voiceMap: { Narrator: 'old voice' } };
    settings.Retry = { voiceMap: { Narrator: 'latest voice' } };
    const select = name => window.$('#tts_provider').val(name).triggerHandler('change');
    const old = select('Slow');
    await entered.promise;
    await select('Retry');
    expect(window.$('#tts_status').text()).toContain('settings unavailable');
    await window.$('#tts_refresh').triggerHandler('click');
    delayed.resolve([{ name: 'old voice' }]);
    await old;
    expect(disposed).toBe(1);
    expect(window.$('#tts_voicemap_block').text()).toContain('latest voice');
    expect(window.$('#tts_voicemap_block').text()).not.toContain('old voice');
    expect(settings.Retry.voiceMap.Narrator).toBe('latest voice');
});
