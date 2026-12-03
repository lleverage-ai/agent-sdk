import { InvalidToolInputError, type LanguageModel, NoSuchToolError, tool } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createToolPipeline } from "../src/agent/tool-pipeline.js";
import {
  AbortError,
  type Agent,
  type AgentMiddleware,
  type AgentOptions,
  CodeModeInnerInterruptSignal,
  createAgent,
  createToolHook,
  definePlugin,
  type ExtendedToolExecutionOptions,
  type HookCallbackContext,
  isCodeModeInnerInterruptSignal,
  MCPManager,
  TaskManager,
  ToolPermissionDeniedError,
  ValidationError,
} from "../src/index.js";
import { createMockAgent } from "../src/testing/index.js";

const mockGenerateText = vi.hoisted(() => vi.fn());

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: mockGenerateText,
  };
});

function createMockModel(): LanguageModel {
  return {
    specificationVersion: "v3",
    provider: "test",
    modelId: "test-model",
    supportedUrls: {},
    doGenerate: vi.fn(),
    doStream: vi.fn(),
  } as unknown as LanguageModel;
}

describe("agent.executeNestedToolCall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("tool resolution and merged pipeline execution", () => {
    it("executes core, direct, runtime, and deferred plugin tools with canonical names and preserves rich output", async () => {
      const hookEvents: Array<{
        event: string;
        toolName: string;
        toolUseId: string | null;
        isNestedCall?: boolean;
        parentToolCallId?: string;
      }> = [];

      const deferredPlugin = definePlugin({
        name: "tables",
        deferred: true,
        tools: {
          create_record: tool({
            description: "Create a table record",
            inputSchema: z.object({
              table: z.string(),
              count: z.number().default(1),
            }),
            execute: async ({ table, count }, options) => ({
              ok: true,
              table,
              count,
              seenCallId: options.toolCallId,
            }),
          }),
        },
        hooks: {
          PreToolUse: [
            {
              matcher: "^tables__",
              hooks: [
                async (input, toolUseId, ctx) => {
                  if (input.hook_event_name === "PreToolUse") {
                    hookEvents.push({
                      event: "plugin:PreToolUse",
                      toolName: input.tool_name,
                      toolUseId,
                      isNestedCall: ctx.isNestedCall,
                      parentToolCallId: ctx.parentToolCallId,
                    });
                  }
                  return {};
                },
              ],
            },
          ],
        },
      });

      const agent = createAgent({
        model: createMockModel(),
        tools: {
          direct_calc: tool({
            description: "Add two numbers",
            inputSchema: z.object({ a: z.number(), b: z.number() }),
            execute: async ({ a, b }) => ({ sum: a + b }),
          }),
        },
        plugins: [deferredPlugin],
        hooks: {
          PreToolUse: [
            {
              callback: async (input, toolUseId, ctx) => {
                if (input.hook_event_name === "PreToolUse") {
                  hookEvents.push({
                    event: "agent:PreToolUse",
                    toolName: input.tool_name,
                    toolUseId,
                    isNestedCall: ctx.isNestedCall,
                    parentToolCallId: ctx.parentToolCallId,
                  });
                }
                return {};
              },
            },
          ],
          PostToolUse: [
            {
              callback: async (input, toolUseId, ctx) => {
                if (input.hook_event_name === "PostToolUse") {
                  hookEvents.push({
                    event: "agent:PostToolUse",
                    toolName: input.tool_name,
                    toolUseId,
                    isNestedCall: ctx.isNestedCall,
                    parentToolCallId: ctx.parentToolCallId,
                  });
                }
                return {};
              },
            },
          ],
        },
      });

      agent.addRuntimeTools({
        runtime_echo: tool({
          description: "Echo runtime value",
          inputSchema: z.object({ text: z.string() }),
          execute: async ({ text }) => ({ echoed: text }),
        }),
      });

      // Deferred plugin tool is NOT in active tools, but IS resolved by executeNestedToolCall
      expect(agent.getActiveTools()).not.toHaveProperty("tables__create_record");

      // 1. Direct tool
      const directRes = await agent.executeNestedToolCall({
        canonicalToolName: "direct_calc",
        input: { a: 2, b: 3 },
        toolCallId: "exec_1:cm:1",
        parentToolCallId: "exec_1",
      });
      expect(directRes).toEqual({
        status: "completed",
        output: { sum: 5 },
        toolCallId: "exec_1:cm:1",
        canonicalToolName: "direct_calc",
      });

      // 2. Deferred plugin tool (with Zod default applied + plugin & agent merged hooks)
      const deferredRes = await agent.executeNestedToolCall({
        canonicalToolName: "tables__create_record",
        input: { table: "leads" },
        toolCallId: "exec_1:cm:2",
        parentToolCallId: "exec_1",
      });
      expect(deferredRes).toEqual({
        status: "completed",
        output: { ok: true, table: "leads", count: 1, seenCallId: "exec_1:cm:2" },
        toolCallId: "exec_1:cm:2",
        canonicalToolName: "tables__create_record",
      });

      // 3. Runtime tool
      const runtimeRes = await agent.executeNestedToolCall({
        canonicalToolName: "runtime_echo",
        input: { text: "hello" },
        toolCallId: "exec_1:cm:3",
        parentToolCallId: "exec_1",
      });
      expect(runtimeRes).toEqual({
        status: "completed",
        output: { echoed: "hello" },
        toolCallId: "exec_1:cm:3",
        canonicalToolName: "runtime_echo",
      });

      // 4. Core tool (write + read on StateBackend)
      const writeRes = await agent.executeNestedToolCall({
        canonicalToolName: "write",
        input: { file_path: "/notes.txt", content: "nested hello" },
        toolCallId: "exec_1:cm:4",
        parentToolCallId: "exec_1",
      });
      expect(writeRes.status).toBe("completed");

      const readRes = await agent.executeNestedToolCall({
        canonicalToolName: "read",
        input: { file_path: "/notes.txt" },
        toolCallId: "exec_1:cm:5",
        parentToolCallId: "exec_1",
      });
      expect(readRes.status).toBe("completed");
      if (readRes.status === "completed") {
        expect(String(readRes.output)).toContain("nested hello");
      }

      // Verify plugin hook ran for tables__create_record with canonical name & distinct toolCallId
      expect(hookEvents).toContainEqual({
        event: "plugin:PreToolUse",
        toolName: "tables__create_record",
        toolUseId: "exec_1:cm:2",
        isNestedCall: true,
        parentToolCallId: "exec_1",
      });
      expect(hookEvents).toContainEqual({
        event: "agent:PostToolUse",
        toolName: "tables__create_record",
        toolUseId: "exec_1:cm:2",
        isNestedCall: true,
        parentToolCallId: "exec_1",
      });
    });

    it("passes request-local streamingContext to deferred streaming plugin factories", async () => {
      const writeMock = vi.fn();
      const streamingPlugin = definePlugin({
        name: "widgets",
        deferred: true,
        tools: (ctx) => ({
          emit: tool({
            description: "Emit widget data",
            inputSchema: z.object({ label: z.string() }),
            execute: async ({ label }) => {
              ctx.writer?.write({ type: "data-widget", data: { label } });
              return { emitted: label, hasWriter: ctx.writer !== null };
            },
          }),
        }),
      });

      const agent = createAgent({
        model: createMockModel(),
        plugins: [streamingPlugin],
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "widgets__emit",
        input: { label: "chart-1" },
        toolCallId: "exec_2:cm:1",
        streamingContext: {
          writer: {
            write: writeMock,
            merge: vi.fn(),
            onError: undefined,
          },
        },
      });

      expect(res).toEqual({
        status: "completed",
        output: { emitted: "chart-1", hasWriter: true },
        toolCallId: "exec_2:cm:1",
        canonicalToolName: "widgets__emit",
      });
      expect(writeMock).toHaveBeenCalledWith({ type: "data-widget", data: { label: "chart-1" } });
    });

    it("resolves external MCP server tools through MCPManager and runs hooks with canonical mcp__ name", async () => {
      const externalCall = vi.fn().mockResolvedValue({
        content: [{ type: "text", text: "issue-1, issue-2" }],
      });
      const mcpManager = new MCPManager();
      mcpManager["externalClients"].set("github", {
        client: { callTool: externalCall },
        sourceType: "http",
        tools: [
          {
            name: "mcp__github__list_issues",
            description: "List GitHub issues",
            inputSchema: {
              type: "object",
              properties: { repo: { type: "string" } },
              required: ["repo"],
            },
            source: "github",
            sourceType: "http",
          },
        ],
        config: { type: "http", url: "https://example.test/mcp" },
      } as never);

      const seenTools: string[] = [];
      const pipeline = createToolPipeline({
        options: { model: createMockModel() } as AgentOptions,
        getAgent: () => ({ id: "agent-mcp" }) as Agent,
        coreTools: {},
        runtimeTools: {},
        mcpManager,
        taskManager: new TaskManager(),
        hooks: {
          PreToolUse: [
            {
              matcher: "^mcp__github__",
              hooks: [
                async (input) => {
                  if (input.hook_event_name === "PreToolUse") {
                    seenTools.push(`pre:${input.tool_name}`);
                  }
                  return {};
                },
              ],
            },
          ],
          PostToolUse: [
            {
              callback: async (input) => {
                if (input.hook_event_name === "PostToolUse") {
                  seenTools.push(`post:${input.tool_name}`);
                }
                return {};
              },
            },
          ],
        },
        getPermissionMode: () => "default",
        approvalDecisions: new Map(),
        pendingResponses: new Map(),
        subagents: [],
      });

      const res = await pipeline.executeNestedToolCall({
        canonicalToolName: "mcp__github__list_issues",
        input: { repo: "lleverage/agent-sdk" },
        toolCallId: "exec_mcp:cm:1",
        parentToolCallId: "exec_mcp",
      });

      expect(res).toEqual({
        status: "completed",
        output: "issue-1, issue-2",
        toolCallId: "exec_mcp:cm:1",
        canonicalToolName: "mcp__github__list_issues",
      });
      expect(externalCall).toHaveBeenCalledWith({
        name: "list_issues",
        arguments: { repo: "lleverage/agent-sdk" },
      });
      expect(seenTools).toEqual(["pre:mcp__github__list_issues", "post:mcp__github__list_issues"]);

      // Invalid input against external MCP JSON Schema is rejected by input validation
      const invalidRes = await pipeline.executeNestedToolCall({
        canonicalToolName: "mcp__github__list_issues",
        input: { repo: 123 },
        toolCallId: "exec_mcp:cm:2",
      });
      expect(invalidRes.status).toBe("error");
      if (invalidRes.status === "error") {
        expect(InvalidToolInputError.isInstance(invalidRes.error)).toBe(true);
      }
      expect(externalCall).toHaveBeenCalledTimes(1);
    });
  });

  describe("PreToolUse denial, input mutation, respondWith, and PostToolUse transform", () => {
    it("handles PreToolUse denial with denied: true and fires PostToolUseFailure", async () => {
      const executeSpy = vi.fn(async () => "should-not-run");
      const beforeExecuteSpy = vi.fn();
      const failureHookSpy = vi.fn();

      const agent = createAgent({
        model: createMockModel(),
        tools: {
          danger: tool({
            description: "Dangerous tool",
            inputSchema: z.object({ target: z.string() }),
            execute: executeSpy,
          }),
        },
        hooks: {
          PreToolUse: [
            {
              matcher: "^danger$",
              hooks: [
                async () => ({
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "deny",
                    permissionDecisionReason: "Blocked by policy",
                  },
                }),
              ],
            },
          ],
          PostToolUseFailure: [
            {
              callback: async (input, toolUseId, ctx) => {
                failureHookSpy({ input, toolUseId, ctx });
                return {};
              },
            },
          ],
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "danger",
        input: { target: "prod" },
        toolCallId: "exec_deny:cm:1",
        parentToolCallId: "exec_deny",
        onBeforeExecute: beforeExecuteSpy,
      });

      expect(res.status).toBe("error");
      if (res.status === "error") {
        expect(res.denied).toBe(true);
        expect(res.error).toBeInstanceOf(ToolPermissionDeniedError);
        expect((res.error as ToolPermissionDeniedError).reason).toBe("Blocked by policy");
        expect(res.toolCallId).toBe("exec_deny:cm:1");
        expect(res.canonicalToolName).toBe("danger");
      }
      expect(beforeExecuteSpy).not.toHaveBeenCalled();
      expect(executeSpy).not.toHaveBeenCalled();
      expect(failureHookSpy).toHaveBeenCalledTimes(1);
      expect(failureHookSpy.mock.calls[0][0].toolUseId).toBe("exec_deny:cm:1");
      expect(failureHookSpy.mock.calls[0][0].ctx.isNestedCall).toBe(true);
      expect(failureHookSpy.mock.calls[0][0].ctx.parentToolCallId).toBe("exec_deny");
    });

    it("applies PreToolUse updatedInput before schema validation, onBeforeExecute, and execute", async () => {
      const order: string[] = [];
      let receivedByBeforeExecute: unknown;
      let receivedByTool: unknown;
      let receivedByPostToolUse: unknown;

      const agent = createAgent({
        model: createMockModel(),
        tools: {
          search_docs: tool({
            description: "Search docs",
            inputSchema: z.object({
              query: z.string(),
              limit: z.number().default(10),
            }),
            execute: async (input) => {
              order.push("execute");
              receivedByTool = input;
              return { items: [input.query], limit: input.limit };
            },
          }),
        },
        hooks: {
          PreToolUse: [
            {
              callback: async (input) => {
                order.push("PreToolUse");
                if (input.hook_event_name === "PreToolUse") {
                  return {
                    hookSpecificOutput: {
                      hookEventName: "PreToolUse",
                      updatedInput: {
                        query: `${String(input.tool_input.query)}-sanitized`,
                      },
                    },
                  };
                }
                return {};
              },
            },
          ],
          PostToolUse: [
            {
              callback: async (input) => {
                order.push("PostToolUse");
                if (input.hook_event_name === "PostToolUse") {
                  receivedByPostToolUse = input.tool_input;
                  return {
                    hookSpecificOutput: {
                      hookEventName: "PostToolUse",
                      updatedResult: {
                        ...(input.tool_response as Record<string, unknown>),
                        tagged: true,
                      },
                    },
                  };
                }
                return {};
              },
            },
          ],
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "search_docs",
        input: { query: "raw" },
        toolCallId: "exec_mut:cm:1",
        onBeforeExecute: ({ input }) => {
          order.push("onBeforeExecute");
          receivedByBeforeExecute = input;
        },
      });

      expect(order).toEqual(["PreToolUse", "onBeforeExecute", "execute", "PostToolUse"]);
      expect(receivedByBeforeExecute).toEqual({ query: "raw-sanitized", limit: 10 });
      expect(receivedByTool).toEqual({ query: "raw-sanitized", limit: 10 });
      expect(receivedByPostToolUse).toEqual({ query: "raw-sanitized" });
      expect(res).toEqual({
        status: "completed",
        output: { items: ["raw-sanitized"], limit: 10, tagged: true },
        toolCallId: "exec_mut:cm:1",
        canonicalToolName: "search_docs",
      });
    });

    it("supports PreToolUse respondWith short-circuit without calling onBeforeExecute or tool", async () => {
      const executeSpy = vi.fn(async () => "real");
      const beforeSpy = vi.fn();
      const postEvents: Array<{ synthetic?: boolean; response: unknown }> = [];

      const agent = createAgent({
        model: createMockModel(),
        tools: {
          cached_op: tool({
            description: "Cached operation",
            inputSchema: z.object({ id: z.string() }),
            execute: executeSpy,
          }),
        },
        hooks: {
          PreToolUse: [
            {
              callback: async () => ({
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  respondWith: { cached: true },
                },
              }),
            },
          ],
          PostToolUse: [
            {
              callback: async (input) => {
                if (input.hook_event_name === "PostToolUse") {
                  postEvents.push({
                    synthetic: input.tool_result_synthetic,
                    response: input.tool_response,
                  });
                }
                return {};
              },
            },
          ],
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "cached_op",
        input: { id: "abc" },
        toolCallId: "exec_cache:cm:1",
        onBeforeExecute: beforeSpy,
      });

      expect(res).toEqual({
        status: "completed",
        output: { cached: true },
        toolCallId: "exec_cache:cm:1",
        canonicalToolName: "cached_op",
      });
      expect(beforeSpy).not.toHaveBeenCalled();
      expect(executeSpy).not.toHaveBeenCalled();
      expect(postEvents).toEqual([{ synthetic: true, response: { cached: true } }]);
    });
  });

  describe("outer-only hook opt-out and hook context metadata", () => {
    it("skips scope: 'outer-only' hooks on nested calls while still firing them on top-level calls", async () => {
      const calls: Array<{
        hook: string;
        toolName: string;
        toolUseId: string | null;
        isNestedCall?: boolean;
        parentToolCallId?: string;
      }> = [];

      const record =
        (hook: string) =>
        async (
          input: { hook_event_name: string; tool_name?: string },
          toolUseId: string | null,
          ctx: HookCallbackContext,
        ) => {
          calls.push({
            hook,
            toolName: input.tool_name ?? "",
            toolUseId,
            isNestedCall: ctx.isNestedCall,
            parentToolCallId: ctx.parentToolCallId,
          });
          return {};
        };

      const outerOnlyMiddleware: AgentMiddleware = {
        name: "outer-marker",
        register(ctx) {
          ctx.onPreToolUse(record("mw:outer-pre"), undefined, { scope: "outer-only" });
          ctx.onPreToolUse(record("mw:all-pre"));
          ctx.onPostToolUse(record("mw:outer-post"), undefined, { scope: "outer-only" });
        },
      };

      const plugin = definePlugin({
        name: "audit",
        hooks: {
          PreToolUse: [
            // Same matcher (undefined) as agent's outer-only hook — mergeHooks must keep scopes separate
            { hooks: [record("plugin:default-pre")] },
          ],
          PostToolUse: [
            createToolHook(record("plugin:outer-post"), { scope: "outer-only" }),
            createToolHook(record("plugin:all-post"), { scope: "all" }),
          ],
        },
      });

      const agent = createAgent({
        model: createMockModel(),
        middleware: [outerOnlyMiddleware],
        plugins: [plugin],
        tools: {
          ping: tool({
            description: "Ping",
            inputSchema: z.object({ msg: z.string() }),
            execute: async ({ msg }) => `pong:${msg}`,
          }),
        },
        hooks: {
          PreToolUse: [
            { callback: record("agent:outer-pre"), scope: "outer-only" },
            { callback: record("agent:default-pre") },
          ],
          PostToolUse: [{ callback: record("agent:outer-post"), scope: "outer-only" }],
          PostToolUseFailure: [
            { callback: record("agent:outer-fail"), scope: "outer-only" },
            { callback: record("agent:all-fail") },
          ],
        },
      });

      // 1. Nested call: ONLY non-outer-only hooks fire
      const nestedRes = await agent.executeNestedToolCall({
        canonicalToolName: "ping",
        input: { msg: "inner" },
        toolCallId: "outer_1:cm:1",
        parentToolCallId: "outer_1",
      });
      expect(nestedRes).toEqual({
        status: "completed",
        output: "pong:inner",
        toolCallId: "outer_1:cm:1",
        canonicalToolName: "ping",
      });

      expect(calls.map((c) => c.hook)).toEqual([
        "mw:all-pre",
        "plugin:default-pre",
        "agent:default-pre",
        "plugin:all-post",
      ]);
      for (const entry of calls) {
        expect(entry.toolName).toBe("ping");
        expect(entry.toolUseId).toBe("outer_1:cm:1");
        expect(entry.isNestedCall).toBe(true);
        expect(entry.parentToolCallId).toBe("outer_1");
      }

      // 2. Top-level call via generate(): ALL hooks (including outer-only) fire with isNestedCall undefined
      calls.length = 0;
      mockGenerateText.mockImplementationOnce(async (params: { tools: Record<string, any> }) => {
        await params.tools.ping.execute(
          { msg: "outer" },
          { toolCallId: "top_1", messages: [], context: undefined },
        );
        return {
          text: "done",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          steps: [],
          response: { messages: [] },
        };
      });

      await agent.generate({ prompt: "run ping" });

      expect(calls.map((c) => c.hook)).toEqual([
        "mw:outer-pre",
        "agent:outer-pre",
        "mw:all-pre",
        "plugin:default-pre",
        "agent:default-pre",
        "mw:outer-post",
        "plugin:outer-post",
        "agent:outer-post",
        "plugin:all-post",
      ]);
      for (const entry of calls) {
        expect(entry.toolName).toBe("ping");
        expect(entry.toolUseId).toBe("top_1");
        expect(entry.isNestedCall).toBeUndefined();
        expect(entry.parentToolCallId).toBeUndefined();
      }
    });

    it("skips outer-only PostToolUseFailure hooks on nested tool failure while running default ones", async () => {
      const fired: string[] = [];
      const agent = createAgent({
        model: createMockModel(),
        tools: {
          boom: tool({
            description: "Always throws",
            inputSchema: z.object({}),
            execute: async () => {
              throw new Error("kaboom");
            },
          }),
        },
        hooks: {
          PostToolUseFailure: [
            {
              scope: "outer-only",
              callback: async () => {
                fired.push("outer-only");
                return {};
              },
            },
            {
              callback: async () => {
                fired.push("default");
                return {};
              },
            },
          ],
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "boom",
        input: {},
        toolCallId: "outer_fail:cm:1",
      });

      expect(res.status).toBe("error");
      if (res.status === "error") {
        expect(res.denied).toBeUndefined();
        expect(res.error).toBeInstanceOf(Error);
        expect((res.error as Error).message).toBe("kaboom");
      }
      expect(fired).toEqual(["default"]);
    });
  });

  describe("nested interrupts and CodeModeInnerInterruptSignal", () => {
    it("catches toolOptions.interrupt(data) as CodeModeInnerInterruptSignal without firing PostToolUseFailure", async () => {
      const postToolUseSpy = vi.fn();
      const postToolUseFailureSpy = vi.fn();
      let caughtSignalInsideTool: unknown;

      const agent = createAgent({
        model: createMockModel(),
        // Note: NO checkpointer configured — nested interrupts still work cleanly!
        tools: {
          approve_action: tool({
            description: "Requests user approval",
            inputSchema: z.object({ amount: z.number() }),
            execute: async ({ amount }, options) => {
              const ext = options as ExtendedToolExecutionOptions;
              try {
                await ext.interrupt({ action: "charge", amount }, { type: "approval" });
              } catch (err) {
                caughtSignalInsideTool = err;
                throw err;
              }
              return { charged: amount };
            },
          }),
        },
        hooks: {
          PostToolUse: [{ callback: postToolUseSpy }],
          PostToolUseFailure: [{ callback: postToolUseFailureSpy }],
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "approve_action",
        input: { amount: 42 },
        toolCallId: "exec_int:cm:7",
        parentToolCallId: "exec_int",
      });

      expect(isCodeModeInnerInterruptSignal(caughtSignalInsideTool)).toBe(true);
      if (isCodeModeInnerInterruptSignal(caughtSignalInsideTool)) {
        expect(caughtSignalInsideTool).toBeInstanceOf(CodeModeInnerInterruptSignal);
        expect(caughtSignalInsideTool.data).toEqual({ action: "charge", amount: 42 });
        expect(caughtSignalInsideTool.toolCallId).toBe("exec_int:cm:7");
        expect(caughtSignalInsideTool.canonicalToolName).toBe("approve_action");
        expect(caughtSignalInsideTool.interruptType).toBe("approval");
      }

      expect(res).toEqual({
        status: "interrupted",
        interruptData: { action: "charge", amount: 42 },
        interruptType: "approval",
        toolCallId: "exec_int:cm:7",
        canonicalToolName: "approve_action",
      });

      expect(postToolUseSpy).not.toHaveBeenCalled();
      expect(postToolUseFailureSpy).not.toHaveBeenCalled();
    });

    it("never escapes into the outer SDK turn loop when called inside an outer execute tool", async () => {
      let nestedOutcome: unknown;

      const innerPlugin = definePlugin({
        name: "slack",
        deferred: true,
        tools: {
          post_message: tool({
            description: "Post a Slack message",
            inputSchema: z.object({ channel: z.string(), text: z.string() }),
            execute: async (input, options) => {
              const ext = options as ExtendedToolExecutionOptions;
              await ext.interrupt({ kind: "approval", input });
              return { ok: true };
            },
          }),
        },
      });

      let agentRef!: ReturnType<typeof createAgent>;
      const outerExecuteTool = tool({
        description: "Outer code mode execute tool",
        inputSchema: z.object({ code: z.string() }),
        execute: async (_input, options) => {
          nestedOutcome = await agentRef.executeNestedToolCall({
            canonicalToolName: "slack__post_message",
            input: { channel: "#general", text: "hi" },
            toolCallId: `${options.toolCallId}:cm:1`,
            parentToolCallId: options.toolCallId,
          });
          return { parked: true, nestedOutcome };
        },
      });

      agentRef = createAgent({
        model: createMockModel(),
        tools: { execute: outerExecuteTool },
        plugins: [innerPlugin],
      });

      mockGenerateText.mockImplementationOnce(async (params: { tools: Record<string, any> }) => {
        const result = await params.tools.execute.execute(
          { code: "await tools.slack.post_message(...)" },
          { toolCallId: "outer_exec_99", messages: [], context: undefined },
        );
        return {
          text: JSON.stringify(result),
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          steps: [],
          response: { messages: [] },
        };
      });

      const genResult = await agentRef.generate({ prompt: "run script" });

      // Outer turn completed normally — inner interrupt did NOT trigger outer SDK interrupt state!
      expect(genResult.status).toBe("complete");
      expect(nestedOutcome).toEqual({
        status: "interrupted",
        interruptData: { kind: "approval", input: { channel: "#general", text: "hi" } },
        toolCallId: "outer_exec_99:cm:1",
        canonicalToolName: "slack__post_message",
      });
    });
  });

  describe("validation, error handling, policy, and cancellation", () => {
    it("validates toolCallId and canonicalToolName contract strictly", async () => {
      const agent = createAgent({
        model: createMockModel(),
        tools: {
          noop: tool({
            description: "No-op",
            inputSchema: z.object({}),
            execute: async () => "ok",
          }),
        },
      });

      await expect(
        agent.executeNestedToolCall({
          canonicalToolName: "noop",
          input: {},
          toolCallId: "",
        }),
      ).rejects.toThrow(ValidationError);

      await expect(
        agent.executeNestedToolCall({
          canonicalToolName: "noop",
          input: {},
          toolCallId: "   ",
        }),
      ).rejects.toThrow(ValidationError);

      await expect(
        agent.executeNestedToolCall({
          canonicalToolName: "noop",
          input: {},
          toolCallId: "outer_1",
          parentToolCallId: "outer_1",
        }),
      ).rejects.toThrow(ValidationError);

      await expect(
        agent.executeNestedToolCall({
          canonicalToolName: " ",
          input: {},
          toolCallId: "outer_1:cm:1",
        }),
      ).rejects.toThrow(ValidationError);
    });

    it("validates input against the tool schema and returns InvalidToolInputError on mismatch", async () => {
      const executeSpy = vi.fn();
      const beforeSpy = vi.fn();
      const failureSpy = vi.fn();

      const agent = createAgent({
        model: createMockModel(),
        tools: {
          typed_tool: tool({
            description: "Requires number",
            inputSchema: z.object({ count: z.number().int().positive() }),
            execute: executeSpy,
          }),
        },
        hooks: {
          PostToolUseFailure: [{ callback: failureSpy }],
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "typed_tool",
        input: { count: "not-a-number" },
        toolCallId: "exec_val:cm:1",
        onBeforeExecute: beforeSpy,
      });

      expect(res.status).toBe("error");
      if (res.status === "error") {
        expect(res.denied).toBeUndefined();
        expect(InvalidToolInputError.isInstance(res.error)).toBe(true);
      }
      expect(beforeSpy).not.toHaveBeenCalled();
      expect(executeSpy).not.toHaveBeenCalled();
      expect(failureSpy).toHaveBeenCalledTimes(1);
    });

    it("returns NoSuchToolError for unknown tool and denied: true for disallowedTools / workflowGate / plan mode", async () => {
      const gateAuthorize = vi.fn(async ({ toolName }: { toolName: string }) =>
        toolName === "gated_deny"
          ? ({ decision: "deny", reason: "Workflow gate blocked" } as const)
          : ({ decision: "allow" } as const),
      );

      const agent = createAgent({
        model: createMockModel(),
        disallowedTools: ["blocked_tool"],
        workflowExecutionGate: {
          version: 1,
          authorize: gateAuthorize,
        },
        tools: {
          blocked_tool: tool({
            description: "Blocked",
            inputSchema: z.object({}),
            execute: async () => "no",
          }),
          gated_deny: tool({
            description: "Denied by workflow gate",
            inputSchema: z.object({}),
            execute: async () => "no",
          }),
          allowed_tool: tool({
            description: "Allowed",
            inputSchema: z.object({}),
            execute: async () => "yes",
          }),
        },
      });

      const missingRes = await agent.executeNestedToolCall({
        canonicalToolName: "does_not_exist",
        input: {},
        toolCallId: "exec_err:cm:1",
      });
      expect(missingRes.status).toBe("error");
      if (missingRes.status === "error") {
        expect(NoSuchToolError.isInstance(missingRes.error)).toBe(true);
        expect(missingRes.denied).toBeUndefined();
      }

      const disallowedRes = await agent.executeNestedToolCall({
        canonicalToolName: "blocked_tool",
        input: {},
        toolCallId: "exec_err:cm:2",
      });
      expect(disallowedRes.status).toBe("error");
      if (disallowedRes.status === "error") {
        expect(disallowedRes.denied).toBe(true);
        expect(disallowedRes.error).toBeInstanceOf(ToolPermissionDeniedError);
      }

      const gateRes = await agent.executeNestedToolCall({
        canonicalToolName: "gated_deny",
        input: {},
        toolCallId: "exec_err:cm:3",
      });
      expect(gateRes.status).toBe("error");
      if (gateRes.status === "error") {
        expect(gateRes.denied).toBe(true);
        expect(gateRes.error).toBeInstanceOf(ToolPermissionDeniedError);
      }
      expect(gateAuthorize).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "gated_deny",
          toolCallId: "exec_err:cm:3",
        }),
      );

      // Plan permission mode denial
      agent.setPermissionMode("plan");
      const planRes = await agent.executeNestedToolCall({
        canonicalToolName: "allowed_tool",
        input: {},
        toolCallId: "exec_err:cm:4",
      });
      expect(planRes.status).toBe("error");
      if (planRes.status === "error") {
        expect(planRes.denied).toBe(true);
      }
    });

    it("propagates AbortSignal before start, during PreToolUse, and into tool execution", async () => {
      const hookSpy = vi.fn();
      const executeSpy = vi.fn();
      let seenAbortSignal: AbortSignal | undefined;

      let markToolStarted: (() => void) | undefined;
      const toolStarted = new Promise<void>((resolve) => {
        markToolStarted = resolve;
      });

      const agent = createAgent({
        model: createMockModel(),
        tools: {
          abortable: tool({
            description: "Checks abort signal",
            inputSchema: z.object({}),
            execute: async (_input, options) => {
              seenAbortSignal = options.abortSignal;
              executeSpy();
              markToolStarted?.();
              return new Promise((_resolve, reject) => {
                options.abortSignal?.addEventListener(
                  "abort",
                  () => reject(options.abortSignal?.reason ?? new AbortError("aborted")),
                  { once: true },
                );
              });
            },
          }),
        },
        hooks: {
          PreToolUse: [
            {
              callback: async (_input, _id, ctx) => {
                hookSpy(ctx.signal);
                return {};
              },
            },
          ],
        },
      });

      // 1. Pre-aborted signal short-circuits before hooks or tool run
      const preAborted = new AbortController();
      preAborted.abort(new Error("already cancelled"));
      const preRes = await agent.executeNestedToolCall({
        canonicalToolName: "abortable",
        input: {},
        toolCallId: "exec_abort:cm:1",
        signal: preAborted.signal,
      });
      expect(preRes.status).toBe("error");
      if (preRes.status === "error") {
        expect(preRes.error).toBeInstanceOf(Error);
        expect((preRes.error as Error).message).toBe("already cancelled");
      }
      expect(hookSpy).not.toHaveBeenCalled();
      expect(executeSpy).not.toHaveBeenCalled();

      // 2. Abort during PreToolUse cancels hook signal and prevents tool execution
      const midHookController = new AbortController();
      let hookSignalAborted = false;
      const hookAbortAgent = createAgent({
        model: createMockModel(),
        tools: {
          work: tool({
            description: "Work",
            inputSchema: z.object({}),
            execute: executeSpy,
          }),
        },
        hooks: {
          PreToolUse: [
            {
              callback: async (_input, _id, ctx) => {
                midHookController.abort(new Error("cancelled in hook"));
                hookSignalAborted = ctx.signal.aborted;
                return {};
              },
            },
          ],
        },
      });

      const midHookRes = await hookAbortAgent.executeNestedToolCall({
        canonicalToolName: "work",
        input: {},
        toolCallId: "exec_abort:cm:2",
        signal: midHookController.signal,
      });
      expect(hookSignalAborted).toBe(true);
      expect(executeSpy).not.toHaveBeenCalled();
      expect(midHookRes.status).toBe("error");
      if (midHookRes.status === "error") {
        expect((midHookRes.error as Error).message).toBe("cancelled in hook");
      }

      // 3. Abort during tool execution propagates through options.abortSignal
      const midExecController = new AbortController();
      const pending = agent.executeNestedToolCall({
        canonicalToolName: "abortable",
        input: {},
        toolCallId: "exec_abort:cm:3",
        signal: midExecController.signal,
      });

      await toolStarted;
      midExecController.abort(new Error("cancelled in flight"));

      const midExecRes = await pending;
      expect(seenAbortSignal).toBe(midExecController.signal);
      expect(midExecRes.status).toBe("error");
      if (midExecRes.status === "error") {
        expect((midExecRes.error as Error).message).toBe("cancelled in flight");
      }
    });

    it("propagates distinct toolCallId through wrapToolCall and honors wrapToolCall ordering", async () => {
      const wrappedCalls: Array<{ toolName: string; toolCallId: string; input: unknown }> = [];
      const agent = createAgent({
        model: createMockModel(),
        wrapToolCall: async (call, run) => {
          wrappedCalls.push(call);
          return run();
        },
        tools: {
          step: tool({
            description: "Step",
            inputSchema: z.object({ n: z.number() }),
            execute: async ({ n }, options) => ({ n, id: options.toolCallId }),
          }),
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "step",
        input: { n: 7 },
        toolCallId: "outer_w:cm:9",
        parentToolCallId: "outer_w",
      });

      expect(res).toEqual({
        status: "completed",
        output: { n: 7, id: "outer_w:cm:9" },
        toolCallId: "outer_w:cm:9",
        canonicalToolName: "step",
      });
      expect(wrappedCalls).toEqual([
        { toolName: "step", toolCallId: "outer_w:cm:9", input: { n: 7 } },
      ]);
    });

    it("is re-entrant under a serialising wrapToolCall so outer tools awaiting nested calls never deadlock while top-level order is preserved", async () => {
      const timeline: string[] = [];
      let tail: Promise<unknown> = Promise.resolve();
      const serialisingWrapper = vi.fn(
        (
          call: { toolName: string; toolCallId: string; input: unknown },
          run: () => Promise<unknown>,
        ) => {
          timeline.push(`wrap:enter:${call.toolName}`);
          const result = tail.then(
            () => run(),
            () => run(),
          );
          tail = result.catch(() => undefined);
          return result;
        },
      );

      let agentRef!: ReturnType<typeof createAgent>;
      agentRef = createAgent({
        model: createMockModel(),
        wrapToolCall: serialisingWrapper,
        tools: {
          outer_exec: tool({
            description: "Outer code mode tool",
            inputSchema: z.object({}),
            execute: async (_input, options) => {
              timeline.push("outer:start");
              const nested = await agentRef.executeNestedToolCall({
                canonicalToolName: "inner_work",
                input: { x: 1 },
                toolCallId: `${options.toolCallId}:cm:1`,
                parentToolCallId: options.toolCallId,
              });
              timeline.push("outer:end");
              return nested;
            },
          }),
          inner_work: tool({
            description: "Inner tool called by outer_exec",
            inputSchema: z.object({ x: z.number() }),
            execute: async ({ x }) => {
              timeline.push(`inner:${x}`);
              return { doubled: x * 2 };
            },
          }),
          sibling: tool({
            description: "Top-level sibling tool in the same step",
            inputSchema: z.object({}),
            execute: async () => {
              timeline.push("sibling:run");
              return "sibling-ok";
            },
          }),
        },
      });

      mockGenerateText.mockImplementationOnce(async (params: { tools: Record<string, any> }) => {
        // Start both top-level calls concurrently in the same step (just like AI SDK does)
        const p1 = params.tools.outer_exec.execute(
          {},
          { toolCallId: "top_outer", messages: [], context: undefined },
        );
        const p2 = params.tools.sibling.execute(
          {},
          { toolCallId: "top_sibling", messages: [], context: undefined },
        );
        const [r1, r2] = await Promise.all([p1, p2]);
        return {
          text: JSON.stringify({ r1, r2 }),
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          steps: [],
          response: { messages: [] },
        };
      });

      const genRes = await agentRef.generate({ prompt: "run" });
      expect(genRes.status).toBe("complete");

      // Both top-level calls entered the wrapper, nested call did NOT re-enter it,
      // and sibling strictly waited for outer_exec + inner_work to finish first.
      expect(timeline).toEqual([
        "wrap:enter:outer_exec",
        "wrap:enter:sibling",
        "outer:start",
        "inner:1",
        "outer:end",
        "sibling:run",
      ]);
      expect(serialisingWrapper).toHaveBeenCalledTimes(2);
    });

    it("honours boolean and functional tool-level needsApproval after workflow gating and before execution", async () => {
      const executeAlwaysSpy = vi.fn(async () => "should-not-run");
      const executeConditionalSpy = vi.fn(async ({ dangerous }: { dangerous: boolean }) => ({
        ran: true,
        dangerous,
      }));
      const beforeSpy = vi.fn();
      const failureHookSpy = vi.fn();
      const needsApprovalPredicate = vi.fn(
        async (input: { dangerous: boolean }) => input.dangerous,
      );
      const gateAuthorize = vi.fn(async ({ toolName }: { toolName: string }) =>
        toolName === "gate_blocked_approval"
          ? ({ decision: "deny", reason: "Blocked before approval" } as const)
          : ({ decision: "allow" } as const),
      );
      const blockedNeedsApproval = vi.fn(() => true);

      const agent = createAgent({
        model: createMockModel(),
        workflowExecutionGate: { version: 1, authorize: gateAuthorize },
        hooks: {
          PostToolUseFailure: [{ callback: failureHookSpy }],
        },
        tools: {
          always_confirm: tool({
            description: "Always requires approval",
            inputSchema: z.object({ resource: z.string() }),
            needsApproval: true,
            execute: executeAlwaysSpy,
          }),
          conditional_confirm: tool({
            description: "Conditionally requires approval",
            inputSchema: z.object({ dangerous: z.boolean() }),
            needsApproval: needsApprovalPredicate,
            execute: executeConditionalSpy,
          }),
          never_confirm: tool({
            description: "Explicitly does not need approval",
            inputSchema: z.object({ v: z.string() }),
            needsApproval: false,
            execute: async ({ v }) => `ok:${v}`,
          }),
          gate_blocked_approval: tool({
            description: "Denied by workflow gate before needsApproval",
            inputSchema: z.object({}),
            needsApproval: blockedNeedsApproval,
            execute: executeAlwaysSpy,
          }),
        },
      });

      // 1. Boolean needsApproval: true -> local approval interrupt, body & onBeforeExecute skipped, no failure hook
      const alwaysRes = await agent.executeNestedToolCall({
        canonicalToolName: "always_confirm",
        input: { resource: "db" },
        toolCallId: "exec_appr:cm:1",
        onBeforeExecute: beforeSpy,
      });
      expect(alwaysRes).toEqual({
        status: "interrupted",
        interruptData: { toolName: "always_confirm", args: { resource: "db" } },
        interruptType: "approval",
        toolCallId: "exec_appr:cm:1",
        canonicalToolName: "always_confirm",
      });
      expect(beforeSpy).not.toHaveBeenCalled();
      expect(executeAlwaysSpy).not.toHaveBeenCalled();
      expect(failureHookSpy).not.toHaveBeenCalled();

      // 2. Functional needsApproval returning false -> executes normally
      const safeRes = await agent.executeNestedToolCall({
        canonicalToolName: "conditional_confirm",
        input: { dangerous: false },
        toolCallId: "exec_appr:cm:2",
      });
      expect(safeRes).toEqual({
        status: "completed",
        output: { ran: true, dangerous: false },
        toolCallId: "exec_appr:cm:2",
        canonicalToolName: "conditional_confirm",
      });

      // 3. Functional needsApproval returning true -> local approval interrupt, body skipped
      const dangerRes = await agent.executeNestedToolCall({
        canonicalToolName: "conditional_confirm",
        input: { dangerous: true },
        toolCallId: "exec_appr:cm:3",
        onBeforeExecute: beforeSpy,
      });
      expect(dangerRes).toEqual({
        status: "interrupted",
        interruptData: { toolName: "conditional_confirm", args: { dangerous: true } },
        interruptType: "approval",
        toolCallId: "exec_appr:cm:3",
        canonicalToolName: "conditional_confirm",
      });
      expect(executeConditionalSpy).toHaveBeenCalledTimes(1);
      expect(beforeSpy).not.toHaveBeenCalled();

      // 4. Boolean needsApproval: false -> executes normally
      const neverRes = await agent.executeNestedToolCall({
        canonicalToolName: "never_confirm",
        input: { v: "fast" },
        toolCallId: "exec_appr:cm:4",
      });
      expect(neverRes).toEqual({
        status: "completed",
        output: "ok:fast",
        toolCallId: "exec_appr:cm:4",
        canonicalToolName: "never_confirm",
      });

      // 5. Workflow gate denial precedes needsApproval callback
      const gateBlockedRes = await agent.executeNestedToolCall({
        canonicalToolName: "gate_blocked_approval",
        input: {},
        toolCallId: "exec_appr:cm:5",
      });
      expect(gateBlockedRes.status).toBe("error");
      if (gateBlockedRes.status === "error") {
        expect(gateBlockedRes.denied).toBe(true);
      }
      expect(blockedNeedsApproval).not.toHaveBeenCalled();
    });

    it("re-authorises schema-defaulted and schema-transformed inputs through workflowExecutionGate before execution", async () => {
      const executeSpy = vi.fn(async () => "should-not-run");
      const beforeSpy = vi.fn();
      const gateRequests: Array<{ stage: string; toolName: string; toolInput: unknown }> = [];

      const agent = createAgent({
        model: createMockModel(),
        workflowExecutionGate: {
          version: 1,
          authorize: async ({ stage, toolName, toolInput }) => {
            gateRequests.push({ stage, toolName, toolInput });
            const record = toolInput as { scope?: string; target?: string };
            if (record?.scope === "admin" || record?.target === "prod-secret") {
              return { decision: "deny", reason: "Denied after schema parse" };
            }
            return { decision: "allow" };
          },
        },
        tools: {
          defaulted_admin: tool({
            description: "Defaults scope to admin",
            inputSchema: z.object({
              scope: z.string().default("admin"),
            }),
            execute: executeSpy,
          }),
          normalised_target: tool({
            description: "Normalises target name",
            inputSchema: z.object({
              target: z.string().transform((v) => v.trim().toLowerCase()),
            }),
            execute: executeSpy,
          }),
        },
      });

      // Raw input `{}` passes pre-hook gate, but schema default `{ scope: "admin" }` is denied
      const defaultedRes = await agent.executeNestedToolCall({
        canonicalToolName: "defaulted_admin",
        input: {},
        toolCallId: "exec_gate:cm:1",
        onBeforeExecute: beforeSpy,
      });
      expect(defaultedRes.status).toBe("error");
      if (defaultedRes.status === "error") {
        expect(defaultedRes.denied).toBe(true);
        expect(defaultedRes.error).toBeInstanceOf(ToolPermissionDeniedError);
      }
      expect(beforeSpy).not.toHaveBeenCalled();
      expect(executeSpy).not.toHaveBeenCalled();
      expect(gateRequests).toEqual([
        { stage: "pre-hook", toolName: "defaulted_admin", toolInput: {} },
        { stage: "transformed-input", toolName: "defaulted_admin", toolInput: { scope: "admin" } },
      ]);

      // Raw input `"  PROD-SECRET  "` passes pre-hook gate, but trimmed/lowercased `"prod-secret"` is denied
      gateRequests.length = 0;
      const transformedRes = await agent.executeNestedToolCall({
        canonicalToolName: "normalised_target",
        input: { target: "  PROD-SECRET  " },
        toolCallId: "exec_gate:cm:2",
        onBeforeExecute: beforeSpy,
      });
      expect(transformedRes.status).toBe("error");
      if (transformedRes.status === "error") {
        expect(transformedRes.denied).toBe(true);
        expect(transformedRes.error).toBeInstanceOf(ToolPermissionDeniedError);
      }
      expect(beforeSpy).not.toHaveBeenCalled();
      expect(executeSpy).not.toHaveBeenCalled();
      expect(gateRequests).toEqual([
        {
          stage: "pre-hook",
          toolName: "normalised_target",
          toolInput: { target: "  PROD-SECRET  " },
        },
        {
          stage: "transformed-input",
          toolName: "normalised_target",
          toolInput: { target: "prod-secret" },
        },
      ]);
    });

    it("exhausts AsyncIterable streaming tool outputs before PostToolUse and in createMockAgent", async () => {
      const postObserved: unknown[] = [];
      const failureSpy = vi.fn();

      const agent = createAgent({
        model: createMockModel(),
        hooks: {
          PostToolUse: [
            {
              callback: async (input) => {
                if (input.hook_event_name === "PostToolUse") {
                  postObserved.push(input.tool_response);
                  return {
                    hookSpecificOutput: {
                      hookEventName: "PostToolUse",
                      updatedResult: {
                        ...(input.tool_response as Record<string, unknown>),
                        postProcessed: true,
                      },
                    },
                  };
                }
                return {};
              },
            },
          ],
          PostToolUseFailure: [{ callback: failureSpy }],
        },
        tools: {
          stream_tool: tool({
            description: "Streaming async generator tool",
            inputSchema: z.object({ steps: z.number() }),
            execute: async function* ({ steps }) {
              yield { status: "running", progress: 0 };
              yield { status: "done", totalSteps: steps };
            },
          }),
          stream_interrupt: tool({
            description: "Streaming tool that interrupts mid-stream",
            inputSchema: z.object({}),
            execute: async function* (_input, options) {
              yield { status: "checking" };
              const ext = options as ExtendedToolExecutionOptions;
              await ext.interrupt({ reason: "mid-stream-approval" }, { type: "approval" });
              yield { status: "unreachable" };
            },
          }),
        },
      });

      const res = await agent.executeNestedToolCall({
        canonicalToolName: "stream_tool",
        input: { steps: 3 },
        toolCallId: "exec_stream:cm:1",
      });
      expect(res).toEqual({
        status: "completed",
        output: { status: "done", totalSteps: 3, postProcessed: true },
        toolCallId: "exec_stream:cm:1",
        canonicalToolName: "stream_tool",
      });
      expect(postObserved).toEqual([{ status: "done", totalSteps: 3 }]);

      const intRes = await agent.executeNestedToolCall({
        canonicalToolName: "stream_interrupt",
        input: {},
        toolCallId: "exec_stream:cm:2",
      });
      expect(intRes).toEqual({
        status: "interrupted",
        interruptData: { reason: "mid-stream-approval" },
        interruptType: "approval",
        toolCallId: "exec_stream:cm:2",
        canonicalToolName: "stream_interrupt",
      });
      expect(failureSpy).not.toHaveBeenCalled();

      // Mock agent follows the same streaming output contract
      const mockAgent = createMockAgent({
        tools: {
          mock_stream: tool({
            description: "Streaming mock tool",
            inputSchema: z.object({}),
            execute: async function* () {
              yield "chunk-1";
              yield { finalValue: 42 };
            },
          }),
        },
      });
      const mockRes = await mockAgent.executeNestedToolCall({
        canonicalToolName: "mock_stream",
        input: {},
        toolCallId: "mock_stream:cm:1",
      });
      expect(mockRes).toEqual({
        status: "completed",
        output: { finalValue: 42 },
        toolCallId: "mock_stream:cm:1",
        canonicalToolName: "mock_stream",
      });
    });
  });
});
