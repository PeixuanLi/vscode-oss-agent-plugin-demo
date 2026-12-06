# PoC 方案设计：EditorGroup + Terminal 嵌入页面内容器

> 基于 vscode-1.85.1 源码核实。配套文档：《需求描述-修正版.md》（需求）、《开发日志.md》（实施记录与调试过程）
> 所有 `文件:行号` 引用均为本仓实际位置。文中行数为设计预估，实际行数见 §六 与《开发日志》。
> 2026-12-06 已全部实现并进入冒烟验收；与设计的偏差以 §3.9"实现期增补"和 §六 实际数字为准。

---

## 一、总体设计

### 1.1 架构

```
┌─ .monaco-workbench (layoutService.container) ─────────────────────────┐
│                                                                       │
│   主编辑器区 / 侧栏 / 面板 …… （原生，不受影响）                       │
│                                                                       │
│   ┌─ #agent-embed-<id>  .agent-embed-root（自建 div，absolute 浮层）─┐ │
│   │                                                                 │ │
│   │  ┌─ 编辑器嵌入容器 ─────────────────────┐   ┌─ 终端嵌入容器 ────┐ │ │
│   │  │ div.part.editor (position:relative) │   │ div.agent-embed-  │ │ │
│   │  │  └ EmbeddedEditorPart               │   │   terminal        │ │ │
│   │  │     └ div.content                   │   │  ├ tabBar (自绘)  │ │ │
│   │  │        └ grid → EditorGroupView     │   │  └ pageContainer  │ │ │
│   │  │           ├ title（tabs 控件）      │   │     ├ page[0] ── TerminalInstance[0] │ │
│   │  │           └ editor-container        │   │     ├ page[1] ── TerminalInstance[1] │ │
│   │  │              └ TextEditorPane       │   │     └ …           │ │ │
│   │  └─────────────────────────────────────┘   └───────────────────┘ │ │
│   └─────────────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────────┘
```

### 1.2 模块清单

| 模块 | 位置（新增） | 职责 |
|---|---|---|
| contribution | `src/vs/workbench/contrib/agentPoC/browser/agentPoC.contribution.ts` | 命令注册、区域工厂、实例注册表（editor/terminal/container 三张按 area key 的 Map + `closeAllEmbeds()`） |
| 编辑器 part | `src/vs/workbench/contrib/agentPoC/browser/embeddedEditorPart.ts` | `EmbeddedEditorPart extends EditorPart` |
| 终端分组 | `src/vs/workbench/contrib/agentPoC/browser/embeddedTerminalGroup.ts` | 轻量 tab 管理器（instance 数组 + tab 栏 + ResizeObserver + 右键菜单 + 剪贴板快捷键） |
| 浮层容器 | `src/vs/workbench/contrib/agentPoC/browser/floatingEmbedContainer.ts` | 可拖动/关闭/CSS 缩放的浮层（标题栏 drag + × 关闭 + `resize: both`） |
| 样式 | `src/vs/workbench/contrib/agentPoC/browser/media/agentPoC.css` | 浮层定位、editor/terminal 双区并排、终端 wrapper/xterm 规则复刻、tab 栏样式 |

核心补丁 A/B/C（2 个文件，实际 +29 行）见 §四。

---

## 二、编辑器侧设计

### 2.1 EmbeddedEditorPart 类

模板：`src/vs/workbench/browser/parts/editor/auxiliaryEditorPart.ts:160-229`（`AuxiliaryEditorPartImpl`）。**不要**复用 `AuxiliaryEditorPart` 工厂类（它依赖 `IAuxiliaryWindowService` 开新窗口）。

