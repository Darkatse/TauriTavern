import { installHostIdentity } from './helpers/host-identity.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyPersonaSnapshot,
    bindScriptSource,
    captureSettingsSaveState,
    isSettingsConflictError,
    saveSettingsSnapshot,
} from '../src/scripts/tauri/setting/settings-persistence.js';

test.beforeEach(t => t.after(installHostIdentity()));

const revision = { token: 'loaded' };
const originalFetch = globalThis.fetch;

test.afterEach(() => {
    globalThis.fetch = originalFetch;
});

test('unchanged script bytes stay native across edits during save, duplicate ids, removal and conflict', async t => {
    const previous = globalThis.window;
    t.after(() => {
        if (previous === undefined) delete globalThis.window;
        else globalThis.window = previous;
    });
    const raw = JSON.stringify('🌏' + 'a'.repeat(32_000) + '\ud800');
    const key = 'a'.repeat(32);
    const reference = { key, byteLength: Buffer.byteLength(raw) };
    let reads = 0;
    let released = false;
    let value = JSON.parse(raw);
    const script = {
        id: 'same', name: 'original', enabled: false,
        get content() { reads++; return value; },
        set content(next) { value = next; detach(); },
    };
    const detach = bindScriptSource(script, reference, () => { released = true; });
    const other = { id: 'same', content: key };
    const scripts = [other, script, script];
    const payload = { extension_settings: { scripts } };
    captureSettingsSaveState(payload, revision);
    const next = { token: 'next' };
    let captured;
    let conflict = true;
    let session = [];
    let uploaded = 0;
    const invoke = async (command, args, options) => {
        switch (command) {
            case 'begin_settings_commit':
                assert.deepEqual(args.expectedRevision, revision);
                session = [];
                return { sessionId: 'commit', maxFrameBytes: 32 };
            case 'append_settings_commit_chunk':
                assert.equal(Number(options.headers.offset), Buffer.concat(session).length);
                uploaded += args.length;
                session.push(args);
                return Buffer.concat(session).length;
            case 'append_settings_commit_script':
                assert.equal(args.key, key);
                assert.equal(released, false);
                assert.equal(args.offset, Buffer.concat(session).length);
                session.push(Buffer.from(raw));
                return args.offset + reference.byteLength;
            case 'finish_settings_commit':
                if (conflict) throw { Conflict: 'changed' };
                assert.equal(args.expectedSize, Buffer.concat(session).length);
                captured = JSON.parse(Buffer.concat(session)).extension_settings.scripts;
                return { tauritavern_settings_revision: next };
            default: throw new Error(command);
        }
    };
    globalThis.window = { __TAURI__: { core: { invoke } } };
    await assert.rejects(saveSettingsSnapshot(payload, {}), isSettingsConflictError);
    assert.equal(released, false);
    conflict = false;
    script.name = 'renamed';
    const saving = saveSettingsSnapshot(payload, {});
    script.content = 'edited';
    scripts.splice(1, 1);
    await saving;
    assert.equal(reads, 0);
    assert.ok(uploaded < 1_024);
    assert.equal(released, true);
    assert.equal(captured.length, 3);
    assert.deepEqual(captured[0], other);
    assert.equal(captured[1].name, 'renamed');
    assert.equal(captured[1].content, JSON.parse(raw));
    assert.deepEqual(captured[1], captured[2]);
    globalThis.fetch = async (_url, { headers, body }) => {
        assert.deepEqual(JSON.parse(headers.get('X-TauriTavern-Settings-Revision')), next);
        captured = JSON.parse(body).extension_settings.scripts;
        return Response.json({ tauritavern_settings_revision: next });
    };
    await saveSettingsSnapshot(payload, {});
    assert.equal(captured.length, 2);
    assert.equal(captured[1].content, 'edited');
});

test('an extension wrapping fetch after startup sees the complete settings even for native script sources', async () => {
    const script = { get content() { return 'original'; } };
    const settings = { extension_settings: { scripts: [script] } };
    bindScriptSource(script, { key: 'b'.repeat(32), byteLength: 10 }, () => {});
    captureSettingsSaveState(settings, revision);
    let intercepted;
    globalThis.fetch = async (url, init) => {
        assert.equal(url, '/api/settings/save');
        intercepted = JSON.parse(init.body).extension_settings.scripts;
        return Response.json({ tauritavern_settings_revision: revision });
    };
    await saveSettingsSnapshot(settings, {});
    assert.deepEqual(intercepted, [{ content: 'original' }]);
});

test('edits made during a save belong to the next snapshot and revision', async () => {
    const settings = { extension_settings: { history: ['before'] } };
    captureSettingsSaveState(settings, revision);
    const next = { token: 'saved' };
    const acknowledgement = Promise.withResolvers();
    const requests = [];
    globalThis.fetch = (_url, init) => {
        requests.push({
            body: JSON.parse(init.body),
            revision: JSON.parse(init.headers.get('X-TauriTavern-Settings-Revision')),
        });
        return requests.length === 1
            ? acknowledgement.promise
            : Promise.resolve(Response.json({ tauritavern_settings_revision: next }));
    };

    const saving = saveSettingsSnapshot(settings, {});
    settings.extension_settings.history.push('during');
    acknowledgement.resolve(Response.json({ tauritavern_settings_revision: next }));
    await saving;
    await saveSettingsSnapshot(settings, {});

    assert.deepEqual(requests[0].body.extension_settings.history, ['before']);
    assert.deepEqual(requests[1].body.extension_settings.history, ['before', 'during']);
    assert.deepEqual(requests.map(request => request.revision), [revision, next]);
});

test('Persona refreshes preserve pending edits and partial saves retry only failed cards', async () => {
    const settings = { power_user: { personas: { local: 'Before', remote: 'Remote', failed: 'Before' } } };
    captureSettingsSaveState(settings, revision);
    settings.power_user.personas.local = 'Edited';
    settings.power_user.personas.failed = 'Retry';
    applyPersonaSnapshot(settings.power_user, {
        local: { name: 'Before' }, remote: { name: 'Synced' }, failed: { name: 'Before' },
    });
    assert.equal(settings.power_user.personas.local, 'Edited');
    assert.equal(settings.power_user.personas.remote, 'Synced');

    const requests = [];
    globalThis.fetch = async (_url, init) => {
        requests.push(JSON.parse(init.body));
        if (requests.length === 1) {
            applyPersonaSnapshot(settings.power_user, {
                local: { name: 'Edited' }, failed: { name: 'Before' }, arrived: { name: 'New' },
            });
            return Response.json({ tauritavern_settings_revision: revision, persona_errors: { failed: 'Unavailable' } });
        }
        return Response.json({ tauritavern_settings_revision: revision });
    };
    const result = await saveSettingsSnapshot(settings, {});
    assert.equal(result.personaErrors.failed, 'Unavailable');
    await saveSettingsSnapshot(settings, {});
    assert.deepEqual(requests[0].power_user.personas, { local: 'Edited', failed: 'Retry' });
    assert.deepEqual(requests[1].power_user.personas, { failed: 'Retry' });
    applyPersonaSnapshot(settings.power_user, {});
    assert.deepEqual(settings.power_user.personas, {});
});
