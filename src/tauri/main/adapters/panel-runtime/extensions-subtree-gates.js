// @ts-check

import { isTopLevelDrawerOpen } from '../../../../scripts/drawers.js';

import { PanelRuntimeKind } from '../../services/panel-runtime/panel-runtime-kinds.js';
import { bindDrawerVisibility, parkChildrenInto, restoreChildren } from './panel-parking.js';

/**
 * @typedef {import('../../services/embedded-runtime/embedded-runtime-manager.js').createEmbeddedRuntimeManager} createEmbeddedRuntimeManager
 * @typedef {ReturnType<createEmbeddedRuntimeManager>} EmbeddedRuntimeManager
 */

const ALWAYS_CONNECTED_EXTENSION_CONTAINER_IDS = new Set([
    'regex_container',
    'qr_container',
    'tts_container', // Chat changes read the provider controls to rebuild voice mappings.
    'sd_container', // Image commands validate live model and sampler options.
    'summarize_container', // Summary updates and popout return target the live editor.
]);

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
function mustGetElementById(id) {
    const el = document.getElementById(id);
    if (!(el instanceof HTMLElement)) {
        throw new Error(`PanelRuntime: #${id} not found`);
    }
    return el;
}

/**
 * Park extension settings DOM under `#rm_extensions_block` while the
 * drawer is closed, keeping the mount containers connected for compatibility.
 *
 * @param {{ manager: EmbeddedRuntimeManager }} options
 */
export function installExtensionsSubtreeGates({ manager }) {
    if (!manager) {
        throw new Error('installExtensionsSubtreeGates requires manager');
    }

    const host = mustGetElementById('rm_extensions_block');
    const alwaysConnectedContainerIds = ALWAYS_CONNECTED_EXTENSION_CONTAINER_IDS;

    const containers = Array.from(host.querySelectorAll('.extension_container')).filter((el) => el instanceof HTMLElement);
    /** @type {Map<HTMLElement, DocumentFragment>} */
    const parkedByContainer = new Map();
    for (const container of containers) {
        if (alwaysConnectedContainerIds && alwaysConnectedContainerIds.has(container.id)) {
            continue;
        }
        parkedByContainer.set(container, document.createDocumentFragment());
    }

    const slotId = 'tt:gate:rm_extensions_block:extension_containers';

    manager.register({
        id: slotId,
        kind: PanelRuntimeKind.SubtreeGate,
        element: host,
        visibilityMode: 'manual',
        initialVisible: isTopLevelDrawerOpen(host),
        hydrate: () => {
            for (const [container, frag] of parkedByContainer.entries()) {
                restoreChildren(container, frag);
            }
        },
        dehydrate: () => {
            for (const [container, frag] of parkedByContainer.entries()) {
                parkChildrenInto(container, frag);
            }
        },
    });

    const dispose = bindDrawerVisibility(manager, slotId, host);
    manager.reconcile();
    return { slotId, dispose };
}
