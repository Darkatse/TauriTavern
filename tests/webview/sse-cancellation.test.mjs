import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

async function setup() {
    const { window, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    await load('script.js');
    window.document.hasFocus = () => false;
    const { power_user } = await load('scripts/power-user.js');

    // Keep the source open so terminating the iterator must actually stop the producer.
    function respond(data) {
        const cancelled = Promise.withResolvers();
        const body = new window.ReadableStream({
            start(controller) {
                if (data) controller.enqueue(new TextEncoder().encode(`data: ${data}\n\n`));
            },
            cancel: cancelled.resolve,
        });
        window.fetch = async () => new window.Response(body);
        return cancelled.promise;
    }
    return { window, load, power_user, respond };
}

test('breaking out of built-in and plugin generators stops the upstream request', async () => {
    const { load, power_user, respond } = await setup();
    const { generateTextGenWithStreaming } = await load('scripts/textgen-settings.js');
    const { ChatCompletionService, TextCompletionService } = await load('scripts/custom-request.js');
    const chat = JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hi' } }] });
    const completion = JSON.stringify({ choices: [{ index: 0, text: 'Hi' }] });
    for (const [smooth, frame, request] of [
        [true, completion, () => generateTextGenWithStreaming({})],
        [false, completion, () => generateTextGenWithStreaming({})],
        [false, chat, () => ChatCompletionService.sendRequest({ stream: true })],
        [false, completion, () => TextCompletionService.sendRequest({ stream: true })],
    ]) {
        power_user.smooth_streaming = smooth;
        const cancelled = respond(frame);
        const stream = await request();
        for await (const { text } of stream()) {
            expect(text).toBe(smooth ? 'H' : 'Hi');
            break;
        }
        await cancelled;
    }
});

test('stopping a pending read or a paused smooth reply discards remaining characters and keeps the reason', async () => {
    const { window, load, power_user, respond } = await setup();
    const { generateNovelWithStreaming } = await load('scripts/nai-settings.js');
    power_user.smooth_streaming = true;
    for (const paused of [true, false]) {
        const abort = new window.AbortController();
        const reason = new window.DOMException('Stopped by user', 'AbortError');
        const cancelled = respond(paused ? JSON.stringify({ token: 'Hi' }) : null);
        const stream = await generateNovelWithStreaming({}, abort.signal);
        const iterator = stream();
        const first = iterator.next();
        if (paused) expect((await first).value.text).toBe('H');
        abort.abort(reason);
        await expect(paused ? iterator.next() : first).rejects.toBe(reason);
        expect(await cancelled).toBe(reason);
    }
});

test('malformed JSON and provider errors reach both the caller and the producer intact', async () => {
    const { load, power_user, respond } = await setup();
    const { generateTextGenWithStreaming } = await load('scripts/textgen-settings.js');
    power_user.smooth_streaming = false;
    for (const [frame, expected] of [
        ['{', { name: 'SyntaxError' }],
        [JSON.stringify({ error: { message: 'Provider stopped', code: 'limit' } }), { name: 'GenerationError', message: 'Provider stopped', code: 'limit' }],
    ]) {
        const cancelled = respond(frame);
        const stream = await generateTextGenWithStreaming({}, undefined, { showErrors: false });
        const failure = await stream().next().catch(error => error);
        expect(failure).toMatchObject(expected);
        expect(await cancelled).toBe(failure);
    }
});

test('EOF and [DONE] finish normally, while transport errors survive reader cleanup', async () => {
    const { window, load } = await setup();
    const { readGenerationEvents } = await load('scripts/sse-stream.js');
    const failure = new Error('Transport failed');
    for (const terminal of ['eof', 'done', 'error']) {
        let cancelled = false;
        let finished = 0;
        const events = new window.ReadableStream({
            start(controller) {
                if (terminal === 'error') controller.error(failure);
                if (terminal === 'eof') controller.close();
                if (terminal === 'done') controller.enqueue(new window.MessageEvent('message', { data: '[DONE]' }));
            },
            cancel() { cancelled = true; },
        });
        const stream = readGenerationEvents(events, null, data => data, () => finished++);
        if (terminal === 'error') await expect(stream.next()).rejects.toBe(failure);
        else expect((await stream.next()).done).toBe(true);
        expect(events.locked).toBe(false);
        expect(cancelled).toBe(false);
        expect(finished).toBe(terminal === 'error' ? 0 : 1);
    }
});
