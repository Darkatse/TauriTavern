import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

async function promptFixture({ beforeWrite, afterRead, beforeRemove } = {}) {
    const { window, load, fixture, startHost, waitUntilComplete, close } = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(close);
    await startHost();
    const { localforage } = await load('lib.js');
    const createInstance = localforage.createInstance.bind(localforage);
    const storage = new Map();
    const firstWrite = Promise.withResolvers();
    const release = Promise.withResolvers();
    localforage.createInstance = options => options.name === 'SillyTavern_Prompts' ? {
        async getItem(key) {
            const value = structuredClone(storage.get(key) ?? null);
            if (afterRead) await afterRead(key);
            return value;
        },
        keys: async () => Array.from(storage.keys()),
        async removeItem(key) {
            if (beforeRemove) await beforeRemove(key);
            storage.delete(key);
        },
        clear: async () => storage.clear(),
        async setItem(key, value) {
            if (beforeWrite) await beforeWrite(key);
            if (!storage.size) {
                firstWrite.resolve();
                await release.promise;
            }
            storage.set(key, structuredClone(value));
            return value;
        },
    } : createInstance(options);
    const main = await load('script.js');
    const prompts = await load('scripts/itemized-prompts.js');
    const idle = [];
    window.requestIdleCallback = callback => idle.push(callback);
    function runIdle() {
        for (const callback of idle.splice(0)) callback({ timeRemaining: () => 0 });
    }
    return { prompts, main, storage, firstWrite, release, runIdle, waitUntilComplete, window, load, chatFiles: fixture.chatFiles };
}

test('a prompt queued during a slow idle write reaches storage without a later chat save', async () => {
    const { prompts, storage, firstWrite, release, runIdle, waitUntilComplete } = await promptFixture();
    await prompts.loadItemizedPrompts('busy');
    const newer = { mesId: 8, rawPrompt: ['new prompt'] };
    const older = { mesId: 4, rawPrompt: ['prior prompt'] };
    prompts.upsertItemizedPromptRecord(newer);
    runIdle();
    await firstWrite.promise;
    prompts.upsertItemizedPromptRecord(older);
    runIdle();
    release.resolve();
    await waitUntilComplete();
    runIdle();
    await waitUntilComplete();
    runIdle();
    await waitUntilComplete();

    const index = storage.get('tt_prompts_index:busy');
    expect(index?.map(entry => entry.mesId)).toEqual([4, 8]);
    expect(index.map(entry => storage.get('tt_prompts_record:busy:' + entry.recordId))).toEqual([older, newer]);
});

test('switching chats during a write cannot change the source of a save or branch', async () => {
    const { prompts, storage, firstWrite, release } = await promptFixture();
    await prompts.loadItemizedPrompts('original');
    const record = { mesId: 10, rawPrompt: ['original prompt'] };
    prompts.upsertItemizedPromptRecord(record);
    const saving = prompts.saveItemizedPrompts('original');
    await firstWrite.promise;
    const branching = prompts.saveItemizedPrompts('branch');
    await prompts.loadItemizedPrompts('other');
    prompts.upsertItemizedPromptRecord({ mesId: 20, rawPrompt: ['different prompt'] });
    release.resolve();
    await Promise.all([saving, branching]);
    for (const id of ['original', 'branch']) {
        const index = storage.get('tt_prompts_index:' + id);
        expect(index?.map(entry => entry.mesId)).toEqual([10]);
        expect(storage.get('tt_prompts_record:' + id + ':' + index[0].recordId)).toEqual(record);
    }
});

async function startChat({ window, load, release }) {
    release.resolve();
    const { eventSource, event_types } = await load('scripts/events.js');
    const ready = new Promise(resolve => eventSource.once(event_types.APP_READY, resolve));
    window.jQuery.holdReady(false);
    await ready;
}

