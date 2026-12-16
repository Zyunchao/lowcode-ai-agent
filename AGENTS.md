# 低代码 Agent 开发约定

先读工作区根 `../AGENTS.md`，通过 `../.cursor/plans/README.md` 定位 Plan 35。按任务查 §3–4 的边界、§6 对应阶段和 §7 验收。Plan 是目标，已接入能力看当前代码和验收证据。按 §8 串行派工，不改上游 dsh。README 开头的阶段 A 探针只用于复查该阶段。

## 工具与授权

- 工作前读 `.cursor/rules/agent-execution.mdc`。Host 通过树外插件接入 dsh，管理身份、会话、授权与结算。浏览器核对文档和授权范围，设计器依靠已有 Manager、Compiler、Applicator 执行并回读。禁止模型直写 Schema 或使用 Gateway 的 Zod 路由代替工具协议。
- 普通提交回执无授权。Host 审查明确指令后可按当前请求签发限定授权。咨询只读，纯澄清不授予写权限。PAGE 本地选择、覆盖已有绑定及结果未确认的恢复各走对应交互。
- 停止先阻断后续写入，已开始的操作按实结算。不得重放结果未确认的命令。平台身份由 Host 校验，浏览器绑定只选择编辑目标。密钥、Cookie、平台数据不得进入证据、前端包或模型输入。
- 新增工具或修改协议用 `lowcode-agent-development`，联调与验收用 `lowcode-agent-acceptance`，定位跨通道故障用 `lowcode-ai-diagnosis`。在根目录执行技能中的命令，区分定序、真实模型与真实设计器。变更设计器前另读其 AGENTS.md。
