// @ts-check

export const REGEX_EXECUTION_TIMEOUT_MS = 1500;

export class V8RegexTimeoutError extends Error {
    /**
     * @param {string} scriptKey
     * @param {string} scriptName
     */
    constructor(scriptKey, scriptName) {
        super(`Regex script "${scriptName || 'Unnamed regex script'}" exceeded ${REGEX_EXECUTION_TIMEOUT_MS} ms`);
        this.name = 'V8RegexTimeoutError';
        this.scriptKey = scriptKey;
        this.scriptName = scriptName;
    }
}

/** @type {Worker | null} */
let worker = null;
/** @type {Promise<unknown>} */
let queue = Promise.resolve();

// Don't block lifecycle saves or interrupt a batch. A newer submission owns the worker.
export function releaseIdleRegexWorker() {
    const tail = queue;
    void tail.then(() => {
        if (worker && queue === tail) {
            terminateWorker(worker);
        }
    });
}

function getWorker() {
    worker ??= new Worker(new URL('./v8-regex-worker.js', import.meta.url), { type: 'module' });
    return worker;
}

/** @param {Worker} target */
function terminateWorker(target) {
    target.terminate();
    worker = null;
}

/**
 * @param {{ text: string, scripts: any[] }[]} tasks
 * @returns {Promise<{ tasks: { text: string }[] }>}
 */
function execute(tasks) {
    const target = getWorker();

    return new Promise((resolve, reject) => {
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let timeoutId;

        const cleanup = () => {
            clearTimeout(timeoutId);
            target.onmessage = null;
            target.onerror = null;
        };

        target.onmessage = event => {
            const message = event.data;

            if (message.type === 'script-start') {
                clearTimeout(timeoutId);
                const script = tasks[message.taskIndex]?.scripts[message.scriptIndex];
                if (!script) {
                    cleanup();
                    terminateWorker(target);
                    reject(new Error('V8 regex worker reported an unknown script'));
                    return;
                }
                if (script.allowSlow) {
                    return;
                }
                timeoutId = setTimeout(() => {
                    cleanup();
                    terminateWorker(target);
                    reject(new V8RegexTimeoutError(script.scriptKey, script.scriptName));
                }, REGEX_EXECUTION_TIMEOUT_MS);
                return;
            }

            cleanup();
            if (message.type === 'result') {
                // Empty text is a valid replacement. Only null denotes unchanged input.
                tasks.forEach((task, i) => {
                    if (message.tasks[i] === null) message.tasks[i] = { text: task.text };
                });
                resolve({ tasks: message.tasks });
            } else {
                reject(new Error(message.message || 'V8 regex worker failed'));
            }
        };

        target.onerror = event => {
            cleanup();
            terminateWorker(target);
            reject(new Error(event.message || 'V8 regex worker failed'));
        };

        target.postMessage({ tasks });
    });
}

/**
 * Runs one batch at a time on the shared worker.
 * @param {{ text: string, scripts: any[] }[]} tasks
 * @returns {Promise<{ tasks: { text: string }[] }>}
 */
export function applyV8RegexBatch(tasks) {
    const result = queue.then(() => execute(tasks));
    // The idle queue must not retain the last batch of transformed chat text.
    queue = result.then(() => {}, () => {});
    return result;
}
