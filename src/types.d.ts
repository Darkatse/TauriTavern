declare module 'droll';
declare module '@iconfu/svg-inject';

declare var __TAURITAVERN_HOST__: Readonly<import('./scripts/util/host-identity.js').HostIdentity> | undefined;

// Global variables
interface Window {
    // Tauri globals
    __TAURI__?: any;
    __TAURI_RUNNING__?: boolean;
    __TAURITAVERN_HOST__?: Readonly<import('./scripts/util/host-identity.js').HostIdentity>;

    __TAURITAVERN_MAIN_READY__?: Promise<void>;
    __TAURITAVERN_DEV_SW_READY__?: Promise<void>;

    // TauriTavern host contract (public globals)
    __TAURITAVERN__?: TauriTavernHostAbi;

    // SillyTavern ecosystem library shim ABI
    _?: any;

    // Toastr notification shim (SillyTavern global)
    toastr?: {
        error?: (message: string, title?: string) => void;
        warning?: (message: string, title?: string) => void;
        success?: (message: string, title?: string) => void;
        info?: (message: string, title?: string) => void;
    };

    __TAURITAVERN_THUMBNAIL__?: (type: string, file: string, useTimestamp?: boolean) => string;
    __TAURITAVERN_BACKGROUND_PATH__?: (file: string) => string;

    __TAURITAVERN_IMPORT_ARCHIVE_PICKER__?: {
        onNativeResult: (payload: any) => void;
    };
    __TAURITAVERN_EXPORT_ARCHIVE_PICKER__?: {
        onNativeResult: (payload: any) => void;
    };

    __TAURITAVERN_HANDLE_BACK__?: () => boolean;
    __TAURITAVERN_NATIVE_SHARE__?: {
        push: (payload: any) => boolean;
        subscribe: (handler: (payload: any) => void) => () => void;
    };
    __TAURITAVERN_MOBILE_RUNTIME_COMPAT__?: boolean;
    __TAURITAVERN_MOBILE_WINDOW_OPEN_COMPAT__?: boolean;

    __TAURITAVERN_EMBEDDED_RUNTIME__?: {
        profile: string;
        register: (slot: any) => { id: string; unregister: () => void };
        unregister: (id: string) => void;
        reconcile: () => void;
        getPerfSnapshot: () => any;
    };
}

type TauriTavernHostInvokeApi = {
    safeInvoke: (command: any, args?: any) => Promise<any>;
    invalidate: (command: any, args?: any) => void;
    invalidateAll: (command: any) => void;
    flush: (command: any) => Promise<void>;
    flushAll: () => Promise<void>;
    broker: any;
};

type TauriTavernHostAssetsApi = {
    thumbnailUrl: (type: string, file: string, useTimestamp?: boolean) => string;
    backgroundPath: (file: string) => string;
};

type TauriTavernChatApi = {
    open: (ref: TauriTavernChatRef) => TauriTavernChatHandle;
    current: {
        ref: () => TauriTavernChatRef;
        handle: () => TauriTavernChatHandle;
        windowInfo: () => Promise<TauriTavernChatWindowInfo>;
    };
};

type TauriTavernAgentRunStatus =
    | 'created'
    | 'initializing_workspace'
    | 'assembling_context'
    | 'calling_model'
    | 'compacting_context'
    | 'dispatching_tool'
    | 'applying_workspace_patch'
    | 'awaiting_host_commit'
    | 'finishing'
    | 'completed'
    | 'partial_success'
    | 'cancelling'
    | 'cancelled'
    | 'failed';

type TauriTavernAgentRunPresentation = 'foreground' | 'background';

/** SillyTavern chat-completion `reasoning_effort` values; `auto` sends no effort. */
type TauriTavernReasoningEffort = 'auto' | 'min' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

type TauriTavernAgentRunEvent = {
    seq: number;
    id: string;
    runId: string;
    timestamp: string;
    level: 'debug' | 'info' | 'warn' | 'error';
    type: string;
    // Payload shape varies by event type; consumers narrow by field.
    payload?: unknown;
};

type TauriTavernAgentInvocationKind = 'root' | 'subagent' | 'handoff' | 'revision';

type TauriTavernAgentInvocationStatus =
    | 'created'
    | 'running'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'transferred';

type TauriTavernAgentInvocationExitPolicy = 'run_finish_allowed' | 'reply_allowed' | 'task_return_required';

type TauriTavernAgentDelegationContinuation = 'return_to_parent' | 'transfer_control';

type TauriTavernAgentTaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

type TauriTavernAgentRunTimelineInvocation = {
    invocationId: string;
    parentInvocationId?: string;
    profileId: string;
    kind: TauriTavernAgentInvocationKind;
    status: TauriTavernAgentInvocationStatus;
    exitPolicy: TauriTavernAgentInvocationExitPolicy;
    createdAt: string;
    updatedAt: string;
};

type TauriTavernAgentRunTimelineDelegationEdge = {
    taskId: string;
    sourceInvocationId: string;
    targetInvocationId: string;
    targetProfileId: string;
    workspaceKey: string;
    continuation: TauriTavernAgentDelegationContinuation;
    status: TauriTavernAgentTaskStatus;
    resultRef?: string;
    error?: string;
    createdAt: string;
    updatedAt: string;
};

type TauriTavernAgentTaskDetail = {
    runId: string;
    taskId: string;
    parentInvocationId: string;
    childInvocationId: string;
    targetProfileId: string;
    workspaceKey: string;
    continuation: 'return_to_parent' | 'transfer_control';
    status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
    task: {
        objective: string;
        title?: string;
        [key: string]: unknown;
    };
    resultRef: string | null;
    result: {
        summary: string;
        summaryRef: string | null;
        output: Record<string, unknown>;
    } | null;
    error: string | null;
};

type TauriTavernAgentRunTimelineProjection = {
    foregroundInvocationIds: string[];
    invocations: TauriTavernAgentRunTimelineInvocation[];
    delegationEdges: TauriTavernAgentRunTimelineDelegationEdge[];
};

type TauriTavernAgentRunHandle = {
    runId: string;
    workspaceId: string;
    stableChatId: string;
    generationType: string;
    status: TauriTavernAgentRunStatus;
    afterSeq?: number;
};

type TauriTavernAgentModelMessage = {
    role: 'system' | 'developer' | 'user' | 'assistant' | 'tool';
    parts: TauriTavernAgentModelContentPart[];
    providerMetadata: unknown;
};

type TauriTavernAgentModelContentPart =
    | { type: 'text'; text: string }
    | { type: 'reasoning'; text?: string; provider_metadata: unknown }
    | { type: 'media'; mime_type: string; value: unknown }
    | { type: 'resourceRef'; uri: string }
    | { type: 'native'; provider: string; value: unknown }
    | { type: 'toolCall'; call: {
        callId: string;
        toolId: string;
        arguments: Record<string, unknown> | string;
        providerMetadata: Record<string, unknown>;
    } }
    | { type: 'toolResult'; result: {
        callId: string;
        toolId: string;
        content: string;
        structured: unknown;
        isError: boolean;
        errorCode?: string;
        resourceRefs: string[];
        images?: { path: string; mimeType: string }[];
    } };

type TauriTavernChatCompletionMessage = {
    role: 'system' | 'developer' | 'user' | 'assistant' | 'tool';
    [field: string]: unknown;
};

type TauriTavernAgentPromptSnapshot = {
    acceptsImages?: boolean;
    contextLimits?: { context: number; response: number; tokenizerModel: string };
    messages: Array<TauriTavernAgentModelMessage | TauriTavernChatCompletionMessage>;
    generationParameters: Record<string, unknown>;
    contextPolicy: { initialChatHistoryMessages: number; includeActivatedWorldInfo: boolean };
    worldInfoActivation?: Record<string, unknown>;
};