```ts
// contrib/agentPoC/browser/embeddedEditorPart.ts
import { EditorPart } from 'vs/workbench/browser/parts/editor/editorPart';
import { IEditorPartsView } from 'vs/workbench/browser/parts/editor/editor';
// ... 其余 DI 依赖与 AuxiliaryEditorPartImpl 完全一致

export class EmbeddedEditorPart extends EditorPart {
    private static COUNTER = 1;

    constructor(
        editorPartsView: IEditorPartsView,
        @IInstantiationService instantiationService: IInstantiationService,
        @IThemeService themeService: IThemeService,
        @IConfigurationService configurationService: IConfigurationService,
        @IStorageService storageService: IStorageService,
        @IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
        @IHostService hostService: IHostService,
        @IContextKeyService contextKeyService: IContextKeyService
    ) {
        const id = `workbench.parts.agentEmbeddedEditor.${EmbeddedEditorPart.COUNTER++}`;
        super(
            editorPartsView, id, 'Embedded', /* isAuxiliary */ true,
            instantiationService, themeService, configurationService,
            storageService, layoutService, hostService, contextKeyService
        );
    }

    protected override saveState(): void {
        return; // 不持久化嵌入 part 的 UI 状态（同 AuxiliaryEditorPartImpl:214-216）
    }
}
```

要点：
- `id` 必须全局唯一（`Component` 用它做 storage memento key，`browser/part.ts` 中 `Part` 又用它注册 layoutService，`layout.ts:1071-1073`）。
- `isAuxiliary = true`：与 aux 一致——允许单组 lock（`editorGroupView.ts:1903`）、单组时不清理 lock（`editorPart.ts:816`）、容器加 `.auxiliary` class（`:980`）。影响面仅锁组菜单（`IsAuxiliaryEditorPartContext`）。
- 构造后不要立即 `create`，由命令在目标容器就绪时调用。

### 2.2 创建流程（补丁 B：初始 group 事件）

顺序：**createInstance → part.create(container) → registerPart**（依赖补丁 B，见 §4.2）。

```ts
const part = instantiationService.createInstance(EmbeddedEditorPart, editorParts /* as IEditorPartsView */);
part.create(editorPartContainer, { restorePreviousState: false });
const disposable = editorParts.registerPart(part); // 补丁 B 使 registerPart 对已就绪 part 补发 onDidAddGroup
part.layout(width, height, 0, 0);
```

调用链依据：
- `Part.create(parent)` → `EditorPart.createContentArea`（`editorPart.ts:974-1014`）：自建 `div.content`、scoped ContextKeyService、`doCreateGridControl`、`CenteredViewLayout`、DnD。全部 DOM 落在传入容器内。
- `doCreateGridControl`（`editorPart.ts:1155-1177`）：`restorePreviousState:false` → 跳过 memento，直接 `doCreateGroupView()` + `SerializableGrid(initialGroup)`。
- `EditorGroupView`（`editorGroupView.ts:139-242`）：组自建全部 DOM，无外部容器参数。

为什么 register 放 create 之后：
1. `registerPart` 内部注册 `part.onDidAddGroup/onDidFocus/...` 转发（`editorParts.ts:85-104`）——create 会同步创建初始 group，但不经 `_onDidAddGroup`（`doCreateGridControl` 只 fire `onDidSetGridWidget`），因此需要补丁 B 在注册时对"已就绪"的 part 补发初始 group 事件，`EditorService` 才能给该 group 注册 model 监听（`editorService.ts:102,160-182`）。
2. 先 create 后 register 无副作用：part 事件在注册前无人监听，初始事件由补丁 B 补偿。

### 2.3 容器 DOM 约定

复刻 `auxiliaryEditorPart.ts:86-90`：

```ts
const editorPartContainer = document.createElement('div');
editorPartContainer.classList.add('part', 'editor');
editorPartContainer.setAttribute('role', 'main');
editorPartContainer.style.position = 'relative';
editorPartContainer.style.height = '100%';
targetContainer.appendChild(editorPartContainer);
```

- 必须挂在 `.monaco-workbench` 元素内（主题 CSS 变量定义在此），推荐 `layoutService.container.appendChild(...)`。
- `.part.editor` class 让 workbench CSS（背景、grid 边界等）生效。

### 2.4 打开文件

```ts
// 显式指定 group，绕开 activeGroup 解析
await editorService.openEditor({ resource: uri, options: { pinned: true } }, part.activeGroup);
```

依据：`EditorServiceImpl.openEditor` 对 `PreferredGroup`（`IEditorGroup` 实例）直接落到该 group（`services/editor/browser/editorService.ts:510-551`）。

