const textEncoder = new TextEncoder();
const COUNT_BUFFER_BYTES = 32 * 1024;
/** @type {Uint8Array | undefined} */
let countBuffer;

// Restrict the input slice too. A slice ending between a surrogate pair would
// otherwise encode a replacement character and report the wrong byte count.
function encodeFragment(text, offset, destination) {
    let end = Math.min(offset + destination.length, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xD800 && last <= 0xDBFF) end -= 1;
    return textEncoder.encodeInto(text.slice(offset, end), destination);
}

/** Measure large prompts without allocating a UTF-8 copy of the whole string. */
export function utf8ByteLength(text) {
    if (typeof text !== 'string') return textEncoder.encode(text).length;
    if (!text.length) return 0;
    // This synchronous counter never exposes its bytes. Reuse one scratch area
    // across short messages too, separate from frames owned by pending writes.
    const buffer = countBuffer ??= new Uint8Array(COUNT_BUFFER_BYTES);
    if (text.length <= COUNT_BUFFER_BYTES / 3) return textEncoder.encodeInto(text, buffer).written;
    let bytes = 0;
    for (let offset = 0; offset < text.length;) {
        const { read, written } = encodeFragment(text, offset, buffer);
        bytes += written;
        offset += read;
    }
    return bytes;
}

/**
 * Takes ownership of the snapshot array. Drop each string as it is encoded
 * so outstanding IPC writes don't keep the already sent part of a chat alive.
 */
export function* consumeTextFragments(fragments, maxChunkBytes, separator = '') {
    if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 4) {
        throw new Error('maxChunkBytes must fit at least one UTF-8 character (4 bytes)');
    }

    // Size small commits by their UTF-8 upper bound: three bytes per UTF-16 code unit.
    const upperBound = fragments.reduce((size, text) => size + (text.length + separator.length) * 3, 0);
    const capacity = Math.min(maxChunkBytes, Math.max(4, upperBound));
    let frame = new Uint8Array(capacity);
    let used = 0;
    for (let index = 0; index < fragments.length; index++) {
        const fragment = fragments[index];
        fragments[index] = '';
        for (const text of index === 0 ? [fragment] : [separator, fragment]) {
            let offset = 0;
            while (offset < text.length) {
                if (frame.length - used < 4) {
                    yield frame.subarray(0, used);
                    frame = new Uint8Array(capacity);
                    used = 0;
                }
                const { read, written } = encodeFragment(text, offset, frame.subarray(used));
                offset += read;
                used += written;
            }
        }
    }
    if (used > 0) yield frame.subarray(0, used);
}
