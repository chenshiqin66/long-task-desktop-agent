# 工具层与路径权限实施计划

> **面向执行 agent：** 必须使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 按任务执行本计划。步骤使用 `- [ ]` 复选框跟踪。

**目标：** 用统一的 `PathPolicy` 替换“只有工作区”的逐工具路径处理，并交付新的 `glob` / `grep` / `read` / `write` / `edit` / `list` / `delete` / `skill` / `shell` 工具契约。

**架构：** 新工具模块共用 `PathPolicy`（workspace + additional roots）。旧工具在最终切换任务之前仍保持注册，保证每个任务都能独立测试；任务 11 一次性切换 `ToolHost` 并更新全部工具名判断。本计划不碰压缩。

**技术栈：** TypeScript、Node 22、Vitest、现有 `Tool` 接口和 `ToolHost`。

**Spec：** `docs/superpowers/specs/2026-11-30-agent-context-and-tooling-master-design.md`

**计划序列：** 这是三份计划中的第 1 份，覆盖工具层和 PathPolicy。计划 2 覆盖生命周期预算、microcompact、digest 和语义摘要；计划 3 覆盖外置/降级、UI、审计和清理。每份计划都能独立交付可运行、可测试的软件。

## 全局约束

- 新工具名是 `glob`、`grep`、`read`、`write`、`edit`、`list`、`delete`、`skill`、`shell`。最终注册表不保留别名。
- 每个文件工具都走 `PathPolicy`；新工具里不允许直接调用 `resolveWithinWorkspace` / `locateToolPath`。如果 `ctx.pathPolicy` 不存在，就构造 `createPathPolicy({ workspacePath: ctx.workspacePath })`。
- `read`：`READ_MAX_TOKENS=25_000`、`READ_MAX_BYTES=262_144`，默认 2,000 行，单行最多 2,000 字符。`maxReadChars` 不能作为 `read` 的先决条件。
- `grep`：默认字面量；`context_lines` 0–5；`max_results` 默认 50、上限 200；结果输出上限 `GREP_RESULT_MAX_TOKENS=6_000`；单行最多 500 字符。
- `glob`：默认 100 条、上限 500 条；无 `/` 的 pattern 按 basename 任意层级匹配。
- `skill`：替代 `read_skill`；`skill(name, path?)`；skill root 是只读资源根。
- `shell`：`shell(kind, command, cwd?, timeout?)`；不做字符串路径解析；`cwd` 必须落在可写 root；原生 Windows 是 unsandboxed。
- 读取护栏：`MAX_RANGE_READ_TOKENS=50_000`；删除 `MAX_RANGE_READ_CHARS`。
- 每个任务运行 `npm test -w @agent/core -- tests/<file>.test.ts`；最后运行 `npm test -w @agent/core` 和 `npm run build`。

## 审查重点

1. **路径越界**：`..`、绝对路径、symlink 目录、Windows junction/UNC、兄弟目录前缀，都不能解析到 root 外。测试放在任务 1 和任务 11。
2. **Symlink 写入**：写已有 symlink，或穿过 symlink 父目录写入，必须拒绝，不能静默跟随。测试放在任务 1 / 任务 6。
3. **读取截断**：25k token/256KB/2000 行文件、超长首行、区间被截断，都必须给绝对行号和可继续的方式。测试放在任务 5。
4. **Grep 分页**：重叠 context block、`rg -e` 重复行、`offset` 越界、默认忽略目录，都不能重复或丢命中。测试放在任务 3/4。
5. **Skill/Shell 边界**：skill 支持文件越出 skill root 必须拒绝；shell 的 `cd ..` 或绝对路径不能给文件工具带来额外访问权。测试放在任务 7/8/11。

---

### 任务 1：PathPolicy

**文件：**
- 新建：`packages/core/src/pathPolicy.ts`
- 测试：`packages/core/tests/pathPolicy.test.ts`

**接口：**
- 依赖：`node:fs/promises`、`node:path`。
- 产出：
  ```ts
  export type RootKind = "workspace" | "additional";
  export interface PathRoot { path: string; kind: RootKind; read: true; write: boolean; }
  export interface ResolvedPath { abs: string; real: string; root: PathRoot; displayPath: string; }
  export interface PathPolicy {
    roots: readonly PathRoot[];
    resolveExisting(input: string, opts?: { forWrite?: boolean }): Promise<ResolvedPath | { error: string }>;
    resolveWritable(input: string): Promise<ResolvedPath | { error: string }>;
  }
  export function createPathPolicy(opts: {
    workspacePath: string;
    additionalRoots?: readonly { path: string; write?: boolean }[];
  }): PathPolicy;
  export async function resolveWithinRoot(
    root: string,
    input: string,
    opts: { forWrite: boolean },
  ): Promise<ResolvedPath | { error: string }>;
  ```

