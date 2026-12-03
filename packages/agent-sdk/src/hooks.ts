/**
 * Hook system for observing agent lifecycle events.
 *
 * @packageDocumentation
 */

import { getOwnedTaskSignal } from "./owned-tasks.js";
import type {
  Agent,
  CustomHookInput,
  HookCallback,
  HookInput,
  HookMatcher,
  HookOutput,
  HookRegistration,
  ToolHookRegistration,
  ToolHookScope,
} from "./types.js";

/**
 * Optional metadata forwarded when invoking tool hooks.
 *
 * @category Hooks
 */
export type HookInvocationOptions = {
  /**
   * Mark this hook invocation as originating from a nested proxied tool call
   * (e.g. `agent.executeNestedToolCall`). Hooks with `scope: "outer-only"` are
   * skipped when `true`.
   */
  isNestedCall?: boolean;
  /** Tool call ID of the enclosing outer tool call, if provided. */
  parentToolCallId?: string;
  /** Optional abort signal linked to the hook context's `signal`. */
  signal?: AbortSignal;
};

// =============================================================================
// Unified Hook System with Matchers
// =============================================================================

/**
 * Checks if a tool name matches a HookMatcher pattern.
 *
 * @param toolName - The tool name to test
 * @param matcher - The matcher pattern (undefined matches all)
 * @returns true if the tool name matches the pattern
 *
 * @internal
 */
export function matchesToolName(toolName: string, matcher: string | undefined): boolean {
  if (matcher === undefined) {
    return true; // No matcher = match all tools
  }

  try {
    const regex = new RegExp(matcher);
    return regex.test(toolName);
  } catch (_error) {
    // Invalid regex - treat as literal string match
    return toolName === matcher;
  }
}

/**
 * Error thrown when a hook times out.
 *
 * @category Hooks
 */
export class HookTimeoutError extends Error {
  constructor(timeout: number) {
    super(`Hook execution timed out after ${timeout}ms`);
    this.name = "HookTimeoutError";
  }
}

/**
 * Invokes hook callbacks with timeout support.
 *
 * This function enforces a hard timeout using `Promise.race`. If a hook does not complete
 * within the specified timeout, it will be treated as returning an empty result `{}`.
 * The abort signal is also set when the timeout is reached, allowing cooperative hooks
 * to clean up resources. PostGenerate also forwards generation cancellation and
 * rejects its outputs if cancelled. For a live owned delegation, PostGenerate
 * joins the real callbacks instead of racing a hook timer: the owning task's
 * explicit lifetime/cancellation grace governs cleanup without abandoning work.
 *
 * @param hooks - Array of hook callbacks to invoke
 * @param input - The hook input data
 * @param toolUseId - The tool use ID (null for non-tool hooks)
 * @param agent - The agent instance
 * @param timeout - Ordinary hook timeout in milliseconds (default: 60000). Owned child PostGenerate uses its owner's lifecycle policy instead.
 * @param retryAttempt - Current retry attempt number (default: 0)
 * @returns Array of hook outputs. Timed out ordinary hooks return empty objects `{}`; cancelled PostGenerate rejects instead.
 *
 * @example
 * ```typescript
 * // Hook that respects the abort signal for cooperative cancellation
 * const cooperativeHook: HookCallback = async (input, toolUseId, ctx) => {
 *   for (const item of items) {
 *     if (ctx.signal.aborted) {
 *       return {}; // Early exit on abort
 *     }
 *     await processItem(item);
 *   }
 *   return { hookSpecificOutput: { ... } };
 * };
 *
 * // Even if a hook doesn't check the signal, it will be timed out
 * const results = await invokeHooksWithTimeout(
 *   [cooperativeHook, slowHook],
 *   input,
 *   toolUseId,
 *   agent,
 *   5000 // 5 second timeout
 * );
 * ```
 *
 * @internal
 */