type TauriTavernAgentWorkspacePath = ({ runId: string } | { sessionId: string }) & { path: string };

type TauriTavernAgentSession = {
    id: string;
    createdAt: string;
    title: string | null;
    lastUsedAt: string | null;
    /** The Session its fork family began with; null when it is not a fork. */
    forkedFrom: string | null;
};

type TauriTavernAgentSessionRunHandle = {
    sessionId: string;
    runId: string;
    status: TauriTavernAgentRunStatus;
    createdAt: string;
};

type TauriTavernAgentSessionMessage = {
    seq: number;
    runId: string;
    createdAt: string;
    message: TauriTavernAgentModelMessage;
    origin?: { invocationId: string; round: number };
    compaction?: { keptFromSeq: number | null; tokensBefore: number; tokensAfter: number };
    /** Copied from another Session, which keeps the Run. */
    forked?: true;
};

type TauriTavernAgentSessionsApi = {
    profile: {
        load: () => Promise<{ profile: TauriTavernAgentProfileDefinition | null }>;
        save: (profile: TauriTavernAgentProfileDefinition) => Promise<void>;
    };
    create: () => Promise<{ session: TauriTavernAgentSession }>;
    fork: (input: { sessionId: string; beforeSeq?: number }) => Promise<{ session: TauriTavernAgentSession }>;
    list: () => Promise<{ sessions: TauriTavernAgentSession[]; activeRuns: TauriTavernAgentSessionRunHandle[] }>;
    rename: (input: { sessionId: string; title: string }) => Promise<{ session: TauriTavernAgentSession }>;
    delete: (input: { sessionId: string }) => Promise<void>;
    read: (input: { sessionId: string; beforeSeq?: number; limit?: number }) => Promise<{
        session: TauriTavernAgentSession;
        messages: TauriTavernAgentSessionMessage[];
        lastSeq: number;
        nextBeforeSeq: number | null;
        activeRun: TauriTavernAgentSessionRunHandle | null;
    }>;
    send: (input: { sessionId: string; text: string; variables?: { local?: Record<string, unknown> }; beforeSeq?: number }) => Promise<TauriTavernAgentSessionRunHandle>;
    compact: (input: { sessionId: string }) => Promise<TauriTavernAgentSessionRunHandle>;
};

type TauriTavernAgentRunCheckpoint = {
    run: TauriTavernAgentRunHandle;
    terminalSeq: number;
    presentation: Record<string, any> | null;
    nextStep: 'model' | 'tools' | 'handoff' | 'finalize' | 'finished' | 'unavailable';
    blockedReason: string | null;
};

type TauriTavernAgentRunLiveToolCall =
    | {
        toolId: 'builtin:workspace.write_file';
        invocationId: string;
        invocationExitPolicy: TauriTavernAgentInvocationExitPolicy;
        toolCallIndex: number;
        path: string;
        content: string;
        contentWords: number;
    }
    | {
        toolId: 'builtin:workspace.apply_patch';
        invocationId: string;
        invocationExitPolicy: TauriTavernAgentInvocationExitPolicy;
        toolCallIndex: number;
        path: string;
        oldString: string;
        oldStringWords: number;
        newString: string;
        newStringWords: number;
    };

type TauriTavernAgentRunLiveResponse = {
    round: number;
    attempt: number;
    invocationId: string;
    invocationExitPolicy: TauriTavernAgentInvocationExitPolicy;
    text: string;
    reasoning: string;
    toolIds: string[];
};

type TauriTavernAgentRunLiveUpdate =
    | { type: 'responseReplace'; response: TauriTavernAgentRunLiveResponse }
    | { type: 'responseAppend'; invocationId: string; text: string; reasoning: string; toolIds: string[] }
    | { type: 'responseRemove'; invocationId: string }
    | { type: 'snapshot'; calls: TauriTavernAgentRunLiveToolCall[]; responses: TauriTavernAgentRunLiveResponse[] }
    | {
        type: 'append';
        invocationId: string;
        toolCallIndex: number;
        field: 'path' | 'content' | 'oldString' | 'newString';
        text: string;
        wordDelta: number;
    }
    | { type: 'replace'; call: TauriTavernAgentRunLiveToolCall }
    | { type: 'remove'; invocationId: string; toolCallIndex: number };

type TauriTavernAgentGuidanceResult = {
    runId: string;
    guidanceId: string;
    clientGuidanceId?: string;
    status: 'queued';
    preview: string;
    chars: number;
    words: number;
    pendingCount: number;
};

type TauriTavernAgentRunListCursor = {
    createdAt: string;
    runId: string;
};

type TauriTavernAgentRunSummary = {
    runId: string;
    workspaceId: string;
    stableChatId: string;
    chatRef: TauriTavernChatRef;
    generationType: string;
    profileId?: string;
    skillScopeRefs?: {
        preset?: TauriTavernAgentPresetRef;
        characterId?: string;
    };
    persistBaseStateId?: string;
    inputMessageCount?: number;
    presentation: TauriTavernAgentRunPresentation;
    status: TauriTavernAgentRunStatus;
    createdAt: string;
    updatedAt: string;
    commitCount: number;
    committedMessage?: {
        commitId: string;
        messageId: string;
        messageIndex?: number;
        committedAt: string;
    };
    terminalAt?: string;
};

type TauriTavernAgentRunPruneRetention = {
    keepRecentTerminalRuns: number;
    keepFullRecentRuns: number;
};

type TauriTavernAgentRunRetentionSettings = TauriTavernAgentRunPruneRetention & {
    autoPruneEnabled: boolean;
};

type TauriTavernAgentRunPruneAction = 'slim_heavy_artifacts' | 'delete_run';
type TauriTavernAgentRunPruneReason = 'outside_full_retention_window' | 'outside_history_retention_window';
type TauriTavernAgentRunPruneBlockReason = 'active_run' | 'missing_terminal_event' | 'invalid_journal' | 'invalid_storage';

type TauriTavernAgentRunPruneCandidate = {
    runId: string;
    workspaceId: string;
    stableChatId: string;
    chatRef: TauriTavernChatRef;
    status: TauriTavernAgentRunStatus;
    createdAt: string;
    updatedAt: string;
    action: TauriTavernAgentRunPruneAction;
    reason: TauriTavernAgentRunPruneReason;
    fileCount: number;
    byteCount: number;
};

type TauriTavernAgentRunPruneBlockedRun = TauriTavernAgentRunPruneCandidate & {
    blockReason: TauriTavernAgentRunPruneBlockReason;
    message?: string;
};

type TauriTavernAgentRunPruneFailedRun = TauriTavernAgentRunPruneCandidate & {
    message: string;
};

type TauriTavernAgentRunPrunePlan = {
    retention: TauriTavernAgentRunPruneRetention;
    detailLimit: number;
    terminalRunCount: number;
    nonTerminalRunCount: number;
    blockedRunCount: number;
    fullRetainedRunCount: number;
    coreRetainedRunCount: number;
    slimCandidateCount: number;
    deleteCandidateCount: number;
    totalSlimFileCount: number;
    totalSlimByteCount: number;
    totalDeleteFileCount: number;
    totalDeleteByteCount: number;
    totalCandidateFileCount: number;
    totalCandidateByteCount: number;
    candidateDetailsTruncated: boolean;
    candidates: TauriTavernAgentRunPruneCandidate[];
    blockedDetailsTruncated: boolean;
    blockedRuns: TauriTavernAgentRunPruneBlockedRun[];
};

