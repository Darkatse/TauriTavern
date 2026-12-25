import { DiffMatchPatch, DOMPurify, localforage } from '../lib.js';
import { chat, event_types, eventSource, getCurrentChatId, reloadCurrentChat } from '../script.js';
import { t } from './i18n.js';
import { oai_settings } from './openai.js';
import { Popup, POPUP_TYPE } from './popup.js';
import { power_user, registerDebugFunction } from './power-user.js';
import { isMobile } from './RossAscends-mods.js';
import { renderTemplateAsync } from './templates.js';
import { getFriendlyTokenizerName, getTokenCountAsync } from './tokenizers.js';
import { copyText, uuidv4 } from './utils.js';

// Keep the upstream storage namespace so legacy SillyTavern itemized prompts can be migrated in-place.
const promptStorage = localforage.createInstance({ name: 'SillyTavern_Prompts' });

// Storage contract (TauriTavern):
// - `tt_prompts_index:<chatId>` stores a lightweight sorted index of { mesId, recordId }.
// - `tt_prompts_record:<chatId>:<recordId>` stores the full prompt record, loaded on-demand (e.g. inspector click).
// Legacy SillyTavern stores a full array under `<chatId>`; we migrate once and delete it to avoid cold-start bloat.
const TT_PROMPTS_INDEX_PREFIX = 'tt_prompts_index:';
const TT_PROMPTS_RECORD_PREFIX = 'tt_prompts_record:';

/**
 * @typedef {{ mesId: number, recordId: string }} ItemizedPromptIndexEntry
 */

// Historical name kept for upstream compatibility: this holds index entries (not full records) for the active chat.
export let itemizedPrompts = /** @type {ItemizedPromptIndexEntry[]} */ ([]);

/** @type {string|null} */
let activeChatId = null;
/** @type {Map<number, string>} */
const recordIdByMesId = new Map();
/** @type {Promise<unknown>} */
// Serialize index writes to keep localforage updates ordered when multiple upserts happen rapidly.
let indexWriteChain = Promise.resolve();

/** @type {Map<string, { chatId: string, record: any }>} */
const pendingRecordWrites = new Map();

// Only outstanding text edits need a token. A newer generation can reuse the
// record ID and finish saving before a stale storage read returns.
/** @type {Map<string, symbol>} */
const pendingEditReads = new Map();

/** @type {Map<string, ItemizedPromptIndexEntry[]>} */
const pendingIndexWrites = new Map();

// The idle writer can finish before the corresponding chat save gets its turn.
// Keep that save cancellable without retaining its old index or prompt records.
/** @type {Set<{ sourceChatId: string, targetChatId: string }>} */
const stagedSaves = new Set();

// Retire only keys, never the large records. Publish the shortened index first,
// so an interrupted save cannot leave the previous index pointing to deleted data.
/** @type {Map<string, string[]>} */
const pendingRecordRemovals = new Map();
const REMOVAL_BATCH_SIZE = 8;

function hasPendingWrites() {
    return pendingRecordWrites.size || pendingIndexWrites.size || pendingRecordRemovals.size;
}

let flushScheduled = false;
/** @type {Promise<void> | null} */
let activeFlushPromise = null;

function scheduleFlush() {
    // An active writer schedules its own continuation when the budget runs out.
    if (flushScheduled || activeFlushPromise) {
        return;
    }

    flushScheduled = true;

    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(flushPendingWrites, { timeout: 1000 });
        return;
    }

    setTimeout(() => flushPendingWrites(null), 0);
}

/**
 * @param {IdleDeadline | null} deadline
 */
function flushPendingWrites(deadline) {
    flushScheduled = false;
    if (activeFlushPromise || !hasPendingWrites()) {
        return;
    }

    void runPendingWritesFlush(deadline)
        .catch(error => console.warn('Failed to flush Prompt Inspector data:', error));
}

/**
 * @param {IdleDeadline | null} deadline
 * @param {{ drainAll?: boolean, clone?: () => Promise<void> }} [options]
 */
function runPendingWritesFlush(deadline, { drainAll = false, clone } = {}) {
    const writing = flushPendingWritesImpl(deadline, { drainAll });
    // A deletion must wait for a branch that has already started writing records.
    activeFlushPromise = (clone ? writing.then(clone) : writing).finally(() => {
        activeFlushPromise = null;
        if (hasPendingWrites()) {
            scheduleFlush();
        }
    });

    return activeFlushPromise;
}

async function waitForActiveFlush() {
    while (activeFlushPromise) {
        await activeFlushPromise;
    }
}

