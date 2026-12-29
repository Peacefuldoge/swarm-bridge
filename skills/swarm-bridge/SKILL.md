---
name: swarm-bridge
description: 从 Codex 通过本机 Swarm Bridge MCP 调用 Antigravity 和 Codex CLI，打开与本次派发共享任务的蜂群工作台。用于 $swarm-bridge、跨厂商蜂群、Antigravity 原生蜂群与 Codex 并行、Bridge 任务监控。只要求 Codex 原生协作时使用 native-swarm（若可用）。
---

# Swarm Bridge 跨厂商蜂群

## 接通本次会话

- 单独输入 `$swarm-bridge` 就检查连接并打开工作台，报告当前项目、两端可用性和已有任务，等待具体分工。不要为点亮视图发起示例、重复派发或创建工作树。若用户已给出要执行的任务，接通后直接组织协作。单纯咨询用法时只回答问题。
- 查找 `swarm-bridge` MCP 的 `bridge_status` 和 `bridge_panel`，工具名可能带宿主前缀。先调用 `bridge_status {}`，核对 `project`、`providers`、`roots`。可用仅表示找到程序。项目与目标不符时不要向错误目录派活。
- 在 Codex 桌面使用 `open_in_codex`，以 `target: {type: "browser", url: ...}` 打开 `dashboard` 作为控制台，再调用 `bridge_panel {}` 并将返回的 `url` 在右侧展示，保持工作台在前。尽量复用对应标签。服从用户对界面和浏览器的指定。仅打开本次 MCP 返回的本机回环地址，地址含凭据，不发到聊天、外部服务或任务提示。没有内嵌面板时使用可用的本机浏览器。
- 若 `panelAvailable` 为假，保留控制台并说明缺少工作台资源。旧版工具缺少 `bridge_panel` 时从同一控制台点击「蜂群工作台」。不要另起 serve、demo 或原生会话查看器，它们看不到本次任务。
- 找不到 MCP 时检查 `codex mcp get swarm-bridge`（不要输出环境变量值），已有注册先重新打开本地项目会话。未安装时参照[仓库安装说明](https://github.com/Peacefuldoge/swarm-bridge#开始使用)。不要擅自重配、切换厂商或声称已连接。

## 派发与验收

1. 主对话负责分工和验收。按用户授权、项目约束和可用客户端确定范围。只向各端传递必要上下文，不传密钥。用户只要求查看、已有同一任务在执行或只指定一个厂商时，不额外派活。
2. 跨厂商任务用一次 `bridge_start`，参数为 `{"plan":{"title":"任务名","children":[...]}}`。两个互补子项分别用 `provider` 为 `antigravity` 和 `codex`，每项写明 `title`、`prompt`、`workspace`，明确文件范围、验证方法及交付要求。需要依赖时嵌套 children。无 provider 的父项只收集结果。用户要求 Antigravity 原生蜂群时在其节点设置 `swarm: true`，提示词使用普通文字，交给协调器分工。普通跨厂商并行无需启动额外的原生蜂群。
3. 获准编辑并测试时，从已提交的 Git 根目录为每个执行节点显式设置 `workspace: "worktree"` 和 `permission: "edit-test"`。各树从 HEAD 创建，不含未提交文件或已忽略的依赖，权限不继承。遵守用户指定的更窄权限。Codex 可用 `read-only`，Antigravity 可用 `accept-edits` 或 `default`。只审查时明确禁止修改，Codex 在 project 只读，Antigravity 没有强制只读选项。纯文字任务可用 scratch。非 worktree 省略 permission。无法满足隔离要求时不要降级到共享目录写入。
4. 用返回的 id 调用 `bridge_read`，可设 `waitMs: 25000`。检查 nodes 和每个子项，按 nextOffset 续读。回执不明先查 roots。审批和最终蜂群确认由用户在同一控制台操作，不代点。协调器处于 review 且尚待成员回报时可用 `bridge_reply` 追问。按实际需要使用 `bridge_retry` 或 `bridge_cancel`，避免重复计费。
5. 核对真实产出、各工作树的差异及测试结果，说明未完成项。成员关闭不代表任务通过。按授权整合，不自行提交、推送或删除工作树。
