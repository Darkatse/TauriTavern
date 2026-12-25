// @ts-check

import { decodeBase64ToBytes, encodeBytesToBase64, normalizeBinaryPayload } from '../binary-utils.js';
import { streamResponse } from '../http-utils.js';
import { createConcurrencyLimiter } from '../kernel/concurrency-limiter.js';
import { commitBytes } from '../services/files/byte-commit.js';
import { createByteStreamService } from '../services/files/byte-stream-service.js';
import { encodeIpcByteBody, encodeIpcHeaderArgs } from '../services/files/ipc-byte-body.js';

// The smallest frame budget of any platform.
const SINGLE_CALL_BYTES = 256 * 1024;
// Bounds the content held in flight.
const MAX_CONCURRENT_WRITES = 8;

/** @param {unknown} value @param {string} label */
function requireNonEmptyString(value, label) {
    const resolved = String(value || '').trim();
    if (!resolved) throw new Error(`${label} is required`);
    return resolved;
}

/** @param {any} options */
function tableOptions(options) {
    return {
        namespace: requireNonEmptyString(options?.namespace, 'namespace'),
        table: typeof options?.table === 'string' ? options.table.trim() || undefined : undefined,
    };
}

/** @param {any} options */
function entryOptions(options) {
    return { ...tableOptions(options), key: requireNonEmptyString(options?.key, 'key') };
}

/** @param {{ namespace: string; key: string; table?: string }} entry */
function entryLabel(entry) {
    return `${entry.namespace}:${entry.table ?? 'main'}/${entry.key}`;
}

/** @param {unknown} data @returns {Blob | Uint8Array} */
function captureContent(data) {
    if (data instanceof Blob) return data;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        // Always copy: the caller may edit its buffer while the write waits.
        return new Uint8Array(normalizeBinaryPayload(data));
    }
    if (typeof data === 'string') {
        const text = data.trim();
        const bytes = decodeBase64ToBytes(text);
        if (encodeBytesToBase64(bytes) !== text) {
            throw new Error('Invalid extension store base64 data');
        }
        return bytes;
    }
    throw new Error('Extension store data must be a Blob, byte buffer, or base64 string');
}

/** @param {Blob | Uint8Array} content */
function contentSize(content) {
    return content instanceof Blob ? content.size : content.byteLength;
}

/** @param {Blob | Uint8Array} content */
async function readContent(content) {
    return content instanceof Blob ? new Uint8Array(await content.arrayBuffer()) : content;
}

/** @param {Blob | Uint8Array} content @param {number} maxBytes */
async function* contentFrames(content, maxBytes) {
    for (let offset = 0; offset < contentSize(content); offset += maxBytes) {
        yield await readContent(content.slice(offset, offset + maxBytes));
    }
}

/** @param {ReadableStream<Uint8Array>} stream */
async function readJson(stream) {
    const reader = stream.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            text += value;
        }
    } finally {
        reader.releaseLock();
    }
    return JSON.parse(text);
}