async function flushPendingWritesDurable(clone) {
    // Check and claim the writer in the same turn when several saves are waiting.
    while (activeFlushPromise) {
        await activeFlushPromise;
    }
    await runPendingWritesFlush(null, { drainAll: true, clone });
}

/**
 * @param {IdleDeadline | null} deadline
 * @param {{ drainAll?: boolean }} [options]
 */
async function flushPendingWritesImpl(deadline, { drainAll = false } = {}) {
    const start = performance.now();
    const budgetMs = 8;

    while (hasPendingWrites()) {
        if (pendingRecordWrites.size || pendingIndexWrites.size) {
            await flushNextWrite();
        } else {
            const [chatId, keys] = pendingRecordRemovals.entries().next().value;
            const batch = keys.splice(-REMOVAL_BATCH_SIZE);
            if (!keys.length) pendingRecordRemovals.delete(chatId);
            await removePromptBatch(batch);
        }

        if (!drainAll && deadline && typeof deadline.timeRemaining === 'function' && deadline.timeRemaining() < 1) {
            break;
        }

        if (!drainAll && performance.now() - start > budgetMs) {
            break;
        }
    }
}

async function flushNextWrite() {
    const recordsFirst = pendingRecordWrites.size > 0;
    const pending = recordsFirst ? pendingRecordWrites : pendingIndexWrites;
    const [key, entry] = pending.entries().next().value;
    // A replacement or deletion supersedes the in-flight entry, even on error.
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            if (recordsFirst) await promptStorage.setItem(key, entry.record);
            else await enqueueIndexWrite(key, entry);
            if (pending.get(key) === entry) pending.delete(key);
            return;
        } catch (error) {
            if (pending.get(key) !== entry) return;
            if (attempt === 0) {
                console.warn('Retrying Prompt Inspector write:', error);
                continue;
            }
            // Keep the last committed index intact. Release only this chat's
            // derived data until it is loaded again, even if a save is queued.
            const chatId = recordsFirst ? entry.chatId : key;
            cancelPendingWritesForChat(chatId);
            if (activeChatId === chatId) clearActiveIndex();
            throw error;
        }
    }
}

