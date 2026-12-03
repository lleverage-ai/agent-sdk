/**
 * Core type definitions for the agent SDK.
 *
 * This module re-exports AI SDK types where possible and defines
 * agent-specific extensions for features like subagents, skills, and hooks.
 *
 * @packageDocumentation
 */

import type {
  CallSettings,
  LanguageModel,
  LanguageModelUsage,
  ModelMessage,
  Output,
  ProviderMetadata,
  streamText,
  TelemetryOptions,
  Tool,
  ToolExecutionOptions,
  ToolSet,
  UIDataTypes,
  UIMessage,
  UIMessageStreamWriter,
  UserModelMessage,
} from "ai";

import type { BackendProtocol } from "./backend.js";
import type { AgentState } from "./backends/state.js";
import type { BaseCheckpointSaver, Checkpoint, Interrupt } from "./checkpointer/types.js";
import type { DelegationStreamClaim } from "./context-log/delegation.js";
import type {
  ContextForkOrigin,
  ContextLogOptions,
  ContextLogStore,
  ContextPathRef,
  ContextProducer,
  ContextStreamRef,
} from "./context-log/types.js";

// =============================================================================
// Re-export AI SDK Types
// =============================================================================

/**
 * Re-export AI SDK message and tool types for convenience.
 * Users can import these directly from this package instead of 'ai'.
 */
export type {
  LanguageModel,
  LanguageModelUsage,
  ModelMessage,
  Tool,
  ToolExecutionOptions,
  ToolSet,
  UIMessage,
};

/**
 * Declares which typed content parts a language model can accept as input.
 *
 * The SDK uses these capabilities when projecting backend read results and
 * replayed messages. Omitted fields mean "unknown", so typed content is allowed
 * through and the provider remains responsible for validation.
 *
 * @category Types
 */
export interface ModelInputCapabilities {
  /**
   * Whether the model supports image inputs.
   *
   * Set to `false` to downgrade image read results to text fallbacks before
   * sending the request.
   *
   * @defaultValue undefined
   */
  imageInput?: boolean;

  /**
   * Whether the model supports file/document inputs.
   *
   * Set to `false` to downgrade file read results to text fallbacks before
   * sending the request.
   *
   * @defaultValue undefined
   */
  fileInput?: boolean;
}

/**
 * Resolver function that maps a model to its input capabilities.
 *
 * @param model - Active {@link LanguageModel} for the current request
 * @returns The {@link ModelInputCapabilities} for the model, or `undefined`
 * when capabilities are unknown
 *
 * @category Types
 */
export type ModelInputCapabilitiesResolverFn = (
  model: LanguageModel,
) => ModelInputCapabilities | undefined;

/**
 * Static or model-aware resolver for input capabilities.
 *
 * @category Types
 */
export type ModelInputCapabilitiesResolver =
  | ModelInputCapabilities
  | ModelInputCapabilitiesResolverFn;

// =============================================================================
// Tool Interrupt Types
// =============================================================================

/**
 * Function that tools can call to request an interrupt and wait for a response.
 *
 * When called, this function will either:
 * - Return immediately with the response (if resuming from a previous interrupt)
 * - Throw an InterruptSignal to pause execution (if first time)
 *
 * @example
 * ```typescript
 * const askUserTool = tool({
 *   description: "Ask the user a question",
 *   parameters: z.object({ question: z.string() }),
 *   execute: async ({ question }, options) => {
 *     // Get the interrupt function from extended options
 *     const { interrupt } = options as ExtendedToolExecutionOptions;
 *
 *     // Request interrupt - will either return response or throw
 *     const { answer } = await interrupt<
 *       { question: string },
 *       { answer: string }
 *     >({ question });
 *
 *     return { userSaid: answer };
 *   },
 * });
 * ```
 *
 * @category Types
 */
/**
 * Request an interrupt and wait for a response.
 *
 * @param request - Data to include in the interrupt (sent to the client)
 * @param options - Optional configuration for the interrupt
 * @returns Promise that resolves with the response when resumed
 */
export type InterruptFunction = <TRequest = unknown, TResponse = unknown>(
  request: TRequest,
  options?: {
    /** Custom interrupt type (default: "custom") */
    type?: string;
  },
) => Promise<TResponse>;

/**
 * Extended tool execution options that include interrupt capability.
 *
 * This extends the AI SDK's ToolExecutionOptions to add the `interrupt`
 * function for requesting user input during tool execution.
 *
 * @example
 * ```typescript
 * execute: async (input, options) => {
 *   const { interrupt } = options as ExtendedToolExecutionOptions;
 *
 *   if (needsConfirmation) {
 *     const { confirmed } = await interrupt<
 *       { message: string },
 *       { confirmed: boolean }
 *     >({ message: "Are you sure?" });
 *
 *     if (!confirmed) {
 *       return { cancelled: true };
 *     }
 *   }
 *
 *   return performAction(input);
 * }
 * ```
 *
 * @category Types
 */
export interface ExtendedToolExecutionOptions extends ToolExecutionOptions<unknown> {
  /**
   * Function to request an interrupt during tool execution.
   * Available when the agent has a checkpointer configured.
   */
  interrupt: InterruptFunction;

  /**
   * Stop the current generation after this tool step completes.
   *
   * Unlike {@link ExtendedToolExecutionOptions.interrupt}, this does not create
   * resumable state or request user input; the turn simply ends once the
   * current step's tool results are recorded, and any pending background-task
   * follow-up loop is skipped. Use it for terminal presentation tools (for
   * example rendering a set of buttons) whose result completes the turn and
   * where another model call would only produce redundant text.
   *
   * Always available when the tool runs inside an agent generation.
   */
  stop?: () => void;

  /**
   * Task manager for background task tracking.
   * Available when running within an agent context.
   * Used by bash tool for run_in_background support.
   */
  taskManager?: import("./task-manager.js").TaskManager;

  /**
   * The request's streaming context, when the generation has one: supplied by
   * `streamDataResponse()` or by the caller through
   * {@link GenerateOptions.streamingContext}. Lets a tool that is not created
   * by a plugin factory reach the same writer plugin tools receive as `ctx`.
   * Absent when the generation has no streaming context.
   */
  streamingContext?: StreamingContext;
}

/**
 * Transform applied to tool failures before the AI SDK records them.
 *
 * Receives the original error thrown by a tool's `execute()` (or, for tool
 * calls that fail before execution, the AI SDK's `NoSuchToolError` /
 * `InvalidToolInputError`) and returns the value that should be fed to the
 * model in the next step and persisted in checkpoints. The original error is
 * still available in-process for logging.
 *
 * @param error - The original tool failure
 * @param context - The tool the failure belongs to
 * @returns The sanitised error (or any value) to surface to the model
 *
 * @see {@link AgentOptions.transformToolError}
 * @category Types
 */
export type ToolErrorTransform = (error: unknown, context: { toolName: string }) => unknown;

/**
 * One tool call as {@link AgentOptions.wrapToolCall} sees it.
 *
 * @see {@link ToolCallWrapper}
 * @category Types
 */
export interface ToolCallWrapperCall {
  /** The name the model called the tool by (for proxied tools, `call_tool`). */
  toolName: string;
  /** The AI SDK's ID for this call, the same `toolUseId` the tool hooks receive. */
  toolCallId: string;
  /** The call's input, before any `PreToolUse` hook rewrites it. */
  input: unknown;
}

/**
 * Per-call wrapper around the rest of the tool pipeline.
 *
 * Called once per tool call, synchronously, as soon as the AI SDK calls the
 * tool's `execute()`, before the workflow gate, every `PreToolUse` hook,
 * permission checks and the tool itself. `run()` starts all of those and
 * settles with the call's result or rejection. Return what `run()` returns,
 * or a promise of it: the wrapper's result is the call's result.
 *
 * Call `run()` once. Further calls return the same promise, so the tool body
 * never runs twice. A wrapper that never calls `run()` never runs the tool.
 * If the generation's signal or the call's abort signal was aborted by the
 * time `run()` is called, it rejects with the abort reason and nothing inside
 * the wrapper runs, so a call cancelled while the host held it can't start.
 *
 * `run()` rejects with whatever the inner layers throw, `InterruptSignal`
 * included, unchanged; rethrow it (for example from a `try`/`finally`) so the
 * SDK can turn an interrupt into its placeholder result.
 *
 * @param call - The tool call being executed
 * @param run - Runs the rest of the pipeline for this call
 * @returns The call's result
 *
 * @see {@link AgentOptions.wrapToolCall}
 * @category Types
 */
export type ToolCallWrapper = (
  call: ToolCallWrapperCall,
  run: () => Promise<unknown>,
) => Promise<unknown>;

// =============================================================================
// Streaming Types
// =============================================================================

/**
 * The part of a UI message stream writer that tools and the SDK use.
 *
 * Every `UIMessageStreamWriter` satisfies this, and so does any host-owned
 * sink that accepts UI message chunks; the SDK only ever calls `write` on a
 * {@link StreamingContext} writer.
 *
 * @category Types
 */
export type StreamingWriter = Pick<UIMessageStreamWriter, "write">;

/**
 * Metadata identifying the source of streamed data.
 *
 * Used to identify which agent or subagent produced data in multi-agent
 * streaming scenarios, similar to LangGraph's namespace pattern.
 *
 * @category Types
 */
export interface StreamingMetadata {
  /** The type of agent (e.g., "ui-builder", "researcher") */
  agentType: string;
  /** Unique identifier for this agent instance */
  agentId: string;
  /** Parent agent ID if this is a subagent */
  parentAgentId?: string;
}

/**
 * Context for streaming data from tools to the client.
 *
 * This is passed to streaming-aware tools created via function-based plugin tools.
 * Tools can use `writer.write()` to send custom data parts to the client
 * incrementally during execution.
 *
 * @example
 * ```typescript
 * const plugin = definePlugin({
 *   name: "my-plugin",
 *   tools: (ctx) => ({
 *     myTool: tool({
 *       description: "Streams data",
 *       inputSchema: z.object({ data: z.string() }),
 *       execute: async ({ data }) => {
 *         if (ctx.writer) {
 *           // Write custom data parts to the stream
 *           ctx.writer.write({
 *             type: "data",
 *             data: { progress: 50 },
 *           });
 *         }
 *         return { success: true };
 *       },
 *     }),
 *   }),
 * });
 * ```
 *
 * @category Types
 */
export interface StreamingContext {
  /**
   * Writer for sending custom data parts to the client.
   *
   * Supplied by `streamDataResponse()` from its own UI message stream, or by
   * the caller through {@link GenerateOptions.streamingContext} for any other
   * generation mode. `null` when neither provided one.
   */
  writer: StreamingWriter | null;

  /**
   * Metadata identifying the source of streamed data.
   * Automatically included when streaming from subagents.
   */
  metadata?: StreamingMetadata;
}

/**
 * Factory function for creating streaming-aware tools.
 *
 * This allows plugins to create tools that can access the streaming context
 * and send incremental data to the client via `ctx.writer`.
 *
 * @example
 * ```typescript
 * const streamingTools: StreamingToolsFactory = (ctx) => ({
 *   renderUI: tool({
 *     description: "Renders UI with streaming updates",
 *     inputSchema: z.object({ tree: UITreeSchema }),
 *     execute: async ({ tree }) => {
 *       if (ctx.writer) {
 *         ctx.writer.write({ type: "data", value: { type: "ui-patch", op: "set", path: "/root", value: tree.root } });
 *       }
 *       return { success: true };
 *     },
 *   }),
 * });
 * ```
 *
 * @category Types
 */
export type StreamingToolsFactory = (ctx: StreamingContext) => ToolSet;

// =============================================================================
// Backend Types
// =============================================================================

/**
 * Factory function for creating backends lazily.
 *
 * Backends can be provided as an instance or as a factory function.
 * Factory functions receive the agent state and return a backend instance,
 * allowing backends to be initialized with the shared state.
 *
 * @example
 * ```typescript
 * // Direct instance
 * const agent = createAgent({
 *   model,
 *   backend: new FilesystemBackend({ rootDir: process.cwd() }),
 * });
 *
 * // Factory function (receives shared state)
 * const agent = createAgent({
 *   model,
 *   backend: (state) => new StateBackend(state),
 * });
 * ```
 *
 * @category Backend
 */
export type BackendFactory = (state: AgentState) => BackendProtocol;

// =============================================================================
// Agent-Specific Data Types for Streaming
// =============================================================================

/**
 * Custom data types for agent-specific streaming events.
 * These extend AI SDK's UIDataTypes to add subagent, progress, and other events.
 *
 * @category Types
 */
export interface AgentDataTypes extends UIDataTypes {
  /** Emitted when a subagent is spawned */
  "subagent-spawn": {
    agentId: string;
    type: string;
    prompt: string;
    parentToolUseId: string;
  };
  /** Emitted when a subagent completes */
  "subagent-complete": {
    agentId: string;
    summary: string;
    duration: number;
  };
  /** Progress updates during agent execution */
  "agent-progress": {
    message: string;
    percent?: number;
  };
  /** Emitted when context compaction occurs */
  "context-compaction": {
    tokensBefore: number;
    tokensAfter: number;
    summary: string;
  };
  /** Emitted when a skill is loaded */
  "skill-loaded": {
    skillName: string;
    prompt: string;
  };
}

/**
 * Agent-specific UIMessage type with custom data types.
 *
 * @category Types
 */
export type AgentUIMessage = UIMessage<AgentDataTypes>;

/**
 * Tool boundary at which the host authorises execution.
 * @category Security
 */
export type WorkflowExecutionGateStage = "pre-hook" | "transformed-input" | "proxy-target";

/**
 * Host authorisation request for one tool execution boundary.
 * @category Security
 */
export interface WorkflowExecutionGateRequest {
  /** Registered tool name, or the resolved `call_tool` proxy target. */
  toolName: string;
  /** Input being authorised at this boundary. */
  toolInput: unknown;
  /** Original model tool-call identity, including repaired calls. */
  toolCallId: string;
  /** Request thread identity, or "default" when none was supplied. */
  sessionId: string;
  /** Boundary which caused this authority lookup. */
  stage: WorkflowExecutionGateStage;
  /** Composed run/tool-call signal; also aborted on lookup timeout. */
  signal: AbortSignal;
}

/**
 * Explicit host decision; anything else fails closed.
 * @category Security
 */
export type WorkflowExecutionGateDecision =
  | { decision: "allow" }
  | { decision: "deny"; reason?: string };

/**
 * Input-free diagnostic receipt for a gate decision.
 * @category Security
 */
export interface WorkflowExecutionGateReceipt {
  /** Registered tool or resolved proxy target name. */
  toolName: string;
  /** Original model tool-call identity. */
  toolCallId: string;
  /** Request thread identity. */
  sessionId: string;
  /** Boundary being authorised. */
  stage: WorkflowExecutionGateStage;
  /** Whether a trusted allow/deny decision was obtained or execution cancelled. */
  outcome: "allow" | "deny" | "unavailable" | "cancelled";
  /** Specific decision or failure classification. */
  code: "allowed" | "denied" | "unavailable" | "invalid" | "timeout" | "cancelled";
  /** Time spent obtaining the decision, in milliseconds. */
  durationMs: number;
}

/**
 * Opt-in host authorisation checked before tool hooks, permissions and execution.
 *
 * @example
 * ```typescript
 * const gate: WorkflowExecutionGateOption = {
 *   version: 1,
 *   authorize: ({ toolName }) =>
 *     toolName === "read" ? { decision: "allow" } : { decision: "deny" },
 * };
 * ```
 * @category Security
 */
export interface WorkflowExecutionGateOption {
  /** Contract version; unsupported versions fail agent construction. */
  version: 1;
  /** Only an explicit allow continues execution; lookup failure never allows. */
  authorize: (
    request: WorkflowExecutionGateRequest,
  ) => WorkflowExecutionGateDecision | Promise<WorkflowExecutionGateDecision>;
  /** Lookup deadline in milliseconds. @defaultValue 10000 */
  timeoutMs?: number;
  /** Optional host run signal, combined with each tool call's abort signal. */
  signal?: AbortSignal;
  /** Optional diagnostic sink; not awaited, and throws/rejections do not change enforcement. */
  onDecision?: (receipt: WorkflowExecutionGateReceipt) => void | Promise<void>;
}

// =============================================================================
// Agent Configuration
// =============================================================================

/**
 * Configuration options for creating an agent.
 *
 * @example
 * ```typescript
 * const agent = createAgent({
 *   model: anthropic("claude-sonnet-4-20250514"),
 *   systemPrompt: "You are a helpful assistant.",
 *   tools: {
 *     weather: tool({
 *       description: "Get weather",
 *       inputSchema: z.object({ city: z.string() }),
 *       execute: async ({ city }) => `Weather in ${city}: sunny`,
 *     }),
 *   },
 * });
 * ```
 *
 * @category Agent
 */
export interface AgentOptions {
  /** The AI model to use for generation */
  model: LanguageModel;

  /**
   * Optional boundary transform for tool failures.
   *
   * When a tool's `execute()` rejects, or a tool call fails before execution
   * (unknown tool name, invalid input), the AI SDK converts the error into a
   * tool-error result whose message is fed to the model on the next step and
   * stored in checkpoints. This hook runs first, so consumers can apply their
   * own sanitisation policy (strip stack traces, internal hostnames, secrets)
   * without losing the original in-process cause for logging.
   *
   * The returned value replaces the error. Return the input unchanged to keep
   * the default behaviour for a given tool.
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   transformToolError: (error, { toolName }) => {
   *     logger.error("tool failed", { toolName, error });
   *     return new Error(`Tool '${toolName}' failed. Please try a different approach.`);
   *   },
   * });
   * ```
   *
   * @defaultValue undefined (errors are surfaced unchanged)
   */
  transformToolError?: ToolErrorTransform;

  /**
   * Optional per-call wrapper around the rest of the tool pipeline.
   *
   * The SDK calls it once for every tool call in a generation, synchronously,
   * as soon as the AI SDK calls the tool's `execute()` and before the workflow
   * gate, `PreToolUse` hooks, permission checks or the tool's own body run.
   * Calls therefore reach the wrapper in the order the AI SDK starts them,
   * however long their hooks take. A host can use that to keep its own
   * per-call order, such as running a step's sandbox calls in the order the
   * model sent them, or to hold a resource for the whole call.
   *
   * The wrapper must call `run()` and return its result. A call whose
   * generation or own abort signal is cancelled before `run()` is called
   * rejects without starting. `run()` rejects with whatever the inner layers
   * throw, `InterruptSignal` included, unchanged, so
   * a `finally` in the wrapper always runs; rethrow the rejection so the SDK's
   * interrupt and `transformToolError` handling still apply.
   *
   * Applies to the tool set every generation mode hands the AI SDK (including
   * `task`, `task_output`, `call_tool` and MCP tools), not to tools called
   * directly or through `getActiveTools()`. Subagents don't inherit it.
   *
   * @example
   * ```typescript
   * let tail: Promise<unknown> = Promise.resolve();
   * const agent = createAgent({
   *   model,
   *   // Run tool calls one at a time, in the order the AI SDK started them.
   *   wrapToolCall: (_call, run) => {
   *     const result = tail.then(run, run);
   *     tail = result.catch(() => undefined);
   *     return result;
   *   },
   * });
   * ```
   *
   * @defaultValue undefined (the tool set is unchanged)
   * @see {@link ToolCallWrapper}
   */
  wrapToolCall?: ToolCallWrapper;

