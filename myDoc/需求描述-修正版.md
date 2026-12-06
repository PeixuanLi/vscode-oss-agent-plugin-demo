# PoC 需求描述（修正版 v2）：EditorGroup + Terminal 嵌入页面内容器

> 版本：v2（基于 vscode-1.85.1 源码逐文件核实后修正）
> 适用范围：VSCode 1.85.1 源码仓 PoC，仅验证可行性，不做产品化

---

## 一、PoC 目标（一句话）

在 VSCode 1.85.1 源码中，验证两类核心部件均可脱离原生容器、渲染到页面内指定 DOM 容器：① 游离 EditorGroup；② 终端实例（支持在嵌入区内新增多个终端、分组管理）。

---

## 二、源码核实后的关键修正（相对 v1）

以下四条修正来自对 1.85.1 源码的分析，**直接影响需求表述与判据**：

| # | v1 表述 | 修正后 | 依据 |
|---|---|---|---|
| 1 | 以 `auxWindowEditorPart.ts` 为模板 | 1.85.1 中不存在该文件；模板为 `src/vs/workbench/browser/parts/editor/auxiliaryEditorPart.ts`，且只复用其中 `AuxiliaryEditorPartImpl extends EditorPart` 的部分（容器创建、registerPart、create、layout、saveState no-op），**AuxiliaryWindow / Titlebar / Statusbar 全部裁剪** | `auxiliaryEditorPart.ts:86-94,133-143,214-216` |
| 2 | H3 可通过 `ITerminalService.createDetachedTerminal` 等途径 | `createDetachedTerminal` **无 pty/进程**（仅供静态输出展示，唯一调用方为测试结果 peek），不可用于交互终端。H3 正确入口为 `ITerminalInstanceService.createInstance()` 直建 `TerminalInstance` + `attachToElement()` | `terminalService.ts:1007-1034`、`testingOutputPeek.ts:1397`、`terminalInstanceService.ts:50-64` |
| 3 | H4 可"裁剪复用 TerminalGroup" | 原生 `TerminalGroup` 是**分屏容器**，不提供 tab 切换语义（切换逻辑在 `TerminalTabbedView`/`TerminalGroupService`，组显隐在 `terminalGroupService.ts:469`）。嵌入区 tab 管理**必须自写**；"组内多实例"在原生语义中即分屏（并排可见），不是 tab | `terminalGroup.ts:313-336,520-525`、`terminalTabsList.ts:215,308-330` |
| 4 | H2 未单列全局命令路由 | 嵌入编辑器获得焦点时，Ctrl+S 等**全局编辑命令会解析到主编辑区**（`EditorParts.activePart` 同文档时恒返回 mainPart）。H2 必须包含一个约 10 行的 `activePart` 焦点感知补丁，否则该项验收失败 | `browser/part.ts:207-225`、`editorService.ts:475-477`、`fileCommands.ts:315,379` |

---

## 三、验证的核心假设（修正版）

| # | 假设 | 失败后果 |
|---|---|---|
| H1 | EditorPart / EditorGroup 可创建并挂载到页面内任意 div，打开/显示/编辑正常 | 降级为独立 Monaco 方案 |
| H2 | 编辑器浮层与焦点链路在该容器内可用；**且嵌入编辑器获得焦点时，Ctrl+S 等全局编辑命令正确作用于嵌入区（而非主编辑区）** | 补丁 A 失败则 Ctrl+S 类命令不可用（追加定制 +2~3 天）；hover/IntelliSense 失败概率经分析极低（见 §六） |
| H3 | `TerminalInstance` 可 `attachToElement()` 到页面内任意容器，渲染/交互/resize 正常 | 降级为独立 xterm.js + 手动 pty 通道 |
| H4 | 嵌入区内自写轻量 tab 管理器（instance 数组 + tab 栏 + 显隐切换）即可实现多终端新建/切换/关闭，无需复用原生 TerminalGroup 容器体系 | 若失败，嵌入区降级为"单终端 + 外部自绘 tab 切换 instance 显隐" |

---

## 四、PoC 范围

### 包含 ✅