async function removePromptBatch(keys) {
    // Wait for every transaction before allowing a later save or branch to run.
    const results = await Promise.allSettled(keys.map(key => promptStorage.removeItem(key)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
}

function copyIndex(entries) {
    return entries.map(({ mesId, recordId }) => ({ mesId, recordId }));
}

export function captureItemizedPromptsSaveSnapshot(chatId) {
    return chatId && chatId === activeChatId ? copyIndex(itemizedPrompts) : null;
}

function requestIndexWrite(chatId, entries) {
    const snapshot = copyIndex(entries);
    pendingIndexWrites.set(chatId, snapshot);
    scheduleFlush();
    return snapshot;
}

function requestRecordWrite(chatId, recordId, record) {
    const key = getRecordKey(chatId, recordId);
    pendingEditReads.delete(key);
    pendingRecordWrites.set(key, { chatId, record });
    scheduleFlush();
}

function readPromptRecord(key) {
    return pendingRecordWrites.get(key)?.record ?? promptStorage.getItem(key);
}

function retirePromptRecord(chatId, recordId) {
    const key = getRecordKey(chatId, recordId);
    pendingEditReads.delete(key);
    pendingRecordWrites.delete(key);
    let keys = pendingRecordRemovals.get(chatId);
    if (!keys) {
        keys = [];
        pendingRecordRemovals.set(chatId, keys);
    }
    keys.push(key);
}

function cancelPendingWritesForChat(chatId) {
    if (activeChatId === chatId) pendingEditReads.clear();
    for (const save of stagedSaves) {
        if (save.sourceChatId === chatId || save.targetChatId === chatId) stagedSaves.delete(save);
    }
    pendingIndexWrites.delete(chatId);
    pendingRecordRemovals.delete(chatId);

    for (const [pendingKey, entry] of pendingRecordWrites) {
        if (entry.chatId === chatId) {
            pendingRecordWrites.delete(pendingKey);
        }
    }
}

function getIndexKey(chatId) {
    return `${TT_PROMPTS_INDEX_PREFIX}${chatId}`;
}

function getRecordKey(chatId, recordId) {
    return `${TT_PROMPTS_RECORD_PREFIX}${chatId}:${recordId}`;
}

function getRecordKeyPrefix(chatId) {
    return `${TT_PROMPTS_RECORD_PREFIX}${chatId}:`;
}

function rebuildRecordIdMap(entries) {
    recordIdByMesId.clear();
    for (const entry of entries) recordIdByMesId.set(Number(entry.mesId), entry.recordId);
}

function setActiveIndex(chatId, entries) {
    pendingEditReads.clear();
    activeChatId = chatId;
    itemizedPrompts = entries;
    itemizedPrompts.sort((a, b) => a.mesId - b.mesId);
    rebuildRecordIdMap(itemizedPrompts);
}

function clearActiveIndex() {
    pendingEditReads.clear();
    activeChatId = null;
    itemizedPrompts = [];
    recordIdByMesId.clear();
}

function enqueueIndexWrite(chatId, entriesSnapshot) {
    const key = getIndexKey(chatId);
    const write = indexWriteChain.then(async () => {
        // localforage resolves to the value it stored. Don't pin the last index in this chain.
        await promptStorage.setItem(key, entriesSnapshot);
    });
    indexWriteChain = write.catch(() => undefined);
    return write;
}

async function loadPromptIndex(chatId) {
    const pending = pendingIndexWrites.get(chatId);
    if (pending) return copyIndex(pending);
    const value = await promptStorage.getItem(getIndexKey(chatId));
    if (!value) {
        return null;
    }
    if (!Array.isArray(value)) {
        throw new Error(`Invalid tt_prompts_index for chatId: ${chatId}`);
    }
    return /** @type {ItemizedPromptIndexEntry[]} */ (value);
}

async function migrateLegacyPrompts(chatId) {
    // One-time migration: convert legacy per-chat array into (index + per-record) storage.
    // This still reads the legacy array once; subsequent loads only pull the small index.
    const legacy = await promptStorage.getItem(chatId);
    if (!legacy) {
        await enqueueIndexWrite(chatId, []);
        return [];
    }
    if (!Array.isArray(legacy)) {
        throw new Error(`Invalid legacy itemized prompts for chatId: ${chatId}`);
    }

    /** @type {ItemizedPromptIndexEntry[]} */
    const entries = [];
    const seen = new Set();

    for (let i = legacy.length - 1; i >= 0; i -= 1) {
        const record = legacy[i];
        const mesId = Number(record?.mesId);
        if (!Number.isFinite(mesId)) {
            throw new Error(`Invalid legacy itemized prompt: mesId missing for chatId: ${chatId}`);
        }
        if (seen.has(mesId)) {
            continue;
        }
        seen.add(mesId);
        const recordId = uuidv4();
        await promptStorage.setItem(getRecordKey(chatId, recordId), record);
        entries.push({ mesId, recordId });
    }

    entries.sort((a, b) => a.mesId - b.mesId);
    await enqueueIndexWrite(chatId, entries);
    await promptStorage.removeItem(chatId);
    return entries;
}

async function removePromptStore(chatId) {
    const recordPrefix = getRecordKeyPrefix(chatId);
    const indexKey = getIndexKey(chatId);
    const batch = [];
    for (const key of await promptStorage.keys()) {
        // The final component is a UUID. A longer chat name may share the prefix.
        const ownedRecord = key.startsWith(recordPrefix) && key.lastIndexOf(':') === recordPrefix.length - 1;
        if (key !== chatId && key !== indexKey && !ownedRecord) continue;
        batch.push(key);
        if (batch.length === REMOVAL_BATCH_SIZE) {
            await removePromptBatch(batch);
            batch.length = 0;
        }
    }
    if (batch.length) await removePromptBatch(batch);
}

async function clonePromptStore(sourceChatId, targetChatId, entriesSnapshot) {
    // Keep recordIds stable and copy records so the target chat can lazily load them later.
    await removePromptStore(targetChatId);

    const copied = [];
    for (const entry of entriesSnapshot) {
        const sourceKey = getRecordKey(sourceChatId, entry.recordId);
        const record = await readPromptRecord(sourceKey);
        if (record) {
            await promptStorage.setItem(getRecordKey(targetChatId, entry.recordId), record);
            copied.push(entry);
        }
    }

    await promptStorage.setItem(getIndexKey(targetChatId), copied);
}

/**
 * Gets the itemized prompts for a chat.
 * Prompt Inspector data is derived, so storage failures disable it without blocking chat loading.
 * @param {string} chatId Chat ID to load
 */
export async function loadItemizedPrompts(chatId) {
    if (!chatId) {
        clearActiveIndex();
        return;
    }

    try {
        const index = await loadPromptIndex(chatId);
        if (index) {
            setActiveIndex(chatId, index);
            await eventSource.emit(event_types.ITEMIZED_PROMPTS_LOADED, { chatId: chatId });
            return;
        }
    } catch (error) {
        clearActiveIndex();
        console.warn(`Failed to load Prompt Inspector data for chat '${chatId}':`, error);
        return;
    }

    // Prompt Inspector is a low priority feature. We avoid per-chat legacy migration on chat open
    // to keep IndexedDB work off the hot path. Existing legacy data can be dropped.
    setActiveIndex(chatId, []);
    await eventSource.emit(event_types.ITEMIZED_PROMPTS_LOADED, { chatId: chatId });
}

/**
 * Saves the itemized prompts for a chat.
 * Prompt Inspector data is derived, so storage failures do not block chat persistence or navigation.
 * @param {string} chatId Chat ID to save itemized prompts for
 * @param {{ entriesSnapshot?: ItemizedPromptIndexEntry[] | null, cloneFromActive?: boolean, maxMesId?: number, enqueue?: (task: () => Promise<void>) => Promise<void> }} [options]
 */
export async function saveItemizedPrompts(chatId, { entriesSnapshot = null, cloneFromActive = true, maxMesId = Infinity, enqueue } = {}) {
    try {
        if (!chatId) {
            return;
        }

        const explicit = Array.isArray(entriesSnapshot);
        const sourceChatId = explicit ? chatId : activeChatId;
        if (!sourceChatId) {
            return;
        }
        if (sourceChatId !== chatId && !cloneFromActive) {
            throw new Error(`Cannot save itemized prompts for inactive chatId: ${chatId}`);
        }

        // Stage before queueing. Newer edits replace the pending index, and a slow
        // chat save never pins or replays an older copy. Only branches need a copy.
        const snapshot = requestIndexWrite(sourceChatId, explicit ? entriesSnapshot : itemizedPrompts);
        // Only the fork ends at the selected message. The source keeps its entire index.
        const branchEntries = sourceChatId === chatId ? null : snapshot.filter(entry => entry.mesId <= maxMesId);
        const save = { sourceChatId, targetChatId: chatId };
        const clone = branchEntries ? async () => {
            if (stagedSaves.has(save)) await clonePromptStore(sourceChatId, chatId, branchEntries);
        } : undefined;
        const persist = async () => {
            if (!stagedSaves.has(save)) return;
            await flushPendingWritesDurable(clone);
            if (!stagedSaves.has(save)) return;
            await eventSource.emit(event_types.ITEMIZED_PROMPTS_SAVED, { chatId });
        };
        stagedSaves.add(save);
        try {
            await (enqueue ? enqueue(persist) : persist());
        } finally {
            stagedSaves.delete(save);
        }
    } catch (error) {
        console.warn(`Failed to save Prompt Inspector data for chat '${chatId}':`, error);
    }
}

/**
 * Replaces the itemized prompt text for a message.
 * @param {number} mesId Message ID to get itemized prompt for
 * @param {string} promptText New raw prompt text
 * @returns
 */
export async function replaceItemizedPromptText(mesId, promptText) {
    if (!activeChatId) {
        return;
    }

    const recordId = recordIdByMesId.get(Number(mesId));
    if (!recordId) {
        return;
    }

    const chatId = activeChatId;
    const key = getRecordKey(chatId, recordId);
    let record = pendingRecordWrites.get(key)?.record;
    if (!record) {
        const token = Symbol();
        pendingEditReads.set(key, token);
        try {
            record = await promptStorage.getItem(key);
            if (pendingEditReads.get(key) !== token) return;
        } finally {
            if (pendingEditReads.get(key) === token) pendingEditReads.delete(key);
        }
    }
    if (!record || activeChatId !== chatId || recordIdByMesId.get(Number(mesId)) !== recordId) {
        return;
    }

    record.rawPrompt = promptText;
    requestRecordWrite(chatId, recordId, record);
}

/**
 * Deletes the itemized prompts for a chat.
 * @param {string} chatId Chat ID to delete itemized prompts for
 */
export async function deleteItemizedPrompts(chatId) {
    try {
        if (!chatId) {
            return;
        }

        cancelPendingWritesForChat(chatId);
        if (activeChatId === chatId) clearActiveIndex();
        await waitForActiveFlush();

        await removePromptStore(chatId);

        await eventSource.emit(event_types.ITEMIZED_PROMPTS_DELETED, { chatId: chatId, all: false });
    } catch (error) {
        throw error;
    }
}

/**
 * Empties the itemized prompts array and caches.
 */
export async function clearItemizedPrompts() {
    try {
        clearActiveIndex();
        pendingRecordWrites.clear();
        pendingRecordRemovals.clear();
        stagedSaves.clear();
        pendingIndexWrites.clear();
        await waitForActiveFlush();
        await promptStorage.clear();
        await eventSource.emit(event_types.ITEMIZED_PROMPTS_DELETED, { all: true });
    } catch (error) {
        throw error;
    }
}

export function unloadItemizedPrompts() {
    // Only clears in-memory state; persistent storage is untouched.
    clearActiveIndex();
}

export function hasItemizedPromptForMessage(mesId) {
    // Fast path for UI: avoid loading any record data just to decide whether to render a button.
    return recordIdByMesId.has(Number(mesId));
}

export function upsertItemizedPromptRecord(record) {
    if (!activeChatId) {
        return;
    }

    const chatId = activeChatId;
    const mesId = Number(record?.mesId);
    if (!Number.isFinite(mesId)) {
        throw new Error('Cannot upsert itemized prompt record: mesId missing');
    }

    let recordId = recordIdByMesId.get(mesId);
    if (!recordId) {
        recordId = uuidv4();
        const needsSort = itemizedPrompts.length && itemizedPrompts.at(-1).mesId > mesId;
        itemizedPrompts.push({ mesId, recordId });
        if (needsSort) itemizedPrompts.sort((a, b) => a.mesId - b.mesId);
        recordIdByMesId.set(mesId, recordId);
    }

    requestRecordWrite(chatId, recordId, record);
    requestIndexWrite(chatId, itemizedPrompts);
}

export async function itemizedParams(itemizedPrompts, thisPromptSet, incomingMesId) {
    const params = {
        charDescriptionTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].charDescription),
        charPersonalityTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].charPersonality),
        scenarioTextTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].scenarioText),
        userPersonaStringTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].userPersona),
        worldInfoStringTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].worldInfoString),
        allAnchorsTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].allAnchors),
        summarizeStringTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].summarizeString),
        authorsNoteStringTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].authorsNoteString),
        smartContextStringTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].smartContextString),
        beforeScenarioAnchorTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].beforeScenarioAnchor),
        afterScenarioAnchorTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].afterScenarioAnchor),
        zeroDepthAnchorTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].zeroDepthAnchor), // TODO: unused
        thisPrompt_padding: itemizedPrompts[thisPromptSet].padding,
        this_main_api: itemizedPrompts[thisPromptSet].main_api,
        chatInjects: await getTokenCountAsync(itemizedPrompts[thisPromptSet].chatInjects),
        chatVectorsStringTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].chatVectorsString),
        dataBankVectorsStringTokens: await getTokenCountAsync(itemizedPrompts[thisPromptSet].dataBankVectorsString),
        modelUsed: chat[incomingMesId]?.extra?.model,
        apiUsed: chat[incomingMesId]?.extra?.api,
        presetName: itemizedPrompts[thisPromptSet].presetName || t`(Unknown)`,
        messagesCount: String(itemizedPrompts[thisPromptSet].messagesCount ?? ''),
        examplesCount: String(itemizedPrompts[thisPromptSet].examplesCount ?? ''),
    };

    const getFriendlyName = (value) => $(`#rm_api_block select option[value="${value}"]`).first().text() || value;

    if (params.apiUsed) {
        params.apiUsed = getFriendlyName(params.apiUsed);
    }

    if (params.this_main_api) {
        params.mainApiFriendlyName = getFriendlyName(params.this_main_api);
    }

    if (params.chatInjects) {
        params.ActualChatHistoryTokens = params.ActualChatHistoryTokens - params.chatInjects;
    }

    if (params.this_main_api == 'openai') {
        //for OAI API
        //console.log('-- Counting OAI Tokens');

        //params.finalPromptTokens = itemizedPrompts[thisPromptSet].oaiTotalTokens;
        params.oaiMainTokens = itemizedPrompts[thisPromptSet].oaiMainTokens;
        params.oaiStartTokens = itemizedPrompts[thisPromptSet].oaiStartTokens;
        params.ActualChatHistoryTokens = itemizedPrompts[thisPromptSet].oaiConversationTokens;
        params.examplesStringTokens = itemizedPrompts[thisPromptSet].oaiExamplesTokens;
        params.oaiPromptTokens = itemizedPrompts[thisPromptSet].oaiPromptTokens - (params.afterScenarioAnchorTokens + params.beforeScenarioAnchorTokens) + params.examplesStringTokens;
        params.oaiBiasTokens = itemizedPrompts[thisPromptSet].oaiBiasTokens;
        params.oaiJailbreakTokens = itemizedPrompts[thisPromptSet].oaiJailbreakTokens;
        params.oaiNudgeTokens = itemizedPrompts[thisPromptSet].oaiNudgeTokens;
        params.oaiImpersonateTokens = itemizedPrompts[thisPromptSet].oaiImpersonateTokens;
        params.oaiNsfwTokens = itemizedPrompts[thisPromptSet].oaiNsfwTokens;
        params.finalPromptTokens =
            params.oaiStartTokens +
            params.oaiPromptTokens +
            params.oaiMainTokens +
            params.oaiNsfwTokens +
            params.oaiBiasTokens +
            params.oaiImpersonateTokens +
            params.oaiJailbreakTokens +
            params.oaiNudgeTokens +
            params.ActualChatHistoryTokens +
            //charDescriptionTokens +
            //charPersonalityTokens +
            //allAnchorsTokens +
            params.worldInfoStringTokens +
            params.beforeScenarioAnchorTokens +
            params.afterScenarioAnchorTokens;
        // Max context size - max completion tokens
        params.thisPrompt_max_context = (oai_settings.openai_max_context - oai_settings.openai_max_tokens);

        //console.log('-- applying % on OAI tokens');
        params.oaiStartTokensPercentage = ((params.oaiStartTokens / (params.finalPromptTokens)) * 100).toFixed(2);
        params.storyStringTokensPercentage = (((params.afterScenarioAnchorTokens + params.beforeScenarioAnchorTokens + params.oaiPromptTokens) / (params.finalPromptTokens)) * 100).toFixed(2);
        params.ActualChatHistoryTokensPercentage = ((params.ActualChatHistoryTokens / (params.finalPromptTokens)) * 100).toFixed(2);
        params.promptBiasTokensPercentage = ((params.oaiBiasTokens / (params.finalPromptTokens)) * 100).toFixed(2);
        params.worldInfoStringTokensPercentage = ((params.worldInfoStringTokens / (params.finalPromptTokens)) * 100).toFixed(2);
        params.allAnchorsTokensPercentage = ((params.allAnchorsTokens / (params.finalPromptTokens)) * 100).toFixed(2);
        params.selectedTokenizer = getFriendlyTokenizerName(params.this_main_api).tokenizerName;
        params.oaiSystemTokens = params.oaiImpersonateTokens + params.oaiJailbreakTokens + params.oaiNudgeTokens + params.oaiStartTokens + params.oaiNsfwTokens + params.oaiMainTokens;
        params.oaiSystemTokensPercentage = ((params.oaiSystemTokens / (params.finalPromptTokens)) * 100).toFixed(2);
    } else {
        //for non-OAI APIs
        //console.log('-- Counting non-OAI Tokens');
        params.finalPromptTokens = await getTokenCountAsync(itemizedPrompts[thisPromptSet].finalPrompt);
        params.storyStringTokens = await getTokenCountAsync(itemizedPrompts[thisPromptSet].storyString) - params.worldInfoStringTokens;
        params.examplesStringTokens = await getTokenCountAsync(itemizedPrompts[thisPromptSet].examplesString);
        params.mesSendStringTokens = await getTokenCountAsync(itemizedPrompts[thisPromptSet].mesSendString);
        params.ActualChatHistoryTokens = params.mesSendStringTokens - (params.allAnchorsTokens - (params.beforeScenarioAnchorTokens + params.afterScenarioAnchorTokens)) + power_user.token_padding;
        params.instructionTokens = await getTokenCountAsync(itemizedPrompts[thisPromptSet].instruction);
        params.promptBiasTokens = await getTokenCountAsync(itemizedPrompts[thisPromptSet].promptBias);

        params.totalTokensInPrompt =
            params.storyStringTokens +     //chardefs total
            params.worldInfoStringTokens +
            params.examplesStringTokens + // example messages
            params.ActualChatHistoryTokens +  //chat history
            params.allAnchorsTokens +      // AN and/or legacy anchors
            //afterScenarioAnchorTokens +       //only counts if AN is set to 'after scenario'
            //zeroDepthAnchorTokens +           //same as above, even if AN not on 0 depth
            params.promptBiasTokens;       //{{}}
        //- thisPrompt_padding;  //not sure this way of calculating is correct, but the math results in same value as 'finalPrompt'
        params.thisPrompt_max_context = itemizedPrompts[thisPromptSet].this_max_context;
        params.thisPrompt_actual = params.thisPrompt_max_context - params.thisPrompt_padding;

        //console.log('-- applying % on non-OAI tokens');
        params.storyStringTokensPercentage = ((params.storyStringTokens / (params.totalTokensInPrompt)) * 100).toFixed(2);
        params.ActualChatHistoryTokensPercentage = ((params.ActualChatHistoryTokens / (params.totalTokensInPrompt)) * 100).toFixed(2);
        params.promptBiasTokensPercentage = ((params.promptBiasTokens / (params.totalTokensInPrompt)) * 100).toFixed(2);
        params.worldInfoStringTokensPercentage = ((params.worldInfoStringTokens / (params.totalTokensInPrompt)) * 100).toFixed(2);
        params.allAnchorsTokensPercentage = ((params.allAnchorsTokens / (params.totalTokensInPrompt)) * 100).toFixed(2);
        params.selectedTokenizer = itemizedPrompts[thisPromptSet]?.tokenizer || getFriendlyTokenizerName(params.this_main_api).tokenizerName;
    }
    return params;
}

