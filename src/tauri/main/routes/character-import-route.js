import { assertCharacterAvatarFileName } from '../services/characters/character-identity.js';
import { commandErrorStatus, getCommandErrorMessage } from '../../../scripts/util/command-error-utils.js';

export function registerCharacterImportRoute(router, context, { jsonResponse }) {
    router.post('/api/characters/import', async ({ body }) => {
        if (!(body instanceof FormData)) {
            return jsonResponse({ error: 'Expected multipart form data' }, 400);
        }

        const stagedPath = body.get('staged_path');
        const file = body.get('avatar');
        if (stagedPath === null && !(file instanceof Blob)) {
            return jsonResponse({ error: 'No character file provided' }, 400);
        }

        let preserveFileName = null;
        let replacementName = null;
        const requestedPreservedName = body.get('preserved_name');
        if (requestedPreservedName !== null && String(requestedPreservedName).length > 0) {
            try {
                preserveFileName = assertCharacterAvatarFileName(requestedPreservedName, 'preserved_name', { required: true });
            } catch (error) {
                return jsonResponse({ error: getCommandErrorMessage(error) }, 400);
            }

            replacementName = preserveFileName.slice(0, -'.png'.length);
        }

        let fileInfo;
        if (stagedPath !== null) {
            fileInfo = context.adoptStagedFile(String(stagedPath));
        } else {
            const fileType = String(body.get('file_type') || '').trim().toLowerCase();
            const fallbackName = fileType ? `import.${fileType}` : 'import.bin';
            const preferredName = file instanceof File && file.name ? file.name : fallbackName;
            fileInfo = await context.materializeUploadFile(file, {
                kind: 'character-import',
                preferredName,
                preferredExtension: fileType,
            });
        }

        let imported;
        let replaced = false;
        try {
            if (replacementName) {
                try {
                    imported = await context.safeInvoke('replace_character', {
                        dto: { file_path: fileInfo.filePath, name: replacementName },
                    });
                    replaced = true;
                } catch (error) {
                    if (commandErrorStatus(error) !== 404) {
                        throw error;
                    }
                }
            }
            if (!imported) {
                imported = await context.safeInvoke('import_character', {
                    dto: { file_path: fileInfo.filePath, preserve_file_name: preserveFileName },
                });
            }
        } finally {
            await fileInfo.cleanup();
        }

        context.invalidateCharacterCache();

        return jsonResponse({
            file_name: imported.character_id,
            replaced,
            lorebook: imported.lorebook,
            agent_assets: imported.agent_assets,
        });
    });
}