test('a queued chat save cannot replace a newer prompt index with an older snapshot', async () => {
    const fixture = await promptFixture();
    await startChat(fixture);
    const { prompts, main, storage } = fixture;
    const chatId = main.getCurrentChatId();
    const blocked = Promise.withResolvers();
    const prior = main.enqueueChatSave(() => blocked.promise);
    prompts.upsertItemizedPromptRecord({ mesId: 10, rawPrompt: ['first'] });
    const saving = main.saveChatConditional();
    prompts.upsertItemizedPromptRecord({ mesId: 11, rawPrompt: ['second'] });
    blocked.resolve();
    await Promise.all([prior, saving]);
    const index = storage.get('tt_prompts_index:' + chatId);
    expect(index?.map(entry => entry.mesId)).toEqual([10, 11]);
});

for (const source of ['pending', 'stored']) {
    test('a text edit of a ' + source + ' prompt cannot overwrite a newer generation', async () => {
        const reading = Promise.withResolvers();
        const finishRead = Promise.withResolvers();
        const { prompts, storage, release } = await promptFixture({
            afterRead(key) {
                if (key.startsWith('tt_prompts_record:chat:')) {
                    reading.resolve();
                    return finishRead.promise;
                }
            },
        });
        release.resolve();
        await prompts.loadItemizedPrompts('chat');
        prompts.upsertItemizedPromptRecord({ mesId: 1, rawPrompt: 'old', presetName: 'old preset' });
        if (source === 'stored') await prompts.saveItemizedPrompts('chat');
        const editing = prompts.replaceItemizedPromptText(1, 'edit');
        if (source === 'stored') await reading.promise;
        const newer = { mesId: 1, rawPrompt: 'new', presetName: 'new preset' };
        prompts.upsertItemizedPromptRecord(newer);
        // The competing write can finish and leave the pending queue before the old read returns.
        if (source === 'stored') await prompts.saveItemizedPrompts('chat');
        finishRead.resolve();
        await editing;
        await prompts.saveItemizedPrompts('chat');
        const [{ recordId }] = storage.get('tt_prompts_index:chat');
        expect(storage.get('tt_prompts_record:chat:' + recordId)).toEqual(newer);
        await prompts.replaceItemizedPromptText(1, 'latest edit');
        await prompts.saveItemizedPrompts('chat');
        expect(storage.get('tt_prompts_record:chat:' + recordId)).toEqual({ ...newer, rawPrompt: 'latest edit' });
    });
}

for (const action of ['checkpoint', 'branch']) {
    test('a ' + action + ' copies only the prompts of its saved history and preserves the source', async () => {
        const fixture = await promptFixture();
        await startChat(fixture);
        const { main, prompts, storage, load, chatFiles } = fixture;
        const source = main.getCurrentChatId();
        main.chat.push({ ...main.chat[0], mes: 'Later message', extra: {} });
        prompts.upsertItemizedPromptRecord({ mesId: 0, rawPrompt: 'first' });
        prompts.upsertItemizedPromptRecord({ mesId: 1, rawPrompt: 'later' });
        await prompts.saveItemizedPrompts(source, { maxMesId: 0 });
        expect(storage.get('tt_prompts_index:' + source).map(entry => entry.mesId)).toEqual([0, 1]);
        await main.saveChatConditional();
        const { createNewBookmark, branchChat } = await load('scripts/bookmarks.js');
        const target = action === 'checkpoint' ? await createNewBookmark(0, { forceName: 'checkpoint' }) : await branchChat(0);
        expect(chatFiles.get(target).split('\n')).toHaveLength(2); // Header and first message.
        const original = storage.get('tt_prompts_index:' + source);
        expect(original.map(entry => entry.mesId)).toEqual([0, 1]);
        expect(storage.get('tt_prompts_index:' + target)).toEqual([original[0]]);
        expect(storage.get('tt_prompts_record:' + target + ':' + original[0].recordId).rawPrompt).toBe('first');
        expect(storage.has('tt_prompts_record:' + target + ':' + original[1].recordId)).toBe(false);
        expect(storage.get('tt_prompts_record:' + source + ':' + original[1].recordId).rawPrompt).toBe('later');
    });
}

