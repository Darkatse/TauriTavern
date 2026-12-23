const CHARACTER_TEXT_FIELDS = [
    'description',
    'personality',
    'first_mes',
    'mes_example',
    'scenario',
    'char_persona',
    'char_greeting',
    'example_dialogue',
    'world_scenario',
];

const IMPORT_ERROR_NOTIFIED = Symbol.for('tauritavern.importErrorNotified');

export function markImportErrorNotified(error) {
    if (error && typeof error === 'object') {
        error[IMPORT_ERROR_NOTIFIED] = true;
    }
    return error;
}

function isImportErrorNotified(error) {
    return Boolean(error && typeof error === 'object' && error[IMPORT_ERROR_NOTIFIED] === true);
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function isCharacterCardSpec(data) {
    const spec = typeof data.spec === 'string' ? data.spec.trim().toLowerCase() : '';
    if (spec !== 'chara_card_v2' && spec !== 'chara_card_v3') {
        return false;
    }
    return isPlainObject(data.data) && isNonEmptyString(data.data.name);
}

function isFlatCharacterCard(data) {
    return (isNonEmptyString(data.name) || isNonEmptyString(data.char_name))
        && CHARACTER_TEXT_FIELDS.some((field) => typeof data[field] === 'string');
}

function isLorebookPayload(data) {
    if (data.lorebookVersion !== undefined) {
        return true;
    }
    if (data.kind === 'memory' || data.type === 'risu') {
        return true;
    }
    return data.entries !== null && typeof data.entries === 'object';
}

function isOpenAiPresetPayload(data) {
    if (Array.isArray(data.prompts)) {
        return true;
    }
    return typeof data.openai_max_context === 'number' && typeof data.openai_max_tokens === 'number';
}

/**
 * Classifies a parsed JSON document opened/shared from Android into a supported import target.
 * Returns `'unknown'` for unrecognized or ambiguous payloads so callers fail fast instead of guessing.
 * @param {unknown} data
 * @returns {'character' | 'lorebook' | 'openai_preset' | 'unknown'}
 */
export function classifySharedJson(data) {
    if (!isPlainObject(data)) {
        return 'unknown';
    }
    if (isCharacterCardSpec(data)) {
        return 'character';
    }

    const matches = [];
    if (isLorebookPayload(data)) {
        matches.push('lorebook');
    }
    if (isOpenAiPresetPayload(data)) {
        matches.push('openai_preset');
    }
    if (isFlatCharacterCard(data)) {
        matches.push('character');
    }

    return matches.length === 1 ? matches[0] : 'unknown';
}

function notifyImportError(message, title = 'Import failed') {
    if (typeof window !== 'undefined' && typeof window.toastr?.error === 'function') {
        window.toastr.error(message, title);
    }
}

async function handleSharedJsonPayload(payload, { processDroppedFiles, importWorldInfo, importOpenAiPresetFile }) {
    try {
        const file = await window.__TAURITAVERN__.api.characterCards.readSharedJsonFile(payload.id, payload.name);
        let parsed;
        try {
            parsed = JSON.parse(await file.text());
        } catch {
            const message = `Invalid JSON file: ${file.name}`;
            notifyImportError(message);
            throw markImportErrorNotified(new Error(message));
        }

        const kind = classifySharedJson(parsed);
        switch (kind) {
            case 'character':
                await processDroppedFiles([file]);
                return;
            case 'lorebook':
                if (typeof importWorldInfo !== 'function') {
                    throw new Error('World info importer is unavailable');
                }
                await importWorldInfo(file);
                return;
            case 'openai_preset':
                if (typeof importOpenAiPresetFile !== 'function') {
                    throw new Error('Chat completion preset importer is unavailable');
                }
                await importOpenAiPresetFile(file);
                return;
            default: {
                const message = `Unsupported or unrecognized JSON file: ${file.name}. Import it from the corresponding settings panel instead.`;
                notifyImportError(message);
                throw markImportErrorNotified(new Error(message));
            }
        }
    } catch (error) {
        if (!isImportErrorNotified(error)) {
            const message = error instanceof Error ? error.message : String(error || 'Failed to import JSON file');
            notifyImportError(message);
        }
        throw error;
    }
}

// The native share bridge delivers payloads it has already normalized.
async function handleNativeSharePayload(payload, handlers) {
    switch (payload.kind) {
        case 'url':
            await handlers.importFromExternalUrl(payload.url);
            return;
        case 'png':
            await handlers.processDroppedFiles([
                await window.__TAURITAVERN__.api.characterCards.stageSharedFile(payload.id, payload.name),
            ]);
            return;
        case 'json':
            await handleSharedJsonPayload(payload, handlers);
            return;
        default:
            throw new Error(`Unsupported native share payload: ${payload.kind}`);
    }
}

export function initializeShareTargetImport({
    importFromExternalUrl,
    processDroppedFiles,
    importWorldInfo,
    importOpenAiPresetFile,
}) {
    let processingQueue = Promise.resolve();
    const handlers = {
        importFromExternalUrl,
        processDroppedFiles,
        importWorldInfo,
        importOpenAiPresetFile,
    };
    const enqueue = (payload) => {
        processingQueue = processingQueue
            .then(() => handleNativeSharePayload(payload, handlers))
            .catch((error) => {
                console.error('Failed to import shared payload:', error);
            });
    };

    return window.__TAURITAVERN_NATIVE_SHARE__.subscribe(enqueue);
}
