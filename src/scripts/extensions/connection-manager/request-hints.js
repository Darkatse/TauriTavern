import { getAdditionalParametersForSource, getAdditionalParametersSourceKey, oai_settings } from '../../openai.js';
import { t } from '../../i18n.js';
import { MODEL_TARGET_KIND, modelTargetSource } from '../../tauritavern/agent/model-target-llm-connection.js';

/** `adapterHints` key → field of the source's Additional Parameters. Rust reads the same keys for Agent runs. */
const PARAMETER_HINTS = Object.freeze({
    customIncludeHeaders: 'include_headers',
    customIncludeBody: 'include_body',
    customExcludeBody: 'exclude_body',
});

/** @typedef {{ name?: string, kind?: string, mode?: string, api?: string, preset?: string, 'api-url'?: string, 'custom-api-format'?: string, adapterHints?: Record<string, string> }} SavedConnection A model target or profile */

/** @param {SavedConnection} item */
function isCustomEndpoint(item) {
    return String(item.api || '').startsWith('custom');
}

/** Whether an item owns its Additional Parameters. A profile of another source leaves them to its preset, as before. @param {SavedConnection} item */
function ownsParameters(item) {
    return isCustomEndpoint(item) || (item.kind === MODEL_TARGET_KIND && item.mode === 'cc');
}

/** @param {SavedConnection} item */
function hasRequestHints(item) {
    return Object.hasOwn(item.adapterHints ?? {}, 'customIncludeHeaders');
}

/** Which source's Additional Parameters the item's requests take. @param {SavedConnection} item */
function sourceKeyOf(item) {
    const api = String(item.api);
    return api.startsWith('custom_')
        ? api
        : getAdditionalParametersSourceKey({ chat_completion_source: modelTargetSource(item), custom_api_format: item['custom-api-format'] });
}

/**
 * The Custom endpoint the live Additional Parameters were entered for. They often hold a key, so
 * they must not follow a switch to another endpoint.
 * @returns {string}
 */
export function getCustomEndpoint() {
    return JSON.stringify([oai_settings.custom_api_format, oai_settings.custom_url]);
}

/**
 * Records Additional Parameters into an item that owns them. Empty values are recorded too: they
 * say that the endpoint takes none.
 * @param {SavedConnection} item
 * @param {string} [sourceKey] The source to read them from; by default the one in use
 */
export function recordRequestHints(item, sourceKey) {
    if (!ownsParameters(item)) {
        return;
    }
    const parameters = getAdditionalParametersForSource(oai_settings, sourceKey, { create: false });
    item.adapterHints = { ...item.adapterHints };
    for (const [hint, field] of Object.entries(PARAMETER_HINTS)) {
        item.adapterHints[hint] = parameters[field];
    }
}

/**
 * Gives items saved before their Additional Parameters were recorded the ones their source holds,
 * where these are surely theirs. To be called before anything is applied.
 * @param {SavedConnection[]} items All saved items
 * @param {SavedConnection | undefined} selected The one in use
 * @returns {boolean} Whether any item changed
 */
export function claimRequestHints(items, selected) {
    const owners = items.filter(ownsParameters);
    const liveKey = getAdditionalParametersSourceKey({ ...oai_settings, chat_completion_source: 'custom' });
    const claimed = owners.filter((item) => {
        if (hasRequestHints(item)) return false;
        if (!isCustomEndpoint(item)) return true;
        // Its preset brings them.
        if (item !== selected && item.preset && oai_settings.bind_preset_to_connection) return false;
        const sourceKey = sourceKeyOf(item);
        return sourceKey === liveKey
            ? item['api-url'] === oai_settings.custom_url
            : owners.every(other => sourceKeyOf(other) !== sourceKey || other['api-url'] === item['api-url']);
    });
    claimed.forEach(item => recordRequestHints(item, sourceKeyOf(item)));
    return claimed.length > 0;
}

/**
 * Whether the API panel shows the connection of an item, so that Additional Parameters edited there are the item's.
 * @param {SavedConnection} item
 * @returns {boolean}
 */
export function isEndpointInUse(item) {
    return modelTargetSource(item) === oai_settings.chat_completion_source
        && (!isCustomEndpoint(item) || (oai_settings.custom_url === item['api-url']
            && (!item['custom-api-format'] || oai_settings.custom_api_format === item['custom-api-format'])));
}

/**
 * Brings the live Additional Parameters in line with an item, once its route is applied. An item
 * without a record keeps them only if they cannot belong to another endpoint.
 * @param {SavedConnection} item
 * @param {string} endpointBefore `getCustomEndpoint()` before the route was applied
 */
export function applyRequestHints(item, endpointBefore) {
    if (!ownsParameters(item)) {
        return;
    }
    const recorded = hasRequestHints(item);
    if (!recorded && (!isCustomEndpoint(item) || getCustomEndpoint() === endpointBefore)) {
        return;
    }
    const parameters = getAdditionalParametersForSource(oai_settings);
    if (!recorded && Object.values(PARAMETER_HINTS).some(field => parameters[field])) {
        toastr.warning(t`"${item.name}" has no saved Additional Parameters, so the previous endpoint's were cleared. If it needs any, enter them and save it again.`);
    }
    for (const [hint, field] of Object.entries(PARAMETER_HINTS)) {
        parameters[field] = recorded ? item.adapterHints[hint] ?? '' : '';
    }
}
