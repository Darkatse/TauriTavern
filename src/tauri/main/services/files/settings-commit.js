// @ts-check

import { commitBytes } from './byte-commit.js';
import { consumeTextFragments } from '../../kernel/utf8.js';

/**
 * Each pair of JSON fragments brackets one unchanged JSON string owned by Rust.
 * The public settings route supplies a single complete document and no references.
 * @param {import('../../context/types.js').TauriInvokeFn} invoke
 * @param {unknown} expectedRevision
 * @param {string[]} fragments
 * @param {{ key: string, byteLength: number }[]} [references]
 */
export function commitSettings(invoke, expectedRevision, fragments, references = []) {
    if (fragments.length !== references.length + 1) throw new Error('Invalid settings fragments');
    return commitBytes({
        begin: () => invoke('begin_settings_commit', { expectedRevision }),
        *frames(maxBytes) {
            for (const [index, text] of fragments.entries()) {
                yield* consumeTextFragments([text], maxBytes);
                const source = references[index];
                if (source) yield source;
            }
        },
        append: (bytes, options) => invoke('append_settings_commit_chunk', bytes, options),
        appendReference: (source, sessionId, offset, maxFrameBytes) => invoke('append_settings_commit_script', {
            sessionId, offset, key: source.key, maxFrameBytes,
        }),
        finish: (sessionId, expectedSize) => invoke('finish_settings_commit', { sessionId, expectedSize }),
        abort: sessionId => invoke('abort_settings_commit', { sessionId }),
    });
}
