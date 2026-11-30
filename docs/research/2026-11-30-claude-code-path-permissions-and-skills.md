# Claude Code 内置工具研究：路径、权限、Skill 与 Shell

日期：2026-11-30

> 研究笔记，不是规范。Claude Code 闭源；官方文档确认的部分与社区/安全公告会分开标注。版本差异可能存在。

## 1. 一句话结论

Claude Code 没有用“`read_skill` 单独开一个读工作区外的口子”来解决 Skill；它用的是：

```text
统一的 working directories / additional directories
  + 文件工具的统一路径权限
  + Skill 作为“已注册资源”由 Skill 工具加载
  + Bash 交给 OS sandbox / 权限门，而不是字符串路径解析
```

我们的 `read_skill` 和反复改的 shell 路径策略，本质是在补两个缺失的抽象：**统一的 PathPolicy** 和 **Skill 资源模型**。

## 2. Working directory 模型

### 2.1 文件工具默认只看 working dirs

- `Read` / `Write` / `Edit` / `Glob` / `Grep` / `LSP` 默认受限于启动目录 + 显式添加的目录。
- `--add-dir` / `/add-dir`：会话级添加目录，文件工具获得访问权。
- `permissions.additionalDirectories`（settings.json）：持久化添加目录，但**只给文件访问权，不加载 skills/commands/agents**。
- 项目级 `.claude/settings.json` 里的目录只有在信任 workspace 后才生效。

### 2.2 硬阻断

- `permissions.blockReadsOutsideWorkingDirectories`：Read/Grep/Glob/LSP 拒绝 working dirs 外的路径；**任何 allow 规则都不能绕过**，只能把目录加进 working dirs。
- `permissions.blockWritesOutsideWorkingDirectories`：Write/Edit/NotebookEdit 同理。
- 这两个是“硬边界”，不是提示；适合高安全场景。
- 重要例外：Claude Code 自己需要的文件——skills、plugins、rules、agents、commands、`~/.claude` 下的 CLAUDE.md——仍然可读。这就是它能读 `~/.claude/skills/.../SKILL.md` 而不需要单独工具的原因。

### 2.3 对我们的启示

- 我们应该有一个 **WorkspaceRoots / PathPolicy**：
  - `workspaceRoot`（读写）
  - `additionalRoots`（读/写/只读，由用户显式添加）
  - `resourceRoots`（skills/plugins/app config，只读，受控资源）
- 所有文件工具共用同一套 `resolve → realpath → isInside`；不要每个工具一套 `locateToolPath` 特判。
- 工作区外访问只有两种合法方式：显式添加 root，或访问受控 resource root；不存在“某个工具偷偷放行”的第三种。

## 3. Skill 模型：资源，不是文件权限例外

### 3.1 Skill 在哪里

- Enterprise managed settings 目录
- Personal：`~/.claude/skills/<name>/SKILL.md`
- Project：`.claude/skills/<name>/SKILL.md`
- Nested：子目录 `.claude/skills/`
- Added directory：`--add-dir` 目录下的 `.claude/skills/`（注意：`permissions.additionalDirectories` 不会加载 skills）
- Plugin：`<plugin>/skills/<name>/SKILL.md`
- MCP：由 server 提供

### 3.2 Skill 工具怎么加载

- 平时只有 skill 名称/描述在上下文；调用时才把 `SKILL.md` 渲染成一条消息注入。
- 支持文件（`reference.md`、`examples.md`、脚本）不会自动注入；模型按需用普通文件工具读。
- 加载后正文留在会话里；重复调用相同内容只加一句“已加载”。
- 压缩后，最近的 skill 调用会在 token 预算内重新附加。
- 权限规则：`Skill`、`Skill(name)`、`Skill(name *)`；`allowed-tools` 是**预授权**，不是限制。

### 3.3 为什么不需要 read_skill

- Skill 正文由 `Skill` 工具按名字加载，不是“读文件”；它不需要模型传一个工作区外路径。
- Skill 目录本身是受控 resource root；Claude Code 自己需要的文件在硬阻断下仍可读。
- 如果 skill 需要读支持文件，普通 `Read` 在 working dirs / resource root 内即可；`--add-dir` 的 skill 目录本身也是 working dir。
- 所以没有“为了读工作区外的 skill 正文而单独造一个 read_skill 工具”的必要。