type TauriTavernAgentRunPruneApplyResult = {
    retention: TauriTavernAgentRunPruneRetention;
    detailLimit: number;
    slimmedRunCount: number;
    deletedRunCount: number;
    failedRunCount: number;
    removedFileCount: number;
    removedByteCount: number;
    failedDetailsTruncated: boolean;
    failedRuns: TauriTavernAgentRunPruneFailedRun[];
    afterPlan: TauriTavernAgentRunPrunePlan;
};

type TauriTavernAgentModelTurn = {
    runId: string;
    round: number;
    modelResponsePath: string;
    provider: {
        source?: string;
        format?: string;
        model?: string;
        responseId?: string;
        usage?: any;
    };
    assistant: {
        text: string;
        totalChars: number;
        totalWords: number;
        truncated: boolean;
    };
    narration?: {
        source: 'assistantText';
        text: string;
        totalChars: number;
        totalWords: number;
        truncated: boolean;
    } | null;
    reasoning: Array<{
        source: string;
        text: string;
        totalChars: number;
        totalWords: number;
        truncated: boolean;
    }>;
    toolCalls: Array<{
        callId: string;
        toolId: string;
        name: string;
        modelAlias?: string;
    }>;
};

type TauriTavernAgentProfileSummary = {
    id: string;
    displayName: string;
    description?: string;
    directRunnable: boolean;
};

type TauriTavernAgentToolInputSchema = {
    properties?: Record<string, unknown>;
    required?: string[];
};

type TauriTavernAgentToolAnnotations = {
    readOnly?: boolean;
    mutating?: boolean;
    control?: boolean;
};

type TauriTavernAgentToolCatalogItem = {
    id: string;
    nativeName: string;
    title: string;
    description: string;
    inputSchema: TauriTavernAgentToolInputSchema;
    outputSchema?: unknown;
    annotations?: TauriTavernAgentToolAnnotations;
    source: 'builtin' | 'mcp' | 'extension';
    extensionId?: string;
    contexts?: TauriTavernAgentToolScope[];
    enabled?: boolean;
    registrationId?: string;
    serverDisplayName?: string;
    permission?: 'off' | 'ask' | 'allow';
};

type TauriTavernAgentProfileDefinition = {
    schemaVersion: number;
    kind: 'tauritavern.agentProfile';
    id: string;
    displayName: string;
    description?: string;
    preset: {
        mode: 'currentPromptSnapshot' | 'ref';
        ref?: {
            apiId: string;
            name: string;
        };
        required?: boolean;
        // Replaces the preset's own effort; only valid with mode 'ref'.
        reasoningEffort?: TauriTavernReasoningEffort;
    };
    model: {
        mode: 'currentPromptSnapshot' | 'connectionRef' | 'requiresConfiguration';
        connectionRef?: string;
        modelId?: string;
    };
    run: {
        presentation: TauriTavernAgentRunPresentation;
        stream: boolean;
        directRunnable: boolean;
        modelRetry: {
            maxRetries: number;
            intervalMs: number;
        };
    };
    context: {
        // Negative means full history, zero means no initial history,
        // positive means a recent-message window.
        initialChatHistoryMessages: number;
        includeActivatedWorldInfo: boolean;
    };
    delegation: {
        canDelegate: boolean;
        canHandoff: boolean;
        callable: boolean;
        allowAsSubagent: boolean;
        allowAsHandoffTarget: boolean;
        allowNestedDelegation: boolean;
        allowedCallers: string[];
        descriptionForAgents: string | null;
        maxConcurrentInvocations: number;
        maxInvocationsPerRun: number;
        resultBudgetTokens: number;
        maxHandoffDepth: number;
    };
    instructions: {
        agentSystemPrompt?: string | null;
    };
    tools: {
        allow: string[];
        deny?: string[];
        toolDescriptions?: Record<string, TauriTavernToolDescriptionOverride>;
        externalResultInlineCharLimit: number;
    };
    skills: {
        visible: string[];
        deny?: string[];
    };
    workspace: {
        visibleRoots: string[];
        writableRoots: string[];
    };
    plan: {
        mode: 'none' | 'free' | 'strict' | 'hybrid';
        beta?: boolean;
        nodes?: Array<{
            id: string;
            title: string;
            locked: boolean;
        }>;
    };
    output: {
        artifacts: Array<{
            id: string;
            path: string;
            kind: string;
            target: 'messageBody';
            required?: boolean;
            assemblyOrder?: number;
        }>;
    };
};

type TauriTavernAgentPresetRef = {
    apiId: string;
    name: string;
};

type TauriTavernAgentProfileStorageIssue = {
    profileId: string;
    fileName: string;
    kind: 'invalidJson' | 'invalidFileIdentity' | 'invalidProfile';
    recommendedAction?: 'delete' | 'normalizeIdentity';
    message: string;
};

type TauriTavernAgentProfileDiagnostic = {
    code: string;
    severity: 'error';
    path: string;
    message: string;
    resource?: {
        kind: 'preset' | 'llmConnection' | 'model';
        apiId?: string;
        name?: string;
        id?: string;
        modelId?: string;
    };
    blocks?: Array<'preview' | 'promptAssembly' | 'directRun' | 'subAgent'>;
    repairActions?: Array<'selectPreset' | 'selectModel' | 'setModelRequiresConfiguration' | 'openJsonEditor'>;
};

type TauriTavernAgentProfileHealth = {
    profileId: string;
    previewAvailable: boolean;
    promptAssemblyAvailable: boolean;
    directRunAvailable: boolean;
    subAgentAvailable: boolean;
    diagnostics: TauriTavernAgentProfileDiagnostic[];
};

type TauriTavernAgentProfilesApi = {
    list: () => Promise<{
        profiles: TauriTavernAgentProfileSummary[];
        issues: TauriTavernAgentProfileStorageIssue[];
    }>;
    load: (input: string | { profileId: string }) => Promise<{ profile: TauriTavernAgentProfileDefinition | null }>;
    diagnose: (input: string | { profileId: string }) => Promise<TauriTavernAgentProfileHealth>;
    resolveSystemPrompt: (input?: string | { profileId?: string | null }) => Promise<{ agentSystemPrompt: string }>;
    repairFile: (input: { profileId: string; action: 'delete' | 'normalizeIdentity' }) => Promise<void>;
    retargetPresetRefs: (input: {
        from: TauriTavernAgentPresetRef;
        to: TauriTavernAgentPresetRef;
    }) => Promise<{ updated: number; profileIds: string[]; sessionProfileUpdated: boolean }>;
    save: (input: TauriTavernAgentProfileDefinition | { profile: TauriTavernAgentProfileDefinition }) => Promise<void>;
    delete: (input: string | { profileId: string }) => Promise<void>;
};

type TauriTavernJsonValue = null | boolean | number | string
    | TauriTavernJsonValue[] | { [key: string]: TauriTavernJsonValue };

type TauriTavernAgentToolScope = 'chat' | 'session';

type TauriTavernAgentToolTarget =
    | { kind: 'chat'; stableChatId: string; chatRef: TauriTavernChatRef }
    | { kind: 'session'; sessionId: string };

type TauriTavernExtensionToolDefinition = {
    extensionId: string;
    name: string;
    description: string;
    inputSchema: Record<string, TauriTavernJsonValue>;
    contexts: readonly TauriTavernAgentToolScope[];
    enabled?: boolean;
    returnsImages?: boolean;
};

type TauriTavernExtensionToolContext = Readonly<{
    runId: string;
    invocationId: string;
    callId: string;
    target: TauriTavernAgentToolTarget;
    signal: AbortSignal;
    attachImage: (image: Blob) => void;
}>;

