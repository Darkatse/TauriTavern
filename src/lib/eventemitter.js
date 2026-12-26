/* Polyfill indexOf. */
var indexOf;

if (typeof Array.prototype.indexOf === 'function') {
    indexOf = function (haystack, needle) {
        return haystack.indexOf(needle);
    };
} else {
    indexOf = function (haystack, needle) {
        var i = 0, length = haystack.length, idx = -1, found = false;

        while (i < length && !found) {
            if (haystack[i] === needle) {
                idx = i;
                found = true;
            }

            i++;
        }

        return idx;
    };
};


/* Polyfill EventEmitter. */
/**
 * Creates an event emitter.
 * @param {string[]} autoFireAfterEmit Auto-fire event names
 */
var EventEmitter = function (autoFireAfterEmit = []) {
    this.events = {};
    this.autoFireLastArgs = new Map();
    this.autoFireAfterEmit = new Set(autoFireAfterEmit);
};

const MAX_LISTENER_ERROR_SIGNATURES = 64;
const LISTENER_ERROR_SUMMARY_INTERVAL = 100;
const listenerErrorReports = new Map();
let overflowListenerErrorCount = 0;
let overflowListenerErrorSummaryCount = 0;

/** @param {string} value */
function fingerprintListenerError(value) {
    let first = 2166136261;
    let second = 0x9e3779b9;

    for (let index = 0; index < value.length; index++) {
        const code = value.charCodeAt(index);
        first = Math.imul(first ^ code, 16777619);
        second = Math.imul(second ^ (code + index), 0x5bd1e995);
    }

    return `${(first >>> 0).toString(16)}-${(second >>> 0).toString(16)}`;
}

/** @param {unknown} error */
function getListenerErrorFingerprintInput(error) {
    if (error && (typeof error === 'object' || typeof error === 'function')) {
        try {
            const value = /** @type {{ name?: unknown; message?: unknown }} */ (error);
            const name = typeof value.name === 'string' && value.name ? value.name : 'Error';
            const message = typeof value.message === 'string' ? value.message : '';
            return `${name.slice(0, 128)}\0${message.slice(0, 1024)}\0${message.length}`;
        } catch {
            return 'uninspectable';
        }
    }

    const value = typeof error === 'string' ? error : '';
    return `${typeof error}\0${value.slice(0, 1024)}\0${value.length}`;
}

/** @param {unknown} error */
function logFullListenerError(error) {
    try {
        console.error(error);
    } catch {
        // A broken console implementation must not interrupt event delivery.
    }

    try {
        console.trace('Error in event listener');
    } catch {
        // A broken console implementation must not interrupt event delivery.
    }
}

/** @param {string} signature @param {number} total */
function logListenerErrorSummary(signature, total) {
    try {
        console.warn('EventEmitter: repeated listener errors suppressed', { signature, total });
    } catch {
        // A broken console implementation must not interrupt event delivery.
    }
}

/**
 * Preserve the first diagnostic while bounding repeated listener-error logging.
 * Only primitive counters and a fingerprint are retained, never the listener or error.
 * @param {string} event
 * @param {unknown} error
 */
function reportListenerError(event, error) {
    const eventPrefix = event.slice(0, 256);
    const signature = fingerprintListenerError(`${eventPrefix}\0${event.length}\0${getListenerErrorFingerprintInput(error)}`);
    let report = listenerErrorReports.get(signature);

    if (!report && listenerErrorReports.size < MAX_LISTENER_ERROR_SIGNATURES) {
        report = { total: 0, lastSummaryTotal: 0 };
        listenerErrorReports.set(signature, report);
    }

    if (report) {
        report.total++;
        if (report.total === 1) {
            report.lastSummaryTotal = report.total;
            logFullListenerError(error);
        } else if (report.total - report.lastSummaryTotal >= LISTENER_ERROR_SUMMARY_INTERVAL) {
            report.lastSummaryTotal = report.total;
            logListenerErrorSummary(signature, report.total);
        }
        return;
    }

    // Keep a single overflow bucket so unique event names cannot grow this table or
    // turn a malformed extension into an unbounded console flood.
    overflowListenerErrorCount++;
    if (overflowListenerErrorCount === 1) {
        overflowListenerErrorSummaryCount = overflowListenerErrorCount;
        logFullListenerError(error);
    } else if (overflowListenerErrorCount - overflowListenerErrorSummaryCount >= LISTENER_ERROR_SUMMARY_INTERVAL) {
        overflowListenerErrorSummaryCount = overflowListenerErrorCount;
        logListenerErrorSummary('overflow', overflowListenerErrorCount);
    }
}

