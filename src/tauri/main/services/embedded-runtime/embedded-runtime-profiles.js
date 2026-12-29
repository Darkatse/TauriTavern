// @ts-check

import { hostPlatform, isMobileHost } from '../../../../scripts/util/host-identity.js';

import {
    EMBEDDED_RUNTIME_PROFILE_AUTO,
    EMBEDDED_RUNTIME_PROFILE_COMPAT,
    EMBEDDED_RUNTIME_PROFILE_IOS_STRICT,
    EMBEDDED_RUNTIME_PROFILE_MOBILE_SAFE,
    EMBEDDED_RUNTIME_PROFILE_OFF,
    normalizeEmbeddedRuntimeProfileName,
} from './embedded-runtime-profile-state.js';

/**
 * @typedef {import('./types.js').EmbeddedRuntimeProfile} EmbeddedRuntimeProfile
 */

/** @type {EmbeddedRuntimeProfile} */
const COMPAT_PROFILE = Object.freeze({
    name: 'compat',
    maxActiveIframes: 18,
    rootMargin: '400px 0px',
});

/** @type {EmbeddedRuntimeProfile} */
const MOBILE_SAFE_PROFILE = Object.freeze({
    name: 'mobile-safe',
    maxActiveIframes: 8,
    rootMargin: '900px 0px',
});

/**
 * Opt-in iOS profile (`ios-strict`): at most 4 live embedded pages and no preload margin, so a
 * message page that leaves the viewport is reclaimed sooner and reloads when it comes back
 * (its scripts run again and unsaved in-page state is reset).
 * @type {EmbeddedRuntimeProfile}
 */
const IOS_STRICT_PROFILE = Object.freeze({
    name: 'ios-strict',
    maxActiveIframes: 4,
    rootMargin: '0px',
});

/** @param {string} profileName */
export function resolveEmbeddedRuntimeProfile(profileName) {
    const normalized = normalizeEmbeddedRuntimeProfileName(profileName);
    if (normalized === EMBEDDED_RUNTIME_PROFILE_OFF) {
        throw new Error('Embedded runtime profile "off" does not resolve to a runtime manager profile');
    }

    if (normalized === EMBEDDED_RUNTIME_PROFILE_COMPAT) {
        return COMPAT_PROFILE;
    }

    if (normalized === EMBEDDED_RUNTIME_PROFILE_MOBILE_SAFE) {
        return MOBILE_SAFE_PROFILE;
    }

    if (normalized === EMBEDDED_RUNTIME_PROFILE_IOS_STRICT) {
        // Settings can be carried to another platform; there the profile means Power Saver.
        return hostPlatform() === 'ios' ? IOS_STRICT_PROFILE : MOBILE_SAFE_PROFILE;
    }

    if (normalized !== EMBEDDED_RUNTIME_PROFILE_AUTO) {
        throw new Error(`Unsupported embedded runtime profile: ${normalized}`);
    }

    if (isMobileHost()) {
        return MOBILE_SAFE_PROFILE;
    }

    return COMPAT_PROFILE;
}
