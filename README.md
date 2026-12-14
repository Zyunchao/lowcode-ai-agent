阶段 A 验证契约在 [src/stage-a.ts](src/stage-a.ts)。设计器直接消费 `lowcode-ai-agent/stage-a` 的类型，或将该源文件配置成构建别名。浏览器层无需 React、Cordis 或 dsh 的 Node 模块来消费这些类型。

候选入口是 dsh Remote mux 上的 `lowcode/editor`，以 `{ binding: EditorBinding }` 作为打开流的命名参数。同一逻辑流下发命令并接收执行结果。接到 `ready` 后才接纳工具命令。界面按本页绑定和调用 ID 只结算一次。收到 `cancel` 后，中止尚未落地的操作。已经落地时仍返回实际节点 ID，供原调用结算。停止按钮先阻断本地后续写入，再调用 dsh session cancel，等待实际结算。

此契约用于两个实施窗口对接阶段 A 验证，Host 入口和真实编辑器接通情况见实施证据。运行时身份应由 Host 认证产生，`binding` 只是编辑器选择，不是凭据。

本地 Host 入口为 `bash lowcode-ai-agent/tests/start-editor.sh`。先在 Host 终端执行 `export LOWCODE_EDITOR_TOKEN=$(openssl rand -hex 32)`。启动脚本复用相邻 dsh 仓的 CLI、依赖和构建产物，默认使用临时 DSH_HOME 并监听 `127.0.0.1:3087`。使用新建的临时目录运行，因为 `--from-default-profile` 会重建其同名验证 profile。

1. 在隔离浏览器中，通过 dsh 启动日志的本地入口创建会话，取得其 session ID。该内置页面使用 dsh 的本地 owner 凭证。
2. 编辑器连接使用独立的非 owner 测试身份。在编辑器同源代理下为该浏览器设置 `lowcode_probe=<LOWCODE_EDITOR_TOKEN>` Cookie，并确保 WebSocket Upgrade 转发至 Host 的 `/api/remote.mux`。该路由要求浏览器使用该测试身份。如果同一请求还携带 dsh owner Cookie，需由代理或单独的浏览器站点隔离开。不要把测试凭据打进静态构建或 URL。
3. 在 mux 上发送 `{ type: 'open', streamId, endpoint: 'lowcode/editor', payload: { args: { binding } } }`。Host 的 `item.value` 是契约中的下行帧。回传使用 `{ type: 'item', streamId, value: settlement }`。同一 dsh session 只能绑定一个在线编辑器。
4. dsh Agent 工具名为 `lowcode_read_outline` 和 `lowcode_insert_button`。写入必须由真实画布端明确征得用户同意。Host 从执行上下文读取 dsh session 和 callId，等待原编辑器回传，打印结算证据并将成功结果返回模型。

先在两次启动中显式保留同一个临时目录（`export DSH_HOME=$(mktemp -d /tmp/lowcode-editor.XXXXXX)`）。第一次启动后由内置页面创建会话，停止 Host，设置 `export LOWCODE_EDITOR_SESSION_ID=<会话ID>`，原目录重启。Remote Access 使用该 session 作为唯一允许的资源。首次启动未选定 ID 时，验证身份无法打开编辑器流。

在工作区根运行 `bash lowcode-ai-agent/tests/smoke-editor.sh` 可复查非 owner 建连及错误凭据、错误会话和多余 endpoint 的拒绝。代理部署时，保留与浏览器 Origin 一致的 Host，并按 dsh 的 Connection 规则为浏览器可见 authority 配置信任。直接本地测试使用 `127.0.0.1`。

阶段 A 的真实 Chrome 收尾验证从工作区根目录运行。PATH 需选中 Node 24.22.3，本机需安装 Chrome。脚本构建 React 探针，并在独立临时 DSH_HOME 中启动 dsh。测试模型为固定序列，无需 API Key。

```sh
LOWCODE_WEB_FIXTURE=cancel bash lowcode-ai-agent/tests/smoke-web-fixture.sh
LOWCODE_WEB_FIXTURE=question bash lowcode-ai-agent/tests/smoke-web-fixture.sh
```

第一例只从 Host 发出取消，验证同一调用 ID 的 WebSocket 取消、确认按钮禁用及草稿为空。第二例等待 timed ask 进入 continued，以受限身份回答并验证下一次模型请求实际包含答复。夹具 profile 禁用会额外调用模型的标题生成，并替换 standard preset 的工具组合。

