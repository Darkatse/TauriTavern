import { expect, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const { EventEmitter } = await importFrontend('lib/eventemitter.js');

test('repeated listener errors keep first diagnostics bounded and do not stop healthy listeners', async () => {
    const emitter = new EventEmitter();
    const asyncFailure = new TypeError('synthetic async listener failure');
    const syncFailure = new RangeError('synthetic sync listener failure');
    let asyncDeliveries = 0;
    let syncDeliveries = 0;
    const fullErrors = [];
    const traces = [];
    const summaries = [];
    const originals = {
        error: console.error,
        trace: console.trace,
        warn: console.warn,
    };

    console.error = (...args) => fullErrors.push(args);
    console.trace = (...args) => traces.push(args);
    console.warn = (...args) => summaries.push(args);

    try {
        emitter.on('synthetic-async-repeat', () => { throw asyncFailure; });
        emitter.on('synthetic-async-repeat', async () => { asyncDeliveries++; });
        for (let index = 0; index < 205; index++) {
            await emitter.emit('synthetic-async-repeat', index);
        }

        emitter.on('synthetic-sync-repeat', () => { throw syncFailure; });
        emitter.on('synthetic-sync-repeat', () => { syncDeliveries++; });
        for (let index = 0; index < 3; index++) {
            emitter.emitAndWait('synthetic-sync-repeat', index);
        }

        for (let index = 0; index < 163; index++) {
            const event = `synthetic-unique-${index}`;
            const uniqueEmitter = new EventEmitter();
            uniqueEmitter.on(event, () => { throw new SyntaxError('synthetic unique listener failure'); });
            uniqueEmitter.emitAndWait(event);
        }
    } finally {
        console.error = originals.error;
        console.trace = originals.trace;
        console.warn = originals.warn;
    }

    expect(asyncDeliveries).toBe(205);
    expect(syncDeliveries).toBe(3);
    expect(fullErrors).toHaveLength(65);
    expect(fullErrors[0][0]).toBe(asyncFailure);
    expect(fullErrors[1][0]).toBe(syncFailure);
    expect(traces).toHaveLength(65);
    expect(summaries).toHaveLength(3);
    expect(summaries.map(args => args[1].total)).toEqual([101, 201, 101]);
    expect(summaries[2][1].signature).toBe('overflow');
});