**编辑器部分**
1. `EmbeddedEditorPart`：以 `auxiliaryEditorPart.ts` 中 `AuxiliaryEditorPartImpl extends EditorPart` 为模板，容器指向页面内 div；`saveState()` no-op；`isAuxiliary = true`。
2. 注册补丁 B：`EditorParts.registerPart()` 对已就绪的 part 补发 `onDidAddGroup` 事件（否则 `EditorService` 监听不到初始 group，约 2 行）。
3. 注册补丁 A：`EditorParts` 覆写 `activePart` getter，按"焦点所在 part"优先解析（约 10 行），解决 H2 中全局命令路由问题。
4. 临时命令 `agent.poc.openEmbedded`：在嵌入容器打开工作区文件（默认打开当前活动文件，可指定 URI）。

**终端部分（新增）**
1. `EmbeddedTerminalGroup`（新类，自写，约 120~150 行）：
   - 通过 `ITerminalInstanceService.createInstance()` 创建裸 `TerminalInstance`（target = `TerminalLocation.Panel`），**不经过 group/editor 服务**；
   - 每个 tab 一个 instance + 独立 page div，`instance.attachToElement(pageDiv)`；
   - tab 切换 = 显隐 page + `setVisible()`；新建/关闭 tab；容器 ResizeObserver → `instance.layout()` 转发。
2. 临时命令：`agent.poc.openTerminalGroup`（指定容器 rect 或 selector，创建嵌入终端组并开首个终端）、`agent.poc.newTerminal`（在当前嵌入分组内新增 tab）。
3. 精简自绘 tab 头 UI（不要求复刻原生 tab 样式）。
4. 可选 T-8：当前 tab 内并排拆分两个终端（flex 两 pane 各 attach 一个 instance，或复用 `SplitPaneContainer`）。

### 明确排除 ❌

- Agent 面板布局改造、WebView 定位协议
- 嵌入区与主 panel 终端的互相拖拽/迁移
- 终端输出事件外发给插件（属后续 `agent.embed.onDidOutput`，PoC 只验证渲染可行性）
- 样式打磨、生命周期完善（关闭/销毁嵌入区的完整产品化逻辑）
- 嵌入区的持久化与恢复（`restorePreviousState` 恒为 false）

---

## 五、代码分析切入结论（Day-1 产出摘要）

> 详细证据链见《方案设计.md》§二、§三。

| 切入点 | 结论 |
|---|---|
| `auxiliaryEditorPart.ts` | EditorPart 部分可直接复刻；容器挂载、layout、saveState 处理均有现成范式 |
| `editorPart.ts` / `part.ts` | `Part.create(parent)` + `createContentArea` 自建全部 DOM（content/grid/centered layout），不依赖 workbench 主布局 |
| `editorGroupView.ts` | 组自建 DOM（title/editor-container/panes/watermark），无外部容器参数 |
| `editorParts.ts` / `MultiWindowParts` | `registerPart` 可用；同文档 part 的 `activePart` 解析固定返回 mainPart → 需补丁 A；初始 group 不触发 `onDidAddGroup` → 需补丁 B |
| `contextViewService.ts` | 浮层渲染在主窗口 `activeContainer`；同页面内嵌无影响，**无需定制 context view**（hover/suggest 本身在编辑器 DOM 内渲染） |
| T1 `terminalInstance.attachToElement()` | 无 panel/editor 体系隐含依赖；硬约束仅"容器需已连接 DOM"；进程创建被 100ms `containerReadyBarrier` 门控，attach 后需立即 `layout()` 以正确尺寸启动 |
| T2 `terminalGroup.ts` / `terminalGroupService.ts` | 原生 group = 分屏容器，tab 切换在 view 层 → 自写轻量分组，不复用 |
| T3 `terminalService` / `terminalInstanceService` | `createInstance` 直建裸实例；不进入 `terminalService.instances`，不影响主 panel；生命周期归调用方（dispose 不摘 DOM，需先 `detachFromElement()`） |
| T4 resize | 实例内部无 ResizeObserver，外部需调 `layout(dimension)`（50ms debounce 后 xterm resize + pty setDimensions） |
| T5 主题 | `XtermTerminal` 自订阅主题变更，零改动 |
| T6 焦点/快捷键 | `focus()` + `_open` 内 `attachCustomKeyEventHandler`（走全局 keybindingService），零改动 |

---

## 六、验收标准（修正版）

### 编辑器（7 项）

