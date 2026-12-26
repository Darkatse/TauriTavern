// @ts-check

import { normalizeEmbeddedRuntimeProfile, normalizeEmbeddedRuntimeSlot } from './embedded-runtime-normalize.js';

/**
 * @typedef {import('./types.js').EmbeddedRuntimeAppliedState} EmbeddedRuntimeAppliedState
 * @typedef {import('./types.js').EmbeddedRuntimeSlot} EmbeddedRuntimeSlot
 * @typedef {import('./types.js').EmbeddedRuntimeProfile} EmbeddedRuntimeProfile
 */

/**
 * @typedef {object} SlotRecord
 * @property {ReturnType<typeof normalizeEmbeddedRuntimeSlot>} slot
 * @property {EmbeddedRuntimeAppliedState} appliedState
 * @property {string} parkReason
 * @property {boolean | null} visible Within the root margin; null until first observed.
 * @property {boolean} inViewport Can lag behind scrolling.
 * @property {number} lastVisibleAt
 * @property {number} lastTouchedAt
 */

/** @typedef {{ slots: number; weight: number; iframes: number }} BudgetUsage */

/**
 * @param {SlotRecord} a
 * @param {SlotRecord} b
 */
function compareRank(a, b) {
    return Number(b.visible) - Number(a.visible)
        || b.lastTouchedAt - a.lastTouchedAt
        || Number(b.inViewport) - Number(a.inViewport)
        || b.lastVisibleAt - a.lastVisibleAt;
}

/**
 * @param {{ profile: EmbeddedRuntimeProfile; now?: () => number; root?: HTMLElement | null }} options
 */