/** @param {{ safeInvoke: Function; invokeTransport: Function }} deps */
function createExtensionStoreApi({ safeInvoke, invokeTransport }) {
    const { createByteStream } = createByteStreamService({ invoke: invokeTransport });
    const writes = createConcurrencyLimiter(MAX_CONCURRENT_WRITES);

    async function openEntry(entry, kind) {
        const opened = await invokeTransport('open_extension_store_entry', { ...entry, kind });
        if (opened === null) return null;
        return { stream: createByteStream(opened.readerId), mimeType: opened.mimeType };
    }

    async function writeAtOnce(entry, operation, content) {
        const { body, headers } = encodeIpcByteBody(await readContent(content));
        await invokeTransport('write_extension_store_entry', body, {
            headers: { ...headers, ...encodeIpcHeaderArgs({ ...entry, operation }) },
        });
    }

    function writeInFrames(entry, operation, content) {
        return commitBytes({
            begin: () => invokeTransport('begin_extension_store_commit', { ...entry, operation }),
            frames: maxBytes => contentFrames(content, maxBytes),
            append: (body, options) => invokeTransport(
                'append_extension_store_commit_chunk', body, options,
            ),
            finish: (sessionId, expectedSize) => invokeTransport('finish_extension_store_commit', {
                sessionId,
                expectedSize,
            }),
            abort: sessionId => invokeTransport('abort_extension_store_commit', { sessionId }),
        });
    }

    function write(entry, operation, content) {
        const send = contentSize(content) <= SINGLE_CALL_BYTES ? writeAtOnce : writeInFrames;
        return writes.run(() => send(entry, operation, content));
    }

    async function tryGetJson(options) {
        const entry = entryOptions(options);
        const opened = await openEntry(entry, 'json');
        if (opened === null) return { found: false };
        try {
            return { found: true, value: await readJson(opened.stream) };
        } catch (error) {
            throw new Error(`Failed to read extension store JSON ${entryLabel(entry)}: ${error.message}`, {
                cause: error,
            });
        }
    }

    async function getJson(options) {
        const result = await tryGetJson(options);
        if (!result.found) {
            throw new Error(`Extension store entry not found: ${entryLabel(entryOptions(options))}`);
        }
        return result.value;
    }

    function writeJson(options, operation) {
        const entry = entryOptions(options);
        const text = JSON.stringify(options?.value);
        if (typeof text !== 'string') throw new Error('Extension store value is not JSON serializable');
        return write(entry, operation, new TextEncoder().encode(text));
    }

    async function setJson(options) {
        return writeJson(options, 'setJson');
    }

    async function updateJson(options) {
        return writeJson(options, 'updateJson');
    }

    async function setBlob(options) {
        return write(entryOptions(options), 'setBlob', captureContent(options?.data));
    }

    async function openBlob(options) {
        const entry = entryOptions(options);
        const opened = await openEntry(entry, 'blob');
        if (opened === null) throw new Error(`Extension store entry not found: ${entryLabel(entry)}`);
        return opened;
    }

    async function getBlob(options) {
        const { stream, mimeType } = await openBlob(options);
        return streamResponse(stream, { headers: { 'Content-Type': mimeType } }).blob();
    }

    async function getBlobStream(options) {
        return (await openBlob(options)).stream;
    }

    async function renameKey(options) {
        return safeInvoke('rename_extension_store_key', {
            ...entryOptions(options),
            newKey: requireNonEmptyString(options?.newKey, 'newKey'),
        });
    }

    async function deleteJson(options) {
        return safeInvoke('delete_extension_store_entry', { ...entryOptions(options), kind: 'json' });
    }

    async function deleteBlob(options) {
        return safeInvoke('delete_extension_store_entry', { ...entryOptions(options), kind: 'blob' });
    }

    async function listKeys(options) {
        return safeInvoke('list_extension_store_keys', { ...tableOptions(options), kind: 'json' });
    }

    async function listBlobKeys(options) {
        return safeInvoke('list_extension_store_keys', { ...tableOptions(options), kind: 'blob' });
    }

    async function listTables(options) {
        return safeInvoke('list_extension_store_tables', {
            namespace: requireNonEmptyString(options?.namespace, 'namespace'),
        });
    }

    async function deleteTable(options) {
        return safeInvoke('delete_extension_store_table', {
            namespace: requireNonEmptyString(options?.namespace, 'namespace'),
            table: requireNonEmptyString(options?.table, 'table'),
        });
    }

    return {
        getJson,
        tryGetJson,
        setJson,
        updateJson,
        updateJSON: updateJson,
        renameKey,
        updateKey: renameKey,
        deleteJson,
        listKeys,
        listTables,
        deleteTable,
        getBlob,
        getBlobStream,
        setBlob,
        deleteBlob,
        listBlobKeys,
    };
}

/**
 * @param {TauriTavernHostApi} api
 * @param {import('../context/types.js').TauriMainContext} context
 */
export function installExtensionStoreApi(api, context) {
    api.extension = { store: createExtensionStoreApi(context) };
}
