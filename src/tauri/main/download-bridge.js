import { isHttpSource, isRemoteSource, isSameOrigin } from './kernel/remote-source.js';

const IMAGE_EXTENSIONS = { jpeg: 'jpg', 'svg+xml': 'svg' };

export function createDownloadBridge({
    deliverBlob,
    deliverRemoteFile,
    notifyDownloadResult,
    notifyDownloadError,
    confirmImageDownload = null,
    fallbackName = 'download.bin',
}) {
    const patchStateByWindow = new WeakMap();
    const trackedBlobUrls = new Map();

    function isBlobLike(value) {
        return !!value
            && typeof value === 'object'
            && typeof value.arrayBuffer === 'function'
            && typeof value.type === 'string';
    }

    function getPatchState(targetWindow) {
        const state = patchStateByWindow.get(targetWindow);
        if (state) {
            return state;
        }

        const nextState = {
            currentDocument: null,
            blobUrls: null,
            documentListener: null,
            contextMenuListener: null,
            patchedCreateObjectURL: null,
            patchedRevokeObjectURL: null,
            patchedAnchorClick: null,
        };
        patchStateByWindow.set(targetWindow, nextState);
        return nextState;
    }

    function getDownloadFileName(anchorElement) {
        const attributeValue = anchorElement.getAttribute('download');
        const rawName = attributeValue ?? anchorElement.download ?? '';
        return String(rawName || '').trim() || fallbackName;
    }

    function getImageDownloadFileName(src, mimeType) {
        if (isHttpSource(src)) {
            const url = new URL(src);
            const name = decodePathSegment(url.pathname.split('/').pop() || '');
            if (/\.[a-z0-9]+$/i.test(name)) {
                return name;
            }
        }

        const subtype = /^image\/([^;\s]+)/i.exec(mimeType)?.[1].toLowerCase();
        const extension = subtype ? (IMAGE_EXTENSIONS[subtype] ?? subtype) : '';
        return extension ? `image-${Date.now()}.${extension}` : `image-${Date.now()}`;
    }

    function decodePathSegment(segment) {
        // An invalid escape in a suggested filename must not prevent saving the image.
        try {
            return decodeURIComponent(segment);
        } catch {
            return segment;
        }
    }

    function resolveDownloadAnchor(targetWindow, eventTarget) {
        if (!(eventTarget instanceof targetWindow.Node)) {
            return null;
        }

        if (eventTarget instanceof targetWindow.HTMLAnchorElement) {
            return eventTarget;
        }

        if (!(eventTarget instanceof targetWindow.Element)) {
            return null;
        }

        const anchorElement = eventTarget.closest('a');
        return anchorElement instanceof targetWindow.HTMLAnchorElement ? anchorElement : null;
    }

    async function readHrefAsBlob(targetWindow, href) {
        const response = await targetWindow.fetch(href);
        if (!response?.ok) {
            throw new Error(`Failed to read download payload: ${response?.status || 'unknown error'}`);
        }

        return response.blob();
    }

    function readDownloadBlob(targetWindow, href) {
        const trackedBlob = href.startsWith('blob:') ? trackedBlobUrls.get(href)?.blob : null;
        return trackedBlob ? Promise.resolve(trackedBlob) : readHrefAsBlob(targetWindow, href);
    }

    function resolveSameOriginDownloadUrl(targetWindow, href) {
        try {
            const url = new targetWindow.URL(href);
            if (!isSameOrigin(targetWindow, url)) {
                return null;
            }

            if (url.protocol === 'blob:' || url.protocol === 'data:' || url.protocol === 'javascript:') {
                return null;
            }

            return url.href;
        } catch {
            return null;
        }
    }

    function createDownloadRequest(targetWindow, anchorElement) {
        if (!anchorElement.hasAttribute('download')) {
            return null;
        }

        const href = String(anchorElement.href || '').trim();
        if (!href) {
            return null;
        }

        const downloadUrl = href.startsWith('blob:') || href.startsWith('data:')
            ? href
            : resolveSameOriginDownloadUrl(targetWindow, href);
        if (!downloadUrl) {
            return null;
        }

        return {
            fileName: getDownloadFileName(anchorElement),
            blobPromise: readDownloadBlob(targetWindow, downloadUrl),
        };
    }

    function notifyDownloadSuccess(result) {
        if (typeof notifyDownloadResult !== 'function') {
            return;
        }

        try {
            notifyDownloadResult(result);
        } catch (error) {
            console.warn('Failed to show download feedback:', error);
        }
    }

    function notifyDownloadFailure(error) {
        if (typeof notifyDownloadError !== 'function') {
            return;
        }

        try {
            notifyDownloadError(error);
        } catch (feedbackError) {
            console.warn('Failed to show download failure feedback:', feedbackError);
        }
    }

    function bridgeAnchorDownload(targetWindow, anchorElement, event = null) {
        const request = createDownloadRequest(targetWindow, anchorElement);
        if (!request) {
            return false;
        }

        event?.preventDefault();
        void request.blobPromise
            .then((blob) => deliverBlob(blob, request.fileName))
            .then(notifyDownloadSuccess)
            .catch((error) => {
                console.error('Failed to bridge native download:', error);
                notifyDownloadFailure(error);
            });
        return true;
    }

    function handleImageContextMenu(targetWindow, event) {
        const image = event.target;
        if (!(image instanceof targetWindow.HTMLImageElement)) {
            return;
        }

        // The image menu is contextmenu's default action, so only preventDefault() cancels it.
        // Page listeners run after this capture listener and microtasks run between listeners,
        // so read the outcome from a task queued after dispatch.
        targetWindow.setTimeout(() => {
            if (!event.defaultPrevented) {
                void offerImageDownload(targetWindow, image);
            }
        }, 0);
    }

    async function offerImageDownload(targetWindow, image) {
        // Read the source once, so the confirmation shows exactly what will be saved.
        const source = { src: image.currentSrc || image.src, alt: image.alt };
        if (!source.src) {
            return;
        }

        try {
            if (await confirmImageDownload(source)) {
                notifyDownloadSuccess(await saveImage(targetWindow, source.src));
            }
        } catch (error) {
            console.error('Failed to download image:', error);
            notifyDownloadFailure(error);
        }
    }

    async function saveImage(targetWindow, src) {
        if (isRemoteSource(targetWindow, src)) {
            return deliverRemoteFile(src, (mimeType) => getImageDownloadFileName(src, mimeType));
        }

        const blob = await readDownloadBlob(targetWindow, src);
        return deliverBlob(blob, getImageDownloadFileName(src, blob.type));
    }

    function patchWindow(targetWindow = window) {
        if (!targetWindow) {
            return;
        }

        let urlApi;
        let targetDocument;
        try {
            urlApi = targetWindow.URL;
            targetDocument = targetWindow.document;
        } catch {
            return;
        }

        if (!urlApi || !targetDocument) {
            return;
        }

        const state = getPatchState(targetWindow);
        const currentCreateObjectURL = urlApi.createObjectURL;
        const currentRevokeObjectURL = urlApi.revokeObjectURL;
        const anchorPrototype = targetWindow.HTMLAnchorElement?.prototype;
        const currentAnchorClick = anchorPrototype?.click;

        if (typeof currentCreateObjectURL === 'function' && state.patchedCreateObjectURL !== currentCreateObjectURL) {
            const delegateCreateObjectURL = currentCreateObjectURL.bind(urlApi);
            const patchedCreateObjectURL = function patchedCreateObjectURL(value) {
                const objectUrl = delegateCreateObjectURL(value);
                const owner = state.blobUrls;
                if (owner && typeof objectUrl === 'string' && objectUrl.startsWith('blob:') && isBlobLike(value)) {
                    owner.add(objectUrl);
                    trackedBlobUrls.set(objectUrl, { blob: value, owner });
                }
                return objectUrl;
            };

            try {
                urlApi.createObjectURL = patchedCreateObjectURL;
                state.patchedCreateObjectURL = patchedCreateObjectURL;
            } catch {
                // Ignore non-writable URL bindings.
            }
        }

        if (typeof currentRevokeObjectURL === 'function' && state.patchedRevokeObjectURL !== currentRevokeObjectURL) {
            const delegateRevokeObjectURL = currentRevokeObjectURL.bind(urlApi);
            const patchedRevokeObjectURL = function patchedRevokeObjectURL(objectUrl) {
                const href = String(objectUrl || '');
                trackedBlobUrls.get(href)?.owner.delete(href);
                trackedBlobUrls.delete(href);
                return delegateRevokeObjectURL(objectUrl);
            };

            try {
                urlApi.revokeObjectURL = patchedRevokeObjectURL;
                state.patchedRevokeObjectURL = patchedRevokeObjectURL;
            } catch {
                // Ignore non-writable URL bindings.
            }
        }

        if (typeof currentAnchorClick === 'function' && state.patchedAnchorClick !== currentAnchorClick) {
            const delegateAnchorClick = currentAnchorClick;
            const patchedAnchorClick = function patchedAnchorClick(...args) {
                if (this instanceof targetWindow.HTMLAnchorElement && !this.isConnected) {
                    if (bridgeAnchorDownload(targetWindow, this)) {
                        return;
                    }
                }

                return delegateAnchorClick.apply(this, args);
            };

            try {
                anchorPrototype.click = patchedAnchorClick;
                state.patchedAnchorClick = patchedAnchorClick;
            } catch {
                // Ignore non-writable prototype bindings.
            }
        }

        if (state.currentDocument === targetDocument && typeof state.documentListener === 'function') {
            return;
        }

        if (state.currentDocument && typeof state.documentListener === 'function') {
            try {
                state.currentDocument.removeEventListener('click', state.documentListener, true);
                if (state.contextMenuListener) {
                    state.currentDocument.removeEventListener('contextmenu', state.contextMenuListener, true);
                }
            } catch {
                // Ignore detached documents.
            }
        }

        // Same-origin frames can download or revoke each other's URLs. When a frame goes
        // away the browser releases its URLs without calling the patched revokeObjectURL.
        const blobUrls = new Set();
        state.blobUrls = blobUrls;
        targetWindow.addEventListener('pagehide', event => {
            if (event.persisted) return;
            for (const href of blobUrls) trackedBlobUrls.delete(href);
            blobUrls.clear();
            if (state.blobUrls === blobUrls) state.blobUrls = null;
        });

        const documentListener = (event) => {
            const anchorElement = resolveDownloadAnchor(targetWindow, event.target);
            if (!anchorElement) {
                return;
            }

            bridgeAnchorDownload(targetWindow, anchorElement, event);
        };

        targetDocument.addEventListener('click', documentListener, true);
        if (confirmImageDownload) {
            state.contextMenuListener = (event) => handleImageContextMenu(targetWindow, event);
            targetDocument.addEventListener('contextmenu', state.contextMenuListener, true);
        }
        state.currentDocument = targetDocument;
        state.documentListener = documentListener;
    }

    return {
        patchWindow,
    };
}
