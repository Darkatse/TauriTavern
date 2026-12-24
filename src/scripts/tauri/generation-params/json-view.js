// @ts-check

/**
 * Pure JSON <-> parameter mapping. No DOM, no settings access.
 *
 * Wire shape: one object of all parameters. A present catalog key means the
 * parameter is active with that value; an absent one means removed. Toggles
 * therefore only ever serialize as `true`. Everything else is a custom
 * parameter, sent as it is.
 *
 * @typedef {{ type: 'number', min?: number, max?: number } | { type: 'string', options: string[] } | { type: 'text' } | { type: 'boolean' }} FieldType
 * @typedef {{ kind: 'syntax', detail: string } | { kind: 'invalid', key: string }} ParseError
 */

/**
 * @param {Iterable<{ key: string, active: boolean, value: unknown }>} items
 * @param {Record<string, unknown>} custom Custom parameters; they win over a catalog key
 * @returns {string}
 */
export function serializeParams(items, custom) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const { key, active, value } of items) {
        if (active) out[key] = value;
    }
    return JSON.stringify({ ...out, ...custom }, null, 2);
}

/**
 * A catalog key with a value its control cannot hold is a custom parameter too: the text is the
 * final word, and the provider judges the value.
 * @param {string} text
 * @param {ReadonlyMap<string, FieldType>} schema
 * @param {Record<string, unknown>} [current] Custom parameters so far; their keys stay custom
 * @returns {{ values: Map<string, unknown>, custom: Record<string, unknown>, errors: ParseError[] }}
 */
export function parseParams(text, schema, current = {}) {
    /** @type {ParseError[]} */
    const errors = [];
    /** @type {unknown} */
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        return { values: new Map(), custom: {}, errors: [{ kind: 'syntax', detail: error instanceof Error ? error.message : String(error) }] };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { values: new Map(), custom: {}, errors: [{ kind: 'syntax', detail: 'expected an object' }] };
    }

    const values = new Map();
    /** @type {Record<string, unknown>} */
    const custom = {};
    for (const [key, value] of Object.entries(parsed)) {
        const field = schema.get(key);
        if (!field || Object.hasOwn(current, key)) {
            custom[key] = value;
        } else if (isValid(value, field)) {
            values.set(key, value);
        } else if (field.type === 'boolean' || field.type === 'text') {
            // These drive the prompt or the app, not a field of the request.
            errors.push({ kind: 'invalid', key });
        } else {
            custom[key] = value;
        }
    }
    return { values, custom, errors };
}

/**
 * @param {unknown} value
 * @param {FieldType} field
 */
export function isValid(value, field) {
    switch (field.type) {
        case 'boolean': return typeof value === 'boolean';
        case 'text': return typeof value === 'string';
        case 'string': return typeof value === 'string' && field.options.includes(value);
        case 'number': return typeof value === 'number' && Number.isFinite(value)
            && (field.min === undefined || value >= field.min)
            && (field.max === undefined || value <= field.max);
    }
}
