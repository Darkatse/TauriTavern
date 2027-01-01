// @ts-check

/** @typedef {(level: 'debug' | 'info' | 'warn' | 'error', message: string, target?: string) => void} PushFn */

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
 * @param {object} options
 * @param {PushFn} options.push
 * @param {(args: any[]) => string} options.formatConsoleArgs
 * @param {() => boolean} options.isConsoleCaptureEnabled
 */
export function createSameOriginIframeLogCapture({ push, formatConsoleArgs, isConsoleCaptureEnabled }) {
    // Navigation keeps `contentWindow` but drops its listeners and console.
    /** @type {WeakMap<Console, Partial<Record<keyof Console, (...args: any[]) => void>>>} */
    const originalsByConsole = new WeakMap();
    /** @type {WeakMap<HTMLIFrameElement, ReturnType<typeof createErrorHandlers>>} */
    const errorHandlersByIframe = new WeakMap();

    /** @param {() => string} getTarget */
    function createErrorHandlers(getTarget) {
        /** @param {ErrorEvent} event */
        const onError = (event) => {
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
            push('error', `${message}${details}`, getTarget());
        };

        /** @param {PromiseRejectionEvent} event */
        const onUnhandledRejection = (event) => {
            const reason = event?.reason;
            const stack = reason && typeof reason === 'object' ? reason.stack : null;
            const message = reason && typeof reason === 'object' ? reason.message : null;
            if (typeof stack === 'string' && stack) {
                push('error', `Unhandled rejection: ${stack}`, getTarget());
                return;
            }
            if (typeof message === 'string' && message) {
                push('error', `Unhandled rejection: ${message}`, getTarget());
                return;
            }
            push('error', `Unhandled rejection: ${String(reason)}`, getTarget());
        };

        return { onError, onUnhandledRejection };
    }

    /**
     * @param {Window} win
     * @param {() => string} getTarget
     */
    function patchConsole(win, getTarget) {
        const consoleRef = /** @type {Console | undefined} */ (/** @type {any} */ (win).console);
        if (!consoleRef || originalsByConsole.has(consoleRef)) {
            return;
        }

        const original = {
            debug: consoleRef.debug?.bind(consoleRef),
            log: consoleRef.log?.bind(consoleRef),
            info: consoleRef.info?.bind(consoleRef),
            warn: consoleRef.warn?.bind(consoleRef),
            error: consoleRef.error?.bind(consoleRef),
        };
        originalsByConsole.set(consoleRef, original);

        if (original.debug) {
            consoleRef.debug = (...args) => {
                original.debug?.(...args);
                push('debug', formatConsoleArgs(args), getTarget());
            };
        }

        if (original.log) {
            consoleRef.log = (...args) => {
                original.log?.(...args);
                push('info', formatConsoleArgs(args), getTarget());
            };
        }

        if (original.info) {
            consoleRef.info = (...args) => {
                original.info?.(...args);
                push('info', formatConsoleArgs(args), getTarget());
            };
        }

        if (original.warn) {
            consoleRef.warn = (...args) => {
                original.warn?.(...args);
                push('warn', formatConsoleArgs(args), getTarget());
            };
        }

        if (original.error) {
            consoleRef.error = (...args) => {
                original.error?.(...args);
                push('error', formatConsoleArgs(args), getTarget());
            };
        }
    }

    /**
     * @param {Window} win
     */
    function restoreConsole(win) {
        const consoleRef = /** @type {Console | undefined} */ (/** @type {any} */ (win).console);
        const original = consoleRef && originalsByConsole.get(consoleRef);
        if (!original) {
            return;
        }

        if (original.debug) consoleRef.debug = original.debug;
        if (original.log) consoleRef.log = original.log;
        if (original.info) consoleRef.info = original.info;
        if (original.warn) consoleRef.warn = original.warn;
        if (original.error) consoleRef.error = original.error;

        originalsByConsole.delete(consoleRef);
    }

    /**
     * @param {HTMLIFrameElement} iframe
     */
    function capture(iframe) {
        const win = iframe.contentWindow;
        if (!win || !iframe.contentDocument) {
            return;
        }

        const getTarget = () => describeIframeTarget(iframe);
        let errorHandlers = errorHandlersByIframe.get(iframe);
        if (!errorHandlers) {
            errorHandlers = createErrorHandlers(getTarget);
            errorHandlersByIframe.set(iframe, errorHandlers);
        }
        win.addEventListener('error', errorHandlers.onError);
        win.addEventListener('unhandledrejection', errorHandlers.onUnhandledRejection);
        if (isConsoleCaptureEnabled()) {
            patchConsole(win, getTarget);
        }
    }

    function captureAll() {
        for (const iframe of document.querySelectorAll('iframe')) {
            capture(iframe);
        }
    }

    function restoreConsoles() {
        for (const iframe of document.querySelectorAll('iframe')) {
            const win = iframe.contentWindow;
            if (win && iframe.contentDocument) {
                restoreConsole(win);
            }
        }
    }

    return Object.freeze({
        capture,
        captureAll,
        restoreConsoles,
    });
}
