import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const SCRIPT = new URL('../src-tauri/crates/tauritavern/src/platform/ipc-protocol.js', import.meta.url);

test('a page script that replaces window.fetch does not reach host IPC', async () => {
    const source = (await readFile(SCRIPT, 'utf8'))
        .replace('__INVOKE_KEY__', '"key"')
        .replace('__HOST_PLATFORM__', '"ios"');
    const { promise: delivered, resolve } = Promise.withResolvers();
    const window = vm.createContext({
        Headers,
        fetch: async () => Response.json({ revision: 1 }, { headers: { 'Tauri-Response': 'ok' } }),
        __TAURI_INTERNALS__: {
            convertFileSrc: command => `ipc://localhost/${command}`,
            runCallback: (id, data) => resolve({ id, data }),
        },
    });
    window.window = window;
    vm.runInContext(source, window);

    window.fetch = () => assert.fail('IPC went through the page');
    window.__TAURI_INTERNALS__.postMessage({ cmd: 'begin_settings_commit', callback: 7, error: 8, payload: {} });

    assert.deepEqual(await delivered, { id: 7, data: { revision: 1 } });
});
