/**
 * @lleverage-ai/agent-sdk - A TypeScript framework for building AI agents.
 *
 * Built on top of Vercel AI SDK, this library provides a comprehensive toolkit
 * for creating intelligent agents that can use tools, respond to hooks, and
 * delegate tasks to specialized subagents.
 *
 * ## Quick Start
 *
 * ```typescript
 * import { createAgent } from "@lleverage-ai/agent-sdk";
 * import { anthropic } from "@ai-sdk/anthropic";
 * import { tool } from "ai";
 * import { z } from "zod";
 *
 * // Create an agent with tools
 * const agent = createAgent({
 *   model: anthropic("claude-sonnet-4-20250514"),
 *   systemPrompt: "You are a friendly assistant.",
 *   tools: {
 *     greet: tool({
 *       description: "Greet a person by name",
 *       inputSchema: z.object({ name: z.string() }),
 *       execute: async ({ name }) => `Hello, ${name}!`,
 *     }),
 *   },
 * });
 *
 * // Generate a response
 * const result = await agent.generate({
 *   prompt: "Say hello to Alice",
 * });
 *
 * // Or use with Next.js API routes and useChat
 * export async function POST(req: Request) {
 *   const { messages } = await req.json();
 *   return agent.streamResponse({ messages });
 * }
 * ```
 *
 * ## Key Concepts
 *
 * - **Agents** - The main abstraction combining a model with tools and plugins
 * - **Tools** - Use AI SDK's `tool()` function directly for full compatibility
 * - **Plugins** - Bundles of tools, skills, and hooks for reusability
 * - **Skills** - User-invocable slash commands
 * - **Hooks** - Lifecycle event handlers for observing agent behavior
 * - **Subagents** - Specialized agents for task delegation
 *
 * ## AI SDK Compatibility
 *
 * This SDK is built on Vercel AI SDK and maintains full compatibility:
 * - Use `tool()` from 'ai' to define tools
 * - Use `CoreMessage` and `UIMessage` types directly
 * - `streamResponse()` returns a Response compatible with `useChat`
 * - `streamRaw()` returns the raw AI SDK `streamText` result
 *
 * @packageDocumentation
 */