| # | 验收项 | 假设 |
|---|---|---|
| E-1 | 指定容器内渲染编辑器并显示文件 | H1 |
| E-2 | 可正常输入，dirty 状态正确 | H1 |
| E-3 | hover 提示位置正确 | H2 |
| E-4 | IntelliSense 位置正确、可键盘选择 | H2 |
| E-5 | 焦点进出正确；**嵌入编辑器聚焦时 Ctrl+S 保存的是嵌入区文件（而非主编辑区）**；Ctrl+F 正常 | H2 |
| E-6 | 容器 resize 后编辑器 layout 正常 | H1 |
| E-7 | 主编辑区功能无回归（含：主区聚焦时 Ctrl+S、打开/关闭编辑器、辅助窗口场景） | 回归 |

### 终端（7 项 + 可选 1 项）

| # | 验收项 | 假设 |
|---|---|---|
| T-1 | 指定容器内渲染出终端，可交互执行命令（ls、vim 等全屏程序正常） | H3 |
| T-2 | 容器尺寸变化后终端重排正确（字符网格随尺寸更新，无残影） | H3 |
| T-3 | 终端主题跟随 VSCode 主题（切换主题后 xterm 配色同步） | H3 |
| T-4 | 嵌入分组内可新增第 2、3 个终端 tab，tab 可切换，各自会话独立存活 | H4 |
| T-5 | 可关闭指定 tab（关闭后其进程终止、DOM 移除）；关闭最后一个 tab 时行为可控（保留空态，二选一需在实现中定稿） | H4 |
| T-6 | 嵌入终端获得焦点时键入正常；Ctrl+C 中断程序生效 | H3 |
| T-7 | 主 panel 终端（Ctrl+` 打开的）不受影响；嵌入终端与主终端互不干扰 | 回归 |
| T-8（可选） | 组内拆分双终端并排渲染正常 —— 验证后续"分组内拆分"能力可行性 | H4 |

**T-4/T-5 语义定稿**：PoC 中 tab = 一个独立 `TerminalInstance`（独立进程会话）；**不要求**"一个 tab 内多实例分屏"（那是 T-8 的范围）。

---

## 七、通过/失败判据（修正版）

| 结果 | 判定 |
|---|---|
| 编辑器 7 项 + 终端 T-1~T-7 全通过 | 全面进入正式开发 |
| 终端通过、编辑器仅 E-5 失败（补丁 A 未生效） | 追加命令路由攻关（+1~2 天），其余编辑器能力保留 |
| 终端通过、编辑器 1/2 失败（挂载/渲染层面） | 编辑器降级为独立 Monaco + 文件状态同步；终端成果保留 |
| T-4/T-5 失败（自写分组不可行） | 嵌入区降级为"单终端 + 外部（WebView）自绘 tab 切换 instance 显隐" |
| T-1 失败 | 终端降级为独立 xterm.js + node-pty 自建通道（工程量显著上升，需重估） |

> 相对 v1 的判据变化：H4 的判定不再依赖"能否复用原生 TerminalGroup"，而是"自写轻量分组是否可行"——源码分析已证明后者是唯一路径，失败概率低。

---

## 八、预算（修正后）

3~4 人日，构成建议：

| 项 | 人日 |
|---|---|
| Day 1 代码分析（已完成，本文档即产出） | 1 |
| 终端侧实现 + 验收（T-1~T-7） | 1~1.5 |
| 编辑器侧实现 + 补丁 A/B + E-1~E-7（含主区/辅助窗口回归） | 1~1.5 |
| T-8 可选拆分 | 0.5 |

---

## 九、风险清单

| 风险 | 等级 | 缓解 |
|---|---|---|
| 补丁 A（activePart 焦点解析）影响辅助窗口行为 | 中 | 按"焦点所在 part 优先、fallback 原逻辑"实现，专项回归 aux window |
| 嵌入 part 注册后进入 `IEditorGroupsService.getGroups()`，被"关闭所有/全部保存"等全局操作覆盖 | 低 | 与 aux window 同等行为，PoC 接受；正式版再隔离 |
| 嵌入终端 CSS 未命中（wrapper/xterm 定位规则作用域限定） | 低 | 自加 scoped CSS（见设计 §3.5） |
| 进程以 80×30 默认尺寸启动（layout 时序错过） | 低 | attach 后同步 layout；详见设计 §3.2 |
| `TerminalInstance.dispose()` 不摘 DOM | 低 | 关闭 tab 前先 `detachFromElement()` |
