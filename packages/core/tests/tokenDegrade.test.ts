import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AssembledMessage, RetentionSink } from "../src/context/assemble.js";
import { runFourLayerDegradation, type DegradeInput } from "../src/context/degrade.js";
import { overflowDir } from "../src/context/offload.js";
import {
  estimateJsonTokens,
  estimateRequestTokens,
  estimateTextTokens,
  messageTokenCost,
  resolveTokenLimits,
} from "../src/context/tokenBudget.js";
import { toolsFingerprint } from "../src/context/auditContext.js";
import type { ToolDefinition } from "../src/tools/types.js";
import type { Message, ToolCall } from "../src/types.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function raw(
  id: string,
  role: Message["role"],
  content: string,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    session_id: "s",
    turn_id: "t",
    role,
    content,
    created_at: "2026-11-30T00:00:00.000Z",
    ...extra,
  };
}

function call(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function toPrepared(rawMessages: Message[]): AssembledMessage[] {
  return [
    { role: "system", content: "SYSTEM" },
    ...rawMessages.map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.name ? { name: message.name } : {}),
      ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
      ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
    })),
  ];
}

async function inputFor(
  rawMessages: Message[],
  tools: ToolDefinition[] = [],
  model: DegradeInput["model"] = { contextWindowTokens: 4_096 },
): Promise<DegradeInput> {
  const ws = await mkdtemp(join(tmpdir(), "token-degrade-"));
  dirs.push(ws);
  const messages = toPrepared(rawMessages);
  const toolsWire = toolsFingerprint(tools).tools;
  const last = rawMessages[rawMessages.length - 1]!;
  const resolution = resolveTokenLimits({
    model,
    fixed: {
      systemTokens: estimateTextTokens("SYSTEM"),
      toolSchemaTokens: estimateJsonTokens(JSON.stringify(toolsWire)),
      mediaTokenEstimate: 0,
      currentMessageTokens: messageTokenCost(last),
    },
    mode: "normal",
  });
  if (!resolution.ok) throw new Error(resolution.message);
  return {
    sessionId: "sess",
    turnId: "turn",
    requestId: "req",
    workspacePath: ws,
    rawMessages,
    prepared: {
      messages,
      sentImages: messages.map(() => []),
      media: { images: 0, videos: 0 },
    },
    tools,
    toolsWire,
    model,
    limits: resolution.limits,
    calibrationFactor: 1,
  };
}


const BIG_HISTORY_MODEL = { contextWindowTokens: 128_000, maxOutputTokens: 8_000 };

/** Build history whose request estimate is about `ratio` of inputTokenLimit for BIG_HISTORY_MODEL. */
function bigHistoryAt(ratio: number): Message[] {
  const current = raw("u_now", "user", "now");
  const resolved = resolveTokenLimits({
    model: BIG_HISTORY_MODEL,
    fixed: {
      systemTokens: estimateTextTokens("SYSTEM"),
      toolSchemaTokens: 0,
      mediaTokenEstimate: 0,
      currentMessageTokens: messageTokenCost(current),
    },
    mode: "normal",
  });
  if (!resolved.ok) throw new Error(resolved.message);
  const target = Math.floor(resolved.limits.inputTokenLimit * ratio);
  const chunk = "x".repeat(2_000);
  const history: Message[] = [];
  const estimateOf = (): number =>
    estimateRequestTokens({
      messages: toPrepared([...history, current]),
      toolsWire: [],
      media: { images: 0, videos: 0 },
      calibrationFactor: 1,
    }).requestTokenEstimate;
  let i = 0;
  while (estimateOf() < target) {
    i += 1;
    history.push(raw(`u${i}`, "user", chunk));
    history.push(raw(`a${i}`, "assistant", chunk));
  }
  return [...history, current];
}

function toolDef(
  name: string,
  description = "d",
  parameters: Record<string, unknown> = { type: "object", properties: {} },
): ToolDefinition {
  return { name, description, parameters };
}

