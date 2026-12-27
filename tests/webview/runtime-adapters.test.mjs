import { expect, rs, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const { eventSource, event_types } = await importFrontend('scripts/events.js');
const { createEmbeddedRuntimeManager } = await importFrontend('tauri/main/services/embedded-runtime/embedded-runtime-manager.js');
const { installChatEmbeddedRuntimeAdapters } = await importFrontend('tauri/main/adapters/embedded-runtime/chat-embedded-runtime-adapter.js');

const nextLoad = iframe => new Promise(resolve => iframe.addEventListener('load', resolve, { once: true }));

for (const hostClass of ['TH-render', 'xiaobaix-iframe-wrapper']) {
    test(`.${hostClass}: cold recoveries reload only their page and leave the sibling, source UI and message alone`, async () => {
        const emit = rs.spyOn(eventSource, 'emit');
        const chat = document.createElement('div');
        chat.id = 'chat';
        chat.style.cssText = 'height: 250px; overflow: auto';
        const scrollToTarget = () => { chat.scrollTop = chat.scrollHeight; };
        const manager = createEmbeddedRuntimeManager({ root: chat, profile: { name: 'test', maxActiveIframes: 2, rootMargin: '0px' } });
        document.body.append(chat);
        const message = document.createElement('div');
        message.className = 'mes';
        message.setAttribute('mesid', '1');
        chat.append(message);
        const frames = [0, 1, 2].map(index => {
            const host = document.createElement('div');
            host.className = hostClass;
            host.style.cssText = `height: 100px; overflow: hidden; margin-top: ${index ? 50 : 0}px`;
            const iframe = document.createElement('iframe');
            const url = URL.createObjectURL(new Blob(['<input value="initial">'], { type: 'text/html' }));
            // The renderer's source block: JSR keeps it in the wrapper, LWB next to it.
            const source = document.createElement('pre');
            source.style.display = 'none';
            source.dataset.xbFinal = 'true';
            source.dataset.xbHash = `hash-${index}`;
            const frame = { host, iframe, url, source, loads: 0, loaded: nextLoad(iframe) };
            iframe.addEventListener('load', () => frame.loads++);
            iframe.src = url;
            host.append(iframe);
            message.append(host);
            (hostClass === 'TH-render' ? host : message).append(source);
            return frame;
        });
        const register = rs.spyOn(manager, 'register');
        let adapterHandle;
        try {
            await Promise.all(frames.map(frame => frame.loaded));
            scrollToTarget();
            adapterHandle = installChatEmbeddedRuntimeAdapters({ manager });
            expect(register).toHaveBeenCalledTimes(3);
            const [, sibling, target] = frames;
            const siblingWindow = sibling.iframe.contentWindow;
            const siblingDocument = sibling.iframe.contentDocument;
            const siblingOrigin = siblingWindow.performance.timeOrigin;
            siblingDocument.querySelector('input').value = 'keep me';

            for (let cycle = 1; cycle <= 2; cycle++) {
                const removed = new Promise(resolve => {
                    const observer = new MutationObserver(() => {
                        if (!target.iframe.isConnected) {
                            observer.disconnect();
                            resolve();
                        }
                    });
                    observer.observe(target.host, { childList: true });
                });
                chat.scrollTop = 0;
                await removed;
                URL.revokeObjectURL(target.url);
                const loaded = nextLoad(target.iframe);
                scrollToTarget();
                await loaded;

                expect(target.host.querySelector('iframe')).toBe(target.iframe);
                expect(target.loads).toBe(cycle + 1);
                expect(target.iframe.contentDocument.querySelector('input').value).toBe('initial');
                expect(target.source.isConnected).toBe(true);
                expect(target.source.dataset).toMatchObject({ xbFinal: 'true', xbHash: 'hash-2' });
                expect(sibling.iframe.contentWindow).toBe(siblingWindow);
                expect(sibling.iframe.contentDocument).toBe(siblingDocument);
                expect(siblingWindow.performance.timeOrigin).toBe(siblingOrigin);
                expect(sibling.loads).toBe(1);
                expect(siblingDocument.querySelector('input').value).toBe('keep me');
                expect(register).toHaveBeenCalledTimes(3);
            }
            expect(emit.mock.calls.some(([event]) => event === event_types.MESSAGE_UPDATED)).toBe(false);
        } finally {
            adapterHandle?.dispose();
            for (const { host, url } of frames) {
                if (host.dataset.ttRuntimeSlotId) manager.unregister(host.dataset.ttRuntimeSlotId);
                URL.revokeObjectURL(url);
            }
        }
    });
}
