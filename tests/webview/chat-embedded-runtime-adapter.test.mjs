import { afterEach, beforeEach, expect, rs, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const { eventSource, event_types } = await importFrontend('scripts/events.js');
const { createChatDomAdapter } = await importFrontend('tauri/main/adapters/chat-surface/chat-dom-adapter.js');
const { createChatScrollAdapter } = await importFrontend('tauri/main/adapters/chat-surface/chat-scroll-adapter.js');
const { installFrontendSourceHandoff } = await importFrontend('tauri/main/adapters/chat-surface/frontend-source-handoff.js');
const { installChatEmbeddedRuntimeAdapters } = await importFrontend('tauri/main/adapters/embedded-runtime/chat-embedded-runtime-adapter.js');
const { replaceMesTextHtmlPreservingEmbeddedRuntimes } = await importFrontend('tauri/main/adapters/embedded-runtime/message-render-transaction.js');
const { createChatSurfaceController } = await importFrontend('tauri/main/services/chat-surface/chat-surface-controller.js');
const { createChatSurfaceParticipantRegistry } = await importFrontend('tauri/main/services/chat-surface/participant-registry.js');
const { createEmbeddedRuntimeManager } = await importFrontend('tauri/main/services/embedded-runtime/embedded-runtime-manager.js');
const { resolveEmbeddedRuntimeProfile } = await importFrontend('tauri/main/services/embedded-runtime/embedded-runtime-profiles.js');

const FRONTEND_SOURCE_HANDOFF_ATTRIBUTE = 'data-tt-frontend-source-handoff';

beforeEach(() => {
    rs.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
});
const cleanups = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    rs.useRealTimers();
});

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));
const nextLoad = iframe => new Promise(resolve => iframe.addEventListener('load', resolve, { once: true }));
// Intersection observers of one document report together.
async function nextObservation() {
    await new Promise(resolve => {
        const probe = new IntersectionObserver(() => {
            probe.disconnect();
            resolve();
        });
        probe.observe(document.body);
    });
    await nextTask();
}
// Bodies arrive in memory: reading a real Response takes an engine-dependent number of tasks.
const fetched = html => ({ ok: true, blob: async () => new Blob([html], { type: 'text/html' }) });

function createManagerStub() {
    const calls = {
        register: [],
        unregister: [],
        invalidate: [],
    };
    const slots = new Map();

    return {
        calls,
        slots,
        register(slot) {
            calls.register.push(slot.id);
            slots.set(slot.id, slot);
            slot.element.dataset.ttRuntimeSlotId = slot.id;
            return { id: slot.id, unregister: () => this.unregister(slot.id) };
        },
        unregister(id) {
            calls.unregister.push(id);
            slots.delete(id);
        },
        invalidate(id) {
            calls.invalidate.push(id);
        },
    };
}

function createChat() {
    const chat = document.createElement('div');
    chat.id = 'chat';
    document.body.append(chat);
    return chat;
}

function createMessage(mesid) {
    const message = document.createElement('div');
    message.className = 'mes';
    message.setAttribute('mesid', String(mesid));
    const text = document.createElement('div');
    text.className = 'mes_text';
    message.append(text);
    return { message, text };
}

function createJsrWrapper({ orphaned = false } = {}) {
    const wrapper = document.createElement('div');
    wrapper.classList.add('TH-render');

    if (orphaned) {
        const button = document.createElement('div');
        button.classList.add('TH-collapse-code-block-button', 'hidden!');
        wrapper.append(button);
    }

    const iframe = document.createElement('iframe');
    iframe.loading = 'lazy';
    iframe.srcdoc = '<p>runtime</p>';
    wrapper.append(iframe);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = '<html>card</html>';
    pre.append(code);
    wrapper.append(pre);

    return { wrapper, iframe };
}

function createJsrMessage({ mesid = '1', orphaned = false } = {}) {
    const { message, text } = createMessage(mesid);
    const { wrapper, iframe } = createJsrWrapper({ orphaned });
    text.append(wrapper);
    return { message, wrapper, iframe };
}

function createCoveredMessage({ mesid, releaseEvent }) {
    const { message, text } = createMessage(mesid);
    const pre = document.createElement('pre');
    pre.setAttribute(FRONTEND_SOURCE_HANDOFF_ATTRIBUTE, releaseEvent);
    const code = document.createElement('code');
    code.textContent = '<html><body>card</body></html>';
    pre.append(code);
    text.append(pre);

    return { message, pre };
}