describe("four-layer degradation", () => {
  it("sends normally below the offload trigger", async () => {
    const input = await inputFor([raw("u1", "user", "hello")]);
    const result = await runFourLayerDegradation(input);
    expect(result.kind).toBe("send");
    if (result.kind !== "send") return;
    expect(result.level).toBe("normal");
    expect(result.messages).toHaveLength(2);
  });

  it("offloads older history first and keeps recent rows", async () => {
    const messages: Message[] = [raw("u0", "user", "first task")];
    for (let i = 0; i < 20; i++) {
      messages.push(raw(`u${i + 1}`, "user", `question ${i} ${"x".repeat(3_000)}`));
      messages.push(raw(`a${i + 1}`, "assistant", `answer ${i} ${"y".repeat(3_000)}`));
    }
    messages.push(raw("u_recent", "user", "recent one"));
    messages.push(raw("a_recent", "assistant", "recent two"));
    messages.push(raw("u_now", "user", "now"));

    const input = await inputFor(messages);
    const result = await runFourLayerDegradation(input);
    expect(result.kind).toBe("send");
    if (result.kind !== "send") return;
    expect(result.level).toBe("offload");
    expect(result.messages.length).toBeLessThan(10);
    expect(result.messages.some((m) => m.content === "first task")).toBe(true);
    expect(result.messages.some((m) => m.content === "now")).toBe(true);
    const manifest = await readFile(
      join(overflowDir(input.workspacePath, "sess", "turn", "req"), "manifest.md"),
      "utf8",
    );
    expect(manifest).toContain("transcript.txt");
    expect(
      await readFile(
        join(overflowDir(input.workspacePath, "sess", "turn", "req"), "transcript.txt"),
        "utf8",
      ),
    ).toContain("question 0");
  });

  it("summarizes the latest batch when offload cannot bring the request down", async () => {
    const calls = [1, 2, 3, 4].map((n) => call(`c${n}`, "read", { path: `f${n}.ts` }));
    const messages: Message[] = [
      raw("u1", "user", "go"),
      raw("a1", "assistant", "", { tool_calls: calls }),
      ...calls.map((c, i) =>
        raw(`t${i + 1}`, "tool", `BODY ${i} ${"z".repeat(4_000)}`, {
          name: "read",
          tool_call_id: c.id,
          tool_call_arguments: c.function.arguments,
        }),
      ),
    ];
    const result = await runFourLayerDegradation(await inputFor(messages));
    expect(result.kind).toBe("send");
    if (result.kind !== "send") return;
    expect(result.level).toBe("content");
    const results = result.messages.filter((m) => m.role === "tool");
    expect(results.length).toBeGreaterThan(0);
    expect(results.some((m) => String(m.content).includes("强制摘要"))).toBe(true);
    // Only as many results as needed are summarized; the rest stay readable.
    expect(results.some((m) => String(m.content).length <= 700)).toBe(true);
  });

  it("drops MCP tools for the minimal request and points at the manifest", async () => {
    const huge = "H".repeat(40_000);
    const tools = [
      toolDef("read"),
      toolDef("mcp__huge", huge, { type: "object", description: huge }),
    ];
    const calls = [1, 2, 3, 4].map((n) => call(`c${n}`, "read", { path: `f${n}.ts` }));
    const messages: Message[] = [
      raw("u1", "user", "go"),
      raw("a1", "assistant", "", { tool_calls: calls }),
      ...calls.map((c, i) =>
        raw(`t${i + 1}`, "tool", `BODY ${i} ${"z".repeat(4_000)}`, {
          name: "read",
          tool_call_id: c.id,
          tool_call_arguments: c.function.arguments,
        }),
      ),
    ];
    const input = await inputFor(messages, tools);
    const result = await runFourLayerDegradation(input);
    expect(result.kind).toBe("send");
    if (result.kind !== "send") return;
    expect(result.level).toBe("minimal");
    expect(result.tools.map((tool) => tool.name)).toEqual(["read"]);
    expect(String(result.messages[0]?.content)).toContain("minimal mode");
    expect(String(result.messages[1]?.content)).toContain("manifest.md");
    const manifest = await readFile(
      join(overflowDir(input.workspacePath, "sess", "turn", "req"), "manifest.md"),
      "utf8",
    );
    expect(manifest).toContain("Minimal request overflow");
  });

  it("drops all tools for the no-tools request", async () => {
    const huge = "H".repeat(40_000);
    const tools = [toolDef("read", huge, { type: "object", description: huge })];
    const calls = [1, 2, 3, 4].map((n) => call(`c${n}`, "read", { path: `f${n}.ts` }));
    const messages: Message[] = [
      raw("u1", "user", "go"),
      raw("a1", "assistant", "", { tool_calls: calls }),
      ...calls.map((c, i) =>
        raw(`t${i + 1}`, "tool", `BODY ${i} ${"z".repeat(4_000)}`, {
          name: "read",
          tool_call_id: c.id,
          tool_call_arguments: c.function.arguments,
        }),
      ),
    ];
    const result = await runFourLayerDegradation(await inputFor(messages, tools));
    expect(result.kind).toBe("send");
    if (result.kind !== "send") return;
    expect(result.level).toBe("no-tools");
    expect(result.tools).toEqual([]);
    expect(String(result.messages[0]?.content)).toContain("No tools are available");
  });

  it("reports forced summaries and offloads to the retention sink", async () => {
    const events: string[] = [];
    const sink: RetentionSink = {
      onElided: () => events.push("elided"),
      onDropped: () => events.push("dropped"),
      onForcedSummary: (_tool, target, _callId, _turnId, level) =>
        events.push(`forced:${target?.path}:${level}`),
      onOffloaded: (_tool, target) => events.push(`offloaded:${target?.path}`),
    };
    const old = call("c_old", "read", { path: "old.ts" });
    const batch = [1, 2, 3, 4].map((n) => call(`c${n}`, "read", { path: `f${n}.ts` }));
    const messages: Message[] = [
      raw("u1", "user", "task"),
      raw("a_old", "assistant", "", { tool_calls: [old] }),
      raw("t_old", "tool", "OLD ".repeat(1_000), {
        name: "read",
        tool_call_id: old.id,
        tool_call_arguments: old.function.arguments,
      }),
      raw("a_batch", "assistant", "", { tool_calls: batch }),
      ...batch.map((c, i) =>
        raw(`t${i + 1}`, "tool", `BODY ${i} ${"z".repeat(4_000)}`, {
          name: "read",
          tool_call_id: c.id,
          tool_call_arguments: c.function.arguments,
        }),
      ),
    ];
    const input = await inputFor(messages);
    input.retention = sink;
    const result = await runFourLayerDegradation(input);
    expect(result.kind).toBe("send");
    expect(events).toContain("offloaded:old.ts");
    expect(events.some((event) => event.startsWith("forced:f"))).toBe(true);
  });

  it("70-90% 不触发 offload，只返回 normal", async () => {
    const input = await inputFor(bigHistoryAt(0.8), [], { contextWindowTokens: 128_000, maxOutputTokens: 8_000 });
    const out = await runFourLayerDegradation(input);
    expect(out.kind).toBe("send");
    if (out.kind === "send") expect(out.level).toBe("normal");
  });

  it("超过压缩线才进入 offload", async () => {
    const input = await inputFor(bigHistoryAt(0.95), [], { contextWindowTokens: 128_000, maxOutputTokens: 8_000 });
    const out = await runFourLayerDegradation(input);
    expect(out.kind).toBe("send");
    if (out.kind === "send") expect(["offload", "content", "minimal", "no-tools"]).toContain(out.level);
  });
});
