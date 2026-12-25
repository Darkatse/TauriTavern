import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyV8RegexBatch,
    REGEX_EXECUTION_TIMEOUT_MS,
    V8RegexTimeoutError,
    releaseIdleRegexWorker,
} from '../src/scripts/tauri/regex/v8-regex-worker-client.js';
import { applyV8RegexTasks } from '../src/scripts/tauri/regex/v8-regex-worker.js';

test('V8 worker preserves portable replacement semantics and announces only scripts that run', () => {
    const starts = [];
    const script = {
        scriptKey: 'test-key',
        pattern: '(?<value>\\w+)-(?<suffix>x)',
        flags: 'g',
        replacement: '$<value>:$2:$0:$$',
        trimStrings: ['a'],
    };

    const result = applyV8RegexTasks([
        { text: '<tag>foo-x</tag> <tag>bar-x</tag>', scripts: [script] },
        { text: 'no tag here', scripts: [script] },
    ], (task, rule) => starts.push([task, rule]));

    assert.deepEqual(result, [
        { text: '<tag>foo:x:foo-x:$$</tag> <tag>br:x:br-x:$$</tag>' },
        null,
    ]);
    assert.deepEqual(starts, [[0, 0]]);
});

test('worker omits unchanged message bodies, including replacements that cancel out', () => {
    const text = 'unchanged'.repeat(8192);
    const replace = (pattern, replacement) => ({ pattern, replacement, flags: '', trimStrings: [] });
    const result = applyV8RegexTasks([
        { text, scripts: [replace('missing', 'new')] },
        { text, scripts: [replace('unchanged', 'new'), replace('new', 'unchanged')] },
        { text: 'erase', scripts: [replace('erase', '')] },
    ], () => {});
    assert.deepEqual(result, [null, null, { text: '' }]);
});

test('V8 batches share one worker, honor allowSlow, and terminate timed out scripts', async t => {
    const previousWorker = globalThis.Worker;
    const workers = [];

    class FakeWorker {
        constructor() {
            this.onmessage = null;
            this.onerror = null;
            this.terminated = false;
            workers.push(this);
        }

        postMessage() {}

        terminate() {
            this.terminated = true;
        }
    }

    globalThis.Worker = FakeWorker;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => {
        t.mock.timers.reset();
        if (previousWorker === undefined) {
            delete globalThis.Worker;
        } else {
            globalThis.Worker = previousWorker;
        }
    });

    const first = applyV8RegexBatch([]);
    await Promise.resolve();
    workers[0].onmessage({ data: { type: 'result', tasks: [] } });
    await first;

    const allowedScript = { scriptKey: 'allowed-key', allowSlow: true };
    const tasks = [
        { text: 'one', scripts: [allowedScript] },
        { text: 'two', scripts: [allowedScript, { scriptKey: 'slow-key', scriptName: 'Slow script' }] },
    ];
    const allowed = applyV8RegexBatch(tasks);
    await Promise.resolve();
    assert.equal(workers.length, 1);
    workers[0].onmessage({
        data: { type: 'script-start', taskIndex: 1, scriptIndex: 0 },
    });
    t.mock.timers.tick(REGEX_EXECUTION_TIMEOUT_MS);
    assert.equal(workers[0].terminated, false);
    workers[0].onmessage({ data: { type: 'result', tasks: [null, null] } });
    await allowed;

    const timed = applyV8RegexBatch(tasks);
    const rejected = assert.rejects(timed, error => {
        assert.ok(error instanceof V8RegexTimeoutError);
        assert.equal(error.scriptKey, 'slow-key');
        assert.equal(error.scriptName, 'Slow script');
        return true;
    });
    await Promise.resolve();
    assert.equal(workers.length, 1);
    workers[0].onmessage({
        data: {
            type: 'script-start',
            taskIndex: 1,
            scriptIndex: 1,
        },
    });
    t.mock.timers.tick(REGEX_EXECUTION_TIMEOUT_MS);
    await rejected;
    assert.equal(workers[0].terminated, true);

    const inFlight = applyV8RegexBatch([]);
    await Promise.resolve();
    releaseIdleRegexWorker();
    const queued = applyV8RegexBatch([]);
    workers[1].onmessage({ data: { type: 'result', tasks: [] } });
    await inFlight;
    await Promise.resolve();
    assert.equal(workers[1].terminated, false);
    releaseIdleRegexWorker();
    workers[1].onmessage({ data: { type: 'result', tasks: [{ text: 'done' }] } });
    assert.equal((await queued).tasks[0].text, 'done');
    await Promise.resolve();
    assert.equal(workers[1].terminated, true);

    const resumed = applyV8RegexBatch([]);
    await Promise.resolve();
    workers[2].onmessage({ data: { type: 'result', tasks: [] } });
    await resumed;
    releaseIdleRegexWorker();
});
