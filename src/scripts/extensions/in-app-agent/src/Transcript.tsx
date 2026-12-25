import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isIdle, type AssistantSnapshot } from './controller';
import type { AssistantActions, AssistantController } from './host';
import { CopyButton, Disclosure, ErrorNotice, Icon, Markdown, formatDuration, formatTick, isSubmitKey, useNow } from './components';
import { tr, type MessageKey } from './i18n';

type Part = TauriTavernAgentModelContentPart;
type Call = Extract<Part, { type: 'toolCall' }>['call'];
type Result = Extract<Part, { type: 'toolResult' }>['result'];
const toolLabels: Record<string, [MessageKey, MessageKey]> = {
    'extension/in-app-agent:app.evaluate': ['evaluate', 'evaluateHelp'],
    'extension/in-app-agent:app.read_logs': ['logs', 'logsHelp'],
    'extension/in-app-agent:app.snapshot': ['snapshot', 'snapshotHelp'],
    'extension/in-app-agent:app.interact': ['interact', 'interactHelp'],
    'extension/in-app-agent:app.capture': ['capture', 'captureHelp'],
    'builtin:workspace.read_file': ['readFile', 'readFileHelp'],
    'builtin:workspace.write_file': ['writeFile', 'writeFileHelp'],
    'builtin:workspace.list_files': ['listFiles', 'listFilesHelp'],
    'builtin:workspace.search_files': ['searchFiles', 'searchFilesHelp'],
    'builtin:workspace.apply_patch': ['applyPatch', 'applyPatchHelp'],
    'builtin:workspace.shell': ['shell', 'shellHelp'],
};
export function toolName(id: string, fallback?: string) {
    const labels = toolLabels[id];
    return labels ? tr(labels[0]) : fallback || id.replace(/^(builtin:|extension\/)/, '');
}
export function toolDescription(tool: TauriTavernAgentToolCatalogItem) {
    const labels = toolLabels[tool.id];
    return labels ? tr(labels[1]) : tool.description;
}
function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}
function shortText(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const text = value.replace(/\s+/g, ' ').trim();
    return text || null;
}
const detailKeys = ['command', 'query', 'path', 'url', 'input', 'name', 'code'];
function toolDetail(call: Call): string | null {
    const args = record(call.arguments);
    if (call.toolId === 'extension/in-app-agent:app.read_logs' && Array.isArray(args.levels)) return shortText(args.levels.join(', '));
    for (const key of detailKeys) {
        const candidate = shortText(args[key]);
        if (candidate) return candidate;
    }
    return null;
}
export function responseKey(runId: string, invocationId: string, round: number) { return `${runId}:${invocationId}:${round}`; }
function messageKey(entry: TauriTavernAgentSessionMessage) {
    return entry.origin ? responseKey(entry.runId, entry.origin.invocationId, entry.origin.round) : `history:${entry.seq}`;
}

