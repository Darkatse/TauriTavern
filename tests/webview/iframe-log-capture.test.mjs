import { expect, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';

const { createSameOriginIframeLogCapture } = await importFrontend(
    'tauri/main/services/dev-logging/same-origin-iframe-log-capture.js',
);

test('every page an iframe loads is captured exactly once', async () => {
    const entries = [];
    const { capture } = createSameOriginIframeLogCapture({
        push: (level, message) => entries.push({ level, message }),
        formatConsoleArgs: (args) => args.join(' '),
        isConsoleCaptureEnabled: () => true,
    });
    const iframe = document.createElement('iframe');
    iframe.addEventListener('load', () => capture(iframe));
    document.body.append(iframe);

    for (const page of ['first', 'second']) {
        const loaded = new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
        iframe.srcdoc = `<p>${page}</p>`;
        await loaded;

        const child = iframe.contentWindow;
        child.console.log(page);
        child.dispatchEvent(new child.ErrorEvent('error', { message: `${page} failed` }));
        expect(entries.splice(0)).toEqual([
            { level: 'info', message: page },
            { level: 'error', message: `${page} failed` },
        ]);
    }
});
