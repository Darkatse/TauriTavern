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
 * @param {string} text
 * @returns {{ value: Record<string, unknown> } | { error: { kind: 'syntax', detail: string } }}
 */
export function parseObject(text) {
    try {
        const value = JSON.parse(text);
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return { value };
        return { error: { kind: 'syntax', detail: 'expected an object' } };
    } catch (error) {
        return { error: { kind: 'syntax', detail: error instanceof Error ? error.message : String(error) } };
    }
}

/**
 * A catalog key with a value its control cannot hold is a custom parameter too: the text is the
 * final word, and the provider judges the value.
 *
 * Only what differs from `before` is reported for the form, so untouched values keep following the
 * preset and the model.
 * @param {string} text
 * @param {ReadonlyMap<string, FieldType>} schema
 * @param {Record<string, unknown>} [current] Custom parameters so far; their keys stay custom
 * @param {string} [before] The text before the edit
 * @returns {{ values: Map<string, unknown>, removed: string[], custom: Record<string, unknown>, errors: ParseError[] }}
 */
export function parseParams(text, schema, current = {}, before = '{}') {
    /** @type {ParseError[]} */
    const errors = [];
    const result = parseObject(text);
    if ('error' in result) return { values: new Map(), removed: [], custom: {}, errors: [result.error] };
    const parsed = result.value;

    const shown = JSON.parse(before);
    const values = new Map();
    /** @type {Record<string, unknown>} */
    const custom = {};
    for (const [key, value] of Object.entries(parsed)) {
        const field = schema.get(key);
        if (!field || Object.hasOwn(current, key)) {
            custom[key] = value;
        } else if (Object.hasOwn(shown, key) && JSON.stringify(shown[key]) === JSON.stringify(value)) {
            continue;
        } else if (isValid(value, field)) {
            values.set(key, value);
        } else if (field.type === 'boolean' || field.type === 'text') {
            // These drive the prompt or the app, not a field of the request.
            errors.push({ kind: 'invalid', key });
        } else {
            custom[key] = value;
        }
    }
    const removed = Object.keys(shown).filter(key => schema.has(key) && !Object.hasOwn(parsed, key));
    return { values, removed, custom, errors };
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
