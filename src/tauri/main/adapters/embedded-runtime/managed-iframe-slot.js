// @ts-check

/**
 * @typedef {import('../../services/embedded-runtime/types.js').EmbeddedRuntimeSlot} EmbeddedRuntimeSlot
 * @typedef {{ status: 'pending' } | { status: 'ready'; blob: Blob } | { status: 'failed'; error: unknown }} SourceCapture
 * @typedef {{ iframe: HTMLIFrameElement; src: string; srcdoc: string | null; capture: SourceCapture | null; ownedUrl: string }} IframeSource
 */

const BUTTON_CLASS = 'tt-runtime-placeholder';
const GHOST_CLASS = 'tt-runtime-ghost';

/** @param {HTMLIFrameElement} iframe */
function markManagedIframeMutation(iframe) {
    iframe.dataset.ttRuntimeManaged = '1';
    queueMicrotask(() => {
        // Mutation observers report after this microtask; the marker must outlast them.
        queueMicrotask(() => {
            delete iframe.dataset.ttRuntimeManaged;
        });
    });
}

/** @param {HTMLElement} host */
function findHostIframe(host) {
    return host.querySelector('iframe');
}

/** @param {HTMLElement} host */
function findButton(host) {
    const el = host.querySelector(`.${BUTTON_CLASS}`);
    return el instanceof HTMLButtonElement ? el : null;
}

/** @param {HTMLElement} host */
function findGhost(host) {
    const el = host.querySelector(`.${GHOST_CLASS}`);
    return el instanceof HTMLElement ? el : null;
}

/**
 * @param {object} options
 * @param {string} options.id
 * @param {HTMLElement} options.host
 * @param {() => void} options.onSourceSettled
 * @returns {EmbeddedRuntimeSlot}
 */
