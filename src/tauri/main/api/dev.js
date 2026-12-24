// @ts-check

import { createBackendLogBridge } from '../services/dev-logging/backend-log-bridge.js';
import {
    getFrontendLogEntries,
    isFrontendConsoleCaptureEnabled,
    setFrontendConsoleCaptureEnabled,
    subscribeFrontendLogs,
} from '../services/dev-logging/frontend-log-capture.js';
import { createChatCompletionDto } from '../services/ai/chat-completion-dto.js';
import {
    createLlmApiLogBridge,
    requirePositiveInteger,
} from '../services/dev-logging/llm-api-log-bridge.js';

/**
 * @template T
 * @param {T[]} entries
 * @param {{ limit?: number }} options
 */
function sliceTail(entries, options = {}) {
    if (options.limit === undefined) {
        return entries.slice();
    }

    const limit = requirePositiveInteger(options.limit, 'limit');
    return entries.slice(-limit);
}

/**
 * @param {{ safeInvoke: (command: any, args?: any) => Promise<any> }} deps
 */
function createDevSettingsStore({ safeInvoke }) {
    return {
        async read() {
            const settings = await safeInvoke('get_tauritavern_settings');
            return settings.dev;
        },
        async update(patch) {
            const settings = await safeInvoke('update_tauritavern_settings', {
                dto: {
                    dev: patch,
                },
            });
            return settings.dev;
        },
    };
}

/**
 * @param {{ settings: ReturnType<typeof createDevSettingsStore> }} deps
 */
function createFrontendLogsApi({ settings }) {
    return {
        async list(options = {}) {
            return sliceTail(getFrontendLogEntries(), options);
        },
        async subscribe(handler) {
            if (typeof handler !== 'function') {
                throw new Error('handler must be a function');
            }

            return subscribeFrontendLogs(handler);
        },
        async getConsoleCaptureEnabled() {
            const { frontend_console_capture: enabled } = await settings.read();
            if (enabled !== isFrontendConsoleCaptureEnabled()) {
                setFrontendConsoleCaptureEnabled(enabled);
            }
            return enabled;
        },
        async setConsoleCaptureEnabled(enabled) {
            const nextEnabled = Boolean(enabled);
            await settings.update({
                frontend_console_capture: nextEnabled,
            });
            setFrontendConsoleCaptureEnabled(nextEnabled);
        },
    };
}

/**
 * @param {{ safeInvoke: (command: any, args?: any) => Promise<any> }} deps
 */
function createDevApi({ safeInvoke }) {
    const settings = createDevSettingsStore({ safeInvoke });
    const frontendLogs = createFrontendLogsApi({ settings });
    const backendLogs = createBackendLogBridge({ safeInvoke });
    const llmApiLogsBridge = createLlmApiLogBridge({ safeInvoke });

    const previewChatCompletion = async (/** @type {object} */ payload) => safeInvoke('preview_chat_completion_request', {
        dto: await createChatCompletionDto(payload),
    });

    return {
        frontendLogs,
        backendLogs,
        async exportBundle() {
            const result = await safeInvoke('devlog_export_bundle', {
                frontend_entries: getFrontendLogEntries(),
            });
            return result.delivered;
        },
        llmApiLogs: {
            ...llmApiLogsBridge,
            async getKeep() {
                const { llm_api_keep: keep } = await settings.read();
                return keep;
            },
            async setKeep(value) {
                await settings.update({
                    llm_api_keep: requirePositiveInteger(value, 'value'),
                });
            },
        },
        requestInspector: {
            /**
             * @param {number} id
             */
            async getLogView(id) {
                return safeInvoke('devlog_get_llm_api_log_view', {
                    id: requirePositiveInteger(id, 'id'),
                });
            },
            async preview() {
                const { previewRequest } = await import('../../../scripts/tauritavern/request-preview.js');
                return previewRequest(previewChatCompletion);
            },
            async previewBaseBody() {
                const { previewBaseBody } = await import('../../../scripts/tauritavern/request-preview.js');
                return previewBaseBody(previewChatCompletion);
            },
        },
    };
}

/**
 * @param {TauriTavernHostApi} api
 * @param {import('../context/types.js').TauriMainContext} context
 */
export function installDevApi(api, context) {
    api.dev = createDevApi(context);
}
