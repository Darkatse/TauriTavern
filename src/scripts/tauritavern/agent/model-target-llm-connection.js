// @ts-check

/**
 * @typedef {Record<string, unknown> & {
 *   id: string;
 *   kind?: string;
 *   mode?: string;
 *   name?: string;
 *   api?: string;
 *   model?: string;
 *   models?: string[];
 *   'custom-api-format'?: string;
 *   'api-url'?: string;
 *   secretRef?: { key?: string; id?: string; labelSnapshot?: string };
 *   adapterHints?: Record<string, unknown>;
 *   proxy?: string;
 * }} AgentModelTarget
 * @typedef {AgentModelTarget & {
 *   kind: 'tauritavern.modelTarget';
 *   mode: 'cc';
 *   api: string;
 *   model: string;
 *   secretRef?: { key: string; id: string; labelSnapshot?: string };
 * }} ConvertibleAgentModelTarget
 */

export const MODEL_TARGET_KIND = 'tauritavern.modelTarget';

const MODEL_TARGET_CONNECTION_PREFIX = 'model-target-';

/** @type {Readonly<Record<string, string>>} */
const CUSTOM_API_FORMAT_BY_API = Object.freeze({
    custom_openai_responses: 'openai_responses',
    custom_claude_messages: 'claude_messages',
    custom_gemini_interactions: 'gemini_interactions',
    custom_gemini_generate_content: 'gemini_generate_content',
});

/** @type {Readonly<Record<string, string>>} */
const SOURCE_ALIASES = Object.freeze({
    'open-router': 'openrouter',
    google: 'makersuite',
    gemini: 'makersuite',
    'vertex-ai': 'vertexai',
    'vertex ai': 'vertexai',
    'nano-gpt': 'nanogpt',
    'nano gpt': 'nanogpt',
    'silicon flow': 'siliconflow',
    'workers-ai': 'workers_ai',
    'workers ai': 'workers_ai',
    'cloudflare workers ai': 'workers_ai',
    'z.ai': 'zai',
    glm: 'zai',
    'mini-max': 'minimax',
    'mini max': 'minimax',
});

/**
 * The sources of `ChatCompletionSource::supports_reverse_proxy` in tt-domain.
 * @type {ReadonlySet<string>}
 */
const REVERSE_PROXY_SOURCES = new Set([
    'openai',
    'claude',
    'makersuite',
    'vertexai',
    'deepseek',
    'moonshot',
    'zai',
    'xai',
]);

/**
 * The models a saved channel offers, its default first. `models` is only stored for several.
 * @param {{ model?: string; models?: string[] }} target
 * @returns {string[]}
 */
export function modelTargetModels(target) {
    const model = String(target.model || '');
    const models = Array.isArray(target.models) ? target.models : [];
    // Earlier versions replace `model` and leave `models` as it is.
    return models.includes(model) ? models : [model, ...models];
}

/**
 * Identifies one entry of `listSavedModelTargets()`: the channel's id, with the model when it offers several.
 * @param {AgentModelTarget} target
 */
export function modelTargetKey(target) {
    return modelTargetModels(target).length > 1 ? `${target.id}:${target.model}` : target.id;
}

/**
 * How one entry of `listSavedModelTargets()` reads in a flat list.
 * @param {AgentModelTarget} target
 */
export function modelTargetLabel(target) {
    return modelTargetModels(target).length > 1
        ? `${target.model} · ${target.name || target.id}`
        : target.name || target.model || target.id;
}

/**
 * Every saved Chat Completion model, one entry per model: a channel with several models is
 * listed once for each, with `model` set to it.
 * @param {unknown} [context]
 * @returns {AgentModelTarget[]}
 */
export function listSavedModelTargets(context = requireSillyTavernContext()) {
    const host = /** @type {{ extensionSettings?: { connectionManager?: { modelTargets?: unknown } } }} */ (context);
    const targets = host.extensionSettings?.connectionManager?.modelTargets;
    if (!Array.isArray(targets)) {
        return [];
    }

    return targets
        .filter((target) => target?.kind === MODEL_TARGET_KIND && target.mode === 'cc')
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
        .flatMap((target) => modelTargetModels(target).map((model) => ({ ...structuredClone(target), model })));
}

/**
 * @param {AgentModelTarget} target
 * @returns {string}
 */