// Core agent
export { createAgent } from "./agent.js";
export {
  CodeModeInnerInterruptSignal,
  type CodeModeInnerInterruptSignalOptions,
  isCodeModeInnerInterruptSignal,
} from "./agent/tool-pipeline.js";
export type {
  WorkflowExecutionGateDecision,
  WorkflowExecutionGateOption,
  WorkflowExecutionGateReceipt,
  WorkflowExecutionGateRequest,
  WorkflowExecutionGateStage,
} from "./types.js";
export {
  authorizeWorkflowToolCall,
  DEFAULT_WORKFLOW_EXECUTION_GATE_TIMEOUT_MS,
  resolveWorkflowExecutionGate,
  WORKFLOW_EXECUTION_GATE_CONTRACT_VERSION,
  type WorkflowExecutionGateCode,
  WorkflowExecutionGateError,
} from "./workflow-execution-gate.js";
// Session (event-driven agent interactions)
export { AgentSession, createAgentSession } from "./session.js";
export type { AgentSessionOptions, SessionEvent, SessionOutput } from "./session.js";
// Backend types
export type {
  BackendProtocol,
  EditResult,
  ExecutableBackend,
  ExecuteResponse,
  FileData,
  FileInfo,
  FileUploadResponse,
  GrepMatch,
  SandboxFileReadResult,
  SandboxImageReadResult,
  SandboxReadResult,
  SandboxRenderedPagesReadResult,
  SandboxTextReadResult,
  SandboxUnsupportedReadResult,
  WriteResult,
} from "./backend.js";
// Backend
export { hasExecuteCapability, isBackend } from "./backend.js";
export type {
  AgentState,
  CompositeBackendOptions,
  FilesystemBackendOptions,
  KeyValueStore,
  PersistentBackendOptions,
  RouteConfig,
  TodoItem,
  TodoStatus,
} from "./backends/index.js";
export {
  CommandBlockedError,
  CommandTimeoutError,
  CompositeBackend,
  createAgentState,
  createCompositeBackend,
  createFilesystemBackend,
  createPersistentBackend,
  DANGEROUS_COMMAND_PATTERNS,
  FileSizeLimitError,
  FilesystemBackend,
  InMemoryStore,
  PathTraversalError,
  PersistentBackend,
  StateBackend,
  SymlinkError,
} from "./backends/index.js";
// Checkpointer types
export type {
  ApprovalInterrupt,
  ApprovalRequest,
  ApprovalResponse,
  BaseCheckpointSaver,
  Checkpoint,
  CheckpointEvent,
  CheckpointLoadedEvent,
  CheckpointSavedEvent,
  CheckpointSaverOptions,
  FileSaverOptions,
  // New interrupt types
  Interrupt,
  LedgerCheckpointerOptions,
  MemorySaverOptions,
} from "./checkpointer/index.js";
// Checkpointer System
export {
  createApprovalInterrupt,
  // Types and helpers
  createCheckpoint,
  createFileSaver,
  createInterrupt,
  // Ledger-backed Saver
  createLedgerCheckpointer,
  createMemorySaver,
  // File Saver
  FileSaver,
  isApprovalInterrupt,
  isCheckpoint,
  isInterrupt,
  // KeyValueStore Saver
  // Memory Saver
  MemorySaver,
  updateCheckpoint,
} from "./checkpointer/index.js";
// Context log mode (experimental). The store conformance suite is exported
// from `@lleverage-ai/agent-sdk/testing`.
export * from "./context-log/index.js";
// Context Manager types
export type {
  CompactionContextLog,
  CompactionPressureState,
  CompactionPolicy,
  CompactionResult,
  CompactionScheduler,
  CompactionSchedulerOptions,
  CompactionStrategy,
  SummaryExecutor,
  SummaryRequest,
  SummaryResponse,
  SummaryUsage,
  CompactionTask,
  CompactionTaskStatus,
  CompactOptions,
  ShouldCompactOptions,
  ContextManager,
  ContextManagerOptions,
  UsageAnchor,
  UsageUpdateContext,
  CreateTokenBudgetOptions,
  CustomTokenCounterOptions,
  PinnedMessageMetadata,
  StructuredSummary,
  SummarizationConfig,
  TokenBudget,
  TokenCounter,
} from "./context-manager.js";
// Context Manager factories
export {
  createApproximateTokenCounter,
  createCompactionScheduler,
  createContextManager,
  createCustomTokenCounter,
  createTokenBudget,
  DEFAULT_COMPACTION_POLICY,
  DEFAULT_SUMMARIZATION_CONFIG,
  SUMMARY_TOOL_RESULT_MAX_CHARS,
  summaryRequestDigest,
} from "./context-manager.js";

// Error types
export type {
  AgentErrorCode,
  ErrorSeverity,
  FallbackOptions,
  WrapErrorOptions,
} from "./errors/index.js";
// Error Handling System
export {
  AbortError,
  // Base error class
  AgentError,
  AuthenticationError,
  AuthorizationError,
  BackendError,
  CheckpointError,
  // Specific error classes
  ConfigurationError,
  ContextError,
  createCircuitBreaker,
  createErrorHandler,
  formatErrorForLogging,
  GeneratePermissionDeniedError,
  getUserMessage,
  isRetryable,
  MemoryError,
  ModelError,
  NetworkError,
  RateLimitError,
  SubagentError,
  TimeoutError,
  ToolExecutionError,
  ToolPermissionDeniedError,
  tryOperations,
  ValidationError,
  // Graceful degradation
  withFallback,
  withFallbackFn,
  // Utilities
  wrapError,
} from "./errors/index.js";
// Hook Utilities types
export type {
  AuditEvent,
  // Audit types
  AuditEventCategory,
  AuditEventHandler,
  AuditHooksOptions,
  BufferedGuardrailState,
  CacheEntry as CacheEntryHook,
  CacheHooksOptions,
  // Cache types
  CacheStore as CacheStoreHook,
  // Composable guardrails types
  Guardrail,
  GuardrailCheckResult,
  // Guardrails types
  GuardrailsHooksOptions,
  // Logging types
  LoggingHooksOptions as GenerationLoggingHooksOptions,
  // Buffered output guardrails types
  OutputGuardrailConfig,
  RaceGuardrailsOptions,
  // Rate limit types
  RateLimitHooksOptions,
  // Retry types
  RetryHooksOptions,
  // Secrets types
  SecretsFilterHooksOptions,
  ServerRateLimitInfo,
} from "./hooks/index.js";
// Hook Utilities (factories for common patterns)
export {
  BufferedOutputGuardrail,
  COMMON_SECRET_PATTERNS,
  // Audit hooks
  createAuditHooks,
  // Buffered output guardrails
  createBufferedOutputGuardrail,
  // Cache hooks
  createCacheHooks,
  createComprehensiveLoggingHooks,
  // Guardrails hooks
  createGuardrailsHooks,
  createInMemoryAuditStore,
  // Logging hooks
  createLoggingHooks as createGenerationLoggingHooks,
  createManagedCacheHooks,
  createManagedGuardrailsHooks,
  createManagedRateLimitHooks,
  createManagedRetryHooks,
  createManagedSecretsFilterHooks,
  // Rate limit hooks
  createRateLimitHooks,
  createRegexGuardrail,
  // Retry hooks
  createRetryHooks,
  // Secrets filter hooks
  createSecretsFilterHooks,
  createToolLoggingHooks,
  exportAuditEventsJSONLines,
  extractTextFromMessages,
  findLastUserMessageId,
  InMemoryCacheStore as InMemoryCacheStoreHook,
  // Composable guardrails (race pattern)
  raceGuardrails,
  runWithGuardrails,
  TokenBucketRateLimiter,
  withTimeout,
  wrapStreamWithOutputGuardrail,
} from "./hooks/index.js";
// Hooks
export {
  aggregatePermissionDecisions,
  chainPostToolUseHooks,
  createToolHook,
  extractRespondWith,
  extractRetryDecision,
  extractUpdatedInput,
  extractUpdatedResult,
  type HookInvocationOptions,
  HookTimeoutError,
  invokeCustomHook,
  invokeMatchingHooks,
} from "./hooks.js";
// MCP types
export type {
  MCPManagerOptions,
  MCPToolLoadResult,
  MCPToolMetadata,
  MCPToolSource,
} from "./mcp/index.js";

