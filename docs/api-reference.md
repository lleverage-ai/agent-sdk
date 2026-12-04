# API Reference

Complete API documentation for `@lleverage-ai/agent-sdk`.

## Agent Creation

| Function | Description |
|----------|-------------|
| `createAgent(options)` | Create a new agent instance |
| `createSubagent(options)` | Define a subagent for task delegation |
| `createProductionAgent(options)` | Create agent with production security and observability |

### createAgent

```typescript
const agent = createAgent({
  // Required
  model: LanguageModel,

  // Optional
  systemPrompt?: string,
  maxSteps?: number,
  tools?: Record<string, Tool>,
  plugins?: Plugin[],
  hooks?: AgentHooks,
  middleware?: Middleware[],
  backend?: Backend,              // FilesystemBackend or StateBackend
  checkpointer?: Checkpointer,
  contextManager?: ContextManager,
  subagents?: Subagent[],
  taskStore?: TaskStore,
  disabledCoreTools?: string[],
  allowedTools?: string[],
  pluginLoading?: "eager" | "proxy",
  mcpManager?: MCPManager,
  mcpEagerLoad?: boolean,
  toolSearch?: ToolSearchOptions,
  transformToolError?: (error: unknown, ctx: { toolName: string }) => unknown,
  wrapToolCall?: (call: ToolCallWrapperCall, run: () => Promise<unknown>) => Promise<unknown>,
  repairDiscoveredToolCalls?: boolean, // default true
});
```

### Agent Methods

```typescript
// Generate a response
const result = await agent.generate({
  prompt?: string,
  messages?: Message[],
  threadId?: string,
  tools?: Record<string, Tool>,
  shouldStopAfterStep?: () => boolean, // cooperative pause at a step boundary
  // Experimental: user messages that arrive while the run works
  pendingUserInput?: () => Promise<PendingUserMessage[]>,
  onPendingUserInputCommitted?: (
    ids: string[],
    commit: { alreadyCommitted: string[] },
  ) => void | Promise<void>,
});
// Every mode saves the thread's checkpoint once, when the call returns normally.

// Stream a response (AsyncIterator)
for await (const part of agent.stream(options)) {
  // Handle stream parts
}

// Stream response (for API routes; tools get a StreamingContext)
const response = agent.streamDataResponse(options);

// Raw AI SDK stream
const stream = await agent.streamRaw(options);

// Make the next call for a thread reload its checkpoint from the checkpointer
// (restores todos/files and fires PostCheckpointLoad again). No-op without a
// checkpointer.
agent.invalidateCheckpoint(threadId);

// Execute a single registered tool (core, direct, runtime, deferred plugin, or
// external MCP) through the merged tool pipeline as a nested proxied call.
const nestedResult = await agent.executeNestedToolCall({
  canonicalToolName: "tables__create_record",
  input: { table: "leads" },
  toolCallId: `${outerToolCallId}:cm:1`,
  parentToolCallId: outerToolCallId,
  signal,
  onBeforeExecute: async ({ canonicalToolName, input }) => {
    // Runs after workflow gate, PreToolUse hooks, schema validation, and permissions pass
  },
});
// nestedResult:
//   | { status: "completed"; output: unknown; toolCallId: string; canonicalToolName: string }
//   | { status: "interrupted"; interruptData: unknown; interruptType?: string; toolCallId: string; canonicalToolName: string }
//   | { status: "error"; error: unknown; denied?: boolean; toolCallId: string; canonicalToolName: string }
```

### Pending user input between steps

`pendingUserInput` lets a host hand a running generation the messages a user
sent while it works (`generate()`, `stream()`, `streamRaw()` and
`streamDataResponse()`):

```typescript
interface PendingUserMessage {
  id: string;               // stable host id, for example the queued draft's id
  message: UserModelMessage; // text, image and file parts
}

interface PendingUserInputCommit {
  alreadyCommitted: string[]; // skipped: an earlier attempt or run committed them
}

const stream = await agent.stream({
  threadId,
  prompt,
  pendingUserInput: async () => queue.pending(),
  onPendingUserInputCommitted: async (ids, { alreadyCommitted }) => {
    await queue.markDelivered(ids); // delivered by this run, in order
    await queue.release(alreadyCommitted); // already in the conversation
  },
});
```