默认行为（命令无参时）：优先取 `editorService.activeEditor?.resource`，否则打开工作区根下 `README.md`（存在时）。

### 2.5 布局

```ts
const ro = new ResizeObserver(() => {
    const { width, height } = container.getBoundingClientRect();
    if (width > 0 && height > 0) part.layout(Math.floor(width), Math.floor(height), 0, 0);
});
ro.observe(editorPartContainer);
```

依据：`EditorPart.layout` 无自动驱动（`editorPart.ts:1300-1319`）；aux 由 `auxiliaryWindow.onDidLayout` 驱动（`auxiliaryEditorPart.ts:133-143`）。

### 2.6 H2 关键设计：浮层、焦点与全局命令路由

**事实核查结论：**
- hover / IntelliSense：均为编辑器内 widget（`ContentHoverWidget extends ResizableContentWidget`，`editor/contrib/hover/browser/contentHover.ts:469`），位置随编辑器 layout，无容器依赖 → 零改动预期通过。
- `IContextViewService`：渲染进主窗口 `layoutService.activeContainer`（`platform/contextview/browser/contextViewService.ts:17-44`）；同页面嵌入不跨文档 → 右键菜单等正常，**无需定制 context view**。
- 焦点：组/编辑器焦点链路在 part 内部（`editorGroupView.doTrackFocus`），context key（`editorTextFocus`）正常设置 → Ctrl+F、F12、Ctrl+Z 等编辑器本地键位正常。
- **问题**：Ctrl+S 等走 `IEditorService.activeEditor/activeGroup` 的全局命令。同文档下 `MultiWindowParts.activePart = getPartByDocument(getActiveDocument())` 恒返回 mainPart（`browser/part.ts:207-225`、`dom.ts:884-890`），因此聚焦嵌入编辑器时保存目标仍是主编辑区文件。**需补丁 A（§4.1）。**

### 2.7 生命周期

- 销毁：`part.dispose()`（会 dispose groups）；同时 `disposable.dispose()`（registerPart 返回值，从 EditorParts 注销）并移除容器 DOM。
- PoC 阶段不实现"关闭嵌入区"命令（文档列为已知限制）；进程退出时无特殊处理。

---

## 三、终端侧设计

### 3.1 EmbeddedTerminalGroup 类

```ts
// contrib/agentPoC/browser/embeddedTerminalGroup.ts
import * as dom from 'vs/base/browser/dom';
import { Dimension } from 'vs/base/browser/dom';
import { Disposable, DisposableStore, IDisposable } from 'vs/base/common/lifecycle';
import { Emitter } from 'vs/base/common/event';
import { ITerminalInstance, ITerminalInstanceService } from 'vs/workbench/contrib/terminal/browser/terminal';
import { TerminalExitReason, TerminalLocation } from 'vs/platform/terminal/common/terminal';

interface ITabEntry {
    readonly id: number;
    readonly instance: ITerminalInstance;
    readonly pageElement: HTMLElement;   // 每 tab 独立 page div
    readonly tabElement: HTMLElement;    // tab 头
    readonly disposables: DisposableStore;
}

export class EmbeddedTerminalGroup extends Disposable {
    private readonly _tabStrip: HTMLElement;
    private readonly _pageContainer: HTMLElement;
    private readonly _tabs: ITabEntry[] = [];
    private _activeIndex = -1;
    private _lastDimension: Dimension | undefined;

    private readonly _onDidCloseLastTab = this._register(new Emitter<void>());
    readonly onDidCloseLastTab = this._onDidCloseLastTab.event;

    constructor(
        container: HTMLElement,
        @ITerminalInstanceService private readonly _terminalInstanceService: ITerminalInstanceService
    ) {
        super();
        // 结构：container > [tabStrip, pageContainer]
        container.classList.add('agent-embed-terminal');
        this._tabStrip = dom.append(container, dom.$('.agent-embed-tab-strip'));
        this._pageContainer = dom.append(container, dom.$('.agent-embed-page-container'));

        // ResizeObserver：容器尺寸 → 所有已 attach 实例 layout
        const ro = this._register(new dom.DisposableResizeObserver(() => this._layout()));
        this._register(ro.observe(container));

        // “+” 按钮
        const addButton = dom.append(this._tabStrip, dom.$('.agent-embed-tab-add'));
        addButton.textContent = '+';
        this._register(dom.addDisposableListener(addButton, 'click', () => this.newTerminal()));
    }

    get activeInstance(): ITerminalInstance | undefined {
        return this._tabs[this._activeIndex]?.instance;
    }

    async newTerminal(): Promise<ITerminalInstance> { /* §3.2 */ }
    switchTo(index: number): void { /* §3.3 */ }
    closeTab(index: number): void { /* §3.3 */ }
    private _layout(): void { /* 见下 */ }
}
```

