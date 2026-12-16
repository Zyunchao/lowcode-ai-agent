/** 画布工具的参数定义，由 dsh 生成模型参数校验，浏览器消费同一份类型。 */
export const canvasTools = {
  lowcode_read_materials: {
    description: '查询当前 Web 已加载物料的名称与容器能力；指定 componentName 时返回该物料能否普通新增（canAddNode）、可写属性、选项、具名插槽、声明的样式作用点和可视化事件形参。不返回 snippet、Schema、函数或默认值。查询可用不表示当前写工具已支持全部物料。',
    parameters: { componentName: { type: 'string' } },
  },
  lowcode_bind_event_sequence: {
    description: '给按钮空 onClick 配置单动作、顺序或条件流程。提案 scope.eventSequence 和工具参数相同，已有按钮同时列入 editNodeIds。先读页面目录。动作只允许 {method:"state.set",stateKey,value(非中文字符串)}、{method:"interaction.message",content}、{method:"modal.open"或"modal.close",targetId:本页已绑定布尔状态的TDialog节点ID}、{method:"dom.show"或"dom.hide",targetId:本页普通元素节点ID}、{method:"dom.enable"或"dom.disable",targetId:本页普通按钮节点ID}、{method:"nav.toPage",targetPageId,targetName}（先用 lowcode_read_builtin_actions 指定 namespace 为 nav，照抄 pages 中的 pageId 和 name，不支持外部地址或传参）或数据集动作 {method,targets}。dataSetOpt.reload 刷新查询（canReload=true），dataSetOpt.initCurrent 按缓存初始化单记录并恢复新增状态（canInitCurrent=true，不查询）。targets 是页面目录 dataSets 中具有对应能力的键组成的非空去重数组。仅配置点击事件，不立即执行。非分支的 stepsJson 必须是 JSON 数组字符串。单个动作时数组长度为 1，多个数据集全部放入同一动作的 targets。两步顺序流程要求两个不同动作。条件流程 stepsJson 为 JSON 对象，仅含 methodKey（用户指定的已有零参数、返回布尔值的页面方法）、whenTrue 和 whenFalse（各一个动作，可同类）。只在返回严格布尔值时执行对应动作。禁止提交表达式、脚本或覆盖已有事件。',
    parameters: {
      nodeId: { type: 'string', required: true },
      event: { type: 'string', enum: ['onClick'], required: true },
      stepsJson: { type: 'string', required: true, description: '单个数据集动作也须序列化为单元素数组。仅布尔分支使用对象。' },
    },
  },
  lowcode_read_builtin_actions: {
    description: '查询当前 Web PC 事件流程的内置动作目录。指定 namespace 为 nav 时额外返回可跳转页面 pages。可传命名空间筛选，例如 dataSetOpt。返回动作名、参数提示及 canvasConfigurable。只有 true 的动作已通过画布工具开放配置。本工具只读，不执行动作。',
    parameters: { namespace: { type: 'string' } },
  },
  lowcode_read_page_context: {
    description: '读取当前页面数据对象、状态、DataSet、方法及 Vue 上下文的设计态声明目录，包括 computed、watch、inject、provide 和生命周期。仅返回声明、类型、参数与选项，不读取数据、状态值或源码。',
    parameters: {},
  },
  lowcode_read_outline: { description: '读取当前画布大纲、可识别的属性状态引用 bindings、按钮可换绑的原方法 clickMethodKey 与实时选区 selection。用户说选中的节点或这个节点时，先从 selection 确认实际节点 ID；空选或多选导致目标不明确时先询问。选区用于定位，写入仍需授权。', parameters: {} },
  lowcode_ask_clarification: {
    description: '仅在纯咨询、目标不明或不需要写入画布时，向用户发布结构化澄清卡。写入缺关键参数不要用本工具，改用 lowcode_request_write 的 questions 单卡确认。调用后立即返回待用户处理，不阻塞本轮；用户答复后 Host 以新的一轮继续原待定操作。澄清不产生画布写入授权。',
    parameters: {
      context: {
        type: 'string',
        required: true,
        description: '原待定操作的中性描述（不写内部 ID），用户答复续步时与该答复一起提交给模型。',
      },
      questionsJson: {
        type: 'string',
        required: true,
        description: 'JSON 数组，每项为 { id, text, options?: [{ label, value }], allowCustom?: boolean }。id 与 value 使用英文机器值，text 与 label 面向用户。',
      },
      continueWrite: {
        type: 'boolean',
        description: '仅当当前用户已经要求修改，且目标歧义无法放进写入提案的占位字段时设为 true，答复后可继续原搭建。纯咨询时省略。',
      },
    },
  },
  lowcode_request_write: {
    description: '写入画布前提交结构化范围。用户已明确提出普通设计态修改且参数齐全时，必须在 proposalJson 设置 executeNow: true，收到 authorized 后直接调用写工具并回读。缺参数时在 questions 中提问，用户答复后直接继续。纯咨询不得发起写入。',
    parameters: {
      proposalJson: {
        type: 'string',
        required: true,
        description: 'JSON 对象 { summary, scope, executeNow?: true, questions? }。executeNow 仅用于明确且参数齐全的普通搭建指令。summary 是面向用户的中性中文描述；questions 为缺失的关键参数问题数组（每项 { id, text, options?, allowCustom?, payloadType?: "string"|"json" }；当答复用于填充 designValueAdd.payloadJson 且允许自由输入时，必须声明 payloadType：文本设 "string"，数字/布尔/JSON 设 "json"；仅提供选项时使用 JSON 机器值）。scope 形如 { addParentIds?: string[], editNodeIds?: string[], editAddedNodes?: boolean, designValueAdd?: { op, target, payloadJson(JSON 字符串) }, designFieldUpdate?: { kind, stateKey, path, valueJson(JSON 字符串) }, stateUpdate?: { stateKey, valueJson }, stateChange?: { stateKey, value }, pageMethodBinding?: { nodeId, event: "onClick", methodKey, previousMethodKey?, paramsJson? }, eventSequence?: { nodeId, event: "onClick", stepsJson }, nodeAdd?: { parentId, componentName, slotName? }, nodeLiteral?: { nodeId, prop, valueJson }, nodeAppearance?: { nodeId, kind, key, value, targetId? }, nodeMove?: { nodeId, fromParentId, toParentId, anchorId?, position? }, nodeWrap?: { parentId, componentName, nodeIdsJson }, buttonAdd?: { label?: string }, buttonLabelEdit?: { nodeId, value }, composeAddedRegion?: true, messageOnAddedButton?: true }；包装节点单独使用 nodeWrap，参数与 lowcode_wrap_nodes 一致，逐一明确相邻节点。移动组件单独使用 nodeMove，先读大纲以确定源节点、当前父容器和目的容器。同容器相对排序还需明确锚点 anchorId 和 position。nodeAppearance 与 nodeLiteral 各自单独提交，只填对应动作，禁止附带 editNodeIds、editAddedNodes、addParentIds。用 nodeAppearance 授权样式或状态绑定，字段与 lowcode_set_node_appearance 完全相同。表单整体换绑已有本地单记录 DataSet 时，用 nodeAppearance 的 rebind_form_dataset。明确要克隆到新键并换绑时单独用 clone_form_dataset，必须等待确认。当前键取自大纲表单节点 bindings 的 dataSet 路径，目标键从页面声明目录核对，提案须等待用户确认。普通组件直接属性修改单独使用 nodeLiteral，先读大纲和物料属性，valueJson 是对原始值做 JSON.stringify 后的字符串，文本须保留 JSON 双引号。已有按钮文案继续使用 buttonLabelEdit。普通组件单次新增使用独立 nodeAdd，先查询物料详情确认 canAddNode，再用大纲确认容器。具名插槽还需查询宿主物料，填写准确 slotName；允许以组件替换物料默认占位文案，保留已有子节点，自定义内容不覆盖。同次提案只提交 nodeAdd，不提交 addParentIds 或其他写动作。用户同时指定属性或内联样式时，新增成功后使用返回的真实 nodeId，逐项申请 executeNow 的 nodeLiteral 或 nodeAppearance 并执行。范围必须至少包含一种写入动作。单个普通按钮直写时，addParentIds 只填目标容器，使用 buttonAdd；用户指定文案时必须把原文填进 buttonAdd.label，禁止改用 nodeAdd。新增工具会一次写入文案，不必再调用属性工具。未指定时保留默认文案。designValueAdd.target 与 payloadJson 可用占位对象 { "$answer": "<questionId>" } 引用答复（占位对象直接作为字段值，payloadJson 不要写成转义字符串），其他字段不得用占位。键名与初值都缺少时必须用两个不同的问题 ID，文本初值的独立问题声明 payloadType: "string"。新增一级布尔状态且用户未指定初值时，payloadJson 应引用真和假选项的初值问题。',
      },
    },
  },
  lowcode_request_page_mount: {
    description: '用户要求把已有 PAGE 数据对象及字段挂载到画布时调用：发布挂载卡，请用户在当前设计器目录中本地选择目标。description 只写中性描述，不猜对象、表、字段或容器 ID；调用后立即返回待用户处理，不阻塞本轮。用户在卡片内本地选定后 Host 以新的一轮只允许无参数挂载工具。',
    parameters: {
      description: {
        type: 'string',
        required: true,
        description: '面向用户的中性中文描述，不写内部 ID。',
      },
    },
  },
  lowcode_add_node: {
    description: '在当前 Web 的真实容器或具名插槽下追加一个已有物料组件，并返回实际节点 ID。先读取大纲和物料详情，使用可新增物料的准确 componentName，并在 nodeAdd 写入范围中锁定同一组件与容器。有指定文案的单个按钮使用 buttonAdd 范围，工具新增时一并写入并回读文案。既有区域组合仍用其专用范围。',
    parameters: {
      parentId: { type: 'string', required: true },
      componentName: { type: 'string', required: true },
      slotName: { type: 'string', description: '宿主物料声明的具名插槽。填写时 parentId 为插槽宿主节点 ID。' },
    },
  },
  lowcode_wrap_nodes: {
    description: '把同一普通父容器中至少两个相邻的现有组件包进一个新的 TSpace。先读大纲，nodeIdsJson 为源节点 ID 的 JSON 数组；原有兄弟顺序保持不变。先提交同参数的 nodeWrap 范围。当前仅支持使用 TSpace 包装；用户指定其他包装组件时明确说明限制，未经用户同意不要替换为 TSpace。',
    parameters: {
      parentId: { type: 'string', required: true },
      componentName: { type: 'string', enum: ['TSpace'], required: true },
      nodeIdsJson: { type: 'string', required: true },
    },
  },
  lowcode_move_node: {
    description: '移动现有普通节点，保留 ID 和配置。跨普通容器移动到末尾，省略 anchorId 和 position。同一容器内排序时同时填写锚点和 before 或 after。先读大纲，在 nodeMove 提案中锁定完全相同的节点、容器、锚点与方向。限普通 children 树。',
    parameters: {
      nodeId: { type: 'string', required: true },
      fromParentId: { type: 'string', required: true },
      toParentId: { type: 'string', required: true },
      anchorId: { type: 'string' },
      position: { type: 'string', enum: ['before', 'after'] },
    },
  },
  lowcode_set_node_appearance: {
    description: '为现有普通 Web 组件设置单个行内样式或将属性绑定到已存在的一级字面量状态。style：设置组件行内样式。style_target：只设置物料详情 styleTargets 声明且实际渲染的一个区域，targetId 填声明 ID。page_style：设置当前 Web PC 页面根元素的一项 CSS 声明。page_class_style：为当前页内已有的单个静态组件类名设置一项 CSS 声明，targetId 只填类名，不带点或其他选择器。page_selector_style：用 targetId 指定由静态类名组成的后代或直接子级选择器，例如 .group > .item；多项可用逗号分隔，每项须由已有静态类名及受支持的层级组成；末尾可加一个 hover、focus、focus-visible、focus-within 或 active 交互伪类；不支持其他伪类和属性选择器。页面样式的 nodeId 都填大纲的 Page 根 ID。各样式的 key 都是 camelCase CSS 属性，value 是 CSS 字符串。bind_state：key 是物料属性，value 只填真实状态键（不写表达式），先查页面声明目录。bind_state_path：value 填已有普通对象状态的字段路径，例如 filters.display.title，不带 this，只支持标量字段。bind_dataset_field：先查页面声明目录，value 填已有单记录 DataSet 的 current 标量字段路径，格式为 DataSet键.current.字段名，不带 this。只绑定当前还是字面量的普通组件属性。bind_computed：value 填页面声明目录中已有的只读计算属性名称，当前支持读取一级标量状态的 getter，只写未绑定的属性。replace_state_binding：换绑已有标量状态或单记录 DataSet current 字段引用，先从大纲读取原引用，targetId 填原路径、value 填新路径，均不带 this，必须等待用户确认。clear_state_binding：解除标量状态或单记录 DataSet current 字段绑定，先读取原绑定，targetId 填原状态路径，value 填 JSON.stringify(用户指定的字符串、布尔值或有限数字) 的结果，文本必须保留 JSON 双引号，必须等待用户确认。clone_form_dataset：克隆当前本地单记录表单 DataSet 到未占用的新键并换绑，保留原数据。rebind_form_dataset：将当前 TForm 整体换绑到已存在且兼容的本地单记录 DataSet。key 填 data，targetId 填原 DataSet 键，value 填目标 DataSet 键。必须等待用户确认。组件修改先查宿主物料能力，使用相同 nodeAppearance 提案。保留已有绑定和其他样式。',
    parameters: {
      nodeId: { type: 'string', required: true },
      kind: { type: 'string', enum: ['style', 'style_target', 'page_style', 'page_class_style', 'page_selector_style', 'bind_state', 'bind_state_path', 'bind_dataset_field', 'bind_computed', 'replace_state_binding', 'clear_state_binding', 'rebind_form_dataset', 'clone_form_dataset'], required: true },
      key: { type: 'string', required: true },
      value: { type: 'string', required: true },
      targetId: { type: 'string', description: 'style_target 填物料作用点 ID，page_class_style 填当前页面已有的单个类名，page_selector_style 填受控组合选择器。replace_state_binding 和 clear_state_binding 填原状态路径，rebind_form_dataset 和 clone_form_dataset 填原 DataSet 键。上述操作均必填。' },
    },
  },
  lowcode_set_node_literal: {
    description: '修改现有 Web 普通组件的单个直接字面量属性。读取画布与物料详情后，在 nodeLiteral 提案中锁定相同的目标、属性和值。valueJson 为 JSON 字符串、有限数字或布尔值。已有绑定、样式、事件和插槽不可通过此工具修改。',
    parameters: {
      nodeId: { type: 'string', required: true },
      prop: { type: 'string', required: true },
      valueJson: { type: 'string', required: true },
    },
  },
  lowcode_set_node_prop: {
    description: '修改间距方向、输入框占位文案或按钮文案，使用实际节点 ID。',
    parameters: {
      nodeId: { type: 'string', required: true },
      prop: { type: 'string', enum: ['direction', 'placeholder', 'children'], required: true },
      value: { type: 'string', required: true },
    },
  },
  lowcode_bind_message: {
    description: '为本轮新增按钮的空 onClick 绑定可视化消息提示，内容为字面量。',
    parameters: {
      nodeId: { type: 'string', required: true },
      event: { type: 'string', enum: ['onClick'], required: true },
      method: { type: 'string', enum: ['interaction.message'], required: true },
      content: { type: 'string', required: true },
    },
  },
  lowcode_bind_state_set: {
    description: '为本轮新增按钮的空 onClick 绑定可视化设置页面状态动作，只引用同一授权已回读确认的新状态。',
    parameters: {
      nodeId: { type: 'string', required: true },
      event: { type: 'string', enum: ['onClick'], required: true },
      method: { type: 'string', enum: ['state.set'], required: true },
      stateKey: { type: 'string', required: true },
      value: { type: 'string', required: true },
    },
  },
  lowcode_bind_page_method: {
    description: '为获准按钮的空 onClick 绑定已有页面方法，或换绑已有单步无参调用。已有按钮的 nodeId 必须同时写入提案的 editNodeIds 和 pageMethodBinding.nodeId，零参数省略 paramsJson。先读取页面方法目录与参数签名，按用户明确目标选择已有方法与参数；方法与参数是否存在由浏览器按当前文档核对。换绑须先从大纲读取 clickMethodKey，提案和工具的 previousMethodKey 均填此原方法名，目标限另一已有零参数方法，单独提交并等待用户确认。其他已有事件保留。',
    parameters: {
      nodeId: { type: 'string', required: true },
      event: { type: 'string', enum: ['onClick'], required: true },
      methodKey: { type: 'string', required: true },
      previousMethodKey: { type: 'string' },
      paramsJson: { type: 'string' },
    },
  },
  lowcode_mount_page_object: {
    description: '按用户在挂载卡片内本地选定的目标挂载一项已有 PAGE 数据对象及一个现有字段。参数为空，Host 从本次授权填入目标；只配置画布。',
    parameters: {},
  },
  lowcode_set_state: {
    description: '修改已有一级页面状态的设计态初值。valueJson 为与现有初值同类型的 JSON 字符串、布尔值或有限数字。先查页面声明目录，在 stateUpdate 提案和执行工具中填写相同 stateKey 和 valueJson。不创建状态，不执行运行态赋值。',
    parameters: {
      stateKey: { type: 'string', required: true },
      valueJson: { type: 'string', required: true },
    },
  },
  lowcode_set_design_field: {
    description: '修改用户授权的已有对象或表单 DataSet 字段的设计态初值。valueJson 必须是基本 JSON 字面量。',
    parameters: {
      kind: { type: 'string', enum: ['object', 'dataset'], required: true },
      stateKey: { type: 'string', required: true },
      path: { type: 'string', required: true },
      valueJson: { type: 'string', required: true },
    },
  },
  lowcode_add_design_value: {
    description: '按当前授权新增一个设计态状态、对象字段、数组项、DataSet 字段或样例行。create_relation：只新建一对已挂载 PAGE 表单字段的强关联。先读页面声明目录。target 填从表键，payloadJson 仅含 mainTable、mainField、subField 三个名称键。一次确认即同时创建从表查询配置和主字段监听，不另行确认或执行查询。修改或清除关系请引导用户打开关联关系弹框。create_local_form：新建不入库普通表单，target 为新的英文表单键，payloadJson 仅含 parentId（大纲中的容器 ID）、label（表单名称）、fields（按顺序的数组，每项仅含 fieldKey、label、type，type 为 varchar、int、decimal 或 date）。不用于挂载已有数据对象。create_state：target 为状态键，payloadJson 为初始值的 JSON 字面量（如布尔 true、字符串 "abc"、数字 1）；create_computed：新增只读计算属性，target 为新的名称，payloadJson 仅包含已有标量状态键 stateKey，由前端生成 getter。update_computed：修改已有只读计算属性的状态来源，target 为计算属性名，payloadJson 包含 previousStateKey 和 stateKey，从页面目录核对原路径；必须等用户确认。create_watch：监听已有一级标量状态的后续变化，target 填状态键，payloadJson 只含已有零参数页面方法键 methodKey，生成可视流程，不覆盖现有监听。update_watch：修改已有的单步状态监听，target 填状态键。先查页面目录 watch.methodKey，payloadJson 只含 previousMethodKey（原方法）和 methodKey（新的已有零参数方法）。仅支持非立即、非深度的单步调用，须独立确认。create_method_flow：仅在用户要求新建可复用的页面流程方法时使用。先查页面目录，target 填新方法名，payloadJson 为两个不同的已有零参数页面方法名组成的 JSON 数组，按数组顺序调用。优先使用等价内置动作或已有方法，禁止包装单个动作或提交源码。update_method_flow：修改已有零参数两步页面流程方法，target 为方法名。先查页面目录 methods[].methodKeys，payloadJson 仅含 previousMethodKeys（原调用顺序）和 methodKeys（新调用顺序），均为两个不同的已有零参数方法名数组。保留方法名称及原绑定，单独提交并等待确认。create_mounted_state_set：在空的 mounted 生命周期中新增一个 state.set 内置动作，target 填已有可写一级字符串状态键，payloadJson 填新字符串的 JSON 字面量。仅在页面挂载后运行，保留设计态初值，不覆盖已有钩子。create_inject：按用户明确给出的上游 Vue 注入键新增对象声明，target 填本地别名，payloadJson 仅含 from；不创建上游来源或设置默认值。create_provide：新增供后代组件注入的 Vue 对象条目，target 填提供键，payloadJson 只接受字符串、布尔值或有限数字的 JSON 字面量。新增不覆盖条目。先查页面声明目录。update_inject：target 填本地名，payloadJson 只含 previousValue（目录中的原 from）和 value（新来源），仅修改无默认值的简单对象注入。update_provide：target 填提供键，仅修改同类型标量。update_mounted_state_set：target 填原状态键，仅修改 mounted 单步 state.set 的字符串赋值。后两项 payloadJson 只含 previousValue 和 value，原值从用户明确说明或本轮已确认结果取得，缺失先澄清。三项修改都要单独确认。add_object_field：payloadJson 为 { "path", "value" }；append_array_item：payloadJson 为追加值；add_dataset_field：payloadJson 为 { "fieldKey", "source", ... }；append_dataset_rows：payloadJson 为行对象数组。不执行运行态或业务数据操作。',
    parameters: {
      op: { type: 'string', enum: ['create_state', 'create_computed', 'update_computed', 'create_watch', 'update_watch', 'create_method_flow', 'update_method_flow', 'create_mounted_state_set', 'update_mounted_state_set', 'create_inject', 'update_inject', 'create_provide', 'update_provide', 'add_object_field', 'append_array_item', 'create_relation', 'create_local_form', 'add_dataset_field', 'append_dataset_rows'], required: true },
      target: { type: 'string', required: true },
      payloadJson: { type: 'string', required: true },
    },
  },
} as const

