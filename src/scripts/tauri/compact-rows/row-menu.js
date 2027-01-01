// @ts-check

import { Popper } from '../../../lib.js';
import { pushBackNavigationHandler } from '../../../tauri/main/services/back-navigation/back-handler-stack.js';
import { setAriaRelation } from '../../dom-handlers.js';
import { translate } from '../../i18n.js';
import { initPopupMenu } from '../../popup-menu.js';

const STYLE_ID = 'tauritavern-compact-rows-style';

/**
 * Hides an upstream control that a compact row offers through its ⋯ menu. The control keeps
 * its id and handlers; the menu item is its keyboard, screen reader and Agent entry point.
 */
export const FOLDED_CLASS = 'tt-row-folded';

/**
 * @typedef {object} RowMenuItem
 * @property {string} label Visible text, already translated
 * @property {string} icon Font Awesome name without `fa-`
 * @property {() => void} onSelect Runs after the menu has closed
 * @property {string} [description] Longer explanation, shown as the tooltip
 * @property {boolean} [pressed] Makes the item a toggle in this state
 * @property {boolean} [danger] Destructive action, drawn in the warning color
 * @property {boolean} [separatorBefore] Draws a rule above the item
 * @property {string | undefined} [disabledReason] Makes the item unavailable, saying why
 */

/** Loads the compact-row and row-menu styles once; `FOLDED_CLASS` is defined there. */
export function ensureCompactRowsStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const link = document.createElement('link');
    link.id = STYLE_ID;
    link.rel = 'stylesheet';
    link.href = new URL('./compact-rows.css', import.meta.url).href;
    document.head.append(link);
}

/**
 * @param {string} icon
 * @returns {HTMLElement}
 */
function renderIcon(icon) {
    const slot = document.createElement('span');
    slot.className = 'tt-row-menu-icon';
    slot.setAttribute('aria-hidden', 'true');
    const glyph = document.createElement('i');
    glyph.className = `fa-solid fa-${icon}`;
    slot.append(glyph);
    return slot;
}

/**
 * @param {RowMenuItem} item
 * @returns {HTMLButtonElement}
 */
function renderItem(item) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'list-group-item interactable';
    button.classList.toggle('tt-row-menu-danger', Boolean(item.danger));
    button.classList.toggle('tt-row-menu-separated', Boolean(item.separatorBefore));
    if (item.description) button.title = item.description;
    if (item.pressed !== undefined) button.setAttribute('aria-pressed', String(item.pressed));
    button.append(renderIcon(item.icon), item.label);
    if (item.disabledReason === undefined) {
        button.addEventListener('click', item.onSelect);
        return button;
    }
    // Not native `disabled`: the item stays in the focus order, so its reason can be read.
    button.setAttribute('aria-disabled', 'true');
    const reason = document.createElement('small');
    reason.textContent = item.disabledReason;
    reason.setAttribute('aria-hidden', 'true');
    button.append(reason);
    setAriaRelation(button, 'describedby', reason);
    return button;
}

/**
 * Creates a compact row's ⋯ button with its menu; the caller places the button. The menu
 * lives on `<body>` so drawers cannot clip it, and opens, closes and moves focus through
 * `initPopupMenu`; the Android back button closes it. Items are read on every open, so their
 * states stay current.
 * @param {object} options
 * @param {string} options.id The menu's id; the button gets `${id}_button`
 * @param {string} options.subjectId Id of the text naming what the row acts on; the button
 *   reads as "More" followed by it
 * @param {() => RowMenuItem[]} options.items
 * @returns {HTMLButtonElement}
 */
export function createRowMenu({ id, subjectId, items }) {
    ensureCompactRowsStyle();
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `${id}_button`;
    button.className = 'menu_button menu_button_icon tt-row-menu-button';
    button.title = translate('More');
    button.setAttribute('aria-labelledby', `${button.id} ${subjectId}`);
    button.innerHTML = '<i class="fa-fw fa-solid fa-ellipsis" aria-hidden="true"></i>';

    const panel = document.createElement('div');
    panel.id = id;
    panel.className = 'list-group tt-row-menu';
    panel.style.display = 'none';
    document.body.append(panel);

    /** @type {ReturnType<typeof Popper.createPopper> | null} */
    let popper = null;
    const menu = initPopupMenu(button, panel, {
        onOpen() {
            panel.replaceChildren(...items().map(renderItem));
            // Created on first open: Popper follows the scroll containers around the button
            // when it is created, and panel parking keeps the row elsewhere until the drawer opens.
            popper ??= Popper.createPopper(button, panel, {
                placement: 'bottom-end',
                strategy: 'fixed',
                modifiers: [{ name: 'flip', options: { fallbackPlacements: ['top-end'] } }],
            });
            void popper.update();
        },
        closesOnClick: target => Boolean(target.closest('button:not([aria-disabled="true"])')),
    });
    // The Android back button closes the menu before its drawer.
    pushBackNavigationHandler(() => {
        if (!menu.isOpen()) return false;
        menu.close();
        return true;
    });
    return button;
}