### 3.2 创建单个终端（关键时序）

```ts
async newTerminal(): Promise<ITerminalInstance> {
    // 1) 直建裸实例（不经过 group/editor 服务）
    const instance = this._terminalInstanceService.createInstance({}, TerminalLocation.Panel);

    // 2) 自建 DOM 并加入文档（attach 的前提：容器 isConnected）
    const page = document.createElement('div');
    page.className = 'agent-embed-page';
    this._pageContainer.appendChild(page);
    const tab = document.createElement('div');
    tab.className = 'agent-embed-tab';
    this._tabStrip.insertBefore(tab, this._tabStrip.lastElementChild); // “+” 之前

    const entry: ITabEntry = { id: instance.instanceId, instance, pageElement: page, tabElement: tab, disposables: new DisposableStore() };
    this._tabs.push(entry);

    // 3) attach → 立即 layout（打开 containerReadyBarrier，用真实尺寸启动进程）
    instance.attachToElement(page);
    const dim = this._currentDimension();
    if (dim) instance.layout(dim);

    // 4) 事件
    entry.disposables.add(instance.onDisposed(() => this._removeTabEntry(entry)));
    entry.disposables.add(dom.addDisposableListener(tab, 'mousedown', () => this.switchTo(this._tabs.indexOf(entry))));

    // 5) 切换为 active（setVisible 触发 _open / _resize / forceRefresh）
    this.switchTo(this._tabs.length - 1);
    await instance.focusWhenReady();
    return instance;
}
```

时序依据（`terminalInstance.ts`）：
| 步骤 | 依据 |
|---|---|
| attach 无体系依赖，仅要求 `_container.isConnected` | `:847-867`；`_open` 前置检查 `:879-881` |
| 进程创建被 `_containerReadyBarrier` 门控（100ms 自动开） | `:460-465`、`:98` |
| `layout()` 会提前打开 barrier（`:1817`）并计算 cols/rows → `_resize()` | `:1796-1827` |
| 若错过 layout，将以 80×30 启动 | `:1464-1469`、`:100-101` |
| `setVisible(true)` → `_open()`（若 xterm 未就绪则 xterm ready 时自动 `_open`，`:810-812`）+ `_resize()` + `forceRefresh` | `:1283-1300` |
| target 用 `TerminalLocation.Panel`（背景色回退依赖 target） | `:2589-2601` |

**顺序红线**：`attachToElement` 必须在 `setVisible(true)` / xterm 就绪之前完成；否则 `_open()` 抛 "A container element needs to be set..."。

### 3.3 tab 切换与关闭

