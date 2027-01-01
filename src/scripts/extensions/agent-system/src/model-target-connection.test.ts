import { expect, rs, test } from '@rstest/core';

import {
    type AgentModelTarget,
    type AgentModelTargetChange,
    subscribeModelTargetChanges,
} from './model-target-connection';

const EVENT_TYPES = Object.freeze({
    MODEL_TARGET_CREATED: 'test_model_target_created',
    MODEL_TARGET_UPDATED: 'test_model_target_updated',
    MODEL_TARGET_DELETED: 'test_model_target_deleted',
});

type EventListener = (...targets: AgentModelTarget[]) => unknown;

class TestEventSource {
    readonly listeners = new Map<string, Set<EventListener>>();

    on(eventName: string, listener: EventListener): void {
        const listeners = this.listeners.get(eventName) ?? new Set<EventListener>();
        listeners.add(listener);
        this.listeners.set(eventName, listeners);
    }

    removeListener(eventName: string, listener: EventListener): void {
        this.listeners.get(eventName)?.delete(listener);
    }

    async emit(eventName: string, ...targets: AgentModelTarget[]): Promise<void> {
        for (const listener of this.listeners.get(eventName) ?? []) {
            await listener(...targets);
        }
    }
}

function sampleTarget(overrides: Partial<AgentModelTarget> = {}): AgentModelTarget {
    return {
        schemaVersion: 1,
        kind: 'tauritavern.modelTarget',
        id: 'Writer Target',
        mode: 'cc',
        name: 'Writer model',
        api: 'custom_claude_messages',
        model: 'claude-3-7-sonnet',
        'api-url': 'https://example.test/v1',
        secretRef: {
            key: 'api_key_custom',
            id: 'secret-custom',
            labelSnapshot: 'Custom key',
        },
        ...overrides,
    };
}

test('the panel follows Model Target changes on the context-owned event source until it unsubscribes', async () => {
    const target = sampleTarget();
    const eventSource = new TestEventSource();
    rs.stubGlobal('SillyTavern', { getContext: () => ({ eventSource, eventTypes: EVENT_TYPES }) });
    const changes: AgentModelTargetChange[] = [];
    const unsubscribe = subscribeModelTargetChanges(change => changes.push(change));

    await eventSource.emit(EVENT_TYPES.MODEL_TARGET_UPDATED, target, sampleTarget({ name: 'Renamed' }));
    await eventSource.emit(EVENT_TYPES.MODEL_TARGET_DELETED, target);
    unsubscribe();
    await eventSource.emit(EVENT_TYPES.MODEL_TARGET_CREATED, target);
    expect(changes.map(change => change.type)).toEqual(['updated', 'deleted']);
});
