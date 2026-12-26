import '../style.css';
import * as drawers from '../../../drawers.js';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, rs, test } from '@rstest/core';
import { modelBindingFromTarget } from '../../../tauritavern/agent/model-target-llm-connection.js';
import { AssistantApp } from './AssistantApp';
import { History } from './History';
import { Transcript } from './Transcript';
import { createAssistantProfile } from './profile';
import { installAssistantDrawer } from './drawer';
import type { AssistantSnapshot } from './controller';
import type { AssistantActions, AssistantController, ModelTarget } from './host';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}
const model: ModelTarget = {
    kind: 'tauritavern.modelTarget', mode: 'cc', id: 'test', name: 'Test model', api: 'deepseek', model: 'test-model',
    secretRef: { key: 'api_key_deepseek', id: 'secret' },
};
const models = [model];
function harness() {
    const profile = createAssistantProfile();
    profile.model = modelBindingFromTarget(model);
    let snapshot: AssistantSnapshot = {
        initialized: true, profile, profileSaved: true, busy: false, error: null,
        sessionId: 'session', messages: [], nextBeforeSeq: null, run: null, events: [], responses: [],
        loading: false, draft: '', activeRun: null, startingSessionId: undefined,
        sessions: [{ id: 'session', title: 'Test conversation', createdAt: '2026-09-22T12:00:00Z', lastUsedAt: null, forkedFrom: null }],
    };
    const listeners = new Set<() => void>();
    function publish(patch: Partial<AssistantSnapshot>) { snapshot = { ...snapshot, ...patch }; listeners.forEach(listener => listener()); }
    const sendMessage = rs.fn(() => Promise.resolve<TauriTavernAgentSessionRunHandle>({ runId: 'run', sessionId: 'session', status: 'calling_model', createdAt: '2026-09-22T12:00:00Z' }));
    const controller: AssistantController = {
        getSnapshot: () => snapshot, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        initialize: () => Promise.resolve(), saveProfile: () => Promise.resolve(), send: sendMessage, compact: sendMessage,
        editMessage: sendMessage, forkSession: () => Promise.resolve(),
        selectSession: () => Promise.resolve(), newSession: () => Promise.resolve(),
        setDraft: text => publish({ draft: text }),
        refreshSessions: () => Promise.resolve(),
        renameSession: () => Promise.resolve(), deleteSession: () => Promise.resolve(),
        cancel: () => Promise.resolve(), refresh: () => Promise.resolve(), loadOlder: () => Promise.resolve(), dispose: () => {},
    };
    const actions: AssistantActions = {
        skill: { isDirectoryImportAvailable: () => true } as TauriTavernSkillApi,
        models: { getSnapshot: () => models, subscribe: () => () => {} },
        supportsReasoningEffort: () => true, presetReasoningEffort: () => 'auto',
        presetContext: () => ({ context: 128_000, reply: 32_768 }), setPresetContext: () => Promise.resolve(),
        contentWidthPercent: 100, saveContentWidth: () => Promise.resolve(),
        copy: () => Promise.resolve(), openLink: () => Promise.resolve(), markdown: text => text,
        isMobile: () => true, shouldSendOnEnter: () => true,
        isMobileHost: () => false,
        loadOptions: () => Promise.resolve({ presets: ['Agent'], tools: [], diagnostics: [], skills: [] }),
        readImage: () => Promise.reject(new Error('No image result')),
        readResult: () => Promise.reject(new Error('No external result')), openConnections: () => {},
        confirmDeleteSession: () => Promise.resolve(true),
    };
    return { controller, actions, sendMessage, get snapshot() { return snapshot; }, publish };
}
test('IME and modified Enter never send to character chat; switching formatting retains a draft', async () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const h = harness();
    const globalKey = rs.fn();
    document.addEventListener('keydown', globalKey);
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    let input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the app assistant' });
    fireEvent.change(input, { target: { value: '检查设置' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'Enter', altKey: true });
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(globalKey).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced formatting' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to assistant' }));
    input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the app assistant' });
    expect(input.value).toBe('检查设置');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    document.removeEventListener('keydown', globalKey); drawer.dispose();
});

