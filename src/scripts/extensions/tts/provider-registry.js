const BUILT_IN_TTS_PROVIDER_LOADERS = Object.freeze({
    AllTalk: async () => (await import('./alltalk.js')).AllTalkTtsProvider,
    Azure: async () => (await import('./azure.js')).AzureTtsProvider,
    Chatterbox: async () => (await import('./chatterbox.js')).ChatterboxTtsProvider,
    Chutes: async () => (await import('./chutes.js')).ChutesTtsProvider,
    Coqui: async () => (await import('./coqui.js')).CoquiTtsProvider,
    'CosyVoice (Unofficial)': async () => (await import('./cosyvoice.js')).CosyVoiceProvider,
    Edge: async () => (await import('./edge.js')).EdgeTtsProvider,
    ElevenLabs: async () => (await import('./elevenlabs.js')).ElevenLabsTtsProvider,
    'Electron Hub': async () => (await import('./electronhub.js')).ElectronHubTtsProvider,
    'Google Translate': async () => (await import('./google-translate.js')).GoogleTranslateTtsProvider,
    'Google Gemini TTS': async () => (await import('./google-native.js')).GoogleNativeTtsProvider,
    GSVI: async () => (await import('./gsvi.js')).GSVITtsProvider,
    'GPT-SoVITS-Adapter': async () => (await import('./gpt-sovits-adapter.js')).GptSoVITSAdapterProvider,
    'GPT-SoVITS-V2 (Unofficial)': async () => (await import('./gpt-sovits-v2.js')).GptSovitsV2Provider,
    Grok: async () => (await import('./grok.js')).GrokTtsProvider,
    Kokoro: async () => (await import('./kokoro.js')).KokoroTtsProvider,
    MiniMax: async () => (await import('./minimax.js')).MiniMaxTtsProvider,
    MiMo: async () => (await import('./mimo.js')).MimoTtsProvider,
    Novel: async () => (await import('./novel.js')).NovelTtsProvider,
    OpenAI: async () => (await import('./openai.js')).OpenAITtsProvider,
    'OpenAI Compatible': async () => (await import('./openai-compatible.js')).OpenAICompatibleTtsProvider,
    Pollinations: async () => (await import('./pollinations.js')).PollinationsTtsProvider,
    SBVits2: async () => (await import('./sbvits2.js')).SBVits2TtsProvider,
    Silero: async () => (await import('./silerotts.js')).SileroTtsProvider,
    SpeechT5: async () => (await import('./speecht5.js')).SpeechT5TtsProvider,
    System: async () => (await import('./system.js')).SystemTtsProvider,
    'TTS WebUI': async () => (await import('./tts-webui.js')).TtsWebuiProvider,
    VITS: async () => (await import('./vits.js')).VITSTtsProvider,
    XTTSv2: async () => (await import('./xtts.js')).XTTSTtsProvider,
    Volcengine: async () => (await import('./volcengine.js')).VolcengineTtsProvider,
});

/** @param {Readonly<Record<string, () => Promise<any>>>} builtInLoaders */
export function createTtsProviderRegistry(builtInLoaders = BUILT_IN_TTS_PROVIDER_LOADERS) {
    const customProviders = new Map();
    /** @type {Map<string, Promise<Function>>} */
    const loadedBuiltIns = new Map();

    return Object.freeze({
        has(name) {
            return Object.hasOwn(builtInLoaders, name) || customProviders.has(name);
        },
        names() {
            return [...Object.keys(builtInLoaders), ...customProviders.keys()];
        },
        register(name, provider) {
            if (!name || typeof name !== 'string') {
                throw new Error(`TTS provider name ${name} is not a valid string.`);
            }
            if (!provider || typeof provider !== 'function') {
                throw new Error(`TTS provider ${name} is not a valid provider class.`);
            }
            if (Object.hasOwn(builtInLoaders, name) || customProviders.has(name)) {
                throw new Error(`TTS provider ${name} is already registered.`);
            }
            customProviders.set(name, provider);
        },
        load(name) {
            if (customProviders.has(name)) return Promise.resolve(customProviders.get(name));

            const cached = loadedBuiltIns.get(name);
            if (cached) return cached;

            const loader = builtInLoaders[name];
            if (typeof loader !== 'function') {
                return Promise.reject(new Error(`TTS provider ${name} is not registered.`));
            }

            const loading = Promise.resolve().then(loader).then(provider => {
                if (typeof provider !== 'function') {
                    throw new TypeError(`TTS provider ${name} did not load a provider class.`);
                }
                return provider;
            });
            loadedBuiltIns.set(name, loading);
            void loading.then(undefined, () => {
                if (loadedBuiltIns.get(name) === loading) loadedBuiltIns.delete(name);
            });
            return loading;
        },
    });
}

export const ttsProviderRegistry = createTtsProviderRegistry();

export function getTtsProviderNames() {
    return ttsProviderRegistry.names();
}

export function isTtsProviderRegistered(name) {
    return ttsProviderRegistry.has(name);
}

export function registerCustomTtsProvider(name, provider) {
    ttsProviderRegistry.register(name, provider);
}

export function loadTtsProviderClass(name) {
    return ttsProviderRegistry.load(name);
}
