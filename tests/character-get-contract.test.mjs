import assert from 'node:assert/strict';
import test from 'node:test';

import { textResponse, jsonResponse, ownedJsonResponse } from '../src/tauri/main/http-utils.js';
import { ensureJsonl, stripJsonl } from '../src/tauri/main/kernel/chat-utils.js';
import { createRouteRegistry } from '../src/tauri/main/router.js';
import { registerCharacterRoutes } from '../src/tauri/main/routes/character-routes.js';
import { createCharacterService } from '../src/tauri/main/services/characters/character-service.js';

function storedCard(card, facts = {}) {
    return {
        json_data: JSON.stringify(card),
        avatar: 'Alice.png',
        chat: 'Alice - chat',
        create_date: '2026-10-25T12:00:00.000Z',
        chat_size: 1,
        data_size: 2,
        date_added: 3,
        date_last_chat: 4,
        ...facts,
    };
}

function registerGetRoute(context) {
    const router = createRouteRegistry();
    registerCharacterRoutes(router, context, { textResponse, jsonResponse, ownedJsonResponse });
    return router;
}

test('character index invalidation defers refresh until the next lookup', async () => {
    let reads = 0;
    const service = createCharacterService({
        safeInvoke: async (command) => {
            assert.equal(command, 'get_all_characters');
            reads += 1;
            return [{ name: `Character ${reads}`, avatar: `Stem ${reads}.png` }];
        },
    });

    assert.equal(await service.resolveCharacterId({ fallbackName: 'Character 1' }), 'Stem 1');
    service.invalidateCharacterCache();
    assert.equal(await service.resolveCharacterId({ fallbackName: 'Character 1' }), 'Character 1');
    assert.equal(await service.resolveCharacterId({ fallbackName: 'Character 2' }), 'Stem 2');
    assert.equal(reads, 2);
});


test('/api/characters/get treats avatar_url as an exact avatar filename identity', async () => {
    const calls = [];
    const service = createCharacterService({
        safeInvoke: async (command, args) => {
            calls.push({ command, args });
            assert.equal(command, 'get_character');
            return storedCard({ spec: 'chara_card_v2', data: { name: args.name } }, { avatar: `${args.name}.png` });
        },
    });

    const cases = [
        { avatar: 'Alice#1.png', stem: 'Alice#1' },
        { avatar: 'Alice%2FB.png', stem: 'Alice%2FB' },
        { avatar: ' Alice.png', stem: ' Alice' },
        { avatar: '名字.带.点.png', stem: '名字.带.点' },
        { avatar: 'Legacy\u0080.png', stem: 'Legacy\u0080' },
    ];

    for (const item of cases) {
        const character = await service.getSingleCharacter({ avatar_url: item.avatar });
        assert.equal(character.avatar, `${item.stem}.png`);
    }

    assert.deepEqual(calls, cases.map((item) => ({
        command: 'get_character',
        args: { name: item.stem },
    })));
});

test('/api/characters/get rejects URL-like and path-like avatar_url values before backend lookup', async () => {
    const service = createCharacterService({
        safeInvoke: async () => {
            throw new Error('safeInvoke should not be called');
        },
    });
    const router = registerGetRoute(service);

    for (const avatarUrl of [
        'characters/Alice.png',
        '..\\Alice.png',
        'Alice.png?cache=1',
        'Alice.png#hash',
        'Alice.PNG',
        'Alice',
        'Bad\u007F.png',
    ]) {
        const response = await router.handle({
            method: 'POST',
            path: '/api/characters/get',
            url: new URL('http://localhost/api/characters/get'),
            body: { avatar_url: avatarUrl },
        });

        assert.ok(response);
        assert.equal(response.status, 400, avatarUrl);
        assert.deepEqual(await response.json(), { error: 'invalid avatar_url' });
    }
});

test('/api/characters/get returns 404 for exact avatar misses without falling back to character name', async () => {
    const calls = [];
    const service = createCharacterService({
        safeInvoke: async (command, args) => {
            calls.push({ command, args });
            if (command === 'get_character' && args?.name === 'Missing') {
                throw new Error('Not found: Character not found: Missing');
            }
            throw new Error(`Unexpected backend call: ${command}`);
        },
    });
    const router = registerGetRoute(service);

    const response = await router.handle({
        method: 'POST',
        path: '/api/characters/get',
        url: new URL('http://localhost/api/characters/get'),
        body: { avatar_url: 'Missing.png', name: 'Alice' },
    });

    assert.ok(response);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Character not found' });
    assert.deepEqual(calls, [
        { command: 'get_character', args: { name: 'Missing' } },
    ]);
});