test('Escape closes the composer menu before the drawer', () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const close = rs.spyOn(drawer, 'close');
    const h = harness();
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    const trigger = screen.getByRole('button', { name: 'Model: Test model' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: 'Model' });
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(1);
    drawer.dispose();
});

test('one message is edited in place and sent from there; Escape leaves the edit before the drawer', () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const close = rs.spyOn(drawer, 'close');
    const h = harness();
    const edit = rs.spyOn(h.controller, 'editMessage');
    h.publish({ messages: [
        { seq: 1, runId: 'run', createdAt: '', message: { role: 'user', providerMetadata: null, parts: [{ type: 'text', text: 'First question' }] } },
        { seq: 2, runId: 'run', createdAt: '', message: { role: 'assistant', providerMetadata: null, parts: [{ type: 'text', text: 'Answer' }] } },
    ] });
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Edit' }), { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }));

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const input = screen.getByRole('textbox', { name: 'Edit' });
    fireEvent.change(input, { target: { value: 'Better question' } });
    act(() => h.publish({ busy: true }));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(edit).not.toHaveBeenCalled();
    act(() => h.publish({ busy: false }));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(edit).toHaveBeenCalledWith(1, 'Better question');

    act(() => h.publish({ messages: [...h.snapshot.messages,
        { seq: 3, runId: 'next', createdAt: '', message: { role: 'user', providerMetadata: null, parts: [{ type: 'text', text: 'Next question' }] } },
        { seq: 4, runId: 'next', createdAt: '', message: { role: 'assistant', providerMetadata: null, parts: [{ type: 'text', text: 'Next answer' }] } },
    ] }));
    expect(screen.queryByRole('textbox', { name: 'Edit' })).toBeNull();
    const reply = drawer.mount.querySelector('[data-message-seq="4"]')!;
    for (const animation of reply.getAnimations()) animation.finish();
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]!);
    expect(getComputedStyle(reply).opacity).toBe('0.4');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit' }).value).toBe('First question');
    drawer.dispose();
});

test('a sent text flies from the composer into its bubble, and only one of them is ever visible', async () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const h = harness();
    h.publish({ draft: 'A question', startingSessionId: 'session' });
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the app assistant' }).getBoundingClientRect();
    act(() => h.publish({ draft: '', messages: [
        { seq: 1, runId: 'run', createdAt: '', message: { role: 'user', providerMetadata: null, parts: [{ type: 'text', text: 'A question' }] } },
    ] }));
    const bubble = drawer.mount.querySelector<HTMLElement>('[data-message-seq="1"] > .ttia-user-text')!;
    const flight = drawer.mount.querySelector<HTMLElement>('.ttia-flight')!;
    expect(flight.textContent).toBe('A question');
    expect(flight.getBoundingClientRect().bottom).toBeGreaterThan(field.top);
    expect(getComputedStyle(bubble).visibility).toBe('hidden');
    await waitFor(() => expect(drawer.mount.querySelector('.ttia-flight')).toBeNull());
    expect(getComputedStyle(bubble).visibility).toBe('visible');
    drawer.dispose();
});

test('forks are listed under their conversation, and the oldest one leads after it is deleted', () => {
    const h = harness();
    const session = (id: string, title: string, day: number, forkedFrom: string | null): TauriTavernAgentSession =>
        ({ id, title, createdAt: `2026-09-0${day}T12:00:00Z`, lastUsedAt: null, forkedFrom });
    const other = session('other', 'Other', 4, null);
    const forks = [session('fork-2', 'Question (fork 2)', 5, 'source'), session('fork', 'Question (fork)', 3, 'source')];
    const rows = () => screen.getAllByRole('listitem').map(item => [item.querySelector('strong')?.title, item.dataset.fork]);
    const history = () => <History snapshot={h.snapshot} controller={h.controller} actions={h.actions} onOpen={() => {}} onFork={() => {}} onNew={() => {}} />;
    h.publish({ sessions: [forks[0]!, other, forks[1]!, session('source', 'Question', 1, null)] });
    const view = render(history());
    expect(rows()).toEqual([['Question', 'false'], ['Question (fork)', 'true'], ['Question (fork 2)', 'true'], ['Other', 'false']]);
    h.publish({ sessions: [forks[0]!, other, forks[1]!] });
    view.rerender(history());
    expect(rows()).toEqual([['Question (fork)', 'false'], ['Question (fork 2)', 'true'], ['Other', 'false']]);
});

