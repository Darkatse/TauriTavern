// @ts-check

/** @typedef {import('./frontend-log-capture.js').FrontendLogLevel} FrontendLogLevel */
/** @typedef {'debug' | 'log' | 'info' | 'warn' | 'error'} ConsoleMethod */

/** @type {[ConsoleMethod, FrontendLogLevel][]} */
const CONSOLE_METHOD_LEVELS = [
    ['debug', 'debug'],
    ['log', 'info'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
];

/** @param {unknown} error */
function describeError(error) {
    const { stack, message } = /** @type {Partial<Error>} */ (Object(error));
    return stack || message;
}

/**
 * @param {object} options
 * @param {(level: FrontendLogLevel, message: string, target?: string) => void} options.push
 * @param {(args: any[]) => string} options.formatConsoleArgs
 * @param {(error?: unknown) => string | undefined} options.getTarget
 */
export function createWindowLogCapture({ push, formatConsoleArgs, getTarget }) {
    /** @type {Console | null} */
    let patchedConsole = null;
    /** @type {Partial<Record<ConsoleMethod, (...args: any[]) => void>>} */
    let originalMethods = {};

    /** @param {ErrorEvent} event */
    const onError = (event) => {
        const message = event.message || 'Unknown error';
        const details = describeError(event.error);
        push('error', details ? `${message}\n${details}` : message, getTarget(event.error));
    };

    /** @param {PromiseRejectionEvent} event */
    const onUnhandledRejection = ({ reason }) => {
        push('error', `Unhandled rejection: ${describeError(reason) || String(reason)}`, getTarget(reason));
    };

    return Object.freeze({
        /** @param {Window} win */
        captureErrors(win) {
            win.addEventListener('error', onError);
            win.addEventListener('unhandledrejection', onUnhandledRejection);
        },

        /** @param {Window & typeof globalThis} win */
        patchConsole(win) {
            const pageConsole = win.console;
            if (!pageConsole || pageConsole === patchedConsole) {
                return;
            }

            patchedConsole = pageConsole;
            originalMethods = {};
            for (const [method, level] of CONSOLE_METHOD_LEVELS) {
                const original = pageConsole[method]?.bind(pageConsole);
                if (!original) {
                    continue;
                }
                originalMethods[method] = original;
                pageConsole[method] = (...args) => {
                    original(...args);
                    push(level, formatConsoleArgs(args), getTarget());
                };
            }
        },

        restoreConsole() {
            if (patchedConsole) {
                Object.assign(patchedConsole, originalMethods);
            }
            patchedConsole = null;
            originalMethods = {};
        },

        /** @param {any[]} args */
        reportFailure(...args) {
            // Capturing this would notify the failing subscriber again.
            (originalMethods.error ?? console.error)(...args);
        },
    });
}