- It is read before every tool-loop step after the first, once all of the
  previous step's tool results are in. The messages are appended after those
  results, as user messages, and stay in every later step.
- It is never read for the first step or for a provider retry: a retry sends
  exactly the request it retries.
- Return everything still pending. An id the SDK already delivered, or one
  already in the conversation (a resumed run), is not delivered again. Ids
  skipped because they were already in the conversation are reported in
  `commit.alreadyCommitted`, in a call of their own with `ids` empty, when
  they are read.
- A run that ends without another step doesn't read it, so input that arrives
  during the final reply stays with the host (for example for a follow-up run).
- Context log mode: each message is screened by the PreGenerate hooks and
  committed as a `user` entry keyed `steer:<id>` before the request carrying
  it is sent; a compaction in the same step keeps it after the compacted
  context. `onPendingUserInputCommitted` runs after that commit and is
  awaited before the request is dispatched. A later run recognises an id
  while its entry is on the path; once a compaction has summarised it, the
  host must already have processed the commit.
- Outside log mode: the message is appended to the tracked transcript (so the
  checkpoint saved at the end of the run includes it), tagged with its id under
  `providerOptions.agentSdk.pendingUserInputId`, and the callback runs after
  the append, awaited before the model call. A retry or fallback attempt of
  the run starts again from the checkpoint with the delivered messages
  appended. PreGenerate hooks don't see it.
- The callback reports each id once per attempt; errors it throws are ignored.

## Tools

| Function | Description |
|----------|-------------|
| `createCoreTools(options)` | Create all core tools |
| `createFilesystemTools(backend)` | Create filesystem tools only |
| `createBashTool(options)` | Create shell execution tool |
| `createTaskTool(options)` | Create subagent delegation tool |
| `createSearchToolsTool(options)` | Create MCP tool search |
| `createCallToolTool(options)` | Create proxy tool invoker |
| `suggestNearMissTools(mcpManager, toolName)` | Closest discoverable names for an unknown tool (max `NEAR_MISS_SUGGESTION_LIMIT`) |

### Core Tools

```typescript
import { createCoreTools, FilesystemBackend } from "@lleverage-ai/agent-sdk";

const backend = new FilesystemBackend({
  rootDir: "/project",
  enableBash: true, // Enable bash tool
});

const { tools } = createCoreTools({
  backend,
  state,
  disabled: ["bash"], // Optionally disable specific tools
});
```

**Available core tools:**
- `read` — Read file contents
- `write` — Write file contents
- `edit` — Edit file with find/replace
- `glob` — Find files by pattern
- `grep` — Search file contents
- `todo_write` — Manage task list
- `bash` — Execute shell commands (requires backend with `enableBash: true`)
- `search_tools` — Search available tools (when enabled)
- `call_tool` — Invoke proxied/deferred qualified tools (inline plugin or external MCP)

## Plugins

| Function | Description |
|----------|-------------|
| `definePlugin(options)` | Define a plugin |
| `defineSkill(options)` | Define a skill with tool guidance |

### definePlugin

```typescript
const plugin = definePlugin({
  name: string,
  description?: string,
  tools?: Record<string, Tool>,
  skills?: Skill[],
  hooks?: PluginHooks,
  mcpServer?: MCPServerConfig,
  setup?: (agent: Agent) => Promise<void>,
});
```

#### Streaming-aware plugin tools

`tools` may be a function of `StreamingContext`. It receives the request's
writer: the one `streamDataResponse()` creates, or the one a caller passes as
`GenerateOptions.streamingContext` to `generate()`, `stream()` or
`streamRaw()`. `ctx.writer` is `null` when the request
has neither. Any object with `write()` (a `StreamingWriter`) is accepted.

