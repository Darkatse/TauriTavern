// @ts-check

import { commandErrorStatus } from '../../../../scripts/util/command-error-utils.js';
import { buildCharacterCard } from './character-create-mapper.js';
import {
    characterStemFromAvatarFileName,
    hasCharacterAvatarIdentity,
} from './character-identity.js';

const STORED_CARD_FACTS = ['avatar', 'chat_size', 'data_size', 'date_added', 'date_last_chat', 'json_data'];

/**
 * @typedef {(command: import('../../context/types.js').TauriInvokeCommand, args?: any) => Promise<any>} SafeInvokeFn
 * @typedef {{ avatar: string; name: string }} CharacterIdentity
 */

/**
 * @param {{ safeInvoke: SafeInvokeFn }} deps
 */
export function createCharacterService({ safeInvoke }) {
    // The index holds identities only; card data is always read from the backend.
    /** @type {Map<string, CharacterIdentity>} */
    const identityByName = new Map();
    /** @type {Map<string, CharacterIdentity>} */
    const identityById = new Map();

    /** @param {any} input */
    function normalizeExtensions(input) {
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
            return {};
        }

        return { ...input };
    }

    /** @param {...any} values */
    function pickCharacterTextValue(...values) {
        for (const value of values) {
            if (typeof value === 'string' && value.length > 0) {
                return value;
            }
        }

        return '';
    }

    /** @param {any} stored */
    function characterFromStoredCard(stored) {
        const card = JSON.parse(stored.json_data);
        if (!card || typeof card !== 'object' || Array.isArray(card)) {
            throw new Error('Backend returned non-object character json_data');
        }

        const character = hasBodyField(card, 'spec') ? card : buildCharacterCard({ ...card, json_data: card });
        const data = character.data;
        if (data !== undefined) {
            const { talkativeness = 0.5, fav = false } = data?.extensions ?? {};
            const fieldMappings = {
                name: data?.name,
                description: data?.description,
                personality: data?.personality,
                scenario: data?.scenario,
                first_mes: data?.first_mes,
                mes_example: data?.mes_example,
                talkativeness,
                fav,
                tags: data?.tags,
            };

            for (const [field, value] of Object.entries(fieldMappings)) {
                if (value !== undefined) {
                    character[field] = value;
                }
            }
        }

        character.chat ??= stored.chat;
        character.create_date ||= stored.create_date;
        for (const field of STORED_CARD_FACTS) {
            character[field] = stored[field];
        }

        return character;
    }

    /** @param {any} entry */
    function characterFromListEntry(entry) {
        const projected = normalizeExtensions(entry.data);
        const extensions = normalizeExtensions(entry.extensions);

        if (!Object.prototype.hasOwnProperty.call(extensions, 'talkativeness')) {
            extensions.talkativeness = Number(entry.talkativeness ?? 0.5);
        }

        if (!Object.prototype.hasOwnProperty.call(extensions, 'fav')) {
            extensions.fav = Boolean(entry.fav);
        }

        const fields = Object.fromEntries([
            'name',
            'description',
            'personality',
            'scenario',
            'first_mes',
            'mes_example',
            'creator',
            'creator_notes',
            'character_version',
            'system_prompt',
            'post_history_instructions',
        ].map(field => [field, pickCharacterTextValue(entry[field], projected[field])]));

        return {
            ...entry,
            ...fields,
            creatorcomment: fields.creator_notes,
            data: {
                ...projected,
                ...fields,
                tags: Array.isArray(entry.tags) ? entry.tags : [],
                alternate_greetings: Array.isArray(entry.alternate_greetings) ? entry.alternate_greetings : [],
                character_book: null,
                extensions,
            },
            shallow: Boolean(entry.shallow),
        };
    }

    /** SillyTavern behind Web Host may list full cards. @param {any} character */
    function normalizeCharacter(character) {
        if (!character || typeof character !== 'object') {
            return character;
        }

        return typeof character.json_data === 'string'
            ? characterFromStoredCard(character)
            : characterFromListEntry(character);
    }

    /**
     * @param {any} avatar
     * @param {string} fieldName
     */
    function getExactAvatarInternalId(avatar, fieldName) {
        return characterStemFromAvatarFileName(avatar, fieldName, { required: true });
    }

    /** @param {any} avatar */
    function getOptionalAvatarInternalId(avatar) {
        if (!hasCharacterAvatarIdentity(avatar)) {
            return null;
        }

        return characterStemFromAvatarFileName(avatar, 'avatar_url', { required: true });
    }

    /**
     * @param {any} body
     * @param {string} fieldName
     */
    function hasBodyField(body, fieldName) {
        return Boolean(body && typeof body === 'object' && !Array.isArray(body)
            && Object.prototype.hasOwnProperty.call(body, fieldName));
    }

    /** @param {any} character */
    function getCharacterId(character) {
        if (!character || typeof character !== 'object') {
            return null;
        }

        if (typeof character.avatar === 'string') {
            try {
                const fromAvatar = characterStemFromAvatarFileName(character.avatar, 'avatar');
                if (fromAvatar) {
                    return fromAvatar;
                }
            } catch {
                // Keep list rendering tolerant of legacy non-file avatar sentinels such as "none".
            }
        }

        if (character.name) {
            return String(character.name);
        }

        return null;
    }

    /** @param {any} character */
    function indexCharacter(character) {
        /** @type {CharacterIdentity} */
        const identity = {
            avatar: character?.avatar ? String(character.avatar) : '',
            name: character?.name ? String(character.name) : '',
        };
        if (identity.name) {
            identityByName.set(identity.name, identity);
        }
        const characterId = getCharacterId(identity);
        if (characterId) {
            identityById.set(characterId, identity);
        }
    }

    function invalidateCharacterCache() {
        identityByName.clear();
        identityById.clear();
    }

    /** Reads the shallow character list and indexes it. */
    async function getAllCharacters() {
        const characters = await safeInvoke('get_all_characters');
        const normalized = Array.isArray(characters) ? characters.map(normalizeCharacter) : [];
        invalidateCharacterCache();
        normalized.forEach(indexCharacter);
        return normalized;
    }

    /** @param {string} name */
    function findIndexedCharacterId(name) {
        return getCharacterId(identityByName.get(name)) ?? (identityById.has(name) ? name : null);
    }

    /**
     * @param {{ avatar?: any; fallbackName?: string } | undefined} options
     */
    async function resolveCharacterId(options = {}) {
        const avatarInternalId = getOptionalAvatarInternalId(options.avatar);
        if (avatarInternalId) {
            return avatarInternalId;
        }

        const fallback = String(options.fallbackName || '').trim();
        if (!fallback) {
            return null;
        }

        const indexed = findIndexedCharacterId(fallback);
        if (indexed) {
            return indexed;
        }

        await getAllCharacters();
        return findIndexedCharacterId(fallback) || fallback;
    }

    /** @param {string} characterId */
    async function readCharacterById(characterId) {
        let stored;
        try {
            stored = await safeInvoke('get_character', { name: characterId });
        } catch (error) {
            if (commandErrorStatus(error) === 404) {
                return null;
            }
            throw error;
        }

        const character = characterFromStoredCard(stored);
        indexCharacter(character);
        return character;
    }

    /** @param {any} body */
    async function getSingleCharacter(body) {
        let characterId = null;

        if (hasBodyField(body, 'avatar_url')) {
            characterId = getExactAvatarInternalId(body.avatar_url, 'avatar_url');
        } else if (hasBodyField(body, 'avatar')) {
            characterId = getExactAvatarInternalId(body.avatar, 'avatar');
        } else {
            characterId = String(body?.name || body?.ch_name || '').trim();
        }

        if (!characterId) {
            return null;
        }

        return readCharacterById(characterId);
    }

    return {
        normalizeCharacter,
        normalizeExtensions,
        getAllCharacters,
        invalidateCharacterCache,
        resolveCharacterId,
        getSingleCharacter,
    };
}
