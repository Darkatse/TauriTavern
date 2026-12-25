// @ts-check

import { modelTargetLabel, modelTargetModels } from './agent/model-target-llm-connection.js';

/**
 * The saved models, as `api.models` offers them (docs/API/Models.md). Connection Manager owns the
 * data and applies a selection. Agents bind to channels only, through `listSavedModelTargets()`.
 *
 * @typedef {import('./agent/model-target-llm-connection.js').AgentModelTarget} ModelTarget
 * @typedef {Record<string, any> & { id: string; mode: string; name?: string; api?: string; model?: string }} ConnectionProfile
 * @typedef {{ profiles?: ConnectionProfile[]; modelTargets?: ModelTarget[] }} ConnectionManagerSettings
 * @typedef {{
 *   settings: () => ConnectionManagerSettings;
 *   selected: () => ResolvedModel | null;
 *   select: (id: string | null) => Promise<void>;
 * }} ConnectionManager
 * @typedef {{ kind: 'modelTarget'; item: ModelTarget; model: string } | { kind: 'profile'; item: ConnectionProfile }} ResolvedModel
 */

const CHANNEL_ID_PREFIX = 'modelTarget:';

/** @type {ConnectionManager | null} */
let manager = null;

/** @type {Set<() => void>} */
const listeners = new Set();

function requireManager() {
    if (!manager) {
        throw new Error('models.unavailable: Connection Manager is not available');
    }
    return manager;
}

/** @param {{ name?: string }} a @param {{ name?: string }} b */
const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''));

/** @param {{ mode?: string }} item @returns {'chat' | 'text'} */
const typeOf = (item) => item.mode === 'cc' ? 'chat' : 'text';

/**
 * @param {ResolvedModel} resolved
 * @returns {TauriTavernModel}
 */
function describe(resolved) {
    if (resolved.kind === 'profile') {
        const { id, name, api, model } = resolved.item;
        return { id, name: name ?? id, type: typeOf(resolved.item), api: api ?? '', model: model ?? '', channel: null };
    }
    const { item, model } = resolved;
    return {
        // Always names the model: extensions store the ID, and it must never come to mean another one.
        id: `${CHANNEL_ID_PREFIX}${item.id}:${model}`,
        name: modelTargetLabel({ ...item, model }),
        type: typeOf(item),
        api: item.api ?? '',
        model,
        channel: { id: item.id, name: item.name || item.id },
    };
}

/**
 * @param {ConnectionManagerSettings} settings
 * @returns {ResolvedModel[]}
 */
function channelEntries({ modelTargets = [] }) {
    return modelTargets.slice().sort(byName).flatMap(item => modelTargetModels(item)
        .map(model => /** @type {ResolvedModel} */ ({ kind: 'modelTarget', item, model })));
}

/**
 * Finds what an ID stands for. An ID that names a model the channel no longer has finds nothing.
 * @param {ConnectionManagerSettings} settings
 * @param {string} id
 * @returns {ResolvedModel | null}
 */
export function resolveModel({ profiles = [], modelTargets = [] }, id) {
    if (!id.startsWith(CHANNEL_ID_PREFIX)) {
        const item = profiles.find(profile => profile.id === id);
        return item ? { kind: 'profile', item } : null;
    }
    return channelEntries({ modelTargets }).find(entry => describe(entry).id === id) ?? null;
}

/**
 * The saved models in the shape of connection profiles, for the code that sends requests by profile.
 * @param {ConnectionManagerSettings} settings
 * @returns {ConnectionProfile[]}
 */
export function channelProfiles(settings) {
    return channelEntries(settings).map(asConnectionProfile);
}

/**
 * @param {ResolvedModel} resolved
 * @returns {ConnectionProfile}
 */
export function asConnectionProfile(resolved) {
    if (resolved.kind === 'profile') return resolved.item;
    const { item, model } = resolved;
    const { id, name } = describe(resolved);
    /** @type {ConnectionProfile} */
    const profile = { id, name, mode: item.mode ?? 'cc', model, exclude: [] };
    for (const field of ['api', 'api-url', 'custom-api-format', 'proxy']) {
        if (item[field]) profile[field] = item[field];
    }
    if (item.secretRef?.id) profile['secret-id'] = item.secretRef.id;
    if (item.adapterHints) {
        profile.adapterHints = structuredClone(item.adapterHints);
        profile['prompt-post-processing'] = item.adapterHints.promptPostProcessing;
    }
    return profile;
}

/** Every saved model, then every connection profile. @returns {TauriTavernModel[]} */
export function listModels() {
    const settings = requireManager().settings();
    const profiles = (settings.profiles ?? []).slice().sort(byName)
        .map(item => /** @type {ResolvedModel} */ ({ kind: 'profile', item }));
    return [...channelEntries(settings), ...profiles].map(describe);
}

/** The entry selected in the app. @returns {TauriTavernModel | null} */
export function currentModel() {
    const selected = requireManager().selected();
    return selected && describe(selected);
}

const SUPERSEDED = 'models.superseded:';

/** What a selection rejects with once a later one took its place. Nothing failed. */
export const supersededError = () => new Error(`${SUPERSEDED} another selection replaced this one`);

/** @param {unknown} error */
export const isSuperseded = error => error instanceof Error && error.message.startsWith(SUPERSEDED);

/**
 * Selects an entry for the app, as its menus do, or none.
 * @param {string | null} id
 * @returns {Promise<void>}
 */
export async function selectModel(id) {
    const { settings, select } = requireManager();
    if (id !== null && !resolveModel(settings(), id)) {
        throw new Error(`models.not_found: ${id}`);
    }
    await select(id);
}

/**
 * @param {() => void} listener Called after the list or the selected entry changed
 * @returns {() => void} Unsubscribes
 */
export function subscribeModels(listener) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

export function notifyModelsChanged() {
    for (const listener of [...listeners]) {
        try {
            listener();
        } catch (error) {
            // An extension's listener must not stop the others, or the change itself.
            console.error('api.models: a listener failed', error);
        }
    }
}

/** @param {ConnectionManager} connectionManager */
export function connectModelList(connectionManager) {
    manager = connectionManager;
}