export function findItemizedPromptSet(itemizedPrompts, incomingMesId) {
    const index = itemizedPrompts.findIndex(record => record.mesId === incomingMesId);
    return index < 0 ? undefined : index;
}

async function promptItemizeRecords(promptRecords, requestedMesId, isCurrent = () => true) {
    const incomingMesId = Number(requestedMesId);
    const thisPromptSet = findItemizedPromptSet(promptRecords, incomingMesId);

    if (thisPromptSet === undefined) {
        return null;
    }

    // Keep the two prompts local to this dialog, even if another inspector opens.
    const rawPrompt = promptRecords[thisPromptSet].rawPrompt;
    let priorRawPrompt;
    for (let i = thisPromptSet - 1; i >= 0; i--) {
        if (promptRecords[i].rawPrompt) {
            priorRawPrompt = promptRecords[i].rawPrompt;
            break;
        }
    }
    const params = await itemizedParams(promptRecords, thisPromptSet, incomingMesId);
    const flatten = (rawPrompt) => Array.isArray(rawPrompt) ? rawPrompt.map(x => x.content).join('\n') : rawPrompt;

    const template = params.this_main_api == 'openai'
        ? await renderTemplateAsync('itemizationChat', params)
        : await renderTemplateAsync('itemizationText', params);

    if (!isCurrent()) return null;
    const popup = new Popup(template, POPUP_TYPE.TEXT, '', { label: t`Prompt Itemization` });

    /** @type {HTMLElement} */
    const diffPrevPrompt = popup.dlg.querySelector('#diffPrevPrompt');
    if (priorRawPrompt) {
        diffPrevPrompt.style.display = '';
        diffPrevPrompt.addEventListener('click', function () {
            const dmp = new DiffMatchPatch();
            const text1 = flatten(priorRawPrompt);
            const text2 = flatten(rawPrompt);

            dmp.Diff_Timeout = 2.0;

            const d = dmp.diff_main(text1, text2);
            let ds = dmp.diff_prettyHtml(d);
            // make it readable
            ds = ds.replaceAll('background:#e6ffe6;', 'background:#b9f3b9; color:black;');
            ds = ds.replaceAll('background:#ffe6e6;', 'background:#f5b4b4; color:black;');
            ds = ds.replaceAll('&para;', '');
            const container = document.createElement('div');
            container.innerHTML = DOMPurify.sanitize(ds);
            const rawPromptWrapper = document.getElementById('rawPromptWrapper');
            rawPromptWrapper.replaceChildren(container);
            $('#rawPromptPopup').slideToggle();
        });
    } else {
        diffPrevPrompt.style.display = 'none';
    }
    popup.dlg.querySelector('#copyPromptToClipboard').addEventListener('click', async function () {
        await copyText(flatten(rawPrompt));
        toastr.info(t`Copied!`);
    });

    popup.dlg.querySelector('#showRawPrompt').addEventListener('click', async function () {
        const text = flatten(rawPrompt);

        // Mobile needs special handholding. The side-view on the popup wouldn't work,
        // so we just show an additional popup for this.
        if (isMobile()) {
            const content = document.createElement('div');
            content.classList.add('tokenItemizingMaintext');
            content.innerText = text;
            const popup = new Popup(content, POPUP_TYPE.TEXT, null, { label: t`Show Prompt Differences`, allowVerticalScrolling: true, leftAlign: true });
            await popup.show();
            return;
        }

        const rawPromptWrapper = document.getElementById('rawPromptWrapper');
        rawPromptWrapper.innerText = text;
        $('#rawPromptPopup').slideToggle();
    });

    await popup.show();
}

