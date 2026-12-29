# 使用指南

## 从 Codex 派活

先在目标仓库新开本地对话。可以直接用下面的提示词，先检查目录，再提交任务。启动需要宿主授权。确认前检查发送给另一家模型的范围。

> 请用 swarm-bridge 的 bridge_status 确认当前项目。在独立工作树让 Antigravity 复核解析逻辑，另让 Codex 在只读项目中推导边界用例。只输出问题和证据，不修改文件。请你亲自检查两份结果并汇报分歧。

> 用 swarm-bridge 给 Antigravity 派一个原生蜂群任务，启用 swarm。只用临时空目录。请两名成员分别计算 7+8 和 3+4，由协调器汇总。显示控制台，等待我确认结束。

第一种安排可让外层 Codex 自己阅读两个子项，避免额外启动一个汇总模型。第二种使用 Google 的协调器，内部成员数由它决定，不计入本地进程级并发限制。普通任务不会自动启用原生蜂群。

| MCP 工具 | 用途 |
|---|---|
| `bridge_status` | 列出项目、可用智能体、根任务和私有控制台地址。可用表示检测到了程序，登录请用 doctor 检查。 |
| `bridge_panel` | 启动或复用本次 MCP 的只读工作台，返回本机私有 `url`。不创建任务，不代替控制台审批。 |
| `bridge_start` | 提交参数 `{ "plan": ... }`，返回根任务 ID 与控制台地址。可从 [示例](../examples/review.json) 取 plan 内容。 |
| `bridge_read` | 传入 `id`，可选 `waitMs` 为 0–25000。完成、审批、蜂群确认或超时都会返回。超时不会中断执行。每次读取当前节点至多 10000 个字符，按 `nextOffset` 继续。 |
| `bridge_cancel` | 传入 `id`，从指定节点向下停止，不打断同级任务。 |
| `bridge_retry` | 对失败、阻塞或取消的 `id` 原位重试，重新计算受影响的父项。 |
| `bridge_reply` | 向待确认的 Google 蜂群追加普通文字 `prompt`，复用同一 ACP 会话。 |

在 `bridge_read` 的 `nodes` 中查看哪个子项需要处理。按该子项 ID 可以直接读取其输出。若提交后未收到回执，请先检查 `bridge_status`，重复提交会启动新任务。MCP 工具不提供允许审批或替用户确认蜂群完成的操作。

## 按任务授予工作树权限

在 `bridge_start` 的 `plan` 中，给需要写入的节点明确指定 `workspace: "worktree"`。以下为参数示例，请按目标项目调整分工和测试命令。

```json
{
  "plan": {
    "title": "并行修复",
    "children": [
      {
        "title": "适配器",
        "provider": "codex",
        "workspace": "worktree",
        "permission": "edit-test",
        "prompt": "检查 Codex 适配器的异常退出处理，修复发现的问题并运行 node --test test/codex.test.js。"
      },
      {
        "title": "审批",
        "provider": "antigravity",
        "workspace": "worktree",
        "permission": "edit-test",
        "prompt": "检查 ACP 审批处理，补充边界测试并运行 node --test test/acp.test.js。"
      }
    ]
  }
}
```

- `edit-test` 对两个内置客户端可用。Codex 使用工作区写入沙箱，不请求沙箱外执行。Antigravity 使用 `--sandbox` 和会话级 `auto` 模式，由客户端判断哪些命令可以执行。无法切换到指定模式时任务会报错。只有明确要求原生蜂群时才加 `swarm: true`。
- `read-only` 仅供 Codex 使用。`accept-edits` 仅供 Antigravity 使用，适合放行文件编辑、保留命令审批。省略 `permission` 或指定 `default` 沿用原策略。其他工作区请省略此字段。权限不从父项继承，重试沿用原选择并核对路径、仓库和分支。
- 在 Windows 上，Bridge 启动独立 Codex 会话时移除父会话的桌面通信变量，并为 CLI 指定 `windows.sandbox="elevated"` 沙箱后端。工作区写入范围仍由沙箱限制。若本机未配置该后端，请先在 Codex 中完成 Windows 沙箱初始化。Bridge 不更改全局配置或自动批准 ACP 请求。
- 需要安装依赖的项目，请在任务里给出你允许的初始化和测试命令。Git 工作树不复制主目录中被忽略的依赖或未提交内容。网络和安装命令可能受限。工作树隔离文件改动，仍共享 Git 元数据。
- `bridge_read` 的节点包含 `permission`、`cwd`、`branch`。用 `git -C <工作树目录> status --short` 与 `git -C <工作树目录> diff` 核对改动。结果保留在各自工作树里，Bridge 不自动提交或合并。

## 启动与配置

```powershell
node bin/bridge.js doctor
node bin/bridge.js doctor --probe --root "D:\Projects\example"
node bin/bridge.js serve --root "D:\Projects\example" --open
node bin/bridge.js run --root "D:\Projects\example" --plan examples/review.json
```

`run` 在标准输出写最终 JSON，标准错误打印控制台地址。它会真实调用所选模型。需要审批时，在相应网页上操作。`demo` 仅模拟调度。`mcp` 由 Codex 等宿主启动，直接在终端执行会等待 JSON-RPC 输入。

使用 `--config` 指定**明确可信**的本机文件。默认不读取目标仓库里的配置。`examples/config.json` 给出了默认值，以下仅为结构示例，请把路径和参数换成实际第三方智能体的 ACP 入口。

