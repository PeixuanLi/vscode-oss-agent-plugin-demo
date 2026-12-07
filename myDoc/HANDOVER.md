# HANDOVER — Agent 工作区 v4.0（vscode-1.85.1）

> 交接日期：2026-12-07（第二轮验证完成）。详细实现与验证证据见《完整实现日志.md》（§八 = 第二轮记录）；需求/设计见《完整需求.md》《完整方案设计.md》。
> 一句话状态：**全部完成：dev 构建冒烟 59/59、GUI 检查 20/20、单测 3/3、两实例 editor-flow 全过；重新打包后打包版冒烟亦 59/59（含 openNormalVSCode 打包模式实机验证）。本轮修复终端下拉三处显示缺陷、列分隔 sash 拖动、单测 fixture、启动脚本 bash 3.2 空数组（打包路径此前不可用）。人工目验项经用户决定跳过。**

---

## 一、当前状态

| 需求块 | 状态 | 证据 |
|---|---|---|
| 启动与隔离（3.1） | ✅ | `scripts/agent-workspace.sh`（隔离目录 / 纯净 settings / `--agent-workspace` / dev 与打包自动选择） |
| 布局与调节（3.2）：左 Sidebar + 右 ToolAreaPart、拖拽、隐藏/展开/最大化、记忆、快捷键与命令 | ✅ | 冒烟 S1/S2/S7/S9 + **GUI B-1 分界线拖动（本轮修复后首次通过）** |
| 编辑器能力（3.3）：完整 EditorPart、页签、分屏、快捷键 | ✅（原生） | 冒烟 S3 + 两实例 GUI editor-flow |
| 终端能力（3.4）：TerminalGroup 列表、下拉、分屏、分隔条、重命名、关闭、右键/快捷键、主题跟随 | ✅ | 冒烟 S4/S5/S6 + **GUI 20/20（本轮修下拉显示）** |
| Agent 接口（3.5）：命令族 + 输出事件桥（合批/背压） | ✅ | 冒烟 S4.4/4.9~4.12/S7 |
| 稳定性与兼容（3.6）：页签联动、隐藏保活、关闭无残留 | ✅ | 冒烟 S3.1/S4.4/S5/S6/S8 |
| POC 移除 | ✅ | `contrib/agentPoC` 已删 |
| 单元测试（补丁 A/B/D） | ✅ 3/3 | `--browser chromium --grep "agent workspace patches"`（本轮修 fixture 后全过） |
| GUI 检查脚本 | ✅ 20/20 | `scripts/agent-workspace-gui/cdp-gui-checks.mjs`（本轮修 4 处脚本缺陷，含首次通过的 T-2/E-6/B-1） |
| 人工目验项 | ⏭️ 跳过 | **用户决定忽略**（下拉开合已由 DOM/菜单模型断言覆盖，见实现日志 §八.6） |
| 重新打包 | ✅ | `yarn gulp vscode-darwin-arm64`（08:39 产物）→ 打包版冒烟 **59/59**，`scripts/agent-workspace.sh` 打包路径顺带修复（bash 3.2 空数组） |

本轮产品修复（详见实现日志 §八）：
- 终端下拉三处显示缺陷：▼ codicon 不渲染（`dom.$` 标签名陷阱）、动作按钮 icon+文字重叠（`label` 默认值）、菜单组条目空 label（`group.title` 暂态）——`embeddedTerminalGroup.ts`。
- 列分隔 sash 拖动失效：agent 启动只写 state 键未传播网格可见性，隐形视图边界 sash 叠压——`layout.ts` `createWorkbenchLayout` 一次性 `setViewVisible` 同步。
- 单测 fixture：mainPart 容器游离导致 `focus()` 静默失败——`editorGroupsService.test.ts`。

---

## 二、代码地图

