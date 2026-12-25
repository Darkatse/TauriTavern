// @ts-check

import { t } from '../i18n.js';
import { extractErrorText } from '../util/command-error-utils.js';

/**
 * @typedef {object} ImportedCharacterAgentAssetScanOptions
 * @property {string} avatarFileName
 * @property {string} label
 * @property {any} agentAssets
 */

/** @type {ImportedCharacterAgentAssetScanOptions[]} */
const importedCharacterAgentAssetQueue = [];
let importedCharacterAgentAssetQueuePaused = 0;
let importedCharacterAgentAssetQueueRunning = false;
let importedCharacterAgentAssetQueueScheduled = false;

function scheduleImportedCharacterAgentAssetQueue() {
    if (importedCharacterAgentAssetQueueScheduled
        || importedCharacterAgentAssetQueueRunning
        || importedCharacterAgentAssetQueuePaused > 0
        || importedCharacterAgentAssetQueue.length === 0) {
        return;
    }

    importedCharacterAgentAssetQueueScheduled = true;
    setTimeout(() => {
        importedCharacterAgentAssetQueueScheduled = false;
        void drainImportedCharacterAgentAssetQueue();
    }, 0);
}

async function drainImportedCharacterAgentAssetQueue() {
    if (importedCharacterAgentAssetQueueRunning || importedCharacterAgentAssetQueuePaused > 0) {
        return;
    }

    importedCharacterAgentAssetQueueRunning = true;
    try {
        while (importedCharacterAgentAssetQueue.length > 0 && importedCharacterAgentAssetQueuePaused === 0) {
            const options = importedCharacterAgentAssetQueue.shift();
            if (!options) {
                continue;
            }
            await maybePromptForImportedCharacterAgentAssets(options);
        }
    } finally {
        importedCharacterAgentAssetQueueRunning = false;
        scheduleImportedCharacterAgentAssetQueue();
    }
}

export function pauseImportedCharacterAgentAssetQueue() {
    importedCharacterAgentAssetQueuePaused += 1;
}

export function resumeImportedCharacterAgentAssetQueue() {
    importedCharacterAgentAssetQueuePaused = Math.max(0, importedCharacterAgentAssetQueuePaused - 1);
    scheduleImportedCharacterAgentAssetQueue();
}

/**
 * @param {ImportedCharacterAgentAssetScanOptions} options
 */
export function enqueueImportedCharacterAgentAssetScan(options) {
    importedCharacterAgentAssetQueue.push(options);
    scheduleImportedCharacterAgentAssetQueue();
}

function getToastr() {
    return /** @type {any} */ (toastr);
}

/**
 * @param {unknown} error
 */
function reportImportedCharacterAgentAssetError(error) {
    console.error('Failed to start embedded Agent asset import prompt for character', error);
    const message = extractErrorText(error) || t`Unknown error`;
    getToastr().error(message, t`Agent embedded import failed`);
}

/**
 * @param {ImportedCharacterAgentAssetScanOptions} options
 */
async function maybePromptForImportedCharacterAgentAssets(options) {
    try {
        await promptForImportedCharacterAgentAssets(options);
    } catch (error) {
        reportImportedCharacterAgentAssetError(error);
    }
}

/**
 * @param {ImportedCharacterAgentAssetScanOptions} options
 */
async function promptForImportedCharacterAgentAssets(options) {
    const hostAbi = window.__TAURITAVERN__;
    if (!hostAbi) {
        return;
    }

    const { avatarFileName, label, agentAssets } = options;
    const profiles = agentAssets?.agentProfiles ?? null;
    const skills = agentAssets?.skills ?? null;

    if (profiles !== null && !hostAbi.api?.agent?.profiles) {
        throw new Error('TauriTavern Agent Profile API is not available');
    }

    if (skills !== null && !hostAbi.api?.skill) {
        throw new Error('TauriTavern Agent Skill API is not available');
    }

    if (profiles !== null) {
        const { maybePromptForCharacterEmbeddedProfiles } = await import('./agent-profiles/embedded-import.js');
        await maybePromptForCharacterEmbeddedProfiles({ avatarFileName, label, embedded: profiles });
    }

    if (skills !== null) {
        const { maybePromptForCharacterEmbeddedSkills } = await import('./agent-skills/embedded-import.js');
        await maybePromptForCharacterEmbeddedSkills({ avatarFileName, label, embedded: skills });
    }
}
