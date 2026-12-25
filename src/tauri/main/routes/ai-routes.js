// @ts-check

import { getSillyTavernLocale } from '../adapters/st/sillytavern-i18n.js';
import {
    getUpstreamFailureDetails,
    getUserFacingErrorMessage,
} from '../services/ai/ai-error-presenter.js';
import { registerCaptionRoutes } from './caption-routes.js';
import { createChatCompletionDto } from '../services/ai/chat-completion-dto.js';
import { copyGenerationPayload, isRequestCancelled } from '../services/ai/generation-sessions.js';

/**
 * @param {string} data
 * @returns {string}
 */
function extractOpenAiChunkText(data) {
    const parsed = JSON.parse(data);
    const delta = parsed?.choices?.[0]?.delta;
    return typeof delta?.content === 'string' ? delta.content : '';
}

/**
 * @param {ReturnType<import('../services/ai/generation-sessions.js').createGenerationSessions>} generation
 * @param {Record<string, unknown>} payload
 * @param {AbortSignal | null | undefined} [signal]
 */
async function requestChatCompletion(generation, payload, signal) {
    return generation.request({
        command: 'generate_chat_completion',
        args: { dto: await createChatCompletionDto(payload), locale: getSillyTavernLocale() },
        signal,
    });
}

/**
 * @param {any} router
 * @param {{ safeInvoke: (command: import('../context/types.js').TauriInvokeCommand, args?: any) => Promise<any> }} context
 * @param {{ jsonResponse: (data: unknown, status?: number) => Response }} responses
 * @param {ReturnType<import('../services/ai/generation-sessions.js').createGenerationSessions>} generation
 */
export function registerAiRoutes(router, context, { jsonResponse }, generation) {
    registerCaptionRoutes(router, {
        jsonResponse,
        invokeChatCompletion: (/** @type {unknown} */ payload, /** @type {AbortSignal | null | undefined} */ signal) => requestChatCompletion(
            generation,
            copyGenerationPayload(payload),
            signal,
        ),
        listModels: (/** @type {Record<string, unknown>} */ dto) => context.safeInvoke('get_chat_completions_status', {
            dto,
            locale: getSillyTavernLocale(),
        }),
    });

    router.post('/api/backends/chat-completions/status', async (/** @type {{ body: unknown }} */ { body }) => {
        try {
            const result = await context.safeInvoke('get_chat_completions_status', {
                dto: body,
                locale: getSillyTavernLocale(),
            });
            return jsonResponse(result);
        } catch (error) {
            if (isRequestCancelled(error)) {
                return jsonResponse({ cancelled: true, data: [] });
            }
            console.error('Chat completion status failed:', error);
            const details = getUpstreamFailureDetails(error);
            return jsonResponse(
                {
                    error: true,
                    message: getUserFacingErrorMessage(error),
                    ...(details ? {
                        code: details.code,
                        category: details.category,
                        message_key: details.messageKey,
                        ...(details.endpoint ? { endpoint: details.endpoint } : {}),
                    } : {}),
                    data: { data: [] },
                },
                200,
            );
        }
    });

    router.post('/api/backends/chat-completions/generate', (
        /** @type {{ body: unknown; init?: RequestInit }} */ { body, init },
    ) => {
        const payload = copyGenerationPayload(body);

        return generation.generate({
            payload,
            signal: init?.signal,
            chunkText: extractOpenAiChunkText,
            startStream: async (streamId) => context.safeInvoke('start_chat_completion_stream', {
                streamId,
                dto: await createChatCompletionDto(payload),
                locale: getSillyTavernLocale(),
            }),
            nonStream: { run: () => requestChatCompletion(generation, payload, init?.signal) },
            label: 'Chat completion',
        });
    });
}
