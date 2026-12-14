---
name: lowcode-agent-acceptance
description: 联调、复验或记录 Plan 35 低代码 Agent 的 dsh Host、定序模型、真实 DeepSeek、隔离 Designer、侧栏与画布结果。用于选择测试层级和识别验收缺口。
---

# 分层验收低代码 Agent

在工作区根运行。先核对低码 Agent 的 package.json 引擎要求、固定 dsh 的依赖与构建产物。测试使用隔离会话和草稿，检查端口占用。凭据留在本地配置中，记录命令时去掉令牌、Cookie 和私有数据。

## 按要验证的结论选入口

- 契约及局部行为。运行 `node --test lowcode-ai-agent/tests/capabilities.test.ts` 和 `node lowcode-monorepo/scripts/sync-canvas-agent-types.mjs --check`。host-cancel.test.ts 覆盖阶段 A 探针，不能证明当前侧栏已停止。
- 真实 Host 配定序模型、平台和编辑器替身。先查 tests/service-smoke.mjs 的场景分支，例如 `LOWCODE_SMOKE_SCENARIO=consult-read-only node lowcode-ai-agent/tests/service-smoke.mjs`。从平台替身结果不能推断真实画布写入。
- 隔离 Designer。先执行 `bash lowcode-ai-agent/build-browser.sh`，再按设计器 main/tests/browser/plan35-client/combined-canvas.sh 的 case 选择场景。例见下方。ui-* 只验证界面分支。普通定序场景可验证前端与 Host 的协作，无法证明模型理解。
- 真实模型。仅在任务允许真实模型请求且配置可用时运行。tests/real-model-smoke.mjs 使用编辑器替身。需要验证实际落地时选 combined-canvas.sh 支持的 real-* 业务场景，例如 real-named-button。real-server 只启动环境。

```sh
bash lowcode-monorepo/main/tests/browser/plan35-client/combined-canvas.sh state
bash lowcode-monorepo/main/tests/browser/plan35-client/combined-canvas.sh state-consult
```

## 判断结果

对照原话、工具参数、授权范围、实际回执和当前文档回读。咨询检查无写入，停止检查已开始操作的最终结算，恢复检查原授权失效。必要时再验业务渲染器或保存重开。按 Plan 35 §7 和 §10 记录场景、命令、模型来源、环境、真实结果与未验范围。不要把步骤提示当作最终状态，不把隔离草稿当作持久化验证。
