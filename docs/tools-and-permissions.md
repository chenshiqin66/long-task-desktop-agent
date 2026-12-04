# 工具与权限

模型能做的一切都经过工具：读写文件、跑命令、联网搜索、派子代理、问人。每次工具调用先由 `classifyToolCall`（`packages/core/src/tools/policy.ts`）分成 `read`、`write`、`blocked` 三档：`read` 直接执行，`write` 停下来等人点允许，`blocked` 不执行。文件类工具都走 PathPolicy；`shell` 的命令字符串不做路径沙箱，只靠命令分级和可写的 `cwd`。

这份文档先讲分级和许可门，再列工具、路径沙箱和 shell 命令的分级规则，最后写这套机制挡不住什么。

## 分级与许可门

| 档 | 做法 |
| --- | --- |
| `read` | 直接执行 |
| `write` | 发出 `permission_request`，界面弹出「需要确认才能执行」，卡片里列出要执行的命令或工具调用，按钮是「只允许一次」「允许这一轮」「拒绝」「停止」 |
| `blocked` | 不执行，写一条错误工具结果 |

「只允许一次」只放行当前这一条写操作或命令，这一轮里后面再出现需要确认的，仍会再问。「允许这一轮」之后，这一轮后面的写操作、命令、`run_skill_script` 和 `worker` 子代理都不再询问。MCP 调用不在这张通行证里，见 [MCP](mcp.md)。「一轮」指一次发送带起的整段模型循环；完成通知开出的续跑轮重新计。拒绝只否定这一次调用：写成一条 `Cancelled: user denied permission` 工具结果，模型可以换个做法继续。`blocked` 不受「允许这一轮」或「只允许一次」影响。`ask_user` 不经过许可门，它本身就是停下来等人。

## 工具一览

内置 21 个工具，都在 `createBuiltinTools()`（`packages/core/src/tools/host.ts`）里注册。shell 工具的名字固定是 `shell`，必须同时给出 `kind` 和 `command`。Windows 上 `kind` 为 `powershell`，启动 `powershell.exe`；其他系统 `kind` 为 `bash`，用 `bash -lc`。

