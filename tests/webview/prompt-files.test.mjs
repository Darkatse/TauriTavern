import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

test('iOS bounds prompt file reads without reordering text, modifying tool results or leaving stale lengths', async () => {
    const { window, load, startHost, close } = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(close);
    await startHost();
    await load('script.js');
    const { appendPromptFiles } = await load('scripts/chats.js');
    const reads = [];
    const release = Promise.withResolvers();
    window.fetch = async url => {
        reads.push(url);
        if (url === '/a') await release.promise;
        return new window.Response(url.slice(1));
    };
    const messages = [
        { extra: { files: [{ url: '/a' }, { text: 'embedded' }] } },
        { extra: {} },
        { extra: { files: [{ url: '/b' }] } },
        { role: 'tool', extra: { files: [{ url: '/tool' }] } },
        { extra: { files: [{ url: '/c' }] } },
        { extra: { fileLength: 20 } },
    ];
    const texts = ['one', 'two', 'three', 'tool', 'four', 'five'];
    const pending = appendPromptFiles(messages, texts);
    expect(reads).toEqual(['/a', '/b']);
    release.resolve();
    await pending;
    expect(reads).toEqual(['/a', '/b', '/c']);
    expect(texts).toEqual(['a\n\nembedded\n\none', 'two', 'b\n\nthree', 'tool', 'c\n\nfour', 'five']);
    expect(messages.map(message => message.extra.fileLength)).toEqual([13, undefined, 3, undefined, 3, undefined]);
});
