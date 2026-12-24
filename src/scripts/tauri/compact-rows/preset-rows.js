// @ts-check

import { translate } from '../../i18n.js';
import { exportOpenAIPreset } from '../../openai.js';
import { FOLDED_CLASS, createRowMenu } from './row-menu.js';

/** Chat Completion names its buttons by id; the other presets use `data-preset-manager-*`. */
const OPENAI_BUTTONS = Object.freeze({
    new: '#new_oai_preset',
    import: '#import_oai_preset',
    export: '#export_oai_preset',
    delete: '#delete_oai_preset',
});

/**
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {HTMLElement}
 */
function requireElement(root, selector) {
    const element = root.querySelector(selector);
    if (!(element instanceof HTMLElement)) {
        throw new Error(`Compact preset row: ${selector} not found`);
    }
    return element;
}

/** @param {boolean} includeConnection */
function exportWithConnection(includeConnection) {
    exportOpenAIPreset({ includeConnection }).catch((error) => {
        console.error('Chat Completion preset export failed', error);
        window.toastr?.error?.(error instanceof Error ? error.message : String(error));
    });
}

/**
 * Folds one preset block into "Preset | select | save | extension buttons | ⋯". The header's
 * parts and the less frequent buttons are folded, not removed: their ids and handlers stay the
 * upstream contract, and the menu clicks them. Whatever an extension adds stays visible.
 * @param {HTMLSelectElement} select
 */
function installPresetRow(select) {
    const apiId = String(select.dataset.presetManagerFor);
    const isOpenAI = apiId === 'openai';
    const block = /** @type {HTMLElement} */ (select.closest('#respective-presets-block > *'));
    const row = /** @type {HTMLElement} */ (select.parentElement);
    /** @param {'new' | 'rename' | 'restore' | 'import' | 'export' | 'delete'} name */
    const button = name => requireElement(block, isOpenAI && name in OPENAI_BUTTONS
        ? OPENAI_BUTTONS[/** @type {keyof typeof OPENAI_BUTTONS} */ (name)]
        : `[data-preset-manager-${name}="${apiId}"]`);
    const title = requireElement(block, '.standoutHeader > strong');
    const saveAs = button('new');
    const rename = button('rename');
    const restore = isOpenAI ? null : button('restore');
    const importPreset = button('import');
    const exportPreset = button('export');
    const deletePreset = button('delete');
    const bind = isOpenAI ? /** @type {HTMLInputElement} */ (requireElement(block, '#bind_preset_to_connection')) : null;
    const docs = title.querySelector('a.notes-link') ?? document.querySelector('#left-nav-panel > a.topRightInset');

    /** @returns {import('./row-menu.js').RowMenuItem[]} */
    const items = () => [
        { label: translate('Save preset as'), icon: 'file-circle-plus', onSelect: () => saveAs.click() },
        { label: translate('Rename current preset'), icon: 'pencil', onSelect: () => rename.click() },
        ...(restore ? [{ label: translate('Restore current preset'), icon: 'recycle', onSelect: () => restore.click() }] : []),
        { label: translate('Import preset'), icon: 'file-import', separatorBefore: true, onSelect: () => importPreset.click() },
        // Chat Completion offers the two answers of its export button's connection question.
        ...(isOpenAI ? [{
            label: translate('Export preset'),
            description: translate('Do not export connection data'),
            icon: 'file-export',
            onSelect: () => exportWithConnection(false),
        }, {
            label: translate('Export preset with connection'),
            description: translate('Export connection data'),
            icon: 'file-export',
            onSelect: () => exportWithConnection(true),
        }] : [{ label: translate('Export preset'), icon: 'file-export', onSelect: () => exportPreset.click() }]),
        ...(bind ? [{
            label: translate('Bind presets to API connections'),
            icon: bind.checked ? 'link' : 'link-slash',
            pressed: bind.checked,
            // Connection Manager disables the toggle, saying why, while the selected item decides the connection.
            disabledReason: bind.disabled ? bind.title : undefined,
            separatorBefore: true,
            onSelect: () => bind.click(),
        }] : []),
        ...(docs instanceof HTMLElement ? [{ label: translate('Docs'), icon: 'circle-question', separatorBefore: true, onSelect: () => docs.click() }] : []),
        { label: translate('Delete the preset'), icon: 'trash-can', danger: true, separatorBefore: true, onSelect: () => deletePreset.click() },
    ];

    const label = document.createElement('span');
    label.className = 'tt-sel-label';
    label.textContent = translate('Preset');
    // The select keeps its full name from the folded title.
    label.setAttribute('aria-hidden', 'true');
    block.classList.add('tt-compact-presets');
    // One gap spaces the label, the select and every button.
    row.classList.remove('flexNoGap');
    row.classList.add('tt-sel-row');
    row.prepend(label);
    row.append(createRowMenu({
        id: `tt_preset_menu_${apiId}`,
        subjectId: String(select.getAttribute('aria-labelledby')),
        items,
    }));
    const folded = [title, saveAs, rename, restore, importPreset, exportPreset, deletePreset, bind?.closest('label')];
    for (const element of folded) element?.classList.add(FOLDED_CLASS);
}

/**
 * Installs the compact row of every API's preset block. Runs before system extensions mount
 * their preset buttons and before panel parking can detach the blocks.
 */
export function installCompactPresetRows() {
    for (const select of document.querySelectorAll('#respective-presets-block select[data-preset-manager-for]')) {
        installPresetRow(/** @type {HTMLSelectElement} */ (select));
    }
    // Both float over the corner the folded titles left free, where the first row is now. The menus offer the link.
    for (const element of document.querySelectorAll('#clickSlidersTips, #left-nav-panel > a.topRightInset')) {
        element.classList.add(FOLDED_CLASS);
    }
}
