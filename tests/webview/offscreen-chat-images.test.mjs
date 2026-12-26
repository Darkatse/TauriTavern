import { expect, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const { installOffscreenChatImageRelease } = await importFrontend('tauri/main/services/chat-surface/offscreen-images.js');

function nextFrame() {
    return new Promise(resolve => requestAnimationFrame(resolve));
}

async function until(predicate) {
    for (let frame = 0; frame < 120; frame++) {
        if (predicate()) return;
        await nextFrame();
    }
    expect(predicate()).toBe(true);
}

test('offscreen chat images release their decoded source and restore it on return', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'height: 220px; width: 320px; overflow-y: auto';
    document.body.append(root);

    const image = document.createElement('img');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="red"/></svg>';
    const source = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    const picture = document.createElement('picture');
    const alternate = document.createElement('source');
    alternate.type = 'image/svg+xml';
    alternate.sizes = '160px';
    alternate.srcset = `${source} 1x`;
    image.alt = 'Restorable chat image';
    image.width = 160;
    image.height = 90;
    image.sizes = '160px';
    image.srcset = `${source} 1x`;
    image.src = source;
    picture.append(alternate, image);
    const decoded = new Promise((resolve, reject) => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', reject, { once: true });
    });

    for (let id = 0; id < 32; id++) {
        const message = document.createElement('section');
        message.className = 'mes';
        message.style.height = '220px';
        if (id === 0) message.append(picture);
        root.append(message);
    }

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    const portrait = document.createElement('img');
    portrait.src = source;
    avatar.append(portrait);
    root.firstElementChild.append(avatar);
    await portrait.decode();
    const release = installOffscreenChatImageRelease(root);
    await decoded;
    root.scrollTop = root.scrollHeight;
    const layoutWidth = image.getBoundingClientRect().width;
    await until(() => image.hasAttribute('data-tt-image-parked'));

    expect(image.getAttribute('src')).toBeNull();
    expect(portrait.getAttribute('src')).toBe(source);
    expect(image.getAttribute('srcset')).toBeNull();
    expect(alternate.getAttribute('srcset')).toBeNull();
    expect(image.alt).toBe('Restorable chat image');
    expect(image.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(Math.abs(image.getBoundingClientRect().width - layoutWidth)).toBeLessThanOrEqual(2);
    expect(release.getParkedCount()).toBe(1);

    root.scrollTop = 0;
    await until(() => image.getAttribute('src') === source && !image.hasAttribute('data-tt-image-parked'));
    expect(image.srcset).toBe(`${source} 1x`);
    expect(image.sizes).toBe('160px');
    expect(alternate.srcset).toBe(`${source} 1x`);
    expect(image.naturalWidth).toBeGreaterThan(0);
    expect(image.getBoundingClientRect().width).toBeGreaterThan(0);

    root.scrollTop = root.scrollHeight;
    await until(() => image.hasAttribute('data-tt-image-parked'));
    const replacement = source.replace('red', 'blue');
    image.style.width = '92px';
    image.src = replacement;
    await until(() => !image.hasAttribute('src'));
    root.scrollTop = 0;
    await until(() => !image.hasAttribute('data-tt-image-parked') && image.naturalWidth > 0);
    expect(image.getAttribute('src')).toBe(replacement);
    expect(image.style.width).toBe('92px');
    expect(image.hasAttribute('srcset')).toBe(false);
    expect(alternate.hasAttribute('srcset')).toBe(false);

    root.remove();
    release.dispose();
});

test('a batch of distant images keeps the row geometry from before any source was removed', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'height:220px;width:320px;overflow-y:auto';
    root.innerHTML = '<style>.tt-test-images img[src] + img { width: 115px; }</style>' +
        '<div class="mes tt-test-images" style="padding-top:900px"><img><img></div>';
    document.body.append(root);
    const images = [...root.querySelectorAll('img')];
    const source = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="50"/>');
    for (const image of images) image.src = source;
    await until(() => images.every(image => image.naturalWidth > 0));
    const width = images[1].getBoundingClientRect().width;
    expect(width).toBe(115);
    const release = installOffscreenChatImageRelease(root, { ios: true });
    try {
        await until(() => release.getParkedCount() === 2);
        expect(images[1].getBoundingClientRect().width).toBe(width);
        root.scrollTop = root.scrollHeight;
        await until(() => images.every(image => image.getAttribute('src') === source && image.naturalWidth > 0));
        expect(images[1].getBoundingClientRect().width).toBe(width);
    } finally {
        release.dispose();
        root.remove();
    }
});

test('iOS releases distant images inside managed local frames, preserving the frame and plugin changes', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'height:220px;width:320px;overflow-y:auto';
    const source = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="50"/>');
    root.innerHTML = '<div class="mes"><div class="TH-render" data-tt-runtime-slot-id="test"><iframe style="height:2400px;width:250px"></iframe></div></div>';
    const frame = root.querySelector('iframe');
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
    frame.srcdoc = '<div style="height:2000px"></div><img src="' + source + '">';
    document.body.append(root);
    await loaded;
    const page = frame.contentDocument;
    const image = page.querySelector('img');
    const release = installOffscreenChatImageRelease(root, { ios: true });
    await until(() => image.hasAttribute('data-tt-image-parked'));
    expect(image.hasAttribute('src')).toBe(false);
    image.style.width = '72px';
    root.scrollTop = 1950;
    await until(() => image.getAttribute('src') === source && image.naturalWidth > 0);
    expect(image.style.width).toBe('72px');
    expect(frame.contentDocument).toBe(page);
    frame.remove();
    await until(() => release.getParkedCount() === 0);
    release.dispose();
});

test('iOS uses the shorter chat buffer and keeps a decoded blob whose URL may be revoked', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'height:220px;width:320px;overflow-y:auto';
    root.innerHTML = '<div class="mes" style="padding-top:700px"><img><img></div>';
    document.body.append(root);
    const [image, blob] = root.querySelectorAll('img');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="50"/>';
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    image.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
    blob.src = url;
    await until(() => image.naturalWidth > 0 && blob.naturalWidth > 0);
    URL.revokeObjectURL(url);
    const release = installOffscreenChatImageRelease(root, { ios: true });
    await until(() => release.getParkedCount() === 1);
    expect(image.hasAttribute('src')).toBe(false);
    expect(blob.getAttribute('src')).toBe(url);
    release.dispose();
});
