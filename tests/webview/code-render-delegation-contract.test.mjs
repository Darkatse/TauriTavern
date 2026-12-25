import { expect, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const { createHtmlCodePreviewParticipant } = await importFrontend('scripts/html-code-preview.js');

function createMessageWithFrontendCode() {
    const message = document.createElement('div');
    message.classList.add('mes');
    const content = document.createElement('div');
    content.classList.add('mes_text');
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = '<html><body>preview</body></html>';
    pre.append(code);
    content.append(pre);
    message.append(content);
    return { message, content, pre };
}

function activatePreview(participant, { message, content }, signal) {
    const candidates = [];
    participant.prepareContent(
        { mesid: 0, content },
        { claim: (runtimeSource, activate) => candidates.push({ source: runtimeSource, activate }) },
    );
    return candidates[0].activate({ source: candidates[0].source, mesid: 0, element: message, content, signal });
}

function createParticipant() {
    return createHtmlCodePreviewParticipant({
        decorateCodeBlocks() {},
        releaseCodeBlocks() {},
        isEnabled: () => true,
        isSuppressed: () => false,
        shouldReplaceLastMessageByDefault: () => false,
    });
}

test('code preview reports initial size and growth without repeated updates for fixed-height changes', async () => {
    const participant = createParticipant();
    const source = createMessageWithFrontendCode();
    source.pre.querySelector('code').textContent = `<!doctype html><html><body style="margin:0;height:320px"><script>
        const paint = () => new Promise(resolve => requestAnimationFrame(resolve));
        addEventListener('load', async () => {
            await paint();
            document.body.style.color = 'red';
            await Promise.resolve();
            document.body.dataset.step = 'idle';
            await paint();
            await paint();
            document.body.style.height = '480px';
            await paint();
            await paint();
            parent.postMessage('preview-updated', '*');
        });
    </script></body></html>`;
    document.body.append(source.message);
    const signal = new AbortController().signal;
    const releaseContent = participant.didCommitContent({ mesid: 0, element: source.message, content: source.content, signal });
    const releasePreview = activatePreview(participant, source, signal);
    const iframe = source.message.querySelector('iframe');
    const heights = [];
    const updated = Promise.withResolvers();
    function onMessage({ source, data }) {
        if (source !== iframe.contentWindow) return;
        if (data.type === 'tauritavern_html_code_preview_height') heights.push(data.height);
        if (data === 'preview-updated') updated.resolve();
    }
    window.addEventListener('message', onMessage);
    try {
        await updated.promise;
        expect(heights).toEqual([320, 480]);
        expect(iframe.style.height).toBe('480px');
        expect(iframe.parentElement.style.height).toBe('480px');
    } finally {
        window.removeEventListener('message', onMessage);
        releasePreview();
        releaseContent();
    }
});

test('code preview source or target lease cleanup collapses relocation and repeated mounts plateau', () => {
    const participant = createParticipant();

    const source = createMessageWithFrontendCode();
    const target = createMessageWithFrontendCode();
    target.message.classList.add('last_mes');
    document.body.append(source.message, target.message);
    const signal = new AbortController().signal;
    const sourceCleanup = participant.didMount({ mesid: 0, element: source.message, content: source.content, signal });
    const targetCleanup = participant.didMount({ mesid: 1, element: target.message, content: target.content, signal });
    const sourceContentCleanup = participant.didCommitContent({ mesid: 0, element: source.message, content: source.content, signal });
    const targetContentCleanup = participant.didCommitContent({ mesid: 1, element: target.message, content: target.content, signal });

    const runtimeCleanup = activatePreview(participant, source, signal);
    const container = source.message.querySelector('.mes-code-preview');
    const toggle = container.querySelector('.mes-code-preview-toggle');
    toggle.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
    expect(container.closest('.mes')).toBe(target.message);

    expect(target.content.isConnected, 'target content must never be parked in a fragment').toBe(true);
    targetContentCleanup();
    expect(container.closest('.mes'), 'target cleanup must restore the source preview').toBe(source.message);
    runtimeCleanup();
    sourceContentCleanup();
    sourceCleanup();
    targetCleanup();
    expect(source.pre.parentElement).toBe(source.content);

    for (let index = 0; index < 50; index += 1) {
        activatePreview(participant, source, new AbortController().signal)();
    }
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
    expect(source.pre.parentElement).toBe(source.content);
});