## Web 服务启动

使用 Node 24.22.3。在 `lowcode-ai-agent` 目录首次配置时，若还没有 `.env.local`，运行 `cp .env.example .env.local`。在文件中填入平台 API Origin（本机可从设计器 `main/.env.local` 的 `VITE_REQ_BASE_URL` 核对）与自己的 `DEEPSEEK_API_KEY`。本地文件已忽略。调用环境优先于 `.env.local`，后者优先于 `.env`。

日常启动只需一条命令，默认监听 `127.0.0.1:3087`，不自动打开浏览器：

```sh
npm start
```

从工作区根可用 `npm --prefix lowcode-ai-agent start`。如需自定义 Host 参数，使用 `bash lowcode-ai-agent/start.sh -- --port 3090 --no-open`。浏览器 ESM 已存在时直接使用，首次缺少产物或修改浏览器 Client 后才从工作区根执行 `bash lowcode-ai-agent/build-browser.sh`。

平台 API Origin 必须能访问现有 `GET /kinso-auth-webmvc-login-server/info/userInfo`。服务转发设计器当前 Bearer，使用返回的 `data.account.userId`、`instituId` 核实登录主体。所有现有 Web 设计器已登录用户可创建 Agent 会话。应用、版本、页面仅用于绑定当前编辑器。首批接受 `profile: 'PC'`，包括已激活 PC 的 BOTH 页面。模型 Key 只注入 Host 进程环境，请勿加入设计器环境或开启 shell xtrace。持久 `DSH_HOME` 保留 dsh 会话和主体与目标绑定。实际 HTTPS 代理设置 `LOWCODE_SECURE_COOKIE=1`。

正式设计器开发联验从 `lowcode-monorepo/main` 运行：

```sh
LOWCODE_AGENT_HOST=http://127.0.0.1:3087 \
  LOWCODE_AGENT_BROWSER_BUNDLE="$PWD/../../lowcode-ai-agent/dist/browser-client.js" \
  ../node_modules/.bin/vite --host 127.0.0.1 --port 5595 --strictPort
```

部署服务名为 `lowcode-ai-agent-server`。设计器在同域访问 `/lowcode-ai-agent-server/api/`。本地 Vite 与生产反代均去掉 `/lowcode-ai-agent-server` 后转发给 Agent 的 `/api/`，保留查询参数及浏览器可见 Host，并支持 WebSocket Upgrade。将响应 Cookie 的 `Path=/api` 改写为 `Path=/lowcode-ai-agent-server/api`。对非回环部署 authority，按 dsh 要求配置 `--trusted-host`。

浏览器通过 `POST /lowcode-ai-agent-server/api/lowcode/session` 提交 `{ appId, version, pageId, profile, sessionId? }`，取得 `sessionId` 和独立的 HttpOnly Cookie。浏览器 Client 在 HTTP RPC 与 `/lowcode-ai-agent-server/api/remote.mux` 握手附上 `lowcodeSessionId`，供 Host 选择对应 Cookie。

新会话在首次发送时创建。刷新同一标签页后，设计器用 `sessionStorage` 中的会话 ID 续接，通过服务端归属校验后恢复当前文档的消息列表。低码临时会话在检测到编辑器断开后保留 10 分钟。宽限期内接回会取消清理，超时则释放 Agent 并清理 JSONL 会话目录和平台绑定。可在 Agent 服务的 `.env.local` 用 `LOWCODE_SESSION_GRACE_MS` 配置毫秒数。服务重启后为已有的临时会话重新计算宽限期。

用 Node 24.22.3 从工作区根运行 `node lowcode-ai-agent/tests/service-smoke.mjs`，设置 `LOWCODE_SMOKE_WRITE=1` 验证写入与停止。夹具使用真实 dsh Web Host 和替身平台身份、模型及编辑器，默认端口 3109，可由 `LOWCODE_SMOKE_PORT` 指定。

## 阶段 D Host 控制通路

普通输入只提交 `lowcode/submit({ sessionId, editorId, input: { text } })`。Host 拒绝旧授权字段，接纳回执为 `{ accepted, requestId }`。普通修改的直写提案由独立、无工具的模型请求核对用户原话和范围，核对通过后由 Host 发出匹配该请求标识的授权帧，无法确定时可经确认卡授权。咨询保持只读。