  /**
   * Optional fail-closed host authorisation before any tool hook, permission
   * callback, proxy dispatch or tool body, including the AI SDK's earlier
   * `needsApproval` callback. Rechecks authority at execution, hook-transformed
   * inputs and `call_tool` targets. Denial, unavailable/malformed decisions, timeouts
   * and cancellation block protected work. Tools without host execution or with
   * AI SDK input lifecycle callbacks are rejected before model execution.
   * This is not a sandbox for arbitrary
   * code invoked directly outside the generation tool pipeline. `createSubagent`
   * inherits the gate unless explicitly overridden (`undefined` still inherits).
   * Independent custom factories must configure their own child's gate, as must
   * agent-teams teammates via `TeammateDefinition.agentOptions`. Gated agents
   * cannot use `resume()` / `resumeDataResponse()`, which execute raw tools;
   * supply host-resolved tool results through `generate()` / `stream()` instead.
   *
   * @defaultValue undefined (existing hook and permission semantics)
   * @see {@link WorkflowExecutionGateOption}
   */
  workflowExecutionGate?: WorkflowExecutionGateOption;

  /**
   * Whether to re-route direct calls to discoverable proxy tools through
   * `call_tool`.
   *
   * When `pluginLoading` defers tools behind `search_tools` / `call_tool`, models
   * sometimes emit the deferred tool's qualified name directly instead of
   * calling `call_tool`. By default the SDK repairs such calls (via the AI
   * SDK's `repairToolCall` hook) into an equivalent `call_tool` invocation so
   * they pass through the normal validation and approval pipeline instead of
   * failing with `NoSuchToolError`. Only exact, currently discoverable tool
   * names with object-shaped JSON input are repaired.
   *
   * Set to `false` to disable the repair and let the model see the original
   * unknown-tool error.
   *
   * @defaultValue true
   */
  repairDiscoveredToolCalls?: boolean;

  /**
   * Declares multimodal input support for the active model.
   *
   * Backends can return typed read results such as images, files, and rendered
   * pages. The SDK uses these capabilities to decide whether to pass those parts
   * through to the model or downgrade them to clear text fallbacks. Provide a
   * resolver when primary and fallback models have different capabilities.
   *
   * Omitted fields mean "unknown", so typed content is preserved.
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   modelCapabilities: { imageInput: true, fileInput: false },
   * });
   *
   * const agentWithResolver = createAgent({
   *   model: activeModel,
   *   fallbackModel,
   *   modelCapabilities: (model) =>
   *     model === fallbackModel
   *       ? { imageInput: false, fileInput: false }
   *       : { imageInput: true, fileInput: true },
   * });
   * ```
   *
   * @defaultValue undefined
   */
  modelCapabilities?: ModelInputCapabilitiesResolver;

  /**
   * Fallback model to use when the primary model fails.
   *
   * When specified, the agent will automatically retry failed requests with the
   * fallback model if the primary model encounters certain errors:
   * - Rate limits (429 errors, "rate limit" messages)
   * - Timeouts ("timeout" messages)
   * - Model unavailable (503 errors, "unavailable" messages)
   *
   * The fallback model should typically be a faster or more available alternative,
   * such as switching from a premium model to a standard one.
   *
   * @example
   * ```typescript
   * import { anthropic } from "@ai-sdk/anthropic";
   *
   * const agent = createAgent({
   *   model: anthropic("claude-sonnet-4-20250514"),
   *   fallbackModel: anthropic("claude-3-5-haiku-20241022"), // Fallback to faster model
   * });
   * ```
   *
   * @defaultValue undefined
   */
  fallbackModel?: LanguageModel;

  /**
   * Policy for request-class-aware generation retries and failure-specific recovery.
   *
   * This augments the existing `PostGenerateFailure` hook flow with built-in
   * request classification, failure taxonomy, and optional recovery handlers
   * for overload, authentication, transport, and context-overflow failures.
   *
   * The default request class is `"foreground"`. Set
   * {@link GenerateOptions.requestClass} per request to opt into alternate
   * policies such as `"background"`.
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   fallbackModel,
   *   generationRetryPolicy: {
   *     requestClasses: {
   *       foreground: {
   *         maxConsecutiveOverloadRetries: 2,
   *       },
   *       background: {
   *         maxConsecutiveOverloadRetries: 0,
   *         fallbackOnOverloadExhaustion: false,
   *       },
   *     },
   *   },
   * });
   * ```
   *
   * @defaultValue undefined
   */
  generationRetryPolicy?: GenerationRetryPolicy;

  /**
   * System prompt that defines the agent's behavior and personality.
   *
   * Mutually exclusive with {@link promptBuilder}. If neither is provided,
   * the agent will use the default prompt builder.
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   systemPrompt: "You are a helpful coding assistant.",
   * });
   * ```
   *
   * @defaultValue undefined
   */
  systemPrompt?: string;

  /**
   * Prompt builder for creating dynamic, context-aware system prompts.
   *
   * Mutually exclusive with {@link systemPrompt}. If neither is provided,
   * the agent will use the default prompt builder.
   *
   * The prompt builder allows you to construct prompts from composable components
   * that have access to the full agent context (tools, skills, backend, etc.).
   *
   * @example Using default builder
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   // No systemPrompt or promptBuilder = uses default builder
   * });
   * ```
   *
   * @example Customizing default builder
   * ```typescript
   * import { createDefaultPromptBuilder } from "@lleverage-ai/agent-sdk";
   *
   * const builder = createDefaultPromptBuilder()
   *   .register({
   *     name: 'custom-instructions',
   *     priority: 90,
   *     render: (ctx) => `You are an expert in ${ctx.backend?.type} operations.`,
   *   });
   *
   * const agent = createAgent({
   *   model,
   *   promptBuilder: builder,
   * });
   * ```
   *
   * @example Building from scratch
   * ```typescript
   * import { PromptBuilder } from "@lleverage-ai/agent-sdk";
   *
   * const builder = new PromptBuilder().registerMany([
   *   {
   *     name: 'identity',
   *     priority: 100,
   *     render: () => 'You are a code review assistant.',
   *   },
   *   {
   *     name: 'tools',
   *     priority: 80,
   *     condition: (ctx) => ctx.tools && ctx.tools.length > 0,
   *     render: (ctx) => `Available tools: ${ctx.tools!.map(t => t.name).join(', ')}`,
   *   },
   * ]);
   *
   * const agent = createAgent({
   *   model,
   *   promptBuilder: builder,
   * });
   * ```
   *
   * @see {@link PromptBuilder}
   * @see {@link createDefaultPromptBuilder}
   * @defaultValue undefined (uses default builder)
   */
  promptBuilder?: import("./prompt-builder/index.js").PromptBuilder;

  /**
   * Whether the host application exposes persistent memory to the agent.
   *
   * This controls `PromptContext.memoryAvailable` for default and custom prompt
   * components. `createAgent()` does not wire durable memory automatically, so
   * leave this disabled unless your host actually provides a memory surface.
   *
   * @defaultValue false
   */
  memoryAvailable?: boolean;

  /**
   * Default instruction layers to expose to the prompt builder.
   *
   * These layers are merged into `PromptContext.instructionLayers` on every
   * generation. Higher `precedence` values indicate higher-priority guidance.
   *
   * @defaultValue undefined
   */
  instructionLayers?: import("./prompt-builder/index.js").PromptInstructionLayer[];

  /**
   * Default structured memory inputs to expose to the prompt builder.
   *
   * These values are merged into `PromptContext.memory` on every generation.
   * Use `standingInstructions` for durable policy-like memory and `recall` for
   * compact task-relevant context.
   *
   * @defaultValue undefined
   */
  memory?: import("./prompt-builder/index.js").PromptMemoryContext;

  /**
   * Maximum number of tool call steps allowed per generation.
   * @defaultValue 10
   */
  maxSteps?: number;

  /**
   * Tools available to the agent.
   * Use AI SDK's `tool()` function to define tools.
   *
   * @example
   * ```typescript
   * import { tool } from "ai";
   *
   * tools: {
   *   myTool: tool({
   *     description: "Does something",
   *     inputSchema: z.object({ input: z.string() }),
   *     execute: async ({ input }) => `Result: ${input}`,
   *   }),
   * }
   * ```
   */
  tools?: ToolSet;

  /** Plugins to load into the agent */
  plugins?: AgentPlugin[];

  /**
   * Skills providing contextual instructions for the agent.
   *
   * Skills can be:
   * - **Programmatic**: TypeScript objects created with {@link defineSkill}
   * - **File-based**: Loaded from SKILL.md directories via {@link loadSkillsFromDirectories}
   *
   * All skills follow the Agent Skills specification and support progressive disclosure.
   * When skills are provided, the agent automatically creates a skill registry and
   * load_skill tool, enabling on-demand skill loading.
   *
   * @example Programmatic skills
   * ```typescript
   * import { defineSkill } from "@lleverage-ai/agent-sdk";
   *
   * const agent = createAgent({
   *   model,
   *   skills: [
   *     defineSkill({
   *       name: "guidelines",
   *       description: "Project coding standards",
   *       instructions: "Follow TypeScript strict mode.",
   *       license: "MIT",
   *     }),
   *   ],
   * });
   * ```
   *
   * @example File-based skills (Agent Skills spec)
   * ```typescript
   * import { loadSkillsFromDirectories } from "@lleverage-ai/agent-sdk";
   *
   * // Load from SKILL.md files
   * const { skills } = await loadSkillsFromDirectories(["/path/to/skills"]);
   *
   * // Agent auto-creates registry and tool
   * const agent = createAgent({ model, skills });
   * ```
   */
  skills?: import("./tools/skills.js").SkillDefinition[];

  /**
   * Middleware to apply to the agent.
   *
   * Middleware provides a clean API for adding cross-cutting concerns like
   * logging, metrics, caching, and rate limiting. Middleware are processed
   * in order and register hooks via a context object.
   *
   * This is the recommended way to add observability and cross-cutting
   * concerns. For fine-grained hook control, use the `hooks` option instead.
   *
   * @example
   * ```typescript
   * import { createLoggingMiddleware, createConsoleTransport } from "@lleverage-ai/agent-sdk";
   *
   * const agent = createAgent({
   *   model,
   *   middleware: [
   *     createLoggingMiddleware({ transport: createConsoleTransport() }),
   *   ],
   * });
   * ```
   *
   * @example
   * ```typescript
   * // Multiple middleware
   * const agent = createAgent({
   *   model,
   *   middleware: [
   *     createLoggingMiddleware({ transport: consoleTransport }),
   *     createMetricsMiddleware({ registry }),
   *   ],
   * });
   * ```
   */
  middleware?: import("./middleware/types.js").AgentMiddleware[];

  /**
   * Unified hook registrations with enhanced control flow.
   * Supports permission decisions, input/output transformation, caching, and retry.
   *
   * When both `middleware` and `hooks` are provided, middleware hooks are
   * processed first, followed by explicit hooks.
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   hooks: {
   *     PreGenerate: [cacheCheckHook],
   *     PostGenerate: [cacheStoreHook, auditLogHook],
   *     PreToolUse: [{ matcher: 'Write|Edit', hooks: [protectFilesHook] }],
   *   },
   * });
   * ```
   */
  hooks?: HookRegistration;

  /**
   * Context manager for automatic message compaction and token tracking.
   *
   * When provided, the agent will automatically manage conversation context
   * by tracking token usage and compacting old messages into summaries when
   * the token budget is exceeded.
   *
   * @example
   * ```typescript
   * import { createContextManager } from "@lleverage-ai/agent-sdk";
   *
   * const agent = createAgent({
   *   model,
   *   contextManager: createContextManager({
   *     maxTokens: 100000,
   *     policy: {
   *       tokenThreshold: 0.75, // Compact at 75% capacity
   *       outputReserveTokens: 4000, // Reserve room for the next response
   *     },
   *     summarization: {
   *       keepMessageCount: 10, // Keep last 10 messages
   *     },
   *     onCompact: (result) => {
   *       console.log(`Compacted ${result.messagesBefore} messages to ${result.messagesAfter}`);
   *     },
   *   }),
   * });
   * ```
   */
  contextManager?: import("./context-manager.js").ContextManager;

  /**
   * Storage backend for file operations.
   *
   * Can be a backend instance or a factory function that receives the agent state.
   * If not provided, a StateBackend is created automatically with a fresh state.
   *
   * @example
   * ```typescript
   * // Use filesystem backend for real file operations
   * const agent = createAgent({
   *   model,
   *   backend: new FilesystemBackend({ rootDir: process.cwd() }),
   * });
   *
   * // Use factory to access shared state
   * const agent = createAgent({
   *   model,
   *   backend: (state) => new CompositeBackend(
   *     new StateBackend(state),
   *     { '/persistent/': new PersistentBackend({ store }) }
   *   ),
   * });
   *
   * // Default: StateBackend with fresh state
   * const agent = createAgent({ model });
   * ```
   *
   * @defaultValue StateBackend with empty state
   */
  backend?: BackendProtocol | BackendFactory;

  /**
   * Checkpoint saver for session persistence.
   *
   * When provided, the agent saves the thread's checkpoint once, when a
   * generation call returns normally, and restores state when a matching
   * threadId is found.
   *
   * @example
   * ```typescript
   * import { FileSaver, createAgent } from "@lleverage-ai/agent-sdk";
   *
   * const agent = createAgent({
   *   model,
   *   checkpointer: new FileSaver({ dir: "./.checkpoints" }),
   * });
   *
   * // First interaction - creates checkpoint
   * await agent.generate({
   *   prompt: "Hello",
   *   threadId: "session-123",
   * });
   *
   * // Later - restores from checkpoint
   * await agent.generate({
   *   prompt: "Continue our conversation",
   *   threadId: "session-123",
   * });
   * ```
   */
  checkpointer?: BaseCheckpointSaver;

  /**
   * Experimental context log mode.
   *
   * In log mode, persisted context log entries are the source of truth for
   * the agent's history and every model request is a projection of them.
   * Log mode is off by default: without this option, or with `mode: "off"`,
   * the agent behaves exactly as before. With `mode: "log"`, every provider
   * call commits its input before dispatch, and each step's outputs are
   * committed before the next request is projected from them and before the
   * run returns (see `docs/context-log.md`). Streamed chunks reach the caller
   * as they arrive, before that commit.
   *
   * @experimental
   * @defaultValue undefined
   * @see {@link ContextLogOptions}
   */
  contextLog?: ContextLogOptions;

  /**
   * Plugin loading mode for tool registration.
   *
   * Controls how plugin tools are made available to the agent:
   * - `"eager"` - Load all plugin tools immediately into the active tool set (default)
   * - `"proxy"` - Keep tools out of the active set; discoverable via `search_tools`,
   *   callable via `call_tool`. Keeps the schema stable for prompt caching.
   *
   * @defaultValue "eager"
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   plugins: [stripePlugin, twilioPlugin, ...manyPlugins],
   *   pluginLoading: "proxy", // Stable schema, tools via call_tool
   * });
   * ```
   */
  pluginLoading?: PluginLoadingMode;

  /**
   * Restrict which tools the agent can use.
   *
   * When provided, only tools whose names exactly match entries in this array
   * will be available to the agent.
   *
   * Qualified tool names:
   * - Inline plugin tools: `<plugin>__<tool>`
   * - External MCP tools: `mcp__<server>__<tool>`
   *
   * This is useful for:
   * - Security: limiting agent capabilities in production
   * - Testing: isolating specific tool functionality
   * - Subagents: restricting tools to those relevant for the task
   *
   * @example
   * ```typescript
   * // Only allow read operations
   * const agent = createAgent({
   *   model,
   *   tools: { read, write, edit, bash },
   *   allowedTools: ["read", "glob", "grep"],
   * });
   *
   * // Allow all filesystem tools but not bash
   * const agent = createAgent({
   *   model,
   *   tools: { read, write, edit, bash },
   *   allowedTools: ["read", "write", "edit", "glob", "grep"],
   * });
   * ```
   */
  allowedTools?: string[];

  /**
   * Block specific tools from being used by the agent.
   *
   * When provided, tools whose names exactly match entries in this array
   * will be removed from the available tool set. This is the opposite of
   * `allowedTools` and is useful for:
   * - Security: blocking dangerous operations (e.g., bash, rm)
   * - Testing: disabling specific tools without listing all others
   * - Production hardening: preventing access to risky tools
   *
   * For qualified tools, use the full name format:
   * - Inline plugin tools: `<plugin>__<tool>`
   * - External MCP tools: `mcp__<server>__<tool>`
   *
   * **Priority**: If a tool appears in both `allowedTools` and `disallowedTools`,
   * the tool is blocked (disallow takes precedence).
   *
   * @example
   * ```typescript
   * // Block shell access and file deletion
   * const agent = createAgent({
   *   model,
   *   tools: { read, write, edit, bash, rm },
   *   disallowedTools: ["bash", "rm"],
   * });
   *
   * // Block dangerous plugin operations
   * const agent = createAgent({
   *   model,
   *   plugins: [githubPlugin],
   *   disallowedTools: [
   *     "github__delete_repo",
   *     "github__force_push",
   *   ],
   * });
   * ```
   *
   * @example
   * ```typescript
   * // Combine with allowedTools - disallow wins
   * const agent = createAgent({
   *   model,
   *   allowedTools: ["read", "write", "bash"], // Allow these
   *   disallowedTools: ["bash"], // But block bash
   *   // Result: only "read" and "write" are available
   * });
   * ```
   */
  disallowedTools?: string[];

  /**
   * Permission mode controlling default tool approval behavior.
   *
   * Aligned with Claude Agent SDK permission modes:
   * - `default`: Unmatched tools use canUseTool callback or hooks (default behavior)
   * - `acceptEdits`: Auto-approve file edit operations (Write, Edit, mkdir, touch, rm, mv, cp)
   * - `bypassPermissions`: Auto-approve all tools (dangerous - use only for testing/demos)
   * - `plan`: Block all tool execution (planning/analysis only, no actions)
   *
   * Permission checking order:
   * 1. Hooks (PreToolUse with permissionDecision)
   * 2. Permission mode
   * 3. canUseTool callback (if provided)
   *
   * @defaultValue "default"
   *
   * @example
   * ```typescript
   * // Auto-approve file edits for smoother development experience
   * const agent = createAgent({
   *   model,
   *   permissionMode: "acceptEdits",
   * });
   *
   * // Plan mode for analysis without actions
   * const planner = createAgent({
   *   model,
   *   permissionMode: "plan",
   * });
   * ```
   */
  permissionMode?: PermissionMode;

