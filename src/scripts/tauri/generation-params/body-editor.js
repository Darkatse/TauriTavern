// @ts-check

import { translate } from '../../i18n.js';
import { Popup, POPUP_TYPE } from '../../popup.js';
import { mountCodeMirrorEditor } from '../codemirror-editor.js';

/**
 * Shows the complete request body in a large editor. Closing it saves; a text that cannot be
 * saved keeps it open and says why.
 * @param {object} options
 * @param {string} options.endpoint
 * @param {string} options.text
 * @param {{ label: string, run: (text: string) => string }} options.format
 * @param {(text: string) => string[]} options.save Returns the reasons it cannot be saved
 * @returns {Promise<void>}
 */
export async function openBodyEditor({ endpoint, text: original, format, save }) {
    const content = document.createElement('div');
    content.className = 'tt-gp-body';
    content.innerHTML = `
        <div class="tt-gp-body-head">
            <h3 id="tt-gp-body-title">${translate('Complete request body')}</h3>
            <code class="tt-gp-body-endpoint"></code>
            <button type="button" class="menu_button tt-gp-body-collapse" title="${translate('Save and collapse')}" aria-label="${translate('Save and collapse')}">
                <i class="fa-solid fa-down-left-and-up-right-to-center" aria-hidden="true"></i>
            </button>
        </div>
        <small id="tt-gp-body-hint" class="tt-gp-json-hint">${translate('This is what the app sends. Change, add or remove fields; only your changes are stored, and the rest keeps following the channel and the preset. The model and streaming are set in their usual places, and texts in 《》 are filled in when sending. What scripts and extensions add while sending is not shown here.')}</small>
        <textarea id="tt-gp-body-text" class="text_pole tt-gp-json-text" aria-labelledby="tt-gp-body-title" aria-describedby="tt-gp-body-hint tt-gp-body-error" spellcheck="false"></textarea>
        <small id="tt-gp-body-error" class="tt-gp-json-error" role="status"></small>`;
    const text = /** @type {HTMLTextAreaElement} */ (content.querySelector('textarea'));
    const problem = /** @type {HTMLElement} */ (content.querySelector('.tt-gp-json-error'));
    /** @type {HTMLElement} */ (content.querySelector('.tt-gp-body-endpoint')).textContent = endpoint;
    text.value = original;
    /** @type {Awaited<ReturnType<typeof mountCodeMirrorEditor>>} */
    let editor = null;

    const popup = new Popup(content, POPUP_TYPE.TEXT, '', {
        wide: true,
        large: true,
        animation: 'fast',
        okButton: translate('Save and collapse'),
        label: translate('Complete request body'),
        customButtons: [{
            text: translate('Undo changes'),
            appendAtEnd: true,
            action: () => {
                text.value = original;
                editor?.reset();
                problem.textContent = '';
            },
        }],
        onOpen: async () => {
            editor = await mountCodeMirrorEditor(text, { format });
            (editor ?? text).focus();
        },
        onClosing: () => {
            editor?.flush();
            const errors = text.value === original ? [] : save(text.value);
            problem.textContent = errors.join('\n');
            return errors.length === 0;
        },
        onClose: () => editor?.destroy(),
    });
    content.querySelector('.tt-gp-body-collapse')?.addEventListener('click', () => void popup.completeAffirmative());
    await popup.show();
}