export type CanvasTool = keyof typeof canvasTools

type Parameters = typeof canvasTools
type ArgValue<Field> = Field extends { enum: readonly (infer Value)[] } ? Value : Field extends { type: 'boolean' } ? boolean : string
type RequiredArgKeys<Tool extends CanvasTool> = {
  [Field in keyof Parameters[Tool]['parameters']]: Parameters[Tool]['parameters'][Field] extends { required: true } ? Field : never
}[keyof Parameters[Tool]['parameters']]
type OptionalArgKeys<Tool extends CanvasTool> = Exclude<keyof Parameters[Tool]['parameters'], RequiredArgKeys<Tool>>
export type CanvasArgs<Tool extends CanvasTool> = {
  -readonly [Field in RequiredArgKeys<Tool>]: ArgValue<Parameters[Tool]['parameters'][Field]>
} & {
  -readonly [Field in OptionalArgKeys<Tool>]?: ArgValue<Parameters[Tool]['parameters'][Field]>
}

/** 经 lowcode/editor 流下发到当前编辑器的工具；卡片工具只在 Host 内处理。 */
export const canvasEditorTools = [
  'lowcode_read_materials',
  'lowcode_read_builtin_actions',
  'lowcode_bind_event_sequence',
  'lowcode_read_page_context',
  'lowcode_read_outline',
  'lowcode_add_node',
  'lowcode_set_node_prop',
  'lowcode_set_node_literal',
  'lowcode_set_node_appearance',
  'lowcode_move_node',
  'lowcode_wrap_nodes',
  'lowcode_bind_message',
  'lowcode_bind_state_set',
  'lowcode_bind_page_method',
  'lowcode_mount_page_object',
  'lowcode_set_state',
  'lowcode_set_design_field',
  'lowcode_add_design_value',
] as const
export type CanvasEditorTool = (typeof canvasEditorTools)[number]

