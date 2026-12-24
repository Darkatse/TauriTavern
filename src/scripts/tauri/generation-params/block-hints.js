// @ts-check

import { translate } from '../../i18n.js';

/** What upstream prints under a control to explain it. */
const DESCRIPTIONS = '.toggle-description, .range-input-description';

/** Says why its control is off right now, so it stays in sight. */
const STATUS_ID = 'openrouter_interleaved_thinking_disabled_hint';

/**
 * Upstream hides the parts that do not apply to the source with an inline `display`.
 * @param {Node} node
 * @returns {string}
 */
function readShownText(node) {
    if (!(node instanceof HTMLElement)) return node.textContent ?? '';
    return node.style.display === 'none' ? '' : [...node.childNodes].map(readShownText).join(' ');
}

/**
 * Fold the descriptions behind an info button next to the label: hovering shows the text, a click
 * opens it in place, which also works without a mouse.
 * @param {string} scope
 * @returns {() => void} Refreshes the buttons after upstream changed which descriptions apply
 */
export function installBlockHints(scope) {
    /** @type {Map<HTMLElement, HTMLElement[]>} */
    const blocks = new Map();
    for (const root of document.querySelectorAll(scope)) {
        for (const description of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll(DESCRIPTIONS))) {
            const block = description.parentElement?.closest('[data-source], .range-block');
            if (!(block instanceof HTMLElement) || description.id === STATUS_ID) continue;
            blocks.set(block, [...blocks.get(block) ?? [], description]);
        }
    }

    const hints = [...blocks].flatMap(([block, descriptions]) => {
        const label = block.querySelector('.range-block-title, label');
        if (!label) return [];
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tt-gp-hint';
        button.ariaLabel = translate('Show description');
        button.innerHTML = '<i class="fa-solid fa-circle-info" aria-hidden="true"></i>';
        const setOpen = (/** @type {boolean} */ open) => {
            button.setAttribute('aria-expanded', String(open));
            for (const description of descriptions) description.classList.toggle('tt-gp-hint-folded', !open);
        };
        button.addEventListener('click', event => {
            // Inside a label the click would also reach its control.
            event.preventDefault();
            setOpen(button.ariaExpanded !== 'true');
        });
        setOpen(false);
        // Localization replaces the contents of a label whose key is not for an attribute (`[title]…`).
        const isReplaced = label.getAttribute('data-i18n')?.split(';').some(key => !key.startsWith('['));
        if (isReplaced) label.after(button); else label.append(button);
        return [{ button, descriptions }];
    });

    return () => {
        for (const { button, descriptions } of hints) {
            button.title = descriptions.map(readShownText).join(' ').replace(/\s+/g, ' ').trim();
            button.hidden = !button.title;
        }
    };
}
