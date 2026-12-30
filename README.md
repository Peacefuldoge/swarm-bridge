# Swarm Bridge

从 Codex 调用本机 Antigravity、Codex CLI 或其他 ACP 智能体。可以让多个子项并行工作，等它们全部交付后，再交给指定的父项模型汇总。一个 Node 进程提供 MCP 工具和中文监控页，无需数据库或常驻服务。

[开始使用](#开始使用) · [任务与工作区](#任务与工作区) · [接入其他智能体](docs/guide.md) · [验证记录](docs/verification.md)

![模拟数据下的任务树和交付内容](docs/dashboard.png)

## v0.9.0 联合协作

在三个客户端的前台对话里用自然语言启动或继续开发，Workstation 会请求在原生侧栏打开实时工作台。无需点击链接，不会超时启动系统浏览器。更新到本版时请完整重启客户端刷新工具声明。DeepSeek 需要按下方步骤重新注册一次来安装侧栏插件。

与 [Swarm Workstation](https://github.com/Peacefuldoge/swarm-workstation/tree/release/v0.9.0) 配套使用时，主控和成员在批次内保留各自的 ACP 会话或 Codex app-server 线程。工作台按收件人异步投递，使用 SQLite 保存任务和检查点，支持实时查看、暂停和恢复。原有 Bridge 任务树和 MCP 用法继续可用。

### 从源码安装并启动联合工作台

需要 Git、Node.js 22.16 或以上（含 npm 和内置 node:sqlite）、现代浏览器及所选厂商的客户端。npm ci 按锁文件安装 ACP SDK、MCP Server SDK 和 Zod。文字协作无需 Playwright、Python 或单独的数据库服务。

```sh
git clone --branch release/v0.9.0 https://github.com/Peacefuldoge/swarm-bridge.git
git clone --branch release/v0.9.0 https://github.com/Peacefuldoge/swarm-workstation.git
cd swarm-bridge
npm ci --omit=dev --ignore-scripts
cd ../swarm-workstation
node host/server.mjs
```

Windows 若限制 npm 脚本，请改用 npm.cmd。打开终端打印的私有地址，逐行检测并选择模型、思考强度，填写共同目标。按 Ctrl+C 关闭。两仓库不相邻时，把 SWARM_BRIDGE_HOME 设为 Bridge 仓库绝对路径。

- DeepSeek Harness 需要带 ACP 的客户端。可用 SWARM_DSH_BIN 指定 CLI 的 lib/bin.js。账户登录请选择 deepseek-account 下的模型，deepseek-official 要求 API 密钥。
- Antigravity 需要支持 ACP 的 agy CLI，执行 agy login。Codex 需要支持 codex app-server --stdio 的 CLI，执行 codex login 并启动一次 Codex 生成模型缓存。
- 本机 Qwen 等可设置 SWARM_LOCAL_URL，默认 http://127.0.0.1:11434/v1。需要兼容 /models 和 /chat/completions。

### 新机器注册原生对话

完成上方安装并打开过相应桌面客户端后，在 Workstation 目录运行以下命令。原生模式可跳过上方的 `node host/server.mjs`。将 $projects 指向已存在、只含可信项目的开发目录。按需选择客户端，每个客户端注册一次。先保存工作并关闭要更新的客户端。

```powershell
$projects = Join-Path $HOME 'Work'
node host/chat.mjs deepseek --register --allow-dir "$projects"
node host/chat.mjs antigravity --register --allow-dir "$projects"
node host/chat.mjs codex --register --allow-dir "$projects"
```

重新打开客户端和目标仓库，在新对话里说「用 Workstation 识别当前 Git 项目，只报告基线和可用成员」。然后可说「用 Workstation 启动蜂群开发一个新功能，自己探索并分工，打开内嵌进度，测试和审查后合入专用分支」。不需要任务文件。用户级注册只接受授权目录下的仓库。可重复指定 --allow-dir，或保留 --root 单项目模式。

Bridge 的 `src/native.js` 提供 swarm_explore、swarm_start、swarm_status、swarm_resume、swarm_panel。主控可以使用 MCP 工作区或传入当前对话的项目路径。启动与续作返回 `panelAction` 和临时只读地址。Codex 和 Antigravity 主控调用内置浏览器，DeepSeek 的注册命令会把 Workstation 仓库中的本地插件链接到 desktop 配置，插件直接展开当前会话的侧栏。请保留本地仓库并完全退出再重新打开 DeepSeek Harness。

原生浏览器受客户端权限控制，后台对话可能排队。通过 `swarm_status.panel` 核对可见渲染的批次、阶段和事件数。关闭后可请求 `swarm_panel` 的 side 视图重开。支持 MCP Apps 的客户端也可按需请求 inline 视图。请勿转发本地地址。

[新机器完整安装与故障排查](https://github.com/Peacefuldoge/swarm-workstation/tree/release/v0.9.0) · [桌面实测](https://github.com/Peacefuldoge/swarm-workstation/blob/release/v0.9.0/docs/validation-v0.9.md)

### v0.9.0 自主规划和代码交付

在 Workstation 根目录选择一位主控。文字协作可运行 `node host/server.mjs --lead deepseek`、`node host/server.mjs --lead antigravity` 或 `node host/server.mjs --lead codex`。Workstation 管理客户端、调度和 SQLite。代码示例使用三个已登录的客户端、Python 3.10+、已配置提交身份的 Git 和 Node.js（推荐 26），会消耗模型额度。以下命令以旧版工作台为开发目标。

```sh
git clone --branch release/v0.3.0 https://github.com/Peacefuldoge/swarm-workstation.git ../validator-demo
node host/server.mjs --code examples/validate-metrics.json ../validator-demo --lead deepseek --max-members 3
```

- 主控从授权路径选择源码，确定 1–8 名成员及依赖图。示例要求至少两名成员。改用另两位主控时，将 deepseek 换成 antigravity 或 codex。页面确认后才执行。
- Bridge 的 src/delivery.js 固定 Git 基线，检查文件所有权、独立工作树和提交。src/runners.js 自动选择 Node、Python unittest 或 Cargo 离线测试。可用 SWARM_PYTHON 和 SWARM_CARGO 指定程序路径。Rust 还需要编译器、链接器与缓存好的依赖。生成的代码和构建脚本会在本机运行，请使用可信仓库及隔离环境。
- 测试或审查未通过时按文件返工。仅将通过两项检查的同一提交快进合入专用集成分支。原分支保持不变，不自动推送。
- 终端可改用 `node host/code.mjs --apply examples/validate-metrics.json ../validator-demo --pause-after work`，关闭工作台服务后通过 `node host/code.mjs --resume TASK_ID` 续作。保留原数据库、仓库和工作树。详情见[计划与续作](https://github.com/Peacefuldoge/swarm-workstation/tree/release/v0.9.0/host)。普通 serve、mcp 和 run 继续使用原有任务树规则。

### 统一历史记录

联合工作台默认将明文任务、消息和报告写入工作台仓库的 .swarm-local/tasks.sqlite。只允许一个工作台调度同一个库。暂停或重启后需手动继续，已确认的交付不会重跑，未确认的请求可能重复计费。恢复会建立新会话。

独立 Bridge 的 serve、mcp、run 进程默认不归档。要将公开视图放进同一历史列表，在启动这些进程前配置 SWARM_DB，使用与工作台相同的绝对路径。例如在 Bridge 根目录下用 PowerShell 执行以下命令。

```powershell
$env:SWARM_DB = Join-Path (Resolve-Path ../swarm-workstation) '.swarm-local/tasks.sqlite'
node bin/bridge.js serve
```

独立任务的历史记录仅包含公开标题、成员关系和状态摘要，不写入原始提示词、审批句柄和模型输出。该快照只供回放，不能恢复原进程。请保护数据库和本地访问地址。[工作台配置与联调测试](https://github.com/Peacefuldoge/swarm-workstation/tree/release/v0.9.0/host)

任务节点可指定 effort。ACP 按指定模型的 thought_level 或 reasoning_effort 选项校验，Codex CLI 传入 model_reasoning_effort。未指定时保留客户端默认值。

## 开始使用

### 全局 Skill

在任意目标项目的新本地对话中输入 `$swarm-bridge`。它先检查两个客户端，打开本次会话的控制台和只读蜂群工作台。单独调用会进入待命状态，不调用模型。附上任务即可开始协作。

```text
$swarm-bridge 让 Antigravity 原生蜂群检查解析器，让 Codex 检查错误处理。各自在独立工作树中修改代码并运行相关测试，最后汇报结果，不合并。
```

**新机器安装**需要 Node.js 22.16+、Git 和 Codex CLI。先安装并登录 Codex 和 Antigravity CLI（`agy`），在可信的长期目录运行以下命令。

```sh
git clone --branch release/v0.9.0 https://github.com/Peacefuldoge/swarm-bridge.git
cd swarm-bridge
npm ci --omit=dev --ignore-scripts
npm run install:skill
node bin/bridge.js doctor
```

已有本仓库时从安装依赖开始。在 Windows PowerShell 中如 npm 脚本受限，使用 `npm.cmd`。完成后在目标项目新开本地 Codex 对话。也可以让另一台机器上的 Codex 执行安装。

> 请从 https://github.com/Peacefuldoge/swarm-bridge 安装全局 swarm-bridge Skill 和 MCP，按 README 执行 install:skill，检查两个客户端及工作台，保留现有配置，不派发任务。

- [技能源码](skills/swarm-bridge/SKILL.md)位于 `skills/swarm-bridge`。安装命令复制技能到 `$CODEX_HOME/skills`（默认 `~/.codex/skills`），注册缺失的 stdio MCP，保留匹配的登记。已有其他同名注册或手动编辑的技能时停止并提示。仅使用 Skill Installer 复制技能的方式需要自行准备 MCP 和工作台。
- 优先复用本机工作台。缺少时从 [swarm-workstation v0.1.0](https://github.com/Peacefuldoge/swarm-workstation/tree/v0.1.0) 获取并校验三个静态文件，保存在仓库的 `.runtime/workstation`。不会安装或修改 `native-swarm`。
- **更新**时在保留的仓库中依次运行 `git pull --ff-only`、`npm ci --omit=dev --ignore-scripts`、`npm run install:skill`。MCP 使用仓库绝对路径，保留该目录。卸载时移走技能目录，若不再使用 MCP，再运行 `codex mcp remove swarm-bridge`。

### 其他启动方式

**已经配置 MCP 的电脑**，在目标项目新开一个本地 Codex 对话，先试这一句。

> 请用 swarm-bridge 的 bridge_status 核对当前目录，打开它返回的本机控制台。只检查连接，先不要发任务。

确认项目正确后，可以直接说：

> 用 swarm-bridge 在两个临时空目录并行派活。让 Antigravity 算 11+17，让 Codex 算 3×7。由 Codex 父任务读取两项结果并求和。全程不读项目文件，完成后告诉我结果和各项状态。

预期两项分别返回 28、21，父项返回 49。以上会调用真实模型。允许启动任务的请求需要按 Codex 客户端提示处理。只读或非交互式宿主可能拒绝启动，仍可查看状态。

**Windows 用户**也可直接双击 [demo.cmd](demo.cmd) 体验离线演示。要运行真实任务，双击 [start.cmd](start.cmd) 或将目标项目文件夹拖到该文件上。直接双击时以本仓库为工作区。关闭控制台窗口前先结束任务，正常退出用 Ctrl+C。

**从源码安装**需要 Node.js 22.16 或更高版本。Git 用于创建独立工作树。运行前请确认项目和各个客户端的本地配置可信。

```powershell
npm ci --omit=dev --ignore-scripts
node bin/bridge.js doctor
node bin/bridge.js demo --open
```

- [Antigravity CLI](https://antigravity.google/docs/getting-started/?platform=windows) 需单独登录。运行 `agy login` 或使用 [登录入口](login-antigravity.cmd)。只装桌面版不一定有 `agy`。Windows 也能直接使用 `.runtime\agy.exe`。
- [Codex CLI](https://learn.chatgpt.com/docs/cli) 需完成 `codex login`。Windows 还会尝试检测本机应用包中的 CLI。
- `node bin/bridge.js doctor --probe` 会在工作目录创建并关闭 ACP 测试会话，列出实际模型和 `/swarm` 能力，不发送任务。客户端可能生成自己的配置或日志目录。
- `node bin/bridge.js setup` 输出适合当前安装位置的 PowerShell 注册命令。确认路径后执行一次，在 Codex 中新开对话。已注册的机器无需重复操作。配置方式见 [OpenAI MCP 文档](https://learn.chatgpt.com/docs/extend/mcp)。

**本机 MCP 采用绝对路径**。移动项目、切换 Node 安装或删除目录前，请先确认新的入口。移除登记只需 `codex mcp remove swarm-bridge`。这不会删除工作树、登录或项目文件。

## 任务与工作区

| 工作区 | 可见内容及并行规则 |
|---|---|
| 自动选择 | Codex 在项目目录只读。并行分支上的 ACP 任务在有提交的 Git 根目录使用独立工作树，否则排队访问项目。 |
| 项目目录 | 共享当前目录，包含未提交内容。Codex 采用只读沙箱。ACP 按智能体自身权限运行，同一桥接进程把可能写入的访问串行化。 |
| 独立工作树 | 从提交任务时的 HEAD 建立相邻目录与 `swarm/<任务 ID>` 分支，保留产物。Codex 用可写工作区。未提交的本地修改不在新树里。 |
| 临时空目录 | 每项单独创建可写的系统临时目录，不复制项目。适合不依赖文件的并行分析，重要产物及时另存。 |

- **单个任务**可选智能体和模型。留空使用客户端默认模型。
- **并行协作**可启用父项汇总。子项全部成功才会执行父项。没有指定父项智能体时，只在本机整理结果。子项输出会交给所选父项模型，可能跨服务商。代码合并需单独审查和执行。
- **原生蜂群**使用 Google 的 [`/swarm`](https://antigravity.google/docs/swarm/)。每个成员会使用额度。控制台显示协调器的公开消息与工具活动。协调器一轮回复后进入“待确认”，可追问成员进度。确认所有工作完成再点结束。工作台将 ACP 已确认加入的成员绘制在对应协调器下方，支持回放。成员关闭只代表停止活动，交付情况请核对协调器输出。
- **Codex 交付判定**若本轮工具明确失败且没有成功记录，Bridge 会保留输出并标记任务失败，阻止自动汇总。无工具的回答和工具恢复后的回答仍可正常交付。成功状态仅表示执行通过检查，仍需核实内容。
- **取消与重试**会处理整个选中分支。重试保留已成功的子项及已有工作区，重新执行未成功项。取消不撤销已经写入的文件或已消耗的额度。

### 手动指定工作树权限

在「新建任务」中选「独立工作树」，再选「工作树权限」。并行任务的每一项可以单独设置，汇总智能体也有自己的选择。切换工作区或智能体会重置权限选项。

| 选项 | Codex | Antigravity |
|---|---|---|
| 编辑并测试 | 在 `workspace-write` 沙箱里改文件并执行测试，越权操作直接失败 | 用 ACP 的 `auto` 模式编辑并运行客户端判定安全的命令，其他操作仍可能需要审批 |
| 只读检查 | `read-only` 沙箱 | 不提供 |
| 允许编辑 | 不提供 | 用 `accept-edits` 允许工作区文件编辑，命令按客户端策略审批 |
| 按客户端设置询问 | 不提供 | 沿用原来的审批方式 |

Codex 独立工作树默认可编辑，项目目录继续只读。Antigravity 默认按客户端设置询问。只对可信项目选择编辑和测试，测试代码可以执行本机命令。每棵工作树从已提交的 HEAD 建立，修改保留在工作树里，合并由用户决定。

通过 MCP 派活时可说「用 swarm-bridge 分别在独立工作树中调用 Codex 和 Antigravity，两项都设置 `permission: edit-test`。按指定分工修改代码，运行相关测试并报告工作树路径和实际结果。」详见[权限参数](docs/guide.md#按任务授予工作树权限)。

## 两个视图

**Swarm Bridge 控制台**负责新建任务、查看任务树和时间线、单次审批、取消和重试。每个 MCP 进程拥有独立的任务列表。通过 `bridge_status` 打开对应地址。单独运行 `start.cmd` 会打开另一批任务。

**蜂群工作台**可以在同一台电脑上直接复用 `%USERPROFILE%\Work\swarm-workstation` 或已安装的 `native-swarm` 技能。点击控制台右上角入口，打开独立的只读协作图。它使用桥接程序产生的状态、任务标题、原生成员名称与交接摘要，不改动原项目，也不读取 Codex 聊天记录。Codex 原生工作台仍然独立跟踪当前对话的原生成员。

## 使用边界

- 控制台只监听本机随机端口，临时地址包含访问凭据。不要公开地址或转发端口。审批仅在控制台进行，一次授权只适用于一个请求，两分钟无响应会拒绝。超过预览长度的操作无法批准。取消任务或撤回请求会单独记录。
- 未启用归档时，桥接进程在内存保留本次任务，退出后任务和事件记录消失，Git 工作树及厂商自身记录可能保留。各会话独立调度，跨窗口并行写入同一项目时请显式选独立工作树。
- 本地运行仍会向对应模型服务商发送任务和必要上下文。常见令牌格式会尝试隐藏，无法保证自动识别所有敏感数据。请避免输入密钥或把私密内容交给未授权的服务商。
- 没有内置模型转发服务或私有接口。Node 直接对接 [ACP v1](https://agentclientprotocol.com/protocol/v1/overview) 和 [Google 官方 ACP](https://antigravity.google/docs/ide/extensions/acp/)。工作目录只决定起始位置，独立工作树和空目录也不能替代操作系统安全隔离。

更完整的命令、第三方 ACP 配置、测试与故障排查见 [使用指南](docs/guide.md)。