export interface CanvasTarget {
  appId: string
  version: string
  pageId: string
  profile: 'PC' | 'MOBILE'
}

export interface OutlineNode {
  nodeId: string
  componentName: string
  title?: string
  text?: string
  clickMethodKey?: string
  bindings?: { prop: string; path: string }[]
  children: OutlineNode[]
}

/** 当前编辑器返回的声明事实，key 使用实际声明名。 */
export interface CanvasContextField {
  key: string
  label?: string
  type?: string
}

/** 当前设计态目录，空区使用空数组。 */
export interface CanvasPageContext {
  status: 'context'
  dataObjects: { key: string; label: string; type: string; fields: CanvasContextField[] }[]
  state: CanvasContextField[]
  dataSets: { key: string; canReload?: true; canInitCurrent?: true; fields: Pick<CanvasContextField, 'key' | 'type'>[] }[]
  methods: { key: string; label?: string; params: string[]; methodKeys?: string[] }[]
  vueContext: {
    computed: { key: string; writable: boolean; sourceStateKey?: string }[]
    watch: { key: string; deep: boolean; immediate: boolean; methodKey?: string }[]
    inject: { key: string; from: string }[]
    provide: { key: string }[]
    provideMode: 'object' | 'function'
    lifeCycles: { key: string }[]
  }
}

