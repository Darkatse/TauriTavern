import { expect, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const {
    prepareMesTextHtmlPreservingEmbeddedRuntimes,
    replaceMesTextHtmlPreservingEmbeddedRuntimes,
} = await importFrontend('tauri/main/adapters/embedded-runtime/message-render-transaction.js');

function createFrontendPre(codeText) {
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = codeText;
    pre.append(code);
    return pre;
}

function createMessage() {
    const message = document.createElement('div');
    message.classList.add('mes');
    const mesText = document.createElement('div');
    mesText.classList.add('mes_text');
    message.append(mesText);
    return { message, mesText };
}

const escapedCode = frontend => `<pre><code>${frontend.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`;

test('unchanged JSR and LittleWhiteBox renders keep their live documents and form state while surrounding content changes', () => {
    const { message, mesText } = createMessage();
    document.body.append(message);
    const first = '<!doctype html><html><body>jsr</body></html>';
    const second = '<style>.card{display:block}</style><div class="card">lwb</div>';
    const jsr = document.createElement('div');
    jsr.className = 'TH-render';
    const lwb = document.createElement('div');
    lwb.className = 'xiaobaix-iframe-wrapper';
    const iframe = document.createElement('iframe');
    const other = document.createElement('iframe');
    jsr.append(iframe, createFrontendPre(first));
    lwb.append(other);
    const pre = createFrontendPre(second);
    pre.classList.add('xb-show');
    pre.dataset.xbHash = 'hash123';
    mesText.append('old', jsr, 'old', lwb, pre, 'old');
    const jsrDocument = iframe.contentDocument;
    const lwbDocument = other.contentDocument;
    const input = jsrDocument.createElement('input');
    jsrDocument.body.append(input);
    input.value = 'unsaved';

    const html = 'before' + escapedCode(first) + '<b>middle</b>' + escapedCode(second) + 'after';
    const transaction = prepareMesTextHtmlPreservingEmbeddedRuntimes(message, html);
    const middle = transaction.content.querySelector('b');
    const nextPre = transaction.content.querySelectorAll('pre')[1];
    transaction.commit();

    expect(mesText.firstChild.textContent).toBe('before');
    expect(mesText.lastChild.textContent).toBe('after');
    expect(mesText.firstElementChild).toBe(jsr);
    expect(jsr.nextElementSibling).toBe(middle);
    expect(middle.nextElementSibling).toBe(lwb);
    expect(lwb.nextElementSibling).toBe(nextPre);
    expect(nextPre.style.display).toBe('none');
    expect(nextPre.dataset.xbFinal).toBe('true');
    expect(nextPre.dataset.xbHash).toBe('hash123');
    expect(nextPre.classList.contains('xb-show')).toBe(false);
    expect(iframe.contentDocument).toBe(jsrDocument);
    expect(other.contentDocument).toBe(lwbDocument);
    expect(iframe.contentDocument.querySelector('input').value).toBe('unsaved');

    replaceMesTextHtmlPreservingEmbeddedRuntimes(message, escapedCode('<html>updated</html>') + escapedCode(second));
    expect(mesText.querySelector('iframe')).toBeNull();
    expect(mesText.querySelector('code').textContent).toBe('<html>updated</html>');
});

test('nested renders keep their documents when containers match and commit staged edits around them', () => {
    const { message, mesText } = createMessage();
    document.body.append(message);
    const first = '<html>first</html>';
    const second = '<html>second</html>';
    mesText.innerHTML = '<blockquote class="old"><details open><summary>old</summary><section title="old"></section></details></blockquote>';
    const section = mesText.querySelector('section');
    const jsr = document.createElement('div');
    jsr.className = 'TH-render';
    const lwb = document.createElement('div');
    lwb.className = 'xiaobaix-iframe-wrapper';
    const iframe = document.createElement('iframe');
    const other = document.createElement('iframe');
    jsr.append(iframe, createFrontendPre(first));
    lwb.append(other);
    section.append(jsr, 'old', lwb, createFrontendPre(second));
    const page = iframe.contentDocument;
    const otherPage = other.contentDocument;
    page.body.innerHTML = '<input>';
    page.querySelector('input').value = 'draft';
    const transaction = prepareMesTextHtmlPreservingEmbeddedRuntimes(message,
        '<p>start</p><blockquote class="new"><details open><summary>new</summary><section>before'
        + escapedCode(first) + '<strong>middle</strong>' + escapedCode(second)
        + 'after</section></details></blockquote><p>end</p>');
    const middle = transaction.content.querySelector('strong');
    transaction.content.querySelector('section').dataset.decorated = 'yes';
    transaction.commit();

    expect(mesText.querySelector('p + blockquote.new > details[open] > summary + section')).toBe(section);
    expect(section.dataset.decorated).toBe('yes');
    expect(section.hasAttribute('title')).toBe(false);
    expect(section.previousElementSibling.textContent).toBe('new');
    expect(section.firstChild.textContent).toBe('before');
    expect(jsr.nextSibling).toBe(middle);
    expect(middle.nextSibling).toBe(lwb);
    expect(lwb.nextSibling.dataset.xbFinal).toBe('true');
    expect(section.lastChild.textContent).toBe('after');
    expect(mesText.lastElementChild.textContent).toBe('end');
    expect(iframe.contentDocument).toBe(page);
    expect(other.contentDocument).toBe(otherPage);
    expect(page.querySelector('input').value).toBe('draft');

    const split = '<blockquote class="new"><details open><section>' + escapedCode(first)
        + '</section><section>' + escapedCode(second) + '</section></details></blockquote>';
    replaceMesTextHtmlPreservingEmbeddedRuntimes(message, split);
    expect(section.firstElementChild).toBe(jsr);
    expect(section.nextElementSibling.firstElementChild).toBe(lwb);
    expect(iframe.contentDocument).toBe(page);
});

test('an unchanged embedded wrapper can still move into a new parent alongside a retained sibling', () => {
    const { message, mesText } = createMessage();
    document.body.append(message);
    const first = '<html>one</html>';
    const second = '<html>two</html>';
    const wrappers = [first, second].map(text => {
        const host = document.createElement('div');
        host.className = 'TH-render';
        host.append(document.createElement('iframe'), createFrontendPre(text));
        return host;
    });
    mesText.append(...wrappers);
    const retainedPage = wrappers[1].querySelector('iframe').contentDocument;
    replaceMesTextHtmlPreservingEmbeddedRuntimes(message, '<section>' + escapedCode(first) + '</section>' + escapedCode(second));
    expect(mesText.querySelector('section > .TH-render')).toBe(wrappers[0]);
    expect(mesText.lastElementChild).toBe(wrappers[1]);
    expect(wrappers[1].querySelector('iframe').contentDocument).toBe(retainedPage);
});

test('prepared content commits participant mutations and exact staged nodes once', () => {
    const { message, mesText } = createMessage();
    const transaction = prepareMesTextHtmlPreservingEmbeddedRuntimes(message, '<pre><code>next</code></pre>');
    transaction.content.setAttribute('data-participant-prepared', 'true');
    const stagedPre = transaction.content.querySelector('pre');
    transaction.commit();

    expect(mesText.getAttribute('data-participant-prepared')).toBe('true');
    expect(mesText.querySelector('pre')).toBe(stagedPre);
    expect(() => transaction.commit()).toThrow(/already committed/);
});
