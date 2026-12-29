# 验证记录

在 Windows x64、Node.js 26.14.0、Git 2.56.1.windows.2 上完成。真实模型联调用临时目录、独立 Git 工作树和公开项目副本。未将账户凭据、CLI 二进制、原始会话日志或本机访问地址加入 Git。

## 真实客户端

| 检查 | 观察结果 |
|---|---|
| Google 客户端 | 官方 Windows x64 发行清单的 SHA-512 与下载一致，Windows 签名有效。官方 Antigravity 1.6.5 完成 ACP 1 初始化、会话创建和关闭，公布了 `swarm` 命令。 |
| 同时运行两个客户端 | 在临时空目录独立调用。Codex 计算 14×6 得到 84，Antigravity 计算 18+27 得到 45。 |
| Google 原生蜂群 | 真实 `/swarm` 协调器创建两名计算成员，先报告正在等待，再返回 15 和 7、总数 22，并报告已关闭蜂群。桥接层进入待确认，测试程序核对输出后结束该会话。 |
| Codex 全局登记 | `codex mcp get swarm-bridge` 显示已启用。另一个项目的只读 Codex 非交互会话调用 `bridge_status` 正确识别该工作目录。该模式没有可用的交互审批，启动操作被拒绝。 |
| 全局 Skill | 在另一个项目启动临时 Codex 会话，`skills/list` 识别为已启用的用户技能。通过同一会话调用 bridge_status 和 bridge_panel，两个页面均可访问，重复打开复用同一视图，未派发任务。 |
| 新机安装模拟 | 在同一台 Windows 电脑使用空白用户目录和独立 CODEX_HOME，首次安装自动登记 MCP、获取并校验工作台，第二次安装保留登记。缺少 agy 时提示安装，工作台仍能访问。 |
| 跨厂商父子任务 | 在独立临时 Git 仓库通过 Codex App Server 的 `mcpServer/tool/call` 调用已登记的 MCP。执行 [示例](../examples/review.json)，Antigravity 在独立工作树返回 28，Codex 返回 21，Codex 父项汇总得到 49。 |
| 独立工作树权限 | Codex 和 Antigravity 各在独立工作树修改同名文件，写入各自标记并执行 `node --test check.test.mjs`。两棵树分别复跑通过。另起 Antigravity 原生蜂群，成员 `runner` 在第三棵树中直接写入并运行同一测试，独立复跑通过。主工作区文件未变。 |
| 工作台 | 已在浏览器检查本机 `swarm-workstation` 面板的连接、任务数据和独立窗口。原工作台仓库无修改。新增原生成员检查使用真实 Antigravity 的 ACP 加入与关闭事件，核对了与 Codex 并行时的两个内部节点及所属协调器。 |

没有对所有第三方 ACP 客户端、非 Windows 系统、Google 各种账户策略逐一做真实调用。模型的执行时间、额度、内部成员数和工具可用性以实际服务为准。自动测试中的审批与拒绝场景使用模拟智能体。

## 复现离线测试

安装测试依赖时保留 devDependencies。常规测试和浏览器测试不向任何模型发请求。

```powershell
npm ci --ignore-scripts
npm test
npm run test:ui
```

58 项自动化测试全部通过。全局技能测试覆盖首次与重复安装、本地改动保护、MCP 登记冲突，以及 stdio 调用 `bridge_panel` 后只读视图与任务列表同步。新增用例覆盖权限组合、工作树重试时的分支检查、客户端沙箱和模式选择、审批截断和边界值、远端撤回和任务取消、JSONL 异常、工具全失败与恢复、父项阻塞、嵌套报告、脱敏和原生成员回放。验证范围包括真实 SDK 与独立 JSON-RPC 对端、Codex JSONL 解析、MCP stdio 启停、HTTP 来源和令牌检查、调度树、取消与重试、单次审批、跨厂商交接、长结果和 Git 工作树。工作树集成测试需要 Git。

浏览器测试使用 Playwright Core 加本机 Chromium 内核浏览器。无法自动定位时设置 `BROWSER_PATH` 为绝对路径。已验证 290–2070 像素间多组窗口宽度、深色模式、并行提交、审批、取消重试、追问与确认、表单草稿、四层任务树和原工作台入口。工作台检查还覆盖 320、540 和 1280 像素宽度下的原生成员归属、点击、状态与回放。没有本机工作台资源时会跳过最后一项。截图由 `node scripts/check-ui.js --preview` 以离线数据生成。

## 复现真实调用

下面的命令会使用账户额度。请从已登录的本机用户环境运行，`--root` 指向你有权发送给所选模型的项目。为了复现工作树隔离，使用已有提交的空白测试仓库。

```powershell
node bin/bridge.js run --root "D:\Projects\empty-check" --plan examples/review.json --open
```

检查根任务和两个子项的 `status`，然后逐项核对文本结果。单看进程退出码或模型宣称完成不足以验收代码修改。