/** 当前加载物料的只读投影，不包含可执行内容或新增片段。 */
export interface CanvasMaterials {
  status: 'materials'
  materials: { componentName: string; title?: string; isContainer: boolean }[]
  detail?: {
    componentName: string
    props: { name: string; title?: string; options?: { label: string; value: string | number | boolean }[] }[]
    allowStyle: boolean
    canAddNode: boolean
    slots: { name: string; title?: string }[]
    styleTargets: { id: string; label: string }[]
    events: { name: string; title?: string; formalParams?: string[] }[]
  }
}

/** 当前 Web PC 内置动作元数据及画布接入状态。 */
export interface CanvasBuiltinActions {
  status: 'builtin-actions'
  pages?: { pageId: string; name: string }[]
  modules: {
    namespace: string
    actions: {
      method: string
      label?: string
      description?: string
      paramsHint?: string
      callStyle: 'sync' | 'async'
      canvasConfigurable: boolean
    }[]
  }[]
}

/** 顺序与分支事件共用的内置动作，参数为字面量。 */
export type CanvasSequenceStep =
  | { method: 'nav.toPage'; targetPageId: string; targetName: string }
  | { method: 'modal.open' | 'modal.close' | 'dom.show' | 'dom.hide' | 'dom.enable' | 'dom.disable'; targetId: string }
  | { method: 'dataSetOpt.reload' | 'dataSetOpt.initCurrent'; targets: string[] }
  | { method: 'state.set'; stateKey: string; value: string }
  | { method: 'interaction.message'; content: string }