**核心补丁（升级时按此重放）**
- `src/vs/platform/environment/common/argv.ts`、`node/argv.ts`：`--agent-workspace`
- `src/vs/workbench/services/layout/browser/layoutService.ts`：`Parts.TOOLAREA_PART`、`AgentWorkspaceLayoutMode`、`isAgentWorkspaceEnabled`、`isAgentWorkspace`、`agentWorkspaceLayoutMode`、`setAgentWorkspaceLayout`、`setPartSize`
- `src/vs/workbench/browser/layout.ts`：`applyAgentWorkspaceState` / `applyAgentWorkspaceLayoutMode` / `setToolAreaHidden` / 扁平中段 / guard / 焦点改向 / `restore` 路由 / 三个 `TOOLAREA_*` 状态键 / **`createWorkbenchLayout` 网格可见性同步（本轮新增）**
- `src/vs/workbench/browser/workbench.ts`：`renderWorkbench` 创建 `.part.toolarea` 容器
- `src/vs/workbench/browser/parts/editor/editorParts.ts`：补丁 A/B（POC）+ 补丁 D `registerAgentPart`
- `src/vs/workbench/test/browser/workbenchTestServices.ts`：`TestLayoutService` 新成员
- `src/vs/workbench/workbench.common.main.ts`、`build/lib/i18n.resources.json`

**ext-host 桥**
- `src/vs/workbench/api/common/extHost.protocol.ts`（形状 + `MainThreadAgentWorkspace`/`ExtHostAgentWorkspace` 代理 id）
- `src/vs/workbench/api/browser/mainThreadAgentWorkspace.ts`（合批 + 背压）、`extensionHost.contribution.ts`（import）
- `src/vs/workbench/api/common/extHostAgentWorkspace.ts`、`extHost.api.impl.ts`（**必须在 `assertRegistered` 之前 `rpcProtocol.set`**）
- `src/vscode-dts/vscode.d.ts`：`vscode.agentWorkspace` 命名空间 + 参数类型

**功能模块** `src/vs/workbench/contrib/agentWorkspace/`：`common/agentWorkspace.ts`、`browser/{agentWorkspaceService,embeddedEditorPart,embeddedTerminalGroup,toolAreaPart,agentApi,agentWorkspaceContext,agentWorkspace.contribution}.ts`、`browser/media/agentWorkspace.css`

**脚本 / 插件**：`scripts/agent-workspace.sh`、`scripts/agent-workspace-smoke.sh`、`scripts/agent-workspace-gui/*`、`agent-extension/agent-ui/{package.json,extension.js,media/agent.svg}`

**测试**：`src/vs/workbench/services/editor/test/browser/editorGroupsService.test.ts`（末尾 suite；本轮修 fixture）

---

## 三、如何构建 / 启动 / 验证

```bash
# 构建（Node 18 + SDKROOT；详见 memory: vscode-1851-build-env）
source ~/.nvm/nvm.sh && nvm use 18
export SDKROOT=/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk
yarn compile                                   # → out/（约 1.3 分钟）
npx tsc -p src/tsconfig.json --noEmit          # 全量类型检查（约 30s；argv.test.ts 两条为基线既有）
node build/lib/layersChecker.js                # 层级检查
npx tsc -p src/tsconfig.vscode-dts.json && npx tsc -p src/tsconfig.vscode-proposed-dts.json

# 启动（dev 构建；不加 AGENT_WORKSPACE_DEV 则优先用 ../VSCode-darwin-arm64 打包版）
AGENT_WORKSPACE_DEV=1 scripts/agent-workspace.sh .          # 默认隔离目录 ~/.agent-workspace
AGENT_WORKSPACE_HOME=/tmp/aw AGENT_WORKSPACE_DEV=1 scripts/agent-workspace.sh /some/folder

# 自动化冒烟（三阶段，约 40s；报告在 /tmp/agent-workspace-smoke/report.jsonl.phase*）
AGENT_WORKSPACE_DEV=1 scripts/agent-workspace-smoke.sh .

# GUI 键盘/鼠标检查（需 Node ≥22 的全局 WebSocket；先启动带远程调试端口的实例）
AGENT_WORKSPACE_DEV=1 AGENT_WORKSPACE_HOME=/tmp/aw scripts/agent-workspace.sh . --remote-debugging-port=9335 --skip-welcome
node scripts/agent-workspace-gui/editor-flow.sh 9335 '.part.toolarea .part.editor'   # 编辑器键盘流
node scripts/agent-workspace-gui/cdp-gui-checks.mjs 9335                             # 终端/分屏/缩放/分界线（20 项）
node scripts/agent-workspace-gui/editor-flow.sh 9336 '.part.editor'                  # 正常实例（不带 --agent-workspace，端口自起）

# 单元测试（浏览器 runner；首次需 npx playwright install chromium）
node test/unit/browser/index.js --browser chromium --grep "agent workspace patches"
```

