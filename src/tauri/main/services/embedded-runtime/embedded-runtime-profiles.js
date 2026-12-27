// @ts-check

import { isMobileHost } from '../../../../scripts/util/host-identity.js';

import {
    EMBEDDED_RUNTIME_PROFILE_AUTO,
    EMBEDDED_RUNTIME_PROFILE_COMPAT,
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

    if (normalized !== EMBEDDED_RUNTIME_PROFILE_AUTO) {
        throw new Error(`Unsupported embedded runtime profile: ${normalized}`);
    }

    if (isMobileHost()) {
        return MOBILE_SAFE_PROFILE;
    }

    return COMPAT_PROFILE;
}