export interface CanvasEventBranch {
  methodKey: string
  whenTrue: CanvasSequenceStep
  whenFalse: CanvasSequenceStep
}

/** 编辑器对本次下发命令的实际结算；历史结算只用于展示和恢复判断。 */
export type CanvasResult =
  | ({ status: 'applied' } & CanvasArgs<'lowcode_add_design_value'>)
  | ({ status: 'applied' } & CanvasArgs<'lowcode_set_design_field'>)
  | ({ status: 'applied' } & CanvasArgs<'lowcode_set_state'>)
  | CanvasMaterials
  | CanvasBuiltinActions
  | ({ status: 'applied'; flowId: string } & CanvasArgs<'lowcode_bind_event_sequence'>)
  | CanvasPageContext
  | { status: 'read'; root: OutlineNode; truncated: boolean; selection: Omit<OutlineNode, 'children'>[] }
  | { status: 'applied'; nodeId: string; parentId: string; slotName?: string; label?: string; componentName: CanvasArgs<'lowcode_add_node'>['componentName'] }
  | ({ status: 'applied'; nodeId: string } & CanvasArgs<'lowcode_wrap_nodes'>)
  | ({ status: 'applied' } & CanvasArgs<'lowcode_move_node'>)
  | ({ status: 'applied' } & CanvasArgs<'lowcode_set_node_appearance'> & { actual: string })
  | ({ status: 'applied' } & CanvasArgs<'lowcode_set_node_literal'>)
  | ({ status: 'applied' } & CanvasArgs<'lowcode_set_node_prop'>)
  | ({ status: 'applied'; flowId: string } & (CanvasArgs<'lowcode_bind_message'> | CanvasArgs<'lowcode_bind_state_set'>))
  | ({ status: 'applied'; flowId: string } & CanvasPageMethodBinding)
  | { status: 'applied'; nodeId: string; stateKey: string }
  | { status: 'blocked'; reason: string; choices?: { nodeId: string; label: string }[] }
  | { status: 'failed'; reason: string }
  | { status: 'cancelled' }
  | { status: 'unknown'; reason: string }