type RunRecords = {
    runId: string;
    entries: TauriTavernAgentSessionMessage[];
    userEntries: TauriTavernAgentSessionMessage[];
    workEntries: TauriTavernAgentSessionMessage[];
    finalEntry: TauriTavernAgentSessionMessage | null;
    startedAt: number | null;
    endedAt: number | null;
    toolCalls: number;
    results: Map<string, Result>;
    paired: Set<Result>;
};
type CurrentRun = {
    responses: TauriTavernAgentRunLiveResponse[];
    active: boolean;
    events: TauriTavernAgentRunEvent[];
    startedAt: number | null;
    endedAt: number | null;
};
const runTerminalEvents = ['run_completed', 'run_failed', 'run_cancelled', 'run_partial_success'];
function parseTime(value: string): number | null {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
}
function currentRun(snapshot: AssistantSnapshot): CurrentRun | undefined {
    if (!snapshot.run) return undefined;
    const terminalEvent = [...snapshot.events].reverse().find(item => runTerminalEvents.includes(item.type));
    return {
        responses: snapshot.responses, active: snapshot.run.active, events: snapshot.events,
        // The run record's creation time; older pages of messages may not be loaded.
        startedAt: snapshot.run.createdAt ? parseTime(snapshot.run.createdAt) : null,
        endedAt: terminalEvent ? parseTime(terminalEvent.timestamp) : null,
    };
}
// Calls and their results never cross runs: every pairing key carries the run.
function deriveRun(runId: string, entries: TauriTavernAgentSessionMessage[]): RunRecords {
    const userEntries: TauriTavernAgentSessionMessage[] = [];
    const workEntries: TauriTavernAgentSessionMessage[] = [];
    let finalEntry: TauriTavernAgentSessionMessage | null = null;
    let startedAt: number | null = null;
    let endedAt: number | null = null;
    let toolCalls = 0;
    for (const entry of entries) {
        const at = parseTime(entry.createdAt);
        if (at !== null) {
            startedAt ??= at;
            endedAt = at;
        }
        const { message } = entry;
        if (entry.compaction) { workEntries.push(entry); continue; }
        if (message.role === 'user') { userEntries.push(entry); continue; }
        toolCalls += message.parts.filter(part => part.type === 'toolCall').length;
        if (message.role === 'assistant' && entry === entries.at(-1) && !message.parts.some(part => part.type === 'toolCall')) {
            finalEntry = entry;
        } else {
            workEntries.push(entry);
        }
    }
    return { runId, entries, userEntries, workEntries, finalEntry, startedAt, endedAt, toolCalls, ...pairToolResults(entries) };
}
// Held records never change, so a run whose records are the same objects keeps its previous derivation.
function createRunDerivation() {
    let runs: RunRecords[] = [];
    return (messages: TauriTavernAgentSessionMessage[]): RunRecords[] => {
        const held = new Map(runs.map(run => [run.runId, run]));
        const groups: TauriTavernAgentSessionMessage[][] = [];
        for (const entry of messages) {
            const group = groups.at(-1);
            if (group?.[0]?.runId === entry.runId) group.push(entry); else groups.push([entry]);
        }
        runs = groups.map(entries => {
            const previous = held.get(entries[0]!.runId);
            return previous?.entries.length === entries.length && previous.entries.every((entry, index) => entry === entries[index])
                ? previous : deriveRun(entries[0]!.runId, entries);
        });
        return runs;
    };
}

function RunBar({ active, startedAt, endedAt, toolCalls, expanded, onToggle }: {
    active: boolean; startedAt: number | null; endedAt: number | null; toolCalls: number; expanded: boolean; onToggle: () => void;
}) {
    const ticking = active && startedAt !== null;
    const now = useNow(1000, ticking);
    const durationMs = startedAt !== null ? Math.max(0, (active ? now : endedAt ?? startedAt) - startedAt) : null;
    const parts: string[] = [];
    if (durationMs !== null) parts.push(tr('workedFor', { duration: formatDuration(durationMs) }));
    if (toolCalls > 0) parts.push(tr('calls', { count: toolCalls }));
    return <button type="button" className={`ttia-run-bar${active ? ' is-active' : ''}`} aria-expanded={expanded} data-assistant-disclosure onClick={onToggle}>
        <Icon name="chevron-right" /><span>{parts.length > 0 ? parts.join(' · ') : tr('working')}</span><span className="ttia-run-line" />
    </button>;
}

function ToolImage({ path, mimeType, sessionId, actions }: { path: string; mimeType: string; sessionId: string; actions: AssistantActions }) {
    const [url, setUrl] = useState<string | null>(null);
    const [error, setError] = useState<unknown>(null);
    useEffect(() => {
        let active = true;
        let objectUrl: string | null = null;
        void actions.readImage(sessionId, { path, mimeType }).then(blob => {
            if (!active) return;
            objectUrl = URL.createObjectURL(blob);
            setUrl(objectUrl);
        }).catch(error => { if (active) setError(error); });
        return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }, [sessionId, path, mimeType, actions]);
    return error != null ? <ErrorNotice error={error} /> : url ? <img className="ttia-tool-image" src={url} alt={path} /> : null;
}