| 工具 | 分级 | 要点 |
| --- | --- | --- |
| `glob` | 自动 | 按 glob 模式列出匹配路径。路径经 PathPolicy 解析，默认落在工作区；额外根默认只读 |
| `grep` | 自动 | 按正则搜索，命中以 `path:line` 返回；可用 ripgrep 加速；跳过过大的文件；条数上限 `maxSearchResults` |
| `read` | 自动 | 不带 `offset`/`limit` 时整个文件读进来。上限是 25,000 token、256KB、2000 行，三者先到为准，不使用 `maxReadChars`。多出的部分丢弃，截断处写明「读到第几行、共几行」，并让模型先用 `grep` 找行号，再用 `offset`/`limit` 读那一段，不要从头翻页。带 `offset`（从 1 起）和可选 `limit` 时只读这一段，每行前带行号，末尾写明读到哪一行、共几行，不提示下一段；这一段被上限截断时才提示减少行数。`offset` 超出文件末尾会报错。小文件直接整读，不要加 `offset`/`limit`。同一轮里，和紧挨着的上一次调用完全相同的读取（中间没有别的调用）不再执行，只返回一句说明 |
| `list` | 自动 | 跳过名为 `node_modules`、`.git`、`.agent` 的子项 |
| `web_search` | 自动 | 调 DeepSeek 搜索接口。地址和密钥取自「模型」页里的网搜模型，与当前对话模型无关；`count` 默认 8、最大 50；查询超过 128 字截断 |
| `skill` | 自动 | 读已安装技能的正文或附件，见 [技能](skills.md)。正文渲染和附件读取使用 `maxReadChars` |
| `memory_read` | 自动 | 读记忆：不带 `name` 列出两个作用域的全部条目，带 `name` 返回那一条的全部字段和正文。主会话没有写记忆的工具，原因见 [主会话为什么不能写](memory.md#主会话为什么不能写)；子代理和解释侧栏没有这个工具 |
| `task_create`、`task_list`、`task_get`、`task_update`、`task_delete`、`claim_task`、`complete_task` | 自动 | 只改本会话 `.agent` 里的任务清单，见 [子代理、任务清单与完成通知](subagents-and-tasks.md) |
| `ask_user` | 不经许可门 | 问题最长 2000 字。选项最多 6 个、每个最长 200 字，每条都是用户可能给出的回答，不是模型自己的下一步。回答最长 8000 字，只作为工具结果，界面不画成用户气泡 |
| `write`、`edit`、`delete` | 确认 | 结果文件最长 500,000 字；`write` 缺 `content` 时报错、不写任何文件，传空字符串才是建空文件；`edit` 要求唯一匹配，按字面替换，没有 `replace_all`；`delete` 不删目录 |
| `run_skill_script` | 确认 | 只跑技能目录里的 `.py`、`.js`、`.mjs`、`.cjs`；参数是数组，最多 32 个、每个最长 2000 字，不经 shell |
| `subagent` | explore 自动；worker 确认 | 派一个子代理，见 [子代理、任务清单与完成通知](subagents-and-tasks.md) |
| `shell` | 看命令 | 必须带 `kind`（`powershell` 或 `bash`）和 `command`；命令最长 8000 字；超时 `bashTimeoutMs`（默认 60 秒），超时或用户取消会结束进程并标为错误。完整 stdout / stderr 流式写入会话 `tool-results/`，单行超过 2000 字会折行；超过 2000 字时第一次出站是回执、约 2000 字头尾预览（头约 20%、尾约 80%）和路径。不以 `maxToolOutputChars` 结束进程。磁盘上限 50 MB，到点停写并结束进程，回执说明因体积上限结束，预览和路径仍在，不视为采集成功且完整。不超过 2000 字则仍内联，不留回执文件。`cwd` 经 PathPolicy 解析，必须落在可写根内。命令字符串不做路径沙箱 |

未知工具按 `write` 分级；宿主找不到实现，返回错误结果。工具参数解析失败、工具内部抛错，都变成 `is_error` 的工具结果交还模型，不打断循环。子代理的工具表里没有 `subagent` 和 `ask_user`，调用它们也返回错误结果，循环继续。父会话仍由 runtime 接住这两个名字。

shell 命令的执行环境：Windows 上以 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand` 启动，命令按 UTF-16LE 编码传入，不经过命令行的引号转义。外层包装把输出编码设为 UTF-8，并把外部程序的非零退出码当作工具失败。其他系统用 `bash -lc`。工作目录是当前工作区，环境变量继承应用进程。标准输出和标准错误按 UTF-8 流解码。超时或取消时，已经拿到的输出留在结果里，这一次仍算失败。`run_skill_script` 同样如此。

`web_search` 指向「模型」页里类型为「网搜」的那条模型，有几条时用标着「当前」的那一条。地址取这条的 Base URL：以 `/tools/search` 或 `/v1` 结尾就直接接上，否则补 `/v1/tools/search`；Base URL 留空则用 `https://api.deepseek.com`。密钥取这条的 API Key，Model 不参与请求，可以留空。搜索不看对话模型，也不会借用对话模型的地址和 key；没有可用的密钥时工具报错。没有网搜模型时，才读 `config.json` 里旧的 `searchBaseUrl` 和 `searchApiKey`。返回体只认 DeepSeek 的 JSON；对不上时这个工具报错。返回给模型的是编号的纯文本结果，工具说明要求模型用 `[n]` 标注来源。

## 文件工具的路径策略

`glob`、`grep`、`read`、`write`、`edit`、`list`、`delete` 都经 PathPolicy 解析路径。默认根是工作区；额外根默认只读。符号链接指向允许根之外，会被拒绝。

`write` 的目标可能还不存在。它从目标的父目录往上找第一个存在的祖先，确认这个祖先在可写根内，再递归建目录。

写入类工具（`write`、`edit`、`delete`）还不能落进 `.agent`，会话状态只能经各自的工具修改。读不受这条限制。比较之前，路径先换成文件系统实际会碰到的那一条：已经存在的部分取 `realpath`，展开符号链接、目录联接、大小写和 8.3 短名，比较本身也不分大小写。所以 `.AGENT/…`、指向 `.agent` 的目录联接都进不去。子代理仍占着的 `output_dir` 锁按同样的方式比较（`packages/core/src/tools/writeScope.ts`）。Worker 的写入还必须落在它的 `writeRoot` 里。

技能正文和附件由 `skill` 读取，走技能目录范围，而不是给 `read`、`list`、`grep` 另开一个技能参数。

只有一项检查区分大小写：子代理自己的写入必须落在它的 `output_dir` 里。这是放行的一侧，在区分大小写的文件系统上忽略大小写会把范围放宽；拦截的一侧忽略大小写，最多是多拦。

## Shell 命令怎么分级

shell 是最难管的工具：一条命令可能读、可能写，也可能在参数里藏着另一条命令。分级只做一件事：判断这条命令能不能不问人就执行。

**原则：一条命令只有在 bash 和 PowerShell 两套解析规则下都判为只读，才自动放行。** 这个工具在 Windows 上跑 PowerShell，在其他系统上跑 bash，而两者对引号、转义和注释的规则不一样。比如在 PowerShell 里 `‘` 能结束字符串，`\` 只是普通字符；在 bash 里正好相反。只按一套规则判断，引号的边界一旦和 shell 不一致，后面的重定向、甚至一整条命令，都会被当成引号里的文字放过去。两套都判，结论就不依赖当前跑在哪个系统上，测试在哪台机器上跑结果都一样。

判断按这个顺序走：

1. **拦截**：两类命令直接 `blocked`，点过允许也不执行（`packages/core/src/tools/dangerous.ts`）。
   - 磁盘级工具：`mkfs`、`dd of=/dev/…`、`Format-Volume`、`Clear-Disk`、`Initialize-Disk`、`Remove-Partition`、`format X:`、`diskpart`、`wipefs`、`blkdiscard`，以及用 `shred`、`fdisk`、`parted` 这类工具或重定向写 `/dev/` 下的磁盘设备。
   - 递归删除整个盘、根目录、用户目录或系统目录。这一步不按固定写法匹配，而是把命令拆成语句、管道阶段和词，去掉引号（包括 PowerShell 认的弯引号），`bash -c '…'`、`cmd /c "…"` 里的命令再拆一遍。删除命令（`rm`、`rmdir`、`rd`、`del`、`erase`、`Remove-Item`、`ri`）带了递归参数（`-r`、`--recursive`、`/s`、`-Recurse` 及其缩写），目标归一化之后是下面这些，就拦：`/`、`//`、`/*`、`/tmp/..`、`C:\`、`C:/`、`C:\*`、`$env:SystemDrive\`；`~`、`$HOME`、`$env:USERPROFILE`、`%USERPROFILE%`，以及它们后面只跟 `/` 或 `/*`；`C:\Windows`、`C:\Users`、`C:\Program Files`、`C:\Program Files (x86)`、`/etc`、`/usr`，以及它们后面只跟 `*`；单独一个变量再加 `/` 或 `/*`，比如 `"$DIR/"`。这些目录经管道送进删除命令也算。

   `"$DIR/build"`、先 `cd` 再 `rm -rf *`、写在脚本文件里的删除，以及 `C:\Users\x`、`~/code` 这种再往下的一层，都认不出。这些落到后面的步骤，按写操作要确认，见 [后续改进](roadmap.md#后续改进)。
2. **扫描**：按每种 shell 自己的规则，标出引号、转义、注释之外还在起作用的字符。遇到这次不建模的语法就要求确认：命令替换 `$(...)` 和反引号、圆括号和花括号、bash 的 heredoc（`<<`）、PowerShell 的 here-string（`@'`、`@"`）、块注释 `<#`、停止解析符 `--%`、词中间的 `#`。命令里有控制字符也要确认。
3. **切段**：在 `;`、`&&`、`||`、换行、单独的 `&` 处切开，再按管道 `|` 切成若干阶段。每一段的每个阶段都必须只读。切分只看引号外的字符，所以 `echo "a;b"` 不会被切开。
4. **重定向**：`>`、`>>`、`2>`、`*>`、`&>` 这类，目标只要不是 `/dev/null`、`$null`、`&1`、`&2`，就算写。
5. **命令名**：按 shell 的方式拼出命令名，去掉引号和转义，所以 `gi"t" push` 认作 `git push`。命令名必须在下面的只读白名单里，并且只能由字母、数字和 `_./+-` 组成。`rm`、`mv`、`cp`、`sed`、`tee`、`chmod` 这类一律算写。`sudo` 也不在名单里，所以带 `sudo` 的命令一律要确认，`sudo cat a` 不会因为 `cat` 只读就自动执行。
6. **参数**：白名单里有些命令带上特定参数就会写文件、执行别的程序或求值代码，这些组合要确认：

| 命令 | 怎样才算只读 |
| --- | --- |
| `git` | 子命令只能是 `status`、`diff`、`log`、`show`、`branch`，且不带 `--output`。子命令前面不能有全局选项：`-c` 能临时改配置去执行程序，所以 `-c`、`-C`、`--no-pager` 都要确认。`git branch` 只能带列出类参数，带名字就是建分支 |
| `find` | 不带 `-delete`、`-exec`、`-execdir`、`-ok`、`-okdir`、`-fprint`、`-fprint0`、`-fprintf`、`-fls` |
| `sort` | 按 GNU 规则逐个字母解析，不能出现 `-o`（`-bo out.txt` 就是 `-b -o out.txt`），也不带 `--output`、`--compress-program` |
| `tree` | 不带 `-o`、`-R` |
| `uniq` | 最多一个位置参数，第二个就是输出文件 |
| `rg` | 不带 `--pre`、`--hostname-bin`，这两个会执行程序 |
| `file` | 不带 `-C`，它会写 magic 文件 |
| `test` | 不带 `-v`、`-R`。bash 会对变量名里的数组下标求值，下标里的 `$(...)` 会被执行 |
| `printf` | 格式串前面不带 `-v`，连写的 `-vNAME` 也算。理由同上 |
| `curl` | 不带写文件、读配置、上传或发数据的选项（完整清单见表下），方法只能是 GET 或 HEAD |
| `Invoke-WebRequest`、`Invoke-RestMethod`（`iwr`、`irm`） | 不带 `-OutFile`、`-InFile`、`-Body`、`-Form`、`-CustomMethod`、`-Resume`，`-Method` 只能是 GET 或 HEAD。参数缩写按 PowerShell 的唯一前缀规则展开，`–OutFile` 里的长破折号也认 |

curl 要确认的选项：短选项 `-o`、`-O`、`-T`、`-d`、`-F`、`-D`、`-c`、`-K`，连写在 `-sSo` 这种组合里也算；长选项 `--output`、`--output-dir`、`--remote-name`、`--remote-name-all`、`--upload-file`、`--dump-header`、`--cookie-jar`、`--config`、`--trace`、`--trace-ascii`、`--stderr`、`--libcurl`、`--etag-save`、`--hsts`、`--alt-svc`、`--data`、`--data-raw`、`--data-binary`、`--data-urlencode`、`--data-ascii`、`--form`、`--form-string`、`--json`，按 curl 的规则，这些名字的无歧义前缀也算；还有带 `%output{` 的写出格式。

Windows PowerShell 5.1 里 `curl` 是 `Invoke-WebRequest` 的别名，所以 `curl` 两套参数规则都要过。GNU `wget` 不在白名单里，因为它默认就把下载内容写进文件。

<details>
<summary>只读白名单全集</summary>

命令名不区分大小写。

- 通用：`ls`、`pwd`、`cat`、`head`、`tail`、`rg`、`grep`、`find`、`echo`、`printf`、`test`、`[`、`which`、`where`、`type`、`file`、`stat`、`wc`、`sort`、`uniq`、`diff`、`tree`、`basename`、`dirname`、`realpath`、`true`、`false`
- PowerShell：`Get-ChildItem`（`gci`、`dir`）、`Get-Content`（`gc`）、`Get-Item`（`gi`）、`Get-Location`（`gl`）、`Select-String`（`sls`）、`Measure-Object`、`Resolve-Path`、`Split-Path`、`Test-Path`、`Write-Output`、`Write-Host`、`Get-Command`（`gcm`）、`Get-Date`、`Select-Object`、`Where-Object`、`Sort-Object`、`Group-Object`、`Compare-Object`、`Get-FileHash`、`Format-Table`、`Format-List`、`Out-String`、`Out-Host`
- 只换目录：`cd`、`Set-Location`（`sl`）、`Push-Location`、`Pop-Location`、`pushd`、`popd`
- 只发 GET：`curl`、`curl.exe`、`Invoke-WebRequest`（`iwr`）、`Invoke-RestMethod`（`irm`）

`[` 虽然在名单里，但不满足命令名的字符规则，所以 `[ … ]` 实际总要确认。`git` 不在名单里，单独按上表的规则判断。

</details>

**保守的代价。** 有些其实只读的命令也要确认，比如 `Get-ChildItem | Where-Object { $_.Length -gt 1MB }`（脚本块）、`(Get-Content a.txt).Length`（括号）、`ls {a,b}`（花括号展开）、带 `#` 片段的 URL，以及 `npm test` 这类不在白名单里的命令。「允许这一轮」可以把这份代价压在每轮一次点击里；点「只允许一次」则后面仍会再问。

上面每一条规则都有对应的测试，在 `packages/core/tests/policy.test.ts`。白名单本身和这份文档的一致性由 `packages/core/tests/docs.test.ts` 检查。

## 安全模型与已知边界

这套机制是一道确认门，防的是模型莽撞或被误导时不经询问就改东西。它不是沙箱，挡不住一个有意攻击、而你又点了允许的场景。

**它保证的：**

- 文件工具读写不出工作区，写入类工具不碰 `.agent`；换大小写、走目录联接都绕不过去。`write` 的目标若已经是符号链接，写入前拒绝，不跟着链接写。硬链接认不出来，见 [后续改进](roadmap.md#后续改进)。
- 自动执行的 shell 命令，在上面规则覆盖的范围内，不写文件、不执行别的程序。
- 递归删除整个盘、根目录、用户目录或列出的系统目录，以及格式化或擦除磁盘，点过允许也不执行。`"$DIR/build"`、先 `cd` 再 `rm -rf *`、脚本里的删除，认不出，见上面第 1 步。
- 配置里的 `apiKey` 不由 runtime 写进会话日志（`llm_request` 只记模型名、条数、字数、图片张数和 `context_id`）。

**它挡不住的：**

- **点过允许之后**，命令以你的用户权限运行，可以写工作区外，也可以改 `.agent` 和技能目录。`run_skill_script` 同样如此。
- **只读命令不限路径。** 自动放行的 `cat`、`Get-Content` 能读你能读的任何文件，包括 `~/.long-task-agent/config.json` 里的 API key。读出的内容会写进 `messages.jsonl`、`trace.jsonl`、`context.jsonl`。
- **PowerShell 的「读」不止于文件。** 经 provider，`Get-ChildItem env:` 能列出全部环境变量，`Get-Content env:OPENAI_API_KEY` 能读出单个变量，`Get-ChildItem HKCU:\` 能读注册表，这些都自动执行。shell 继承了应用进程的环境变量，所以放在环境变量里的密钥同样读得到。
- **UNC 路径会连外部主机。** 在 Windows 上，读命令里的 `\\host\share` 会去连接那台主机，连接时可能把你的 NTLM 凭据哈希发过去。
- **GET 请求自动放行，所以数据可以经 URL 带出去。** 模型读到的内容可以拼进 `curl https://…?q=…` 发出，不弹确认。网页内容里的提示注入可能诱导模型这样做。
- **同一工作区的会话共用目录。** `read` 读得到 `.agent` 里其他会话的记录。
- **`.agent` 明文保存文件内容、命令输出和图片。** 代码不会替你把它加进 `.gitignore`。
- **子代理的工具调用不经过分级和许可门**，只靠类型自带的工具子集和 `output_dir` 限制。`worker` 的启动本身要确认。
- **git 会按本地配置运行程序。** `git status`、`diff`、`log`、`show` 可能按 `.git/config` 调用 pager、外部 diff 或 fsmonitor；而这一轮早先放行的写入，可能已经改过 `.git/config`。
- **网关的错误正文原样落盘。** 有的服务商会在错误信息里回显打了码的 key。

尚未覆盖的边界和后续计划列在 [路线图](roadmap.md#后续改进)。