for (const kind of ['record', 'index']) {
    test('a queued save recovers a failed idle prompt ' + kind + ' write', async () => {
        let failed = false;
        const { prompts, storage, release, runIdle, waitUntilComplete } = await promptFixture({
            beforeWrite(key) {
                if (!failed && key.startsWith('tt_prompts_' + kind + ':')) {
                    failed = true;
                    throw new Error('Temporary write failure');
                }
            },
        });
        release.resolve();
        await prompts.loadItemizedPrompts('busy');
        const record = { mesId: 10, rawPrompt: ['keep this'] };
        prompts.upsertItemizedPromptRecord(record);
        const gate = Promise.withResolvers();
        const saving = prompts.saveItemizedPrompts('busy', { enqueue: task => gate.promise.then(task) });
        runIdle();
        await waitUntilComplete();
        runIdle();
        await waitUntilComplete();
        expect(failed).toBe(true);
        gate.resolve();
        await saving;
        const index = storage.get('tt_prompts_index:busy');
        expect(index?.map(entry => entry.mesId)).toEqual([10]);
        expect(storage.get('tt_prompts_record:busy:' + index[0].recordId)).toEqual(record);
    });
}

test('persistent storage failure stops idle retries without announcing a successful save', async () => {
    let attempts = 0;
    const { prompts, load, release, runIdle, waitUntilComplete, storage } = await promptFixture({
        beforeWrite(key) {
            if (key.startsWith('tt_prompts_record:full:')) {
                attempts++;
                throw new Error('Storage full');
            }
        },
    });
    release.resolve();
    const { eventSource, event_types } = await load('scripts/events.js');
    const saved = [];
    eventSource.on(event_types.ITEMIZED_PROMPTS_SAVED, event => saved.push(event.chatId));
    await prompts.loadItemizedPrompts('full');
    prompts.upsertItemizedPromptRecord({ mesId: 10, rawPrompt: ['cannot store'] });
    const gate = Promise.withResolvers();
    const saving = prompts.saveItemizedPrompts('full', { enqueue: task => gate.promise.then(task) });
    runIdle();
    await waitUntilComplete();
    gate.resolve();
    await saving;
    runIdle();
    await waitUntilComplete();
    expect(storage.has('tt_prompts_index:full')).toBe(false);
    expect(saved).toEqual([]);
    expect(attempts).toBe(2);
    await prompts.loadItemizedPrompts('healthy');
    prompts.upsertItemizedPromptRecord({ mesId: 12, rawPrompt: ['another chat'] });
    await prompts.saveItemizedPrompts('healthy');
    expect(saved).toEqual(['healthy']);
    expect(attempts).toBe(2);
});

test('a branch never advertises a prompt deleted before it could be copied', async () => {
    const { prompts, storage, release } = await promptFixture();
    release.resolve();
    await prompts.loadItemizedPrompts('source');
    prompts.upsertItemizedPromptRecord({ mesId: 10, rawPrompt: ['removed'] });
    prompts.upsertItemizedPromptRecord({ mesId: 11, rawPrompt: ['retained'] });
    await prompts.saveItemizedPrompts('source');
    const gate = Promise.withResolvers();
    const saving = prompts.saveItemizedPrompts('branch', { enqueue: task => gate.promise.then(task) });
    prompts.deleteItemizedPromptForMessage(10);
    gate.resolve();
    await saving;
    const index = storage.get('tt_prompts_index:branch');
    expect(index.map(entry => entry.mesId)).toEqual([11]);
    expect(storage.get('tt_prompts_record:branch:' + index[0].recordId).rawPrompt).toEqual(['retained']);
});

