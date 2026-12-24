import { requireSillyTavernContext } from './host-api';
import {
    findModelTargetForBinding,
    listSavedModelTargets as listSavedModelTargetsFromContext,
    modelBindingFromTarget,
    modelTargetKey,
    modelTargetLabel,
} from '../../../tauritavern/agent/model-target-llm-connection.js';

export type AgentModelTarget = ReturnType<typeof listSavedModelTargetsFromContext>[number];

export type AgentModelTargetChange =
    | { type: 'created'; target: AgentModelTarget }
    | { type: 'updated'; oldTarget: AgentModelTarget; target: AgentModelTarget }
    | { type: 'deleted'; target: AgentModelTarget };

type ModelTargetEventName = 'MODEL_TARGET_CREATED' | 'MODEL_TARGET_UPDATED' | 'MODEL_TARGET_DELETED';
type ModelTargetEventListener = (...targets: AgentModelTarget[]) => unknown;
type ModelTargetEventSource = {
    on: (eventName: string, listener: ModelTargetEventListener) => void;
    removeListener: (eventName: string, listener: ModelTargetEventListener) => void;
};
type ModelTargetEventTypes = Record<ModelTargetEventName, string>;
type ModelTargetContext = {
    eventSource?: ModelTargetEventSource;
    eventTypes?: Partial<ModelTargetEventTypes>;
};
export { findModelTargetForBinding, modelBindingFromTarget, modelTargetKey, modelTargetLabel };

function requireModelTargetEvents(): { eventSource: ModelTargetEventSource; eventTypes: ModelTargetEventTypes } {
    const { eventSource, eventTypes } = requireSillyTavernContext() as ModelTargetContext;
    const created = eventTypes?.MODEL_TARGET_CREATED;
    const updated = eventTypes?.MODEL_TARGET_UPDATED;
    const deleted = eventTypes?.MODEL_TARGET_DELETED;

    if (
        typeof eventSource?.on !== 'function'
        || typeof eventSource?.removeListener !== 'function'
        || typeof created !== 'string' || created.length === 0
        || typeof updated !== 'string' || updated.length === 0
        || typeof deleted !== 'string' || deleted.length === 0
    ) {
        throw new Error('agent.model_target_events_unavailable: SillyTavern Model Target event contract is unavailable');
    }

    return {
        eventSource,
        eventTypes: {
            MODEL_TARGET_CREATED: created,
            MODEL_TARGET_UPDATED: updated,
            MODEL_TARGET_DELETED: deleted,
        },
    };
}

export function listSavedModelTargets(): AgentModelTarget[] {
    return listSavedModelTargetsFromContext(requireSillyTavernContext());
}

export function subscribeModelTargetChanges(
    listener: (change: AgentModelTargetChange) => void,
): () => void {
    const { eventSource, eventTypes } = requireModelTargetEvents();
    const handleCreated = (target: AgentModelTarget) => listener({ type: 'created', target });
    const handleUpdated = (oldTarget: AgentModelTarget, target: AgentModelTarget) => (
        listener({ type: 'updated', oldTarget, target })
    );
    const handleDeleted = (target: AgentModelTarget) => listener({ type: 'deleted', target });

    eventSource.on(eventTypes.MODEL_TARGET_CREATED, handleCreated);
    eventSource.on(eventTypes.MODEL_TARGET_UPDATED, handleUpdated);
    eventSource.on(eventTypes.MODEL_TARGET_DELETED, handleDeleted);

    return () => {
        eventSource.removeListener(eventTypes.MODEL_TARGET_CREATED, handleCreated);
        eventSource.removeListener(eventTypes.MODEL_TARGET_UPDATED, handleUpdated);
        eventSource.removeListener(eventTypes.MODEL_TARGET_DELETED, handleDeleted);
    };
}
