// @ts-check

import {
    clearLegacyEmbeddedRuntimeProfileName,
    setEmbeddedRuntimeBootstrapProfileName,
} from '../../../../tauri/main/services/embedded-runtime/embedded-runtime-profile-state.js';
import { DYNAMIC_THEME_CHANGED_EVENT } from '../../../../tauri/main/services/dynamic-theme/constants.js';

/**
 * @param {ReturnType<import('./settings-patch.js').buildTauriTavernSettingsUpdate>} update
 * @param {Record<string, any>} updatedSettings
 */
export function applyTauriTavernSettingsUpdateEffects(update, updatedSettings) {
    const { changes, next } = update;

    if (changes.dynamicTheme) {
        window.dispatchEvent(new CustomEvent(DYNAMIC_THEME_CHANGED_EVENT, {
            detail: updatedSettings.dynamic_theme,
        }));
    }

    if (changes.embeddedRuntimeProfile) {
        setEmbeddedRuntimeBootstrapProfileName(next.embeddedRuntimeProfile);
        clearLegacyEmbeddedRuntimeProfileName();
    }

    if (
        changes.embeddedRuntimeProfile
        || changes.chatVirtualizationEnabled
        || changes.coldSwipesEnabled
        || changes.iosOffscreenImageReleaseEnabled
        || changes.codeMirrorEditorEnabled
        || changes.avatarPersonaOriginalImagesEnabled
    ) {
        window.location.reload();
    }
}
