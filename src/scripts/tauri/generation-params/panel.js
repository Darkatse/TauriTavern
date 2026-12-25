// @ts-check

import { saveSettingsDebounced } from '../../../script.js';
import { eventSource, event_types } from '../../events.js';
import { translate } from '../../i18n.js';
import { getControlLabel } from '../../dom-handlers.js';
import { oai_settings, settingsToUpdate } from '../../openai.js';
import { getActiveIosPolicyCapabilities } from '../../tauritavern/ios-policy.js';
import { mountCodeMirrorEditor } from '../codemirror-editor.js';
import { installBlockHints } from './block-hints.js';
import { readBodyChanges, writeBodyChanges } from './body-changes.js';
import { openBodyEditor } from './body-editor.js';
import { COMPACT_CONTROL_IDS, DRAWERS, EXCLUDED_PRESET_KEYS, FORM_ONLY_KEYS, PANEL_SCOPE, PAYLOAD_KEYS } from './catalog.js';
import { getHiddenBlocks, setBlockHidden } from './hidden-blocks.js';
import { parseParams, serializeParams } from './json-view.js';
import { getOmittedParams, setParamOmitted } from './omission.js';
import { buildShownBody, diffBody, findFormFields, replacesParam } from './request-body.js';

const HIDDEN_CLASS = 'tt-gp-hidden';
const UNUSED_CLASS = 'tt-gp-unused';
/** What explains a parameter stays when the rest of its row is folded. */
const EXPLANATIONS = '.tt-gp-hint, .toggle-description, .range-input-description, .fa-circle-info';
const STYLE_ID = 'tauritavern-generation-params-style';
const COLLAPSED_KEY = 'tt:generationParams:collapsed';

/**
 * `key` is the payload key for `request`, the `oai_settings` field for
 * `toggle`, and a stable local id for `local`.
 * @typedef {{ kind: 'request' | 'toggle' | 'local', key: string, settingsKey: string }} GenerationParam
 * @typedef {{ param: GenerationParam, block: HTMLElement, control: HTMLElement }} Entry
 */

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const link = document.createElement('link');
    link.id = STYLE_ID;
    link.rel = 'stylesheet';
    link.href = new URL('./panel.css', import.meta.url).href;
    document.head.append(link);
}

/**
 * Discover managed blocks from upstream's own preset table. Upstream toggles
 * `[data-source]` blocks with jQuery `.toggle()` when the source changes; that
 * inline `display` stays the single source of truth for "supported here".
 * Our own visibility is layered on top via a class. jQuery's show path writes
 * `display:block` when it finds an element hidden by computed style, so
 * `sync()` normalises any inline value other than `none` back to `''`.
 * @returns {Entry[]}
 */