画布写入前由模型调用低码 `lowcode_request_write` 提交结构化提案（`proposalJson = { summary, scope, executeNow?, questions? }`）。需要用户确认时，Host 经 `lowcode/editor` 流发布 `confirmation` 卡；缺关键参数时同一提案的 `questions` 承载问题（用于填充 `designValueAdd.payloadJson` 且允许自由输入的问题必须声明 `payloadType:'string'|'json'`。文本用 `string`，数字、布尔等 JSON 值用 `json`。仅提供选项时使用 JSON 机器值），`scope.designValueAdd.target`/`.payloadJson` 可用 `{ "$answer": "<questionId>" }` 占位，用户答复即确认并启动执行。纯咨询用 `lowcode_ask_clarification` 发 `clarification` 卡，只继续只读，不产生写入授权。卡片均立即返回待用户处理，不挂起原轮次。

答复统一走 `lowcode/reply({ sessionId, editorId, input: { cardId, answers?, confirm? } })`，回执 `{ cardId, decision: 'clarification'|'confirmed'|'resume', authorization?: { authorizationId, scope } }`；回执是浏览器启用授权的唯一依据（占位在答复时替换为最终 `scope` 并重新校验）。回执 scope 会把本次确认范围内已实际落地的新增节点补入 `editNodeIds`，供浏览器按回执核对同一节点。一次成功答复消费并关闭卡片；重复/失效/他人/其他编辑器答复拒绝且不触发续步。dsh 原生 `ask_user_question` 已从画布工具目录移除，`userQuestions/answer` 不接受画布写确认；工具目录同时移除 `lowcode_create_state`，一级状态新增统一走 `lowcode_add_design_value` 的 `create_state`（成功结算的实际 stateKey 登记到当前授权后 `lowcode_bind_state_set` 才可引用）。已有页面方法的事件绑定使用 `lowcode_bind_page_method`：先读取页面方法目录与参数签名，写入前经 `lowcode_request_write` 提案，`CanvasWriteScope.pageMethodBinding` 精确表达目标与参数。PAGE 挂载由模型在对话内调用 `lowcode_request_page_mount({ description })` 发起，Host 发布 `kind:'mount'` 卡片；用户在卡片内复用设计器目录本地选择后，浏览器调用 `lowcode/mountTarget({ cardId, parentId, tableName, fieldName, label? })`，Host 校验卡片与三元组、关闭卡片并在 queue 续步前登记 `pageObjectMount` 授权（回执 `{ cardId, authorization }`），续步只允许无参数 `lowcode_mount_page_object({})`；取消卡片用 `lowcode/dismissCard({ cardId })`，关门卡后只读续步。

停止使用 `lowcode/stop({ sessionId, editorId })`：先关闭卡片、撤销当前授权（保留 `memory.confirmed` 供同范围续步）、清空旧 inbox，再取消并等待结算。结果未确认时 Host 暂停写入；原标签页重连同一会话与文档后，流补发 unknown 结算并发布 `resume` 卡，只有该卡确认后的续步可写，普通原话提交和旧字段不能解冻。resume/确认答复在续步入队失败时会回滚：撤销授权、恢复同一 cardId 的卡片并重发、回滚 resumed 标记与既有确认快照，unknown 闸门保持，只有同一卡有效重试成功才解除并 prune。

定序夹具类型见 `tests/service-smoke.mjs`、`tests/service-model-fixture.mjs`、`tests/core-model-fixture.mjs`。Node 24.22.3 下：

```sh
LOWCODE_SMOKE_PORT=3191 node lowcode-ai-agent/tests/service-smoke.mjs                     # 只读咨询
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=write node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=single-card node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=clarify node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=stop node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=adjust node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=disconnect node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=bind-method node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=bind-method-consult node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=mount-card node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=mount-cancel node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=mount-consult node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=consult-read-only node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=resume-enqueue-fail node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=continuation-explicit node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_SCENARIO=continuation-explicit-out-of-scope node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_COMBINED_FIXTURE=state node lowcode-ai-agent/tests/service-smoke.mjs              # 既有能力回归
```

真实模型启动路径（不加载定序夹具，模型读 `.env.local` 的真实 DeepSeek，本地 platform fixture 提供登录接口）：

```sh
LOWCODE_SMOKE_PORT=3191 node lowcode-ai-agent/tests/real-model-smoke.mjs
LOWCODE_SMOKE_PORT=3191 LOWCODE_REAL_CARD=1 node lowcode-ai-agent/tests/real-model-smoke.mjs   # 真实模型单卡确认
```

