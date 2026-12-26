import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

test('fragmented SSE retains UTF-8 data, multiline fields and event IDs across delimiters', async () => {
    const { window, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    const { default: EventSourceStream } = await load('scripts/sse-stream.js');
    const wire = new TextEncoder().encode('id: 7\r\nevent: image\r\ndata: 图🌙\r\ndata: B\r\n\r\nid: a\0b\rdata: C\r\rdata: [DONE]\n\ndata: incomplete');
    for (const size of [1, 3, 7, wire.length]) {
        const source = new window.ReadableStream({
            start(controller) {
                for (let i = 0; i < wire.length; i += size) controller.enqueue(wire.subarray(i, i + size));
                controller.close();
            },
        });
        const reader = source.pipeThrough(new EventSourceStream()).getReader();
        const events = [];
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            events.push([value.type, value.lastEventId, value.data]);
        }
        expect(events).toEqual([['image', '7', '图🌙\nB'], ['message', '7', 'C'], ['message', '7', '[DONE]']]);
    }
});

test('a paused smooth-stream reader bounds expanded events and can still cancel upstream', async () => {
    const { window, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    window.document.hasFocus = () => false;
    const { SmoothEventSourceStream } = await load('scripts/sse-stream.js');
    const frame = JSON.stringify({ choices: [{ delta: { content: 'AB'.repeat(512) }, metadata: 'x'.repeat(4096) }] });
    let expanded = 0;
    window.MessageEvent = class extends window.MessageEvent {
        constructor(type, init) {
            super(type, init);
            if (type === 'large-reply' && this.data !== frame) expanded++;
        }
    };
    const cancelled = Promise.withResolvers();
    const input = new window.ReadableStream({
        start(controller) {
            controller.enqueue(new TextEncoder().encode(`event: large-reply\ndata: ${frame}\n\n`));
        },
        cancel: cancelled.resolve,
    });
    const reader = input.pipeThrough(new SmoothEventSourceStream()).getReader();
    const first = await reader.read();
    // Leave the reader paused for a paint, as an asynchronous plugin can do.
    await new Promise(requestAnimationFrame);
    expect(expanded).toBeLessThanOrEqual(2);
    const second = await reader.read();
    expect(JSON.parse(first.value.data).choices[0].delta.content).toBe('A');
    expect(JSON.parse(second.value.data).choices[0].delta.content).toBe('B');
    await reader.cancel('stop');
    expect(await cancelled.promise).toBe('stop');
});
