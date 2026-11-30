import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime, buildDefaultSystemPrompt } from "../src/runtime/agentRuntime.js";
import { assembleContext, elideStaleToolResults } from "../src/context/assemble.js";
import { estimateTextTokens, resolveTokenLimits } from "../src/context/tokenBudget.js";
import { classifyToolCall } from "../src/tools/policy.js";
import { MemoryStore } from "../src/memory/store.js";
import { AUTO_MEMORY_OFF_LINE } from "../src/memory/prompt.js";
import type { RuntimeMemory } from "../src/memory/turn.js";
import type { LlmChatRequest, LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import { DEFAULT_AGENT_CONFIG, type AgentConfig, type Message } from "../src/types.js";
import { rmWorkspace } from "./rmWorkspace.js";

function config(): AgentConfig {
  return { baseUrl: "http://127.0.0.1:9", model: "test-model", apiKey: "test-key", ...DEFAULT_AGENT_CONFIG, contextWindowTokens: 128_000 };
}

function text(value: string): LlmStreamChunk {
  return { type: "text", text: value };
}

function call(id: string, name: string, args: Record<string, unknown>): LlmStreamChunk {
  return { type: "tool_call_delta", tool_call: { id, type: "function", function: { name, arguments: JSON.stringify(args) } } };
}

function systemText(req: LlmChatRequest): string {
  const content = req.messages[0]?.content;
  return typeof content === "string" ? content : "";
}

describe("memory in the runtime", () => {
  let base: string;
  let workspace: string;
  let home: string;
  let skillsRoot: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "agent-memrt-"));
    workspace = join(base, "ws");
    home = join(base, "home");
    skillsRoot = join(base, "skills");
    await mkdir(join(workspace, ".git"), { recursive: true });
    await mkdir(skillsRoot, { recursive: true });
  });

  afterEach(async () => {
    await rmWorkspace(base);
  });

  function memory(autoMemory = true): RuntimeMemory {
    return { store: new MemoryStore({ workspacePath: workspace, home }), autoMemory: async () => autoMemory };
  }

  it("reads memory once per turn and answers memory_read from the files", async () => {
    const mem = memory();
    await writeFile(join(workspace, "AGENTS.md"), "Project rule: two spaces.", "utf8");
    const systems: string[] = [];
    const toolLists: string[][] = [];
    let calls = 0;
    const provider: LlmProvider = {
      async *chatStream(req) {
        calls += 1;
        systems.push(systemText(req));
        toolLists.push(req.tools.map((tool) => tool.name));
        if (calls === 1) {
          await mem.store.upsert(
            { scope: "project", name: "deadline", type: "project", description: "12 月 5 日发版", body: "版本要在 2026-12-05 之前发出。" },
            { actor: "extractor", origin: "extracted", secrets: [] },
          );
          yield call("m1", "memory_read", { name: "deadline" });
          return;
        }
        yield text("ok");
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider, skillsRoot, memory: mem });
    const meta = await rt.createSession("memory");
    await rt.submit(meta.session_id, "first");
    await rt.submit(meta.session_id, "second");

    expect(calls).toBe(3);
    const rulesAt = systems[0]!.indexOf("Memory:\n- Notes in the Memory section");
    const projectAt = systems[0]!.indexOf("# Project instructions\nSource: AGENTS.md\nProject rule: two spaces.");
    expect(rulesAt).toBeGreaterThan(-1);
    expect(projectAt).toBeGreaterThan(rulesAt);
    expect(systems[1]).not.toContain("- [project] deadline");
    expect(systems[2]).toContain("- [project] deadline（本项目，今天）：12 月 5 日发版");
    expect(toolLists[0]).toContain("memory_read");
    const tool = (await rt.loadMessages(meta.session_id)).find((message) => message.role === "tool");
    expect(tool).toMatchObject({ name: "memory_read", is_error: false });
    expect(tool?.content).toContain("版本要在 2026-12-05 之前发出。");
  });

  it("says automatic memory is off even when there are no notes", async () => {
    let system = "";
    const provider: LlmProvider = {
      async *chatStream(req) {
        system = systemText(req);
        yield text("ok");
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider, skillsRoot, memory: memory(false) });
    const meta = await rt.createSession("memory");
    await rt.submit(meta.session_id, "hi");
    expect(system).toContain(`# Memory\n${AUTO_MEMORY_OFF_LINE}`);
  });

  it("answers memory_read with an error when the runtime has no memory", async () => {
    let calls = 0;
    const provider: LlmProvider = {
      async *chatStream() {
        calls += 1;
        if (calls === 1) {
          yield call("m1", "memory_read", {});
          return;
        }
        yield text("ok");
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider, skillsRoot });
    const meta = await rt.createSession("memory");
    await rt.submit(meta.session_id, "hi");
    const tool = (await rt.loadMessages(meta.session_id)).find((message) => message.role === "tool");
    expect(tool).toMatchObject({ name: "memory_read", is_error: true });
    expect(tool?.content).toContain("Memory is not available");
  });

  it("puts the rules in the default prompt and runs memory_read without asking", () => {
    const prompt = buildDefaultSystemPrompt("D:\\work\\demo");
    expect(prompt).toContain("You cannot save notes.");
    expect(prompt).toContain("call memory_read with its name");
    expect(prompt).toContain("Subagents do not see memory notes.");
    expect(classifyToolCall("memory_read", "{}").risk).toBe("read");
  });

  it("gives a worker the instruction files but not the notes, and gives explore neither", async () => {
    const mem = memory();
    await writeFile(join(workspace, "AGENTS.md"), "Project rule: two spaces.", "utf8");
    await mem.store.upsert(
      { scope: "user", name: "lang", type: "user", description: "中文", body: "回复用中文。" },
      { actor: "user", origin: "manual", secrets: [] },
    );
    const seen: Record<"parent" | "worker" | "explore", { system: string; tools: string[] } | undefined> = {
      parent: undefined,
      worker: undefined,
      explore: undefined,
    };
    let parentCalls = 0;
    const provider: LlmProvider = {
      async *chatStream(req) {
        const system = systemText(req);
        const tools = req.tools.map((tool) => tool.name);
        if (system.startsWith("You are a worker subagent")) {
          seen.worker = { system, tools };
          yield text("worker done");
          return;
        }
        if (system.startsWith("You are an explore subagent")) {
          seen.explore = { system, tools };
          yield text("explore done");
          return;
        }
        parentCalls += 1;
        seen.parent ??= { system, tools };
        if (parentCalls === 1) {
          yield call("a1", "subagent", { description: "look", subagent_type: "explore", task: "List the docs folder and report the file names." });
          yield call("a2", "subagent", { description: "write", subagent_type: "worker", task: "Write docs/out.md with one line.", output_dir: "docs" });
          return;
        }
        yield text("done");
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider, skillsRoot, memory: mem });
    const meta = await rt.createSession("memory");
    await rt.submit(meta.session_id, "go");

    expect(seen.parent?.system).toContain("回复用中文。");
    expect(seen.parent?.tools).toContain("memory_read");
    expect(seen.worker?.system).toContain("# Project instructions\nSource: AGENTS.md\nProject rule: two spaces.");
    expect(seen.worker?.system).not.toContain("回复用中文。");
    expect(seen.worker?.tools).not.toContain("memory_read");
    expect(seen.explore?.system).not.toContain("Project rule: two spaces.");
    expect(seen.explore?.tools).not.toContain("memory_read");
  });
});

