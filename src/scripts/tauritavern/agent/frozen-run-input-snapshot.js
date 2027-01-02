import { snapshotVariableMacroValues } from '../../variables/values.js';
import { normalizeMacroResult } from '../../macros/values.js';

export const FROZEN_RUN_INPUT_SNAPSHOT_KIND = 'tauritavern.agentFrozenRunInputSnapshot';
export const FROZEN_RUN_INPUT_SNAPSHOT_SCHEMA_VERSION = 2;
export const CURRENT_MODEL_CONNECTION_SNAPSHOT_KIND = 'tauritavern.currentModelConnectionSnapshot';
export const CURRENT_MODEL_CONNECTION_SNAPSHOT_SCHEMA_VERSION = 1;

export function buildFrozenRunInputSnapshot({
    generationType,
    contextKind,
    promptInputs,
    worldInfoActivation,
    macroContext,
    variables,
    currentPreset,
    currentModelConnection,
} = {}) {
    const normalizedGenerationType = normalizeGenerationType(generationType ?? promptInputs?.type);
    const frozenPromptInputs = clonePlainObject(promptInputs, 'agent.frozen_run_input_prompt_inputs_invalid: promptInputs must be a structured-cloneable object');
    const frozenWorldInfoActivation = clonePlainObject(worldInfoActivation, 'agent.frozen_run_input_world_info_activation_invalid: worldInfoActivation must be a structured-cloneable object');
    const frozenMacroContext = clonePlainObject(macroContext, 'agent.frozen_run_input_macro_context_invalid: macroContext must be a structured-cloneable object');

    return {
        schemaVersion: FROZEN_RUN_INPUT_SNAPSHOT_SCHEMA_VERSION,
        kind: FROZEN_RUN_INPUT_SNAPSHOT_KIND,
        generationType: normalizedGenerationType,
        ...(contextKind ? { contextKind: normalizeContextKind(contextKind) } : {}),
        promptInputs: frozenPromptInputs,
        worldInfoActivation: frozenWorldInfoActivation,
        macroContext: frozenMacroContext,
        ...(variables ? { variables: requirePlainObject(variables, 'agent.frozen_run_input_variables_invalid: variables must be an object') } : {}),
        ...(currentPreset !== undefined ? { currentPreset: normalizeCurrentPreset(currentPreset) } : {}),
        ...(currentModelConnection ? { currentModelConnection: normalizeCurrentModelConnectionSnapshot(currentModelConnection) } : {}),
    };
}

/**
 * Keep the existing read-only values usable by old Run readers. Only character
 * templates need a second representation; names, settings and chat facts are shared.
 */
export function updateFrozenMacroContext(snapshot, context, { characterValues = {}, builtins = {} } = {}) {
    const { variables, character, extensionPrompts, bannedWords, ...facts } = context;
    return {
        ...snapshot,
        macroContext: {
            ...facts,
            characterTemplates: character,
            character: characterValues,
            builtins,
            variableValues: snapshotVariableMacroValues(variables,
                context.engine === 'new' ? normalizeMacroResult : String),
        },
        variables,
    };
}

/** Only rebuilding needs raw templates. Viewing/resuming a prepared old Run does not. */
export function createMacroContextFromSnapshot(snapshot, workingInputs) {
    const saved = snapshot.macroContext;
    if (!saved?.characterTemplates || !saved.settings || !saved.engine || !snapshot.variables) {
        throw new Error('agent.macro_context_rebuild_unavailable: This Run has no captured macro inputs for independent prompt assembly; start a new Run to rebuild its prompt');
    }
    const { characterTemplates, character, builtins, variableValues, ...facts } = saved;
    return {
        ...facts,
        // Runs captured before History Trim Step existed trimmed their history one message at a time.
        settings: { history_trim_step: 0, ...facts.settings },
        character: characterTemplates,
        variables: snapshot.variables,
        extensionPrompts: workingInputs.extensionPrompts,
        bannedWords: [],
    };
}