// MCP (Model Context Protocol)
export {
  expandEnvVars,
  MCPInputValidationError,
  MCPInputValidator,
  MCPManager,
  VirtualMCPServer,
} from "./mcp/index.js";
// Prompt Builder types
export type {
  PromptBuildResult,
  PromptComponent,
  PromptComponentBudget,
  PromptComponentStability,
  PromptContext,
  PromptSectionDiagnostics,
} from "./prompt-builder/index.js";
export type {
  PromptInstructionLayer,
  PromptLoadedSkill,
  PromptMemoryContext,
  PromptMemoryEntry,
} from "./prompt-builder/index.js";
// Prompt Builder System
export { PromptBuilder } from "./prompt-builder/index.js";
export {
  actionPolicyComponent,
  capabilitySummaryComponent,
  capabilitiesComponent,
  contextComponent,
  createDefaultPromptBuilder,
  identityComponent,
  instructionLayersComponent,
  interactionContractComponent,
  memoryPolicyComponent,
  permissionModeComponent,
  pluginsComponent,
  recalledMemoryComponent,
  skillLoadingPolicyComponent,
  skillsComponent,
  toolsComponent,
} from "./prompt-builder/components.js";
export {
  DEFAULT_DELEGATION_INSTRUCTIONS,
  delegationComponent,
} from "./prompt-builder/delegation-component.js";
// Memory types
export type {
  AdditionalMemoryFile,
  BuildMemorySectionOptions,
  BuildPathMemoryContextOptions,
  FileMemoryPermissionStoreOptions,
  FilesystemMemoryStoreOptions,
  LoadAdditionalMemoryOptions,
  LoadAgentMemoryOptions,
  LoadAllMemoryOptions,
  LoadAllMemoryResult,
  MemoryApproval,
  MemoryAuditEvent,
  MemoryDocument,
  MemoryMetadata,
  MemoryPermissionStore,
  MemoryStore,
  ParsedMarkdown,
  PathMemoryContext,
} from "./memory/index.js";
// Memory System
export {
  buildMemorySection,
  buildPathMemoryContext,
  computeContentHash,
  computeFileHash,
  createFilesystemMemoryStore,
  createInMemoryMemoryStore,
  createInMemoryPermissionStore,
  createMemoryPermissionStore,
  // Permission store
  FileMemoryPermissionStore,
  // Filesystem store
  FilesystemMemoryStore,
  filterAdditionalFilesByPath,
  filterAutoLoadAdditionalFiles,
  filterAutoLoadMemories,
  filterMemoriesByAllTags,
  filterMemoriesByPath,
  filterMemoriesByTags,
  findGitRoot,
  getProjectMemoryPath,
  getUserAgentDir,
  getUserMemoryPath,
  InMemoryMemoryStore,
  InMemoryPermissionStore,
  loadAdditionalMemoryFiles,
  // Loading functions
  loadAgentMemory,
  loadAllMemory,
  matchesAnyPathPattern,
  // Path-based rules
  matchesPathPattern,
  // Store and parsing
  parseMarkdownWithFrontmatter,
  serializeMarkdownWithFrontmatter,
} from "./memory/index.js";
// Middleware types
export type {
  AgentMiddleware,
  LoggingMiddlewareOptions,
  MiddlewareContext,
} from "./middleware/index.js";
// Middleware System
export {
  // Application utilities
  applyMiddleware,
  // Built-in middleware
  createLoggingMiddleware,
  // Context creation (for custom middleware)
  mergeHooks,
  setupMiddleware,
  teardownMiddleware,
} from "./middleware/index.js";
// Observability types
export type {
  AgentMetrics,
  Counter,
  EventExporterOptions,
  EventSeverity,
  Gauge,
  Histogram,
  HistogramBucket,
  HistogramData,
  LogEntry,
  LogFormatter,
  Logger,
  LoggerOptions,
  // Logger types
  LogLevel,
  LogTimer,
  LogTransport,
  MetricLabels,
  MetricPoint,
  MetricsExporter,
  MetricsRegistry,
  MetricsRegistryOptions,
  // Metrics types
  MetricType,
  // Event types
  ObservabilityEvent,
  ObservabilityEventStore,
  ObservabilityEventStoreOptions,
  ObservabilityPreset,
  ObservabilityPresetOptions,
  Span,
  SpanAttributes,
  SpanContext,
  SpanData,
  SpanEvent,
  SpanExporter,
  SpanKind,
  SpanLink,
  SpanStatus,
  // Tracing types
  SpanStatusCode,
  StartSpanOptions,
  StructuredEvent,
  Tracer,
  TracerOptions,
} from "./observability/index.js";
// Observability presets
// Observability System
export {
  createAgentMetrics,
  createCallbackMetricsExporter,
  createCallbackSpanExporter,
  createCallbackTransport,
  createConsoleMetricsExporter,
  createConsoleSpanExporter,
  createConsoleTransport,
  createFilteredTransport,
  createJsonFormatter,
  createLogger,
  createMemoryMetricsExporter,
  createMemorySpanExporter,
  createMemoryTransport,
  createMetricsRegistry,
  createObservabilityEventHooks,
  createObservabilityEventStore,
  createObservabilityPreset,
  createOTLPSpanExporter,
  createPrettyFormatter,
  createTracingHooks,
  // Tracing
  createTracer,
  // Metrics
  DEFAULT_LATENCY_BUCKETS,
  DEFAULT_TOKEN_BUCKETS,
  defaultLogger,
  defaultMetricsRegistry,
  defaultTracer,
  exportEventsJSONLines,
  exportEventsPrometheus,
  // Logger
  SemanticAttributes,
  setDefaultLogger,
  setDefaultMetricsRegistry,
  setDefaultTracer,
  // Events
  toStructuredEvent,
} from "./observability/index.js";
// Plugins
export { definePlugin } from "./plugins.js";
// Preset types
export type {
  ProductionAgentOptions,
  ProductionAgentResult,
  SecureProductionAgentOptions,
} from "./presets/index.js";
// Presets (convenience bundles for quick setup)
export {
  createProductionAgent,
  createSecureProductionAgent,
  DEFAULT_BLOCKED_INPUT_PATTERNS,
  DEFAULT_BLOCKED_OUTPUT_PATTERNS,
} from "./presets/index.js";
// Security types
export type { SecurityPolicy, SecurityPolicyPreset } from "./security/index.js";
// Security (security policy presets)
export { applySecurityPolicy } from "./security/index.js";
// Advanced subagent types
export type {
  EnhancedSubagentDefinition,
  ParallelExecutionResult,
  ParallelTask,
  SubagentContext,
  SubagentContextOptions,
  SubagentErrorEvent,
  SubagentEvent,
  SubagentEventEmitter,
  SubagentExecutionOptions,
  SubagentExecutionResult,
  SubagentFinishEvent,
  SubagentStartEvent,
  SubagentStepEvent,
} from "./subagents/index.js";
// Advanced Subagents
export {
  createSubagentContext,
  createSubagentEventEmitter,
  executeSubagent,
  executeSubagentsParallel,
  mergeSubagentContext,
} from "./subagents/index.js";
// Subagents
export { createSubagent } from "./subagents.js";
// Task Store types
export type {
  BackgroundTask,
  BackgroundTaskStatus,
  BaseTaskStore,
  KeyValueStore as KVStore,
  TaskStoreOptions,
} from "./task-store/index.js";