test('source handoff follows a late renderer replacement within the captured message root', async () => {
    const chat = createChat();
    const covered = createCoveredMessage({ mesid: '36', releaseEvent: event_types.CHAT_LOADED });
    chat.append(covered.message);
    const handle = installFrontendSourceHandoff(chat);
    let replacementPre = null;
    const lateRenderer = () => {
        const replacement = createCoveredMessage({ mesid: '36', releaseEvent: event_types.CHAT_LOADED });
        covered.message.querySelector('.mes_text').replaceWith(replacement.message.querySelector('.mes_text'));
        replacementPre = replacement.pre;
    };
    try {
        await eventSource.emit(event_types.EXTENSION_SETTINGS_LOADED);
        eventSource.on(event_types.CHAT_LOADED, lateRenderer);

        await eventSource.emit(event_types.CHAT_LOADED);
        expect(replacementPre.getAttribute(FRONTEND_SOURCE_HANDOFF_ATTRIBUTE)).toBe(event_types.CHAT_LOADED);
        rs.advanceTimersToNextFrame();
        expect(replacementPre.getAttribute(FRONTEND_SOURCE_HANDOFF_ATTRIBUTE)).toBeNull();
    } finally {
        eventSource.removeListener(event_types.CHAT_LOADED, lateRenderer);
        handle.dispose();
    }
});

test('chat embedded-runtime adapter restores orphaned TH-render UI and invalidates slot', async () => {
    const chat = createChat();
    const { message, wrapper, iframe } = createJsrMessage({ mesid: '11', orphaned: true });
    chat.append(message);
    const manager = createManagerStub();
    const handle = installChatEmbeddedRuntimeAdapters({ manager });
    const slotId = String(wrapper.dataset.ttRuntimeSlotId || '');
    try {
        expect(slotId).not.toBe('');
        const button = wrapper.querySelector(':scope > .TH-collapse-code-block-button');
        expect(button).not.toBeNull();
        expect(button.classList.contains('hidden!')).toBe(true);

        iframe.remove();
        await nextTask();
        rs.advanceTimersToNextFrame();

        expect(button.classList.contains('hidden!')).toBe(false);
        expect(String(button.textContent || '').trim()).not.toBe('');
        expect(manager.calls.invalidate).toEqual([slotId]);
        expect(manager.calls.unregister).toEqual([]);
    } finally {
        handle.dispose();
    }
});

test('chat embedded-runtime adapter ignores iframe removals initiated by a managed slot', async () => {
    const chat = createChat();
    const { message, wrapper } = createJsrMessage({ mesid: '12' });
    chat.append(message);
    const manager = createManagerStub();
    const handle = installChatEmbeddedRuntimeAdapters({ manager });
    try {
        const slotId = String(wrapper.dataset.ttRuntimeSlotId || '');
        const slot = manager.slots.get(slotId);
        expect(slot).toBeDefined();

        slot.dehydrate('visibility');
        await nextTask();
        rs.advanceTimersToNextFrame();

        expect(wrapper.querySelector('iframe')).toBeNull();
        expect(manager.calls.invalidate).toEqual([]);
        expect(manager.calls.unregister).toEqual([]);
        expect(wrapper.dataset.ttRuntimeSlotId).toBe(slotId);
    } finally {
        handle.dispose();
    }
});

