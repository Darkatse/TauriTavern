// @ts-check

import { invoke } from '../../../tauri-bridge.js';
import { personaProjection, personaRecords } from '../../../tauri/main/kernel/persona-projection.js';
import { commitSettings } from '../../../tauri/main/services/files/settings-commit.js';
import { extractErrorText } from '../../util/command-error-utils.js';

/** @type {unknown} */
let settingsRevision = null;
// Capture the host transport before extension startup. A wrapper installed by
// an extension must still see the ordinary /api/settings/save request body.
let settingsFetch = globalThis.fetch;
/** @type {Record<string, any>} */
let personaBaseline = {};

/** @typedef {{ key: string, byteLength: number, get: Function, holds: number, release: () => void }} ScriptSource */
/** @type {WeakMap<object, ScriptSource> | undefined} */
let scriptSources;

/** @param {ScriptSource} source */
function dropSource(source) {
    if (--source.holds === 0) source.release();
}

/** The original accessor and each pending save own a share of the page resource.
 * @param {object} script
 * @param {{key: string, byteLength: number}} reference
 * @param {() => void} release
 */
export function bindScriptSource(script, { key, byteLength }, release) {
    const get = Object.getOwnPropertyDescriptor(script, 'content')?.get;
    if (!get) throw new Error('Missing script accessor');
    const sources = scriptSources ??= new WeakMap();
    const source = { key, byteLength, get, holds: 1, release };
    sources.set(script, source);
    return () => {
        if (sources.delete(script)) dropSource(source);
    };
}

/**
 * Serialize only this save through temporary views. The live object stays readable
 * by extensions and exports, including during a nested toJSON call. Split the
 * private delimiter out before any bytes are sent to the host.
 * @param {any} payload
 * @param {ScriptSource[]} held
 */
function captureFragments(payload, held) {
    if (!scriptSources || globalThis.fetch !== settingsFetch) return [JSON.stringify(payload)];
    const delimiter = crypto.getRandomValues(new Uint32Array(4)).join('-');
    const views = new WeakMap();
    const text = JSON.stringify(payload, (_field, value) => {
        const source = scriptSources?.get(value);
        if (!source) return value;
        if (views.has(value)) return views.get(value);
        const view = new Proxy(value, {
            get(target, field) {
                if (field === 'content' && scriptSources?.get(target) === source
                    && Object.getOwnPropertyDescriptor(target, field)?.get === source.get) {
                    source.holds++;
                    held.push(source);
                    return delimiter;
                }
                return Reflect.get(target, field);
            },
        });
        views.set(value, view);
        return view;
    });
    if (!held.length) return [text];
    const fragments = text.split(JSON.stringify(delimiter));
    if (fragments.length !== held.length + 1) throw new Error('Ambiguous settings serialization');
    return fragments;
}

/** @param {string[]} fragments @param {ScriptSource[]} held @param {unknown} expectedRevision */
async function commitReferencedSettings(fragments, held, expectedRevision) {
    try {
        return await commitSettings(invoke, expectedRevision, fragments, held);
    } catch (error) {
        if (error && typeof error === 'object' && 'Conflict' in error) throw new SettingsConflictError(extractErrorText(error));
        throw error instanceof Error ? error : new Error(extractErrorText(error));
    }
}

export class SettingsConflictError extends Error {
    /** @param {string} message */
    constructor(message) {
        super(message);
        this.name = 'SettingsConflictError';
    }
}

/** @param {unknown} error */
export function isSettingsConflictError(error) {
    return error instanceof SettingsConflictError;
}

/** @param {unknown} revision */
function requireSettingsRevision(revision) {
    if (revision == null) throw new Error('Settings response missing revision');
    return revision;
}

/**
 * Only Persona cards have independent acknowledgements. The settings tree stays live
 * in its existing owners; no second settings tree is retained for change detection.
 * @param {any} settings
 * @param {unknown} revision
 */
export function captureSettingsSaveState(settings, revision) {
    settingsRevision = requireSettingsRevision(revision);
    settingsFetch = globalThis.fetch;
    personaBaseline = structuredClone(personaRecords(settings));
}

/** @param {any} left @param {any} right */
function sameJsonValue(left, right) {
    return Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Refresh the disk projection without discarding edits waiting for the settings debounce.
 * @param {any} powerUser
 * @param {Record<string, any>} snapshot
 */
export function applyPersonaSnapshot(powerUser, snapshot) {
    if (settingsRevision == null) {
        throw new Error('Cannot refresh personas before settings have loaded');
    }
    const base = personaBaseline;
    const current = personaRecords({ power_user: powerUser });
    for (const id of new Set([...Object.keys(base), ...Object.keys(snapshot)])) {
        if (sameJsonValue(current[id], base[id])) {
            if (snapshot[id]) current[id] = structuredClone(snapshot[id]);
            else delete current[id];
        }
    }
    Object.assign(powerUser, personaProjection(current));
    personaBaseline = structuredClone(snapshot);
}

/** @param {any} powerUser */
export async function loadPersonaSnapshot(powerUser) {
    const snapshot = await invoke('get_personas');
    applyPersonaSnapshot(powerUser, snapshot);
    return Object.keys(snapshot);
}

/**
 * Capture the entire request before the first await. Only changed Persona cards
 * are projected into this request; omitting a card never deletes it.
 * @param {any} payload
 * @param {HeadersInit} headers
 */
export async function saveSettingsSnapshot(payload, headers) {
    const requestHeaders = new Headers(headers);
    if (settingsRevision == null) {
        throw new Error('Cannot save settings before settings have loaded');
    }
    let personaUpdates = Object.fromEntries(Object.entries(personaRecords(payload))
        .filter(([id, value]) => !sameJsonValue(personaBaseline[id], value)));
    // The small independent card snapshot must survive edits during the request.
    personaUpdates = JSON.parse(JSON.stringify(personaUpdates));
    payload = {
        ...payload,
        power_user: { ...payload.power_user, ...personaProjection(personaUpdates) },
    };
    /** @type {ScriptSource[]} */
    const held = [];
    let result;
    try {
        const fragments = captureFragments(payload, held);
        result = held.length
            ? await commitReferencedSettings(fragments, held, settingsRevision)
            : await saveCompleteSettings(fragments[0], requestHeaders);
    } finally {
        for (const source of held) dropSource(source);
    }
    settingsRevision = requireSettingsRevision(result.tauritavern_settings_revision);
    const personaErrors = result.persona_errors ?? {};
    // Refreshes may arrive in flight. Advance only the cards this request saved.
    for (const [id, persona] of Object.entries(personaUpdates)) {
        if (!Object.hasOwn(personaErrors, id)) personaBaseline[id] = persona;
    }
    return { personaErrors };
}

/** @param {string | undefined} body @param {Headers} requestHeaders */
async function saveCompleteSettings(body, requestHeaders) {
    requestHeaders.set('X-TauriTavern-Settings-Revision', JSON.stringify(settingsRevision));
    if (typeof body !== 'string') throw new Error('Settings payload is not JSON serializable');

    const response = await fetch('/api/settings/save', {
        method: 'POST', headers: requestHeaders, body, cache: 'no-cache',
    });
    if (!response.ok) {
        const message = (await response.text()).trim() || response.statusText;
        if (response.status === 409) throw new SettingsConflictError(message);
        throw new Error(message);
    }
    return response.json();
}
