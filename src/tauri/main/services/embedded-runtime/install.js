// @ts-check

import { eventSource, event_types } from '../../../../scripts/events.js';
import { getTauriTavernSettings, updateTauriTavernSettings } from '../../../../tauri-bridge.js';
import { installChatEmbeddedRuntimeAdapters } from '../../adapters/embedded-runtime/chat-embedded-runtime-adapter.js';
import { createEmbeddedRuntimeManager } from './embedded-runtime-manager.js';
import { resolveEmbeddedRuntimeProfile } from './embedded-runtime-profiles.js';
import {
    initializeChatVirtualization,
    isChatVirtualizationEnabled,
} from '../chat-surface/chat-virtualization-state.js';
import {
    clearLegacyEmbeddedRuntimeProfileName,
    EMBEDDED_RUNTIME_PROFILE_OFF,
    normalizeEmbeddedRuntimeProfileName,
    resolveEffectiveEmbeddedRuntimeProfileName,
    setEmbeddedRuntimeBootstrapProfileName,
} from './embedded-runtime-profile-state.js';

export async function installEmbeddedRuntime() {
    const settings = await getTauriTavernSettings();
    initializeChatVirtualization(settings);
    if (isChatVirtualizationEnabled()) {
        return;
    }
    const configuredProfileName = normalizeEmbeddedRuntimeProfileName(settings.embedded_runtime_profile);
    const effectiveProfileName = resolveEffectiveEmbeddedRuntimeProfileName(configuredProfileName);

    let finalProfileName = configuredProfileName;
    if (effectiveProfileName !== configuredProfileName) {
        const updatedSettings = await updateTauriTavernSettings({
            embedded_runtime_profile: effectiveProfileName,
        });
        finalProfileName = normalizeEmbeddedRuntimeProfileName(updatedSettings.embedded_runtime_profile);
    }

    setEmbeddedRuntimeBootstrapProfileName(finalProfileName);
    clearLegacyEmbeddedRuntimeProfileName();

    if (finalProfileName === EMBEDDED_RUNTIME_PROFILE_OFF) {
        return;
    }

    const root = document.getElementById('chat');
    if (!root) {
        throw new Error('Embedded Runtime: #chat not found');
    }
    const manager = createEmbeddedRuntimeManager({ root, profile: resolveEmbeddedRuntimeProfile(finalProfileName) });
    window.__TAURITAVERN_EMBEDDED_RUNTIME__ = manager;

    eventSource.on(event_types.APP_READY, () => {
        installChatEmbeddedRuntimeAdapters({ manager });
    });
}