## 设计器使用浏览器 Client

先在工作区根执行 `bash lowcode-ai-agent/build-browser.sh`。服务包随后提供 `lowcode-ai-agent/browser-client` 的 ESM 和类型。设计器依赖该服务包，从此入口导入 `createCanvasClient`。生成的 ESM 可独立使用，设计器构建无需 dsh 源码别名。

设计器调用 `createCanvasClient({ baseUrl: '/lowcode-ai-agent-server/' }).connect(options)` 完成平台准入与会话流连接。选项包含当前 `target`、平台 `token`、`editorId`、可选的 `sessionId`、用于关闭连接的 `signal`、`onEditorFrame`、`onSessionEvent` 和 `onDisconnect`。连接返回 `{ sessionId, send, submit, reply, mountTarget, dismissCard, stop }`：卡片与 `card-closed`、`call`、`settlement` 经 `onEditorFrame` 下发；写调用在本端 submit/reply/mountTarget 回执在途时延迟，供侧栏先取得授权回执；停止或断线时为本端已展示卡片补发 `card-closed`。`mountTarget({ cardId, parentId, tableName, fieldName, label? })` 用于在 `kind:'mount'` 卡片内提交本地选择并取得授权回执；`dismissCard({ cardId })` 取消待答卡片。

用 Node 24.22.3 构建后，在工作区根运行 `LOWCODE_SMOKE_PORT=3191 LOWCODE_SMOKE_BROWSER=1 node lowcode-ai-agent/tests/service-smoke.mjs`。该测试用 Chrome 从真实 dsh Host 加载静态产物并与 Host 通信，覆盖卡片确认、回执授权、写调用门控、follow、停止关闭卡片与原生问答退役；平台与模型仍使用隔离夹具。

## 同页真实 Designer 联验

用 Node 24.22.3 构建浏览器 Client。工作区根启动本地夹具，每个用例使用一次新 Host。默认地址是 `http://127.0.0.1:3109`，可使用 `LOWCODE_SMOKE_PORT` 改端口。

```sh
bash lowcode-ai-agent/build-browser.sh
node lowcode-ai-agent/tests/start-combined-fixture.mjs write
```

另开终端进入 `lowcode-monorepo/main`，启动设计器代理：

```sh
LOWCODE_AGENT_HOST=http://127.0.0.1:3109 \
  LOWCODE_AGENT_BROWSER_BUNDLE="$PWD/../../lowcode-ai-agent/dist/browser-client.js" \
  ../node_modules/.bin/vite --host 127.0.0.1 --port 5595 --strictPort
```

从工作区根运行 Chrome 验证。若设计器改了端口，设置 `PLAN35_CANVAS` 为相应 Origin。设计器侧驱动需消费卡片并应答：写用例的模型夹具先发 `confirmation` 卡，驱动确认后才下发写调用；`mount-card` 用例模型先发 `kind:'mount'` 卡，驱动在卡片内本地选择后调用 `connection.mountTarget({ cardId, parentId, tableName, fieldName })`。

```sh
node lowcode-monorepo/main/tests/browser/plan35-client/combined-canvas.mjs write
```

咨询用例把 Host 和 Chrome 命令的 `write` 都换成 `consult`；`card-summary-mismatch` 场景的 confirmation 卡 summary 与 scope 实际目标故意不一致，用于断言 UI 展示结构化 scope 而非 summary。Host 断言实际大纲和工具结算；写入用例把 Designer 返回的节点 ID 用于第二次工具调用，咨询用例主动尝试一次写入并断言 Host 返回 blocked。Chrome 另行核对真实草稿与停止结果。

停止调整与断线恢复可把同页组合 Host 的参数换为 `adjust` 或 `disconnect`。每个用例单独启动 Host。夹具首轮都会读取 `fixture-root` 并使用真实 Designer 返回的新增 ID。两例恢复后均先重新读取当前大纲，再将该节点的文案改为「调整后」。

- 停止后在对话里直接提出调整。Agent 用当前画布事实提出这次改动的确认卡，确认后绑定新的写入轮次。
- `disconnect` 等到 `combined-inflight-set` 后切断连接，并阻止该调用结果到达 Host。用原 sessionId 重连后，应看到原调用的 unknown 结算与新的 `resume` 卡；明确确认以现状继续以前，写入保持暂停。