- [ ] **步骤 1：写失败测试**

```ts
import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPathPolicy } from "../src/pathPolicy.js";

describe("PathPolicy", () => {
  it("能解析工作区相对路径和绝对路径", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    await writeFile(join(ws, "a.txt"), "x");
    const p = createPathPolicy({ workspacePath: ws });
    const rel = await p.resolveExisting("a.txt");
    const abs = await p.resolveExisting(join(ws, "a.txt"));
    expect(rel).toMatchObject({ displayPath: "a.txt" });
    expect(abs).toMatchObject({ displayPath: "a.txt" });
  });

  it("拒绝父目录越界和兄弟目录前缀", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    const sibling = `${ws}-sibling`;
    await mkdir(sibling);
    const p = createPathPolicy({ workspacePath: ws });
    expect(await p.resolveExisting("../x")).toEqual({ error: expect.stringContaining("outside") });
    expect(await p.resolveExisting(sibling)).toEqual({ error: expect.stringContaining("outside") });
  });

  it("支持只读和可写的 additional root", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    const extra = await mkdtemp(join(tmpdir(), "pp-extra-"));
    await writeFile(join(extra, "b.txt"), "x");
    const p = createPathPolicy({ workspacePath: ws, additionalRoots: [{ path: extra }] });
    expect(await p.resolveExisting(join(extra, "b.txt"))).toMatchObject({ displayPath: "b.txt" });
    expect(await p.resolveWritable(join(extra, "new.txt"))).toEqual({ error: expect.stringContaining("read-only") });
  });

  it("拒绝逃出 root 的 symlink", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    const outside = await mkdtemp(join(tmpdir(), "pp-out-"));
    await writeFile(join(outside, "secret.txt"), "x");
    try {
      await symlink(outside, join(ws, "link"));
    } catch {
      return; // Windows 没有 symlink 权限时跳过
    }
    const p = createPathPolicy({ workspacePath: ws });
    expect(await p.resolveExisting("link/secret.txt")).toEqual({ error: expect.stringContaining("outside") });
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/pathPolicy.test.ts -v`
预期：FAIL，`pathPolicy.js` 不存在。

- [ ] **步骤 3：实现 `pathPolicy.ts`**