function ToolResult({ result, sessionId, actions, expanded }: { result: Result; sessionId: string; actions: AssistantActions; expanded: boolean }) {
    const [full, setFull] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<unknown>(null);
    const structured = record(result.structured);
    const path = structured.externalized === true && typeof structured.path === 'string' ? structured.path : null;
    const content = full ?? result.content;
    return <div className="ttia-tool-result">
        <div className="ttia-detail-label">{tr('result')}<CopyButton text={content} copy={actions.copy} /></div>
        <pre>{content}</pre>
        {path && full === null && <button type="button" disabled={loading} onClick={() => {
            setLoading(true); setError(null);
            void actions.readResult(sessionId, path).then(file => setFull(file.text)).catch(setError).finally(() => setLoading(false));
        }}>{loading ? tr('loading') : tr('fullResult')}</button>}
        {expanded && result.images?.map(image => <ToolImage key={image.path} path={image.path} mimeType={image.mimeType} sessionId={sessionId} actions={actions} />)}
        {result.resourceRefs.length > 0 && <div className="ttia-refs">{result.resourceRefs.join('\n')}</div>}
        {error != null && <ErrorNotice error={error} />}
    </div>;
}
function ToolCall({ call, result, sessionId, runId, origin, events, active, actions }: {
    call: Call; result: Result | undefined; sessionId: string; runId: string; origin: TauriTavernAgentSessionMessage['origin']; events: TauriTavernAgentRunEvent[] | undefined; active: boolean; actions: AssistantActions;
}) {
    const matches = (item: TauriTavernAgentRunEvent, types: string[]) => Boolean(origin && item.runId === runId && types.includes(item.type)
        && record(item.payload).callId === call.callId && record(item.payload).round === origin.round
        && record(item.payload).invocationId === origin.invocationId);
    const event = events?.find(item => matches(item, ['tool_call_completed', 'tool_call_failed']));
    const requested = events?.find(item => matches(item, ['tool_call_requested']));
    const elapsed = record(event?.payload).elapsedMs;
    const failed = result?.isError || event?.type === 'tool_call_failed';
    const done = Boolean(result || event);
    const running = active && !done;
    const startedAt = requested ? Date.parse(requested.timestamp) : NaN;
    const ticking = running && Number.isFinite(startedAt);
    const now = useNow(1000, ticking);
    const stateText = typeof elapsed === 'number' ? `${(elapsed / 1000).toFixed(1)}s`
        : ticking ? formatTick(now - startedAt)
        : tr(done ? (failed ? 'failed' : 'done') : running ? 'working' : 'pending');
    const detail = toolDetail(call);
    const args = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments, null, 2);
    const code = record(call.arguments).code;
    return <Disclosure className={`ttia-tool ${failed ? 'has-error' : done ? 'is-done' : running ? 'is-running' : ''}`} label={<>
        <span className="ttia-tile"><Icon name={failed ? 'circle-exclamation' : done ? 'check' : running ? 'circle-notch' : 'minus'} /></span>
        <span className="ttia-tool-name">{toolName(call.toolId)}</span>
        {detail && <span className="ttia-detail-pill" title={detail}>{detail}</span>}
        <span className="ttia-tool-state">{stateText}</span>
    </>}>
        {open => <div className="ttia-tool-detail">
            <div className="ttia-detail-label">{tr(typeof code === 'string' ? 'code' : 'arguments')}
                <CopyButton text={typeof code === 'string' ? code : args} copy={actions.copy} /></div>
            <pre>{typeof code === 'string' ? code : args}</pre>
            {result && <ToolResult result={result} sessionId={sessionId} actions={actions} expanded={open} />}
        </div>}
    </Disclosure>;
}
function pairToolResults(messages: TauriTavernAgentSessionMessage[]) {
    const results = new Map<string, Result>();
    const calls = new Set<string>();
    const lastCall = new Map<string, string>();
    const paired = new Set<Result>();
    for (const entry of messages) for (const part of entry.message.parts) {
        if (part.type === 'toolCall') {
            const key = `${messageKey(entry)}:${part.call.callId}`;
            calls.add(key); lastCall.set(`${entry.runId}:${part.call.callId}`, key);
        }
        if (part.type === 'toolResult') {
            // Old history has no origin. Its ordered call/result records still
            // associate with the preceding call, never a later reuse of its ID.
            const key = entry.origin ? `${messageKey(entry)}:${part.result.callId}` : lastCall.get(`${entry.runId}:${part.result.callId}`);
            if (key && calls.has(key)) { results.set(key, part.result); paired.add(part.result); }
        }
    }
    return { results, paired };
}