export async function invokeHooksWithTimeout(
  hooks: HookCallback[],
  input: HookInput,
  toolUseId: string | null,
  agent: Agent,
  timeout = 60000,
  retryAttempt = 0,
  invocationOptions?: HookInvocationOptions,
): Promise<HookOutput[]> {
  const callerSignal =
    input.hook_event_name === "PostGenerate" ? input.options?.signal : invocationOptions?.signal;
  const ownerSignal = input.hook_event_name === "PostGenerate" ? getOwnedTaskSignal() : undefined;
  const generationSignal =
    callerSignal && ownerSignal && callerSignal !== ownerSignal
      ? AbortSignal.any([callerSignal, ownerSignal])
      : (callerSignal ?? ownerSignal);
  generationSignal?.throwIfAborted();

  if (ownerSignal && generationSignal) {
    // A cancellation race here would let generate() settle and release its
    // owner's permit while hook I/O is still running. Keep every real callback
    // joined; OwnedTasks bounds the caller's cancellation wait and quarantines
    // unresolved work. No implicit hook lifetime for grace-only ownership.
    const results = await Promise.all(
      hooks.map(async (hook) => {
        try {
          generationSignal.throwIfAborted();
          return (
            (await hook(input, toolUseId, { signal: generationSignal, agent, retryAttempt })) ?? {}
          );
        } catch (error) {
          if (!generationSignal.aborted) console.error("Hook execution error:", error);
          return {};
        }
      }),
    );
    generationSignal.throwIfAborted();
    return results;
  }

  const abortController = new AbortController();
  const onGenerationAbort = () => abortController.abort(generationSignal?.reason);
  generationSignal?.addEventListener("abort", onGenerationAbort, { once: true });
  if (generationSignal?.aborted) onGenerationAbort();
  const timeoutId = setTimeout(() => abortController.abort(), timeout);

  try {
    const context = {
      signal: abortController.signal,
      agent,
      retryAttempt,
      ...(invocationOptions?.isNestedCall ? { isNestedCall: true } : {}),
      ...(invocationOptions?.parentToolCallId !== undefined
        ? { parentToolCallId: invocationOptions.parentToolCallId }
        : {}),
    };

    const results = await Promise.all(
      hooks.map(async (hook) => {
        let hookTimeoutId: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        try {
          generationSignal?.throwIfAborted();
          // Create a timeout promise that rejects after the specified time
          const timeoutPromise = new Promise<HookOutput>((_, reject) => {
            hookTimeoutId = setTimeout(() => {
              reject(new HookTimeoutError(timeout));
            }, timeout);
            // Clean up timeout if signal is aborted (parent timeout reached)
            onAbort = () => {
              clearTimeout(hookTimeoutId);
              reject(
                generationSignal?.aborted ? generationSignal.reason : new HookTimeoutError(timeout),
              );
            };
            abortController.signal.addEventListener("abort", onAbort, { once: true });
          });

          // Race between hook execution and timeout
          const result = await Promise.race([hook(input, toolUseId, context), timeoutPromise]);
          // Convert void/undefined returns to empty objects (for observation-only hooks)
          return result ?? {};
        } catch (error) {
          // Generation cancellation is rethrown after sibling races finish,
          // not logged as a hook timeout or returned as a successful rewrite.
          if (generationSignal?.aborted) return {};
          // If hook throws or times out, treat as allowing with no modifications
          if (error instanceof HookTimeoutError) {
            console.error(`Hook timed out after ${timeout}ms`);
          } else {
            console.error("Hook execution error:", error);
          }
          return {};
        } finally {
          clearTimeout(hookTimeoutId);
          if (onAbort) abortController.signal.removeEventListener("abort", onAbort);
        }
      }),
    );

    generationSignal?.throwIfAborted();
    return results;
  } finally {
    generationSignal?.removeEventListener("abort", onGenerationAbort);
    clearTimeout(timeoutId);
  }
}

/**
 * Filters and invokes matching hooks for a tool use event.
 *
 * @param matchers - Array of HookMatcher configurations
 * @param toolName - The name of the tool being used
 * @param input - The hook input data
 * @param toolUseId - The tool use ID
 * @param agent - The agent instance
 * @returns Array of hook outputs from all matching hooks
 *
 * @example
 * ```typescript
 * const matchers: HookMatcher[] = [
 *   { matcher: 'Write|Edit', hooks: [protectFiles], timeout: 30000 },
 *   { hooks: [auditLogger] }  // Matches all tools
 * ];
 *
 * const outputs = await invokeMatchingHooks(
 *   matchers,
 *   'Write',
 *   input,
 *   toolUseId,
 *   agent
 * );
 * ```
 *
 * @category Hooks
 */
