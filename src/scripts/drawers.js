// @ts-check

import { cancelInlineDrawerMotion, setInlineDrawerContentOpen } from './tauri/perf/inline-drawer-motion.js';
import { isElement, isHTMLElement } from './util/dom-types.js';

const STATE_CHANGE = 'tt-drawer-state-change';
/** @typedef {{ toggle: HTMLElement; icon: HTMLElement | null; control: HTMLElement }} TopLevelParts */
/** @typedef {{ content: HTMLElement; icon: HTMLElement; control: HTMLElement }} InlineParts */
/** @type {WeakMap<HTMLElement, TopLevelParts>} */
const topLevelParts = new WeakMap();
/** @type {WeakMap<HTMLElement, HTMLElement>} */
const panelByToggle = new WeakMap();
/** @type {WeakMap<HTMLElement, { open: boolean; pinned: boolean }>} */
const projectedTopLevelState = new WeakMap();
/** @type {WeakMap<HTMLElement, boolean>} */
const projectedInlineState = new WeakMap();
/** @type {WeakMap<HTMLElement, HTMLElement>} */
const inlineDrawerByIcon = new WeakMap();
/** @type {MutationObserver | undefined} */
let stateObserver;
/** @type {Document | undefined} */
let initializedDocument;
let nextContentId = 0;

/** @param {HTMLElement} element */
function isInstance(element) {
    return element.isConnected && !element.closest('.template_element, template');
}

/** @param {HTMLElement} content */
function contentId(content) {
    // Templates and clones acquire their associations only once they are instances.
    if (!content.id || content.ownerDocument.getElementById(content.id) !== content) {
        let id;
        do { id = `tt-drawer-content-${++nextContentId}`; }
        while (content.ownerDocument.getElementById(id));
        content.id = id;
    }
    return content.id;
}

/** @param {HTMLElement | null} control @param {HTMLElement} content @param {boolean} open */
function projectDisclosure(control, content, open) {
    if (!control || !isInstance(content)) return;
    const id = contentId(content);
    if (control.getAttribute('aria-controls') !== id) control.setAttribute('aria-controls', id);
    if (control.getAttribute('aria-expanded') !== String(open)) control.setAttribute('aria-expanded', String(open));
}

/** @param {HTMLElement} panel */
export function isTopLevelDrawerOpen(panel) {
    return panel.classList.contains('openDrawer');
}

/** @param {HTMLElement} panel */
function projectTopLevelDrawer(panel) {
    const open = isTopLevelDrawerOpen(panel);
    const parts = topLevelParts.get(panel);
    if (parts) {
        parts.icon?.classList.toggle('openIcon', open);
        parts.icon?.classList.toggle('closedIcon', !open);
        projectDisclosure(parts.control, panel, open);
    }
    const previous = projectedTopLevelState.get(panel);
    const pinned = panel.classList.contains('pinnedOpen');
    projectedTopLevelState.set(panel, { open, pinned });
    if (previous && (previous.open !== open || previous.pinned !== pinned)) {
        panel.dispatchEvent(new CustomEvent(STATE_CHANGE));
    }
}

/** @param {HTMLElement} drawer */
function initializeTopLevelDrawer(drawer) {
    if (!isInstance(drawer)) return;
    const toggle = drawer.querySelector(':scope > .drawer-toggle');
    if (!isHTMLElement(toggle)) return;
    const panel = panelByToggle.get(toggle) ?? drawer.querySelector(':scope > .drawer-content');
    if (!isHTMLElement(panel)) return;
    const icon = toggle.querySelector('.drawer-icon');
    const control = toggle.matches('button') ? toggle : isHTMLElement(icon) ? icon : toggle;
    topLevelParts.set(panel, { toggle, icon: isHTMLElement(icon) ? icon : null, control });
    panelByToggle.set(toggle, panel);
    if (!control.hasAttribute('aria-label') && !control.hasAttribute('aria-labelledby') && !control.title && toggle.title) {
        control.title = toggle.title;
    }
    projectTopLevelDrawer(panel);
    stateObserver?.observe(panel, { attributes: true, attributeFilter: ['class'] });
}

/** @param {HTMLElement | null | undefined} toggle @returns {HTMLElement | null} */
export function getTopLevelDrawerPanel(toggle) {
    if (!isHTMLElement(toggle)) return null;
    initDrawers();
    const drawer = toggle.closest('.drawer');
    if (isHTMLElement(drawer)) initializeTopLevelDrawer(drawer);
    return panelByToggle.get(toggle) ?? null;
}

/** @param {HTMLElement} panel @param {boolean} open */
export function setTopLevelDrawerOpen(panel, open) {
    initDrawers();
    panel.classList.toggle('openDrawer', open);
    panel.classList.toggle('closedDrawer', !open);
    // Existing extensions close core panels with an inline display override.
    if (open && panel.style.display === 'none') panel.style.removeProperty('display');
    projectTopLevelDrawer(panel);
}

/** @param {HTMLElement} panel @param {() => void} listener */
export function subscribeDrawerState(panel, listener) {
    initDrawers();
    projectTopLevelDrawer(panel);
    stateObserver?.observe(panel, { attributes: true, attributeFilter: ['class'] });
    panel.addEventListener(STATE_CHANGE, listener);
    return () => panel.removeEventListener(STATE_CHANGE, listener);
}

