// @ts-check

/** @param {unknown[]} args @param {string} fallback */
export function consoleErrorDescription(args, fallback) {
    for (const arg of args) {
        if (!arg || typeof arg !== 'object') continue;
        try {
            const error = /** @type {Error} */ (arg);
            if (typeof error.stack === 'string' && typeof error.message === 'string') {
                return `${error.name}: ${error.message}`;
            }
        } catch { return fallback; }
    }
    return fallback;
}

/**
 * Keep the first extension frame as the error site. Callers further down the
 * stack may change between updates during a single streaming generation.
 * @param {string | undefined} stack
 * @returns {{target: string, frame?: string}}
 */
export function describeErrorOrigin(stack) {
    if (typeof stack !== 'string' || !stack) return { target: 'main' };
    const stackLines = stack.split('\n').map(line => line.trim());
    const frame = stackLines.find(line => line.includes('/scripts/extensions/third-party/'));
    if (frame) {
        const match = frame.match(/\/scripts\/extensions\/third-party\/([^/]+)\//);
        return { target: match ? `3p:${match[1]}` : '3p', frame };
    }

    const extensionLine = stackLines.find((line) => line.includes('/scripts/extensions/'));
    if (extensionLine) {
        const match = extensionLine.match(/\/scripts\/extensions\/([^/]+)\//);
        return { target: match ? `ext:${match[1]}` : 'ext' };
    }

    const scriptsLine = stackLines.find((line) => line.includes('/scripts/'));
    if (scriptsLine) {
        const match = scriptsLine.match(/\/(scripts\/[^?#):]+?\.(?:js|mjs|cjs))/);
        if (match?.[1]) {
            return { target: match[1] };
        }
    }

    const tauriLine = stackLines.find((line) =>
        line.includes('/tauri/') && !line.includes('/services/dev-logging/'),
    );
    if (tauriLine) {
        const match = tauriLine.match(/\/(tauri\/[^?#):]+?\.(?:js|mjs|cjs))/);
        if (match?.[1]) {
            return { target: match[1] };
        }
    }

    return { target: 'main' };
}