test('/api/characters/get keeps name lookup only when avatar identity is absent', async () => {
    const calls = [];
    const service = createCharacterService({
        safeInvoke: async (command, args) => {
            calls.push({ command, args });
            assert.equal(command, 'get_character');
            assert.deepEqual(args, { name: 'Alice' });
            return storedCard({ spec: 'chara_card_v2', data: { name: 'Alice' } });
        },
    });

    const character = await service.getSingleCharacter({ ch_name: 'Alice' });

    assert.equal(character.avatar, 'Alice.png');
    assert.deepEqual(calls, [
        { command: 'get_character', args: { name: 'Alice' } },
    ]);
});

test('/api/characters/get serves the same card to json(), text() and clones', async () => {
    const service = createCharacterService({
        safeInvoke: async () => storedCard({ spec: 'chara_card_v2', data: { name: 'Alice', description: 'd' } }),
    });
    const router = registerGetRoute(service);
    const request = () => router.handle({
        method: 'POST',
        path: '/api/characters/get',
        url: new URL('http://localhost/api/characters/get'),
        body: { avatar_url: 'Alice.png' },
    });

    const read = await request();
    const card = await read.json();
    assert.equal(card.description, 'd');
    assert.equal(read.bodyUsed, true);
    await assert.rejects(read.text(), TypeError);

    assert.deepEqual(JSON.parse(await (await request()).text()), card);

    const original = await request();
    const copy = original.clone();
    assert.deepEqual(await original.json(), card);
    assert.deepEqual(await copy.json(), card);
});

test('/api/characters/get restores open card fields without narrowing their JSON types', async () => {
    const service = createCharacterService({
        safeInvoke: async () => storedCard({
            spec: 'chara_card_v2',
            create_date: 123,
            unknown_root: { kept: true },
            data: {
                name: 'Alice',
                description: { raw: true },
                unknown_data: [1, 2, 3],
                alternate_greetings: '',
                extensions: {
                    depth_prompt: { prompt: '', depth: '', role: 'system' },
                },
            },
        }),
    });

    const character = await service.getSingleCharacter({ avatar_url: 'Alice.png' });

    assert.equal(character.spec, 'chara_card_v2');
    assert.equal(character.create_date, 123);
    assert.deepEqual(character.unknown_root, { kept: true });
    assert.deepEqual(character.data.unknown_data, [1, 2, 3]);
    assert.deepEqual(character.description, { raw: true });
    assert.deepEqual(character.data.description, { raw: true });
    assert.equal(character.data.alternate_greetings, '');
    assert.equal(character.data.extensions.depth_prompt.depth, '');
});

test('/api/characters/get upgrades a card without a spec and adds the facts of its file', async () => {
    const stored = storedCard({ name: 'Alice', description: 'd', creatorcomment: 'notes', tags: 'a, b', custom: 1 });
    const service = createCharacterService({ safeInvoke: async () => stored });

    const character = await service.getSingleCharacter({ avatar_url: 'Alice.png' });

    assert.equal(character.spec, 'chara_card_v2');
    assert.equal(character.custom, 1);
    assert.equal(character.data.description, 'd');
    assert.equal(character.data.creator_notes, 'notes');
    assert.deepEqual(character.data.tags, ['a', 'b']);
    assert.equal(character.talkativeness, 0.5);
    for (const [field, value] of Object.entries(stored)) {
        assert.equal(character[field], value, field);
    }
});

test('/api/characters/chats maps cached backend summaries to upstream listing shape', async () => {
    const calls = [];
    const safeInvoke = async (command, args) => {
        calls.push({ command, args });
        assert.equal(command, 'get_character_chats_by_id');
        assert.deepEqual(args, { dto: { name: 'Alice', simple: false } });
        return [{
            file_name: 'chat-a.jsonl',
            file_size: '20.00kb',
            chat_items: 3,
            last_message: 'cached preview',
            last_message_date: 1767225600000,
        }];
    };
    const service = createCharacterService({
        safeInvoke,
    });
    const router = registerGetRoute({
        ...service,
        safeInvoke,
        ensureJsonl,
        stripJsonl,
    });

    const response = await router.handle({
        method: 'POST',
        path: '/api/characters/chats',
        url: new URL('http://localhost/api/characters/chats'),
        body: { avatar_url: 'Alice.png' },
    });

    assert.ok(response);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [{
        file_id: 'chat-a',
        file_name: 'chat-a.jsonl',
        file_size: '20.00kb',
        chat_items: 3,
        message_count: 3,
        mes: 'cached preview',
        last_message: 'cached preview',
        preview_message: 'cached preview',
        last_mes: 1767225600000,
    }]);
    assert.equal(calls.length, 1);
});
