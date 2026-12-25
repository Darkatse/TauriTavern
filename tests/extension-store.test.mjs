import { installHostIdentity } from './helpers/host-identity.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { installExtensionStoreApi } from '../src/tauri/main/api/extension-store.js';

test.beforeEach(t => t.after(installHostIdentity()));

const target = { namespace: 'example', key: 'entry' };

function installStore(invoke) {
    const api = {};
    installExtensionStoreApi(api, { safeInvoke: invoke, invokeTransport: invoke });
    return api.extension.store;
}

test('writes send the values of the call, whole or in frames', async () => {
    const received = [];
    const store = installStore(async (command, args, options) => {
        switch (command) {
            case 'write_extension_store_entry':
                received.push(Buffer.from(args));
                return;
            case 'begin_extension_store_commit':
                return { sessionId: 'write', maxFrameBytes: 100_000 };
            case 'append_extension_store_commit_chunk':
                received.push(Buffer.from(args));
                return Number(options.headers.offset) + args.length;
            case 'finish_extension_store_commit':
                return;
            default:
                throw new Error(`Unexpected command: ${command}`);
        }
    });
    async function sentBy(write) {
        await write;
        return Buffer.concat(received.splice(0));
    }

    for (const length of [0, 4, 300_000]) {
        const value = { text: 'a'.repeat(length) };
        const savingJson = store.setJson({ ...target, value });
        value.text = 'later edit';
        assert.equal(JSON.parse((await sentBy(savingJson)).toString()).text, 'a'.repeat(length));

        const backing = Buffer.alloc(length + 2, 5);
        const savingBytes = store.setBlob({ ...target, data: backing.subarray(1, length + 1) });
        backing.fill(7);
        assert.deepEqual(await sentBy(savingBytes), Buffer.alloc(length, 5));

        const bytes = Buffer.from(Uint8Array.from({ length }, (_, index) => index % 251));
        const savingBlob = store.setBlob({ ...target, data: new Blob([bytes]) });
        assert.deepEqual(await sentBy(savingBlob), bytes);
    }

    const savingBase64 = store.setBlob({ ...target, data: 'AP+AAQ==' });
    assert.deepEqual(await sentBy(savingBase64), Buffer.from([0, 255, 128, 1]));
    await assert.rejects(store.setBlob({ ...target, data: 'YR==' }));
});

test('a burst of writes waits its turn instead of sending everything at once', async () => {
    const gate = Promise.withResolvers();
    let sent = 0;
    const store = installStore(async () => {
        sent += 1;
        await gate.promise;
    });

    const burst = Array.from({ length: 100 }, (_, index) => store.setJson({ ...target, key: `${index}`, value: index }));
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(sent > 1 && sent < burst.length);
    gate.resolve();
    await Promise.all(burst);
    assert.equal(sent, burst.length);
});

test('JSON lookup distinguishes missing from null and rejects malformed UTF-8', async () => {
    let chunks;
    const store = installStore(async (command, args) => {
        switch (command) {
            case 'open_extension_store_entry':
                if (args.key === 'missing') return null;
                chunks = args.key === 'null'
                    ? [Buffer.from('nu'), Buffer.from('ll'), new Uint8Array()]
                    : [Uint8Array.of(34, 255, 34), new Uint8Array()];
                return { readerId: 1, mimeType: 'application/json' };
            case 'read_bytes':
                return chunks.shift();
            case 'plugin:resources|close':
                return;
            default:
                throw new Error(`Unexpected command: ${command}`);
        }
    });

    assert.deepEqual(await store.tryGetJson({ ...target, key: 'missing' }), { found: false });
    assert.deepEqual(await store.tryGetJson({ ...target, key: 'null' }), { found: true, value: null });
    await assert.rejects(store.getJson({ ...target, key: 'invalid-utf8' }));
});