```ts
switchTo(index: number): void {
    if (index < 0 || index >= this._tabs.length) return;
    const prev = this._tabs[this._activeIndex];
    if (prev) {
        prev.instance.setVisible(false);
        prev.pageElement.style.display = 'none';
        prev.tabElement.classList.remove('active');
    }
    this._activeIndex = index;
    const next = this._tabs[index];
    next.pageElement.style.display = '';
    next.tabElement.classList.add('active');
    next.instance.setVisible(true);       // _open（若未开）+ _resize + forceRefresh
    const dim = this._currentDimension();
    if (dim) next.instance.layout(dim);   // 切回时用最新尺寸校正
    next.instance.focus();
}

closeTab(index: number): void {
    const entry = this._tabs[index];
    if (!entry) return;
    // dispose 不会摘 DOM（terminalInstance.ts:1147-1198），必须先 detach
    entry.instance.detachFromElement();   // :842-845
    entry.instance.dispose(TerminalExitReason.User);
    this._removeTabEntry(entry);          // 幂等：onDisposed 也可能触发
}

private _removeTabEntry(entry: ITabEntry): void {
    const i = this._tabs.indexOf(entry);
    if (i === -1) return;                 // 幂等保护
    this._tabs.splice(i, 1);
    entry.disposables.dispose();
    entry.pageElement.remove();
    entry.tabElement.remove();
    if (this._tabs.length === 0) {
        this._activeIndex = -1;
        this._onDidCloseLastTab.fire();   // 上层决定：保留空态 or 销毁整个嵌入区
    } else {
        this._activeIndex = -1;           // 强制重算
        this.switchTo(Math.min(i, this._tabs.length - 1));
    }
}
```

### 3.4 resize 转发

```ts
private _currentDimension(): Dimension | undefined {
    const rect = this._pageContainer.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return undefined;
    return new Dimension(Math.floor(rect.width), Math.floor(rect.height));
}

private _layout(): void {
    const dim = this._currentDimension();
    if (!dim) return;                     // 隐藏/零尺寸时跳过
    this._lastDimension = dim;
    for (const t of this._tabs) t.instance.layout(dim); // 隐藏 tab 的 layout 会被实例按 display:none 忽略，无害
}
```

依据：实例内部无 ResizeObserver；`layout → _resize（50ms debounce）→ xterm.raw.resize + processManager.setDimensions`（`terminalInstance.ts:1796-1885`）。

### 3.5 CSS（复刻原生作用域规则）

原生关键规则被限定在 `.pane-body.integrated-terminal` / `.terminal-editor` 下（`contrib/terminal/browser/media/terminal.css:73-95`），嵌入容器需等价复刻：

```css
/* contrib/agentPoC/browser/media/agentPoC.css */
.monaco-workbench .agent-embed-terminal {
    display: flex;
    flex-direction: column;
    height: 100%;
    position: relative;
    overflow: hidden;
}

.monaco-workbench .agent-embed-terminal .agent-embed-page-container {
    flex: 1 1 auto;
    position: relative;
    overflow: hidden;
}

.monaco-workbench .agent-embed-terminal .agent-embed-page {
    position: absolute;
    inset: 0;
}

/* 复刻 terminal.css:73-95 */
.monaco-workbench .agent-embed-terminal .terminal-wrapper {
    display: block;
    height: 100%;
    box-sizing: border-box;
}
.monaco-workbench .agent-embed-terminal .xterm {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
}

/* 简化 tab 栏（非验收重点） */
.monaco-workbench .agent-embed-terminal .agent-embed-tab-strip {
    display: flex;
    height: 30px;
    align-items: center;
    background: var(--vscode-terminal-background, var(--vscode-panel-background));
}
.monaco-workbench .agent-embed-terminal .agent-embed-tab { padding: 0 10px; cursor: pointer; }
.monaco-workbench .agent-embed-terminal .agent-embed-tab.active { border-bottom: 1px solid var(--vscode-terminal-tab-activeBorder, var(--vscode-focusBorder)); }
.monaco-workbench .agent-embed-terminal .agent-embed-tab-add { padding: 0 10px; cursor: pointer; }
```

替代方案（更省事但耦合 CSS）：给嵌入终端容器加 `terminal-editor` class 直接蹭现有规则；PoC 推荐显式 scoped CSS，避免 future 版本 CSS 变化。

### 3.6 主题 / 焦点 / 快捷键（零改动）