// Task Store (background task persistence)
export {
  createBackgroundTask,
  FileTaskStore,
  isBackgroundTask,
  KVTaskStore,
  MemoryTaskStore,
  shouldExpireTask,
  updateBackgroundTask,
} from "./task-store/index.js";
// Task Manager types
export type {
  KillAllResult,
  KillResult,
  RestoreOptions,
  TaskFilter,
  TaskManagerEvents,
  TaskResources,
} from "./task-manager.js";
// Task Manager (background task lifecycle)
export { TaskManager } from "./task-manager.js";
export type { OwnedTaskPolicy, OwnedTaskCallbacks, OwnedTaskIdentity, OwnedTaskScope, OwnedTaskUnresolvedReport } from "./owned-tasks.js";
// Tool types
export type {
  BashResult,
  BashToolOptions,
  // Call tool types (proxy)
  CallToolOptions,
  FilesystemTools,
  FilesystemToolsOptions,
  // Task management tool types
  KillTaskToolOptions,
  LoadedSkillInfo,
  ListTasksToolOptions,
  // Skill tool types
  OnTodosChanged,
  // Search tools types (MCP integration)
  SearchToolsOptions,
  SkillDefinition,
  SkillLoadResult,
  SkillRegistryOptions,
  SkillToolOptions,
  // Task tool types
  TaskOutputToolOptions,
  TaskStatus,
  TaskToolOptions as TaskToolOptions_Tool,
  TodoChangeType,
  TodoInput,
  TodosChangedData,
  TodoWriteToolOptions,
  // Tool utilities types
  ToolReference,
} from "./tools/index.js";
// Core Tools
export {
  cleanupStaleTasks,
  clearCompletedTasks,
  // Bash tool
  createBashTool,
  createEditTool,
  createFilesystemTools,
  createGlobTool,
  createGrepTool,
  // Task management tools
  createKillTaskTool,
  createListTasksTool,
  // Filesystem tools
  createReadTool,
  // Call tool (proxy for registered-but-not-loaded tools)
  createCallToolTool,
  NEAR_MISS_SUGGESTION_LIMIT,
  suggestNearMissTools,
  // Search tools (MCP integration)
  createSearchToolsTool,
  createSkillRegistry,
  createSkillTool,
  // Task tools (subagent delegation)
  createTaskOutputTool,
  createTaskTool,
  // Todo tool
  createTodoWriteTool,
  createWriteTool,
  DEFAULT_SKILL_CONTINUATION_INSTRUCTION,
  getBackgroundTask,
  listBackgroundTasks,
  // Tool utilities (DX helpers)
  mcpTools,
  mcpToolsFor,
  pluginTools,
  pluginToolsFor,
  recoverFailedTasks,
  recoverRunningTasks,
  // Skill tool (progressive disclosure)
  SkillRegistry,
  toolsFrom,
  toolsFromPlugin,
  toSkillRuntimeName,
} from "./tools/index.js";
// Skills (tools use AI SDK's tool() directly)
export { defineSkill } from "./tools.js";
// Skill loader (file-based skills)
export {
  loadSkillsFromDirectories,
  loadSkillFromDirectory,
  getSkillScripts,
  getSkillReferences,
  getSkillAssets,
  getSkillResourcePath,
  type SkillLoadError,
  type LoadSkillsOptions,
} from "./skills/loader.js";
export type {
  // Agent-specific types
  Agent,
  AgentDataTypes,
  AgentOptions,
  AgentPlugin,
  AgentUIMessage,
  BackendFactory,
  CoreToolName,
  CustomHookInput,
  ExecuteNestedToolCallParams,
  ExtendedToolExecutionOptions,
  FinishReason,
  // Generation types
  GenerationContextOverflowRetryPolicy,
  GenerationFailureClassification,
  GenerationFailureSubtype,
  GenerationFailureType,
  GenerationRecoveryContext,
  GenerationRecoveryHandler,
  GenerationRecoveryResult,
  GenerationRequestClass,
  GenerationRequestClassRetryPolicy,
  GenerationRetryPolicy,
  GenerateOptions,
  GenerateResult,
  GenerateResultComplete,
  GenerateResultInterrupted,
  GenerationRetryDecisionInput,
  GenerateStep,
  HookCallback,
  HookCallbackContext,
  // Hook types
  HookEvent,
  HookInput,
  HookMatcher,
  HookOutput,
  HookRegistration,
  HookSpecificOutput,
  HttpMCPServerConfig,
  InterruptFunction,
  InterruptRequestedInput,
  InterruptResolvedInput,
  LanguageModel,
  LanguageModelUsage,
  MCPConnectionFailedInput,
  MCPConnectionRestoredInput,
  ModelInputCapabilities,
  ModelInputCapabilitiesResolver,
  ModelInputCapabilitiesResolverFn,
  // MCP types
  MCPServerConfig,
  // AI SDK re-exports
  ModelMessage,
  NestedToolCallBeforeExecuteContext,
  NestedToolCallResult,
  PartialGenerateResult,
  PendingUserInputCommit,
  PendingUserMessage,
  PermissionDecision,
  // Permission types
  PermissionMode,
  PluginLoadingMode,
  PluginOptions,
  PluginSubagent,
  PostCheckpointLoadInput,
  PostCompactInput,
  PostGenerateFailureInput,
  PostGenerateInput,
  PostToolUseFailureInput,
  PostToolUseInput,
  PreCompactInput,
  // Hook input types (for typed hook implementations)
  PreGenerateInput,
  PreToolUseInput,
  ReasoningEffort,
  // Skill types (SkillOptions for defineSkill)
  SkillOptions,
  SseMCPServerConfig,
  StdioMCPServerConfig,
  // Streaming types
  StreamingContext,
  PrepareCompactionOptions,
  PrepareCompactionResult,
  StreamingMetadata,
  StreamingWriter,
  StreamingToolsFactory,
  StreamPart,
  SubagentCallSettings,
  SubagentContextLog,
  SubagentCreateContext,
  SubagentDefinition,
  // Subagent types
  SubagentOptions,
  SubagentStartInput,
  SubagentStopInput,
  TaskToolOptions,
  Tool,
  ToolCallResult,
  ToolCallWrapper,
  ToolCallWrapperCall,
  ToolErrorTransform,
  ToolExecutionOptions,
  ToolHookEntry,
  ToolHookRegistration,
  ToolHookScope,
  ToolLoadErrorInput,
  ToolRegisteredInput,
  ToolResultPart,
  ToolSet,
  UIMessage,
} from "./types.js";
// Types - Re-export AI SDK types for convenience
export {
  // Result type guards
  isCompleteResult,
  isInterruptedResult,
} from "./types.js";