test('reasoning precedes the answer and stays expanded when history replaces the live preview', () => {
    const h = harness();
    const response: TauriTavernAgentRunLiveResponse = { invocationId: 'root', invocationExitPolicy: 'reply_allowed', round: 1, attempt: 1, text: 'Answer', reasoning: 'Evidence', toolIds: [] };
    h.publish({ run: { runId: 'run', active: true, status: 'calling_model' }, responses: [response] });
    const view = render(<Transcript snapshot={h.snapshot} controller={h.controller} actions={h.actions} composer={{ current: null }} modelReady visible />);
    fireEvent.click(screen.getByRole('button', { name: 'Thinking…' }));
    h.publish({ responses: [], messages: [{ seq: 2, runId: 'run', createdAt: '', origin: { invocationId: 'root', round: 1 },
        message: { role: 'assistant', providerMetadata: null, parts: [{ type: 'text', text: 'Answer' }, { type: 'reasoning', text: 'Evidence', provider_metadata: null }] } }] });
    view.rerender(<Transcript snapshot={h.snapshot} controller={h.controller} actions={h.actions} composer={{ current: null }} modelReady visible />);
    expect(screen.getByRole('button', { name: 'Thought process' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Thought process' }).compareDocumentPosition(screen.getByText('Answer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    view.unmount();
    render(<Transcript snapshot={h.snapshot} controller={h.controller} actions={h.actions} composer={{ current: null }} modelReady visible />);
    expect(screen.getByRole('button', { name: 'Thought process' }).compareDocumentPosition(screen.getByText('Answer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('stop remains pending until a terminal update and preserves the next draft', async () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const h = harness();
    h.publish({ run: { runId: 'run', active: true, status: 'calling_model' }, activeRun: { sessionId: 'session', runId: 'run', active: true, status: 'calling_model' } });
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the app assistant' }), { target: { value: 'Next message' } });
    fireEvent.click(screen.getByRole('button', { name: 'Stop this run' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Stopping…'));
    expect(screen.getByRole('button', { name: 'Stop this run' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Send message' })).toBeNull();
    act(() => h.publish({ run: { runId: 'run', active: false, status: 'cancelled' }, activeRun: null }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the app assistant' }).value).toBe('Next message');
    expect(screen.getByRole('button', { name: 'Send message' }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    act(() => h.publish({ run: { runId: 'next-run', active: true, status: 'calling_model' }, activeRun: { sessionId: 'session', runId: 'next-run', active: true, status: 'calling_model' }, busy: true }));
    expect(screen.getByRole('button', { name: 'Stop this run' }).hasAttribute('disabled')).toBe(false);
    drawer.dispose();
});

test('the status strip times an active run from its creation', () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const h = harness();
    const createdAt = new Date(Date.now() - 65_000).toISOString();
    h.publish({ run: { runId: 'run', active: true, status: 'calling_model', createdAt }, activeRun: { sessionId: 'session', runId: 'run', active: true, status: 'calling_model', createdAt } });
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    expect(screen.getByText(/^1:0[56]$/)).toBeTruthy();
    drawer.dispose();
});

test('run bars keep answers visible and let older replies reopen reasoning even without tools', () => {
    const h = harness();
    const call: TauriTavernAgentModelContentPart = { type: 'toolCall', call: { callId: 'tool_call_0', toolId: 'extension/in-app-agent:app.evaluate', arguments: { code: 'return 1' }, providerMetadata: {} } };
    const entry = (seq: number, runId: string, role: 'user' | 'assistant', parts: TauriTavernAgentModelContentPart[], createdAt: string): TauriTavernAgentSessionMessage => ({
        seq, runId, createdAt, message: { role, providerMetadata: null, parts },
    });
    h.publish({ messages: [
        entry(1, 'run-old', 'user', [{ type: 'text', text: 'Old question' }], '2026-09-22T09:00:00Z'),
        entry(3, 'run-old', 'assistant', [{ type: 'reasoning', text: 'Old evidence', provider_metadata: null }, { type: 'text', text: 'Old answer' }], '2026-09-22T09:01:00Z'),
        entry(4, 'run', 'user', [{ type: 'text', text: 'New question' }], '2026-09-22T10:00:00Z'),
        entry(5, 'run', 'assistant', [call], '2026-09-22T10:00:05Z'),
        entry(6, 'run', 'assistant', [{ type: 'reasoning', text: 'Evidence', provider_metadata: null }, { type: 'text', text: 'Final answer' }], '2026-09-22T10:03:18Z'),
    ] });
    render(<Transcript snapshot={h.snapshot} controller={h.controller} actions={h.actions} composer={{ current: null }} modelReady visible />);
    const bars = screen.getAllByRole('button', { name: /Worked for/ });
    expect(bars.length).toBe(2);
    expect(bars[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(bars[1]?.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('button', { name: /Run page script/ }).length).toBe(1);
    expect(screen.getByText('Old answer')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Thought process' }).length).toBe(1);
    const [oldBar, bar] = bars;
    if (!oldBar || !bar) throw new Error('Expected both run bars');
    fireEvent.click(bar);
    expect(screen.queryByRole('button', { name: /Run page script/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thought process' })).toBeNull();
    expect(screen.getByText('Final answer')).toBeTruthy();
    fireEvent.click(bar);
    expect(screen.getAllByRole('button', { name: /Run page script/ }).length).toBe(1);
    expect(screen.getAllByRole('button', { name: 'Thought process' }).length).toBe(1);
    fireEvent.click(oldBar);
    expect(screen.getAllByRole('button', { name: 'Thought process' }).length).toBe(2);
});

test('reused provider call IDs keep each round’s result with its own call', () => {
    const h = harness();
    const entry = (seq: number, round: number, part: TauriTavernAgentModelContentPart): TauriTavernAgentSessionMessage => ({
        seq, runId: 'run', createdAt: '', origin: { invocationId: 'root', round },
        message: { role: part.type === 'toolResult' ? 'tool' : 'assistant', providerMetadata: null, parts: [part] },
    });
    const call = { type: 'toolCall' as const, call: { callId: 'tool_call_0', toolId: 'extension/in-app-agent:app.evaluate', arguments: { code: 'return 1' }, providerMetadata: {} } };
    const result = (content: string) => ({ type: 'toolResult' as const, result: { callId: 'tool_call_0', toolId: call.call.toolId, content, structured: null, isError: false, resourceRefs: [] } });
    h.publish({ messages: [entry(1, 1, call), entry(2, 1, result('first result')), entry(3, 2, call), entry(4, 2, result('second result'))] });
    render(<Transcript snapshot={h.snapshot} controller={h.controller} actions={h.actions} composer={{ current: null }} modelReady visible />);
    const [first, second] = screen.getAllByRole('article');
    if (!first || !second) throw new Error('Expected both model rounds');
    fireEvent.click(within(first).getByRole('button', { name: /Run page script/ }));
    fireEvent.click(within(second).getByRole('button', { name: /Run page script/ }));
    expect(within(first).getByText('first result')).toBeTruthy();
    expect(within(first).queryByText('second result')).toBeNull();
    expect(within(second).getByText('second result')).toBeTruthy();
});

const textEntry = (seq: number, runId: string, role: 'user' | 'assistant', text: string): TauriTavernAgentSessionMessage => ({
    seq, runId, createdAt: '', message: { role, providerMetadata: null, parts: [{ type: 'text', text }] },
});
function renderTranscript(h: ReturnType<typeof harness>, composer: HTMLTextAreaElement | null = null) {
    const container = document.createElement('div');
    container.className = 'ttia-root ttia-history-area';
    container.style.height = '240px';
    document.body.append(container);
    const ui = () => <Transcript snapshot={h.snapshot} controller={h.controller} actions={h.actions} composer={{ current: composer }} modelReady visible />;
    const view = render(ui(), { container });
    return { root: screen.getByRole('region', { name: 'Conversation' }), container: view.container, rerender: () => view.rerender(ui()) };
}

test('paging skips collapsed rows, preserves the visible anchor, and never follows an older user message', async () => {
    const h = harness();
    const page = deferred<void>();
    h.controller.loadOlder = () => page.promise;
    const entry = (seq: number, role: 'user' | 'assistant', text = `Message ${seq}`): TauriTavernAgentSessionMessage => ({
        seq, runId: 'run', createdAt: '', message: { role, providerMetadata: null, parts: [{ type: 'text', text }] },
    });
    // The tail is taller than the viewport, so the reader stays far from it.
    const tail = { ...entry(11, 'user', 'Next question? '.repeat(200)), runId: 'next-run' };
    h.publish({ messages: [entry(9, 'assistant'), entry(10, 'assistant'), tail], nextBeforeSeq: 9 });
    const view = renderTranscript(h);
    const { root } = view;
    const clipped = view.container.querySelector<HTMLElement>('[data-message-seq="9"]');
    const row = view.container.querySelector<HTMLElement>('[data-message-seq="10"]');
    if (!clipped || !row) throw new Error('Expected the current page');
    row.scrollIntoView({ block: 'start' });
    root.scrollTop -= 10;
    // Mid-collapse, a clipped row keeps a visible box that no longer moves with the content.
    const clippedBox = DOMRect.fromRect({ y: root.getBoundingClientRect().top, height: 80 });
    clipped.getBoundingClientRect = () => clippedBox;
    const visibleOffset = () => row.getBoundingClientRect().top - root.getBoundingClientRect().top;
    const before = visibleOffset();
    // WebKit keeps scroll offsets in whole pixels.
    const expectAnchored = () => expect(Math.abs(visibleOffset() - before)).toBeLessThan(1);
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    h.publish({ busy: true, responses: [] });
    view.rerender();
    expectAnchored();
    h.publish({ busy: false, messages: [entry(1, 'user'), ...h.snapshot.messages] });
    view.rerender();
    await act(async () => { page.resolve(); await page.promise; });
    expectAnchored();
    h.publish({ responses: [] });
    view.rerender();
    expectAnchored();
});

test('an edited message is followed although its seq is not new', () => {
    const h = harness();
    h.publish({ messages: [textEntry(1, 'run', 'user', 'Question'), textEntry(2, 'run', 'assistant', 'Long answer. '.repeat(400))] });
    const view = renderTranscript(h);
    view.root.scrollTop = 0;
    fireEvent.scroll(view.root);
    expect(screen.getByRole('button', { name: 'Back to latest' })).toBeTruthy();
    h.publish({ messages: [textEntry(1, 'edit', 'user', 'Better question')] });
    view.rerender();
    expect(screen.queryByRole('button', { name: 'Back to latest' })).toBeNull();
});

test('compaction stays in run order, opens its summary, and preserves a reader’s scroll position', () => {
    const h = harness();
    const entry = (seq: number, role: 'user' | 'assistant', text: string): TauriTavernAgentSessionMessage => ({
        seq, runId: 'run', createdAt: '',
        ...(role === 'assistant' ? { origin: { invocationId: 'root', round: seq } } : {}),
        message: { role, providerMetadata: null, parts: [{ type: 'text', text }] },
    });
    h.publish({ messages: [entry(1, 'user', 'Question? '.repeat(200)), entry(2, 'assistant', 'Earlier work')] });
    const view = renderTranscript(h);
    const { root } = view;
    root.scrollTop = 120;
    fireEvent.scroll(root);
    h.publish({ messages: [...h.snapshot.messages, {
        seq: 3, runId: 'run', createdAt: '', origin: { invocationId: 'root', round: 4 },
        compaction: { keptFromSeq: 1, tokensBefore: 7000, tokensAfter: 1000 },
        message: { role: 'user', providerMetadata: null, parts: [{ type: 'text', text: 'Earlier context' }, { type: 'text', text: 'Summary notes' }] },
    }] });
    view.rerender();
    expect(root.scrollTop).toBe(120);
    h.publish({ messages: [...h.snapshot.messages, entry(4, 'assistant', 'Next answer')] });
    view.rerender();
    const compacted = screen.getByRole('button', { name: /Compacted context/ });
    expect(screen.getByText('Earlier work').compareDocumentPosition(compacted) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(compacted.compareDocumentPosition(screen.getByText('Next answer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(compacted);
    expect(compacted.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Summary notes')).toBeTruthy();
});

for (const { visible, deny, checked, nextVisible, nextDeny } of [
    { visible: ['*'], deny: [], checked: true, nextVisible: ['*'], nextDeny: ['test-skill'] },
    { visible: ['test-skill', 'missing-skill'], deny: [], checked: true, nextVisible: ['missing-skill'], nextDeny: [] },
    { visible: [], deny: [], checked: false, nextVisible: ['test-skill'], nextDeny: [] },
]) test(`Skill selection preserves visible ${JSON.stringify(visible)} and deny ${JSON.stringify(deny)}`, async () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const h = harness();
    h.snapshot.profile.skills = { visible, deny };
    const saveProfile = rs.fn(() => Promise.resolve());
    h.controller.saveProfile = saveProfile;
    h.actions.loadOptions = () => Promise.resolve({ presets: ['Agent'], tools: [], diagnostics: [], skills: [
        { scope: { kind: 'builtin' }, name: 'test-skill', description: 'Test reference', tags: [], installedHash: 'hash',
            fileCount: 1, totalBytes: 12, hasScripts: false, hasBinary: false, installedAt: '' },
    ] });
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    fireEvent.click(screen.getByRole('button', { name: 'Assistant settings' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Skill/ }));
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox', { name: /test-skill/ });
    expect(checkbox.checked).toBe(checked);
    expect(screen.getByText('Built-in')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: '*' })).toBeNull();
    if (visible.includes('missing-skill')) expect(screen.getByRole('checkbox', { name: /missing-skill/ })).toBeTruthy();
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(saveProfile).toHaveBeenCalledWith(expect.objectContaining({ skills: { visible: nextVisible, deny: nextDeny } })));
    drawer.dispose();
});

test('the preset context is entered in thousands and written to the preset when settings are saved', async () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const h = harness();
    const saveProfile = rs.fn(() => Promise.resolve());
    const setPresetContext = rs.fn(() => Promise.resolve());
    h.controller.saveProfile = saveProfile;
    h.actions.setPresetContext = setPresetContext;
    render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    fireEvent.click(screen.getByRole('button', { name: 'Assistant settings' }));
    const context = await screen.findByRole<HTMLInputElement>('spinbutton', { name: /^Context/ });
    expect(context.value).toBe('128');
    fireEvent.change(context, { target: { value: '200' } });
    expect(setPresetContext, 'Editing stays in the draft until Save').not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(setPresetContext).toHaveBeenCalledWith('Agent', 200_000));
    expect(saveProfile).not.toHaveBeenCalled();
    drawer.dispose();
});

test('cancelling settings releases an unconfirmed Skill import and saving waits for its selection', async () => {
    document.body.innerHTML = '<div id="advanced-formatting-button" class="drawer"><div class="drawer-toggle"><div class="drawer-icon"></div></div><div id="AdvancedFormatting" class="drawer-content openDrawer"></div></div>';
    const drawer = installAssistantDrawer(drawers);
    const h = harness();
    h.snapshot.profile.skills.deny = ['test-skill'];
    const saveProfile = rs.fn(() => Promise.resolve());
    h.controller.saveProfile = saveProfile;
    let importing = false;
    const input: TauriTavernSkillImportInput = { kind: 'inlineFiles', files: [] };
    const preview: TauriTavernSkillImportPreview = {
        skill: { scope: { kind: 'profile', profileId: h.snapshot.profile.id }, name: 'test-skill', description: 'Test import',
            tags: [], installedHash: 'hash', fileCount: 1, totalBytes: 12, hasScripts: false, hasBinary: false, installedAt: '' },
        files: [], conflict: { kind: 'new' }, warnings: [], source: null,
    };
    h.actions.skill = { ...h.actions.skill, acquireImport: () => {
        if (importing) throw new Error('skill.import_busy');
        importing = true;
        return () => { importing = false; return Promise.resolve(); };
    }, pickImportArchives: () => Promise.resolve([input]),
        discoverImports: () => Promise.resolve([input]), previewImport: () => Promise.resolve(preview),
        installImport: () => Promise.resolve({ scope: preview.skill.scope, name: preview.skill.name, action: 'installed' }) };
    const view = render(<AssistantApp controller={h.controller} actions={h.actions} drawer={drawer} />, { container: drawer.mount });
    const editStreaming = () => {
        fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Stream replies' }));
    };
    fireEvent.click(screen.getByRole('button', { name: 'Assistant settings' }));
    await screen.findByRole('button', { name: /Skill/ });
    editStreaming();
    fireEvent.click(screen.getByRole('button', { name: /Skill/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Import ZIP' }));
    await screen.findByText('test-skill');
    expect(screen.getByRole('button', { name: 'Save settings' }).hasAttribute('disabled')).toBe(true);
    const footer = view.container.querySelector<HTMLElement>('.ttia-settings-footer');
    if (!footer) throw new Error('Expected settings actions');
    fireEvent.click(within(footer).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Assistant settings' }));
    editStreaming();
    expect(screen.getByRole('button', { name: 'Save settings' }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Skill/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Import ZIP' }));
    await screen.findByText('test-skill');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Install and select' }));
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /test-skill/ }).checked).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(saveProfile).toHaveBeenCalledWith(expect.objectContaining({ skills: { visible: ['*'], deny: [] } })));
    drawer.dispose();
});

test('a sent message slides a long conversation from where it was to its end', async () => {
    const h = harness();
    const held = Array.from({ length: 8 }, (_, run) => [textEntry(run * 2 + 1, `run-${run}`, 'user', 'Question'), textEntry(run * 2 + 2, `run-${run}`, 'assistant', 'Answer')]).flat();
    h.publish({ messages: held, startingSessionId: 'session' });
    const { root, container, rerender } = renderTranscript(h, document.body.appendChild(document.createElement('textarea')));
    const reply = container.querySelector('[data-message-seq="16"]')!;
    const before = reply.getBoundingClientRect().bottom;
    h.publish({ messages: [...held, textEntry(17, 'next', 'user', 'Next question')] });
    rerender();
    expect(Math.abs(reply.getBoundingClientRect().bottom - before)).toBeLessThan(1);
    await waitFor(() => expect(container.querySelector('.ttia-flight')).toBeNull());
    expect(root.scrollHeight - root.clientHeight - root.scrollTop).toBeLessThan(1);
    expect(reply.getBoundingClientRect().bottom).toBeLessThan(before - 10);
});

test('typing in a tall editor leaves the conversation at its end', () => {
    const h = harness();
    const text = 'One\nTwo\nThree\nFour\nFive';
    h.publish({ messages: [textEntry(1, 'run', 'assistant', 'Long answer. '.repeat(400)), textEntry(2, 'last', 'user', text)] });
    const { root } = renderTranscript(h);
    const expectAtEnd = () => expect(root.scrollHeight - root.clientHeight - root.scrollTop).toBeLessThan(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expectAtEnd();
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit' }), { target: { value: `${text}!` } });
    expectAtEnd();
});
