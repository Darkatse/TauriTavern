// @ts-check

/**
 * Static knowledge the generation-params panel cannot derive at runtime.
 *
 * Everything else — which controls exist, which source supports them, their
 * labels and value types — comes from upstream `settingsToUpdate` plus the
 * DOM, so new upstream settings appear in the panel without edits here.
 *
 * Kinds, decided per `settingsToUpdate` entry:
 * - `toggle`: checkbox; upstream's own setting.
 * - `request`: preset key listed in `PAYLOAD_KEYS`. Unticking omits the payload
 *   key from the outgoing request (server default applies); the value is kept.
 * - `local`: anything else. It can only be hidden; its value keeps applying.
 *   This is the safe default for unknown upstream keys.
 */

/**
 * Preset key (`settingsToUpdate` key) → key in `createGenerationParameters()`
 * output. Only these may be omitted, so a foreign preset can never strip
 * structural fields such as `messages` or `model`. Extend when upstream adds a
 * setting that becomes a payload field.
 * @type {Readonly<Record<string, string>>}
 */
export const PAYLOAD_KEYS = Object.freeze({
    temperature: 'temperature',
    frequency_penalty: 'frequency_penalty',
    presence_penalty: 'presence_penalty',
    top_p: 'top_p',
    top_k: 'top_k',
    top_a: 'top_a',
    min_p: 'min_p',
    repetition_penalty: 'repetition_penalty',
    seed: 'seed',
    n: 'n',
    reasoning_effort: 'reasoning_effort',
    verbosity: 'verbosity',
    openrouter_middleout: 'middleout',
    assistant_prefill: 'assistant_prefill',
    bias_preset_selected: 'logit_bias',
});

/** Request keys whose control names a preset instead of holding the value; JSON leaves them to the form. */
export const FORM_ONLY_KEYS = new Set(['logit_bias']);

/** @type {ReadonlySet<string>} */
export const REQUEST_PARAM_KEYS = new Set(Object.values(PAYLOAD_KEYS));

/** Preset keys inside the panel that belong to the header row and are never optional. */
export const EXCLUDED_PRESET_KEYS = new Set(['openai_max_context', 'openai_max_tokens', 'stream_openai']);

/** Number controls outside the slider parameters that take one row as well: label left, number right. */
export const COMPACT_CONTROL_IDS = Object.freeze(['openai_max_context', 'openai_max_tokens', 'n_openai', 'seed_openai', 'tool_call_recurse_limit']);

/** Upstream containers whose settings the panel manages. */
export const PANEL_SCOPE = '#range_block_openai, #openai_settings';

/**
 * Prompt drawers that are not settings entries; managed as `local`.
 * @type {ReadonlyArray<{ key: string, controlId: string }>}
 */
export const DRAWERS = Object.freeze([
    { key: 'quick_prompts', controlId: 'main_prompt_quick_edit_textarea' },
    { key: 'utility_prompts', controlId: 'impersonation_prompt_textarea' },
]);
