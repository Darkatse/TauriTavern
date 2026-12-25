import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { AssistantSnapshot } from './controller';
import type { AssistantActions, AssistantController } from './host';
import { ErrorNotice, Icon, NewConversationIcon, Title } from './components';
import { tr, type MessageKey } from './i18n';

export function sessionTitle(session: TauriTavernAgentSession): string {
    return session.title ?? tr('untitledConversation');
}

// Sessions come most recently used first, so the first of a family places it.
type Family = TauriTavernAgentSession[];
function groupFamilies(sessions: TauriTavernAgentSession[]): Family[] {
    const families = new Map<string, Family>();
    for (const session of sessions) {
        const id = session.forkedFrom ?? session.id;
        families.set(id, [...families.get(id) ?? [], session]);
    }
    return [...families.values()];
}
const lastUsed = (session: TauriTavernAgentSession) => Date.parse(session.lastUsedAt ?? session.createdAt);
const byCreation = (a: TauriTavernAgentSession, b: TauriTavernAgentSession) => Date.parse(a.createdAt) - Date.parse(b.createdAt);

type SessionGroup = { label: MessageKey | null; families: Family[] };
function groupByDate(families: Family[], now: number): SessionGroup[] {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const todayStart = midnight.getTime();
    const yesterdayStart = todayStart - 86_400_000;
    const weekStart = todayStart - 6 * 86_400_000;
    const buckets: [MessageKey, number, Family[]][] = [
        ['groupToday', todayStart, []], ['groupYesterday', yesterdayStart, []], ['groupWeek', weekStart, []], ['groupOlder', -Infinity, []]];
    for (const family of families) {
        const time = lastUsed(family[0]!);
        const bucket = buckets.find(([, start]) => time >= start);
        bucket?.[2].push(family);
    }
    return buckets.filter(([, , list]) => list.length > 0).map(([label, , list]) => ({ label, families: list }));
}

