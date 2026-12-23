import { t } from '../../i18n.js';
import { createRowMenu } from '../../tauri/compact-rows/row-menu.js';

/**
 * A second view of the Connection Manager selector: the "Model | select | save | ⋯" row above
 * the preset row in the AI Response Configuration panel. The API panel's selector and buttons
 * stay the only owner; this row copies the options and passes every action on to them.
 * @param {object} options
 * @param {HTMLSelectElement} options.source The Connection Manager selector
 * @param {HTMLElement} options.saveButton Its save button
 * @param {() => import('../../tauri/compact-rows/row-menu.js').RowMenuItem[]} options.items Menu items
 * @returns {{ sync: () => void }} `sync` copies the source's options and selection
 */
export function installModelRow({ source, saveButton, items }) {
    const container = document.getElementById('respective-presets-block');
    if (!container) {
        throw new Error('Connection Manager: #respective-presets-block not found');
    }

    const label = document.createElement('label');
    label.id = 'tt_model_label';
    label.className = 'tt-sel-label';
    label.htmlFor = 'tt_model_select';
    label.textContent = t`Model`;
    const select = document.createElement('select');
    select.id = 'tt_model_select';
    select.className = 'text_pole';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'menu_button menu_button_icon';
    save.title = saveButton.title;
    save.setAttribute('aria-label', saveButton.title);
    save.innerHTML = '<i class="fa-fw fa-solid fa-save" aria-hidden="true"></i>';
    save.addEventListener('click', () => saveButton.click());
    select.addEventListener('change', () => {
        source.value = select.value;
        source.dispatchEvent(new Event('change'));
    });

    const row = document.createElement('div');
    row.className = 'tt-sel-row tt-model-row';
    row.append(label, select, save, createRowMenu({ id: 'tt_model_menu', subjectId: label.id, items }));
    container.prepend(row);

    return {
        sync() {
            select.replaceChildren(...[...source.children].map(node => node.cloneNode(true)));
            select.value = source.value;
            // Long names are cut off in the narrow row.
            select.title = select.selectedOptions[0]?.textContent ?? '';
            save.disabled = !source.value;
        },
    };
}