  /**
   * When true and permissionMode is "acceptEdits", automatically configures the
   * sandbox backend (if present) to block shell-based file operations.
   *
   * This prevents bash commands like `echo > file`, `rm`, `mv`, `cp`, etc. from
   * bypassing the file edit tool permission checks in acceptEdits mode.
   *
   * When set to `false` with acceptEdits mode, a warning will be logged to
   * alert you that shell-based file operations can bypass the permission checks.
   *
   * This option only has an effect when:
   * - `permissionMode` is set to `"acceptEdits"`
   * - The `backend` has execute capability (e.g., `FilesystemBackend` with `enableBash: true`)
   *
   * @defaultValue true
   *
   * @example
   * ```typescript
   * // Default: shell file ops are blocked in acceptEdits mode
   * const agent = createAgent({
   *   model,
   *   backend: new FilesystemBackend({ rootDir: process.cwd(), enableBash: true }),
   *   permissionMode: "acceptEdits",
   *   // blockShellFileOps: true is the default
   * });
   *
   * // Explicitly allow shell file ops (not recommended)
   * const agent = createAgent({
   *   model,
   *   backend: new FilesystemBackend({ rootDir: process.cwd(), enableBash: true }),
   *   permissionMode: "acceptEdits",
   *   blockShellFileOps: false, // Warning will be logged
   * });
   * ```
   */
  blockShellFileOps?: boolean;

  /**
   * Runtime callback for tool approval decisions.
   *
   * Called when a tool is not handled by hooks or permission mode.
   * This provides fine-grained runtime control over tool execution,
   * allowing you to implement custom approval logic based on tool name,
   * input, or external state.
   *
   * The callback should return:
   * - `"allow"` - Allow the tool to execute
   * - `"deny"` - Block the tool and throw an error
   * - `"ask"` - Request user approval (requires approval flow integration)
   *
   * Permission checking order:
   * 1. Hooks (PreToolUse with permissionDecision) - checked first
   * 2. Permission mode - checked second
   * 3. canUseTool callback (this option) - checked last
   *
   * @param toolName - Name of the tool being invoked
   * @param input - Input arguments passed to the tool
   * @returns Permission decision ("allow", "deny", or "ask")
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   canUseTool: async (toolName, input) => {
   *     // Block bash commands entirely
   *     if (toolName === "bash") return "deny";
   *
   *     // Require approval for file writes
   *     if (toolName === "write" || toolName === "edit") {
   *       return "ask";
   *     }
   *
   *     // Allow everything else
   *     return "allow";
   *   },
   * });
   * ```
   *
   * @example
   * ```typescript
   * // Custom approval logic based on file paths
   * const agent = createAgent({
   *   model,
   *   canUseTool: async (toolName, input) => {
   *     if (toolName === "write") {
   *       const filePath = (input as { file_path?: string }).file_path;
   *       if (filePath?.startsWith("/etc/")) {
   *         return "deny"; // Block system directory writes
   *       }
   *       if (filePath?.endsWith(".env")) {
   *         return "ask"; // Require approval for sensitive files
   *       }
   *     }
   *     return "allow";
   *   },
   * });
   * ```
   */
  canUseTool?: (
    toolName: string,
    input: unknown,
  ) => Promise<PermissionDecision> | PermissionDecision;

  /**
   * Disable specific core tools.
   *
   * Core tools are included by default. Use this to exclude specific
   * tools that should not be available to this agent.
   *
   * @example
   * ```typescript
   * const safeAgent = createAgent({
   *   model,
   *   disabledCoreTools: ["bash"], // No shell access
   * });
   * ```
   */
  disabledCoreTools?: CoreToolName[];

  /**
   * Tool search configuration for progressive disclosure.
   */
  toolSearch?: {
    /**
     * When to enable tool search.
     * - `"auto"` - Enable when tools exceed threshold
     * - `"always"` - Always enable
     * - `"never"` - Never enable
     * @defaultValue "auto"
     */
    enabled?: "auto" | "always" | "never";

    /**
     * Tool count threshold for auto mode.
     * Deferred loading activates when plugin tool count exceeds this value.
     * @defaultValue 20
     */
    threshold?: number;

    /**
     * Maximum results from search.
     * @defaultValue 10
     */
    maxResults?: number;
  };

  /**
   * Whether agent methods should wait for background tasks to complete
   * and automatically trigger follow-up generations with their results.
   *
   * When true (default), generate(), stream() and streamDataResponse()
   * won't return until all background tasks have
   * completed and been processed — including tasks spawned by follow-up
   * generations.
   *
   * Set to false for fire-and-forget behavior.
   *
   * @defaultValue true
   */
  waitForBackgroundTasks?: boolean;

  /**
   * Custom formatter for task completion follow-up prompts.
   *
   * @param task - The completed background task
   * @returns The prompt string to send as a follow-up generation
   */
  formatTaskCompletion?: (task: import("./task-store/types.js").BackgroundTask) => string;

  /**
   * Custom formatter for task failure follow-up prompts.
   *
   * @param task - The failed background task
   * @returns The prompt string to send as a follow-up generation
   */
  formatTaskFailure?: (task: import("./task-store/types.js").BackgroundTask) => string;

  /**
   * Subagent definitions for task delegation.
   *
   * When provided, a `task` tool is automatically created that allows
   * the agent to delegate work to specialized subagents.
   *
   * For subagents with `streaming: true`, the task tool will pass
   * the streaming context, allowing them to write directly to the
   * parent's data stream. The parent request needs a streaming context:
   * either `streamDataResponse()`, which creates its own, or a caller-supplied
   * {@link GenerateOptions.streamingContext} on any other generation mode.
   *
   * @example
   * ```typescript
   * const agent = createAgent({
   *   model,
   *   subagents: [
   *     {
   *       type: "researcher",
   *       description: "Searches for information",
   *       create: (ctx) => createSubagent(agent, { model: ctx.model, ... }),
   *     },
   *     {
   *       type: "ui-builder",
   *       description: "Generates UI components",
   *       streaming: true, // Can write to parent's stream
   *       create: (ctx) => createSubagent(agent, { model: ctx.model, ... }),
   *     },
   *   ],
   * });
   *
   * // Use streamDataResponse for streaming subagents
   * return agent.streamDataResponse({ messages });
   * ```
   */
  subagents?: SubagentDefinition[];

  /** Include the built-in general-purpose delegate. Defaults to true; false keeps only the supplied roster. */
  includeGeneralPurposeSubagent?: boolean;

  /** Opt-in ownership for foreground/background delegations. Omitted lifetime/drain limits create no timers. */
  ownedTaskPolicy?: import("./owned-tasks.js").OwnedTaskPolicy;

  /** Optional host admission and unresolved-work reporting; the SDK does not own tenant or recovery policy. */
  ownedTaskCallbacks?: import("./owned-tasks.js").OwnedTaskCallbacks;

  /**
   * Custom delegation instructions to include in the system prompt when subagents exist.
   *
   * When provided, overrides the default delegation guidance. Set to empty string to disable.
   */
  delegationInstructions?: string;
}

/**
 * Plugin loading mode.
 *
 * - `"eager"` - Load all plugin tools immediately into context (default)
 * - `"proxy"` - Keep tools out of the active set; discoverable via `search_tools`,
 *   callable via `call_tool`
 *
 * @category Plugins
 */
export type PluginLoadingMode = "eager" | "proxy";

/**
 * An agent instance capable of generating responses and executing tools.
 *
 * @example
 * ```typescript
 * const agent = createAgent({ model, systemPrompt: "..." });
 *
 * // Generate a response
 * const result = await agent.generate({ prompt: "Hello" });
 *
 * // Stream for use with useChat
 * const response = await agent.streamDataResponse({ prompt: "Hello" });
 * ```
 *
 * @category Agent
 */
export interface Agent {
  /** Unique identifier for this agent instance */
  readonly id: string;

  /** The options used to create this agent */
  readonly options: AgentOptions;

  /**
   * The storage backend used by this agent.
   *
   * Provides access to the underlying file operations backend,
   * useful for passing to tools or performing file operations.
   */
  readonly backend: BackendProtocol;

  /**
   * The agent state managed by this agent.
   *
   * Contains todos and virtual filesystem data when using StateBackend.
   * The state is shared with the backend if a factory function was used.
   */
  readonly state: AgentState;

  /**
   * Promise that resolves when the agent is fully initialized.
   *
   * This includes:
   * - MCP server connections for plugins with mcpServer config
   * - Plugin setup functions
   *
   * Await this before using the agent if you need MCP tools to be available.
   *
   * @example
   * ```typescript
   * const agent = createAgent({ model, plugins: [mcpPlugin] });
   * await agent.ready; // Wait for MCP connections
   * return agent.streamDataResponse({ messages });
   * ```
   */
  readonly ready: Promise<void>;

  /**
   * Generate a complete response.
   *
   * @param options - Generation options including the prompt
   * @returns The complete generation result
   */
  generate(options: GenerateOptions): Promise<GenerateResult>;

  /**
   * Generate a streaming response as an AsyncGenerator.
   * For internal use or custom stream handling.
   *
   * @param options - Generation options including the prompt
   * @yields Stream parts as they're generated
   */
  stream(options: GenerateOptions): AsyncGenerator<StreamPart>;

  /**
   * Get the underlying streamText result for advanced use cases.
   * Allows calling toUIMessageStream(), toTextStreamResponse(), etc.
   *
   * @param options - Generation options
   * @returns Promise of the raw streamText result from AI SDK
   */
  streamRaw(options: GenerateOptions): Promise<ReturnType<typeof streamText>>;

  /**
   * Generate a streaming Response with data stream support.
   *
   * This method enables tools to stream custom data to the client using
   * `ctx.writer.write()`. The data is delivered alongside the text stream
   * and can be accessed via `useChat`'s `data` property.
   *
   * Use this method when you need:
   * - Progressive UI updates during tool execution
   * - Streaming structured data to the client
   * - Real-time feedback from long-running tools
   *
   * @param options - Generation options including the prompt
   * @returns A web Response that streams text and custom data
   *
   * @example
   * ```typescript
   * // In a Next.js API route
   * export async function POST(req: Request) {
   *   const { messages } = await req.json();
   *   return agent.streamDataResponse({ messages });
   * }
   *
   * // On the client with useChat
   * const { messages, data } = useChat({ api: "/api/agent" });
   * // `data` contains custom data streamed from tools
   * ```
   */
  streamDataResponse(options: GenerateOptions): Promise<Response>;

  /**
   * Get all skills registered with this agent.
   * @returns Array of skill definitions
   */
  getSkills(): import("./tools/skills.js").SkillDefinition[];

  /**
   * Get all currently active tools.
   *
   * Returns the combined set of core tools, runtime tools, inline plugin tools,
   * and external MCP tools.
   *
   * @returns ToolSet containing all active tools
   */
  getActiveTools(): ToolSet;

  /**
   * Execute a single registered tool (core, direct, runtime, deferred plugin,
   * or MCP tool) through the merged tool pipeline as a nested proxied call.
   *
   * Runs workflow gating, merged `PreToolUse` / `PostToolUse` /
   * `PostToolUseFailure` hooks (skipping hooks with `scope: "outer-only"`),
   * input schema validation, permission checks, and tool execution with a
   * nested `interrupt()` implementation that throws
   * {@link CodeModeInnerInterruptSignal} instead of escaping into the outer
   * turn loop.
   *
   * @param params - Nested tool call parameters
   * @returns Discriminated union describing completion, inner interrupt, or error
   * @throws {ValidationError} If `canonicalToolName` or `toolCallId` is empty,
   *   or if `toolCallId` equals `parentToolCallId`
   */
  executeNestedToolCall(params: ExecuteNestedToolCallParams): Promise<NestedToolCallResult>;

  /**
   * Dynamically change the permission mode.
   *
   * Allows switching permission behavior at runtime, useful for
   * transitioning between planning and execution phases or adjusting
   * security posture based on user actions.
   *
   * @param mode - The new permission mode
   *
   * @example
   * ```typescript
   * // Start in plan mode
   * const agent = createAgent({
   *   model,
   *   permissionMode: "plan",
   * });
   *
   * // After planning, switch to execution
   * agent.setPermissionMode("acceptEdits");
   * ```
   */
  setPermissionMode(mode: PermissionMode): void;

  /**
   * Get the pending interrupt for a thread.
   *
   * Returns the interrupt from the checkpoint if there is a pending interrupt
   * (e.g., tool approval request, custom question). Useful for displaying
   * prompts to users.
   *
   * @param threadId - The thread ID to check for pending interrupts
   * @returns The interrupt if one is pending, undefined otherwise
   *
   * @example
   * ```typescript
   * const interrupt = await agent.getInterrupt(threadId);
   * if (interrupt) {
   *   if (isApprovalInterrupt(interrupt)) {
   *     console.log(`Waiting for approval of ${interrupt.toolName}`);
   *     console.log(`Arguments:`, interrupt.request.args);
   *   }
   * }
   * ```
   */
  getInterrupt(threadId: string): Promise<Interrupt | undefined>;

  /**
   * Make the next generation for a thread reload its checkpoint from the
   * configured checkpointer.
   *
   * The agent caches each thread's checkpoint after the first load and keeps
   * that cache current with its own saves. It never reads the store again on
   * its own, so a change made behind the agent (for example by another
   * process, or by a host that rebuilds checkpoints from its own records) is
   * not visible to later calls on the same agent. Call this before the next
   * `generate()` / `stream()` / `streamRaw()` / `streamDataResponse()` for the
   * thread to pick that change up.
   *
   * The reload behaves like a first load: it calls `checkpointer.load()`,
   * restores agent state (`todos`, `files`) from the result and runs
   * `PostCheckpointLoad` hooks again. From then on, the reloaded checkpoint is
   * the source of truth for the thread, including its `pendingInterrupt`, so
   * the store must already hold any interrupt the host still needs. Until the
   * reload happens, the cached checkpoint remains the base for saves, so a
   * generation already in flight is unaffected.
   *
   * Synchronous and cheap; the load happens on the next call. A no-op when the
   * agent has no checkpointer.
   *
   * In context log mode the checkpoint holds only control state, so this only
   * reloads that state. History is never substituted from a checkpoint: every
   * call reads the stream's head from the log store, so writes behind the
   * agent are always picked up.
   *
   * @param threadId - The thread whose cached checkpoint should be dropped
   *
   * @example
   * ```typescript
   * try {
   *   for await (const part of agent.stream({ prompt, threadId })) render(part);
   * } catch {
   *   // The host recorded the failed attempt's completed steps in its store.
   *   agent.invalidateCheckpoint(threadId);
   *   for await (const part of agent.stream({ threadId })) render(part);
   * }
   * ```
   */
  invalidateCheckpoint(threadId: string): void;

  /**
   * Resume execution after responding to an interrupt.
   *
   * Use this method to continue the agent's execution after providing a response
   * to an interrupt. For approval interrupts, the response should be an
   * `ApprovalResponse` with `{ approved: boolean }`. For custom interrupts,
   * provide the appropriate response type.
   *
   * In context log mode the resolution and the tool's result are appended to
   * the log as outputs of the interrupted call, the tool runs through the
   * normal tool pipeline, and the continuation is an ordinary log-mode
   * generation on the call's `contextStream`. See the "Interrupts and resume"
   * section of `docs/context-log.md`, including its crash-safety rules.
   *
   * @param threadId - The thread ID to resume
   * @param interruptId - The ID of the interrupt being responded to
   * @param response - The response to the interrupt
   * @param options - Optional generation options to override defaults
   * @returns The generation result after resuming
   *
   * @example
   * ```typescript
   * const result = await agent.generate({ prompt, threadId });
   *
   * if (result.status === "interrupted") {
   *   const { interrupt } = result;
   *
   *   if (isApprovalInterrupt(interrupt)) {
   *     const approved = await askUser(`Run ${interrupt.request.toolName}?`);
   *     return agent.resume(threadId, interrupt.id, { approved });
   *   }
   *
   *   // Custom interrupt
   *   const response = await handleCustomInterrupt(interrupt.request);
   *   return agent.resume(threadId, interrupt.id, response);
   * }
   * ```
   */
  resume(
    threadId: string,
    interruptId: string,
    response: unknown,
    options?: Partial<GenerateOptions>,
  ): Promise<GenerateResult>;

  /**
   * Resume execution after responding to an interrupt, returning a streaming Response.
   *
   * Works like `resume()` but returns a streaming `Response` compatible with
   * `useChat` / AI SDK UI, similar to `streamDataResponse()`.
   *
   * If the tool throws another interrupt during resume (e.g. a multi-step wizard),
   * the new interrupt is persisted to the checkpoint and a `204 No Content` Response
   * is returned instead of a stream. The new interrupt is retrievable via
   * `getInterrupt()`.
   *
   * @param threadId - The thread ID to resume
   * @param interruptId - The ID of the interrupt being responded to
   * @param response - The response to the interrupt
   * @param options - Optional generation options to override defaults
   * @returns A streaming Response, or a `204 No Content` Response if a re-interrupt occurred
   *
   * @example
   * ```typescript
   * // In an API route
   * export async function POST(req: Request) {
   *   const { threadId, interruptId, response } = await req.json();
   *   const res = await agent.resumeDataResponse(threadId, interruptId, response);
   *   if (res.status === 204) {
   *     // Tool threw another interrupt — the new interrupt is in the checkpoint
   *     const newInterrupt = await agent.getInterrupt(threadId);
   *     // Handle the new interrupt (e.g. return it as JSON to the client)
   *   }
   *   return res;
   * }
   * ```
   */
  resumeDataResponse(
    threadId: string,
    interruptId: string,
    response: unknown,
    options?: Partial<GenerateOptions>,
  ): Promise<Response>;

  /**
   * Resume execution after responding to an interrupt, streaming the
   * continuation as {@link StreamPart}s.
   *
   * Works like `resume()`, but the continuation runs through `stream()`, so
   * it yields the same parts a `stream()` call yields and follows the same
   * rules: in context log mode the resolution and the tool's result are
   * committed first (see `resume()`), then the continuation is an ordinary
   * log-mode generation through the same commit boundary. It never takes new
   * input (`prompt` and `input` are ignored), and retries and fallbacks
   * follow `stream()`'s retry-safety rules.
   *
   * Nothing runs until the generator is first iterated. Errors from the
   * resume itself (an unknown interrupt, a refused resume, an in-doubt
   * resolution) are thrown from that first iteration, before any part.
   *
   * If the tool interrupts again (for example a multi-step form), the
   * generator ends without yielding any part, as `stream()` does when a tool
   * interrupts: the new interrupt is the thread's pending interrupt, read it
   * with `getInterrupt()`.
   *
   * @param threadId - The thread ID to resume
   * @param interruptId - The ID of the interrupt being responded to
   * @param response - The response to the interrupt
   * @param options - Optional generation options to override defaults
   * @yields Stream parts of the continuation
   *
   * @example
   * ```typescript
   * for await (const part of agent.resumeStream(threadId, interrupt.id, { approved: true })) {
   *   render(part);
   * }
   * const next = await agent.getInterrupt(threadId);
   * ```
   */
  resumeStream(
    threadId: string,
    interruptId: string,
    response: unknown,
    options?: Partial<GenerateOptions>,
  ): AsyncGenerator<StreamPart>;

