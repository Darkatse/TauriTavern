import { expect, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const { createDownloadBridge } = await importFrontend('tauri/main/download-bridge.js');

function createFrame() {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    return iframe.contentWindow;
}

test('removing a frame releases its blob URLs without affecting sibling URLs or pending downloads', async () => {
    const owner = createFrame();
    const sibling = createFrame();
    const delivered = new Map();
    const complete = Promise.withResolvers();
    const bridge = createDownloadBridge({
        deliverBlob: async (blob, name) => {
            delivered.set(name, blob);
            if (delivered.size === 4) complete.resolve();
        },
        notifyDownloadError: complete.reject,
    });
    bridge.patchWindow(owner);
    bridge.patchWindow(sibling);

    const original = new owner.Blob(['old']);
    const current = new sibling.Blob(['current']);
    const oldUrl = owner.URL.createObjectURL(original);
    const siblingUrl = sibling.URL.createObjectURL(current);
    const freshRead = new sibling.Blob(['read again']);
    const reads = [];
    sibling.fetch = async href => {
        reads.push(href);
        return { ok: true, blob: async () => freshRead };
    };
    const download = (href, name) => {
        const anchor = sibling.document.createElement('a');
        anchor.href = href;
        anchor.download = name;
        anchor.click();
    };

    owner.dispatchEvent(new owner.PageTransitionEvent('pagehide', { persisted: true }));
    owner.dispatchEvent(new owner.PageTransitionEvent('pageshow', { persisted: true }));
    download(oldUrl, 'restored');
    owner.frameElement.remove();
    download(oldUrl, 'expired');
    download(siblingUrl, 'in-flight');
    sibling.URL.revokeObjectURL(siblingUrl);
    download(siblingUrl, 'revoked');
    await complete.promise;
    sibling.frameElement.remove();
    expect(reads).toEqual([oldUrl, siblingUrl]);
    expect(delivered.get('restored')).toBe(original);
    expect(delivered.get('expired')).toBe(freshRead);
    expect(delivered.get('in-flight')).toBe(current);
    expect(delivered.get('revoked')).toBe(freshRead);
});

test('an inherited-origin window saves remote images and its own images and download links', async () => {
    const child = createFrame();
    const remoteUrl = 'https://img.invalid/100%';
    const localUrl = new URL('/get?id=portrait', location.origin).href;
    const remoteDownloads = [];
    const pageDownloads = [];
    const pageReads = [];
    const delivered = Promise.withResolvers();
    const record = (list, entry) => {
        list.push(entry);
        if (remoteDownloads.length + pageDownloads.length === 3) delivered.resolve();
        return { delivered: true };
    };
    const bridge = createDownloadBridge({
        confirmImageDownload: async () => true,
        deliverRemoteFile: async (url, fileNameFor) => record(remoteDownloads, { url, fileName: fileNameFor('image/png') }),
        deliverBlob: async (blob, fileName) => record(pageDownloads, { blob, fileName }),
    });
    child.fetch = async (url) => {
        pageReads.push(url);
        return { ok: true, blob: async () => new child.Blob(['image'], { type: 'image/png' }) };
    };
    bridge.patchWindow(child);

    for (const src of [remoteUrl, localUrl]) {
        const image = child.document.createElement('img');
        image.src = src;
        child.document.body.append(image);
        image.dispatchEvent(new child.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    }
    const anchor = child.document.createElement('a');
    anchor.href = localUrl;
    anchor.download = 'portrait.png';
    child.document.body.append(anchor);
    anchor.click();
    await delivered.promise;

    expect(remoteDownloads).toEqual([{ url: remoteUrl, fileName: expect.stringMatching(/\.png$/) }]);
    expect(pageReads).toEqual([localUrl, localUrl]);
    expect(pageDownloads.map(({ fileName }) => fileName)).toContain('portrait.png');
});

test.each(['stopPropagation', 'preventDefault'])('only preventDefault cancels the image download default action: %s', async (method) => {
    const frame = createFrame();
    const confirmations = [];
    const delivered = Promise.withResolvers();
    const bridge = createDownloadBridge({
        deliverBlob: async (blob, fileName) => {
            delivered.resolve({ blob, fileName });
            return { delivered: true };
        },
        confirmImageDownload: async (source) => {
            confirmations.push(source);
            return true;
        },
    });
    bridge.patchWindow(frame);
    const blob = new frame.Blob(['image'], { type: 'image/png' });
    const image = frame.document.createElement('img');
    image.src = frame.URL.createObjectURL(blob);
    frame.document.body.append(image);
    image.addEventListener('contextmenu', (event) => event[method]());

    image.dispatchEvent(new frame.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    // The bridge reads the outcome in a task it queued during dispatch, which runs before this one.
    await new Promise((resolve) => frame.setTimeout(resolve, 0));

    if (method === 'preventDefault') {
        expect(confirmations).toEqual([]);
        return;
    }
    expect(confirmations).toHaveLength(1);
    const download = await delivered.promise;
    expect(download.blob).toBe(blob);
    expect(download.fileName).toMatch(/\.png$/);
});