// Props stay identical while a row is unchanged.
const AssistantMessage = memo(function AssistantMessage({ parts, hideReasoning = false, results, sessionId, runId, origin, scope, events, active, finalSeq, streaming = false, controller, actions }: {
    parts: Part[]; hideReasoning?: boolean; results: Map<string, Result>; sessionId: string; runId: string; origin: TauriTavernAgentSessionMessage['origin']; scope: string;
    events: TauriTavernAgentRunEvent[] | undefined; active: boolean; finalSeq?: number | undefined; streaming?: boolean; controller: AssistantController; actions: AssistantActions;
}) {
    const text = parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
    // Stored part order is provider data; reasoning has a fixed place in the UI.
    const displayParts = [...(hideReasoning ? [] : parts.filter(part => part.type === 'reasoning')), ...parts.filter(part => part.type !== 'reasoning')];
    const lastTextIndex = displayParts.reduce((last, part, index) => part.type === 'text' ? index : last, -1);
    return <article className="ttia-reply">
        {displayParts.map((part, index) => {
            if (part.type === 'text') return <Markdown key={index} text={part.text} actions={actions} streaming={streaming && index === lastTextIndex} />;
            if (part.type === 'reasoning') return part.text ? <Disclosure key={index} className="ttia-reasoning"
                label={streaming ? <span className="ttia-shimmer">{tr('thinking')}</span> : tr('reasoning')}>
                <Markdown text={part.text} actions={actions} /></Disclosure> : null;
            if (part.type === 'toolCall') {
                if (displayParts[index - 1]?.type === 'toolCall') return null;
                const calls: Call[] = [];
                for (const item of displayParts.slice(index)) {
                    if (item.type !== 'toolCall') break;
                    calls.push(item.call);
                }
                const tools = calls.map(call => <ToolCall key={call.callId} call={call} result={results.get(`${scope}:${call.callId}`)}
                    sessionId={sessionId} runId={runId} origin={origin} events={events} active={active} actions={actions} />);
                const failed = calls.filter(call => results.get(`${scope}:${call.callId}`)?.isError).length;
                return calls.length > 1 ? <Disclosure key={index} className="ttia-tools" label={<>
                    <span>{tr('calls', { count: calls.length })}</span>{failed > 0 && <span className="ttia-danger">{tr('toolFailed', { count: failed })}</span>}
                </>}>{tools}</Disclosure> : tools;
            }
            if (part.type === 'toolResult') return null;
            return <p className="ttia-muted" key={index}>{tr('unsupported')}</p>;
        })}
        {finalSeq !== undefined && !active && <div className="ttia-message-actions">
            {text && <CopyButton text={text} copy={actions.copy} />}
            <button type="button" className="ttia-icon-button" aria-label={tr('forkHere')} title={tr('forkHere')}
                onClick={() => { void controller.forkSession(sessionId, finalSeq + 1).catch(() => { /* The controller reports the failure. */ }); }}><Icon name="code-branch" /></button>
        </div>}
    </article>;
});