  /**
   * Log mode only: generates, ahead of time, the summary the stream's next
   * call would ask its context manager for when it compacts (LLE-14017).
   *
   * Reads the stream's head once and plans a compaction as the next call
   * would, with `pendingMessages` placeholder user messages standing in for
   * its new input (so the manager's retention cut-off falls where the next
   * call's will). When the policy would compact, the context manager's
   * `summarizer` runs on its own summary stream, exactly as in a call.
   * Nothing is committed and the compacted stream is never written; no
   * compaction hooks run.
   *
   * The next call compacts as usual. When it summarises the same history
   * (its new input count and the summarised messages match), its summary
   * request has the same `summaryRequestDigest`, so a summarizer that keeps
   * summaries by that digest answers it without a model call. A changed
   * request has a different digest, and the summary is generated again.
   * `signal` reaches the summarizer as `SummaryRequest.signal`.
   *
   * @experimental
   */
  prepareCompaction?(options: PrepareCompactionOptions): Promise<PrepareCompactionResult>;

  /**
   * The task manager for background task tracking.
   *
   * Provides access to background tasks (bash commands and subagents).
   * Use this to list tasks, kill tasks, or subscribe to task events.
   *
   * @example
   * ```typescript
   * // List running tasks
   * const tasks = agent.taskManager.listTasks({ status: "running" });
   *
   * // Kill a specific task
   * await agent.taskManager.killTask(taskId);
   *
   * // Subscribe to task completion
   * agent.taskManager.on("complete", (task) => {
   *   console.log(`Task ${task.id} completed`);
   * });
   * ```
   */
  readonly taskManager: import("./task-manager.js").TaskManager;

  /**
   * Add tools to the agent at runtime.
   *
   * Runtime tools are included in the active tool set alongside core tools,
   * qualified plugin/MCP tools, and registry tools. Adding a tool with the
   * same name as an existing runtime tool overwrites it.
   *
   * This is primarily used by plugins that need to dynamically inject tools
   * (e.g., team management tools that appear only when a team is active).
   *
   * @param tools - The tools to add
   *
   * @example
   * ```typescript
   * agent.addRuntimeTools({
   *   my_tool: tool({
   *     description: "A dynamically added tool",
   *     inputSchema: z.object({ input: z.string() }),
   *     execute: async ({ input }) => `Result: ${input}`,
   *   }),
   * });
   * ```
   */
  addRuntimeTools(tools: ToolSet): void;

  /**
   * Remove runtime tools by name.
   *
   * Removes tools previously added via {@link addRuntimeTools}.
   * Removing a tool name that doesn't exist is a no-op.
   *
   * @param toolNames - Names of the tools to remove
   *
   * @example
   * ```typescript
   * agent.removeRuntimeTools(["my_tool"]);
   * ```
   */
  removeRuntimeTools(toolNames: string[]): void;

  /**
   * Dispose the agent and clean up resources.
   *
   * This method should be called when the agent is no longer needed,
   * especially in ephemeral/serverless environments. It:
   * - Kills all running background tasks
   * - Closes MCP connections
   * - Cleans up any pending resources
   *
   * @returns Promise that resolves when disposal is complete
   *
   * @example
   * ```typescript
   * // In a serverless function
   * const agent = createAgent({ model });
   * try {
   *   const result = await agent.generate({ prompt });
   *   return result;
   * } finally {
   *   await agent.dispose();
   * }
   * ```
   */
  dispose(): Promise<void>;
}

// =============================================================================
// Generation Options and Results
// =============================================================================

/**
 * Host-defined class for a generation request.
 *
 * The SDK treats `"foreground"` as the default interactive/user-visible class
 * and `"background"` as a common non-user-visible class, but hosts may use
 * any string identifier that maps to {@link GenerationRetryPolicy.requestClasses}.
 *
 * @category Agent
 */
export type GenerationRequestClass = "foreground" | "background" | (string & {});

/**
 * High-level failure category used by generation retry policy.
 *
 * @category Agent
 */
export type GenerationFailureType =
  | "overload"
  | "authentication"
  | "authorization"
  | "transport"
  | "context_overflow"
  | "unknown";

/**
 * More specific subtype for generation failures.
 *
 * @category Agent
 */
export type GenerationFailureSubtype =
  | "rate_limit"
  | "timeout"
  | "model_unavailable"
  | "stale_socket"
  | "network"
  | "invalid_auth"
  | "forbidden"
  | "context_length"
  | "unknown";

/**
 * Classified generation failure details exposed to retry hooks and observability.
 *
 * @category Agent
 */
export interface GenerationFailureClassification {
  /** High-level failure category. */
  type: GenerationFailureType;

  /** More specific subtype when the SDK can infer one. */
  subtype: GenerationFailureSubtype;

  /** Whether the classified failure is considered retryable by default. */
  retryable: boolean;
}

/**
 * Recovery context passed to authentication and transport recovery handlers.
 *
 * @category Agent
 */
export interface GenerationRecoveryContext {
  /** Current generation options for the failed request. */
  options: GenerateOptions;

  /** The normalized error that occurred. */
  error: Error;

  /** Request class for the failed operation. */
  requestClass: GenerationRequestClass;

  /** Classified failure metadata. */
  failureClassification: GenerationFailureClassification;

  /** Current retry attempt (0 = first attempt, before any retry). */
  retryAttempt: number;

  /** Consecutive overload count before the current decision is applied. */
  consecutiveOverloadCount: number;
}

/**
 * Result returned from authentication and transport recovery handlers.
 *
 * @category Agent
 */
export interface GenerationRecoveryResult {
  /**
   * Whether to retry after the recovery action completes.
   * @defaultValue false
   */
  retry?: boolean;

  /**
   * Delay before retrying in milliseconds.
   * @defaultValue 0
   */
  retryDelayMs?: number;

  /**
   * Updated generation options to use for the retry attempt.
   */
  updatedOptions?: GenerateOptions;
}

/**
 * Recovery handler for failure-specific generation retries.
 *
 * Return `true` to retry immediately, or return a
 * {@link GenerationRecoveryResult} to control delay and updated options.
 *
 * @param context - The {@link GenerationRecoveryContext} describing the failed
 * request, normalized error, request class, classification, and current retry state.
 * @returns `true` to retry immediately, `void`/`undefined` to do nothing, or a
 * {@link GenerationRecoveryResult} to control delay and updated options. A
 * `Promise` resolving to any of these values is also allowed.
 *
 * @category Agent
 */
export type GenerationRecoveryHandler = (
  context: GenerationRecoveryContext,
) =>
  | boolean
  | undefined
  | GenerationRecoveryResult
  | Promise<boolean | undefined | GenerationRecoveryResult>;

/**
 * Request-class-specific overload retry policy.
 *
 * @category Agent
 */
export interface GenerationRequestClassRetryPolicy {
  /**
   * Number of consecutive overload retries to allow before fallback or failure.
   *
   * `0` means "do not retry overloads before fallback/failure".
   *
   * @defaultValue 0
   */
  maxConsecutiveOverloadRetries?: number;

  /**
   * Delay to apply to overload retries for this request class.
   *
   * When omitted, the SDK prefers `error.retryAfterMs` when available.
   *
   * @defaultValue undefined
   */
  retryDelayMs?: number;

  /**
   * Whether to switch to `fallbackModel` after overload retries are exhausted.
   *
   * @defaultValue true
   */
  fallbackOnOverloadExhaustion?: boolean;
}

/**
 * Policy for automatic max-token reduction after context-overflow failures.
 *
 * @category Agent
 */
export interface GenerationContextOverflowRetryPolicy {
  /**
   * Multiply the current `maxTokens` by this factor on each retry.
   *
   * @defaultValue 0.5
   */
  reductionFactor?: number;

  /**
   * Minimum `maxTokens` value to keep when reducing output budget.
   *
   * @defaultValue 256
   */
  minMaxTokens?: number;

  /**
   * Fallback max token budget to use when the request did not set `maxTokens`.
   *
   * When omitted, automatic reduction only applies to requests that already
   * have an explicit `maxTokens` budget.
   *
   * @defaultValue undefined
   */
  fallbackMaxTokens?: number;

  /**
   * Maximum number of context-overflow retries that may reduce output tokens.
   *
   * @defaultValue 1
   */
  maxAttempts?: number;
}

/**
 * Policy for request-class-aware generation retries and failure-specific recovery.
 *
 * @category Agent
 */
export interface GenerationRetryPolicy {
  /**
   * Maximum total retry attempts across all failure types.
   *
   * This caps hook-driven retries and built-in policy retries alike.
   *
   * @defaultValue 10
   */
  maxRetries?: number;

  /**
   * Default request class when `GenerateOptions.requestClass` is not provided.
   *
   * @defaultValue "foreground"
   */
  defaultRequestClass?: GenerationRequestClass;

  /**
   * Request-class-specific overload behavior.
   *
   * Unknown request classes fall back to the `"foreground"` policy when present,
   * otherwise the SDK defaults to immediate fallback-or-fail on overload.
   */
  requestClasses?: Record<string, GenerationRequestClassRetryPolicy | undefined>;

  /**
   * Optional custom failure classifier for provider-specific errors.
   *
   * Return a high-level failure type string to override the built-in taxonomy,
   * or return a full classification object to set both `type` and `subtype`.
   *
   * @param error - The thrown generation error to classify.
   * @returns A failure type string to reuse the built-in retryability mapping,
   * or a full classification object to override `type`, `subtype`, and
   * `retryable` explicitly.
   */
  classifyFailure?: (error: Error) => GenerationFailureType | GenerationFailureClassification;

  /**
   * Optional recovery handler for authentication failures.
   *
   * Typical use: refresh tokens, rotate credentials, or update headers.
   */
  onAuthenticationFailure?: GenerationRecoveryHandler;

  /**
   * Optional recovery handler for transport failures.
   *
   * Typical use: re-establish stale keep-alive connections or refresh a client.
   */
  onTransportFailure?: GenerationRecoveryHandler;

  /**
   * Optional policy for retrying context-overflow failures by reducing
   * requested output tokens.
   *
   * Set to `false` to disable token-budget reduction explicitly.
   *
   * @defaultValue undefined
   */
  contextOverflow?: GenerationContextOverflowRetryPolicy | false;
}

/**
 * A model call's reasoning effort: the AI SDK's `reasoning` call setting
 * (for example `"low"`, `"high"`, `"none"` or `"provider-default"`).
 *
 * @category Agent
 */
export type ReasoningEffort = NonNullable<CallSettings["reasoning"]>;

/**
 * The AI SDK's provider options shape (provider name to options object),
 * which `ai` does not export by name.
 */
type ProviderOptions = NonNullable<UserModelMessage["providerOptions"]>;

/**
 * A user message a host delivers to a running generation between tool-loop
 * steps (see {@link GenerateOptions.pendingUserInput}).
 *
 * @category Agent
 */
export interface PendingUserMessage {
  /**
   * Host identifier of the message, stable across retries and resumed runs
   * (for example the id of the queued draft it came from). At most 1000
   * characters, without control characters. It keys the delivery: an id
   * already in the conversation is never delivered again. It is never sent
   * to the model in context log mode; outside it, it travels in the
   * message's provider options (see {@link GenerateOptions.pendingUserInput}).
   */
  id: string;
  /** The message exactly as the model should see it: text, image and file parts. */
  message: UserModelMessage;
}

/**
 * Second argument of {@link GenerateOptions.onPendingUserInputCommitted}.
 *
 * @category Agent
 */
export interface PendingUserInputCommit {
  /**
   * Ids the generation did not deliver because they were already in the
   * conversation: an earlier attempt or run committed them (in context log
   * mode, `steer:<id>` is on the path; otherwise the transcript holds a
   * message tagged with the id). A host releases these as delivered, but
   * should not announce them as new.
   */
  alreadyCommitted: string[];
}

/**
 * Options for generating a response.
 *
 * @example
 * ```typescript
 * const result = await agent.generate({
 *   prompt: "What's the weather like?",
 *   maxTokens: 1000,
 *   temperature: 0.7,
 * });
 * ```
 *
 * @category Agent
 */
export interface GenerateOptions {
  /** The user message/prompt */
  prompt?: string;

  /**
   * Context log mode only: the run's new input as one or more user
   * messages, for example several queued drafts, or text with image and
   * file parts. Use it instead of `prompt`; setting both is rejected, and
   * so is setting it outside log mode.
   *
   * Each message passes the PreGenerate input-security hooks (secret
   * redaction, guardrails) and is committed as its own `user` entry, in
   * order, before anything is sent. A retry never appends the input again.
   *
   * Messages must be plain JSON: file and image data is a string (base64, a
   * data URL or a URL), never bytes or a `URL` object. Text, file names,
   * and every key and value under `providerOptions` are screened; file and
   * image data is not. A file or image part the version's capability
   * contract excludes is projected as a text placeholder.
   *
   * @example
   * ```typescript
   * await agent.generate({
   *   threadId,
   *   input: [
   *     { role: "user", content: "First draft" },
   *     {
   *       role: "user",
   *       content: [
   *         { type: "text", text: "And this report" },
   *         { type: "file", data: reportBase64, mediaType: "application/pdf", filename: "q3.pdf" },
   *       ],
   *     },
   *   ],
   * });
   * ```
   *
   * @experimental
   */
  input?: UserModelMessage[];

  /** Conversation history - accepts AI SDK message types */
  messages?: ModelMessage[];

  /**
   * Host-defined request class used by generation retry policy.
   *
   * Use `"foreground"` for interactive/user-visible work and `"background"`
   * for non-user-visible work, or define your own class names and map them in
   * {@link AgentOptions.generationRetryPolicy}. When this is omitted, the SDK
   * resolves the effective request class from
   * {@link GenerationRetryPolicy.defaultRequestClass}, then falls back to
   * `"foreground"`.
   *
   * @defaultValue "foreground"
   */
  requestClass?: GenerationRequestClass;

  /**
   * Thread identifier for session persistence.
   *
   * When provided with a checkpointer, the agent will:
   * - Load existing checkpoint for this thread (if any), once per agent
   *   until {@link Agent.invalidateCheckpoint} is called for the thread
   * - Save the checkpoint once, when the call returns normally
   *
   * @example
   * ```typescript
   * // Resume a conversation
   * const result = await agent.generate({
   *   prompt: "Continue",
   *   threadId: "session-123",
   * });
   * ```
   */
  threadId?: string;

  /**
   * Context log mode only: the branch and stream of `threadId` the call runs
   * on. Each defaults to `"main"`. A host uses its own session branch id as
   * `branchId`, and a delegated child its own `streamId`.
   *
   * `branchFrom` declares that the stream continues another branch's path,
   * for example when a user forks the conversation, edits a message or
   * regenerates a reply. On a stream without a head, the call's prepare
   * commits a `branch` transition whose version inherits exactly that path
   * (`parent: { versionId, inheritedCount: entryCount }`) instead of starting
   * a root version. Once the stream has a head, the head must descend from
   * that branch transition, or the call fails with a
   * `ContextLogConflictError` (reason `branch_source_mismatch`) before
   * anything is committed. The reference must be on the same thread and
   * stream id as the call, on another branch.
   *
   * `forkFrom` declares that the stream is a delegated subagent's fork of
   * the parent step that delegated to it (see {@link ContextForkOrigin}).
   * The `task` tool sets it for a `context: "fork"` subagent; a host that
   * continues the child keeps it. On a stream without a head, the call's
   * prepare commits a `fork` transition whose version inherits exactly the
   * path the source manifest committed, under its version's core and
   * contract, and every provider call of the run sends the source
   * manifest's tool definitions and settings unchanged (a tool the child
   * has no executor for is refused when called). Once the stream has a
   * head, the head must descend from that fork, or the call fails with a
   * `ContextLogConflictError` (reason `fork_source_mismatch`) before
   * anything is committed. Cannot be combined with `branchFrom` or with
   * `contextHistory`.
   *
   * Rejected when the agent is not in context log mode.
   *
   * @experimental
   */
  contextStream?: {
    branchId?: string;
    streamId?: string;
    branchFrom?: ContextPathRef;
    forkFrom?: ContextForkOrigin;
  };

  /**
   * Context log mode only: history the host supplies for the run, committed
   * before the run's new input by its first prepare, after every entry has
   * passed the PreGenerate hooks. With `root`, it imports a stream's history
   * as its first version; without, it appends to the head's path. See
   * {@link ContextHistoryInput}.
   *
   * @experimental
   */
  contextHistory?: import("./context-log/types.js").ContextHistoryInput;

  /**
   * Context log mode only: tool calls the host already ran for the run, with
   * their results, committed **after** the run's new input by its first
   * prepare, so the first model request already holds them and the model
   * makes no call for them. For example, a skill the user invoked by name,
   * loaded with the run's own `skill` tool before the run starts. See
   * {@link ContextSettledToolCallsInput}.
   *
   * @example
   * ```typescript
   * // The host runs the agent's own `skill` tool (from getActiveTools()).
   * const result = await runSkillTool(agent, { skill_name: "orders" });
   * await agent.generate({
   *   threadId,
   *   input: [{ role: "user", content: "/orders process this one" }],
   *   contextSettledToolCalls: {
   *     entries: [
   *       {
   *         key: "load:1:call",
   *         message: {
   *           role: "assistant",
   *           content: [{ type: "tool-call", toolCallId: "load-1", toolName: "skill", input: { skill_name: "orders" } }],
   *         },
   *       },
   *       {
   *         key: "load:1:result",
   *         message: {
   *           role: "tool",
   *           content: [{ type: "tool-result", toolCallId: "load-1", toolName: "skill", output: { type: "json", value: result } }],
   *         },
   *       },
   *     ],
   *   },
   * });
   * ```
   *
   * @experimental
   */
  contextSettledToolCalls?: import("./context-log/types.js").ContextSettledToolCallsInput;

  /** Maximum tokens to generate */
  maxTokens?: number;

  /**
   * Temperature for sampling (higher = more random).
   * @defaultValue Model default
   */
  temperature?: number;