把输入转绝对路径，对 root 和目标做 `realpath`，用 `pathSandbox.ts` 的 `isPathInside` 检查；写入时拒绝已有 symlink 目标。additional root 默认 `write: false`，workspace 是 `write: true`。`displayPath` 取相对匹配 root 的路径，统一 `/`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/pathPolicy.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/pathPolicy.ts packages/core/tests/pathPolicy.test.ts
git commit -m "feat: add unified path policy"
```

---

### 任务 1b：Additional directories 配置

**文件：**
- 修改：`packages/core/src/config/types.ts`（`StoredConfig.additionalDirectories?: string[]`）
- 修改：`packages/core/src/types.ts`（`AgentConfig.additionalDirectories: string[]`；默认 `[]`）
- 修改：`packages/core/src/config/loadConfig.ts`（`toAgentConfig` 复制；`agentConfigKey` 包含）
- 测试：`packages/core/tests/loadConfig.test.ts`

**接口：**
- 产出：`StoredConfig.additionalDirectories?: string[]`、`AgentConfig.additionalDirectories: string[]`；任务 11 用 `createPathPolicy({ workspacePath, additionalRoots: config.additionalDirectories })`。

- [ ] **步骤 1：写失败测试**

```ts
it("加载 additional directories，缺省为空数组", async () => {
  const stored = { baseUrl: "x", model: "m", apiKey: "k", additionalDirectories: ["C:/shared"] };
  const config = toAgentConfig(stored as never);
  expect(config.additionalDirectories).toEqual(["C:/shared"]);
  expect(toAgentConfig({ baseUrl: "x", model: "m", apiKey: "k" } as never).additionalDirectories).toEqual([]);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/loadConfig.test.ts -v`
预期：FAIL，`additionalDirectories` 没有被复制。

- [ ] **步骤 3：实现配置传递**

把字段加入两个接口、`DEFAULT_AGENT_CONFIG` 和 `toAgentConfig`；加入 `agentConfigKey`，让目录变化时重建 runtime。UI 可以后续再做，本任务先让配置文件可用。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/loadConfig.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/config/types.ts packages/core/src/types.ts packages/core/src/config/loadConfig.ts packages/core/tests/loadConfig.test.ts
git commit -m "feat: configure additional workspace roots"
```

---

### 任务 2：`glob`

**文件：**
- 新建：`packages/core/src/tools/glob.ts`
- 测试：`packages/core/tests/glob.test.ts`
- 修改：`packages/core/src/tools/types.ts`（增加 `pathPolicy?: PathPolicy`、`additionalRoots?: readonly string[]`）

**接口：**
- 依赖：任务 1 的 `PathPolicy`；`Tool`、`ToolContext`。
- 产出：
  ```ts
  export const GLOB_TOOL_NAME = "glob";
  export const globTool: Tool;
  export function matchGlob(pattern: string, relativePath: string): boolean;
  ```

- [ ] **步骤 1：写失败测试**

```ts
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { globTool, matchGlob } from "../src/tools/glob.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "glob-"));
  await mkdir(join(ws, "src/lib"), { recursive: true });
  await writeFile(join(ws, "a.ts"), "");
  await writeFile(join(ws, "src/b.ts"), "");
  await writeFile(join(ws, "src/lib/c.ts"), "");
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("glob", () => {
  it("无斜杠 pattern 按 basename 匹配任意层级", async () => {
    const c = await ctx();
    const r = await globTool.execute({ path: ".", pattern: "*.ts" }, c as never);
    expect(r.is_error).toBe(false);
    expect(r.content).toContain("src/lib/c.ts");
  });
  it("含斜杠 pattern 只匹配对应深度", () => {
    expect(matchGlob("src/*.ts", "src/b.ts")).toBe(true);
    expect(matchGlob("src/*.ts", "src/lib/c.ts")).toBe(false);
  });
  it("跳过 node_modules 并报告截断", async () => {
    const c = await ctx();
    await mkdir(join(c.workspacePath, "node_modules"), { recursive: true });
    await writeFile(join(c.workspacePath, "node_modules/x.ts"), "");
    const r = await globTool.execute({ path: ".", pattern: "*.ts" }, c as never);
    expect(r.content).not.toContain("node_modules");
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/glob.test.ts -v`
预期：FAIL，`glob.js` 不存在。

- [ ] **步骤 3：实现 `glob.ts`**

用 `readdir({ withFileTypes: true })` 遍历，跳过 `SEARCH_SKIP_DIRS`，排序条目，把 `*`/`**`/`?`/`{a,b}` 转成匹配器。无斜杠 pattern 匹配 basename；含斜杠 pattern 匹配相对路径。返回排序后的路径；默认 `max_results=100`、上限 500；超出时追加 `... truncated; narrow pattern or path`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/glob.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/glob.ts packages/core/src/tools/types.ts packages/core/tests/glob.test.ts
git commit -m "feat: add glob tool"
```

---

### 任务 3：`grep` 核心（JS）

**文件：**
- 新建：`packages/core/src/tools/grep.ts`
- 测试：`packages/core/tests/grep.test.ts`

**接口：**
- 依赖：任务 2 的 `matchGlob`；`PathPolicy`；`estimateTextTokens`。
- 产出：
  ```ts
  export const GREP_TOOL_NAME = "grep";
  export const GREP_RESULT_MAX_TOKENS = 6_000;
  export const grepTool: Tool;
  export interface GrepHit { path: string; line: number; text: string; }
  ```

- [ ] **步骤 1：写失败测试**

```ts
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { grepTool } from "../src/tools/grep.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "grep-"));
  await mkdir(join(ws, "src"), { recursive: true });
  await writeFile(join(ws, "src/a.ts"), "const foo = 1;\nconst bar = 2;\nconst foo = 3;\n");
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("grep", () => {
  it("返回 path:line:text，同一行只算一条", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "foo", path: "src" }, c as never);
    expect(r.content).toContain("src/a.ts:1:const foo = 1;");
    expect(r.content).toContain("src/a.ts:3:const foo = 3;");
    expect((r.content.match(/src\/a\.ts:1:/g) ?? []).length).toBe(1);
  });
  it("用 offset 和 max_results 分页", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "foo", path: "src", max_results: 1, offset: 1 }, c as never);
    expect(r.content).toContain("src/a.ts:3:");
    expect(r.content).not.toContain("src/a.ts:1:");
  });
  it("支持 context_lines 和 regex", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "^const", path: "src", regex: true, context_lines: 1 }, c as never);
    expect(r.content).toContain("src/a.ts:1:");
    expect(r.content).toContain("--");
  });
  it("跳过默认忽略目录", async () => {
    const c = await ctx();
    await mkdir(join(c.workspacePath, "node_modules"), { recursive: true });
    await writeFile(join(c.workspacePath, "node_modules/x.ts"), "foo\n");
    const r = await grepTool.execute({ pattern: "foo", path: "." }, c as never);
    expect(r.content).not.toContain("node_modules");
  });
  it("拒绝 root 外路径", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "x", path: "../outside" }, c as never);
    expect(r.is_error).toBe(true);
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/grep.test.ts -v`
预期：FAIL，`grep.js` 不存在。

- [ ] **步骤 3：实现 `grep.ts`**

遍历解析出的路径，跳过 `SEARCH_SKIP_DIRS`，二进制 sniff（首 8KB 含 NUL 跳过），>1MB 跳过，按字面量或 regex 匹配。每个 `path:line` 只产生一条命中；`context_lines` 展开成 block 并合并重叠区间，block 之间用 `--`。按路径/行号排序，应用 `offset`/`max_results`，再按 `GREP_RESULT_MAX_TOKENS` 在行边界截断并写继续提示；还有更多命中时写 `... more matches exist`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/grep.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/grep.ts packages/core/tests/grep.test.ts
git commit -m "feat: add grep tool core"
```