/** 一次工具调用；写命令携带 Host 签发的授权标识。PAGE 挂载的 args 由 Host 从授权填入。 */
export type CanvasCall = {
  [Tool in CanvasEditorTool]: {
    type: 'call'
    callId: string
    tool: Tool
    args: Tool extends 'lowcode_mount_page_object' ? CanvasMountTarget : CanvasArgs<Tool>
    authorizationId?: string
    /**
     * 仅用于 lowcode_add_design_value：payloadJson 的值来自用户在确认卡 questions 中的自定义输入。
     * 浏览器可据此把该值视为用户数据，对「AI 拼装中文机器值」策略做窄豁免；其余来源不带该标记。
     */
    userProvided?: true
  }
}[CanvasEditorTool]

/** scope 模板中由答复填充的占位；phase D 只允许出现在 designValueAdd.target / designValueAdd.payloadJson。 */
export type CanvasAnswerPlaceholder = { $answer: string }

/** 写入提案中的 designValueAdd；target 与 payloadJson 可由答复填充。 */
export interface CanvasDesignValueAddTemplate {
  op: CanvasArgs<'lowcode_add_design_value'>['op']
  target: string | CanvasAnswerPlaceholder
  payloadJson: string | CanvasAnswerPlaceholder
}

/** 提案卡片展示用的写入范围模板；Host 在确认时替换占位并重新校验为 CanvasWriteScope。 */
export type CanvasWriteScopeTemplate = Omit<CanvasWriteScope, 'designValueAdd'> & {
  designValueAdd?: CanvasDesignValueAddTemplate
}

