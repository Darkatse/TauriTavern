import test from 'node:test';
import assert from 'node:assert/strict';

async function install(t) {
    const calls = [];
    const events = new EventTarget();
    const originals = [];
    for (const [key, value] of Object.entries({
        addEventListener: events.addEventListener.bind(events),
        window: { __TAURI__: { core: { invoke: (command, { entries }) => calls.push({ command, entries }) } } },
        document: { querySelectorAll: () => [] },
    })) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        originals.push(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
        Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    t.after(() => originals.forEach(restore => restore()));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const logs = await import(`../src/tauri/main/services/dev-logging/frontend-log-capture.js?test=${encodeURIComponent(t.name)}`);
    logs.installFrontendLogCapture();
    logs.setFrontendLogBackendForwardingEnabled(true);
    const send = (type, fields) => events.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
    return { logs, send, calls };
}

function failure(folder, line = 4, message = 'example') {
    const error = new TypeError(message);
    error.stack = `callback@https://example.test/scripts/extensions/third-party/${folder}/index.js:${line}:1`;
    return error;
}

test('third-party bursts retain first errors and flush trailing counts through the ordinary log bridge', async t => {
    const { logs, send, calls } = await install(t);
    const received = [];
    logs.subscribeFrontendLogs(entry => received.push(entry));
    for (let i = 0; i < 650; i++) {
        const error = failure('alpha');
        error.stack += `\ncaller@main.js:${i}`;
        assert.ok(send('error', { message: error.toString(), error }));
    }
    for (let i = 0; i < 3; i++) send('unhandledrejection', { reason: failure('beta') });
    for (const error of [failure('alpha', 5), failure('alpha', 4, 'different'), failure('beta')]) {
        send('error', { message: error.toString(), error });
    }
    assert.equal(received.length, 5);
    assert.equal(received[0].message, `TypeError: example\n${failure('alpha').stack}\ncaller@main.js:0`);
    assert.equal(received[0].target, '3p:alpha');
    assert.equal(received[1].target, '3p:beta');
    t.mock.timers.tick(250);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, 'devlog_append_frontend_logs');
    assert.equal(calls[0].entries.length, 5);
    t.mock.timers.tick(10_000);
    t.mock.timers.tick(250);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].entries.length, 2);
    assert.match(calls[1].entries[0].message, /count=649\b/);
    assert.match(calls[1].entries[1].message, /count=2\b/);
    assert.deepEqual(received, logs.getFrontendLogEntries());
    const error = failure('alpha');
    send('error', { message: error.toString(), error });
    assert.equal(received.at(-1).level, 'error');
});

test('console capture preserves native calls and distinct host errors, and unloading cannot notify subscribers', async t => {
    const { logs, send } = await install(t);
    const original = globalThis.console;
    const nativeCalls = [];
    globalThis.console = { error: (...args) => nativeCalls.push(args) };
    t.after(() => { globalThis.console = original; });
    logs.setFrontendConsoleCaptureEnabled(true);
    for (let i = 0; i < 3; i++) {
        const error = failure('alpha');
        error.stack += `\ncaller@main.js:${i}`;
        console.error('extension failed', error);
        console.error('host failed');
    }
    console.error(failure('alpha', 4, 'another message'));
    assert.equal(nativeCalls.length, 7);
    assert.deepEqual(logs.getFrontendLogEntries().map(entry => entry.target), ['3p:alpha', 'main', 'main', 'main', '3p:alpha']);
    logs.setFrontendConsoleCaptureEnabled(false);
    send('pagehide', { persisted: false });
    send('error', { message: 'late error' });
    t.mock.timers.tick(20_000);
    assert.equal(logs.getFrontendLogEntries().length, 5);
});

test('iframe capture follows a replaced document once and skips opaque frames', async t => {
    const { logs } = await install(t);
    const win = { document: {} };
    const iframe = { contentWindow: win, id: 'frame', hasAttribute: () => false, get contentDocument() { return win.document; } };
    for (let i = 0; i < 2; i++) {
        const events = new EventTarget();
        win.document = {};
        win.addEventListener = events.addEventListener.bind(events);
        logs.captureIframeLogs(iframe);
        logs.captureIframeLogs(iframe);
        events.dispatchEvent(Object.assign(new Event('error'), { message: `error ${i}` }));
    }
    logs.captureIframeLogs({ hasAttribute: () => true, sandbox: { contains: () => false }, get contentWindow() { throw new Error('opaque'); } });
    assert.deepEqual(logs.getFrontendLogEntries().map(entry => entry.message), ['error 0', 'error 1']);
});

test('frame errors share a bounded window across navigation without exporting frame metadata or URLs', async t => {
    const { logs, calls } = await install(t);
    logs.setFrontendConsoleCaptureEnabled(true);
    const win = {};
    const iframe = { contentWindow: win, hasAttribute: () => false, id: 'private', name: 'private', title: 'private',
        src: 'https://private.test', get contentDocument() { return win.document; } };
    let nativeCalls = 0;
    for (let i = 0; i < 2; i++) {
        const events = new EventTarget();
        win.document = {};
        win.console = { error: () => nativeCalls++ };
        win.addEventListener = events.addEventListener.bind(events);
        logs.captureIframeLogs(iframe);
        logs.captureIframeLogs(iframe);
        const error = { message: 'broken', stack: `at callback@blob:https://private.test/${i}` };
        for (let j = 0; j < 10; j++) {
            events.dispatchEvent(Object.assign(new Event('error'), { message: error.message, error }));
            events.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: error }));
            win.console.error('oops https://private.test/path?token=private');
        }
    }
    logs.setFrontendConsoleCaptureEnabled(false);
    assert.equal(nativeCalls, 20);
    assert.equal(logs.getFrontendLogEntries().length, 3);
    t.mock.timers.tick(10_000);
    const entries = logs.getFrontendLogEntries();
    assert.equal(entries.length, 6);
    assert.ok(entries.every(entry => entry.target === 'iframe#1'));
    assert.ok(entries.slice(3).every(entry => entry.message.includes('count=19)')));
    assert.doesNotMatch(JSON.stringify([entries, calls]), /private/);
});