export async function invokeMatchingHooks(
  matchers: ToolHookRegistration[],
  toolName: string,
  input: HookInput,
  toolUseId: string,
  agent: Agent,
  invocationOptions?: HookInvocationOptions,
): Promise<HookOutput[]> {
  const allOutputs: HookOutput[] = [];

  for (const matcher of normalizeToolHookRegistrations(matchers)) {
    if (invocationOptions?.isNestedCall && matcher.scope === "outer-only") {
      continue;
    }
    if (matchesToolName(toolName, matcher.matcher)) {
      const timeout = matcher.timeout ?? 60000;
      const outputs = await invokeHooksWithTimeout(
        matcher.hooks,
        input,
        toolUseId,
        agent,
        timeout,
        0,
        invocationOptions,
      );
      allOutputs.push(...outputs);
    }
  }

  return allOutputs;
}

function normalizeToolHookRegistrations(matchers: ToolHookRegistration[]): HookMatcher[] {
  return matchers.map((matcher) =>
    "hooks" in matcher
      ? matcher
      : {
          matcher: matcher.matcher,
          hooks: [matcher.callback],
          timeout: matcher.timeout,
          ...(matcher.scope !== undefined ? { scope: matcher.scope } : {}),
        },
  );
}

/**
 * Aggregates permission decisions from multiple hook outputs.
 *
 * Follows the hierarchy: deny > ask > allow > default
 *
 * @param hookOutputs - Array of hook outputs to aggregate
 * @param defaultDecision - Default decision if no hooks provide one (default: 'allow')
 * @returns The aggregated permission decision
 *
 * @example
 * ```typescript
 * const outputs: HookOutput[] = [
 *   { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } },
 *   { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } },
 * ];
 *
 * const decision = aggregatePermissionDecisions(outputs);
 * // Returns 'deny' because deny wins over allow
 * ```
 *
 * @category Hooks
 */
export function aggregatePermissionDecisions(
  hookOutputs: HookOutput[],
  defaultDecision: "allow" | "deny" | "ask" = "allow",
): "allow" | "deny" | "ask" {
  let hasDeny = false;
  let hasAsk = false;
  let hasAllow = false;

  for (const output of hookOutputs) {
    const decision = output.hookSpecificOutput?.permissionDecision;

    if (decision === "deny") {
      hasDeny = true;
    } else if (decision === "ask") {
      hasAsk = true;
    } else if (decision === "allow") {
      hasAllow = true;
    }
  }

  // Priority: deny > ask > allow > default
  if (hasDeny) return "deny";
  if (hasAsk) return "ask";
  if (hasAllow) return "allow";
  return defaultDecision;
}

/**
 * Extracts a cached/mock result from hook outputs for short-circuit execution.
 *
 * Returns the first non-undefined `respondWith` value found in the hook outputs.
 * This enables cache hooks to return cached results without executing the actual operation.
 *
 * @param hookOutputs - Array of hook outputs to scan
 * @returns The cached result if found, undefined otherwise
 *
 * @example
 * ```typescript
 * const outputs: HookOutput[] = [
 *   { hookSpecificOutput: { hookEventName: 'PreGenerate' } },
 *   { hookSpecificOutput: { hookEventName: 'PreGenerate', respondWith: cachedResult } },
 * ];
 *
 * const result = extractRespondWith(outputs);
 * // Returns cachedResult
 * ```
 *
 * @category Hooks
 */
export function extractRespondWith<T = unknown>(hookOutputs: HookOutput[]): T | undefined {
  for (const output of hookOutputs) {
    const respondWith = output.hookSpecificOutput?.respondWith;
    if (respondWith !== undefined) {
      return respondWith as T;
    }
  }
  return undefined;
}

/**
 * Extracts transformed input from hook outputs.
 *
 * Returns the first non-undefined `updatedInput` value found in the hook outputs.
 * This enables hooks to modify inputs before they are used (e.g., redirect file paths,
 * add rate limit headers, sanitize user input).
 *
 * @param hookOutputs - Array of hook outputs to scan
 * @returns The transformed input if found, undefined otherwise
 *
 * @example
 * ```typescript
 * const outputs: HookOutput[] = [
 *   { hookSpecificOutput: { hookEventName: 'PreToolUse' } },
 *   { hookSpecificOutput: {
 *       hookEventName: 'PreToolUse',
 *       updatedInput: { file_path: '/sandbox/file.txt' }
 *     }
 *   },
 * ];
 *
 * const transformed = extractUpdatedInput(outputs);
 * // Returns { file_path: '/sandbox/file.txt' }
 * ```
 *
 * @category Hooks
 */
export function extractUpdatedInput<T = unknown>(hookOutputs: HookOutput[]): T | undefined {
  for (const output of hookOutputs) {
    const updatedInput = output.hookSpecificOutput?.updatedInput;
    if (updatedInput !== undefined) {
      return updatedInput as T;
    }
  }
  return undefined;
}

