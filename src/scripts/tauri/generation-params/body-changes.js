// @ts-check

import { yaml } from '../../../lib.js';
import { editAdditionalParameters, getAdditionalParametersForSource, oai_settings } from '../../openai.js';

/** @typedef {import('./request-body.js').BodyChanges} BodyChanges */

/**
 * Custom parameters are the "Include Body Parameters" of the source's Additional Parameters. The
 * backend writes them into the finished request, so they win over the form.
 * @returns {Record<string, unknown> | null} Null when the text there is not a list of parameters, or
 *   would not survive being written again
 */
function readCustomParams() {
    const text = getAdditionalParametersForSource(oai_settings, undefined, { create: false }).include_body;
    if (!text.trim()) return {};
    try {
        // YAML takes a macro without quotes, `{{roll:20}}`, for a mapping as a key.
        let hasMacro = false;
        const document = yaml.parseDocument(text);
        yaml.visit(document, { Pair: (_, { key }) => { hasMacro ||= yaml.isCollection(key); } });
        if (hasMacro || document.errors.length) return null;
        const parsed = document.toJS();
        // The backend merges a YAML list of objects as well.
        const merged = Array.isArray(parsed) ? Object.assign({}, ...parsed) : parsed;
        return typeof merged === 'object' && merged !== null ? merged : null;
    } catch {
        return null;
    }
}

/**
 * Fields the user keeps out of the request: the "Exclude Body Parameters" next to them.
 * @returns {string[] | null} Null when the text there is not a list
 */
function readExcludedParams() {
    const text = getAdditionalParametersForSource(oai_settings, undefined, { create: false }).exclude_body;
    if (!text.trim()) return [];
    try {
        const parsed = yaml.parse(text);
        const keys = typeof parsed === 'string' ? [parsed] : Array.isArray(parsed) ? parsed : Object.keys(parsed ?? {});
        // Trimmed, as the backend does.
        return keys.every(key => typeof key === 'string') ? keys.map(key => key.trim()).filter(Boolean) : null;
    } catch {
        return null;
    }
}

/** @returns {BodyChanges | null} Null when either text cannot be read */
export function readBodyChanges() {
    const custom = readCustomParams();
    const excluded = readExcludedParams();
    return custom && excluded ? { custom, excluded } : null;
}

/**
 * Texts whose content stays the same are left as the user wrote them.
 * @param {BodyChanges} changes
 * @param {BodyChanges} before
 */
export async function writeBodyChanges({ custom, excluded }, before) {
    /** @type {{ include_body?: string, exclude_body?: string }} */
    const fields = {};
    if (JSON.stringify(custom) !== JSON.stringify(before.custom)) {
        fields.include_body = Object.keys(custom).length ? JSON.stringify(custom, null, 2) : '';
    }
    if (JSON.stringify(excluded) !== JSON.stringify(before.excluded)) {
        fields.exclude_body = excluded.length ? JSON.stringify(excluded) : '';
    }
    if (Object.keys(fields).length) await editAdditionalParameters(fields);
}
