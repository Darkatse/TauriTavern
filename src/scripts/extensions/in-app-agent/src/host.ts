import { listSavedModelTargets, modelTargetSource } from '../../../tauritavern/agent/model-target-llm-connection.js';
import { getOmittedParams } from '../../../tauri/generation-params/omission.js';
import { isMobileHost } from '../../../util/host-identity.js';
import type { createInAppAgentController } from './controller';
import { tr } from './i18n';

const CONTENT_WIDTH = { namespace: 'in-app-agent', key: 'contentWidthPercent' };
const SELECTION_KEY = 'tauritavern:in_app_agent_current_session';

// Session data is local to this device, so its navigation preference is too.
export const assistantSelection = {
    load(): string | null | undefined {
        const raw = localStorage.getItem(SELECTION_KEY);
        if (raw === null) return undefined;
        const value: unknown = JSON.parse(raw);
        if (value !== null && (typeof value !== 'string' || !value.trim())) {
            throw new Error('in-app-agent: stored selection must be a Session ID or null');
        }
        return value;
    },
    save(id: string | null): void { localStorage.setItem(SELECTION_KEY, JSON.stringify(id)); },
};

export type AssistantController = ReturnType<typeof createInAppAgentController>;
export type ModelTarget = ReturnType<typeof listSavedModelTargets>[number];
export type SettingsOptions = {
    presets: string[];
    tools: TauriTavernAgentToolCatalogItem[];
    diagnostics: Awaited<ReturnType<TauriTavernAgentToolsApi['list']>>['diagnostics'];
    skills: TauriTavernSkillIndexEntry[];
};
type CompletionPreset = {
    reasoning_effort?: string;
    openai_max_context?: unknown;
    openai_max_tokens?: unknown;
    extensions?: Record<string, unknown>;
};
/** A preset's context window and the share of it kept for the reply, in tokens. */
export type PresetContext = { context: number; reply: number };
const MODEL_TARGET_EVENTS = ['MODEL_TARGET_CREATED', 'MODEL_TARGET_UPDATED', 'MODEL_TARGET_DELETED'] as const;
export type AssistantContext = {
    scrollChatSurfaceTo: (options: ScrollToOptions) => void;
    eventSource: {
        once: (event: string, listener: () => void) => void;
        on: (event: string, listener: () => void) => void;
        removeListener: (event: string, listener: () => void) => void;
    };
    eventTypes: Record<'APP_READY' | typeof MODEL_TARGET_EVENTS[number], string>;
    shouldSendOnEnter: () => boolean;
    isMobile: () => boolean;
    getPresetManager: (api: string) => {
        getAllPresets: () => string[];
        findPreset: (name: string) => unknown;
        getSelectedPresetName: () => string;
        getCompletionPresetByName: (name: string) => CompletionPreset | undefined;
        savePreset: (name: string, settings: CompletionPreset, options: { skipUpdate: boolean }) => Promise<void>;
    };
    Popup: {
        show: { confirm: (title: string, message: string) => Promise<unknown> };
        util: { getTopmostModalLayer: () => HTMLElement };
    };
    POPUP_RESULT: { AFFIRMATIVE: unknown };
};
export function requireContext(): AssistantContext {
    const context = (window as Window & { SillyTavern?: { getContext: () => AssistantContext } }).SillyTavern?.getContext();
    if (!context?.eventSource?.on || !context.eventSource.removeListener || !context.eventTypes.APP_READY
        || MODEL_TARGET_EVENTS.some(name => !context.eventTypes[name]) || !context.shouldSendOnEnter || !context.getPresetManager) {
        throw new Error('in-app-agent: SillyTavern context is unavailable');
    }
    return context;
}

function createModelTargets(context: AssistantContext) {
    const listeners = new Set<() => void>();
    let targets = listSavedModelTargets(context);
    const update = () => {
        targets = listSavedModelTargets(context);
        listeners.forEach(listener => listener());
    };
    return {
        getSnapshot: () => targets,
        subscribe: (listener: () => void) => {
            if (listeners.size === 0) {
                targets = listSavedModelTargets(context);
                MODEL_TARGET_EVENTS.forEach(name => context.eventSource.on(context.eventTypes[name], update));
            }
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) MODEL_TARGET_EVENTS.forEach(name => context.eventSource.removeListener(context.eventTypes[name], update));
            };
        },
    };
}