/**
 * Adds a listener to an event.
 * @param {string} event Event name
 * @param {function} listener Event listener
 * @returns
 */
EventEmitter.prototype.on = function (event, listener) {
    // Unknown event used by external libraries?
    if (event === undefined) {
        console.trace('EventEmitter: Cannot listen to undefined event');
        return;
    }

    if (typeof this.events[event] !== 'object') {
        this.events[event] = [];
    }

    this.events[event].push(listener);

    if (this.autoFireAfterEmit.has(event) && this.autoFireLastArgs.has(event)) {
        listener.apply(this, this.autoFireLastArgs.get(event));
    }
};

/**
 * Makes the listener the last to be called when the event is emitted
 * @param {string} event Event name
 * @param {function} listener Event listener
 */
EventEmitter.prototype.makeLast = function (event, listener) {
    if (typeof this.events[event] !== 'object') {
        this.events[event] = [];
    }

    const events = this.events[event];
    const idx = events.indexOf(listener);

    if (idx > -1) {
        events.splice(idx, 1);
    }

    events.push(listener);

    if (this.autoFireAfterEmit.has(event) && this.autoFireLastArgs.has(event)) {
        listener.apply(this, this.autoFireLastArgs.get(event));
    }
}

/**
 * Makes the listener the first to be called when the event is emitted
 * @param {string} event Event name
 * @param {function} listener Event listener
 */
EventEmitter.prototype.makeFirst = function (event, listener) {
    if (typeof this.events[event] !== 'object') {
        this.events[event] = [];
    }

    const events = this.events[event];
    const idx = events.indexOf(listener);

    if (idx > -1) {
        events.splice(idx, 1);
    }

    events.unshift(listener);

    if (this.autoFireAfterEmit.has(event) && this.autoFireLastArgs.has(event)) {
        listener.apply(this, this.autoFireLastArgs.get(event));
    }
}

/**
 * Removes a listener from an event.
 * @param {string} event Event name
 * @param {function} listener Event listener
 */
EventEmitter.prototype.removeListener = function (event, listener) {
    var idx;

    if (typeof this.events[event] === 'object') {
        idx = indexOf(this.events[event], listener);

        if (idx > -1) {
            this.events[event].splice(idx, 1);
        }
    }
};

function traceEmit(event, args) {
    if (localStorage.getItem('eventTracing') === 'true') {
        console.trace('Event emitted: ' + event, args);
    }
}

/**
 * Emits an event with optional arguments.
 * @param {string} event Event name
 */
EventEmitter.prototype.emit = async function (event) {
    let args = [].slice.call(arguments, 1);
    traceEmit(event, args);

    let i, listeners, length;

    if (typeof this.events[event] === 'object') {
        listeners = this.events[event].slice();
        length = listeners.length;

        for (i = 0; i < length; i++) {
            try {
                await listeners[i].apply(this, args);
            }
            catch (err) {
                reportListenerError(event, err);
            }
        }
    }

    if (this.autoFireAfterEmit.has(event)) {
        this.autoFireLastArgs.set(event, args);
    }
};

EventEmitter.prototype.emitAndWait = function (event) {
    let args = [].slice.call(arguments, 1);
    traceEmit(event, args);

    let i, listeners, length;

    if (typeof this.events[event] === 'object') {
        listeners = this.events[event].slice();
        length = listeners.length;

        for (i = 0; i < length; i++) {
            try {
                listeners[i].apply(this, args);
            }
            catch (err) {
                reportListenerError(event, err);
            }
        }
    }

    if (this.autoFireAfterEmit.has(event)) {
        this.autoFireLastArgs.set(event, args);
    }
};

EventEmitter.prototype.once = function (event, listener) {
    this.on(event, function g() {
        this.removeListener(event, g);
        listener.apply(this, arguments);
    });
};

export { EventEmitter }
