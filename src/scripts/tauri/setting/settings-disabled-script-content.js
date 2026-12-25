// @ts-check

import { gunzipSync, gzipSync } from '../../../lib.js';

const MIN_CONTENT_LENGTH = 16_384;
const MAX_DECODED_CHUNK = 16_384;
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** @typedef {{ bytes: Uint8Array; encoding: 'gzip' | 'utf8' | 'utf16'; utf16: boolean }} PackedContent */

/** Preserve even unpaired UTF-16 surrogates that can occur in JSON strings. @param {string} value */
function hasLoneSurrogate(value) {
    for (let index = 0; index < value.length; index++) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (next < 0xdc00 || next > 0xdfff) return true;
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

/** Install string-compatible, deferred storage for a large disabled script. @param {Record<string, any>} script */
function compressDisabledScript(script) {
    let enabled = script.enabled;
    /** @type {PackedContent | null} */
    let packed = packContent(script.content);
    /** @type {any} */
    let activeContent = null;
    let compressed = true;

    Object.defineProperty(script, 'content', {
        enumerable: true,
        configurable: true,
        get() {
            return compressed ? unpackContent(/** @type {PackedContent} */ (packed)) : activeContent;
        },
        set(value) {
            if (typeof value !== 'string') {
                activeContent = value;
                packed = null;
                compressed = false;
                Object.defineProperty(script, 'content', {
                    value,
                    enumerable: true,
                    configurable: true,
                    writable: true,
                });
                return;
            }
            if (enabled === false) {
                packed = packContent(value);
                compressed = true;
            } else {
                activeContent = value;
                packed = null;
                compressed = false;
            }
        },
    });

    Object.defineProperty(script, 'enabled', {
        enumerable: true,
        configurable: true,
        get() {
            return enabled;
        },
        set(value) {
            if (enabled === false && value !== false && compressed) {
                activeContent = unpackContent(/** @type {PackedContent} */ (packed));
                packed = null;
                compressed = false;
            } else if (enabled !== false && value === false && typeof activeContent === 'string') {
                if (activeContent.length >= MIN_CONTENT_LENGTH) {
                    packed = packContent(activeContent);
                    activeContent = null;
                    compressed = true;
                } else {
                    packed = null;
                }
            }
            enabled = value;
        },
    });
}

/**
 * Releases large inactive script strings after JSON parsing while preserving their JSON-visible values.
 * @param {string} serializedSettings
 */
export function parseSettingsSnapshot(serializedSettings) {
    return JSON.parse(serializedSettings, (_key, value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        if (value.type === 'script' && value.enabled === false
            && typeof value.content === 'string' && value.content.length >= MIN_CONTENT_LENGTH) {
            compressDisabledScript(value);
        }
        return value;
    });
}
