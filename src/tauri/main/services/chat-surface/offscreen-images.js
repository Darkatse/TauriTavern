// @ts-check

import { isElement } from '../../../../scripts/util/dom-types.js';

/** @typedef {{ attributes: Map<Element, Map<string, string>>; styles: Map<string, { value: string; priority: string; parked: string }> }} ImageResidency */

const SOURCE_ATTRIBUTES = ['src', 'srcset'];

/**
 * Release decoded bitmaps in distant chat messages. The message and image
 * elements remain intact so plugin handlers and chat scroll geometry survive.
 * @param {HTMLElement} root
 * @param {{ ios?: boolean }} [options]
 */
export function installOffscreenChatImageRelease(root, { ios = false } = {}) {
    if (!(root instanceof HTMLElement)) {
        throw new TypeError('Offscreen chat image release requires a chat root');
    }
    return observeImages(root, { ios, embedded: false });
}

/**
 * @param {HTMLElement} root
 * @param {{ ios: boolean; embedded: boolean }} options
 * @returns {{ getParkedCount: () => number; dispose: () => void }}
 */
function observeImages(root, { ios, embedded }) {
    /** @type {WeakMap<HTMLImageElement, ImageResidency>} */
    const states = new WeakMap();
    /** @type {WeakMap<HTMLImageElement, boolean>} */
    const visibility = new WeakMap();
    /** @type {Set<HTMLImageElement>} */
    const parked = new Set();
    const watchFrames = ios && !embedded;
    /** @type {Map<HTMLIFrameElement, { root: HTMLElement; release: ReturnType<typeof observeImages> }>} */
    const frames = new Map();
    let disposed = false;

    /** @param {HTMLIFrameElement} frame */
    function syncFrame(frame) {
        const previous = frames.get(frame);
        const page = frame.contentDocument;
        const local = page?.URL === 'about:srcdoc' || page?.URL.startsWith('blob:');
        const slot = frame.closest('[data-tt-runtime-slot-id]');
        const next = page && local && slot?.closest('.mes')?.parentElement === root && slot.querySelector('iframe') === frame
            ? page.documentElement : null;
        if (previous && previous.root === next) return;
        previous?.release.dispose();
        frames.delete(frame);
        if (next) frames.set(frame, { root: next, release: observeImages(next, { ios, embedded: true }) });
    }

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
    function release(image) {
        if (disposed || states.has(image) || !root.contains(image) || image.naturalWidth === 0 || image.naturalHeight === 0) return;

        // Tag updates resolve message ownership from the live avatar URL.
        if (!embedded && image.closest('.mes .avatar')) return;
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
                // Never repeat network requests made by a third-party document.
                if (embedded && (name !== 'src' || !value.startsWith('data:image/'))) return;
                attributes.set(name, value);
            }
            if (attributes.size) state.attributes.set(element, attributes);
        }
        if (!state.attributes.size) return;
        const bounds = image.getBoundingClientRect();
        if (bounds.width === 0 || bounds.height === 0) return;
        states.set(image, state);
        parked.add(image);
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
        for (const entry of entries) {
            if (!isImage(entry.target) || !root.contains(entry.target)) continue;
            visibility.set(entry.target, entry.isIntersecting);
            if (entry.isIntersecting) restore(entry.target);
            else release(entry.target);
        }
    }, { root: embedded ? null : root, rootMargin: ios ? '350px 0px' : '1000px 0px' });

    /** @param {Event} event */
    function onLoad(event) {
        const target = event.target;
        if (isImage(target) && visibility.get(target) === false) release(target);
        if (watchFrames && target instanceof HTMLIFrameElement) syncFrame(target);
    }
    root.addEventListener('load', onLoad, true);

    /** @param {Node} node */
    function scan(node) {
        if (!isElement(node)) return;
        const images = [...(isImage(node) ? [node] : []), ...node.querySelectorAll('img')];
        for (const image of images) {
            if (!root.contains(image) || (!embedded && image.closest('.mes')?.parentElement !== root) || states.has(image)) continue;
            if (visibility.get(image) === false) release(image);
            observer.observe(image);
        }
    }

    const mutations = new MutationObserver(records => {
        if (frames.size) {
            for (const frame of frames.keys()) {
                if (!root.contains(frame)) syncFrame(frame);
            }
        }
        for (const record of records) {
            if (record.type === 'attributes' && isElement(record.target)) {
                for (const frame of record.target.querySelectorAll('iframe')) syncFrame(frame);
                continue;
            }
            for (const node of record.removedNodes) {
                if (!isElement(node)) continue;
                const images = [...(isImage(node) ? [node] : []), ...node.querySelectorAll('img')];
                for (const image of images) {
                    if (root.contains(image)) continue;
                    restore(image);
                    observer.unobserve(image);
                    visibility.delete(image);
                }
            }
            for (const node of record.addedNodes) scan(node);
        }
    });
    mutations.observe(root, {
        childList: true, subtree: true,
        ...(watchFrames ? { attributeFilter: ['data-tt-runtime-slot-id'] } : {}),
    });
    scan(root);
    if (watchFrames) {
        for (const frame of root.querySelectorAll('iframe')) syncFrame(frame);
    }

    return Object.freeze({
        getParkedCount: () => parked.size + [...frames.values()].reduce((n, frame) => n + frame.release.getParkedCount(), 0),
        dispose() {
            if (disposed) return;
            disposed = true;
            root.removeEventListener('load', onLoad, true);
            mutations.disconnect();
            observer.disconnect();
            for (const frame of frames.values()) frame.release.dispose();
            frames.clear();
            for (const image of parked) restore(image);
            parked.clear();
        },
    });
}