export function createManagedIframeSlot({
    id,
    host,
    onSourceSettled,
}) {
    if (!(host instanceof HTMLElement)) {
        throw new Error(`createManagedIframeSlot(${id}): host must be an HTMLElement`);
    }
    if (typeof onSourceSettled !== 'function') {
        throw new TypeError(`createManagedIframeSlot(${id}): onSourceSettled must be a function`);
    }

    /** @type {IframeSource | null} */
    let source = null;
    let disposed = false;
    /** @type {number} */
    let lastMeasuredHeight = 0;

    /** @param {IframeSource} reading */
    const captureBlob = async (reading) => {
        try {
            const response = await fetch(reading.src);
            if (!response.ok) {
                throw new Error(`Embedded iframe source(${id}): HTTP ${response.status}`);
            }
            reading.capture = { status: 'ready', blob: await response.blob() };
        } catch (error) {
            reading.capture = { status: 'failed', error };
        }
        // A finished read never touches the DOM; the manager decides what happens to the page.
        if (source === reading) {
            if (reading.capture?.status === 'failed') {
                console.warn(`Embedded iframe source(${id}) unavailable`, reading.capture.error);
            }
            onSourceSettled();
        }
    };

    const releaseSource = () => {
        if (source?.ownedUrl) URL.revokeObjectURL(source.ownedUrl);
        source = null;
    };

    const ensureSource = () => {
        const iframe = findHostIframe(host);
        if (!iframe) {
            if (source) return source;
            throw new Error(`createManagedIframeSlot(${id}): iframe is missing`);
        }
        const src = (iframe.getAttribute('src') || '').trim();
        const srcdoc = iframe.getAttribute('srcdoc');
        if (source && source.srcdoc === srcdoc && (src === source.src || (source.ownedUrl && src === source.ownedUrl))) {
            source.iframe = iframe;
            return source;
        }
        releaseSource();
        source = {
            iframe, src, srcdoc, ownedUrl: '',
            capture: srcdoc === null && src.startsWith('blob:') ? { status: 'pending' } : null,
        };
        if (source.capture) void captureBlob(source);
        return source;
    };

    const getRecoveryFailure = () => {
        if (source?.capture?.status === 'failed') return source.capture;
        const iframe = source?.iframe;
        if (iframe?.isConnected && !host.contains(iframe)) {
            return { error: `Embedded iframe(${id}) was moved to another host` };
        }
        return null;
    };

    const canHydrate = () => !disposed && host.isConnected
        && source !== null && source.capture?.status !== 'pending' && getRecoveryFailure() === null;

    const removeIframe = () => {
        const iframe = findHostIframe(host);
        if (!iframe) {
            return;
        }
        markManagedIframeMutation(iframe);
        iframe.remove();
    };

    /** @param {number} heightPx */
    const ensureButton = (heightPx) => {
        const existing = findButton(host);
        if (existing) {
            existing.style.minHeight = `${heightPx}px`;
            existing.disabled = false;
            return existing;
        }

        const el = document.createElement('button');
        el.type = 'button';
        el.className = BUTTON_CLASS;
        el.style.minHeight = `${heightPx}px`;

        const title = document.createElement('span');
        title.className = 'tt-runtime-placeholder-title';
        title.textContent = 'Embedded content paused';

        const hint = document.createElement('span');
        hint.className = 'tt-runtime-placeholder-hint';
        hint.textContent = 'Tap to load';

        el.append(title, hint);
        host.append(el);
        return el;
    };

    /** @param {number} heightPx */
    const ensureGhost = (heightPx) => {
        const existing = findGhost(host);
        if (existing) {
            existing.style.minHeight = `${heightPx}px`;
            return existing;
        }

        const el = document.createElement('div');
        el.className = GHOST_CLASS;
        el.setAttribute('aria-hidden', 'true');
        el.style.minHeight = `${heightPx}px`;
        host.append(el);
        return el;
    };

    const removePlaceholders = () => {
        findButton(host)?.remove();
        findGhost(host)?.remove();
    };

    /** @param {unknown} error */
    const showRecoveryError = (error) => {
        removePlaceholders();
        const placeholder = ensureButton(lastMeasuredHeight || 240);
        placeholder.disabled = true;
        placeholder.tabIndex = -1;
        placeholder.title = String(error);
        placeholder.style.cursor = 'default';
        const title = placeholder.querySelector('.tt-runtime-placeholder-title');
        if (title) {
            title.textContent = 'Embedded content unavailable';
        }
        const hint = placeholder.querySelector('.tt-runtime-placeholder-hint');
        if (hint) {
            hint.textContent = 'Cannot restore this page locally. Reopen the chat to reload it.';
        }
    };

    /** @param {HTMLIFrameElement} iframe */
    const measureIframeHeight = (iframe) => {
        const height = Math.round(Number(iframe.getBoundingClientRect().height) || 0) || iframe.offsetHeight || 0;
        if (height > 0) lastMeasuredHeight = height;
        return lastMeasuredHeight || 240;
    };

    const hydrate = () => {
        if (disposed || !host.isConnected) return;
        const existing = findHostIframe(host);
        const current = ensureSource();
        if (existing) {
            removePlaceholders();
            return;
        }
        const failure = getRecoveryFailure();
        if (failure) {
            showRecoveryError(failure.error);
            return;
        }
        if (current.capture?.status === 'pending') return;

        const { iframe } = current;
        markManagedIframeMutation(iframe);
        if (current.capture?.status === 'ready') {
            current.ownedUrl ||= URL.createObjectURL(current.capture.blob);
            iframe.src = current.ownedUrl;
        }
        const placeholder = findButton(host) ?? findGhost(host);
        if (placeholder) placeholder.replaceWith(iframe);
        else host.append(iframe);
        removePlaceholders();
    };

    /** @type {EmbeddedRuntimeSlot['dehydrate']} */
    const dehydrate = (placeholder) => {
        if (disposed) return;
        const iframe = findHostIframe(host);
        const current = ensureSource();
        if (iframe && current.capture && current.capture.status !== 'ready') {
            return;
        }
        if (placeholder === 'button') {
            const failure = getRecoveryFailure();
            if (failure) {
                showRecoveryError(failure.error);
                return;
            }
        }

        const height = iframe ? measureIframeHeight(iframe) : lastMeasuredHeight || 240;
        let element;
        if (placeholder === 'button') {
            findGhost(host)?.remove();
            element = ensureButton(height);
        } else {
            findButton(host)?.remove();
            element = ensureGhost(height);
        }
        if (iframe) {
            markManagedIframeMutation(iframe);
            iframe.replaceWith(element);
        }
    };

    // The renderer may revoke its URL later.
    ensureSource();

    return {
        id,
        element: host,
        isResident: () => !disposed && host.isConnected && findHostIframe(host) !== null,
        canHydrate,
        refresh: () => {
            if (!disposed) ensureSource();
        },
        hydrate,
        dehydrate,
        dispose: () => {
            disposed = true;
            removeIframe();
            removePlaceholders();
            releaseSource();
        },
    };
}
