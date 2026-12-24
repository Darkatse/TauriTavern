import { event_types, eventSource, online_status } from '../../../script.js';
import { t } from '../../i18n.js';
import { chat_completion_sources, getChatCompletionModelControl, model_list, oai_settings, testApiConnection } from '../../openai.js';
import { connectCurrentApiAndWait, getModelOptions } from '../../slash-commands.js';

/**
 * Connects with the settings in the API panel and reads the model IDs they offer.
 * @returns {Promise<string[]>}
 */
async function fetchOfferedModels() {
    await connectCurrentApiAndWait();
    // A failed attempt can leave the previous connection's list behind.
    if (online_status === 'no_connection') return [];
    const received = model_list.map(model => String(model.id ?? '')).filter(Boolean);
    const listed = (getModelOptions(true).options ?? []).map(option => option.value);
    // A source that sends no list has a built-in one.
    if (received.length === 0) return [...new Set(listed)];
    // Most sources list only the chat models they received; OpenAI's control has a built-in list instead.
    const usable = oai_settings.chat_completion_source === chat_completion_sources.OPENAI ? [] : received.filter(model => listed.includes(model));
    return [...new Set(usable.length > 0 ? usable : received)];
}

/** What the offered models depend on. */
function connectionKey() {
    const { chat_completion_source, custom_api_format, custom_url, reverse_proxy } = oai_settings;
    return JSON.stringify([chat_completion_source, custom_api_format, custom_url, reverse_proxy]);
}

/**
 * @param {string} icon Font Awesome name without `fa-`
 * @param {string} label
 * @param {() => void} onClick
 */
function iconButton(icon, label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button menu_button_icon';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<i class="fa-fw fa-solid fa-${icon}" aria-hidden="true"></i>`;
    button.addEventListener('click', onClick);
    return button;
}

/** The Custom source's own model controls. The list stands in for them; they stay in the page as the setting's owner. */
function hideCustomModelFields() {
    for (const id of ['custom_model_id', 'model_custom_select']) {
        document.getElementById(id).parentElement.classList.add('displayNone');
        document.getElementById(`${id}_label`).closest('h4').classList.add('displayNone');
    }
}

/**
 * The model list of the API panel, at the place of the source's model control. Each model has its
 * own box; filling the last one adds an empty box below. A box's magnifier picks from the models
 * the connection offers, its paper plane sends that model a test message, and its radio button
 * selects the model in use.
 *
 * Like the rest of the panel it is a draft: saving a Connection Manager item stores it.
 * @param {object} options
 * @param {(model: string) => Promise<unknown>} options.useModel Puts a model in use
 * @param {(model: string) => void} options.onModelInUse Called with the model in use, wherever it was set
 * @param {() => void} options.onSourceChanged Called when another source is selected, to `load` its list
 * @returns {{ load: (models: string[]) => void, read: () => string[], current: () => string }} `load`
 *   shows a saved list, or only the model in use when it is empty; `read` returns the list and
 *   `current` the model in use
 */