export async function createAssistantActions(api: TauriTavernHostApi, context: AssistantContext) {
    if (!api.agent || !api.skill || !api.extension) throw new Error('in-app-agent: Agent, Skill and Extension APIs are required');
    const agent = api.agent;
    const skill = api.skill;
    const store = api.extension.store;
    // These modules belong to the page, not to a second bundled host runtime.
    const libraryUrl = '/lib.js';
    const bridgeUrl = '/tauri-bridge.js';
    const [lib, bridge, widthSetting] = await Promise.all([
        import(libraryUrl /* webpackIgnore: true */) as Promise<{
            showdown: { Converter: new (options: Record<string, boolean>) => { makeHtml: (text: string) => string } };
            DOMPurify: (root: Window) => { setConfig: (options: Record<string, unknown>) => void; sanitize: (html: string) => string };
        }>,
        import(bridgeUrl /* webpackIgnore: true */) as Promise<{
            writeClipboardText: (text: string) => Promise<void>;
            openExternalUrl: (url: string) => Promise<void>;
        }>,
        store.tryGetJson(CONTENT_WIDTH),
    ]);
    const contentWidthPercent: unknown = widthSetting.found ? widthSetting.value : 100;
    if (typeof contentWidthPercent !== 'number' || !Number.isInteger(contentWidthPercent) || contentWidthPercent < 40 || contentWidthPercent > 100) {
        throw new Error('in-app-agent: stored contentWidthPercent must be an integer from 40 to 100');
    }
    const converter = new lib.showdown.Converter({ tables: true, strikethrough: true, simpleLineBreaks: false });
    // Its own DOMPurify instance, so hooks the page adds do not apply.
    const purify = lib.DOMPurify(window);
    purify.setConfig({ USE_PROFILES: { html: true }, FORBID_TAGS: ['img', 'video', 'audio', 'iframe', 'style', 'form', 'input', 'button'] });
    // SillyTavern's preset panel declares which sources accept a reasoning effort.
    const effortSources = document.getElementById('openai_reasoning_effort_block')?.dataset.source?.split(',');
    if (!effortSources) throw new Error('in-app-agent: reasoning effort sources are unavailable');
    return {
        skill,
        models: createModelTargets(context),
        supportsReasoningEffort: (target: ModelTarget) => effortSources.includes(modelTargetSource(target)),
        presetReasoningEffort(name: string): string | null {
            const manager = context.getPresetManager('openai');
            // Checked first because SillyTavern logs an error for unknown names.
            if (!manager.getAllPresets().includes(name)) return null;
            const preset = manager.getCompletionPresetByName(name);
            return !preset?.reasoning_effort || getOmittedParams(preset).includes('reasoning_effort') ? 'auto' : preset.reasoning_effort;
        },
        presetContext(name: string): PresetContext | null {
            const manager = context.getPresetManager('openai');
            if (!manager.getAllPresets().includes(name)) return null;
            const preset = manager.getCompletionPresetByName(name);
            const size = preset?.openai_max_context, reply = preset?.openai_max_tokens;
            if (!Number.isSafeInteger(size) || !Number.isSafeInteger(reply)) {
                throw new Error(`in-app-agent: preset "${name}" has no valid context or reply length`);
            }
            return { context: size as number, reply: reply as number };
        },
        // The selected preset is also live in the connection panel, so its slider takes the value the way user input does.
        async setPresetContext(name: string, tokens: number): Promise<void> {
            const manager = context.getPresetManager('openai');
            const preset = manager.getCompletionPresetByName(name);
            if (!preset) throw new Error(`in-app-agent: preset "${name}" is unavailable`);
            await manager.savePreset(name, { ...preset, openai_max_context: tokens }, { skipUpdate: true });
            preset.openai_max_context = tokens;
            if (manager.getSelectedPresetName() !== name) return;
            const slider = document.getElementById('openai_max_context');
            if (!(slider instanceof HTMLInputElement)) throw new Error('in-app-agent: the context length slider is unavailable');
            slider.value = String(tokens);
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        },
        contentWidthPercent,
        saveContentWidth: (value: number) => store.setJson({ ...CONTENT_WIDTH, value }),
        isMobile: context.isMobile,
        isMobileHost,
        shouldSendOnEnter: context.shouldSendOnEnter,
        copy: bridge.writeClipboardText,
        openLink: bridge.openExternalUrl,
        async confirmDeleteSession(title: string): Promise<boolean> {
            if (!context.Popup?.show.confirm || !context.POPUP_RESULT) throw new Error('in-app-agent: confirmation dialog is unavailable');
            const message = document.createElement('p');
            message.textContent = tr('deleteConversationNote', { title });
            return await context.Popup.show.confirm(tr('deleteConversation'), message.outerHTML) === context.POPUP_RESULT.AFFIRMATIVE;
        },
        markdown: (text: string) => purify.sanitize(converter.makeHtml(text)),
        async loadOptions(profileId: string): Promise<SettingsOptions> {
            const manager = context.getPresetManager('openai');
            if (!manager) throw new Error('in-app-agent: preset manager is unavailable');
            const [catalog, builtinSkills, profileSkills] = await Promise.all([
                agent.tools.list({ context: 'session' }),
                skill.list({ scope: { kind: 'builtin' } }), skill.list({ scope: { kind: 'profile', profileId } }),
            ]);
            return {
                presets: manager.getAllPresets().filter(name => name && manager.findPreset(name) !== 'gui').sort((a, b) => a.localeCompare(b)),
                tools: catalog.tools, diagnostics: catalog.diagnostics,
                skills: [...new Map([...builtinSkills, ...profileSkills].map(item => [item.name, item])).values()],
            };
        },
        readResult: (sessionId: string, path: string) => agent.readWorkspaceFile({ sessionId, path }),
        async readImage(sessionId: string, image: { path: string; mimeType: string }) {
            const bytes = await agent.readWorkspaceBytes({ sessionId, path: image.path });
            return new Blob([bytes], { type: image.mimeType });
        },
        openConnections() {
            const toggle = document.querySelector<HTMLElement>('#sys-settings-button .drawer-toggle');
            if (!toggle) throw new Error('in-app-agent: connection settings entry is unavailable');
            const drawer = document.getElementById('rm_api_block');
            if (!drawer?.classList.contains('openDrawer')) toggle.click();
        },
    };
}
export type AssistantActions = Awaited<ReturnType<typeof createAssistantActions>>;
