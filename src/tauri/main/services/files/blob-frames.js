// @ts-check

// One stream, because Android reopens a picked file for every slice.
/** @param {Blob} blob @param {number} maxFrameBytes */
export async function* blobFrames(blob, maxFrameBytes) {
    const reader = blob.stream().getReader();
    let chunk = new Uint8Array(0);
    try {
        for (let offset = 0; offset < blob.size; offset += maxFrameBytes) {
            const frame = new Uint8Array(Math.min(maxFrameBytes, blob.size - offset));
            let used = 0;
            while (used < frame.length) {
                if (chunk.length === 0) {
                    const { done, value } = await reader.read();
                    if (done) throw new Error('File ended before its reported size');
                    chunk = value;
                }
                const part = chunk.subarray(0, frame.length - used);
                frame.set(part, used);
                used += part.length;
                chunk = chunk.subarray(part.length);
            }
            yield frame;
        }
    } finally {
        await reader.cancel();
    }
}
