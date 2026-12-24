import { expect, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

test('entries match by their own case and word settings, in the chat and in recursed content', async () => {
    const { window, load, startHost } = await createFrontend();
    await startHost();
    const { eventSource, event_types } = await load('script.js');
    const { checkWorldInfo, setWorldInfoSettings } = await load('scripts/world-info.js');
    window.fetch = async () => window.Response.json({ token_counts: [1], fallback: false });
    setWorldInfoSettings({ world_info_recursive: true, world_info_match_whole_words: true, world_info_case_sensitive: false }, { world_names: [] });

    const entries = [
        { comment: 'part of a word', key: ['art'] },
        { comment: 'part of a word allowed', key: ['ART'], matchWholeWords: false },
        { comment: 'other case', key: ['castle'], caseSensitive: true },
        { comment: 'same case', key: ['Castle'], caseSensitive: true },
        { comment: 'phrase', key: ['old castle'], content: 'The Keeper waits.' },
        { comment: 'recursed', key: ['KEEPER'] },
        { comment: 'recursed other case', key: ['keeper'], caseSensitive: true },
        { comment: 'absent', key: ['dragon'] },
    ].map((entry, uid) => ({ uid, world: 'Lore', content: entry.comment, position: 0, order: 100, ignoreBudget: true, ...entry }));
    eventSource.once(event_types.WORLDINFO_ENTRIES_LOADED, ({ globalLore }) => { globalLore.push(...entries); });

    const { allActivatedEntries } = await checkWorldInfo(['Start the Old Castle tour'], 1000, true);
    expect([...allActivatedEntries].map(entry => entry.comment)).toEqual(['part of a word allowed', 'same case', 'phrase', 'recursed']);
});