- 主题：`XtermTerminal` 自订阅 `themeService.onDidColorThemeChange`（`xterm/xtermTerminal.ts:268,487-498`），与容器无关 → T-3。
- 焦点：`TerminalInstance.focus()` → `xterm.raw.focus()`（`terminalInstance.ts:1207-1216`）；`focusWhenReady()` 可用（`:1218-1222`）。
- 快捷键：`_open()` 中 `attachCustomKeyEventHandler` 使用全局 `keybindingService.softDispatch`（`:918-1003`）→ Ctrl+C 透传 shell、Ctrl+` 等 workbench 快捷键正常 → T-6。

### 3.7 与原生体系的隔离（T-7 依据）

- 裸实例**不进入** `terminalService.instances`（该 getter 只合成 group/editor 服务实例，`terminalService.ts:95-97`）。
- 仅触发全局 `onDidCreateInstance`（`:195-198`，用于 profile 刷新与事件转发）与 `onDidDimensionsChanged` 期间的持久化 `_saveState()`（`:819-824`，只保存原生 group/editor 状态）——均为无害副作用。
- 不修改 `terminalService / terminalGroupService / terminalInstanceService` 任何行为。

### 3.8 可选 T-8（组内拆分）

两个实现选项：
- **S1（推荐 PoC）**：当前 tab 的 page 内建 flex 布局，两个 pane 各 attach 一个实例；ResizeObserver 中对每个 pane 分别 `layout`。~30 行。
- **S2（正式版可选）**：每个"可拆分 tab"复用一个 `TerminalGroup`（`terminalGroup.ts:258+`）：`group.attachToElement(tabPage)`，`group.layout(w,h)`；注意其 orientation 取自 panel 位置与 terminal 视图位置（`:483-485`），嵌入场景下取默认值可接受。Tab 切换用 `group.setVisible()`（`:520-525`）。

### 3.9 实现期增补（设计定稿后新增，均已落地）

实现过程中发现裸实例脱离 `TerminalTabbedView` 体系后丢失了三块原生能力，在 `embeddedTerminalGroup.ts` 内补齐：

1. **右键菜单**：原生菜单由 `TerminalTabbedView` 注册在 panel 容器上，裸实例没有。自建 Copy/Paste/Clear/New Terminal/Close Terminal 菜单，capture phase 拦截 `contextmenu`，经 `IContextMenuService` 弹出。
2. **Cmd+V / Ctrl+V 粘贴、Cmd+C / Ctrl+C 复制**：全局终端命令经 `terminalService.activeInstance` 解析目标，裸实例不在其中。嵌入终端聚焦时 `keydown` capture phase 自行处理（mac 用 metaKey；复制要求 `hasSelection()`）。
3. **`switchTo` 硬化**：xterm.js 构造异步，切 tab 时 `setVisible(true)` 可能早于 xterm 就绪而跳过初始 `_open`。`focusWhenReady()` 后补发一次 `setVisible(true)` + `layout()`（均幂等），并输出 `[agentPoC] tab N xterm opened` 诊断行。
4. **组销毁兜底**：`EmbeddedTerminalGroup.dispose()` 时逐个 dispose 剩余裸实例（它们不进 `terminalService.instances`，无人接管）。

---

## 四、核心补丁

### 4.1 补丁 A：`EditorParts.activePart` 焦点感知（H2 必需）

文件：`src/vs/workbench/browser/parts/editor/editorParts.ts`

```ts
import { getActiveDocument } from 'vs/base/browser/dom';