export function modelTargetConnectionRef(target) {
    const rawId = String(target?.id || '').trim();
    if (!rawId) {
        throw new Error('model target id is required');
    }

    const normalized = rawId
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    if (!normalized) {
        throw new Error(`invalid model target id: ${rawId}`);
    }

    const connectionRef = `${MODEL_TARGET_CONNECTION_PREFIX}${normalized}`;
    if (connectionRef.length > 128) {
        throw new Error(`model target id is too long for an Agent LLM connection: ${rawId}`);
    }

    return connectionRef;
}

/** @param {unknown} connectionRef */
export function modelTargetIdFromConnectionRef(connectionRef) {
    const value = String(connectionRef || '').trim();
    if (!value.startsWith(MODEL_TARGET_CONNECTION_PREFIX)) {
        return '';
    }
    return value.slice(MODEL_TARGET_CONNECTION_PREFIX.length);
}

/**
 * @param {AgentModelTarget} target
 * @returns {{ mode: 'connectionRef'; connectionRef: string; modelId: string }}
 */
export function modelBindingFromTarget(target) {
    assertModelTargetConvertible(target);
    return {
        mode: 'connectionRef',
        connectionRef: modelTargetConnectionRef(target),
        modelId: String(target.model).trim(),
    };
}

/**
 * The chat-completion source a target runs on; `api` may hold an alias.
 * @param {Pick<AgentModelTarget, 'api'>} target
 */
export function modelTargetSource(target) {
    return normalizeChatCompletionSource(target.api);
}

/**
 * @param {Pick<AgentModelTarget, 'mode' | 'api'>} target
 * @returns {boolean}
 */
export function modelTargetSupportsReverseProxy(target) {
    return target.mode === 'cc' && REVERSE_PROXY_SOURCES.has(modelTargetSource(target));
}

/**
 * @param {readonly AgentModelTarget[]} modelTargets
 * @param {TauriTavernAgentProfileDefinition['model'] | null | undefined} model
 * @returns {AgentModelTarget | null}
 */
export function findModelTargetForBinding(modelTargets, model) {
    if (!model || model.mode !== 'connectionRef') {
        return null;
    }

    const connectionRef = String(model.connectionRef || '').trim();
    if (!modelTargetIdFromConnectionRef(connectionRef)) {
        return null;
    }

    return findModelTargetForConnectionRef(modelTargets.filter((target) => target.model === model.modelId), connectionRef);
}

/**
 * @param {readonly AgentModelTarget[]} modelTargets
 * @param {unknown} connectionRef
 * @returns {AgentModelTarget | null}
 */
function findModelTargetForConnectionRef(modelTargets, connectionRef) {
    const normalizedConnectionRef = String(connectionRef || '').trim();
    if (!modelTargetIdFromConnectionRef(normalizedConnectionRef)) {
        return null;
    }

    return modelTargets.find((target) => modelTargetConnectionRef(target) === normalizedConnectionRef) || null;
}

/**
 * @param {AgentModelTarget} target
 * @returns {asserts target is ConvertibleAgentModelTarget}
 */
function assertModelTargetConvertible(target) {
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
        throw new Error('model target must be an object');
    }
    if (target.kind !== MODEL_TARGET_KIND) {
        throw new Error(`invalid model target kind: ${target.kind}`);
    }
    if (target.mode !== 'cc') {
        throw new Error(`model target "${target.name || target.id}" is not a chat-completion target`);
    }
    if (!String(target.api || '').trim()) {
        throw new Error(`model target "${target.name || target.id}" is missing API`);
    }
    if (!String(target.model || '').trim()) {
        throw new Error(`model target "${target.name || target.id}" is missing model`);
    }
    if (target.secretRef && (!target.secretRef.key?.trim() || !target.secretRef.id?.trim())) {
        throw new Error(`model target "${target.name || target.id}" has an invalid secret reference`);
    }
}

/** @param {unknown} value */
function normalizeChatCompletionSource(value) {
    const source = String(value || '').trim().toLowerCase();
    if (!source) {
        return '';
    }
    if (CUSTOM_API_FORMAT_BY_API[source]) {
        return 'custom';
    }
    return SOURCE_ALIASES[source] || source;
}

/** @returns {unknown} */
function requireSillyTavernContext() {
    const hostWindow = /** @type {Window & { SillyTavern?: { getContext?: () => unknown } }} */ (globalThis.window);
    const context = hostWindow?.SillyTavern?.getContext?.();
    if (!context || typeof context !== 'object') {
        throw new Error('agent.model_target_context_unavailable: SillyTavern context is required to resolve Model Target LLM connection');
    }
    return context;
}
