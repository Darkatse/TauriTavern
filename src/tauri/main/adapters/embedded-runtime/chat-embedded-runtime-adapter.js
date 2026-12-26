// @ts-check

import { eventSource, event_types } from '../../../../scripts/events.js';
import { createManagedIframeSlot } from './managed-iframe-slot.js';

/**
 * @typedef {import('../../services/embedded-runtime/embedded-runtime-manager.js').createEmbeddedRuntimeManager} createEmbeddedRuntimeManager
 * @typedef {ReturnType<createEmbeddedRuntimeManager>} EmbeddedRuntimeManager
 */

const PLACEHOLDER_SELECTOR = '.tt-runtime-placeholder';
const GHOST_SELECTOR = '.tt-runtime-ghost';
const SLOT_ID_SELECTOR = '[data-tt-runtime-slot-id]';
const TH_RENDER_SELECTOR = '.TH-render';
const HOST_SELECTOR = `${TH_RENDER_SELECTOR}, .xiaobaix-iframe-wrapper`;
const SLOT_KIND = 'chat-iframe';
const HIDDEN_CLASS = 'hidden!';

/**
 * @param {unknown} value
 */
function toMessageId(value) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * Detects a JS-Slash-Runner `.TH-render` wrapper that has lost its iframe without
 * running the Vue `onBeforeUnmount` cleanup (which normally unhides siblings).
 *
 * This state looks like: no iframe, but the collapse button / pre is still
 * hidden, resulting in a zero-height wrapper.
 *
 * @param {HTMLElement} host
 */
function isOrphanedThRender(host) {
    if (!host.matches(TH_RENDER_SELECTOR)) {
        return false;
    }
    if (host.querySelector('iframe')) {
        return false;
    }

    const button = host.querySelector(':scope > .TH-collapse-code-block-button');
    if (button instanceof HTMLElement && button.classList.contains(HIDDEN_CLASS)) {
        return true;
    }

    const pre = host.querySelector(':scope > pre');
    if (pre instanceof HTMLElement && pre.classList.contains(HIDDEN_CLASS)) {
        return true;
    }

    return false;
}

/**
 * Restores the `.TH-render` fallback UI when its iframe is removed externally,
 * mirroring JSR's own Vue `onBeforeUnmount` cleanup.
 *
 * @param {HTMLElement} host
 */
function restoreThRenderFallbackUi(host) {
    const button = host.querySelector(':scope > .TH-collapse-code-block-button');
    if (button instanceof HTMLElement) {
        button.textContent = '显示前端代码块';
        button.classList.remove(HIDDEN_CLASS);
        return;
    }

    const pre = host.querySelector(':scope > pre');
    if (pre instanceof HTMLElement) {
        pre.classList.remove(HIDDEN_CLASS);
    }
}

/**
 * Installs embedded runtime detectors for chat-scoped render extensions.
 *
 * @param {{ manager: EmbeddedRuntimeManager }} options
 */
