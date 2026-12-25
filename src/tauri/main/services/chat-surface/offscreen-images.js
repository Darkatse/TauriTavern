// @ts-check

/** @typedef {{ image: HTMLImageElement; imageAttributes: Map<string, string | null>; sourceAttributes: Map<HTMLSourceElement, Map<string, string | null>>; width: string; widthPriority: string; height: string; heightPriority: string; maxWidth: string; maxWidthPriority: string; maxHeight: string; maxHeightPriority: string; boxSizing: string; boxSizingPriority: string }} ImageResidency */

const SOURCE_ATTRIBUTES = ['src', 'srcset'];

/**
 * Release decoded bitmaps in distant chat messages. The message and image
 * elements remain intact so plugin handlers and chat scroll geometry survive.
 * @param {HTMLElement} root
 */
export function installOffscreenChatImageRelease(root) {
    if (!(root instanceof HTMLElement)) {
        throw new TypeError('Offscreen chat image release requires a chat root');
    }

    /** @type {WeakMap<HTMLImageElement, ImageResidency>} */
    const states = new WeakMap();
    /** @type {WeakMap<HTMLImageElement, boolean>} */
    const visibility = new WeakMap();
    /** @type {WeakSet<HTMLImageElement>} */
    const observed = new WeakSet();
    /** @type {Set<HTMLImageElement>} */
    const parked = new Set();
    let disposed = false;

    /** @param {HTMLImageElement} image */
    function restore(image) {
        const state = states.get(image);
        if (!state) return;

        /** @param {Element} element @param {Map<string, string | null>} attributes */
        const restoreAttribute = (element, attributes) => {
            for (const [name, value] of attributes) {
                // A renderer or extension may replace an image source while it
                // is away from the viewport. Its new value owns that attribute.
                if (element.hasAttribute(name)) continue;
                if (value === null) element.removeAttribute(name);
                else element.setAttribute(name, value);
            }
        };
        for (const [source, attributes] of state.sourceAttributes) restoreAttribute(source, attributes);
        restoreAttribute(image, state.imageAttributes);
        image.style.setProperty('width', state.width, state.widthPriority);
        image.style.setProperty('height', state.height, state.heightPriority);
        image.style.setProperty('max-width', state.maxWidth, state.maxWidthPriority);
        image.style.setProperty('max-height', state.maxHeight, state.maxHeightPriority);
        image.style.setProperty('box-sizing', state.boxSizing, state.boxSizingPriority);
        image.removeAttribute('data-tt-image-parked');
        states.delete(image);
        parked.delete(image);
    }

    /** @param {HTMLImageElement} image */
    function release(image) {
        if (disposed || states.has(image) || !root.contains(image) || image.naturalWidth === 0 || image.naturalHeight === 0) return;

        const bounds = image.getBoundingClientRect();
        if (bounds.width === 0 || bounds.height === 0) return;
        const sources = [...(image.closest('picture')?.querySelectorAll('source') ?? [])];
        /** @param {Element} element */
        const attributes = element => new Map(SOURCE_ATTRIBUTES.map(name => [name, element.getAttribute(name)]));
        const state = {
            image,
            imageAttributes: attributes(image),
            sourceAttributes: new Map(sources.map(source => [source, attributes(source)])),
            width: image.style.getPropertyValue('width'),
            widthPriority: image.style.getPropertyPriority('width'),
            height: image.style.getPropertyValue('height'),
            heightPriority: image.style.getPropertyPriority('height'),
            maxWidth: image.style.getPropertyValue('max-width'),
            maxWidthPriority: image.style.getPropertyPriority('max-width'),
            maxHeight: image.style.getPropertyValue('max-height'),
            maxHeightPriority: image.style.getPropertyPriority('max-height'),
            boxSizing: image.style.getPropertyValue('box-sizing'),
            boxSizingPriority: image.style.getPropertyPriority('box-sizing'),
        };

        states.set(image, state);
        parked.add(image);
        image.style.setProperty('width', `${bounds.width}px`, 'important');
        image.style.setProperty('height', `${bounds.height}px`, 'important');
        image.style.setProperty('max-width', 'none', 'important');
        image.style.setProperty('max-height', 'none', 'important');
        image.style.setProperty('box-sizing', 'border-box');
        image.setAttribute('data-tt-image-parked', 'true');
        for (const source of sources) {
            for (const name of SOURCE_ATTRIBUTES) source.removeAttribute(name);
        }
        for (const name of SOURCE_ATTRIBUTES) image.removeAttribute(name);
    }

    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!(entry.target instanceof HTMLImageElement)) continue;
            visibility.set(entry.target, entry.isIntersecting);
            if (entry.isIntersecting) restore(entry.target);
            else release(entry.target);
        }
    }, { root, rootMargin: '1000px 0px' });

    /** @param {Node} node */
    function scan(node) {
        if (!(node instanceof Element)) return;
        const images = [...(node instanceof HTMLImageElement ? [node] : []), ...node.querySelectorAll('img')];
        for (const image of images) {
            if (image.closest('.mes')?.parentElement !== root || states.has(image)) continue;
            if (visibility.get(image) === false) release(image);
            if (!observed.has(image)) {
                observed.add(image);
                image.addEventListener('load', () => {
                    if (visibility.get(image) === false) release(image);
                });
            }
            observer.observe(image);
        }
    }

    const mutations = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.removedNodes) {
                if (!(node instanceof Element)) continue;
                const images = [...(node instanceof HTMLImageElement ? [node] : []), ...node.querySelectorAll('img')];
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
    mutations.observe(root, { childList: true, subtree: true });
    scan(root);

    return Object.freeze({
        getParkedCount: () => parked.size,
        dispose() {
            if (disposed) return;
            disposed = true;
            mutations.disconnect();
            observer.disconnect();
            for (const image of parked) restore(image);
            parked.clear();
        },
    });
}