test('truncating a sparse chat retires old records in batches without deleting a new reply at the same position', async () => {
    const removing = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const removed = [];
    const { prompts, storage, firstWrite, release, runIdle } = await promptFixture({
        beforeRemove(key) {
            removed.push(key);
            removing.resolve();
            return resume.promise;
        },
    });
    await prompts.loadItemizedPrompts('main');
    prompts.upsertItemizedPromptRecord({ mesId: 6, rawPrompt: 'write in progress' });
    runIdle();
    await firstWrite.promise;
    for (let id = 0; id < 64; id += 2) {
        if (id !== 6) prompts.upsertItemizedPromptRecord({ mesId: id, rawPrompt: 'old ' + id });
    }
    const previous = prompts.captureItemizedPromptsSaveSnapshot('main');
    prompts.truncateItemizedPrompts(5);
    expect(prompts.itemizedPrompts).toEqual(previous.slice(0, 3));
    expect(prompts.hasItemizedPromptForMessage(6)).toBe(false);
    await prompts.loadItemizedPrompts('other');
    prompts.upsertItemizedPromptRecord({ mesId: 6, rawPrompt: 'other reply' });
    await prompts.loadItemizedPrompts('main');
    expect(prompts.itemizedPrompts).toEqual(previous.slice(0, 3));
    prompts.upsertItemizedPromptRecord({ mesId: 6, rawPrompt: 'new reply' });
    const branch = prompts.saveItemizedPrompts('branch');
    release.resolve();
    await removing.promise;
    expect(removed.length).toBeLessThan(previous.length - 3);
    expect(storage.get('tt_prompts_index:main').map(entry => entry.mesId)).toEqual([0, 2, 4, 6]);
    resume.resolve();
    await branch;

    for (const { recordId } of previous.slice(3)) {
        expect(storage.has('tt_prompts_record:main:' + recordId)).toBe(false);
    }
    for (const chatId of ['main', 'branch', 'other']) {
        const index = storage.get('tt_prompts_index:' + chatId);
        const records = index.map(entry => storage.get('tt_prompts_record:' + chatId + ':' + entry.recordId).rawPrompt);
        expect(records).toEqual(chatId === 'other' ? ['other reply'] : ['old 0', 'old 2', 'old 4', 'new reply']);
    }
});

test('a failed truncation keeps all prompts named by the previous durable index', async () => {
    let fail = false;
    const { prompts, storage, release } = await promptFixture({
        beforeWrite(key) {
            if (fail && key === 'tt_prompts_index:main') throw new Error('storage full');
        },
    });
    release.resolve();
    await prompts.loadItemizedPrompts('main');
    prompts.upsertItemizedPromptRecord({ mesId: 3, rawPrompt: 'recoverable' });
    await prompts.saveItemizedPrompts('main');
    fail = true;
    prompts.truncateItemizedPrompts(0);
    await prompts.saveItemizedPrompts('main');
    await prompts.loadItemizedPrompts('main');
    const [entry] = prompts.itemizedPrompts;
    expect(entry.mesId).toBe(3);
    expect(storage.get('tt_prompts_record:main:' + entry.recordId).rawPrompt).toBe('recoverable');
});

test('inspecting moved and shifted prompts follows the index, including on a reopened branch', async () => {
    const { prompts, release, load, storage } = await promptFixture();
    release.resolve();
    const { Popup } = await load('scripts/popup.js');
    const shown = [];
    Popup.prototype.show = async function () {
        shown.push({ text: this.content.textContent, diff: this.dlg.querySelector('#diffPrevPrompt').style.display !== 'none' });
    };
    await prompts.loadItemizedPrompts('main:original');
    for (const id of [0, 1, 2, 3]) {
        prompts.upsertItemizedPromptRecord({ mesId: id, presetName: 'preset-' + id, rawPrompt: 'prompt-' + id, tokenizer: 'test' });
    }
    await prompts.saveItemizedPrompts('main:original');
    prompts.deleteItemizedPromptForMessage(1);
    await prompts.promptItemize(prompts.itemizedPrompts, 1);
    await prompts.promptItemize(prompts.itemizedPrompts, 2);
    prompts.swapItemizedPrompts(0, 2);
    await prompts.saveItemizedPrompts('main');
    await prompts.loadItemizedPrompts('main');
    await prompts.promptItemize(prompts.itemizedPrompts, 0);
    await prompts.promptItemize(prompts.itemizedPrompts, 2);
    expect(shown).toHaveLength(4);
    expect(shown.map(view => view.diff)).toEqual([true, true, false, true]);
    [2, 3, 3, 0].forEach((id, index) => expect(shown[index].text).toContain('preset-' + id));
    await prompts.deleteItemizedPrompts('main');
    const source = storage.get('tt_prompts_index:main:original');
    expect(source.map(entry => storage.get('tt_prompts_record:main:original:' + entry.recordId).mesId)).toEqual([3, 2, 0]);
});