export async function promptItemize(itemizedPromptsOrRecords, requestedMesId) {
    // Backward-compatible entry point:
    // - Upstream passes an array of records (with rawPrompt/finalPrompt); we render directly.
    // - TauriTavern passes the index array and lazily loads only the clicked record(s).
    const first = Array.isArray(itemizedPromptsOrRecords) ? itemizedPromptsOrRecords[0] : null;
    const looksLikeRecordArray = Boolean(first && typeof first === 'object' && ('rawPrompt' in first || 'finalPrompt' in first));
    if (looksLikeRecordArray) {
        return await promptItemizeRecords(itemizedPromptsOrRecords, requestedMesId);
    }

    if (!activeChatId) {
        return null;
    }

    const incomingMesId = Number(requestedMesId);
    if (!Number.isFinite(incomingMesId)) {
        return null;
    }

    const recordId = recordIdByMesId.get(incomingMesId);
    if (!recordId) {
        return null;
    }

    const chatId = activeChatId;
    const { mesId: priorId, recordId: priorRecordId } = itemizedPrompts.findLast(entry => entry.mesId < incomingMesId) ?? {};
    const isCurrent = () => activeChatId === chatId
        && recordIdByMesId.get(incomingMesId) === recordId
        && (!priorRecordId || recordIdByMesId.get(priorId) === priorRecordId);
    const record = await readPromptRecord(getRecordKey(chatId, recordId));
    if (!record || !isCurrent()) return null;
    const prior = priorRecordId && await readPromptRecord(getRecordKey(chatId, priorRecordId));
    if (!isCurrent()) return null;

    // A move or deletion changes only the index. Use its current positions for
    // lookup and comparison without rewriting either large stored record.
    const records = [];
    if (prior) records.push({ ...prior, mesId: priorId });
    records.push({ ...record, mesId: incomingMesId });
    return await promptItemizeRecords(records, incomingMesId, isCurrent);
}

