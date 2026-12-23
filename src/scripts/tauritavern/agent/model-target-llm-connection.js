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

const LLM_CONNECTION_KIND = 'tauritavern.llmConnection';
const LLM_CONNECTION_SCHEMA_VERSION = 1;
const MODEL_TARGET_CONNECTION_PREFIX = 'model-target-';
const NO_PROXY_PRESET = 'None';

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

/** @type {Readonly<Record<string, string>>} */
const SOURCE_SPECIFIC_API_URL_KEYS = Object.freeze({
    opencode: 'opencode_endpoint',
    zai: 'zai_endpoint',
    siliconflow: 'siliconflow_endpoint',
    minimax: 'minimax_endpoint',
    moonshot: 'moonshot_endpoint',
    vertexai: 'vertexai_region',
    pollinations: 'pollinations_endpoint',
});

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
 * @param {AgentModelTarget} target
 * @returns {TauriTavernLlmConnectionDefinition}
 */
export function buildLlmConnectionFromModelTarget(target) {
    assertModelTargetConvertible(target);

    const source = modelTargetSource(target);
    /** @type {{ baseUrl?: string; sourceSpecific: Record<string, string> }} */
    const endpoint = {
        sourceSpecific: {},
    };
    const apiUrl = String(target['api-url'] || '').trim();
    if (apiUrl && source === 'custom') {
        endpoint.baseUrl = apiUrl;
    } else if (apiUrl && SOURCE_SPECIFIC_API_URL_KEYS[source]) {
        endpoint.sourceSpecific[SOURCE_SPECIFIC_API_URL_KEYS[source]] = apiUrl;
    }

    if (source === 'vertexai' && target.secretRef?.key === 'vertexai_service_account_json') {
        endpoint.sourceSpecific.vertexai_auth_mode = 'full';
    }

    const customApiFormat = normalizeCustomApiFormat(target);
    const proxy = String(target.proxy || '').trim();
    if (source === 'opencode') {
        endpoint.sourceSpecific.opencode_api_format = customApiFormat || 'openai_compat';
    }

    return {
        schemaVersion: LLM_CONNECTION_SCHEMA_VERSION,
        kind: LLM_CONNECTION_KIND,
        id: modelTargetConnectionRef(target),
        displayName: String(target.name || target.model).trim(),
        description: `Connection Manager model target: ${String(target.name || target.id).trim()}`,
        provider: {
            chatCompletionSource: source,
            ...(source === 'custom' && customApiFormat ? { customApiFormat } : {}),
        },
        endpoint,
        auth: target.secretRef ? {
            secretRef: {
                key: target.secretRef.key.trim(),
                id: target.secretRef.id.trim(),
                ...(target.secretRef.labelSnapshot?.trim()
                    ? { labelSnapshot: target.secretRef.labelSnapshot.trim() }
                    : {}),
            },
        } : {},
        routing: modelTargetSupportsReverseProxy(target) && proxy && proxy !== NO_PROXY_PRESET
            ? { reverseProxy: { preset: proxy } }
            : {},
        adapterHints: structuredClone(target.adapterHints || {}),
        capabilities: {},
    };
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
 * @param {TauriTavernLlmConnectionsApi} [llmConnectionsApi]
 * @returns {Promise<TauriTavernLlmConnectionDefinition>}
 */
export async function saveModelTargetAsLlmConnection(target, llmConnectionsApi = requireLlmConnectionsApi()) {
    const connection = buildLlmConnectionFromModelTarget(target);
    await llmConnectionsApi.save({ connection });
    return connection;
}

/**
 * @param {{ model?: TauriTavernAgentProfileDefinition['model'] }} profile
 * @param {{
 *   modelTargets?: AgentModelTarget[];
 *   context?: unknown;
 *   llmConnectionsApi?: TauriTavernLlmConnectionsApi;
 * }} [deps]
 */
export async function ensureModelTargetLlmConnectionForProfile(profile, deps = {}) {
    const model = profile?.model;
    if (!isModelTargetBinding(model)) {
        return null;
    }

    const modelTargets = Array.isArray(deps.modelTargets)
        ? deps.modelTargets
        : listSavedModelTargets(deps.context || requireSillyTavernContext());
    const target = findModelTargetForConnectionRef(modelTargets, model.connectionRef);
    if (!target) {
        throw new Error(`agent.model_target_binding_missing: Model Target binding '${model.connectionRef}' for model '${model.modelId}' was not found`);
    }

    return saveModelTargetAsLlmConnection(
        target,
        deps.llmConnectionsApi || requireLlmConnectionsApi(),
    );
}

/**
 * @param {TauriTavernAgentProfileDefinition['model'] | null | undefined} model
 * @returns {model is TauriTavernAgentProfileDefinition['model'] & { mode: 'connectionRef'; connectionRef: string; modelId: string }}
 */
function isModelTargetBinding(model) {
    return Boolean(
        model?.mode === 'connectionRef'
        && modelTargetIdFromConnectionRef(model.connectionRef),
    );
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

/** @param {AgentModelTarget} target */
function normalizeCustomApiFormat(target) {
    const api = String(target.api || '').trim().toLowerCase();
    const explicit = String(target['custom-api-format'] || '').trim();
    if (explicit) {
        return explicit;
    }
    if (CUSTOM_API_FORMAT_BY_API[api]) {
        return CUSTOM_API_FORMAT_BY_API[api];
    }
    return normalizeChatCompletionSource(target.api) === 'custom' ? 'openai_compat' : '';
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

/** @returns {TauriTavernLlmConnectionsApi} */
function requireLlmConnectionsApi() {
    const llmConnectionsApi = globalThis.window?.__TAURITAVERN__?.api?.llmConnections;
    if (typeof llmConnectionsApi?.save !== 'function') {
        throw new Error('agent.llm_connection_api_unavailable: LLM Connection API is unavailable');
    }
    return llmConnectionsApi;
}