/**
 * Extracts transformed result from hook outputs.
 *
 * Returns the first non-undefined `updatedResult` value found in the hook outputs.
 * This enables hooks to modify outputs after execution (e.g., filter sensitive data,
 * add metadata, transform format, apply post-processing).
 *
 * @param hookOutputs - Array of hook outputs to scan
 * @returns The transformed result if found, undefined otherwise
 *
 * @example
 * ```typescript
 * const outputs: HookOutput[] = [
 *   { hookSpecificOutput: { hookEventName: 'PostGenerate' } },
 *   { hookSpecificOutput: {
 *       hookEventName: 'PostGenerate',
 *       updatedResult: { ...originalResult, filtered: true }
 *     }
 *   },
 * ];
 *
 * const transformed = extractUpdatedResult(outputs);
 * // Returns { ...originalResult, filtered: true }
 * ```
 *
 * @category Hooks
 */
export function extractUpdatedResult<T = unknown>(hookOutputs: HookOutput[]): T | undefined {
  for (const output of hookOutputs) {
    const updatedResult = output.hookSpecificOutput?.updatedResult;
    if (updatedResult !== undefined) {
      return updatedResult as T;
    }
  }
  return undefined;
}

/**
 * Extracts retry decision from PostGenerateFailure or PostToolUseFailure hook outputs.
 *
 * Returns the first retry decision found in the hook outputs. If any hook requests a retry,
 * the operation will be retried after the specified delay (or 0ms if no delay specified).
 *
 * @param hookOutputs - Array of hook outputs to scan
 * @returns Object with retry flag and delay, or undefined if no retry requested
 *
 * @example
 * ```typescript
 * const outputs: HookOutput[] = [
 *   { hookSpecificOutput: { hookEventName: 'PostGenerateFailure' } },
 *   { hookSpecificOutput: {
 *       hookEventName: 'PostGenerateFailure',
 *       retry: true,
 *       retryDelayMs: 1000  // Wait 1s before retrying
 *     }
 *   },
 * ];
 *
 * const retryDecision = extractRetryDecision(outputs);
 * // Returns { retry: true, retryDelayMs: 1000 }
 * ```
 *
 * @category Hooks
 */
export function extractRetryDecision(
  hookOutputs: HookOutput[],
): { retry: boolean; retryDelayMs: number } | undefined {
  for (const output of hookOutputs) {
    const retry = output.hookSpecificOutput?.retry;
    if (retry === true) {
      const retryDelayMs = output.hookSpecificOutput?.retryDelayMs ?? 0;
      return { retry: true, retryDelayMs };
    }
  }
  return undefined;
}

// =============================================================================
// Helper Functions for Creating Hooks
// =============================================================================

/**
 * Creates a tool hook matcher from a callback, simplifying hook registration.
 *
 * This helper eliminates the boilerplate of creating HookMatcher objects,
 * making it easier to register simple observation hooks like logging or metrics.
 *
 * @param callback - The hook callback function
 * @param options - Optional configuration
 * @returns A HookMatcher that can be used in hook registration
 *
 * @example
 * ```typescript
 * import { createAgent, createToolHook } from "@lleverage-ai/agent-sdk";
 *
 * // Simple logging hook without HookMatcher boilerplate
 * const loggingHook = createToolHook((input, toolUseId, ctx) => {
 *   console.log(`Tool called: ${input.tool_name}`);
 *   // No return needed for observation-only hooks
 * });
 *
 * const agent = createAgent({
 *   model,
 *   hooks: {
 *     PreToolUse: [loggingHook],
 *   },
 * });
 * ```
 *
 * @example
 * ```typescript
 * // Hook with matcher pattern and timeout
 * const fileOpHook = createToolHook(
 *   (input, toolUseId, ctx) => {
 *     console.log(`File operation: ${input.tool_name}`);
 *   },
 *   {
 *     matcher: "read|write|edit", // Only match file operation tools
 *     timeout: 5000, // 5 second timeout
 *   }
 * );
 *
 * const agent = createAgent({
 *   model,
 *   hooks: {
 *     PreToolUse: [fileOpHook],
 *   },
 * });
 * ```
 *
 * @category Hooks
 */
