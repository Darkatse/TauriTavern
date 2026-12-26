// Offline desktop WebKit evidence. All data is generated here and never read from a device.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { webkit } from 'playwright';
import { defaultSettings, defaultTheme, systemExtensions } from '../helpers/frontend-content.mjs';
import { CONTENT_TYPES } from '../helpers/frontend-server.mjs';

const args = process.argv.slice(2);
const value = (flag, fallback) => args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback;
const sourceRoot = path.resolve(value('--source', 'src'));
const output = path.resolve(value('--output', '.cache/ios-round2/profile.json'));
assert.ok(!existsSync(output), 'Evidence must never overwrite an earlier run');
const idleMs = Number(value('--idle-ms', '8000'));
const nativeImageLoading = args.includes('--native-image-loading');
const chatRender = args.includes('--chat-render');
const requestedImages = new Set();
const worldInfoPerPage = Number(value('--world-info-per-page', '1000'));
const origin = 'https://round2.invalid';
const MiB = 1048576;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const median = values => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : null;
const memoryTotalMiB = sample => sample.categories.reduce((n, category) => n + category.size, 0) / MiB;
function webkitProcessSample() {
    if (process.platform !== 'win32') return [];
    const command = "Get-Process -Name WebKitWebProcess,WebKitGPUProcess -ErrorAction SilentlyContinue | Select-Object ProcessName,Id,CPU,WorkingSet64 | ConvertTo-Json -Compress";
    const result = execFileSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();
    if (!result) return [];
    const parsed = JSON.parse(result);
    return (Array.isArray(parsed) ? parsed : [parsed]).map(({ ProcessName, Id, CPU, WorkingSet64 }) => ({
        process: ProcessName, pid: Id, cpuSeconds: CPU, workingSetMiB: +(WorkingSet64 / MiB).toFixed(2),
    }));
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
});
function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    return (crc ^ -1) >>> 0;
}
function png(size, seed) {
    const chunk = (type, data) => {
        const name = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4);
        len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
        return Buffer.concat([len, name, data, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
    const rows = Buffer.alloc(size * (size * 3 + 1));
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const offset = y * (size * 3 + 1) + 1 + x * 3;
        rows[offset] = (x + seed * 31) % 256;
        rows[offset + 1] = (y + seed * 17) % 256;
        rows[offset + 2] = ((x >> 4) + (y >> 4) + seed * 7) % 256;
    }
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const settings = structuredClone(defaultSettings);
Object.assign(settings, { firstRun: false, active_character: null, active_group: null });
const runtime = {
    chat_virtualization_enabled: value('--chat-virtualization', 'false') === 'true',
    panel_runtime_profile: value('--panel-runtime', 'off'),
};
assert.ok(['off', 'compat', 'aggressive'].includes(runtime.panel_runtime_profile));
const count = Number(value('--messages', '120'));
assert.ok(Number.isSafeInteger(count) && count > 0);
if (chatRender) assert.ok(count > 25 && !runtime.chat_virtualization_enabled, 'Use static chat with more than 25 messages');
Object.assign(settings.power_user, { auto_load_chat: false, chat_truncation: chatRender ? 25 : 1000, tokenizer: 0 });
const scripts = Array.from({ length: 8 }, (_, index) => {
    const resources = Array.from({ length: index < 4 ? 12 : 11 }, (_, n) => `const asset${n} = "data:image/png;base64,${png(32, index * 12 + n).toString('base64')}";`).join('\n');
    const target = Math.round((index < 4 ? 6.43e6 : 12.29e6) / 4);
    const pattern = `\n// Generated offline script ${index}\nfunction operation${index}(state) { return state?.value ?? ${index}; }\n`;
    return { type: 'script', id: `offline-${index}`, name: `Offline script ${index}`, enabled: index < 4,
        content: resources + pattern.repeat(Math.ceil((target - resources.length) / pattern.length)).slice(0, target - resources.length) };
});
settings.extension_settings.tavern_helper = { script: { scripts }, render: { enabled: true, depth: 5, use_blob_url: true } };
const remaining = Math.max(0, 19200000 - Buffer.byteLength(JSON.stringify(settings)) - 32);
settings.offline_padding = 's'.repeat(remaining);
const imageBytes = new Map();
const records = [{ user_name: 'Offline', character_name: 'Offline', chat_metadata: { integrity: 'round2-offline' } }];
for (let index = 0; index < count; index++) {
    imageBytes.set(`/__fixture/image-${index}.png`, png(1024, index));
    const content = `Offline message ${index}.\n\n` + ('A generated paragraph with no private information.\n\n'.repeat(340))
        + `<img src="${origin}/__fixture/image-${index}.png" width="320" height="320" alt="Offline image">`;
    records.push({ name: 'Offline', is_user: false, is_system: false, mes: content, swipe_id: 0,
        swipes: [content, 'Alternative generated text. '.repeat(670)],
        swipe_info: [{ extra: {} }, { extra: {} }], extra: { offline: 'e'.repeat(2800) }, send_date: '2026-01-01T00:00:00Z' });
}
const chatText = records.map(record => JSON.stringify(record)).join('\n');
const books = { entries: Object.fromEntries(Array.from({ length: 1000 }, (_, uid) => [uid, {
    uid, key: [`offline-${uid}`], keysecondary: [], comment: `Offline entry ${uid}`,
    content: `Generated lore ${uid}. ` + 'Local stress content. '.repeat(80), disable: false, order: uid, position: 0,
}])) };
const settingsText = JSON.stringify(settings);
const inputs = { settingsBytes: Buffer.byteLength(settingsText), disabledScriptBytes: scripts.filter(s => !s.enabled).reduce((n, s) => n + Buffer.byteLength(s.content), 0),
    inlineResources: scripts.reduce((n, s) => n + (s.content.match(/data:image/g) || []).length, 0),
    chatBytes: Buffer.byteLength(chatText), messages: count, loreEntries: 1000, worldInfoPerPage,
    chatVirtualizationEnabled: runtime.chat_virtualization_enabled, panelRuntime: runtime.panel_runtime_profile, nativeImageLoading, chatRender,
    settingsDigest: createHash('sha256').update(settingsText).digest('hex'), chatDigest: createHash('sha256').update(chatText).digest('hex') };

const browser = await webkit.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 430, height: 932 }, isMobile: true, hasTouch: true,
    locale: 'en-US', serviceWorkers: 'block' });
