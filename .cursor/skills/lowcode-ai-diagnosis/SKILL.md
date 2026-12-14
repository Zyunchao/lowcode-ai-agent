---
name: lowcode-ai-diagnosis
description: 定位低代码 AI 答非所问、能力未命中、授权卡异常、执行与回读不一致等故障，尤其适合需要区分 Agent、Gateway、应用中心数据对象和函数编辑器路径的排查。普通 Vue 渲染异常用对应渲染器技能。
---

# 定位首次偏差

从实际用户操作和调用记录选一条链路，先读相关项目 AGENTS.md。记录脱敏原话、当前页面与端、预期变化和第一次偏离预期的步骤。

| 可观察入口 | 优先核对 |
|---|---|
| lowcode/submit、lowcode_request_write、canvasAgent | 原话与答复 → 当前能力目录 → 工具提案 → Host 审查与卡片 → 请求或卡片回执 → 文档与范围 → execution.ts → 真实回读 |
| Gateway 画布 Intent | Context 来源和路由 → Intent/Zod → normalize 和依赖闭包 → Applicator 与 Manager |
| 应用中心 manage_data_object | PAGE 范围、来源与删除方式 → 澄清续接 → 本地 normalize/apply → 回调与 loading 复位 |
| /code-chat | 选区与 proposal → this 可访问目录和改写 → 危险 API 校验 → 函数壳与实际替换 |

- 对照当前目录先确认能力是否已接入。工具未出现时区分能力未暴露和模型未选择。出现工具但未执行时区分提案、授权、执行前拒绝与结果未确认。禁止为排查重放未知写入。
- 参数正确但画布错误，追到实际 Manager、目标节点和回读。画布正确但运行异常，再转交 Vue 解析、模拟器或生命周期技能。按调用链修复，避免跨通道修改 Prompt。
- 复现用例保留在测试集。Prompt 或路由有变时同时验正向、负向污染、跨业务泛化和重复运行。报告首个偏差、证据、责任模块和未验证部分。
