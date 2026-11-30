import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TaskStore } from "../src/store/taskStore.js";
import { MAIN_TASK_OWNER } from "../src/tools/taskTools.js";
import { SHELL_TOOL_NAME } from "../src/tools/bash.js";
import {
  isMainWorkTool,
  maybeClaimMainWork,
  pickMainWorkClaim,
} from "../src/runtime/mainTaskClaim.js";
import { rmWorkspace } from "./rmWorkspace.js";

describe("main task auto-claim", () => {
  let workspace: string;
  const sessionId = "sess_auto_claim";
  let store: TaskStore;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-auto-claim-"));
    store = TaskStore.forSession(workspace, sessionId);
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("treats shell, writes, skill scripts, and MCP calls as parent work", () => {
    expect(isMainWorkTool(SHELL_TOOL_NAME)).toBe(true);
    expect(isMainWorkTool("bash")).toBe(true);
    expect(isMainWorkTool("powershell")).toBe(true);
    expect(isMainWorkTool("write_file")).toBe(true);
    expect(isMainWorkTool("str_replace")).toBe(true);
    expect(isMainWorkTool("delete_file")).toBe(true);
    expect(isMainWorkTool("run_skill_script")).toBe(true);
    expect(isMainWorkTool("mcp__amap__ping")).toBe(true);
    expect(isMainWorkTool("read_file")).toBe(false);
    expect(isMainWorkTool("list_dir")).toBe(false);
    expect(isMainWorkTool("keyword_search")).toBe(false);
    expect(isMainWorkTool("web_search")).toBe(false);
    expect(isMainWorkTool("claim_task")).toBe(false);
    expect(isMainWorkTool("task_list")).toBe(false);
    expect(isMainWorkTool("subagent")).toBe(false);
    expect(isMainWorkTool("ask_user")).toBe(false);
    expect(isMainWorkTool("memory_read")).toBe(false);
    expect(isMainWorkTool("read_skill")).toBe(false);
  });

  it("picks the only unblocked pending task", async () => {
    await store.create({ subject: "Research", description: "Look around." });
    await store.create({
      subject: "Deploy",
      description: "Run the install.",
      blockedBy: ["1"],
    });
    await store.claim("1", MAIN_TASK_OWNER);
    await store.complete("1", MAIN_TASK_OWNER);
    const snapshot = await store.list();
    expect(pickMainWorkClaim(snapshot.tasks)).toBe("2");
  });

  it("does not guess when several tasks are claimable, or when main already holds one", async () => {
    await store.create({ subject: "One", description: "First." });
    await store.create({ subject: "Two", description: "Second." });
    expect(pickMainWorkClaim((await store.list()).tasks)).toBeNull();

    const single = TaskStore.forSession(workspace, "sess_one");
    await single.create({ subject: "Only", description: "One step." });
    await single.claim("1", MAIN_TASK_OWNER);
    await single.create({ subject: "Next", description: "Later.", blockedBy: ["1"] });
    expect(pickMainWorkClaim((await single.list()).tasks)).toBeNull();
  });

  it("claims as main when the parent starts a work tool", async () => {
    await store.create({ subject: "Research", description: "Look around." });
    await store.create({
      subject: "Deploy",
      description: "Run the install.",
      blockedBy: ["1"],
    });
    await store.claim("1", MAIN_TASK_OWNER);
    await store.complete("1", MAIN_TASK_OWNER);

    expect(await maybeClaimMainWork(store, "read_file")).toBeNull();
    expect((await store.get("2")).value).toMatchObject({ status: "pending" });
    expect((await store.get("2")).value?.owner).toBeUndefined();

    const claimed = await maybeClaimMainWork(store, "write_file");
    expect(claimed).toMatchObject({ id: "2", status: "in_progress", owner: MAIN_TASK_OWNER });
    expect((await store.get("2")).value).toMatchObject({
      status: "in_progress",
      owner: MAIN_TASK_OWNER,
    });

    expect(await maybeClaimMainWork(store, SHELL_TOOL_NAME)).toBeNull();
  });
});