const blocked = new Set(), missing = new Set(), errors = [], consoleDiagnostics = new Set();
await context.routeWebSocket('**/*', ws => ws.close());
const index = readFileSync(path.join(sourceRoot, 'index.html'), 'utf8')
    .replace('<script type="module" src="init.js"></script>', '')
    .replace('<script src="lib/jquery-3.5.1.min.js"></script>', '<script src="lib/jquery-3.5.1.min.js"></script><script>jQuery.holdReady(true)</script>');
await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue();
    if (url.origin !== origin) { blocked.add(url.origin); return route.abort(); }
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/' || pathname === '/runner.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body></body>' });
    if (pathname === '/__test/frontend.html') return route.fulfill({ contentType: 'text/html', body: index });
    if (pathname.startsWith('/__test/')) {
        const file = path.resolve('tests/helpers', pathname.slice('/__test/'.length));
        if (file.startsWith(path.resolve('tests/helpers') + path.sep) && existsSync(file) && statSync(file).isFile())
            return route.fulfill({ contentType: 'text/javascript', body: readFileSync(file) });
    }
    if (imageBytes.has(pathname)) {
        requestedImages.add(pathname);
        return route.fulfill({ contentType: 'image/png', body: imageBytes.get(pathname) });
    }
    if (/^\/(thumbnail|backgrounds\/|User Avatars\/|characters\/)/.test(pathname)) return route.fulfill({ contentType: 'image/png', body: png(16, 0) });
    if (pathname === '/css/user.css') return route.fulfill({ contentType: 'text/css', body: '' });
    const file = path.resolve(sourceRoot, pathname.slice(1));
    if (file.startsWith(sourceRoot + path.sep) && existsSync(file) && statSync(file).isFile()) return route.fulfill({
        contentType: CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream', body: readFileSync(file),
    });
    missing.add(pathname); return route.fulfill({ status: 404, body: '' });
});
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') consoleDiagnostics.add(message.text());
});
const memory = [], cpu = [], timeline = [];
try {
    await page.goto(origin + '/runner.html');
    console.log('fixture-loaded', JSON.stringify(inputs));
    // Pinned local Playwright diagnostic seam. This is WebKit Inspector, never Chrome heap data.
    const session = page._connection.toImpl(page).delegate._session;
    session.on('Memory.trackingUpdate', ({ event }) => memory.push({ at: Date.now(), ...event }));
    session.on('CPUProfiler.trackingUpdate', ({ event }) => cpu.push({ at: Date.now(), ...event }));
    session.on('Timeline.eventRecorded', record => timeline.push(record));
    await session.send('Memory.enable'); await session.send('Memory.startTracking'); await session.send('CPUProfiler.startTracking');
    await page.evaluate(async ({ settings, theme, extensions, chatText, books, runtime }) => {
        window.__ROUND2_ERRORS__ = [];
        window.addEventListener('error', event => window.__ROUND2_ERRORS__.push(String(event.error ?? event.message)));
        window.addEventListener('unhandledrejection', event => window.__ROUND2_ERRORS__.push(String(event.reason)));
        const [{ createWebHostFixture }, { createFrontend }, { HOSTS }] = await Promise.all([
            import('/__test/web-host-fixture.mjs'), import('/__test/frontend.mjs'), import('/__test/host-identity.mjs'),
        ]);
        const fixture = createWebHostFixture(settings, theme, extensions);
        const saved = fixture.snapshot();
        const startupSettings = JSON.parse(saved.payload.settings);
        startupSettings.active_character = null; startupSettings.power_user.auto_load_chat = false;
        saved.payload.settings = JSON.stringify(startupSettings);
        fixture.restore(saved);
        fixture.store.save({ ...fixture.store.load(), settings: runtime });
        fixture.chatFiles.set('review-chat', chatText);
        const originalHandle = fixture.backend.handle.bind(fixture.backend);
        fixture.backend.handle = request => request.url === '/api/worldinfo/get'
            ? { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(books) }
            : originalHandle(request);
        window.round2Fixture = fixture;
        const harness = await createFrontend({ identity: HOSTS.ios, fixture });
        window.round2App = harness;
        const appWindow = harness.window;
        const counters = window.offlineActivity = { raf: 0, timeout: 0, interval: 0 };
        counters.raf = counters.timeout = counters.interval = 0;
        const raf = appWindow.requestAnimationFrame.bind(appWindow), timeout = appWindow.setTimeout.bind(appWindow), interval = appWindow.setInterval.bind(appWindow);
        appWindow.requestAnimationFrame = callback => raf(time => { counters.raf++; callback(time); });
        appWindow.setTimeout = (callback, delay, ...args) => timeout(() => { counters.timeout++; callback(...args); }, delay);
        appWindow.setInterval = (callback, delay, ...args) => interval(() => { counters.interval++; callback(...args); }, delay);
        // Compete with the frontend's initial boot for WebKit resources. These
        // pages represent independent hidden extension pages and stay mounted.
        for (let n = 0; n < 14; n++) {
            const frame = appWindow.document.createElement('iframe'); frame.dataset.offlineFrame = String(n);
            frame.srcdoc = '<!doctype html><body>Offline extension runtime</body>';
            frame.style.cssText = 'width:1px;height:1px;visibility:hidden;position:absolute'; appWindow.document.body.append(frame);
        }
        await harness.startHost();
        const main = await harness.load('script.js');
        appWindow.round2Main = main;
        const { eventSource, event_types } = await harness.load('scripts/events.js');
        const ready = new Promise(resolve => eventSource.once(event_types.APP_READY, resolve));
        const invoke = appWindow.__TAURI__.core.invoke.bind(appWindow.__TAURI__.core);
        appWindow.__TAURI__.core.invoke = (command, args, options) => {
            if (command === 'check_for_update') return Promise.resolve({ has_update: false, current_version: '2.5.1',
                channel: args?.channel ?? 'stable', release_token: null, latest_release: null });
            if (command === 'count_openai_tokens_batch') return Promise.resolve({
                token_counts: args.dto.requests.map(request => Math.ceil(JSON.stringify(request.messages).length / 4)), fallback: false,
            });
            return invoke(command, args, options);
        };
        appWindow.jQuery.holdReady(false);
        await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error(`APP_READY timed out: ${JSON.stringify(window.__ROUND2_ERRORS__)}`)), 60000))]);
        const { isChatVirtualizationEnabled } = await harness.load('tauri/main/services/chat-surface/chat-virtualization-state.js');
        const panel = appWindow.__TAURITAVERN_PANEL_RUNTIME__?.getPerfSnapshot();
        if (isChatVirtualizationEnabled() !== runtime.chat_virtualization_enabled
            || (panel?.profile ?? 'off') !== runtime.panel_runtime_profile || (panel && !panel.registered)) {
            throw new Error('Web host did not apply the requested runtime configuration');
        }
    }, { settings, theme: defaultTheme, extensions: systemExtensions, chatText, books, runtime });
    const appFrame = page.frames().find(frame => frame !== page.mainFrame() && frame.url().startsWith(origin));
    assert.ok(appFrame, 'Test application frame was created');
    const stages = [];
    async function snapshot(stage, action = async () => {}) {
        memory.length = 0; cpu.length = 0;
        await action(); await sleep(1800);
        await session.send('Heap.gc'); await sleep(600);
        const dom = await appFrame.evaluate(() => ({ nodes: document.querySelectorAll('*').length,
            messages: document.querySelectorAll('#chat > .mes').length, images: document.images.length,
            loadedImages: [...document.images].filter(img => img.naturalWidth > 0).length,
            imagePixelMiBEstimate: [...document.images].reduce((n, img) => n + img.naturalWidth * img.naturalHeight * 4, 0) / 1048576,
            parkedImages: document.querySelectorAll('[data-tt-image-parked]').length,
            frames: document.querySelectorAll('iframe').length,
            animations: document.getAnimations().filter(animation => animation.playState === 'running').length,
            activity: { ...window.parent.offlineActivity },
        }));
        memory.length = 0; cpu.length = 0;
        const activityBefore = await appFrame.evaluate(() => ({ ...window.parent.offlineActivity }));
        const hostProcessesBefore = webkitProcessSample();
        const sampleStarted = Date.now();
        await sleep(idleMs);
        const activityAfter = await appFrame.evaluate(() => ({ ...window.parent.offlineActivity }));
        const sampleEnded = Date.now();
        const hostProcessesAfter = webkitProcessSample();
        const sampleSeconds = (sampleEnded - sampleStarted) / 1000;
        const hostProcessDeltas = hostProcessesAfter.map(after => {
            const previous = hostProcessesBefore.find(item => item.pid === after.pid);
            return { process: after.process, pid: after.pid, workingSetMiB: after.workingSetMiB,
                cpuPercent: previous ? +((after.cpuSeconds - previous.cpuSeconds) / sampleSeconds * 100).toFixed(3) : null };
        });
        const processNames = [...new Set(hostProcessDeltas.map(item => item.process))];
        const webkitProcessTotals = processNames.map(process => {
            const current = hostProcessDeltas.filter(item => item.process === process);
            const comparable = current.filter(item => item.cpuPercent !== null);
            return { process, processCount: current.length,
                workingSetMiB: +current.reduce((sum, item) => sum + item.workingSetMiB, 0).toFixed(2),
                cpuPercent: comparable.length ? +comparable.reduce((sum, item) => sum + item.cpuPercent, 0).toFixed(3) : null };
        });
        const categoryTypes = ['javascript','jit','images','layers','page','other'];
        const categories = Object.fromEntries(categoryTypes.map(type => [type, +(median(memory.map(s => s.categories.find(c => c.type === type)?.size ?? 0)) / MiB).toFixed(3)]));
        const total = memory.map(memoryTotalMiB);
        // Heap snapshots serialize the complete heap through Inspector. Capture
        // JS heap and its induced process delta only after idle memory/CPU data.
        const heap = JSON.parse((await session.send('Heap.snapshot')).snapshotData);
        const processAfterHeapSnapshot = webkitProcessSample();
        const heapSnapshotProcessDelta = processAfterHeapSnapshot.map(after => {
            const previous = hostProcessesAfter.find(item => item.pid === after.pid);
            return { process: after.process, workingSetDeltaMiB: previous
                ? +(after.workingSetMiB - previous.workingSetMiB).toFixed(2) : null };
        });
        let heapBytes = 0;
        const heapClasses = {};
        for (let i = 0; i < heap.nodes.length; i += 4) {
            const size = heap.nodes[i + 1], name = heap.nodeClassNames[heap.nodes[i + 2]];
            heapBytes += size; heapClasses[name] = (heapClasses[name] ?? 0) + size;
        }
        const result = { stage, heapMiB: +(heapBytes / MiB).toFixed(3), heapTop: Object.entries(heapClasses).sort((a,b) => b[1]-a[1]).slice(0,8),
            memoryMiB: categories, memoryMedianMiB: +median(total).toFixed(3), memoryPeakMiB: +Math.max(...total).toFixed(3),
            cpuMedianPercent: median(cpu.map(s => s.usage)), cpuMeanPercent: cpu.reduce((n,s) => n+s.usage, 0) / cpu.length,
            cpuSamples: cpu.length, memorySamples: memory.length, idleSeconds: sampleSeconds,
            processAtIdleStart: hostProcessesBefore.map(({ process, pid, workingSetMiB }) => ({ process, pid, workingSetMiB })),
            heapSnapshotProcessDelta,
            webkitProcessStats: hostProcessDeltas, webkitProcessTotals,
            idleCallbacksPerSecond: Object.fromEntries(Object.keys(activityBefore).map(k => [k, (activityAfter[k]-activityBefore[k]) / sampleSeconds])),
            uniqueChatImagesRequested: requestedImages.size, ...dom };
        stages.push(result); console.log(JSON.stringify(result)); return result;
    }
    if (!chatRender) await snapshot('home');
    await snapshot('chat', () => appFrame.evaluate(async nativeLoading => {
        const main = window.round2Main;
        await main.selectCharacterById(0, { chatFile: 'review-chat' });
        if (!nativeLoading) document.querySelectorAll('#chat .mes_text img').forEach(image => { image.loading = 'eager'; });
    }, nativeImageLoading));
    let render;
    if (chatRender) {
        // Only count Inspector samples delivered during the operation. No GC or
        // heap snapshot until after all pages and the preview have completed.
        memory.length = 0;
        render = await appFrame.evaluate(async () => {
            const main = window.round2Main;
            const root = document.getElementById('chat');
            const mounted = () => [...root.children].filter(row => row.matches('.mes'));
            const initial = mounted();
            const loads = [];
            while (root.querySelector('#show_more_messages')) {
                const retained = mounted();
                const changes = [];
                const observer = new MutationObserver(records => changes.push(...records));
                for (const row of retained) {
                    observer.observe(row, { attributeFilter: ['mesid'] });
                    observer.observe(row.querySelector('.mesIDDisplay'), { childList: true });
                }
                // Include the next paint so frame stalls can be distinguished from elapsed time.
                const gaps = [];
                let previous = await new Promise(resolve => requestAnimationFrame(resolve));
                let frame;
                const sample = now => {
                    gaps.push(now - previous);
                    previous = now;
                    frame = requestAnimationFrame(sample);
                };
                frame = requestAnimationFrame(sample);
                const start = performance.now();
                await main.showMoreMessages(25);
                const elapsed = performance.now() - start;
                changes.push(...observer.takeRecords());
                observer.disconnect();
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                cancelAnimationFrame(frame);
                const total = mounted().length;
                if (total <= retained.length) throw new Error('History did not advance');
                loads.push({ total, ms: elapsed, longestFrameMs: Math.max(...gaps), retainedIdWrites: changes.length });
            }
            const rows = mounted();
            const last = rows.at(-1);
            const id = main.chat.length - 1;
            const write = main.createStreamingMesTextWriter();
            const samples = [];
            let text = '';
            // Time only the preview writer. No network, generation, layout wait or saved reply.
            for (let i = 0; i < 160; i++) {
                text += (i >= 80 && i % 8 === 0 ? '\n\n' : '') + 'Generated text with **emphasis** and an inline code sample. ';
                const start = performance.now();
                write(id, text);
                samples.push(performance.now() - start);
            }
            const expected = document.createElement('div');
            expected.innerHTML = main.messageFormatting(text, main.chat[id].name, false, false, id);
            const previewMatches = last.querySelector('.mes_text').textContent === expected.textContent;
            write.reset?.();
            await main.finalizeMessageContent(id);
            return { initial: initial.length, loads, samples, previewMatches,
                retained: initial.every(row => row.parentElement === root),
                ordered: rows.length === main.chat.length && rows.every((row, i) => row.getAttribute('mesid') === String(i)) };
        });
        render.memorySamples = memory.length;
        render.sampledPeakMiB = memory.length ? +Math.max(...memory.map(memoryTotalMiB)).toFixed(3) : null;
        console.log('render', JSON.stringify({ ...render, samples: undefined, previewMs: render.samples.reduce((sum, n) => sum + n, 0) }));
        assert.equal(render.initial, 25);
        assert.ok(render.retained && render.ordered && render.previewMatches);
        await snapshot('history');
    } else {
        await snapshot('world-info-default-page-25', () => appFrame.evaluate(async () => {
            const { setTopLevelDrawerOpen } = await import('/scripts/drawers.js');
            setTopLevelDrawerOpen(document.getElementById('WorldInfo'), true);
            const world = await import('/scripts/world-info.js');
            const { accountStorage } = await import('/scripts/util/AccountStorage.js');
            accountStorage.setItem('WI_PerPage', '25');
            await world.showWorldEditor('Review lore');
        }));
        await snapshot('world-info', () => appFrame.evaluate(async pageSize => {
            const world = await import('/scripts/world-info.js');
            const { accountStorage } = await import('/scripts/util/AccountStorage.js');
            // Stress the supported large page setting without changing entry data.
            accountStorage.setItem('WI_PerPage', String(pageSize));
            await world.showWorldEditor('Review lore');
        }, worldInfoPerPage));
        await snapshot('panels-closed', () => appFrame.evaluate(async () => {
            const { setTopLevelDrawerOpen } = await import('/scripts/drawers.js');
            for (const id of ['WorldInfo','left-nav-panel','user-settings-block']) {
                setTopLevelDrawerOpen(document.getElementById(id), true); setTopLevelDrawerOpen(document.getElementById(id), false);
            }
        }));
        await snapshot('quick-reply-editor-open', () => appFrame.evaluate(async () => {
            const { QuickReply } = await import('/scripts/extensions/quick-reply/src/QuickReply.js');
            const editor = QuickReply.from({ id: 1, label: 'Offline test', message: '/echo offline' });
            window.round2QuickReply = editor;
            window.round2QuickReplyClosing = editor.showEditor();
            await new Promise(resolve => {
                const wait = () => editor.editorMessage ? resolve() : setTimeout(wait, 20);
                wait();
            });
        }));
    }
    // Restore history and confirm the same persisted records remain available.
    const recovery = await appFrame.evaluate(async () => {
        const main = window.round2Main, chat = document.getElementById('chat');
        chat.scrollTop = 0; chat.dispatchEvent(new Event('scroll'));
        await new Promise(resolve => setTimeout(resolve, 750));
        const firstImage = chat.querySelector('.mes_text img');
        firstImage?.scrollIntoView({ block: 'center' });
        await new Promise(resolve => setTimeout(resolve, 1000));
        await firstImage?.decode();
        return { records: main.chat.length, firstMessagePresent: !!chat.querySelector('.mes[mesid="0"]'),
            firstImageSource: firstImage?.getAttribute('src')?.startsWith('https://round2.invalid/') ?? false,
            firstImageWidth: firstImage?.naturalWidth,
            scriptBytes: (await import('/scripts/extensions.js')).extension_settings.tavern_helper.script.scripts.reduce((n,s) => n+s.content.length,0) };
    });
    assert.equal(recovery.records, count); assert.equal(recovery.firstMessagePresent, true);
    assert.equal(recovery.firstImageSource, true, 'A parked distant chat image is restored when scrolled into view');
    assert.equal(recovery.firstImageWidth, 1024, 'The recovered image actually decoded');
    assert.ok(recovery.scriptBytes >= 18e6);
    if (!chatRender) await appFrame.evaluate(async () => {
        window.round2QuickReply.editorPopup.completeCancelled();
        await window.round2QuickReplyClosing;
    });
    const report = { schema: 1, method: 'Windows desktop Playwright WebKit Inspector Memory/CPUProfiler/Heap v3. Heap size is the sum of shallow node sizes. Image pixel size is an estimate, separate from Inspector image allocation. CPU is single-process percent. All requests are fulfilled from generated fixtures or local files, or aborted.',
        sourceRoot, version: browser.version(), head: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(), inputs, stages, render, recovery,
        errors, consoleDiagnostics: [...consoleDiagnostics].slice(0, 50), blockedOrigins: [...blocked], missingPaths: [...missing] };
    mkdirSync(path.dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(report,null,2));
    assert.deepEqual(errors, [], 'No unhandled browser exceptions');
    console.log(JSON.stringify({ verified: true, output, inputs }));
} finally { await browser.close(); }