type TauriTavernAgentToolsApi = {
    register: (
        definition: TauriTavernExtensionToolDefinition,
        execute: (
            args: Record<string, TauriTavernJsonValue>,
            context: TauriTavernExtensionToolContext,
        ) => TauriTavernJsonValue | void | Promise<TauriTavernJsonValue | void>,
    ) => Promise<void>;
    setEnabled: (toolId: string, enabled: boolean) => Promise<void>;
    list: (options?: { context?: TauriTavernAgentToolScope }) => Promise<{
        tools: TauriTavernAgentToolCatalogItem[];
        diagnostics: Array<{ toolId?: string; code: string; message: string }>;
    }>;
};

type TauriTavernAgentPromptAssemblyApi = {
    prepare: (input: {
        profileId?: string | null;
        generationType?: string;
        frozenRunInputSnapshot: Record<string, any>;
        jsonSchema?: any;
    }) => Promise<{
        mode: 'currentPromptSnapshot' | 'frontendPromptAssembly';
        request?: any;
        assembly?: any;
    }>;
    buildSnapshot: (input: {
        generationType?: string;
        frozenRunInputSnapshot: Record<string, any>;
        settings?: Record<string, any>;
        presetSettings?: Record<string, any>;
        modelId?: string | null;
        profileId?: string | null;
        agentContextPolicy?: Record<string, any>;
        contextPolicy?: Record<string, any>;
        agentSystemPrompt?: string | null;
        agentTaskPrompt?: string | null;
        requiredAgentPromptComponents?: string[];
        jsonSchema?: any;
    }) => Promise<{
        promptSnapshot: TauriTavernAgentPromptSnapshot;
        frozenRunInputSnapshot: any;
        generationIntent: any;
        assembly: any;
    }>;
    buildCurrentModelConnectionSnapshot: (input: {
        settings: Record<string, any>;
        model: string;
        secretId?: string | null;
    }) => Promise<Record<string, any>>;
    applyCurrentModelConnectionSnapshot: (input: {
        settings: Record<string, any>;
        currentModelConnection: Record<string, any>;
    }) => Promise<Record<string, any>>;
};

type TauriTavernAgentRetentionApi = {
    readSettings: () => Promise<TauriTavernAgentRunRetentionSettings>;
    updateSettings: (input: Partial<TauriTavernAgentRunRetentionSettings>) => Promise<TauriTavernAgentRunRetentionSettings>;
    planPrune: (input?: {
        retention?: TauriTavernAgentRunPruneRetention | TauriTavernAgentRunRetentionSettings;
        detailLimit?: number;
    }) => Promise<TauriTavernAgentRunPrunePlan>;
    applyPrune: (input?: {
        retention?: TauriTavernAgentRunPruneRetention | TauriTavernAgentRunRetentionSettings;
        detailLimit?: number;
    }) => Promise<TauriTavernAgentRunPruneApplyResult>;
};

type TauriTavernAgentApi = {
    readCheckpoint: (runId: string) => Promise<TauriTavernAgentRunCheckpoint>;
    resume: (input: { runId: string; checkpoint?: TauriTavernAgentRunCheckpoint; revisionGuidance?: string }) => Promise<TauriTavernAgentRunHandle>;
    startRunWithPromptSnapshot: (input: {
        chatRef: TauriTavernChatRef;
        stableChatId?: string;
        generationType?: string;
        profileId?: string | null;
        promptSnapshot: any;
        frozenRunInputSnapshot?: any;
        generationIntent?: any;
        presentation?: TauriTavernAgentRunPresentation;
        options?: { presentation?: TauriTavernAgentRunPresentation; stream?: boolean; startWithEmptyPersist?: boolean };
    }) => Promise<TauriTavernAgentRunHandle>;
    startRunFromLegacyGenerate: (input?: {
        chatRef?: TauriTavernChatRef;
        stableChatId?: string;
        generationType?: string;
        generateOptions?: Record<string, any>;
        profileId?: string | null;
        generationIntent?: any;
        presentation?: TauriTavernAgentRunPresentation;
        options?: { presentation?: TauriTavernAgentRunPresentation; stream?: boolean; startWithEmptyPersist?: boolean };
    }) => Promise<TauriTavernAgentRunHandle>;
    cancel: (runId: string) => Promise<TauriTavernAgentRunHandle | TauriTavernAgentSessionRunHandle>;
    submitGuidance: (input: {
        runId: string;
        text: string;
        clientGuidanceId?: string;
    }) => Promise<TauriTavernAgentGuidanceResult>;
    readEvents: (input: {
        runId: string;
        afterSeq?: number;
        beforeSeq?: number;
        limit?: number;
        invocationId?: string;
        includeTimelineProjection?: boolean;
    }) => Promise<{
        events: TauriTavernAgentRunEvent[];
        timelineProjection?: TauriTavernAgentRunTimelineProjection;
    }>;
    readWorkspaceBytes: (input: TauriTavernAgentWorkspacePath) => Promise<Uint8Array<ArrayBuffer>>;
    readWorkspaceFile: (input: TauriTavernAgentWorkspacePath) => Promise<{ path: string; text: string; chars: number; words: number; sha256: string }>;
    readModelTurn: (input: {
        runId: string;
        invocationId?: string;
        round: number;
        maxChars?: number;
    }) => Promise<TauriTavernAgentModelTurn>;
    readTaskDetail: (input: {
        runId: string;
        taskId: string;
        includeResult?: boolean;
    }) => Promise<TauriTavernAgentTaskDetail>;
    subscribe: (
        runId: string,
        handler: (event: TauriTavernAgentRunEvent) => void,
        options?: { afterSeq?: number; limit?: number; intervalMs?: number; onError?: (error: unknown) => void },
    ) => TauriTavernHostUnsubscribe;
    subscribeLiveProjection: (
        runId: string,
        handler: (update: TauriTavernAgentRunLiveUpdate) => void,
        options?: { onError?: (error: unknown) => void },
    ) => TauriTavernHostUnsubscribe;
    settleChatPresentation: (handle: Pick<TauriTavernAgentRunHandle, 'runId'>) => Promise<void>;
    profiles: TauriTavernAgentProfilesApi;
    sessions: TauriTavernAgentSessionsApi;
    tools: TauriTavernAgentToolsApi;
    promptAssembly: TauriTavernAgentPromptAssemblyApi;
    retention: TauriTavernAgentRetentionApi;
    approveToolCall: () => never;
    listRuns: (input?: {
        chatRef?: TauriTavernChatRef;
        stableChatId?: string;
        statuses?: TauriTavernAgentRunStatus[];
        before?: TauriTavernAgentRunListCursor;
        limit?: number;
    }) => Promise<{
        runs: TauriTavernAgentRunSummary[];
        nextCursor?: TauriTavernAgentRunListCursor;
    }>;
};

type TauriTavernLlmConnectionSummary = {
    id: string;
    displayName: string;
    description?: string;
    chatCompletionSource: string;
    customApiFormat?: string;
};

type TauriTavernLlmConnectionDefinition = {
    schemaVersion: number;
    kind: 'tauritavern.llmConnection';
    id: string;
    displayName: string;
    description?: string;
    provider: {
        chatCompletionSource: string;
        customApiFormat?: string;
    };
    endpoint?: {
        baseUrl?: string;
        sourceSpecific?: Record<string, any>;
    };
    auth: {
        secretRef?: {
            key: string;
            id: string;
            labelSnapshot?: string;
        };
    };
    routing?: {
        reverseProxy?: {
            url: string;
        } | {
            preset: string;
        };
    };
    adapterHints?: {
        promptPostProcessing?: string;
        customIncludeHeaders?: string;
        customIncludeBody?: string;
        customExcludeBody?: string;
        claudePromptCaching?: 'enabled';
        openaiResponsesMode?: 'websocket';
    };
    capabilities?: {
        streaming?: string;
        toolCalling?: string;
    };
};

