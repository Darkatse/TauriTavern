// @ts-check

/**
 * @typedef {import('./types.js').EmbeddedRuntimeSlot} EmbeddedRuntimeSlot
 * @typedef {import('./types.js').EmbeddedRuntimeProfile} EmbeddedRuntimeProfile
 */

/**
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 */
function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) {
        return fallback;
    }
    if (n < min) {
        return min;
    }
    if (n > max) {
        return max;
    }
    return n;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function coerceNonEmptyString(value) {
    const s = String(value ?? '').trim();
    return s ? s : null;
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function normalizeSlotNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

/**
 * @param {EmbeddedRuntimeSlot} slot
 */
export function normalizeEmbeddedRuntimeSlot(slot) {
    if (!slot || typeof slot !== 'object') {
        throw new Error('EmbeddedRuntimeManager.register(slot): slot is required');
    }

    const id = coerceNonEmptyString(slot.id);
    if (!id) {
        throw new Error('EmbeddedRuntimeManager.register(slot): slot.id is required');
    }

    const kind = coerceNonEmptyString(slot.kind);
    if (!kind) {
        throw new Error(`EmbeddedRuntimeManager.register(${id}): slot.kind is required`);
    }

    if (!(slot.element instanceof HTMLElement)) {
        throw new Error(`EmbeddedRuntimeManager.register(${id}): slot.element must be an HTMLElement`);
    }

    if (typeof slot.hydrate !== 'function' || typeof slot.dehydrate !== 'function') {
        throw new Error(`EmbeddedRuntimeManager.register(${id}): slot.hydrate/slot.dehydrate must be functions`);
    }
    for (const name of /** @type {const} */ (['isResident', 'canHydrate', 'refresh'])) {
        if (slot[name] !== undefined && typeof slot[name] !== 'function') {
            throw new TypeError(`EmbeddedRuntimeManager.register(${id}): slot.${name} must be a function`);
        }
    }

    const visibilityMode = slot.visibilityMode === 'manual' ? 'manual' : 'intersection';

    return {
        id,
        kind,
        element: slot.element,
        visibilityMode,
        initialVisible: Boolean(slot.initialVisible),
        weight: clampNumber(normalizeSlotNumber(slot.weight, 1), 0, 10_000, 1),
        iframeCount: clampNumber(normalizeSlotNumber(slot.iframeCount, 0), 0, 1000, 0),
        isResident: slot.isResident,
        canHydrate: slot.canHydrate,
        refresh: slot.refresh,
        hydrate: slot.hydrate,
        dehydrate: slot.dehydrate,
        dispose: typeof slot.dispose === 'function' ? slot.dispose : null,
    };
}

/**
 * @param {EmbeddedRuntimeProfile} profile
 */
export function normalizeEmbeddedRuntimeProfile(profile) {
    if (!profile || typeof profile !== 'object') {
        throw new Error('EmbeddedRuntimeManager requires a profile');
    }

    const name = coerceNonEmptyString(profile.name);
    if (!name) {
        throw new Error('EmbeddedRuntimeProfile.name is required');
    }

    const maxActiveWeight = clampNumber(profile.maxActiveWeight, 0, 1_000_000, 0);
    const maxActiveIframes = clampNumber(profile.maxActiveIframes, 0, 10_000, 0);
    const maxActiveSlots = clampNumber(profile.maxActiveSlots, 0, 100_000, 0);

    const parkWhenHiddenKinds = Array.isArray(profile.parkWhenHiddenKinds)
        ? profile.parkWhenHiddenKinds.map((k) => String(k || '').trim()).filter(Boolean)
        : [];

    return {
        name,
        maxActiveWeight,
        maxActiveIframes,
        maxActiveSlots,
        parkWhenHiddenKinds: new Set(parkWhenHiddenKinds),
        rootMargin: typeof profile.rootMargin === 'string' ? profile.rootMargin : '200px 0px',
        threshold: clampNumber(profile.threshold, 0, 1, 0.01),
    };
}