> 脚本注意（本轮验证沉淀，详见实现日志 §八.5/§八.7）：
> - 动作按钮是 icon-only，定位用 `aria-label` 而非文本。
> - `Emulation.setDeviceMetricsOverride` 会真实改变 Electron 窗口尺寸；清除后紧跟的首个拖动偶发不生效（≥0.5s 后恢复），检查脚本已加稳定重试。
> - 缩放/分界线检查前把终端重置为单个未分屏组，避免分屏态 per-pane cols 误报。
> - 原生菜单（下拉/右键）CDP 截不到也关不掉；插桩 `ContextMenuService.showContextMenu` 看菜单模型。屏幕锁定时合成键盘/鼠标（osascript）报 -25200，真实输入闭环无法自动化。

---

## 四、接手后剩余事项

1. 可选增强（非本轮范围，均不阻塞）：右栏终端页签联动命令的 `preserveFocus` 语义、终端输出按组 id 聚合。
2. 无其他待办：dev 与打包版冒烟均 59/59，GUI 检查 20/20，单测 3/3。

---

## 五、关键设计决策（已拍板，勿反复）

- 门控只看 `--agent-workspace`（同步、不依赖插件是否安装）；浏览器层结构化读 `args`（层级检查禁用 native 类型）。
- 左栏 = 原生 Sidebar + 扩展 webview view（`retainContextWhenHidden`）；视图容器 id 必须为 `agentWorkspace-agentViewContainer`（注册名 `workbench.view.extension.agentWorkspace-agentViewContainer`）。
- 右栏 = 单个 grid Part `TOOLAREA_PART`；网格中段**扁平**（嵌套分支会占空吸收空间，见实现日志 §四.1）。
- 三态 = 单一持久化键 `toolArea.mode`；侧栏可见性即最大化维度；Ctrl+B 复用为最大化切换。
- agent 模式下 zen mode / 面板位置对齐 / 侧栏位置命令 no-op；原生区一律保持隐藏（state 键 + CSS 类为真源，`createWorkbenchLayout` 末尾按 state 同步**网格层可见性**——这是 sash 行为正确的前提，勿删）。
- 终端用原生 `TerminalGroup` 列表（一组一下拉项，重命名/关闭作用于组）；实例不进 terminalService（隔离即特性）；输出经主侧 16ms/4KB 合批 + 在途背压推送。
- `openNormalVSCode` 实现在 Agent 插件侧（ext host 内 spawn，剔除 `ELECTRON_RUN_AS_NODE` 等；主二进制由 `process.execPath` 推导）。
- 右键菜单/下拉在桌面是原生 Electron 菜单（非 DOM），关闭走 Electron 原生回调。
- 图标元素一律 `dom.$('.codicon.codicon-x')` 点分形式——`dom.$` 收空格分隔类串会把首段当标签名（本轮踩坑）；icon-only `ActionViewItem` 必须显式 `label: false`。

---

## 六、已知限制 / 风险提示

- `vscode.window.terminals` 会包含右栏终端的惰性句柄（generic forwarding），`sendText/show/dispose` 对其无效；一律用 `agentWorkspace.*`。
- `getTerminalOutput` 封顶 5000 行 / 256KB；高输出时慢消费者会收到截断标记（设计如此）。
- `workbench.editor.revealIfOpen` 等极少数直接依赖 `mainPart` 的路径（`layout.ts` resizePart editor 分支、`partOptions` 变更）不覆盖右栏（设计 §3.2 已列为回归项）。
- 打包版 `../VSCode-darwin-arm64/Code - OSS.app` 为 2026-12-07 08:39 构建（含本轮全部修复），打包版冒烟 59/59；下次源码变更后需重跑 `yarn gulp vscode-darwin-arm64`。
- 示例插件 `agent-ui` 是产品 Agent 插件的占位实现（webview 演示 + 冒烟驱动）；真正的 Agent UI 需按同一契约（视图容器 id、`agentWorkspace.*` 命令、`vscode.agentWorkspace` 事件）实现。
- 终端条动作按钮 icon-only 后依赖 `aria-label` 语义（无可见文字）；如需文字提示可加自定义 tooltip。