export function installChatEmbeddedRuntimeAdapters({ manager }) {
    if (!manager) {
        throw new Error('installChatEmbeddedRuntimeAdapters requires manager');
    }

    const chat = document.querySelector('#chat');
    if (!(chat instanceof HTMLElement)) {
        throw new Error('installChatEmbeddedRuntimeAdapters: #chat not found');
    }

    /** @type {WeakSet<HTMLElement>} */
    let scannedMessages = new WeakSet();
    let nextSlotNumber = 1;
    let disposed = false;

    /** @param {HTMLIFrameElement} iframe */
    const registerIframe = (iframe) => {
        /** @type {HTMLElement | null} */
        const host = iframe.closest(HOST_SELECTOR);
        if (!host?.isConnected) {
            return;
        }

        const registeredId = host.dataset.ttRuntimeSlotId;
        if (registeredId) {
            manager.invalidate(registeredId);
            return;
        }

        // An empty iframe must stay in the document for its renderer to fill.
        if (!iframe.getAttribute('src') && !iframe.getAttribute('srcdoc')) {
            return;
        }

        const id = `${SLOT_KIND}:${nextSlotNumber++}`;
        manager.register(createManagedIframeSlot({
            id,
            kind: SLOT_KIND,
            host,
            onSourceSettled: () => manager.invalidate(id),
        }));
    };

    /** @param {Element} root */
    const registerIframesIn = (root) => {
        for (const iframe of root.querySelectorAll('iframe')) {
            registerIframe(iframe);
        }
    };

    /** @param {HTMLElement} root */
    const unregisterSlotsIn = (root) => {
        /** @type {NodeListOf<HTMLElement>} */
        const hosts = root.querySelectorAll(SLOT_ID_SELECTOR);
        for (const { dataset } of [root, ...hosts]) {
            if (dataset.ttRuntimeSlotId) {
                manager.unregister(dataset.ttRuntimeSlotId);
            }
        }
    };

    /** @param {HTMLElement} host */
    const onIframeRemoved = (host) => {
        const id = host.dataset.ttRuntimeSlotId;
        if (!id) {
            return;
        }
        requestAnimationFrame(() => {
            if (!host.isConnected || host.dataset.ttRuntimeSlotId !== id || host.querySelector('iframe')) {
                return;
            }
            if (isOrphanedThRender(host)) {
                restoreThRenderFallbackUi(host);
                manager.invalidate(id);
            } else {
                manager.unregister(id);
            }
        });
    };

    /** @param {HTMLElement} messageElement */
    const scanMessageElement = (messageElement) => {
        registerIframesIn(messageElement);
        scannedMessages.add(messageElement);
    };

    const scanUnseenMessages = () => {
        for (const el of chat.children) {
            if (!(el instanceof HTMLElement)) {
                continue;
            }
            if (!el.classList.contains('mes')) {
                continue;
            }
            if (scannedMessages.has(el)) {
                continue;
            }
            scanMessageElement(el);
        }
    };

    /**
     * @param {unknown} messageId
     */
    const scanMessageById = (messageId) => {
        const id = toMessageId(messageId);
        if (id === null) {
            return;
        }
        const el = chat.querySelector(`.mes[mesid="${id}"]`);
        if (!(el instanceof HTMLElement)) {
            return;
        }
        scanMessageElement(el);
    };

    /** @param {Event} event */
    const onClick = (event) => {
        const target = event.target;
        if (!(target instanceof Element)) {
            return;
        }

        /** @type {HTMLElement | null} */
        const placeholder = target.closest(PLACEHOLDER_SELECTOR);
        if (!placeholder || placeholder.dataset.ttRuntimeParkReason === 'source-unavailable') {
            return;
        }

        /** @type {HTMLElement | null} */
        const host = placeholder.closest(SLOT_ID_SELECTOR);
        const id = host?.dataset.ttRuntimeSlotId;
        if (id) {
            manager.touch(id);
        }
    };

    const observer = new MutationObserver((records) => {
        for (const { type, target, removedNodes } of records) {
            if (type === 'attributes' && target instanceof HTMLIFrameElement) {
                registerIframe(target);
            }
            for (const node of removedNodes) {
                if (node instanceof HTMLIFrameElement) {
                    /** @type {HTMLElement | null} */
                    const host = /** @type {Element} */ (target).closest(SLOT_ID_SELECTOR);
                    if (host && node.dataset.ttRuntimeManaged !== '1') {
                        onIframeRemoved(host);
                    }
                } else if (node instanceof HTMLElement && !node.isConnected) {
                    // A moved node is reported as removed too.
                    unregisterSlotsIn(node);
                }
            }
        }

        for (const { addedNodes } of records) {
            for (const node of addedNodes) {
                if (node instanceof HTMLIFrameElement) {
                    if (node.dataset.ttRuntimeManaged === '1') {
                        continue;
                    }
                    const placeholders = node.closest(SLOT_ID_SELECTOR)?.querySelectorAll(`${PLACEHOLDER_SELECTOR}, ${GHOST_SELECTOR}`);
                    placeholders?.forEach((el) => el.remove());
                    registerIframe(node);
                } else if (node instanceof Element && node.matches(HOST_SELECTOR)) {
                    registerIframesIn(node);
                }
            }
        }
    });

    const onChatChanged = () => {
        if (disposed) {
            return;
        }
        scannedMessages = new WeakSet();
        scanUnseenMessages();
    };
    const onChatLoaded = () => {
        if (disposed) {
            return;
        }
        scanUnseenMessages();
    };
    const onMoreMessagesLoaded = () => {
        scanUnseenMessages();
    };

    /** @param {unknown} messageId */
    const onUserMessageRendered = (messageId) => {
        scanMessageById(messageId);
    };
    /** @param {unknown} messageId */
    const onCharacterMessageRendered = (messageId) => {
        scanMessageById(messageId);
    };
    /** @param {unknown} messageId */
    const onMessageUpdated = (messageId) => {
        scanMessageById(messageId);
    };
    /** @param {unknown} messageId */
    const onMessageSwiped = (messageId) => {
        scanMessageById(messageId);
    };

    scanUnseenMessages();
    observer.observe(chat, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcdoc'] });
    chat.addEventListener('click', onClick, true);

    const makeChatOpenListenersLast = () => {
        eventSource.makeLast(event_types.CHAT_CHANGED, onChatChanged);
        eventSource.makeLast(event_types.CHAT_LOADED, onChatLoaded);
    };
    const onExtensionSettingsLoaded = () => {
        if (!disposed) {
            makeChatOpenListenersLast();
        }
    };

    makeChatOpenListenersLast();
    eventSource.on(event_types.EXTENSION_SETTINGS_LOADED, onExtensionSettingsLoaded);
    eventSource.makeLast(event_types.MORE_MESSAGES_LOADED, onMoreMessagesLoaded);

    eventSource.makeLast(event_types.USER_MESSAGE_RENDERED, onUserMessageRendered);
    eventSource.makeLast(event_types.CHARACTER_MESSAGE_RENDERED, onCharacterMessageRendered);
    eventSource.makeLast(event_types.MESSAGE_UPDATED, onMessageUpdated);
    eventSource.makeLast(event_types.MESSAGE_SWIPED, onMessageSwiped);

    return {
        dispose: () => {
            disposed = true;
            observer.disconnect();
            chat.removeEventListener('click', onClick, true);

            eventSource.removeListener(event_types.CHAT_CHANGED, onChatChanged);
            eventSource.removeListener(event_types.CHAT_LOADED, onChatLoaded);
            eventSource.removeListener(event_types.EXTENSION_SETTINGS_LOADED, onExtensionSettingsLoaded);
            eventSource.removeListener(event_types.MORE_MESSAGES_LOADED, onMoreMessagesLoaded);

            eventSource.removeListener(event_types.USER_MESSAGE_RENDERED, onUserMessageRendered);
            eventSource.removeListener(event_types.CHARACTER_MESSAGE_RENDERED, onCharacterMessageRendered);
            eventSource.removeListener(event_types.MESSAGE_UPDATED, onMessageUpdated);
            eventSource.removeListener(event_types.MESSAGE_SWIPED, onMessageSwiped);
        },
    };
}
