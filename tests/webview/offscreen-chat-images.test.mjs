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

    const release = installOffscreenChatImageRelease(root);
    await decoded;
    root.scrollTop = root.scrollHeight;
    const layoutWidth = image.getBoundingClientRect().width;
    await until(() => image.hasAttribute('data-tt-image-parked'));

    expect(image.getAttribute('src')).toBeNull();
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

    root.remove();
    release.dispose();
});
