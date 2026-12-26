// @ts-check

import { hostPlatform, isMobileHost } from '../../../../scripts/util/host-identity.js';
import { IOS_CHAT_RUNTIME_LIMIT } from '../../kernel/chat-surface/virtualization-config.js';

import {
    EMBEDDED_RUNTIME_PROFILE_AUTO,
    EMBEDDED_RUNTIME_PROFILE_COMPAT,
    EMBEDDED_RUNTIME_PROFILE_MOBILE_SAFE,
    EMBEDDED_RUNTIME_PROFILE_OFF,
    normalizeEmbeddedRuntimeProfileName,
} from './embedded-runtime-profile-state.js';
import { EmbeddedRuntimeKind } from './runtime-kinds.js';

/**
 * @typedef {import('./types.js').EmbeddedRuntimeProfile} EmbeddedRuntimeProfile
 */

/** @type {EmbeddedRuntimeProfile} */
const COMPAT_PROFILE = Object.freeze({
    name: 'compat',
    maxActiveWeight: 200,
    maxActiveIframes: 18,
    maxActiveSlots: 80,
    maxSoftParkedIframes: 36,
    softParkTtlMs: 120_000,
    parkWhenHiddenKinds: Object.freeze([
        EmbeddedRuntimeKind.JsrHtmlRender,
        EmbeddedRuntimeKind.LittleWhiteBoxHtmlRender,
    ]),
    rootMargin: '400px 0px',
    threshold: 0,
});

/** @type {EmbeddedRuntimeProfile} */
const MOBILE_SAFE_PROFILE = Object.freeze({
    name: 'mobile-safe',
    maxActiveWeight: 80,
    maxActiveIframes: 8,
    maxActiveSlots: 30,
    maxSoftParkedIframes: 16,
    softParkTtlMs: 45_000,
    parkWhenHiddenKinds: Object.freeze([
        EmbeddedRuntimeKind.JsrHtmlRender,
        EmbeddedRuntimeKind.LittleWhiteBoxHtmlRender,
    ]),
    rootMargin: '900px 0px',
    threshold: 0,
});

// Reattaching hidden frames to a parking lot keeps their documents live in WebKit.
// Keep the recoverable source and height instead, using the existing cold path.
const IOS_MOBILE_SAFE_PROFILE = Object.freeze({
    ...MOBILE_SAFE_PROFILE,
    maxActiveIframes: IOS_CHAT_RUNTIME_LIMIT,
    maxSoftParkedIframes: 0,
    softParkTtlMs: 0,
    rootMargin: '0px',
});

export const EMBEDDED_RUNTIME_PROFILES = Object.freeze({
    compat: COMPAT_PROFILE,
    'mobile-safe': MOBILE_SAFE_PROFILE,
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

    if (normalized === EMBEDDED_RUNTIME_PROFILE_MOBILE_SAFE
        || (normalized === EMBEDDED_RUNTIME_PROFILE_AUTO && isMobileHost())) {
        return hostPlatform() === 'ios' ? IOS_MOBILE_SAFE_PROFILE : MOBILE_SAFE_PROFILE;
    }

    return COMPAT_PROFILE;
}