type TauriTavernModel = {
    /** Identifies the entry here and, as a profile ID, in `ConnectionManagerRequestService`. */
    id: string;
    name: string;
    type: 'chat' | 'text';
    /** The API as Connection Manager records it, such as `custom` or `koboldcpp`. */
    api: string;
    model: string;
    /** `null` for a connection profile, which bundles the connection with other settings. */
    channel: { id: string; name: string } | null;
};

type TauriTavernModelsApi = {
    list: () => TauriTavernModel[];
    current: () => TauriTavernModel | null;
    select: (id: string | null) => Promise<void>;
    subscribe: (listener: () => void) => TauriTavernHostUnsubscribe;
};

type TauriTavernLlmConnectionsApi = {
    list: () => Promise<{ connections: TauriTavernLlmConnectionSummary[] }>;
    load: (input: string | { connectionId: string } | { connection_id: string }) => Promise<{
        connection: TauriTavernLlmConnectionDefinition | null;
    }>;
    save: (input: TauriTavernLlmConnectionDefinition | { connection: TauriTavernLlmConnectionDefinition }) => Promise<void>;
    delete: (input: string | { connectionId: string } | { connection_id: string }) => Promise<void>;
};

type TauriTavernMcpServerState = 'active' | 'paused';
type TauriTavernMcpToolPermission = 'off' | 'ask' | 'allow';
type TauriTavernMcpProtocolVersion = 'auto' | '2026-07-28' | '2025-11-25' | '2025-06-18' | '2025-03-26';

type TauriTavernToolDescriptionOverride = {
    description?: string;
    properties?: Record<string, string>;
};

/** Request headers by name. `null` stands for the value saved under that name. */
type TauriTavernMcpHeaderValues = Record<string, string | null>;

type TauriTavernMcpServer = {
    id: string;
    displayName: string;
    endpoint: string;
    headers: TauriTavernMcpHeaderValues;
    protocolVersion: TauriTavernMcpProtocolVersion;
    state: TauriTavernMcpServerState;
    toolPermissions: Record<string, Exclude<TauriTavernMcpToolPermission, 'off'>>;
    toolDescriptionOverrides: Record<string, TauriTavernToolDescriptionOverride>;
};

type TauriTavernMcpServerUpdate = {
    server: TauriTavernMcpServer;
    /** The endpoint, a header or the protocol version changed, which drops the tool catalog. */
    connectionChanged: boolean;
};

type TauriTavernMcpTool = {
    id: string;
    nativeName: string;
    title?: string;
    description?: string;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    annotations: Record<string, unknown>;
    permission: TauriTavernMcpToolPermission;
};

type TauriTavernMcpDiscoveryResult = {
    registrationId: string;
    protocolVersion: string;
    serverName?: string;
    serverVersion?: string;
    tools: TauriTavernMcpTool[];
    diagnostics: Array<{ code: string; nativeName?: string; message: string }>;
    staleTools: Array<{ nativeName: string; permission: Exclude<TauriTavernMcpToolPermission, 'off'> }>;
};

type TauriTavernMcpCallDiagnostic = {
    code: string;
    message: string;
    contentIndex?: number;
};

type TauriTavernMcpTestCallOutcome =
    | {
        outcome: 'known_response';
        response:
            | {
                kind: 'tool_result';
                isError: boolean;
                textBlocks: Array<{ index: number; text: string }>;
                structuredJson?: string;
                diagnostics: TauriTavernMcpCallDiagnostic[];
            }
            | {
                kind: 'server_error';
                code: number;
                message: string;
                dataJson?: string;
            }
            | {
                kind: 'rejected';
                httpStatus: number;
                retryAfter?: string;
            }
            | {
                kind: 'unsupported_response';
                responseType: string;
                message: string;
            };
    }
    | { outcome: 'not_sent'; code: string; message: string }
    | { outcome: 'outcome_unknown'; code: string; message: string };

type TauriTavernMcpApi = {
    servers: {
        list: () => Promise<{
            servers: TauriTavernMcpServer[];
            storageIssues: Array<{ fileName: string; message: string }>;
        }>;
        create: (input: {
            displayName: string;
            endpoint: string;
            headers?: Record<string, string>;
            protocolVersion?: TauriTavernMcpProtocolVersion;
        }) => Promise<TauriTavernMcpServer>;
        update: (input: {
            registrationId: string;
            displayName: string;
            endpoint: string;
            headers: TauriTavernMcpHeaderValues;
            protocolVersion: TauriTavernMcpProtocolVersion;
        }) => Promise<TauriTavernMcpServerUpdate>;
        setState: (input: { registrationId: string; state: TauriTavernMcpServerState }) => Promise<TauriTavernMcpServer>;
        remove: (input: string | { registrationId: string }) => Promise<void>;
        discover: (input: string | { registrationId: string }) => Promise<TauriTavernMcpDiscoveryResult>;
        refresh: (input: string | { registrationId: string }) => Promise<TauriTavernMcpDiscoveryResult>;
    };
    tools: {
        setPermission: (input: {
            registrationId: string;
            nativeName: string;
            permission: TauriTavernMcpToolPermission;
        }) => Promise<TauriTavernMcpServer>;
        setDescriptionOverride: (input: {
            registrationId: string;
            nativeName: string;
            override: TauriTavernToolDescriptionOverride | null;
        }) => Promise<TauriTavernMcpServer>;
        testCall: (input: {
            registrationId: string;
            nativeName: string;
            argumentsJson: string;
        }, options?: { signal?: AbortSignal }) => Promise<TauriTavernMcpTestCallOutcome>;
    };
};

type TauriTavernSkillFileKind = 'text' | 'binary';

type TauriTavernSkillImportConflictKind = 'new' | 'same' | 'different';

type TauriTavernSkillInstallConflictStrategy = 'skip' | 'replace';

type TauriTavernSkillInstallAction = 'installed' | 'replaced' | 'already_installed' | 'skipped';

type TauriTavernSkillScope =
    | { kind: 'builtin' }
    | { kind: 'global' }
    | { kind: 'preset'; apiId: string; name: string }
    | { kind: 'profile'; profileId: string }
    | { kind: 'character'; characterId: string };

type TauriTavernSkillScopeFilter =
    | { kind: 'all' }
    | TauriTavernSkillScope;

type TauriTavernSkillIndexEntry = {
    scope: TauriTavernSkillScope;
    name: string;
    description: string;
    displayName?: string;
    sourceKind?: string;
    license?: string;
    author?: string;
    version?: string;
    tags: string[];
    installedHash: string;
    fileCount: number;
    totalBytes: number;
    hasScripts: boolean;
    hasBinary: boolean;
    installedAt: string;
    sourceRefs?: TauriTavernSkillSourceRef[];
};

type TauriTavernSkillSourceRef = {
    kind: string;
    id: string;
    label: string;
    installedHash: string;
};

type TauriTavernSkillInlineFile = {
    path: string;
    encoding?: 'utf8' | 'utf-8' | 'base64';
    content: string;
    mediaType?: string;
    sizeBytes?: number;
    sha256?: string;
};

