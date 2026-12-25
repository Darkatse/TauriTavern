// @ts-check

import { extractErrorText } from '../../../../scripts/util/command-error-utils.js';
import { formDataToCharacterPayload, payloadToCreateCharacterDto } from './character-create-mapper.js';
import { parseCropParam } from './character-request-utils.js';

export const CHARACTER_CREATE_WARNINGS = Object.freeze({
    AVATAR_IMPORT_FAILED: 'avatar-import-failed',
});

/**
 * @typedef {import('../../context/types.js').MaterializeUploadFileFn} MaterializeUploadFileFn
 * @typedef {(command: import('../../context/types.js').TauriInvokeCommand, args?: any) => Promise<any>} SafeInvokeFn
 * @typedef {{ code: string; message: string }} CharacterCreateWarning
 * @typedef {{ character_id: string; warnings: CharacterCreateWarning[] }} CharacterCreateOutcome
 */

/**
 * @param {{
 *   safeInvoke: SafeInvokeFn;
 *   materializeUploadFile: MaterializeUploadFileFn;
 * }} deps
 */
export function createCharacterCreateService({ safeInvoke, materializeUploadFile }) {
    /** @param {FormData} formData @param {URL} requestUrl @returns {Promise<CharacterCreateOutcome>} */
    async function createCharacterFromForm(formData, requestUrl) {
        const dto = payloadToCreateCharacterDto(formDataToCharacterPayload(formData));
        const crop = parseCropParam(requestUrl);
        const file = formData.get('avatar');

        if (file instanceof Blob && file.size > 0) {
            const preferredName = file instanceof File ? file.name : '';
            let fileInfo;
            try {
                fileInfo = await materializeUploadFile(file, {
                    kind: 'avatar',
                    preferredName,
                });
            } catch (error) {
                const message = extractErrorText(error);
                console.warn('TauriTavern character create avatar import failed; using default avatar.', error);
                const created = await safeInvoke('create_character', { dto });
                return {
                    ...created,
                    warnings: [{ code: CHARACTER_CREATE_WARNINGS.AVATAR_IMPORT_FAILED, message }],
                };
            }

            try {
                return await safeInvoke('create_character_with_avatar', {
                    dto: {
                        character: dto,
                        avatar_path: fileInfo.filePath,
                        crop,
                    },
                });
            } finally {
                await fileInfo.cleanup();
            }
        }

        return safeInvoke('create_character', { dto });
    }

    /** @param {Record<string, any>} payload @returns {Promise<CharacterCreateOutcome>} */
    async function createCharacterFromPayload(payload) {
        return safeInvoke('create_character', { dto: payloadToCreateCharacterDto(payload) });
    }

    return {
        createCharacterFromForm,
        createCharacterFromPayload,
    };
}