/** @param {HTMLElement} drawer @returns {InlineParts | null} */
function getInlineParts(drawer) {
    const content = drawer.querySelector(':scope > .inline-drawer-content');
    if (!isHTMLElement(content)) return null;
    const toggle = Array.from(drawer.querySelectorAll('.inline-drawer-toggle'))
        .find(element => element.closest('.inline-drawer') === drawer);
    const icon = toggle?.matches('.inline-drawer-icon') ? toggle : toggle?.querySelector('.inline-drawer-icon');
    if (!isHTMLElement(toggle) || !isHTMLElement(icon)) return null;
    return {
        content,
        icon,
        control: toggle.matches('button') ? toggle : icon,
    };
}

/** @param {InlineParts} parts */
function readInlineState(parts) {
    return parts.icon.classList.contains('up');
}

/** @param {HTMLElement} drawer */
export function isInlineDrawerOpen(drawer) {
    const parts = getInlineParts(drawer);
    return parts ? readInlineState(parts) : false;
}

/** @param {HTMLElement} drawer @param {InlineParts} parts */
function projectInlineDrawer(drawer, parts) {
    const open = readInlineState(parts);
    if (projectedInlineState.has(drawer) && projectedInlineState.get(drawer) !== open) {
        cancelInlineDrawerMotion(parts.content);
    }
    projectDisclosure(parts.control, parts.content, open);
    projectedInlineState.set(drawer, open);
}

/** @param {HTMLElement} drawer */
function initializeInlineDrawer(drawer) {
    if (!isInstance(drawer)) return;
    const parts = getInlineParts(drawer);
    if (!parts) return;
    projectInlineDrawer(drawer, parts);
    inlineDrawerByIcon.set(parts.icon, drawer);
    stateObserver?.observe(parts.icon, { attributes: true, attributeFilter: ['class'] });
}

/** @param {HTMLElement} drawer @param {InlineParts} parts @param {boolean} open */
function commitInlineState(drawer, parts, open) {
    parts.icon.classList.toggle('up', open);
    parts.icon.classList.toggle('down', !open);
    parts.icon.classList.toggle('fa-circle-chevron-up', open);
    parts.icon.classList.toggle('fa-circle-chevron-down', !open);
    projectDisclosure(parts.control, parts.content, open);
    projectedInlineState.set(drawer, open);
}

/**
 * Animated user activation notifies lazy editors before changing display.
 * @param {HTMLElement} drawer
 * @param {number} durationMs
 */
export function toggleInlineDrawer(drawer, durationMs) {
    initDrawers();
    initializeInlineDrawer(drawer);
    const parts = getInlineParts(drawer);
    if (!parts) return false;
    const open = !readInlineState(parts);
    cancelInlineDrawerMotion(parts.content);
    commitInlineState(drawer, parts, open);
    drawer.dispatchEvent(new CustomEvent('inline-drawer-toggle', { bubbles: true, detail: { open } }));
    const currentOpen = isInlineDrawerOpen(drawer);
    if (currentOpen !== open) return currentOpen;
    const motion = setInlineDrawerContentOpen(parts.content, open, { durationMs });
    void motion.then(finished => {
        if (finished && isInlineDrawerOpen(drawer) === open) {
            drawer.dispatchEvent(new CustomEvent('inline-drawer-motion-complete', { bubbles: true, detail: { open } }));
        }
    });
    return open;
}

/**
 * The public instant path historically notifies after display, without detail.
 * @param {HTMLElement} drawer
 * @param {boolean} open
 */
export function setInlineDrawerOpen(drawer, open) {
    initDrawers();
    initializeInlineDrawer(drawer);
    const parts = getInlineParts(drawer);
    if (!parts) return;
    commitInlineState(drawer, parts, open);
    void setInlineDrawerContentOpen(parts.content, open, { durationMs: 0 });
    drawer.dispatchEvent(new CustomEvent('inline-drawer-toggle', { bubbles: true }));
}

/** @param {Element} element */
function initializeDrawer(element) {
    if (!isHTMLElement(element)) return;
    if (element.matches('.drawer')) initializeTopLevelDrawer(element);
    if (element.matches('.inline-drawer')) initializeInlineDrawer(element);
}

const drawerSelector = '.drawer, .inline-drawer';

/** @param {MutationRecord[]} mutations */
function discoverDrawers(mutations) {
    // A plugin can mount hundreds of controls under one inline drawer in one
    // task. Project its final state once, without replaying disclosure writes.
    const drawers = new Set();
    for (const { addedNodes } of mutations) {
        for (const node of addedNodes) {
            if (!isElement(node) || !node.isConnected) continue;
            const owner = node.parentElement?.closest(drawerSelector);
            if (owner) drawers.add(owner);
            if (node.matches(drawerSelector)) drawers.add(node);
            if (node.firstElementChild) {
                for (const drawer of node.querySelectorAll(drawerSelector)) drawers.add(drawer);
            }
        }
    }
    drawers.forEach(initializeDrawer);
}

/** Discover instances; observe only their state-bearing elements, including moved panels. */
export function initDrawers() {
    if (initializedDocument === document || !document.body) return;
    initializedDocument = document;
    stateObserver = new MutationObserver(mutations => {
        for (const { target } of mutations) {
            if (!isHTMLElement(target)) continue;
            if (projectedTopLevelState.has(target)) projectTopLevelDrawer(target);
            const drawer = inlineDrawerByIcon.get(target);
            if (!drawer) continue;
            const parts = getInlineParts(drawer);
            if (!parts) continue;
            projectInlineDrawer(drawer, parts);
        }
    });
    document.body.querySelectorAll(drawerSelector).forEach(initializeDrawer);
    const discoveryObserver = new MutationObserver(discoverDrawers);
    discoveryObserver.observe(document.body, { childList: true, subtree: true });
}