/** 结构化问题；value 是回传机器值，label 面向用户。 */
export interface CanvasQuestion {
  id: string
  text: string
  options?: { label: string; value: string }[]
  allowCustom?: boolean
  /**
   * 允许自由输入且用于填充 designValueAdd.payloadJson 占位时必须声明编码方式：
   * string=按文本字符串编码为 JSON 字符串；json=必须是合法 JSON 字面量并按规范紧凑编码。
   */
  payloadType?: 'string' | 'json'
}

/**
 * 需要用户答复的卡片，经 lowcode/editor 下行帧发布。
 * - clarification：纯澄清，只继续只读续步，不产生写入授权。
 * - confirmation：写入提案，确认后 Host 校验并签发 authorization。
 * - resume：结果未确认时的恢复确认，确认后按 Host 整理的当前范围建立新授权。
 * - mount：PAGE 挂载本地选择卡；用户在卡片内复用设计器目录选择对象/字段/容器。
 */
export type CanvasCard =
  | { type: 'card'; cardId: string; kind: 'clarification'; questions: CanvasQuestion[]; continueWrite?: true }
  | { type: 'card'; cardId: string; kind: 'confirmation'; summary: string; scope: CanvasWriteScopeTemplate; questions?: CanvasQuestion[] }
  | { type: 'card'; cardId: string; kind: 'resume'; summary: string; scope: CanvasWriteScope }
  | { type: 'card'; cardId: string; kind: 'mount'; summary: string }

/** 用户对单个问题的结构化答复。 */
export interface CanvasAnswer {
  id: string
  selected: string[]
  custom?: string
}

/** 答复 RPC 的输入；confirm 仅确认/恢复卡需要显式为 true。 */
export interface CanvasReplyInput {
  cardId: string
  answers?: CanvasAnswer[]
  confirm?: boolean
}

