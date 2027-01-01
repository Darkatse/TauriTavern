import assert from 'node:assert/strict';
import test from 'node:test';
import { buildShownBody, diffBody, findFormFields } from '../src/scripts/tauri/generation-params/request-body.js';

const baseline = { model: 'm', messages: [{ role: 'user', content: 'probe' }], stream: true, temperature: 1, max_tokens: 300, stop: ['a'] };
const placeholders = new Map([['messages', '《chat》']]);
const formFields = new Map([['temperature', { type: 'number', min: 0, max: 2 }]]);
const none = { custom: {}, excluded: [] };
const edit = (change, changes = none) => {
    const body = buildShownBody(baseline, placeholders, changes);
    change(body);
    return diffBody(JSON.stringify(body), baseline, placeholders, changes, formFields);
};

test('only differences from the baseline are stored, and form values go to the form', () => {
    const { custom, excluded, form, errors } = edit((body) => {
        body.temperature = 0.5;
        body.thinking = { type: 'enabled' };
        body.max_tokens = 900;
        delete body.stop;
    });
    assert.deepEqual(custom, { thinking: { type: 'enabled' }, max_tokens: 900 });
    assert.deepEqual(excluded, ['stop']);
    assert.deepEqual([...form], [['temperature', 0.5]]);
    assert.deepEqual(errors, []);
    assert.deepEqual(edit(() => {}).custom, {});
});

test('going back to the baseline drops the stored change', () => {
    const changes = { custom: { temperature: 3, top_k: 5 }, excluded: ['stop', 'tools'] };
    const { custom, excluded, form } = edit((body) => {
        body.temperature = 1;
        body.stop = ['a'];
        delete body.top_k;
    }, changes);
    assert.deepEqual(custom, {});
    // A field this body does not have stays excluded for the requests that do.
    assert.deepEqual(excluded, ['tools']);
    assert.equal(form.size, 0);
});

test('fields the app fills in or depends on cannot be changed', () => {
    const { errors } = edit((body) => {
        body.model = 'other';
        delete body.messages;
    });
    assert.deepEqual(errors, [{ kind: 'locked', key: 'model' }, { kind: 'locked', key: 'messages' }]);
});

test('a control inside a group keeps the group following the form', () => {
    const body = { generationConfig: { temperature: 1, topP: 0.9, thinkingConfig: { includeThoughts: true } } };
    const number = { type: 'number', min: 0, max: 2, omittable: true };
    const fields = findFormFields(body, [
        { names: ['temperature'], value: 1, target: number },
        { names: ['top_p'], value: 0.9, target: number },
        { names: ['top_k'], value: 1, target: number },
    ]);
    assert.deepEqual([...fields.keys()], ['generationConfig.temperature', 'generationConfig.topP']);

    const diff = config => diffBody(JSON.stringify({ generationConfig: config }), body, new Map(), none, fields);
    const both = diff({ temperature: 0.5, topP: 0.8, thinkingConfig: { includeThoughts: true } });
    assert.deepEqual([...both.form], [['generationConfig.temperature', 0.5], ['generationConfig.topP', 0.8]]);
    assert.deepEqual(both.custom, {});

    const removed = diff({ temperature: 1, thinkingConfig: { includeThoughts: true } });
    assert.deepEqual([...removed.form], [['generationConfig.topP', undefined]]);
    assert.deepEqual(removed.custom, {});

    // The group is replaced whole, so it carries the new temperature as well.
    const mixed = diff({ temperature: 0.5, topP: 0.9, thinkingConfig: { thinkingBudget: 100 } });
    assert.deepEqual(mixed.custom, { generationConfig: { temperature: 0.5, topP: 0.9, thinkingConfig: { thinkingBudget: 100 } } });
});