override get activePart(): EditorPart {
    // 同文档内嵌 part 无法通过 document 区分，按“焦点所在 part”优先
    const activeElement = getActiveDocument().activeElement;
    if (activeElement) {
        for (const part of this.parts) {
            if (part.element?.contains(activeElement)) {
                return part;
            }
        }
    }
    return super.activePart; // 原有逻辑：按 document 匹配（辅助窗口场景不受影响）
}
```

影响分析：
- 同页嵌入：聚焦嵌入编辑器 → Ctrl+S / 关闭 / 各类 `activeEditor` 命令落到嵌入 part；点回主编辑区 → 主 part。
- 辅助窗口：焦点在 aux 文档时，`part.element.contains(activeElement)` 对所有主文档 part 均为 false → fallback 原逻辑，行为不变。
- 焦点在非编辑器区域（如搜索框）：activeElement 不匹配任何 part → fallback，行为不变。

### 4.2 补丁 B：`registerPart` 补发初始 group 事件

文件：`src/vs/workbench/browser/parts/editor/editorParts.ts`

```ts
override registerPart(part: EditorPart): IDisposable {
    const disposables = this._register(new DisposableStore());
    disposables.add(super.registerPart(part));
    this.registerEditorPartListeners(part, disposables);

    // 新增：part 已 create（含初始 group）时补发事件，
    // 使 EditorService 为其 group 建立监听（对照 aux 流程的 :49 手动 fire）
    if (part.isReady && part.activeGroup) {
        this._onDidAddGroup.fire(part.activeGroup);
    }

    return disposables;
}
```

调用方（PoC 命令）因此按 **create → registerPart** 顺序即可，无需改动 aux 现有流程（aux 的 register 在 create 前，`part.isReady` 为 false，不受影响）。

### 4.3 补丁 C：注册 contribution

文件：`src/vs/workbench/workbench.common.main.ts`（import 列表追加）

```ts
import 'vs/workbench/contrib/agentPoC/browser/agentPoC.contribution';
```

---

## 五、命令设计

| 命令 ID | 参数（均可选） | 行为 |
|---|---|---|
| `agent.poc.openEmbedded` | `{ target?: string; containerId?: string; resource?: string }` | 获取/创建默认浮层容器（`#agent-embed-editor-<containerId>`），创建 `EmbeddedEditorPart`（create → registerPart → layout），打开当前活动文件（或指定 resource） |
| `agent.poc.openTerminalGroup` | `{ target?: string; containerId?: string; cwd?: string }` | 获取/创建浮层容器，创建 `EmbeddedTerminalGroup`，`newTerminal()` 开首个终端 |
| `agent.poc.newTerminal` | `{ containerId?: string }` | 在最近活动的嵌入终端组中 `newTerminal()`（无则报错提示） |

容器工厂（实现期从内联函数升级为独立类 `FloatingEmbedContainer`，见 §1.2）：

- 默认浮层：右下角 **900×480**（min 420×240），标题栏拖动、× 关闭（触发 `closeAllEmbeds()` 回收全部嵌入区）、CSS `resize: both` 缩放（下游 ResizeObserver 自动转发）。
- **z-index: 2550**（设计稿原为 3000，实测会压住右键菜单：workbench 层级为 context view 2575 > 浮层 > titlebar 2500）。
- 仍必须挂 `layoutService.mainContainer`（`.monaco-workbench` 内，主题 CSS 变量定义于此）。

实例注册表（contribution 模块级，按 area key 索引）：

```ts
const editorPartsByArea = new Map<string, { part: EmbeddedEditorPart; disposables: DisposableStore }>();
const terminalGroupsByArea = new Map<string, EmbeddedTerminalGroup>();
const floatingContainers = new Map<string, FloatingEmbedContainer>();
let lastActiveTerminalAreaId: string | undefined;
```

> 命令无参时使用默认浮层容器，用于快速演示"非原生容器"；验收时可用 devtools 在页面任意位置自建 div 传入 `target`。

---

## 六、文件改动清单（2026-12-06 实现后核对）

### 新增（实际规模）

| 文件 | 实际行数 | 设计预估 |
|---|---|---|
| `src/vs/workbench/contrib/agentPoC/browser/agentPoC.contribution.ts` | 292 | ~150 |
| `src/vs/workbench/contrib/agentPoC/browser/embeddedEditorPart.ts` | 47 | ~60 |
| `src/vs/workbench/contrib/agentPoC/browser/embeddedTerminalGroup.ts` | 305 | ~150 |
| `src/vs/workbench/contrib/agentPoC/browser/floatingEmbedContainer.ts` | 88 | （设计外新增） |
| `src/vs/workbench/contrib/agentPoC/browser/media/agentPoC.css` | 179 | ~60 |
| `myDoc/需求描述-修正版.md`、`myDoc/方案设计.md`、`myDoc/开发日志.md` | 文档 | — |

### 修改（核心补丁，实际 +29 行）