function MessageEditor({ entry, text, modelReady, controller, actions, onClose }: {
    entry: TauriTavernAgentSessionMessage; text: string; modelReady: boolean; controller: AssistantController; actions: AssistantActions; onClose: () => void;
}) {
    const snapshot = useSyncExternalStore(listener => controller.subscribe(listener), controller.getSnapshot);
    const [draft, setDraft] = useState(text);
    const input = useRef<HTMLTextAreaElement>(null);
    const canSend = isIdle(snapshot) && modelReady && Boolean(draft.trim());
    useEffect(() => {
        input.current?.focus({ preventScroll: true });
        input.current?.setSelectionRange(text.length, text.length);
    }, [text]);
    useLayoutEffect(() => {
        if (!input.current) return;
        input.current.style.height = 'auto';
        input.current.style.height = `${input.current.scrollHeight}px`;
    }, [draft]);
    function submit() {
        // Once sent, a new Run takes this message's place; until then the edit stays open.
        if (canSend) void controller.editMessage(entry.seq, draft).catch(() => { /* The controller reports the failure. */ });
    }
    return <form className="ttia-composer ttia-user-editor" data-message-seq={entry.seq} onSubmit={event => { event.preventDefault(); submit(); }}>
        <textarea ref={input} rows={1} aria-label={tr('editMessage')} value={draft} readOnly={snapshot.startingSessionId !== undefined}
            onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); onClose(); }
                if (isSubmitKey(event) && actions.shouldSendOnEnter()) { event.preventDefault(); submit(); }
            }} />
        <div className="ttia-composer-footer">
            <button type="button" className="ttia-icon-button" aria-label={tr('cancel')} title={tr('cancel')} onClick={onClose}><Icon name="xmark" /></button>
            <button type="submit" className="ttia-send" aria-label={tr('resend')} title={tr('resend')} disabled={!canSend}><Icon name="arrow-up" /></button>
        </div>
    </form>;
}
function UserMessage({ entry, isNew, modelReady, controller, actions, editing, onEditingChange }: {
    entry: TauriTavernAgentSessionMessage; isNew: boolean; modelReady: boolean; controller: AssistantController; actions: AssistantActions;
    editing: boolean; onEditingChange: (editing: boolean) => void;
}) {
    const text = entry.message.parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const edit = useRef<HTMLButtonElement>(null);
    const closed = useRef(false);
    useEffect(() => {
        if (editing || !closed.current) return;
        closed.current = false;
        edit.current?.focus({ preventScroll: true });
    }, [editing]);
    if (editing) return <MessageEditor entry={entry} text={text} modelReady={modelReady} controller={controller} actions={actions}
        onClose={() => { closed.current = true; onEditingChange(false); }} />;
    return <div className="ttia-user" data-message-seq={entry.seq} data-new={isNew}>
        <div className="ttia-user-text">{text}</div>
        <div className="ttia-message-actions">
            <CopyButton text={text} copy={actions.copy} />
            <button type="button" ref={edit} className="ttia-icon-button" aria-label={tr('editMessage')} title={tr('editMessage')} onClick={() => onEditingChange(true)}><Icon name="pen" /></button>
        </div>
    </div>;
}