for (const change of ['replacement', 'source attributes']) {
    test(`chat adapter captures the latest ${change} before external removal and ignores the old read`, async () => {
        const oldRead = Promise.withResolvers();
        const newRead = Promise.withResolvers();
        const nativeFetch = window.fetch.bind(window);
        rs.spyOn(window, 'fetch').mockImplementation(url => {
            if (url === 'blob:old') return oldRead.promise;
            if (url === 'blob:new') return newRead.promise;
            return nativeFetch(url);
        });
        const chat = createChat();
        const { message, wrapper, iframe } = createJsrMessage({ orphaned: true });
        iframe.removeAttribute('srcdoc');
        iframe.src = 'blob:old';
        chat.append(message);
        const manager = createEmbeddedRuntimeManager({ profile: {
            name: 'test', maxActiveWeight: 10, maxActiveIframes: 1, maxActiveSlots: 1,
            parkWhenHiddenKinds: [], rootMargin: '0px', threshold: 0,
        } });
        const adapter = installChatEmbeddedRuntimeAdapters({ manager });
        try {
            await nextObservation();
            rs.advanceTimersToNextFrame();
            const current = change === 'replacement' ? document.createElement('iframe') : iframe;
            current.src = 'blob:new';
            if (change === 'replacement') iframe.replaceWith(current);
            await nextTask();
            newRead.resolve(fetched('<p>new</p>'));
            await nextTask();
            oldRead.resolve(fetched('<p>old</p>'));
            await nextTask();
            rs.advanceTimersToNextFrame();

            current.remove();
            await nextTask();
            rs.advanceTimersToNextFrame();
            rs.advanceTimersToNextFrame();
            expect(wrapper.querySelector('iframe')).toBe(current);
            expect(await (await fetch(current.src)).text()).toBe('<p>new</p>');
        } finally {
            manager.unregister(wrapper.dataset.ttRuntimeSlotId);
            adapter.dispose();
        }
    });
}

function setupCards({ height = 100, profile = {} } = {}) {
    const chat = createChat();
    chat.style.cssText = 'height: 300px; overflow: auto';
    let time = 0;
    const manager = createEmbeddedRuntimeManager({ root: chat, now: () => ++time, profile: {
        name: 'test', maxActiveWeight: 0, maxActiveIframes: 3, maxActiveSlots: 0, rootMargin: '0px', threshold: 0, ...profile,
    } });
    cleanups.push(installChatEmbeddedRuntimeAdapters({ manager }).dispose);
    const cards = [];
    const mount = async (count) => {
        for (let i = 0; i < count; i += 1) {
            const { message, text } = createMessage(cards.length);
            const { wrapper, iframe } = createJsrWrapper();
            wrapper.style.cssText = `height: ${height}px; overflow: hidden`;
            chat.append(message);
            text.append(wrapper);
            cards.push({ message, wrapper, iframe });
        }
        // The pages register in a microtask, before the browser can report where they are.
        await null;
    };
    const settle = async () => {
        await nextTask();
        rs.advanceTimersToNextFrame();
    };
    const scrollTo = async (top) => {
        chat.scrollTop = top;
        await nextObservation();
        rs.advanceTimersToNextFrame();
    };
    const live = () => cards.flatMap(({ wrapper, iframe }, index) => wrapper.contains(iframe) ? [index] : []);
    const registered = () => manager.getPerfSnapshot().registered;
    return { chat, cards, mount, settle, scrollTo, live, registered };
}

for (const profileName of ['compat', 'mobile-safe']) {
    test(`${profileName}: a card keeps its state while it is scrolled away`, async () => {
        const { cards, mount, scrollTo } = setupCards({ height: 2000, profile: resolveEmbeddedRuntimeProfile(profileName) });
        await mount(3);
        const { iframe } = cards[0];
        await nextLoad(iframe);
        iframe.contentDocument.body.textContent = 'changed by the reader';
        for (const top of [0, 6000, 0]) await scrollTo(top);
        expect(iframe.contentDocument?.body.textContent).toBe('changed by the reader');
    });
}

test('until the browser reports where pages are, the latest wait in place and displace nobody', async () => {
    const { mount, scrollTo, live } = setupCards({ height: 400 });
    const read = index => scrollTo(index * 400 + 50);
    await mount(8);
    rs.advanceTimersToNextFrame();
    expect(live(), 'no more than a budget can stay').toEqual([5, 6, 7]);
    await read(0);
    expect(live(), 'the report brings back a page in view').toEqual([0, 6, 7]);

    for (const index of [6, 5, 7]) await read(index);
    await mount(1);
    rs.advanceTimersToNextFrame();
    expect(live(), 'a new reply is not taken out of a full budget and put back').toEqual([5, 6, 7, 8]);
    await read(8);
    expect(live()).toEqual([5, 7, 8]);
});

