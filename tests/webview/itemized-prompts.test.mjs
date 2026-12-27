import { expect, test } from '@rstest/core';
import { captureBrowserErrors, createFrontend } from '../helpers/frontend.mjs';

const { window, fixture, load, startHost } = await createFrontend();
const { errors, failed } = captureBrowserErrors(window);
await startHost();
const main = await load('script.js');
const { eventSource, event_types } = await load('scripts/events.js');
const { Popup } = await load('scripts/popup.js');
const { upsertItemizedPromptRecord } = await load('scripts/itemized-prompts.js');
const started = [event_types.APP_READY, event_types.SETTINGS_UPDATED, event_types.EXTENSION_SETTINGS_LOADED]
    .map(event => new Promise(resolve => eventSource.once(event, resolve)));
window.jQuery.holdReady(false);
await Promise.race([Promise.all(started), failed]);

async function shownPrompt(mesId) {
    const opened = Popup.util.popups.length;
    window.document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_prompt`).click();
    await expect.poll(() => Popup.util.popups.length).toBe(opened + 1);
    const popup = Popup.util.popups.at(-1);
    popup.dlg.querySelector('#showRawPrompt').click();
    const text = popup.dlg.querySelector('#rawPromptWrapper').textContent;
    await popup.completeAffirmative();
    return text;
}

test('after a round is deleted, each later reply still shows the prompt it was generated with', async () => {
    const records = [{ user_name: 'User', character_name: 'Review', chat_metadata: { integrity: 'review-integrity' } }];
    for (let id = 0; id < 8; id++) {
        const is_user = id % 2 === 0;
        records.push({ name: is_user ? 'User' : 'Review', is_user, is_system: false, mes: `Message ${id}`, send_date: '2026-01-01T12:00:00Z', extra: {} });
    }
    fixture.chatFiles.set('review-chat', records.map(record => JSON.stringify(record)).join('\n'));
    await Promise.race([main.reloadCurrentChat(), failed]);
    for (const mesId of [1, 3, 5, 7]) {
        upsertItemizedPromptRecord({ mesId, main_api: 'openai', rawPrompt: [{ role: 'user', content: `Prompt ${mesId}` }] });
    }
    await Promise.race([main.reloadCurrentChat(), failed]);

    await main.deleteMessage(2);
    await main.deleteMessage(2);

    expect(main.chat.map(message => message.mes)).toEqual([0, 1, 4, 5, 6, 7].map(id => `Message ${id}`));
    expect([await shownPrompt(1), await shownPrompt(3), await shownPrompt(5)]).toEqual(['Prompt 1', 'Prompt 5', 'Prompt 7']);
    expect(errors).toEqual([]);
});
