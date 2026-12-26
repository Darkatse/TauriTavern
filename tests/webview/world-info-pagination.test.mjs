import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend, createPaginationWaiter } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

function makeBook(worldInfo, count) {
    return {
        entries: Object.fromEntries(Array.from({ length: count }, (_, uid) => [uid, {
            ...structuredClone(worldInfo.newWorldInfoEntryTemplate),
            uid,
            comment: `Offline entry ${uid}`,
            key: [`unique-entry-${uid}`],
            content: `Generated offline content ${uid}`,
            order: uid,
        }])),
    };
}

async function setupLoreEditor(identity) {
    const frontend = await createFrontend({ identity });
    onTestFinished(frontend.close);
    await frontend.startHost();
    await frontend.load('script.js');
    const worldInfo = await frontend.load('scripts/world-info.js');
    worldInfo.initWorldInfo();
    const { FILTER_TYPES } = await frontend.load('scripts/filters.js');
    const { accountStorage } = await frontend.load('scripts/util/AccountStorage.js');
    const waitForPagination = createPaginationWaiter(frontend.window);
    return { ...frontend, worldInfo, accountStorage, waitForPagination, FILTER_TYPES };
}

test('iOS keeps large lorebooks accessible while bounding one rendered page', async () => {
    const { window, worldInfo, accountStorage, waitForPagination, FILTER_TYPES } = await setupLoreEditor(HOSTS.ios);
    accountStorage.setItem('WI_PerPage', '1000');

    const saved = [];
    window.fetch = async (url, init) => {
        if (url !== '/api/worldinfo/edit') throw new Error(`Unexpected request: ${url}`);
        saved.push(JSON.parse(init.body).data);
        return window.Response.json({});
    };
    worldInfo.worldInfoCache.set('Book', makeBook(worldInfo, 120));
    worldInfo.setWorldInfoSettings({}, { world_names: ['Book'] });
    await waitForPagination(() => worldInfo.showWorldEditor('Book'));

    const $ = window.jQuery;
    const pageSelect = window.document.querySelector('#world_info_pagination .paginationjs-size-changer select');
    const entries = window.document.querySelectorAll('#world_popup_entries_list > .world_entry');
    expect(accountStorage.getItem('WI_PerPage')).toBe('1000');
    expect(pageSelect.value).toBe('100');
    expect([...pageSelect.options].map(option => option.value)).toEqual(['10', '25', '50', '100']);
    expect(entries).toHaveLength(100);

    const comment = entries[0].querySelector('textarea[name="comment"]');
    const editedUid = Number(entries[0].getAttribute('uid'));
    comment.value = 'Edited offline title';
    comment.dispatchEvent(new window.Event('input', { bubbles: true }));
    await worldInfo.flushWorldInfoSaves();
    expect(saved.at(-1).entries[editedUid].comment).toBe('Edited offline title');

    const sort = window.document.getElementById('world_info_sort_order');
    sort.value = sort.querySelector('option[data-rule="custom"]').value;
    await waitForPagination(() => $(sort).trigger('change'));
    const renderedEntries = window.document.querySelectorAll('#world_popup_entries_list > .world_entry');
    expect(renderedEntries).toHaveLength(100);
    const sortable = window.jQuery('#world_popup_entries_list').sortable('instance');
    expect(sortable).toBeTruthy();
    expect(window.document.querySelectorAll('#world_popup_entries_list .drag-handle')).toHaveLength(100);
    const list = window.document.getElementById('world_popup_entries_list');
    const firstEntry = renderedEntries[0];
    const secondEntry = renderedEntries[1];
    list.insertBefore(secondEntry, firstEntry);
    await sortable.options.stop.call(list, { type: 'mouseup' }, { item: $(secondEntry) });
    await worldInfo.flushWorldInfoSaves();
    // The page keeps its own display slots: the two swapped entries trade places.
    expect(saved.at(-1).entries[1].displayIndex).toBe(0);
    expect(saved.at(-1).entries[0].displayIndex).toBe(1);

    // Dragging the last row of the page to the top must not push the page into the next one.
    const pageRows = [...list.querySelectorAll(':scope > .world_entry')];
    const lastRow = pageRows.at(-1);
    const lastUid = Number(lastRow.getAttribute('uid'));
    list.insertBefore(lastRow, pageRows[0]);
    await sortable.options.stop.call(list, { type: 'mouseup' }, { item: $(lastRow) });
    await worldInfo.flushWorldInfoSaves();
    const reordered = saved.at(-1).entries;
    expect(reordered[lastUid].displayIndex).toBe(0);
    const pageUids = pageRows.map(row => Number(row.getAttribute('uid')));
    expect(Math.max(...pageUids.map(uid => reordered[uid].displayIndex))).toBe(99);
    const allIndexes = Object.values(reordered).map(entry => entry.displayIndex);
    expect(new Set(allIndexes).size).toBe(allIndexes.length);
    const focusedComment = renderedEntries[0].querySelector('textarea[name="comment"]');
    focusedComment.focus();
    expect(focusedComment.tabIndex).toBe(0);
    expect(focusedComment.isConnected).toBe(true);

    let extensionHookCalls = 0;
    list.addEventListener('offline-extension-hook', () => extensionHookCalls++);
    renderedEntries[0].dispatchEvent(new window.CustomEvent('offline-extension-hook', { bubbles: true }));
    expect(extensionHookCalls).toBe(1);

    await waitForPagination(async () => {
        worldInfo.worldInfoFilter.setFilterData(FILTER_TYPES.WORLD_INFO_SEARCH, 'unique-entry-119', true);
        await worldInfo.showWorldEditor('Book');
    });
    const filteredEntries = window.document.querySelectorAll('#world_popup_entries_list > .world_entry');
    expect(filteredEntries.length).toBeGreaterThan(0);
    expect([...filteredEntries].some(entry => entry.getAttribute('uid') === '119')).toBe(true);

    await waitForPagination(async () => {
        worldInfo.worldInfoFilter.setFilterData(FILTER_TYPES.WORLD_INFO_SEARCH, '', true);
        await worldInfo.showWorldEditor('Book');
    });
    const unfilteredEntries = window.document.querySelectorAll('#world_popup_entries_list > .world_entry');
    await waitForPagination(() => window.jQuery('#world_info_pagination').pagination('go', 2));
    const secondPage = window.document.querySelectorAll('#world_popup_entries_list > .world_entry');
    expect(secondPage).toHaveLength(20);
    expect([...secondPage].some(entry => entry.getAttribute('uid') === '119')).toBe(true);
    expect(unfilteredEntries).toHaveLength(100);
    await waitForPagination(() => worldInfo.openWorldInfoEntry('Book', 119, { flash: false }));
    expect([...window.document.querySelectorAll('#world_popup_entries_list > .world_entry')]
        .some(entry => entry.getAttribute('uid') === '119')).toBe(true);
});

test('desktop retains the full configured lorebook page size', async () => {
    const { window, worldInfo, accountStorage, waitForPagination } = await setupLoreEditor(HOSTS.windows);
    accountStorage.setItem('WI_PerPage', '1000');
    worldInfo.worldInfoCache.set('Book', makeBook(worldInfo, 120));
    worldInfo.setWorldInfoSettings({}, { world_names: ['Book'] });
    await waitForPagination(() => worldInfo.showWorldEditor('Book'));

    const pageSelect = window.document.querySelector('#world_info_pagination .paginationjs-size-changer select');
    expect(pageSelect.value).toBe('1000');
    expect([...pageSelect.options].map(option => option.value)).toEqual(['10', '25', '50', '100', '500', '1000']);
    expect(window.document.querySelectorAll('#world_popup_entries_list > .world_entry')).toHaveLength(120);
});