test('a page taken out before it loaded loads once when it is put back', async () => {
    rs.useRealTimers();
    const { chat, cards, mount } = setupCards({ height: 400 });
    await mount(8);
    const { iframe } = cards[0];
    let loads = 0;
    iframe.addEventListener('load', () => { loads += 1; });
    await nextLoad(iframe);
    // A second load would start within two frames and end before this one.
    for (let i = 0; i < 2; i += 1) await new Promise(requestAnimationFrame);
    const later = document.createElement('iframe');
    later.srcdoc = '<p>later</p>';
    chat.before(later);
    await nextLoad(later);
    expect(loads).toBe(1);
});

test('pages scrolled away give way least recently seen first and load again only in view', async () => {
    const { cards, mount, settle, scrollTo, live } = setupCards({ height: 200 });
    await mount(10);
    await scrollTo(1700);
    await scrollTo(1450);
    expect(live(), 'leaving the view alone evicts nothing').toEqual([7, 8, 9]);
    await scrollTo(1250);
    expect(live()).toEqual([6, 7, 8]);
    expect(cards[9].wrapper.querySelector('.tt-runtime-placeholder'), 'nothing to tap where nobody looks').toBeNull();

    // A page loaded off screen measures a wrong height.
    cards[8].message.remove();
    await settle();
    expect(live(), 'free room does not reload a hidden page').toEqual([6, 7]);
    await scrollTo(1500);
    expect(live()).toEqual([6, 7, 9]);
});

test('tapping a paused page loads it although others entered the view before it', async () => {
    const { cards, mount, scrollTo, live } = setupCards({ profile: { rootMargin: '300px 0px' } });
    await mount(20);
    await scrollTo(1700);
    expect(live()).toEqual([17, 18, 19]);
    // Pages 18 and 19 are still within the margin.
    await scrollTo(1500);
    cards[15].wrapper.querySelector('.tt-runtime-placeholder').click();
    rs.advanceTimersToNextFrame();
    expect(live()).toContain(15);
    expect(live()).toHaveLength(3);

    await scrollTo(0);
    await scrollTo(1700);
    expect(live(), 'the tap ended when the page left the view').toEqual([17, 18, 19]);
});

test('a page stays when its message text is rewritten around it', async () => {
    const { cards, mount, settle } = setupCards();
    await mount(1);
    await settle();
    const [{ message, wrapper, iframe }] = cards;
    replaceMesTextHtmlPreservingEmbeddedRuntimes(message, '<p>edited</p><pre><code>&lt;html&gt;card&lt;/html&gt;</code></pre>');
    await settle();
    expect(message.querySelector('.mes_text > .TH-render')).toBe(wrapper);
    expect(wrapper.querySelector('iframe')).toBe(iframe);
});

test('a page is given up once its renderer removes the iframe, and managed again when it returns', async () => {
    const { cards, mount, settle, registered } = setupCards();
    await mount(1);
    await settle();
    const [{ wrapper, iframe }] = cards;
    iframe.remove();
    await settle();
    expect(registered()).toBe(0);
    wrapper.append(iframe);
    await settle();
    expect(registered()).toBe(1);
});

test('an empty iframe is not managed until its renderer has filled it', async () => {
    const { chat, settle, registered } = setupCards();
    const { message, text } = createMessage(0);
    const host = document.createElement('div');
    host.className = 'xiaobaix-iframe-wrapper';
    const iframe = document.createElement('iframe');
    host.append(iframe);
    chat.append(message);
    text.append(host);
    await settle();
    expect(registered()).toBe(0);
    iframe.srcdoc = '<p>card</p>';
    await settle();
    expect(registered()).toBe(1);
});

test('every page is managed again after the chat is reloaded', async () => {
    const { chat, settle, registered } = setupCards();
    const messages = Array.from({ length: 4 }, () => ({ mes: '' }));
    const surface = createChatSurfaceController({
        getMessages: () => messages,
        materializeMessage: ({ messageId }) => createMessage(messageId).message,
        domAdapter: createChatDomAdapter({ root: chat, onUnauthorizedMutation: (error) => { throw error; } }),
        scrollAdapter: createChatScrollAdapter(chat),
        participantRegistry: createChatSurfaceParticipantRegistry(),
    });
    const render = async () => {
        surface.reconcile({ indices: [...messages.keys()] });
        for (const text of chat.querySelectorAll('.mes_text')) text.append(createJsrWrapper().wrapper);
        await settle();
    };
    await render();
    surface.resetEpoch();
    await render();
    expect(registered()).toBe(4);
});