function resolveEntries() {
    /** @type {Entry[]} */
    const found = [];
    for (const [presetKey, [selector, settingsKey, isCheckbox]] of Object.entries(settingsToUpdate)) {
        if (!selector || EXCLUDED_PRESET_KEYS.has(presetKey)) continue;
        const control = document.querySelector(selector);
        if (!(control instanceof HTMLElement) || !control.closest(PANEL_SCOPE)) continue;
        const block = control.closest('[data-source], .range-block, .inline-drawer');
        if (!(block instanceof HTMLElement)) continue;
        const kind = isCheckbox ? 'toggle' : presetKey in PAYLOAD_KEYS ? 'request' : 'local';
        const key = kind === 'request' ? PAYLOAD_KEYS[presetKey] : kind === 'toggle' ? settingsKey : presetKey;
        found.push({ param: { kind, key, settingsKey }, block, control });
    }
    for (const { key, controlId } of DRAWERS) {
        const control = document.getElementById(controlId);
        const block = control?.closest('.inline-drawer');
        if (control instanceof HTMLElement && block instanceof HTMLElement) {
            found.push({ param: { kind: 'local', key, settingsKey: key }, block, control });
        }
    }

    // A control nested inside another managed block (e.g. image quality under
    // media inlining) is part of that block, not a separate parameter.
    /** @type {Entry[]} */
    const kept = [];
    for (const entry of found) {
        if (kept.some(other => other.block.contains(entry.block))) continue;
        for (let i = kept.length - 1; i >= 0; i--) {
            if (entry.block.contains(kept[i].block)) kept.splice(i, 1);
        }
        kept.push(entry);
    }
    return kept.sort((a, b) => (a.block.compareDocumentPosition(b.block) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
}

/** @param {string} text */
function isJson(text) {
    try {
        JSON.parse(text);
        return true;
    } catch {
        return false;
    }
}

/** @param {string} text */
function formatJson(text) {
    return isJson(text) ? JSON.stringify(JSON.parse(text), null, 2) : text;
}

/** Upstream element carrying the block's label. */
function labelElementOf(/** @type {Entry} */ { block, control }) {
    const owner = block.matches('.inline-drawer') ? block.querySelector('.inline-drawer-icon') : control;
    return owner ? getControlLabel(owner) : null;
}

/** Localized label straight from upstream markup, so no parallel i18n table. */
function labelOf(/** @type {Entry} */ entry) {
    return labelElementOf(entry)?.textContent?.replace(/\s+/g, ' ').trim() || entry.param.key;
}

/** @param {Entry} entry */
const isSupported = entry => entry.block.style.display !== 'none';

/** Whether the parameter is in use: sent, or turned on. @param {Entry} entry */
function isActive({ param }) {
    switch (param.kind) {
        case 'toggle': return Boolean(/** @type {Record<string, unknown>} */ (oai_settings)[param.settingsKey]);
        case 'local': return !getHiddenBlocks().includes(param.key);
        default: return !getOmittedParams(oai_settings).includes(param.key);
    }
}

/** Values that send nothing, although nothing omits the parameter. @type {Record<string, () => boolean>} */
const SENDS_NOTHING = {
    logit_bias: () => !oai_settings.bias_presets[oai_settings.bias_preset_selected]?.length,
    seed: () => oai_settings.seed < 0,
};

/** Added in this session: a row whose value sends nothing yet waits for one. @type {Set<Entry>} */
const added = new Set();

/** The panel lists what is in use. @param {Entry} entry */
const isUsed = entry => isActive(entry) && (added.has(entry) || !SENDS_NOTHING[entry.param.key]?.());

/**
 * Request params flip the omission list; toggles drive the upstream checkbox
 * so upstream handlers keep owning `oai_settings` and persistence.
 * @param {Entry} entry
 * @param {boolean} active
 */
function setActive({ param, control }, active) {
    switch (param.kind) {
        case 'toggle': {
            if (!(control instanceof HTMLInputElement) || control.checked === active) return;
            control.checked = active;
            control.dispatchEvent(new Event('input', { bubbles: true }));
            control.dispatchEvent(new Event('change', { bubbles: true }));
            return;
        }
        case 'request':
            if (setParamOmitted(oai_settings, param.key, !active)) {
                saveSettingsDebounced();
            }
            return;
        case 'local':
            setBlockHidden(param.key, !active);
    }
}

/** @param {Entry} entry */
function readValue({ param }) {
    return /** @type {Record<string, unknown>} */ (oai_settings)[param.settingsKey];
}

/**
 * Write through the upstream control so its own `input` handler owns
 * `oai_settings`, counters and persistence, exactly like preset loading.
 * @param {Entry} entry
 * @param {unknown} value
 */
function writeValue(entry, value) {
    const { control } = entry;
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) return;
    if (readValue(entry) === value) return;
    control.value = String(value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
    // A slider rounds to its step; the setting keeps the exact value, as it does from a preset.
    /** @type {Record<string, unknown>} */ (oai_settings)[entry.param.settingsKey] = value;
}

/**
 * @param {Entry} entry
 * @returns {import('./json-view.js').FieldType}
 */
function fieldTypeOf({ control }) {
    if (control instanceof HTMLSelectElement) {
        return { type: 'string', options: [...control.options].map(option => option.value) };
    }
    if (control instanceof HTMLTextAreaElement) {
        return { type: 'text' };
    }
    if (control instanceof HTMLInputElement && control.type !== 'checkbox') {
        const bound = (/** @type {string} */ raw) => (raw === '' ? undefined : Number(raw));
        return { type: 'number', min: bound(control.min), max: bound(control.max) };
    }
    return { type: 'boolean' };
}

/** iOS builds can forbid Additional Parameters; the backend then refuses the request. */
const canChangeBody = () => getActiveIosPolicyCapabilities()?.llm?.endpoint_overrides !== false;

const UNREADABLE = 'The Additional Parameters in the API panel are not a list of parameters, or contain a macro without quotes. Edit them there.';

export function installGenerationParamsPanel() {
    const entries = resolveEntries();
    const anchor = entries[0]?.block;
    if (!anchor?.parentElement) {
        throw new Error('Generation parameter blocks not found; cannot install panel');
    }
    ensureStyle();
    const refreshHints = installBlockHints(PANEL_SCOPE);
    for (const id of COMPACT_CONTROL_IDS) {
        document.getElementById(id)?.closest('.range-block')?.classList.add('tt-gp-compact');
    }

    const bar = document.createElement('div');
    bar.className = 'tt-gp-bar';
    bar.innerHTML = `
        <button type="button" class="tt-gp-title" aria-expanded="true">
            <span id="tt-gp-title">${translate('Request Parameter Management')}</span>
            <i class="fa-solid fa-circle-chevron-up inline-drawer-icon up" aria-hidden="true"></i>
        </button>
        <div class="tt-gp-actions">
            <button type="button" class="menu_button tt-gp-more" aria-expanded="false">
                <i class="fa-solid fa-plus" aria-hidden="true"></i><span></span>
            </button>
            <button type="button" class="menu_button tt-gp-maximize" aria-haspopup="dialog" hidden>
                <i class="fa-solid fa-maximize" aria-hidden="true"></i><span>${translate('Edit complete request body')}</span>
            </button>
            <button type="button" class="menu_button tt-gp-mode" title="${translate('Edit as JSON')}" aria-label="${translate('Edit as JSON')}" aria-expanded="false" aria-controls="tt-gp-json">
                <i class="fa-solid fa-code" aria-hidden="true"></i>
            </button>
        </div>
        <div class="tt-gp-custom" role="group" aria-label="${translate('Custom parameters')}" hidden></div>
        <div id="tt-gp-json" class="tt-gp-json" hidden>
            <small id="tt-gp-json-hint" class="tt-gp-json-hint">${translate('Every parameter listed here is sent; a removed one is not. Names the form does not know are sent as they are and take precedence. They belong to the channel, the others to the preset.')}</small>
            <textarea id="tt-gp-json-text" class="text_pole tt-gp-json-text" aria-labelledby="tt-gp-title" aria-describedby="tt-gp-json-hint tt-gp-json-status" rows="12" spellcheck="false"></textarea>
            <small id="tt-gp-json-status" class="tt-gp-json-status" role="status"></small>
        </div>`;
    anchor.parentElement.insertBefore(bar, anchor);
    const q = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (bar.querySelector(selector));
    const titleButton = q('.tt-gp-title');
    const moreButton = /** @type {HTMLButtonElement} */ (q('.tt-gp-more'));
    const modeButton = /** @type {HTMLButtonElement} */ (q('.tt-gp-mode'));
    const customList = q('.tt-gp-custom');
    const maximizeButton = /** @type {HTMLButtonElement} */ (q('.tt-gp-maximize'));
    const json = q('.tt-gp-json');
    const jsonText = /** @type {HTMLTextAreaElement} */ (q('.tt-gp-json-text'));
    const jsonStatus = q('.tt-gp-json-status');

    // Local blocks are display preferences, not request configuration; JSON covers the rest.
    const jsonEntries = entries.filter(entry => entry.param.kind !== 'local' && !FORM_ONLY_KEYS.has(entry.param.key));

    /** @type {Map<Entry, HTMLButtonElement>} */
    const useButtons = new Map();

    let showingMore = false;
    let jsonMode = false;
    /** What the text was rendered from or last stored as. */
    let storedText = '';
    /** @type {Awaited<ReturnType<typeof mountCodeMirrorEditor>>} */
    let editor = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let applyTimer;
    let applying = false;
    /** Counts what can change the request: another preset, channel or model. */
    let connectionChanges = 0;

    /** One row per field the user added, replaced or keeps out; form rows without effect are dimmed. */
    function renderCustom() {
        const changes = readBodyChanges();
        const { custom, excluded } = changes ?? { custom: {}, excluded: [] };
        /**
         * @param {string} key @param {string} text @param {string} removeLabel
         * @param {() => import('./request-body.js').BodyChanges} remove
         */
        const makeRow = (key, text, removeLabel, remove) => {
            const row = document.createElement('div');
            row.className = 'tt-gp-custom-row';
            const edit = document.createElement('button');
            edit.type = 'button';
            edit.className = 'tt-gp-custom-edit';
            edit.title = translate('Edit as JSON');
            const name = document.createElement('span');
            name.textContent = key;
            const preview = document.createElement('code');
            // Cut before layout: a browser lays out the whole line however little of it shows.
            preview.textContent = text.slice(0, 80);
            edit.append(name, preview);
            edit.addEventListener('click', () => void setJsonMode(true));
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'tt-gp-remove';
            button.title = button.ariaLabel = `${removeLabel}: ${key}`;
            button.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
            button.addEventListener('click', () => {
                void writeBodyChanges(remove(), { custom, excluded });
                moreButton.focus();
            });
            row.append(edit, button);
            return row;
        };
        const rows = [
            ...Object.entries(custom).filter(([key]) => !excluded.includes(key)).map(([key, value]) => makeRow(
                key, String(JSON.stringify(value)), translate('Remove from request'),
                () => ({ custom: Object.fromEntries(Object.entries(custom).filter(([other]) => other !== key)), excluded }))),
            ...excluded.map(key => makeRow(
                key, translate('Not sent'), translate('Send again'),
                () => ({ custom, excluded: excluded.filter(other => other !== key) }))),
        ];
        if (!changes) {
            const note = document.createElement('small');
            note.textContent = translate(UNREADABLE);
            customList.replaceChildren(note);
        } else {
            customList.replaceChildren(...rows);
        }
        customList.hidden = jsonMode || customList.childElementCount === 0;
        for (const { param, block } of entries) {
            block.classList.toggle('tt-gp-overridden', param.kind === 'request' && (replacesParam(custom, param.key) || excluded.includes(param.key)));
        }
    }

    function sync() {
        let unused = 0;
        for (const entry of entries) {
            const { style } = entry.block;
            if (style.display && style.display !== 'none') style.display = ''; // jQuery show() artefact
            const used = isUsed(entry);
            if (!used && isSupported(entry)) unused++;
            entry.block.classList.toggle(HIDDEN_CLASS, (!used && !showingMore) || (jsonMode && jsonEntries.includes(entry)));
            entry.block.classList.toggle(UNUSED_CLASS, !used);
            const button = /** @type {HTMLButtonElement} */ (useButtons.get(entry));
            button.title = translate(used ? (entry.param.kind === 'local' ? 'Hide' : 'Do not use') : 'Add');
            button.ariaLabel = `${button.title}: ${labelOf(entry)}`;
            /** @type {HTMLElement} */ (button.firstElementChild).className = `fa-solid ${used ? 'fa-xmark' : 'fa-plus'}`;
        }
        /** @type {HTMLElement} */ (moreButton.querySelector('span')).textContent = showingMore ? translate('Show fewer') : `${translate('More parameters')} (${unused})`;
        refreshHints();
        renderCustom();
    }

    /** @param {string} message @param {boolean} [isError] */
    function showJsonStatus(message, isError = false) {
        jsonStatus.textContent = message;
        jsonStatus.classList.toggle('tt-gp-json-error', isError);
        jsonText.setAttribute('aria-invalid', String(isError));
    }

    function renderJson() {
        const { custom, excluded } = readBodyChanges() ?? { custom: {}, excluded: [] };
        const isSent = (/** @type {string} */ key) => !excluded.includes(key);
        jsonText.value = serializeParams(
            jsonEntries.filter(isSupported).map(entry => ({ key: entry.param.key, active: isActive(entry) && isSent(entry.param.key), value: readValue(entry) })),
            Object.fromEntries(Object.entries(custom).filter(([key]) => isSent(key))),
        );
        storedText = jsonText.value;
        editor?.reset();
        showJsonStatus('');
    }

    function hasDraft() {
        editor?.flush();
        return jsonText.value !== storedText;
    }

    /**
     * Stores an edited text. One that cannot be stored stays as it is, with the reason below it.
     * @returns {Promise<boolean>} Whether nothing is left to store
     */
    async function applyJson() {
        clearTimeout(applyTimer);
        if (!hasDraft()) return true;
        const text = jsonText.value;
        const supported = jsonEntries.filter(isSupported);
        const before = readBodyChanges();
        if (!before) {
            showJsonStatus(translate(UNREADABLE), true);
            return false;
        }
        const { values, removed, custom, errors } = parseParams(text, new Map(supported.map(entry => [entry.param.key, fieldTypeOf(entry)])), before.custom, storedText);
        if (!canChangeBody()) {
            errors.push(...Object.keys(custom).filter(key => !Object.hasOwn(before.custom, key)).map(key => /** @type {const} */ ({ kind: 'invalid', key })));
        }
        if (errors.length) {
            showJsonStatus(errors.map(error => error.kind === 'syntax'
                ? `${translate('Invalid JSON format')}: ${error.detail}`
                : `${translate('Invalid value')}: ${error.key}`).join('\n'), true);
            return false;
        }
        storedText = text;
        applying = true;
        try {
            for (const entry of supported) {
                const { key, kind } = entry.param;
                if (removed.includes(key)) {
                    setActive(entry, false);
                } else if (values.has(key)) {
                    const value = values.get(key);
                    setActive(entry, kind === 'request' || value === true);
                    if (kind === 'request') writeValue(entry, value);
                }
            }
            const listed = (/** @type {string} */ key) => values.has(key) || Object.hasOwn(custom, key);
            // Excluded parameters are not in the text, so their absence there removes nothing.
            const kept = Object.entries(before.custom).filter(([key]) => listed(key) || before.excluded.includes(key));
            await writeBodyChanges({
                custom: { ...Object.fromEntries(kept), ...custom },
                excluded: before.excluded.filter(key => !listed(key)),
            }, before);
        } finally {
            applying = false;
        }
        sync();
        showJsonStatus(translate('Parameters saved.'));
        return true;
    }

    /** @param {boolean} on */
    async function setJsonMode(on) {
        if (on === jsonMode) return;
        if (on && !readBodyChanges()) {
            toastr.warning(translate(UNREADABLE));
            return;
        }
        if (!on && !await applyJson()) return; // Stays open until the text can be stored.
        jsonMode = on;
        json.hidden = !on;
        maximizeButton.hidden = !on || !canChangeBody();
        moreButton.hidden = on;
        modeButton.setAttribute('aria-expanded', String(on));
        modeButton.title = modeButton.ariaLabel = translate(on ? 'Save and collapse' : 'Edit as JSON');
        if (on) renderJson();
        setShowingMore(false);
        if (on) {
            const mounted = await mountCodeMirrorEditor(jsonText, { onChange: applySoon, format: { label: translate('Format JSON'), run: formatJson } });
            if (jsonMode) editor = mounted;
            else mounted?.destroy(); // Collapsed while the editor loaded.
        } else {
            editor?.destroy();
            editor = null;
        }
    }

    /** While typing, a text that cannot be stored yet is no mistake; leaving the editor reports it. */
    function applySoon() {
        clearTimeout(applyTimer);
        showJsonStatus('');
        applyTimer = setTimeout(() => {
            editor?.flush();
            if (isJson(jsonText.value)) void applyJson();
        }, 600);
    }

    /** Edits the body as the provider receives it, for the channel and model in use. */
    async function editBody() {
        if (!await applyJson()) return;
        maximizeButton.disabled = true;
        /** @type {{ endpoint: string, body: Record<string, unknown>, chatKeys: string[] }} */
        let preview;
        /** @type {number} */
        let connection;
        try {
            do { // Again when the channel, model or preset changed meanwhile.
                connection = connectionChanges;
                preview = await window.__TAURITAVERN__.api.dev.requestInspector.previewBaseBody();
            } while (connection !== connectionChanges);
        } catch (error) {
            console.error('Failed to build the request body', error);
            toastr.error(String(error instanceof Error ? error.message : error), translate('Could not build the request body'));
            return;
        } finally {
            maximizeButton.disabled = false;
        }
        const changes = readBodyChanges();
        if (!changes) return;
        const { endpoint, body } = preview;
        const placeholders = new Map(preview.chatKeys.map(key => [key, `《${translate('Chat content, filled in when sending')}》`]));
        if (Object.hasOwn(body, 'tools')) placeholders.set('tools', `《${translate('Tools, filled in when sending')}》`);

        // Fields that go into the body as a control holds them stay with that control, and so with the preset.
        const omitted = getOmittedParams(oai_settings);
        const requestEntries = jsonEntries.filter(entry => entry.param.kind === 'request' && isSupported(entry));
        const replyLimit = /** @type {HTMLInputElement} */ (document.getElementById('openai_max_tokens'));
        /** @typedef {{ type: import('./json-view.js').FieldType & { omittable?: boolean }, write: (value: unknown) => void }} BodyControl */
        const controls = findFormFields(body, [
            ...requestEntries.map(entry => ({
                names: [entry.param.key],
                value: readValue(entry),
                target: /** @type {BodyControl} */ ({
                    type: { ...fieldTypeOf(entry), omittable: true },
                    write: (value) => {
                        setActive(entry, value !== undefined);
                        if (value !== undefined) writeValue(entry, value);
                    },
                }),
            })),
            {
                names: ['max_tokens', 'max_completion_tokens', 'max_output_tokens'],
                value: oai_settings.openai_max_tokens,
                target: {
                    type: { type: 'number', min: Number(replyLimit.min), max: Number(replyLimit.max) },
                    write: (value) => {
                        replyLimit.value = String(value);
                        replyLimit.dispatchEvent(new Event('input', { bubbles: true }));
                    },
                },
            },
        ]);
        // Written back in, a removed parameter returns to its control.
        for (const entry of requestEntries) {
            const type = fieldTypeOf(entry);
            if (Object.hasOwn(body, entry.param.key) || !omitted.includes(entry.param.key) || type.type !== 'number') continue;
            controls.set(entry.param.key, {
                type,
                write: (value) => {
                    setActive(entry, true);
                    writeValue(entry, value);
                },
            });
        }
        const formFields = new Map([...controls].map(([path, { type }]) => [path, type]));

        await openBodyEditor({
            endpoint,
            text: JSON.stringify(buildShownBody(body, placeholders, changes), null, 2),
            format: { label: translate('Format JSON'), run: formatJson },
            save: (text) => {
                if (connection !== connectionChanges) {
                    return [translate('The preset or the connection changed while this was open. Copy what you need, undo the changes, and open it again.')];
                }
                const { errors, form, ...changed } = diffBody(text, body, placeholders, changes, formFields);
                if (errors.length) {
                    return errors.map(error => (error.kind === 'syntax'
                        ? `${translate('Invalid JSON format')}: ${error.detail}`
                        : `${translate('Set elsewhere, cannot be changed here')}: ${error.key}`));
                }
                for (const [path, value] of form) controls.get(path)?.write(value);
                void writeBodyChanges(changed, changes);
                sync();
                if (jsonMode) renderJson();
                showJsonStatus(translate('Parameters saved.'));
                return [];
            },
        });
        maximizeButton.focus();
    }

    /** Folds the parameters. What extensions add between them stays. @param {boolean} collapsed */
    function setCollapsed(collapsed) {
        for (const root of document.querySelectorAll(PANEL_SCOPE)) root.classList.toggle('tt-gp-collapsed', collapsed);
        titleButton.setAttribute('aria-expanded', String(!collapsed));
        const icon = /** @type {HTMLElement} */ (titleButton.querySelector('i'));
        for (const name of ['fa-circle-chevron-up', 'up']) icon.classList.toggle(name, !collapsed);
        for (const name of ['fa-circle-chevron-down', 'down']) icon.classList.toggle(name, collapsed);
    }

    titleButton.addEventListener('click', () => {
        const collapsed = titleButton.ariaExpanded === 'true';
        if (showingMore) setShowingMore(false);
        setCollapsed(collapsed);
        localStorage.setItem(COLLAPSED_KEY, String(collapsed));
    });
    setCollapsed(localStorage.getItem(COLLAPSED_KEY) === 'true');

    modeButton.addEventListener('click', () => void setJsonMode(!jsonMode));
    maximizeButton.addEventListener('click', () => void editBody());
    jsonText.addEventListener('input', applySoon);
    json.addEventListener('focusout', () => void applyJson());

    /** Lists what is not in use as well, each row with a button that adds it. @param {boolean} on */
    function setShowingMore(on) {
        showingMore = on;
        moreButton.setAttribute('aria-expanded', String(on));
        /** @type {HTMLElement} */ (moreButton.querySelector('i')).className = `fa-solid ${on ? 'fa-chevron-up' : 'fa-plus'}`;
        sync();
    }

    moreButton.addEventListener('click', () => setShowingMore(!showingMore));

    const stream = document.getElementById('stream_toggle')?.closest('.range-block');
    if (stream instanceof HTMLElement) {
        stream.classList.add('tt-gp-block');
        stream.dataset.ttKind = 'toggle';
    }
    for (const entry of entries) {
        entry.block.classList.add('tt-gp-block');
        // Stable hooks for CSS, tests and future first-party panels.
        entry.block.dataset.ttParam = entry.param.key;
        entry.block.dataset.ttKind = entry.param.kind;
        // Sliders collapse to their number box: one compact row per parameter.
        // Upstream keeps syncing number → slider via `data-for`, so the hidden
        // range input remains the value owner.
        if (entry.control instanceof HTMLInputElement && entry.control.type === 'range') {
            entry.block.classList.add('tt-gp-compact');
        }
        const label = labelElementOf(entry);
        const name = label?.closest('label') ?? label;
        name?.classList.add('tt-gp-name');
        // Rows differ in structure; whatever is not on the way to the name, nor explains it, is the rest.
        for (let node = name; node && node !== entry.block; node = node.parentElement) {
            for (const sibling of node.parentElement?.children ?? []) {
                if (sibling !== node && !sibling.matches(EXPLANATIONS)) sibling.classList.add('tt-gp-rest');
            }
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tt-gp-remove';
        button.innerHTML = '<i aria-hidden="true"></i>';
        button.addEventListener('click', event => {
            event.stopPropagation(); // The title of a drawer opens it.
            event.preventDefault();
            const use = !isUsed(entry);
            if (use) added.add(entry);
            else added.delete(entry);
            setActive(entry, use);
            sync();
            if (!button.checkVisibility()) moreButton.focus();
        });
        // Localization replaces the name's contents; keep the button outside that node.
        const title = name?.closest('b') ?? name;
        const next = title?.nextElementSibling;
        if (title) (next?.matches('.tt-gp-hint, .fa-circle-info') ? next : title).after(button); else entry.block.prepend(button);
        useButtons.set(entry, button);
        if (entry.param.kind === 'toggle') {
            // The row stands for the switch, so a click on its name is not one.
            name?.addEventListener('click', event => {
                if (event.isTrusted) event.preventDefault();
            });
            $(entry.control).on('input change', sync);
        }
    }

    for (const eventName of [
        event_types.SETTINGS_LOADED_AFTER,
        event_types.OAI_PRESET_CHANGED_AFTER,
        event_types.CHATCOMPLETION_SOURCE_CHANGED,
        event_types.ADDITIONAL_PARAMETERS_EDITED,
        // Applying a channel or profile brings its own custom parameters.
        event_types.MODEL_TARGET_LOADED,
        event_types.CONNECTION_PROFILE_LOADED,
    ]) {
        eventSource.on(eventName, () => {
            connectionChanges++;
            if (applying) return;
            sync();
            if (!jsonMode) return;
            // A text that could not be stored was meant for the preset or channel before.
            if (hasDraft()) toastr.warning(translate('The unsaved text was dropped, because the preset or the connection changed.'));
            renderJson();
            // This source's parameters are not for the editor, which could only replace them.
            if (!readBodyChanges()) {
                toastr.warning(translate(UNREADABLE));
                void setJsonMode(false);
            }
        });
    }
    // Another model can limit the values shown.
    eventSource.on(event_types.CHATCOMPLETION_MODEL_CHANGED, () => {
        connectionChanges++;
        if (!applying && jsonMode && !hasDraft()) renderJson();
    });
    sync();
}