| 文件 | 改动 |
|---|---|
| `src/vs/workbench/browser/parts/editor/editorParts.ts` | 补丁 A（activePart 焦点感知，+17）+ 补丁 B（registerPart 补发事件，+8，含注释），合计 +26 |
| `src/vs/workbench/workbench.common.main.ts` | 补丁 C（+3：1 行 import + 注释） |

### 不修改（结论）

- `terminalService.ts` / `terminalGroupService.ts` / `terminalInstanceService.ts` / `terminalInstance.ts`
- `contextViewService.ts` / `auxiliaryEditorPart.ts`
- 主编辑区、终端 panel 的任何现有逻辑

---

## 七、实现顺序与工作量

| 阶段 | 内容 | 产出 |
|---|---|---|
| Day 1（已完成） | 代码分析 + 本文档 | 裁剪清单、补丁 A/B/C、类设计 |
| Day 2 | 终端先行：contribution + EmbeddedTerminalGroup + CSS + `agent.poc.openTerminalGroup/newTerminal`；验收 T-1~T-7 | 可演示里程碑（即使编辑器路线失败，终端成果保留） |
| Day 3 | 编辑器：EmbeddedEditorPart + 补丁 A/B/C + `agent.poc.openEmbedded`；验收 E-1~E-7 | 全部验收项 |
| 余量 0.5~1 | T-8 可选拆分；主区/aux 回归 | — |

---

## 八、验证步骤（对应验收项）

**终端**
1. 启动源码版 workbench，执行 `agent.poc.openTerminalGroup` → 右下浮层出现终端（T-1）。
2. `ls`、`vim` 全屏程序验证；Ctrl+C 中断（T-1/T-6）。
3. 拖动窗口/缩放浮层（或用 devtools 改容器尺寸）→ 字符网格重排、无残影（T-2）。
4. 命令面板切换主题（如 Light+ ↔ Dark+）→ xterm 配色同步（T-3）。
5. 点击 `+` 两次 → 3 个 tab，分别运行 `echo $RANDOM` 验证会话独立；点击 tab 切换（T-4）。
6. 关闭中间 tab → 进程终止、DOM 移除；逐个关闭至空 → 空态保留（T-5，定稿行为）。
7. Ctrl+` 打开主 panel 终端 → 主终端正常、与嵌入终端互不干扰（T-7）。
8. （可选）T-8：当前 tab 内拆分并排。

**编辑器**
1. 执行 `agent.poc.openEmbedded`（或带 `target` 指定容器）→ 文件显示于嵌入容器（E-1）。
2. 输入、修改 → dirty 圆点/标题变化正确（E-2）。
3. 悬停符号 → hover 位置正确（E-3）。
4. 输入触发补全 → 位置正确、键盘上下选择可用（E-4）。
5. 点击嵌入编辑器聚焦 → 输入 Ctrl+S，**验证保存的是嵌入区文件**；Ctrl+F 查找正常；点回主编辑区再 Ctrl+S → 保存主区文件（E-5）。
6. ResizeObserver 触发（缩放浮层）→ 编辑器重排正常（E-6）。
7. 打开辅助窗口并聚焦其中编辑器 → Ctrl+S、锁组等行为与改动前一致（E-7）。

---

## 九、已知限制（PoC 边界）

1. 嵌入 part 注册后进入 `IEditorGroupsService.getGroups()`，会被"关闭所有编辑器 / 全部保存"等全局操作覆盖（与 aux window 同等行为）。
2. 无"关闭嵌入区"命令；容器销毁与 part/实例 dispose 的产品化逻辑留待正式阶段。
3. 不做持久化/恢复（`restorePreviousState: false`、`saveState` no-op）。
4. T-8 拆分采用手工 flex（S1），未接入 sash 拖拽。
5. 嵌入终端不参与 `terminalService` 的原生 tab/下拉/状态列表等 UI。
6. 全局终端命令（`workbench.action.terminal.paste/copy` 等）对裸实例无效（经 `terminalService.activeInstance` 解析目标，裸实例不在其中）；嵌入终端的粘贴/复制由 §3.9 的 capture 处理兜底，其余全局终端命令（如 kill、split）不可达。
