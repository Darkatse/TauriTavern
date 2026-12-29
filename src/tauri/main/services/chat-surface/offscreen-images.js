// @ts-check

import { isElement } from '../../../../scripts/util/dom-types.js';

/** @typedef {{ attributes: Map<Element, Map<string, string>>; styles: Map<string, { value: string; priority: string; parked: string }> }} ImageResidency */

const SOURCE_ATTRIBUTES = ['src', 'srcset'];

/**
 * Opt-in (iOS, `ios_offscreen_image_release_enabled`): releases decoded bitmaps of images in chat
 * messages far outside the viewport by removing their `src`/`srcset`, and restores them when the
 * message comes back. The message and image elements stay in place, so handlers and scroll
 * geometry survive. Only images in the chat document itself are touched: embedded frames, avatars
 * and blob URLs are never changed.
 *
 * While an image is released, extensions observe `src === ''`, `naturalWidth === 0` and the
 * `data-tt-image-parked` attribute.
 * @param {HTMLElement} root
 * @param {{ rootMargin?: string }} [options]
 * @returns {{ getParkedCount: () => number; dispose: () => void }}
 */
export function installOffscreenChatImageRelease(root, { rootMargin = '350px 0px' } = {}) {
    if (!(root instanceof HTMLElement)) {
        throw new TypeError('Offscreen chat image release requires a chat root');
    }
    // Released state lives on the element. An image detached and inserted again later
    // (by a re-render or an extension) gets its source back when it is seen again.
    /** @type {WeakMap<HTMLImageElement, ImageResidency>} */
    const states = new WeakMap();
    /** @type {WeakMap<HTMLImageElement, boolean>} */
    const visibility = new WeakMap();
    /** @type {Set<HTMLImageElement>} Released images currently in the chat. */
    const parked = new Set();
    let disposed = false;

    /** @param {HTMLImageElement} image */
    function restore(image) {
        const state = states.get(image);
        if (!state) return;

        // A new src represents a replacement. Restoring the old responsive candidates
        // in that case would override the new selection on the next layout.
        if (!image.hasAttribute('src')) {
            for (const [element, attributes] of state.attributes) {
                if (element !== image && element.parentElement !== image.parentElement) continue;
                for (const [name, value] of attributes) {
                    if (!element.hasAttribute(name)) element.setAttribute(name, value);
                }
            }
        }
        for (const [name, style] of state.styles) {
            // An extension may have resized or replaced this image while it was away.
            if (image.style.getPropertyValue(name) === style.parked && image.style.getPropertyPriority(name) === 'important') {
                image.style.setProperty(name, style.value, style.priority);
            }
        }
        image.removeAttribute('data-tt-image-parked');
        states.delete(image);
        parked.delete(image);
    }

    /** @param {HTMLImageElement} image */
    function isChatImage(image) {
        // Tag updates resolve message ownership from the live avatar URL.
        return image.closest('.mes')?.parentElement === root && !image.closest('.mes .avatar');
    }

    /** @param {HTMLImageElement} image @param {DOMRectReadOnly} [observedBounds] */
    function prepareRelease(image, observedBounds) {
        if (disposed || states.has(image) || !root.contains(image) || !isChatImage(image)) return;
        if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0) return;
        // The original URL may already have been revoked after decoding.
        if (image.currentSrc.startsWith('blob:')) return;
        const sources = [...(image.closest('picture')?.querySelectorAll('source') ?? [])];
        /** @type {ImageResidency} */
        const state = { attributes: new Map(), styles: new Map() };
        for (const element of [...sources, image]) {
            const attributes = new Map();
            for (const name of SOURCE_ATTRIBUTES) {
                const value = element.getAttribute(name);
                if (value === null) continue;
                if (value.includes('blob:')) return;
                attributes.set(name, value);
            }
            if (attributes.size) state.attributes.set(element, attributes);
        }
        if (!state.attributes.size) return;
        const bounds = observedBounds?.width && observedBounds.height ? observedBounds : image.getBoundingClientRect();
        if (bounds.width === 0 || bounds.height === 0) return;
        return () => park(image, state, bounds);
    }

    /** @param {HTMLImageElement} image @param {ImageResidency} state @param {DOMRectReadOnly} bounds */
    function park(image, state, bounds) {
        states.set(image, state);
        parked.add(image);
        // Hold the decoded layout size so scroll geometry does not change.
        for (const [name, value] of Object.entries({
            width: bounds.width + 'px', height: bounds.height + 'px',
            'max-width': 'none', 'max-height': 'none', 'box-sizing': 'border-box',
        })) {
            const previous = image.style.getPropertyValue(name);
            const priority = image.style.getPropertyPriority(name);
            image.style.setProperty(name, value, 'important');
            state.styles.set(name, { value: previous, priority, parked: image.style.getPropertyValue(name) });
        }
        image.setAttribute('data-tt-image-parked', 'true');
        for (const [element, attributes] of state.attributes) {
            for (const name of attributes.keys()) element.removeAttribute(name);
        }
    }

    /** @param {unknown} node @returns {node is HTMLImageElement} */
    function isImage(node) {
        return isElement(node) && node.localName === 'img' && node.namespaceURI === 'http://www.w3.org/1999/xhtml';
    }

    const observer = new IntersectionObserver(entries => {
        // A fast scroll may cross the margin twice before delivery.
        /** @type {Map<HTMLImageElement, IntersectionObserverEntry>} */
        const latest = new Map();
        for (const entry of entries) {
            if (isImage(entry.target) && root.contains(entry.target)) latest.set(entry.target, entry);
        }
        // Measure the whole batch against one layout; source and style writes come last.
        const releases = [];
        for (const [image, entry] of latest) {
            visibility.set(image, entry.isIntersecting);
            if (entry.isIntersecting) continue;
            const release = prepareRelease(image, entry.boundingClientRect);
            if (release) releases.push(release);
        }
        for (const release of releases) release();
        for (const [image, entry] of latest) {
            if (entry.isIntersecting) restore(image);
        }
    }, { root, rootMargin });

    /** @param {Event} event */
    function onLoad(event) {
        const target = event.target;
        if (isImage(target) && visibility.get(target) === false) prepareRelease(target)?.();
    }
    root.addEventListener('load', onLoad, true);

    /** @param {Node} node */
    function scan(node) {
        if (!isElement(node)) return;
        const images = [...(isImage(node) ? [node] : []), ...node.querySelectorAll('img')];
        for (const image of images) {
            if (!root.contains(image) || !isChatImage(image)) continue;
            if (states.has(image)) {
                // Re-inserted while released: track it again until it is seen.
                parked.add(image);
            } else if (visibility.get(image) === false) {
                prepareRelease(image)?.();
            }
            observer.observe(image);
        }
    }

    const mutations = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.removedNodes) {
                if (!isElement(node)) continue;
                const images = [...(isImage(node) ? [node] : []), ...node.querySelectorAll('img')];
                for (const image of images) {
                    if (root.contains(image)) continue;
                    // Never write src back into a detached image: that would fetch and decode
                    // it again for nothing. Its released state stays on the element (weakly).
                    parked.delete(image);
                    observer.unobserve(image);
                    visibility.delete(image);
                }
            }
            for (const node of record.addedNodes) scan(node);
        }
    });
    mutations.observe(root, { childList: true, subtree: true });
    scan(root);

    return Object.freeze({
        getParkedCount: () => parked.size,
        dispose() {
            if (disposed) return;
            disposed = true;
            root.removeEventListener('load', onLoad, true);
            mutations.disconnect();
            observer.disconnect();
            for (const image of [...parked]) restore(image);
            parked.clear();
        },
    });
}
