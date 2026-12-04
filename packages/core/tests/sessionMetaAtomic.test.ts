import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    // Simulate truncate-then-write on meta.json only. Atomic replace writes a
    // sibling temp file first, so that path should not go through this delay.
    writeFile: async (path: Parameters<typeof actual.writeFile>[0], data: Parameters<typeof actual.writeFile>[1], options?: Parameters<typeof actual.writeFile>[2]) => {
      const target = String(path).replace(/\\/g, "/");
      if (target.endsWith("/meta.json")) {
        await actual.writeFile(path, "", "utf8");
        await new Promise((resolve) => setTimeout(resolve, 40));
        return actual.writeFile(path, data, options);
      }
      return actual.writeFile(path, data, options);
    },
  };
});

const { SessionStore } = await import("../src/store/sessionStore.js");

describe("SessionStore meta.json atomic write", () => {
  let workspace: string;
  let store: InstanceType<typeof SessionStore>;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-ws-meta-"));
    store = new SessionStore(workspace);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it("getMeta never sees an empty or half-written meta.json while updateMeta runs", async () => {
    const created = await store.createSession("start");
    const errors: string[] = [];

    const writing = (async () => {
      const cur = await store.getMeta(created.session_id);
      cur.title = "updated-title";
      await store.updateMeta(cur);
    })();

    const reading = (async () => {
      const deadline = Date.now() + 200;
      while (Date.now() < deadline) {
        try {
          const meta = await store.getMeta(created.session_id);
          expect(meta.session_id).toBe(created.session_id);
          expect(typeof meta.title).toBe("string");
        } catch (err) {
          errors.push(String(err));
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })();

    await Promise.all([writing, reading]);
    expect(errors).toEqual([]);
    const raw = await readFile(
      join(workspace, ".agent", "sessions", created.session_id, "meta.json"),
      "utf8",
    );
    expect(JSON.parse(raw).title).toBe("updated-title");
  });
});