### 3.4 对我们的启示

- 把 `read_skill` 拆成两层：
  - `skill(name, path?)`：按名字加载 `SKILL.md` 或 skill root 内的相对文件；skill root 是受控 resource root。
  - `read(path)`：只在 workspace/additional/resource roots 内工作；不再为 skill 单独开权限口子。
- 或者保留一个 `skill` 工具只加载正文；支持文件用 `read`，但路径必须落在该 skill 的 resource root。关键是**统一 PathPolicy**，不是多一个工具。
- 不再维护“read_skill 能读工作区外”的特例；这是抽象缺失的信号。

## 4. Bash / Shell：Claude Code 也不靠字符串路径解析

### 4.1 文件工具与 Bash 是两套边界

- 文件工具受 working dirs / 硬阻断约束。
- Bash 不是按文件工具的方式逐路径 gate；`cd` 在多次 Bash 调用间保持。
- 权限规则会检查重定向：
  - 输出重定向 `> file` 按 Edit 规则/working dirs 检查；
  - 输入重定向 `< file` 按 Read 规则检查；
  - `tee` 目标同理。
- 但 Bash 本身仍可能访问工作区外；真正兜底是 OS sandbox（macOS Seatbelt / Linux/WSL2 bubblewrap）或权限门。

### 4.2 Sandbox 默认

- 写：working dir + 子目录 + 每用户 temp + `--add-dir` / `additionalDirectories`。
- 读：默认整个机器（包括 `~/.ssh`、`~/.aws/credentials`），除非 `denyRead` / `allowRead` / 硬阻断。
- `sandbox.filesystem.allowWrite` / `denyWrite` / `denyRead` / `allowRead` 由 OS 强制执行，子进程也受约束。
- `cd`、输出重定向、`$(...)` 会让整条命令留在 sandbox；`git clone` 不接受绝对路径、`~`、`..`。
- 沙箱失败时可能 `dangerouslyDisableSandbox` 重试；unsandboxed 重试要权限确认（或 allow 规则）。
- **原生 Windows 不支持 sandbox**：Claude Code 在 native Windows 上直接 unsandboxed 运行；要用沙箱得在 WSL2 里跑。

### 4.3 符号链接与 TOCTOU

- Edit/Write 的目标本身是 symlink 时拒绝，要求改写链接目标。
- 通过 symlink 目录写到工作区外时，按解析后的真实路径判断；`acceptEdits` 不会自动批准工作区外解析。
- 工具在打开前重新校验路径仍解析到已批准位置；历史上有过 symlink/TOCTOU CVE，已修复。
- 这说明：**路径安全是“解析 + 重新校验 + OS 边界”问题，不是字符串前缀匹配**。

### 4.4 对我们的启示

- 不要继续在 shell 命令字符串里做路径穿透解析；这条路 Claude Code 也没走通，它用 OS sandbox。
- Windows 上尤其如此：我们没有 Seatbelt/bubblewrap；可选：
  1. WSL2 sandbox（要求用户装 WSL）；
  2. Windows Job Object / AppContainer / restricted token + ACL（复杂，v1 不一定做）；
  3. 明确接受“shell 是权限门 + 工作目录，不是路径沙箱”，文件工具才是路径边界。
- 推荐 v1：**文件工具统一 PathPolicy；shell 固定 cwd + 命令分类 + 权限门；不假装 shell 路径沙箱**。需要强隔离时再上 WSL2/容器。
- 不再为 `cd`、`..`、绝对路径、PowerShell 语法逐个打补丁；这会把策略撕碎。

## 5. 我们之前为什么会需要 read_skill

| 现象 | 根因 | Claude Code 的做法 |
| --- | --- | --- |
| Skill 正文在工作区外，普通 read 被拒 | PathPolicy 只有 workspace 一个 root | working dirs + `--add-dir`；skills 作为受控 resource root 可读 |
| 为读 skill 单独造 `read_skill` | 没有“资源”抽象，只能用工具特例开权限 | `Skill` 工具按名字加载正文；支持文件按需 read |
| shell 路径穿透策略反复改 | 想在命令字符串里做路径安全 | OS sandbox / 权限门；文件工具做路径边界 |
| 跨目录文件读写到处特判 | 每个工具自己解析路径 | 统一 working dirs + PathPolicy |