export function createToolHook(
  callback: HookCallback,
  options: {
    /**
     * Regex pattern to match tool names (omit for all tools).
     * @example
     * - 'read|write' - File operations
     * - '^mcp__' - All external MCP tools
     * - '^github__' - Specific inline plugin namespace
     * - 'mcp__playwright__' - Specific MCP server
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
  } = {},
): HookMatcher {
  return {
    matcher: options.matcher,
    hooks: [callback],
    timeout: options.timeout,
    ...(options.scope !== undefined ? { scope: options.scope } : {}),
  };
}

/**
 * Composes `PostToolUse` callbacks so each one sees the previous one's
 * transformed `tool_response`, and returns the final value as one
 * `updatedResult`.
 *
 * Registered side by side, `PostToolUse` hooks all receive the original
 * `tool_response` and {@link extractUpdatedResult} keeps only the first
 * non-undefined `updatedResult`; registration order picks one transform, it
 * never stacks them. Use this when transforms must accumulate, such as capping
 * an oversized output and then annotating the capped value with a notice.
 *
 * Semantics:
 *
 * - Callbacks run sequentially, in the given order, and are awaited.
 * - A callback that returns no `updatedResult` leaves the running value
 *   unchanged; the next callback still sees the current value.
 * - A callback returning `updatedResult: undefined` is a no-op, so a callback
 *   cannot unset a previous transform (matches the SDK's own extraction).
 * - Returns `undefined` when no callback transformed, so the pipeline keeps
 *   the tool's own output exactly as it would with no hooks.
 * - Inputs that are not `PostToolUse` are ignored (returns `undefined`).
 * - Other fields on inner outputs (for example `systemMessage`) are not
 *   merged; only the transform is threaded through.
 * - Errors thrown by a callback propagate; the pipeline's per-hook timeout
 *   and error containment apply to the composed callback as a whole.
 *
 * Register the returned callback once (as a `PostToolUse` entry or inside a
 * {@link HookMatcher}); do not also register the inner callbacks.
 *
 * @param callbacks - `PostToolUse` callbacks in the order their transforms apply
 * @returns One callback that applies every transform in sequence
 *
 * @example
 * ```typescript
 * const agent = createAgent({
 *   model,
 *   hooks: {
 *     PostToolUse: [
 *       { callback: chainPostToolUseHooks([capToolOutput, appendStepBudgetNotice]) },
 *     ],
 *   },
 * });
 * ```
 *
 * @category Hooks
 */
export function chainPostToolUseHooks(callbacks: readonly HookCallback[]): HookCallback {
  return async (input, toolUseId, context) => {
    if (input.hook_event_name !== "PostToolUse") {
      return undefined;
    }

    let currentResponse: unknown = input.tool_response;
    let transformed = false;

    for (const callback of callbacks) {
      const output = await callback(
        { ...input, tool_response: currentResponse },
        toolUseId,
        context,
      );
      const updatedResult = output?.hookSpecificOutput?.updatedResult;
      if (updatedResult !== undefined) {
        currentResponse = updatedResult;
        transformed = true;
      }
    }

    if (!transformed) {
      return undefined;
    }

    return {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        updatedResult: currentResponse,
      },
    };
  };
}

/**
 * Invokes custom hook callbacks registered under a specific event name.
 *
 * Custom hooks are defined by plugins via the `Custom` field on `HookRegistration`.
 * This function looks up callbacks for the given event name and invokes them
 * with a `CustomHookInput`.
 *
 * @param registration - The hook registration containing custom hooks
 * @param eventName - The custom event name (e.g., "team:TeammateIdle")
 * @param payload - Event payload data
 * @param agent - The agent instance
 * @param timeout - Optional timeout in milliseconds (default: 60000)
 * @returns Array of hook outputs. Empty array if no callbacks registered.
 *
 * @example
 * ```typescript
 * const outputs = await invokeCustomHook(
 *   agent.hooks,
 *   "team:TeammateSpawned",
 *   { teammateId: "researcher-1", role: "researcher" },
 *   agent,
 * );
 * ```
 *
 * @category Hooks
 */
export async function invokeCustomHook(
  registration: HookRegistration | undefined,
  eventName: string,
  payload: Record<string, unknown>,
  agent: Agent,
  timeout?: number,
): Promise<HookOutput[]> {
  const callbacks = registration?.Custom?.[eventName];
  if (!callbacks || callbacks.length === 0) {
    return [];
  }

  const input: CustomHookInput = {
    hook_event_name: "Custom",
    session_id: "default",
    cwd: process.cwd(),
    custom_event: eventName,
    payload,
  };

  return invokeHooksWithTimeout(callbacks, input, null, agent, timeout);
}
