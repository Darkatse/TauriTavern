// @ts-check

import { gunzipSync, gzipSync } from '../../../lib.js';
import { invoke } from '../../../tauri-bridge.js';
import { hostPlatform } from '../../util/host-identity.js';
import { bindScriptSource } from './settings-persistence.js';

const MIN_CONTENT_LENGTH = 16_384;
const MAX_DECODED_CHUNK = 16_384;
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const SCRIPT_RESOURCE = 'tauri://localhost/_tt/settings/script';
const SCRIPT_HEADER = 'X-TauriTavern-Script';

/** @typedef {{ path: number[], key: string, byteLength: number }} DeferredScript */

/** An extension can read content synchronously from the first settings event. @param {string} key */
function readScript(key) {
    const request = new XMLHttpRequest();
    request.open('GET', SCRIPT_RESOURCE, false);
    request.setRequestHeader(SCRIPT_HEADER, key);
    request.send();
    if (request.status !== 200 || request.getResponseHeader(SCRIPT_HEADER) !== key) {
        throw new Error('Unable to read saved script content');
    }
    const value = JSON.parse(request.responseText);
    if (typeof value !== 'string') throw new Error('Invalid saved script content');
    return value;
}

/** @param {() => Promise<any>} loadFullSnapshot */
export async function loadStartupSettingsSnapshot(loadFullSnapshot) {
    if (hostPlatform() !== 'ios' || location.protocol !== 'tauri:' || location.host !== 'localhost') {
        return loadFullSnapshot();
    }
    // Probe the exact transport before asking Rust for a projected snapshot.
    // The dev bridge and Web Host never depend on synchronous custom protocols.
    try {
        if (readScript('probe') !== 'tt-script-v1') throw new Error('Unexpected resource response');
    } catch {
        console.warn('Synchronous script resources unavailable, reading complete settings');
        return loadFullSnapshot();
    }
    const bytes = await invoke('get_startup_settings');
    const data = JSON.parse(utf8Decoder.decode(bytes));
    if (!Array.isArray(data.deferredScripts)) throw new Error('Missing startup script references');
    return data;
}

/** @typedef {{ bytes: Uint8Array; encoding: 'gzip' | 'utf8' | 'utf16'; utf16: boolean }} PackedContent */

/** Preserve even unpaired UTF-16 surrogates that can occur in JSON strings. @param {string} value */
function hasLoneSurrogate(value) {
    for (let index = 0; index < value.length; index++) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
            index++;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            return true;
        }
    }
    return false;
}

/** @param {string} value @returns {PackedContent} */
function packContent(value) {
    const utf16 = hasLoneSurrogate(value);
    let bytes;
    if (utf16) {
        bytes = new Uint8Array(value.length * 2);
        for (let index = 0; index < value.length; index++) {
            const unit = value.charCodeAt(index);
            bytes[index * 2] = unit & 0xff;
            bytes[index * 2 + 1] = unit >>> 8;
        }
    } else {
        bytes = new TextEncoder().encode(value);
    }
    const compressed = gzipSync(bytes, { level: 1, mtime: 0 });
    return compressed.length < bytes.length
        ? { bytes: compressed, encoding: 'gzip', utf16 }
        : { bytes, encoding: utf16 ? 'utf16' : 'utf8', utf16 };
}

/** @param {PackedContent} packed */
function unpackContent(packed) {
    const bytes = packed.encoding === 'gzip' ? gunzipSync(packed.bytes) : packed.bytes;
    if (!packed.utf16) return utf8Decoder.decode(bytes);
    if (bytes.length % 2 !== 0) throw new Error('Compressed script content has an invalid UTF-16 length');

    const parts = [];
    for (let offset = 0; offset < bytes.length; offset += MAX_DECODED_CHUNK * 2) {
        const end = Math.min(bytes.length, offset + MAX_DECODED_CHUNK * 2);
        const units = new Array((end - offset) / 2);
        for (let index = offset; index < end; index += 2) {
            units[(index - offset) / 2] = bytes[index] | bytes[index + 1] << 8;
        }
        parts.push(String.fromCharCode(...units));
    }
    return parts.join('');
}

/**
 * Keep the original Rust source for saving even after the first public read.
 * A local edit replaces that source without reading it first.
 * @param {Record<string, any>} script
 * @param {DeferredScript} [reference]
 */
function installScriptContent(script, reference) {
    let key = reference?.key;
    let enabled = script.enabled;
    let packed = key ? null : packContent(script.content);
    /** @type {any} */
    let activeContent = null;

    function releaseSource() {
        if (!reference) return;
        // Failed cleanup only retains the original bytes until the next page load.
        try {
            const request = new XMLHttpRequest();
            request.open('DELETE', SCRIPT_RESOURCE, true);
            request.setRequestHeader(SCRIPT_HEADER, reference.key);
            request.send();
        } catch {
            console.warn('Saved script resource retained until reload');
        }
    }

    function readContent() {
        if (!key) return packed ? unpackContent(packed) : activeContent;
        const value = readScript(key);
        if (enabled === false) packed = packContent(value);
        else activeContent = value;
        key = undefined;
        return value;
    }

    Object.defineProperty(script, 'content', {
        enumerable: true,
        configurable: true,
        get: readContent,
        set(value) {
            packed = enabled === false && typeof value === 'string' && value.length >= MIN_CONTENT_LENGTH
                ? packContent(value) : null;
            activeContent = packed ? null : value;
            key = undefined;
            detach?.();
        },
    });

    const detach = reference && bindScriptSource(script, reference, releaseSource);

    Object.defineProperty(script, 'enabled', {
        enumerable: true,
        configurable: true,
        get() {
            return enabled;
        },
        set(value) {
            if (enabled === false && value !== false && (key || packed)) {
                activeContent = key ? readScript(key) : readContent();
                packed = null;
                key = undefined;
            } else if (enabled !== false && value === false && typeof activeContent === 'string') {
                if (activeContent.length >= MIN_CONTENT_LENGTH) {
                    packed = packContent(activeContent);
                    activeContent = null;
                }
            }
            enabled = value;
        },
    });
}

/**
 * Releases large inactive script strings after JSON parsing while preserving their JSON-visible values.
 * @param {string} serializedSettings
 * @param {DeferredScript[]} [deferredScripts]
 */
export function parseSettingsSnapshot(serializedSettings, deferredScripts = []) {
    const settings = JSON.parse(serializedSettings, (_key, value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        if (value.type === 'script' && value.enabled === false
            && typeof value.content === 'string' && value.content.length >= MIN_CONTENT_LENGTH) {
            installScriptContent(value);
        }
        return value;
    });
    const bindings = new Map();
    const keys = new Set();
    for (const reference of deferredScripts) {
        const { path, key, byteLength } = reference;
        let item = settings.extension_settings?.tavern_helper?.script;
        for (const index of path) {
            if (!Array.isArray(item?.scripts) || !Number.isSafeInteger(index) || index < 0) {
                throw new Error('Invalid startup script path');
            }
            item = item.scripts[index];
        }
        if (item?.type !== 'script' || typeof item.enabled !== 'boolean' || item.content !== null
            || !/^[a-f0-9]{32}$/.test(key) || bindings.has(item) || keys.has(key)
            || !Number.isSafeInteger(byteLength) || byteLength < 2) {
            throw new Error('Inconsistent startup script reference');
        }
        keys.add(key);
        bindings.set(item, reference);
    }
    for (const [item, reference] of bindings) installScriptContent(item, reference);
    return settings;
}