// Canonical transcript and compaction exports
export {
  CANONICAL_MESSAGE_SCHEMA_VERSION,
  isCompactionCarrierMessage,
  isCompactionSummaryPart,
} from "./canonical.js";
// Canonical transcript -> AI SDK model message projection (used by the
// ledger-backed checkpointer; also exported from `@lleverage-ai/agent-sdk/threads`)
export { canonicalMessagesToModelMessages } from "./threads/ledger/model-messages.js";
export type {
  BranchSelections,
  CanonicalMessage,
  CanonicalMessageMetadata,
  CanonicalPart,
  CompactionSummaryPart,
  CompactionSummaryStructured,
  CompactionTrigger,
  FilePart,
  JsonArray,
  JsonObject,
  JsonPrimitive,
  JsonValue,
  ReasoningPart,
  TextPart,
  ToolCallPart as CanonicalToolCallPart,
  ToolPartMetadata,
  ToolResultPart as CanonicalToolResultPart,
} from "./canonical.js";
export { createInMemoryCompactionStore } from "./compaction-store.js";
export type { CompactionStore } from "./compaction-store.js";
export { FullContextBuilder, SummaryAwareContextBuilder } from "./summary-context-builder.js";
export type {
  BuiltContext,
  CanonicalTranscriptStore,
  ContextBuilderOptions,
  IContextBuilder,
  ProvenanceMetadata,
} from "./summary-context-builder.js";

// Agent Teams Plugin
export { createAgentTeamsPlugin, InMemoryTeamCoordinator, TEAM_HOOKS, HeadlessSessionRunner } from "./plugins/agent-teams/index.js";
export type {
  AgentTeamsPluginOptions,
  TeamCoordinator,
  TeamTask,
  TeamTaskStatus,
  TeamMessage,
  TeammateInfo,
  TeammateDefinition,
  TeammateStatus,
} from "./plugins/agent-teams/types.js";
