import { main_api } from '../../../script.js';
import { t } from '../../i18n.js';
import { createRowMenu } from '../../tauri/compact-rows/row-menu.js';
import { currentModel, listModels, subscribeModels } from '../../tauritavern/model-list.js';

/**
 * Fills a menu with entries of `api.models`: those of the current API type first, those of the
 * other type in one group at the end. Selecting one of the latter switches the type.
 * @param {HTMLSelectElement} select
 * @param {TauriTavernModel[]} models
 * @param {string} selectedId
 * @param {(models: TauriTavernModel[]) => HTMLElement[]} renderChannels Renders the channels' entries of the current type
 */
function renderMenu(select, models, selectedId, renderChannels) {
    const currentType = main_api === 'openai' ? 'chat' : 'text';
    const current = models.filter(model => model.type === currentType);
    select.replaceChildren(
        makeOption({ id: '', name: '<None>' }),
        ...renderChannels(current.filter(model => model.channel)),
        ...makeGroup(t`Older Connection Profiles`, current.filter(model => !model.channel)),
        ...makeGroup(currentType === 'chat' ? t`Text Completion` : t`Chat Completion`, models.filter(model => model.type !== currentType)),
    );
    select.value = selectedId;
}

function makeOption(/** @type {{ id: string, name: string }} */ { id, name }) {
    return new Option(name, id);
}

/** @returns {HTMLElement[]} Nothing for an empty group */
function makeGroup(/** @type {string} */ label, /** @type {TauriTavernModel[]} */ models) {
    if (models.length === 0) return [];
    const group = document.createElement('optgroup');
    group.label = label;
    group.append(...models.map(makeOption));
    return [group];
}

/**
 * Fills the API panel's selector: one entry per channel, by its name. The model list below it
 * selects among the channel's models; selecting a channel starts with its default one.
 * @param {HTMLSelectElement} select
 */
export function renderChannelOptions(select) {
    /** @type {Map<string, TauriTavernModel>} */
    const entries = new Map();
    const keyOf = (/** @type {TauriTavernModel} */ { id, channel }) => channel ? `channel:${channel.id}` : id;
    for (const model of listModels()) {
        // A channel's default model comes first, and goes by the channel's ID.
        if (!entries.has(keyOf(model))) entries.set(keyOf(model), { ...model, name: model.channel?.name ?? model.name });
    }
    const current = currentModel();
    renderMenu(select, [...entries.values()], current ? entries.get(keyOf(current)).id : '', channels => channels.map(makeOption));
}

/** Fills the model row: every model, grouped by channel; one with a single model reads as its name. */
function renderModelOptions(/** @type {HTMLSelectElement} */ select) {
    renderMenu(select, listModels(), currentModel()?.id ?? '', (models) => {
        /** @type {Map<string, TauriTavernModel[]>} */
        const channels = new Map();
        for (const model of models) {
            channels.set(model.channel.id, [...channels.get(model.channel.id) ?? [], model]);
        }
        const several = [...channels.values()].filter(group => group.length > 1);
        const single = [...channels.values()].filter(group => group.length === 1).flat();
        return [
            ...several.flatMap(group => makeGroup(group[0].channel.name, group)),
            ...makeGroup(t`Single-Model Connections`, single),
        ];
    });
}

/**
 * The "Model | select | save | ⋯" row above the preset row in the AI Response Configuration panel.
 * Saving and the menu's actions stay with the API panel's buttons.
 * @param {object} options
 * @param {(id: string) => void} options.onSelect Selects an entry of `api.models`, or none for an empty ID
 * @param {HTMLElement} options.saveButton The API panel's save button
 * @param {() => import('../../tauri/compact-rows/row-menu.js').RowMenuItem[]} options.items Menu items
 */
export function installModelRow({ onSelect, saveButton, items }) {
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
    select.addEventListener('change', () => onSelect(select.value));

    const row = document.createElement('div');
    row.className = 'tt-sel-row tt-model-row';
    row.append(label, select, save, createRowMenu({ id: 'tt_model_menu', subjectId: label.id, items }));
    container.prepend(row);

    subscribeModels(() => {
        renderModelOptions(select);
        // Long names are cut off in the narrow row.
        select.title = select.selectedOptions[0]?.textContent ?? '';
        save.disabled = !select.value;
    });
}
