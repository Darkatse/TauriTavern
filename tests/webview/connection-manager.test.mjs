import { afterAll, beforeEach, expect, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const { window, load, startHost, waitUntilComplete, close } = await createFrontend();
await startHost();
const { changeMainAPI, eventSource, event_types, getSettings } = await load('script.js');
const { document, jQuery: $ } = window;
const hosts = await load('tauri/main/adapters/st/host-availability.js');
hosts.chatCompletionSources.install('all');
hosts.textCompletionTypes.install('all');
const { initOpenAI, oai_settings: live } = await load('scripts/openai.js');
const { extension_settings } = await load('scripts/extensions.js');
const { Popup } = await load('scripts/popup.js');
const { currentModel, listModels, selectModel } = await load('scripts/tauritavern/model-list.js');
(await load('scripts/slash-commands.js')).initDefaultSlashCommands();
await (await load('scripts/secrets.js')).initSecrets();
initOpenAI();
$('#main_api').val('openai');
changeMainAPI('openai');

let canSave;
/** What the backend, and so the Agents, have. */
let stored;
const real = window.fetch;
window.fetch = async (url, options) => {
    if (url === '/api/settings/get') return window.Response.json({ result: 'file not find' });
    if (url === '/api/settings/save') {
        if (!canSave) return new window.Response('disk full', { status: 500 });
        stored = JSON.parse(options.body).extension_settings.connectionManager.modelTargets;
        return window.Response.json({ tauritavern_settings_revision: 'next' });
    }
    return String(url).startsWith('/api/') ? window.Response.json({ data: [{ id: 'a' }] }) : real(url, options);
};
await getSettings();
(await load('scripts/tauri/setting/settings-persistence.js')).captureSettingsSaveState({}, 'loaded');
await (await load('scripts/extensions/connection-manager/index.js')).init();
const manager = extension_settings.connectionManager;
const updated = [];
eventSource.on(event_types.MODEL_TARGET_UPDATED, (before, after) => { updated.push([before.name, after.name]); });
afterAll(async () => {
    await waitUntilComplete();
    close();
});

const channel = (name, model) => ({
    id: name, kind: 'tauritavern.modelTarget', schemaVersion: 1, name, mode: 'cc', api: 'custom',
    'custom-api-format': 'openai_compat', 'api-url': `http://${name}.test/v1`, model,
});
const click = id => document.getElementById(id).click();
const offered = () => listModels().map(({ channel, model }) => `${channel.name}/${model}`);
const boxes = () => [...document.querySelectorAll('.tt-channel-model > .text_pole')];

function type(index, value) {
    const box = boxes()[index];
    box.value = value;
    box.dispatchEvent(new window.Event('input', { bubbles: true }));
    box.dispatchEvent(new window.Event('change', { bubbles: true }));
}

/** Runs an action whose save is refused, and waits until the user was told. */
async function refused(action) {
    canSave = false;
    const { error } = window.toastr;
    const titles = [];
    window.toastr.error = (_message, title) => { titles.push(title); };
    action();
    await expect.poll(() => titles).toContainEqual(expect.stringMatching(/^(Could not save the model list|The connections were not changed)$/));
    window.toastr.error = error;
    canSave = true;
}

beforeEach(async () => {
    canSave = true;
    updated.length = 0;
    manager.profiles.splice(0);
    manager.modelTargets = [channel('one', 'a'), channel('two', 'x')];
    await selectModel(listModels().find(entry => entry.model === 'a').id);
    stored = null;
});

test('channels that could not be stored are neither offered nor lost', async () => {
    await refused(() => type(1, 'b'));
    expect(offered()).toEqual(['one/a', 'two/x']);
    expect(updated).toEqual([]);

    Popup.show.confirm = async () => true;
    await refused(() => click('delete_connection_profile'));
    expect(offered()).toEqual(['one/a', 'two/x']);
    expect(currentModel().channel.name).toBe('one');

    Popup.show.input = async () => 'copy';
    await refused(() => click('create_connection_profile'));
    expect(offered()).toEqual(['one/a', 'two/x']);
    expect(currentModel().channel.name).toBe('one');

    click('delete_connection_profile');
    await expect.poll(offered).toEqual(['two/x']);
    await expect.poll(() => stored?.map(({ name }) => name)).toEqual(['two']);
});

test('edits made while an earlier one is being stored are kept', async () => {
    type(1, 'b');
    type(2, 'c');
    await expect.poll(() => stored?.[0].models).toEqual(['a', 'b', 'c']);
    expect(offered()).toEqual(['one/a', 'one/b', 'one/c', 'two/x']);
});

test('selecting none stops the profile being applied', async () => {
    manager.profiles.push({ id: 'p', name: 'P', mode: 'cc', api: 'custom', 'custom-api-format': 'openai_compat', 'api-url': 'http://profile.test/v1', model: 'm', exclude: [] });
    const applied = selectModel('p');
    const cleared = selectModel(null);
    await expect(applied).rejects.toThrow();
    await cleared;
    expect(live.custom_url).toBe('http://one.test/v1');
    expect(currentModel()).toBeNull();
});

test('a profile whose key is gone is not reported as applied', async () => {
    manager.profiles.push({ id: 'p', name: 'P', mode: 'cc', api: 'custom', model: 'm', 'secret-id': 'gone', exclude: [] });
    await expect(selectModel('p')).rejects.toThrow('secret-id');
});
