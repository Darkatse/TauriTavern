/*
* CODE FOR OPENAI SUPPORT
* By CncAnon (@CncAnon1)
* https://github.com/CncAnon1/TavernAITurbo
*/
import { Fuse, DOMPurify } from '../lib.js';

import {
    abortStatusCheck,
    cancelStatusCheck,
    characters,
    event_types,
    eventSource,
    Generate,
    getInChatInjectionDepths,
    getMediaDisplay,
    getMediaIndex,
    getRequestHeaders,
    isConnectionValidationSuspended,
    is_send_press,
    main_api,
    name1,
    name2,
    resultCheckStatus,
    saveSettingsDebounced,
    setOnlineStatus,
    startStatusLoading,
    substituteParams,
    system_message_types,
    this_chid,
} from '../script.js';
import { getGroupNames, selected_group } from './group-chats.js';
import { extension_prompt_roles, extension_prompt_types } from './extension-prompts.js';
import { chatCompletionSources } from '../tauri/main/adapters/st/host-availability.js';
import { projectToolTurns } from './tauritavern/tool-turn-projection.js';
import { canReplayProviderMetadata, getChatCompletionRequestContext } from './tauritavern/provider-replay.js';
import { applyParamOmissions, getEffectiveGenerationSettings } from './tauri/generation-params/omission.js';

import {
    chatCompletionDefaultPrompts,
    Prompt,
    PromptManager,
    promptManagerDefaultPromptOrders,
} from './PromptManager.js';
import {
    INJECTION_POSITION,
    applyAttachedPromptsToMessages,
    applyPromptManagerOverrides,
    getPromptInjectionGroups,
    getRelativePromptById,
    isPromptInjectionPosition,
} from './prompt-injections.js';
import { PromptEntryError, TOOL_DEFINITION_ROLE, toolDefinitionFromEntry } from './prompt-entry-fields.js';

import { forceCharacterEditorTokenize, getCustomStoppingStrings, persona_description_positions, power_user } from './power-user.js';
import { parsePrefillReasoning } from './reasoning.js';
import { readSecretState, resolveSecretKey, SECRET_KEYS, secret_state, writeSecret } from './secrets.js';

import { getEventSourceStream } from './sse-stream.js';
import { getCustomEndpointPreview } from './tauritavern/custom-endpoint.js';
import { appendClaudeRefusalWarning, ClaudeNativeStreamAccumulator, getClaudeStopStatus, hasClaudeToolUse } from './tauritavern/claude-native-stream.js';
import {
    createThumbnail,
    delay,
    download,
    getAudioDurationFromDataURL,
    getBase64Async,
    getFileText,
    getImageSizeFromDataURL,
    clamp,
    getSortableDelay,
    getStringHash,
    getVideoDurationFromDataURL,
    isDataURL,
    isUuid,
    isValidUrl,
    parseJsonFile,
    resetScrollHeight,
    stringFormat,
    textValueMatcher,
    uuidv4,
} from './utils.js';
import { countOpenAIMessageTokensBatchAsync, getTokenizerModel } from './tokenizers.js';
import { getOpenAIConversationTokenCount } from './util/openai-token-count.js';
import { modelAcceptsImages } from './util/model-image-input.js';
import { isMobile } from './RossAscends-mods.js';
import { saveLogprobsForActiveMessage } from './logprobs.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from './slash-commands/SlashCommandArgument.js';
import { renderTemplateAsync } from './templates.js';
import { SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { t } from './i18n.js';
import { toUserFacingErrorText } from './util/user-facing-error.js';
import { GenerationError } from './util/generation-error.js';
import { ToolManager } from './tool-calling.js';
import { accountStorage } from './util/AccountStorage.js';
import { COMETAPI_IGNORE_PATTERNS, IGNORE_SYMBOL, MEDIA_DISPLAY, MEDIA_TYPE } from './constants.js';
import { macros } from './macros/macro-system.js';
import { applySavedModelProviders, syncModelProviders, updateModelProvidersWarning } from './textgen-models.js';

export {
    openai_messages_count,
    oai_settings,
    loadOpenAISettings,
    setOpenAIMessages,
    setOpenAIMessageExamples,
    setupChatCompletionPromptManager,
    sendOpenAIRequest,
    TokenHandler,
    IdentifierNotFoundError,
    Message,
    MessageCollection,
};

let openai_messages_count = 0;

const default_main_prompt = 'Write {{char}}\'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.';
const default_nsfw_prompt = '';
const default_jailbreak_prompt = '';
const default_impersonation_prompt = '[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don\'t write as {{char}} or system. Don\'t describe actions of {{char}}.]';
const default_enhance_definitions_prompt = 'If you have more knowledge of {{char}}, add to the character\'s lore and personality to enhance them but keep the Character Sheet\'s definitions absolute.';
const default_wi_format = '{0}';
const default_new_chat_prompt = '[Start a new Chat]';
const default_new_group_chat_prompt = '[Start a new group chat. Group members: {{group}}]';
const default_new_example_chat_prompt = '[Example Chat]';
const default_continue_nudge_prompt = '[Continue your last message without repeating its original content.]';
const default_bias = 'Default (none)';
const default_personality_format = '{{personality}}';
const default_scenario_format = '{{scenario}}';
const default_group_nudge_prompt = '[Write the next reply only as {{char}}.]';
const AGENT_SYSTEM_PROMPT_IDENTIFIER = 'agentSystemPrompt';
const AGENT_RESULTS_PROMPT_IDENTIFIER = 'agentResults';
const AGENT_TASK_PROMPT_IDENTIFIER = 'agentTask';
const AGENT_ONLY_PROMPT_IDENTIFIERS = new Set([AGENT_SYSTEM_PROMPT_IDENTIFIER, AGENT_RESULTS_PROMPT_IDENTIFIER, AGENT_TASK_PROMPT_IDENTIFIER]);
const default_bias_presets = {
    [default_bias]: [],
    'Anti-bond': [
        { id: '22154f79-dd98-41bc-8e34-87015d6a0eaf', text: ' bond', value: -50 },
        { id: '8ad2d5c4-d8ef-49e4-bc5e-13e7f4690e0f', text: ' future', value: -50 },
        { id: '52a4b280-0956-4940-ac52-4111f83e4046', text: ' bonding', value: -50 },
        { id: 'e63037c7-c9d1-4724-ab2d-7756008b433b', text: ' connection', value: -25 },
    ],
};

const max_2k = 2047;
const max_4k = 4095;
const max_8k = 8191;
const max_16k = 16383;
const max_32k = 32767;
const max_64k = 65535;
const max_128k = 128 * 1000;
const max_200k = 200 * 1000;
const max_256k = 256 * 1000;
const max_400k = 400 * 1000;
const max_500k = 500 * 1000;
const max_1mil = 1000 * 1000;
const max_1050k = 1050 * 1000;
const max_2mil = 2000 * 1000;
const unlocked_max = max_2mil;
const oai_max_temp = 2.0;
const claude_max_temp = 1.0;
const mistral_max_temp = 1.5;
const workers_ai_max_temp = 5.0;
const openrouter_website_model = 'OR_Website';
const openai_max_stop_strings = 4;
const additional_parameters_migration_version = 1;

const textCompletionModels = [
    'gpt-3.5-turbo-instruct',
    'gpt-3.5-turbo-instruct-0914',
    'text-davinci-003',
    'text-davinci-002',
    'text-davinci-001',
    'text-curie-001',
    'text-babbage-001',
    'text-ada-001',
    'code-davinci-002',
    'code-davinci-001',
    'code-cushman-002',
    'code-cushman-001',
    'text-davinci-edit-001',
    'code-davinci-edit-001',
    'text-embedding-ada-002',
    'text-similarity-davinci-001',
    'text-similarity-curie-001',
    'text-similarity-babbage-001',
    'text-similarity-ada-001',
    'text-search-davinci-doc-001',
    'text-search-curie-doc-001',
    'text-search-babbage-doc-001',
    'text-search-ada-doc-001',
    'code-search-babbage-code-001',
    'code-search-ada-code-001',
];

let biasCache = undefined;
export let model_list = [];

export const chat_completion_sources = {
    OPENAI: 'openai',
    OPENCODE: 'opencode',
    CLAUDE: 'claude',
    OPENROUTER: 'openrouter',
    AI21: 'ai21',
    MAKERSUITE: 'makersuite',
    VERTEXAI: 'vertexai',
    MISTRALAI: 'mistralai',
    CUSTOM: 'custom',
    COHERE: 'cohere',
    PERPLEXITY: 'perplexity',
    GROQ: 'groq',
    ELECTRONHUB: 'electronhub',
    CHUTES: 'chutes',
    NANOGPT: 'nanogpt',
    DEEPSEEK: 'deepseek',
    AIMLAPI: 'aimlapi',
    XAI: 'xai',
    POLLINATIONS: 'pollinations',
    MOONSHOT: 'moonshot',
    FIREWORKS: 'fireworks',
    COMETAPI: 'cometapi',
    AZURE_OPENAI: 'azure_openai',
    ZAI: 'zai',
    SILICONFLOW: 'siliconflow',
    WORKERS_AI: 'workers_ai',
    MINIMAX: 'minimax',
    AWS_BEDROCK: 'aws_bedrock',
};

const manage_custom_chat_completion_models_option = '__tauritavern_manage_custom_chat_completion_models__';
const custom_model_option_values = new Set([
    manage_custom_chat_completion_models_option,
]);

const chatCompletionModelControls = {
    [chat_completion_sources.OPENAI]: { selector: '#model_openai_select', settingKey: 'openai_model', label: 'OpenAI', supportsCustomModels: true },
    [chat_completion_sources.OPENCODE]: { selector: '#model_opencode_select', settingKey: 'opencode_model', label: 'OpenCode', supportsCustomModels: true },
    [chat_completion_sources.CLAUDE]: { selector: '#model_claude_select', settingKey: 'claude_model', label: 'Claude', supportsCustomModels: true },
    [chat_completion_sources.OPENROUTER]: { selector: '#model_openrouter_select', settingKey: 'openrouter_model', label: 'OpenRouter', supportsCustomModels: true },
    [chat_completion_sources.AI21]: { selector: '#model_ai21_select', settingKey: 'ai21_model', label: 'AI21', supportsCustomModels: true },
    [chat_completion_sources.MAKERSUITE]: { selector: '#model_google_select', settingKey: 'google_model', label: 'Google AI Studio', supportsCustomModels: true },
    [chat_completion_sources.VERTEXAI]: { selector: '#model_vertexai_select', settingKey: 'vertexai_model', label: 'Vertex AI', supportsCustomModels: true },
    [chat_completion_sources.MISTRALAI]: { selector: '#model_mistralai_select', settingKey: 'mistralai_model', label: 'Mistral AI', supportsCustomModels: true },
    [chat_completion_sources.CUSTOM]: { selector: '#custom_model_id', settingKey: 'custom_model', label: 'Custom', supportsCustomModels: false },
    [chat_completion_sources.COHERE]: { selector: '#model_cohere_select', settingKey: 'cohere_model', label: 'Cohere', supportsCustomModels: true },
    [chat_completion_sources.PERPLEXITY]: { selector: '#model_perplexity_select', settingKey: 'perplexity_model', label: 'Perplexity', supportsCustomModels: true },
    [chat_completion_sources.GROQ]: { selector: '#model_groq_select', settingKey: 'groq_model', label: 'Groq', supportsCustomModels: true },
    [chat_completion_sources.ELECTRONHUB]: { selector: '#model_electronhub_select', settingKey: 'electronhub_model', label: 'ElectronHub', supportsCustomModels: true },
    [chat_completion_sources.CHUTES]: { selector: '#model_chutes_select', settingKey: 'chutes_model', label: 'Chutes', supportsCustomModels: true },
    [chat_completion_sources.NANOGPT]: { selector: '#model_nanogpt_select', settingKey: 'nanogpt_model', label: 'NanoGPT', supportsCustomModels: true },
    [chat_completion_sources.DEEPSEEK]: { selector: '#model_deepseek_select', settingKey: 'deepseek_model', label: 'DeepSeek', supportsCustomModels: true },
    [chat_completion_sources.AIMLAPI]: { selector: '#model_aimlapi_select', settingKey: 'aimlapi_model', label: 'AI/ML API', supportsCustomModels: true },
    [chat_completion_sources.XAI]: { selector: '#model_xai_select', settingKey: 'xai_model', label: 'xAI', supportsCustomModels: true },
    [chat_completion_sources.POLLINATIONS]: { selector: '#model_pollinations_select', settingKey: 'pollinations_model', label: 'Pollinations', supportsCustomModels: true },
    [chat_completion_sources.MOONSHOT]: { selector: '#model_moonshot_select', settingKey: 'moonshot_model', label: 'Moonshot', supportsCustomModels: true },
    [chat_completion_sources.FIREWORKS]: { selector: '#model_fireworks_select', settingKey: 'fireworks_model', label: 'Fireworks AI', supportsCustomModels: true },
    [chat_completion_sources.COMETAPI]: { selector: '#model_cometapi_select', settingKey: 'cometapi_model', label: 'CometAPI', supportsCustomModels: true },
    [chat_completion_sources.AZURE_OPENAI]: { selector: '#azure_openai_model', settingKey: 'azure_openai_model', label: 'Azure OpenAI', supportsCustomModels: false },
    [chat_completion_sources.ZAI]: { selector: '#model_zai_select', settingKey: 'zai_model', label: 'Z.AI', supportsCustomModels: true },
    [chat_completion_sources.SILICONFLOW]: { selector: '#model_siliconflow_select', settingKey: 'siliconflow_model', label: 'SiliconFlow', supportsCustomModels: true },
    [chat_completion_sources.MINIMAX]: { selector: '#model_minimax_select', settingKey: 'minimax_model', label: 'MiniMax', supportsCustomModels: true },
    [chat_completion_sources.WORKERS_AI]: { selector: '#model_workers_ai_select', settingKey: 'workers_ai_model', label: 'Cloudflare Workers AI', supportsCustomModels: true },
    [chat_completion_sources.AWS_BEDROCK]: { selector: '#model_aws_bedrock_select', settingKey: 'aws_bedrock_model', label: 'AWS Bedrock', supportsCustomModels: true },
};

export function getChatCompletionModelControl(source = oai_settings.chat_completion_source) {
    const sourceKey = String(source || '');
    const control = chatCompletionModelControls[sourceKey];
    return control ? { source: sourceKey, ...control } : null;
}

function getChatCompletionModelControlByElement(element) {
    for (const [source, control] of Object.entries(chatCompletionModelControls)) {
        if (element.matches(control.selector)) {
            return { source, ...control };
        }
    }

    return null;
}

export function isCustomModelActionValue(value) {
    return custom_model_option_values.has(String(value || ''));
}

const custom_api_formats = {
    OPENAI_COMPAT: 'openai_compat',
    OPENAI_RESPONSES: 'openai_responses',
    CLAUDE_MESSAGES: 'claude_messages',
    GEMINI_INTERACTIONS: 'gemini_interactions',
    GEMINI_GENERATE_CONTENT: 'gemini_generate_content',
};

export const OPENCODE_API_FORMAT = {
    OPENAI_COMPAT: 'openai_compat',
    OPENAI_RESPONSES: 'openai_responses',
    CLAUDE_MESSAGES: 'claude_messages',
    GEMINI: 'gemini',
};

export const OPENCODE_ENDPOINT = {
    ZEN: 'zen',
    GO: 'go',
};

const custom_source_variants = {
    OPENAI_RESPONSES: 'custom_openai_responses',
    CLAUDE_MESSAGES: 'custom_claude_messages',
    GEMINI_INTERACTIONS: 'custom_gemini_interactions',
    GEMINI_GENERATE_CONTENT: 'custom_gemini_generate_content',
};

const character_names_behavior = {
    NONE: -1,
    DEFAULT: 0,
    COMPLETION: 1,
    CONTENT: 2,
};

const continue_postfix_types = {
    NONE: '',
    SPACE: ' ',
    NEWLINE: '\n',
    DOUBLE_NEWLINE: '\n\n',
};

export const custom_prompt_post_processing_types = {
    NONE: '',
    /** @deprecated Use MERGE instead. */
    CLAUDE: 'claude',
    MERGE: 'merge',
    MERGE_TOOLS: 'merge_tools',
    SEMI: 'semi',
    SEMI_TOOLS: 'semi_tools',
    STRICT: 'strict',
    STRICT_TOOLS: 'strict_tools',
    SINGLE: 'single',
};

const openrouter_middleout_types = {
    AUTO: 'auto',
    ON: 'on',
    OFF: 'off',
};

export const reasoning_effort_types = {
    auto: 'auto',
    min: 'min',
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
};

export const verbosity_levels = {
    auto: 'auto',
    low: 'low',
    medium: 'medium',
    high: 'high',
};

export const tool_reasoning_modes = {
    DISABLED: 'disabled',
    SINCE_LAST_USER: 'since_last_user',
    ACTIVE_CHAIN: 'active_chain',
};

// Providers that support plaintext reasoning forwarding in legacy tool-call chains.
const interleaved_reasoning_providers = [
    chat_completion_sources.OPENROUTER,
    chat_completion_sources.CUSTOM,
];

const reasoning_content_replay_providers = [
    chat_completion_sources.DEEPSEEK,
    chat_completion_sources.MOONSHOT,
    chat_completion_sources.ZAI,
    chat_completion_sources.MINIMAX,
];

export const ZAI_ENDPOINT = {
    COMMON: 'common',
    CODING: 'coding',
};

export const SILICONFLOW_ENDPOINT = {
    GLOBAL: 'global',
    CN: 'cn',
};

export const MINIMAX_ENDPOINT = {
    GLOBAL: 'global',
    CN: 'cn',
};

export const MOONSHOT_ENDPOINT = {
    GLOBAL: 'global',
    CN: 'cn',
};

export const POLLINATIONS_ENDPOINT = {
    AUTHENTICATED: 'authenticated',
    ANONYMOUS: 'anonymous',
};

export const AWS_BEDROCK_REGION_DEFAULT = 'us-east-1';

export function getAwsBedrockModelMetadata(modelId = null) {
    const resolvedModelId = String(modelId ?? oai_settings.aws_bedrock_model ?? '');
    if (!resolvedModelId || !Array.isArray(model_list)) {
        return null;
    }
    const model = model_list.find(entry => entry?.id === resolvedModelId);
    return model?.tauritavern?.bedrock ?? null;
}

function getAwsBedrockModelCapabilities(modelId = null) {
    return getAwsBedrockModelMetadata(modelId)?.capabilities ?? null;
}

function usesClaudeMessagesSemantics(settings, model = getChatCompletionModel(settings)) {
    switch (settings.chat_completion_source) {
        case chat_completion_sources.CLAUDE:
            return true;
        case chat_completion_sources.OPENCODE:
            return settings.opencode_api_format === OPENCODE_API_FORMAT.CLAUDE_MESSAGES;
        case chat_completion_sources.CUSTOM:
            return settings.custom_api_format === custom_api_formats.CLAUDE_MESSAGES;
        case chat_completion_sources.VERTEXAI:
            return isVertexAiClaudeModelId(model);
        case chat_completion_sources.AWS_BEDROCK:
            return !settings.aws_bedrock_use_custom_template
                && /^(?:(?:us|eu|jp|au|apac|global|us-gov)\.)?anthropic\.claude/.test(String(model ?? '').trim().toLowerCase());
        default:
            return false;
    }
}

function usesGeminiGenerateContent(settings, model = getChatCompletionModel(settings)) {
    switch (settings.chat_completion_source) {
        case chat_completion_sources.MAKERSUITE:
            return true;
        case chat_completion_sources.OPENCODE:
            return settings.opencode_api_format === OPENCODE_API_FORMAT.GEMINI;
        case chat_completion_sources.CUSTOM:
            return settings.custom_api_format === custom_api_formats.GEMINI_GENERATE_CONTENT;
        case chat_completion_sources.VERTEXAI:
            return !isVertexAiClaudeModelId(model);
        default:
            return false;
    }
}

function replaysNativeContent(settings, native) {
    const model = getChatCompletionModel(settings);
    if (usesClaudeMessagesSemantics(settings, model)) {
        return hasClaudeToolUse(native);
    }
    return usesGeminiGenerateContent(settings, model)
        || (settings.chat_completion_source === chat_completion_sources.CUSTOM
            && settings.custom_api_format === custom_api_formats.GEMINI_INTERACTIONS);
}

/**
 * Sources whose request is built by the Claude Messages path below
 * (top_k, use_sysprompt, stop, assistant_prefill). Bedrock speaks the same
 * dialect but keeps its own branch with per-model capabilities.
 */
function buildsClaudeMessagesRequest(settings, model = getChatCompletionModel(settings)) {
    return settings.chat_completion_source !== chat_completion_sources.AWS_BEDROCK
        && usesClaudeMessagesSemantics(settings, model);
}

function getAwsBedrockEntryMetadata(model) {
    return model?.tauritavern?.bedrock ?? null;
}

function isAwsBedrockModelSupported(model) {
    return getAwsBedrockEntryMetadata(model)?.supported === true;
}

const sensitiveFields = [
    'reverse_proxy',
    'proxy_password',
    'custom_url',
    'additional_parameters_by_source',
    'custom_include_body',
    'custom_exclude_body',
    'custom_include_headers',
    'custom_claude_prompt_caching',
    'custom_openai_responses_websocket',
    'vertexai_region',
    'vertexai_express_project_id',
    'azure_base_url',
    'azure_deployment_name',
    'workers_ai_account_id',
];

/**
 * preset_name -> [selector, setting_name, is_checkbox, is_connection]
 * @type {Record<string, [string, string, boolean, boolean]>}
 */
export const settingsToUpdate = {
    chat_completion_source: ['#chat_completion_source', 'chat_completion_source', false, true],
    custom_api_format: ['', 'custom_api_format', false, true],
    opencode_model: ['#model_opencode_select', 'opencode_model', false, true],
    opencode_endpoint: ['#opencode_endpoint', 'opencode_endpoint', false, true],
    opencode_api_format: ['#opencode_api_format', 'opencode_api_format', false, true],
    temperature: ['#temp_openai', 'temp_openai', false, false],
    frequency_penalty: ['#freq_pen_openai', 'freq_pen_openai', false, false],
    presence_penalty: ['#pres_pen_openai', 'pres_pen_openai', false, false],
    top_p: ['#top_p_openai', 'top_p_openai', false, false],
    top_k: ['#top_k_openai', 'top_k_openai', false, false],
    top_a: ['#top_a_openai', 'top_a_openai', false, false],
    min_p: ['#min_p_openai', 'min_p_openai', false, false],
    repetition_penalty: ['#repetition_penalty_openai', 'repetition_penalty_openai', false, false],
    max_context_unlocked: ['', 'max_context_unlocked', true, false],
    openai_model: ['#model_openai_select', 'openai_model', false, true],
    claude_model: ['#model_claude_select', 'claude_model', false, true],
    openrouter_model: ['#model_openrouter_select', 'openrouter_model', false, true],
    openrouter_use_fallback: ['#openrouter_use_fallback', 'openrouter_use_fallback', true, true],
    openrouter_group_models: ['#openrouter_group_models', 'openrouter_group_models', false, true],
    openrouter_sort_models: ['#openrouter_sort_models', 'openrouter_sort_models', false, true],
    openrouter_providers: ['#openrouter_providers_chat', 'openrouter_providers', false, true],
    openrouter_quantizations: ['#openrouter_quantizations_chat', 'openrouter_quantizations', false, true],
    openrouter_allow_fallbacks: ['#openrouter_allow_fallbacks', 'openrouter_allow_fallbacks', true, true],
    openrouter_middleout: ['#openrouter_middleout', 'openrouter_middleout', false, true],
    tool_reasoning_mode: ['#tool_reasoning_mode', 'tool_reasoning_mode', false, false],
    ai21_model: ['#model_ai21_select', 'ai21_model', false, true],
    mistralai_model: ['#model_mistralai_select', 'mistralai_model', false, true],
    cohere_model: ['#model_cohere_select', 'cohere_model', false, true],
    perplexity_model: ['#model_perplexity_select', 'perplexity_model', false, true],
    groq_model: ['#model_groq_select', 'groq_model', false, true],
    chutes_model: ['#model_chutes_select', 'chutes_model', false, true],
    chutes_sort_models: ['#chutes_sort_models', 'chutes_sort_models', false, true],
    siliconflow_model: ['#model_siliconflow_select', 'siliconflow_model', false, true],
    siliconflow_endpoint: ['#siliconflow_endpoint', 'siliconflow_endpoint', false, true],
    minimax_model: ['#model_minimax_select', 'minimax_model', false, true],
    minimax_endpoint: ['#minimax_endpoint', 'minimax_endpoint', false, true],
    aws_bedrock_model: ['#model_aws_bedrock_select', 'aws_bedrock_model', false, true],
    aws_bedrock_region: ['#aws_bedrock_region', 'aws_bedrock_region', false, true],
    aws_bedrock_use_custom_template: ['#aws_bedrock_use_custom_template', 'aws_bedrock_use_custom_template', true, true],
    aws_bedrock_custom_template: ['#aws_bedrock_custom_template', 'aws_bedrock_custom_template', false, true],
    aws_bedrock_custom_response_path: ['#aws_bedrock_custom_response_path', 'aws_bedrock_custom_response_path', false, true],
    aws_bedrock_custom_stream_path: ['#aws_bedrock_custom_stream_path', 'aws_bedrock_custom_stream_path', false, true],
    electronhub_model: ['#model_electronhub_select', 'electronhub_model', false, true],
    electronhub_sort_models: ['#electronhub_sort_models', 'electronhub_sort_models', false, true],
    electronhub_group_models: ['#electronhub_group_models', 'electronhub_group_models', false, true],
    nanogpt_model: ['#model_nanogpt_select', 'nanogpt_model', false, true],
    nanogpt_provider: ['#nanogpt_provider', 'nanogpt_provider', false, true],
    nanogpt_payg_override: ['#nanogpt_payg_override', 'nanogpt_payg_override', true, true],
    deepseek_model: ['#model_deepseek_select', 'deepseek_model', false, true],
    aimlapi_model: ['#model_aimlapi_select', 'aimlapi_model', false, true],
    xai_model: ['#model_xai_select', 'xai_model', false, true],
    pollinations_model: ['#model_pollinations_select', 'pollinations_model', false, true],
    pollinations_endpoint: ['#pollinations_endpoint', 'pollinations_endpoint', false, true],
    moonshot_model: ['#model_moonshot_select', 'moonshot_model', false, true],
    moonshot_endpoint: ['#moonshot_endpoint', 'moonshot_endpoint', false, true],
    fireworks_model: ['#model_fireworks_select', 'fireworks_model', false, true],
    cometapi_model: ['#model_cometapi_select', 'cometapi_model', false, true],
    custom_model: ['#custom_model_id', 'custom_model', false, true],
    custom_url: ['#custom_api_url_text', 'custom_url', false, true],
    custom_models_by_source: ['', 'custom_models_by_source', false, true],
    additional_parameters_by_source: ['', 'additional_parameters_by_source', false, true],
    additional_parameters_migration_version: ['', 'additional_parameters_migration_version', false, true],
    custom_include_body: ['#custom_include_body', 'custom_include_body', false, true],
    custom_exclude_body: ['#custom_exclude_body', 'custom_exclude_body', false, true],
    custom_include_headers: ['#custom_include_headers', 'custom_include_headers', false, true],
    custom_claude_prompt_caching: ['#custom_claude_prompt_caching', 'custom_claude_prompt_caching', true, true],
    custom_openai_responses_websocket: ['#custom_openai_responses_websocket', 'custom_openai_responses_websocket', true, true],
    custom_prompt_post_processing: ['#custom_prompt_post_processing', 'custom_prompt_post_processing', false, true],
    google_model: ['#model_google_select', 'google_model', false, true],
    vertexai_model: ['#model_vertexai_select', 'vertexai_model', false, true],
    zai_model: ['#model_zai_select', 'zai_model', false, true],
    zai_endpoint: ['#zai_endpoint', 'zai_endpoint', false, true],
    workers_ai_model: ['#model_workers_ai_select', 'workers_ai_model', false, true],
    workers_ai_account_id: ['#workers_ai_account_id', 'workers_ai_account_id', false, true],
    openai_max_context: ['#openai_max_context', 'openai_max_context', false, false],
    openai_max_tokens: ['#openai_max_tokens', 'openai_max_tokens', false, false],
    names_behavior: ['#names_behavior', 'names_behavior', false, false],
    send_if_empty: ['#send_if_empty_textarea', 'send_if_empty', false, false],
    impersonation_prompt: ['#impersonation_prompt_textarea', 'impersonation_prompt', false, false],
    new_chat_prompt: ['#newchat_prompt_textarea', 'new_chat_prompt', false, false],
    new_group_chat_prompt: ['#newgroupchat_prompt_textarea', 'new_group_chat_prompt', false, false],
    new_example_chat_prompt: ['#newexamplechat_prompt_textarea', 'new_example_chat_prompt', false, false],
    continue_nudge_prompt: ['#continue_nudge_prompt_textarea', 'continue_nudge_prompt', false, false],
    bias_preset_selected: ['#openai_logit_bias_preset', 'bias_preset_selected', false, false],
    reverse_proxy: ['#openai_reverse_proxy', 'reverse_proxy', false, true],
    wi_format: ['#wi_format_textarea', 'wi_format', false, false],
    scenario_format: ['#scenario_format_textarea', 'scenario_format', false, false],
    personality_format: ['#personality_format_textarea', 'personality_format', false, false],
    group_nudge_prompt: ['#group_nudge_prompt_textarea', 'group_nudge_prompt', false, false],
    stream_openai: ['#stream_toggle', 'stream_openai', true, false],
    prompts: ['', 'prompts', false, false],
    prompt_order: ['', 'prompt_order', false, false],
    show_external_models: ['#openai_show_external_models', 'show_external_models', true, true],
    proxy_password: ['#openai_proxy_access_key', 'proxy_password', false, true],
    assistant_prefill: ['#claude_assistant_prefill', 'assistant_prefill', false, false],
    assistant_impersonation: ['#claude_assistant_impersonation', 'assistant_impersonation', false, false],
    use_sysprompt: ['#use_sysprompt', 'use_sysprompt', true, false],
    claude_fast_mode: ['#claude_fast_mode', 'claude_fast_mode', true, false],
    vertexai_auth_mode: ['#vertexai_auth_mode', 'vertexai_auth_mode', false, true],
    vertexai_region: ['#vertexai_region', 'vertexai_region', false, true],
    vertexai_express_project_id: ['#vertexai_express_project_id', 'vertexai_express_project_id', false, true],
    squash_system_messages: ['#squash_system_messages', 'squash_system_messages', true, false],
    media_inlining: ['#openai_media_inlining', 'media_inlining', true, false],
    inline_image_quality: ['#openai_inline_image_quality', 'inline_image_quality', false, false],
    continue_prefill: ['#continue_prefill', 'continue_prefill', true, false],
    continue_postfix: ['#continue_postfix', 'continue_postfix', false, false],
    function_calling: ['#openai_function_calling', 'function_calling', true, false],
    tool_call_recurse_limit: ['#tool_call_recurse_limit', 'tool_call_recurse_limit', false, false],
    strip_old_tool_calls: ['#strip_old_tool_calls', 'strip_old_tool_calls', true, false],
    show_thoughts: ['#openai_show_thoughts', 'show_thoughts', true, false],
    reasoning_effort: ['#openai_reasoning_effort', 'reasoning_effort', false, false],
    verbosity: ['#openai_verbosity', 'verbosity', false, false],
    enable_web_search: ['#openai_enable_web_search', 'enable_web_search', true, false],
    seed: ['#seed_openai', 'seed', false, false],
    n: ['#n_openai', 'n', false, false],
    bypass_status_check: ['#openai_bypass_status_check', 'bypass_status_check', true, true],
    request_images: ['#openai_request_images', 'request_images', true, false],
    request_image_aspect_ratio: ['#request_image_aspect_ratio', 'request_image_aspect_ratio', false, false],
    request_image_resolution: ['#request_image_resolution', 'request_image_resolution', false, false],
    azure_base_url: ['#azure_base_url', 'azure_base_url', false, true],
    azure_deployment_name: ['#azure_deployment_name', 'azure_deployment_name', false, true],
    azure_api_version: ['#azure_api_version', 'azure_api_version', false, true],
    azure_openai_model: ['#azure_openai_model', 'azure_openai_model', false, true],
    extensions: ['#NULL_SELECTOR', 'extensions', false, false],
};

const default_settings = {
    preset_settings_openai: 'Default',
    temp_openai: 1.0,
    freq_pen_openai: 0,
    pres_pen_openai: 0,
    top_p_openai: 1.0,
    top_k_openai: 0,
    min_p_openai: 0,
    top_a_openai: 0,
    repetition_penalty_openai: 1,
    stream_openai: false,
    openai_max_context: max_4k,
    openai_max_tokens: 300,
    ...chatCompletionDefaultPrompts,
    ...promptManagerDefaultPromptOrders,
    send_if_empty: '',
    impersonation_prompt: default_impersonation_prompt,
    new_chat_prompt: default_new_chat_prompt,
    new_group_chat_prompt: default_new_group_chat_prompt,
    new_example_chat_prompt: default_new_example_chat_prompt,
    continue_nudge_prompt: default_continue_nudge_prompt,
    bias_preset_selected: default_bias,
    bias_presets: default_bias_presets,
    wi_format: default_wi_format,
    group_nudge_prompt: default_group_nudge_prompt,
    scenario_format: default_scenario_format,
    personality_format: default_personality_format,
    openai_model: 'gpt-5.6-terra',
    opencode_model: '',
    opencode_endpoint: OPENCODE_ENDPOINT.ZEN,
    opencode_api_format: OPENCODE_API_FORMAT.OPENAI_COMPAT,
    claude_model: 'claude-sonnet-5',
    google_model: 'gemini-3.7-flash',
    vertexai_model: 'gemini-3.7-flash',
    ai21_model: 'jamba-large',
    mistralai_model: 'mistral-large-latest',
    cohere_model: 'command-r-plus',
    perplexity_model: 'sonar-pro',
    groq_model: 'llama-3.3-70b-versatile',
    chutes_model: 'deepseek-ai/DeepSeek-V3-0324',
    chutes_sort_models: 'alphabetically',
    siliconflow_model: 'deepseek-ai/DeepSeek-V3',
    siliconflow_endpoint: SILICONFLOW_ENDPOINT.GLOBAL,
    minimax_model: 'MiniMax-M3.1-Flash',
    minimax_endpoint: MINIMAX_ENDPOINT.GLOBAL,
    aws_bedrock_model: 'anthropic.claude-sonnet-4-20250514-v1:0',
    aws_bedrock_region: AWS_BEDROCK_REGION_DEFAULT,
    aws_bedrock_use_custom_template: false,
    aws_bedrock_custom_template: '',
    aws_bedrock_custom_response_path: '',
    aws_bedrock_custom_stream_path: '',
    electronhub_model: 'gpt-4o-mini',
    electronhub_sort_models: 'alphabetically',
    electronhub_group_models: false,
    nanogpt_model: 'gpt-4o-mini',
    nanogpt_provider: '',
    nanogpt_payg_override: false,
    deepseek_model: 'deepseek-flash',
    aimlapi_model: 'chatgpt-4o-latest',
    xai_model: 'grok-4.7',
    pollinations_model: 'openai',
    pollinations_endpoint: POLLINATIONS_ENDPOINT.AUTHENTICATED,
    cometapi_model: 'gpt-4o',
    moonshot_model: 'kimi-k3',
    moonshot_endpoint: MOONSHOT_ENDPOINT.GLOBAL,
    fireworks_model: 'accounts/fireworks/models/kimi-k2-instruct',
    zai_model: 'glm-4.6',
    zai_endpoint: ZAI_ENDPOINT.COMMON,
    workers_ai_model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    workers_ai_account_id: '',
    azure_base_url: '',
    azure_deployment_name: '',
    azure_api_version: '2024-02-15-preview',
    azure_openai_model: '',
    custom_model: '',
    custom_url: '',
    custom_models_by_source: {},
    custom_api_format: custom_api_formats.OPENAI_COMPAT,
    additional_parameters_by_source: {},
    additional_parameters_migration_version: additional_parameters_migration_version,
    custom_include_body: '',
    custom_exclude_body: '',
    custom_include_headers: '',
    custom_claude_prompt_caching: false,
    custom_openai_responses_websocket: false,
    openrouter_model: openrouter_website_model,
    openrouter_use_fallback: false,
    openrouter_group_models: false,
    openrouter_sort_models: 'alphabetically',
    openrouter_providers: [],
    openrouter_quantizations: [],
    openrouter_allow_fallbacks: true,
    openrouter_middleout: openrouter_middleout_types.ON,
    tool_reasoning_mode: tool_reasoning_modes.DISABLED,
    reverse_proxy: '',
    chat_completion_source: chat_completion_sources.OPENAI,
    max_context_unlocked: true,
    show_external_models: false,
    proxy_password: '',
    assistant_prefill: '',
    assistant_impersonation: '',
    use_sysprompt: false,
    claude_fast_mode: false,
    vertexai_auth_mode: 'express',
    vertexai_region: 'us-central1',
    vertexai_express_project_id: '',
    squash_system_messages: false,
    media_inlining: true,
    inline_image_quality: 'auto',
    bypass_status_check: false,
    continue_prefill: false,
    function_calling: false,
    tool_call_recurse_limit: 5,
    strip_old_tool_calls: false,
    names_behavior: character_names_behavior.DEFAULT,
    continue_postfix: continue_postfix_types.SPACE,
    custom_prompt_post_processing: custom_prompt_post_processing_types.NONE,
    show_thoughts: true,
    reasoning_effort: reasoning_effort_types.auto,
    verbosity: verbosity_levels.auto,
    enable_web_search: false,
    request_images: false,
    request_image_aspect_ratio: '',
    request_image_resolution: '',
    seed: -1,
    n: 1,
    bind_preset_to_connection: true,
    extensions: {},
};

const oai_settings = structuredClone(default_settings);

export let proxies = [
    {
        name: 'None',
        url: '',
        password: '',
    },
];
export let selected_proxy = proxies[0];

export let openai_setting_names;
export let openai_settings;

/** @type {import('./PromptManager.js').PromptManager} */
export let promptManager = null;

function createAdditionalParametersEntry() {
    return {
        include_body: '',
        exclude_body: '',
        include_headers: '',
    };
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeCustomModelId(value) {
    if (typeof value !== 'string') {
        throw new Error('Custom model ID must be a string');
    }

    const modelId = value.trim();
    if (!modelId) {
        throw new Error('Custom model ID cannot be empty');
    }

    return modelId;
}

function normalizeCustomModelsForSource(source, models) {
    const control = getChatCompletionModelControl(source);
    if (!control?.supportsCustomModels) {
        throw new Error(`Custom models are not supported for source: ${source}`);
    }

    if (!Array.isArray(models)) {
        throw new Error(`Custom models must be an array for source: ${source}`);
    }

    const seen = new Set();
    const normalized = [];
    for (const model of models) {
        const modelId = normalizeCustomModelId(model);
        if (seen.has(modelId)) {
            continue;
        }
        seen.add(modelId);
        normalized.push(modelId);
    }

    return normalized;
}

function getCustomModelsStore(settings = oai_settings) {
    if (settings.custom_models_by_source === undefined) {
        settings.custom_models_by_source = {};
    }

    if (!isPlainObject(settings.custom_models_by_source)) {
        throw new Error('custom_models_by_source must be an object');
    }

    return settings.custom_models_by_source;
}

function normalizeKnownCustomModelsStore(settings = oai_settings) {
    const store = getCustomModelsStore(settings);

    for (const source of Object.keys(store)) {
        const control = getChatCompletionModelControl(source);
        if (!control?.supportsCustomModels) {
            continue;
        }

        store[control.source] = normalizeCustomModelsForSource(control.source, store[control.source]);
    }

    return store;
}

function getCustomModelsForSource(source, settings = oai_settings) {
    const control = getChatCompletionModelControl(source);
    if (!control?.supportsCustomModels) {
        return [];
    }

    const store = getCustomModelsStore(settings);
    if (store[control.source] === undefined) {
        return [];
    }

    store[control.source] = normalizeCustomModelsForSource(control.source, store[control.source]);
    return store[control.source];
}

function setCustomModelsForSource(source, models, settings = oai_settings) {
    const control = getChatCompletionModelControl(source);
    if (!control?.supportsCustomModels) {
        throw new Error(`Custom models are not supported for source: ${source}`);
    }

    const store = getCustomModelsStore(settings);
    const normalized = normalizeCustomModelsForSource(control.source, models);

    if (normalized.length === 0) {
        delete store[control.source];
    } else {
        store[control.source] = normalized;
    }

    return normalized;
}

function normalizeAdditionalParametersEntry(value) {
    if (value === undefined) {
        return createAdditionalParametersEntry();
    }

    if (!isPlainObject(value)) {
        throw new Error('additional_parameters_by_source entries must be objects');
    }

    for (const key of ['include_body', 'exclude_body', 'include_headers']) {
        if (value[key] === undefined) {
            value[key] = '';
            continue;
        }

        if (typeof value[key] !== 'string') {
            throw new Error(`Additional parameter field must be a string: ${key}`);
        }
    }

    return value;
}

function getAdditionalParametersStore(settings = oai_settings) {
    if (settings.additional_parameters_by_source === undefined) {
        settings.additional_parameters_by_source = {};
    }

    if (!isPlainObject(settings.additional_parameters_by_source)) {
        throw new Error('additional_parameters_by_source must be an object');
    }

    return settings.additional_parameters_by_source;
}

export function getAdditionalParametersSourceKey(settings = oai_settings) {
    if (settings.chat_completion_source !== chat_completion_sources.CUSTOM) {
        return settings.chat_completion_source || chat_completion_sources.OPENAI;
    }

    switch (settings.custom_api_format) {
        case custom_api_formats.OPENAI_RESPONSES:
            return custom_source_variants.OPENAI_RESPONSES;
        case custom_api_formats.CLAUDE_MESSAGES:
            return custom_source_variants.CLAUDE_MESSAGES;
        case custom_api_formats.GEMINI_INTERACTIONS:
            return custom_source_variants.GEMINI_INTERACTIONS;
        case custom_api_formats.GEMINI_GENERATE_CONTENT:
            return custom_source_variants.GEMINI_GENERATE_CONTENT;
        case custom_api_formats.OPENAI_COMPAT:
        default:
            return chat_completion_sources.CUSTOM;
    }
}

export function getAdditionalParametersForSource(
    settings = oai_settings,
    sourceKey = getAdditionalParametersSourceKey(settings),
    { create = true } = {},
) {
    const store = getAdditionalParametersStore(settings);
    const key = String(sourceKey || chat_completion_sources.OPENAI);
    const value = store[key];

    if (value === undefined && !create) {
        return createAdditionalParametersEntry();
    }

    const entry = normalizeAdditionalParametersEntry(value);
    if (create || value !== undefined) {
        store[key] = entry;
    }

    return entry;
}

/**
 * Stores what the user edited in the Additional Parameters of the current source.
 * @param {{ include_body?: string, exclude_body?: string, include_headers?: string }} fields
 * @returns {Promise<void>}
 */
export async function editAdditionalParameters(fields) {
    Object.assign(getAdditionalParametersForSource(oai_settings), fields);
    await eventSource.emit(event_types.ADDITIONAL_PARAMETERS_EDITED);
    saveSettingsDebounced();
}

function getLegacyAdditionalParameters(settings) {
    return {
        include_body: typeof settings.custom_include_body === 'string' ? settings.custom_include_body : '',
        exclude_body: typeof settings.custom_exclude_body === 'string' ? settings.custom_exclude_body : '',
        include_headers: typeof settings.custom_include_headers === 'string' ? settings.custom_include_headers : '',
    };
}

export function applyAdditionalParametersToRequest(request, settings = oai_settings, {
    includeBody = true,
    sourceKey = getAdditionalParametersSourceKey(settings),
    macroContext = null,
} = {}) {
    const parameters = getAdditionalParametersForSource(
        settings,
        sourceKey,
        { create: false },
    );
    const runtime = { macroContext, model: request.model ?? getChatCompletionModel(settings) };

    if (includeBody) {
        request.custom_include_body = substitutePromptParams(parameters.include_body, {}, runtime);
        request.custom_exclude_body = substitutePromptParams(parameters.exclude_body, {}, runtime);
    }

    request.custom_include_headers = substitutePromptParams(parameters.include_headers, {}, runtime);
}

function hasSensitiveFieldValue(value) {
    if (typeof value === 'string') {
        return value.trim().length > 0;
    }
    if (Array.isArray(value)) {
        return value.some(hasSensitiveFieldValue);
    }
    if (isPlainObject(value)) {
        return Object.values(value).some(hasSensitiveFieldValue);
    }
    return Boolean(value);
}

function formatSensitiveFieldValue(value) {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

async function validateReverseProxy() {
    if (!oai_settings.reverse_proxy) {
        return;
    }

    try {
        new URL(oai_settings.reverse_proxy);
    }
    catch (err) {
        toastr.error(t`Entered reverse proxy address is not a valid URL`);
        setOnlineStatus('no_connection');
        resultCheckStatus();
        throw err;
    }
    const rememberKey = `Proxy_SkipConfirm_${getStringHash(oai_settings.reverse_proxy)}`;
    const skipConfirm = accountStorage.getItem(rememberKey) === 'true';

    const confirmation = skipConfirm || await Popup.show.confirm(t`Connecting To Proxy`, await renderTemplateAsync('proxyConnectionWarning', { proxyURL: DOMPurify.sanitize(oai_settings.reverse_proxy) }));

    if (!confirmation) {
        toastr.error(t`Update or remove your reverse proxy settings.`);
        setOnlineStatus('no_connection');
        resultCheckStatus();
        throw new Error('Proxy connection denied.');
    }

    accountStorage.setItem(rememberKey, String(true));
}

export const CHAT_MESSAGE_ID = Symbol('chatMessageId');

/**
 * @typedef {object} PromptPiece
 * @property {'prompt'|'extensionPrompt'|'chat'} type
 * @property {string} [identifier]
 * @property {number} [messageId]
 * @property {number} [depth]
 * @property {string} [text]
 * @property {number} [tokens]
 * @property {{ identifier: string, text: string }[]} [attached]
 */

/**
 * @param {{ identifier?: string, extension_key?: string }} prompt
 * @returns {PromptPiece}
 */
function promptPiece(prompt) {
    return prompt.extension_key
        ? { type: 'extensionPrompt', identifier: prompt.extension_key }
        : { type: 'prompt', identifier: prompt.identifier };
}

/**
 * Formats chat messages into chat completion messages.
 * @param {ChatMessage[]} chat - Array containing all messages.
 * @param {boolean} stripOldToolCalls - Whether to omit completed tool turns before the latest user message.
 * @returns {object[]} - Array containing all messages formatted for chat completion.
 */
function setOpenAIMessages(chat, stripOldToolCalls = false) {
    let j = 0;
    // clean openai msgs
    const messages = [];
    const projectedChat = projectToolTurns(chat, stripOldToolCalls);
    // Get current API and model for thought signature validation
    const currentApi = oai_settings.chat_completion_source;
    const currentModel = getChatCompletionModel();
    const requestContext = getChatCompletionRequestContext(oai_settings, currentModel);
    const includeReasoningContent = oai_settings.show_thoughts
        && replaysToolReasoningContent(oai_settings, currentModel);

    for (let i = projectedChat.length - 1; i >= 0; i--) {
        const entry = projectedChat[j];
        const contentMessage = entry.type === 'tool-turn' ? entry.assistantMessage : entry.message;
        const metadataMessage = entry.type === 'tool-turn' ? entry.metadataMessage : entry.message;
        const sourceMessage = contentMessage ?? metadataMessage;
        let role = contentMessage?.is_user ? 'user' : 'assistant';
        let content = contentMessage?.mes;

        // If this symbol flag is set, completely ignore the message.
        // This can be used to hide messages without affecting the number of messages in the chat.
        if (sourceMessage.extra?.[IGNORE_SYMBOL]) {
            j++;
            continue;
        }

        // 100% legal way to send a message as system
        if (contentMessage?.extra?.type === system_message_types.NARRATOR) {
            role = 'system';
        }

        // for groups or sendas command - prepend a character's name
        if (contentMessage) {
            switch (oai_settings.names_behavior) {
                case character_names_behavior.NONE:
                    break;
                case character_names_behavior.DEFAULT:
                    if ((selected_group && contentMessage.name !== name1) || (contentMessage.force_avatar && contentMessage.name !== name1 && contentMessage.extra?.type !== system_message_types.NARRATOR)) {
                        content = `${contentMessage.name}: ${content}`;
                    }
                    break;
                case character_names_behavior.CONTENT:
                    if (contentMessage.extra?.type !== system_message_types.NARRATOR) {
                        content = `${contentMessage.name}: ${content}`;
                    }
                    break;
                case character_names_behavior.COMPLETION:
                    break;
                default:
                    break;
            }

            // remove caret return (waste of tokens)
            content = content.replace(/\r/gm, '');
        }

        const name = contentMessage?.name;
        const media = contentMessage?.extra?.media;
        const mediaDisplay = contentMessage ? getMediaDisplay(contentMessage) : undefined;
        const mediaIndex = contentMessage ? getMediaIndex(contentMessage) : undefined;
        const invocations = entry.type === 'tool-turn' ? entry.invocations.slice() : undefined;

        // Only send provider thought artifacts if they were generated by the same API and model
        const originApi = metadataMessage?.extra?.api;
        const originModel = metadataMessage?.extra?.model;
        const isSameModel = originApi === currentApi && originModel === currentModel;
        const isOtherGroupMember = selected_group && sourceMessage.name !== name2 && !Array.isArray(invocations);
        const canReplayProviderTurnMetadata = !isOtherGroupMember
            && canReplayProviderMetadata(metadataMessage, contentMessage?.mes ?? '', requestContext);
        const signature = canReplayProviderTurnMetadata ? contentMessage?.extra?.reasoning_signature : null;
        const reasoning = isSameModel && !isOtherGroupMember ? String(contentMessage?.extra?.reasoning ?? '') : '';
        const native = canReplayProviderTurnMetadata ? metadataMessage?.extra?.native : null;
        const reasoningContent = includeReasoningContent && isSameModel && !isOtherGroupMember
            ? metadataMessage?.extra?.tool_reasoning_content : null;
        // Remove provider metadata from invocations if the API/model/speaker don't match.
        if (Array.isArray(invocations) && invocations.length > 0) {
            invocations.forEach((invocation, index) => {
                if (!canReplayProviderTurnMetadata
                    && (invocation.signature || invocation.reasoning || Object.hasOwn(invocation, 'extra_content'))) {
                    const cloneInvocation = structuredClone(invocation);
                    delete cloneInvocation.signature;
                    delete cloneInvocation.reasoning;
                    delete cloneInvocation.extra_content;
                    invocations[index] = cloneInvocation;
                }
            });
        }

        const sourceCount = entry.type === 'tool-turn' ? entry.sourceIndices.length : 1;
        messages[i] = { 'role': role, 'content': content, name: name, 'media': media, 'mediaDisplay': mediaDisplay, 'mediaIndex': mediaIndex, 'invocations': invocations, 'signature': signature, 'reasoning': reasoning, 'native': native, 'reasoningContent': reasoningContent, sourceCount, messageId: sourceMessage[CHAT_MESSAGE_ID] };
        j++;
    }

    return messages;
}

/**
 * Formats chat examples into chat completion messages.
 * @param {string[]} mesExamplesArray - Array containing all examples.
 * @returns {object[]} - Array containing all examples formatted for chat completion.
 */
function setOpenAIMessageExamples(mesExamplesArray) {
    // get a nice array of all blocks of all example messages = array of arrays (important!)
    const examples = [];
    for (let item of mesExamplesArray) {
        // remove <START> {Example Dialogue:} and replace \r\n with just \n
        let replaced = item.replace(/<START>/i, '{Example Dialogue:}').replace(/\r/gm, '');
        let parsed = parseExampleIntoIndividual(replaced, true);
        // add to the example message blocks array
        examples.push(parsed);
    }
    return examples;
}

/**
 * One-time setup for prompt manager module.
 *
 * @param openAiSettings
 * @returns {PromptManager|null}
 */
function setupChatCompletionPromptManager(openAiSettings) {
    // Do not set up prompt manager more than once
    if (promptManager) {
        promptManager.render(false);
        return promptManager;
    }

    promptManager = new PromptManager();

    const configuration = getChatCompletionPromptManagerConfiguration();

    promptManager.saveServiceSettings = () => {
        saveSettingsDebounced();
        return new Promise((resolve) => eventSource.once(event_types.SETTINGS_UPDATED, resolve));
    };

    promptManager.tryGenerate = () => {
        if (characters[this_chid]) {
            return Generate('normal', {}, true);
        } else {
            return Promise.resolve();
        }
    };

    promptManager.tokenHandler = tokenHandler;

    promptManager.init(configuration, openAiSettings);
    promptManager.render(false);

    return promptManager;
}

function getChatCompletionPromptManagerConfiguration() {
    return {
        prefix: 'completion_',
        containerIdentifier: 'completion_prompt_manager',
        listIdentifier: 'completion_prompt_manager_list',
        toggleDisabled: [],
        sortableDelay: getSortableDelay(),
        defaultPrompts: {
            main: default_main_prompt,
            nsfw: default_nsfw_prompt,
            jailbreak: default_jailbreak_prompt,
            enhanceDefinitions: default_enhance_definitions_prompt,
        },
        promptOrder: {
            strategy: 'global',
            dummyId: 100001,
        },
    };
}

function createPromptAssemblyRuntime({
    promptManager: assemblyPromptManager,
    settings = null,
    tokenHandler: assemblyTokenHandler = null,
    macroContext = null,
    extensionPrompts = null,
    model = null,
    emitPromptReady = true,
    updatePromptManager = true,
    renderPromptManager = true,
    showToasts = true,
    contextKind = 'chat',
} = {}) {
    if (!assemblyPromptManager) {
        throw new Error('prompt_assembly.prompt_manager_required: Prompt assembly requires a PromptManager instance');
    }

    const serviceSettings = settings ?? assemblyPromptManager.serviceSettings;
    if (!serviceSettings || typeof serviceSettings !== 'object' || Array.isArray(serviceSettings)) {
        throw new Error('prompt_assembly.settings_required: Prompt assembly requires chat-completion settings');
    }

    const serviceTokenHandler = assemblyTokenHandler ?? assemblyPromptManager.tokenHandler;
    if (!serviceTokenHandler) {
        throw new Error('prompt_assembly.token_handler_required: Prompt assembly requires a token handler');
    }

    return {
        promptManager: assemblyPromptManager,
        settings: getEffectiveGenerationSettings(serviceSettings),
        tokenHandler: serviceTokenHandler,
        macroContext,
        extensionPrompts: normalizePromptAssemblyExtensionPrompts(extensionPrompts),
        model: normalizePromptAssemblyString(model),
        emitPromptReady: Boolean(emitPromptReady),
        updatePromptManager: Boolean(updatePromptManager),
        renderPromptManager: Boolean(renderPromptManager),
        showToasts: Boolean(showToasts),
        contextKind,
    };
}

function getPromptAssemblyRuntime(runtime = null) {
    if (runtime) {
        return createPromptAssemblyRuntime(runtime);
    }

    return createPromptAssemblyRuntime({
        promptManager,
        settings: oai_settings,
        tokenHandler,
    });
}

function createHeadlessChatCompletionPromptManager(settings, {
    macroContext,
    contextKind,
} = {}) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('prompt_assembly.settings_required: Headless prompt assembly requires chat-completion settings');
    }

    const serviceSettings = structuredClone(settings);
    const assemblyPromptManager = new PromptManager();
    const configuration = getChatCompletionPromptManagerConfiguration();

    assemblyPromptManager.configuration = Object.assign(assemblyPromptManager.configuration, configuration);
    assemblyPromptManager.serviceSettings = serviceSettings;
    assemblyPromptManager.activeCharacter = { id: configuration.promptOrder.dummyId };
    assemblyPromptManager.saveServiceSettings = () => Promise.resolve();
    assemblyPromptManager.tryGenerate = () => Promise.resolve();
    // The Agent runtime counts a session's context itself; here its messages count nothing.
    assemblyPromptManager.tokenHandler = new TokenHandler(contextKind === 'session'
        ? async messages => messages.map(() => 0)
        : messages => countOpenAIMessageTokensBatchAsync(messages, serviceSettings));
    assemblyPromptManager.substituteParams = (content, options = {}) => substitutePromptParams(content ?? '', options, {
        macroContext,
    });
    assemblyPromptManager.sanitizeServiceSettings();

    return assemblyPromptManager;
}

function normalizePromptAssemblyExtensionPrompts(value) {
    if (value == null) {
        return null;
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('prompt_assembly.extension_prompts_invalid: extensionPrompts must be an object');
    }
    return value;
}

function normalizePromptAssemblyString(value) {
    const text = String(value ?? '').trim();
    return text || null;
}

function substitutePromptParams(content, options = {}, runtime = null) {
    if (runtime?.macroContext) {
        return macros.evaluateWithContext(content, runtime.macroContext, options);
    }
    return substituteParams(content, runtime?.model ? {
        ...options,
        dynamicMacros: { model: runtime.model, ...options.dynamicMacros },
    } : options);
}

function stringOrEmpty(value) {
    return value == null ? '' : String(value);
}

/**
 * Parses the example messages into individual messages.
 * @param {string} messageExampleString - The string containing the example messages
 * @param {boolean} appendNamesForGroup - Whether to append the character name for group chats
 * @param {{ name1: string, name2: string, isGroup: boolean, groupNames: string[] }} [context] Explicit names for independent macro evaluation
 * @returns {Message[]} Array of message objects
 */
export function parseExampleIntoIndividual(messageExampleString, appendNamesForGroup = true, context = {
    name1,
    name2,
    isGroup: Boolean(selected_group),
    groupNames: getGroupNames(),
}) {
    const { name1: userName, name2: charName, isGroup, groupNames } = context;
    const groupBotNames = groupNames.map(name => `${name}:`);

    let result = []; // array of msgs
    let tmp = messageExampleString.split('\n');
    let cur_msg_lines = [];
    let in_user = false;
    let in_bot = false;
    let botName = charName;

    // DRY my cock and balls :)
    function add_msg(name, role, system_name) {
        // join different newlines (we split them by \n and join by \n)
        // remove char name
        // strip to remove extra spaces
        let parsed_msg = cur_msg_lines.join('\n').replace(name + ':', '').trim();

        if (appendNamesForGroup && isGroup && ['example_user', 'example_assistant'].includes(system_name)) {
            parsed_msg = `${name}: ${parsed_msg}`;
        }

        result.push({ 'role': role, 'content': parsed_msg, 'name': system_name });
        cur_msg_lines = [];
    }
    // skip first line as it'll always be "This is how {bot name} should talk"
    for (let i = 1; i < tmp.length; i++) {
        let cur_str = tmp[i];
        // if it's the user message, switch into user mode and out of bot mode
        // yes, repeated code, but I don't care
        if (cur_str.startsWith(userName + ':')) {
            in_user = true;
            // we were in the bot mode previously, add the message
            if (in_bot) {
                add_msg(botName, 'system', 'example_assistant');
            }
            in_bot = false;
        } else if (cur_str.startsWith(charName + ':') || groupBotNames.some(n => cur_str.startsWith(n))) {
            if (!cur_str.startsWith(charName + ':') && groupBotNames.length) {
                botName = cur_str.split(':')[0];
            }

            in_bot = true;
            // we were in the user mode previously, add the message
            if (in_user) {
                add_msg(userName, 'system', 'example_user');
            }
            in_user = false;
        }
        // push the current line into the current message array only after checking for presence of user/bot
        cur_msg_lines.push(cur_str);
    }
    // Special case for last message in a block because we don't have a new message to trigger the switch
    if (in_user) {
        add_msg(userName, 'system', 'example_user');
    } else if (in_bot) {
        add_msg(botName, 'system', 'example_assistant');
    }
    return result;
}

export function formatWorldInfo(value, { wiFormat = null, settings = oai_settings } = {}) {
    if (!value) {
        return '';
    }

    const format = wiFormat ?? settings.wi_format;

    if (!format.trim()) {
        return value;
    }

    return stringFormat(format, value);
}

/**
 * This function populates the injections in the conversation.
 *
 * @param {Prompt[]} prompts - Array containing injection prompts.
 * @param {Object[]} messages - Array containing all messages.
 * @returns {Promise<Object[]>} - Array containing all messages with injections.
 */
async function populationInjectionPrompts(prompts, messages, extensionPrompts = null, runtime = null) {
    const assemblyRuntime = getPromptAssemblyRuntime(runtime);
    let totalInsertedMessages = 0;

    const roleTypes = {
        'system': extension_prompt_roles.SYSTEM,
        'user': extension_prompt_roles.USER,
        'assistant': extension_prompt_roles.ASSISTANT,
    };

    const producesMessage = prompt => Boolean(prompt.content || prompt.fields);
    const injectedDepths = prompts.filter(producesMessage).map(prompt => prompt.injection_depth);
    let injectionGroup = 0;
    for (const i of getInChatInjectionDepths(normalizePromptAssemblyExtensionPrompts(extensionPrompts), injectedDepths)) {
        // Get prompts for current depth
        const depthPrompts = prompts.filter(prompt => prompt.injection_depth === i && producesMessage(prompt));

        const roleMessages = [];
        const separator = '\n';
        const wrap = false;

        // Group prompts by priority
        const extensionPromptsOrder = '100';
        const orderGroups = {
            [extensionPromptsOrder]: [],
        };
        for (const prompt of depthPrompts) {
            const order = prompt.injection_order ?? 100;
            if (!orderGroups[order]) {
                orderGroups[order] = [];
            }
            orderGroups[order].push(prompt);
        }

        // Process each order group in order (b - a = low to high ; a - b = high to low)
        const orders = Object.keys(orderGroups).sort((a, b) => +b - +a);
        for (const order of orders) {
            const orderPrompts = orderGroups[order];

            // Order of priority for roles (most important go lower)
            const roles = ['system', 'user', 'assistant'];
            for (const role of roles) {
                const promptPieces = orderPrompts
                    .filter(prompt => prompt.role === role && !prompt.fields)
                    .map(prompt => ({ ...promptPiece(prompt), depth: i, text: prompt.content }));
                const rolePrompts = promptPieces.map(piece => piece.text).join(separator);

                // Get extension prompt
                const extensionPrompt = order === extensionPromptsOrder
                    ? await getPromptAssemblyExtensionPrompt(extensionPrompts, extension_prompt_types.IN_CHAT, i, separator, roleTypes[role], wrap, assemblyRuntime)
                    : { text: '', pieces: [] };
                const jointPrompt = [rolePrompts, extensionPrompt.text].filter(x => x).map(x => x.trim()).join(separator);

                if (jointPrompt && jointPrompt.length) {
                    const pieces = [...promptPieces, ...(extensionPrompt.text.trim() ? extensionPrompt.pieces : [])].filter(piece => piece.text.trim());
                    roleMessages.push({ 'role': role, 'content': jointPrompt, injected: true, pieces });
                }
            }

            // Reverse for chronological list order; the group has an atomic budget.
            const entries = orderPrompts.filter(prompt => prompt.fields);
            if (entries.length) {
                for (const { identifier, role, content, fields } of entries.reverse()) {
                    roleMessages.push({ identifier, role, content, fields, injected: true, injectionGroup, pieces: [{ type: 'prompt', identifier, depth: i }] });
                }
                injectionGroup += 1;
            }
        }

        if (roleMessages.length) {
            const injectIdx = i + totalInsertedMessages;
            messages.splice(injectIdx, 0, ...roleMessages);
            totalInsertedMessages += roleMessages.length;
        }
    }

    messages = messages.reverse();
    return messages;
}

/** @returns {Promise<{ text: string, pieces: PromptPiece[] }>} */
async function getPromptAssemblyExtensionPrompt(extensionPrompts, position, depth, separator, role, wrap, runtime = null) {
    const source = normalizePromptAssemblyExtensionPrompts(extensionPrompts);
    if (!source) {
        return { text: '', pieces: [] };
    }

    const promptPromises = Object.keys(source)
        .sort()
        .map(key => ({ key, prompt: source[key] }))
        .filter(({ prompt }) => prompt.position == position && prompt.value)
        .filter(({ prompt }) => depth === undefined || prompt.depth === undefined || prompt.depth === depth)
        .filter(({ prompt }) => role === undefined || prompt.role === undefined || prompt.role === role)
        .map(async entry => {
            if (typeof entry.prompt.filter === 'function' && !await entry.prompt.filter()) {
                return null;
            }
            return entry;
        });
    const pieces = (await Promise.all(promptPromises)).filter(Boolean)
        .map(({ key, prompt }) => ({ type: 'extensionPrompt', identifier: key, depth, text: String(prompt.value).trim() }));

    let values = pieces.map(piece => piece.text).join(separator);
    if (wrap && values.length && !values.startsWith(separator)) {
        values = separator + values;
    }
    if (wrap && values.length && !values.endsWith(separator)) {
        values = values + separator;
    }
    if (values.length) {
        values = substitutePromptParams(values, {}, runtime);
    }
    return { text: values, pieces };
}

/**
 * Populates the chat history of the conversation.
 * @param {object[]} messages - Array containing all messages.
 * @param {import('./PromptManager').PromptCollection} prompts - Map object containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param type
 * @param cyclePrompt
 * @returns {Promise<number>} Number of raw chat records included in the prompt.
 */
async function populateChatHistory(messages, prompts, chatCompletion, type = null, cyclePrompt = null, runtime = null) {
    const assemblyRuntime = getPromptAssemblyRuntime(runtime);
    const activePromptManager = assemblyRuntime.promptManager;
    const settings = assemblyRuntime.settings;
    const assemblyTokenHandler = assemblyRuntime.tokenHandler;
    const isGroup = assemblyRuntime.contextKind === 'chat' && (assemblyRuntime.macroContext
        ? assemblyRuntime.macroContext.settings.isGroup
        : Boolean(selected_group));

    if (!prompts.has('chatHistory')) {
        if (assemblyRuntime.contextKind === 'session') {
            throw new Error('agent.session_history_prompt_missing: the Session preset must include chatHistory');
        }
        return 0;
    }

    let sourceCount = 0;

    chatCompletion.add(new MessageCollection('chatHistory'), prompts.index('chatHistory'));

    const newChat = isGroup ? settings.new_group_chat_prompt : settings.new_chat_prompt;
    const newChatMessage = new Message('system', substitutePromptParams(newChat, {}, assemblyRuntime), 'newMainChat');

    let groupNudgeMessage = null;
    const noGroupNudgeTypes = ['impersonate'];
    const groupNudgePrompt = getRelativePromptById(prompts, 'groupNudge');
    if (isGroup && groupNudgePrompt && !noGroupNudgeTypes.includes(type)) {
        groupNudgeMessage = Message.fromPrompt(groupNudgePrompt);
    }

    let continueMessageCollection = null;
    if (type === 'continue' && cyclePrompt && !settings.continue_prefill) {
        const promptObject = {
            identifier: 'continueNudge',
            role: 'system',
            content: substitutePromptParams(settings.continue_nudge_prompt, {
                dynamicMacros: { lastChatMessage: String(cyclePrompt).trim() },
            }, assemblyRuntime),
            system_prompt: true,
        };
        continueMessageCollection = new MessageCollection('continueNudge');
        const continueMessageIndex = messages.findLastIndex(x => !x.injected);
        if (continueMessageIndex >= 0) {
            const continueMessage = messages.splice(continueMessageIndex, 1)[0];
            const prompt = new Prompt(continueMessage);
            continueMessageCollection.add(Message.fromPrompt(activePromptManager.preparePrompt(prompt)));
        }
        const continueNudgePrompt = new Prompt(promptObject);
        const preparedNudgePrompt = activePromptManager.preparePrompt(continueNudgePrompt);
        continueMessageCollection.add(Message.fromPrompt(preparedNudgePrompt));
    }

    const lastChatPrompt = messages[messages.length - 1];
    const emptyUserMessage = new Message('user', settings.send_if_empty, 'emptyUserMessageReplacement');
    await Message.countAllAsync([
        newChatMessage,
        groupNudgeMessage,
        ...(continueMessageCollection?.collection ?? []),
        emptyUserMessage,
    ].filter(Boolean), assemblyTokenHandler);

    // Reserve budget for the new chat message, the group nudge and the continue nudge
    chatCompletion.reserveBudget(newChatMessage);
    if (groupNudgeMessage) {
        chatCompletion.reserveBudget(groupNudgeMessage);
    }
    if (continueMessageCollection) {
        chatCompletion.reserveBudget(continueMessageCollection);
    }

    if (lastChatPrompt && lastChatPrompt.role === 'assistant' && settings.send_if_empty && chatCompletion.canAfford(emptyUserMessage)) {
        chatCompletion.insert(emptyUserMessage, 'chatHistory');
    }

    const imageInlining = isImageInliningSupported(settings);
    const videoInlining = isVideoInliningSupported(settings);
    const audioInlining = isAudioInliningSupported(settings);
    const includeSignature = isReasoningSignatureSupported(settings);
    // A connection replays tool reasoning through reasoning_content or interleaved reasoning, never both.
    const isToolReasoningProvider = interleaved_reasoning_providers.includes(settings.chat_completion_source)
        && !replaysToolReasoningContent(settings);
    const toolReasoningMode = isToolReasoningProvider
        ? getEffectiveToolReasoningMode(settings)
        : tool_reasoning_modes.DISABLED;
    const includeToolReasoning = toolReasoningMode !== tool_reasoning_modes.DISABLED;
    const lastUserIdx = messages.findLastIndex(x => x.role === 'user');
    const namesInCompletion = activePromptManager.serviceSettings.names_behavior === character_names_behavior.COMPLETION;

    /**
     * @param {object} record
     * @returns {PromptPiece}
     */
    const chatPiece = record => ({
        type: 'chat',
        ...(record.messageId !== undefined && { messageId: record.messageId }),
        ...(record.attached && { attached: record.attached }),
    });

    /**
     * @param {object} record
     * @param {number} index
     * @returns {Message}
     */
    const buildHistoryMessage = (record, index) => {
        const prompt = new Prompt(record);
        prompt.identifier = `chatHistory-${messages.length - index}`;
        const chatMessage = Message.fromPrompt(activePromptManager.preparePrompt(prompt));
        if (namesInCompletion && prompt.name) {
            chatMessage.name = activePromptManager.isValidName(prompt.name) ? prompt.name : activePromptManager.sanitizeName(prompt.name);
        }
        chatMessage.pieces = record.pieces ?? [chatPiece(record)];
        return chatMessage;
    };

    // Insert chat messages as long as there is budget available. They are counted a chunk at a time, each chunk twice
    // the last: a long history takes a few requests, and at most the last chunk is counted past the budget.
    const chatPool = [...messages].reverse();
    let chunkSize = 12;
    for (let index = 0; index < chatPool.length;) {
        const chatPrompt = chatPool[index];

        if (Array.isArray(chatPrompt.agentMessages)) {
            const group = chatPrompt.agentMessages.map((message, partIndex) =>
                Message.fromAgentMessage(message, `agentHistory-${index}-${partIndex}`));
            for (const message of group.reverse()) chatCompletion.insertAtStart(message, 'chatHistory');
            sourceCount += chatPrompt.sourceCount;
            index += 1;
            continue;
        }

        if (chatPrompt.injectionGroup !== undefined) {
            // Do not re-expand macros in already serialized arguments.
            const entries = [];
            for (; chatPool[index]?.injectionGroup === chatPrompt.injectionGroup; index += 1) {
                entries.push(chatPool[index]);
            }
            const group = entries.map(entry => {
                const message = Message.fromPrompt(entry);
                message.pieces = entry.pieces;
                return message;
            });
            await Message.countAllAsync(group, assemblyTokenHandler);
            if (!chatCompletion.canAffordAll(group)) {
                break;
            }
            for (const message of group) chatCompletion.insertAtStart(message, 'chatHistory');
            continue;
        }

        if (Array.isArray(chatPrompt.invocations)) {
            const chatMessage = buildHistoryMessage(chatPrompt, index);

            /**
             * Inline a media attachment into the chat message.
             * @param {MediaAttachment} media - The media attachment to inline.
             */
            async function inlineMediaAttachment(media) {
                if (!media || !media.url) {
                    return;
                }
                if (!media.type) {
                    media.type = MEDIA_TYPE.IMAGE;
                }
                if (imageInlining && media.type === MEDIA_TYPE.IMAGE) {
                    await chatMessage.addImage(media.url, settings);
                }
                if (videoInlining && media.type === MEDIA_TYPE.VIDEO) {
                    await chatMessage.addVideo(media.url, settings);
                }
                if (audioInlining && media.type === MEDIA_TYPE.AUDIO) {
                    await chatMessage.addAudio(media.url);
                }
            }

            const promptIdx = messages.indexOf(chatPrompt);
            const reasoningIsEligible = toolReasoningMode !== tool_reasoning_modes.DISABLED
                && promptIdx > lastUserIdx;
            let previousAssistantReasoning = '';
            if (reasoningIsEligible) {
                if (toolReasoningMode === tool_reasoning_modes.ACTIVE_CHAIN) {
                    for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                        const candidate = messages[idx];
                        if (candidate?.role === 'tool') {
                            continue;
                        }
                        if (candidate?.role === 'assistant' && Array.isArray(candidate.invocations)) {
                            continue;
                        }
                        const hasAssistantText = candidate?.role === 'assistant'
                            && !Array.isArray(candidate.invocations)
                            && typeof candidate.content === 'string'
                            && candidate.content.trim().length > 0;
                        if (hasAssistantText) {
                            previousAssistantReasoning = String(candidate.reasoning ?? '');
                        }
                        break;
                    }
                } else if (toolReasoningMode === tool_reasoning_modes.SINCE_LAST_USER) {
                    for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                        const candidate = messages[idx];
                        const hasAssistantText = candidate?.role === 'assistant'
                            && !Array.isArray(candidate.invocations)
                            && typeof candidate.content === 'string'
                            && candidate.content.trim().length > 0;
                        if (!hasAssistantText) {
                            continue;
                        }
                        const candidateReasoning = String(candidate.reasoning ?? '');
                        if (candidateReasoning) {
                            previousAssistantReasoning = candidateReasoning;
                            break;
                        }
                    }
                }
            }
            /** @type {import('./tool-calling.js').ToolInvocation[]} */
            const invocations = chatPrompt.invocations.map(invocation => {
                const clone = structuredClone(invocation);
                if (!reasoningIsEligible) {
                    delete clone.reasoning;
                } else if (!clone.reasoning) {
                    clone.reasoning = String(chatPrompt.reasoning || previousAssistantReasoning || '');
                }
                return clone;
            });
            const toolResultMessages = invocations.slice().reverse().map((invocation) => {
                const resultMessage = new Message('tool', invocation.result, invocation.id);
                resultMessage.pieces = [{ type: 'chat' }];
                return resultMessage;
            });
            chatMessage.reasoningContent = chatPrompt.reasoningContent ?? null;
            await Promise.all([
                chatMessage.setToolCalls(invocations, includeSignature, includeToolReasoning, assemblyTokenHandler),
                Message.countAllAsync(toolResultMessages, assemblyTokenHandler),
            ]);
            if (includeSignature && chatPrompt.signature) {
                chatMessage.signature = chatPrompt.signature;
            }
            if (replaysNativeContent(settings, chatPrompt.native)) {
                chatMessage.native = chatPrompt.native;
            }
            if (Array.isArray(chatPrompt.media) && chatPrompt.media.length) {
                if (chatPrompt.mediaDisplay === MEDIA_DISPLAY.LIST) {
                    for (const media of chatPrompt.media) {
                        await inlineMediaAttachment(media);
                    }
                }
                if (chatPrompt.mediaDisplay === MEDIA_DISPLAY.GALLERY) {
                    const media = chatPrompt.media[chatPrompt.mediaIndex];
                    await inlineMediaAttachment(media);
                }
            }
            if (chatCompletion.canAffordAll([chatMessage, ...toolResultMessages])) {
                for (const resultMessage of toolResultMessages) {
                    chatCompletion.insertAtStart(resultMessage, 'chatHistory');
                }
                chatCompletion.insertAtStart(chatMessage, 'chatHistory');
                sourceCount += chatPrompt.sourceCount ?? 0;
            } else {
                break;
            }

            index += 1;
            continue;
        }

        const batch = [];
        for (; index < chatPool.length && batch.length < chunkSize; index += 1) {
            const candidate = chatPool[index];
            if (Array.isArray(candidate.invocations) || Array.isArray(candidate.agentMessages) || candidate.injectionGroup !== undefined) {
                break;
            }

            batch.push({ chatPrompt: candidate, chatMessage: buildHistoryMessage(candidate, index) });
        }
        chunkSize *= 2;
        await Message.countAllAsync(batch.map(item => item.chatMessage), assemblyTokenHandler);

        let outOfBudget = false;
        for (const { chatPrompt: promptSource, chatMessage } of batch) {
            /**
             * Inline a media attachment into the chat message.
             * @param {MediaAttachment} media - The media attachment to inline.
             */
            async function inlineMediaAttachment(media) {
                if (!media || !media.url) {
                    return;
                }
                if (!media.type) {
                    media.type = MEDIA_TYPE.IMAGE;
                }
                if (imageInlining && media.type === MEDIA_TYPE.IMAGE) {
                    await chatMessage.addImage(media.url, settings);
                }
                if (videoInlining && media.type === MEDIA_TYPE.VIDEO) {
                    await chatMessage.addVideo(media.url, settings);
                }
                if (audioInlining && media.type === MEDIA_TYPE.AUDIO) {
                    await chatMessage.addAudio(media.url);
                }
            }

            if (Array.isArray(promptSource.media) && promptSource.media.length) {
                if (promptSource.mediaDisplay === MEDIA_DISPLAY.LIST) {
                    for (const media of promptSource.media) {
                        await inlineMediaAttachment(media);
                    }
                }
                if (promptSource.mediaDisplay === MEDIA_DISPLAY.GALLERY) {
                    const media = promptSource.media[promptSource.mediaIndex];
                    await inlineMediaAttachment(media);
                }
            }

            if (includeSignature && promptSource.signature) {
                chatMessage.signature = promptSource.signature;
            }
            if (replaysNativeContent(settings, promptSource.native)) {
                chatMessage.native = promptSource.native;
            }

            if (chatCompletion.canAfford(chatMessage)) {
                chatCompletion.insertAtStart(chatMessage, 'chatHistory');
                sourceCount += promptSource.sourceCount ?? 0;
            } else {
                outOfBudget = true;
                break;
            }
        }

        if (outOfBudget) {
            break;
        }
    }

    // Insert and free new chat
    chatCompletion.freeBudget(newChatMessage);
    chatCompletion.insertAtStart(newChatMessage, 'chatHistory');

    // Reserve budget for group nudge
    if (isGroup && groupNudgeMessage) {
        chatCompletion.freeBudget(groupNudgeMessage);
        chatCompletion.insertAtEnd(groupNudgeMessage, 'chatHistory');
    }

    // Insert and free continue nudge
    if (type === 'continue' && continueMessageCollection) {
        chatCompletion.freeBudget(continueMessageCollection);
        chatCompletion.add(continueMessageCollection, -1);
    }

    return sourceCount;
}

/**
 * This function populates the dialogue examples in the conversation.
 *
 * @param {import('./PromptManager').PromptCollection} prompts - Map object containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {Object[]} messageExamples - Array containing all message examples.
 */
async function populateDialogueExamples(prompts, chatCompletion, messageExamples, runtime = null) {
    const assemblyRuntime = getPromptAssemblyRuntime(runtime);
    const settings = assemblyRuntime.settings;
    const assemblyTokenHandler = assemblyRuntime.tokenHandler;

    if (!prompts.has('dialogueExamples')) {
        return;
    }

    chatCompletion.add(new MessageCollection('dialogueExamples'), prompts.index('dialogueExamples'));
    if (Array.isArray(messageExamples) && messageExamples.length) {
        const newExampleChat = new Message('system', substitutePromptParams(settings.new_example_chat_prompt, {}, assemblyRuntime), 'newChat');
        const dialogues = messageExamples.map((dialogue, dialogueIndex) => dialogue.map((prompt, promptIndex) => {
            const chatMessage = new Message('system', prompt.content || '', `dialogueExamples ${dialogueIndex}-${promptIndex}`);
            chatMessage.name = prompt.name;
            return chatMessage;
        }));
        await Message.countAllAsync([newExampleChat, ...dialogues.flat()], assemblyTokenHandler);

        for (const chatMessages of dialogues) {
            if (!chatCompletion.canAffordAll([newExampleChat, ...chatMessages])) {
                break;
            }

            chatCompletion.insert(newExampleChat, 'dialogueExamples');
            for (const chatMessage of chatMessages) {
                chatCompletion.insert(chatMessage, 'dialogueExamples');
            }
        }
    }
}

/**
 * Remove Agent-only PromptManager entries from Legacy generation assembly.
 *
 * @param {import('./PromptManager.js').PromptCollection} prompts - Prompt collection to mutate.
 */
function removeAgentOnlyPrompts(prompts) {
    prompts.collection = prompts.collection.filter(prompt => !AGENT_ONLY_PROMPT_IDENTIFIERS.has(prompt.identifier));
}

/**
 * @param {import('./PromptManager.js').PromptCollection} prompts
 * @returns {object[]}
 */
function takeToolDefinitionEntries(prompts) {
    const entries = prompts.collection.filter(prompt => prompt.role === TOOL_DEFINITION_ROLE);
    prompts.collection = prompts.collection.filter(prompt => prompt.role !== TOOL_DEFINITION_ROLE);
    return entries;
}

/**
 * @typedef {object} ToolSource
 * @property {string} name
 * @property {'prompt'|'mcp'|'function'} type
 * @property {string} [identifier]
 * @property {string} [server]
 */

/**
 * Preset definitions take precedence over registered tools with the same name.
 * @param {object|null} toolData
 * @param {object[]} toolEntries
 * @param {object|null} legacyMcpToolRound
 * @returns {ToolSource[]}
 */
function getToolSources(toolData, toolEntries, legacyMcpToolRound) {
    return (toolData?.tools ?? []).map(tool => {
        const name = tool.function?.name;
        const entry = toolEntries.find(entry => entry.fields.name === name);
        if (entry) {
            return { name, type: 'prompt', identifier: entry.identifier };
        }
        const server = legacyMcpToolRound?.serverDisplayName(name);
        return server ? { name, type: 'mcp', server } : { name, type: 'function' };
    });
}

/**
 * Materializes the resolved Agent System Prompt at the PromptManager-controlled position.
 *
 * @param {import('./PromptManager.js').PromptCollection} prompts - PromptCollection containing all prompts.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {boolean} agentMode - Whether this prompt snapshot is owned by the Agent runtime.
 * @param {string|null} agentSystemPrompt - Resolved Agent system prompt content.
 */
async function populateAgentSystemPrompt(prompts, chatCompletion, agentMode, agentSystemPrompt, runtime = null) {
    if (!agentMode) {
        return;
    }
    if (!prompts.has(AGENT_SYSTEM_PROMPT_IDENTIFIER)) {
        throw new Error('agent.system_prompt_component_missing: PromptManager must include agentSystemPrompt in Agent Mode');
    }

    const content = String(agentSystemPrompt ?? '');
    if (!content.trim()) {
        throw new Error('agent.system_prompt_required: Agent Mode requires a resolved Agent system prompt');
    }

    const prompt = prompts.get(AGENT_SYSTEM_PROMPT_IDENTIFIER);
    const assemblyRuntime = getPromptAssemblyRuntime(runtime);
    const materializedPrompt = assemblyRuntime.promptManager.preparePrompt({
        ...prompt,
        content,
    });

    chatCompletion.add(new MessageCollection(AGENT_SYSTEM_PROMPT_IDENTIFIER), prompts.index(AGENT_SYSTEM_PROMPT_IDENTIFIER));
    const message = await Message.fromPromptAsync(materializedPrompt, assemblyRuntime.tokenHandler);
    chatCompletion.insertAtEnd(message, AGENT_SYSTEM_PROMPT_IDENTIFIER);
}

/**
 * Materializes the invocation-scoped Agent task prompt at the PromptManager-controlled position.
 *
 * @param {import('./PromptManager.js').PromptCollection} prompts - PromptCollection containing all prompts.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {boolean} agentMode - Whether this prompt snapshot is owned by the Agent runtime.
 * @param {string|null} agentTaskPrompt - Invocation task prompt content.
 */
async function populateAgentTaskPrompt(prompts, chatCompletion, agentMode, agentTaskPrompt, runtime = null) {
    if (!agentMode) {
        return;
    }

    const content = String(agentTaskPrompt ?? '');
    if (!content.trim()) {
        return;
    }
    if (!prompts.has(AGENT_TASK_PROMPT_IDENTIFIER)) {
        throw new Error('agent.task_prompt_component_missing: PromptManager must include agentTask in Agent Mode when agentTaskPrompt is provided');
    }

    const prompt = prompts.get(AGENT_TASK_PROMPT_IDENTIFIER);
    const assemblyRuntime = getPromptAssemblyRuntime(runtime);
    const materializedPrompt = assemblyRuntime.promptManager.preparePrompt({
        ...prompt,
        content,
    });

    chatCompletion.add(new MessageCollection(AGENT_TASK_PROMPT_IDENTIFIER), prompts.index(AGENT_TASK_PROMPT_IDENTIFIER));
    const message = await Message.fromPromptAsync(materializedPrompt, assemblyRuntime.tokenHandler);
    chatCompletion.insertAtEnd(message, AGENT_TASK_PROMPT_IDENTIFIER);
}

/**
 * @param {number} position - Prompt position in the extensions object.
 * @returns {string|false} - The prompt position for prompt collection.
 */
export function getPromptPosition(position) {
    if (position == extension_prompt_types.BEFORE_PROMPT) {
        return 'start';
    }

    if (position == extension_prompt_types.IN_PROMPT) {
        return 'end';
    }

    return false;
}

/**
 * Gets a Chat Completion role based on the prompt role.
 * @param {number} role Role of the prompt.
 * @returns {string} Mapped role.
 */
export function getPromptRole(role) {
    switch (role) {
        case extension_prompt_roles.SYSTEM:
            return 'system';
        case extension_prompt_roles.USER:
            return 'user';
        case extension_prompt_roles.ASSISTANT:
            return 'assistant';
        default:
            return 'system';
    }
}

/**
 * Populate a chat conversation by adding prompts to the conversation and managing system and user prompts.
 *
 * @param {import('./PromptManager.js').PromptCollection} prompts - PromptCollection containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {Object} options - An object with optional settings.
 * @param {string} options.bias - A bias to be added in the conversation.
 * @param {string} options.quietPrompt - Instruction prompt for extras
 * @param {string} options.quietImage - Image prompt for extras
 * @param {string} options.type - The type of the chat, can be 'impersonate'.
 * @param {string} options.cyclePrompt - The last prompt in the conversation.
 * @param {object[]} options.messages - Array containing all messages.
 * @param {object[]} options.messageExamples - Array containing all message examples.
 * @param {object} options.extensionPrompts - Frozen/materialized extension prompt snapshot.
 * @param {(message: string) => void} options.attachWarning - Warning sink for attach-existing prompt issues.
 * @param {boolean} [options.agentMode] Skip legacy frontend tool registration for Agent-owned tool loops.
 * @param {string|null} [options.agentSystemPrompt] Resolved Agent system prompt content.
 * @param {string|null} [options.agentTaskPrompt] Invocation task prompt content.
 * @param {boolean} [options.allowToolCalls] Whether this request can register legacy frontend tools.
 * @param {object|null} [options.legacyMcpToolRound] Private MCP tools for this Legacy generation round.
 * @param {import('../script.js').QuietToolRequest|null} [options.quietToolRequest] One-shot tools and a literal control message.
 * @returns {Promise<[number, object|null, ToolSource[]]>} [chat record count, tool data, tool sources]
 */
async function populateChatCompletion(prompts, chatCompletion, { bias, quietPrompt, quietImage, type, cyclePrompt, messages, messageExamples, extensionPrompts, attachWarning, agentMode = false, agentSystemPrompt = null, agentTaskPrompt = null, allowToolCalls = true, legacyMcpToolRound = null, quietToolRequest = null }, runtime = null) {
    const assemblyRuntime = getPromptAssemblyRuntime(runtime);
    const activePromptManager = assemblyRuntime.promptManager;
    const settings = assemblyRuntime.settings;
    const assemblyTokenHandler = assemblyRuntime.tokenHandler;

    if (!agentMode) {
        removeAgentOnlyPrompts(prompts);
    }
    const toolEntries = takeToolDefinitionEntries(prompts);

    /**
     * Adds prompts that already exist within the prompt collection to the completion, in order, counted together.
     * @param {string[]} sources Prompt identifiers
     */
    const addToChatCompletion = async (sources) => {
        const entries = [];
        for (const source of sources) {
            // We need the prompts array to determine a position for the source.
            if (false === prompts.has(source)) continue;

            if (activePromptManager.isPromptDisabledForActiveCharacter(source) && source !== 'main') {
                activePromptManager.log(`Skipping prompt ${source} because it is disabled`);
                continue;
            }

            const prompt = prompts.get(source);

            if (!isPromptInjectionPosition(prompt, INJECTION_POSITION.RELATIVE)) {
                activePromptManager.log(`Skipping prompt ${source} because it is not a relative prompt`);
                continue;
            }

            entries.push({ source, message: Message.fromPrompt(prompt) });
        }

        await Message.countAllAsync(entries.map(entry => entry.message), assemblyTokenHandler);
        for (const { source, message } of entries) {
            chatCompletion.add(new MessageCollection(source, message), prompts.index(source));
        }
    };

    chatCompletion.reserveBudget(3); // every reply is primed with <|start|>assistant<|message|>
    await populateAgentSystemPrompt(prompts, chatCompletion, agentMode, agentSystemPrompt, assemblyRuntime);
    await populateAgentTaskPrompt(prompts, chatCompletion, agentMode, agentTaskPrompt, assemblyRuntime);

    // Character and world information
    await addToChatCompletion(['worldInfoBefore', 'main', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription']);

    // Collection of control prompts that will always be positioned last
    chatCompletion.setOverriddenPrompts(prompts.overriddenPrompts);
    const controlPrompts = new MessageCollection('controlPrompts');

    const impersonatePrompt = getRelativePromptById(prompts, 'impersonate');
    const impersonateMessage = impersonatePrompt ? Message.fromPrompt(impersonatePrompt) : null;
    const quietPromptEntry = getRelativePromptById(prompts, 'quietPrompt');
    const quietPromptMessage = quietPromptEntry ? Message.fromPrompt(quietPromptEntry) : null;
    // Exact edits need the saved text, without prompt regex or macro expansion.
    const quietToolMessage = quietToolRequest ? new Message('user', quietToolRequest.prompt, 'quietToolRequest') : null;
    await Message.countAllAsync([impersonateMessage, quietPromptMessage, quietToolMessage].filter(Boolean), assemblyTokenHandler);

    if (type === 'impersonate' && impersonateMessage) controlPrompts.add(impersonateMessage);

    // Add quiet prompt to control prompts
    // This should always be last, even in control prompts. Add all further control prompts BEFORE this prompt
    if (quietPromptMessage && quietPromptMessage.content) {
        if (isImageInliningSupported(settings) && quietImage) {
            await quietPromptMessage.addImage(quietImage, settings);
        }

        controlPrompts.add(quietPromptMessage);
    }

    if (quietToolMessage) {
        controlPrompts.add(quietToolMessage);
    }
    chatCompletion.reserveBudget(controlPrompts);

    // Add ordered system and user prompts, the enhance definition instruction and the bias
    const systemPrompts = ['nsfw', 'jailbreak'];
    const { userRelativePromptIds, absolutePrompts, attachedPrompts } = getPromptInjectionGroups(prompts);
    await addToChatCompletion([
        ...systemPrompts,
        ...userRelativePromptIds,
        'enhanceDefinitions',
        ...(bias && bias.trim().length ? ['bias'] : []),
    ]);

    const knownPrompts = [
        'summary',
        'authorsNote',
        'vectorsMemory',
        'vectorsDataBank',
        'smartContext',
    ];

    // Known relative extension prompts, then the other relative extension prompts
    const mainInjections = [
        ...knownPrompts.filter(key => prompts.has(key)).map(key => prompts.get(key)).filter(prompt => prompt.position),
        ...prompts.collection.filter(p => p.extension && p.position),
    ].filter(prompt => isPromptInjectionPosition(prompt, INJECTION_POSITION.RELATIVE));

    if (chatCompletion.has('main')) {
        const injections = mainInjections.map(prompt => Message.fromPrompt(prompt));
        await Message.countAllAsync(injections, assemblyTokenHandler);
        injections.forEach((message, index) => chatCompletion.insert(message, 'main', mainInjections[index].position));
    } else {
        for (const prompt of mainInjections) {
            // Convert the relative prompt to an injection and place it relative to main prompt
            // Keeping prompts in the same order bucket will squash them together during in-chat injection
            const indexOfMain = absolutePrompts.findIndex(p => p.identifier === 'main');
            if (indexOfMain >= 0) {
                const main = absolutePrompts[indexOfMain];
                const promptCopy = new Prompt(prompt);
                promptCopy.role = main.role;
                promptCopy.injection_position = main.injection_position;
                promptCopy.injection_depth = main.injection_depth;
                promptCopy.injection_order = main.injection_order;
                const newIndex = prompt.position === 'end' ? indexOfMain + 1 : indexOfMain;
                absolutePrompts.splice(newIndex, 0, promptCopy);
            }
        }
    }

    // Pre-allocation of tokens for tool data
    const toolData = await createToolData({ type, settings, agentMode, allowToolCalls, quietToolRequest, legacyMcpToolRound, toolDefinitions: toolEntries.map(toolDefinitionFromEntry) });
    if (toolData) {
        const toolMessage = [{ role: 'user', content: JSON.stringify(toolData) }];
        const toolTokens = await assemblyTokenHandler.countAsync(toolMessage);
        chatCompletion.reserveBudget(toolTokens);
    }

    // Apply attach-existing prompts before later prompt assembly mutates the history.
    // This keeps indexing anchored to real chat turns instead of synthetic completion rows.
    if (attachedPrompts.length > 0) {
        applyAttachedPromptsToMessages(attachedPrompts, messages, { warn: attachWarning });
    }

    // Displace the message to be continued from its original position before performing in-chat injections
    // In case if it is an assistant message, we want to prepend the users assistant prefill on the message
    if (type === 'continue' && settings.continue_prefill && messages.length) {
        const chatMessage = messages.shift();
        const isAssistantRole = chatMessage.role === 'assistant';
        const supportsAssistantPrefill = buildsClaudeMessagesRequest(settings);
        const namesInCompletion = settings.names_behavior === character_names_behavior.COMPLETION;
        const assistantPrefill = isAssistantRole && supportsAssistantPrefill ? substitutePromptParams(settings.assistant_prefill, {}, assemblyRuntime) : '';
        const messageContent = [assistantPrefill, chatMessage.content].filter(x => x).join('\n\n');
        const continueMessage = new Message(chatMessage.role, messageContent, 'continuePrefill');
        if (chatMessage.name && namesInCompletion) {
            continueMessage.name = activePromptManager.sanitizeName(chatMessage.name);
        }
        await Message.countAllAsync([continueMessage], assemblyTokenHandler);
        controlPrompts.add(continueMessage);
        chatCompletion.reserveBudget(continueMessage);
    }

    // Add in-chat injections
    messages = await populationInjectionPrompts(absolutePrompts, messages, extensionPrompts ?? assemblyRuntime.extensionPrompts, assemblyRuntime);

    // Decide whether dialogue examples should always be added
    let chatSourceCount;
    const pinExamples = assemblyRuntime.macroContext
        ? assemblyRuntime.macroContext.settings.pin_examples
        : power_user.pin_examples;
    if (pinExamples) {
        await populateDialogueExamples(prompts, chatCompletion, messageExamples, assemblyRuntime);
        chatSourceCount = await populateChatHistory(messages, prompts, chatCompletion, type, cyclePrompt, assemblyRuntime);
    } else {
        chatSourceCount = await populateChatHistory(messages, prompts, chatCompletion, type, cyclePrompt, assemblyRuntime);
        await populateDialogueExamples(prompts, chatCompletion, messageExamples, assemblyRuntime);
    }

    chatCompletion.freeBudget(controlPrompts);
    if (controlPrompts.collection.length) chatCompletion.add(controlPrompts);
    return [chatSourceCount, toolData, getToolSources(toolData, toolEntries, legacyMcpToolRound)];
}

/**
 * Combines system prompts with prompt manager prompts
 *
 * @param {Object} options - An object with optional settings.
 * @param {string} options.scenario - The scenario or context of the dialogue.
 * @param {string} options.charPersonality - Description of the character's personality.
 * @param {string} options.name2 - The second name to be used in the messages.
 * @param {string} options.worldInfoBefore - The world info to be added before the main conversation.
 * @param {string} options.worldInfoAfter - The world info to be added after the main conversation.
 * @param {string} options.charDescription - Description of the character.
 * @param {string} options.quietPrompt - The quiet prompt to be used in the conversation.
 * @param {string} options.bias - The bias to be added in the conversation.
 * @param {Object} options.extensionPrompts - An object containing additional prompts.
 * @param {string} options.systemPromptOverride - Character card override of the main prompt
 * @param {string} options.jailbreakPromptOverride - Character card override of the PHI
 * @param {string} options.type - The type of generation that triggered the prompt
 * @returns {Promise<Object>} prompts - The prepared and merged system and user-defined prompts.
 */
async function preparePromptsForChatCompletion({ scenario, charPersonality, name2, worldInfoBefore, worldInfoAfter, charDescription, quietPrompt, bias, extensionPrompts, systemPromptOverride, jailbreakPromptOverride, type }, runtime = null) {
    const assemblyRuntime = getPromptAssemblyRuntime(runtime);
    const activePromptManager = assemblyRuntime.promptManager;
    const settings = assemblyRuntime.settings;
    extensionPrompts = normalizePromptAssemblyExtensionPrompts(extensionPrompts) ?? {};
    const scenarioText = scenario && settings.scenario_format ? substitutePromptParams(settings.scenario_format, {}, assemblyRuntime) : (scenario || '');
    const charPersonalityText = charPersonality && settings.personality_format ? substitutePromptParams(settings.personality_format, {}, assemblyRuntime) : (charPersonality || '');
    const groupNudge = substitutePromptParams(settings.group_nudge_prompt, {}, assemblyRuntime);
    const impersonationPrompt = settings.impersonation_prompt ? substitutePromptParams(settings.impersonation_prompt, {}, assemblyRuntime) : '';

    // Create entries for system prompts
    const systemPrompts = [
        // Ordered prompts for which a marker should exist
        { role: 'system', content: formatWorldInfo(worldInfoBefore, { settings }), identifier: 'worldInfoBefore' },
        { role: 'system', content: formatWorldInfo(worldInfoAfter, { settings }), identifier: 'worldInfoAfter' },
        { role: 'system', content: charDescription, identifier: 'charDescription' },
        { role: 'system', content: charPersonalityText, identifier: 'charPersonality' },
        { role: 'system', content: scenarioText, identifier: 'scenario' },
        // Unordered prompts without marker
        { role: 'system', content: impersonationPrompt, identifier: 'impersonate' },
        { role: 'system', content: quietPrompt, identifier: 'quietPrompt' },
        { role: 'system', content: groupNudge, identifier: 'groupNudge' },
        { role: 'assistant', content: bias, identifier: 'bias' },
    ];

    // Tavern Extras - Summary
    const summary = extensionPrompts['1_memory'];
    if (summary && summary.value) systemPrompts.push({
        role: getPromptRole(summary.role),
        content: summary.value,
        identifier: 'summary',
        extension_key: '1_memory',
        position: getPromptPosition(summary.position),
    });

    // Authors Note
    const authorsNote = extensionPrompts['2_floating_prompt'];
    if (authorsNote && authorsNote.value) systemPrompts.push({
        role: getPromptRole(authorsNote.role),
        content: authorsNote.value,
        identifier: 'authorsNote',
        extension_key: '2_floating_prompt',
        position: getPromptPosition(authorsNote.position),
    });

    // Vectors Memory
    const vectorsMemory = extensionPrompts['3_vectors'];
    if (vectorsMemory && vectorsMemory.value) systemPrompts.push({
        role: 'system',
        content: vectorsMemory.value,
        identifier: 'vectorsMemory',
        extension_key: '3_vectors',
        position: getPromptPosition(vectorsMemory.position),
    });

    const vectorsDataBank = extensionPrompts['4_vectors_data_bank'];
    if (vectorsDataBank && vectorsDataBank.value) systemPrompts.push({
        role: getPromptRole(vectorsDataBank.role),
        content: vectorsDataBank.value,
        identifier: 'vectorsDataBank',
        extension_key: '4_vectors_data_bank',
        position: getPromptPosition(vectorsDataBank.position),
    });

    // Smart Context (ChromaDB)
    const smartContext = extensionPrompts.chromadb;
    if (smartContext && smartContext.value) systemPrompts.push({
        role: 'system',
        content: smartContext.value,
        identifier: 'smartContext',
        extension_key: 'chromadb',
        position: getPromptPosition(smartContext.position),
    });

    // Persona Description
    const personaDescription = assemblyRuntime.macroContext
        ? stringOrEmpty(assemblyRuntime.macroContext.character?.persona)
        : power_user.persona_description;
    const personaPosition = assemblyRuntime.macroContext
        ? Number(assemblyRuntime.macroContext.character?.personaPosition)
        : power_user.persona_description_position;
    if (personaDescription && personaPosition === persona_description_positions.IN_PROMPT) {
        systemPrompts.push({ role: 'system', content: personaDescription, identifier: 'personaDescription' });
    }

    const knownExtensionPrompts = [
        '1_memory',
        '2_floating_prompt',
        '3_vectors',
        '4_vectors_data_bank',
        'chromadb',
        'PERSONA_DESCRIPTION',
        'QUIET_PROMPT',
        'DEPTH_PROMPT',
    ];

    // Anything that is not a known extension prompt
    for (const key in extensionPrompts) {
        if (Object.hasOwn(extensionPrompts, key)) {
            const prompt = extensionPrompts[key];
            if (knownExtensionPrompts.includes(key)) continue;
            if (!extensionPrompts[key].value) continue;
            if (![extension_prompt_types.BEFORE_PROMPT, extension_prompt_types.IN_PROMPT].includes(prompt.position)) continue;

            const hasFilter = typeof prompt.filter === 'function';
            if (hasFilter && !await prompt.filter()) continue;

            systemPrompts.push({
                identifier: key.replace(/\W/g, '_'),
                extension_key: key,
                position: getPromptPosition(prompt.position),
                role: getPromptRole(prompt.role),
                content: prompt.value,
                extension: true,
            });
        }
    }

    // This is the prompt order defined by the user
    const prompts = activePromptManager.getPromptCollection(type);

    // Merge system prompts with prompt manager prompts
    systemPrompts.forEach(prompt => {
        const collectionPrompt = prompts.get(prompt.identifier);

        // Apply system prompt role/depth overrides if they set in the prompt manager
        applyPromptManagerOverrides(prompt, collectionPrompt);

        const newPrompt = activePromptManager.preparePrompt(prompt);
        const markerIndex = prompts.index(prompt.identifier);

        if (-1 !== markerIndex) prompts.collection[markerIndex] = newPrompt;
        else prompts.add(newPrompt);
    });

    // Re-evaluate raw fields, never expanded macro results; {{original}} applies only to content.
    const applyCharacterOverride = (identifier, override) => {
        const prompt = prompts.get(identifier);
        if (!override || !prompt || prompt.forbid_overrides === true || activePromptManager.isPromptDisabledForActiveCharacter(identifier)) return;
        const replacement = activePromptManager.preparePrompt({ ...activePromptManager.getPromptById(identifier), content: override }, prompt.content);
        prompts.override(replacement, prompts.index(identifier));
    };
    applyCharacterOverride('main', systemPromptOverride);
    applyCharacterOverride('jailbreak', jailbreakPromptOverride);

    return prompts;
}

/**
 * Take a configuration object and prepares messages for a chat with OpenAI's chat completion API.
 * Handles prompts, prepares chat history, manages token budget, and processes various user settings.
 *
 * @param {Object} content - System prompts provided by SillyTavern
 * @param {string} content.name2 - The second name to be used in the messages.
 * @param {string} content.charDescription - Description of the character.
 * @param {string} content.charPersonality - Description of the character's personality.
 * @param {string} content.scenario - The scenario or context of the dialogue.
 * @param {string} content.worldInfoBefore - The world info to be added before the main conversation.
 * @param {string} content.worldInfoAfter - The world info to be added after the main conversation.
 * @param {string} content.bias - The bias to be added in the conversation.
 * @param {string} content.type - The type of the chat, can be 'impersonate'.
 * @param {string} content.quietPrompt - The quiet prompt to be used in the conversation.
 * @param {string} content.quietImage - Image prompt for extras
 * @param {string} content.cyclePrompt - The last prompt used for chat message continuation.
 * @param {string} content.systemPromptOverride - The system prompt override.
 * @param {string} content.jailbreakPromptOverride - The jailbreak prompt override.
 * @param {object} content.extensionPrompts - An array of additional prompts.
 * @param {object[]} content.messages - An array of messages to be used as chat history.
 * @param {string[]} content.messageExamples - An array of messages to be used as dialogue examples.
 * @param {boolean} [content.allowToolCalls] Whether this request can register legacy frontend tools.
 * @param {boolean} [content.agentMode] Skip legacy frontend tool state for Agent-owned tool loops.
 * @param {string|null} [content.agentSystemPrompt] Resolved Agent system prompt content.
 * @param {string|null} [content.agentTaskPrompt] Invocation task prompt content.
 * @param {object|null} [content.legacyMcpToolRound] Private MCP tools for this Legacy generation round.
 * @param {import('../script.js').QuietToolRequest|null} [content.quietToolRequest] One-shot tools and a literal control message.
 * @param dryRun - Whether this is a live call or not.
 * @returns {Promise<[ChatCompletionMessage[]|null, object|boolean, object|null|undefined, PromptAssembly|undefined]>} [chat, token counts, tool data, assembly]
 */
export async function prepareOpenAIMessages({
    name2,
    charDescription,
    charPersonality,
    scenario,
    worldInfoBefore,
    worldInfoAfter,
    bias,
    type,
    quietPrompt,
    quietImage,
    extensionPrompts,
    cyclePrompt,
    systemPromptOverride,
    jailbreakPromptOverride,
    messages,
    messageExamples,
    agentMode = false,
    agentSystemPrompt = null,
    agentTaskPrompt = null,
    allowToolCalls = true,
    legacyMcpToolRound = null,
    quietToolRequest = null,
}, dryRun, runtime = null) {
    const assemblyRuntime = runtime
        ? getPromptAssemblyRuntime({
            ...runtime,
            extensionPrompts: extensionPrompts ?? runtime.extensionPrompts ?? null,
        })
        : getPromptAssemblyRuntime();
    if (!runtime && extensionPrompts) {
        assemblyRuntime.extensionPrompts = normalizePromptAssemblyExtensionPrompts(extensionPrompts);
    }
    const activePromptManager = assemblyRuntime.promptManager;
    const settings = assemblyRuntime.settings;

    // Without a character selected, there is no way to accurately calculate tokens
    if (!activePromptManager.activeCharacter && dryRun) return [null, false];

    // Errors belong to the current assembly, not to its UI refresh.
    activePromptManager.error = null;

    const chatCompletion = new ChatCompletion();
    if (power_user.console_log_prompts) chatCompletion.enableLogging();

    const userSettings = activePromptManager.serviceSettings;
    // Runtime compaction owns the budget for the entire Session prompt.
    chatCompletion.setTokenBudget(
        assemblyRuntime.contextKind === 'session' ? Number.POSITIVE_INFINITY : userSettings.openai_max_context,
        assemblyRuntime.contextKind === 'session' ? 0 : userSettings.openai_max_tokens,
    );
    let chatSourceCount = 0;
    let toolData = null;
    let toolSources = [];
    let chatCandidateCount = 0;
    let assemblyError = null;

    try {
        // Merge markers and ordered user prompts with system prompts
        const prompts = await preparePromptsForChatCompletion({
            scenario,
            charPersonality,
            name2,
            worldInfoBefore,
            worldInfoAfter,
            charDescription,
            quietPrompt,
            bias,
            extensionPrompts,
            systemPromptOverride,
            jailbreakPromptOverride,
            type,
        }, assemblyRuntime);

        const attachWarning = (message) => {
            console.warn(message);
            if (dryRun === false) {
                assemblyRuntime.showToasts && toastr.warning(message);
            }
        };

        chatCandidateCount = messages.reduce((count, message) => count + (message.sourceCount ?? 0), 0);
        // Fill the chat completion with as much context as the budget allows
        [chatSourceCount, toolData, toolSources] = await populateChatCompletion(prompts, chatCompletion, { bias, quietPrompt, quietImage, type, cyclePrompt, messages, messageExamples, extensionPrompts, attachWarning, agentMode, agentSystemPrompt, agentTaskPrompt, allowToolCalls, legacyMcpToolRound, quietToolRequest }, assemblyRuntime);
    } catch (error) {
        if (error instanceof TokenBudgetExceededError) {
            assemblyRuntime.showToasts && toastr.error(t`Mandatory prompts exceed the context size.`);
            chatCompletion.log('Mandatory prompts exceed the context size.');
            activePromptManager.error = t`Not enough free tokens for mandatory prompts. Raise your token limit or disable custom prompts.`;
        } else if (error instanceof PromptEntryError) {
            dryRun === false && assemblyRuntime.showToasts && toastr.error(error.message);
            activePromptManager.error = error.message;
        } else if (error instanceof InvalidCharacterNameError) {
            assemblyRuntime.showToasts && toastr.warning(t`An error occurred while counting tokens: Invalid character name`);
            chatCompletion.log('Invalid character name');
            activePromptManager.error = t`The name of at least one character contained whitespaces or special characters. Please check your user and character name.`;
        } else {
            assemblyRuntime.showToasts && toastr.error(t`An unknown error occurred while counting tokens. Further information may be available in console.`);
            chatCompletion.log('----- Unexpected error while preparing prompts -----');
            chatCompletion.log(error);
            chatCompletion.log(error.stack);
            chatCompletion.log('----------------------------------------------------');
        }
        if (agentMode || quietToolRequest || error instanceof PromptEntryError) {
            throw error;
        }
        assemblyError = activePromptManager.error ?? (error instanceof Error ? error.message : String(error));
    } finally {
        if (assemblyRuntime.updatePromptManager) {
            activePromptManager.setChatCompletion(chatCompletion);
        }

        if (assemblyRuntime.renderPromptManager && false === dryRun) activePromptManager.render(false);
    }

    if (settings.chat_completion_source === chat_completion_sources.MOONSHOT) {
        moveHiddenPrefillReasoning(chatCompletion);
    }

    // Merging system messages discards individual prompt identifiers.
    const promptSources = getPromptSources(chatCompletion.getMessages());
    if (settings.squash_system_messages) {
        await chatCompletion.squashSystemMessages(assemblyRuntime.tokenHandler);
        // Prompt Manager keeps unmerged messages after a dry run.
        if (dryRun === false && assemblyRuntime.updatePromptManager) {
            activePromptManager.setMessages(chatCompletion.getMessages());
        }
    }

    const chat = chatCompletion.getChat();

    if (assemblyRuntime.emitPromptReady) {
        const eventData = { chat, dryRun };
        await eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY, eventData);
    }

    if (assemblyRuntime.emitPromptReady) {
        openai_messages_count = chatSourceCount;
    }

    return [chat, activePromptManager.tokenHandler.counts, toolData, {
        sources: promptSources,
        tools: toolSources,
        chatHistory: { included: chatSourceCount, candidates: chatCandidateCount },
        error: assemblyError,
    }];
}

/**
 * @typedef {object} PromptSource
 * @property {string} role
 * @property {number} tokens
 * @property {string[]} [toolCallIds]
 * @property {string} [toolCallId]
 * @property {(PromptPiece & { text: string, tokens: number })[]} pieces
 */

/**
 * @typedef {object} PromptAssembly
 * @property {PromptSource[]} sources
 * @property {ToolSource[]} tools
 * @property {{ included: number, candidates: number }} chatHistory
 * @property {string|null} error
 */

/**
 * @param {MessageCollection} messages
 * @returns {PromptSource[]}
 */
function getPromptSources(messages) {
    return messages.flatten().filter(message => message.isSendable()).map(message => {
        const sent = message.toChatMessage();
        const text = Array.isArray(sent.content)
            ? sent.content.map(part => part.text ?? '').join('')
            : String(sent.content ?? '');
        const pieces = message.pieces ?? [{ type: 'prompt', identifier: message.identifier }];
        return {
            role: sent.role,
            tokens: message.tokens,
            ...(Array.isArray(sent.tool_calls) && { toolCallIds: sent.tool_calls.map(call => call.id) }),
            ...(sent.tool_call_id && { toolCallId: sent.tool_call_id }),
            pieces: pieces.length > 1
                ? sharePieceTokens(pieces, message.tokens)
                : [{ ...pieces[0], text, tokens: message.tokens }],
        };
    });
}

/**
 * Rounded shares must sum to the message's token count.
 * @param {PromptPiece[]} pieces
 * @param {number} tokens
 * @returns {PromptPiece[]}
 */
function sharePieceTokens(pieces, tokens) {
    const total = pieces.reduce((sum, piece) => sum + piece.tokens, 0);
    let counted = 0;
    let shared = 0;
    return pieces.map((piece, index) => {
        counted += piece.tokens;
        const upTo = index === pieces.length - 1 ? tokens : Math.round(tokens * counted / (total || 1));
        const share = upTo - shared;
        shared = upTo;
        return { ...piece, tokens: share };
    });
}

export function createAgentPromptSnapshot(payload, { settings, contextPolicy, worldInfoActivation }) {
    if (!Array.isArray(payload?.messages)) {
        throw new Error('agent.prompt_snapshot_messages_required: prompt assembly must produce messages');
    }
    const { messages, prompt: _prompt, ...generationParameters } = payload;
    return {
        acceptsImages: isImageInliningSupported(settings) === true,
        contextLimits: {
            context: settings.openai_max_context,
            response: settings.openai_max_tokens,
            tokenizerModel: getTokenizerModel(settings),
        },
        contextPolicy,
        ...(worldInfoActivation ? { worldInfoActivation } : {}),
        messages,
        generationParameters,
    };
}

/**
 * @param {{
 *   settings?: Record<string, unknown>;
 *   model?: string | null;
 *   generationType?: string;
 *   promptInputs?: Record<string, unknown>;
 *   macroContext?: Record<string, unknown> | null;
 *   jsonSchema?: unknown;
 *   agentMode?: boolean;
 *   agentSystemPrompt?: string | null;
 *   agentTaskPrompt?: string | null;
 *   contextKind?: 'chat' | 'session';
 * }} [options]
 */
export async function assembleOpenAIChatCompletionPrompt({
    settings,
    model = null,
    generationType = 'normal',
    promptInputs,
    macroContext = null,
    jsonSchema = null,
    agentMode = true,
    agentSystemPrompt = null,
    agentTaskPrompt = null,
    contextKind = 'chat',
} = {}) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('prompt_assembly.settings_required: Prompt assembly requires chat-completion settings');
    }
    if (!promptInputs || typeof promptInputs !== 'object' || Array.isArray(promptInputs)) {
        throw new Error('prompt_assembly.inputs_required: Prompt assembly requires promptInputs');
    }

    const normalizedGenerationType = String(generationType || promptInputs.type || 'normal').trim() || 'normal';
    const resolvedModel = String(model || getChatCompletionModel(settings) || '').trim();
    if (!resolvedModel) {
        throw new Error('prompt_assembly.model_required: chat-completion settings did not resolve a model');
    }
    macroContext = createChatCompletionMacroContext(macroContext, settings, resolvedModel);
    const extensionPrompts = normalizePromptAssemblyExtensionPrompts(promptInputs.extensionPrompts);
    const assemblyPromptManager = createHeadlessChatCompletionPromptManager(settings, {
        macroContext,
        contextKind,
    });
    const runtime = createPromptAssemblyRuntime({
        promptManager: assemblyPromptManager,
        settings: assemblyPromptManager.serviceSettings,
        tokenHandler: assemblyPromptManager.tokenHandler,
        macroContext,
        extensionPrompts,
        model: resolvedModel,
        emitPromptReady: false,
        updatePromptManager: true,
        renderPromptManager: false,
        showToasts: false,
        contextKind,
    });

    const [messages, tokenCounts, toolData] = await prepareOpenAIMessages({
        ...promptInputs,
        type: normalizedGenerationType,
        agentMode,
        agentSystemPrompt,
        agentTaskPrompt,
    }, true, runtime);

    if (!Array.isArray(messages)) {
        throw new Error('prompt_assembly.messages_required: Prompt assembly did not produce chat-completion messages');
    }

    const { generate_data: chatCompletionPayload } = await createGenerationParameters(
        runtime.settings,
        resolvedModel,
        normalizedGenerationType,
        structuredClone(messages),
        {
            jsonSchema,
            agentMode,
            macroContext,
            toolData,
        },
    );

    return {
        messages,
        chatCompletionPayload,
        ...(contextKind === 'chat' ? { tokenCounts } : {}),
    };
}

/** Create the one variable workspace shared by this assembly's prompts and parameters. */
export function createChatCompletionMacroContext(context, settings, model) {
    const { variables, ...facts } = context;
    const macroContext = structuredClone(facts);
    // Variable operations only replace top-level values, so a shallow copy isolates them.
    macroContext.variables = { local: { ...variables.local }, global: { ...variables.global } };
    Object.assign(macroContext.system, {
        model,
        api: 'openai',
        maxContext: Number(settings.openai_max_context),
        maxResponse: Number(settings.openai_max_tokens),
        maxPrompt: Number(settings.openai_max_context) - Number(settings.openai_max_tokens),
    });
    return macroContext;
}

/**
 * Builds deterministic chat-completion settings for headless Agent prompt assembly.
 * `settingsToUpdate` only renames preset keys; resolved keys outside it, such as `secret_id`, must pass through.
 *
 * @param {Record<string, any>} settings Preset/effective chat-completion settings
 * @returns {Record<string, any>} Normalized settings
 */
export function normalizeChatCompletionSettingsForPromptAssembly(settings) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('prompt_assembly.settings_required: Prompt assembly requires chat-completion settings');
    }

    const normalized = structuredClone(default_settings);
    Object.assign(normalized, structuredClone(settings));
    for (const [presetKey, [, settingsKey]] of Object.entries(settingsToUpdate)) {
        if (presetKey !== settingsKey && normalized[presetKey] !== undefined) {
            normalized[settingsKey] = normalized[presetKey];
            delete normalized[presetKey];
        }
    }
    migrateChatCompletionSettings(normalized);
    return normalized;
}

function getChatCompletionErrorMessage(data, response) {
    const error = data?.error ?? data?.detail?.error;
    const message = typeof error === 'string' ? error : (error?.message || error?.code || error?.type);
    return String(message || (!response.ok && response.statusText) || t`Unknown error`);
}

/**
 * Handles errors during streaming requests.
 * @param {Response} response
 * @param {string} decoded - response text or decoded stream data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 */
export function tryParseStreamingError(response, decoded, { quiet = false } = {}) {
    let data;
    try {
        data = JSON.parse(decoded);
    } catch {
        return;
    }
    if (!data) {
        return;
    }

    checkQuotaError(data, { quiet });
    checkModerationError(data, { quiet });
    if (data.error || typeof data.message === 'string' || data.detail) {
        const message = typeof data.message === 'string' ? data.message : getChatCompletionErrorMessage(data, response);
        !quiet && toastr.error(message, 'Chat Completion API');
        throw new GenerationError(message, data.error);
    }
}

/**
 * Checks if the response contains a quota error and displays a popup if it does.
 * @param data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 * @returns {void}
 * @throws {object} - response JSON
 */
function checkQuotaError(data, { quiet = false } = {}) {
    if (!data) {
        return;
    }

    if (data.quota_error) {
        !quiet && renderTemplateAsync('quotaError').then((html) => Popup.show.text('Quota Error', html));

        // this does not throw correctly (equiv to Error("[object Object]"))
        // if trying to fix "[object Object]" displayed to users, start here
        throw new Error(data);
    }
}

/**
 * @param {any} data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 */
function checkModerationError(data, { quiet = false } = {}) {
    const moderationError = data?.error?.message?.includes('requires moderation');
    if (moderationError && !quiet) {
        const moderationReason = `Reasons: ${data?.error?.metadata?.reasons?.join(', ') ?? '(N/A)'}`;
        const flaggedText = data?.error?.metadata?.flagged_input ?? '(N/A)';
        toastr.info(flaggedText, moderationReason, { timeOut: 10000 });
    }
}

/**
 * Gets the API model for the selected chat completion source.
 * @param {Partial<ChatCompletionSettings> | null} settings Chat completion settings
 * @returns {string} API model
 */
export function getChatCompletionModel(settings = null) {
    settings = settings ?? oai_settings;
    const source = settings.chat_completion_source;
    switch (source) {
        case chat_completion_sources.CLAUDE:
            return settings.claude_model;
        case chat_completion_sources.OPENAI:
            return settings.openai_model;
        case chat_completion_sources.OPENCODE:
            return settings.opencode_model;
        case chat_completion_sources.MAKERSUITE:
            return settings.google_model;
        case chat_completion_sources.VERTEXAI:
            return settings.vertexai_model;
        case chat_completion_sources.OPENROUTER:
            return settings.openrouter_model !== openrouter_website_model ? settings.openrouter_model : null;
        case chat_completion_sources.AI21:
            return settings.ai21_model;
        case chat_completion_sources.MISTRALAI:
            return settings.mistralai_model;
        case chat_completion_sources.CUSTOM:
            return settings.custom_model;
        case chat_completion_sources.COHERE:
            return settings.cohere_model;
        case chat_completion_sources.PERPLEXITY:
            return settings.perplexity_model;
        case chat_completion_sources.GROQ:
            return settings.groq_model;
        case chat_completion_sources.SILICONFLOW:
            return settings.siliconflow_model;
        case chat_completion_sources.MINIMAX:
            return settings.minimax_model;
        case chat_completion_sources.AWS_BEDROCK:
            return settings.aws_bedrock_model;
        case chat_completion_sources.ELECTRONHUB:
            return settings.electronhub_model;
        case chat_completion_sources.CHUTES:
            return settings.chutes_model;
        case chat_completion_sources.NANOGPT:
            return settings.nanogpt_model;
        case chat_completion_sources.DEEPSEEK:
            return settings.deepseek_model;
        case chat_completion_sources.AIMLAPI:
            return settings.aimlapi_model;
        case chat_completion_sources.XAI:
            return settings.xai_model;
        case chat_completion_sources.POLLINATIONS:
            return settings.pollinations_model;
        case chat_completion_sources.COMETAPI:
            return settings.cometapi_model;
        case chat_completion_sources.MOONSHOT:
            return settings.moonshot_model;
        case chat_completion_sources.FIREWORKS:
            return settings.fireworks_model;
        case chat_completion_sources.AZURE_OPENAI:
            return settings.azure_openai_model;
        case chat_completion_sources.ZAI:
            return settings.zai_model;
        case chat_completion_sources.WORKERS_AI:
            return settings.workers_ai_model;
        default:
            console.error(`Unknown chat completion source: ${source}`);
            return '';
    }
}

function getOpenRouterModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    let tokens_dollar = Number(1 / (1000 * model.pricing?.prompt));
    let tokens_rounded = (Math.round(tokens_dollar * 1000) / 1000).toFixed(0);

    const price = 0 === Number(model.pricing?.prompt) ? 'Free' : `${tokens_rounded}k t/$ `;

    return $((`
        <div class="flex-container flexFlowColumn" title="${DOMPurify.sanitize(model.id)}">
            <div><strong>${DOMPurify.sanitize(model.name)}</strong> | ${model.context_length} ctx | <small>${price}</small></div>
        </div>
    `));
}

function calculateOpenRouterCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.OPENROUTER) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.openrouter_model);

    if (model?.pricing) {
        const completionCost = Number(model.pricing.completion);
        const promptCost = Number(model.pricing.prompt);
        const completionTokens = oai_settings.openai_max_tokens;
        const promptTokens = (oai_settings.openai_max_context - completionTokens);
        const totalCost = (completionCost * completionTokens) + (promptCost * promptTokens);
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(3);
        }
    }

    if (oai_settings.enable_web_search) {
        const webSearchCost = (0.02).toFixed(2);
        cost = t`${cost} + $${webSearchCost}`;
    }

    $('#openrouter_max_prompt_cost').text(cost);
}

function getElectronHubModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.input;
    const outputPrice = model.pricing?.output;
    const price = inputPrice && outputPrice ? `$${inputPrice}/$${outputPrice} in/out Mtoken` : 'Unknown';

    const visionIcon = modelAcceptsImages(chat_completion_sources.ELECTRONHUB, model) ? '<i class="fa-solid fa-eye fa-sm" title="This model supports vision"></i>' : '';
    const reasoningIcon = model.metadata?.reasoning ? '<i class="fa-solid fa-brain fa-sm" title="This model supports reasoning"></i>' : '';
    const toolCallsIcon = model.metadata?.function_call ? '<i class="fa-solid fa-wrench fa-sm" title="This model supports function tools"></i>' : '';
    const premiumIcon = model?.premium_model ? '<i class="fa-solid fa-crown fa-sm" title="This model requires a subscription"></i>' : '';

    const iconsContainer = document.createElement('span');
    iconsContainer.insertAdjacentHTML('beforeend', visionIcon);
    iconsContainer.insertAdjacentHTML('beforeend', reasoningIcon);
    iconsContainer.insertAdjacentHTML('beforeend', toolCallsIcon);
    iconsContainer.insertAdjacentHTML('beforeend', premiumIcon);

    const capabilities = (iconsContainer.children.length) ? ` | ${iconsContainer.innerHTML}` : '';

    return $((`
        <div class="flex-container alignItemsBaseline" title="${DOMPurify.sanitize(model.id)}">
            <strong>${DOMPurify.sanitize(model.name)}</strong> | ${model.tokens} ctx | <small>${price}</small>${capabilities}
        </div>
    `));
}

function calculateElectronHubCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.ELECTRONHUB) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.electronhub_model);

    if (model?.pricing) {
        const outputCost = Number(model.pricing.output / 1000000);
        const inputCost = Number(model.pricing.input / 1000000);
        const outputTokens = oai_settings.openai_max_tokens;
        const inputTokens = (oai_settings.openai_max_context - outputTokens);
        const totalCost = (outputCost * outputTokens) + (inputCost * inputTokens);
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(4);
        }
    }

    $('#electronhub_max_prompt_cost').text(cost);
}

function getChutesModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.input;
    const outputPrice = model.pricing?.output;

    let price = 'Unknown';
    if (inputPrice !== undefined && outputPrice !== undefined) {
        // Check if both prices are 0 (free model)
        if (inputPrice === 0 && outputPrice === 0) {
            price = 'Free';
        } else {
            price = `$${inputPrice}/$${outputPrice} in/out Mtoken`;
        }
    }

    const contextLength = model.context_length || model.max_model_len || 'Unknown';
    const visionIcon = modelAcceptsImages(chat_completion_sources.CHUTES, model) ? '<i class="fa-solid fa-eye fa-sm" title="This model supports vision"></i>' : '';
    const reasoningIcon = model.supported_features?.includes('reasoning') ? '<i class="fa-solid fa-brain fa-sm" title="This model supports reasoning"></i>' : '';
    const toolCallsIcon = model.supported_features?.includes('structured_outputs') ? '<i class="fa-solid fa-wrench fa-sm" title="This model supports function tools"></i>' : '';

    const iconsContainer = document.createElement('span');
    iconsContainer.insertAdjacentHTML('beforeend', visionIcon);
    iconsContainer.insertAdjacentHTML('beforeend', reasoningIcon);
    iconsContainer.insertAdjacentHTML('beforeend', toolCallsIcon);

    const capabilities = (iconsContainer.children.length) ? ` | ${iconsContainer.innerHTML}` : '';

    return $((`
        <div class="flex-container alignItemsBaseline" title="${DOMPurify.sanitize(model.id)}">
            <strong>${DOMPurify.sanitize(model.id)}</strong> | ${contextLength} ctx | <small>${price}</small>${capabilities}
        </div>
    `));
}

function getNanoGptModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.prompt;
    const outputPrice = model.pricing?.completion;

    let price = 'Unknown';
    if (inputPrice !== undefined && outputPrice !== undefined) {
        // Check if both prices are 0 (free model)
        if (inputPrice === 0 && outputPrice === 0) {
            price = 'Free';
        } else {
            price = `$${Math.round(inputPrice * 100) / 100}/$${Math.round(outputPrice * 100) / 100} in/out Mtoken`;
        }
    }

    const contextLength = model.context_length || 'Unknown';

    return $((`
        <div class="flex-container alignItemsBaseline" title="${DOMPurify.sanitize(model.id)}">
            <strong>${DOMPurify.sanitize(model.id)}</strong> | ${contextLength} ctx | <small>${price}</small>
        </div>
    `));
}

function calculateChutesCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.CHUTES) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.chutes_model);

    if (model?.pricing) {
        const outputPrice = model.pricing?.output;
        const inputPrice = model.pricing?.input;

        if (outputPrice !== undefined && inputPrice !== undefined) {
            const outputCost = Number(outputPrice / 1000000);
            const inputCost = Number(inputPrice / 1000000);
            const outputTokens = oai_settings.openai_max_tokens;
            const inputTokens = (oai_settings.openai_max_context - outputTokens);
            const totalCost = (outputCost * outputTokens) + (inputCost * inputTokens);
            if (!isNaN(totalCost)) {
                cost = '$' + totalCost.toFixed(4);
            }
        }
    }

    $('#chutes_max_prompt_cost').text(cost);
}

function getSourceModelSelect(source, { required = false } = {}) {
    const control = getChatCompletionModelControl(source);
    if (!control) {
        if (required) {
            throw new Error(`Model control is not registered for source: ${source}`);
        }
        return null;
    }

    const element = document.querySelector(control.selector);
    if (!(element instanceof HTMLSelectElement)) {
        if (required) {
            throw new Error(`Model select control not found: ${control.selector}`);
        }
        return null;
    }

    return { control, element };
}

function getSelectModelOption(select, modelId) {
    return Array.from(select.options).find(option => option.value === modelId && !isCustomModelActionValue(option.value)) ?? null;
}

function selectHasModelOption(select, modelId) {
    return Boolean(getSelectModelOption(select, modelId));
}

function addCustomModelForSource(source, modelId) {
    const { control, element } = getSourceModelSelect(source, { required: true });
    if (!control.supportsCustomModels) {
        throw new Error(`Custom models are not supported for source: ${source}`);
    }

    const normalizedModelId = normalizeCustomModelId(modelId);
    const existingOption = getSelectModelOption(element, normalizedModelId);
    if (existingOption && !existingOption.closest('[data-tauritavern-custom-models="true"]')) {
        return normalizedModelId;
    }

    const models = getCustomModelsForSource(control.source);
    if (!models.includes(normalizedModelId)) {
        setCustomModelsForSource(control.source, [...models, normalizedModelId]);
        saveSettingsDebounced();
    }

    return normalizedModelId;
}

export function addAndSelectCustomModelForSource(source, modelId) {
    const normalizedModelId = addCustomModelForSource(source, modelId);
    const { control, element } = getSourceModelSelect(source, { required: true });
    applyCustomModelOptionsForSource(control.source);
    $(element).val(normalizedModelId).trigger('change');
    return normalizedModelId;
}

function isCustomModelValueForSource(source, value) {
    const control = getChatCompletionModelControl(source);
    if (!control?.supportsCustomModels || !value) {
        return false;
    }

    if (getCustomModelsForSource(control.source).includes(value)) {
        return true;
    }

    const element = document.querySelector(control.selector);
    if (!(element instanceof HTMLSelectElement)) {
        return false;
    }

    const option = getSelectModelOption(element, value);
    return !option || Boolean(option.closest('[data-tauritavern-custom-models="true"]'));
}

function appendOption(parent, text, value) {
    const option = new Option(text, value);
    parent.append(option);
    return option;
}

function applyCustomModelOptionsForSource(source) {
    const selectEntry = getSourceModelSelect(source);
    if (!selectEntry?.control.supportsCustomModels) {
        return;
    }

    const { control, element } = selectEntry;
    removeCustomModelOptionsForSource(source);

    const customModels = getCustomModelsForSource(control.source);
    const existingValues = new Set(Array.from(element.options).filter(option => !isCustomModelActionValue(option.value)).map(option => option.value));
    const currentModel = String(oai_settings[control.settingKey] || '');
    const customGroupModels = customModels.filter(modelId => !existingValues.has(modelId));

    if (currentModel && !existingValues.has(currentModel) && !customGroupModels.includes(currentModel)) {
        customGroupModels.unshift(currentModel);
    }

    if (customGroupModels.length > 0) {
        const customGroup = document.createElement('optgroup');
        customGroup.label = t`Custom Models`;
        customGroup.dataset.tauritavernCustomModels = 'true';

        for (const modelId of customGroupModels) {
            appendOption(customGroup, modelId, modelId);
        }

        element.append(customGroup);
    }

    const actionGroup = document.createElement('optgroup');
    actionGroup.label = t`Actions`;
    actionGroup.dataset.tauritavernCustomModels = 'true';
    appendOption(actionGroup, t`Manage custom models...`, manage_custom_chat_completion_models_option);
    element.append(actionGroup);

    // Restore the configured model after rebuilding options without triggering change.
    if (currentModel && element.value !== currentModel) {
        element.value = currentModel;
    }
}

function removeCustomModelOptionsForSource(source) {
    const selectEntry = getSourceModelSelect(source);
    if (!selectEntry) {
        return;
    }

    selectEntry.element.querySelectorAll('[data-tauritavern-custom-models="true"]').forEach(node => node.remove());
}

function applyCustomModelOptionsToAllSources() {
    for (const source of Object.keys(chatCompletionModelControls)) {
        applyCustomModelOptionsForSource(source);
    }
}

function chooseModelOrCurrentCustom(source, modelIds, currentModel, fallbackModel) {
    if (!currentModel) {
        return fallbackModel;
    }

    if (modelIds.includes(currentModel)) {
        return currentModel;
    }

    const control = getChatCompletionModelControl(source);
    if (control?.supportsCustomModels) {
        return currentModel;
    }

    return fallbackModel;
}

function setModelSelectValue(source, value) {
    const selectEntry = getSourceModelSelect(source);
    if (!selectEntry) {
        return;
    }

    applyCustomModelOptionsForSource(source);
    $(selectEntry.element).val(value).trigger('change');
}

async function handleCustomModelSelectAction(select, value) {
    if (!isCustomModelActionValue(value)) {
        return false;
    }

    const control = getChatCompletionModelControlByElement(select);
    if (!control?.supportsCustomModels) {
        throw new Error(`Custom model action selected for unsupported control: ${select.id}`);
    }

    const previousValue = String(oai_settings[control.settingKey] || '');
    applyCustomModelOptionsForSource(control.source);
    $(select).val(previousValue);

    if (value === manage_custom_chat_completion_models_option) {
        const selectedModelId = await showCustomModelManager(control.source);
        applyCustomModelOptionsForSource(control.source);
        $(select).val(selectedModelId || String(oai_settings[control.settingKey] || ''));
        if (selectedModelId) {
            $(select).trigger('change');
        }
        return true;
    }

    throw new Error(`Unknown custom model action: ${value}`);
}

async function showCustomModelManager(source) {
    const control = getChatCompletionModelControl(source);
    if (!control?.supportsCustomModels) {
        throw new Error(`Custom models are not supported for source: ${source}`);
    }

    const root = document.createElement('div');
    root.classList.add('custom-model-manager', 'flex-container', 'flexFlowColumn', 'gap10px');

    const header = document.createElement('h3');
    header.textContent = t`Custom Models: ${control.label}`;
    root.append(header);

    const inputRow = document.createElement('div');
    inputRow.classList.add('flex-container', 'gap5px');

    const input = document.createElement('input');
    input.classList.add('text_pole', 'flex1');
    input.type = 'text';
    input.placeholder = t`Model ID`;
    input.autocomplete = 'off';
    inputRow.append(input);

    const addButton = document.createElement('div');
    addButton.classList.add('menu_button', 'fa-solid', 'fa-plus', 'fa-fw');
    addButton.title = t`Add`;
    addButton.dataset.i18n = '[title]Add';
    inputRow.append(addButton);

    root.append(inputRow);

    const list = document.createElement('div');
    list.classList.add('custom-model-manager-list', 'flex-container', 'flexFlowColumn', 'gap5px');
    root.append(list);

    let draftModels = [...getCustomModelsForSource(control.source)];
    let lastAddedModelId = null;

    const renderList = () => {
        list.replaceChildren();

        for (const modelId of draftModels) {
            const row = document.createElement('div');
            row.classList.add('custom-model-manager-row', 'flex-container', 'alignItemsBaseline', 'gap5px');

            const label = document.createElement('span');
            label.classList.add('flex1');
            label.textContent = modelId;
            row.append(label);

            const deleteButton = document.createElement('div');
            deleteButton.classList.add('menu_button', 'menu_button_icon', 'fa-solid', 'fa-trash-can', 'fa-fw');
            deleteButton.title = t`Delete`;
            deleteButton.dataset.i18n = '[title]Delete';
            deleteButton.addEventListener('click', async () => {
                const currentModel = String(oai_settings[control.settingKey] || '');
                if (modelId === currentModel && isCustomModelValueForSource(control.source, modelId)) {
                    await Popup.show.text(t`Cannot delete current custom model`, t`Switch to another model before deleting it.`);
                    return;
                }

                draftModels = draftModels.filter(model => model !== modelId);
                renderList();
            });
            row.append(deleteButton);

            list.append(row);
        }
    };

    const addDraftModel = ({ selectExisting = false } = {}) => {
        try {
            const modelId = normalizeCustomModelId(input.value);
            const selectEntry = getSourceModelSelect(control.source);
            const existingOption = selectEntry ? getSelectModelOption(selectEntry.element, modelId) : null;
            if (existingOption && !existingOption.closest('[data-tauritavern-custom-models="true"]')) {
                if (selectExisting) {
                    lastAddedModelId = modelId;
                    input.value = '';
                    return true;
                }
                toastr.info(t`Custom model already exists.`);
                input.focus();
                return false;
            }
            if (draftModels.includes(modelId)) {
                if (!selectExisting) {
                    toastr.info(t`Custom model already exists.`);
                }
                lastAddedModelId = modelId;
                input.value = '';
                input.focus();
                return true;
            }
            draftModels = [...draftModels, modelId];
            lastAddedModelId = modelId;
            input.value = '';
            renderList();
            return true;
        } catch (error) {
            toastr.error(error instanceof Error ? error.message : String(error));
            input.focus();
            return false;
        }
    };

    addButton.addEventListener('click', addDraftModel);
    input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') {
            return;
        }
        event.preventDefault();
        addDraftModel();
    });

    renderList();

    const result = await callGenericPopup(root, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        leftAlign: true,
        onOpen: () => input.focus(),
        onClosing: (popup) => {
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE || !input.value.trim()) {
                return true;
            }

            return addDraftModel({ selectExisting: true });
        },
    });

    if (result !== POPUP_RESULT.AFFIRMATIVE) {
        return null;
    }

    setCustomModelsForSource(control.source, draftModels);
    saveSettingsDebounced();
    toastr.success(t`Custom models saved.`);
    return lastAddedModelId && draftModels.includes(lastAddedModelId) ? lastAddedModelId : null;
}

function saveModelList(data) {
    model_list = data.map((model) => ({ ...model }));
    model_list.sort((a, b) => a?.id && b?.id && a.id.localeCompare(b.id));
    removeCustomModelOptionsForSource(oai_settings.chat_completion_source);

    if (oai_settings.chat_completion_source == chat_completion_sources.OPENROUTER) {
        model_list = openRouterSortBy(model_list, oai_settings.openrouter_sort_models);

        $('#model_openrouter_select').empty();

        if (true === oai_settings.openrouter_group_models) {
            appendOpenRouterOptions(openRouterGroupByVendor(model_list), oai_settings.openrouter_group_models);
        } else {
            appendOpenRouterOptions(model_list);
        }

        setModelSelectValue(chat_completion_sources.OPENROUTER, oai_settings.openrouter_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.OPENAI) {
        $('#openai_external_category').empty();
        model_list.forEach((model) => {
            $('#openai_external_category').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });
        // Preserve explicit custom models even when the provider list does not include them.
        if (oai_settings.show_external_models) {
            const model = chooseModelOrCurrentCustom(
                chat_completion_sources.OPENAI,
                model_list.map(model => model.id),
                oai_settings.openai_model,
                default_settings.openai_model,
            );
            setModelSelectValue(chat_completion_sources.OPENAI, model);
        }
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.OPENCODE) {
        $('#model_opencode_select').empty().append(new Option('-- Select a model --', ''));
        model_list.forEach(model => $('#model_opencode_select').append(new Option(model.id, model.id)));
        oai_settings.opencode_model = chooseModelOrCurrentCustom(
            chat_completion_sources.OPENCODE,
            model_list.map(model => model.id),
            oai_settings.opencode_model,
            '',
        );
        setModelSelectValue(chat_completion_sources.OPENCODE, oai_settings.opencode_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CUSTOM) {
        $('.model_custom_select').empty();
        $('.model_custom_select').append('<option value="">None</option>');
        model_list.forEach((model) => {
            $('.model_custom_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                    selected: model.id == oai_settings.custom_model,
                }));
        });

        if (!oai_settings.custom_model && model_list.length > 0) {
            $('#model_custom_select').val(model_list[0].id).trigger('change');
        }
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.AIMLAPI) {
        $('#model_aimlapi_select').empty();
        const chatModels = model_list.filter(m => m.type === 'chat-completion');

        appendAimlapiOptions(aimlapiGroupByVendor(chatModels));

        if (!oai_settings.aimlapi_model && chatModels.length > 0) {
            oai_settings.aimlapi_model = chatModels[0].id;
        }

        setModelSelectValue(chat_completion_sources.AIMLAPI, oai_settings.aimlapi_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.MISTRALAI) {
        $('#model_mistralai_select').empty();

        const chatModels = model_list.filter(model => model?.capabilities?.completion_chat);

        for (const model of chatModels) {
            $('#model_mistralai_select').append(new Option(model.id, model.id));
        }

        oai_settings.mistralai_model = chooseModelOrCurrentCustom(
            chat_completion_sources.MISTRALAI,
            chatModels.map(model => model.id),
            oai_settings.mistralai_model,
            chatModels[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.MISTRALAI, oai_settings.mistralai_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.ELECTRONHUB) {
        model_list = model_list.filter(model => model?.endpoints?.includes('/v1/chat/completions'));

        model_list = electronHubSortBy(model_list, oai_settings.electronhub_sort_models);

        $('#model_electronhub_select').empty();

        const groupedList = oai_settings.electronhub_group_models ? electronHubGroupByVendor(model_list) : model_list;
        appendElectronHubOptions(groupedList, oai_settings.electronhub_group_models);

        oai_settings.electronhub_model = chooseModelOrCurrentCustom(
            chat_completion_sources.ELECTRONHUB,
            model_list.map(model => model.id),
            oai_settings.electronhub_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.ELECTRONHUB, oai_settings.electronhub_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CHUTES) {
        model_list = model_list.filter(model => typeof model.id === 'string' && !model.id.toLowerCase().includes('affine'));

        model_list = chutesSortBy(model_list, oai_settings.chutes_sort_models);

        $('#model_chutes_select').empty();

        for (const model of model_list) {
            const option = $('<option>').val(model.id).text(model.id);
            option.attr('data-model', JSON.stringify(model));
            $('#model_chutes_select').append(option);
        }

        oai_settings.chutes_model = chooseModelOrCurrentCustom(
            chat_completion_sources.CHUTES,
            model_list.map(model => model.id),
            oai_settings.chutes_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.CHUTES, oai_settings.chutes_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.NANOGPT) {
        $('#model_nanogpt_select').empty();
        model_list.forEach((model) => {
            $('#model_nanogpt_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        oai_settings.nanogpt_model = chooseModelOrCurrentCustom(
            chat_completion_sources.NANOGPT,
            model_list.map(model => model.id),
            oai_settings.nanogpt_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.NANOGPT, oai_settings.nanogpt_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.DEEPSEEK) {
        $('#model_deepseek_select').empty();
        model_list.forEach((model) => {
            $('#model_deepseek_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        oai_settings.deepseek_model = chooseModelOrCurrentCustom(
            chat_completion_sources.DEEPSEEK,
            model_list.map(model => model.id),
            oai_settings.deepseek_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.DEEPSEEK, oai_settings.deepseek_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AWS_BEDROCK) {
        // Dynamic Bedrock catalog wins over the static <optgroup> placeholders
        // in index.html. The backend attaches TauriTavern Bedrock metadata to
        // every catalog entry; the UI only renders that contract instead of
        // re-implementing provider/model-family support checks in JavaScript.
        const select = $('#model_aws_bedrock_select');
        select.empty();

        const appendOption = (parent, model) => {
            const metadata = getAwsBedrockEntryMetadata(model);
            const supported = isAwsBedrockModelSupported(model);
            const option = new Option(
                supported ? model.id : `${model.id}  (unsupported, coming soon)`,
                model.id,
            );
            if (!supported) {
                option.disabled = true;
                option.title = metadata?.unsupportedReason || 'Unsupported by the built-in AWS Bedrock adapter';
            }
            if (metadata?.family) {
                option.dataset.tauritavernBedrockFamily = metadata.family;
            }
            parent.append(option);
        };

        const groupBy = (entries, fn) => {
            const groups = new Map();
            entries.forEach(entry => {
                const key = fn(entry);
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(entry);
            });
            return groups;
        };

        const PROVIDER_LABELS = {
            anthropic: 'Anthropic (Claude)',
            amazon: 'Amazon (Nova / Titan)',
            meta: 'Meta (Llama)',
            mistral: 'Mistral',
            cohere: 'Cohere',
            ai21: 'AI21',
            deepseek: 'DeepSeek',
        };
        const providerLabel = (provider) => PROVIDER_LABELS[provider] || provider || 'Other';

        const renderSection = (heading, entries) => {
            if (entries.length === 0) return;
            const byProvider = groupBy(entries, e => String(e.provider || 'unknown').toLowerCase());
            // Wired providers (anthropic first, then the others alphabetically)
            // float to the top so the working models are always visible without
            // scrolling; unsupported providers stay at the bottom.
            const wiredOrder = ['anthropic', 'amazon', 'meta', 'mistral', 'cohere', 'ai21', 'deepseek'];
            const rankOf = (provider) => {
                const wired = wiredOrder.indexOf(provider);
                return wired >= 0 ? wired : wiredOrder.length;
            };
            const sortedProviders = [...byProvider.keys()].sort((a, b) => {
                const ra = rankOf(a);
                const rb = rankOf(b);
                if (ra !== rb) return ra - rb;
                return a.localeCompare(b);
            });
            sortedProviders.forEach(provider => {
                const group = $('<optgroup>').attr(
                    'label',
                    `${heading} — ${providerLabel(provider)}`,
                );
                byProvider.get(provider).forEach(model => appendOption(group, model));
                select.append(group);
            });
        };

        const inferenceProfiles = model_list.filter(m => m?.source === 'inference-profile');
        const foundationModels = model_list.filter(m => m?.source === 'foundation-model');
        const ungrouped = model_list.filter(m => m?.source !== 'foundation-model' && m?.source !== 'inference-profile');

        renderSection('Cross-region inference profiles', inferenceProfiles);
        renderSection('Foundation models', foundationModels);
        ungrouped.forEach(model => appendOption(select, model));

        // When picking a default, prefer a *supported* model so the first run
        // works out-of-the-box. Falls back to anything if Anthropic isn't
        // available in the user's region.
        const supportedIds = model_list.filter(isAwsBedrockModelSupported).map(m => m.id);
        const allIds = model_list.map(m => m.id);
        oai_settings.aws_bedrock_model = chooseModelOrCurrentCustom(
            chat_completion_sources.AWS_BEDROCK,
            allIds,
            oai_settings.aws_bedrock_model,
            supportedIds[0] || allIds[0] || oai_settings.aws_bedrock_model || '',
        );

        setModelSelectValue(chat_completion_sources.AWS_BEDROCK, oai_settings.aws_bedrock_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        $('#model_pollinations_select').empty();
        model_list.forEach((model) => {
            $('#model_pollinations_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        oai_settings.pollinations_model = chooseModelOrCurrentCustom(
            chat_completion_sources.POLLINATIONS,
            model_list.map(model => model.id),
            oai_settings.pollinations_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.POLLINATIONS, oai_settings.pollinations_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MAKERSUITE) {
        // Clear only the "Other" optgroup for dynamic models
        $('#google_other_models').empty();

        // Get static model options that are already in the HTML
        const staticModels = [];
        $('#model_google_select option').each(function () {
            staticModels.push($(this).val());
        });

        // Add dynamic models to the "Other" group
        model_list.forEach((model) => {
            // Only add if not already in static list
            if (!staticModels.includes(model.id)) {
                $('#google_other_models').append(
                    $('<option>', {
                        value: model.id,
                        text: model.id,
                    }));
            }
        });

        // Merge static models into model_list
        staticModels.forEach(modelId => {
            if (!model_list.some(model => model.id === modelId)) {
                model_list.push({ id: modelId });
            }
        });

        oai_settings.google_model = chooseModelOrCurrentCustom(
            chat_completion_sources.MAKERSUITE,
            model_list.map(model => model.id),
            oai_settings.google_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.MAKERSUITE, oai_settings.google_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.GROQ) {
        $('#model_groq_select').empty();
        model_list.forEach((model) => {
            $('#model_groq_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        oai_settings.groq_model = chooseModelOrCurrentCustom(
            chat_completion_sources.GROQ,
            model_list.map(model => model.id),
            oai_settings.groq_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.GROQ, oai_settings.groq_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        $('#model_siliconflow_select').empty();
        model_list.forEach((model) => {
            $('#model_siliconflow_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        oai_settings.siliconflow_model = chooseModelOrCurrentCustom(
            chat_completion_sources.SILICONFLOW,
            model_list.map(model => model.id),
            oai_settings.siliconflow_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.SILICONFLOW, oai_settings.siliconflow_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.FIREWORKS) {
        $('#model_fireworks_select').empty();
        model_list.sort((a, b) => (a?.name || a?.id || '').localeCompare(b?.name || b?.id || ''));
        model_list.forEach((model) => {
            $('#model_fireworks_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.name || model.id,
                }));
        });

        oai_settings.fireworks_model = chooseModelOrCurrentCustom(
            chat_completion_sources.FIREWORKS,
            model_list.map(model => model.id),
            oai_settings.fireworks_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.FIREWORKS, oai_settings.fireworks_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        $('#model_workers_ai_select').empty();
        model_list.forEach((model) => {
            $('#model_workers_ai_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        oai_settings.workers_ai_model = chooseModelOrCurrentCustom(
            chat_completion_sources.WORKERS_AI,
            model_list.map(model => model.id),
            oai_settings.workers_ai_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.WORKERS_AI, oai_settings.workers_ai_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COMETAPI) {
        $('#model_cometapi_select').empty();

        model_list.forEach((model) => {
            const modelId = model.id.toLowerCase();
            const isIgnoredModel = COMETAPI_IGNORE_PATTERNS.some(pattern => modelId.includes(pattern));

            if (isIgnoredModel) {
                return;
            }

            $('#model_cometapi_select').append(new Option(model.id, model.id));
        });

        const cometModels = model_list.filter(model => !COMETAPI_IGNORE_PATTERNS.some(pattern => model.id.toLowerCase().includes(pattern)));
        const nextCometModel = chooseModelOrCurrentCustom(
            chat_completion_sources.COMETAPI,
            cometModels.map(model => model.id),
            oai_settings.cometapi_model,
            cometModels[0]?.id || '',
        );
        if (nextCometModel !== oai_settings.cometapi_model) {
            oai_settings.cometapi_model = nextCometModel;
            saveSettingsDebounced();
        }

        setModelSelectValue(chat_completion_sources.COMETAPI, oai_settings.cometapi_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.AZURE_OPENAI) {
        const modelId = model_list?.[0]?.id || '';
        oai_settings.azure_openai_model = modelId;

        $('#azure_openai_model')
            .empty()
            .append(new Option(modelId || 'None', modelId || '', true, true))
            .trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.XAI) {
        $('#model_xai_select').empty();
        model_list.forEach((model) => {
            $('#model_xai_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        oai_settings.xai_model = chooseModelOrCurrentCustom(
            chat_completion_sources.XAI,
            model_list.map(model => model.id),
            oai_settings.xai_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.XAI, oai_settings.xai_model);
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.MOONSHOT) {
        $('#model_moonshot_select').empty();
        model_list.forEach((model) => {
            $('#model_moonshot_select').append(new Option(model.id, model.id));
        });

        oai_settings.moonshot_model = chooseModelOrCurrentCustom(
            chat_completion_sources.MOONSHOT,
            model_list.map(model => model.id),
            oai_settings.moonshot_model,
            model_list[0]?.id || '',
        );

        setModelSelectValue(chat_completion_sources.MOONSHOT, oai_settings.moonshot_model);
    }
}

function appendOpenRouterOptions(model_list, groupModels = false, sort = false) {
    $('#model_openrouter_select').append($('<option>', { value: openrouter_website_model, text: t`Use OpenRouter website setting` }));

    const appendOption = (model, parent = null) => {
        (parent || $('#model_openrouter_select')).append(
            $('<option>', {
                value: model.id,
                text: model.name,
            }));
    };

    if (groupModels) {
        model_list.forEach((models, vendor) => {
            const optgroup = $(`<optgroup label="${vendor}">`);

            models.forEach((model) => {
                appendOption(model, optgroup);
            });

            $('#model_openrouter_select').append(optgroup);
        });
    } else {
        model_list.forEach((model) => {
            appendOption(model);
        });
    }
}

const openRouterSortBy = (data, property = 'alphabetically') => {
    return data.sort((a, b) => {
        if (property === 'context_length') {
            return b.context_length - a.context_length;
        } else if (property === 'pricing.prompt') {
            return parseFloat(a.pricing.prompt) - parseFloat(b.pricing.prompt);
        } else {
            // Alphabetically
            return a?.name && b?.name && a.name.localeCompare(b.name);
        }
    });
};

function openRouterGroupByVendor(array) {
    return array.reduce((acc, curr) => {
        const vendor = curr.id.split('/')[0];

        if (!acc.has(vendor)) {
            acc.set(vendor, []);
        }

        acc.get(vendor).push(curr);

        return acc;
    }, new Map());
}

function chutesSortBy(data, property = 'alphabetically') {
    return data.sort((a, b) => {
        if (property === 'context_length') {
            return b.context_length - a.context_length;
        } else if (property === 'pricing.input') {
            const aPrice = parseFloat(a.pricing?.input || 0);
            const bPrice = parseFloat(b.pricing?.input || 0);
            return aPrice - bPrice;
        } else if (property === 'pricing.output') {
            const aPrice = parseFloat(a.pricing?.output || 0);
            const bPrice = parseFloat(b.pricing?.output || 0);
            return aPrice - bPrice;
        } else {
            return a?.id && b?.id && a.id.localeCompare(b.id);
        }
    });
}

function appendElectronHubOptions(model_list, groupModels = false) {
    const appendOption = (model, parent = null) => {
        (parent || $('#model_electronhub_select')).append(
            $('<option>', {
                value: model.id,
                text: model.name,
            }));
    };

    if (groupModels) {
        model_list.forEach((models, vendor) => {
            const optgroup = $('<optgroup>').attr('label', vendor);

            models.forEach((model) => {
                appendOption(model, optgroup);
            });

            $('#model_electronhub_select').append(optgroup);
        });
    } else {
        model_list.forEach((model) => {
            appendOption(model);
        });
    }

}

function electronHubSortBy(data, property = 'alphabetically') {
    return data.sort((a, b) => {
        if (property === 'context_length') {
            return b.tokens - a.tokens;
        } else if (property === 'pricing.input') {
            return parseFloat(a.pricing.input) - parseFloat(b.pricing.input);
        } else if (property === 'pricing.output') {
            return parseFloat(a.pricing.output) - parseFloat(b.pricing.output);
        } else {
            return a?.name && b?.name && a.name.localeCompare(b.name);
        }
    });
}

function electronHubGroupByVendor(array) {
    return array.reduce((acc, curr) => {
        const vendor = String(curr?.name || curr?.id || 'Other').split(':')[0].trim() || 'Other';

        if (!acc.has(vendor)) {
            acc.set(vendor, []);
        }

        acc.get(vendor).push(curr);

        return acc;
    }, new Map());
}

function aimlapiGroupByVendor(array) {
    return array.reduce((acc, curr) => {
        const vendor = curr.info.developer;

        if (!acc.has(vendor)) {
            acc.set(vendor, []);
        }

        acc.get(vendor).push(curr);

        return acc;
    }, new Map());
}

function appendAimlapiOptions(model_list) {
    const appendOption = (model, parent = null) => {
        (parent || $('#model_aimlapi_select')).append(
            $('<option>', {
                value: model.id,
                text: model.info?.name || model.name || model.id,
            }));
    };

    model_list.forEach((models, vendor) => {
        const optgroup = $(`<optgroup label="${vendor}">`);

        models.forEach((model) => {
            appendOption(model, optgroup);
        });

        $('#model_aimlapi_select').append(optgroup);
    });
}

function getAimlapiModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const vendor = model.id.split('/')[0];

    return $((`
        <div class="flex-container flexFlowColumn" title="${DOMPurify.sanitize(model.id)}">
            <div><strong>${DOMPurify.sanitize(model.info?.name || model.name || model.id)}</strong> | ${vendor}</div>
        </div>
    `));
}

/**
 * Checks whether a Vertex AI model id targets Anthropic Claude partner models.
 * @param {string?} modelId Model id to check; defaults to current Vertex AI selection
 * @returns {boolean} True when the model should use Anthropic Messages semantics over Vertex transport
 */
export function isVertexAiClaudeModelId(modelId = null) {
    const value = String(modelId ?? oai_settings.vertexai_model ?? '').trim().toLowerCase();
    return value.startsWith('claude-');
}

function isClaudeOneMillionContextModel(modelId) {
    const value = String(modelId ?? '')
        .trim()
        .toLowerCase()
        .replace(/^(?:(?:us|eu|jp|au|apac|global|us-gov)\.)?anthropic\./, '');
    return /^claude-(?:fable-5|mythos-5|opus-5|sonnet-5|haiku-5|sonnet-4-(?:5|6)|opus-4-(?:6|7|8))(?:\b|-)/.test(value);
}

function getVertexAiClaudeMaxContext(modelId, unlocked = false) {
    if (unlocked) {
        return unlocked_max;
    }

    const value = String(modelId ?? '').trim().toLowerCase();
    return isClaudeOneMillionContextModel(value) ? max_1mil : max_200k;
}

function supportsOpenAiMaxReasoningEffort(model) {
    const normalizedModel = String(model ?? '').trim().toLowerCase();
    return /^gpt-5\.6(?:-(?:sol|terra|luna))?$/.test(normalizedModel)
        || normalizedModel.startsWith('gpt-6-')
        || normalizedModel.startsWith('gpt-6.');
}

function supportsOpenAiXHighReasoningEffort(model) {
    const normalizedModel = String(model ?? '').trim().toLowerCase();
    if (/^gpt-5\.1-codex-max(?:$|-)/.test(normalizedModel)) {
        return true;
    }

    const gpt5MinorMatch = /^gpt-5\.(\d+)/.exec(normalizedModel);
    if (gpt5MinorMatch) {
        return Number(gpt5MinorMatch[1]) >= 2;
    }

    const gptMajorMatch = /^gpt-(\d+)/.exec(normalizedModel);
    return gptMajorMatch ? Number(gptMajorMatch[1]) > 5 : false;
}

function normalizeOpenAiReasoningEffort(effort, model) {
    switch (effort) {
        case reasoning_effort_types.auto:
            return undefined;
        case reasoning_effort_types.min:
            return 'none';
        case reasoning_effort_types.xhigh:
            return supportsOpenAiMaxReasoningEffort(model) ? reasoning_effort_types.xhigh : reasoning_effort_types.high;
        case reasoning_effort_types.max:
            if (supportsOpenAiMaxReasoningEffort(model)) {
                return reasoning_effort_types.max;
            }
            return supportsOpenAiXHighReasoningEffort(model) ? reasoning_effort_types.xhigh : reasoning_effort_types.high;
        default:
            return effort;
    }
}

/**
 * Get the reasoning effort from chat completion settings
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @param {string} model Model name (optional, used for ElectronHub)
 * @returns {string} Reasoning effort, if present
 */
function getReasoningEffort(settings = null, model = null) {
    settings = settings ?? oai_settings;
    model = model ?? getChatCompletionModel(settings);

    if (usesClaudeMessagesSemantics(settings, model)) {
        if (settings.reasoning_effort === reasoning_effort_types.auto) {
            return undefined;
        }
        return settings.reasoning_effort;
    }

    if ([chat_completion_sources.CUSTOM, chat_completion_sources.OPENCODE].includes(settings.chat_completion_source)) {
        return settings.reasoning_effort === reasoning_effort_types.auto
            ? undefined
            : settings.reasoning_effort;
    }

    // These sources expect the effort as string.
    const reasoningEffortSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.MOONSHOT,
        chat_completion_sources.POLLINATIONS,
        chat_completion_sources.PERPLEXITY,
        chat_completion_sources.COMETAPI,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.CHUTES,
        chat_completion_sources.AWS_BEDROCK,
        chat_completion_sources.FIREWORKS,
    ];

    if (!reasoningEffortSources.includes(settings.chat_completion_source)) {
        return settings.reasoning_effort;
    }

    function resolveReasoningEffort() {
        if ([chat_completion_sources.OPENAI, chat_completion_sources.OPENROUTER, chat_completion_sources.MOONSHOT, chat_completion_sources.XAI, chat_completion_sources.DEEPSEEK].includes(settings.chat_completion_source)) {
            return settings.reasoning_effort === reasoning_effort_types.auto
                ? undefined
                : settings.reasoning_effort;
        }

        if (settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
            return normalizeOpenAiReasoningEffort(settings.reasoning_effort, model);
        }

        function resolveMaximumReasoningEffort() {
            if ([chat_completion_sources.AWS_BEDROCK, chat_completion_sources.FIREWORKS].includes(settings.chat_completion_source)) {
                return reasoning_effort_types.max;
            }
            return reasoning_effort_types.high;
        }

        function supportsXHighReasoningEffort() {
            if (settings.chat_completion_source === chat_completion_sources.AWS_BEDROCK) {
                return /(?:^|\.)claude-(?:fable-5|sonnet-5|opus-4-(?:7|8))(?:\b|-)/.test(model);
            }
            if (settings.chat_completion_source === chat_completion_sources.VERTEXAI && isVertexAiClaudeModelId(model)) {
                return /^claude-(?:fable-5|sonnet-5|opus-4-(?:7|8))(?:\b|-)/.test(model);
            }
            return false;
        }

        switch (settings.reasoning_effort) {
            case reasoning_effort_types.auto:
                return undefined;
            case reasoning_effort_types.min:
                return reasoning_effort_types.low;
            case reasoning_effort_types.max:
                return resolveMaximumReasoningEffort();
            case reasoning_effort_types.xhigh:
                return supportsXHighReasoningEffort()
                    ? reasoning_effort_types.xhigh
                    : reasoning_effort_types.high;
            default:
                return settings.reasoning_effort;
        }
    }

    const reasoningEffort = resolveReasoningEffort();

    // Check if the resolved effort supported by the model
    if (settings.chat_completion_source === chat_completion_sources.ELECTRONHUB) {
        if (Array.isArray(model_list) && reasoningEffort) {
            const currentModel = model_list.find(m => m.id === model);
            const supportedEfforts = currentModel?.metadata?.supported_reasoning_efforts;
            if (Array.isArray(supportedEfforts) && supportedEfforts.includes(reasoningEffort)) {
                return reasoningEffort;
            }
            return undefined;
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.AWS_BEDROCK) {
        return getAwsBedrockModelCapabilities(model)?.reasoning ? reasoningEffort : undefined;
    }

    return reasoningEffort;
}

/**
 * Get the verbosity from chat completion settings
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @returns {string} Verbosity level, if present
 */
function getVerbosity(settings = null) {
    settings = settings ?? oai_settings;

    if (settings.verbosity === verbosity_levels.auto) {
        return undefined;
    }

    // TODO: Adjust verbosity based on model capabilities
    return settings.verbosity;
}

/**
 * Preset definitions change model-facing schemas, never execution permissions.
 * @param {object} options
 * @param {string} options.type
 * @param {ChatCompletionSettings} options.settings
 * @param {string|null} [options.model]
 * @param {boolean} options.agentMode
 * @param {boolean} options.allowToolCalls
 * @param {import('../script.js').QuietToolRequest|null} [options.quietToolRequest]
 * @param {object|null} [options.legacyMcpToolRound]
 * @param {object[]} [options.toolDefinitions]
 * @returns {Promise<object|null>}
 */
async function createToolData({ type, settings, model = null, agentMode, allowToolCalls, quietToolRequest = null, legacyMcpToolRound = null, toolDefinitions = [] }) {
    let toolData = quietToolRequest ? { ...quietToolRequest.toolData } : null;
    if (!toolData && !agentMode && allowToolCalls && ToolManager.canAdvertiseToolCalls(type, settings, model)) {
        toolData = {};
        await ToolManager.registerFunctionToolsOpenAI(toolData);
        legacyMcpToolRound?.mergeIntoToolData(toolData);
    }
    if (toolDefinitions.length) {
        const remaining = [...toolDefinitions];
        const tools = (toolData?.tools ?? []).map(tool => {
            const index = remaining.findIndex(definition => definition.function.name === tool.function?.name);
            return index === -1 ? tool : remaining.splice(index, 1)[0];
        });
        toolData = { ...toolData, tools: [...tools, ...remaining] };
    }
    return toolData;
}

/**
 * Build the generation parameter object for an OAI request.
 * @param {ChatCompletionSettings} settings Initial chat completion settings
 * @param {string} model Model name
 * @param {string} type Request type (impersonate, quiet, continue, etc)
 * @param {ChatCompletionMessage[]} messages Array of chat completion messages
 * @param {import('../script.js').AdditionalRequestOptions & { agentMode?: boolean; macroContext?: object|null; toolData?: object|null }} options Additional request options
 * @returns {Promise<object>} Final generation parameters object appropriate for the chat completion source
 */
export async function createGenerationParameters(settings, model, type, messages, { jsonSchema = null, agentMode = false, allowToolCalls = true, macroContext = null, toolData = undefined } = {}) {
    settings = getEffectiveGenerationSettings(settings);
    // HACK: Filter out null and non-object messages
    if (!Array.isArray(messages)) {
        throw new Error('messages must be an array');
    }
    messages = messages.filter(msg => msg && typeof msg === 'object');

    // "OpenAI-like" sources
    const gptSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
    ];

    // Sources that support the "seed" parameter
    const seedSupportedSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.MISTRALAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.COHERE,
        chat_completion_sources.GROQ,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.NANOGPT,
        chat_completion_sources.XAI,
        chat_completion_sources.POLLINATIONS,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.MAKERSUITE,
        chat_completion_sources.CHUTES,
    ];

    // Sources that support proxying
    const proxySupportedSources = [
        chat_completion_sources.CLAUDE,
        chat_completion_sources.OPENAI,
        chat_completion_sources.MISTRALAI,
        chat_completion_sources.MAKERSUITE,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.XAI,
        chat_completion_sources.ZAI,
        chat_completion_sources.MOONSHOT,
    ];

    // Sources that support logprobs
    const logprobsSupportedSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.CHUTES,
    ];

    // Sources that support logit bias
    const logitBiasSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.CHUTES,
        chat_completion_sources.CUSTOM,
    ];

    const isO1 = gptSources.includes(settings.chat_completion_source) && ['o1-2024-12-17', 'o1'].includes(model);
    const isWorkersAIJsonMode = settings.chat_completion_source === chat_completion_sources.WORKERS_AI && jsonSchema;
    const stream = !agentMode && settings.stream_openai && type !== 'quiet' && !isO1 && !isWorkersAIJsonMode;

    const canMultiSwipe = !agentMode && ToolManager.canPerformMultiSwipe(type, settings);
    const isVertexAiClaude = settings.chat_completion_source === chat_completion_sources.VERTEXAI && isVertexAiClaudeModelId(model);
    const isOpenCodeClaude = settings.chat_completion_source === chat_completion_sources.OPENCODE
        && settings.opencode_api_format === OPENCODE_API_FORMAT.CLAUDE_MESSAGES;
    const isOpenCodeGemini = settings.chat_completion_source === chat_completion_sources.OPENCODE
        && settings.opencode_api_format === OPENCODE_API_FORMAT.GEMINI;

    let logit_bias = {};
    if (settings.bias_preset_selected
        && logitBiasSources.includes(settings.chat_completion_source)
        && Array.isArray(settings.bias_presets[settings.bias_preset_selected])
        && settings.bias_presets[settings.bias_preset_selected].length) {
        logit_bias = biasCache || await calculateLogitBias();
        biasCache = logit_bias;
    }

    if (Object.keys(logit_bias).length === 0) {
        logit_bias = undefined;
    }

    const stoppingStrings = getCustomStoppingStrings(undefined, {
        ...(macroContext ? { settings: macroContext.settings, ephemeral: macroContext.state.ephemeralStoppingStrings } : {}),
        substitute: text => substitutePromptParams(text, {}, { macroContext, model }),
    });
    const generate_data = {
        'type': type,
        'messages': messages,
        'model': model,
        'temperature': Number(settings.temp_openai),
        'frequency_penalty': Number(settings.freq_pen_openai),
        'presence_penalty': Number(settings.pres_pen_openai),
        'top_p': Number(settings.top_p_openai),
        'max_tokens': settings.openai_max_tokens,
        'stream': stream,
        'logit_bias': logit_bias,
        'stop': stoppingStrings.slice(0, openai_max_stop_strings),
        'chat_completion_source': settings.chat_completion_source,
        'n': canMultiSwipe ? settings.n : undefined,
        'user_name': macroContext ? macroContext.names.user : name1,
        'char_name': macroContext ? macroContext.names.char : name2,
        'group_names': macroContext ? macroContext.settings.groupNames : getGroupNames(),
        'include_reasoning': Boolean(settings.show_thoughts),
        'reasoning_effort': getReasoningEffort(settings, model),
        'enable_web_search': Boolean(settings.enable_web_search),
        'request_images': Boolean(settings.request_images && !isVertexAiClaude),
        'request_image_resolution': String(settings.request_image_resolution),
        'request_image_aspect_ratio': String(settings.request_image_aspect_ratio),
        'custom_prompt_post_processing': settings.custom_prompt_post_processing,
        'verbosity': getVerbosity(settings),
    };

    if (typeof settings.secret_id === 'string' && settings.secret_id.trim()) {
        generate_data.secret_id = settings.secret_id.trim();
    }

    if (settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
        generate_data.azure_base_url = settings.azure_base_url;
        generate_data.azure_deployment_name = settings.azure_deployment_name;
        generate_data.azure_api_version = settings.azure_api_version;
        // Reasoning effort is not supported on some Azure models (e.g. GPT-3.x, GPT-4.x)
        if (/^gpt-[34]/.test(model)) {
            delete generate_data.reasoning_effort;
        }
    }

    // Undefined bypasses assembly; null means assembly produced no tool data.
    if (toolData === undefined) {
        toolData = await createToolData({ type, settings, model, agentMode, allowToolCalls });
    }
    if (toolData) {
        Object.assign(generate_data, toolData);
    }

    // Empty array will produce a validation error
    if (!Array.isArray(generate_data.stop) || !generate_data.stop.length) {
        delete generate_data.stop;
    }

    if (settings.reverse_proxy && proxySupportedSources.includes(settings.chat_completion_source)) {
        generate_data.reverse_proxy = settings.reverse_proxy;
        generate_data.proxy_password = settings.proxy_password;
    }

    // Add logprobs request (max 5 per OpenAI docs)
    const useLogprobs = !!power_user.request_token_probabilities;
    if (useLogprobs && logprobsSupportedSources.includes(settings.chat_completion_source)) {
        generate_data.logprobs = 5;
    }

    // Remove logit bias/logprobs/stop-strings if not supported by the model
    const isVision = (m) => ['gpt', 'vision'].every(x => typeof m === 'string' && m.includes(x));
    if (gptSources.includes(settings.chat_completion_source) && isVision(model)) {
        delete generate_data.logit_bias;
        delete generate_data.stop;
        delete generate_data.logprobs;
    }
    if (gptSources.includes(settings.chat_completion_source) && /gpt-4.5/.test(model)) {
        delete generate_data.logprobs;
    }

    if (buildsClaudeMessagesRequest(settings, model)) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.use_sysprompt = settings.use_sysprompt;
        generate_data.stop = stoppingStrings; // Claude shouldn't have limits on stop strings.
        // Anthropic fast-mode beta: first-party endpoint or a Messages-compatible proxy (custom).
        if (settings.claude_fast_mode && !isVertexAiClaude && !isOpenCodeClaude) {
            generate_data.speed = 'fast';
        }
        // Don't add a prefill on quiet gens (summarization) and when using continue prefill.
        if (type !== 'quiet' && !(type === 'continue' && settings.continue_prefill)) {
            generate_data.assistant_prefill = type === 'impersonate'
                ? substitutePromptParams(settings.assistant_impersonation, {}, { macroContext, model })
                : substitutePromptParams(settings.assistant_prefill, {}, { macroContext, model });
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.OPENROUTER) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
        generate_data.use_fallback = settings.openrouter_use_fallback;
        generate_data.provider = settings.openrouter_providers;
        generate_data.quantizations = settings.openrouter_quantizations;
        generate_data.allow_fallbacks = settings.openrouter_allow_fallbacks;
        generate_data.middleout = settings.openrouter_middleout;
    }

    if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.VERTEXAI].includes(settings.chat_completion_source) || isOpenCodeGemini || isCustomGeminiGenerateContent(settings)) {
        const stopStringsLimit = 5;
        generate_data.top_k = Number(settings.top_k_openai);
        if (!isVertexAiClaude) {
            generate_data.stop = stoppingStrings.slice(0, stopStringsLimit).filter(x => x.length >= 1 && x.length <= 16);
        }
        generate_data.use_sysprompt = settings.use_sysprompt;
        if (settings.chat_completion_source === chat_completion_sources.VERTEXAI) {
            generate_data.vertexai_auth_mode = settings.vertexai_auth_mode;
            generate_data.vertexai_region = settings.vertexai_region;
            generate_data.vertexai_express_project_id = settings.vertexai_express_project_id;
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.MISTRALAI) {
        generate_data.safe_prompt = false; // already defaults to false, but just incase they change that in the future.
        generate_data.stop = stoppingStrings; // Mistral shouldn't have limits on stop strings.
    }

    applyAdditionalParametersToRequest(generate_data, settings, { macroContext });

    if (settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        generate_data.custom_url = settings.custom_url;
        generate_data.custom_api_format = settings.custom_api_format;
        generate_data.custom_claude_prompt_caching =
            settings.custom_api_format === custom_api_formats.CLAUDE_MESSAGES
            && Boolean(settings.custom_claude_prompt_caching);
        generate_data.custom_openai_responses_websocket =
            settings.custom_api_format === custom_api_formats.OPENAI_RESPONSES
            && Boolean(settings.custom_openai_responses_websocket);
    }

    if (settings.chat_completion_source === chat_completion_sources.OPENCODE) {
        generate_data.opencode_endpoint = settings.opencode_endpoint;
        generate_data.opencode_api_format = settings.opencode_api_format;
    }

    if (settings.chat_completion_source === chat_completion_sources.COHERE) {
        // Clamp to 0.01 -> 0.99
        generate_data.top_p = Math.min(Math.max(Number(settings.top_p_openai), 0.01), 0.99);
        generate_data.top_k = Number(settings.top_k_openai);
        // Clamp to 0 -> 1
        generate_data.frequency_penalty = Math.min(Math.max(Number(settings.freq_pen_openai), 0), 1);
        generate_data.presence_penalty = Math.min(Math.max(Number(settings.pres_pen_openai), 0), 1);
        generate_data.stop = stoppingStrings.slice(0, 5);
    }

    if (settings.chat_completion_source === chat_completion_sources.PERPLEXITY) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.frequency_penalty = Number(settings.freq_pen_openai);
        generate_data.presence_penalty = Number(settings.pres_pen_openai);
        delete generate_data.stop;
    }

    // https://console.groq.com/docs/openai
    if (settings.chat_completion_source === chat_completion_sources.GROQ) {
        delete generate_data.logprobs;
        delete generate_data.logit_bias;
        delete generate_data.top_logprobs;
        delete generate_data.n;
    }

    // https://api-docs.deepseek.com/api/create-chat-completion
    if (settings.chat_completion_source === chat_completion_sources.DEEPSEEK) {
        generate_data.top_p = generate_data.top_p || Number.EPSILON;
    }

    if (settings.chat_completion_source === chat_completion_sources.XAI) {
        // As of 2026-09-10, no Grok model accepts penalties, only the
        // non-reasoning variants accept stop, and only Grok 4.3 and newer
        // accept reasoning_effort.
        delete generate_data.presence_penalty;
        delete generate_data.frequency_penalty;

        if (!model.includes('non-reasoning')) {
            delete generate_data.stop;
        }

        if (!['grok-4.3', 'grok-4.5', 'grok-4.6', 'grok-4.7'].some(x => model.includes(x))) {
            delete generate_data.reasoning_effort;
        }
    }

    // https://docs.electronhub.ai/api-reference/chat/completions
    if (settings.chat_completion_source === chat_completion_sources.ELECTRONHUB) {
        generate_data.top_k = Number(settings.top_k_openai);
    }

    if (settings.chat_completion_source === chat_completion_sources.CHUTES) {
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.stop = stoppingStrings;
    }

    // https://docs.z.ai/api-reference/llm/chat-completion
    if (settings.chat_completion_source === chat_completion_sources.ZAI) {
        generate_data.top_p = generate_data.top_p || 0.01;
        generate_data.stop = stoppingStrings.slice(0, 1);
        generate_data.zai_endpoint = settings.zai_endpoint || ZAI_ENDPOINT.COMMON;
        delete generate_data.presence_penalty;
        delete generate_data.frequency_penalty;
    }

    if (settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        generate_data.siliconflow_endpoint = settings.siliconflow_endpoint || SILICONFLOW_ENDPOINT.GLOBAL;
    }

    if (settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        generate_data.pollinations_endpoint = settings.pollinations_endpoint || POLLINATIONS_ENDPOINT.AUTHENTICATED;
    }

    if (settings.chat_completion_source === chat_completion_sources.AWS_BEDROCK) {
        const capabilities = getAwsBedrockModelCapabilities(settings.aws_bedrock_model);
        generate_data.aws_bedrock_region = (settings.aws_bedrock_region || AWS_BEDROCK_REGION_DEFAULT).trim();
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.use_sysprompt = settings.use_sysprompt;
        generate_data.stop = stoppingStrings;
        if (!capabilities?.webSearch) {
            generate_data.enable_web_search = false;
        }
        // Custom invoke template escape hatch — only forwarded when the user
        // has explicitly opted in so the backend can keep its automatic
        // provider dispatch for everyone else.
        if (settings.aws_bedrock_use_custom_template) {
            generate_data.aws_bedrock_use_custom_template = true;
            generate_data.aws_bedrock_custom_template = String(settings.aws_bedrock_custom_template || '');
            generate_data.aws_bedrock_custom_response_path = String(settings.aws_bedrock_custom_response_path || '').trim();
            generate_data.aws_bedrock_custom_stream_path = String(settings.aws_bedrock_custom_stream_path || '').trim();
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        generate_data.minimax_endpoint = settings.minimax_endpoint || MINIMAX_ENDPOINT.GLOBAL;
        if (Number.isFinite(generate_data.temperature)) {
            generate_data.temperature = clamp(generate_data.temperature, Number.EPSILON, 1.0);
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        generate_data.workers_ai_account_id = settings.workers_ai_account_id;
        generate_data.top_k = settings.top_k_openai > 0 ? Math.min(Number(settings.top_k_openai), 50) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.seed = settings.seed >= 1 ? Number(settings.seed) : undefined;
        generate_data.top_p = Math.max(Number(settings.top_p_openai), 0.001);
        delete generate_data.n;
        delete generate_data.logit_bias;
    }

    // https://docs.nano-gpt.com/api-reference/endpoint/chat-completion#temperature-&-nucleus
    if (settings.chat_completion_source === chat_completion_sources.NANOGPT) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
        generate_data.nanogpt_provider = settings.nanogpt_provider || '';
        generate_data.nanogpt_payg_override = Boolean(settings.nanogpt_payg_override);
    }

    // https://platform.moonshot.ai/docs/api/chat#public-service-address
    if (settings.chat_completion_source === chat_completion_sources.MOONSHOT) {
        generate_data.moonshot_endpoint = settings.moonshot_endpoint || MOONSHOT_ENDPOINT.GLOBAL;
    }

    if (seedSupportedSources.includes(settings.chat_completion_source) && settings.seed >= 0) {
        generate_data.seed = settings.seed;
    }

    if ([chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(settings.chat_completion_source) && /^(o1|o3|o4)/.test(model) ||
        (chat_completion_sources.OPENROUTER === settings.chat_completion_source && /^openai\/(o1|o3|o4)/.test(model))) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        delete generate_data.stop;
        delete generate_data.logit_bias;
        delete generate_data.temperature;
        delete generate_data.top_p;
        delete generate_data.frequency_penalty;
        delete generate_data.presence_penalty;
        if (/^(openai\/)?(o1)/.test(model)) {
            generate_data.messages.forEach((msg) => {
                if (msg.role === 'system') {
                    msg.role = 'user';
                }
            });
            delete generate_data.n;
        }
    }

    if (gptSources.includes(settings.chat_completion_source) && /gpt-5/.test(model)) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        if (!/gpt-5-chat-latest/.test(model)) {
            if (/gpt-5\.(1|2|3|4)/.test(model) && !/chat-latest/.test(model) && !generate_data.reasoning_effort) {
                delete generate_data.frequency_penalty;
                delete generate_data.presence_penalty;
                delete generate_data.logit_bias;
                delete generate_data.stop;
            } else {
                delete generate_data.temperature;
                delete generate_data.top_p;
                delete generate_data.frequency_penalty;
                delete generate_data.presence_penalty;
                delete generate_data.logit_bias;
                delete generate_data.stop;
            }
        }
    }

    if (jsonSchema) {
        generate_data.json_schema = jsonSchema;
    }

    // User-removed optional parameters (see tauri/generation-params) are dropped
    // last so the omission survives every per-source shaping branch above.
    applyParamOmissions(generate_data, settings);

    return { generate_data, stream, canMultiSwipe };
}

/**
 * @param {string} type
 * @param {ChatCompletionMessage[]} messages
 * @param {import('../script.js').AdditionalRequestOptions & { toolData?: object|null; model?: string }} options
 * @returns {Promise<object>}
 */
export function createCurrentGenerationParameters(type, messages, { jsonSchema = null, allowToolCalls = true, toolData = undefined, model = getChatCompletionModel(oai_settings) } = {}) {
    return createGenerationParameters(oai_settings, model, type, messages, { jsonSchema, allowToolCalls, toolData });
}

/**
 * Send a chat completion request to backend
 * @param {string} type Request type (impersonate, quiet, continue, etc)
 * @param {ChatCompletionMessage[]} messages Array of chat completion messages
 * @param {AbortSignal?} signal Abort signal for request cancellation
 * @param {import('../script.js').AdditionalRequestOptions & { toolData?: object|null; model?: string }} options Additional request options; `model` replaces the model in use
 * @returns {Promise<unknown>}
 * @throws {Error}
 */
async function sendOpenAIRequest(type, messages, signal, { jsonSchema = null, allowToolCalls = true, toolData = undefined, legacyMcpToolRound = null, model = undefined, showErrors = true } = {}) {
    // Provide default abort signal
    if (!signal) {
        signal = new AbortController().signal;
    }

    const { generate_data, stream, canMultiSwipe } = await createCurrentGenerationParameters(type, messages, { jsonSchema, allowToolCalls, toolData, model });
    if (generate_data.reverse_proxy) {
        await validateReverseProxy();
    }
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, generate_data);
    legacyMcpToolRound?.finalizeAdvertisedTools(generate_data);
    const requestContext = getChatCompletionRequestContext(generate_data);
    const isClaudeMessagesRequest = usesClaudeMessagesSemantics(generate_data, requestContext.model);

    const generate_url = '/api/backends/chat-completions/generate';
    const response = await fetch(generate_url, {
        method: 'POST',
        body: JSON.stringify(generate_data),
        headers: getRequestHeaders(),
        signal: signal,
    });

    if (!response.ok) {
        tryParseStreamingError(response, await response.text(), { quiet: !showErrors });
        throw new GenerationError(`Got response status ${response.status}`);
    }
    if (stream) {
        const eventStream = getEventSourceStream();
        response.body.pipeThrough(eventStream);
        const reader = eventStream.readable.getReader();
        return async function* streamData() {
            let text = '';
            const swipes = [];
            const toolCalls = [];
            const state = { reasoning: '', images: [], signature: '', toolSignatures: {}, native: null, usage: {}, requestContext };
            const claudeNative = isClaudeMessagesRequest
                ? new ClaudeNativeStreamAccumulator()
                : null;
            while (true) {
                const { done, value } = await reader.read();
                if (done) {
                    claudeNative?.finish();
                    return;
                }
                const rawData = value.data;
                if (rawData === '[DONE]') {
                    claudeNative?.finish();
                    return;
                }
                tryParseStreamingError(response, rawData, { quiet: !showErrors });
                const parsed = JSON.parse(rawData);

                // Usage updates are cumulative snapshots, including metadata-only terminal chunks.
                Object.assign(state.usage, parsed.message?.usage, parsed.usageMetadata, parsed.usage);

                const nativeDelta = claudeNative?.consume(parsed)
                    ?? parsed?.choices?.[0]?.delta?.native;
                const stopStatus = claudeNative && nativeDelta
                    ? getClaudeStopStatus(nativeDelta.claude?.stop_reason, nativeDelta.claude?.stop_details)
                    : null;
                if (nativeDelta && (!claudeNative || hasClaudeToolUse(nativeDelta))) {
                    state.native = nativeDelta;
                }

                if (canMultiSwipe && Array.isArray(parsed?.choices) && parsed?.choices?.[0]?.index > 0) {
                    const swipeIndex = parsed.choices[0].index - 1;
                    // FIXME: state.reasoning should be an array to support multi-swipe
                    swipes[swipeIndex] = (swipes[swipeIndex] || '') + getStreamingReply(parsed, state, { ...requestContext, overrideShowThoughts: false });
                } else {
                    text += getStreamingReply(parsed, state, requestContext);
                }

                ToolManager.parseToolCalls(toolCalls, parsed, state.toolSignatures);
                if (stopStatus) {
                    toolCalls.length = 0;
                    state.native = null;
                }
                if (stopStatus?.code === 'model.provider_refusal') {
                    toastr.error(stopStatus.message, t`Claude refused the response`);
                    if (type !== 'impersonate' && !jsonSchema) {
                        text = appendClaudeRefusalWarning(text, stopStatus.message);
                    }
                } else if (stopStatus) {
                    toastr.error(stopStatus.message, t`Claude response truncated`);
                }

                yield { text, swipes: swipes, logprobs: parseChatCompletionLogprobs(parsed), toolCalls: toolCalls, state: state };
            }
        };
    }
    else {
        const data = await response.json();
        data.requestContext = requestContext;

        checkQuotaError(data);
        checkModerationError(data);

        if (data.error) {
            const message = getChatCompletionErrorMessage(data, response);
            showErrors && toastr.error(message, t`API returned an error`);
            throw new GenerationError(message, data.error);
        }

        const stopStatus = isClaudeMessagesRequest
            ? getClaudeStopStatus(data.stop_reason ?? data?.choices?.[0]?.finish_reason, data.stop_details)
            : null;
        const message = data?.choices?.[0]?.message;
        if (stopStatus) {
            if (message) {
                delete message.tool_calls;
                delete message.native;
            }
            if (Array.isArray(data.content)) {
                data.content = data.content.filter(block => block?.type !== 'tool_use');
            }
        } else if (isClaudeMessagesRequest && message?.native && !hasClaudeToolUse(message.native)) {
            delete message.native;
        }

        if (stopStatus?.code === 'model.provider_refusal') {
            toastr.error(stopStatus.message, t`Claude refused the response`);
            if (type !== 'quiet' && type !== 'impersonate' && !jsonSchema) {
                const warning = appendClaudeRefusalWarning('', stopStatus.message);
                message.content = appendClaudeRefusalWarning(message.content, stopStatus.message);
                data.content?.push({ type: 'text', text: warning });
            }
        } else if (stopStatus) {
            toastr.error(stopStatus.message, t`Claude response truncated`);
        }

        if (type !== 'quiet') {
            const logprobs = parseChatCompletionLogprobs(data);
            // Delay is required to allow the active message to be updated to
            // the one we are generating (happens right after sendOpenAIRequest)
            delay(1).then(() => saveLogprobsForActiveMessage(logprobs, null));
        }

        return data;
    }
}

/**
 * Extracts the reply from the response data from a chat completions-like source
 * @param {object} data Response data from the chat completions-like source
 * @param {object} state Additional state to keep track of
 * @param {object} [options] Additional options
 * @param {string?} [options.chatCompletionSource] Chat completion source
 * @param {string?} [options.model] Chat completion model
 * @param {string?} [options.opencodeApiFormat] OpenCode API format
 * @param {string?} [options.customApiFormat] Custom API format
 * @param {boolean?} [options.overrideShowThoughts] Override show thoughts
 * @returns {string} The reply extracted from the response data
 */
export function getStreamingReply(data, state, { chatCompletionSource = null, model = null, opencodeApiFormat = null, customApiFormat = null, overrideShowThoughts = null } = {}) {
    const chat_completion_source = chatCompletionSource ?? oai_settings.chat_completion_source;
    const show_thoughts = overrideShowThoughts ?? oai_settings.show_thoughts;

    const isCustomClaudeMessages = chat_completion_source === chat_completion_sources.CUSTOM
        && (customApiFormat ?? oai_settings.custom_api_format) === custom_api_formats.CLAUDE_MESSAGES;
    const isCustomGemini = isCustomGeminiGenerateContent({
        chat_completion_source,
        custom_api_format: customApiFormat ?? oai_settings.custom_api_format,
    });
    const isOpenCodeClaudeMessages = chat_completion_source === chat_completion_sources.OPENCODE
        && (opencodeApiFormat ?? oai_settings.opencode_api_format) === OPENCODE_API_FORMAT.CLAUDE_MESSAGES;
    const isOpenCodeGemini = chat_completion_source === chat_completion_sources.OPENCODE
        && (opencodeApiFormat ?? oai_settings.opencode_api_format) === OPENCODE_API_FORMAT.GEMINI;
    const isVertexAiClaude = chat_completion_source === chat_completion_sources.VERTEXAI
        && isVertexAiClaudeModelId(model);

    if (chat_completion_source === chat_completion_sources.CLAUDE
        || chat_completion_source === chat_completion_sources.AWS_BEDROCK
        || isCustomClaudeMessages
        || isOpenCodeClaudeMessages
        || isVertexAiClaude) {
        if (show_thoughts) {
            state.reasoning += data?.delta?.thinking || '';
        }
        return data?.delta?.text || '';
    } else if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.VERTEXAI].includes(chat_completion_source) || isOpenCodeGemini || isCustomGemini) {
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const inlineData = parts.filter(x => x.inlineData && !x.thought).map(x => x.inlineData);
        if (inlineData.length > 0) {
            state.images.push(...inlineData.map(x => `data:${x.mimeType};base64,${x.data}`).filter(isDataURL));
        }
        if (show_thoughts) {
            state.reasoning += parts.filter(x => x.thought && x.text).map(x => x.text).join('\n\n');
        }
        // Extract thought signatures from streaming chunks (typically in final chunk)
        parts.forEach((part) => {
            if (!part.thought && part.thoughtSignature && typeof part.text === 'string') {
                state.signature = part.thoughtSignature;
            }
        });
        return parts.filter(x => !x.thought && x.text).map(x => x.text).join('\n\n');
    } else if (chat_completion_source === chat_completion_sources.COHERE) {
        return data?.delta?.message?.content?.text || data?.delta?.message?.tool_plan || '';
    } else if (chat_completion_source === chat_completion_sources.DEEPSEEK) {
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '');
        }
        return data.choices?.[0]?.delta?.content || '';
    } else if (chat_completion_source === chat_completion_sources.XAI) {
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '');
        }
        return data.choices?.[0]?.delta?.content || '';
    } else if (chat_completion_source === chat_completion_sources.OPENROUTER) {
        const imageUrls = data?.choices?.[0]?.delta?.images?.filter(x => x.type === 'image_url')?.map(x => x?.image_url?.url) || [];
        if (Array.isArray(imageUrls) && imageUrls.length > 0) {
            state.images.push(...imageUrls.filter(isDataURL));
        }
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.reasoning)?.[0]?.delta?.reasoning || '');
        }
        // Extract thought signatures from OpenRouter streaming (reasoning_details in delta)
        const reasoningDetails = data?.choices?.[0]?.delta?.reasoning_details || [];
        reasoningDetails.forEach((detail) => {
            if (detail.type === 'reasoning.encrypted' && detail.data) {
                if (/^tool_/.test(detail.id)) {
                    state.toolSignatures[detail.id] = detail.data;
                } else {
                    state.signature = detail.data;
                }
            }
        });
        return data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    } else if ([chat_completion_sources.OPENAI, chat_completion_sources.OPENCODE, chat_completion_sources.CUSTOM, chat_completion_sources.POLLINATIONS, chat_completion_sources.AIMLAPI, chat_completion_sources.MOONSHOT, chat_completion_sources.COMETAPI, chat_completion_sources.ELECTRONHUB, chat_completion_sources.NANOGPT, chat_completion_sources.ZAI, chat_completion_sources.MINIMAX, chat_completion_sources.SILICONFLOW, chat_completion_sources.CHUTES, chat_completion_sources.WORKERS_AI, chat_completion_sources.FIREWORKS].includes(chat_completion_source)) {
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                data.choices?.filter(x => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                '';
        }
        return data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    } else if (chat_completion_source === chat_completion_sources.MISTRALAI) {
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.content?.[0]?.thinking)?.[0]?.delta?.content?.[0]?.thinking?.[0]?.text || '');
        }
        const content = data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
        return Array.isArray(content) ? content.map(x => x.text).filter(x => x).join('') : content;
    } else {
        return data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    }
}

/**
 * parseChatCompletionLogprobs converts the response data returned from a chat
 * completions-like source into an array of TokenLogprobs found in the response.
 * @param {Object} data - response data from a chat completions-like source
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseChatCompletionLogprobs(data) {
    if (!data) {
        return null;
    }

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.AIMLAPI:
            return Object.keys(data?.choices?.[0]?.logprobs ?? {}).includes('content')
                ? parseOpenAIChatLogprobs(data.choices[0]?.logprobs)
                : parseOpenAITextLogprobs(data.choices[0]?.logprobs);
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.OPENROUTER:
        case chat_completion_sources.AZURE_OPENAI:
        case chat_completion_sources.DEEPSEEK:
        case chat_completion_sources.XAI:
        case chat_completion_sources.CUSTOM:
        case chat_completion_sources.CHUTES:
            if (!data.choices?.length) {
                return null;
            }
            // OpenAI Text Completion API is treated as a chat completion source
            // by SillyTavern, hence its presence in this function.
            return textCompletionModels.includes(getChatCompletionModel())
                ? parseOpenAITextLogprobs(data.choices[0]?.logprobs)
                : parseOpenAIChatLogprobs(data.choices[0]?.logprobs);
        default:
        // implement other chat completion sources here
    }
    return null;
}

/**
 * parseOpenAIChatLogprobs receives a `logprobs` response from OpenAI's chat
 * completion API and converts into the structure used by the Token Probabilities
 * view.
 * @param {{content: { token: string, logprob: number, top_logprobs: { token: string, logprob: number }[] }[]}} logprobs
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseOpenAIChatLogprobs(logprobs) {
    const { content } = logprobs ?? {};

    if (!Array.isArray(content)) {
        return null;
    }

    /** @type {(x: { token: string, logprob: number }) => [string, number]} */
    const toTuple = (x) => [x.token, x.logprob];

    return content.map(({ token, logprob, top_logprobs = [] }) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        const chosenTopToken = top_logprobs.some((top) => token === top.token);
        /** @type {import('./logprobs.js').Candidate[]} */
        const topLogprobs = chosenTopToken
            ? top_logprobs.map(toTuple)
            : [...top_logprobs.map(toTuple), [token, logprob]];
        return { token, topLogprobs };
    });
}

/**
 * parseOpenAITextLogprobs receives a `logprobs` response from OpenAI's text
 * completion API and converts into the structure used by the Token Probabilities
 * view.
 * @param {{tokens: string[], token_logprobs: number[], top_logprobs: { token: string, logprob: number }[][]}} logprobs
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseOpenAITextLogprobs(logprobs) {
    const { tokens, token_logprobs, top_logprobs } = logprobs ?? {};

    if (!Array.isArray(tokens)) {
        return null;
    }

    return tokens.map((token, i) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        /** @type {any[]} */
        const topLogprobs = top_logprobs[i] ? Object.entries(top_logprobs[i]) : [];
        const chosenTopToken = topLogprobs.some(([topToken]) => token === topToken);
        if (!chosenTopToken) {
            topLogprobs.push([token, token_logprobs[i]]);
        }
        return { token, topLogprobs };
    });
}

async function calculateLogitBias() {
    const body = JSON.stringify(oai_settings.bias_presets[oai_settings.bias_preset_selected]);
    let result = {};

    try {
        const reply = await fetch(`/api/backends/chat-completions/bias?model=${getTokenizerModel()}`, {
            method: 'POST',
            headers: getRequestHeaders(),
            body,
        });

        result = await reply.json();
    }
    catch (err) {
        result = {};
        console.error(err);
    }
    return result;
}

class TokenHandler {
    /**
     * @param {(messages: object[]) => Promise<number[]>} countMessagesAsync Counts each message apart from the others,
     * all in one request, in order.
     */
    constructor(countMessagesAsync) {
        this.countMessagesAsync = countMessagesAsync;
        this.counts = {
            'start_chat': 0,
            'prompt': 0,
            'bias': 0,
            'nudge': 0,
            'jailbreak': 0,
            'impersonate': 0,
            'examples': 0,
            'conversation': 0,
        };
    }

    getCounts() {
        return this.counts;
    }

    resetCounts() {
        Object.keys(this.counts).forEach((key) => this.counts[key] = 0);
    }

    setCounts(counts) {
        this.counts = counts;
    }

    uncount(value, type) {
        this.counts[type] -= value;
    }

    /**
     * Count tokens for a message or messages, as one conversation.
     * @param {object|any[]} messages Messages to count tokens for
     * @param {boolean} [full] Count full tokens
     * @param {string} [type] Identifier for the token count
     * @returns {Promise<number>} The token count
     */
    async countAsync(messages, full, type) {
        const counts = await this.countMessagesAsync(Array.isArray(messages) ? messages : [messages]);
        const token_count = getOpenAIConversationTokenCount(counts, full);
        this.counts[type] += token_count;

        return token_count;
    }

    /**
     * Counts each message as `countAsync` counts it alone, all in one request.
     * @param {object[]} messages Messages to count
     * @returns {Promise<number[]>} Each message's token count, in order
     */
    async countEachAsync(messages) {
        const counts = await this.countMessagesAsync(messages);
        return counts.map(count => getOpenAIConversationTokenCount([count]));
    }

    getTokensForIdentifier(identifier) {
        return this.counts[identifier] ?? 0;
    }

    getTotal() {
        return Object.values(this.counts).reduce((a, b) => a + (isNaN(b) ? 0 : b), 0);
    }

    log() {
        console.table({ ...this.counts, 'total': this.getTotal() });
    }
}


const tokenHandler = new TokenHandler(countOpenAIMessageTokensBatchAsync);

// Thrown by ChatCompletion when a requested prompt couldn't be found.
class IdentifierNotFoundError extends Error {
    constructor(identifier) {
        super(`Identifier ${identifier} not found.`);
        this.name = 'IdentifierNotFoundError';
    }
}

// Thrown by ChatCompletion when the token budget is unexpectedly exceeded
class TokenBudgetExceededError extends Error {
    constructor(identifier = '') {
        super(`Token budged exceeded. Message: ${identifier}`);
        this.name = 'TokenBudgetExceeded';
    }
}

// Thrown when a character name is invalid
class InvalidCharacterNameError extends Error {
    constructor(identifier = '') {
        super(`Invalid character name. Message: ${identifier}`);
        this.name = 'InvalidCharacterName';
    }
}

/**
 * Used for creating, managing, and interacting with a specific message object.
 */
class Message {
    static tokensPerImage = 85;

    /** @type {number} */
    tokens;
    /** @type {string} */
    identifier;
    /** @type {string} */
    role;
    /** @type {string|any[]} */
    content;
    /** @type {string} */
    name;
    /** @type {object} */
    tool_call = null;
    /** @type {string?} */
    signature = null;
    /** @type {string?} */
    reasoning = null;
    /** @type {any?} */
    native = null;
    /** @type {string?} */
    reasoningContent = null;
    /** Canonical history is carried through layout without a provider-format round trip. */
    agentMessage = null;
    /** @type {Record<string, unknown>|null} */
    fields = null;
    /** @type {PromptPiece[]|null} */
    pieces = null;

    /**
     * @constructor
     * @param {string} role - The role of the entity creating the message.
     * @param {string} content - The actual content of the message.
     * @param {string} identifier - A unique identifier for the message.
     * @private Builds the message without counting it: use createAsync, or count built messages with countAllAsync.
     */
    constructor(role, content, identifier) {
        this.identifier = identifier;
        this.role = role;
        this.content = content;

        if (!this.role) {
            console.log(`Message role not set, defaulting to 'system' for identifier '${this.identifier}'`);
            this.role = 'system';
        }

        this.tokens = 0;
    }

    /**
     * Create a new Message instance.
     * @param {string} role
     * @param {string} content
     * @param {string} identifier
     * @returns {Promise<Message>} Message instance
     */
    static async createAsync(role, content, identifier, messageTokenHandler = tokenHandler) {
        const message = new Message(role, content, identifier);
        await Message.countAllAsync([message], messageTokenHandler);
        return message;
    }

    /**
     * Count pieces in the message batch; attribution must not add tokenizer round trips.
     * @param {Message[]} messages
     * @param {TokenHandler} messageTokenHandler
     * @returns {Promise<void>}
     */
    static async countAllAsync(messages, messageTokenHandler = tokenHandler) {
        const counted = messages.filter(message => message.#hasTokens());
        const pieces = counted.flatMap(message => message.pieces?.length > 1
            ? message.pieces.map(piece => ({ piece, role: message.role }))
            : []);
        const tokens = await messageTokenHandler.countEachAsync([
            ...counted.map(message => message.#countedMessage()),
            ...pieces.map(({ piece, role }) => ({ role, content: piece.text })),
        ]);
        counted.forEach((message, index) => {
            message.tokens = tokens[index];
        });
        pieces.forEach(({ piece }, index) => {
            piece.tokens = tokens[counted.length + index];
        });
    }

    /**
     * Whether the message has anything its tokens count: fields, a name, tool calls or text.
     * @returns {boolean}
     */
    #hasTokens() {
        return Boolean(this.fields || this.name || this.tool_calls)
            || (typeof this.content === 'string' && this.content.length > 0);
    }

    /**
     * The chat message the message's tokens count. Tool calls carry their reasoning; media are counted where they
     * are added.
     * @returns {object}
     */
    #countedMessage() {
        if (this.fields) {
            return this.toChatMessage();
        }
        return {
            role: this.role,
            content: this.content,
            ...(this.name ? { name: this.name } : {}),
            ...(this.tool_calls ? {
                tool_calls: JSON.stringify(this.tool_calls),
                ...(this.reasoning ? { reasoning: this.reasoning } : {}),
                ...(this.reasoningContent ? { reasoning_content: this.reasoningContent } : {}),
            } : {}),
        };
    }

    static fromAgentMessage(agentMessage, identifier) {
        const message = new Message(agentMessage.role, '', identifier);
        message.agentMessage = agentMessage;
        message.pieces = [{ type: 'chat' }];
        return message;
    }

    isSendable() {
        return Boolean(this.agentMessage || this.content || this.tool_calls || this.reasoningContent || this.fields || this.role === 'tool');
    }

    /**
     * Entry tool_call_id must override the prompt identifier.
     * @returns {object}
     */
    toChatMessage() {
        if (this.agentMessage) {
            return this.agentMessage;
        }
        return {
            role: this.role,
            content: this.content,
            ...(this.identifier === AGENT_SYSTEM_PROMPT_IDENTIFIER && { _tauritavern_prompt_component: AGENT_SYSTEM_PROMPT_IDENTIFIER }),
            ...(this.name && { name: this.name }),
            ...(this.tool_calls && { tool_calls: this.tool_calls }),
            ...(this.role === 'tool' && { tool_call_id: this.identifier }),
            ...(this.signature && { signature: this.signature }),
            ...(this.reasoning && { reasoning: this.reasoning }),
            ...(this.native && { native: this.native }),
            ...(this.reasoningContent && { reasoning_content: this.reasoningContent }),
            ...this.fields,
        };
    }

    /**
     * Reconstruct the message from a tool invocation.
     * @param {import('./tool-calling.js').ToolInvocation[]} invocations - The tool invocations to reconstruct the message from.
     * @param {boolean} includeSignature Whether to include the signature in the tool calls.
     * @param {boolean} includeReasoning Whether to include plaintext reasoning fallback.
     * @param {TokenHandler} messageTokenHandler Token handler for the active prompt assembly runtime.
     * @returns {Promise<void>}
     */
    async setToolCalls(invocations, includeSignature, includeReasoning = false, messageTokenHandler = tokenHandler) {
        this.tool_calls = invocations.map(i => ({
            id: i.id,
            type: 'function',
            function: {
                arguments: i.parameters,
                name: i.name,
            },
            ...(includeSignature && i.signature ? { signature: i.signature } : {}),
            ...(Object.hasOwn(i, 'extra_content') ? { extra_content: i.extra_content } : {}),
        }));
        const fallbackReasoning = invocations.find(i => typeof i.reasoning === 'string' && i.reasoning.length > 0)?.reasoning || null;
        this.reasoning = includeReasoning ? fallbackReasoning : null;
        await Message.countAllAsync([this], messageTokenHandler);
    }

    /**
     * Add a name to the message.
     * @param {string} name Name to set for the message.
     * @returns {Promise<void>}
     */
    async setName(name, messageTokenHandler = tokenHandler) {
        this.name = name;
        await Message.countAllAsync([this], messageTokenHandler);
    }

    /**
     * Ensures the content is an array. If it's a string, converts it to an array with a single text object.
     * @returns {any[]} Content as an array
     */
    ensureContentIsArray() {
        const textContent = this.content;
        if (!Array.isArray(this.content)) {
            this.content = [];
            if (typeof textContent === 'string') {
                this.content.push({ type: 'text', text: textContent });
            }
        }
        return this.content;
    }

    /**
     * Adds an image to the message.
     * @param {string} image Image URL or Data URL.
     * @returns {Promise<void>}
     */
    async addImage(image, settings = oai_settings) {
        this.content = this.ensureContentIsArray();
        const isDataUrl = isDataURL(image);
        if (!isDataUrl) {
            try {
                const response = await fetch(image);
                if (!response.ok) throw new Error('Failed to fetch image');
                const blob = await response.blob();
                image = await getBase64Async(blob);
            } catch (error) {
                console.error('Image adding skipped', error);
                return;
            }
        }

        image = await this.compressImage(image, settings);

        const quality = settings.inline_image_quality || default_settings.inline_image_quality;
        this.content.push({ type: 'image_url', image_url: { 'url': image, 'detail': quality } });

        try {
            const tokens = await this.getImageTokenCost(image, quality);
            this.tokens += tokens;
        } catch (error) {
            this.tokens += Message.tokensPerImage;
            console.error('Failed to get image token cost', error);
        }
    }

    /**
     * Adds a video to the message.
     * @param {string} video Video URL or Data URL.
     * @returns {Promise<void>}
     */
    async addVideo(video, settings = oai_settings) {
        this.content = this.ensureContentIsArray();
        const isDataUrl = isDataURL(video);
        if (!isDataUrl) {
            try {
                const response = await fetch(video);
                if (!response.ok) throw new Error('Failed to fetch video');
                const blob = await response.blob();
                video = await getBase64Async(blob);
            } catch (error) {
                console.error('Video adding skipped', error);
                return;
            }
        }

        // Note: No compression for videos (unlike images)
        const quality = settings.inline_image_quality || default_settings.inline_image_quality;
        this.content.push({ type: 'video_url', video_url: { 'url': video, 'detail': quality } });

        try {
            // Using Gemini calculation (263 tokens per second)
            const duration = await getVideoDurationFromDataURL(video);
            this.tokens += 263 * Math.ceil(duration);
        } catch (error) {
            // Convservative estimate for video token cost without knowing duration
            this.tokens += 263 * 40; // ~40 second video (60 seconds max)
            console.error('Failed to get video token cost', error);
        }
    }

    /**
     * Adds a audio to the message.
     * @param {string} audio Audio URL or Data URL.
     * @returns {Promise<void>}
     */
    async addAudio(audio) {
        this.content = this.ensureContentIsArray();
        const isDataUrl = isDataURL(audio);
        if (!isDataUrl) {
            try {
                const response = await fetch(audio);
                if (!response.ok) throw new Error('Failed to fetch audio');
                const blob = await response.blob();
                audio = await getBase64Async(blob);
            } catch (error) {
                console.error('Audio adding skipped', error);
                return;
            }
        }

        this.content.push({ type: 'audio_url', audio_url: { 'url': audio } });

        try {
            // Using Gemini calculation (32 tokens per second)
            const duration = await getAudioDurationFromDataURL(audio);
            this.tokens += 32 * Math.ceil(duration);
        } catch (error) {
            // Estimate for audio token cost without knowing duration
            const tokens = 32 * 300; // ~5 minute audio
            this.tokens += tokens;
            console.error('Failed to get audio token cost', error);
        }
    }

    /**
     * Compress an image if it exceeds the size threshold for the current chat completion source.
     * @param {string} image Data URL of the image.
     * @returns {Promise<string>} Compressed image as a Data URL.
     */
    async compressImage(image, settings = oai_settings) {
        const compressImageSources = [
            chat_completion_sources.OPENROUTER,
            chat_completion_sources.MAKERSUITE,
            chat_completion_sources.MISTRALAI,
            chat_completion_sources.VERTEXAI,
        ];
        const sizeThreshold = 2 * 1024 * 1024;
        const dataSize = image.length * 0.75;
        const safeMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
        const mimeType = image?.split(';')?.[0]?.split(':')?.[1];
        if (compressImageSources.includes(settings.chat_completion_source) && dataSize > sizeThreshold) {
            const maxSide = 2048;
            image = await createThumbnail(image, maxSide, maxSide);
        } else if (!safeMimeTypes.includes(mimeType)) {
            image = await createThumbnail(image, null, null);
        }
        return image;
    }

    /**
     * Get the token cost of an image.
     * @param {string} dataUrl Data URL of the image.
     * @param {string} quality String representing the quality of the image. Can be 'low', 'auto', or 'high'.
     * @returns {Promise<number>} The token cost of the image.
     */
    async getImageTokenCost(dataUrl, quality) {
        if (quality === 'low') {
            return Message.tokensPerImage;
        }

        const size = await getImageSizeFromDataURL(dataUrl);

        // If the image is small enough, we can use the low quality token cost
        if (quality === 'auto' && size.width <= 512 && size.height <= 512) {
            return Message.tokensPerImage;
        }

        /*
        * Images are first scaled to fit within a 2048 x 2048 square, maintaining their aspect ratio.
        * Then, they are scaled such that the shortest side of the image is 768px long.
        * Finally, we count how many 512px squares the image consists of.
        * Each of those squares costs 170 tokens. Another 85 tokens are always added to the final total.
        * https://platform.openai.com/docs/guides/vision/calculating-costs
        */

        const scale = 2048 / Math.min(size.width, size.height);
        const scaledWidth = Math.round(size.width * scale);
        const scaledHeight = Math.round(size.height * scale);

        const finalScale = 768 / Math.min(scaledWidth, scaledHeight);
        const finalWidth = Math.round(scaledWidth * finalScale);
        const finalHeight = Math.round(scaledHeight * finalScale);

        const squares = Math.ceil(finalWidth / 512) * Math.ceil(finalHeight / 512);
        const tokens = squares * 170 + 85;
        return tokens;
    }

    /**
     * Create a new Message instance from a prompt asynchronously.
     * @static
     * @param {Object} prompt - The prompt object.
     * @returns {Promise<Message>} A new instance of Message.
     */
    static async fromPromptAsync(prompt, messageTokenHandler = tokenHandler) {
        const message = Message.fromPrompt(prompt);
        await Message.countAllAsync([message], messageTokenHandler);
        return message;
    }

    /**
     * Builds a message from a prompt without counting it.
     * @param {Object} prompt - The prompt object.
     * @returns {Message} A new instance of Message.
     */
    static fromPrompt(prompt) {
        const message = new Message(prompt.role, prompt.content, prompt.identifier);
        if (prompt.fields) {
            message.fields = prompt.fields;
        }
        message.pieces = [promptPiece(prompt)];
        return message;
    }

    /**
     * Returns the number of tokens in the message.
     * @returns {number} Number of tokens in the message.
     */
    getTokens() { return this.tokens; }
}

/**
 * Used for creating, managing, and interacting with a collection of Message instances.
 *
 * @class MessageCollection
 */
class MessageCollection {
    collection = [];
    identifier;

    /**
     * @constructor
     * @param {string} identifier - A unique identifier for the MessageCollection.
     * @param {...Object} items - An array of Message or MessageCollection instances to be added to the collection.
     */
    constructor(identifier, ...items) {
        for (let item of items) {
            if (!(item instanceof Message || item instanceof MessageCollection)) {
                throw new Error('Only Message and MessageCollection instances can be added to MessageCollection');
            }
        }

        this.collection.push(...items);
        this.identifier = identifier;
    }

    /**
     * Get chat in the format of {role, name, content, tool_calls}.
     * @returns {Array} Array of objects with role, name, and content properties.
     */
    getChat() {
        return this.collection
            .filter(message => message.isSendable())
            .map(message => message.toChatMessage());
    }

    /**
     * Method to get the collection of messages.
     * @returns {Array} The collection of Message instances.
     */
    getCollection() {
        return this.collection;
    }

    /**
     * Add a new item to the collection.
     * @param {Object} item - The Message or MessageCollection instance to be added.
     */
    add(item) {
        this.collection.push(item);
    }

    /**
     * Get an item from the collection by its identifier.
     * @param {string} identifier - The identifier of the item to be found.
     * @returns {Object} The found item, or undefined if no item was found.
     */
    getItemByIdentifier(identifier) {
        return this.collection.find(item => item?.identifier === identifier);
    }

    /**
     * Check if an item with the given identifier exists in the collection.
     * @param {string} identifier - The identifier to check.
     * @returns {boolean} True if an item with the given identifier exists, false otherwise.
     */
    hasItemWithIdentifier(identifier) {
        return this.collection.some(message => message.identifier === identifier);
    }

    /**
     * Get the total number of tokens in the collection.
     * @returns {number} The total number of tokens.
     */
    getTokens() {
        return this.collection.reduce((tokens, message) => tokens + message.getTokens(), 0);
    }

    /**
     * Combines message collections into a single collection.
     * @returns {Message[]} The collection of messages flattened into a single array.
     */
    flatten() {
        return this.collection.reduce((acc, message) => {
            if (message instanceof MessageCollection) {
                acc.push(...message.flatten());
            } else {
                acc.push(message);
            }
            return acc;
        }, []);
    }
}

/**
 * OpenAI API chat completion representation
 * const map = [{identifier: 'example', message: {role: 'system', content: 'exampleContent'}}, ...];
 *
 * This class creates a chat context that can be sent to Open AI's api
 * Includes message management and token budgeting.
 *
 * @see https://platform.openai.com/docs/guides/gpt/chat-completions-api
 *
 */
export class ChatCompletion {
    /**
     * Combines consecutive system messages into one if they have no name attached.
     * @returns {Promise<void>}
     */
    async squashSystemMessages(messageTokenHandler = tokenHandler) {
        const excludeList = ['newMainChat', 'newChat', 'groupNudge', AGENT_SYSTEM_PROMPT_IDENTIFIER];

        let lastMessage = null;
        let squashedMessages = [];
        const merged = new Set();

        for (let message of this.messages.flatten()) {
            // Force exclude empty messages
            if (message.role === 'system' && !message.isSendable()) {
                continue;
            }

            const shouldSquash = (message) => {
                return !message.agentMessage && !message.fields && !excludeList.includes(message.identifier) && message.role === 'system' && !message.name;
            };

            if (shouldSquash(message)) {
                if (lastMessage && shouldSquash(lastMessage)) {
                    // Prompt Manager still holds the originals.
                    if (!merged.has(lastMessage)) {
                        lastMessage = Object.assign(new Message(lastMessage.role, lastMessage.content, lastMessage.identifier), lastMessage, { pieces: null });
                        squashedMessages[squashedMessages.length - 1] = lastMessage;
                        merged.add(lastMessage);
                    }
                    lastMessage.content += '\n' + message.content;
                }
                else {
                    squashedMessages.push(message);
                    lastMessage = message;
                }
            }
            else {
                squashedMessages.push(message);
                lastMessage = message;
            }
        }

        await Message.countAllAsync([...merged], messageTokenHandler);
        this.messages = new MessageCollection('root', ...squashedMessages);
    }

    /**
     * Initializes a new instance of ChatCompletion.
     * Sets up the initial token budget and a new message collection.
     */
    constructor() {
        this.tokenBudget = 0;
        this.messages = new MessageCollection('root');
        this.loggingEnabled = false;
        this.overriddenPrompts = [];
    }

    /**
     * Retrieves all messages.
     *
     * @returns {MessageCollection} The MessageCollection instance holding all messages.
     */
    getMessages() {
        return this.messages;
    }

    /**
     * Calculates and sets the token budget based on context and response.
     *
     * @param {number} context - Number of tokens in the context.
     * @param {number} response - Number of tokens in the response.
     */
    setTokenBudget(context, response) {
        this.log(`Prompt tokens: ${context}`);
        this.log(`Completion tokens: ${response}`);

        this.tokenBudget = context - response;

        this.log(`Token budget: ${this.tokenBudget}`);
    }

    /**
     * Adds a message or message collection to the collection.
     *
     * @param {Message|MessageCollection} collection - The message or message collection to add.
     * @param {number|null} position - The position at which to add the collection.
     * @returns {ChatCompletion} The current instance for chaining.
     */
    add(collection, position = null) {
        this.validateMessageCollection(collection);
        this.checkTokenBudget(collection, collection.identifier);

        if (null !== position && -1 !== position) {
            this.messages.collection[position] = collection;
        } else {
            this.messages.collection.push(collection);
        }

        this.decreaseTokenBudgetBy(collection.getTokens());

        this.log(`Added ${collection.identifier}. Remaining tokens: ${this.tokenBudget}`);

        return this;
    }

    /**
     * Inserts a message at the start of the specified collection.
     *
     * @param {Message} message - The message to insert.
     * @param {string} identifier - The identifier of the collection where to insert the message.
     */
    insertAtStart(message, identifier) {
        this.insert(message, identifier, 'start');
    }

    /**
     * Inserts a message at the end of the specified collection.
     *
     * @param {Message} message - The message to insert.
     * @param {string} identifier - The identifier of the collection where to insert the message.
     */
    insertAtEnd(message, identifier) {
        this.insert(message, identifier, 'end');
    }

    /**
     * Inserts a message at the specified position in the specified collection.
     *
     * @param {Message} message - The message to insert.
     * @param {string} identifier - The identifier of the collection where to insert the message.
     * @param {string|number} position - The position at which to insert the message ('start' or 'end').
     */
    insert(message, identifier, position = 'end') {
        this.validateMessage(message);
        this.checkTokenBudget(message, message.identifier);

        const index = this.findMessageIndex(identifier);
        if (message.isSendable()) {
            if ('start' === position) this.messages.collection[index].collection.unshift(message);
            else if ('end' === position) this.messages.collection[index].collection.push(message);
            else if (typeof position === 'number') this.messages.collection[index].collection.splice(position, 0, message);

            this.decreaseTokenBudgetBy(message.getTokens());

            this.log(`Inserted ${message.identifier} into ${identifier}. Remaining tokens: ${this.tokenBudget}`);
        }
    }

    /**
     * Remove the last item of the collection
     *
     * @param identifier
     */
    removeLastFrom(identifier) {
        const index = this.findMessageIndex(identifier);
        const message = this.messages.collection[index].collection.pop();

        if (!message) {
            this.log(`No message to remove from ${identifier}`);
            return;
        }

        this.increaseTokenBudgetBy(message.getTokens());

        this.log(`Removed ${message.identifier} from ${identifier}. Remaining tokens: ${this.tokenBudget}`);
    }

    /**
     * Checks if the token budget can afford the tokens of the specified message.
     *
     * @param {Message|MessageCollection} message - The message to check for affordability.
     * @returns {boolean} True if the budget can afford the message, false otherwise.
     */
    canAfford(message) {
        return 0 <= this.tokenBudget - message.getTokens();
    }

    /**
     * Checks if the token budget can afford the tokens of all the specified messages.
     * @param {Message[]} messages - The messages to check for affordability.
     * @returns {boolean} True if the budget can afford all the messages, false otherwise.
     */
    canAffordAll(messages) {
        return 0 <= this.tokenBudget - messages.reduce((total, message) => total + message.getTokens(), 0);
    }

    /**
     * Checks if a message with the specified identifier exists in the collection.
     *
     * @param {string} identifier - The identifier to check for existence.
     * @returns {boolean} True if a message with the specified identifier exists, false otherwise.
     */
    has(identifier) {
        return this.messages.hasItemWithIdentifier(identifier);
    }

    /**
     * Retrieves the total number of tokens in the collection.
     *
     * @returns {number} The total number of tokens.
     */
    getTotalTokenCount() {
        return this.messages.getTokens();
    }

    /**
     * Retrieves the chat as a flattened array of messages.
     *
     * @returns {Array} The chat messages.
     */
    getChat() {
        const chat = [];
        for (let item of this.messages.collection) {
            if (item instanceof MessageCollection) {
                chat.push(...item.getChat());
            } else if (item instanceof Message && item.isSendable()) {
                chat.push(item.toChatMessage());
            } else {
                this.log(`Skipping invalid or empty message in collection: ${JSON.stringify(item)}`);
            }
        }
        return chat;
    }

    /**
     * Logs an output message to the console if logging is enabled.
     *
     * @param {string} output - The output message to log.
     */
    log(output) {
        if (this.loggingEnabled) console.log('[ChatCompletion] ' + output);
    }

    /**
     * Enables logging of output messages to the console.
     */
    enableLogging() {
        this.loggingEnabled = true;
    }

    /**
     * Disables logging of output messages to the console.
     */
    disableLogging() {
        this.loggingEnabled = false;
    }

    /**
     * Validates if the given argument is an instance of MessageCollection.
     * Throws an error if the validation fails.
     *
     * @param {MessageCollection|Message} collection - The collection to validate.
     */
    validateMessageCollection(collection) {
        if (!(collection instanceof MessageCollection)) {
            console.log(collection);
            throw new Error('Argument must be an instance of MessageCollection');
        }
    }

    /**
     * Validates if the given argument is an instance of Message.
     * Throws an error if the validation fails.
     *
     * @param {Message} message - The message to validate.
     */
    validateMessage(message) {
        if (!(message instanceof Message)) {
            console.log(message);
            throw new Error('Argument must be an instance of Message');
        }
    }

    /**
     * Checks if the token budget can afford the tokens of the given message.
     * Throws an error if the budget can't afford the message.
     *
     * @param {Message|MessageCollection} message - The message to check.
     * @param {string} identifier - The identifier of the message.
     */
    checkTokenBudget(message, identifier) {
        if (!this.canAfford(message)) {
            throw new TokenBudgetExceededError(identifier);
        }
    }

    /**
     * Reserves the tokens required by the given message from the token budget.
     *
     * @param {Message|MessageCollection|number} message - The message whose tokens to reserve.
     */
    reserveBudget(message) {
        const tokens = typeof message === 'number' ? message : message.getTokens();
        this.decreaseTokenBudgetBy(tokens);
    }

    /**
     * Frees up the tokens used by the given message from the token budget.
     *
     * @param {Message|MessageCollection} message - The message whose tokens to free.
     */
    freeBudget(message) { this.increaseTokenBudgetBy(message.getTokens()); }

    /**
     * Increases the token budget by the given number of tokens.
     * This function should be used sparingly, per design the completion should be able to work with its initial budget.
     *
     * @param {number} tokens - The number of tokens to increase the budget by.
     */
    increaseTokenBudgetBy(tokens) {
        this.tokenBudget += tokens;
    }

    /**
     * Decreases the token budget by the given number of tokens.
     * This function should be used sparingly, per design the completion should be able to work with its initial budget.
     *
     * @param {number} tokens - The number of tokens to decrease the budget by.
     */
    decreaseTokenBudgetBy(tokens) {
        this.tokenBudget -= tokens;
    }

    /**
     * Finds the index of a message in the collection by its identifier.
     * Throws an error if a message with the given identifier is not found.
     *
     * @param {string} identifier - The identifier of the message to find.
     * @returns {number} The index of the message in the collection.
     */
    findMessageIndex(identifier) {
        const index = this.messages.collection.findIndex(item => item?.identifier === identifier);
        if (index < 0) {
            throw new IdentifierNotFoundError(identifier);
        }
        return index;
    }

    /**
     * Sets the list of overridden prompts.
     * @param {string[]} list A list of prompts that were overridden.
     */
    setOverriddenPrompts(list) {
        this.overriddenPrompts = list;
    }

    getOverriddenPrompts() {
        return this.overriddenPrompts ?? [];
    }
}

/**
 * Migrate old Chat Completion settings to new format.
 * @param {ChatCompletionSettings} settings Settings to migrate
 * @returns {boolean} True if settings were changed
 */
function migrateChatCompletionSettings(settings) {
    let changed = false;
    for (const key of ['strip_old_tool_calls', 'claude_fast_mode']) {
        if (settings[key] === undefined) {
            settings[key] = false;
            changed = true;
        }
    }
    const migrateMap = [
        { oldKey: 'names_in_completion', oldValue: true, newKey: 'names_behavior', newValue: character_names_behavior.COMPLETION },
        { oldKey: 'chat_completion_source', oldValue: 'palm', newKey: 'chat_completion_source', newValue: chat_completion_sources.MAKERSUITE },
        { oldKey: 'custom_prompt_post_processing', oldValue: custom_prompt_post_processing_types.CLAUDE, newKey: 'custom_prompt_post_processing', newValue: custom_prompt_post_processing_types.MERGE },
        { oldKey: 'ai21_model', oldValue: /^j2-/, newKey: 'ai21_model', newValue: 'jamba-large' },
        { oldKey: 'google_model', oldValue: 'gemini-3.1-flash-lite-preview', newKey: 'google_model', newValue: 'gemini-3.1-flash-lite' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3.1-flash-lite-preview', newKey: 'vertexai_model', newValue: 'gemini-3.1-flash-lite' },
        { oldKey: 'google_model', oldValue: 'gemini-3.1-flash-image-preview', newKey: 'google_model', newValue: 'gemini-3.1-flash-image' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3.1-flash-image-preview', newKey: 'vertexai_model', newValue: 'gemini-3.1-flash-image' },
        { oldKey: 'google_model', oldValue: 'gemini-3-pro-image-preview', newKey: 'google_model', newValue: 'gemini-3-pro-image' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3-pro-image-preview', newKey: 'vertexai_model', newValue: 'gemini-3-pro-image' },
        { oldKey: 'image_inlining', oldValue: false, newKey: 'media_inlining', newValue: false },
        { oldKey: 'image_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'video_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'audio_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'claude_use_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'use_makersuite_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'mistralai_model', oldValue: /^(mistral-medium|mistral-small)$/, newKey: 'mistralai_model', newValue: (settings.mistralai_model + '-latest') },
    ];

    for (const migration of migrateMap) {
        if (Object.hasOwn(settings, migration.oldKey)) {
            const shouldMigrate = migration.oldValue instanceof RegExp
                ? migration.oldValue.test(settings[migration.oldKey])
                : settings[migration.oldKey] === migration.oldValue;
            if (shouldMigrate) {
                settings[migration.newKey] = migration.newValue;
                changed = true;
            }
            if (migration.oldKey !== migration.newKey) {
                delete settings[migration.oldKey];
                changed = true;
            }
        }
    }

    if (migrateAdditionalParameters(settings)) {
        changed = true;
    }

    if (migrateCustomModels(settings)) {
        changed = true;
    }

    return changed;
}

function migrateCustomModels(settings) {
    const previous = JSON.stringify(settings.custom_models_by_source ?? null);

    if (settings.custom_models_by_source === undefined) {
        settings.custom_models_by_source = {};
    }

    normalizeKnownCustomModelsStore(settings);

    return previous !== JSON.stringify(settings.custom_models_by_source);
}

function migrateAdditionalParameters(settings) {
    let changed = false;

    if (settings.additional_parameters_by_source === undefined) {
        settings.additional_parameters_by_source = {};
        changed = true;
    }

    const store = getAdditionalParametersStore(settings);
    for (const key of Object.keys(store)) {
        store[key] = normalizeAdditionalParametersEntry(store[key]);
    }

    const currentVersion = Number(settings.additional_parameters_migration_version || 0);
    if (currentVersion >= additional_parameters_migration_version) {
        return changed;
    }

    const legacy = getLegacyAdditionalParameters(settings);
    const hasLegacyValues = Object.values(legacy).some(value => value.trim().length > 0);

    if (hasLegacyValues) {
        const sourceKey = getAdditionalParametersSourceKey(settings);
        const entry = getAdditionalParametersForSource(settings, sourceKey);

        for (const key of ['include_body', 'exclude_body', 'include_headers']) {
            if (!entry[key].trim() && legacy[key].trim()) {
                entry[key] = legacy[key];
                changed = true;
            }
        }
    }

    settings.additional_parameters_migration_version = additional_parameters_migration_version;
    changed = true;

    return changed;
}

function resolveChatCompletionSourceSelectValue(settings) {
    if (settings.chat_completion_source !== chat_completion_sources.CUSTOM) {
        return settings.chat_completion_source;
    }

    switch (settings.custom_api_format) {
        case custom_api_formats.OPENAI_RESPONSES:
            return custom_source_variants.OPENAI_RESPONSES;
        case custom_api_formats.CLAUDE_MESSAGES:
            return custom_source_variants.CLAUDE_MESSAGES;
        case custom_api_formats.GEMINI_INTERACTIONS:
            return custom_source_variants.GEMINI_INTERACTIONS;
        case custom_api_formats.GEMINI_GENERATE_CONTENT:
            return custom_source_variants.GEMINI_GENERATE_CONTENT;
        case custom_api_formats.OPENAI_COMPAT:
        default:
            return chat_completion_sources.CUSTOM;
    }
}

function syncChatCompletionSourceSelector() {
    const requested = resolveChatCompletionSourceSelectValue(oai_settings);
    const value = chatCompletionSources.resolve(requested);
    if (value !== requested) {
        applyChatCompletionSourceSelection(value);
    }
    $('#chat_completion_source').val(value);
    $('#chat_completion_source').find(`option[value="${CSS.escape(value)}"]`).prop('selected', true);
}

function updateCustomEndpointPreview() {
    const { suffix, url } = getCustomEndpointPreview({
        ...oai_settings,
        custom_url: $('#custom_api_url_text').val(),
    });
    $('#custom_endpoint_preview_suffix').text(suffix);
    $('#custom_endpoint_preview').text(url);
    const isGemini = isCustomGeminiGenerateContent();
    $('#custom_endpoint_version_hint').toggle(!isGemini);
    $('#custom_gemini_endpoint_hint').toggle(isGemini);
}

function applyChatCompletionSourceSelection(selection) {
    const rawSelection = String(selection || '').trim();

    switch (rawSelection) {
        case custom_source_variants.OPENAI_RESPONSES:
            oai_settings.chat_completion_source = chat_completion_sources.CUSTOM;
            oai_settings.custom_api_format = custom_api_formats.OPENAI_RESPONSES;
            return;
        case custom_source_variants.CLAUDE_MESSAGES:
            oai_settings.chat_completion_source = chat_completion_sources.CUSTOM;
            oai_settings.custom_api_format = custom_api_formats.CLAUDE_MESSAGES;
            return;
        case custom_source_variants.GEMINI_INTERACTIONS:
            oai_settings.chat_completion_source = chat_completion_sources.CUSTOM;
            oai_settings.custom_api_format = custom_api_formats.GEMINI_INTERACTIONS;
            return;
        case custom_source_variants.GEMINI_GENERATE_CONTENT:
            oai_settings.chat_completion_source = chat_completion_sources.CUSTOM;
            oai_settings.custom_api_format = custom_api_formats.GEMINI_GENERATE_CONTENT;
            return;
        case chat_completion_sources.CUSTOM:
            oai_settings.chat_completion_source = chat_completion_sources.CUSTOM;
            oai_settings.custom_api_format = custom_api_formats.OPENAI_COMPAT;
            return;
        default:
            oai_settings.chat_completion_source = rawSelection;
    }
}

/**
 * Load OpenAI settings from backend data
 * @param {any} data Settings data from backend
 * @param {ChatCompletionSettings} settings Saved settings from backend
 */
function loadOpenAISettings(data, settings) {
    openai_setting_names = data.openai_setting_names;
    openai_settings = data.openai_settings;
    openai_settings.forEach(function (item, i) {
        openai_settings[i] = JSON.parse(item);
    });

    $('#settings_preset_openai').empty();
    const settingNames = {};
    openai_setting_names.forEach(function (item, i) {
        settingNames[item] = i;
        const option = document.createElement('option');
        option.value = i;
        option.text = item;
        $('#settings_preset_openai').append(option);

    });
    openai_setting_names = settingNames;

    const settingsMigrated = migrateChatCompletionSettings(settings);

    for (const key of Object.keys(default_settings)) {
        oai_settings[key] = settings[key] ?? default_settings[key];
        const settingToUpdate = Object.values(settingsToUpdate).find(([_, k]) => k === key);
        if (settingToUpdate) {
            const [selector] = settingToUpdate;
            const $element = $(selector);

            if ($element.length === 0) {
                continue;
            }

            if ($element.is('input[type="checkbox"]')) {
                $element.prop('checked', oai_settings[key]);
            } else if ($element.is('select')) {
                $element.val(oai_settings[key]);
                $element.find(`option[value="${CSS.escape(oai_settings[key])}"]`).prop('selected', true);
            } else {
                $element.val(oai_settings[key]);
                if ($element.is('input[type="range"]')) {
                    const id = $element.attr('id');
                    const $counter = $(`input[type="number"][data-for="${id}"]`);
                    if ($counter.length > 0) {
                        $counter.val(Number(oai_settings[key]));
                    }
                }
            }
        }
    }

    $(`#settings_preset_openai option[value="${openai_setting_names[oai_settings.preset_settings_openai]}"]`).prop('selected', true);
    $('#bind_preset_to_connection').prop('checked', oai_settings.bind_preset_to_connection);
    $('#openai_external_category').toggle(oai_settings.show_external_models);
    $('.reverse_proxy_warning').toggle(oai_settings.reverse_proxy !== '');
    $('#aws_bedrock_custom_template_section').toggleClass('displayNone', !oai_settings.aws_bedrock_use_custom_template);

    // Don't display Service Account JSON in textarea - it's stored in backend secrets
    $('#vertexai_service_account_json').val('');
    updateVertexAIServiceAccountStatus();

    $('#openai_logit_bias_preset').empty();
    for (const preset of Object.keys(oai_settings.bias_presets)) {
        // Backfill missing IDs
        if (Array.isArray(oai_settings.bias_presets[preset])) {
            oai_settings.bias_presets[preset].forEach((bias) => {
                if (bias && !bias.id) {
                    bias.id = uuidv4();
                }
            });
        }
        const option = document.createElement('option');
        option.innerText = preset;
        option.value = preset;
        option.selected = preset === oai_settings.bias_preset_selected;
        $('#openai_logit_bias_preset').append(option);
    }
    $('#openai_logit_bias_preset').trigger('change');

    setNamesBehaviorControls();
    setContinuePostfixControls();
    setToolReasoningControls();
    ToolManager.RECURSE_LIMIT = oai_settings.tool_call_recurse_limit;

    applySavedModelProviders('#openrouter_providers_chat', oai_settings.openrouter_providers);
    $('#openrouter_quantizations_chat').trigger('change');
    applySavedModelProviders('#nanogpt_provider', [oai_settings.nanogpt_provider]);
    syncChatCompletionSourceSelector();
    applyCustomModelOptionsToAllSources();
    $('#chat_completion_source').trigger('change');
    updateCustomEndpointPreview();

    if (settingsMigrated) {
        saveSettingsDebounced();
    }
}

function setNamesBehaviorControls() {
    switch (oai_settings.names_behavior) {
        case character_names_behavior.NONE:
            $('#character_names_none').prop('checked', true);
            break;
        case character_names_behavior.DEFAULT:
            $('#character_names_default').prop('checked', true);
            break;
        case character_names_behavior.COMPLETION:
            $('#character_names_completion').prop('checked', true);
            break;
        case character_names_behavior.CONTENT:
            $('#character_names_content').prop('checked', true);
            break;
    }

    const checkedItemText = $('input[name="character_names"]:checked ~ span').text().trim();
    $('#character_names_display').text(checkedItemText);
}

function setContinuePostfixControls() {
    switch (oai_settings.continue_postfix) {
        case continue_postfix_types.NONE:
            $('#continue_postfix_none').prop('checked', true);
            break;
        case continue_postfix_types.SPACE:
            $('#continue_postfix_space').prop('checked', true);
            break;
        case continue_postfix_types.NEWLINE:
            $('#continue_postfix_newline').prop('checked', true);
            break;
        case continue_postfix_types.DOUBLE_NEWLINE:
            $('#continue_postfix_double_newline').prop('checked', true);
            break;
        default:
            // Prevent preset value abuse
            oai_settings.continue_postfix = continue_postfix_types.SPACE;
            $('#continue_postfix_space').prop('checked', true);
            break;
    }

    $('#continue_postfix').val(oai_settings.continue_postfix);
    const checkedItemText = $('input[name="continue_postfix"]:checked ~ span').text().trim();
    $('#continue_postfix_display').text(checkedItemText);
}

function setToolReasoningControls() {
    const isEnabled = oai_settings.show_thoughts;
    $('#tool_reasoning_mode').prop('disabled', !isEnabled);
    $('#openrouter_interleaved_thinking_disabled_hint').toggle(!isEnabled);
}

async function getStatusOpen() {
    if (isConnectionValidationSuspended()) {
        return resultCheckStatus();
    }

    const noValidateSources = [
        chat_completion_sources.CLAUDE,
        chat_completion_sources.AI21,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.PERPLEXITY,
        chat_completion_sources.ZAI,
        chat_completion_sources.MINIMAX,
    ];
    if (noValidateSources.includes(oai_settings.chat_completion_source)) {
        let status = t`Key saved; press \"Test Message\" to verify.`;
        setOnlineStatus(status);
        updateFeatureSupportFlags();
        return resultCheckStatus();
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM && !isValidUrl(oai_settings.custom_url)) {
        console.debug('Invalid endpoint URL of Custom OpenAI API:', oai_settings.custom_url);
        setOnlineStatus(t`Invalid endpoint URL. Requests may fail.`);
        return resultCheckStatus();
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI && !isValidUrl(oai_settings.azure_base_url)) {
        console.debug('Invalid endpoint URL of Azure OpenAI API:', oai_settings.azure_base_url);
        setOnlineStatus(t`Invalid Azure endpoint URL. Requests may fail.`);
        return resultCheckStatus();
    }

    let data = {
        reverse_proxy: oai_settings.reverse_proxy,
        proxy_password: oai_settings.proxy_password,
        chat_completion_source: oai_settings.chat_completion_source,
    };
    const secretKey = resolveSecretKey();
    const activeSecret = Array.isArray(secret_state[secretKey]) ? secret_state[secretKey].find(secret => secret.active) : null;
    if (activeSecret) {
        data.secret_id = activeSecret.id;
    }

    const validateProxySources = [
        chat_completion_sources.CLAUDE,
        chat_completion_sources.OPENAI,
        chat_completion_sources.MISTRALAI,
        chat_completion_sources.MAKERSUITE,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.XAI,
        chat_completion_sources.ZAI,
        chat_completion_sources.MOONSHOT,
    ];
    if (oai_settings.reverse_proxy && validateProxySources.includes(oai_settings.chat_completion_source)) {
        await validateReverseProxy();
    }

    applyAdditionalParametersToRequest(data, oai_settings, { includeBody: false });

    if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        $('.model_custom_select').empty();
        data.custom_api_format = oai_settings.custom_api_format;
        data.custom_url = oai_settings.custom_url;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.OPENCODE) {
        data.opencode_endpoint = oai_settings.opencode_endpoint;
        data.opencode_api_format = oai_settings.opencode_api_format;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
        data.azure_base_url = oai_settings.azure_base_url;
        data.azure_deployment_name = oai_settings.azure_deployment_name;
        data.azure_api_version = oai_settings.azure_api_version;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        data.siliconflow_endpoint = oai_settings.siliconflow_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        data.minimax_endpoint = oai_settings.minimax_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MOONSHOT) {
        data.moonshot_endpoint = oai_settings.moonshot_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        data.pollinations_endpoint = oai_settings.pollinations_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AWS_BEDROCK) {
        data.aws_bedrock_region = (oai_settings.aws_bedrock_region || AWS_BEDROCK_REGION_DEFAULT).trim();
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        data.workers_ai_account_id = oai_settings.workers_ai_account_id;
    }

    const canBypass = (oai_settings.chat_completion_source === chat_completion_sources.OPENAI && oai_settings.bypass_status_check) || oai_settings.chat_completion_source === chat_completion_sources.CUSTOM;
    if (canBypass) {
        setOnlineStatus(t`Status check bypassed`);
    }

    try {
        const response = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(data),
            signal: abortStatusCheck.signal,
            cache: 'no-cache',
        });

        if (!response.ok) {
            throw new Error(response.statusText);
        }

        const responseData = await response.json();

        if (responseData.cancelled) {
            setOnlineStatus('no_connection');
        } else {
            if ('data' in responseData && Array.isArray(responseData.data)) {
                saveModelList(responseData.data);
            }
            if (responseData.error) {
                if (!canBypass) {
                    setOnlineStatus('no_connection');
                    toastr.error(String(responseData.message || t`Could not connect to API`));
                }
            } else if (responseData.bypass) {
                setOnlineStatus(t`Status check bypassed`);
            } else {
                setOnlineStatus(t`Valid`);
            }
        }
    } catch (error) {
        console.error(error);

        if (!canBypass) {
            setOnlineStatus('no_connection');
        }
    }

    updateFeatureSupportFlags();
    return resultCheckStatus();
}

/**
 * Get OpenAI preset body from settings
 * @param {ChatCompletionSettings} settings The settings object
 * @returns {Object} The preset body object
 */
export function getChatCompletionPreset(settings = oai_settings) {
    const presetBody = {};
    for (const [presetKey, [, settingsKey]] of Object.entries(settingsToUpdate)) {
        presetBody[presetKey] = settings[settingsKey];
    }
    return structuredClone(presetBody);
}

/** @type {() => boolean} */
let isConnectionOwned = () => false;

/**
 * Registers who can own the connection. While it is owned, presets neither load nor save one.
 * @param {() => boolean} isOwned
 */
export function setConnectionOwner(isOwned) {
    isConnectionOwned = isOwned;
}

/** Connection settings that no saved model or profile records. They stay with the preset while one is selected. */
const PRESET_ROUTING_KEYS = new Set([
    'openrouter_use_fallback', 'openrouter_providers', 'openrouter_quantizations', 'openrouter_allow_fallbacks', 'openrouter_middleout',
    'nanogpt_provider', 'nanogpt_payg_override',
    'azure_base_url', 'azure_deployment_name', 'azure_api_version',
    'aws_bedrock_region', 'aws_bedrock_use_custom_template', 'aws_bedrock_custom_template', 'aws_bedrock_custom_response_path', 'aws_bedrock_custom_stream_path',
    'workers_ai_account_id', 'vertexai_express_project_id',
]);

/**
 * Whether presets carry the connection: loading one applies it, saving one records it.
 * @param {string} [presetKey] Asks about one connection setting only
 */
function presetsCarryConnection(presetKey) {
    return oai_settings.bind_preset_to_connection && (!isConnectionOwned() || PRESET_ROUTING_KEYS.has(presetKey));
}

/** @type {{ newName: string, preset: object } | null} The preset being renamed, before its old entry goes away. */
let renamedPreset = null;

/**
 * Replaces the connection fields of a preset about to be saved with the ones it already stores.
 * @param {string} name Preset name
 * @param {object} presetBody Changed in place
 */
function keepStoredConnection(name, presetBody) {
    // A rename overwrites an empty placeholder; a new name starts from the loaded preset.
    const stored = (renamedPreset?.newName === name ? renamedPreset.preset : null)
        ?? openai_settings[openai_setting_names[name]]
        ?? openai_settings[openai_setting_names[oai_settings.preset_settings_openai]]
        ?? {};
    for (const [presetKey, [, , , isConnection]] of Object.entries(settingsToUpdate)) {
        if (!isConnection || presetsCarryConnection(presetKey)) continue;
        if (Object.hasOwn(stored, presetKey)) {
            presetBody[presetKey] = structuredClone(stored[presetKey]);
        } else {
            delete presetBody[presetKey];
        }
    }
}

/**
 * Persist a settings preset with the given name
 *
 * @param {string} name - Name of the preset
 * @param {ChatCompletionSettings} settings The settings object
 * @param {boolean} triggerUi Whether the change event of preset UI element should be emitted
 * @returns {Promise<void>}
 */
async function saveOpenAIPreset(name, settings, triggerUi = true) {
    const presetBody = getChatCompletionPreset(settings === oai_settings ? getSettingsToStore() : settings);
    keepStoredConnection(name, presetBody);
    const savePresetSettings = await fetch('/api/presets/save', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            apiId: 'openai',
            name: name,
            preset: presetBody,
        }),
    });

    if (savePresetSettings.ok) {
        const data = await savePresetSettings.json();
        renamedPreset = null;

        if (Object.keys(openai_setting_names).includes(data.name)) {
            oai_settings.preset_settings_openai = data.name;
            const value = openai_setting_names[data.name];
            Object.assign(openai_settings[value], presetBody);
            $(`#settings_preset_openai option[value="${value}"]`).prop('selected', true);
            if (triggerUi) $('#settings_preset_openai').trigger('change');
        }
        else {
            openai_settings.push(presetBody);
            openai_setting_names[data.name] = openai_settings.length - 1;
            const option = document.createElement('option');
            option.selected = true;
            option.value = String(openai_settings.length - 1);
            option.innerText = data.name;
            if (triggerUi) $('#settings_preset_openai').append(option).trigger('change');
        }
    } else {
        throw new Error(t`Failed to save preset`);
    }
}

function onLogitBiasPresetChange() {
    const value = String($('#openai_logit_bias_preset').find(':selected').val());
    const preset = oai_settings.bias_presets[value];

    if (!Array.isArray(preset)) {
        console.error('Preset not found');
        return;
    }

    oai_settings.bias_preset_selected = value;
    const list = $('.openai_logit_bias_list');
    list.empty();

    for (const entry of preset) {
        if (entry) {
            createLogitBiasListItem(entry);
        }
    }

    // Check if a sortable instance exists
    if (list.sortable('instance') !== undefined) {
        // Destroy the instance
        list.sortable('destroy');
    }

    // Make the list sortable
    list.sortable({
        delay: getSortableDelay(),
        handle: '.drag-handle',
        stop: function () {
            const order = [];
            list.children().each(function () {
                order.unshift($(this).data('id'));
            });
            preset.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
            console.log('Logit bias reordered:', preset);
            saveSettingsDebounced();
        },
    });

    biasCache = undefined;
    saveSettingsDebounced();
}

function createNewLogitBiasEntry() {
    const entry = { id: uuidv4(), text: '', value: 0 };
    oai_settings.bias_presets[oai_settings.bias_preset_selected].push(entry);
    biasCache = undefined;
    createLogitBiasListItem(entry);
    saveSettingsDebounced();
}

function createLogitBiasListItem(entry) {
    if (!entry.id) {
        entry.id = uuidv4();
    }
    const id = entry.id;
    const template = $('#openai_logit_bias_template .openai_logit_bias_form').clone();
    template.data('id', id);
    template.find('.openai_logit_bias_text').val(entry.text).on('input', function () {
        entry.text = String($(this).val());
        biasCache = undefined;
        saveSettingsDebounced();
    });
    template.find('.openai_logit_bias_value').val(entry.value).on('input', function () {
        const min = Number($(this).attr('min'));
        const max = Number($(this).attr('max'));
        let value = Number($(this).val());

        if (value < min) {
            $(this).val(min);
            value = min;
        }

        if (value > max) {
            $(this).val(max);
            value = max;
        }

        entry.value = value;
        biasCache = undefined;
        saveSettingsDebounced();
    });
    template.find('.openai_logit_bias_remove').on('click', function () {
        $(this).closest('.openai_logit_bias_form').remove();
        const preset = oai_settings.bias_presets[oai_settings.bias_preset_selected];
        const index = preset.findIndex(item => item.id === id);
        if (index >= 0) {
            preset.splice(index, 1);
        }
        onLogitBiasPresetChange();
        $('#openai_logit_bias_new_entry').trigger('focus');
    });
    $('.openai_logit_bias_list').prepend(template);
}

async function createNewLogitBiasPreset() {
    const name = await Popup.show.input(t`Preset name:`, null);

    if (!name) {
        return;
    }

    if (name in oai_settings.bias_presets) {
        toastr.error(t`Preset name should be unique.`);
        return;
    }

    oai_settings.bias_preset_selected = name;
    oai_settings.bias_presets[name] = [];

    addLogitBiasPresetOption(name);
    saveSettingsDebounced();
}

function addLogitBiasPresetOption(name) {
    const option = document.createElement('option');
    option.innerText = name;
    option.value = name;
    option.selected = true;

    $('#openai_logit_bias_preset').append(option);
    $('#openai_logit_bias_preset').trigger('change');
}

function onImportPresetClick() {
    $('#openai_preset_import_file').trigger('click');
}

function onLogitBiasPresetImportClick() {
    $('#openai_logit_bias_import_file').trigger('click');
}

async function onPresetImportFileChange(e) {
    const file = e.target.files[0];

    if (!file) {
        return;
    }

    const name = file.name.replace(/\.[^/.]+$/, '');
    const importedFile = await getFileText(file);
    let presetBody;
    e.target.value = '';

    try {
        presetBody = JSON.parse(importedFile);
    } catch (err) {
        toastr.error(t`Invalid file`);
        return;
    }

    const fields = sensitiveFields.filter(field => hasSensitiveFieldValue(presetBody[field])).map(field => `<b>${field}</b>`);
    const shouldConfirm = fields.length > 0;

    if (shouldConfirm) {
        const textHeader = 'The imported preset contains proxy and/or custom endpoint settings.';
        const textMessage = fields.join('<br>');
        const cancelButton = { text: 'Cancel import', result: POPUP_RESULT.CANCELLED, appendAtEnd: true };
        const popupOptions = { customButtons: [cancelButton], okButton: 'Remove them', cancelButton: 'Import as-is' };
        const popupResult = await Popup.show.confirm(textHeader, textMessage, popupOptions);

        if (popupResult === POPUP_RESULT.CANCELLED) {
            console.log('Import cancelled by user');
            return;
        }

        if (popupResult === POPUP_RESULT.AFFIRMATIVE) {
            sensitiveFields.forEach(field => delete presetBody[field]);
        }
    }

    if (name in openai_setting_names) {
        const confirm = await callGenericPopup('Preset name already exists. Overwrite?', POPUP_TYPE.CONFIRM);

        if (!confirm) {
            return;
        }
    }

    await eventSource.emit(event_types.OAI_PRESET_IMPORT_READY, { data: presetBody, presetName: name });

    const savePresetSettings = await fetch('/api/presets/save', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            apiId: 'openai',
            name: name,
            preset: presetBody,
        }),
    });

    if (!savePresetSettings.ok) {
        toastr.error(t`Failed to save preset`);
        return;
    }

    const data = await savePresetSettings.json();

    if (Object.keys(openai_setting_names).includes(data.name)) {
        oai_settings.preset_settings_openai = data.name;
        const value = openai_setting_names[data.name];
        Object.assign(openai_settings[value], presetBody);
        $(`#settings_preset_openai option[value="${value}"]`).prop('selected', true);
        $('#settings_preset_openai').trigger('change');
    } else {
        openai_settings.push(presetBody);
        openai_setting_names[data.name] = openai_settings.length - 1;
        const option = document.createElement('option');
        option.selected = true;
        option.value = String(openai_settings.length - 1);
        option.innerText = data.name;
        $('#settings_preset_openai').append(option).trigger('change');
    }

    try {
        const { maybePromptForPresetEmbeddedProfiles } = await import('./tauri/agent-profiles/embedded-import.js');
        await maybePromptForPresetEmbeddedProfiles({ apiId: 'openai', name: data.name, preset: presetBody });
        const { maybePromptForPresetEmbeddedSkills } = await import('./tauri/agent-skills/embedded-import.js');
        await maybePromptForPresetEmbeddedSkills({ apiId: 'openai', name: data.name, preset: presetBody });
    } catch (error) {
        console.error('Failed to start embedded Agent asset import prompt for OpenAI preset', error);
        const message = error instanceof Error ? error.message : String(error || t`Unknown error`);
        toastr.error(message, t`Agent embedded import failed`);
    }
}

/**
 * Downloads the selected preset as a preset file.
 * @param {object} [options]
 * @param {boolean} [options.includeConnection] Whether the file keeps the connection fields stored
 *   in the preset. When omitted, the user is asked after the sensitive-field check.
 */
export async function exportOpenAIPreset({ includeConnection } = {}) {
    if (!oai_settings.preset_settings_openai) {
        toastr.error(t`No preset selected`);
        return;
    }

    const preset = structuredClone(openai_settings[openai_setting_names[oai_settings.preset_settings_openai]]);
    const removeConnectionData = () => {
        for (const [, [, settingName, , isConnection]] of Object.entries(settingsToUpdate)) {
            if (isConnection) {
                delete preset[settingName];
            }
        }
    };
    // Removed first, so the sensitive-field check only asks about fields the file keeps.
    if (includeConnection === false) {
        removeConnectionData();
    }

    const fieldValues = sensitiveFields
        .filter(field => hasSensitiveFieldValue(preset[field]))
        .map(field => `<b>${field}</b>: <code>${formatSensitiveFieldValue(preset[field])}</code>`);
    if (fieldValues.length > 0) {
        const textHeader = t`Your preset contains proxy and/or custom endpoint settings.`;
        const textMessage = '<div>' + t`Do you want to remove these fields before exporting?` + `</div><br>${DOMPurify.sanitize(fieldValues.join('<br>'))}`;
        const cancelButton = { text: 'Cancel', result: POPUP_RESULT.CANCELLED, appendAtEnd: true };
        const popupOptions = { customButtons: [cancelButton] };
        const popupResult = await Popup.show.confirm(textHeader, textMessage, popupOptions);

        if (popupResult === POPUP_RESULT.CANCELLED) {
            console.log('Export cancelled by user');
            return;
        }

        if (popupResult === POPUP_RESULT.AFFIRMATIVE) {
            sensitiveFields.forEach(field => delete preset[field]);
        }
    }

    if (includeConnection === undefined) {
        const exportConnectionTemplate = $(await renderTemplateAsync('exportPreset'));
        await new Popup(exportConnectionTemplate, POPUP_TYPE.TEXT).show();
        if (exportConnectionTemplate.find('input[name="export_connection_data"]:checked').val() === 'false') {
            removeConnectionData();
        }
    }

    await eventSource.emit(event_types.OAI_PRESET_EXPORT_READY, preset);
    const presetJsonString = JSON.stringify(preset, null, 4);
    const presetFileName = `${oai_settings.preset_settings_openai}.json`;
    download(presetJsonString, presetFileName, 'application/json');
}

async function onLogitBiasPresetImportFileChange(e) {
    const file = e.target.files[0];

    if (!file || file.type !== 'application/json') {
        return;
    }

    const name = file.name.replace(/\.[^/.]+$/, '');
    const importedFile = await parseJsonFile(file);
    e.target.value = '';

    if (name in oai_settings.bias_presets) {
        toastr.error(t`Preset name should be unique.`);
        return;
    }

    if (!Array.isArray(importedFile)) {
        toastr.error(t`Invalid logit bias preset file.`);
        return;
    }

    const validEntries = [];

    for (const entry of importedFile) {
        if (typeof entry == 'object' && entry !== null) {
            if (Object.hasOwn(entry, 'text') &&
                Object.hasOwn(entry, 'value')) {
                if (!entry.id) {
                    entry.id = uuidv4();
                }
                validEntries.push(entry);
            }
        }
    }

    oai_settings.bias_presets[name] = validEntries;
    oai_settings.bias_preset_selected = name;

    addLogitBiasPresetOption(name);
    saveSettingsDebounced();
}

function onLogitBiasPresetExportClick() {
    if (!oai_settings.bias_preset_selected || Object.keys(oai_settings.bias_presets).length === 0) {
        return;
    }

    const presetJsonString = JSON.stringify(oai_settings.bias_presets[oai_settings.bias_preset_selected], null, 4);
    const presetFileName = `${oai_settings.bias_preset_selected}.json`;
    download(presetJsonString, presetFileName, 'application/json');
}

async function onDeletePresetClick() {
    const confirm = await callGenericPopup(t`Delete the preset? This action is irreversible and your current settings will be overwritten.`, POPUP_TYPE.CONFIRM);

    if (!confirm) {
        return;
    }

    const nameToDelete = oai_settings.preset_settings_openai;
    const value = openai_setting_names[oai_settings.preset_settings_openai];
    $(`#settings_preset_openai option[value="${value}"]`).remove();
    delete openai_setting_names[oai_settings.preset_settings_openai];
    oai_settings.preset_settings_openai = null;

    if (Object.keys(openai_setting_names).length) {
        oai_settings.preset_settings_openai = Object.keys(openai_setting_names)[0];
        const newValue = openai_setting_names[oai_settings.preset_settings_openai];
        $(`#settings_preset_openai option[value="${newValue}"]`).prop('selected', true);
        $('#settings_preset_openai').trigger('change');
    }

    const response = await fetch('/api/presets/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ apiId: 'openai', name: nameToDelete }),
    });

    if (!response.ok) {
        toastr.warning(t`Preset was not deleted from server`);
    } else {
        toastr.success(t`Preset deleted`);
        const { clearPresetSkillImportReminders } = await import('./tauri/agent-skills/reminders.js');
        clearPresetSkillImportReminders('openai', nameToDelete);
        await eventSource.emit(event_types.PRESET_DELETED, { apiId: 'openai', name: nameToDelete });
    }

    saveSettingsDebounced();
}

async function onLogitBiasPresetDeleteClick() {
    const value = await callGenericPopup(t`Delete the preset?`, POPUP_TYPE.CONFIRM);

    if (!value) {
        return;
    }

    $(`#openai_logit_bias_preset option[value="${oai_settings.bias_preset_selected}"]`).remove();
    delete oai_settings.bias_presets[oai_settings.bias_preset_selected];
    oai_settings.bias_preset_selected = null;

    if (Object.keys(oai_settings.bias_presets).length) {
        oai_settings.bias_preset_selected = Object.keys(oai_settings.bias_presets)[0];
        $(`#openai_logit_bias_preset option[value="${oai_settings.bias_preset_selected}"]`).prop('selected', true);
        $('#openai_logit_bias_preset').trigger('change');
    }

    biasCache = undefined;
    saveSettingsDebounced();
}

/** @type {Promise<void>} Completion of the most recently started preset application. */
let presetApplicationPromise = Promise.resolve();

/**
 * Waits for preset settings and their before/after events to finish applying.
 * @returns {Promise<void>}
 */
export function getPresetApplicationPromise() {
    return presetApplicationPromise;
}

// Load OpenAI preset settings
function onSettingsPresetChange() {
    const presetNameBefore = oai_settings.preset_settings_openai;

    const presetName = $('#settings_preset_openai').find(':selected').text();
    oai_settings.preset_settings_openai = presetName;

    const presetIndex = openai_setting_names[oai_settings.preset_settings_openai];
    const preset = structuredClone(openai_settings[presetIndex]);

    if (migrateChatCompletionSettings(preset)) {
        openai_settings[presetIndex] = structuredClone(preset);
    }

    const updateInput = (selector, value) => $(selector).val(value).trigger('input', { source: 'preset' });
    const updateCheckbox = (selector, value) => $(selector).prop('checked', value).trigger('input', { source: 'preset' });

    // Allow subscribers to alter the preset before applying deltas
    presetApplicationPromise = eventSource.emit(event_types.OAI_PRESET_CHANGED_BEFORE, {
        preset: preset,
        presetName: presetName,
        settingsToUpdate: settingsToUpdate,
        settings: oai_settings,
        savePreset: saveOpenAIPreset,
        presetNameBefore: presetNameBefore,
    }).finally(async () => {
        if (oai_settings.preset_settings_openai !== presetName) return;

        const carriesConnection = presetsCarryConnection();
        if (carriesConnection) {
            $('.model_custom_select').empty();
        }

        for (const [key, [selector, setting, isCheckbox, isConnection]] of Object.entries(settingsToUpdate)) {
            if (isConnection && !presetsCarryConnection(key)) {
                continue;
            }

            // Extensions don't need UI updates and shouldn't fallback to current settings
            if (key === 'extensions') {
                oai_settings.extensions = preset.extensions || {};
                continue;
            }

            if (preset[key] !== undefined) {
                modelLimits.delete(setting);
                if (isCheckbox) {
                    updateCheckbox(selector, preset[key]);
                } else {
                    updateInput(selector, preset[key]);
                }
                oai_settings[setting] = preset[key];
            }
        }

        // These cannot be changed via preset if unbound to connection
        if (oai_settings.bind_preset_to_connection) {
            applySavedModelProviders('#openrouter_providers_chat', oai_settings.openrouter_providers);
            applySavedModelProviders('#nanogpt_provider', [oai_settings.nanogpt_provider]);
        }
        if (carriesConnection) {
            syncChatCompletionSourceSelector();
            applyCustomModelOptionsToAllSources();
            $('#chat_completion_source').trigger('change');
        } else {
            limitPresetToModel();
        }
        if (oai_settings.bind_preset_to_connection) {
            $('#openrouter_quantizations_chat').trigger('change');
        }

        $('#openai_logit_bias_preset').trigger('change');

        saveSettingsDebounced();
        await eventSource.emit(event_types.OAI_PRESET_CHANGED_AFTER);
        await eventSource.emit(event_types.PRESET_CHANGED, { apiId: 'openai', name: presetName });
    });
}

function getMaxContextOpenAI(value) {
    if (oai_settings.max_context_unlocked) {
        return unlocked_max;
    }

    /** @type {[RegExp, number][]} */
    const contextMap = [
        [/^gpt-6[-.]/, max_1050k],
        [/^gpt-5\.6/, max_1050k],
        [/^gpt-5\.[45]/, max_1mil],
        [/^gpt-5/, max_400k],
        [/gpt-4\.1/, max_1mil],
        [/gpt-audio/, max_128k],
        [/^o1/, max_128k],
        [/^o[34]/, max_200k],
        [/chatgpt-4o-latest|gpt-4-turbo|gpt-4o|gpt-4-1106|gpt-4-0125|gpt-4-vision/, max_128k],
        [/gpt-3\.5-turbo-1106/, max_16k],
        [/^(gpt-4|gpt-4-0314|gpt-4-0613)$/, max_8k],
        [/^(gpt-4-32k|gpt-4-32k-0314|gpt-4-32k-0613)$/, max_32k],
        [/gpt-realtime/, max_32k],
        [/^(gpt-3\.5-turbo-16k|gpt-3\.5-turbo-16k-0613)$/, max_16k],
        [/^code-davinci-002$/, max_8k],
        [/^(text-curie-001|text-babbage-001|text-ada-001)$/, max_2k],
        [/gpt-3/, max_4k],
    ];

    for (const [regex, max] of contextMap) {
        if (regex.test(value)) {
            return max;
        }
    }

    return max_128k;
}

/**
 * Get the maximum context size for Gemini models based on model identifier and optional model list.
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getGeminiMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const contextLength = model_list.find((record) => record.id === model)?.inputTokenLimit;
        if (Number.isFinite(contextLength) && contextLength > 0) {
            return contextLength;
        }
    }

    /** @type {[RegExp, number][]} */
    const contextMap = [
        [/gemini-2\.5-flash-image/, max_32k],
        [/gemini-3\.1-flash-image/, max_128k],
        [/gemini-3-pro-image/, max_64k],
        [/gemini-(?:3[.\d]*|2\.(?:5|0))-(pro|flash)/, max_1mil],
        [/gemini-(?:4|helium)/, max_1mil],
        [/(gemini-exp|learnlm-2\.0-flash|gemini-robotics)/, max_1mil],
        [/gemma-3-27b-it/, max_128k],
        [/gemma-3n-e4b-it/, max_8k],
        [/gemma-3/, max_32k],
        [/gemma-4/, max_256k],
    ];

    for (const [regex, max] of contextMap) {
        if (regex.test(model)) {
            return max;
        }
    }

    return max_128k;
}

/**
 * Get the maximum temperature for Gemini models based on model identifier and optional model list.
 * @param {string} model Model identifier
 * @returns {number} Maximum temperature for Gemini models
 */
function getGeminiMaxTemp(model) {
    if (Array.isArray(model_list) && model_list.length > 0) {
        const temp = model_list.find((record) => record.id === model)?.maxTemperature;
        if (Number.isFinite(temp) && temp > 0) {
            return temp;
        }
    }

    if (/(vision|ultra|gemma)/.test(model)) {
        return 1.0;
    }

    return 2.0;
}

/**
 * Get the maximum context size for the Mistral model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getMistralMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const contextLength = model_list.find((record) => record.id === model)?.max_context_length;
        if (contextLength) {
            return contextLength;
        }
    }

    // Return context size if model found, otherwise default to 32k
    return max_32k;
}

/**
 * Get the maximum context size for the Groq model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getGroqMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const contextLength = model_list.find((record) => record.id === model)?.context_window;
        if (contextLength) {
            return contextLength;
        }
    }

    const contextMap = {
        'gemma2-9b-it': max_8k,
        'llama-3.3-70b-versatile': max_128k,
        'llama-3.1-8b-instant': max_128k,
        'llama3-70b-8192': max_8k,
        'llama3-8b-8192': max_8k,
        'llama-guard-3-8b': max_8k,
        'mixtral-8x7b-32768': max_32k,
        'deepseek-r1-distill-llama-70b': max_128k,
        'llama-3.3-70b-specdec': max_8k,
        'llama-3.2-1b-preview': max_128k,
        'llama-3.2-3b-preview': max_128k,
        'llama-3.2-11b-vision-preview': max_128k,
        'llama-3.2-90b-vision-preview': max_128k,
        'qwen-2.5-32b': max_128k,
        'deepseek-r1-distill-qwen-32b': max_128k,
        'deepseek-r1-distill-llama-70b-specdec': max_128k,
        'mistral-saba-24b': max_32k,
        'meta-llama/llama-4-scout-17b-16e-instruct': max_128k,
        'meta-llama/llama-4-maverick-17b-128e-instruct': max_128k,
        'compound-beta': max_128k,
        'compound-beta-mini': max_128k,
        'qwen/qwen3-32b': max_128k,
    };

    // Return context size if model found, otherwise default to 128k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_128k;
}

/**
 * Get the maximum context size for the Z.AI model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked If context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getZaiMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    const contextMap = {
        'glm-5.4': max_1mil,
        'glm-5.3-flash': max_1mil,
        'glm-5.3': max_1mil,
        'glm-5.2': max_1mil,
        'glm-5.1': max_200k,
        'glm-5-turbo': max_200k,
        'glm-5v-turbo': max_200k,
        'glm-5': max_200k,
        'glm-4.7': max_200k,
        'glm-4.7-flash': max_200k,
        'glm-4.7-flashx': max_200k,
        'glm-4.6v': max_128k,
        'glm-4.6v-flash': max_128k,
        'glm-4.6v-flashx': max_128k,
        'glm-4.6': max_200k,
        'glm-4.5': max_128k,
        'glm-4-32b-0414-128k': max_128k,
        'glm-4.5-air': max_128k,
        'glm-4.5v': max_64k,
        'autoglm-phone-multilingual': max_64k,
    };

    // Return context size if model found, otherwise default to 128k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_128k;
}

/**
 * Get the maximum context size for the SiliconFlow model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getSiliconflowMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    const contextMap = {
        'baidu/ERNIE-4.5-300B-A47B': max_128k,
        'ByteDance-Seed/Seed-OSS-36B-Instruct': max_256k,
        'deepseek-ai/DeepSeek-R1': max_128k,
        'deepseek-ai/DeepSeek-V3': max_128k,
        'deepseek-ai/DeepSeek-V3.1': max_128k,
        'deepseek-ai/DeepSeek-V3.1-Terminus': max_128k,
        'deepseek-ai/DeepSeek-V3.2-Exp': max_128k,
        'deepseek-ai/deepseek-vl2': max_4k,
        'inclusionAI/Ling-1T': max_128k,
        'inclusionAI/Ling-flash-2.0': max_128k,
        'inclusionAI/Ling-mini-2.0': max_128k,
        'inclusionAI/Ring-1T': max_128k,
        'inclusionAI/Ring-flash-2.0': max_128k,
        'meta-llama/Llama-3.3-70B-Instruct': max_32k,
        'meta-llama/Meta-Llama-3.1-8B-Instruct': max_32k,
        'MiniMaxAI/MiniMax-M1-80k': max_128k,
        'MiniMaxAI/MiniMax-M2': max_128k,
        'moonshotai/Kimi-K2-Instruct': max_128k,
        'moonshotai/Kimi-K2-Instruct-0905': max_256k,
        'moonshotai/Kimi-K2-Thinking': max_256k,
        'openai/gpt-oss-120b': max_128k,
        'openai/gpt-oss-20b': max_128k,
        'Qwen/Qwen3-235B-A22B-Instruct-2507': max_256k,
        'Qwen/Qwen3-235B-A22B-Thinking-2507': max_256k,
        'Qwen/Qwen3-30B-A3B-Instruct-2507': max_256k,
        'Qwen/Qwen3-30B-A3B-Thinking-2507': max_256k,
        'Qwen/Qwen3-VL-235B-A22B-Instruct': max_256k,
        'Qwen/Qwen3-VL-235B-A22B-Thinking': max_256k,
        'Qwen/Qwen3-VL-30B-A3B-Instruct': max_256k,
        'Qwen/Qwen3-VL-30B-A3B-Thinking': max_256k,
        'Qwen/Qwen3-VL-32B-Instruct': max_256k,
        'Qwen/Qwen3-VL-32B-Thinking': max_256k,
        'Qwen/Qwen3-VL-8B-Instruct': max_256k,
        'Qwen/Qwen3-VL-8B-Thinking': max_256k,
        'stepfun-ai/step3': max_64k,
        'tencent/Hunyuan-A13B-Instruct': max_128k,
        'zai-org/GLM-4.5': max_128k,
        'zai-org/GLM-4.5-Air': max_128k,
        'zai-org/GLM-4.5V': max_64k,
        'zai-org/GLM-4.6': max_200k,
    };

    // Return context size if model found, otherwise default to 32k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_32k;

}

/**
 * Get the maximum context size for the Moonshot model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked If context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getMoonshotMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const modelInfo = model_list.find((record) => record.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
    }

    const contextMap = {
        'moonshot-v1-8k': max_8k,
        'moonshot-v1-32k': max_32k,
        'moonshot-v1-128k': max_128k,
        'moonshot-v1-auto': max_128k,
        'moonshot-v1-8k-vision-preview': max_8k,
        'moonshot-v1-32k-vision-preview': max_32k,
        'moonshot-v1-128k-vision-preview': max_128k,
        'kimi-k2-0711-preview': max_32k,
        'kimi-latest': max_256k,
        'kimi-thinking-preview': max_32k,
        'kimi-k2.5': max_256k,
        'kimi-k2.6': max_256k,
        'kimi-k2.7-code': max_256k,
        'kimi-k2.7-code-highspeed': max_256k,
        'kimi-k3': max_1mil,
        'kimi-k2-0905-preview': max_256k,
        'kimi-k2-turbo-preview': max_256k,
        'kimi-k2-thinking': max_256k,
        'kimi-k2-thinking-turbo': max_256k,
    };

    // Return context size if model found, otherwise default to 32k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_32k;
}

/**
 * Get the maximum context size for the Fireworks model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getFireworksMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    // First check if model info is available from model_list
    if (Array.isArray(model_list) && model_list.length > 0) {
        const modelInfo = model_list.find((record) => record.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
        if (modelInfo?.context_window) {
            return modelInfo.context_window;
        }
    }

    return max_32k;
}

/**
 * Get the maximum context size for the Chutes model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getChutesMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list)) {
        const modelInfo = model_list.find(m => m.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
    }
    return max_8k;
}

/**
 * Get the maximum context size for the ElectronHub model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getElectronHubMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list)) {
        const modelInfo = model_list.find(m => m.id === model);
        if (modelInfo?.tokens) {
            return modelInfo.tokens;
        }
    }
    return max_128k;
}

/**
 * Get the maximum context size for the NanoGPT model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getNanoGptMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list)) {
        const modelInfo = model_list.find(m => m.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
    }

    return max_128k;
}

/**
 * Get the maximum context size for the Workers AI model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getWorkersAiMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    const modelInfo = Array.isArray(model_list) && model_list.find(m => m.id === model);
    const contextProperty = Array.isArray(modelInfo?.properties) && modelInfo.properties.find(p => p.property_id === 'context_window');
    const contextLength = contextProperty ? Number(contextProperty.value) : max_8k;
    return contextLength || max_8k;
}

/** The settings a model's limits can replace, with their sliders. */
const MODEL_LIMITED_SETTINGS = Object.freeze({
    temp_openai: '#temp_openai',
    pres_pen_openai: '#pres_pen_openai',
    freq_pen_openai: '#freq_pen_openai',
});

/** @type {Map<string, { wanted: number, applied: number }>} What the user or the preset set, while a limit stands in for it. */
const modelLimits = new Map();

/**
 * The value the user or the preset set. A limit that stands in for it belongs to the model in use.
 * @param {string} key
 * @returns {number}
 */
function getWantedValue(key) {
    const limit = modelLimits.get(key);
    // Changed since then: the new value counts.
    return limit && limit.applied === oai_settings[key] ? limit.wanted : oai_settings[key];
}

/**
 * Remembers what the limits of the model in use replaced.
 * @param {string} key
 * @param {number} wanted
 */
function rememberModelLimit(key, wanted) {
    if (oai_settings[key] === wanted) {
        modelLimits.delete(key);
    } else {
        modelLimits.set(key, { wanted, applied: oai_settings[key] });
    }
}

/** The settings as the user and the preset set them: a limit of the model in use is not stored. */
export function getSettingsToStore() {
    return { ...oai_settings, ...Object.fromEntries([...modelLimits.keys()].map(key => [key, getWantedValue(key)])) };
}

/** Holds the values of a preset to the limits of the model in use, which the preset leaves alone. */
function limitPresetToModel() {
    for (const [key, selector] of Object.entries(MODEL_LIMITED_SETTINGS)) {
        const slider = $(selector);
        const wanted = oai_settings[key];
        const applied = Math.max(Number(slider.attr('min')), Math.min(Number(slider.attr('max')), wanted));
        if (!Number.isFinite(applied) || applied === wanted) continue;
        slider.val(applied).trigger('input', { source: 'preset' });
        oai_settings[key] = applied;
        rememberModelLimit(key, wanted);
    }
}

async function onModelChange() {
    biasCache = undefined;
    let value = String($(this).val() || '');
    if (this instanceof HTMLSelectElement && await handleCustomModelSelectAction(this, value)) {
        return;
    }

    // Skip setting the context size for sources that get it from external APIs
    const hasModelsLoaded = Array.isArray(model_list) && model_list.length > 0;

    if ($(this).is('#model_claude_select')) {
        if (value.includes('-v') && !isCustomModelValueForSource(chat_completion_sources.CLAUDE, value)) {
            value = value.replace('-v', '-');
        } else if (value === '' || (value === 'claude-2' && !isCustomModelValueForSource(chat_completion_sources.CLAUDE, value))) {
            value = default_settings.claude_model;
        }
        console.log('Claude model changed to', value);
        oai_settings.claude_model = value;
        $('#model_claude_select').val(oai_settings.claude_model);

    }

    if ($(this).is('#model_openai_select')) {
        console.log('OpenAI model changed to', value);
        oai_settings.openai_model = value;
    }

    if ($(this).is('#model_opencode_select')) {
        if (!value) {
            console.debug('Null OpenCode model selected. Ignoring.');
            return;
        }
        oai_settings.opencode_model = value;
    }

    if ($(this).is('#model_openrouter_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.OPENROUTER, value))) {
            console.debug('Null OR model selected. Ignoring.');
            return;
        }

        console.log('OpenRouter model changed to', value);
        oai_settings.openrouter_model = value;
        syncModelProviders('#openrouter_providers_chat', value);
    }

    if ($(this).is('#model_ai21_select')) {
        if (value === '' || (value.startsWith('j2-') && !isCustomModelValueForSource(chat_completion_sources.AI21, value))) {
            value = 'jamba-large';
            $('#model_ai21_select').val(value);
        }

        console.log('AI21 model changed to', value);
        oai_settings.ai21_model = value;
    }

    if ($(this).is('#model_google_select')) {
        if (!value) {
            console.debug('Null Google model selected. Ignoring.');
            return;
        }

        console.log('Google model changed to', value);
        oai_settings.google_model = value;
    }

    if ($(this).is('#model_vertexai_select')) {
        console.log('Vertex AI model changed to', value);
        oai_settings.vertexai_model = value;
    }

    if ($(this).is('#model_mistralai_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.MISTRALAI, value))) {
            console.debug('Null MistralAI model selected. Ignoring.');
            return;
        }
        console.log('MistralAI model changed to', value);
        oai_settings.mistralai_model = value;
        $('#model_mistralai_select').val(oai_settings.mistralai_model);
    }

    if ($(this).is('#model_cohere_select')) {
        console.log('Cohere model changed to', value);
        oai_settings.cohere_model = value;
    }

    if ($(this).is('#model_perplexity_select')) {
        console.log('Perplexity model changed to', value);
        oai_settings.perplexity_model = value;
    }

    if ($(this).is('#model_groq_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.GROQ, value))) {
            console.debug('Null Groq model selected. Ignoring.');
            return;
        }
        console.log('Groq model changed to', value);
        oai_settings.groq_model = value;
    }

    if ($(this).is('#model_siliconflow_select')) {
        if (!value) {
            console.debug('Null SiliconFlow model selected. Ignoring.');
            return;
        }
        console.log('SiliconFlow model changed to', value);
        oai_settings.siliconflow_model = value;
    }

    if ($(this).is('#model_minimax_select')) {
        if (!value) {
            console.debug('Null MiniMax model selected. Ignoring.');
            return;
        }
        console.log('MiniMax model changed to', value);
        oai_settings.minimax_model = value;
    }

    if ($(this).is('#model_aws_bedrock_select')) {
        if (!value) {
            console.debug('Null AWS Bedrock model selected. Ignoring.');
            return;
        }
        console.log('AWS Bedrock model changed to', value);
        oai_settings.aws_bedrock_model = value;
    }

    if ($(this).is('#model_electronhub_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.ELECTRONHUB, value))) {
            console.debug('Null ElectronHub model selected. Ignoring.');
            return;
        }
        console.log('ElectronHub model changed to', value);
        oai_settings.electronhub_model = value;
    }

    if ($(this).is('#model_chutes_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.CHUTES, value))) {
            console.debug('Null Chutes model selected. Ignoring.');
            return;
        }
        console.log('Chutes model changed to', value);
        oai_settings.chutes_model = value;
    }

    if ($(this).is('#model_nanogpt_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.NANOGPT, value))) {
            console.debug('Null NanoGPT model selected. Ignoring.');
            return;
        }

        console.log('NanoGPT model changed to', value);
        oai_settings.nanogpt_model = value;
        syncModelProviders('#nanogpt_provider', value);
    }

    if ($(this).is('#model_deepseek_select')) {
        if (!value) {
            console.debug('Null DeepSeek model selected. Ignoring.');
            return;
        }

        console.log('DeepSeek model changed to', value);
        oai_settings.deepseek_model = value;
    }

    if (value && $(this).is('#model_custom_select')) {
        console.log('Custom model changed to', value);
        oai_settings.custom_model = value;
        $('#custom_model_id').val(value).trigger('input');
    }

    if (value && $(this).is('#model_pollinations_select')) {
        console.log('Pollinations model changed to', value);
        oai_settings.pollinations_model = value;
    }

    if ($(this).is('#model_aimlapi_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.AIMLAPI, value))) {
            console.debug('Null AI/ML model selected. Ignoring.');
            return;
        }
        console.log('AI/ML model changed to', value);
        oai_settings.aimlapi_model = value;
    }

    if ($(this).is('#model_xai_select')) {
        if (!value) {
            console.debug('Null XAI model selected. Ignoring.');
            return;
        }
        console.log('XAI model changed to', value);
        oai_settings.xai_model = value;
    }

    if ($(this).is('#model_moonshot_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.MOONSHOT, value))) {
            console.debug('Null Moonshot model selected. Ignoring.');
            return;
        }
        console.log('Moonshot model changed to', value);
        oai_settings.moonshot_model = value;
    }

    if ($(this).is('#model_fireworks_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.FIREWORKS, value))) {
            console.debug('Null Fireworks model selected. Ignoring.');
            return;
        }
        console.log('Fireworks model changed to', value);
        oai_settings.fireworks_model = value;
    }

    if ($(this).is('#model_cometapi_select')) {
        if (!value) {
            console.debug('Null CometAPI model selected. Ignoring.');
            return;
        }
        console.log('CometAPI model changed to', value);
        oai_settings.cometapi_model = value;
    }

    if ($(this).is('#azure_openai_model')) {
        if (!value) {
            console.debug('Null Azure OpenAI model selected. Ignoring.');
            return;
        }
        oai_settings.azure_openai_model = value;
    }

    if ($(this).is('#model_zai_select')) {
        console.log('ZAI model changed to', value);
        oai_settings.zai_model = value;
    }

    if ($(this).is('#model_workers_ai_select')) {
        if (!value || (!hasModelsLoaded && !isCustomModelValueForSource(chat_completion_sources.WORKERS_AI, value))) {
            console.debug('Null Workers AI model selected. Ignoring.');
            return;
        }
        console.log('Workers AI model changed to', value);
        oai_settings.workers_ai_model = value;
    }

    // The user decides the context length, whatever an older preset or upstream's table says.
    oai_settings.max_context_unlocked = true;

    // Each model's limits start from what the user set, not from what the previous model left of it.
    const wantedValues = Object.keys(MODEL_LIMITED_SETTINGS).map(key => /** @type {const} */ ([key, getWantedValue(key)]));
    for (const [key, wanted] of wantedValues) {
        oai_settings[key] = wanted;
    }

    if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.VERTEXAI].includes(oai_settings.chat_completion_source)) {
        const isVertexClaude = oai_settings.chat_completion_source === chat_completion_sources.VERTEXAI
            && isVertexAiClaudeModelId(value);
        const contextSize = isVertexClaude
            ? getVertexAiClaudeMaxContext(value, oai_settings.max_context_unlocked)
            : getGeminiMaxContext(value, oai_settings.max_context_unlocked);
        const maxTemp = isVertexClaude ? claude_max_temp : getGeminiMaxTemp(value);
        $('#openai_max_context').attr('max', contextSize);
        oai_settings.temp_openai = Math.min(maxTemp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', maxTemp).val(oai_settings.temp_openai).trigger('input');
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.OPENROUTER) {
        if (oai_settings.max_context_unlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else {
            const model = model_list.find(m => m.id == oai_settings.openrouter_model);
            if (model?.context_length) {
                $('#openai_max_context').attr('max', model.context_length);
            } else {
                $('#openai_max_context').attr('max', max_128k);
            }
        }
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');

        if (value && (value.includes('claude') || value.includes('palm-2'))) {
            oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
            $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
        }
        else {
            oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
            $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
        }

        calculateOpenRouterCost();
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CLAUDE) {
        if (oai_settings.max_context_unlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (isClaudeOneMillionContextModel(value)) {
            $('#openai_max_context').attr('max', max_1mil);
        } else if (/^claude-(3|opus|haiku|sonnet)/.test(value)) {
            $('#openai_max_context').attr('max', max_200k);
        } else {
            $('#openai_max_context').attr('max', max_200k);
        }

        oai_settings.openai_max_context = Math.min(oai_settings.openai_max_context, Number($('#openai_max_context').attr('max')));
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');

        $('#openai_reverse_proxy').attr('placeholder', 'https://api.anthropic.com/v1');

        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if ([chat_completion_sources.AZURE_OPENAI, chat_completion_sources.OPENAI].includes(oai_settings.chat_completion_source)) {
        $('#openai_max_context').attr('max', getMaxContextOpenAI(value));
        oai_settings.openai_max_context = Math.min(oai_settings.openai_max_context, Number($('#openai_max_context').attr('max')));
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');

        $('#openai_reverse_proxy').attr('placeholder', 'https://api.openai.com/v1');

        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MISTRALAI) {
        const maxContext = getMistralMaxContext(oai_settings.mistralai_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(oai_settings.openai_max_context, Number($('#openai_max_context').attr('max')));
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(mistral_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', mistral_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COHERE) {
        if (oai_settings.max_context_unlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        }
        else if (['command-light-nightly', 'command-light', 'command'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_4k);
        }
        else if (oai_settings.cohere_model.includes('command-r') || ['c4ai-aya-23', 'c4ai-aya-expanse-32b', 'command-nightly', 'command-a-vision-07-2025', 'command-a-plus-05-2026'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_128k);
        }
        else if (['command-a-03-2025'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_256k);
        }
        else if (['c4ai-aya-23-8b', 'c4ai-aya-expanse-8b'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_8k);
        }
        else if (['c4ai-aya-vision-8b', 'c4ai-aya-vision-32b'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_16k);
        }
        else {
            $('#openai_max_context').attr('max', max_4k);
        }
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.PERPLEXITY) {
        if (oai_settings.max_context_unlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        }
        else if (['sonar', 'sonar-reasoning', 'sonar-reasoning-pro', 'r1-1776'].includes(oai_settings.perplexity_model)) {
            $('#openai_max_context').attr('max', 127000);
        }
        else if (['sonar-pro'].includes(oai_settings.perplexity_model)) {
            $('#openai_max_context').attr('max', 200000);
        }
        else if (oai_settings.perplexity_model.includes('llama-3.1')) {
            const isOnline = oai_settings.perplexity_model.includes('online');
            const contextSize = isOnline ? 128 * 1024 - 4000 : 128 * 1024;
            $('#openai_max_context').attr('max', contextSize);
        }
        else {
            $('#openai_max_context').attr('max', max_128k);
        }
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.GROQ) {
        const maxContext = getGroqMaxContext(oai_settings.groq_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.AI21) {
        if (oai_settings.max_context_unlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (oai_settings.ai21_model.startsWith('jamba-')) {
            $('#openai_max_context').attr('max', max_256k);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if ([chat_completion_sources.CUSTOM, chat_completion_sources.OPENCODE].includes(oai_settings.chat_completion_source)) {
        $('#openai_max_context').attr('max', unlocked_max);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CHUTES) {
        const maxContext = getChutesMaxContext(oai_settings.chutes_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');

        calculateChutesCost();
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.ELECTRONHUB) {
        const maxContext = getElectronHubMaxContext(oai_settings.electronhub_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');

        calculateElectronHubCost();
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.NANOGPT) {
        const maxContext = getNanoGptMaxContext(oai_settings.nanogpt_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        if (oai_settings.max_context_unlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else {
            $('#openai_max_context').attr('max', max_128k);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.DEEPSEEK) {
        const maxContext = oai_settings.max_context_unlocked ? unlocked_max : max_1mil;
        $('#openai_max_context').attr('max', maxContext);

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        $('#openai_max_context').attr('max', getWorkersAiMaxContext(oai_settings.workers_ai_model, oai_settings.max_context_unlocked));
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(workers_ai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', workers_ai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COMETAPI) {
        $('#openai_max_context').attr('max', oai_settings.max_context_unlocked ? unlocked_max : max_128k);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.XAI) {
        if (oai_settings.max_context_unlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (['grok-4.5', 'grok-4.6', 'grok-4.7'].some(x => oai_settings.xai_model.includes(x))) {
            $('#openai_max_context').attr('max', max_500k);
        } else if (['grok-build', 'grok-code'].some(x => oai_settings.xai_model.includes(x))) {
            $('#openai_max_context').attr('max', max_256k);
        } else {
            $('#openai_max_context').attr('max', max_1mil);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AIMLAPI) {
        let maxContext;
        if (oai_settings.max_context_unlocked) {
            maxContext = unlocked_max;
        } else {
            const model = model_list.find(m => m.id === oai_settings.aimlapi_model);
            maxContext = (model?.info?.contextLength ?? model?.context_length) || max_32k;
            console.log('[AI/ML API] Model CTX:', model?.info?.contextLength);
        }

        $('#openai_max_context')
            .prop('max', maxContext)
            .val(Math.min(Number(oai_settings.openai_max_context), maxContext))
            .trigger('input');

        $('#temp_openai')
            .prop('max', oai_max_temp)
            .val(Number(oai_settings.temp_openai))
            .trigger('input');

        oai_settings.openai_max_context = Number($('#openai_max_context').val());
        oai_settings.temp_openai = Number($('#temp_openai').val());
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COHERE) {
        oai_settings.pres_pen_openai = Math.min(Math.max(0, oai_settings.pres_pen_openai), 1);
        $('#pres_pen_openai').attr('max', 1).attr('min', 0).val(oai_settings.pres_pen_openai).trigger('input');
        oai_settings.freq_pen_openai = Math.min(Math.max(0, oai_settings.freq_pen_openai), 1);
        $('#freq_pen_openai').attr('max', 1).attr('min', 0).val(oai_settings.freq_pen_openai).trigger('input');
    } else {
        $('#pres_pen_openai').attr('max', 2).attr('min', -2).val(oai_settings.pres_pen_openai).trigger('input');
        $('#freq_pen_openai').attr('max', 2).attr('min', -2).val(oai_settings.freq_pen_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MOONSHOT) {
        const maxContext = getMoonshotMaxContext(oai_settings.moonshot_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.FIREWORKS) {
        const maxContext = getFireworksMaxContext(oai_settings.fireworks_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        const maxContext = getSiliconflowMaxContext(oai_settings.siliconflow_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        const maxContext = oai_settings.max_context_unlocked ? unlocked_max : max_1mil;
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AWS_BEDROCK) {
        const maxContext = oai_settings.max_context_unlocked
            ? unlocked_max
            : isClaudeOneMillionContextModel(oai_settings.aws_bedrock_model)
                ? max_1mil
                : max_200k;
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.ZAI) {
        const maxContext = getZaiMaxContext(oai_settings.zai_model, oai_settings.max_context_unlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    for (const [key, wanted] of wantedValues) {
        rememberModelLimit(key, wanted);
    }

    saveSettingsDebounced();
    updateFeatureSupportFlags();
    eventSource.emit(event_types.CHATCOMPLETION_MODEL_CHANGED, value);
}

async function onOpenrouterModelSortChange() {
    await getStatusOpen();
}

async function onChutesModelSortChange() {
    await getStatusOpen();
}

async function onElectronHubModelSortChange() {
    await getStatusOpen();
}

async function onNewPresetClick() {
    const content = document.createElement('div');
    const heading = document.createElement('h3');
    heading.textContent = t`Preset name:`;
    const hint = document.createElement('p');
    hint.textContent = t`Hint: Use a character/group name to bind preset to a specific chat.`;
    const feedback = document.createElement('p');
    feedback.setAttribute('role', 'status');
    feedback.hidden = true;
    content.append(heading, hint, feedback);

    const popup = new Popup(content, POPUP_TYPE.INPUT, oai_settings.preset_settings_openai, {
        label: heading,
        inputLabel: heading,
        inputDescription: hint,
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        async onClosing(popup) {
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const name = popup.mainInput.value;
            feedback.hidden = false;
            if (!name.trim()) {
                popup.mainInput.setAttribute('aria-invalid', 'true');
                feedback.textContent = t`Preset name cannot be empty`;
                popup.mainInput.focus();
                return false;
            }

            popup.mainInput.readOnly = true;
            const buttons = [popup.okButton, popup.cancelButton, popup.closeButton];
            for (const button of buttons) button.disabled = true;
            popup.okButton.setAttribute('aria-busy', 'true');
            feedback.textContent = t`Saving…`;
            try {
                await saveOpenAIPreset(name, oai_settings);
                toastr.success(t`Preset saved`);
                // The file is saved even if an extension later fails to apply it.
                void getPresetApplicationPromise().catch(error => {
                    toastr.error(toUserFacingErrorText(error), t`Preset saved, but could not be applied.`);
                });
                return true;
            } catch (error) {
                feedback.textContent = toUserFacingErrorText(error);
                popup.mainInput.focus();
                return false;
            } finally {
                popup.mainInput.readOnly = false;
                for (const button of buttons) button.disabled = false;
                popup.okButton.removeAttribute('aria-busy');
            }
        },
    });
    popup.mainInput.addEventListener('input', () => {
        popup.mainInput.removeAttribute('aria-invalid');
        feedback.hidden = true;
    });
    await popup.show();
}

function onReverseProxyInput() {
    oai_settings.reverse_proxy = String($(this).val());
    $('.reverse_proxy_warning').toggle(oai_settings.reverse_proxy != '');
    saveSettingsDebounced();
}

async function onConnectButtonClick(e) {
    e.stopPropagation();
    if (isConnectionValidationSuspended()) return;

    try {
        await readSecretState();

        /** @type {Object.<string, {key: string, selector: string, proxy?: boolean, keyless?: boolean}>} */
        const apiSourceConfig = {
            [chat_completion_sources.OPENROUTER]: { key: SECRET_KEYS.OPENROUTER, selector: '#api_key_openrouter', proxy: false },
            [chat_completion_sources.MAKERSUITE]: { key: SECRET_KEYS.MAKERSUITE, selector: '#api_key_makersuite', proxy: true },
            [chat_completion_sources.CLAUDE]: { key: SECRET_KEYS.CLAUDE, selector: '#api_key_claude', proxy: true },
            [chat_completion_sources.OPENAI]: { key: SECRET_KEYS.OPENAI, selector: '#api_key_openai', proxy: true },
            [chat_completion_sources.OPENCODE]: { key: SECRET_KEYS.OPENCODE, selector: '#api_key_opencode', proxy: false },
            [chat_completion_sources.AI21]: { key: SECRET_KEYS.AI21, selector: '#api_key_ai21', proxy: false },
            [chat_completion_sources.MISTRALAI]: { key: SECRET_KEYS.MISTRALAI, selector: '#api_key_mistralai', proxy: true },
            [chat_completion_sources.CUSTOM]: { key: SECRET_KEYS.CUSTOM, selector: '#api_key_custom', proxy: false, keyless: true },
            [chat_completion_sources.COHERE]: { key: SECRET_KEYS.COHERE, selector: '#api_key_cohere', proxy: false },
            [chat_completion_sources.PERPLEXITY]: { key: SECRET_KEYS.PERPLEXITY, selector: '#api_key_perplexity', proxy: false },
            [chat_completion_sources.GROQ]: { key: SECRET_KEYS.GROQ, selector: '#api_key_groq', proxy: false },
            [chat_completion_sources.SILICONFLOW]: { key: SECRET_KEYS.SILICONFLOW, selector: '#api_key_siliconflow', proxy: false },
            [chat_completion_sources.ELECTRONHUB]: { key: SECRET_KEYS.ELECTRONHUB, selector: '#api_key_electronhub', proxy: false },
            [chat_completion_sources.NANOGPT]: { key: SECRET_KEYS.NANOGPT, selector: '#api_key_nanogpt', proxy: false },
            [chat_completion_sources.DEEPSEEK]: { key: SECRET_KEYS.DEEPSEEK, selector: '#api_key_deepseek', proxy: true },
            [chat_completion_sources.XAI]: { key: SECRET_KEYS.XAI, selector: '#api_key_xai', proxy: true },
            [chat_completion_sources.AIMLAPI]: { key: SECRET_KEYS.AIMLAPI, selector: '#api_key_aimlapi', proxy: false },
            [chat_completion_sources.MOONSHOT]: { key: SECRET_KEYS.MOONSHOT, selector: '#api_key_moonshot', proxy: true },
            [chat_completion_sources.FIREWORKS]: { key: SECRET_KEYS.FIREWORKS, selector: '#api_key_fireworks', proxy: false },
            [chat_completion_sources.COMETAPI]: { key: SECRET_KEYS.COMETAPI, selector: '#api_key_cometapi', proxy: false },
            [chat_completion_sources.AZURE_OPENAI]: { key: SECRET_KEYS.AZURE_OPENAI, selector: '#api_key_azure_openai', proxy: false },
            [chat_completion_sources.ZAI]: { key: SECRET_KEYS.ZAI, selector: '#api_key_zai', proxy: true },
            [chat_completion_sources.CHUTES]: { key: SECRET_KEYS.CHUTES, selector: '#api_key_chutes', proxy: false },
            [chat_completion_sources.POLLINATIONS]: { key: SECRET_KEYS.POLLINATIONS, selector: '#api_key_pollinations', proxy: false, keyless: oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS },
            [chat_completion_sources.WORKERS_AI]: { key: SECRET_KEYS.WORKERS_AI, selector: '#api_key_workers_ai', proxy: false },
            [chat_completion_sources.MINIMAX]: { key: SECRET_KEYS.MINIMAX, selector: '#api_key_minimax', proxy: false },
            [chat_completion_sources.AWS_BEDROCK]: { key: SECRET_KEYS.AWS_BEDROCK, selector: '#api_key_aws_bedrock', proxy: false },
        };

        // Vertex AI Express version - use API key
        if (oai_settings.vertexai_auth_mode === 'express') {
            apiSourceConfig[chat_completion_sources.VERTEXAI] = { key: SECRET_KEYS.VERTEXAI, selector: '#api_key_vertexai', proxy: true };
        }

        if (oai_settings.chat_completion_source === chat_completion_sources.VERTEXAI
            && oai_settings.vertexai_auth_mode === 'express'
            && isVertexAiClaudeModelId()
            && !oai_settings.reverse_proxy) {
            toastr.error(t`Claude on Vertex AI requires Full mode service account authentication or a reverse proxy.`);
            return;
        }

        // Vertex AI Full version - use service account
        if (oai_settings.chat_completion_source === chat_completion_sources.VERTEXAI && oai_settings.vertexai_auth_mode === 'full') {
            if (!secret_state[SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT]) {
                toastr.error(t`Service Account JSON is required for Vertex AI full version. Please validate and save your Service Account JSON.`);
                return;
            }
        }

        // Other generic configs
        const config = apiSourceConfig[oai_settings.chat_completion_source];
        if (config) {
            const apiKey = String($(config.selector).val()).trim();
            if (apiKey.length) {
                await writeSecret(config.key, apiKey);
            }

            if (!secret_state[config.key] && (!config.proxy || !oai_settings.reverse_proxy) && !config.keyless) {
                toastr.error(t`Please enter an API key or select a saved key.`);
                return;
            }
        }

        startStatusLoading();
        saveSettingsDebounced();
        await getStatusOpen();
    } catch (error) {
        toastr.error(toUserFacingErrorText(error));
        resultCheckStatus();
    }

}

function toggleChatCompletionForms() {
    applyCustomModelOptionsForSource(oai_settings.chat_completion_source);

    if (oai_settings.chat_completion_source == chat_completion_sources.CLAUDE) {
        $('#model_claude_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.OPENAI) {
        if (oai_settings.show_external_models && (!Array.isArray(model_list) || model_list.length == 0)) {
            // Wait until the models list is loaded so that we could show a proper saved model
        }
        else {
            $('#model_openai_select').trigger('change');
        }
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.MAKERSUITE) {
        $('#model_google_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.VERTEXAI) {
        $('#model_vertexai_select').trigger('change');
        // Update UI based on authentication mode
        onVertexAIAuthModeChange.call($('#vertexai_auth_mode')[0]);
    }
    else if (oai_settings.chat_completion_source === chat_completion_sources.OPENCODE) {
        $('#model_opencode_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.OPENROUTER) {
        $('#model_openrouter_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.AI21) {
        $('#model_ai21_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.MISTRALAI) {
        $('#model_mistralai_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.COHERE) {
        $('#model_cohere_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.PERPLEXITY) {
        $('#model_perplexity_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.GROQ) {
        $('#model_groq_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.CHUTES) {
        $('#model_chutes_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.SILICONFLOW) {
        $('#model_siliconflow_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.MINIMAX) {
        $('#model_minimax_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.AWS_BEDROCK) {
        $('#model_aws_bedrock_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.ELECTRONHUB) {
        $('#model_electronhub_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.NANOGPT) {
        $('#model_nanogpt_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.CUSTOM) {
        $('#model_custom_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.DEEPSEEK) {
        $('#model_deepseek_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.AIMLAPI) {
        $('#model_aimlapi_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.XAI) {
        $('#model_xai_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.POLLINATIONS) {
        $('#pollinations_key_section').toggle(oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.AUTHENTICATED);
        $('#model_pollinations_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.MOONSHOT) {
        $('#model_moonshot_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.FIREWORKS) {
        $('#model_fireworks_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.COMETAPI) {
        $('#model_cometapi_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.AZURE_OPENAI) {
        $('#azure_openai_model').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.ZAI) {
        $('#model_zai_select').trigger('change');
    }
    else if (oai_settings.chat_completion_source == chat_completion_sources.WORKERS_AI) {
        $('#model_workers_ai_select').trigger('change');
    }

    $('[data-source]').each(function () {
        const mode = $(this).data('source-mode');
        const validSources = $(this).data('source').split(',');
        const validCustomFormats = String($(this).data('custom-api-format') ?? '').split(',').filter(Boolean);
        const matchesCustomFormat = oai_settings.chat_completion_source !== chat_completion_sources.CUSTOM
            || validCustomFormats.length === 0
            || validCustomFormats.includes(oai_settings.custom_api_format);
        const matches = validSources.includes(oai_settings.chat_completion_source) && matchesCustomFormat;
        $(this).toggle(mode !== 'except' ? matches : !matches);
    });

    setToolReasoningControls();
}

/**
 * Sends a short message with the settings in the API panel and reports whether a reply came.
 * @param {string} [model] The model in use when omitted
 */
export async function testApiConnection(model = getChatCompletionModel()) {
    // Check if the previous request is still in progress
    if (is_send_press) {
        toastr.info(t`Please wait for the previous request to complete.`);
        return;
    }

    try {
        const reply = await sendOpenAIRequest('quiet', [{ 'role': 'user', 'content': 'Hi' }], new AbortController().signal, { model });
        console.log(reply);
        toastr.success(t`API connection successful!`, model);
    }
    catch (err) {
        toastr.error(t`Could not get a reply from API. Check your connection settings / API key and try again.`, model);
    }
}

function reconnectOpenAi() {
    if (isConnectionValidationSuspended()) {
        cancelStatusCheck('OpenAI reconnection deferred');
        return;
    }

    if (main_api == 'openai') {
        setOnlineStatus('no_connection');
        resultCheckStatus();
        $('#api_button_openai').trigger('click');
    }
}

function onProxyAccessKeyShowClick() {
    $('#openai_proxy_access_key').toggleClass('masked-secret');
    $(this).toggleClass('fa-eye-slash fa-eye');
}

async function onCustomizeParametersClick() {
    const template = $(await renderTemplateAsync('customEndpointAdditionalParameters'));
    const parameters = getAdditionalParametersForSource(oai_settings);

    template.find('#custom_include_body').val(parameters.include_body).on('input', function () {
        void editAdditionalParameters({ include_body: String($(this).val()) });
    });

    template.find('#custom_exclude_body').val(parameters.exclude_body).on('input', function () {
        void editAdditionalParameters({ exclude_body: String($(this).val()) });
    });

    template.find('#custom_include_headers').val(parameters.include_headers).on('input', function () {
        void editAdditionalParameters({ include_headers: String($(this).val()) });
    });

    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: true, large: true });
}

/**
 * Check if the model supports image inlining
 * @returns {boolean} True if the model supports image inlining
 */
export function isImageInliningSupported(settings = oai_settings) {
    if (main_api !== 'openai') {
        return false;
    }

    if (!settings.media_inlining) {
        return false;
    }

    // gultra just isn't being offered as multimodal, thanks google.
    const visionSupportedModels = [
        // OpenAI
        'chatgpt-4o-latest',
        'gpt-4-turbo',
        'gpt-4-vision',
        'gpt-4.1',
        'gpt-4.5-preview',
        'gpt-4o',
        'gpt-5',
        'gpt-6',
        'o1',
        'o3',
        'o4-mini',
        // Claude
        'claude-fable-5',
        'claude-mythos-5',
        'claude-opus-5',
        'claude-sonnet-5',
        'claude-haiku-5',
        'claude-3',
        'claude-opus-4',
        'claude-sonnet-4',
        'claude-haiku-4',
        // Cohere
        'c4ai-aya-vision',
        'command-a-vision',
        'command-a-plus',
        // Google AI Studio
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemini-exp-1206',
        'learnlm',
        'gemini-robotics',
        'gemma-3-27b',
        'gemma-3-12b',
        'gemma-3-4b',
        'gemma-4',
        // MistralAI
        'mistral-small-2503',
        'mistral-small-2506',
        'mistral-small-latest',
        'mistral-medium-latest',
        'mistral-medium-2505',
        'mistral-medium-2508',
        'pixtral',
        // Moonshot
        'moonshot-v1-8k-vision-preview',
        'moonshot-v1-32k-vision-preview',
        'moonshot-v1-128k-vision-preview',
        'kimi-k2.5',
        'kimi-latest',
        // Z.AI (GLM)
        'glm-5.4',
        'glm-5.3-flash',
        'glm-4.5v',
        'glm-4.6v',
        'autoglm-phone',
        // MiniMax
        'MiniMax-M4',
        'MiniMax-M3',
        // SiliconFlow
        'Qwen/Qwen3-VL-32B-Instruct',
        'Qwen/Qwen3-VL-8B-Instruct',
        'Qwen/Qwen3-VL-235B-A22B-Instruct',
        'Qwen/Qwen3-VL-30B-A3B-Instruct',
        'zai-org/GLM-4.5V',
    ];

    switch (settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.AZURE_OPENAI: {
            const modelToCheck = settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI
                ? settings.azure_openai_model
                : settings.openai_model;
            return visionSupportedModels.some(model =>
                modelToCheck.includes(model)
                && ['gpt-4-turbo-preview', 'o1-mini', 'o3-mini'].some(x => !modelToCheck.includes(x)),
            );
        }
        case chat_completion_sources.MAKERSUITE:
            return visionSupportedModels.some(model => settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return visionSupportedModels.some(model => settings.vertexai_model.includes(model));
        case chat_completion_sources.CLAUDE:
            return visionSupportedModels.some(model => settings.claude_model.includes(model));
        case chat_completion_sources.DEEPSEEK:
            return ['deepseek-v4-flash-vision-exp', 'deepseek-flash'].includes(settings.deepseek_model);
        case chat_completion_sources.CUSTOM:
            return true;
        case chat_completion_sources.COHERE:
            return visionSupportedModels.some(model => settings.cohere_model.includes(model));
        case chat_completion_sources.COMETAPI:
            return true;
        case chat_completion_sources.AWS_BEDROCK:
            return Boolean(getAwsBedrockModelCapabilities(settings.aws_bedrock_model)?.images);
        case chat_completion_sources.ZAI:
            return visionSupportedModels.some(model => settings.zai_model.includes(model));
        case chat_completion_sources.MINIMAX:
            return visionSupportedModels.some(model => settings.minimax_model.includes(model));
        case chat_completion_sources.SILICONFLOW:
            return visionSupportedModels.some(model => settings.siliconflow_model.includes(model));
        default: {
            const modelId = getChatCompletionModel(settings);
            return modelAcceptsImages(settings.chat_completion_source, model_list.find(model => model.id === modelId));
        }
    }
}

/**
 * Check if the model supports video inlining
 * @returns {boolean} True if the model supports video inlining
 */
export function isVideoInliningSupported(settings = oai_settings) {
    if (main_api !== 'openai') {
        return false;
    }

    if (!settings.media_inlining) {
        return false;
    }

    const videoSupportedModels = [
        // Gemini
        'gemini-2.0',
        'gemini-2.5',
        'gemini-exp-1206',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemma-4',
        // Z.AI (GLM)
        'glm-5.4',
        'glm-5.3-flash',
        'glm-4.5v',
        'glm-4.6v',
        // MiniMax
        'MiniMax-M4',
        'MiniMax-M3',
    ];

    switch (settings.chat_completion_source) {
        case chat_completion_sources.MAKERSUITE:
            return videoSupportedModels.some(model => settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return videoSupportedModels.some(model => settings.vertexai_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === settings.openrouter_model)?.architecture?.input_modalities?.includes('video'));
        case chat_completion_sources.MOONSHOT:
            return Boolean(model_list.find(model => model.id === settings.moonshot_model)?.supports_video_in);
        case chat_completion_sources.ZAI:
            return videoSupportedModels.some(model => settings.zai_model.includes(model));
        case chat_completion_sources.MINIMAX:
            return videoSupportedModels.some(model => settings.minimax_model.includes(model));
        case chat_completion_sources.CUSTOM:
            return true;
        default:
            return false;
    }
}

/**
 * Check if the model supports video inlining
 * @returns {boolean} True if the model supports audio inlining
 */
export function isAudioInliningSupported(settings = oai_settings) {
    if (main_api !== 'openai') {
        return false;
    }

    if (!settings.media_inlining) {
        return false;
    }

    const audioSupportedModels = [
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemini-exp-1206',
        'gpt-4o-audio',
        'gpt-4o-realtime',
        'gpt-4o-mini-audio',
        'gpt-4o-mini-realtime',
        'gpt-audio',
        'gpt-realtime',
        'gpt-6.3-astra',
    ];

    switch (settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
            return audioSupportedModels.some(model => settings.openai_model.includes(model));
        case chat_completion_sources.MAKERSUITE:
            return audioSupportedModels.some(model => settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return audioSupportedModels.some(model => settings.vertexai_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === settings.openrouter_model)?.architecture?.input_modalities?.includes('audio'));
        case chat_completion_sources.CUSTOM:
            return true;
        default:
            return false;
    }
}

/**
 * Gets the tool-call reasoning forwarding mode.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {string} Reasoning forwarding mode
 */
function getToolReasoningMode(settings = oai_settings) {
    const mode = String(settings.tool_reasoning_mode ?? '');
    if (Object.values(tool_reasoning_modes).includes(mode)) {
        return mode;
    }
    return tool_reasoning_modes.DISABLED;
}

/**
 * Gets the effective tool-call reasoning forwarding mode.
 * Interleaved thinking requires explicit reasoning requests.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {string} Effective reasoning forwarding mode
 */
function getEffectiveToolReasoningMode(settings = oai_settings) {
    if (!settings.show_thoughts) {
        return tool_reasoning_modes.DISABLED;
    }

    return getToolReasoningMode(settings);
}

function isCustomGeminiGenerateContent(settings = oai_settings) {
    return settings.chat_completion_source === chat_completion_sources.CUSTOM
        && settings.custom_api_format === custom_api_formats.GEMINI_GENERATE_CONTENT;
}

/**
 * Check whether legacy tool continuations replay the turn's reasoning_content.
 * Keep this replay predicate scoped to Chat Completions; native-format continuations
 * have their own representation. Request normalization remains in the backend.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @param {string} model Model id
 * @returns {boolean} Whether tool turns replay reasoning_content
 */
function replaysToolReasoningContent(settings, model = getChatCompletionModel(settings)) {
    const source = settings.chat_completion_source;
    if (reasoning_content_replay_providers.includes(source)) {
        return true;
    }
    const isCompat = (source === chat_completion_sources.CUSTOM
        && (settings.custom_api_format ?? custom_api_formats.OPENAI_COMPAT) === custom_api_formats.OPENAI_COMPAT)
        || (source === chat_completion_sources.OPENCODE
            && (settings.opencode_api_format ?? OPENCODE_API_FORMAT.OPENAI_COMPAT) === OPENCODE_API_FORMAT.OPENAI_COMPAT);
    if (!isCompat) {
        return false;
    }
    const lastSegment = String(model ?? '').trim().toLowerCase().split('/').pop() ?? '';
    return lastSegment.startsWith('deepseek-v4') || lastSegment.startsWith('deepseek-flash');
}

/**
 * Moonshot partial mode continues reasoning natively only from reasoning_content. Start Reply With and the
 * continued message stay text: they are part of the reply, whose reasoning is parsed from the reply text.
 * @param {ChatCompletion} chatCompletion
 */
function moveHiddenPrefillReasoning(chatCompletion) {
    const prefill = chatCompletion.getMessages().flatten().findLast(message => message.isSendable());
    if (prefill?.role !== 'assistant' || prefill.fields || typeof prefill.content !== 'string'
        || prefill.identifier === 'bias' || prefill.identifier === 'continuePrefill') {
        return;
    }
    const parsed = parsePrefillReasoning(prefill.content);
    if (parsed) {
        prefill.content = parsed.content;
        prefill.reasoningContent = parsed.reasoning;
    }
}

/**
 * Check if the model supports encrypted reasoning signatures.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {boolean} True if reasoning signatures should be included in the request
 */
export function isReasoningSignatureSupported(settings = oai_settings) {
    const isGoogle = usesGeminiGenerateContent(settings);
    // Need a more crunchy check for OpenRouter: look for Gemini models
    const isOpenRouterGemini = settings.chat_completion_source === chat_completion_sources.OPENROUTER && /google\/gemini/i.test(settings.openrouter_model);
    return isGoogle || isOpenRouterGemini;
}

/**
 * Proxy stuff
 */
export function loadProxyPresets(settings) {
    let proxyPresets = settings.proxies;
    selected_proxy = settings.selected_proxy || selected_proxy;
    if (!Array.isArray(proxyPresets) || proxyPresets.length === 0) {
        proxyPresets = proxies;
    } else {
        proxies = proxyPresets;
    }

    $('#openai_proxy_preset').empty();

    for (const preset of proxyPresets) {
        const option = document.createElement('option');
        option.innerText = preset.name;
        option.value = preset.name;
        option.selected = preset.name === 'None';
        $('#openai_proxy_preset').append(option);
    }
    $('#openai_proxy_preset').val(selected_proxy.name);
    setProxyPreset(selected_proxy.name, selected_proxy.url, selected_proxy.password);
}

function setProxyPreset(name, url, password) {
    const preset = proxies.find(p => p.name === name);
    if (preset) {
        preset.url = url;
        preset.password = password;
        selected_proxy = preset;
    } else {
        let new_proxy = { name, url, password };
        proxies.push(new_proxy);
        selected_proxy = new_proxy;
    }

    $('#openai_reverse_proxy_name').val(name);
    oai_settings.reverse_proxy = url;
    $('#openai_reverse_proxy').val(oai_settings.reverse_proxy);
    oai_settings.proxy_password = password;
    $('#openai_proxy_access_key').val(oai_settings.proxy_password);
    reconnectOpenAi();
}

function onProxyPresetChange() {
    const value = String($('#openai_proxy_preset').find(':selected').val());
    const selectedPreset = proxies.find(preset => preset.name === value);

    if (selectedPreset) {
        setProxyPreset(selectedPreset.name, selectedPreset.url, selectedPreset.password);
    } else {
        console.error(t`Proxy preset '${value}' not found in proxies array.`);
    }
    saveSettingsDebounced();
}

$('#save_proxy').on('click', async function () {
    const presetName = $('#openai_reverse_proxy_name').val();
    const reverseProxy = $('#openai_reverse_proxy').val();
    const proxyPassword = $('#openai_proxy_access_key').val();

    setProxyPreset(presetName, reverseProxy, proxyPassword);
    saveSettingsDebounced();
    toastr.success(t`Proxy Saved`);
    if ($('#openai_proxy_preset').val() !== presetName) {
        const option = document.createElement('option');
        option.text = String(presetName);
        option.value = String(presetName);

        $('#openai_proxy_preset').append(option);
    }
    $('#openai_proxy_preset').val(presetName);
});

$('#delete_proxy').on('click', async function () {
    const presetName = $('#openai_reverse_proxy_name').val();
    const index = proxies.findIndex(preset => preset.name === presetName);

    if (index !== -1) {
        proxies.splice(index, 1);
        $('#openai_proxy_preset option[value="' + presetName + '"]').remove();

        if (proxies.length > 0) {
            const newIndex = Math.max(0, index - 1);
            selected_proxy = proxies[newIndex];
        } else {
            selected_proxy = { name: 'None', url: '', password: '' };
        }

        $('#openai_reverse_proxy_name').val(selected_proxy.name);
        oai_settings.reverse_proxy = selected_proxy.url;
        $('#openai_reverse_proxy').val(selected_proxy.url);
        oai_settings.proxy_password = selected_proxy.password;
        $('#openai_proxy_access_key').val(selected_proxy.password);

        saveSettingsDebounced();
        $('#openai_proxy_preset').val(selected_proxy.name);
        toastr.success(t`Proxy Deleted`);
    } else {
        toastr.error(t`Could not find proxy with name '${presetName}'`);
    }
});

function runProxyCallback(_, value) {
    if (!value) {
        return selected_proxy?.name || '';
    }

    const proxyNames = proxies.map(preset => preset.name);
    const fuse = new Fuse(proxyNames);
    const result = fuse.search(value);

    if (result.length === 0) {
        toastr.warning(t`Proxy preset '${value}' not found`);
        return '';
    }

    const foundName = result[0].item;
    $('#openai_proxy_preset').val(foundName).trigger('change');
    return foundName;
}

/**
 * Handle Vertex AI authentication mode change
 */
function onVertexAIAuthModeChange() {
    const authMode = String($(this).val());
    oai_settings.vertexai_auth_mode = authMode;

    $('#vertexai_form [data-mode]').each(function () {
        const mode = $(this).data('mode');
        $(this).toggle(mode === authMode);
        $(this).find('option').toggle(mode === authMode);
    });

    saveSettingsDebounced();
}

/**
 * Validate Vertex AI service account JSON
 */
async function onVertexAIValidateServiceAccount() {
    const jsonContent = String($('#vertexai_service_account_json').val()).trim();

    if (!jsonContent) {
        toastr.error(t`Please enter Service Account JSON content`);
        return;
    }

    let serviceAccount;
    try {
        serviceAccount = JSON.parse(jsonContent);
    } catch {
        toastr.error(t`Invalid JSON format`);
        updateVertexAIServiceAccountStatus(false, t`Invalid JSON format`);
        return;
    }
    try {
        const requiredFields = ['type', 'project_id', 'private_key', 'client_email', 'client_id'];
        const missingFields = requiredFields.filter(field => !serviceAccount[field]);

        if (missingFields.length > 0) {
            toastr.error(t`Missing required fields: ${missingFields.join(', ')}`);
            updateVertexAIServiceAccountStatus(false, t`Missing fields: ${missingFields.join(', ')}`);
            return;
        }

        if (serviceAccount.type !== 'service_account') {
            toastr.error(t`Invalid service account type. Expected "service_account"`);
            updateVertexAIServiceAccountStatus(false, t`Invalid service account type`);
            return;
        }

        // Save to backend secret storage
        const keyLabel = serviceAccount.client_email || '';
        await writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, jsonContent, keyLabel);

        // Show success status
        updateVertexAIServiceAccountStatus(true, `Project: ${serviceAccount.project_id}, Email: ${serviceAccount.client_email}`);

        toastr.success(t`Service Account JSON is valid and saved securely`);
        saveSettingsDebounced();
    } catch (error) {
        toastr.error(toUserFacingErrorText(error));
    }
}

/**
 * Clear Vertex AI service account JSON
 */
async function onVertexAIClearServiceAccount() {
    try {
        // Clear the editor only after the stored key was deleted.
        await writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, '');
        $('#vertexai_service_account_json').val('');

        updateVertexAIServiceAccountStatus(false);
        toastr.info(t`Service Account JSON cleared`);
        saveSettingsDebounced();
    } catch (error) {
        toastr.error(toUserFacingErrorText(error));
    }

}

/**
 * Handle Vertex AI service account JSON input change
 */
function onVertexAIServiceAccountJsonChange() {
    const jsonContent = String($(this).val()).trim();

    // Autocomplete has been triggered, don't validate if the input is a UUID
    if (isUuid(jsonContent)) {
        return;
    }

    if (jsonContent) {
        // Auto-validate when content is pasted
        try {
            const serviceAccount = JSON.parse(jsonContent);
            const requiredFields = ['type', 'project_id', 'private_key', 'client_email'];
            const hasAllFields = requiredFields.every(field => serviceAccount[field]);

            if (hasAllFields && serviceAccount.type === 'service_account') {
                updateVertexAIServiceAccountStatus(false, t`JSON appears valid - click "Validate JSON" to save`);
            } else {
                updateVertexAIServiceAccountStatus(false, t`Incomplete or invalid JSON`);
            }
        } catch (error) {
            updateVertexAIServiceAccountStatus(false, t`Invalid JSON format`);
        }
    } else {
        updateVertexAIServiceAccountStatus(false);
    }

    // Don't save settings automatically
    // saveSettingsDebounced();
}

/**
 * Update the Vertex AI service account status display
 * @param {boolean} isValid - Whether the service account is valid
 * @param {string} message - Status message to display
 */
function updateVertexAIServiceAccountStatus(isValid = false, message = '') {
    const statusDiv = $('#vertexai_service_account_status');
    const infoSpan = $('#vertexai_service_account_info');

    // If no explicit message provided, check if we have a saved service account
    if (!message && secret_state[SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT]) {
        isValid = true;
        message = t`Service Account JSON is saved and ready to use`;
    }

    if (isValid && message) {
        infoSpan.html(`<i class="fa-solid fa-check-circle" style="color: green;"></i> ${message}`);
        statusDiv.show();
    } else if (!isValid && message) {
        infoSpan.html(`<i class="fa-solid fa-exclamation-triangle" style="color: orange;"></i> ${message}`);
        statusDiv.show();
    } else {
        statusDiv.hide();
    }
}

function updateFeatureSupportFlags() {
    const featureFlags = {
        openai_function_calling_supported: ToolManager.isToolCallingSupported(),
        openai_image_inlining_supported: isImageInliningSupported(),
        openai_video_inlining_supported: isVideoInliningSupported(),
        openai_audio_inlining_supported: isAudioInliningSupported(),
    };

    for (const [key, value] of Object.entries(featureFlags)) {
        const element = document.getElementById(key);
        if (element) {
            element.dataset.ccToggle = String(value ?? false);
        }
    }
}

export function initOpenAI() {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'proxy',
        callback: runProxyCallback,
        returns: 'current proxy',
        namedArgumentList: [],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'name',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
                enumProvider: () => proxies.map(preset => new SlashCommandEnumValue(preset.name, preset.url)),
            }),
        ],
        helpString: 'Sets a proxy preset by name.',
    }));

    $('#test_api_button').on('click', () => testApiConnection());

    $('#temp_openai').on('input', function () {
        oai_settings.temp_openai = Number($(this).val());
        $('#temp_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    $('#freq_pen_openai').on('input', function () {
        oai_settings.freq_pen_openai = Number($(this).val());
        $('#freq_pen_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    $('#pres_pen_openai').on('input', function () {
        oai_settings.pres_pen_openai = Number($(this).val());
        $('#pres_pen_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    for (const [key, selector] of Object.entries(MODEL_LIMITED_SETTINGS)) {
        // Once edited, a limit no longer stands in for it, even when the same number is entered again.
        $(selector).on('input', () => {
            if (modelLimits.get(key)?.applied !== oai_settings[key]) modelLimits.delete(key);
        });
    }

    $('#top_p_openai').on('input', function () {
        oai_settings.top_p_openai = Number($(this).val());
        $('#top_p_counter_openai').val(Number($(this).val()).toFixed(2));
        saveSettingsDebounced();
    });

    $('#top_k_openai').on('input', function () {
        oai_settings.top_k_openai = Number($(this).val());
        $('#top_k_counter_openai').val(Number($(this).val()).toFixed(0));
        saveSettingsDebounced();
    });

    $('#top_a_openai').on('input', function () {
        oai_settings.top_a_openai = Number($(this).val());
        $('#top_a_counter_openai').val(Number($(this).val()));
        saveSettingsDebounced();
    });

    $('#min_p_openai').on('input', function () {
        oai_settings.min_p_openai = Number($(this).val());
        $('#min_p_counter_openai').val(Number($(this).val()));
        saveSettingsDebounced();
    });

    $('#repetition_penalty_openai').on('input', function () {
        oai_settings.repetition_penalty_openai = Number($(this).val());
        $('#repetition_penalty_counter_openai').val(Number($(this).val()));
        saveSettingsDebounced();
    });

    $('#openai_max_context').on('input', function () {
        oai_settings.openai_max_context = Number($(this).val());
        $('#openai_max_context_counter').val(`${$(this).val()}`);
        calculateOpenRouterCost();
        calculateElectronHubCost();
        calculateChutesCost();
        saveSettingsDebounced();
    });

    $('#openai_max_tokens').on('input', function () {
        oai_settings.openai_max_tokens = Number($(this).val());
        calculateOpenRouterCost();
        calculateElectronHubCost();
        calculateChutesCost();
        saveSettingsDebounced();
    });

    $('#stream_toggle').on('change', function () {
        oai_settings.stream_openai = !!$('#stream_toggle').prop('checked');
        updateCustomEndpointPreview();
        saveSettingsDebounced();
    });

    $('#use_sysprompt').on('change', function () {
        oai_settings.use_sysprompt = !!$('#use_sysprompt').prop('checked');
        saveSettingsDebounced();
    });

    $('#claude_fast_mode').on('input change', function () {
        oai_settings.claude_fast_mode = !!$('#claude_fast_mode').prop('checked');
        saveSettingsDebounced();
    });

    $('#send_if_empty_textarea').on('input', function () {
        oai_settings.send_if_empty = String($('#send_if_empty_textarea').val());
        saveSettingsDebounced();
    });

    $('#impersonation_prompt_textarea').on('input', function () {
        oai_settings.impersonation_prompt = String($('#impersonation_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#newchat_prompt_textarea').on('input', function () {
        oai_settings.new_chat_prompt = String($('#newchat_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#newgroupchat_prompt_textarea').on('input', function () {
        oai_settings.new_group_chat_prompt = String($('#newgroupchat_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#newexamplechat_prompt_textarea').on('input', function () {
        oai_settings.new_example_chat_prompt = String($('#newexamplechat_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#continue_nudge_prompt_textarea').on('input', function () {
        oai_settings.continue_nudge_prompt = String($('#continue_nudge_prompt_textarea').val());
        saveSettingsDebounced();
    });

    $('#wi_format_textarea').on('input', function () {
        oai_settings.wi_format = String($('#wi_format_textarea').val());
        saveSettingsDebounced();
    });

    $('#scenario_format_textarea').on('input', function () {
        oai_settings.scenario_format = String($('#scenario_format_textarea').val());
        saveSettingsDebounced();
    });

    $('#personality_format_textarea').on('input', function () {
        oai_settings.personality_format = String($('#personality_format_textarea').val());
        saveSettingsDebounced();
    });

    $('#group_nudge_prompt_textarea').on('input', function () {
        oai_settings.group_nudge_prompt = String($('#group_nudge_prompt_textarea').val());
        saveSettingsDebounced();
    });

    eventSource.on(event_types.PRESET_RENAMED_BEFORE, ({ apiId, oldName, newName }) => {
        if (apiId === 'openai') {
            renamedPreset = { newName, preset: structuredClone(openai_settings[openai_setting_names[oldName]]) };
        }
    });

    $('#update_oai_preset').on('click', async function () {
        const name = oai_settings.preset_settings_openai;
        try {
            await saveOpenAIPreset(name, oai_settings, false);
            toastr.success(t`Preset updated`);
        } catch (error) {
            toastr.error(toUserFacingErrorText(error));
        }
    });

    $('#impersonation_prompt_restore').on('click', function () {
        oai_settings.impersonation_prompt = default_impersonation_prompt;
        $('#impersonation_prompt_textarea').val(oai_settings.impersonation_prompt);
        saveSettingsDebounced();
    });

    $('#newchat_prompt_restore').on('click', function () {
        oai_settings.new_chat_prompt = default_new_chat_prompt;
        $('#newchat_prompt_textarea').val(oai_settings.new_chat_prompt);
        saveSettingsDebounced();
    });

    $('#newgroupchat_prompt_restore').on('click', function () {
        oai_settings.new_group_chat_prompt = default_new_group_chat_prompt;
        $('#newgroupchat_prompt_textarea').val(oai_settings.new_group_chat_prompt);
        saveSettingsDebounced();
    });

    $('#newexamplechat_prompt_restore').on('click', function () {
        oai_settings.new_example_chat_prompt = default_new_example_chat_prompt;
        $('#newexamplechat_prompt_textarea').val(oai_settings.new_example_chat_prompt);
        saveSettingsDebounced();
    });

    $('#continue_nudge_prompt_restore').on('click', function () {
        oai_settings.continue_nudge_prompt = default_continue_nudge_prompt;
        $('#continue_nudge_prompt_textarea').val(oai_settings.continue_nudge_prompt);
        saveSettingsDebounced();
    });

    $('#wi_format_restore').on('click', function () {
        oai_settings.wi_format = default_wi_format;
        $('#wi_format_textarea').val(oai_settings.wi_format);
        saveSettingsDebounced();
    });

    $('#scenario_format_restore').on('click', function () {
        oai_settings.scenario_format = default_scenario_format;
        $('#scenario_format_textarea').val(oai_settings.scenario_format);
        saveSettingsDebounced();
    });

    $('#personality_format_restore').on('click', function () {
        oai_settings.personality_format = default_personality_format;
        $('#personality_format_textarea').val(oai_settings.personality_format);
        saveSettingsDebounced();
    });

    $('#group_nudge_prompt_restore').on('click', function () {
        oai_settings.group_nudge_prompt = default_group_nudge_prompt;
        $('#group_nudge_prompt_textarea').val(oai_settings.group_nudge_prompt);
        saveSettingsDebounced();
    });

    $('#openai_bypass_status_check').on('input', function () {
        oai_settings.bypass_status_check = !!$(this).prop('checked');
        getStatusOpen();
        saveSettingsDebounced();
    });

    $('#chat_completion_source').on('change', function () {
        cancelStatusCheck('Chat Completion source changed');
        model_list = [];
        applyChatCompletionSourceSelection(String($(this).find(':selected').val()));
        toggleChatCompletionForms();
        updateCustomEndpointPreview();
        saveSettingsDebounced();
        reconnectOpenAi();
        forceCharacterEditorTokenize();
        updateFeatureSupportFlags();
        eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, oai_settings.chat_completion_source);
    });

    $('#openai_show_external_models').on('input', function () {
        oai_settings.show_external_models = !!$(this).prop('checked');
        $('#openai_external_category').toggle(oai_settings.show_external_models);
        saveSettingsDebounced();
    });

    $('#openai_proxy_access_key').on('input', function () {
        oai_settings.proxy_password = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_proxy_access_key').on('copy cut', function (event) {
        if ($(this).hasClass('masked-secret')) {
            event.preventDefault();
        }
    });

    $('#claude_assistant_prefill').on('input', function () {
        oai_settings.assistant_prefill = String($(this).val());
        saveSettingsDebounced();
    });

    $('#claude_assistant_impersonation').on('input', function () {
        oai_settings.assistant_impersonation = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openrouter_use_fallback').on('input', function () {
        oai_settings.openrouter_use_fallback = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openrouter_group_models').on('input', function () {
        oai_settings.openrouter_group_models = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openrouter_sort_models').on('input', function () {
        oai_settings.openrouter_sort_models = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openrouter_allow_fallbacks').on('input', function () {
        oai_settings.openrouter_allow_fallbacks = !!$(this).prop('checked');
        updateModelProvidersWarning('#openrouter_providers_chat');
        saveSettingsDebounced();
    });

    $('#openrouter_middleout').on('input', function () {
        oai_settings.openrouter_middleout = String($(this).val());
        saveSettingsDebounced();
    });

    $('#electronhub_sort_models').on('input', function () {
        oai_settings.electronhub_sort_models = String($(this).val());
        saveSettingsDebounced();
    });

    $('#chutes_sort_models').on('input', function () {
        oai_settings.chutes_sort_models = String($(this).val());
        saveSettingsDebounced();
    });

    $('#electronhub_group_models').on('input', function () {
        oai_settings.electronhub_group_models = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#squash_system_messages').on('input', function () {
        oai_settings.squash_system_messages = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openai_media_inlining').on('input', function () {
        oai_settings.media_inlining = !!$(this).prop('checked');
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#openai_inline_image_quality').on('input', function () {
        oai_settings.inline_image_quality = String($(this).val());
        saveSettingsDebounced();
    });

    $('#continue_prefill').on('input', function () {
        oai_settings.continue_prefill = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openai_function_calling').on('input', function () {
        oai_settings.function_calling = !!$(this).prop('checked');
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#tool_call_recurse_limit').on('input', function () {
        oai_settings.tool_call_recurse_limit = Number($(this).val());
        $('#tool_call_recurse_limit_counter').val(oai_settings.tool_call_recurse_limit);
        ToolManager.RECURSE_LIMIT = oai_settings.tool_call_recurse_limit;
        saveSettingsDebounced();
    });

    $('#strip_old_tool_calls').on('input', function () {
        oai_settings.strip_old_tool_calls = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#tool_reasoning_mode').on('input', function () {
        oai_settings.tool_reasoning_mode = getToolReasoningMode({
            ...oai_settings,
            tool_reasoning_mode: String($(this).val()),
        });
        saveSettingsDebounced();
    });

    $('#seed_openai').on('input', function () {
        oai_settings.seed = Number($(this).val());
        saveSettingsDebounced();
    });

    $('#n_openai').on('input', function () {
        oai_settings.n = Number($(this).val());
        saveSettingsDebounced();
    });

    $('#custom_api_url_text').on('input', function () {
        oai_settings.custom_url = String($(this).val());
        updateCustomEndpointPreview();
        saveSettingsDebounced();
    });

    $('#custom_claude_prompt_caching').on('input', function () {
        oai_settings.custom_claude_prompt_caching = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#custom_openai_responses_websocket').on('input', function () {
        oai_settings.custom_openai_responses_websocket = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#custom_model_id').on('input', function () {
        oai_settings.custom_model = String($(this).val());
        updateCustomEndpointPreview();
        saveSettingsDebounced();
    });

    $('#custom_prompt_post_processing').on('change', function () {
        oai_settings.custom_prompt_post_processing = String($(this).val());
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#names_behavior').on('input', function () {
        oai_settings.names_behavior = Number($(this).val());
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#azure_base_url').on('input', function () {
        oai_settings.azure_base_url = String($(this).val());
        saveSettingsDebounced();
    });

    $('#azure_deployment_name').on('input', function () {
        oai_settings.azure_deployment_name = String($(this).val());
        saveSettingsDebounced();
    });

    $('#azure_api_version').on('input change', function () {
        oai_settings.azure_api_version = String($(this).val());
        saveSettingsDebounced();
    });

    $('#character_names_none').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.NONE;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_default').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.DEFAULT;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_completion').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.COMPLETION;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_content').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.CONTENT;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#continue_postifx').on('input', function () {
        oai_settings.continue_postfix = String($(this).val());
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_none').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.NONE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_space').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.SPACE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_newline').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.NEWLINE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_double_newline').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.DOUBLE_NEWLINE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#openai_show_thoughts').on('input', function () {
        oai_settings.show_thoughts = !!$(this).prop('checked');
        setToolReasoningControls();
        saveSettingsDebounced();
    });

    $('#openai_reasoning_effort').on('input', function () {
        oai_settings.reasoning_effort = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_verbosity').on('input', function () {
        oai_settings.verbosity = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_enable_web_search').on('input', function () {
        oai_settings.enable_web_search = !!$(this).prop('checked');
        calculateOpenRouterCost();
        saveSettingsDebounced();
    });

    $('#openai_request_images').on('input', function () {
        oai_settings.request_images = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#request_image_resolution').on('input', function () {
        oai_settings.request_image_resolution = String($(this).val());
        saveSettingsDebounced();
    });

    $('#request_image_aspect_ratio').on('input', function () {
        oai_settings.request_image_aspect_ratio = String($(this).val());
        saveSettingsDebounced();
    });

    if (!CSS.supports('field-sizing', 'content')) {
        $(document).on('input', '#openai_settings .autoSetHeight', function () {
            resetScrollHeight($(this));
        });
    }

    applyCustomModelOptionsToAllSources();

    if (!isMobile()) {
        $('#model_openrouter_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getOpenRouterModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_aimlapi_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getAimlapiModelTemplate,
        });
        $('#model_electronhub_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getElectronHubModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_chutes_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getChutesModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_nanogpt_select').select2({
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getNanoGptModelTemplate,
            matcher: textValueMatcher,
        });
        $('#completion_prompt_manager_popup_entry_form_injection_trigger').select2({
            placeholder: t`All types (default)`,
            width: '100%',
            closeOnSelect: false,
        });
    }

    $('#openrouter_providers_chat').on('change', function () {
        const selectedProviders = $(this).val();

        // Not a multiple select?
        if (!Array.isArray(selectedProviders)) {
            return;
        }

        oai_settings.openrouter_providers = selectedProviders;

        updateModelProvidersWarning('#openrouter_providers_chat');
        saveSettingsDebounced();
    });

    $('#openrouter_quantizations_chat').on('change', function () {
        const selectedQuantizations = $(this).val();

        // Not a multiple select?
        if (!Array.isArray(selectedQuantizations)) {
            return;
        }

        oai_settings.openrouter_quantizations = selectedQuantizations;

        saveSettingsDebounced();
    });

    $('#nanogpt_provider').on('change', function () {
        oai_settings.nanogpt_provider = String($(this).val() || '');
        updateModelProvidersWarning('#nanogpt_provider');
        saveSettingsDebounced();
    });

    $('#nanogpt_payg_override').on('input', function () {
        oai_settings.nanogpt_payg_override = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#bind_preset_to_connection').on('input', function () {
        oai_settings.bind_preset_to_connection = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#api_button_openai').on('click', onConnectButtonClick);
    $('#openai_reverse_proxy').on('input', onReverseProxyInput);
    $('#model_openai_select').on('change', onModelChange);
    $('#model_opencode_select').on('change', onModelChange);
    $('#model_claude_select').on('change', onModelChange);
    $('#model_google_select').on('change', onModelChange);
    $('#model_vertexai_select').on('change', onModelChange);
    $('#vertexai_auth_mode').on('change', onVertexAIAuthModeChange);
    $('#vertexai_region').on('input', function () {
        oai_settings.vertexai_region = String($(this).val());
        saveSettingsDebounced();
    });
    $('#vertexai_express_project_id').on('input', function () {
        oai_settings.vertexai_express_project_id = String($(this).val());
        saveSettingsDebounced();
    });
    $('#zai_endpoint').on('input', function () {
        oai_settings.zai_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#opencode_endpoint').on('input', function () {
        oai_settings.opencode_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#opencode_api_format').on('input', function () {
        oai_settings.opencode_api_format = String($(this).val());
        saveSettingsDebounced();
    });
    $('#siliconflow_endpoint').on('input', function () {
        oai_settings.siliconflow_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#pollinations_endpoint').on('input', function () {
        oai_settings.pollinations_endpoint = String($(this).val());
        $('#pollinations_key_section').toggle(oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.AUTHENTICATED);
        saveSettingsDebounced();
    });

    $('#minimax_endpoint').on('input', function () {
        oai_settings.minimax_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#moonshot_endpoint').on('input', function () {
        oai_settings.moonshot_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#aws_bedrock_region').on('input', function () {
        oai_settings.aws_bedrock_region = String($(this).val()).trim() || AWS_BEDROCK_REGION_DEFAULT;
        saveSettingsDebounced();
    });
    $('#aws_bedrock_use_custom_template').on('change', function () {
        const enabled = Boolean($(this).prop('checked'));
        oai_settings.aws_bedrock_use_custom_template = enabled;
        $('#aws_bedrock_custom_template_section').toggleClass('displayNone', !enabled);
        saveSettingsDebounced();
    });
    $('#aws_bedrock_custom_template').on('input', function () {
        oai_settings.aws_bedrock_custom_template = String($(this).val());
        saveSettingsDebounced();
    });
    $('#aws_bedrock_custom_response_path').on('input', function () {
        oai_settings.aws_bedrock_custom_response_path = String($(this).val()).trim();
        saveSettingsDebounced();
    });
    $('#aws_bedrock_custom_stream_path').on('input', function () {
        oai_settings.aws_bedrock_custom_stream_path = String($(this).val()).trim();
        saveSettingsDebounced();
    });
    $('#workers_ai_account_id').on('input', function () {
        oai_settings.workers_ai_account_id = String($(this).val());
        saveSettingsDebounced();
    });
    $('#vertexai_service_account_json').on('input', onVertexAIServiceAccountJsonChange);
    $('#vertexai_validate_service_account').on('click', onVertexAIValidateServiceAccount);
    $('#vertexai_clear_service_account').on('click', onVertexAIClearServiceAccount);
    $('#model_openrouter_select').on('change', onModelChange);
    $('#openrouter_group_models').on('change', onOpenrouterModelSortChange);
    $('#openrouter_sort_models').on('change', onOpenrouterModelSortChange);
    $('#chutes_sort_models').on('change', onChutesModelSortChange);
    $('#electronhub_group_models').on('change', onElectronHubModelSortChange);
    $('#electronhub_sort_models').on('change', onElectronHubModelSortChange);
    $('#model_ai21_select').on('change', onModelChange);
    $('#model_mistralai_select').on('change', onModelChange);
    $('#model_cohere_select').on('change', onModelChange);
    $('#model_perplexity_select').on('change', onModelChange);
    $('#model_groq_select').on('change', onModelChange);
    $('#model_chutes_select').on('change', onModelChange);
    $('#model_siliconflow_select').on('change', onModelChange);
    $('#model_minimax_select').on('change', onModelChange);
    $('#model_aws_bedrock_select').on('change', onModelChange);
    $('#model_electronhub_select').on('change', onModelChange);
    $('#model_nanogpt_select').on('change', onModelChange);
    $('#model_deepseek_select').on('change', onModelChange);
    $('#model_aimlapi_select').on('change', onModelChange);
    $('#model_custom_select').on('change', onModelChange);
    $('#model_xai_select').on('change', onModelChange);
    $('#model_pollinations_select').on('change', onModelChange);
    $('#model_cometapi_select').on('change', onModelChange);
    $('#model_moonshot_select').on('change', onModelChange);
    $('#model_fireworks_select').on('change', onModelChange);
    $('#azure_openai_model').on('change', onModelChange);
    $('#model_zai_select').on('change', onModelChange);
    $('#model_workers_ai_select').on('change', onModelChange);
    $('#settings_preset_openai').on('change', onSettingsPresetChange);
    $('#new_oai_preset').on('click', onNewPresetClick);
    $('#delete_oai_preset').on('click', onDeletePresetClick);
    $('#openai_logit_bias_preset').on('change', onLogitBiasPresetChange);
    $('#openai_logit_bias_new_preset').on('click', createNewLogitBiasPreset);
    $('#openai_logit_bias_new_entry').on('click', createNewLogitBiasEntry);
    $('#openai_logit_bias_import_file').on('input', onLogitBiasPresetImportFileChange);
    $('#openai_preset_import_file').on('input', onPresetImportFileChange);
    $('#export_oai_preset').on('click', () => exportOpenAIPreset());
    $('#openai_logit_bias_import_preset').on('click', onLogitBiasPresetImportClick);
    $('#openai_logit_bias_export_preset').on('click', onLogitBiasPresetExportClick);
    $('#openai_logit_bias_delete_preset').on('click', onLogitBiasPresetDeleteClick);
    $('#import_oai_preset').on('click', onImportPresetClick);
    $('#openai_proxy_access_key_show').on('click', onProxyAccessKeyShowClick);
    $('#customize_additional_parameters').on('click', onCustomizeParametersClick);
    $('#openai_proxy_preset').on('change', onProxyPresetChange);
}
