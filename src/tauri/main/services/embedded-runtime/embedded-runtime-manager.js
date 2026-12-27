// @ts-check

/**
 * @typedef {import('./types.js').EmbeddedRuntimePlaceholder} EmbeddedRuntimePlaceholder
 * @typedef {import('./types.js').EmbeddedRuntimeProfile} EmbeddedRuntimeProfile
 * @typedef {import('./types.js').EmbeddedRuntimeSlot} EmbeddedRuntimeSlot
 */

/**
 * @typedef {object} SlotRecord
 * @property {EmbeddedRuntimeSlot} slot
 * @property {'cold' | 'active' | EmbeddedRuntimePlaceholder} applied cold makes the next reconcile apply it again.
 * @property {boolean | null} visible Within the root margin; null until first observed.
 * @property {boolean} inViewport Can lag behind scrolling.
 * @property {number} lastVisibleAt
 * @property {number} lastTouchedAt
 */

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

/** @param {{ profile: EmbeddedRuntimeProfile; root: HTMLElement; now?: () => number }} options */
export function createEmbeddedRuntimeManager({ profile, root, now = () => performance.now() }) {
    const { maxActiveIframes, rootMargin } = profile;

    /** @type {Map<string, SlotRecord>} */
    const slots = new Map();

    let reconcileRequested = false;

    const counters = { hydrate: 0, dehydrate: 0 };

    const observer = new IntersectionObserver((entries) => {
        const rootBounds = root.getBoundingClientRect();
        let changed = false;
        for (const { target, isIntersecting, boundingClientRect: rect } of entries) {
            const id = /** @type {HTMLElement} */ (target).dataset.ttRuntimeSlotId;
            const record = id && slots.get(id);
            if (!record) {
                continue;
            }

            const isInViewport = rect.bottom > rootBounds.top && rect.top < rootBounds.bottom
                && rect.right > rootBounds.left && rect.left < rootBounds.right;
            if (updateVisibility(record, isIntersecting, isInViewport)) changed = true;
        }

        if (changed) {
            requestReconcile();
        }
    }, { root, rootMargin });

    /**
     * @param {SlotRecord} record
     * @param {boolean} visible
     * @param {boolean} inViewport
     */
    function updateVisibility(record, visible, inViewport) {
        if (record.visible === visible && record.inViewport === inViewport) return false;
        // A page first found off screen was never seen.
        if (visible || record.visible) record.lastVisibleAt = now();
        if (!visible) record.lastTouchedAt = 0;
        record.visible = visible;
        record.inViewport = inViewport;
        return true;
    }

    function requestReconcile() {
        if (reconcileRequested) return;
        reconcileRequested = true;
        // Outside an animation frame, WebKit loads a restored lazy iframe twice.
        requestAnimationFrame(reconcile);
    }

    /** @param {SlotRecord} record */
    function isCandidate({ visible, slot }) {
        if (visible === null) return false;
        // A missing page that cannot load yet must not displace a resident one.
        return slot.isResident() || (visible && slot.canHydrate());
    }

    /** @param {SlotRecord} record */
    function park(record) {
        const { slot } = record;
        const placeholder = record.visible ? 'button' : 'ghost';
        const wasResident = slot.isResident();
        if (!wasResident && record.applied === placeholder) return;
        slot.dehydrate(placeholder);
        if (slot.isResident()) {
            record.applied = 'active';
            return;
        }
        if (wasResident) counters.dehydrate += 1;
        record.applied = placeholder;
    }

    function reconcile() {
        reconcileRequested = false;

        // Newest first, so ties in the stable sort favor the latest messages.
        const records = [...slots.values()].reverse();
        const chosen = records.filter(isCandidate).sort(compareRank).slice(0, maxActiveIframes);
        // Pages not yet observed displace no others, and at most one budget of them may stay.
        const unreported = records.filter(record => record.visible === null).slice(0, maxActiveIframes);
        const staying = new Set([...chosen, ...unreported]);

        for (const record of records) {
            if (!staying.has(record)) park(record);
        }

        let room = maxActiveIframes - records.filter(({ slot }) => slot.isResident()).length;
        for (const record of chosen) {
            const { slot } = record;
            if (!slot.isResident()) {
                if (room <= 0) {
                    park(record);
                    continue;
                }
                room -= 1;
                counters.hydrate += 1;
            } else if (record.applied === 'active') {
                continue;
            }
            slot.hydrate();
            record.applied = 'active';
        }
    }

    /** @param {string} id */
    function unregister(id) {
        const record = slots.get(id);
        if (!record) {
            return;
        }

        observer.unobserve(record.slot.element);
        slots.delete(id);
        delete record.slot.element.dataset.ttRuntimeSlotId;
        record.slot.dispose();
        requestReconcile();
    }

    /** @param {string} id */
    function touch(id) {
        const record = slots.get(id);
        if (!record) {
            throw new Error(`EmbeddedRuntimeManager.touch(${id}): slot not found`);
        }

        record.lastTouchedAt = now();
        requestReconcile();
    }

    /** @param {string} id */
    function invalidate(id) {
        const record = slots.get(id);
        if (!record) {
            throw new Error(`EmbeddedRuntimeManager.invalidate(${id}): slot not found`);
        }

        // The renderer can remove the page again before the next frame.
        record.slot.refresh();
        record.applied = 'cold';
        requestReconcile();
    }

    /** @param {EmbeddedRuntimeSlot} slot */
    function register(slot) {
        const { id, element } = slot;
        if (slots.has(id)) {
            throw new Error(`EmbeddedRuntimeManager.register(${id}): id already registered`);
        }

        element.dataset.ttRuntimeSlotId = id;
        slots.set(id, {
            slot,
            applied: 'cold',
            visible: null,
            inViewport: false,
            lastVisibleAt: 0,
            lastTouchedAt: 0,
        });
        observer.observe(element);
        requestReconcile();
    }

    function getPerfSnapshot() {
        const records = [...slots.values()];
        const active = records.filter(({ slot }) => slot.isResident()).length;
        return {
            profile: profile.name,
            registered: records.length,
            visible: records.filter(record => record.visible).length,
            inViewport: records.filter(record => record.inViewport).length,
            active,
            parked: records.length - active,
            counters: { ...counters },
        };
    }

    return { register, unregister, touch, invalidate, getPerfSnapshot };
}