type TauriTavernSkillImportInput =
    | {
        kind: 'inlineFiles';
        files: TauriTavernSkillInlineFile[];
        source?: unknown;
    }
    | {
        kind: 'directory';
        path: string;
        skillRoot?: string;
        source?: unknown;
    }
    | {
        kind: 'archiveFile';
        path: string;
        skillRoot?: string;
        source?: unknown;
    }
    | {
        kind: 'archiveBase64';
        fileName: string;
        contentBase64: string;
        sha256?: string;
        source?: unknown;
    };

type TauriTavernSkillFileRef = {
    path: string;
    kind: TauriTavernSkillFileKind;
    mediaType: string;
    sizeBytes: number;
    sha256: string;
};

type TauriTavernSkillImportPreview = {
    skill: TauriTavernSkillIndexEntry;
    files: TauriTavernSkillFileRef[];
    conflict: {
        kind: TauriTavernSkillImportConflictKind;
        installedHash?: string;
    };
    warnings: string[];
    source: unknown;
};

type TauriTavernSkillInstallResult = {
    scope: TauriTavernSkillScope;
    name: string;
    action: TauriTavernSkillInstallAction;
    skill?: TauriTavernSkillIndexEntry;
};

type TauriTavernSkillReadResult = {
    name: string;
    path: string;
    content: string;
    chars: number;
    words: number;
    totalChars: number;
    totalWords: number;
    totalLines: number;
    startLine: number;
    endLine: number;
    nextStartLine?: number;
    lineTruncated: boolean;
    bytes: number;
    sha256: string;
    truncated: boolean;
    resourceRef: string;
};

type TauriTavernSkillExportPayload = {
    fileName: string;
    contentBase64: string;
    sha256: string;
};

type TauriTavernSkillApi = {
    /** First-party import coordination; release after preview/install or cancellation. */
    acquireImport: () => () => Promise<void>;
    list: (options?: { scope?: TauriTavernSkillScopeFilter; filter?: TauriTavernSkillScopeFilter }) => Promise<TauriTavernSkillIndexEntry[]>;
    listFiles: (options: { scope?: TauriTavernSkillScope; name: string }) => Promise<TauriTavernSkillFileRef[]>;
    pickImportArchive: () => Promise<TauriTavernSkillImportInput | null>;
    pickImportArchives: () => Promise<TauriTavernSkillImportInput[] | null>;
    pickImportDirectories: () => Promise<TauriTavernSkillImportInput[] | null>;
    isDirectoryImportAvailable: () => boolean;
    discoverImports: (options: { input: TauriTavernSkillImportInput }) => Promise<TauriTavernSkillImportInput[]>;
    discardPickedImport: (input?: TauriTavernSkillImportInput | null) => Promise<void>;
    downloadImport: (options: { url: string }) => Promise<TauriTavernSkillImportInput>;
    previewImport: (options: {
        input: TauriTavernSkillImportInput;
        targetScope?: TauriTavernSkillScope;
    }) => Promise<TauriTavernSkillImportPreview>;
    installImport: (request: {
        input: TauriTavernSkillImportInput;
        targetScope?: TauriTavernSkillScope;
        conflictStrategy?: TauriTavernSkillInstallConflictStrategy;
    }) => Promise<TauriTavernSkillInstallResult>;
    readFile: (options: {
        scope?: TauriTavernSkillScope;
        name: string;
        path: string;
        startLine?: number;
        lineCount?: number;
    }) => Promise<TauriTavernSkillReadResult>;
    writeFile: (options: {
        scope?: TauriTavernSkillScope;
        name: string;
        path: string;
        content: string;
        expectedSha256?: string;
    }) => Promise<TauriTavernSkillReadResult>;
    export: (options: { scope?: TauriTavernSkillScope; name: string }) => Promise<TauriTavernSkillExportPayload>;
    delete: (options: { scope?: TauriTavernSkillScope; name: string }) => Promise<void>;
    move: (request: {
        name: string;
        fromScope: TauriTavernSkillScope;
        toScope: TauriTavernSkillScope;
        conflictStrategy?: TauriTavernSkillInstallConflictStrategy;
    }) => Promise<TauriTavernSkillInstallResult>;
    retargetScope: (request: {
        fromScope: TauriTavernSkillScope;
        toScope: TauriTavernSkillScope;
    }) => Promise<unknown>;
};

type TauriTavernFrontendLogsApi = {
    list: (options?: { limit?: number }) => Promise<TauriTavernFrontendLogEntry[]>;
    subscribe: (
        handler: (entry: TauriTavernFrontendLogEntry) => void,
    ) => Promise<TauriTavernHostUnsubscribe>;
    getConsoleCaptureEnabled: () => Promise<boolean>;
    setConsoleCaptureEnabled: (enabled: boolean) => Promise<void>;
};

type TauriTavernBackendLogsApi = {
    tail: (options?: { limit?: number }) => Promise<TauriTavernBackendLogEntry[]>;
    subscribe: (
        handler: (entry: TauriTavernBackendLogEntry) => void,
    ) => Promise<TauriTavernHostUnsubscribe>;
};

type TauriTavernLlmApiLogsApi = {
    index: (options?: { limit?: number }) => Promise<TauriTavernLlmApiLogIndexEntry[]>;
    getPreview: (id: number) => Promise<TauriTavernLlmApiLogPreview>;
    getRaw: (id: number) => Promise<TauriTavernLlmApiLogRaw>;
    subscribeIndex: (
        handler: (entry: TauriTavernLlmApiLogIndexEntry) => void,
    ) => Promise<TauriTavernHostUnsubscribe>;
    getKeep: () => Promise<number>;
    setKeep: (value: number) => Promise<void>;
};

type TauriTavernRequestInspectorApi = {
    /** Project: structured view derived from stored raw request/response files. */
    getLogView: (id: number) => Promise<TauriTavernLlmApiLogView>;
    /** Project: preview without sending. */
    preview: () => Promise<TauriTavernRequestPreview>;
    /** Project: the body without the chat and without Additional Parameters; needs no open chat. `chatKeys` are the fields that carry the chat. */
    previewBaseBody: () => Promise<{ endpoint: string; body: Record<string, unknown>; chatKeys: string[] }>;
};

type TauriTavernDevApi = {
    frontendLogs: TauriTavernFrontendLogsApi;
    backendLogs: TauriTavernBackendLogsApi;
    exportBundle: () => Promise<boolean>;
    llmApiLogs: TauriTavernLlmApiLogsApi;
    requestInspector: TauriTavernRequestInspectorApi;
};

type TauriTavernWorldInfoApi = {
    getLastActivation: () => Promise<TauriTavernWorldInfoActivationBatch | null>;
    subscribeActivations: (
        handler: (batch: TauriTavernWorldInfoActivationBatch) => void,
    ) => Promise<TauriTavernHostUnsubscribe>;
    openEntry: (ref: TauriTavernWorldInfoEntryRef) => Promise<{ opened: boolean }>;
};