describe("memory in the assembled context", () => {
  const msg = (id: string, role: Message["role"], content: string, extra: Partial<Message> = {}): Message => ({
    id,
    session_id: "s",
    turn_id: "t",
    role,
    content,
    created_at: "2026-11-17T00:00:00.000Z",
    ...extra,
  });

  it("puts memory after the system prompt and before the skill catalog", () => {
    const ctx = assembleContext({
      systemPrompt: "SYSTEM",
      memory: "MEMORY BLOCK",
      history: [],
      currentUser: msg("u1", "user", "hi"),
      budget: { historyTokenLimit: 100_000, toolResultKeepTokens: 50_000 },
      installedSkills: [{ name: "demo-skill", description: "Demo" }],
      extraSystem: "REMINDER",
    });
    const system = String(ctx.messages[0]!.content);
    const positions = ["SYSTEM", "MEMORY BLOCK", "demo-skill", "REMINDER"].map((part) => system.indexOf(part));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("takes the memory length out of the history budget", () => {
    const fixed = (memory: string) => ({
      systemTokens: estimateTextTokens(`S\n\n${memory}`),
      toolSchemaTokens: 0,
      mediaTokenEstimate: 0,
      currentMessageTokens: 0,
    });
    const model = { contextWindowTokens: 128_000 };
    const plain = resolveTokenLimits({ model, fixed: fixed(""), mode: "normal" });
    const memory = "M".repeat(8_000);
    const withMemory = resolveTokenLimits({ model, fixed: fixed(memory), mode: "normal" });
    expect(plain.ok && withMemory.ok).toBe(true);
    if (!plain.ok || !withMemory.ok) return;
    expect(plain.limits.historyTokenLimit - withMemory.limits.historyTokenLimit).toBe(
      estimateTextTokens(memory),
    );
  });

  it("shortens an old memory_read result like other bulk reads", () => {
    const toolCall = (id: string, name: string, args: string) => ({ id, type: "function" as const, function: { name, arguments: args } });
    // Empty keep set: nothing is protected, so the old read is shortened.
    const out = elideStaleToolResults([
      msg("u1", "user", "go"),
      msg("a1", "assistant", "", { tool_calls: [toolCall("c1", "memory_read", '{"name":"deadline"}')] }),
      msg("t1", "tool", "y".repeat(800), { name: "memory_read", tool_call_id: "c1", tool_call_arguments: '{"name":"deadline"}' }),
      msg("a2", "assistant", "", { tool_calls: [toolCall("c2", "list_dir", '{"path":"."}')] }),
      msg("t2", "tool", "a.txt", { name: "list_dir", tool_call_id: "c2", tool_call_arguments: '{"path":"."}' }),
    ], new Set());
    const stub = out[2]!.content;
    expect(stub).toContain("此前 memory_read 的结果已省略（deadline，800 字）");
    expect(stub).not.toContain("需要时再调用");
    expect(stub.length).toBeLessThanOrEqual(600);
  });
});
