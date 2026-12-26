import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend, captureBrowserErrors } from '../helpers/frontend.mjs';

test('Quick Reply syntax rendering sleeps between edits and notices direct value changes', async () => {
    const { window, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    const { errors, failed } = captureBrowserErrors(window);
    await startHost();
    await load('script.js');
    const { eventSource, event_types } = await load('scripts/events.js');
    const ready = new Promise(resolve => eventSource.once(event_types.APP_READY, resolve));
    window.jQuery.holdReady(false);
    await Promise.race([ready, failed]);

    const { QuickReply } = await load('scripts/extensions/quick-reply/src/QuickReply.js');
    const editor = QuickReply.from({ id: 1, label: 'Test', message: '/echo initial' });
    const requestAnimationFrame = window.requestAnimationFrame.bind(window);
    let frameRequests = 0;
    window.requestAnimationFrame = callback => {
        frameRequests++;
        return requestAnimationFrame(callback);
    };

    const closing = editor.showEditor();
    await new Promise(resolve => {
        const waitForEditor = () => editor.editorMessage ? resolve() : setTimeout(waitForEditor, 10);
        waitForEditor();
    });
    await new Promise(resolve => {
        const waitForInitialHighlight = () => editor.editorSyntax.textContent?.includes('initial')
            ? resolve()
            : setTimeout(waitForInitialHighlight, 10);
        waitForInitialHighlight();
    });
    const initialRequests = frameRequests;
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(frameRequests - initialRequests).toBeLessThan(3);

    editor.editorMessage.value = '/echo changed without an input event';
    await new Promise(resolve => setTimeout(resolve, 350));
    expect(editor.editorSyntax.textContent).toContain('changed without an input event');
    editor.editorPopup.completeCancelled();
    await closing;
    expect(errors).toEqual([]);
});
