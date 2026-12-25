// @ts-check

/** @param {number} maxConcurrent */
export function createConcurrencyLimiter(maxConcurrent) {
    const max = Math.max(1, Number(maxConcurrent) || 1);
    let active = 0;
    /** @type {Array<() => void>} */
    const queue = [];

    /** @returns {Promise<void>} */
    const acquire = () => new Promise((resolve) => {
        if (active < max) {
            active += 1;
            resolve();
            return;
        }
        queue.push(resolve);
    });

    const release = () => {
        active = Math.max(0, active - 1);
        const next = queue.shift();
        if (next) {
            active += 1;
            next();
        }
    };

    /** @template T @param {() => T | Promise<T>} fn @returns {Promise<T>} */
    const run = async (fn) => {
        await acquire();
        try {
            return await fn();
        } finally {
            release();
        }
    };

    const stats = () => ({
        max,
        active,
        queued: queue.length,
    });

    return { run, stats };
}
