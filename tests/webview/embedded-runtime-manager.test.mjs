import { afterEach, expect, rs, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';
import { nextObservation } from '../helpers/observation.mjs';

const { createManagedIframeSlot } = await importFrontend('tauri/main/adapters/embedded-runtime/managed-iframe-slot.js');
const { createEmbeddedRuntimeManager } = await importFrontend('tauri/main/services/embedded-runtime/embedded-runtime-manager.js');

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

const cleanups = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    rs.useRealTimers();
});

function setupManagedIframes() {
    rs.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const root = document.createElement('div');
    root.style.cssText = 'position: relative; height: 100px; overflow: auto';
    const space = document.createElement('div');
    space.style.height = '2000px';
    root.append(space);
    document.body.append(root);
    const manager = createEmbeddedRuntimeManager({ root, profile: { name: 'test', maxActiveIframes: 1, rootMargin: '0px' } });
    const ids = [];
    cleanups.push(() => {
        for (const id of ids) manager.unregister(id);
    });
    const create = (id, attributes) => {
        const host = document.createElement('div');
        host.style.cssText = `position: absolute; top: ${ids.length * 300}px; height: 100px; overflow: hidden`;
        const iframe = document.createElement('iframe');
        Object.assign(iframe, attributes);
        host.append(iframe);
        root.append(host);
        manager.register(createManagedIframeSlot({ id, host, onSourceSettled: () => manager.invalidate(id) }));
        ids.push(id);
        return { host, iframe };
    };
    const scrollTo = async (top) => {
        root.scrollTop = top;
        await nextObservation();
        rs.advanceTimersToNextFrame();
    };
    const show = id => scrollTo(ids.indexOf(id) * 300);
    const showNone = () => scrollTo(1500);
    const active = () => manager.getPerfSnapshot().active;
    return { manager, create, show, showNone, active };
}

// Bodies arrive in memory: reading a real Response takes an engine-dependent number of tasks.
const fetched = html => ({ ok: true, blob: async () => new Blob([html], { type: 'text/html' }) });

function deferSourceRead() {
    const read = Promise.withResolvers();
    rs.spyOn(window, 'fetch').mockImplementation(() => read.promise);
    return read;
}

async function setupHandoff() {
    const context = setupManagedIframes();
    const read = deferSourceRead();
    const b = context.create('b', { srcdoc: '<p>replacement</p>' });
    const a = context.create('a', { src: 'blob:pending' });
    await context.show('a');
    await context.show('b');
    return { ...context, read, a, b };
}

for (const returned of [false, true]) {
    test(`a page gives up its place once its source is captured, unless back in view: returned=${returned}`, async () => {
        const { show, active, read, a, b } = await setupHandoff();
        expect(a.host.querySelector('iframe'), 'capture must precede eviction').toBe(a.iframe);
        expect(b.host.querySelector('iframe')).toBeNull();
        expect(active()).toBe(1);

        if (returned) await show('a');
        read.resolve(fetched('<p>original</p>'));
        await nextTask();
        expect(a.host.querySelector('iframe'), 'source completion must not mutate DOM').toBe(a.iframe);
        rs.advanceTimersToNextFrame();
        expect(a.host.querySelector('iframe')).toBe(returned ? a.iframe : null);
        expect(b.host.querySelector('iframe')).toBe(returned ? null : b.iframe);
        expect(active()).toBe(1);
    });
}

for (const visible of [false, true]) {
    test(`an externally removed page is recovered only if still in view: visible=${visible}`, async () => {
        const { manager, create, show, showNone, active } = setupManagedIframes();
        const read = deferSourceRead();
        const { host, iframe } = create('a', { src: 'blob:pending' });
        await show('a');
        iframe.remove();
        manager.invalidate('a');
        rs.advanceTimersToNextFrame();
        expect(active(), 'pending recovery is not active').toBe(0);

        if (!visible) await showNone();
        read.resolve(fetched('<p>original</p>'));
        await nextTask();
        expect(host.querySelector('iframe')).toBeNull();
        rs.advanceTimersToNextFrame();
        expect(host.querySelector('iframe')).toBe(visible ? iframe : null);
        expect(active()).toBe(visible ? 1 : 0);
    });
}

test('a disposed page is not resurrected when its source read completes', async () => {
    const { manager, create, show, active } = setupManagedIframes();
    const read = deferSourceRead();
    const { host } = create('a', { src: 'blob:pending' });
    await show('a');
    manager.unregister('a');
    read.resolve(fetched('<p>original</p>'));
    await nextTask();
    rs.advanceTimersToNextFrame();
    expect(host.children.length).toBe(0);
    expect(active()).toBe(0);
});

for (const [failure, finishRead] of [
    ['rejected fetch', read => read.reject(new Error('source unavailable'))],
    ['HTTP error', read => read.resolve({ ok: false, status: 404 })],
]) {
    test(`an unrecoverable live page keeps its place until disposal: ${failure}`, async () => {
        const { manager, active, read, a, b } = await setupHandoff();
        rs.spyOn(console, 'warn').mockImplementation(() => {});
        finishRead(read);
        await nextTask();
        rs.advanceTimersToNextFrame();
        expect(a.host.querySelector('iframe')).toBe(a.iframe);
        expect(b.host.querySelector('iframe')).toBeNull();
        expect(active()).toBe(1);

        manager.unregister('a');
        rs.advanceTimersToNextFrame();
        expect(a.host.querySelector('iframe')).toBeNull();
        expect(b.host.querySelector('iframe')).toBe(b.iframe);
        expect(active()).toBe(1);
    });
}

test('a page that cannot load yet, or at all, does not displace a healthy one', async () => {
    const { manager, create, show, active } = setupManagedIframes();
    const read = deferSourceRead();
    rs.spyOn(console, 'warn').mockImplementation(() => {});
    const healthy = create('b', { srcdoc: '<input value="initial">' });
    let loads = 0;
    const loaded = new Promise(resolve => healthy.iframe.addEventListener('load', () => resolve(++loads)));
    await loaded;
    const healthyDocument = healthy.iframe.contentDocument;
    healthyDocument.querySelector('input').value = 'kept';
    const expectHealthyResident = () => {
        expect(healthy.host.querySelector('iframe')).toBe(healthy.iframe);
        expect(healthy.iframe.contentDocument).toBe(healthyDocument);
        expect(healthyDocument.querySelector('input').value).toBe('kept');
        expect(loads).toBe(1);
        expect(active()).toBe(1);
    };
    await show('b');
    const missing = create('a', { src: 'blob:pending' });
    missing.iframe.remove();
    manager.invalidate('a');
    await show('a');
    expectHealthyResident();
    expect(missing.host.querySelector('iframe')).toBeNull();

    read.reject(new Error('source unavailable'));
    await nextTask();
    rs.advanceTimersToNextFrame();
    expectHealthyResident();
    expect(missing.host.querySelector('iframe')).toBeNull();
    const placeholder = missing.host.querySelector('.tt-runtime-placeholder');
    expect(placeholder.textContent).toMatch(/Cannot restore this page locally/);
    expect(placeholder.tabIndex).toBe(-1);
});