export function History({ snapshot, controller, actions, onOpen, onFork, onNew }: {
    snapshot: AssistantSnapshot; controller: AssistantController; actions: AssistantActions;
    onOpen: (id: string) => void; onFork: (id: string) => void; onNew: () => void;
}) {
    const [query, setQuery] = useState('');
    const [menu, setMenu] = useState<string | null>(null);
    const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
    const [working, setWorking] = useState<string | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [now, setNow] = useState(Date.now);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => { input.current?.focus(); input.current?.select(); }, [editing?.id]);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 60_000);
        return () => window.clearInterval(timer);
    }, []);
    const search = query.trim().toLocaleLowerCase();
    const sessions = snapshot.sessions.filter(session => sessionTitle(session).toLocaleLowerCase().includes(search));
    const families = groupFamilies(sessions);
    const locale = document.documentElement.lang || undefined;
    const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale]);
    const relative = useMemo(() => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }), [locale]);
    const issue = error ?? snapshot.error;
    function displayTime(at: Date): string {
        const minutes = Math.max(0, Math.floor((now - at.getTime()) / 60_000));
        if (minutes < 1) return relative.format(0, 'second');
        if (minutes < 60) return relative.format(-minutes, 'minute');
        if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), 'hour');
        if (minutes < 10080) return relative.format(-Math.floor(minutes / 1440), 'day');
        return date.format(at);
    }
    function closeMenu(event: KeyboardEvent) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.currentTarget.closest('.ttia-session-menu')?.querySelector<HTMLButtonElement>(':scope > button')?.focus();
            setMenu(null);
        }
    }

    async function rename() {
        if (!editing || !editing.title.trim()) return;
        setWorking(editing.id); setError(null);
        try { await controller.renameSession(editing.id, editing.title.trim()); setEditing(null); }
        catch (failure) { setError(failure); }
        finally { setWorking(null); }
    }
    async function remove(session: TauriTavernAgentSession) {
        setMenu(null); setWorking(session.id); setError(null);
        try {
            if (await actions.confirmDeleteSession(sessionTitle(session))) await controller.deleteSession(session.id);
        } catch (failure) { setError(failure); }
        finally { setWorking(null); }
    }
    return <section className="ttia-session-history" aria-label={tr('history')}>
        <div className="ttia-history-toolbar">
            <label className="ttia-history-search"><Icon name="magnifying-glass" />
                <input type="search" aria-label={tr('searchConversations')} placeholder={tr('searchConversations')} value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <button type="button" className="ttia-history-new" onClick={onNew}><NewConversationIcon />{tr('newConversation')}</button>
        </div>
        {issue != null && <ErrorNotice error={issue} retry={() => { setError(null); void controller.refreshSessions().catch(setError); }} />}
        {sessions.length === 0 ? <div className="ttia-history-empty"><Icon name="comments" />
            <p>{tr(search ? 'noMatchingConversations' : 'noConversations')}</p>
            {!search && <span>{tr('historyEmptyNote')}</span>}
        </div> : <div className="ttia-session-groups">
            {(search ? [{ label: null, families }] : groupByDate(families, now)).map(group => <section key={group.label ?? 'results'} className="ttia-session-group">
                {group.label && <h3>{tr(group.label)}</h3>}
                <ul className="ttia-session-list">
                    {group.families.flatMap(family => [...family].sort(byCreation).map((session, index) => {
                        const running = snapshot.activeRun?.sessionId === session.id || snapshot.startingSessionId === session.id;
                        const current = snapshot.sessionId === session.id;
                        const timestamp = session.lastUsedAt ?? session.createdAt;
                        const at = new Date(timestamp);
                        return <li key={session.id} className="ttia-session-row" data-current={current} data-fork={index > 0}>
                            {editing?.id === session.id ? <form className="ttia-session-rename" onSubmit={event => { event.preventDefault(); void rename(); }}>
                                <input ref={input} aria-label={tr('conversationTitle')} value={editing.title} disabled={working !== null}
                                    onChange={event => setEditing({ id: session.id, title: event.target.value })} onKeyDown={event => {
                                        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); setEditing(null); }
                                    }} />
                                <button type="submit" className="ttia-icon-button" aria-label={tr('saveTitle')} disabled={!editing.title.trim() || working !== null || snapshot.busy}><Icon name="check" /></button>
                                <button type="button" className="ttia-icon-button" aria-label={tr('cancel')} disabled={working !== null} onClick={() => setEditing(null)}><Icon name="xmark" /></button>
                            </form> : <>
                                <button type="button" className="ttia-session-open" aria-current={current ? 'page' : undefined} onClick={() => onOpen(session.id)}>
                                    <Title className="ttia-session-title" text={sessionTitle(session)} />
                                    {current && <span className="ttia-session-tag">{tr('currentConversation')}</span>}
                                    {running && <span className="ttia-session-tag is-running"><span className="ttia-pulse" />{tr('runningConversation')}</span>}
                                    <time className="ttia-session-time" dateTime={timestamp} title={date.format(at)}>{displayTime(at)}</time>
                                </button>
                                <div className="ttia-session-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null); }}>
                                    <button type="button" className="ttia-icon-button" aria-label={tr('conversationActions', { title: sessionTitle(session) })}
                                        aria-expanded={menu === session.id} disabled={working !== null || snapshot.busy}
                                        onKeyDown={closeMenu} onClick={() => setMenu(menu === session.id ? null : session.id)}><Icon name="ellipsis" /></button>
                                    {menu === session.id && <div className="ttia-session-menu-items">
                                        <button type="button" onKeyDown={closeMenu} onClick={() => { setMenu(null); setEditing({ id: session.id, title: sessionTitle(session) }); }}><Icon name="pen" />{tr('renameConversation')}</button>
                                        <button type="button" onKeyDown={closeMenu} onClick={() => { setMenu(null); onFork(session.id); }}><Icon name="code-branch" />{tr('forkConversation')}</button>
                                        <button type="button" className="ttia-danger" disabled={running} title={running ? tr('stopBeforeDelete') : undefined}
                                            onKeyDown={closeMenu} onClick={() => { void remove(session); }}><Icon name="trash-can" />{tr('deleteConversation')}</button>
                                    </div>}
                                </div>
                            </>}
                        </li>;
                    }))}
                </ul>
            </section>)}
        </div>}
    </section>;
}
