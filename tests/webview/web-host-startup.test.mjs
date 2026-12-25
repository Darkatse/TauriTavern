import { expect, onTestFinished, test } from '@rstest/core';
// Fails when a command the browser host does not map, or an ST request the fixture does not serve,
// breaks startup: add it in src/tauri/web-host/ (docs/CurrentState/WebHost.md).
import { captureBrowserErrors, createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

for (const identity of [HOSTS.windows, HOSTS.android]) {
    test(`Web Host starts the ${identity.kind} app and opens its character chat`, async () => {
        const { window, fixture, load, startHost, close } = await createFrontend({ identity });
        const readSettings = () => JSON.parse(JSON.parse(fixture.backend.handle({
            method: 'POST', url: '/api/settings/get', headers: {}, body: '{}',
        }).body).settings);
        // Settings that lost amount_gen keep starting and save its default (#391).
        const legacy = readSettings();
        const original = legacy.power_user;
        delete legacy.amount_gen;
        fixture.backend.handle({ method: 'POST', url: '/api/settings/save', headers: {}, body: JSON.stringify(legacy) });
        const { errors, failed } = captureBrowserErrors(window);
        let settingsInvokeCount = 0;
        const originalInvoke = window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke = (command, args, options) => {
            if (command === 'get_sillytavern_settings') settingsInvokeCount += 1;
            return originalInvoke(command, args, options);
        };
        try {
            await startHost();
            await load('script.js');
            const { eventSource, event_types } = (await load('scripts/events.js'));
            const ready = new Promise(resolve => eventSource.once(event_types.APP_READY, resolve));
            const extensionsLoaded = new Promise(resolve => eventSource.once(event_types.EXTENSION_SETTINGS_LOADED, resolve));
            const settingsSaved = new Promise(resolve => eventSource.once(event_types.SETTINGS_UPDATED, resolve));
            const loreLoaded = new Promise(resolve => eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, ({ characterLore }) => {
                if (characterLore.length) resolve(characterLore);
            }));
            window.jQuery.holdReady(false);
            const [, lore] = await Promise.race([Promise.all([ready, loreLoaded, settingsSaved, extensionsLoaded]), failed]);
            expect(window.document.querySelector('#chat .mes_text').textContent).toMatch(/A chat loaded through Web Host/);
            expect(window.document.getElementById('extensions_details').classList.contains('warning')).toBe(false);
            expect(window.webHostFixtureActivated).toBe(true);
            expect(lore[0].content).toBe('Review lore loaded.');
            expect(settingsInvokeCount).toBe(1);
            const saved = readSettings();
            expect(saved.amount_gen).toBe(80);
            expect(saved.power_user.personas).toEqual(original.personas);
            expect(saved.power_user.persona_descriptions).toEqual(original.persona_descriptions);
            expect(errors).toEqual([]);
        } finally {
            close();
        }
    });
}

test('Web Host distinguishes a missing chat from an empty chat file', async () => {
    const { window, fixture, load, close } = await createFrontend();
    onTestFinished(close);
    const handle = fixture.backend.handle.bind(fixture.backend);
    let payload = {};
    fixture.backend.handle = request => request.url === '/api/chats/get'
        ? { status: 200, headers: {}, body: JSON.stringify(payload) }
        : handle(request);
    const { loadCharacterChatPayload } = (await load('scripts/tauri/chat/transport.js'));
    const target = { avatarUrl: 'Review.png', fileName: 'missing' };
    expect((await loadCharacterChatPayload({ ...target, allowNotFound: true })).length).toBe(0);
    await expect(loadCharacterChatPayload(target)).rejects.toSatisfy(error => {
        expect(error.NotFound).toMatch(/Review\/missing/);
        return true;
    });
    payload = [];
    expect((await loadCharacterChatPayload(target)).length).toBe(0);
});

test('group auto mode schedules only the selected chat and never polls with an empty delay', async () => {
    const { window, load, startHost, close } = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(close);
    // Reuse the fixture's persisted conversation for both group selections.
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (command, args, options) => {
        if (command === 'update_group') return Promise.resolve(args.dto);
        if (command === 'open_chat_payload_jsonl' && args.target.kind === 'group') {
            args = { ...args, target: { kind: 'character', characterId: 'Review', fileName: 'review-chat' } };
        }
        return invoke(command, args, options);
    };
    await startHost();
    const { eventSource, event_types } = await load('script.js');
    const groups = await load('scripts/group-chats.js');
    const ready = new Promise(resolve => eventSource.once(event_types.APP_READY, resolve));
    window.jQuery.holdReady(false);
    await ready;
    groups.applyGroupsSnapshot([137, 73].map(seconds => ({
        id: String(seconds), name: 'Group ' + seconds, members: ['Review.png'], disabled_members: [],
        chat_id: 'chat-' + seconds, chats: ['chat-' + seconds], auto_mode_delay: seconds,
    })));
    const open = seconds => groups.openGroupById(String(seconds), { chatId: 'chat-' + seconds });
    const timers = new Map();
    const schedule = window.setInterval.bind(window);
    const cancel = window.clearInterval.bind(window);
    window.setInterval = (callback, delay, ...args) => {
        const id = schedule(callback, delay, ...args);
        timers.set(id, delay);
        return id;
    };
    window.clearInterval = id => { timers.delete(id); cancel(id); };
    const enabled = value => window.$('#rm_group_automode').prop('checked', value).trigger('input');
    const delay = window.$('#rm_group_automode_delay');
    expect(await open(137)).toBe(true);
    expect([...timers.values()]).toEqual([]);
    enabled(true);
    expect([...timers.values()]).toEqual([137000]);
    for (const invalid of ['', '0', '-1', '1.5', '1000']) {
        delay.val(invalid).trigger('input').triggerHandler('blur');
        expect(delay.val()).toBe('137');
        expect([...timers.values()]).toEqual([137000]);
    }
    delay.val(23).trigger('input');
    expect([...timers.values()]).toEqual([23000]);
    expect(await open(73)).toBe(true);
    expect([...timers.values()]).toEqual([73000]);
    window.$('#send_textarea').triggerHandler('keyup');
    expect(timers.size).toBe(0);
    enabled(true);
    await eventSource.emit(event_types.GENERATION_STOPPED);
    expect(timers.size).toBe(0);
    enabled(true);
    enabled(false);
    expect(timers.size).toBe(0);
    enabled(true);
    groups.resetSelectedGroup();
    expect(timers.size).toBe(0);
});

test('removing a plugin translation key does not interrupt later updates in the same batch', async () => {
    const { window, load, startHost, close } = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(close);
    await startHost();
    await load('script.js');
    const { initLocales, addLocaleData, getCurrentLocale } = await load('scripts/i18n.js');
    await initLocales();
    addLocaleData(getCurrentLocale(), { fixtureHeading: 'Translated' });

    const label = window.document.createElement('span');
    const button = window.document.createElement('button');
    label.dataset.i18n = 'fixtureHeading';
    window.document.body.append(label, button);
    await Promise.resolve();
    expect(label.textContent).toBe('Translated');
    delete label.dataset.i18n;
    label.textContent = 'Custom';
    button.dataset.i18n = '[title]fixtureHeading';
    await Promise.resolve();
    expect(label.textContent).toBe('Custom');
    expect(button.title).toBe('Translated');
});
