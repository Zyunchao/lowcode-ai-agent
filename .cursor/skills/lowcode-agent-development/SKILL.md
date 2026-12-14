---
name: lowcode-agent-development
description: 开发或修改低代码 Agent 的 Host 工具、树外插件、画布授权、结构化澄清、浏览器协议和 canvasAgent 执行器。仅改 Gateway Intent 或普通设计器插件时不触发。
---

# 接入画布工具

路径相对工作区根。先读 lowcode-ai-agent/AGENTS.md 和当前阶段的 Plan 35。沿同类能力查清实际调用链，区分计划中的能力与已注册工具。

## 按变更定位

| 改动 | 实现入口 |
|---|---|
| 请求、目标、结果和浏览器 API | lowcode-ai-agent/src/canvas-contract.ts、src/browser/api.d.ts |
| 工具注册、输入与授权关联 | lowcode-ai-agent/src/lowcode-plugin/index.ts、cards.ts、write-intent.ts |
| 客户端收发与绑定 | lowcode-ai-agent/src/browser/client.ts、设计器 main/src/ai/canvasAgent/editorSession.ts |
| 写入前校验、执行、回读 | lowcode-monorepo/main/src/ai/canvasAgent/execution.ts 和同级能力文件 |
| 用户交互 | 设计器 main/src/plugins/plugin-ai-chat/components/canvas-agent-panel/ |

1. 先从当前页面可读目录确定合法目标、参数来源、最小写入范围和成功回读字段。复用已有工具与平台 Manager。领域含义由模型结合原话判断，执行端只验证可证明的约束。
2. 检查工具注册、输入解析、Host 审查和浏览器执行是否指向同一个目标。普通 submit 回执不授予权限。lowcode_request_write 的 executeNow 仅申请审查。核对 requestId、卡片、文档与授权范围，禁止用最新授权替换原调用关联。PAGE 本地目录和已有绑定覆盖各走专用交互。
3. 执行后回读真实 ID、实际变更和未完成部分。停止或切换文档后不得继续原写入。断线且结果未知时按 Plan 35 §5.2 恢复，不重放。
4. 修改契约或浏览器 API 后，在工作区根运行以下命令。先检查生成目标有无独立改动。不要直接编辑生成声明。浏览器实现变动时另运行 `bash lowcode-ai-agent/build-browser.sh`。

```sh
node lowcode-monorepo/scripts/sync-canvas-agent-types.mjs
node lowcode-monorepo/scripts/sync-canvas-agent-types.mjs --check
```

按 lowcode-agent-acceptance 验证变更。至少覆盖对应成功路径和最接近的拒绝路径，例如同一目标的咨询与写入、范围内操作与越界操作。
