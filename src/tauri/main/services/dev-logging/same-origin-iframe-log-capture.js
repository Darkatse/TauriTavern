// @ts-check

import { createWindowLogCapture } from './window-log-capture.js';

/**
 * @param {HTMLIFrameElement} iframe
 */
function describeIframeTarget(iframe) {
    const id = String(iframe.id || '').trim();
    if (id) {
        return `iframe#${id}`;
    }

    const name = String(iframe.name || '').trim();
    if (name) {
        return `iframe:${name}`;
    }

    const title = String(iframe.title || '').trim();
    if (title) {
        return `iframe:${title}`;
    }

    const src = String(iframe.getAttribute('src') || '').trim();
    if (src) {
        return `iframe:${src}`;
    }

    if (String(iframe.srcdoc || '').trim()) {
        return 'iframe:srcdoc';
    }

    return 'iframe';
}

/**
 * @param {Pick<Parameters<typeof createWindowLogCapture>[0], 'push' | 'formatConsoleArgs'> & {
 *   isConsoleCaptureEnabled: () => boolean;
 * }} options
 */
export function createSameOriginIframeLogCapture({ push, formatConsoleArgs, isConsoleCaptureEnabled }) {
    /** @type {WeakMap<HTMLIFrameElement, ReturnType<typeof createWindowLogCapture>>} */
    const captureByIframe = new WeakMap();

    /** @param {HTMLIFrameElement} iframe */
    function capture(iframe) {
        const win = /** @type {(Window & typeof globalThis) | null} */ (iframe.contentWindow);
        if (!win || !iframe.contentDocument) {
            return;
        }

        let logs = captureByIframe.get(iframe);
        if (!logs) {
            logs = createWindowLogCapture({
                push,
                formatConsoleArgs,
                getTarget: () => describeIframeTarget(iframe),
            });
            captureByIframe.set(iframe, logs);
        }
        // Navigation keeps `contentWindow` but drops its listeners and console.
        logs.captureErrors(win);
        if (isConsoleCaptureEnabled()) {
            logs.patchConsole(win);
        }
    }

    function captureAll() {
        for (const iframe of document.querySelectorAll('iframe')) {
            capture(iframe);
        }
    }

    function restoreConsoles() {
        for (const iframe of document.querySelectorAll('iframe')) {
            captureByIframe.get(iframe)?.restoreConsole();
        }
    }

    return Object.freeze({
        capture,
        captureAll,
        restoreConsoles,
    });
}
