import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { isIdle } from './controller';
import type { AssistantActions, AssistantController } from './host';
import { CopyButton, Icon, TextInput, isSubmitKey } from './components';
import { tr } from './i18n';
import { measure, reshape, type MessageBox } from './motion';

/** Valid within one commit, by seq: an edited message gives its seq to the new one. */
export type MessageBoxes = Map<number, MessageBox>;

function MessageEditor({ entry, text, modelReady, controller, actions, previousBoxes, onClose }: {
    entry: TauriTavernAgentSessionMessage; text: string; modelReady: boolean; controller: AssistantController; actions: AssistantActions;
    previousBoxes: RefObject<MessageBoxes>; onClose: () => void;
}) {
    const snapshot = useSyncExternalStore(listener => controller.subscribe(listener), controller.getSnapshot);
    const [draft, setDraft] = useState(text);
    const form = useRef<HTMLFormElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const { seq } = entry;
    const canSend = isIdle(snapshot) && modelReady && Boolean(draft.trim());
    useEffect(() => {
        input.current?.focus({ preventScroll: true });
        input.current?.setSelectionRange(text.length, text.length);
    }, [text]);
    useLayoutEffect(() => {
        const box = form.current!;
        const boxes = previousBoxes.current;
        const from = boxes.get(seq);
        if (from) reshape(box, from);
        return () => { boxes.set(seq, measure(box)); };
    }, [previousBoxes, seq]);
    function submit() {
        // Once sent, a new Run takes this message's place; until then the edit stays open.
        if (canSend) void controller.editMessage(seq, draft).catch(() => { /* The controller reports the failure. */ });
    }
    return <form ref={form} className="ttia-composer ttia-user-editor" data-message-seq={seq} onSubmit={event => { event.preventDefault(); submit(); }}>
        <TextInput ref={input} aria-label={tr('editMessage')} value={draft} readOnly={snapshot.startingSessionId !== undefined}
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
export function UserMessage({ entry, isNew, modelReady, controller, actions, previousBoxes, editing, onEditingChange }: {
    entry: TauriTavernAgentSessionMessage; isNew: boolean; modelReady: boolean; controller: AssistantController; actions: AssistantActions;
    previousBoxes: RefObject<MessageBoxes>; editing: boolean; onEditingChange: (editing: boolean) => void;
}) {
    const text = entry.message.parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const bubble = useRef<HTMLDivElement>(null);
    const edit = useRef<HTMLButtonElement>(null);
    const closed = useRef(false);
    useLayoutEffect(() => {
        const from = previousBoxes.current.get(entry.seq);
        if (from && bubble.current) reshape(bubble.current, from);
    }, [previousBoxes, entry.seq, editing]);
    useEffect(() => {
        if (editing || !closed.current) return;
        closed.current = false;
        edit.current?.focus({ preventScroll: true });
    }, [editing]);
    if (editing) return <MessageEditor entry={entry} text={text} modelReady={modelReady} controller={controller} actions={actions} previousBoxes={previousBoxes}
        onClose={() => { closed.current = true; onEditingChange(false); }} />;
    return <div className="ttia-user" data-message-seq={entry.seq} data-new={isNew}>
        <div ref={bubble} className="ttia-user-text">{text}</div>
        <div className="ttia-message-actions">
            <CopyButton text={text} copy={actions.copy} />
            <button type="button" ref={edit} className="ttia-icon-button" aria-label={tr('editMessage')} title={tr('editMessage')}
                onClick={() => { previousBoxes.current.set(entry.seq, measure(bubble.current!)); onEditingChange(true); }}><Icon name="pen" /></button>
        </div>
    </div>;
}
