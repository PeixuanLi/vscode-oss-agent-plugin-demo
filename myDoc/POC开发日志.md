# 开发日志：agentPoC（EditorGroup + Terminal 嵌入页面内容器）

> 仓：vscode-1.85.1 源码版（分支 `init`，未提交）
> 配套文档：《需求描述-修正版.md》（需求 v2）、《方案设计.md》（设计）、本文（实施记录）

---

## 2026-12-06 · 实现 + 调试（Day 2~3 合并进行）

上午设计定稿（《方案设计.md》09:49），随后一天内完成全部模块实现与两轮冒烟。

### 时间线

| 时间 | 事件 |
|---|---|
| 09:49 | 设计文档定稿 |
| 10:52 | 补丁 A/B 落地 `editorParts.ts`（+26 行）+ `EmbeddedEditorPart` |
| 12:39 | `EmbeddedTerminalGroup`（305 行，含右键菜单与快捷键硬化） |
| 12:45 | contribution（292 行，三个命令 + 注册表 + closeAllEmbeds） |
| 12:48 | 冒烟第 1 轮（`/tmp/agentpoc-smoke/logs/20261206T124801`） |
| 13:06 | `FloatingEmbedContainer`（88 行，设计外新增：拖动/关闭/缩放） |
| 17:00 | 冒烟第 2 轮（`logs/20261206T170007`） |
| 17:09 | CSS 特异性修复最后落地（179 行） |

### 实现清单（对照设计）

- **补丁 A**：`EditorParts.activePart` 焦点感知覆写（`editorParts.ts`）——与设计 §4.1 一致。
- **补丁 B**：`registerPart` 对已就绪 part 补发 `onDidAddGroup`——与设计 §4.2 一致。
- **补丁 C**：`workbench.common.main.ts` 注册 contribution（+3 行）。
- **`embeddedEditorPart.ts`（47 行）**：与设计 §2.1 完全一致，无偏差。
- **`embeddedTerminalGroup.ts`（305 行，设计预估 150）**：超出设计部分见下节"实现期增补"。
- **`agentPoC.contribution.ts`（292 行，设计预估 150）**：按 area key 的注册表（editor/terminal/container 三张 Map）、`closeAllEmbeds()` 全量回收、命令参数 fallback（target > 浮层默认）。
- **`floatingEmbedContainer.ts`（88 行，设计外新增）**：标题栏拖动（首次拖动从 right/bottom 锚切 left/top）、× 关闭触发 `closeAllEmbeds()`、CSS `resize: both` 缩放（下游 ResizeObserver 自动转发）、默认 900×480、min 420×240。
- **编译验证**：tsc 全量类型检查通过。

### 实现期增补（设计文档未覆盖）

1. **右键菜单**（`embeddedTerminalGroup.ts`）：原生终端右键菜单由 `TerminalTabbedView` 注册在 panel 容器上，裸实例没有。自建菜单（Copy/Paste/Clear/New Terminal/Close Terminal），capture phase 拦截 `contextmenu`，经 `IContextMenuService` 弹出。
2. **Cmd+V / Ctrl+V 粘贴、Cmd+C / Ctrl+C 复制**：全局终端命令（`workbench.action.terminal.paste` 等）经 `terminalService.activeInstance` 解析目标，裸实例不在其中。嵌入终端聚焦时在 `keydown` capture phase 自行处理（mac 用 metaKey，其他用 ctrlKey；复制要求 `hasSelection()`）。
3. **`switchTo` 硬化**：xterm.js 构造异步，切 tab 时的 `setVisible(true)` 可能早于 xterm 就绪而跳过初始 `_open`。`focusWhenReady()` 后补发一次 `setVisible(true)` + `layout()`（均幂等），并输出 `[agentPoC] tab N xterm opened` 诊断行。
4. **组销毁兜底**：`EmbeddedTerminalGroup.dispose()` 时逐个 dispose 剩余裸实例（它们不进 `terminalService.instances`，无人接管）。

### 调试记录（关键坑，均已定位根因）

1. **新终端 tab 空白（症状：tab 在、画面全白）**。根因是 CSS 特异性：`.agent-embed-content > .agent-embed-area`（0,3,0）的 flex 覆盖了 `.agent-embed-terminal`（0,2,0）的 `display:flex` → 页容器塌 0 高 → `.xterm` 的 `bottom:0` 把画布顶出可视区被 `overflow:hidden` 裁掉。数据与绘制全程正常。修复：`display:block` 限定到 `.agent-embed-area.editor`，通用区不再设置 display。
2. **右键菜单被浮层盖住（z-index 梯队）**。workbench 层级：context view 2575 > 浮层 > titlebar 2500。设计稿的 z-index:3000 会压住所有菜单，改为 2550。
3. **嵌入终端尺寸"恰好等于原生面板"**。`TerminalInstance._lastKnownGridDimensions` 是静态字段、全窗口共享：裸实例容器 0 尺寸时 `_setLastKnownColsAndRows()` 会静默采用原生面板终端的 cols/rows。看到嵌入终端尺寸对不上容器、却和主面板一致，就是这个。
4. **嵌入编辑器区 0 宽塌缩（E-1）**。`.agent-embed-content` 是 flex 行容器，会把 block 子元素 `.part.editor` 压成内容宽度（0）。修复：`.agent-embed-area.editor { display:block }` + `.part.editor { width:100% }`（已落地，验证随冒烟进行）。
5. **Ctrl+S 路由（补丁 A 验证点）**：同文档下 `MultiWindowParts.activePart` 恒返回 mainPart，聚焦嵌入编辑器时保存的是主区文件。补丁 A 按"焦点所在 part"优先解析，fallback 原逻辑，aux 窗口行为不变。

### 调试方法备忘

- 冒烟实例：`--user-data-dir=/tmp/agentpoc-smoke`，日志在 `/tmp/agentpoc-smoke/logs/<session>/`（不在 `~/Library/Application Support/Code - OSS`）。
- `terminal.log` 默认级别基本不输出；查数据链路最快的路子是渲染端 `console.info` 埋点（UI 层 bug 与 pty 无关时尤其高效）。
- DevTools 直查 xterm：`document.querySelector('.agent-embed-terminal .terminal-wrapper').xterm`，可直接看 `buffer.active` / `cols` / `rows` / `_core._renderService.dimensions`。选择器必须以 `.agent-embed-terminal` 作用域，裸查会先命中原生面板的 wrapper。

### 当前状态与待办

已完成：全部模块 + 三个补丁 + 编译验证 + 上述 1/2/3 号坑修复。

验收（2026-12-06 补记：第 2 轮冒烟已完成）：
- [x] 冒烟验收 T-1~T-7 / E-1~E-7 全项通过
- [x] 浮层拖动/关闭/缩放的验收确认
- [x] E-1 编辑器塌缩修复的验收确认

按《需求描述-修正版.md》§七判据，当前无"失败降级"触发项。

---

## 2026-12-06 上午前 · Day 1 代码分析（前期）

- 产出《需求描述-修正版.md》与《方案设计.md》。
- 四条关键修正（相对需求 v1）：模板为 `auxiliaryEditorPart.ts` 的 `AuxiliaryEditorPartImpl` 部分；`createDetachedTerminal` 无 pty 不可用，入口改为 `ITerminalInstanceService.createInstance()`；原生 `TerminalGroup` 是分屏容器、tab 语义必须自写；`EditorParts.activePart` 同文档恒返回 mainPart，需补丁 A。
- 结论：不改 `terminalService` / `terminalGroupService` / `terminalInstanceService` / `terminalInstance` / `contextViewService` / 主编辑区任何逻辑。
