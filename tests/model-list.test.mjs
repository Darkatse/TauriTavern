import test from 'node:test';
import assert from 'node:assert/strict';

const list = await import('../src/scripts/tauritavern/model-list.js');

const channel = (id, name, models, extra = {}) => ({
    id, name, kind: 'tauritavern.modelTarget', mode: 'cc', api: 'custom', 'api-url': `https://${id}.example/v1`,
    model: models[0], ...(models.length > 1 ? { models } : {}), ...extra,
});

test('api.models lists every saved model and profile without their credentials', () => {
    const settings = {
        modelTargets: [
            channel('relay', 'Relay', ['alpha', 'org/beta:free'], {
                secretRef: { key: 'api_key_custom', id: 'secret' },
                adapterHints: { customIncludeHeaders: 'Authorization: token' },
            }),
            channel('direct', 'Direct', ['gamma']),
        ],
        profiles: [{ id: 'old', name: 'Old', mode: 'tc', api: 'koboldcpp' }],
    };
    list.connectModelList({ settings: () => settings, selected: () => list.resolveModel(settings, 'old'), select: async () => {} });

    assert.deepEqual(list.listModels(), [
        { id: 'modelTarget:direct:gamma', name: 'Direct', type: 'chat', api: 'custom', model: 'gamma', channel: { id: 'direct', name: 'Direct' } },
        { id: 'modelTarget:relay:alpha', name: 'alpha · Relay', type: 'chat', api: 'custom', model: 'alpha', channel: { id: 'relay', name: 'Relay' } },
        { id: 'modelTarget:relay:org/beta:free', name: 'org/beta:free · Relay', type: 'chat', api: 'custom', model: 'org/beta:free', channel: { id: 'relay', name: 'Relay' } },
        { id: 'old', name: 'Old', type: 'text', api: 'koboldcpp', model: '', channel: null },
    ]);
    assert.equal(list.currentModel().id, 'old');
    for (const { id } of list.listModels()) {
        assert.equal(list.asConnectionProfile(list.resolveModel(settings, id)).id, id);
    }
});

test('a saved model ID survives a new model in its channel, and never stands for another model once its own is gone', async () => {
    const settings = { modelTargets: [channel('relay', 'Relay', ['alpha'])], profiles: [] };
    const selected = [];
    list.connectModelList({ settings: () => settings, selected: () => null, select: async id => void selected.push(id) });
    const [{ id }] = list.listModels();

    settings.modelTargets = [channel('relay', 'Relay', ['alpha', 'beta'])];
    assert.equal(list.resolveModel(settings, id).model, 'alpha');
    await list.selectModel('modelTarget:relay:beta');

    settings.modelTargets = [channel('relay', 'Relay', ['beta', 'gamma'])];
    await assert.rejects(list.selectModel(id), /models\.not_found:/);
    assert.ok(list.listModels().some(entry => entry.id === 'modelTarget:relay:beta'));
    assert.deepEqual(selected, ['modelTarget:relay:beta']);
});
