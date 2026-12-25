import { afterAll, beforeEach, expect, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const { window, load: loadModule, startHost, close } = await createFrontend();
await startHost();
const { changeMainAPI, eventSource, event_types } = await loadModule('script.js');
const { document, jQuery: $ } = window;
const hosts = await loadModule('tauri/main/adapters/st/host-availability.js');
hosts.chatCompletionSources.install('all');
hosts.textCompletionTypes.install('all');
const { initOpenAI, oai_settings: live } = await loadModule('scripts/openai.js');
const { Popup } = await loadModule('scripts/popup.js');
const slashCommands = await loadModule('scripts/slash-commands.js');
slashCommands.initDefaultSlashCommands();
const { installChannelModels } = await loadModule('scripts/extensions/connection-manager/channel-models.js');
initOpenAI();
Object.assign(live, { chat_completion_source: 'custom', custom_url: 'http://localhost:5001/v1' });
$('#main_api').val('openai');
changeMainAPI('openai');

const setModel = model => $('#custom_model_id').val(model).trigger('input');
let reported;
let accepts;
let stored;
let saving;
const list = installChannelModels({
    useModel: async model => setModel(model),
    onModelInUse: model => { reported = model; },
    onSourceChanged: () => list.load([], null),
});
/** Shows a saved list whose changes are stored. */
const load = models => list.load(models, async (edited) => {
    if (accepts) stored.push(edited);
    await saving;
    return accepts;
});
afterAll(close);

const boxes = () => [...document.querySelectorAll('.tt-channel-model > .text_pole')];
const values = () => boxes().map(box => box.value);
const part = (index, selector) => boxes()[index].parentElement.querySelectorAll(selector);

function type(index, value) {
    const box = boxes()[index];
    box.value = value;
    box.dispatchEvent(new window.Event('input', { bubbles: true }));
    box.dispatchEvent(new window.Event('change', { bubbles: true }));
}

beforeEach(() => {
    accepts = true;
    stored = [];
    saving = null;
    setModel('a');
    list.load([], null);
});

test('filling the last box adds an empty one without changing the model in use', () => {
    type(1, 'b');
    expect(values()).toEqual(['a', 'b', '']);
    expect(live.custom_model).toBe('a');

    part(1, 'input[type="radio"]')[0].click();
    expect(live.custom_model).toBe('b');
    part(1, 'button')[2].click();
    expect(list.read()).toEqual(['a']);
    expect(live.custom_model).toBe('a');

    type(1, 'c');
    type(0, '');
    expect(list.read()).toEqual(['c']);
    expect(live.custom_model).toBe('c');
});

test('a model set elsewhere replaces a lone draft and joins a saved list', () => {
    setModel('x');
    expect(list.read()).toEqual(['x']);
    load(['x']);
    setModel('y');
    expect(list.read()).toEqual(['x', 'y']);
    load(['x', 'y']);
    setModel('z');
    expect(list.read()).toEqual(['x', 'y', 'z']);
    expect(reported).toBe('z');
});

test('offered models are read after the connection attempt has ended, without duplicates', async () => {
    const real = window.fetch;
    window.fetch = async (url, options) => String(url).includes('/chat-completions/status')
        ? window.Response.json({ data: [{ id: 'a' }, { id: 'c' }] })
        : real(url, options);
    type(1, 'typed');
    document.querySelector('.tt-channel-toolbar button').click();
    await expect.poll(values).toEqual(['a', 'typed', 'c', '']);
    window.fetch = real;
});

test('an endpoint that sends no list does not offer the models of the one before', async () => {
    const real = window.fetch;
    let answers = true;
    window.fetch = async (url, options) => {
        if (!String(url).includes('/chat-completions/status')) return real(url, options);
        return answers ? window.Response.json({ data: [{ id: 'a' }, { id: 'c' }] }) : new window.Response('', { status: 502 });
    };
    const pullAll = document.querySelector('.tt-channel-toolbar button');
    pullAll.click();
    await expect.poll(values).toEqual(['a', 'c', '']);
    load(['a']);
    answers = false;
    pullAll.click();
    await expect.poll(() => document.querySelector('#tt_channel_models > small').textContent).toContain('No models received');
    expect(values()).toEqual(['a', '']);

    // Whichever setting holds the endpoint, the picker asks the new one.
    answers = true;
    let asked = 0;
    const answering = window.fetch;
    window.fetch = (url, options) => { asked += String(url).includes('/chat-completions/status'); return answering(url, options); };
    const reopenPicker = async () => {
        load(['a']);
        part(0, 'button')[0].click();
        await expect.poll(() => document.querySelector('.tt-channel-picker')).not.toBeNull();
    };
    await reopenPicker();
    await reopenPicker();
    expect(asked).toBe(1);
    live.azure_base_url = 'https://other.test';
    await reopenPicker();
    expect(asked).toBe(2);
    window.fetch = real;
});

test('an unsaved list survives a source announcement without a new source', async () => {
    type(1, 'b');
    await eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, live.chat_completion_source);
    expect(list.read()).toEqual(['a', 'b']);
});