```json
{
  "concurrency": 3,
  "timeoutSec": 1800,
  "panelDirectory": "D:\\Work\\swarm-workstation",
  "agents": {
    "other": {
      "name": "其他智能体",
      "command": "D:\\Tools\\example-agent.exe",
      "args": ["acp"]
    }
  }
}
```

```powershell
node bin/bridge.js doctor --config "D:\Settings\agents.local.json" --probe
node bin/bridge.js setup --config "D:\Settings\agents.local.json"
```

`setup` 只打印注册命令，不写配置。默认跟随 Codex 启动 MCP 时的目录。加 `--root` 会把所有调用固定在该目录。已存在同名登记时先用 `codex mcp get swarm-bridge` 核对。要更换入口，先移除同名登记，再执行新的注册命令并重开对话。

- 可选环境变量 `SWARM_CODEX` 和 `SWARM_AGY` 接受可信的绝对可执行文件路径。Windows 使用原生 `.exe`。JavaScript 入口可以显式指定 `node.exe`，将 JS 文件绝对路径和其他参数放入 `args`。不通过命令解释器执行任意字符串。
- 定义新 provider 后，先完成对应客户端的登录。支持通过 stdio 使用 ACP v1 的智能体。桥接程序不提供文件系统、终端代理或自动 OAuth 流程。智能体必须能自行使用需要的工具。
- 并发可设为 1–12，每次执行的超时可设为 5–86400 秒，包括同一执行中的审批和蜂群确认。等待子任务的父项不占槽位。
- 工作台默认依次寻找当前用户的 `Work/swarm-workstation`、Codex 的 `skills/native-swarm` 和安装器校验后保存的 `.runtime/workstation`。路径可指向仓库、技能目录或 `assets/panel`。缺少资源时只关闭只读视图入口。可在 Bridge 仓库运行 `npm run install:skill` 补齐默认工作台资源。
- 只读工作台使用独立端口，连续十分钟无访问后停止，点入口可重开。关闭只读视图不会停止任务。

## 任务结构和工作树

`title` 最长 80 字符，`prompt` 最长 12000 字符，`model` 最长 120 字符。叶节点必须提供 `provider` 和 `prompt`。可选 `workspace` 的值为 `auto`、`project`、`worktree`、`scratch`。只有 `antigravity` 接受 `swarm: true`，直接写普通任务即可，不要重复输入斜杠命令。

每个父项有两种运行方式。只有 `children` 时按输入顺序收集子项交付，不额外调用模型。还带有 `provider` 和 `prompt` 时，所有子项成功后将各自结果和可用的分支信息附给父项。交接时纯任务组使用嵌套的 `children` 数组，执行节点使用 `result` 字符串。字段先脱敏再编码，每个执行节点单独分配预算，单项最多约 6000 字符，合并给模型的 JSON 预算约 24000 字符。完整的单项文本在控制台最多保留 64000 字符，事件最多保留 180 条。对长结果请让工作者另存文件，并在回报中列出路径。

界面可建立两层任务，MCP 和 JSON 最多四层、同级 12 项、单批 24 个节点。一个进程保留最多 256 个节点。任务树由桥接程序维护。Google 协调器内部的成员不等同于 Codex 原生子会话。工作台从本轮 Antigravity 的 ACP 工具事件读取已完成的 `swarm add` 和 `swarm kill`，将成员挂在协调器下。成员不占 Bridge 槽位，无法通过 Bridge 单独控制。仅记录名称、加入与关闭时间，不传递任务简报、消息正文或原始工具参数。请使用无敏感信息的成员名。每个协调器最多展示 64 次加入记录，重试会保留历史。没有收到关闭事件就结束会话时，显示“结束跟踪”。如果客户端未发送这些事件，工作台只展示已知信息。

工作树创建在仓库同级目录 `<仓库名>.swarm-<任务 ID>`，基准是提交时的 HEAD。系统不会自动合并、提交或清理文件。用 `git worktree list` 定位目录，在对应目录用 `git status --short` 检查新增与改动的文件，用 `git diff` 查看跟踪文件的修改。新文件、未暂存修改不会随着合并空分支转移。请先在对应工作树中审查并提交要保留的内容。

## 常见问题

| 现象 | 如何处理 |
|---|---|
| 新会话看不到工具 | 先运行 `codex mcp get swarm-bridge`。核对 Node 和入口路径，再检查客户端的 MCP 列表并重启会话。 |
| 只读 CLI 能查状态却无法派活 | 该环境可能无法展示工具授权请求。使用支持交互审批的 Codex 客户端，或直接在本机控制台新建任务。 |
| 能找到程序但调用失败 | 在与 MCP 相同的 Windows 用户环境运行 `doctor --probe`。终端沙箱可能无法访问登录存储或网络。 |
| 并行项排队 | 检查并发上限、等待审批的任务和 Git 根目录。纯文字任务可选临时空目录。 |
| 一直在“待确认” | 查看协调器输出，追问是否仍有成员工作。确认交付后手动结束。停止桥接任务只保证向本机进程发出取消，远端工作状态需另行确认。 |
| 看不到刚才的任务 | 独立控制台与每个 MCP 进程是不同实例，使用原会话的 `bridge_status` 地址。进程已退出时内存历史不再可用。 |
| 要查看工具执行详情 | 主控制台只显示公开进度和一次审批所需的部分信息。标题超过 300 字符或详情超过 2000 字符会标记截断并禁用允许按钮。信息不足时请拒绝，回到供应商客户端检查。 |

请把模型输出当作待复核的材料。可信的本机智能体可能读取账户配置、执行项目钩子或复用它已有的权限，桥接程序只能处理对方实际发来的审批请求。不要在不受信任的项目中直接启动智能体。
