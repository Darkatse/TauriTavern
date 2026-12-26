// @ts-check

import { isTopLevelDrawerOpen, subscribeDrawerState } from '../../../../scripts/drawers.js';

/**
 * A click can be canceled or superseded during a drawer transition. Attach
 * synchronously on the committed open, before the caller measures its contents.
 * @param {ReturnType<import('../../services/embedded-runtime/embedded-runtime-manager.js').createEmbeddedRuntimeManager>} manager
 * @param {string} slotId
 * @param {HTMLElement} host
 */
export function bindDrawerVisibility(manager, slotId, host) {
    return subscribeDrawerState(host, () => {
        const open = isTopLevelDrawerOpen(host);
        manager.setVisible(slotId, open);
        if (open) manager.reconcile();
    });
}

// Reparenting an iframe destroys its browsing context even when the destination
// is connected. Preserve playback, live editors and focus for the same reason.
/** @param {HTMLElement} root */
export function canParkPanelTree(root) {
    return !root.contains(root.ownerDocument.activeElement)
        && !root.querySelector('iframe, object, embed, audio, video, canvas, dialog[open], [contenteditable="true"]');
}

/** @param {HTMLElement} host @param {DocumentFragment} parked */
export function parkChildrenInto(host, parked) {
    if (!canParkPanelTree(host)) return;
    while (host.firstChild) parked.appendChild(host.firstChild);
}

/** @param {HTMLElement} host @param {DocumentFragment} parked */
export function restoreChildren(host, parked) {
    // A late extension can append its controls while the original nodes are away.
    if (parked.firstChild) host.prepend(parked);
}
