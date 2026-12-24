import { getAdditionalParametersForSource, oai_settings } from '../../openai.js';
import { t } from '../../i18n.js';

/** `adapterHints` key → field of the endpoint's Additional Parameters. Rust reads the same keys for Agent runs. */
const PARAMETER_HINTS = Object.freeze({
    customIncludeHeaders: 'include_headers',
    customIncludeBody: 'include_body',
    customExcludeBody: 'exclude_body',
});

/** @param {{api?: string}} item Saved model or profile */
function isCustomEndpoint(item) {
    return String(item.api || '').startsWith('custom');
}

/** @param {{adapterHints?: Record<string, string>}} item Saved model or profile */
function hasRequestHints(item) {
    return Object.hasOwn(item.adapterHints ?? {}, 'customIncludeHeaders');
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
 * Records the live Additional Parameters into a Custom endpoint's item. Empty values are
 * recorded too: they say that the endpoint takes none.
 * @param {{api?: string, adapterHints?: Record<string, string>}} item Saved model or profile
 */
export function recordRequestHints(item) {
    if (!isCustomEndpoint(item)) {
        return;
    }
    const parameters = getAdditionalParametersForSource(oai_settings);
    item.adapterHints = { ...item.adapterHints };
    for (const [hint, field] of Object.entries(PARAMETER_HINTS)) {
        item.adapterHints[hint] = parameters[field];
    }
}

/**
 * Whether an item saved before its Additional Parameters were recorded is the endpoint in use,
 * which makes the live ones its own.
 * @param {{api?: string, 'api-url'?: string, 'custom-api-format'?: string, adapterHints?: Record<string, string>}} item
 * @returns {boolean}
 */
export function ownsUnrecordedHints(item) {
    return !hasRequestHints(item) && isEndpointInUse(item);
}

/**
 * Whether the API panel shows the Custom endpoint of an item.
 * @param {{api?: string, 'api-url'?: string, 'custom-api-format'?: string}} item
 * @returns {boolean}
 */
export function isEndpointInUse(item) {
    return isCustomEndpoint(item)
        && oai_settings.chat_completion_source === 'custom'
        && oai_settings.custom_url === item['api-url']
        && (!item['custom-api-format'] || oai_settings.custom_api_format === item['custom-api-format']);
}

/**
 * Brings the live Additional Parameters in line with a Custom endpoint's item, once its route is
 * applied. An item without a record keeps them only if the endpoint did not change.
 * @param {{name?: string, api?: string, adapterHints?: Record<string, string>}} item Saved model or profile
 * @param {string} endpointBefore `getCustomEndpoint()` before the route was applied
 */
export function applyRequestHints(item, endpointBefore) {
    if (!isCustomEndpoint(item)) {
        return;
    }
    const recorded = hasRequestHints(item);
    if (!recorded && getCustomEndpoint() === endpointBefore) {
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
