import assert from 'node:assert/strict';
import test from 'node:test';
import { parseParams, serializeParams } from '../src/scripts/tauri/generation-params/json-view.js';

const schema = new Map([
    ['temperature', { type: 'number', min: 0, max: 2 }],
    ['top_k', { type: 'number', min: 0 }],
    ['reasoning_effort', { type: 'string', options: ['auto', 'low', 'high'] }],
    ['function_calling', { type: 'boolean' }],
]);

test('what the form cannot hold is a custom parameter, except switches and prompt text', () => {
    const { values, custom, errors } = parseParams(
        '{"temperature": 5, "thinking": {"type": "enabled"}, "top_k": 3, "reasoning_effort": "ultra", "function_calling": "yes"}',
        schema,
    );
    assert.deepEqual([...values], [['top_k', 3]]);
    assert.deepEqual(custom, { temperature: 5, thinking: { type: 'enabled' }, reasoning_effort: 'ultra' });
    assert.deepEqual(errors, [{ kind: 'invalid', key: 'function_calling' }]);
});

test('a custom parameter wins over the form and stays custom', () => {
    const current = { temperature: 0.7 };
    const text = serializeParams([{ key: 'temperature', active: true, value: 1 }, { key: 'top_k', active: false, value: 3 }], current);
    assert.deepEqual(JSON.parse(text), { temperature: 0.7 });
    const { values, custom } = parseParams(text, schema, current);
    assert.equal(values.size, 0);
    assert.deepEqual(custom, current);
});

test('untouched values are not written back, and only removed ones are turned off', () => {
    const before = '{"temperature": 0.755, "top_k": 3, "reasoning_effort": "low"}';
    const { values, removed, custom } = parseParams('{"temperature": 0.755, "top_k": 5}', schema, {}, before);
    assert.deepEqual([...values], [['top_k', 5]]);
    assert.deepEqual(removed, ['reasoning_effort']);
    assert.deepEqual(custom, {});
});

test('malformed input is a syntax error, not a partial apply', () => {
    for (const text of ['{', '[]', '42', 'null']) {
        const { values, errors } = parseParams(text, schema);
        assert.equal(values.size, 0);
        assert.equal(errors.length, 1);
        assert.equal(errors[0].kind, 'syntax');
    }
});
