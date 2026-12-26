// @ts-check

import { consoleErrorDescription } from './frontend-error-origin.js';

/** @typedef {(level: 'debug' | 'info' | 'warn' | 'error', message: string, target?: string) => void} PushFn */

/** @param {string} message */
function redactFrameUrls(message) {
    // Stack locations can contain inline documents, temporary blob IDs or signed URLs.
    return message.replace(/(?:\b(?:blob:|data:|file:|[a-z][\w+.-]*:\/\/)|\/\/)\S+/gi, '[url]');
}

/**
 * @param {HTMLIFrameElement} iframe
 */
function isSameOriginIframe(iframe) {
    if (iframe.hasAttribute('sandbox') && !iframe.sandbox.contains('allow-same-origin')) {
        return false;
    }

    return true;
}

/**
 * @param {object} options
 * @param {PushFn} options.push
 * @param {(target: string, message: string, description: string) => void} options.reportError
 * @param {(args: any[]) => string} options.formatConsoleArgs
 * @param {() => boolean} options.isConsoleCaptureEnabled
 */
export function createSameOriginIframeLogCapture({ push, reportError, formatConsoleArgs, isConsoleCaptureEnabled }) {
    /** @type {WeakMap<HTMLIFrameElement, string>} */
    const targets = new WeakMap();
    let nextFrameId = 1;
    // A navigation can reuse the WindowProxy, but it replaces the document and listeners.
    /** @type {WeakMap<Document, Partial<Record<keyof Console, (...args: any[]) => void>>>} */
    const originalConsoleByDocument = new WeakMap();
    /** @type {WeakSet<Document>} */
    const errorCaptureInstalled = new WeakSet();

    /**
     * @param {Window} win
     * @param {string} target
     */
    function installErrorCapture(win, target) {
        if (errorCaptureInstalled.has(win.document)) {
            return;
        }
        errorCaptureInstalled.add(win.document);

        win.addEventListener('error', (event) => {
            const message = String(event?.message || 'Unknown error');
            const errorStack = event?.error && typeof event.error === 'object' ? event.error.stack : null;
            const errorMessage =
                event?.error && typeof event.error === 'object' ? event.error.message : null;
            const details =
                typeof errorStack === 'string'
                    ? `\n${errorStack}`
                    : typeof errorMessage === 'string'
                        ? `\n${errorMessage}`
                        : '';
            reportError(target, redactFrameUrls(`${message}${details}`), redactFrameUrls(message).slice(0, 3072));
        });

        win.addEventListener('unhandledrejection', (event) => {
            const reason = event?.reason;
            const stack = reason && typeof reason === 'object' ? reason.stack : null;
            const message = reason && typeof reason === 'object' ? reason.message : null;
            const details = typeof stack === 'string' && stack ? stack : String(message || reason);
            const diagnostic = redactFrameUrls(`Unhandled rejection: ${details}`);
            const description = typeof message === 'string' && message ? redactFrameUrls(message) : diagnostic;
            reportError(target, diagnostic, `rejection:${description.slice(0, 3072)}`);
        });
    }

    /**
     * @param {Window} win
     * @param {string} target
     */
    function patchConsole(win, target) {
        if (originalConsoleByDocument.has(win.document)) {
            return;
        }

        const consoleRef = /** @type {Console | undefined} */ (/** @type {any} */ (win).console);
        if (!consoleRef) {
            return;
        }

        const original = {
            debug: consoleRef.debug?.bind(consoleRef),
            log: consoleRef.log?.bind(consoleRef),
            info: consoleRef.info?.bind(consoleRef),
            warn: consoleRef.warn?.bind(consoleRef),
            error: consoleRef.error?.bind(consoleRef),
        };
        originalConsoleByDocument.set(win.document, original);

        if (original.debug) {
            consoleRef.debug = (...args) => {
                original.debug?.(...args);
                push('debug', redactFrameUrls(formatConsoleArgs(args)), target);
            };
        }

        if (original.log) {
            consoleRef.log = (...args) => {
                original.log?.(...args);
                push('info', redactFrameUrls(formatConsoleArgs(args)), target);
            };
        }

        if (original.info) {
            consoleRef.info = (...args) => {
                original.info?.(...args);
                push('info', redactFrameUrls(formatConsoleArgs(args)), target);
            };
        }

        if (original.warn) {
            consoleRef.warn = (...args) => {
                original.warn?.(...args);
                push('warn', redactFrameUrls(formatConsoleArgs(args)), target);
            };
        }

        if (original.error) {
            consoleRef.error = (...args) => {
                original.error?.(...args);
                const message = redactFrameUrls(formatConsoleArgs(args));
                const description = redactFrameUrls(consoleErrorDescription(args, message));
                reportError(target, message, `console.error:${description.slice(0, 3072)}`);
            };
        }
    }

    /**
     * @param {Window} win
     */
    function restoreConsole(win) {
        const original = originalConsoleByDocument.get(win.document);
        const consoleRef = /** @type {Console | undefined} */ (/** @type {any} */ (win).console);
        if (!original || !consoleRef) {
            return;
        }

        if (original.debug) consoleRef.debug = original.debug;
        if (original.log) consoleRef.log = original.log;
        if (original.info) consoleRef.info = original.info;
        if (original.warn) consoleRef.warn = original.warn;
        if (original.error) consoleRef.error = original.error;

        originalConsoleByDocument.delete(win.document);
    }

    /**
     * @param {HTMLIFrameElement} iframe
     */
    function tryInstall(iframe) {
        if (!isSameOriginIframe(iframe)) {
            return;
        }

        const win = iframe.contentWindow;
        if (!win || !iframe.contentDocument) {
            return;
        }

        let target = targets.get(iframe);
        if (!target) {
            target = `iframe#${nextFrameId++}`;
            targets.set(iframe, target);
        }
        installErrorCapture(win, target);
        if (isConsoleCaptureEnabled()) {
            patchConsole(win, target);
        }
    }

    function scan() {
        for (const iframe of document.querySelectorAll('iframe')) {
            if (iframe instanceof HTMLIFrameElement) {
                tryInstall(iframe);
            }
        }
    }

    function restore() {
        for (const iframe of document.querySelectorAll('iframe')) {
            if (!(iframe instanceof HTMLIFrameElement)) {
                continue;
            }
            const win = iframe.contentWindow;
            if (win && iframe.contentDocument) {
                restoreConsole(win);
            }
        }
    }

    return Object.freeze({
        tryInstall,
        scan,
        restore,
    });
}
