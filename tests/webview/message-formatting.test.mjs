import { expect, onTestFinished, test } from '@rstest/core';
import { computeAccessibleDescription, computeAccessibleName } from 'dom-accessibility-api';
import { createFrontend, importFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

const { applyV8RegexTasks } = await importFrontend('scripts/tauri/regex/v8-regex-worker.js');

async function openFrontend(identity, onRegexBatch = () => {}) {
    const frontend = await createFrontend({ identity });
    const { window, load, startHost, close } = frontend;
    onTestFinished(close);
    // Run the real regex evaluator; only the worker transport is replaced.
    window.Worker = class {
        postMessage({ tasks }) {
            onRegexBatch(tasks.length);
            const result = applyV8RegexTasks(tasks, (taskIndex, scriptIndex) => {
                this.onmessage({ data: { type: 'script-start', taskIndex, scriptIndex } });
            });
            queueMicrotask(() => this.onmessage({ data: { type: 'result', tasks: result } }));
        }
        terminate() {}
    };
    await startHost();
    const script = (await load('script.js'));
    script.reloadMarkdownProcessor();
    (await load('scripts/chats.js')).addDOMPurifyHooks();
    (await load('tauri/main/services/chat-surface/chat-virtualization-state.js'))
        .initializeChatVirtualization({ chat_virtualization_enabled: false });
    const { power_user } = (await load('scripts/power-user.js'));
    const { extension_settings } = (await load('scripts/extensions.js'));
    const formatter = (await load('scripts/st-context.js')).getContext().messageFormatter;
    return { ...frontend, script, power_user, extension_settings, formatter };
}

const message = (mes, extra = {}) => ({
    name: 'Alice', mes, is_user: false, is_system: false,
    send_date: '2026-01-01T12:00:00Z', extra,
});

test('iOS paginates the initial DOM without truncating history or limiting explicit jumps', async () => {
    const { window, script, power_user } = await openFrontend(HOSTS.ios);
    const mounted = () => [...window.document.querySelectorAll('#chat > .mes')].map(el => Number(el.getAttribute('mesid')));
    script.chat.push(...Array.from({ length: 60 }, (_, i) => message(`message ${i}`)));
    await script.printMessages();
    expect(script.chat).toHaveLength(60);
    expect(mounted()).toEqual(Array.from({ length: 25 }, (_, i) => i + 35));
    power_user.chat_truncation = 5;
    await script.showMoreMessages();
    expect(mounted()[0]).toBe(30);
    await script.showMoreMessages(30);
    expect(mounted()).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect(window.document.getElementById('show_more_messages')).toBeNull();
});

test('history loads serialize, use the latest edits and never publish into a replacement chat', async () => {
    const { script, window, power_user } = await openFrontend(HOSTS.ios);
    power_user.chat_truncation = 2;
    const rows = () => [...window.document.querySelectorAll('#chat > .mes .mes_text')].map(row => row.textContent);
    const events = [];
    script.eventSource.on(script.event_types.MORE_MESSAGES_LOADED, () => { events.push(rows()); });
    script.chat.push(...Array.from({ length: 8 }, (_, i) => message(String(i))));
    await script.printMessages();
    const first = script.showMoreMessages();
    const second = script.showMoreMessages();
    script.chat[4].mes = '**edited**';
    await Promise.all([first, second]);
    expect(events).toEqual([['edited', '5', '6', '7'], ['2', '3', 'edited', '5', '6', '7']]);
    const pending = script.showMoreMessages();
    const queued = script.showMoreMessages();
    script.resetChatSurfaceView();
    script.chat.splice(0, script.chat.length, message('new'), message('chat'), message('here'));
    await script.printMessages();
    await Promise.all([pending, queued]);
    expect(window.document.querySelectorAll('#chat #show_more_messages')).toHaveLength(1);
    expect(rows()).toEqual(['chat', 'here']);
    expect(events).toHaveLength(2);
    await script.showMoreMessages();
    expect(rows()).toEqual(['new', 'chat', 'here']);
});

test('a display hook registered while loading history runs only once for each body', async () => {
    const { script, formatter, power_user } = await openFrontend(HOSTS.ios);
    power_user.chat_truncation = 1;
    script.chat.push(message('older'), message('latest'));
    await script.printMessages();
    const calls = [];
    const page = script.showMoreMessages();
    formatter.addHook((html, context) => {
        if (!context.isReasoning && context.messageId === 0) calls.push(html);
        return html;
    });
    await page;
    expect(calls).toHaveLength(1);
});

test('history recomputes regex depth when a later row is hidden without changing the chat length', async () => {
    const { script, window, load, extension_settings, power_user } = await openFrontend(HOSTS.ios);
    const { regex_placement } = await load('scripts/extensions/regex/engine.js');
    extension_settings.regex = [{
        id: 'depth', scriptName: 'depth', findRegex: '/older/g', replaceString: 'visible', maxDepth: 0,
        trimStrings: [], placement: [regex_placement.AI_OUTPUT], markdownOnly: true, substituteRegex: 0,
    }];
    power_user.chat_truncation = 1;
    script.chat.push(message('older'), message('latest'));
    await script.printMessages();
    const loading = script.showMoreMessages();
    script.chat[1].is_system = true;
    await loading;
    expect(window.document.querySelector('#chat .mes_text').textContent).toBe('visible');
});

test('history respects external media permissions revoked between formatting and mount', async () => {
    const { script, window, load, power_user } = await openFrontend(HOSTS.ios);
    const { DOMPurify } = await load('lib.js');
    power_user.chat_truncation = 1;
    power_user.forbid_external_media = false;
    script.chat.push(message('older ![image](https://example.invalid/test.png)'), message('latest'));
    await script.printMessages();
    DOMPurify.addHook('afterSanitizeAttributes', node => {
        if (node.tagName === 'IMG') queueMicrotask(() => { power_user.forbid_external_media = true; });
    });
    await script.showMoreMessages();
    expect(power_user.forbid_external_media).toBe(true);
    const body = window.document.querySelector('#chat .mes_text');
    expect(body.textContent).toContain('older');
    expect(body.querySelector('img')).toBeNull();
});

test('iOS mounts deferred history attachments without waiting for playback or image decoding', async () => {
    const { window, script } = await openFrontend(HOSTS.ios);
    const image = { type: 'image', url: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=' };
    script.chat.push(
        message('photo', { media: [image] }),
        message('audio', { media: [{ type: 'audio', url: 'data:audio/wav;base64,' }] }),
        message('video', { media: [{ type: 'video', url: 'data:video/mp4;base64,' }] }),
        message('latest'),
    );
    await script.printMessages();
    const photo = window.document.querySelector('#chat .mes_img');
    expect(photo.getAttribute('src')).toBe(image.url);
    expect(photo.getAttribute('loading')).toBe('lazy');
    expect(window.document.querySelector('#chat .mes_audio').preload).toBe('metadata');
    expect(window.document.querySelector('#chat .mes_video').preload).toBe('none');
    photo.dispatchEvent(new window.Event('error'));
    expect(photo.classList.contains('error')).toBe(true);
    photo.dispatchEvent(new window.Event('load'));
    expect(photo.classList.contains('error')).toBe(false);
});

test('iOS defers inline history images without changing the newest message or explicit loading policies', async () => {
    const { window, script } = await openFrontend(HOSTS.ios);
    const inline = '![inline](/img/empty.png)';
    script.chat.push(
        message(inline),
        message('<img src="/img/empty.png" loading="eager" decoding="sync">'),
        message(inline),
    );
    await script.printMessages();
    const [history, eager, latest] = window.document.querySelectorAll('#chat .mes_text img');
    expect(history.getAttribute('loading')).toBe('lazy');
    expect(history.getAttribute('decoding')).toBe('async');
    expect(history.getAttribute('src')).toBe(latest.getAttribute('src'));
    expect(eager.getAttribute('loading')).toBe('eager');
    expect(eager.getAttribute('decoding')).toBe('sync');
    expect(latest.hasAttribute('loading')).toBe(false);
    expect(script.chat[0].mes).toBe(inline);
});

test('iOS resumes an active history video after a message redraw and leaves other videos deferred', async () => {
    const { window, script } = await openFrontend(HOSTS.ios);
    const media = ['playing', 'idle'].map(id => ({ type: 'video', url: 'data:video/mp4;base64,#' + id }));
    script.chat.push(message('videos', { media, media_display: 'list' }), message('latest'));
    await script.printMessages();
    const row = window.jQuery('#chat > .mes').first();
    const original = row.find('.mes_video')[0];
    Object.defineProperties(original, {
        currentSrc: { value: original.src }, readyState: { value: window.HTMLMediaElement.HAVE_CURRENT_DATA },
        currentTime: { value: 17 }, paused: { value: false },
    });
    script.appendMediaToMessage(script.chat[0], row);
    await Promise.resolve();
    const [playing, idle] = row.find('.mes_video').toArray();
    expect(playing).not.toBe(original);
    expect(playing.preload).toBe('metadata');
    expect(idle.preload).toBe('none');
    Object.defineProperties(playing, {
        currentSrc: { value: playing.src }, currentTime: { value: 0, writable: true },
    });
    let resumedAt;
    playing.play = async () => { resumedAt = playing.currentTime; };
    playing.dispatchEvent(new window.Event('loadedmetadata'));
    expect(resumedAt).toBe(17);
});

test('iOS reloads cold extension templates, retaining hot entries until backgrounding', async () => {
    const { window, load } = await openFrontend(HOSTS.ios);
    const { renderTemplateAsync, clearTemplateCache } = await load('scripts/templates.js');
    const { flushLifecycleState } = await load('tauri/main/services/lifecycle/lifecycle-flush-service.js');
    const prefix = '/scripts/extensions/third-party/test/';
    const fetch = window.fetch.bind(window);
    let reads = 0;
    window.fetch = (url, ...options) => {
        if (!String(url).startsWith(prefix)) return fetch(url, ...options);
        return Promise.resolve(new window.Response(`${++reads}:{{value}}`));
    };
    const render = id => renderTemplateAsync(`${prefix}${id}.html`, { value: id }, false, false, true);
    clearTemplateCache();
    for (let i = 0; i < 48; i++) await render(i);
    expect(await render(0)).toBe('1:0');
    await render(48);
    expect(await render(0)).toBe('1:0');
    expect(await render(1)).toBe('50:1');
    await flushLifecycleState('visibilitychange:hidden');
    expect(await render(0)).toBe('51:0');
});

test('iOS transforms a long regex-enabled chat in bounded worker messages without truncating it', async () => {
    const batchSizes = [];
    const { window, script, power_user, extension_settings, load } = await openFrontend(HOSTS.ios, size => batchSizes.push(size));
    const { regex_placement } = await load('scripts/extensions/regex/engine.js');
    const messageCount = 33;
    const messageLength = 8192;
    power_user.chat_truncation = 0;
    const rule = {
        findRegex: '/x/g',
        trimStrings: [], placement: [regex_placement.AI_OUTPUT], markdownOnly: true, substituteRegex: 0,
    };
    extension_settings.regex = [
        { ...rule, id: 'history', scriptName: 'history', replaceString: 'y', minDepth: 1 },
        { ...rule, id: 'latest', scriptName: 'latest', replaceString: 'z', maxDepth: 0 },
    ];
    script.chat.push(...Array.from({ length: messageCount }, (_, i) => message((i === 8 ? 'a' : 'x').repeat(messageLength))));

    await script.printMessages();

    expect(batchSizes).toEqual([32, 1]);
    expect(script.chat).toHaveLength(messageCount);
    const visible = [...window.document.querySelectorAll('#chat > .mes .mes_text')];
    expect(visible).toHaveLength(messageCount);
    expect(visible[0].textContent).toBe('y'.repeat(messageLength));
    expect(visible[8].textContent).toBe('a'.repeat(messageLength));
    expect(visible.at(-1).textContent).toBe('z'.repeat(messageLength));
});

test('iOS groups short regex tasks and keeps oversized messages intact between them', async () => {
    const batches = [];
    const { extension_settings, load } = await openFrontend(HOSTS.ios, size => batches.push(size));
    const { regex_placement, getRegexedStringBatchAsync } = await load('scripts/extensions/regex/engine.js');
    const placement = regex_placement.AI_OUTPUT;
    extension_settings.regex = [{
        id: 'whole', scriptName: 'whole', findRegex: '/^x+y$/', replaceString: 'matched',
        trimStrings: [], placement: [placement], promptOnly: true, substituteRegex: 0,
    }];
    const inputs = [...Array(513).fill('short'), 'x'.repeat(300000) + 'y', 'xy', 'end'];
    const results = await getRegexedStringBatchAsync(inputs.map(rawString => ({ rawString, placement, params: { isPrompt: true } })));
    expect(batches).toEqual([512, 1, 1, 2]);
    expect(results).toEqual([...Array(513).fill('short'), 'matched', 'matched', 'end']);
});

test('sync and batch formatting produce the same sanitized HTML, including empty regex results', async () => {
    const { window, script, extension_settings, formatter, load } = await openFrontend();
    const { regex_placement } = (await load('scripts/extensions/regex/engine.js'));
    extension_settings.regex = [
        ['before', '/BEFORE/g', '**REGEX**'], ['erase', '/ERASE/g', ''],
    ].map(([id, findRegex, replaceString]) => ({
        id, scriptName: id, findRegex, replaceString, trimStrings: [],
        placement: [regex_placement.AI_OUTPUT], markdownOnly: true, substituteRegex: 0,
    }));
    formatter.addHook(text => text.replace('RAW', 'BEFORE'), { stage: formatter.stage.BEFORE_REGEX });
    formatter.addHook(text => text.replace('REGEX', 'DISPLAY') || '**restored**', { stage: formatter.stage.AFTER_REGEX });
    formatter.addHook(html => html + '<span onclick="bad()">formatted</span><script>bad()</script>');
    script.chat.push(message('RAW\n\n<style>\n.a { content: "</style ><b onclick=\\"bad()\\">x</b>"; }\n</style>'), message('ERASE'));
    const expected = script.chat.map((item, id) => formatter.format(item.mes, item.name, false, false, id));
    await script.printMessages();
    const bodies = [...window.document.querySelectorAll('#chat > .mes .mes_text')];
    expect(bodies.map(body => body.innerHTML)).toEqual(Array.from(expected));
    expect(bodies.map(body => body.querySelector('strong')?.textContent)).toEqual(['DISPLAY', 'restored']);
    expect(bodies[0].querySelector('span')?.textContent).toBe('formatted');
    expect(bodies.every(body => !body.querySelector('script, [onclick]'))).toBeTruthy();
});

test('streaming formats each version by blocks into the HTML of the whole message', async () => {
    const { window, script, power_user, load } = await openFrontend();
    power_user.auto_fix_generated_markdown = true;
    script.chat.push(message(''));
    // Showdown numbers repeated heading ids within each block; nothing else may differ.
    const normalize = html => {
        const root = window.document.createElement('div');
        root.innerHTML = html;
        root.querySelectorAll('h1, h2, h3').forEach(heading => heading.removeAttribute('id'));
        [...root.childNodes].filter(node => node.nodeType === 3 && !node.data.trim()).forEach(node => node.remove());
        return root.innerHTML;
    };
    const replies = [
        'One long paragraph\nwith **emphasis**\nfollowed by a line.\n \t\nAnother paragraph.',
        'He nods.\n\n* first\n\n* second\n\nShe "smiles".\n\n> quoted\n\n> still quoted\n\n# Title\n\nAfter.\n\n# Title',
        'Code:\n\n```js\nconst a = 1;\n\nconst b = "x";\n```\n\nDone with `one\n\ntwo` ticks.',
        '<details><summary>Status</summary>\n\n**HP** 10\n\n</details>\n\n<div>\nopen\n\nstill open',
        '<content>\nFirst part.\n\nSecond *part\n\ncontinues* here.\n</content>\n\n<b>bold\n\nstill bold</b>\n\nx < y\n\n"q" > z',
        'Thinking aloud\n</think>\nAnswer.\n\n<!-- note\n\n-->\n\n<style>\n.a {}\n\n.b {}\n</style>\n\nAfter.',
        'See [it][ref].\n\nMore.\n\n[ref]: https://example.com',
    ];
    for (const reply of replies) {
        const format = script.createStreamingMessageFormatter();
        for (let end = reply.indexOf('\n'); ; end = reply.indexOf('\n', end + 1)) {
            const text = end === -1 ? reply : reply.slice(0, end);
            expect(normalize(format(text, 'Alice', false, false, 0).join('\n')), text).toBe(normalize(script.messageFormatting(text, 'Alice', false, false, 0)));
            if (end === -1) break;
        }
    }
});

test('streaming writes keep unchanged blocks and restore content someone else changed', async () => {
    const { window, load } = await openFrontend();
    const { createBlockContent } = (await load('scripts/tauri/message/block-content.js'));
    const element = window.document.createElement('div');
    window.document.body.append(element);
    const content = createBlockContent();
    const write = blocks => content.prepare(element, blocks)?.commit();
    write(['<p>One</p>', '<p>Two</p>']);
    const first = element.firstChild;
    write(['<p>One</p>', '<p>Two three</p>']);
    expect(element.firstChild).toBe(first);
    expect(element.innerHTML).toBe('<p>One</p>\n<p>Two three</p>');
    expect(content.prepare(element, ['<p>One</p>', '<p>Two three</p>'])).toBeNull();
    first.textContent = 'Changed';
    await Promise.resolve();
    write(['<p>One</p>', '<p>Two three four</p>']);
    expect(element.innerHTML).toBe('<p>One</p>\n<p>Two three four</p>');

    // A plugin can change a kept block between detached preparation and the actual write.
    const pending = content.prepare(element, ['<p>One</p>', '<p>Five</p>']);
    element.firstChild.replaceWith('Changed synchronously');
    pending.commit();
    expect(element.innerHTML).toBe('<p>One</p>\n<p>Five</p>');
    write(['<p>One</p>']);
    expect(element.innerHTML).toBe('<p>One</p>');
});

test('ending a streaming preview preserves its DOM and drops formatting from the previous stream', async () => {
    const { window, script, formatter } = await openFrontend();
    script.chat.push(message('Answer'));
    await script.printMessages();
    const body = window.document.querySelector('#chat .mes_text');
    const write = script.createStreamingMesTextWriter();
    write(0, 'Preview');
    const preview = body.firstChild;
    write.reset();
    expect(body.firstChild).toBe(preview);
    formatter.addHook(html => html + '<b>new hook</b>');
    write(0, 'Preview');
    expect(body.querySelector('b')?.textContent).toBe('new hook');
});

test('refresh applies a late formatter hook to already displayed body and reasoning', async () => {
    const { window, script, formatter } = await openFrontend();
    script.chat.push(message('Answer', { reasoning: 'Thought' }));
    await script.printMessages();
    formatter.addHook(html => html + '<b>late hook</b>');
    await script.refreshChatContent();
    expect(window.document.querySelector('#chat .mes_text').textContent).toMatch(/late hook/);
    expect(window.document.querySelector('#chat .mes_reasoning').textContent).toMatch(/late hook/);
});

test('reasoning opens when content arrives and respects manual collapse during streaming', async () => {
    const { window, script, power_user, load } = await openFrontend();
    const { ReasoningHandler } = (await load('scripts/reasoning.js'));
    power_user.reasoning.auto_expand = true;
    power_user.trim_spaces = false;
    script.chat.push(message('Answer', { reasoning: '  \n ', reasoning_duration: 1000 }));
    await script.printMessages();
    const root = window.document.querySelector('#chat > .mes');
    const details = root.querySelector('.mes_reasoning_details');
    expect(details.open).toBe(false);
    const handler = new ReasoningHandler();
    handler.initHandleMessage(root);
    handler.reasoning = 'First thought';
    handler.updateDom(0);
    expect(details.open).toBe(true);
    details.open = false;
    handler.reasoning += ' continued';
    handler.updateDom(0);
    expect(details.open).toBe(false);
});

test('cancelling an empty reasoning edit discards the draft and collapses the block', async () => {
    const { window, script, load } = await openFrontend();
    (await load('scripts/reasoning.js')).initReasoning();
    script.chat.push(message('Answer', { reasoning: '' }));
    await script.printMessages();
    const root = window.document.querySelector('#chat > .mes');
    window.jQuery(root).find('.mes_reasoning_edit').trigger('click');
    root.querySelector('.reasoning_edit_textarea').value = 'unsaved thought';
    window.jQuery(root).find('.mes_reasoning_edit_cancel').trigger('click');
    expect(root.querySelector('.reasoning_edit_textarea')).toBeNull();
    expect(root.querySelector('.mes_reasoning_details').open).toBe(false);
    expect(script.chat[0].extra.reasoning).toBe('');
});

test('message context stays distinct across clones and follows message renumbering', async () => {
    const { window, script, load } = await openFrontend();
    script.chat.push(message('First'), message('Second'));
    await script.printMessages();
    const roots = [...window.document.querySelectorAll('#chat > .mes')];
    expect(roots.map(root => computeAccessibleName(root))).toEqual(['Alice #0', 'Alice #1']);
    script.chat.shift();
    script.updateViewMessageIds();
    const remaining = window.document.querySelector('#chat > .mes');
    expect(computeAccessibleName(remaining)).toBe('Alice #0');
    await script.messageEdit(0);
    const editor = remaining.querySelector('#curEditTextarea');
    expect(computeAccessibleDescription(editor)).toBe('Alice #0');
    expect(editor.value).toBe('Second');
});

test('code copying uses the shared click activation once for keyboard and direct clicks', async () => {
    const { window, script, load } = await openFrontend();
    const root = window.document.createElement('div');
    root.innerHTML = '<pre><code class="hljs">a &amp; b</code></pre>';
    window.document.body.append(root);
    const copied = [];
    window.navigator.clipboard.writeText = async text => { copied.push(text); };
    script.addCopyToCodeBlocks(root);
    script.addCopyToCodeBlocks(root);
    (await load('scripts/keyboard.js')).initKeyboard();
    const copy = root.querySelector('.code-copy');
    copy.focus();
    copy.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await Promise.resolve();
    copy.click();
    await Promise.resolve();
    expect(copied).toEqual(['a & b', 'a & b']);
});