  /**
   * Reasoning effort for the call, passed straight through to the AI SDK's
   * `reasoning` call setting. Providers translate it to their own control
   * (for example a thinking budget or `reasoning_effort`).
   *
   * When unset the SDK sends nothing and the provider applies its default,
   * as before. Provider-specific thinking settings in `providerOptions` still
   * apply; how the two combine is up to the provider.
   *
   * @defaultValue Provider default
   */
  reasoning?: ReasoningEffort;

  /** Sequences that will stop generation */
  stopSequences?: string[];

  /** Abort signal for cancellation */
  signal?: AbortSignal;

  /**
   * Cooperative pause hook evaluated as a stop condition after each completed
   * step (model generation + tool executions).
   *
   * When it returns `true`, the generation loop stops cleanly at the step
   * boundary instead of starting the next model call. The generation then
   * returns normally, so its single end-of-call checkpoint save includes the
   * last completed step and a later call for the same `threadId` continues
   * from that boundary. This is the primitive for draining in-flight runs
   * before a process shuts down, or for bounding a run to a fixed number of
   * steps.
   *
   * Every generation mode saves the checkpoint once, when the call returns
   * normally. Steps completed by a call that throws or is aborted are not in
   * the checkpoint; hosts that need per-step durability record it in their
   * own storage.
   *
   * The final step's `finishReason` distinguishes the two stop cases: a paused
   * boundary reports `tool-calls` (the model still wanted tools), while a
   * naturally finished turn reports `stop`.
   *
   * @defaultValue undefined (never pause)
   *
   * @example
   * ```typescript
   * let draining = false;
   * process.on("SIGTERM", () => { draining = true; });
   *
   * const stream = await agent.stream({
   *   prompt,
   *   threadId,
   *   shouldStopAfterStep: () => draining,
   * });
   * ```
   */
  shouldStopAfterStep?: () => boolean;

  /**
   * Reads user messages that arrived while the generation runs, so the
   * running turn can take them: a message a user sends while the agent is
   * working reaches the model as a real user message instead of waiting for
   * the next run.
   *
   * Called once before each tool-loop step after the first, after every tool
   * result of the previous step is settled and before the next model call.
   * The messages it returns are appended after those tool results, in order,
   * and stay in every later step. Never called for the first step, nor for a
   * provider retry of a call: a retry sends exactly the request it retries.
   * A generation that ends without another step (the model replied without
   * calling tools, or a stop condition ended the loop) does not call it; the
   * host decides what to do with input that is still pending, for example
   * start a follow-up run.
   *
   * Return every message that is still pending; the SDK skips ids it
   * already delivered. Ids that are already in the conversation (a resumed
   * run, or a host that has not processed the commit callback yet) are not
   * delivered again, and are reported to
   * {@link GenerateOptions.onPendingUserInputCommitted} as `alreadyCommitted`
   * instead. If the function rejects, the generation fails.
   *
   * In context log mode each message is screened by the PreGenerate hooks
   * (secret redaction, guardrails) like the run's input, then committed as
   * a `user` entry keyed `steer:<id>` before the request that carries it is
   * sent; a compaction in the same step keeps it after the compacted
   * context. Messages must be plain JSON, as for {@link GenerateOptions.input}.
   * A later run recognises an id while its entry is on the path; once a
   * compaction has summarised it, the host must already have processed the
   * commit.
   *
   * Outside log mode the message is appended to the tracked transcript, so
   * the checkpoint saved at the end of the run includes it, with its id under
   * `providerOptions.agentSdk.pendingUserInputId`, which providers ignore;
   * that is how a resumed run recognises it. A retry or fallback attempt of
   * the same run starts again from the checkpoint with the messages already
   * delivered appended. PreGenerate hooks do not see it.
   *
   * @experimental
   *
   * @example
   * ```typescript
   * const stream = await agent.stream({
   *   threadId,
   *   prompt,
   *   pendingUserInput: async () =>
   *     queue.pending().map((draft) => ({ id: draft.id, message: draft.message })),
   *   onPendingUserInputCommitted: (ids) => queue.markDelivered(ids),
   * });
   * ```
   */
  pendingUserInput?: () => Promise<PendingUserMessage[]>;

  /**
   * Called with the ids of messages from
   * {@link GenerateOptions.pendingUserInput} once they are part of the
   * conversation: in context log mode after their entries are committed to
   * the log, otherwise after they are appended to the tracked transcript.
   * Either way it is awaited before the model call that carries them is
   * sent, so a host can record the delivery before that step's output.
   *
   * `ids` are the messages this generation delivered, in order.
   * `commit.alreadyCommitted` are ids it skipped because they were already
   * in the conversation (see {@link PendingUserInputCommit}); those are
   * reported in their own call, with `ids` empty, when they are read. Each
   * id is reported once per attempt. An error the callback throws is
   * ignored, because the messages are already delivered.
   *
   * @experimental
   */
  onPendingUserInputCommitted?: (
    ids: string[],
    commit: PendingUserInputCommit,
  ) => void | Promise<void>;

  /**
   * Per-generation instruction layers to expose to the prompt builder.
   *
   * These are appended after any agent-level `instructionLayers`, while still
   * respecting each layer's own `precedence` value during rendering.
   */
  instructionLayers?: import("./prompt-builder/index.js").PromptInstructionLayer[];

  /**
   * Per-generation structured memory inputs to expose to the prompt builder.
   *
   * These are merged with any agent-level `memory` configuration.
   */
  memory?: import("./prompt-builder/index.js").PromptMemoryContext;

  // === AI SDK Passthrough Options ===

  /**
   * Structured output specification.
   * @see https://ai-sdk.dev/docs/ai-sdk-core/generating-structured-data
   *
   * @example
   * ```typescript
   * import { Output } from "ai";
   *
   * output: Output.object({
   *   schema: z.object({ summary: z.string() })
   * })
   * ```
   */
  output?: ReturnType<typeof Output.object> | ReturnType<typeof Output.array>;

  /**
   * Provider-specific options passed directly to generateText/streamText.
   * Use this for features like extended thinking, reasoning effort, etc.
   *
   * @example
   * ```typescript
   * providerOptions: {
   *   anthropic: { thinking: { type: 'enabled', budgetTokens: 10000 } }
   * }
   * ```
   */
  // biome-ignore lint/suspicious/noExplicitAny: Provider options vary by AI provider (Anthropic, OpenAI, etc.)
  providerOptions?: any;

  /**
   * Additional headers for API requests.
   * Useful for custom authentication or provider-specific headers.
   */
  headers?: Record<string, string>;

  /**
   * OpenTelemetry telemetry configuration, passed straight through to
   * the underlying `generateText`/`streamText` calls. When enabled and a
   * telemetry integration is registered (AI SDK 7 moves OpenTelemetry into
   * the separate `@ai-sdk/otel` package, registered via `registerTelemetry`),
   * the AI SDK emits `ai.*` spans with full `gen_ai.*` semantic-convention
   * attributes for each model invocation, plus tool-call spans for tools
   * executed through the SDK.
   *
   * The SDK does not enable, transform, or interpret this option — it is
   * a pure passthrough to the AI SDK.
   *
   * Note: `recordInputs` and `recordOutputs` default to `true`, so prompts
   * and completions are captured unless you set them to `false` (e.g. to
   * avoid sending sensitive content to your telemetry backend).
   *
   * @see https://ai-sdk.dev/docs/ai-sdk-core/telemetry
   *
   * @example
   * ```typescript
   * const result = await agent.generate({
   *   prompt: "Hello",
   *   telemetry: {
   *     isEnabled: true,
   *     functionId: "my-agent",
   *     recordInputs: false, // omit prompts from spans
   *     recordOutputs: false, // omit completions from spans
   *   },
   * });
   * ```
   */
  telemetry?: TelemetryOptions;

  /**
   * Deprecated alias for {@link GenerateOptions.telemetry}, retained for
   * backwards compatibility with AI SDK 6 call sites. When both are set,
   * `telemetry` takes precedence.
   *
   * @deprecated Use {@link GenerateOptions.telemetry} instead. The underlying
   * AI SDK 7 type no longer accepts the v6 `metadata`/`tracer` fields; provide
   * custom attributes via a registered telemetry integration instead.
   */
  experimental_telemetry?: TelemetryOptions;

  /**
   * Callback invoked when the stream writer becomes available.
   *
   * This is only called by `streamDataResponse()` and provides access to the
   * underlying `UIMessageStreamWriter` for custom data streaming. Useful for
   * setting up log transports that write to the stream.
   *
   * @example
   * ```typescript
   * // Stream logs to the client via the writer
   * const logEntries: LogEntry[] = [];
   * const logTransport: LogTransport = {
   *   name: "stream",
   *   write: (entry) => {
   *     // Will be updated when writer is ready
   *     if (writerRef.current) {
   *       writerRef.current.write({ type: "data", value: { type: "log", entry } });
   *     }
   *   },
   * };
   *
   * return agent.streamDataResponse({
   *   messages,
   *   onStreamWriterReady: (writer) => {
   *     writerRef.current = writer;
   *   },
   * });
   * ```
   */
  onStreamWriterReady?: (writer: UIMessageStreamWriter) => void;

  /**
   * Request-local streaming context for this generation's tools.
   *
   * `generate()`, `stream()` and `streamRaw()` hand this context to function-based plugin tools (as `ctx`), to `call_tool` and MCP
   * tools, to every tool through
   * {@link ExtendedToolExecutionOptions.streamingContext}, and to the task
   * tool so subagents registered with `streaming: true` can stream into it.
   * Subagents without `streaming: true` never see the parent's writer.
   * Follow-up generations for background tasks keep the same context.
   *
   * Tools are built per request, so two concurrent generations on one agent
   * with different contexts never share a writer. `streamDataResponse()`
   * creates its own writer and rejects this option with a
   * `ConfigurationError`.
   *
   * @example
   * ```typescript
   * for await (const part of agent.stream({
   *   prompt,
   *   streamingContext: { writer: { write: (chunk) => emitToClient(chunk) } },
   * })) {
   *   // plugin tools' ctx.writer.write(...) reaches emitToClient
   * }
   * ```
   */
  streamingContext?: StreamingContext;

  /**
   * Internal flag to skip compaction during summary generation.
   * @internal
   */
  _skipCompaction?: boolean;

  /**
   * Internal execution/run identifier used to correlate resumed generations.
   * @internal
   */
  _runId?: string;

  /**
   * Internal fallback history for `threadId`. Before PreGenerate hooks run,
   * the agent drops it when it has a checkpoint for the thread, and otherwise
   * places it before `messages`, so hooks see it as ordinary input.
   * `AgentSession` uses it so its own copy of the history is never sent on
   * top of the checkpoint.
   * @internal
   */
  _historyUnlessCheckpointed?: ModelMessage[];

  /**
   * Internal: the checkpoint for `threadId` that decided
   * `_historyUnlessCheckpointed` (`checkpoint: undefined` for a miss). Message
   * assembly uses it instead of loading again, so both decisions see the same
   * snapshot even if a hook or another writer changes the store in between.
   * @internal
   */
  _checkpointSnapshot?: { threadId: string; checkpoint: Checkpoint | undefined };

  /**
   * Internal, context log mode only: state shared by every attempt of one run.
   * `id` is fixed when the run starts and keys the run's new input entries, so
   * a retry finds the input it already committed instead of appending it
   * again. `ordinal` and `attempt` number the run's model calls.
   * `inputCommitted` is set once a prepare committed the run's input, so a
   * retry never appends it again, even after a compaction summarised it off
   * the path.
   * @internal
   */
  _logRun?: {
    id: string;
    ordinal: number;
    attempt: number;
    lastInputDigest?: string;
    inputCommitted?: boolean;
  };

  /**
   * Internal, outside context log mode: pending user input the run
   * delivered, shared by its attempts, so a retry or fallback attempt that
   * starts again from the checkpoint keeps it. Fresh for every run.
   * @internal
   */
  _pendingInputRun?: { delivered: UserModelMessage[] };

  /**
   * Internal, context log mode only: a delegation's claim on its child
   * stream. Every call refuses to plan unless the stream's head is still at
   * the revision this delegation last left it, so a second delivery of the
   * same delegation can never append to it. Continuations that spread the
   * options keep the same claim.
   * @internal
   */
  _contextClaim?: DelegationStreamClaim;
}

/**
 * Telemetry-safe token usage breakdown for a generation or streamed response.
 *
 * This supplements the raw AI SDK {@link LanguageModelUsage} shape with
 * provider-specific categories that are useful for observability, while staying
 * stable enough to expose in logs, traces, and structured events.
 *
 * @category Observability
 */
export interface ExecutionUsageTelemetry {
  /** Input token count */
  inputTokens?: number;

  /** Output token count */
  outputTokens?: number;

  /** Total token count */
  totalTokens?: number;

  /** Input tokens written into a prompt cache, when the provider exposes them */
  cacheCreationInputTokens?: number;

  /** Input tokens read from a prompt cache, when the provider exposes them */
  cacheReadInputTokens?: number;
}

/**
 * Correlation and performance metadata for a single agent execution/run.
 *
 * `threadId` identifies the long-lived conversation/session, while `runId`
 * identifies a single execution within that thread. This metadata is suitable
 * for traces, logs, audit records, and event stores. It should not be used as a
 * high-cardinality metric label.
 *
 * @category Observability
 */
export interface ExecutionTelemetry {
  /** Stable identifier for this execution/run */
  runId: string;

  /** Conversation/session identifier when available */
  threadId?: string;

  /** Requested model identifier if known */
  requestedModelId?: string;

  /** Requested model provider if known */
  requestedModelProvider?: string;

  /** Model identifier reported by the provider if known */
  modelId?: string;

  /** Model provider inferred from the model identifier or object if known */
  modelProvider?: string;

  /** Total execution duration in milliseconds */
  durationMs?: number;

  /** Streaming time-to-first-token in milliseconds */
  timeToFirstTokenMs?: number;

  /** Streaming output throughput in tokens/sec */
  outputTokensPerSecond?: number;

  /** Normalized token usage breakdown */
  usage?: ExecutionUsageTelemetry;
}

/**
 * Result from a completed generation request.
 *
 * This is returned when the agent completes successfully without interruption.
 *
 * @category Agent
 */
export interface GenerateResultComplete {
  /** Status indicating the generation completed successfully */
  status: "complete";

  /** Execution metadata for correlation and observability */
  telemetry?: ExecutionTelemetry;

  /** The generated text */
  text: string;

  /** Token usage information (AI SDK type) */
  usage?: LanguageModelUsage;

  /** Reason why generation finished */
  finishReason: FinishReason;

  /** Structured output if responseSchema was provided */
  output?: unknown;

  /** All steps from the generation (includes tool calls) */
  steps: GenerateStep[];
}

/**
 * Partial result data available when generation is interrupted.
 *
 * @category Agent
 */
export interface PartialGenerateResult {
  /** Text generated before the interrupt */
  text: string;

  /** Steps completed before the interrupt */
  steps: GenerateStep[];

  /** Token usage up to the point of interruption */
  usage?: LanguageModelUsage;
}

/**
 * Result from an interrupted generation request.
 *
 * This is returned when the agent pauses for user input (e.g., tool approval,
 * custom questions during tool execution).
 *
 * @example
 * ```typescript
 * const result = await agent.generate({ prompt, threadId });
 *
 * if (result.status === "interrupted") {
 *   const { interrupt } = result;
 *
 *   if (isApprovalInterrupt(interrupt)) {
 *     const approved = await askUser(`Run ${interrupt.request.toolName}?`);
 *     return agent.resume(threadId, interrupt.id, { approved });
 *   }
 * }
 * ```
 *
 * @category Agent
 */
export interface GenerateResultInterrupted {
  /** Status indicating the generation was interrupted */
  status: "interrupted";

  /** Execution metadata for correlation and observability */
  telemetry?: ExecutionTelemetry;

  /** The interrupt that caused the pause */
  interrupt: Interrupt;

  /** Partial results available at the time of interruption */
  partial?: PartialGenerateResult;
}

/**
 * Result from a generation request.
 *
 * This is a discriminated union - check `status` to determine the result type:
 * - `"complete"`: Generation finished successfully
 * - `"interrupted"`: Generation paused for user input
 *
 * @example
 * ```typescript
 * const result = await agent.generate({ prompt, threadId });
 *
 * if (result.status === "complete") {
 *   console.log(result.text);
 * } else if (result.status === "interrupted") {
 *   // Handle interrupt
 *   const response = await handleInterrupt(result.interrupt);
 *   return agent.resume(threadId, result.interrupt.id, response);
 * }
 * ```
 *
 * @category Agent
 */
export type GenerateResult = GenerateResultComplete | GenerateResultInterrupted;

// =============================================================================
// Result Type Guards
// =============================================================================

/**
 * Type guard to check if a generation result is complete.
 *
 * @param result - The generation result to check
 * @returns True if the result is a complete result
 *
 * @example
 * ```typescript
 * const result = await agent.generate({ prompt, threadId });
 *
 * if (isCompleteResult(result)) {
 *   console.log("Generation complete:", result.text);
 * } else {
 *   console.log("Generation interrupted:", result.interrupt.type);
 * }
 * ```
 *
 * @category Agent
 */
export function isCompleteResult(result: GenerateResult): result is GenerateResultComplete {
  return result.status === "complete";
}

/**
 * Type guard to check if a generation result is interrupted.
 *
 * @param result - The generation result to check
 * @returns True if the result is an interrupted result
 *
 * @example
 * ```typescript
 * const result = await agent.generate({ prompt, threadId });
 *
 * if (isInterruptedResult(result)) {
 *   const { interrupt } = result;
 *   // Handle the interrupt...
 * }
 * ```
 *
 * @category Agent
 */
export function isInterruptedResult(result: GenerateResult): result is GenerateResultInterrupted {
  return result.status === "interrupted";
}

/**
 * A single step in the generation process.
 *
 * @category Agent
 */
export interface GenerateStep {
  /** Text generated in this step */
  text: string;

  /** Tool calls made in this step */
  toolCalls: ToolCallResult[];

  /** Tool results from this step */
  toolResults: ToolResultPart[];

  /** Finish reason for this step */
  finishReason: FinishReason;

  /** Usage for this step */
  usage?: LanguageModelUsage;
}

/**
 * A tool call made by the model.
 *
 * @category Agent
 */
export interface ToolCallResult {
  /** Unique identifier for this tool call */
  toolCallId: string;

  /** Name of the tool that was called */
  toolName: string;

  /** Arguments passed to the tool */
  input: unknown;
}

/**
 * Result from a tool execution.
 *
 * @category Agent
 */
export interface ToolResultPart {
  /** The tool call ID this result corresponds to */
  toolCallId: string;

  /** Name of the tool */
  toolName: string;

  /** The result from the tool */
  output: unknown;
}

/**
 * Reason why the model finished generating.
 *
 * - `stop` - Model generated a stop sequence or natural end
 * - `length` - Maximum tokens reached
 * - `tool-calls` - Model requested tool calls
 * - `error` - An error occurred
 * - `other` - Other/unknown reason
 *
 * @category Types
 */