```typescript
const plugin = definePlugin({
  name: "widgets",
  tools: (ctx) => ({
    show: tool({
      inputSchema: z.object({ label: z.string() }),
      execute: async ({ label }) => {
        ctx.writer?.write({ type: "data-widget", data: { label } });
        return "shown";
      },
    }),
  }),
});

for await (const part of agent.stream({
  prompt,
  streamingContext: { writer: { write: (chunk) => emitToClient(chunk) } },
})) { /* ... */ }
```

The same context reaches every tool as
`ExtendedToolExecutionOptions.streamingContext`, `call_tool` for deferred
plugins, and subagents registered with `streaming: true`. Subagents without
`streaming: true` never receive the parent's writer.

### defineSkill

```typescript
const skill = defineSkill({
  name: string,
  description: string,
  instructions: string,
  tools?: Record<string, Tool>,
});
```

## Backends

| Class | Description |
|-------|-------------|
| `FilesystemBackend` | File operations with optional shell execution |
| `StateBackend` | In-memory filesystem (no shell execution) |
| `CompositeBackend` | Route operations to multiple backends |

### FilesystemBackend

```typescript
const backend = new FilesystemBackend({
  rootDir: string,
  allowedPaths?: string[],
  maxFileSize?: number,
  followSymlinks?: boolean,
  encoding?: string,
  // Shell execution options
  enableBash?: boolean,          // Enable execute() method
  timeout?: number,              // Command timeout in ms
  maxOutputSize?: number,        // Max stdout/stderr size
  blockedCommands?: (string | RegExp)[],
  allowedCommands?: (string | RegExp)[],
  allowDangerous?: boolean,
  shell?: string,
  env?: Record<string, string>,
});

// Check for execute capability
import { hasExecuteCapability } from "@lleverage-ai/agent-sdk";
if (hasExecuteCapability(backend)) {
  const result = await backend.execute("npm test");
}
```

## Middleware

| Function | Description |
|----------|-------------|
| `createLoggingMiddleware()` | Log requests and responses |
| `createCacheMiddleware()` | Cache responses |
| `createRetryMiddleware()` | Retry failed requests |
| `createCircuitBreakerMiddleware()` | Circuit breaker pattern |
| `createGuardrailsMiddleware()` | Content filtering |
| `createContentFilterMiddleware()` | Message length/count limits |
| `createRateLimitMiddleware()` | Rate limiting |
| `composeMiddleware()` | Combine multiple middleware |

## Hooks

| Function | Description |
|----------|-------------|
| `createRetryHooks()` | Automatic retries with backoff |
| `createRateLimitHooks()` | Rate limiting |
| `createLoggingHooks()` | Structured logging |
| `createGuardrailsHooks()` | Content guardrails |
| `createSecretsFilterHooks()` | Secrets redaction |
| `createCacheHooks()` | Response caching |
| `createObservabilityEventHooks()` | Observability events |
| `chainPostToolUseHooks(callbacks)` | Compose `PostToolUse` transforms so each sees the previous `updatedResult`; register the result once |

### Hook Types

```typescript
interface AgentHooks {
  PreGenerate?: PreGenerateHook[];
  PostGenerate?: PostGenerateHook[];
  PostGenerateFailure?: PostGenerateFailureHook[];
  PreToolUse?: PreToolUseHookConfig[];
  PostToolUse?: PostToolUseHookConfig[];
  PostToolUseFailure?: PostToolUseFailureHookConfig[];
  MCPConnectionFailed?: MCPConnectionFailedHook[];
  MCPConnectionRestored?: MCPConnectionRestoredHook[];
  PreCompact?: PreCompactHook[];
  PostCompact?: PostCompactHook[];
  PostCheckpointLoad?: PostCheckpointLoadHook[];
}
```