## 6. 终局设计建议

### 6.1 统一 PathPolicy

```ts
type RootKind = "workspace" | "additional" | "resource";

interface WorkspaceRoot {
  path: string;
  kind: RootKind;
  read: boolean;
  write: boolean;
}

interface PathPolicy {
  roots: WorkspaceRoot[];
  resolve(input: string, opts: { forWrite: boolean }): ResolvedPath;
}
```

- `resolve` 必须：展开 `~`、转绝对路径、`realpath`、检查是否落在某个 root 内、写入时拒绝 symlink 目标、写入前重新校验。
- 所有文件工具（`read`、`write`、`edit`、`glob`、`grep`、`list`）共用。
- 工作区外只能通过显式 additional root 或 resource root；没有工具特例。

### 6.2 Skill 资源

```text
skill(name, path?)
  - name: 已注册 skill
  - path?: 相对该 skill root 的文件；省略则加载 SKILL.md
  - 只读；路径必须落在该 skill 的 resource root
```

- 不再有 `read_skill` 的“工作区外授权”语义；它只是一个资源加载器。
- `read` 可以读 resource root 内的支持文件，但只能读，不能写。
- skill 注册表在启动时扫描已知 roots；新增 `--add-dir` 的 skills 可选。

### 6.3 Shell

```text
shell(command, cwd?, timeout?)
  - cwd 默认 workspace root；可切换但必须落在可写 root
  - 命令分类：read / write / dangerous
  - 危险命令/工作区外写入需要权限确认
  - Windows v1：不做路径沙箱；明确 shell 可能访问工作区外
  - 可选：WSL2/容器 sandbox；不支持时不要假装支持
```

- 不再解析 shell 里的每个路径；只做命令级风险和 cwd 约束。
- 文件读写优先引导到 `read`/`write`/`edit`；shell 用于构建、测试、git。
- 如果必须在 shell 里限制路径，使用 OS sandbox 或容器，不用字符串规则。

### 6.4 权限 UX

- 读 workspace/additional/resource：默认允许。
- 写 workspace：需要确认或“允许这一轮”。
- 写 additional：按 root 配置只读/可写。
- 工作区外：提示“添加到工作目录”或“使用 skill 资源”，不提供零散工具特例。
- Shell：命令级确认；allowlist 按命令前缀，不按路径字符串。

## 7. 应该丢掉的东西

- `read_skill` 作为“读工作区外的特例工具”。
- 每个工具自己的 `locateToolPath` / 路径前缀判断。
- 在 Bash/PowerShell 字符串里做 `..`/绝对路径/`cd` 的路径穿透解析。
- “某个工具可以越过 PathPolicy”的例外。
- 把 `additionalDirectories` 和 skill 加载混为一谈；两者语义不同。

## 8. 开放问题

1. Windows 上是否要求 WSL2 才能用 sandbox，还是接受 unsandboxed shell + 权限门。
2. additional root 的 UX：设置页添加、会话级 `/add-dir`、还是项目配置。
3. skill 支持文件是否允许 `read` 直接读，还是必须走 `skill(name, path)`。
4. 是否允许 raw read `~/.claude/skills`（Claude Code 允许自身资源；我们是否同样信任）。
5. shell 的 cwd 是否允许 `cd` 到 additional root；是否每次命令重置 cwd。
6. 是否需要 Windows AppContainer/Job Object 方案，还是 v1 只做权限门。

## 9. 来源

- 官方：[Configure permissions](https://code.claude.com/docs/en/permissions)
- 官方：[Settings reference / additionalDirectories](https://code.claude.com/docs/en/settings-reference)
- 官方：[Sandboxing](https://code.claude.com/docs/en/sandboxing)
- 官方：[Skills](https://code.claude.com/docs/en/skills)
- 官方：[Tools reference](https://code.claude.com/docs/en/tools-reference)
- 社区/安全公告：[cwd constraint notes](https://github.com/danielrosehill/Claude-Code-Notes/blob/main/notes/cwd-constraint-and-workspace-roots.md)、[sandbox symlink issue #23960](https://github.com/anthropics/claude-code/issues/23960)、[CVE-2026-103435](https://www.strix.ai/cve/CVE-2026-103435)、[CVE-2026-39861](https://vulnerability.circl.lu/vuln/CVE-2026-39861)