export function createEmbeddedRuntimeManager({ profile, now = () => Date.now(), root = null }) {
    const normalizedProfile = normalizeEmbeddedRuntimeProfile(profile);
    const rootElement = root instanceof HTMLElement ? root : null;

    /** @type {Map<string, SlotRecord>} */
    const slots = new Map();

    /** @type {number | null} */
    let pendingFrame = null;

    const counters = {
        hydrate: 0,
        dehydrate: 0,
        parkVisibility: 0,
        parkBudget: 0,
        register: 0,
        unregister: 0,
        reconcile: 0,
        lastReconcileMs: 0,
        lastReconcileAt: 0,
        budgetDeny: 0,
        parkReasonChange: 0,
    };

    const observer = new IntersectionObserver((entries) => {
        const rootBounds = rootElement ? rootElement.getBoundingClientRect() : null;
        const rootTop = Number(rootBounds?.top) || 0;
        const rootRight = Number(rootBounds?.right) || (Number(globalThis.innerWidth) || 0);
        const rootBottom = Number(rootBounds?.bottom) || (Number(globalThis.innerHeight) || 0);
        const rootLeft = Number(rootBounds?.left) || 0;
        let changed = false;
        for (const entry of entries) {
            const target = entry.target;
            if (!(target instanceof HTMLElement)) {
                continue;
            }

            const id = target.dataset.ttRuntimeSlotId;
            if (!id) {
                continue;
            }

            const record = slots.get(id);
            if (!record) {
                continue;
            }
            if (record.slot.visibilityMode !== 'intersection') {
                continue;
            }

            const isVisible = Boolean(entry.isIntersecting) && entry.intersectionRatio >= normalizedProfile.threshold;
            const rect = entry.boundingClientRect;
            const isInViewport = rect.bottom > rootTop && rect.top < rootBottom && rect.right > rootLeft && rect.left < rootRight;

            if (updateVisibility(record, isVisible, isInViewport)) changed = true;
        }

        if (changed) {
            requestReconcile('visibility');
        }
    }, {
        root: rootElement,
        rootMargin: normalizedProfile.rootMargin,
        threshold: normalizedProfile.threshold,
    });

    /**
     * @param {SlotRecord} record
     * @param {boolean} visible
     * @param {boolean} [inViewport]
     */
    function updateVisibility(record, visible, inViewport = visible) {
        if (record.visible === visible && record.inViewport === inViewport) return false;
        // A page first found off screen was never seen.
        if (visible || record.visible) record.lastVisibleAt = now();
        if (!visible) record.lastTouchedAt = 0;
        record.visible = visible;
        record.inViewport = inViewport;
        return true;
    }

    /** @param {string} reason */
    function requestReconcile(reason) {
        if (pendingFrame !== null) return;
        // Outside an animation frame, WebKit loads a restored lazy iframe twice.
        pendingFrame = requestAnimationFrame(() => reconcile(reason));
    }

    /** @param {SlotRecord} record */
    function isResident(record) {
        return record.slot.isResident ? record.slot.isResident() : record.appliedState === 'active';
    }

    /** @param {BudgetUsage} usage @param {SlotRecord['slot']} slot */
    function fitsBudget(usage, slot) {
        const { maxActiveSlots, maxActiveWeight, maxActiveIframes } = normalizedProfile;
        return (maxActiveSlots <= 0 || usage.slots + 1 <= maxActiveSlots)
            && (maxActiveWeight <= 0 || usage.weight + slot.weight <= maxActiveWeight)
            && (maxActiveIframes <= 0 || usage.iframes + slot.iframeCount <= maxActiveIframes);
    }

    /** @param {BudgetUsage} usage @param {SlotRecord['slot']} slot */
    function addUsage(usage, slot) {
        usage.slots += 1;
        usage.weight += slot.weight;
        usage.iframes += slot.iframeCount;
    }

    /** @param {SlotRecord[]} records */
    function fillBudget(records) {
        const usage = { slots: 0, weight: 0, iframes: 0 };
        /** @type {Set<SlotRecord>} */
        const chosen = new Set();
        for (const record of records) {
            if (!fitsBudget(usage, record.slot)) {
                counters.budgetDeny += 1;
                continue;
            }
            chosen.add(record);
            addUsage(usage, record.slot);
        }
        return chosen;
    }

    /** @param {SlotRecord} record */
    function isCandidate(record) {
        if (record.visible === null) return false;
        // A missing page that cannot load yet must not displace a resident one.
        return isResident(record)
            ? record.visible || !normalizedProfile.parkWhenHiddenKinds.has(record.slot.kind)
            : record.visible && record.slot.canHydrate?.() !== false;
    }

    /** @param {SlotRecord} record @param {string} reason */
    function park(record, reason) {
        if (!isResident(record) && record.appliedState === 'parked' && record.parkReason === reason) {
            return;
        }
        record.slot.dehydrate(reason);
        if (record.slot.isResident?.()) {
            // Source capture can defer/refuse eviction. The retained page still
            // consumes its budget; do not report it as parked or grant its space.
            record.appliedState = 'active';
            record.parkReason = '';
            return;
        }
        if (record.appliedState === 'parked') {
            counters.parkReasonChange += 1;
        } else {
            counters.dehydrate += 1;
            if (reason === 'budget') {
                counters.parkBudget += 1;
            } else {
                counters.parkVisibility += 1;
            }
        }
        record.appliedState = 'parked';
        record.parkReason = reason;
    }

    /**
     * @param {string} reason
     */
    function reconcile(reason) {
        if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
        pendingFrame = null;

        const startedAt = now();
        counters.reconcile += 1;
        counters.lastReconcileAt = startedAt;

        for (const [id, { slot }] of slots) {
            if (!slot.element.isConnected) unregister(id);
        }

        // Newest first, so ties in the stable sort favor the latest messages.
        const records = [...slots.values()].reverse();
        const nextActive = fillBudget(records.filter(isCandidate).sort(compareRank));
        // Pages not yet observed displace no others, and at most one budget of them may stay.
        const unreported = fillBudget(records.filter(record => record.visible === null));

        // Reclaim first, then budget against actual residency. In particular,
        // a renderer-created page can already be live before its first hydrate.
        for (const record of records) {
            if (nextActive.has(record) || unreported.has(record)) continue;
            park(record, record.visible ? 'budget' : 'visibility');
        }

        const residentUsage = { slots: 0, weight: 0, iframes: 0 };
        for (const record of records) {
            if (isResident(record)) addUsage(residentUsage, record.slot);
        }

        for (const record of nextActive) {
            const alreadyResident = isResident(record);
            if (alreadyResident && record.appliedState === 'active') {
                continue;
            }
            if (!alreadyResident && !fitsBudget(residentUsage, record.slot)) {
                counters.budgetDeny += 1;
                park(record, 'budget');
                continue;
            }
            record.slot.hydrate(reason);
            if (record.slot.isResident?.() === false) {
                record.appliedState = 'cold';
                record.parkReason = '';
                continue;
            }
            record.appliedState = 'active';
            record.parkReason = '';
            counters.hydrate += 1;
            if (!alreadyResident) addUsage(residentUsage, record.slot);
        }

        counters.lastReconcileMs = now() - startedAt;
    }

    /**
     * @param {string} id
     */
    function unregister(id) {
        const record = slots.get(id);
        if (!record) {
            return;
        }

        if (record.slot.visibilityMode === 'intersection') {
            observer.unobserve(record.slot.element);
        }

        slots.delete(id);
        delete record.slot.element.dataset.ttRuntimeSlotId;
        record.slot.dispose?.();
        counters.unregister += 1;
        requestReconcile('unregister');
    }

    /**
     * @param {string} id
     */
    function touch(id) {
        const record = slots.get(id);
        if (!record) {
            throw new Error(`EmbeddedRuntimeManager.touch(${id}): slot not found`);
        }

        record.lastTouchedAt = now();
        requestReconcile('touch');
    }

    /**
     * Marks a slot as "dirty" so the next reconcile can re-assert its desired
     * state and (re)hydrate it if selected active.
     *
     * Refresh externally owned resource data synchronously, before a renderer
     * can remove it again.
     *
     * @param {string} id
     */
    function invalidate(id) {
        const record = slots.get(id);
        if (!record) {
            throw new Error(`EmbeddedRuntimeManager.invalidate(${id}): slot not found`);
        }

        record.slot.refresh?.();
        if (record.appliedState !== 'cold') {
            record.appliedState = 'cold';
            record.parkReason = '';
        }

        requestReconcile('invalidate');
    }

    /**
     * @param {string} id
     * @param {boolean} visible
     */
    function setVisible(id, visible) {
        const record = slots.get(id);
        if (!record) {
            throw new Error(`EmbeddedRuntimeManager.setVisible(${id}): slot not found`);
        }
        if (record.slot.visibilityMode !== 'manual') {
            throw new Error(`EmbeddedRuntimeManager.setVisible(${id}): slot is not manual visibility`);
        }

        if (updateVisibility(record, visible)) requestReconcile('manual-visibility');
    }

    /**
     * @param {EmbeddedRuntimeSlot} slot
     */
    function register(slot) {
        const normalizedSlot = normalizeEmbeddedRuntimeSlot(slot);
        if (slots.has(normalizedSlot.id)) {
            throw new Error(`EmbeddedRuntimeManager.register(${normalizedSlot.id}): id already registered`);
        }

        normalizedSlot.element.dataset.ttRuntimeSlotId = normalizedSlot.id;
        /** @type {SlotRecord} */
        const record = {
            slot: normalizedSlot,
            appliedState: 'cold',
            parkReason: '',
            visible: null,
            inViewport: false,
            lastVisibleAt: 0,
            lastTouchedAt: 0,
        };
        slots.set(normalizedSlot.id, record);
        if (normalizedSlot.visibilityMode === 'manual') {
            updateVisibility(record, normalizedSlot.initialVisible);
        } else {
            observer.observe(normalizedSlot.element);
        }
        counters.register += 1;
        requestReconcile('register');

        return {
            id: normalizedSlot.id,
            unregister: () => unregister(normalizedSlot.id),
        };
    }

    function getPerfSnapshot() {
        let registered = 0;
        let active = 0;
        let parked = 0;
        let visible = 0;
        let inViewport = 0;
        let activeWeight = 0;
        let activeIframes = 0;

        for (const record of slots.values()) {
            registered += 1;
            if (record.visible) {
                visible += 1;
            }
            if (record.inViewport) {
                inViewport += 1;
            }
            if (isResident(record)) {
                active += 1;
                activeWeight += record.slot.weight;
                activeIframes += record.slot.iframeCount;
            } else if (record.appliedState === 'parked') {
                parked += 1;
            }
        }

        return {
            profile: normalizedProfile.name,
            registered,
            visible,
            inViewport,
            active,
            parked,
            activeWeight,
            activeIframes,
            counters: { ...counters },
        };
    }

    return {
        register,
        unregister,
        touch,
        invalidate,
        setVisible,
        reconcile: () => reconcile('manual'),
        getPerfSnapshot,
        get profile() {
            return normalizedProfile.name;
        },
    };
}
