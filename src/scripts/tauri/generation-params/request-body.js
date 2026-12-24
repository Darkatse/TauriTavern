// @ts-check

/**
 * Pure mapping between the complete request body and what is stored of it. No DOM, no settings.
 *
 * `baseline` is the body the app builds by itself. The user's changes are stored as the smallest
 * difference from it, so untouched fields keep following the channel, the model and the preset.
 *
 * @typedef {import('./json-view.js').FieldType} FieldType
 * @typedef {{ custom: Record<string, unknown>, excluded: string[] }} BodyChanges `custom` replaces or adds fields, `excluded` removes them
 * @typedef {{ kind: 'syntax', detail: string } | { kind: 'locked', key: string }} BodyError
 */

import { isValid } from './json-view.js';

/** Fields the app itself depends on. They have their own controls. */
const LOCKED_KEYS = new Set(['model', 'stream']);

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Providers write the same name as `top_p` or `topP`. */
const plain = (/** @type {string} */ name) => name.replaceAll('_', '').toLowerCase();

/**
 * Whether custom parameters replace a parameter of the form, by its name or inside a group.
 * @param {Record<string, unknown>} custom
 * @param {string} name
 */
export function replacesParam(custom, name) {
    return Object.entries(custom).some(([key, value]) => [key, ...(isObject(value) ? Object.keys(value) : [])].some(field => plain(field) === plain(name)));
}

/**
 * Finds the fields that hold the values of the form's controls. Providers name them in their own
 * way and may group them, as Gemini does with `generationConfig.topP` for `top_p`.
 * @template T
 * @param {Record<string, unknown>} baseline
 * @param {Iterable<{ names: string[], value: unknown, target: T }>} controls
 * @returns {Map<string, T>} By path: `key` or `group.key`
 */
export function findFormFields(baseline, controls) {
    const fields = Object.entries(baseline).flatMap(([key, value]) => [
        { path: key, name: plain(key), value },
        ...(isObject(value) ? Object.entries(value).map(([child, item]) => ({ path: `${key}.${child}`, name: plain(child), value: item })) : []),
    ]);
    /** @type {Map<string, T>} */
    const found = new Map();
    for (const { names, value, target } of controls) {
        const wanted = names.map(plain);
        for (const field of fields) {
            if (wanted.includes(field.name) && field.value === value) found.set(field.path, target);
        }
    }
    return found;
}

/** @param {unknown} value @returns {string} The same for equal values, whatever the order of their keys */
function canonical(value) {
    return JSON.stringify(value, (_key, item) => (isObject(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
        : item)) ?? '';
}

/**
 * The body as it is sent, with short texts for the fields only a send can fill in.
 * @param {Record<string, unknown>} baseline
 * @param {ReadonlyMap<string, string>} placeholders
 * @param {BodyChanges} changes
 * @returns {Record<string, unknown>}
 */
export function buildShownBody(baseline, placeholders, { custom, excluded }) {
    /** @type {Record<string, unknown>} */
    const body = {};
    // The backend sorts fields by name; what identifies the request reads better first.
    const first = ['model', ...placeholders.keys(), 'stream'].filter(key => Object.hasOwn(baseline, key));
    for (const key of new Set([...first, ...Object.keys(baseline)])) {
        body[key] = placeholders.get(key) ?? baseline[key];
    }
    Object.assign(body, custom);
    for (const key of excluded) delete body[key];
    return body;
}

/**
 * @param {string} text Edited text of `buildShownBody()`
 * @param {Record<string, unknown>} baseline
 * @param {ReadonlyMap<string, string>} placeholders
 * @param {BodyChanges} changes Changes so far
 * @param {ReadonlyMap<string, FieldType & { omittable?: boolean }>} formFields Fields a control of the form holds, by path
 * @returns {BodyChanges & { form: Map<string, unknown>, errors: BodyError[] }} `form` has the new
 *   values of the form's controls, `undefined` for one to leave out; nothing is to be stored when
 *   there are errors
 */
export function diffBody(text, baseline, placeholders, changes, formFields) {
    const custom = { ...changes.custom };
    const excluded = new Set(changes.excluded);
    /** @type {Map<string, unknown>} */
    const form = new Map();
    /** @type {BodyError[]} */
    const errors = [];
    const result = () => ({ custom, excluded: [...excluded], form, errors });

    /** @type {any} */
    let edited;
    try {
        edited = JSON.parse(text);
    } catch (error) {
        errors.push({ kind: 'syntax', detail: error instanceof Error ? error.message : String(error) });
        return result();
    }
    if (typeof edited !== 'object' || edited === null || Array.isArray(edited)) {
        errors.push({ kind: 'syntax', detail: 'expected an object' });
        return result();
    }

    const shown = buildShownBody(baseline, placeholders, changes);
    for (const key of new Set([...Object.keys(shown), ...Object.keys(edited)])) {
        const has = Object.hasOwn(edited, key);
        let value = edited[key];
        if (has === Object.hasOwn(shown, key) && canonical(value) === canonical(shown[key])) continue;

        const isPlaceholder = placeholders.has(key) && !Object.hasOwn(changes.custom, key);
        if (LOCKED_KEYS.has(key) || isPlaceholder) {
            errors.push({ kind: 'locked', key });
        } else if (!has) {
            const wasCustom = Object.hasOwn(custom, key);
            delete custom[key];
            if (!wasCustom && formFields.get(key)?.omittable) form.set(key, undefined);
            else if (Object.hasOwn(baseline, key)) excluded.add(key);
        } else {
            excluded.delete(key);
            const base = baseline[key];
            if (!Object.hasOwn(custom, key) && isObject(value) && isObject(base)) {
                // A group is stored whole, which would freeze it. What a control holds goes there instead.
                value = { ...value };
                for (const child of Object.keys(base)) {
                    const field = formFields.get(`${key}.${child}`);
                    const holds = Object.hasOwn(value, child) ? field && isValid(value[child], field) : field?.omittable;
                    if (!holds || value[child] === base[child]) continue;
                    form.set(`${key}.${child}`, value[child]);
                    value[child] = base[child];
                }
                // Something else changed too: the group has to be stored as it was written.
                if (canonical(value) !== canonical(base)) value = edited[key];
            }
            const field = Object.hasOwn(custom, key) ? undefined : formFields.get(key);
            if (Object.hasOwn(baseline, key) && canonical(value) === canonical(baseline[key])) {
                delete custom[key];
            } else if (field && isValid(value, field)) {
                form.set(key, value);
            } else {
                custom[key] = value;
            }
        }
    }
    return result();
}
