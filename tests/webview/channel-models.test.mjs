import { afterAll, beforeEach, expect, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

const { window, load, startHost, close } = await createFrontend();
await startHost();
const { changeMainAPI, eventSource, event_types } = await load('script.js');
const { document, jQuery: $ } = window;
const hosts = await load('tauri/main/adapters/st/host-availability.js');
hosts.chatCompletionSources.install('all');
hosts.textCompletionTypes.install('all');
const { initOpenAI, oai_settings: live } = await load('scripts/openai.js');
const slashCommands = await load('scripts/slash-commands.js');
slashCommands.initDefaultSlashCommands();
const { installChannelModels } = await load('scripts/extensions/connection-manager/channel-models.js');
initOpenAI();
Object.assign(live, { chat_completion_source: 'custom', custom_url: 'http://localhost:5001/v1' });
$('#main_api').val('openai');
changeMainAPI('openai');

const setModel = model => $('#custom_model_id').val(model).trigger('input');
let reported;
const list = installChannelModels({
    useModel: async model => setModel(model),
    onModelInUse: model => { reported = model; },
    onSourceChanged: () => list.load([]),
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
    setModel('a');
    list.load([]);
});

test('filling the last box adds an empty one without changing the model in use', () => {
    type(1, 'b');
    expect(values()).toEqual(['a', 'b', '']);
    expect(live.custom_model).toBe('a');

    part(1, 'input[type="radio"]')[0].click();
    expect(live.custom_model).toBe('b');
    part(1, 'button')[1].click();
    expect(list.read()).toEqual(['a']);
    expect(live.custom_model).toBe('a');

    type(1, 'c');
    type(0, '');
    expect(list.read()).toEqual(['c']);
    expect(live.custom_model).toBe('c');
});

test('a model set elsewhere replaces a lone model and joins a list of several', () => {
    setModel('x');
    expect(list.read()).toEqual(['x']);
    list.load(['x', 'y']);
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

test('an unsaved list survives a source announcement without a new source', async () => {
    type(1, 'b');
    await eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, live.chat_completion_source);
    expect(list.read()).toEqual(['a', 'b']);
});