type TauriTavernExtensionStoreApi = {
    getJson: (options: { namespace: string; key: string; table?: string }) => Promise<any>;
    tryGetJson: (options: { namespace: string; key: string; table?: string }) => Promise<{ found: boolean; value?: any }>;
    setJson: (options: { namespace: string; key: string; value: any; table?: string }) => Promise<void>;
    updateJson: (options: { namespace: string; key: string; value: any; table?: string }) => Promise<void>;
    updateJSON: (options: { namespace: string; key: string; value: any; table?: string }) => Promise<void>;
    renameKey: (options: { namespace: string; key: string; newKey: string; table?: string }) => Promise<void>;
    updateKey: (options: { namespace: string; key: string; newKey: string; table?: string }) => Promise<void>;
    deleteJson: (options: { namespace: string; key: string; table?: string }) => Promise<void>;
    listKeys: (options: { namespace: string; table?: string }) => Promise<string[]>;
    listTables: (options: { namespace: string }) => Promise<string[]>;
    deleteTable: (options: { namespace: string; table: string }) => Promise<void>;
    getBlob: (options: { namespace: string; key: string; table?: string }) => Promise<Blob>;
    getBlobStream: (options: { namespace: string; key: string; table?: string }) => Promise<ReadableStream<Uint8Array>>;
    setBlob: (options: {
        namespace: string;
        key: string;
        table?: string;
        data: Blob | ArrayBuffer | Uint8Array | string;
    }) => Promise<void>;
    deleteBlob: (options: { namespace: string; key: string; table?: string }) => Promise<void>;
    listBlobKeys: (options: { namespace: string; table?: string }) => Promise<string[]>;
};

type TauriTavernExtensionApi = {
    store: TauriTavernExtensionStoreApi;
};

type TauriTavernLayoutInsets = {
    top: number;
    right: number;
    bottom: number;
    left: number;
};

type TauriTavernLayoutFrame = {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
};

type TauriTavernLayoutImeSnapshot = {
    bottom: number;
    viewportBottomInset: number;
    keyboardOffset: number;
};

type TauriTavernLayoutSnapshot = {
    version: number;
    timestampMs: number;
    viewport: TauriTavernLayoutFrame;
    safeInsets: TauriTavernLayoutInsets;
    safeFrame: TauriTavernLayoutFrame;
    ime: TauriTavernLayoutImeSnapshot;
};

type TauriTavernLayoutApi = {
    snapshot: () => TauriTavernLayoutSnapshot;
    /** Project Contract: native content viewport PNG; caller waits for paint. */
    capture: () => Promise<Blob>;
    subscribe: (
        handler: (snapshot: TauriTavernLayoutSnapshot) => void,
    ) => Promise<TauriTavernHostUnsubscribe>;
};

type TauriTavernCharacterCardsPickOptions = {
    multiple?: boolean;
};

type TauriTavernCharacterLorebookAdoption =
    | { status: 'none' }
    | { status: 'linked'; world: string; previous: string; created: boolean; updated: boolean }
    | { status: 'decision'; world: string; target: string; can_update: boolean; token: string };

type TauriTavernCharacterImportResult = {
    avatarFileName: string;
    replaced: boolean;
    lorebook: TauriTavernCharacterLorebookAdoption | { status: 'failed' };
};

type TauriTavernStagedFile = import('./tauri/main/services/files/staged-file.js').StagedFile;

type TauriTavernUrlContent =
    | { kind: 'character'; file: TauriTavernStagedFile }
    | { kind: 'lorebook'; file: File };

type TauriTavernCharacterCardsApi = {
    /** Project: `null` when cancelled. */
    pickFiles: (options?: TauriTavernCharacterCardsPickOptions) => Promise<TauriTavernStagedFile[] | null>;
    /** Project: character cards only. */
    stageFromUrl: (url: string) => Promise<TauriTavernStagedFile>;
    /** Project. */
    contentFromUrl: (url: string) => Promise<TauriTavernUrlContent>;
    /** Project, Android only: `id` comes from a native share payload. */
    stageSharedFile: (id: string, name: string) => Promise<TauriTavernStagedFile>;
    /** Project: adopt the stored card's embedded lorebook using its current binding. */
    adoptLorebook: (avatar: string) => Promise<TauriTavernCharacterLorebookAdoption>;
    /** Project: apply a decision returned by import or adoptLorebook. */
    resolveLorebookAdoption: (avatar: string, choice: 'adopt' | 'update', token: string) => Promise<TauriTavernCharacterLorebookAdoption>;
};

type TauriTavernChatSurfaceDisposable = (() => void) | { dispose: () => void };

type TauriTavernChatSurfaceDetachedContext = {
    readonly mesid: number;
    readonly content: HTMLElement;
};

type TauriTavernChatSurfaceMountedContext = TauriTavernChatSurfaceDetachedContext & {
    readonly element: HTMLElement;
    readonly signal: AbortSignal;
};

type TauriTavernChatSurfaceRuntimeContext = {
    readonly mesid: number;
    readonly source: Element;
    readonly element: HTMLElement;
    readonly content: HTMLElement;
    readonly signal: AbortSignal;
};

type TauriTavernChatSurfaceRuntimeClaims = {
    claim: (
        source: Element,
        activate: (context: TauriTavernChatSurfaceRuntimeContext) => TauriTavernChatSurfaceDisposable,
    ) => void;
};

type TauriTavernChatSurfaceParticipant = {
    id: string;
    protocolVersion: 1;
    prepareContent?: (
        context: TauriTavernChatSurfaceDetachedContext,
        claims: TauriTavernChatSurfaceRuntimeClaims,
    ) => void;
    didMount?: (
        context: TauriTavernChatSurfaceMountedContext,
    ) => void | TauriTavernChatSurfaceDisposable;
    didCommitContent?: (
        context: TauriTavernChatSurfaceMountedContext,
    ) => void | TauriTavernChatSurfaceDisposable;
};

type TauriTavernChatSurfaceRegistration = {
    fault: (error: unknown) => void;
};

type TauriTavernChatSurfaceContentProcessor = {
    id: string;
    prepare: (
        context: { readonly message: ChatMessage; readonly mesid: number; readonly signal: AbortSignal },
        renderBase: () => Promise<string>,
    ) => string | Promise<string>;
};

type TauriTavernChatSurfaceApi = {
    readonly protocolVersion: 1;
    isManagedOwnershipRequired: () => boolean;
    registerParticipant: (
        participant: TauriTavernChatSurfaceParticipant,
    ) => TauriTavernChatSurfaceRegistration;
    registerContentProcessor: (
        processor: TauriTavernChatSurfaceContentProcessor,
    ) => { refresh: () => Promise<void> };
};

type TauriTavernHostApi = {
    db?: import('./tauri/main/api/db-types').DatabaseApi;
    chat?: TauriTavernChatApi;
    chatSurface?: TauriTavernChatSurfaceApi;
    characterCards?: TauriTavernCharacterCardsApi;
    agent?: TauriTavernAgentApi;
    models?: TauriTavernModelsApi;
    llmConnections?: TauriTavernLlmConnectionsApi;
    mcp?: TauriTavernMcpApi;
    skill?: TauriTavernSkillApi;
    layout?: TauriTavernLayoutApi;
    dev?: TauriTavernDevApi;
    worldInfo?: TauriTavernWorldInfoApi;
    extension?: TauriTavernExtensionApi;
};

type TauriTavernHostAbi = {
    abiVersion: 2;
    traceHeader: string;
    ready: Promise<void> | null;
    invoke: TauriTavernHostInvokeApi;
    assets: TauriTavernHostAssetsApi;
    api: TauriTavernHostApi;
};

type TauriTavernHostUnsubscribe = () => void | Promise<void>;

type TauriTavernFrontendLogEntry = {
    id: number;
    timestampMs: number;
    level: 'debug' | 'info' | 'warn' | 'error';
    message: string;
    target?: string;
};

type TauriTavernBackendLogEntry = {
    id: number;
    timestampMs: number;
    level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
    target: string;
    message: string;
};

type TauriTavernLlmApiRawKind = 'json' | 'sse';

type TauriTavernLlmApiLogIndexEntry = {
    id: number;
    timestampMs: number;
    level: 'INFO' | 'WARN' | 'ERROR';
    ok: boolean;
    source: string;
    model: string | null;
    endpoint: string;
    durationMs: number;
    stream: boolean;
};