export async function buildCurrentModelConnectionSnapshot({
    settings,
    model,
    secretKey,
    secretState,
    currentModelConnectionApi,
} = {}) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('agent.current_model_connection_settings_invalid: settings must be an object');
    }
    const source = normalizeNonEmptyString(
        settings.chat_completion_source,
        'agent.current_model_connection_source_required: chat_completion_source cannot be empty',
    );
    const resolvedModel = normalizeNonEmptyString(
        model,
        'agent.current_model_connection_model_required: model cannot be empty',
    );
    const activeSecretId = getActiveSecretId(secretState, secretKey);
    const api = currentModelConnectionApi || requireCurrentModelConnectionApi();
    const snapshot = await api.buildCurrentModelConnectionSnapshot({
        settings: {
            ...settings,
            chat_completion_source: source,
        },
        model: resolvedModel,
        ...(activeSecretId ? { secretId: activeSecretId } : {}),
    });

    return normalizeCurrentModelConnectionSnapshot(snapshot);
}

export async function buildSettingsWithCurrentModelConnectionSnapshot(settings, currentModelConnection, currentModelConnectionApi) {
    const baseSettings = clonePlainObject(settings, 'agent.current_model_connection_base_settings_invalid: settings must be a structured-cloneable object');
    const snapshot = normalizeCurrentModelConnectionSnapshot(currentModelConnection);
    const api = currentModelConnectionApi || requireCurrentModelConnectionApi();
    return clonePlainObject(
        await api.applyCurrentModelConnectionSnapshot({
            settings: baseSettings,
            currentModelConnection: snapshot,
        }),
        'agent.current_model_connection_applied_settings_invalid: backend settings must be an object',
    );
}

export function normalizeCurrentModelConnectionSnapshot(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('agent.current_model_connection_snapshot_required: currentModelConnection must be an object');
    }

    const schemaVersion = Number(value.schemaVersion ?? value.schema_version);
    if (schemaVersion !== CURRENT_MODEL_CONNECTION_SNAPSHOT_SCHEMA_VERSION) {
        throw new Error(`agent.current_model_connection_snapshot_schema_unsupported: schemaVersion ${schemaVersion} is unsupported`);
    }

    const kind = String(value.kind || '').trim();
    if (kind !== CURRENT_MODEL_CONNECTION_SNAPSHOT_KIND) {
        throw new Error(`agent.current_model_connection_snapshot_kind_invalid: kind must be ${CURRENT_MODEL_CONNECTION_SNAPSHOT_KIND}`);
    }

    const rawSettings = clonePlainObject(
        value.settings,
        'agent.current_model_connection_settings_invalid: settings must be a structured-cloneable object',
    );
    const settings = rawSettings;
    settings.chat_completion_source = normalizeNonEmptyString(
        settings.chat_completion_source,
        'agent.current_model_connection_source_required: chat_completion_source cannot be empty',
    );
    settings.model = normalizeNonEmptyString(
        settings.model,
        'agent.current_model_connection_model_required: model cannot be empty',
    );
    if (Object.prototype.hasOwnProperty.call(settings, 'secret_id')) {
        const secretId = String(settings.secret_id ?? '').trim();
        if (secretId) {
            settings.secret_id = secretId;
        } else {
            delete settings.secret_id;
        }
    }

    return {
        schemaVersion: CURRENT_MODEL_CONNECTION_SNAPSHOT_SCHEMA_VERSION,
        kind: CURRENT_MODEL_CONNECTION_SNAPSHOT_KIND,
        settings,
    };
}

export async function snapshotExtensionPromptsForFrozenRun(extensionPrompts) {
    if (!extensionPrompts || typeof extensionPrompts !== 'object' || Array.isArray(extensionPrompts)) {
        throw new Error('agent.extension_prompts_invalid: extensionPrompts must be an object');
    }

    const snapshot = {};
    for (const [key, prompt] of Object.entries(extensionPrompts)) {
        if (!prompt || typeof prompt !== 'object' || Array.isArray(prompt)) {
            throw new Error(`agent.extension_prompt_invalid: extension prompt ${key} must be an object`);
        }

        if (typeof prompt.filter === 'function' && !await prompt.filter()) {
            continue;
        }

        const value = prompt.value == null ? '' : String(prompt.value);
        if (!value) {
            continue;
        }

        snapshot[key] = {
            value,
            position: Number(prompt.position),
            depth: Number(prompt.depth),
            scan: Boolean(prompt.scan),
            role: Number(prompt.role),
        };
    }

    return clonePlainObject(snapshot, 'agent.extension_prompts_snapshot_invalid: extensionPrompts snapshot must be structured-cloneable');
}