export type FinishReason = "stop" | "length" | "tool-calls" | "error" | "other";

/**
 * Core tool names that can be disabled.
 *
 * @category Types
 */
export type CoreToolName =
  | "read"
  | "write"
  | "edit"
  | "glob"
  | "grep"
  | "bash"
  | "todo_write"
  | "task"
  | "task_output"
  | "kill_task"
  | "list_tasks"
  | "skill"
  | "search_tools"
  | "call_tool";

/**
 * A part from streaming generation.
 * Aligns with AI SDK stream parts plus agent-specific events.
 *
 * @category Agent
 */
export type StreamPart =
  | { type: "text-delta"; text: string }
  | { type: "reasoning-start"; id?: string }
  | { type: "reasoning-delta"; id?: string; text: string }
  | { type: "reasoning-end"; id?: string }
  | { type: "tool-input-start"; toolCallId: string; toolName?: string }
  | { type: "tool-input-delta"; toolCallId: string; toolName?: string; inputTextDelta: string }
  | { type: "tool-input-end"; toolCallId: string; toolName?: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
  | { type: "tool-result"; toolCallId: string; toolName: string; output: unknown }
  // Emitted when a tool call fails: either `execute()` rejected, or the call
  // was invalid before execution (unknown tool name, malformed input). The
  // model still receives the failure and may continue; consumers need this
  // part to resolve the matching `tool-call` instead of treating it as lost.
  | { type: "tool-error"; toolCallId: string; toolName: string; input?: unknown; error: unknown }
  // Emitted when a tool call that required approval was denied.
  | { type: "tool-output-denied"; toolCallId: string; toolName: string }
  // `providerMetadata` is the final model call's provider metadata (AI SDK only
  // carries it per step, on `finish-step`), for example Anthropic's
  // `stopDetails` on a refusal. Absent when the provider sent none.
  | {
      type: "finish";
      finishReason: FinishReason;
      usage?: LanguageModelUsage;
      providerMetadata?: ProviderMetadata;
    }
  | { type: "error"; error: Error }
  // Lifecycle events. A "turn" is one round-trip to the model (one assistant
  // message). A `generate()`/`stream()` invocation produces one or more turns
  // until the loop terminates. These events make turn boundaries explicit so
  // callers do not need to derive them from `step-start`/`step-finish` chunks
  // or invent message IDs themselves.
  //
  // `turn-start` always precedes the first content delta of a new assistant
  // message. `turn-end` always follows the last delta of that message. Tool
  // input lifecycle events (`tool-input-start`/`tool-input-delta`/
  // `tool-input-end`) can appear between them before the authoritative
  // `tool-call`, and tool results can appear as `tool-result`.
  | { type: "turn-start"; messageId?: string }
  | {
      type: "turn-end";
      messageId?: string;
      finishReason?: FinishReason;
      usage?: LanguageModelUsage;
      /** This model call's provider metadata, when the provider sent any. */
      providerMetadata?: ProviderMetadata;
    }
  // Agent-specific events
  | { type: "subagent-spawn"; data: AgentDataTypes["subagent-spawn"] }
  | { type: "subagent-complete"; data: AgentDataTypes["subagent-complete"] }
  | { type: "agent-progress"; data: AgentDataTypes["agent-progress"] };

// =============================================================================
// Plugins
// =============================================================================

/**
 * Configuration for a plugin's dedicated subagent.
 *
 * When a plugin defines a `subagent`, the tools listed here are scoped to
 * an auto-created subagent instead of the main agent's context. The main
 * agent delegates to this subagent via the `task` tool.
 *
 * @example
 * ```typescript
 * definePlugin({
 *   name: "github",
 *   subagent: {
 *     description: "GitHub specialist",
 *     prompt: "You handle GitHub operations.",
 *     model: haiku,
 *     tools: { list_issues, create_pr },
 *   },
 * });
 * ```
 *
 * @category Plugins
 */
export interface PluginSubagent {
  /** Description of what this subagent specializes in */
  description: string;

  /**
   * System prompt for the subagent.
   * @defaultValue `You are a ${plugin.name} specialist. Complete the requested task using available tools and return a clear summary.`
   */
  prompt?: string;

  /** Model override for the subagent. Inherits from parent agent if omitted. */
  model?: LanguageModel;

  /** Tools scoped to this subagent */
  tools: ToolSet;
}

/**
 * A plugin that extends agent functionality.
 *
 * Plugins can provide tools, skills, hooks, and initialization logic.
 *
 * @example
 * ```typescript
 * const plugin: AgentPlugin = {
 *   name: "my-plugin",
 *   description: "Adds useful tools",
 *   tools: { myTool: tool({ ... }) },
 *   setup: async (agent) => {
 *     console.log("Plugin initialized for agent:", agent.id);
 *   },
 * };
 * ```
 *
 * @category Plugins
 */
export interface AgentPlugin {
  /** Unique name identifying this plugin */
  name: string;

  /** Human-readable description of what this plugin does */
  description?: string;

  /**
   * Initialize the plugin when it's loaded into an agent.
   * @param agent - The agent instance loading this plugin
   */
  setup?(agent: Agent): void | Promise<void>;

  /**
   * Tools provided by this plugin.
   *
   * Can be a static ToolSet or a function that receives StreamingContext.
   * Use a function when you need to stream data to the client during tool execution.
   *
   * @example
   * ```typescript
   * // Static tools (no streaming)
   * tools: {
   *   myTool: tool({ ... }),
   * }
   *
   * // Streaming-aware tools
   * tools: (ctx) => ({
   *   myTool: tool({
   *     execute: async (input) => {
   *       if (ctx.writer) {
   *         ctx.writer.write({ type: "data", value: { type: "progress", value: 50 } });
   *       }
   *       return result;
   *     },
   *   }),
   * })
   * ```
   */
  tools?: ToolSet | StreamingToolsFactory;

  /**
   * MCP server configuration for external tool integration.
   *
   * When provided, the agent will connect to this MCP server and expose
   * its tools with the naming pattern `mcp__<server-name>__<tool-name>`.
   *
   * @example
   * ```typescript
   * const githubPlugin = definePlugin({
   *   name: "github",
   *   mcpServer: {
   *     type: "stdio",
   *     command: "npx",
   *     args: ["-y", "@modelcontextprotocol/server-github"],
   *     env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
   *   },
   * });
   * ```
   */
  mcpServer?: MCPServerConfig;

  /** Skills provided by this plugin */
  skills?: import("./tools/skills.js").SkillDefinition[];

  /** Hooks provided by this plugin. Merged into the agent's hook registration during initialization. */
  hooks?: HookRegistration;

  /**
   * Context producers provided by this plugin. In context log mode they run
   * before each call, after the agent's own `contextLog.producers`, and
   * append `runtime_context` entries. Producer names must be unique across
   * the agent and its plugins. Ignored when log mode is off.
   *
   * @experimental
   * @see {@link ContextProducer}
   */
  contextProducers?: readonly ContextProducer[];

  /**
   * When true, this plugin's tools are accessible only via `call_tool` proxy.
   *
   * In `pluginLoading: "proxy"` mode, all plugins are deferred by default.
   * In `pluginLoading: "eager"`, only plugins with `deferred: true`
   * are proxied; the rest load eagerly as before.
   *
   * Deferred tools are discoverable via `search_tools` and callable via `call_tool`,
   * but never added to the active tool set — keeping the schema stable and cacheable.
   * This works for both static tool sets and function-based tools created from
   * {@link StreamingContext}. For function-based tools, discovery metadata is
   * derived with `writer: null`, and `call_tool` receives the live streaming
   * context during `streamDataResponse()`.
   *
   * @defaultValue false
   */
  deferred?: boolean;

  /**
   * Subagent configuration for this plugin.
   *
   * When provided, the tools defined here are scoped to an auto-created subagent
   * instead of being loaded into the main agent's context. The main agent
   * delegates to this subagent via the `task` tool.
   *
   * Tools on `plugin.tools` go to the main agent; tools on `plugin.subagent.tools`
   * go to a dedicated subagent. A plugin can have both.
   *
   * @example
   * ```typescript
   * definePlugin({
   *   name: "github",
   *   subagent: {
   *     description: "GitHub specialist",
   *     prompt: "You handle GitHub operations.",
   *     model: haiku,
   *     tools: { list_issues, create_pr },
   *   },
   * });
   * ```
   */
  subagent?: PluginSubagent;
}

/**
 * Options for the {@link definePlugin} helper function.
 *
 * @category Plugins
 */
export interface PluginOptions {
  /** Unique name identifying this plugin */
  name: string;

  /** Human-readable description of what this plugin does */
  description?: string;

  /**
   * Initialize the plugin when it's loaded into an agent.
   * @param agent - The agent instance loading this plugin
   */
  setup?: (agent: Agent) => void | Promise<void>;

  /**
   * Tools provided by this plugin.
   *
   * Can be a static ToolSet or a function that receives StreamingContext.
   * Use a function when you need to stream data to the client during tool execution.
   */
  tools?: ToolSet | StreamingToolsFactory;

  /**
   * MCP server configuration for external tool integration.
   */
  mcpServer?: MCPServerConfig;

  /** Skills provided by this plugin */
  skills?: import("./tools/skills.js").SkillDefinition[];

  /** Hooks provided by this plugin. Merged into the agent's hook registration during initialization. */
  hooks?: HookRegistration;

  /**
   * Context producers provided by this plugin (log mode only).
   *
   * @experimental
   * @see {@link AgentPlugin.contextProducers}
   */
  contextProducers?: readonly ContextProducer[];

  /**
   * When true, this plugin's tools are accessible only via `call_tool` proxy.
   * Supports both static tools and function-based tools created from
   * {@link StreamingContext}.
   * @see {@link AgentPlugin.deferred}
   * @defaultValue false
   */
  deferred?: boolean;

  /**
   * Subagent configuration for this plugin.
   * @see {@link AgentPlugin.subagent}
   */
  subagent?: PluginSubagent;
}

// =============================================================================
// Skills
// =============================================================================

/**
 * Options for the {@link defineSkill} helper function.
 *
 * Used to create programmatic skills. For file-based skills,
 * use {@link loadSkillFromDirectory} or {@link loadSkillsFromDirectories}.
 *
 * @example
 * ```typescript
 * import { defineSkill } from "@lleverage-ai/agent-sdk";
 *
 * const dataSkill = defineSkill({
 *   name: "data-exploration",
 *   description: "Query and visualize data",
 *   instructions: "Use getSchema first to see available columns.",
 *   license: "MIT",
 * });
 * ```
 *
 * @category Tools
 */
export interface SkillOptions {
  /** Name of the skill (1-64 chars, lowercase + hyphens) */
  name: string;

  /** Description of what this skill does (1-1024 chars) */
  description: string;

  /** Instructions to provide when this skill is loaded */
  instructions: string | ((args?: string) => string);

  /** Optional tools specific to this skill (AI SDK ToolSet) */
  tools?: ToolSet;

  /** Optional license for this skill */
  license?: string;

  /** Optional compatibility requirements (max 500 chars) */
  compatibility?: string;

  /** Optional arbitrary metadata */
  metadata?: Record<string, string>;

  /**
   * Path to skill directory containing SKILL.md.
   * @see {@link import("./tools/skills.js").SkillDefinition.skillPath}
   */
  skillPath?: string;
}

// =============================================================================
// Hooks - Unified System (Claude SDK Aligned)
// =============================================================================

/**
 * Types of events that can trigger hooks.
 *
 * Hook names follow Claude Code conventions for consistency.
 * @see https://code.claude.com/docs/en/hooks
 *
 * @category Hooks
 */
export type HookEvent =
  // Session lifecycle
  | "SessionStart"
  | "SessionEnd"

  // User input
  | "UserPromptSubmit"

  // Generation lifecycle
  | "PreGenerate"
  | "PostGenerate"
  | "PostGenerateFailure"
  | "GenerationRetryDecision"

  // Tool lifecycle
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"

  // Subagent lifecycle
  | "SubagentStart"
  | "SubagentStop"

  // Agent completion
  | "Stop"

  // Context
  | "PreCompact"
  | "PostCompact"

  // Checkpoint lifecycle
  | "PreCheckpointSave"
  | "PostCheckpointSave"
  | "PreCheckpointLoad"
  | "PostCheckpointLoad"

  // Interrupt lifecycle
  | "InterruptRequested"
  | "InterruptResolved"

  // MCP connection lifecycle
  | "MCPConnectionFailed"
  | "MCPConnectionRestored"

  // Tool registry lifecycle
  | "ToolRegistered"
  | "ToolLoadError"

  // Plugin-defined custom hook events
  | "Custom";

// =============================================================================
// New Unified Hook System Types
// =============================================================================

/**
 * Common fields in all hook inputs.
 * @category Hooks
 */
export interface BaseHookInput {
  /** The event type that triggered this hook */
  hook_event_name: HookEvent;
  /** Session identifier */
  session_id: string;
  /** Current working directory */
  cwd: string;
  /** Execution metadata when the SDK can provide it */
  telemetry?: ExecutionTelemetry;
}

/**
 * Input for PreToolUse hooks.
 * @category Hooks
 */
export interface PreToolUseInput extends BaseHookInput {
  hook_event_name: "PreToolUse";
  /** Name of the tool about to be executed */
  tool_name: string;
  /** Input parameters for the tool */
  tool_input: Record<string, unknown>;
}

/**
 * Input for PostToolUse hooks.
 * @category Hooks
 */
export interface PostToolUseInput extends BaseHookInput {
  hook_event_name: "PostToolUse";
  /** Name of the tool that was executed */
  tool_name: string;
  /** Input parameters for the tool */
  tool_input: Record<string, unknown>;
  /** Result from the tool execution */
  tool_response: unknown;
  /**
   * `true` when `tool_response` came from a `PreToolUse` `respondWith`
   * short-circuit rather than the tool's own `execute`. Hooks that
   * record tool activity (audit logs, metrics, side-effects) can use
   * this to distinguish intercepted calls from real ones.
   * @defaultValue undefined
   */
  tool_result_synthetic?: boolean;
}

/**
 * Input for PostToolUseFailure hooks.
 * @category Hooks
 */
export interface PostToolUseFailureInput extends BaseHookInput {
  hook_event_name: "PostToolUseFailure";
  /** Name of the tool that failed */
  tool_name: string;
  /** Input parameters for the tool */
  tool_input: Record<string, unknown>;
  /** Error message or error object */
  error: string | Error;
}

/**
 * Input for PreGenerate hooks.
 * @category Hooks
 */
export interface PreGenerateInput extends BaseHookInput {
  hook_event_name: "PreGenerate";
  /** Generation options */
  options: GenerateOptions;
}

/**
 * Input for PostGenerate hooks.
 * @category Hooks
 */
export interface PostGenerateInput extends BaseHookInput {
  hook_event_name: "PostGenerate";
  /** Generation options */
  options: GenerateOptions;
  /**
   * Generated result.
   * Note: PostGenerate is only called for complete results - interrupts
   * are returned immediately without calling PostGenerate hooks.
   */
  result: GenerateResultComplete;
}

/**
 * Input for PostGenerateFailure hooks.
 * @category Hooks
 */
export interface PostGenerateFailureInput extends BaseHookInput {
  hook_event_name: "PostGenerateFailure";
  /** Generation options */
  options: GenerateOptions;
  /** Error that occurred */
  error: Error;
  /** Request class associated with the failed request. */
  requestClass?: GenerationRequestClass;
  /** Classified failure metadata when available. */
  failureClassification?: GenerationFailureClassification;
  /** Consecutive overload count before the retry decision is applied. */
  consecutiveOverloadCount?: number;
}

/**
 * Input for GenerationRetryDecision hooks.
 * @category Hooks
 */
export interface GenerationRetryDecisionInput extends BaseHookInput {
  hook_event_name: "GenerationRetryDecision";
  /**
   * Generation options that will be used for the next attempt.
   *
   * These may have been updated from the options used for the failed request.
   */
  options: GenerateOptions;
  /** Error that triggered the retry evaluation. */
  error: Error;
  /** Request class associated with the failed request. */
  requestClass: GenerationRequestClass;
  /** Classified failure metadata. */
  failureClassification: GenerationFailureClassification;
  /** Retry attempt at the time the decision was made. */
  retryAttempt: number;
  /** Consecutive overload count including the current failure when applicable. */
  consecutiveOverloadCount: number;
  /** Final retry outcome. */
  decision: "retry" | "fallback" | "fail";
  /** Source that produced the decision. */
  decisionSource: "hooks" | "policy" | "none";
  /** Delay before retrying in milliseconds. */
  retryDelayMs: number;
}

/**
 * Input for SubagentStart hooks.
 * @category Hooks
 */
export interface SubagentStartInput extends BaseHookInput {
  hook_event_name: "SubagentStart";
  /** Unique identifier for the subagent */
  agent_id: string;
  /** Type of subagent */
  agent_type: string;
  /** Task prompt for the subagent */
  prompt?: string;
}

/**
 * Input for SubagentStop hooks.
 * @category Hooks
 */
export interface SubagentStopInput extends BaseHookInput {
  hook_event_name: "SubagentStop";
  /** Unique identifier for the subagent */
  agent_id: string;
  /** Type of subagent */
  agent_type: string;
  /** Result from subagent execution */
  result?: unknown;
  /** Error from subagent execution */
  error?: Error;
}

/**
 * Input for MCPConnectionFailed hooks.
 * @category Hooks
 */
export interface MCPConnectionFailedInput extends BaseHookInput {
  hook_event_name: "MCPConnectionFailed";
  /** Name of the MCP server that failed to connect */
  server_name: string;
  /** Server configuration */
  config: MCPServerConfig;
  /** Error that occurred during connection */
  error: Error;
}

/**
 * Input for MCPConnectionRestored hooks.
 * @category Hooks
 */
export interface MCPConnectionRestoredInput extends BaseHookInput {
  hook_event_name: "MCPConnectionRestored";
  /** Name of the MCP server that was restored */
  server_name: string;
  /** Number of tools now available from this server */
  tool_count: number;
}

/**
 * Input for ToolRegistered hooks.
 * @category Hooks
 */
export interface ToolRegisteredInput extends BaseHookInput {
  hook_event_name: "ToolRegistered";
  /** Name of the tool that was registered */
  tool_name: string;
  /** Tool description */
  description: string;
  /** Source plugin or server (if any) */
  source?: string;
}

/**
 * Input for ToolLoadError hooks.
 * @category Hooks
 */
export interface ToolLoadErrorInput extends BaseHookInput {
  hook_event_name: "ToolLoadError";
  /** Name of the tool that failed to load */
  tool_name: string;
  /** Error that occurred during loading */
  error: Error;
  /** Source plugin or server (if any) */
  source?: string;
}

/**
 * Input for PostCheckpointLoad hooks.
 *
 * Fired each time the agent's checkpoint runtime loads a thread from the
 * configured checkpointer: immediately after the saver's `load()` returns a
 * checkpoint and before that generation's context-compaction check. The
 * runtime caches loaded checkpoints per agent instance, so sequential
 * generations on a thread fire it once; concurrent generations on the same
 * not-yet-cached thread each load and each fire it. Forking fires it for the
 * source thread. The `resume()` pre-flight and `getPendingInterrupt()` reads
 * do not fire it.
 *
 * It is the only hook that sees the restored transcript: `PreGenerate` runs
 * before the checkpoint is prepended, and tool hooks carry only the tool call.
 *
 * Observation only. `messages` and `metadata` are the checkpoint's own
 * references, not copies; hooks must not mutate them. Any output is ignored.
 * A host that seeds its context manager from the previous run's recorded
 * usage does so here, so the seed precedes the first compaction decision.
 *
 * @category Hooks
 */
export interface PostCheckpointLoadInput extends BaseHookInput {
  hook_event_name: "PostCheckpointLoad";
  /** Thread the checkpoint was loaded for. */
  thread_id: string;
  /** Step number recorded on the checkpoint. */
  step: number;
  /** The restored transcript that will be prepended to this generation. */
  messages: ReadonlyArray<ModelMessage>;
  /** Checkpoint metadata as persisted by the saver, unvalidated. */
  metadata?: Readonly<Record<string, unknown>>;
  /** Whether the checkpoint carries an unresolved interrupt. */
  has_pending_interrupt: boolean;
}

/**
 * Input for PreCompact hooks.
 * @category Hooks
 */
export interface PreCompactInput extends BaseHookInput {
  hook_event_name: "PreCompact";
  /** Number of messages before compaction */
  message_count: number;
  /** Estimated token count before compaction */
  tokens_before: number;
}

/**
 * Input for PostCompact hooks.
 * @category Hooks
 */
export interface PostCompactInput extends BaseHookInput {
  hook_event_name: "PostCompact";
  /** Number of messages before compaction */
  messages_before: number;
  /** Number of messages after compaction */
  messages_after: number;
  /** Token count before compaction */
  tokens_before: number;
  /** Token count after compaction */
  tokens_after: number;
  /** Token savings from compaction */
  tokens_saved: number;
}

/**
 * Input for InterruptRequested hooks.
 *
 * Emitted when an interrupt is created (approval request, custom interrupt, etc.).
 * @category Hooks
 */
export interface InterruptRequestedInput extends BaseHookInput {
  hook_event_name: "InterruptRequested";
  /** Unique identifier for the interrupt */
  interrupt_id: string;
  /** Type of interrupt (e.g., "approval", "custom") */
  interrupt_type: string;
  /** Tool call ID if related to a tool call */
  tool_call_id?: string;
  /** Tool name if related to a tool call */
  tool_name?: string;
  /** The interrupt request data */
  request: unknown;
}

/**
 * Input for InterruptResolved hooks.
 *
 * Emitted when an interrupt is resolved (approved, denied, or custom response).
 * @category Hooks
 */
export interface InterruptResolvedInput extends BaseHookInput {
  hook_event_name: "InterruptResolved";
  /** Unique identifier for the interrupt */
  interrupt_id: string;
  /** Type of interrupt (e.g., "approval", "custom") */
  interrupt_type: string;
  /** Tool call ID if related to a tool call */
  tool_call_id?: string;
  /** Tool name if related to a tool call */
  tool_name?: string;
  /** The response that resolved the interrupt */
  response: unknown;
  /** For approval interrupts: whether the request was approved */
  approved?: boolean;
}

/**
 * Input for Custom hooks defined by plugins.
 *
 * Plugins can define arbitrary custom hook events with string-keyed names.
 * The custom_event field identifies the specific event (e.g., "team:TeammateIdle").
 *
 * @category Hooks
 */
export interface CustomHookInput extends BaseHookInput {
  hook_event_name: "Custom";
  /** The custom event name (e.g., "team:TeammateIdle") */
  custom_event: string;
  /** Event payload */
  payload: Record<string, unknown>;
}

/**
 * Union type of all hook input types.
 * @category Hooks
 */
export type HookInput =
  | PreToolUseInput
  | PostToolUseInput
  | PostToolUseFailureInput
  | PreGenerateInput
  | PostGenerateInput
  | PostGenerateFailureInput
  | GenerationRetryDecisionInput
  | SubagentStartInput
  | SubagentStopInput
  | MCPConnectionFailedInput
  | MCPConnectionRestoredInput
  | ToolRegisteredInput
  | ToolLoadErrorInput
  | PreCompactInput
  | PostCompactInput
  | InterruptRequestedInput
  | InterruptResolvedInput
  | PostCheckpointLoadInput
  | CustomHookInput;

/**
 * Permission decision for a tool or generation operation.
 * @category Hooks
 */
export type PermissionDecision = "allow" | "deny" | "ask";

/**
 * Permission mode controlling default tool approval behavior.
 *
 * Aligned with Claude Agent SDK permission modes:
 * - `default`: Unmatched tools trigger canUseTool callback or hooks
 * - `acceptEdits`: Auto-approve file edit operations (Write, Edit, filesystem commands)
 * - `bypassPermissions`: Auto-approve all tools (dangerous - use only for testing/demos)
 * - `plan`: Block all tool execution (planning/analysis only)
 *
 * @category Permissions
 */
export type PermissionMode = "default" | "acceptEdits" | "bypassPermissions" | "plan";

/**
 * Hook-specific output that controls operation behavior.
 * @category Hooks
 */
export interface HookSpecificOutput {
  /** Required: identifies which hook type this output is for */
  hookEventName: HookEvent;

  // === PreToolUse / PreGenerate ===

  /** Permission decision for the operation */
  permissionDecision?: PermissionDecision;

  /** Explanation for the decision (shown to model and logs) */
  permissionDecisionReason?: string;

  /** Message IDs that caused the block (for client-side cleanup) */
  blockedMessageIds?: string[];

  /**
   * Modified input.
   *
   * - `PreToolUse`: tool input
   * - `PreGenerate`: generation options before the first attempt
   * - `PostGenerateFailure`: generation options to use for the next retry
   */
  updatedInput?: unknown;

  /** Short-circuit with cached/mock result (skips actual execution) */
  respondWith?: unknown;

  // === PostToolUse / PostGenerate ===

  /** Modified output (transform result before returning) */
  updatedResult?: unknown;

  // === PostToolUseFailure / PostGenerateFailure ===

  /** Signal to retry the failed operation */
  retry?: boolean;

  /** Delay before retry in milliseconds */
  retryDelayMs?: number;
}

/**
 * Output from a hook callback.
 *
 * Hooks return control information via `hookSpecificOutput`, which contains
 * event-specific fields like permission decisions, input/output transformations,
 * cache responses, and retry signals.
 *
 * @category Hooks
 */
export interface HookOutput {
  /** Hook-specific control fields */
  hookSpecificOutput?: HookSpecificOutput;
}

/**
 * Context passed to {@link ExecuteNestedToolCallParams.onBeforeExecute}
 * immediately before the resolved target tool's `execute()` runs.
 *
 * @category Tools
 */
export type NestedToolCallBeforeExecuteContext = {
  /** Canonical name of the target tool being invoked. */
  canonicalToolName: string;
  /** Distinct inner tool call ID for this invocation. */
  toolCallId: string;
  /** Validated (and possibly PreToolUse-transformed) tool input. */
  input: unknown;
  /** Optional outer enclosing tool call ID if supplied by the caller. */
  parentToolCallId?: string;
};

/**
 * Parameters for {@link Agent.executeNestedToolCall}.
 *
 * @category Tools
 */
export type ExecuteNestedToolCallParams = {
  /**
   * Canonical name of a registered tool to invoke (core, direct, runtime,
   * deferred inline plugin, or external MCP tool).
   */
  canonicalToolName: string;
  /** Raw input arguments for the tool. Validated against the tool's schema after PreToolUse hooks. */
  input: unknown;
  /**
   * Distinct tool call ID for this nested invocation (for example
   * `${executeToolCallId}:cm:${callKey}`). Must be non-empty and distinct
   * from `parentToolCallId`.
   */
  toolCallId: string;
  /** Optional abort signal propagated through hooks and tool execution. */
  signal?: AbortSignal;
  /**
   * Optional hook invoked right before the target tool executes, after
   * workflow gating, PreToolUse hooks, input validation, and permission checks pass.
   */
  onBeforeExecute?: (context: NestedToolCallBeforeExecuteContext) => void | Promise<void>;
  /**
   * Optional ID of the enclosing outer tool call (for example `execute`).
   * Forwarded into hook callback context alongside `isNestedCall: true`.
   */
  parentToolCallId?: string;
  /**
   * Optional thread/session identifier forwarded to hook inputs and the workflow gate.
   * @defaultValue "default"
   */
  threadId?: string;
  /**
   * Optional request-local streaming context forwarded to deferred streaming
   * plugin factories and `options.streamingContext`.
   */
  streamingContext?: StreamingContext;
  /** Optional execution telemetry forwarded to hooks and `options.executionTelemetry`. */
  telemetry?: ExecutionTelemetry;
  /** Optional conversation messages forwarded to `ToolExecutionOptions.messages`. */
  messages?: ModelMessage[];
  /** Optional current model used to build `experimental_context` (defaults to `agent.options.model`). */
  model?: LanguageModel;
};

/**
 * Discriminated union returned by {@link Agent.executeNestedToolCall}.
 *
 * @category Tools
 */
export type NestedToolCallResult =
  | {
      status: "completed";
      output: unknown;
      toolCallId: string;
      canonicalToolName: string;
    }
  | {
      status: "interrupted";
      interruptData: unknown;
      interruptType?: string;
      toolCallId: string;
      canonicalToolName: string;
    }
  | {
      status: "error";
      error: unknown;
      denied?: boolean;
      toolCallId: string;
      canonicalToolName: string;
    };

/**
 * Context passed to hook callbacks.
 * @category Hooks
 */
export interface HookCallbackContext {
  /** AbortSignal for cancellation (pass to fetch, etc.) */
  signal: AbortSignal;

  /** Agent instance */
  agent: Agent;

  /** Current retry attempt (0 = first attempt) */
  retryAttempt?: number;

  /**
   * `true` when this hook is executing for a nested proxied tool call
   * dispatched via {@link Agent.executeNestedToolCall}.
   * Omitted/falsy for outer top-level tool calls.
   */
  isNestedCall?: boolean;

  /**
   * Tool call ID of the enclosing outer tool call (for example `execute`)
   * when `isNestedCall` is `true` and the caller supplied `parentToolCallId`.
   */
  parentToolCallId?: string;
}

/**
 * Controls whether a tool lifecycle hook runs on all tool calls or only on
 * outer top-level tool calls.
 *
 * - `"all"` (default): Runs on both top-level and nested proxied tool calls
 * - `"outer-only"`: Runs only on outer top-level tool calls; skipped for calls
 *   dispatched through {@link Agent.executeNestedToolCall}
 *
 * @category Hooks
 */
export type ToolHookScope = "all" | "outer-only";

/**
 * Hook callback function signature.
 *
 * Hooks can return:
 * - `HookOutput` object with control fields (e.g., permission decisions, transformations)
 * - `void` or `undefined` for observation-only hooks (e.g., logging, metrics)
 *
 * @category Hooks
 */
export type HookCallback = (
  input: HookInput,
  toolUseId: string | null,
  context: HookCallbackContext,
) => Promise<HookOutput | undefined> | HookOutput | undefined;

/**
 * Matcher for filtering which tools trigger hooks.
 * @category Hooks
 */
export interface HookMatcher {
  /**
   * Regex pattern to match tool names (omit for all tools).
   * Examples:
   * - 'Write|Edit' - File modification tools
   * - '^mcp__' - All external MCP tools
   * - '^github__' - Specific inline plugin namespace
   * - 'mcp__playwright__' - Specific MCP server
   * - undefined - All tools (no filter)
   */
  matcher?: string;

  /** Hook callbacks to run when pattern matches */
  hooks: HookCallback[];

  /**
   * Timeout in milliseconds for hook execution.
   * @defaultValue 60000 (60 seconds)
   */
  timeout?: number;

  /**
   * Controls whether this hook runs on both top-level and nested tool calls
   * (`"all"`, default) or only on outer top-level calls (`"outer-only"`).
   * @defaultValue "all"
   */
  scope?: ToolHookScope;
}

/**
 * Shorthand tool-hook registration for a single callback.
 * @category Hooks
 */
export interface ToolHookEntry {
  /** Hook callback to run when the matcher matches. */
  callback: HookCallback;

  /**
   * Regex pattern to match tool names (omit for all tools).
   * Uses the same semantics as {@link HookMatcher.matcher}.
   */
  matcher?: string;

  /**
   * Timeout in milliseconds for hook execution.
   * @defaultValue 60000 (60 seconds)
   */
  timeout?: number;

  /**
   * Controls whether this hook runs on both top-level and nested tool calls
   * (`"all"`, default) or only on outer top-level calls (`"outer-only"`).
   * @defaultValue "all"
   */
  scope?: ToolHookScope;
}

/**
 * Public tool-hook registration entry.
 * @category Hooks
 */
export type ToolHookRegistration = HookMatcher | ToolHookEntry;

/**
 * Configuration for registering hooks with matchers.
 * @category Hooks
 */
export interface HookRegistration {
  /**
   * Tool lifecycle hooks with matchers.
   * Array of matcher objects or shorthand callback entries.
   */
  PreToolUse?: ToolHookRegistration[];
  PostToolUse?: ToolHookRegistration[];
  PostToolUseFailure?: ToolHookRegistration[];

  /**
   * Generation lifecycle hooks (no matchers - not tool-specific).
   * Array of hook callbacks.
   */
  PreGenerate?: HookCallback[];
  PostGenerate?: HookCallback[];
  PostGenerateFailure?: HookCallback[];
  GenerationRetryDecision?: HookCallback[];

  /**
   * Session lifecycle hooks.
   * Array of hook callbacks.
   */
  SessionStart?: HookCallback[];
  SessionEnd?: HookCallback[];

  /**
   * Subagent lifecycle hooks.
   * Array of hook callbacks.
   */
  SubagentStart?: HookCallback[];
  SubagentStop?: HookCallback[];

  /**
   * MCP connection lifecycle hooks.
   * Array of hook callbacks.
   */
  MCPConnectionFailed?: HookCallback[];
  MCPConnectionRestored?: HookCallback[];

  /**
   * Tool registry lifecycle hooks.
   * Array of hook callbacks.
   */
  ToolRegistered?: HookCallback[];
  ToolLoadError?: HookCallback[];

  /**
   * Context compaction lifecycle hooks.
   * Array of hook callbacks.
   */
  PreCompact?: HookCallback[];
  PostCompact?: HookCallback[];

  /**
   * Interrupt lifecycle hooks.
   * Called when interrupts are requested (approval, custom) and resolved.
   */
  InterruptRequested?: HookCallback[];
  InterruptResolved?: HookCallback[];

  /**
   * Checkpoint lifecycle hooks.
   * Called after a checkpoint is loaded for a generation and before the
   * compaction check; see {@link PostCheckpointLoadInput}.
   */
  PostCheckpointLoad?: HookCallback[];

  /**
   * Custom hooks defined by plugins, keyed by event name.
   *
   * Plugins can register callbacks for arbitrary custom events.
   * Use `invokeCustomHook()` to fire these hooks.
   *
   * @example
   * ```typescript
   * Custom: {
   *   "team:TeammateIdle": [handleTeammateIdle],
   *   "team:TaskCompleted": [logTaskCompletion],
   * }
   * ```
   */
  Custom?: Record<string, HookCallback[]>;
}

/**
 * Hook registration keys that can be inherited by subagents.
 *
 * @category Hooks
 */
export type InheritableHookEvent = keyof HookRegistration;

// =============================================================================
// Subagents
// =============================================================================

/**
 * Configuration for creating a subagent.
 *
 * @category Subagents
 */
export interface SubagentOptions extends Omit<AgentOptions, "model" | "allowedTools"> {
  /** Name for the subagent */
  name: string;

  /** Description of what this subagent does */
  description: string;

  /** Model to use (inherits from parent if not specified) */
  model?: LanguageModel;

  /**
   * Control hook inheritance from parent agent.
   *
   * Options:
   * - `true`: Inherit all hooks from parent (default for backward compatibility)
   * - `false`: No hook inheritance, use only hooks defined in this subagent
   * - `string[]`: Inherit only specific hook events (e.g., ["PreToolUse", "PostGenerate"])
   *
   * @example
   * ```typescript
   * // Inherit all hooks from parent
   * const subagent1 = createSubagent(parentAgent, {
   *   name: "helper",
   *   description: "Inherits parent hooks",
   *   inheritHooks: true, // Default
   * });
   *
   * // No hook inheritance - isolated execution
   * const subagent2 = createSubagent(parentAgent, {
   *   name: "sandbox",
   *   description: "Runs without parent hooks",
   *   inheritHooks: false,
   * });
   *
   * // Selective inheritance - only tool hooks
   * const subagent3 = createSubagent(parentAgent, {
   *   name: "monitored",
   *   description: "Inherits only tool lifecycle hooks",
   *   inheritHooks: ["PreToolUse", "PostToolUse", "PostToolUseFailure"],
   * });
   * ```
   *
   * @defaultValue true
   */
  inheritHooks?: boolean | InheritableHookEvent[];

  /**
   * Restrict which tools this subagent can use.
   *
   * When provided, only tools whose names are in this array will be
   * available to the subagent. This applies on top of any tools
   * inherited from the parent agent.
   *
   * @example
   * ```typescript
   * const subagent = createSubagent(parentAgent, {
   *   name: "reader",
   *   description: "Read-only research agent",
   *   allowedTools: ["read", "glob", "grep"],  // No write access
   * });
   * ```
   */
  allowedTools?: string[];
}

/**
 * Configuration for creating a task delegation tool.
 *
 * @category Subagents
 */
export interface TaskToolOptions {
  /**
   * Name for the task tool.
   * @defaultValue "task"
   */
  name?: string;

  /** Description of what the task tool does */
  description?: string;

  /** Available subagent types that can be delegated to */
  subagents: SubagentDefinition[];
}

/**
 * Definition of a subagent type for task delegation.
 *
 * @category Subagents
 */
export interface SubagentDefinition {
  /** Unique type identifier for this subagent */
  type: string;

  /** Description of what this subagent specializes in */
  description: string;

  /**
   * Model to use for this subagent.
   *
   * - If not specified, inherits from parent agent
   * - Use `"inherit"` to explicitly inherit from parent
   * - Provide a LanguageModel instance to override
   *
   * @example
   * ```typescript
   * const subagents = [
   *   {
   *     type: "fast-researcher",
   *     description: "Quick research tasks",
   *     model: anthropic("claude-haiku-4.5"),  // Use faster model
   *   },
   *   {
   *     type: "deep-analyst",
   *     description: "Complex analysis",
   *     model: anthropic("claude-sonnet-4-20250514"),  // Use more capable model
   *   },
   * ];
   * ```
   */
  model?: LanguageModel | "inherit";

  /**
   * Reasoning effort for the subagent's model calls.
   *
   * The task tool passes it as {@link GenerateOptions.reasoning} on the
   * subagent's `generate()`/`streamRaw()` call and exposes it to the factory
   * as `ctx.callSettings.reasoning`. When unset, the subagent's calls carry no
   * reasoning setting (the provider default), unless
   * {@link SubagentDefinition.inheritCallSettings} takes the parent's.
   *
   * @example
   * ```typescript
   * { type: "explore", model: fastModel, reasoning: "low", create }
   * ```
   */
  reasoning?: ReasoningEffort;

  /**
   * Provider options for the subagent's model calls, for example a
   * provider-specific thinking configuration.
   *
   * The task tool passes them as {@link GenerateOptions.providerOptions} on
   * the subagent's `generate()`/`streamRaw()` call and exposes them to the
   * factory as `ctx.callSettings.providerOptions`. When
   * {@link SubagentDefinition.inheritCallSettings} is set, these replace the
   * parent call's provider options as a whole; they are not merged.
   *
   * @example
   * ```typescript
   * {
   *   type: "deep-analyst",
   *   model: anthropic("claude-sonnet-4-20250514"),
   *   providerOptions: { anthropic: { thinking: { type: "enabled", budgetTokens: 8000 } } },
   *   create,
   * }
   * ```
   */
  providerOptions?: ProviderOptions;

  /**
   * Inherit the delegating parent call's resolved call settings, not just
   * its configured model.
   *
   * When `true`:
   * - the subagent runs on the model serving the parent call that invoked
   *   the task tool (after any fallback or hook model change), instead of
   *   the task tool's default model;
   * - its calls carry the parent call's `reasoning` and `providerOptions`,
   *   unless this definition sets its own {@link SubagentDefinition.reasoning}
   *   or {@link SubagentDefinition.providerOptions}, which then replace the
   *   inherited value.
   *
   * The parent's provider options are carried whole, including anything
   * request-specific in them (for example a prompt cache key or gateway
   * metadata). Set `providerOptions` on the definition to send something
   * else.
   *
   * Only valid when the model is inherited (`model` unset or `"inherit"`):
   * a parent's provider options belong to the parent's model. Combining it
   * with an explicit model throws a `ConfigurationError` when the task tool
   * is created.
   *
   * When the task tool runs outside an agent call (no parent call settings
   * are available), the subagent falls back to the default model with only
   * this definition's own settings. When a `task` call runs while resuming
   * an interrupt (`resume()`), the parent call is the resume call: its
   * `reasoning` and `providerOptions`, and the agent's configured model,
   * since a fallback model chosen before the interrupt is not recorded.
   *
   * Each delegation gets its own copy of the provider options.
   *
   * @defaultValue false — `"inherit"` resolves to the task tool's default
   * model and no parent call settings are carried, as before.
   *
   * @example
   * ```typescript
   * { type: "general-purpose", model: "inherit", inheritCallSettings: true, create }
   * ```
   */
  inheritCallSettings?: boolean;

  /**
   * What the subagent starts from.
   *
   * - `"brief"` - Only the delegation brief (the `task` description) as its
   *   prompt, under its own system prompt and tools
   * - `"fork"` - Context log mode only: a copy of the parent's conversation
   *   at the parent step that issued the `task` call. The child's stream
   *   starts with a `fork` transition (see `ContextForkOrigin`) that
   *   inherits that step's committed input, under its system prompt
   *   (core) and contract, and the child sends that step's tool definitions
   *   and call settings on every call. Its first request is the parent
   *   step's request byte for byte, with the brief appended last as a user
   *   message, so it can reuse the parent's prompt cache.
   *
   * A fork runs on the model serving the parent call (as with
   * {@link SubagentDefinition.inheritCallSettings}), so `model` must be
   * unset or `"inherit"`. Its factory must return a log-mode agent on the
   * delegation's store with the parent's projection adapter and no context
   * producers. The agent's own system prompt is not used, its tools run by
   * name, and a tool of the parent's that the child has no executor for is
   * refused when called rather than removed from the request. A fork fails
   * with a typed error before anything is committed when the parent step's
   * input has an unresolved tool call, when it runs on another model or
   * adapter, or when its first request is over the context manager's hard
   * limit. Outside log mode a fork fails with reason `fork_unavailable`.
   *
   * @defaultValue "brief"
   *
   * @experimental
   */
  context?: "brief" | "fork";

  /**
   * Hide this subagent type from the model.
   *
   * A hidden type is left out of the task tool's description and of the
   * input schema sent to the provider, but a `task` call that carries it is
   * still accepted and dispatched as usual, under exactly that
   * `subagent_type` string (child stream identity, task records, hooks and
   * `task_output` all see it unchanged). Use it to keep a retired type
   * resolving for replay and recovery without offering it for new work.
   *
   * At least one subagent must stay visible when any is hidden.
   *
   * @defaultValue false
   *
   * @example
   * ```typescript
   * { type: "claude-sonnet-4", description: "Retired", hidden: true, create }
   * ```
   */
  hidden?: boolean;

  /**
   * Restrict which tools this subagent can use.
   *
   * When provided, only the specified tools will be available to
   * the subagent, even if more tools are available in the parent.
   * This provides security and context control for delegated tasks.
   *
   * @example
   * ```typescript
   * const subagents = [
   *   {
   *     type: "reader",
   *     description: "Read-only research agent",
   *     allowedTools: ["read", "glob", "grep"],  // No write access
   *   },
   *   {
   *     type: "coder",
   *     description: "Code writing agent",
   *     allowedTools: ["read", "write", "edit", "bash"],
   *   },
   * ];
   * ```
   */
  allowedTools?: string[];

  /**
   * Plugins to load for this subagent.
   *
   * Unlike tools inherited from the parent, these plugins are loaded
   * exclusively for this subagent. This is useful for giving a subagent
   * access to an MCP server without polluting the parent's tool set.
   *
   * @example
   * ```typescript
   * const subagents = [
   *   {
   *     type: "web-researcher",
   *     description: "Web research specialist",
   *     plugins: [webSearchPlugin],  // Only this subagent gets web search
   *     allowedTools: [webSearch("search")],
   *     create: (ctx) => createSubagent(parentAgent, {
   *       name: "web-researcher",
   *       plugins: ctx.plugins,
   *       allowedTools: ctx.allowedTools,
   *     }),
   *   },
   * ];
   * ```
   */
  plugins?: PluginOptions[];

  /**
   * Enable streaming from this subagent to the parent's data stream.
   *
   * When true, the subagent receives a StreamingContext and can write
   * custom data directly to the parent's stream. This enables:
   * - Progressive UI rendering
   * - Real-time progress updates
   * - Streaming structured data to the client
   *
   * The streaming context includes metadata identifying this subagent
   * as the source, similar to LangGraph's namespace pattern.
   *
   * @defaultValue false
   *
   * @example
   * ```typescript
   * const subagents = [
   *   {
   *     type: "ui-builder",
   *     description: "Generates UI components with streaming",
   *     streaming: true,
   *     create: (ctx) => createSubagent(parentAgent, {
   *       name: "ui-builder",
   *       systemPrompt: generateCatalogPrompt(catalog),
   *       // Subagent can use ctx.streamingContext.writer
   *     }),
   *   },
   * ];
   * ```
   */
  streaming?: boolean;

  /**
   * Factory function to create the subagent.
   *
   * Receives a context object containing the resolved model and any
   * tool restrictions. Use these values when calling createSubagent.
   *
   * @param context - Context for subagent creation
   * @returns The subagent instance
   *
   * @example
   * ```typescript
   * const subagents = [
   *   {
   *     type: "researcher",
   *     description: "Research agent",
   *     model: anthropic("claude-haiku-4.5"),
   *     allowedTools: ["read", "glob", "grep"],
   *     create: (ctx) => createSubagent(parentAgent, {
   *       name: "researcher",
   *       description: "Research agent",
   *       model: ctx.model,  // Use resolved model
   *       allowedTools: ctx.allowedTools,  // Use tool restrictions
   *     }),
   *   },
   * ];
   * ```
   */
  create: (context: SubagentCreateContext) => Agent | Promise<Agent>;
}

/**
 * Call settings the task tool applies to a subagent's model calls.
 *
 * @category Subagents
 */
export interface SubagentCallSettings {
  /** Reasoning effort, passed as {@link GenerateOptions.reasoning}. */
  reasoning?: ReasoningEffort;
  /** Provider options, passed as {@link GenerateOptions.providerOptions}. */
  providerOptions?: ProviderOptions;
}

/**
 * Context log mode only: where a delegated subagent's history lives.
 *
 * @experimental
 * @category Subagents
 */
export interface SubagentContextLog {
  /** The parent's store. The subagent must use the same store. */
  store: ContextLogStore;
  /** The delegation's own stream, derived from the parent's stream and the tool call. */
  stream: ContextStreamRef;
  /** The stream of the parent call that delegated. */
  parentStream: ContextStreamRef;
  /** Set for a `context: "fork"` subagent: where its stream starts. */
  fork?: ContextForkOrigin;
}

/**
 * Context passed to subagent factory functions.
 *
 * @category Subagents
 */
export interface SubagentCreateContext {
  /** Stable originating tool call identity for durable delegation ownership. */
  toolCallId?: string;

  /**
   * Context log mode only: the delegation's own stream in the parent's
   * store. Set when the parent call runs in log mode; `undefined` otherwise.
   *
   * The factory must return an agent in log mode on this store, without the
   * parent's checkpointer (the child's history is its stream):
   *
   * ```typescript
   * create: (ctx) =>
   *   createSubagent(parent, {
   *     model,
   *     systemPrompt: "You are a researcher.",
   *     contextLog: ctx.contextLog && { mode: "log", store: ctx.contextLog.store },
   *   }),
   * ```
   *
   * The task tool then runs the child on `stream`. See `docs/context-log.md`.
   *
   * @experimental
   */
  contextLog?: SubagentContextLog;

  /** Delegation/attempt cancellation, including factory and asynchronous initialisation. */
  signal?: AbortSignal;

  /**
   * The resolved model to use for the subagent.
   *
   * This is determined by priority:
   * 1. SubagentDefinition.model (if not "inherit")
   * 2. With SubagentDefinition.inheritCallSettings, the model serving the
   *    parent call
   * 3. TaskToolOptions.defaultModel
   */
  model: LanguageModel;

  /**
   * The resolved call settings for the subagent's model calls: the
   * definition's own `reasoning` and `providerOptions`, or the parent call's
   * when {@link SubagentDefinition.inheritCallSettings} is set. Empty when
   * none apply.
   *
   * The task tool already passes these on the subagent's `generate()` or
   * `streamRaw()` call, so a factory does not need to apply them. They are
   * here for factories that bake call settings into the model they build.
   * The task tool always sets it; it is optional only so contexts built
   * outside the task tool stay valid.
   */
  callSettings?: SubagentCallSettings;

  /**
   * Tool restrictions for this subagent, if any.
   * Comes from SubagentDefinition.allowedTools.
   */
  allowedTools?: string[];

  /**
   * Plugins to load for this subagent.
   * Comes from SubagentDefinition.plugins.
   */
  plugins?: PluginOptions[];

  /**
   * Streaming context from the parent agent.
   *
   * Only provided when SubagentDefinition.streaming is true and the
   * parent request has a streaming context, from `streamDataResponse()` or
   * from a caller-supplied {@link GenerateOptions.streamingContext} on
   * `generate()`, `stream()` or `streamRaw()`. Allows
   * the subagent to write custom data directly to the parent's data stream.
   *
   * The context includes metadata identifying this subagent as the
   * source of any streamed data.
   *
   * @example
   * ```typescript
   * create: (ctx) => {
   *   // Subagent can pass streaming context to its tools
   *   const tools = createStreamingTools(ctx.streamingContext);
   *   return createSubagent(parent, { tools });
   * }
   * ```
   */
  streamingContext?: StreamingContext;

  /**
   * Parent span context for distributed tracing.
   *
   * When provided, the subagent should create child spans linked to
   * this parent span, enabling cross-agent trace correlation in
   * distributed tracing systems.
   *
   * This allows you to track the full request flow across parent
   * and child agents in tools like Jaeger, Zipkin, or OpenTelemetry
   * collectors.
   *
   * @example
   * ```typescript
   * import { createTracer, SemanticAttributes } from "@lleverage-ai/agent-sdk";
   *
   * const tracer = createTracer({ name: "my-agent" });
   *
   * const subagentDef: SubagentDefinition = {
   *   type: "researcher",
   *   create: (ctx) => {
   *     const subagent = createSubagent(parentAgent, { ... });
   *
   *     // Create child spans from parent context
   *     if (ctx.parentSpanContext) {
   *       const span = tracer.startSpan("subagent-execution", {
   *         parent: ctx.parentSpanContext,
   *         attributes: {
   *           [SemanticAttributes.SUBAGENT_TYPE]: "researcher",
   *         },
   *       });
   *       // ... perform work ...
   *       span.end();
   *     }
   *
   *     return subagent;
   *   },
   * };
   * ```
   */
  parentSpanContext?: import("./observability/tracing.js").SpanContext;
}

// =============================================================================
// Context
// =============================================================================

/**
 * Context for managing state during agent execution.
 *
 * @category Context
 * @internal
 */
export interface AgentContext {
  /** The underlying data store */
  data: Map<string, unknown>;

  /**
   * Get a value from context.
   * @typeParam T - The expected type of the value
   * @param key - The key to look up
   * @returns The value, or undefined if not found
   */
  get<T>(key: string): T | undefined;

  /**
   * Set a value in context.
   * @typeParam T - The type of the value
   * @param key - The key to set
   * @param value - The value to store
   */
  set<T>(key: string, value: T): void;

  /**
   * Check if a key exists in context.
   * @param key - The key to check
   */
  has(key: string): boolean;

  /**
   * Delete a key from context.
   * @param key - The key to delete
   * @returns True if the key existed and was deleted
   */
  delete(key: string): boolean;

  /** Clear all values from context. */
  clear(): void;
}

// =============================================================================
// MCP Server Configuration
// =============================================================================

/**
 * Base configuration for MCP servers.
 *
 * @category MCP
 */
interface MCPServerConfigBase {
  /**
   * Environment variables for the MCP server.
   * Supports `${VAR}` syntax for expansion at runtime.
   */
  env?: Record<string, string>;

  /**
   * Security: Allowlist of permitted tool names from this server.
   * If specified, only tools in this list will be loaded and available for use.
   * Tool names should be the raw server tool names (without any `mcp__...` qualifier).
   *
   * @example
   * ```typescript
   * // Only allow specific GitHub tools
   * allowedTools: ["get_issue", "list_issues"]
   * ```
   */
  allowedTools?: string[];

  /**
   * Security: Validate tool inputs against their declared JSON Schema.
   * When enabled, tool inputs will be validated before execution.
   * Invalid inputs will throw an error instead of being passed to the server.
   *
   * @default false
   */
  validateInputs?: boolean;

  /**
   * Security: Reject tools that don't have a proper input schema.
   * When enabled, tools without schemas or with empty schemas will not be loaded.
   * Useful for enforcing that all tools have explicit input validation.
   *
   * @default false
   */
  requireSchema?: boolean;
}

/**
 * Configuration for stdio-based MCP servers.
 * These run as local processes communicating via stdin/stdout.
 *
 * @example
 * ```typescript
 * const config: StdioMCPServerConfig = {
 *   type: "stdio",
 *   command: "npx",
 *   args: ["-y", "@modelcontextprotocol/server-github"],
 *   env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
 * };
 * ```
 *
 * @category MCP
 */
export interface StdioMCPServerConfig extends MCPServerConfigBase {
  type: "stdio";
  /** Command to execute */
  command: string;
  /** Arguments for the command */
  args?: string[];
}

/**
 * Configuration for HTTP-based MCP servers.
 *
 * @example
 * ```typescript
 * const config: HttpMCPServerConfig = {
 *   type: "http",
 *   url: "https://api.example.com/mcp",
 *   headers: { Authorization: "Bearer ${TOKEN}" },
 * };
 * ```
 *
 * @category MCP
 */
export interface HttpMCPServerConfig extends MCPServerConfigBase {
  type: "http";
  /** Server URL */
  url: string;
  /** HTTP headers (supports ${VAR} expansion) */
  headers?: Record<string, string>;
}

/**
 * Configuration for SSE-based MCP servers (streaming).
 *
 * @category MCP
 */
export interface SseMCPServerConfig extends MCPServerConfigBase {
  type: "sse";
  /** Server URL */
  url: string;
  /** HTTP headers (supports ${VAR} expansion) */
  headers?: Record<string, string>;
}

/**
 * Union type for all MCP server configurations.
 *
 * @category MCP
 */
export type MCPServerConfig = StdioMCPServerConfig | HttpMCPServerConfig | SseMCPServerConfig;

/**
 * Options for {@link Agent.prepareCompaction}.
 *
 * @experimental
 * @category Context Log
 */
export interface PrepareCompactionOptions {
  /** The thread whose stream is prepared. */
  threadId: string;
  /** The stream, as a call names it. Defaults to the main stream. */
  contextStream?: GenerateOptions["contextStream"];
  /**
   * How many user messages the next call is expected to add; the manager
   * retains them, it never summarises them.
   * @defaultValue 1
   */
  pendingMessages?: number;
  /** Aborts the summary generation. */
  signal?: AbortSignal;
}

/**
 * The outcome of {@link Agent.prepareCompaction}.
 *
 * @experimental
 * @category Context Log
 */
export type PrepareCompactionResult =
  | {
      /** The summarizer ran for the stream's next compaction. */
      prepared: true;
      /** The head the summary was prepared from. */
      head: import("./context-log/types.js").ContextHead;
    }
  | {
      prepared: false;
      /**
       * - `no_context_manager`: the agent has no context manager.
       * - `no_head`: the stream has no history yet.
       * - `transition_pending`: the next call first declares a transition
       *   (another adapter, capabilities or core version).
       * - `not_needed`: the policy would not compact, or compaction would
       *   make no progress.
       * - `pending_summarised`: the manager would summarise the next call's
       *   new input itself (for example `keepMessageCount` is lower than
       *   `pendingMessages`), so no summary could be reused; none is kept.
       */
      reason:
        | "no_context_manager"
        | "no_head"
        | "transition_pending"
        | "not_needed"
        | "pending_summarised";
    };
