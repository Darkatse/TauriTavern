import assert from 'node:assert/strict';
import test from 'node:test';

import { jsonResponse } from '../src/tauri/main/http-utils.js';
import { createRouteRegistry } from '../src/tauri/main/router.js';

async function createAiRouter(safeInvoke) {
    globalThis.window ??= {};
    globalThis.document ??= { visibilityState: 'visible' };
    globalThis.localStorage ??= {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
    };

    const { registerAiRoutes } = await import('../src/tauri/main/routes/ai-routes.js');
    const { createGenerationSessions } = await import('../src/tauri/main/services/ai/generation-sessions.js');
    const router = createRouteRegistry();
    const context = { safeInvoke };
    registerAiRoutes(router, context, { jsonResponse }, createGenerationSessions(context));
    return router;
}

test('chat completion status exposes structured network failures', async () => {
    const router = await createAiRouter(async () => {
        const error = new Error('error sending request for url (https://api.example.test/v1/chat/completions)');
        error.details = {
            code: 'network.proxy_failed',
            category: 'network',
            endpoint: 'https://api.example.test/v1/chat/completions',
            messageKey: 'tauritavern.error.network.proxy_failed',
        };
        throw error;
    });

    const originalConsoleError = console.error;
    console.error = () => {};
    let response;
    try {
        response = await router.handle({
            method: 'POST',
            path: '/api/backends/chat-completions/status',
            body: { chat_completion_source: 'openai' },
        });
    } finally {
        console.error = originalConsoleError;
    }

    const body = await response.json();
    assert.deepEqual({
        status: response.status,
        error: body.error,
        code: body.code,
        category: body.category,
        messageKey: body.message_key,
        endpoint: body.endpoint,
    }, {
        status: 200,
        error: true,
        code: 'network.proxy_failed',
        category: 'network',
        messageKey: 'tauritavern.error.network.proxy_failed',
        endpoint: 'https://api.example.test/v1/chat/completions',
    });
    assert.match(body.message, /Could not connect through the configured proxy/);
});

test('OpenCode generation carries the current stable chat id', async () => {
    globalThis.__TAURITAVERN__ = {
        api: {
            chat: {
                current: {
                    handle: () => ({ stableId: async () => 'stable-chat' }),
                },
            },
        },
    };
    const calls = [];
    const router = await createAiRouter(async (command, args) => {
        calls.push({ command, args });
        return {};
    });
    window.SillyTavern = {
        getContext: () => ({ getCurrentChatId: () => 'current-chat' }),
    };

    await router.handle({
        method: 'POST',
        path: '/api/backends/chat-completions/generate',
        body: { chat_completion_source: 'opencode', type: 'quiet' },
    });

    const generate = calls.find(call => call.command === 'generate_chat_completion');
    assert.equal(generate.args.dto._tauritavern_stable_chat_id, 'stable-chat');
});

test('large streaming frames preserve order, line boundaries and one terminal marker across batches', async () => {
    const frames = ['前言', '图'.repeat(140000), 'line 1\r\nline 2'];
    const router = await createAiRouter(async (command, args) => {
        if (command === 'start_chat_completion_stream' || command === 'close_generation_stream') return null;
        if (command !== 'read_generation_stream') throw new Error('Unexpected command ' + command);
        const index = args.afterSeq;
        const event = index < frames.length
            ? { type: 'chunk', seq: index + 1, data: frames[index] }
            : { type: 'done', seq: index + 1 };
        return { events: [event], status: 'done' };
    });
    const response = await router.handle({
        method: 'POST', path: '/api/backends/chat-completions/generate', body: { stream: true, type: 'quiet' },
    });
    const chunks = [];
    for await (const bytes of response.body) chunks.push(new TextDecoder().decode(bytes));
    assert.ok(chunks.length > 1);
    assert.equal(chunks.join(''), 'data: 前言\n\ndata: ' + frames[1] + '\n\ndata: line 1\ndata: line 2\n\ndata: [DONE]\n\n');
});

test('cancelling a reader with a buffered chunk closes the Rust session once', async () => {
    const nextRead = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const closed = [];
    let streamId;
    const router = await createAiRouter(async (command, args) => {
        if (command === 'start_chat_completion_stream') {
            streamId = args.streamId;
            return null;
        }
        if (command === 'read_generation_stream') {
            if (args.afterSeq === 0) {
                return { events: [{ type: 'chunk', seq: 1, data: '{"choices":[]}' }], status: 'running' };
            }
            nextRead.resolve();
            return pending.promise;
        }
        if (command === 'close_generation_stream') {
            closed.push(args.streamId);
            pending.resolve({ events: [], status: 'cancelled' });
            return null;
        }
        throw new Error(`Unexpected command: ${command}`);
    });

    const response = await router.handle({
        method: 'POST',
        path: '/api/backends/chat-completions/generate',
        body: { stream: true, type: 'quiet' },
    });
    // The next cursor read starts after buffering the chunk, before the flush timer runs.
    await nextRead.promise;
    await response.body.getReader().cancel();
    assert.deepEqual(closed, [streamId]);
});

test('pre-stream cancellation and start failures are handled before returning SSE 200', async () => {
    const cancelledRouter = await createAiRouter(async (command) => {
        if (command === 'get_generation_notification_state') {
            return { enabled: false, backgroundShowsProgressUi: false };
        }
        if (command === 'start_chat_completion_stream') {
            throw { Cancelled: 'Endpoint authorization cancelled by user' };
        }
        throw new Error(`Unexpected command: ${command}`);
    });

    await assert.rejects(
        cancelledRouter.handle({
            method: 'POST',
            path: '/api/backends/chat-completions/generate',
            body: { stream: true },
        }),
        { name: 'AbortError' },
    );

    const failingRouter = await createAiRouter(async (command) => {
        if (command === 'start_chat_completion_stream') {
            throw { Forbidden: 'iOS policy disabled capability: llm.chat_completion_sources' };
        }
        throw new Error(`Unexpected command: ${command}`);
    });

    const originalConsoleError = console.error;
    console.error = () => {};
    let failure;
    try {
        failure = await failingRouter.handle({
            method: 'POST',
            path: '/api/backends/chat-completions/generate',
            body: { stream: true },
        });
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(failure.status, 403);
    assert.deepEqual(await failure.json(), {
        error: { message: 'iOS policy disabled capability: llm.chat_completion_sources' },
    });
});