test('switching chats during an inspector read never mixes prompts from the two chats', async () => {
    const reading = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const reads = [];
    const { prompts, release } = await promptFixture({
        afterRead(key) {
            if (!key.startsWith('tt_prompts_record:')) return;
            reads.push(key);
            reading.resolve();
            return resume.promise;
        },
    });
    release.resolve();
    await prompts.loadItemizedPrompts('first');
    prompts.upsertItemizedPromptRecord({ mesId: 2, rawPrompt: 'first' });
    await prompts.saveItemizedPrompts('first');
    const opening = prompts.promptItemize(prompts.itemizedPrompts, 2);
    await reading.promise;
    await prompts.loadItemizedPrompts('second');
    prompts.upsertItemizedPromptRecord({ mesId: 1, rawPrompt: 'second' });
    await prompts.saveItemizedPrompts('second');
    resume.resolve();
    expect(await opening).toBeNull();
    expect(reads).toHaveLength(1);
});

test('deleting the source after idle persistence cancels queued saves without replacing an existing branch', async () => {
    const { prompts, release, storage, runIdle, waitUntilComplete, load } = await promptFixture();
    release.resolve();
    await prompts.loadItemizedPrompts('target');
    prompts.upsertItemizedPromptRecord({ mesId: 9, rawPrompt: 'keep' });
    await prompts.saveItemizedPrompts('target');
    const target = storage.get('tt_prompts_index:target');
    await prompts.loadItemizedPrompts('source');
    prompts.upsertItemizedPromptRecord({ mesId: 1, rawPrompt: 'old' });
    const { eventSource, event_types } = await load('scripts/events.js');
    const saved = [];
    eventSource.on(event_types.ITEMIZED_PROMPTS_SAVED, event => saved.push(event.chatId));
    const gate = Promise.withResolvers();
    const enqueue = task => gate.promise.then(task);
    const saving = prompts.saveItemizedPrompts('source', { enqueue });
    const branching = prompts.saveItemizedPrompts('target', { enqueue });
    runIdle();
    await waitUntilComplete();
    runIdle();
    await waitUntilComplete();
    expect(storage.has('tt_prompts_index:source')).toBe(true);
    await prompts.deleteItemizedPrompts('source');
    gate.resolve();
    await Promise.all([saving, branching]);
    expect(saved).toEqual([]);
    expect(storage.has('tt_prompts_index:source')).toBe(false);
    expect(storage.get('tt_prompts_index:target')).toEqual(target);
    expect(storage.get('tt_prompts_record:target:' + target[0].recordId).rawPrompt).toBe('keep');
});

test('clearing the inspector waits for an in-flight branch so it cannot repopulate storage', async () => {
    const copying = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const { prompts, release, storage } = await promptFixture({
        beforeWrite(key) {
            if (key.startsWith('tt_prompts_record:target:')) {
                copying.resolve();
                return resume.promise;
            }
        },
    });
    release.resolve();
    await prompts.loadItemizedPrompts('source');
    prompts.upsertItemizedPromptRecord({ mesId: 1, rawPrompt: 'old' });
    const branching = prompts.saveItemizedPrompts('target');
    await copying.promise;
    const clearing = prompts.clearItemizedPrompts();
    resume.resolve();
    await Promise.all([branching, clearing]);
    expect(storage.size).toBe(0);
});
