// @ts-check

import { saveSettingsDebounced } from '../../../script.js';
import { oai_settings } from '../../openai.js';

const DEVICE_KEY = 'tt:generationParams:hiddenBlocks';

/** @returns {unknown} */
function readDevice() {
    try {
        return JSON.parse(localStorage.getItem(DEVICE_KEY) ?? '[]');
    } catch {
        return [];
    }
}

/**
 * Blocks without a parameter to leave out, such as Quick Prompts Edit, can only be hidden. The preset
 * keeps the list next to `omit_params`; one without a list follows the last choice made on this device.
 * @returns {string[]}
 */
export function getHiddenBlocks() {
    const inPreset = oai_settings.extensions?.tauritavern?.hidden_blocks;
    const keys = Array.isArray(inPreset) ? inPreset : readDevice();
    return Array.isArray(keys) ? keys.filter(key => typeof key === 'string') : [];
}

/** @param {string} key @param {boolean} hidden */
export function setBlockHidden(key, hidden) {
    const others = getHiddenBlocks().filter(item => item !== key);
    const next = hidden ? [...others, key] : others;
    localStorage.setItem(DEVICE_KEY, JSON.stringify(next));
    oai_settings.extensions ??= {};
    (oai_settings.extensions.tauritavern ??= {}).hidden_blocks = next;
    saveSettingsDebounced();
}