// Only the current run receives `current`; any other run renders again only when its records or expansion change.
const RunView = memo(function RunView({ run, current, expanded, onToggle, editing, onEdit, initialSeq, sessionId, modelReady, controller, actions }: {
    run: RunRecords; current: CurrentRun | undefined; expanded: boolean; onToggle: (runId: string, expanded: boolean) => void;
    editing: boolean; onEdit: (runId: string | null) => void; initialSeq: number;
    sessionId: string; modelReady: boolean; controller: AssistantController; actions: AssistantActions;
}) {
    const active = Boolean(current?.active);
    const responses = current?.responses ?? [];
    const renderEntry = (entry: TauriTavernAgentSessionMessage, collapseContent = false) => {
        const { message } = entry;
        if (entry.compaction) {
            const summary = message.parts[1] as Extract<Part, { type: 'text' }>;
            const locale = document.documentElement.lang || undefined;
            return <div key={entry.seq} data-message-seq={entry.seq} data-new={entry.seq > initialSeq}>
                <Disclosure label={<>{tr('contextCompacted')} <span className="ttia-muted">{tr('compactionTokens', {
                    before: entry.compaction.tokensBefore.toLocaleString(locale), after: entry.compaction.tokensAfter.toLocaleString(locale),
                })}</span></>}>
                    <Markdown text={summary.text} actions={actions} />
                </Disclosure>
            </div>;
        }
        if (message.role === 'user') return <UserMessage key={entry.seq} entry={entry} isNew={entry.seq > initialSeq} modelReady={modelReady}
            controller={controller} actions={actions} editing={editing} onEditingChange={editing => onEdit(editing ? run.runId : null)} />;
        if (message.role === 'tool') {
            const orphaned = message.parts.filter(part => part.type === 'toolResult' && !run.paired.has(part.result));
            return orphaned.length ? <div key={entry.seq} data-message-seq={entry.seq}>{orphaned.map((part, index) => part.type === 'toolResult'
                ? <Disclosure key={index} label={tr('missingCall')}>{open => <ToolResult result={part.result} sessionId={sessionId} actions={actions} expanded={open} />}</Disclosure> : null)}</div> : null;
        }
        const key = messageKey(entry);
        return <div key={key} data-message-seq={entry.seq} data-new={entry.seq > initialSeq}><AssistantMessage parts={message.parts} hideReasoning={collapseContent} results={run.results}
            finalSeq={entry === run.finalEntry ? entry.seq : undefined} sessionId={sessionId} runId={entry.runId} scope={key} origin={entry.origin} events={current?.events} active={active}
            controller={controller} actions={actions} /></div>;
    };
    const renderResponse = (response: TauriTavernAgentRunLiveResponse, streaming: boolean, collapseContent = false) => <div key={responseKey(run.runId, response.invocationId, response.round)} data-new>
        <AssistantMessage parts={[...(response.reasoning ? [{ type: 'reasoning' as const, text: response.reasoning, provider_metadata: null }] : []),
            ...(response.text ? [{ type: 'text' as const, text: response.text }] : [])]}
        hideReasoning={collapseContent} results={run.results} sessionId={sessionId} runId={run.runId} scope={responseKey(run.runId, response.invocationId, response.round)} origin={response}
        events={current?.events} active streaming={streaming} controller={controller} actions={actions} />
    </div>;
    const workResponses = responses.slice(0, -1);
    const finalResponse = responses.at(-1);
    const workContent = [...run.workEntries.map(entry => renderEntry(entry)), ...workResponses.map(response => renderResponse(response, false))];
    const hasReasoning = run.finalEntry?.message.parts.some(part => part.type === 'reasoning' && part.text) || Boolean(finalResponse?.reasoning);
    const showBar = workContent.length > 0 || hasReasoning || (active && run.userEntries.length > 0);
    return <div className={`ttia-run${editing ? ' is-editing' : ''}`}>
        {run.userEntries.map(entry => renderEntry(entry))}
        {showBar && <RunBar active={active} startedAt={current?.startedAt ?? run.startedAt} endedAt={current?.endedAt ?? run.endedAt} toolCalls={run.toolCalls}
            expanded={expanded} onToggle={() => onToggle(run.runId, expanded)} />}
        {workContent.length > 0 && <div className={`ttia-run-work${expanded ? ' is-open' : ''}`} inert={!expanded} aria-hidden={!expanded}><div>{workContent}</div></div>}
        {run.finalEntry && renderEntry(run.finalEntry, !expanded)}
        {finalResponse && renderResponse(finalResponse, true, !expanded)}
    </div>;
});