type TauriTavernLlmApiLogPreview = {
    id: number;
    timestampMs: number;
    level: 'INFO' | 'WARN' | 'ERROR';
    ok: boolean;
    source: string;
    model: string | null;
    endpoint: string;
    durationMs: number;
    stream: boolean;
    errorMessage: string | null;
    requestReadable: string;
    responseReadable: string;
    responseRawKind: TauriTavernLlmApiRawKind | null;
};

type TauriTavernLlmApiLogRaw = {
    id: number;
    requestRaw: string;
    responseRaw: string;
    responseRawKind: TauriTavernLlmApiRawKind | null;
};

type TauriTavernRequestKind = 'chat' | 'text';

type TauriTavernPartView =
    | { type: 'text'; text: string; cacheBreakpoint: boolean; path?: string }
    | { type: 'reasoning'; text: string; path?: string }
    | { type: 'nativeState'; kind: string; length: number; path?: string }
    | { type: 'media'; mime: string; encodedLength?: number; url?: string; path?: string }
    | { type: 'toolCall'; id: string; name: string; arguments: unknown; argumentsText?: string; path?: string }
    | { type: 'toolResult'; callId: string; name?: string; isError?: boolean; parts: TauriTavernPartView[]; path?: string }
    | { type: 'other'; label: string; value: unknown; path?: string };

type TauriTavernMessageView = {
    role: string;
    name?: string;
    path?: string;
    parts: TauriTavernPartView[];
};

type TauriTavernToolView = {
    name: string;
    description?: string;
    parameters?: unknown;
    path: string;
};

type TauriTavernParameterView = {
    key: string;
    path: string;
    value: unknown;
};

type TauriTavernUsageView = {
    input?: number;
    cacheRead?: number;
    output?: number;
    reasoning?: number;
};

type TauriTavernRequestDescription = {
    transport: 'http' | 'websocket';
    method: string;
    url: string;
    headers: { name: string; value: string }[];
};

type TauriTavernRequestView = {
    kind: TauriTavernRequestKind;
    http?: TauriTavernRequestDescription;
    systemField?: string;
    systemPath?: string;
    system: TauriTavernPartView[];
    messages: TauriTavernMessageView[];
    tools: TauriTavernToolView[];
    toolChoice?: unknown;
    parameters: TauriTavernParameterView[];
    prompt?: string;
};

type TauriTavernResponseView = {
    candidates: TauriTavernMessageView[];
    finishReason?: string;
    usage?: TauriTavernUsageView;
    error?: string;
};

type TauriTavernExchangeView = {
    request: TauriTavernRequestView;
    response?: TauriTavernResponseView;
};

type TauriTavernLlmApiLogView = {
    id: number;
    timestampMs: number;
    level: 'INFO' | 'WARN' | 'ERROR';
    ok: boolean;
    source: string;
    model: string | null;
    endpoint: string;
    durationMs: number;
    stream: boolean;
    responseRawKind: TauriTavernLlmApiRawKind | null;
    view: TauriTavernExchangeView;
};

type TauriTavernPromptPiece = {
    type: 'prompt' | 'extensionPrompt' | 'chat';
    identifier?: string;
    /** Index in the original chat, before filtering. */
    messageId?: number;
    depth?: number;
    text: string;
    tokens: number;
    attached?: { identifier: string; text: string }[];
};

type TauriTavernPromptSource = {
    role: string;
    tokens: number;
    toolCallIds?: string[];
    toolCallId?: string;
    pieces: TauriTavernPromptPiece[];
};

type TauriTavernToolSource = {
    name: string;
    type: 'prompt' | 'mcp' | 'function';
    identifier?: string;
    server?: string;
};

type TauriTavernRequestPreview = {
    source: string;
    model: string | null;
    endpoint: string;
    requestRaw: string;
    requestReadable: string;
    view: TauriTavernExchangeView;
    promptSources: TauriTavernPromptSource[];
    toolSources: TauriTavernToolSource[];
    promptNames: Record<string, string>;
    chatHistory: { included: number; candidates: number };
    assemblyError: string | null;
    mcpDiagnostics: { code: string; message: string }[];
};

type TauriTavernWorldInfoEntryRef = {
    world: string;
    uid: string | number;
};

type TauriTavernWorldInfoActivationPosition =
    | 'before'
    | 'after'
    | 'an_top'
    | 'an_bottom'
    | 'depth'
    | 'em_top'
    | 'em_bottom'
    | 'outlet';

type TauriTavernWorldInfoActivationEntry = {
    world: string;
    uid: string | number;
    displayName: string;
    constant: boolean;
    position?: TauriTavernWorldInfoActivationPosition;
};

type TauriTavernWorldInfoActivationBatch = {
    timestampMs: number;
    trigger: string;
    entries: TauriTavernWorldInfoActivationEntry[];
};

type TauriTavernChatRef =
    | { kind: 'character'; characterId: string; fileName: string }
    | { kind: 'group'; chatId: string };

type TauriTavernChatSummary = {
    character_name: string;
    file_name: string;
    file_size: number;
    message_count: number;
    preview: string;
    date: number;
    chat_id: string | null;
    chat_metadata?: unknown | null;
};

type TauriTavernChatHistoryPage = {
    startIndex: number;
    totalCount: number;
    messages: ChatMessage[];
    cursor: any;
    hasMoreBefore: boolean;
};

type TauriTavernChatWindowInfo = {
    mode: 'off';
    chatKind: TauriTavernChatRef['kind'];
    chatRef: TauriTavernChatRef;
    totalCount: number;
    windowStartIndex: number;
    windowLength: number;
};

type TauriTavernChatMessageSearchFilters = {
    role?: 'user' | 'assistant' | 'system' | 'tool';
    startIndex?: number;
    endIndex?: number;
    scanLimit?: number;
};

type TauriTavernChatMessageSearchHit = {
    index: number;
    score: number;
    snippet: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    text: string;
};

type TauriTavernChatHandle = {
    ref: TauriTavernChatRef;
    summary: (options?: { includeMetadata?: boolean }) => Promise<TauriTavernChatSummary>;
    stableId: () => Promise<string>;
    searchMessages: (options: {
        query: string;
        limit?: number;
        filters?: TauriTavernChatMessageSearchFilters;
    }) => Promise<TauriTavernChatMessageSearchHit[]>;
    metadata: {
        get: () => Promise<ChatMetadata>;
        setExtension: (options: { namespace: string; value: unknown }) => Promise<void>;
    };
    store: {
        getJson: (options: { namespace: string; key: string }) => Promise<unknown>;
        setJson: (options: { namespace: string; key: string; value: unknown }) => Promise<void>;
        updateJson: (options: { namespace: string; key: string; value: unknown }) => Promise<void>;
        updateJSON: (options: { namespace: string; key: string; value: unknown }) => Promise<void>;
        renameKey: (options: { namespace: string; key: string; newKey: string }) => Promise<void>;
        deleteJson: (options: { namespace: string; key: string }) => Promise<void>;
        listKeys: (options: { namespace: string }) => Promise<string[]>;
    };
    locate: {
        findLastMessage: (query?: unknown) => Promise<{ index: number; message: ChatMessage } | null>;
    };
    history: {
        tail: (options: { limit: number }) => Promise<TauriTavernChatHistoryPage>;
        before: (
            page: TauriTavernChatHistoryPage,
            options: { limit: number },
        ) => Promise<TauriTavernChatHistoryPage>;
        beforePages: (
            page: TauriTavernChatHistoryPage,
            options: { limit: number; pages: number },
        ) => Promise<TauriTavernChatHistoryPage[]>;
    };
};