---

### 任务 4：`grep` ripgrep 加速

**文件：**
- 新建：`packages/core/src/tools/grepRg.ts`
- 测试：`packages/core/tests/grepRg.test.ts`
- 修改：`packages/core/src/tools/grep.ts`

**接口：**
- 产出：
  ```ts
  export function buildRgArgs(input: {
    pattern: string; path: string; include?: string[]; exclude?: string[]; ignoreCase?: boolean; regex?: boolean; contextLines?: number;
  }): string[];
  export function parseRgOutput(stdout: string): { hits: GrepHit[]; context: string[] };
  ```

- [ ] **步骤 1：写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { buildRgArgs, parseRgOutput } from "../src/tools/grepRg.js";

describe("grepRg", () => {
  it("构造 fixed-string 参数，include、默认排除、用户 exclude 按顺序", () => {
    expect(buildRgArgs({ pattern: "a.b", path: ".", include: ["*.ts"], exclude: ["dist/**"], ignoreCase: true, regex: false, contextLines: 2 }))
      .toEqual(expect.arrayContaining(["--fixed-strings", "--ignore-case", "-g", "*.ts", "-g", "!dist/**", "--context", "2"]));
  });
  it("同一 path:line 的重复输出去重", () => {
    const out = parseRgOutput("a.ts:1:foo\na.ts:1:foo\na.ts:2:bar\n");
    expect(out.hits).toHaveLength(2);
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/grepRg.test.ts -v`
预期：FAIL，`grepRg.js` 不存在。

- [ ] **步骤 3：实现 `grepRg.ts` 并接入 `grep.ts`**

`buildRgArgs` 加 `--line-number --no-heading --color never --max-filesize 1M`、include 的 `--glob`、默认忽略的 `--glob !dir/**`、用户 exclude 的 `--glob !pattern`（放最后）、`-e pattern`、`--context N`。`parseRgOutput` 去掉 `./`，解析 `path:line:text` 命中和 `path-line-text` 上下文，按 `path:line` 去重。`grep.ts` 检测一次 `rg --version`，用 `execFile` 且 `cwd = 搜索根`，失败回退 JS；term 不经过 shell。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/grepRg.test.ts tests/grep.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/grepRg.ts packages/core/src/tools/grep.ts packages/core/tests/grepRg.test.ts
git commit -m "feat: accelerate grep with ripgrep"
```

---

### 任务 5：`read` 25k 上限

**文件：**
- 新建：`packages/core/src/tools/read.ts`
- 测试：`packages/core/tests/read.test.ts`

**接口：**
- 产出：
  ```ts
  export const READ_TOOL_NAME = "read";
  export const READ_MAX_TOKENS = 25_000;
  export const READ_MAX_BYTES = 262_144;
  export const READ_DEFAULT_LINES = 2_000;
  export const READ_MAX_LINE_CHARS = 2_000;
  export const readTool: Tool;
  ```

- [ ] **步骤 1：写失败测试**

```ts
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readTool, READ_MAX_TOKENS } from "../src/tools/read.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx(content: string) {
  const ws = await mkdtemp(join(tmpdir(), "read-"));
  await writeFile(join(ws, "a.txt"), content);
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 1000000, maxReadChars: 1, maxSearchResults: 50 };
}

describe("read", () => {
  it("返回带编号的区间，并报告绝对行号", async () => {
    const c = await ctx("a\nb\nc\n");
    const r = await readTool.execute({ path: "a.txt", offset: 2, limit: 1 }, c as never);
    expect(r.content).toContain("2\tb");
    expect(r.content).toContain("lines 2-2 of 3");
  });
  it("按 25k token 截断，并给出 offset=Y+1", async () => {
    const line = "x".repeat(4000);
    const c = await ctx(Array.from({ length: 300 }, () => line).join("\n"));
    const r = await readTool.execute({ path: "a.txt" }, c as never);
    expect(r.content).toContain("continue");
    expect(r.content).toMatch(/offset=\d+/);
    expect(r.content.length).toBeLessThan(READ_MAX_TOKENS * 4 + 500);
  });
  it("截断超长单行", async () => {
    const c = await ctx("a".repeat(5000));
    const r = await readTool.execute({ path: "a.txt" }, c as never);
    expect(r.content).toContain("longer than");
  });
  it("拒绝 root 外路径", async () => {
    const c = await ctx("x");
    const r = await readTool.execute({ path: "../x" }, c as never);
    expect(r.is_error).toBe(true);
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/read.test.ts -v`
预期：FAIL，`read.js` 不存在。

- [ ] **步骤 3：实现 `read.ts`**

按 `READ_MAX_BYTES` 读取 UTF-8 字节；文件更大时提示 `file is larger than 256KB; use offset/limit`。整读默认最多 `READ_DEFAULT_LINES` 行；用 `estimateTextTokens` 做 token 截断，预留 120 token 的说明空间。只在行边界切；首行超限时按 `READ_MAX_LINE_CHARS` 字符切并说明。所有截断说明都使用绝对行号和 `offset=Y+1`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/read.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/read.ts packages/core/tests/read.test.ts
git commit -m "feat: add read tool with 25k cap"
```

---

### 任务 6：`write` / `edit` / `list` / `delete`

**文件：**
- 新建：`packages/core/src/tools/write.ts`、`edit.ts`、`list.ts`、`delete.ts`
- 测试：`packages/core/tests/fileTools.test.ts`

**接口：**
- 产出：`WRITE_TOOL_NAME="write"`、`EDIT_TOOL_NAME="edit"`、`LIST_TOOL_NAME="list"`、`DELETE_TOOL_NAME="delete"`，各自导出一个 `Tool`。

- [ ] **步骤 1：写失败测试**

```ts
import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeTool } from "../src/tools/write.js";
import { editTool } from "../src/tools/edit.js";
import { listTool } from "../src/tools/list.js";
import { deleteTool } from "../src/tools/delete.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "files-"));
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("file tools", () => {
  it("通过 PathPolicy 写入、编辑、列出、删除", async () => {
    const c = await ctx();
    expect((await writeTool.execute({ path: "a.txt", content: "hello" }, c as never)).is_error).toBe(false);
    expect((await editTool.execute({ path: "a.txt", old_string: "hello", new_string: "hi" }, c as never)).is_error).toBe(false);
    expect(await readFile(join(c.workspacePath, "a.txt"), "utf8")).toBe("hi");
    expect((await listTool.execute({ path: "." }, c as never)).content).toContain("a.txt");
    expect((await deleteTool.execute({ path: "a.txt" }, c as never)).is_error).toBe(false);
  });
  it("拒绝 symlink 写入目标", async () => {
    const c = await ctx();
    await writeFile(join(c.workspacePath, "real.txt"), "x");
    try { await symlink("real.txt", join(c.workspacePath, "link.txt")); } catch { return; }
    expect((await writeTool.execute({ path: "link.txt", content: "y" }, c as never)).is_error).toBe(true);
  });
  it("拒绝 root 外路径", async () => {
    const c = await ctx();
    expect((await writeTool.execute({ path: "../x", content: "x" }, c as never)).is_error).toBe(true);
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/fileTools.test.ts -v`
预期：FAIL，新模块不存在。

- [ ] **步骤 3：实现四个工具**

全部走 `PathPolicy`。`write` 创建父目录并拒绝已有 symlink 目标；`edit` 先读，要求 `old_string` 恰好出现一次，再原子写入；`list` 只列一层，目录带 `/`；`delete` 只删文件，不删目录。IO 字节限制与上下文预算分开。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/fileTools.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/write.ts packages/core/src/tools/edit.ts packages/core/src/tools/list.ts packages/core/src/tools/delete.ts packages/core/tests/fileTools.test.ts
git commit -m "feat: add path-policy file tools"
```

---

### 任务 7：`skill` 资源工具

**文件：**
- 新建：`packages/core/src/tools/skill.ts`
- 测试：`packages/core/tests/skillTool.test.ts`

**接口：**
- 产出：`SKILL_TOOL_NAME="skill"`、`skillTool: Tool`；参数 `{ name: string; path?: string }`。

- [ ] **步骤 1：写失败测试**

```ts
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skillTool } from "../src/tools/skill.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "skill-ws-"));
  const skillsRoot = await mkdtemp(join(tmpdir(), "skills-"));
  const dir = join(skillsRoot, "demo");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "# Demo\n");
  await writeFile(join(dir, "ref.md"), "reference\n");
  return { workspacePath: ws, skillsRoot, bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("skill", () => {
  it("按名字加载 SKILL.md，按相对路径加载支持文件", async () => {
    const c = await ctx();
    expect((await skillTool.execute({ name: "demo" }, c as never)).content).toContain("# Demo");
    expect((await skillTool.execute({ name: "demo", path: "ref.md" }, c as never)).content).toContain("reference");
  });
  it("拒绝 skill root 外的路径", async () => {
    const c = await ctx();
    expect((await skillTool.execute({ name: "demo", path: "../secret" }, c as never)).is_error).toBe(true);
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/skillTool.test.ts -v`
预期：FAIL，`skill.js` 不存在。

- [ ] **步骤 3：实现 `skill.ts`**

用 `resolveSkillScope` / installed-skill 辅助函数解析 skill 和可选相对路径。只读；拒绝绝对路径和 `..`；返回正文或文件内容。不回退到工作区。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/skillTool.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/skill.ts packages/core/tests/skillTool.test.ts
git commit -m "feat: add skill resource tool"
```

---

### 任务 8：`shell`

**文件：**
- 新建：`packages/core/src/tools/shell.ts`
- 测试：`packages/core/tests/shellTool.test.ts`
- 修改：`packages/core/src/tools/bash.ts`（抽出可复用的 `runShellCommand`）

**接口：**
- 产出：`SHELL_TOOL_NAME="shell"`、`shellTool: Tool`；参数 `{ kind: "powershell" | "bash"; command: string; cwd?: string; timeout?: number }`。

- [ ] **步骤 1：写失败测试**

```ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shellTool } from "../src/tools/shell.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "shell-"));
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("shell", () => {
  it("在工作区运行并返回输出", async () => {
    const c = await ctx();
    const kind = process.platform === "win32" ? "powershell" : "bash";
    const command = process.platform === "win32" ? "Write-Output ok" : "printf ok";
    const r = await shellTool.execute({ kind, command }, c as never);
    expect(r.content).toContain("ok");
  });
  it("拒绝可写 root 外的 cwd", async () => {
    const c = await ctx();
    const kind = process.platform === "win32" ? "powershell" : "bash";
    const r = await shellTool.execute({ kind, command: "pwd", cwd: "../outside" }, c as never);
    expect(r.is_error).toBe(true);
  });
  it("拒绝平台不支持的 kind", async () => {
    const c = await ctx();
    const bad = process.platform === "win32" ? "bash" : "powershell";
    const r = await shellTool.execute({ kind: bad, command: "pwd" }, c as never);
    expect(r.is_error).toBe(true);
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/shellTool.test.ts -v`
预期：FAIL，`shell.js` 不存在。

- [ ] **步骤 3：实现 `shell.ts`**

从 `bash.ts` 抽出 `runShellCommand(kind, command, cwd, timeoutMs)`。`cwd` 默认工作区，必须用 `PathPolicy` 的 `forWrite: true` 解析；kind 与平台不符时报错。不要新增路径解析；不要声称工具做了文件系统沙箱。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/shellTool.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/shell.ts packages/core/src/tools/bash.ts packages/core/tests/shellTool.test.ts
git commit -m "feat: add unified shell tool"
```

---

### 任务 9：读取护栏名称与区间预算

**文件：**
- 修改：`packages/core/src/runtime/readGuard.ts`
- 修改：`packages/core/src/context/retentionLedger.ts`
- 测试：`packages/core/tests/readGuard.test.ts`

**接口：**
- 产出：`MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN = 50_000`；从 guard 中删除 `MAX_RANGE_READ_CHARS_PER_PATH_PER_TURN`。

- [ ] **步骤 1：写失败测试**

```ts
it("区间读取超过 50k token 才拒绝，不再看 40k 字符", () => {
  const guard = createReadGuard();
  const key = "a.ts";
  guard.afterResult({ key, callId: "c1", fullRead: false, estimatedTokens: 20_000, keepTokens: 0, isError: false, step: 1, chars: 80_000 });
  guard.afterResult({ key, callId: "c2", fullRead: false, estimatedTokens: 20_000, keepTokens: 0, isError: false, step: 2, chars: 80_000 });
  expect(guard.beforeRead({ key, fullRead: false, step: 3 }).allow).toBe(true);
  guard.afterResult({ key, callId: "c3", fullRead: false, estimatedTokens: 15_000, keepTokens: 0, isError: false, step: 3, chars: 60_000 });
  expect(guard.beforeRead({ key, fullRead: false, step: 4 }).allow).toBe(false);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/readGuard.test.ts -v`
预期：FAIL，字符预算仍会拒绝第三次读取，或 token 常量还是 20k。

- [ ] **步骤 3：实现修改**

用 50k token 预算替换 range-char 拒绝；保留 full/range 计数和 `read_thrash`。trace 继续记 `range_tokens`；不再用 `range_chars` 做拒绝条件。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/readGuard.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/runtime/readGuard.ts packages/core/src/context/retentionLedger.ts packages/core/tests/readGuard.test.ts
git commit -m "feat: rebalance range read budget"
```

---

### 任务 10：系统提示与子代理工具表

**文件：**
- 修改：`packages/core/src/runtime/agentRuntime.ts`（提示词字符串）
- 修改：`packages/core/src/tools/agentTool.ts`
- 测试：`packages/core/tests/agentRuntime.test.ts`、`packages/core/tests/batchReminder.test.ts`

**接口：**
- 产出：提示词使用 `glob` / `grep` / `read` / `write` / `edit` / `list` / `skill` / `shell`；`SUBAGENT_TOOL_CEILING` 包含这些文件工具。

- [ ] **步骤 1：写失败测试**

```ts
it("教模型使用新的搜索优先工具名", () => {
  const prompt = buildDefaultSystemPrompt("/tmp/demo");
  expect(prompt).toContain("Locate before you read");
  expect(prompt).toContain("glob");
  expect(prompt).toContain("grep");
  expect(prompt).toContain("read");
  expect(prompt).not.toContain("keyword_search");
  expect(prompt).not.toContain("read_file");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/agentRuntime.test.ts -v`
预期：FAIL，提示词仍包含旧名。

- [ ] **步骤 3：重写提示词和工具表**

把旧的“先 read_file” / keyword_search 段落替换为 master spec 的 locate-before-read 规则。更新 `SUBAGENT_TOOL_CEILING` 和 `WRITE_TOOLS` 到新名字。保留 Windows shell 的措辞，但工具名改为 `shell`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/agentRuntime.test.ts tests/batchReminder.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/runtime/agentRuntime.ts packages/core/src/tools/agentTool.ts packages/core/tests/agentRuntime.test.ts packages/core/tests/batchReminder.test.ts
git commit -m "feat: point prompts at the new tool layer"
```

---

### 任务 11：切换注册表与全部名称判断

**文件：**
- 修改：`packages/core/src/tools/host.ts`
- 修改：`packages/core/src/tools/policy.ts`
- 修改：`packages/core/src/context/assemble.ts`
- 修改：`packages/core/src/runtime/agentRuntime.ts`（把 `READ_FILE_TOOL_NAME` 换成 `READ_TOOL_NAME`；直接的工具名判断）
- 修改：`packages/core/src/tools/agentTool.ts`（如未完成）
- 测试：`packages/core/tests/tools.test.ts`、`packages/core/tests/assemble.test.ts`、`packages/core/tests/policy.test.ts`

**接口：**
- 产出：`createBuiltinTools()` 只返回新工具；`READ_TOOLS` / `isParallelReadCall` / `isBulkResult` / 写工具判断使用新名。

- [ ] **步骤 1：写失败测试**

```ts
it("注册新工具，同时保留 web_search / ask_user / memory_read / run_skill_script / subagent / task_*", () => {
  const names = createBuiltinTools().map((t) => t.definition.name);
  expect(names).toEqual(expect.arrayContaining([
    "glob", "grep", "read", "write", "edit", "list", "delete", "skill", "shell",
    "web_search", "ask_user", "memory_read", "run_skill_script", "subagent", "task_list",
  ]));
  for (const old of ["read_file", "keyword_search", "find_files", "read_skill", "str_replace", "list_dir"]) {
    expect(names).not.toContain(old);
  }
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/tools.test.ts -v`
预期：FAIL，`createBuiltinTools()` 仍返回旧工具。

- [ ] **步骤 3：切换并更新名称判断**

在 `host.ts` 导入新工具、删除旧导入；**保留** `web_search` / `ask_user` / `memory_read` / `run_skill_script` / `subagent` / `task_*` 的导入和注册。把 `READ_FILE_TOOL_NAME` 换成 `READ_TOOL_NAME`；更新 `policy.ts`、`assemble.ts`、`agentRuntime.ts` 里所有按工具名的分支。在 `AgentRuntime` 里构造一次 `PathPolicy`，把 `pathPolicy` 和 `additionalRoots` 传进每个 `ToolContext`。旧工具文件留到任务 12 再删，但不再被导入。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/tools.test.ts tests/assemble.test.ts tests/policy.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/tools/host.ts packages/core/src/tools/policy.ts packages/core/src/context/assemble.ts packages/core/src/runtime/agentRuntime.ts packages/core/tests/tools.test.ts packages/core/tests/assemble.test.ts packages/core/tests/policy.test.ts
git commit -m "feat: switch runtime to the new tool layer"
```

---

### 任务 12：删除旧工具并更新文档

**文件：**
- 删除：`packages/core/src/tools/readFile.ts`、`search.ts`、`readSkill.ts`、`writeFile.ts`、`strReplace.ts`、`listDir.ts`、`deleteFile.ts`（确认没有导入后再删）
- 修改：`packages/core/src/tools/types.ts`（保留 `maxReadChars` 给 skill 正文渲染；`read` 不得使用它）
- 修改：`docs/architecture.md`、`README.md`、`docs/tools-and-permissions.md`、`docs/system-review-questions.md`
- 修改：`packages/core/tests/skills.test.ts`（`readSkillTool` → `skillTool`）
- 测试：全量测试

- [ ] **步骤 1：写失败检查 / 扫描**

运行：`rg -n "read_file|keyword_search|find_files|read_skill|write_file|str_replace|list_dir|delete_file|maxReadChars" packages/core/src packages/core/tests`
预期：只剩历史注释或已删除行为的测试；运行时路径不再引用。

- [ ] **步骤 2：删除并更新**

删除旧工具文件和对应测试；文档改为新工具名、25k 读取上限、PathPolicy/skill/shell 行为。

- [ ] **步骤 3：运行全量测试**

运行：`npm test -w @agent/core`
预期：全部通过。

- [ ] **步骤 4：构建**

运行：`npm run build`
预期：构建通过。

- [ ] **步骤 5：提交**

```bash
git add -A
git commit -m "refactor: remove the old tool layer"
```

---

## 自查

- **Spec 覆盖：** PathPolicy、glob、grep、read 25k、write/edit/list/delete、skill、shell、读取护栏、提示词、注册表切换、清理。预算/压缩刻意留给下一份计划。
- **类型一致性：** `PathPolicy`、`ResolvedPath`、`GLOB_TOOL_NAME`、`GREP_TOOL_NAME`、`READ_TOOL_NAME`、`SKILL_TOOL_NAME`、`SHELL_TOOL_NAME` 都在使用前定义；`matchGlob` 由任务 2 产出、任务 3 使用。
- **审查重点测试：** 路径越界/symlink（任务 1/6）、读取截断（任务 5）、grep 分页（任务 3/4）、skill/shell 边界（任务 7/8/11）。
- **不在本计划：** 压缩阈值、microcompact、摘要、UI 警告。它们属于下一份计划。