export function Transcript({ snapshot, modelReady, controller, actions, visible }: {
    snapshot: AssistantSnapshot; modelReady: boolean; controller: AssistantController; actions: AssistantActions; visible: boolean;
}) {
    const scroller = useRef<HTMLDivElement>(null);
    const following = useRef(true);
    const [away, setAway] = useState(false);
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [pageError, setPageError] = useState<unknown>(null);
    const [initialSeq] = useState(() => snapshot.messages.at(-1)?.seq ?? 0);
    const lastRunId = useRef(snapshot.messages.at(-1)?.runId);
    const anchor = useRef<{ seq: string; offset: number; firstSeq: number } | null>(null);
    const [expandOverride, setExpandOverride] = useState<ReadonlyMap<string, boolean>>(new Map());
    const [editingRunId, setEditingRunId] = useState<string | null>(null);
    const toggle = useCallback((runId: string, expanded: boolean) => setExpandOverride(prev => new Map(prev).set(runId, !expanded)), []);
    const derive = useMemo(() => createRunDerivation(), []);
    const held = useMemo(() => derive(snapshot.messages), [derive, snapshot.messages]);
    const { sessionId } = snapshot;
    const current = currentRun(snapshot);
    const currentId = snapshot.run?.runId;
    // A run that has saved nothing yet shows while it has live responses.
    const runs = currentId && held.at(-1)?.runId !== currentId && snapshot.responses.length ? [...held, deriveRun(currentId, [])] : held;
    useLayoutEffect(() => {
        const root = scroller.current;
        if (!root || !visible) return;
        const content = root.firstElementChild;
        if (!content) return;
        const observer = new ResizeObserver(() => { if (following.current) root.scrollTop = root.scrollHeight; });
        observer.observe(content);
        observer.observe(root);
        if (following.current) root.scrollTop = root.scrollHeight;
        return () => observer.disconnect();
    }, [visible]);
    useLayoutEffect(() => {
        const root = scroller.current;
        if (!root || !visible) return;
        // A sent message opens the last Run; an edited one takes over an earlier seq.
        const runId = snapshot.messages.at(-1)?.runId;
        if (runId !== lastRunId.current && snapshot.messages.some(entry => entry.runId === runId && !entry.compaction && entry.message.role === 'user')) {
            following.current = true; setAway(false); setEditingRunId(null);
        }
        lastRunId.current = runId;
        if (anchor.current && (snapshot.messages[0]?.seq ?? Infinity) < anchor.current.firstSeq) {
            const item = root.querySelector<HTMLElement>(`[data-message-seq="${anchor.current.seq}"]`);
            if (item) root.scrollTop += item.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.current.offset;
            anchor.current = null;
        } else if (!anchor.current && following.current) root.scrollTop = root.scrollHeight;
    }, [snapshot.messages, snapshot.responses, visible]);
    async function loadOlder() {
        const root = scroller.current;
        // Collapsed content keeps its boxes until the collapse finishes; exclude it from paging anchors.
        const first = root && [...root.querySelectorAll<HTMLElement>('[data-message-seq]')]
            .find(item => !item.closest('[aria-hidden="true"]')
                && item.getBoundingClientRect().bottom > root.getBoundingClientRect().top && item.getBoundingClientRect().height > 0);
        const seq = first?.dataset.messageSeq;
        if (root && first && seq) anchor.current = { seq, offset: first.getBoundingClientRect().top - root.getBoundingClientRect().top, firstSeq: snapshot.messages[0]?.seq ?? 0 };
        following.current = false; setLoadingOlder(true); setPageError(null);
        try { await controller.loadOlder(); } catch (error) { anchor.current = null; setPageError(error); }
        finally { setLoadingOlder(false); }
    }
    return <div className="ttia-history-wrap">
        <div className="ttia-history" ref={scroller} role="region" aria-label={tr('conversation')}
            onClickCapture={event => {
                if (event.target instanceof Element && event.target.closest('[data-assistant-disclosure]')) {
                    following.current = false; setAway(true);
                }
            }} onScroll={() => {
                const root = scroller.current;
                if (!root) return;
                following.current = root.scrollHeight - root.clientHeight - root.scrollTop < 40;
                setAway(!following.current);
            }}>
            <div className="ttia-messages">
                {snapshot.nextBeforeSeq !== null && <button type="button" className="ttia-older" disabled={loadingOlder || snapshot.busy}
                    onClick={() => { void loadOlder(); }}>{loadingOlder ? tr('loading') : tr('older')}</button>}
                {pageError != null && <ErrorNotice error={pageError} retry={() => { void loadOlder(); }} />}
                {sessionId !== null && runs.map((run, index) => {
                    const isCurrent = run.runId === currentId;
                    return <RunView key={run.runId} run={run} current={isCurrent ? current : undefined} initialSeq={initialSeq}
                        sessionId={sessionId} modelReady={modelReady} controller={controller} actions={actions} onToggle={toggle}
                        editing={run.runId === editingRunId} onEdit={setEditingRunId}
                        expanded={expandOverride.get(run.runId) ?? ((isCurrent && Boolean(current?.active)) || index === runs.length - 1)} />;
                })}
            </div>
        </div>
        {away && <button type="button" className="ttia-latest" onClick={() => {
            following.current = true; setAway(false); scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
        }}><Icon name="arrow-down" />{tr('latest')}</button>}
    </div>;
}