export function initItemizedPrompts() {
    registerDebugFunction('clearPrompts', 'Delete itemized prompts', 'Deletes all itemized prompts from the local storage.', async () => {
        await clearItemizedPrompts();
        toastr.info('Itemized prompts deleted.');
        if (getCurrentChatId()) {
            await reloadCurrentChat();
        }
    });

    $(document).on('click', '.mes_prompt', async function () {
        let mesIdForItemization = $(this).closest('.mes').attr('mesId');
        if (itemizedPrompts.length !== undefined && itemizedPrompts.length !== 0) {
            await promptItemize(itemizedPrompts, mesIdForItemization);
        }
    });

    eventSource.on(event_types.CHAT_DELETED, async (name) => {
        await deleteItemizedPrompts(name);
    });
    eventSource.on(event_types.GROUP_CHAT_DELETED, async (name) => {
        await deleteItemizedPrompts(name);
    });
}

/**
 * Swaps the itemized prompts between two messages. Useful when moving messages around in the chat.
 * @param {number} sourceMessageId Source message ID
 * @param {number} targetMessageId Target message ID
 */
export function swapItemizedPrompts(sourceMessageId, targetMessageId) {
    if (!activeChatId) {
        return;
    }

    const chatId = activeChatId;
    const sourceEntry = itemizedPrompts.find((x) => x.mesId === sourceMessageId);
    const targetEntry = itemizedPrompts.find((x) => x.mesId === targetMessageId);
    if (!sourceEntry && !targetEntry) {
        return;
    }
    sourceEntry && (sourceEntry.mesId = targetMessageId);
    targetEntry && (targetEntry.mesId = sourceMessageId);
    itemizedPrompts.sort((a, b) => a.mesId - b.mesId);
    rebuildRecordIdMap(itemizedPrompts);
    requestIndexWrite(chatId, itemizedPrompts);
}