test('a model is tested with its own name while another one stays in use', async () => {
    const real = window.fetch;
    const requested = [];
    window.fetch = async (url, options) => {
        if (!String(url).includes('/chat-completions/generate')) return real(url, options);
        requested.push(JSON.parse(options.body).model);
        return window.Response.json({ choices: [{ message: { content: 'Hello' } }] });
    };
    type(1, 'b');
    const button = part(1, '.tt-channel-test')[0];
    button.click();
    expect(button.disabled).toBe(true);
    await expect.poll(() => button.disabled).toBe(false);
    window.fetch = real;
    expect(requested).toEqual(['b']);
    expect(live.custom_model).toBe('a');
});

test('what the user changes is stored at once, and a list that is not taken stays a draft', async () => {
    const hint = () => document.querySelector('#tt_channel_models > small').textContent;
    type(1, 'draft');
    expect(stored).toEqual([]);
    await expect.poll(hint).toContain('Save above');
    load(['a']);
    type(1, 'b');
    await expect.poll(() => stored).toEqual([['a', 'b']]);
    part(0, 'button')[2].click();
    await expect.poll(() => stored.at(-1)).toEqual(['b']);

    // A model set elsewhere is not an edit of the list.
    load(['a', 'b']);
    stored = [];
    setModel('z');
    expect(stored).toEqual([]);

    accepts = false;
    type(boxes().length - 1, 'c');
    await expect.poll(hint).toContain('Save above');
    accepts = true;
    type(boxes().length - 1, 'd');
    // Nor is it stored with one, until the user saves the connection or takes it over.
    await expect.poll(() => stored).toEqual([['a', 'b', 'c', 'd']]);
    expect(list.read()).toEqual(['a', 'b', 'z', 'c', 'd']);
    document.querySelector('.tt-channel-toolbar .fa-trash-can').closest('button').click();
    await Popup.util.popups[0].completeAffirmative();
    await expect.poll(() => stored.at(-1)).toEqual(['z']);
});

test('the models are offered right after a new key was entered', async () => {
    const real = window.fetch;
    let secrets = {};
    window.fetch = async (url, options) => {
        if (url === '/api/secrets/write') {
            secrets = { api_key_custom: [{ id: 'new', value: '***', label: '', active: true }] };
            return window.Response.json({ id: 'new' });
        }
        if (url === '/api/secrets/read') return window.Response.json(secrets);
        return String(url).includes('/chat-completions/status') ? window.Response.json({ data: [{ id: 'c' }] }) : real(url, options);
    };
    $('#api_key_custom').val('entered');
    document.querySelector('.tt-channel-toolbar button').click();
    await expect.poll(values).toEqual(['a', 'c', '']);
    window.fetch = real;
});

test('undoing an edit while it is being saved is stored too', async () => {
    load(['a']);
    let finish;
    saving = new Promise((resolve) => { finish = resolve; });
    type(1, 'b');
    await expect.poll(() => stored).toEqual([['a', 'b']]);
    part(1, '.tt-channel-remove')[0].click();
    await expect.poll(() => stored).toEqual([['a', 'b'], ['a']]);

    // Nor does an edit get lost when another channel is shown before that save ends.
    type(1, 'c');
    load(['x']);
    await expect.poll(() => stored.at(-1)).toEqual(['a', 'c']);

    // Nor does that save, when it fails, touch the list shown by then.
    accepts = false;
    load(['a']);
    type(1, 'b');
    load(['a', 'b']);
    finish();
    await saving;
    await new Promise((resolve) => { setTimeout(resolve); });
    accepts = true;
    part(1, '.tt-channel-remove')[0].click();
    await expect.poll(() => stored.at(-1)).toEqual(['a']);
});

test('after two saves in a row fail, the edits are still unsaved', async () => {
    load(['a']);
    let finish;
    saving = new Promise((resolve) => { finish = resolve; });
    accepts = false;
    type(1, 'b');
    type(2, 'c');
    finish();
    await saving;
    await new Promise((resolve) => { setTimeout(resolve); });
    accepts = true;
    part(2, '.tt-channel-remove')[0].click();
    await expect.poll(() => stored.at(-1)).toEqual(['a', 'b']);
});