`PostCheckpointLoad` receives `PostCheckpointLoadInput` (`thread_id`, `step`,
`messages`, `metadata`, `has_pending_interrupt`) after a thread is restored and
before the compaction check. It fires on the first load of a thread and again
after `invalidateCheckpoint(threadId)`. See
[Persistence](./persistence.md#checkpoint-hooks).

#### Tool Hook Scope & Nested Calls

Tool hooks (`PreToolUse`, `PostToolUse`, `PostToolUseFailure`) default to
`scope: "all"`, running on both top-level model calls and nested proxied calls
dispatched via `agent.executeNestedToolCall()`. Set `scope: "outer-only"` on a
`HookMatcher`, `ToolHookEntry`, `createToolHook(cb, { scope: "outer-only" })`,
or middleware tool hook when a hook should only run on outer top-level calls
(for example outer output capping or outer execution markers). Hooks that run
during nested calls receive `context.isNestedCall === true` and
`context.parentToolCallId` when supplied. Inner tool calls to
`options.interrupt(data)` throw `CodeModeInnerInterruptSignal`, which
`executeNestedToolCall()` catches into `{ status: "interrupted", ... }` without
firing `PostToolUseFailure` or escaping into the outer turn loop.

### Per-call wrapper

`wrapToolCall(call, run)` wraps every tool call outside the hooks. The SDK calls
it synchronously as soon as the AI SDK calls a tool's `execute()`, before the
workflow gate, `PreToolUse` hooks, permission checks and the tool body, with
`call.toolName`, `call.toolCallId` (the hooks' `toolUseId`) and `call.input`
(before any hook rewrites it). `run()` runs the rest of the pipeline once and
settles with the call's result or its rejection, unchanged. Calls reach the
wrapper in the order the AI SDK starts them, however long a hook takes, so a
host can keep its own order, for example making a same-step `read` wait for
the `bash` sent before it:

```typescript
let tail: Promise<unknown> = Promise.resolve();
const agent = createAgent({
  model,
  wrapToolCall: (_call, run) => {
    const result = tail.then(run, run); // one call at a time, in call order
    tail = result.catch(() => undefined);
    return result;
  },
});
```

A host may hold a call before calling `run()`. If the generation's signal or
the call's abort signal is aborted by then, `run()` rejects with the abort
reason and the call never starts, with or without a workflow gate.

Rethrow what `run()` rejects with, so interrupts (`InterruptSignal`) still end
the step and `transformToolError` still applies; a `finally` in the wrapper
runs for every call, interrupted or not. It applies to the tools every
generation mode hands the AI SDK and to independent `executeNestedToolCall()`
invocations, not to `getActiveTools()` or direct calls, and subagents don't
inherit it. When a nested call runs from inside an outer call that already holds
the same `wrapToolCall` instance, the SDK executes the descendant under its
ancestor's ownership without re-entering the wrapper so serialising queues do
not deadlock.

## Checkpointing

| Class | Description |
|-------|-------------|
| `MemorySaver` | In-memory checkpoints |
| `FileSaver` | File-based checkpoints |

### Checkpointer Interface

```typescript
interface Checkpointer {
  save(checkpoint: Checkpoint): Promise<void>;
  load(threadId: string): Promise<Checkpoint | null>;
  list(): Promise<string[]>;
  delete(threadId: string): Promise<void>;
}
```

## Memory

| Class | Description |
|-------|-------------|
| `FilesystemMemoryStore` | Persistent memory storage |
| `InMemoryMemoryStore` | In-memory storage |

### MemoryStore Interface

```typescript
interface MemoryStore {
  save(document: MemoryDocument): Promise<void>;
  load(id: string): Promise<MemoryDocument | null>;
  query(filter: MemoryFilter): Promise<MemoryDocument[]>;
  delete(id: string): Promise<void>;
  list(): Promise<string[]>;
}
```

## Context Management

| Function | Description |
|----------|-------------|
| `createContextManager()` | Create context manager |
| `createApproximateTokenCounter()` | Approximate token counting |
| `createCustomTokenCounter()` | Custom tokenizer |

### ContextManager

```typescript
const contextManager = createContextManager({
  maxTokens: number,
  policy?: CompactionPolicy,
  summarization?: SummarizationOptions,
  scheduler?: SchedulerOptions,
  tokenCounter?: TokenCounter,
  summarizer?: SummaryExecutor,          // isolated summary generation
  commitCompaction?: (result) => Promise<void>, // awaited durable write
});

// Methods
contextManager.getBudget(messages: ModelMessage[]): TokenBudget;
contextManager.updateUsage?.(usage, context?: UsageUpdateContext): void;
contextManager.getUsageAnchor?.(): UsageAnchor | null;
contextManager.pinMessage(index: number, reason?: string): void;
contextManager.unpinMessage(index: number): void;
contextManager.isPinned(index: number): boolean;
```

`TokenBudget` includes `effectiveMaxTokens`, `outputReserveTokens`, and `state` so hosts can
surface context pressure before hard failures. `CompactionPolicy` also supports
`outputReserveTokens`, `maxConsecutiveFailures`, and `failureCooldownMs`.

`UsageUpdateContext.messages` identifies the tracked request input before output
is appended. `UsageAnchor` contains `inputTokens`, `estimatedInputTokens`,
`messageCount`, `staleSteps` and `recordedAt`; `getUsageAnchor()` returns a copy.
Anchoring validates input usage and the prefix's counter estimate, tolerates one
missing-usage boundary and resets after successful compaction. It does not prove
prefix content identity. Legacy one-argument seeding remains supported.

`SUMMARY_TOOL_RESULT_MAX_CHARS` is 4,000: the per-result summary payload bound,
excluding the tool/call-ID header and truncation marker. See
[provider anchors and summary content](./context-compaction.md#provider-usage-anchors)
for timing, fallback and host-retention boundaries.

## Owned tasks

`AgentOptions.ownedTaskPolicy` accepts `OwnedTaskPolicy` (required cancellation
grace, optional delegation/drain durations and replay budget).
`ownedTaskCallbacks` accepts `OwnedTaskCallbacks` with synchronous admission and
non-blocking unresolved-work notification. Callback identities/reports use
`OwnedTaskIdentity` and `OwnedTaskUnresolvedReport`. Factories receive
`SubagentCreateContext.signal`. `includeGeneralPurposeSubagent` defaults to true.

| TaskManager method | Contract |
| --- | --- |
| `configureOwnedTasks(policy, callbacks?)` | Opt in once; omitted lifetime durations create no timer |
| `beginTaskScope(scope: OwnedTaskScope)` | Host run/attempt/signal; previous live work must be settled |
| `settleOwnedTasks(reason, reopen?)` | Cancel and prove settlement; reject unresolved cleanup |
| `releaseOwnedTaskResults()` | Drop final-run payloads, not live/quarantined ownership |
| `consumeTask(id)` | Synchronously claim one terminal background result |
| `hasBackgroundTasks()` | Exclude inline foreground results from automatic drain |

See [owned-task migration](./migration/owned-tasks.md). This is not a durable
scheduler or a replacement for host recovery, tenant limits or publication.

## Observability

| Function | Description |
|----------|-------------|
| `createLogger()` | Create structured logger |
| `createMetricsRegistry()` | Create metrics collector |
| `createTracer()` | Create distributed tracer |
| `createObservabilityPreset()` | One-line observability setup |
| `createObservabilityEventStore()` | Event store for hooks |

## Security

| Function | Description |
|----------|-------------|
| `applySecurityPolicy()` | Apply security preset |
| `getBackendOptionsForAcceptEdits()` | Backend options for acceptEdits mode |
| `createGuardrailsHooks()` | Input/output guardrails |
| `createSecretsFilterHooks()` | Secrets filtering |
| `resolveWorkflowExecutionGate()` | Validate opt-in host authorisation configuration |
| `authorizeWorkflowToolCall()` | Obtain an explicit host allow for a named execution boundary |

`AgentOptions.workflowExecutionGate` accepts `WorkflowExecutionGateOption`.
Its callback receives `WorkflowExecutionGateRequest` and returns
`WorkflowExecutionGateDecision`; optional input-free diagnostics use
`WorkflowExecutionGateReceipt`. Boundaries use `WorkflowExecutionGateStage`.
`WorkflowExecutionGateError` reports unavailable/invalid/timed-out decisions
classified by the exported `WorkflowExecutionGateCode` type;
`WORKFLOW_EXECUTION_GATE_CONTRACT_VERSION` is `1`, and
`DEFAULT_WORKFLOW_EXECUTION_GATE_TIMEOUT_MS` is `10000`.
See [the security guide](./security.md#host-owned-workflow-authorisation) for
ordering, cancellation and the gated legacy-resume restriction.

### Security Presets

```typescript
applySecurityPolicy(
  preset: "development" | "ci" | "production" | "readonly",
  options?: {
    permissionMode?: "acceptAll" | "acceptEdits" | "approval-required";
    blockShellFileOps?: boolean;
    backend?: FilesystemBackendOptions;
  }
);
```

## MCP

| Class/Function | Description |
|----------------|-------------|
| `MCPManager` | Manage MCP server connections |
| `pluginTools()` | Build qualified names for inline plugin tools |
| `pluginToolsFor()` | Build inline plugin tool names with property autocomplete |
| `mcpTools()` | Build qualified names for external MCP tools |
| `mcpToolsFor()` | Build external MCP tool names with property autocomplete |
| `toolsFromPlugin()` | Extract qualified tool names from plugin definitions |

### MCPManager

```typescript
const mcpManager = new MCPManager();

await mcpManager.connectServer({
  name: string,
  command?: string,
  args?: string[],
  env?: Record<string, string>,
  url?: string,
  headers?: Record<string, string>,
  type?: "stdio" | "http",
  allowedTools?: string[],
  validateInputs?: boolean,
  requireSchema?: boolean,
});

mcpManager.listTools(): Tool[];
mcpManager.disconnect(name: string): Promise<void>;
```

## Errors

| Class | Description |
|-------|-------------|
| `AgentError` | Base error class |
| `ModelError` | Model errors |
| `ToolExecutionError` | Tool failures |
| `TimeoutError` | Timeouts |
| `RateLimitError` | Rate limits |
| `ContextLengthError` | Context overflow |
| `ValidationError` | Validation failures |
| `MCPError` | MCP errors |
| `MCPInputValidationError` | MCP input validation |

### Error Utilities

```typescript
wrapError(error: unknown, context?: object): AgentError;
isRetryable(error: unknown): boolean;
getUserMessage(error: unknown): string;
createErrorHandler(handlers: ErrorHandlers): ErrorHandler;
```

## Graceful Degradation

| Function | Description |
|----------|-------------|
| `withFallback()` | Single fallback operation |
| `tryOperations()` | Try multiple operations |
| `createCircuitBreaker()` | Circuit breaker pattern |
| `retry()` | Simple retry |
| `retryWithBackoff()` | Exponential backoff |
| `retryIf()` | Conditional retry |

## Task Management

| Function | Description |
|----------|-------------|
| `listBackgroundTasks()` | List background tasks |
| `getBackgroundTask()` | Get task by ID |
| `clearCompletedTasks()` | Clear completed tasks |
| `recoverRunningTasks()` | Recover interrupted tasks |
| `recoverFailedTasks()` | Get failed tasks for retry |
| `cleanupStaleTasks()` | Remove old tasks |
| `updateBackgroundTask()` | Update task state |

### TaskStore

```typescript
interface TaskStore {
  save(task: BackgroundTask): Promise<void>;
  load(id: string): Promise<BackgroundTask | null>;
  list(filter?: TaskFilter): Promise<BackgroundTask[]>;
  delete(id: string): Promise<void>;
}
```

## Types

### Message

```typescript
interface Message {
  role: "user" | "assistant" | "system" | "tool";
  content: string | ContentPart[];
}

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; image: URL | string }
  | { type: "file"; data: string; mimeType: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: any }
  | { type: "tool-result"; toolCallId: string; toolName: string; output: any };
```

### GenerateResult

```typescript
interface GenerateResult {
  text: string;
  messages: Message[];
  finishReason: "stop" | "length" | "tool-calls" | "error";
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
}
```

### StreamPart

```typescript
type StreamPart =
  | { type: "text-delta"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: any }
  | { type: "tool-result"; toolCallId: string; toolName: string; output: any }
  | { type: "tool-error"; toolCallId: string; toolName: string; input?: any; error: unknown }
  | { type: "tool-output-denied"; toolCallId: string; toolName: string }
  | { type: "finish"; finishReason: string }
  | { type: "error"; error: Error };
```
