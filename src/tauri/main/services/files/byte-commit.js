import { encodeIpcByteBody } from './ipc-byte-body.js';
import { BYTE_HEADERS } from '../../kernel/byte-protocol.js';

/**
 * Own a bounded byte commit from begin through finish/abort.
 * Callers capture their immutable snapshot before entering this asynchronous boundary.
 * @template {{byteLength: number}} R
 * @param {{
 *   begin: () => Promise<any>,
 *   frames: (limit: number) => Iterable<Uint8Array | R> | AsyncIterable<Uint8Array | R>,
 *   append: (body: any, options: { headers: Record<string, string> }) => Promise<number>,
 *   appendReference?: (source: R, sessionId: string, offset: number, limit: number) => Promise<number>,
 *   finish: (sessionId: string, expectedSize: number) => Promise<any>,
 *   abort: (sessionId: string) => Promise<unknown>,
 * }} options
 */
export async function commitBytes({ begin, frames, append, appendReference, finish, abort }) {
    const session = await begin();
    const sessionId = String(session?.sessionId || '').trim();
    if (!sessionId) throw new Error('Host did not return a commit session id');

    let offset = 0;
    try {
        const maxFrameBytes = Number(session.maxFrameBytes);
        if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 4) {
            throw new Error('Host returned an invalid commit frame limit');
        }
        for await (const frame of frames(maxFrameBytes)) {
            let accepted;
            if (appendReference && !ArrayBuffer.isView(frame)) {
                accepted = Number(await appendReference(frame, sessionId, offset, maxFrameBytes));
            } else {
                const { body, headers: encodingHeaders } = encodeIpcByteBody(frame);
                const headers = { ...encodingHeaders, [BYTE_HEADERS.sessionId]: sessionId, [BYTE_HEADERS.offset]: String(offset) };
                accepted = Number(await append(body, { headers }));
            }
            if (accepted !== offset + frame.byteLength) {
                throw new Error(`Host commit returned unexpected offset ${accepted}`);
            }
            offset = accepted;
        }
    } catch (error) {
        try {
            await abort(sessionId);
        } catch (abortError) {
            throw new AggregateError([error, abortError], error.message);
        }
        throw error;
    }

    // Finish consumes the host session on success and failure alike.
    return await finish(sessionId, offset);
}