/**
 * Deletes the itemized prompt for a specific message.
 * Shifts down other itemized prompts as necessary.
 * @param {number} messageId Message ID to delete itemized prompt for
 */
export function deleteItemizedPromptForMessage(messageId) {
    if (!activeChatId) {
        return;
    }

    const chatId = activeChatId;
    const mesId = Number(messageId);
    const deletedRecordId = recordIdByMesId.get(mesId) ?? null;

    itemizedPrompts = itemizedPrompts.filter((x) => x.mesId !== mesId);
    for (const entry of itemizedPrompts) {
        if (entry.mesId > mesId) {
            entry.mesId -= 1;
        }
    }

    rebuildRecordIdMap(itemizedPrompts);
    if (deletedRecordId) {
        retirePromptRecord(chatId, deletedRecordId);
    }
    requestIndexWrite(chatId, itemizedPrompts);
}

/** Remove the tail in one pass. Retained messages keep their original IDs. */
export function truncateItemizedPrompts(firstDeletedId) {
    if (!activeChatId || !itemizedPrompts.length || itemizedPrompts.at(-1).mesId < firstDeletedId) return;

    while (itemizedPrompts.length && itemizedPrompts.at(-1).mesId >= firstDeletedId) {
        const { mesId, recordId } = itemizedPrompts.pop();
        recordIdByMesId.delete(mesId);
        retirePromptRecord(activeChatId, recordId);
    }
    requestIndexWrite(activeChatId, itemizedPrompts);
}