export type CanvasReplyDecision = 'clarification' | 'confirmed' | 'resume'

/** Host 校验后的写入授权，是浏览器启用本次写入的唯一依据。 */
export interface CanvasAuthorization {
  authorizationId: string
  scope: CanvasWriteScope
}

/** 答复回执；纯澄清没有 authorization。 */
export interface CanvasReplyValue {
  cardId: string
  decision: CanvasReplyDecision
  authorization?: CanvasAuthorization
  /** 解决明确搭建指令的目标歧义后，可继续原指令的请求标识。 */
  directRequestId?: string
}

/** PAGE 挂载的本地选择目标三元组；只走浏览器↔Host 与编辑器命令，不进入模型上下文。 */
export interface CanvasMountTarget {
  parentId: string
  tableName: string
  fieldNames: string[]
}

/** 浏览器在 mount 卡片内本地选定目标后提交给 Host 的输入。 */
export interface CanvasMountTargetInput extends CanvasMountTarget {
  cardId: string
  /** 卡片展示用中性标签，不进入模型上下文。 */
  label?: string
}

/** mountTarget 回执；authorization 是浏览器启用本次挂载写入的唯一依据。 */
export interface CanvasMountTargetValue {
  cardId: string
  authorization: CanvasAuthorization
}

/** dismissCard 回执；Host 关闭卡片后以只读续步提示模型等待新指令。 */
export interface CanvasDismissValue {
  cardId: string
  dismissed: true
  requestId: string
}

export type CanvasDownlink =
  | { type: 'ready' }
  | { type: 'direct-authorization'; requestId: string; authorization: CanvasAuthorization }
  | CanvasCall
  | { type: 'cancel'; callId: string }
  | CanvasCard
  | { type: 'card-closed'; cardId: string }
  | { type: 'revoked'; authorizationId: string }
  | { type: 'settlement'; callId: string; result: CanvasResult }
export type CanvasUplink = { callId: string; result: CanvasResult }

/** 按钮绑定或确认换绑已有页面方法的授权/命令形状；方法与参数是否存在由浏览器按当前文档核对。 */
export interface CanvasPageMethodBinding {
  nodeId: string
  event: 'onClick'
  methodKey: string
  previousMethodKey?: string
  /** JSON 数组字符串，每项为基本 JSON 字面量；省略表示无参数。 */
  paramsJson?: string
}

/** 由用户确认提案或 Host 恢复范围得到的首批可写落点。 */
export interface CanvasWriteScope {
  addParentIds: string[]
  editNodeIds: string[]
  editAddedNodes: boolean
  /** 仅由 Host 从本次新增结算填入恢复回执，不接受模型提案传入。 */
  addedButtonIds?: string[]
  /** 普通单按钮新增范围。label 省略时保留物料默认文案。 */
  buttonAdd?: { label?: string }
  /** 单个普通物料新增，仅授权该物料和指定的普通容器。 */
  nodeAdd?: CanvasArgs<'lowcode_add_node'>
  nodeLiteral?: CanvasArgs<'lowcode_set_node_literal'>
  nodeAppearance?: CanvasArgs<'lowcode_set_node_appearance'>
  nodeMove?: CanvasArgs<'lowcode_move_node'>
  nodeWrap?: CanvasArgs<'lowcode_wrap_nodes'>
  buttonLabelEdit?: { nodeId: string; value: string }
  composeAddedRegion?: true
  messageOnAddedButton?: true
  pageObjectMount?: CanvasMountTarget
  designValueAdd?: CanvasArgs<'lowcode_add_design_value'>
  designFieldUpdate?: CanvasArgs<'lowcode_set_design_field'>
  stateUpdate?: CanvasArgs<'lowcode_set_state'>
  /** 同一授权内为新增按钮绑定 state.set 的放行条件；stateKey 必须已由新增结算确认。 */
  stateChange?: { stateKey: string; value: string }
  /** 同一授权内为获准按钮空事件绑定已有页面方法的放行条件。 */
  pageMethodBinding?: CanvasPageMethodBinding
  /** 授权按钮及完整有序动作，命令必须与该范围一致。 */
  eventSequence?: CanvasArgs<'lowcode_bind_event_sequence'>
}

/** 普通提交只接收原话，按只读轮次启动。确认后通过卡片答复签发写入授权。 */
export interface CanvasSubmitInput {
  text: string
}

/** 普通提交的接纳回执。 */
export interface CanvasSubmitValue {
  accepted: true
  requestId: string
}

export interface CanvasStopValue {
  stopped: true
  settlements: { callId: string; result: CanvasResult }[]
}