仅复跑 Host 的实际 dsh 与 WebSocket 夹具，可在工作区根分别运行：

```sh
LOWCODE_COMBINED_FIXTURE=adjust node lowcode-ai-agent/tests/service-smoke.mjs
LOWCODE_COMBINED_FIXTURE=disconnect node lowcode-ai-agent/tests/service-smoke.mjs
```

阶段 E 的状态回归使用 `LOWCODE_COMBINED_FIXTURE=state node lowcode-ai-agent/tests/service-smoke.mjs`，咨询回归换为 `state-consult`。真实 Designer 的 Chrome 驱动从工作区根运行 `bash lowcode-monorepo/main/tests/browser/plan35-client/combined-canvas.sh state` 或 `state-consult`。Host 默认使用测试脚本的回环端口。可通过 `LOWCODE_SMOKE_PORT` 和 `PLAN35_CANVAS_PORT` 指定其它端口。

状态工具只创建用户明确指定的一级状态（统一走 `lowcode_add_design_value` 的 `create_state`，成功结算后登记实际 stateKey），然后在同一授权新增的按钮空事件上绑定现有 `state.set`。新增节点、已创建状态与实际事件流 ID 分别由编辑器结算。页面状态是否已经存在、事件是否为空由当前 Designer 文档检查。

已有页面方法的事件绑定：模型先调用 `lowcode_read_page_context` 读取 `methods[{key,label,params}]`，按用户明确目标选择已有方法与实参；随后 `lowcode_request_write` 提交写入确认，`CanvasWriteScope.pageMethodBinding = { nodeId, event:'onClick', methodKey, paramsJson? }`，`paramsJson` 为基本 JSON 字面量数组字符串（省略表示无参数）。成功结算为 `{ status:'applied', nodeId, event, methodKey, paramsJson?, flowId }`。Host 只校验形状、授权范围与一次性绑定：目标节点须在 `editNodeIds`，或属于本确认范围已实际落地的新增按钮（`editAddedNodes` 且授权事实中存在该节点）；仅有 `editAddedNodes` 而无实际落地节点不放行；方法/参数是否存在由浏览器按当前文档目录核对。新增按钮与方法绑定通常分两段确认：先确认新增按钮，再以真实返回节点 ID 确认绑定。复跑入口 `LOWCODE_SMOKE_SCENARIO=bind-method`（咨询 `bind-method-consult`），组合 Host 场景同名。

阶段 E 的已有 PAGE 对象挂载（对话内发起 + 卡片本地确认）：用户要求挂载时模型调用 `lowcode_request_page_mount({ description })` 发布 `kind:'mount'` 卡片（summary 为中性描述）；用户在卡片内复用设计器目录选择对象/字段/容器，浏览器把 `{ cardId, parentId, tableName, fieldName, label? }` 交给 Host。Host 校验卡片归属与待答状态、三元组合法后消费并关闭卡片，构造 `pageObjectMount` scope 并在 queue 续步前登记授权，回执 `{ cardId, authorization }`；续步只允许无参数 `lowcode_mount_page_object({})`，内部三元组只走 Host→浏览器，模型只收到中性续步文本与 `{ status }` 结果。成功结算附实际 `nodeId`、`stateKey`。取消卡片走 `lowcode/dismissCard({ cardId })`：关门卡并以只读续步继续，不产生授权、不重试写入。每份授权只有一次挂载下发。绑定编辑器负责从当前文档核对唯一 PAGE 对象与已有字段并执行平台挂载，Host 不执行数据 API。

从工作区根运行 `LOWCODE_SMOKE_SCENARIO=mount-card node lowcode-ai-agent/tests/service-smoke.mjs`；取消用例换为 `mount-cancel`，咨询换为 `mount-consult`。真实 Designer 驱动可用 `node lowcode-ai-agent/tests/start-combined-fixture.mjs mount-card`（或 mount-cancel/mount-consult）单独启动测试 Host，目前 Host 回归使用隔离浏览器结算夹具。

PAGE 挂载在模型侧使用无参数 `lowcode_mount_page_object({})`；三元组是浏览器本地选择与授权契约。Host 只从当前授权填入浏览器命令，已选定的挂载轮次会拒绝读大纲。模型在当轮和下一轮只看见挂载状态，侧栏仍收到实际结算。