export function normalizeFrozenRunInputSnapshot(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('agent.frozen_run_input_snapshot_required: FrozenRunInputSnapshot must be an object');
    }

    const schemaVersion = Number(value.schemaVersion ?? value.schema_version);
    if (schemaVersion === 1) {
        throw new Error('agent.frozen_run_input_outdated: schemaVersion 1 input predates per-source context capture; generate again to capture a new input');
    }
    if (schemaVersion !== FROZEN_RUN_INPUT_SNAPSHOT_SCHEMA_VERSION) {
        throw new Error(`agent.frozen_run_input_snapshot_schema_unsupported: schemaVersion ${schemaVersion} is unsupported`);
    }

    const kind = String(value.kind || '').trim();
    if (kind !== FROZEN_RUN_INPUT_SNAPSHOT_KIND) {
        throw new Error(`agent.frozen_run_input_snapshot_kind_invalid: kind must be ${FROZEN_RUN_INPUT_SNAPSHOT_KIND}`);
    }

    const generationType = normalizeGenerationType(value.generationType ?? value.generation_type);
    return buildFrozenRunInputSnapshot({
        generationType,
        contextKind: value.contextKind,
        promptInputs: value.promptInputs ?? value.prompt_inputs,
        worldInfoActivation: value.worldInfoActivation ?? value.world_info_activation,
        macroContext: value.macroContext ?? value.macro_context,
        variables: value.variables,
        currentPreset: value.currentPreset,
        currentModelConnection: value.currentModelConnection ?? value.current_model_connection,
    });
}

function normalizeCurrentPreset(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('agent.current_preset_invalid: currentPreset must be an object');
    }
    return {
        apiId: normalizeNonEmptyString(value.apiId, 'agent.current_preset_ref_invalid: currentPreset.apiId cannot be empty'),
        name: value.name == null ? null : normalizeNonEmptyString(value.name, 'agent.current_preset_ref_invalid: currentPreset.name cannot be empty'),
        settings: clonePlainObject(value.settings, 'agent.current_preset_settings_invalid: currentPreset.settings must be an object'),
    };
}

function normalizeGenerationType(value) {
    const generationType = String(value || 'normal').trim();
    if (!generationType) {
        throw new Error('agent.frozen_run_input_generation_type_empty: generationType cannot be empty');
    }
    return generationType;
}

function normalizeContextKind(value) {
    if (value !== 'chat' && value !== 'session') throw new Error('agent.context_kind_invalid: expected chat or session');
    return value;
}

function normalizeNonEmptyString(value, message) {
    const text = String(value ?? '').trim();
    if (!text) {
        throw new Error(message);
    }
    return text;
}

function requirePlainObject(value, message) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(message);
    }
    return value;
}

function clonePlainObject(value, message) {
    const clone = cloneStructuredValue(requirePlainObject(value, message), message);
    if (!clone || typeof clone !== 'object' || Array.isArray(clone)) {
        throw new Error(message);
    }
    return clone;
}

function cloneStructuredValue(value, message) {
    try {
        return structuredClone(value);
    } catch {
        throw new Error(message);
    }
}

function requireCurrentModelConnectionApi() {
    const api = globalThis.window?.__TAURITAVERN__?.api?.agent?.promptAssembly;
    if (
        typeof api?.buildCurrentModelConnectionSnapshot !== 'function'
        || typeof api?.applyCurrentModelConnectionSnapshot !== 'function'
    ) {
        throw new Error('agent.current_model_connection_api_unavailable: TauriTavern Agent prompt assembly API is unavailable');
    }
    return api;
}

function getActiveSecretId(secretState, secretKey) {
    const key = String(secretKey ?? '').trim();
    if (!key || !secretState || typeof secretState !== 'object') {
        return null;
    }

    const secrets = secretState[key];
    if (!Array.isArray(secrets)) {
        return null;
    }

    const activeSecret = secrets.find(secret => secret?.active);
    if (!activeSecret) {
        return null;
    }

    const id = String(activeSecret.id ?? '').trim();
    if (!id) {
        throw new Error(`agent.current_model_connection_secret_id_invalid: active secret for ${key} has no id`);
    }
    return id;
}
