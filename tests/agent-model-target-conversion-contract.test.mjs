import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function importConversion() {
    return import(pathToFileURL(path.join(
        REPO_ROOT,
        'src/scripts/tauritavern/agent/model-target-llm-connection.js',
    )));
}

function sampleTarget(overrides = {}) {
    return {
        schemaVersion: 1,
        kind: 'tauritavern.modelTarget',
        id: 'Writer Target',
        mode: 'cc',
        name: 'Writer model',
        api: 'custom_claude_messages',
        model: 'claude-3-7-sonnet',
        'api-url': 'https://example.test/v1',
        secretRef: {
            key: 'api_key_custom',
            id: 'secret-custom',
            labelSnapshot: 'Custom key',
        },
        ...overrides,
    };
}

test('Agent model target conversion binds a Profile to the channel and its model', async () => {
    const {
        findModelTargetForBinding,
        modelBindingFromTarget,
        modelTargetConnectionRef,
    } = await importConversion();
    const target = sampleTarget();

    assert.equal(modelTargetConnectionRef(target), 'model-target-writer-target');
    assert.deepEqual(modelBindingFromTarget(target), {
        mode: 'connectionRef',
        connectionRef: 'model-target-writer-target',
        modelId: 'claude-3-7-sonnet',
    });
    assert.equal(findModelTargetForBinding([target], {
        mode: 'connectionRef',
        connectionRef: 'model-target-writer-target',
        modelId: 'claude-3-7-sonnet',
    }), target);
});

test('Agent model target conversion rejects lossy or invalid targets', async () => {
    const {
        modelBindingFromTarget,
        modelTargetConnectionRef,
    } = await importConversion();

    assert.throws(
        () => modelBindingFromTarget(sampleTarget({ mode: 'tc' })),
        /is not a chat-completion target/,
    );
    assert.throws(
        () => modelBindingFromTarget(sampleTarget({ secretRef: { key: 'api_key_custom', id: '' } })),
        /invalid secret reference/,
    );
    assert.throws(
        () => modelTargetConnectionRef({ id: 'x'.repeat(129) }),
        /too long/,
    );
});

test('A channel with several models is listed once per model and bound by connection and model', async () => {
    const { listSavedModelTargets, findModelTargetForBinding, modelBindingFromTarget, modelTargetKey } = await importConversion();
    const channel = sampleTarget({ id: 'relay', name: 'Relay', model: 'a', models: ['a', 'vendor/b:free'] });
    const single = sampleTarget({ id: 'single', name: 'Single', model: 'a' });
    const listed = listSavedModelTargets({ extensionSettings: { connectionManager: { modelTargets: [single, channel] } } });

    assert.deepEqual(listed.map(target => [target.id, target.model]), [['relay', 'a'], ['relay', 'vendor/b:free'], ['single', 'a']]);
    assert.equal(new Set(listed.map(modelTargetKey)).size, 3);
    assert.equal(new Set(listed.slice(0, 2).map(target => modelBindingFromTarget(target).connectionRef)).size, 1);
    for (const target of listed) {
        assert.equal(findModelTargetForBinding(listed, modelBindingFromTarget(target)), target);
    }
});
