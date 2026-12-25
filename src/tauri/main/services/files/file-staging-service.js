// @ts-check

import { invoke as invokeHost } from '../../../../tauri-bridge.js';
import { blobFrames } from './blob-frames.js';
import { encodeIpcByteBody } from './ipc-byte-body.js';

/**
 * @typedef {import('../../context/types.js').TauriInvokeCommand} TauriInvokeCommand
 * @typedef {(command: TauriInvokeCommand, args?: any, options?: { headers?: HeadersInit }) => Promise<any>} InvokeFn
 */

/** @param {{ safeInvoke?: InvokeFn | undefined; invoke?: InvokeFn | undefined }} [deps] */
export function createFileStagingService({ safeInvoke, invoke = invokeHost } = {}) {
    const invokeCommand = safeInvoke ?? invoke;

    /** @param {string} filePath */
    async function discardFile(filePath) {
        try {
            await invokeCommand('stage_file_discard', { filePath });
        } catch (error) {
            console.warn('Failed to discard staged file:', error);
        }
    }

    /**
     * @param {Blob} blob
     * @param {{ kind?: string; preferredName?: string; preferredExtension?: string }} [options]
     * @returns {Promise<string>}
     */
    async function stageBlob(blob, { kind = 'generic', preferredName = '', preferredExtension = '' } = {}) {
        const extension = resolveExtension(preferredExtension, preferredName, blob instanceof File ? blob.name : '');
        let filePath = '';
        try {
            const begin = await invokeCommand('stage_file_begin', {
                dto: { kind, preferred_extension: extension, size: blob.size },
            });
            filePath = String(begin.file_path);
            const chunkSize = Number(begin.chunk_size);
            if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
                throw new Error('Host file staging returned an invalid chunk size');
            }
            let offset = 0;
            for await (const frame of blobFrames(blob, chunkSize)) {
                const { body, headers } = encodeIpcByteBody(frame);
                const nextOffset = await invoke('stage_file_chunk', body, {
                    headers: { ...headers, 'file-path': encodeURIComponent(filePath), offset: String(offset) },
                });
                offset += frame.length;
                if (Number(nextOffset) !== offset) {
                    throw new Error(`Host file staging returned unexpected offset ${nextOffset}`);
                }
            }
            await invokeCommand('stage_file_finish', { filePath, expectedSize: blob.size });
            return filePath;
        } catch (error) {
            if (filePath) await discardFile(filePath);
            throw error;
        }
    }

    return { stageBlob, discardFile };
}

/** @param {string[]} candidates */
function resolveExtension(...candidates) {
    for (const candidate of candidates) {
        const extension = candidate.trim().toLowerCase().replace(/^\./, '').split('.').pop();
        if (extension && /^[a-z0-9]{1,12}$/.test(extension)) return extension;
    }
    return 'bin';
}