export function installChannelModels({ useModel, onModelInUse, onSourceChanged }) {
    const block = document.createElement('div');
    block.id = 'tt_channel_models';
    const toolbar = document.createElement('div');
    toolbar.className = 'tt-channel-toolbar';
    const heading = document.createElement('h4');
    heading.textContent = t`Models`;
    const list = document.createElement('div');
    list.className = 'tt-channel-models';
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', t`Models`);
    const status = document.createElement('small');
    status.setAttribute('role', 'status');

    // One picker, moved under the box it fills.
    const picker = document.createElement('div');
    picker.className = 'tt-channel-picker';
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text_pole';
    search.placeholder = t`Search models`;
    search.setAttribute('aria-label', t`Search models`);
    const choices = document.createElement('div');
    choices.className = 'tt-channel-choices';
    picker.append(search, choices);
    /** @type {string[]} */
    let offered = [];
    let offeredBy = '';
    /** @type {HTMLInputElement | null} */
    let picking = null;
    let saved = '';

    const boxes = () => [.../** @type {NodeListOf<HTMLInputElement>} */ (list.querySelectorAll('.tt-channel-model > .text_pole'))];
    const radioOf = (/** @type {HTMLInputElement} */ box) => /** @type {HTMLInputElement} */ (box.parentElement.querySelector('input[type="radio"]'));
    const inUse = () => boxes().find(box => radioOf(box).checked);
    const read = () => [...new Set(boxes().map(box => box.value.trim()).filter(Boolean))];
    const liveModel = () => String(oai_settings[getChatCompletionModelControl(oai_settings.chat_completion_source)?.settingKey] ?? '');

    function closePicker() {
        picking = null;
        picker.remove();
    }

    function renderChoices() {
        const query = search.value.trim().toLowerCase();
        const taken = new Set(read());
        choices.replaceChildren(...offered.filter(model => model.toLowerCase().includes(query)).map((model) => {
            const choice = document.createElement('button');
            choice.type = 'button';
            choice.className = 'list-group-item';
            choice.textContent = model;
            choice.disabled = taken.has(model);
            choice.addEventListener('click', () => {
                const box = picking;
                closePicker();
                box.value = model;
                commit(box);
                boxes().at(-1).focus();
            });
            return choice;
        }));
    }

    /** @returns {Promise<boolean>} Whether the connection offers any */
    async function loadOffered() {
        const connection = connectionKey();
        status.textContent = t`Loading models…`;
        const models = await fetchOfferedModels();
        // The panel shows another connection by now.
        if (connectionKey() !== connection) return false;
        offered = models;
        offeredBy = connection;
        keepEmptyBox();
        if (offered.length === 0) status.textContent = t`No models received. Check the connection, or enter a model ID.`;
        return offered.length > 0;
    }

    async function togglePicker(/** @type {HTMLInputElement} */ box) {
        const reopen = picking !== box;
        closePicker();
        if (!reopen) return;
        const isLoaded = offered.length > 0 && offeredBy === connectionKey();
        if ((!isLoaded && !await loadOffered()) || !box.isConnected) return;
        picking = box;
        search.value = '';
        box.parentElement.after(picker);
        renderChoices();
        search.focus();
    }

    /** Takes over a changed box: it goes in use when it was, or when no other model is. */
    function commit(/** @type {HTMLInputElement} */ box) {
        if (!box.value.trim()) {
            drop(box);
            return;
        }
        keepEmptyBox();
        if (!inUse() || inUse() === box) void use(box);
    }

    /** Takes a box out of the list; when it was in use, the first model left takes over. */
    function drop(/** @type {HTMLInputElement} */ box) {
        const wasInUse = inUse() === box;
        closePicker();
        box.parentElement.remove();
        keepEmptyBox();
        const next = boxes().find(other => other.value.trim());
        if (wasInUse && next) void use(next);
    }

    async function use(/** @type {HTMLInputElement} */ box) {
        radioOf(box).checked = true;
        const model = box.value.trim();
        if (model === liveModel()) return;
        try {
            await useModel(model);
        } catch (error) {
            console.error('Failed to use the model', error);
            toastr.error(t`Could not switch to "${model}"`);
        }
        syncModelInUse();
    }

    function remove(/** @type {HTMLInputElement} */ box) {
        const index = boxes().indexOf(box);
        drop(box);
        boxes()[Math.min(index, boxes().length - 1)].focus();
    }

    /** Tests a box's model without putting it in use. */
    async function test(/** @type {HTMLInputElement} */ box, /** @type {HTMLButtonElement} */ button) {
        const icon = button.querySelector('i');
        button.disabled = true;
        icon.className = 'fa-fw fa-solid fa-spinner fa-spin';
        try {
            await testApiConnection(box.value.trim());
        } finally {
            icon.className = 'fa-fw fa-solid fa-paper-plane';
            keepEmptyBox();
        }
    }

    function addBox(value = '') {
        const row = document.createElement('div');
        row.className = 'tt-channel-model';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'tt_channel_model_in_use';
        radio.title = t`Use this model`;
        radio.setAttribute('aria-label', t`Use this model`);
        const box = document.createElement('input');
        box.className = 'text_pole';
        box.value = value;
        box.autocomplete = 'off';
        box.placeholder = t`Model ID`;
        box.setAttribute('aria-label', t`Model ID`);
        radio.disabled = !value;
        radio.addEventListener('change', () => void use(box));
        box.addEventListener('input', keepEmptyBox);
        // On leaving the box: half-typed IDs must not reach the setting.
        box.addEventListener('change', () => commit(box));
        box.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || event.isComposing) return;
            event.preventDefault();
            const all = boxes();
            all[Math.min(all.indexOf(box) + 1, all.length - 1)].focus();
        });
        const tester = iconButton('paper-plane', t`Test Message`, () => void test(box, tester));
        tester.classList.add('tt-channel-test');
        tester.title = t`Verifies your API connection by sending a short test message. Be aware that you'll be credited for it!`;
        row.append(
            radio,
            box,
            iconButton('magnifying-glass', t`Pick a model`, () => void togglePicker(box)),
            tester,
            iconButton('xmark', t`Remove`, () => remove(box)),
        );
        list.append(row);
        return box;
    }

    function keepEmptyBox() {
        const last = boxes().at(-1);
        if (!last || last.value.trim()) addBox();
        for (const box of boxes()) {
            radioOf(box).disabled = !box.value.trim();
            const tester = /** @type {HTMLButtonElement} */ (box.parentElement.querySelector('.tt-channel-test'));
            tester.disabled = !box.value.trim() || tester.querySelector('.fa-spin') !== null;
        }
        status.textContent = read().join('\n') === saved ? '' : t`Save above to keep this model list.`;
    }

    /** Follows a model set elsewhere: it replaces a lone model, and joins a list of several. */
    function syncModelInUse() {
        const model = liveModel();
        if (!model) return;
        onModelInUse(model);
        if (inUse()?.value.trim() === model) return;
        const filled = boxes().filter(box => box.value.trim());
        let box = filled.find(other => other.value.trim() === model);
        if (!box) {
            box = filled.length === 1 ? filled[0] : boxes().find(other => !other.value.trim()) ?? addBox();
            box.value = model;
        }
        keepEmptyBox();
        radioOf(box).checked = true;
    }

    function fill(/** @type {string[]} */ models) {
        closePicker();
        list.replaceChildren();
        models.forEach(model => addBox(model));
        keepEmptyBox();
        syncModelInUse();
    }

    function load(/** @type {string[]} */ models) {
        fill(models);
        saved = read().join('\n');
        keepEmptyBox();
    }

    /** Moves the list to the current source's model control. */
    function place() {
        const control = document.querySelector(getChatCompletionModelControl(oai_settings.chat_completion_source)?.selector);
        // Each model of the list has its own.
        document.getElementById('test_api_button').classList.toggle('displayNone', Boolean(control));
        if (!control) return;
        const wrapper = control.parentElement.matches('.flex-container') ? control.parentElement : control;
        const drawn = wrapper.nextElementSibling;
        (drawn?.matches('.select2') ? drawn : wrapper).after(block);
    }

    const pullAll = document.createElement('button');
    pullAll.type = 'button';
    pullAll.className = 'menu_button menu_button_icon';
    pullAll.innerHTML = '<i class="fa-fw fa-solid fa-cloud-arrow-down" aria-hidden="true"></i>';
    pullAll.append(t`Add all models`);
    pullAll.addEventListener('click', async () => {
        if (!await loadOffered()) return;
        const before = read();
        const merged = [...new Set([...before, ...offered])];
        fill(merged);
        status.prepend(t`Added ${merged.length - before.length} models.`, ' ');
    });
    toolbar.append(heading, pullAll, iconButton('trash-can', t`Remove all but the model in use`, () => fill([])));

    search.addEventListener('input', renderChoices);
    search.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        /** @type {HTMLButtonElement | null} */ (choices.querySelector('button:not(:disabled)'))?.click();
    });

    block.append(toolbar, list, status);
    hideCustomModelFields();
    place();
    let source = oai_settings.chat_completion_source;
    eventSource.on(event_types.CHATCOMPLETION_SOURCE_CHANGED, () => {
        // Other settings announce the source too, such as the unlocked context size.
        if (source === oai_settings.chat_completion_source) return;
        source = oai_settings.chat_completion_source;
        place();
        onSourceChanged();
    });
    eventSource.on(event_types.CHATCOMPLETION_MODEL_CHANGED, syncModelInUse);
    $(getChatCompletionModelControl(chat_completion_sources.CUSTOM).selector).on('input', syncModelInUse);

    return { load, read, current: liveModel };
}
