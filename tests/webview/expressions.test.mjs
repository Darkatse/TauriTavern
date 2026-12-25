import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

test('expressions follow the active chat across slow sprite requests and Extras reconnects in a parked drawer', async () => {
    const { window, startHost, load, close, waitUntilComplete } = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(close);
    await startHost();
    const script = await load('script.js');
    const { extension_settings, modules } = await load('scripts/extensions.js');
    const expressions = await load('scripts/extensions/expressions/index.js');
    extension_settings.expressions.api = 1; // Extras, initially disconnected
    extension_settings.expressions.llmPrompt = '';
    const timers = new Set();
    window.setInterval = callback => { timers.add(callback); return callback; };
    window.clearInterval = callback => timers.delete(callback);
    const pending = Promise.withResolvers();
    const requested = Promise.withResolvers();
    const serve = window.fetch;
    const folders = [];
    window.fetch = async (input, init) => {
        const url = new URL(String(input), window.location.href);
        if (url.pathname === '/api/classify/labels') return window.Response.json({ labels: ['joy'] });
        if (url.pathname !== '/api/sprites/get') return serve(input, init);
        const folder = url.searchParams.get('name');
        folders.push(folder);
        if (folder === 'Earlier') {
            requested.resolve();
            return pending.promise;
        }
        return window.Response.json([]);
    };
    await expressions.init();
    expect(timers.size).toBe(0);
    const drawer = window.document.querySelector('#expressions_container');
    drawer.remove();
    const header = drawer.querySelector('#image_list_header_name');
    const rendered = Promise.withResolvers();
    const observer = new window.MutationObserver(() => {
        if (header.textContent === 'Current') rendered.resolve();
    });
    observer.observe(header, { childList: true });
    onTestFinished(() => observer.disconnect());

    async function switchChat(name) {
        script.chat.length = 0;
        script.setCharacterId(undefined);
        if (name) {
            script.setCharacterId(script.characters.push({ name, avatar: name + '.png', chat: name }) - 1);
            script.setCharacterName(name);
            script.chat.push({ name, mes: 'Hello' });
        }
        await script.eventSource.emit(script.event_types.CHAT_CHANGED, name);
    }

    await switchChat('Earlier');
    await requested.promise;
    await switchChat('Current');
    await rendered.promise;
    pending.resolve(window.Response.json([]));
    await waitUntilComplete();
    expect(header.textContent).toBe('Current');
    expect(timers.size).toBe(1);
    const [tick] = timers;
    modules.push('classify');
    await tick();
    await tick();
    expect(folders).toEqual(['Earlier', 'Current', 'Current']);
    expect([...drawer.querySelectorAll('.expression_list_item')].map(row => row.dataset.expression)).toEqual(['joy']);
    extension_settings.expressionOverrides.push({ name: 'Current', path: 'Current/summer' });
    await tick();
    await tick();
    expect(header.textContent).toBe('Current/summer');
    expect(folders).toEqual(['Earlier', 'Current', 'Current', 'Current/summer']);
    await switchChat(undefined);
    expect(timers.size).toBe(0);
    expect(drawer.querySelector('#image_list').children).toHaveLength(0);
});
