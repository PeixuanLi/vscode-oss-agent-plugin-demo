/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (agent workspace docs: section refs and CJK notes in comments)

import 'vs/css!./media/agentWorkspace';

import * as dom from 'vs/base/browser/dom';
import { mainWindow } from 'vs/base/browser/window';
import { Codicon } from 'vs/base/common/codicons';
import { KeyCode } from 'vs/base/common/keyCodes';
import { toDisposable } from 'vs/base/common/lifecycle';
import { ThemeIcon } from 'vs/base/common/themables';
import { URI } from 'vs/base/common/uri';
import { localize } from 'vs/nls';
import { ICommandService } from 'vs/platform/commands/common/commands';
import { IConfigurationService } from 'vs/platform/configuration/common/configuration';
import { IContextKey, IContextKeyService } from 'vs/platform/contextkey/common/contextkey';
import { IEditorOptions } from 'vs/platform/editor/common/editor';
import { IInstantiationService } from 'vs/platform/instantiation/common/instantiation';
import { INotificationService } from 'vs/platform/notification/common/notification';
import { IStorageService, StorageScope, StorageTarget } from 'vs/platform/storage/common/storage';
import { IThemeService } from 'vs/platform/theme/common/themeService';
import { LayoutPriority } from 'vs/base/browser/ui/splitview/splitview';
import { Part } from 'vs/workbench/browser/part';
import { EditorParts } from 'vs/workbench/browser/parts/editor/editorParts';
import { IEditorPartsView } from 'vs/workbench/browser/parts/editor/editor';
import { AgentWorkspaceCommandId, AgentWorkspaceTab, IAgentWorkspaceService, IAgentWorkspaceSnapshot, IAgentWorkspaceTerminalInfo, IAgentWorkspaceToolArea } from 'vs/workbench/contrib/agentWorkspace/common/agentWorkspace';
import { AgentWorkspaceContext } from 'vs/workbench/contrib/agentWorkspace/browser/agentWorkspaceContext';
import { EmbeddedEditorPart } from 'vs/workbench/contrib/agentWorkspace/browser/embeddedEditorPart';
import { EmbeddedTerminalGroup } from 'vs/workbench/contrib/agentWorkspace/browser/embeddedTerminalGroup';
import { IEditorGroupsService } from 'vs/workbench/services/editor/common/editorGroupsService';
import { IEditorService } from 'vs/workbench/services/editor/common/editorService';
import { IWorkbenchLayoutService, Parts } from 'vs/workbench/services/layout/browser/layoutService';

/**
 * The agent workspace tool area (`--agent-workspace`): a grid-serializable part on the
 * right of the side bar hosting the two VS Code core capabilities the Agent works with.
 *
 *   ToolAreaPart
 *   ├─ tabBar   (self-drawn: [Editor] [Terminal] ……… [open normal VS Code])
 *   ├─ editorHolder   → a complete `EmbeddedEditorPart` (tabs / split / keybindings)
 *   └─ terminalHolder → `EmbeddedTerminalGroup` (dropdown of native `TerminalGroup`s)
 *
 * Registered like `AuxiliaryBarPart` (Parts enum / viewMap / setPartHidden / size
 * persistence in `layout.ts`). The primary tab is self-drawn because it is a product
 * concept, not a VS Code one; switching hides a holder with `display:none` and both
 * sides stay alive (POC "hidden keeps content alive" result).
 */
export class ToolAreaPart extends Part implements IAgentWorkspaceToolArea {

	static readonly ID = Parts.TOOLAREA_PART;
	static readonly primaryTabStorageKey = 'agentWorkspace.primaryTab';

	override readonly minimumWidth: number = 300;
	override readonly maximumWidth: number = Number.POSITIVE_INFINITY;
	override readonly minimumHeight: number = 0;
	override readonly maximumHeight: number = Number.POSITIVE_INFINITY;
	// Like the editor part: absorb width left over after the (low priority) side bar
	readonly priority: LayoutPriority = LayoutPriority.Normal;

	private _currentTab!: AgentWorkspaceTab;
	private _tabBar!: HTMLElement;
	private _editorTab!: HTMLElement;
	private _terminalTab!: HTMLElement;
	private _content!: HTMLElement;
	private _editorHolder!: HTMLElement;
	private _terminalHolder!: HTMLElement;

	private _editorPart: EmbeddedEditorPart | undefined;
	private _editorPartContainer!: HTMLElement;
	private _terminalGroup: EmbeddedTerminalGroup | undefined;
	private readonly _toolAreaTabKey: IContextKey<string>;
	private readonly _storageService: IStorageService;

	constructor(
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupService: IEditorGroupsService,
		@ICommandService private readonly _commandService: ICommandService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAgentWorkspaceService private readonly _agentWorkspaceService: IAgentWorkspaceService,
		@IContextKeyService contextKeyService: IContextKeyService
	) {
		super(Parts.TOOLAREA_PART, { hasTitle: true }, themeService, storageService, layoutService);
		this._storageService = storageService;

		const storedTab = this._storageService.get(ToolAreaPart.primaryTabStorageKey, StorageScope.PROFILE);
		this._currentTab = storedTab === 'terminal' ? 'terminal' : 'editor';
		this._toolAreaTabKey = AgentWorkspaceContext.ToolAreaTab.bindTo(contextKeyService);
		this._toolAreaTabKey.set(this._currentTab);
	}

	override create(parent: HTMLElement, options?: object): void {
		// `createContentArea` applies the initial tab and needs `this.element`
		this.element = parent;
		super.create(parent, options);
	}

	protected override createTitleArea(parent: HTMLElement): HTMLElement {
		this._tabBar = dom.append(parent, dom.$('.title.agent-toolarea-tabbar'));

		this._editorTab = this._createPrimaryTab(dom.append(this._tabBar, dom.$('.agent-toolarea-tab.editor')), 'editor', localize('agentWorkspace.tab.editor', "Editor"));
		this._terminalTab = this._createPrimaryTab(dom.append(this._tabBar, dom.$('.agent-toolarea-tab.terminal')), 'terminal', localize('agentWorkspace.tab.terminal', "Terminal"));

		dom.append(this._tabBar, dom.$('.agent-toolarea-tabbar-spacer'));

		// "Open normal VS Code": spawns a second instance without `--agent-workspace`.
		// The implementation lives in the Agent extension (needs Node access to spawn);
		// the core only triggers the command.
		const icon = dom.append(this._tabBar, dom.$('.agent-toolarea-icon'));
		icon.classList.add(...ThemeIcon.asClassNameArray(Codicon.multipleWindows));
		icon.title = localize('agentWorkspace.openNormalVSCode', "Open Normal VS Code");
		icon.setAttribute('role', 'button');
		icon.tabIndex = 0;
		this._register(dom.addDisposableListener(icon, dom.EventType.CLICK, () => this._openNormalVSCode()));
		this._register(dom.addStandardDisposableListener(icon, dom.EventType.KEY_DOWN, (event: KeyboardEvent) => {
			if (event.keyCode === KeyCode.Enter || event.keyCode === KeyCode.Space) {
				event.preventDefault();
				this._openNormalVSCode();
			}
		}));

		return this._tabBar;
	}

	private _openNormalVSCode(): void {
		const notificationService = this._notificationService;
		this._commandService.executeCommand(AgentWorkspaceCommandId.OpenNormalVSCode)
			.catch(() => notificationService.info(localize('agentWorkspace.openNormalVSCode.missing', "The Agent extension is not installed: 'agentWorkspace.openNormalVSCode' has no implementation. Start without --agent-workspace to get a normal VS Code window.")));
	}

	private _createPrimaryTab(tab: HTMLElement, kind: AgentWorkspaceTab, label: string): HTMLElement {
		const text = dom.append(tab, dom.$('.agent-toolarea-tab-label'));
		text.textContent = label;
		tab.setAttribute('role', 'tab');
		this._register(dom.addDisposableListener(tab, dom.EventType.CLICK, () => this.switchTab(kind, /* focus */ true)));
		return tab;
	}

	protected override createContentArea(parent: HTMLElement): HTMLElement {
		this._content = dom.append(parent, dom.$('.content.agent-toolarea-content'));
		this._editorHolder = dom.append(this._content, dom.$('.agent-toolarea-holder.editor'));
		this._terminalHolder = dom.append(this._content, dom.$('.agent-toolarea-holder.terminal'));

		// Editor: a complete EditorPart (POC `EmbeddedEditorPart`). Created eagerly so
		// that quick open / `openEditor` routing (patch D) has its target from the start.
		this._editorPartContainer = dom.append(this._editorHolder, dom.$('.part.editor'));
		this._editorPartContainer.setAttribute('role', 'main');
		this._editorPartContainer.style.position = 'relative';
		this._editorPartContainer.style.height = '100%';

		const editorPartsView = this._editorGroupService as unknown as IEditorPartsView;
		this._editorPart = this._instantiationService.createInstance(EmbeddedEditorPart, editorPartsView);
		this._editorPart.create(this._editorPartContainer, { restorePreviousState: false });
		this._register(editorPartsView.registerPart(this._editorPart)); // patch B compensates the create → register order
		(this._editorGroupService as EditorParts).registerAgentPart(this._editorPart); // patch D: `activePart` routing

		// The part has no automatic layout driver: forward container resizes
		const editorResizeObserver = new ResizeObserver(() => this._layoutEditorPart());
		editorResizeObserver.observe(this._editorPartContainer);
		this._register(toDisposable(() => editorResizeObserver.disconnect()));

		this._applyTab(this._currentTab, false);

		this._register(this._agentWorkspaceService.registerToolArea(this));

		return this._content;
	}

	override layout(width: number, height: number, top: number, left: number): void {
		super.layout(width, height, top, left);

		// Title (tab bar) + content
		this.layoutContents(width, height);

		// Content may have changed size without a box change of the inner containers
		// (e.g. when the grid grows the part): lay out the embedded content explicitly.
		this._layoutEditorPart();
		this._terminalGroup?.layout();
	}

	/** Hands focus to the active editor or terminal (used by `Layout.focus()` / `focusPart`). */
	focus(): void {
		if (this._currentTab === 'terminal') {
			const instance = this._terminalGroup?.activeInstance;
			if (instance) {
				instance.focus();
				return;
			}
			this._terminalHolder.focus();
			return;
		}

		this._editorPart?.activeGroup.focus();
	}

	override toJSON(): object {
		return { type: Parts.TOOLAREA_PART };
	}

	//#region IAgentWorkspaceToolArea

	get currentTab(): AgentWorkspaceTab {
		return this._currentTab;
	}

	get editorPart(): EmbeddedEditorPart | undefined {
		return this._editorPart;
	}

	switchTab(tab: AgentWorkspaceTab, focus = false): void {
		this._applyTab(tab, focus);
	}

	async openFile(resource: URI, options?: IEditorOptions, preserveFocus?: boolean): Promise<void> {
		if (this._autoSwitch()) {
			this._applyTab('editor', false);
		}

		const part = this._editorPart;
		if (!part) {
			await this._editorService.openEditor({ resource, options }, undefined);
			return;
		}

		// Reveal an already opened editor in the group that has it, otherwise open
		// pinned in the active group of the tool area.
		const targetGroup = part.groups.find(group => group.editors.some(editor => editor.resource?.toString() === resource.toString()))
			?? part.activeGroup;
		await this._editorService.openEditor({ resource, options: { pinned: true, preserveFocus, ...options } }, targetGroup);
	}

	async closeFile(resource: URI): Promise<void> {
		const part = this._editorPart;
		if (!part) {
			return;
		}
		for (const group of part.groups) {
			const editor = group.editors.find(candidate => candidate.resource?.toString() === resource.toString());
			if (editor) {
				await group.closeEditor(editor, { preserveFocus: this._currentTab !== 'editor' });
			}
		}
	}

	async createTerminal(cwd?: string, name?: string, split?: boolean): Promise<number> {
		if (this._autoSwitch()) {
			this._applyTab('terminal', false);
		}
		const instance = await this._getOrCreateTerminalGroup().createTerminal({ cwd, name }, !!split);
		return instance.instanceId;
	}

	async sendText(terminalId: number, text: string, shouldExecute?: boolean): Promise<void> {
		if (this._autoSwitch()) {
			this._applyTab('terminal', false);
		}
		await this._getOrCreateTerminalGroup().sendText(terminalId, text, !!shouldExecute);
	}

	async closeTerminal(terminalId: number): Promise<void> {
		this._terminalGroup?.closeTerminal(terminalId);
	}

	getTerminalOutput(terminalId: number): string | undefined {
		return this._terminalGroup?.getTerminalOutput(terminalId);
	}

	async renameTerminal(terminalId: number, name: string): Promise<void> {
		await this._terminalGroup?.renameTerminal(terminalId, name);
	}

	getTerminalInfos(): IAgentWorkspaceTerminalInfo[] {
		return this._terminalGroup?.getTerminalInfos() ?? [];
	}

	get activeTerminalId(): number | undefined {
		return this._terminalGroup?.activeTerminalId;
	}

	hasTerminalFocus(): boolean {
		return !!this._terminalGroup?.hasFocus();
	}

	getSnapshot(): IAgentWorkspaceSnapshot {
		const layoutService = this.layoutService;
		const isVisible = (part: Parts): boolean => (layoutService.isVisible as (part: Parts, window: Window) => boolean)(part, mainWindow);
		const measure = (part: Parts): number => Math.round((layoutService.getContainer as (window: Window, part: Parts) => HTMLElement | undefined)(mainWindow, part)?.getBoundingClientRect().width ?? 0);
		const part = this._editorPart;
		return {
			tab: this._currentTab,
			mode: layoutService.agentWorkspaceLayoutMode,
			toolAreaWidth: measure(Parts.TOOLAREA_PART),
			sideBarWidth: measure(Parts.SIDEBAR_PART),
			toolAreaVisible: isVisible(Parts.TOOLAREA_PART),
			sideBarVisible: isVisible(Parts.SIDEBAR_PART),
			editorGroupCount: part?.groups.length ?? 0,
			openEditorCount: part?.groups.reduce((total, group) => total + group.editors.length, 0) ?? 0,
			activeEditor: part?.activeGroup.activeEditor?.resource?.toString(),
			terminals: this.getTerminalInfos(),
			nativeHidden: {
				activityBar: !isVisible(Parts.ACTIVITYBAR_PART),
				editor: !isVisible(Parts.EDITOR_PART),
				panel: !isVisible(Parts.PANEL_PART),
				statusBar: !isVisible(Parts.STATUSBAR_PART),
				auxiliaryBar: !isVisible(Parts.AUXILIARYBAR_PART)
			}
		};
	}

	//#endregion

	//#region Internals

	private _autoSwitch(): boolean {
		return this._configurationService.getValue<boolean>('agentWorkspace.autoSwitchOnAgentAction') !== false;
	}

	private _applyTab(tab: AgentWorkspaceTab, focus: boolean): void {
		this._currentTab = tab;
		this._toolAreaTabKey.set(tab);
		this._storageService.store(ToolAreaPart.primaryTabStorageKey, tab, StorageScope.PROFILE, StorageTarget.MACHINE);

		const isEditor = tab === 'editor';
		this._editorHolder.classList.toggle('active', isEditor);
		this._terminalHolder.classList.toggle('active', !isEditor);
		this._editorTab.classList.toggle('active', isEditor);
		this._terminalTab.classList.toggle('active', !isEditor);
		this._editorTab.setAttribute('aria-selected', String(isEditor));
		this._terminalTab.setAttribute('aria-selected', String(!isEditor));
		this.element.classList.toggle('tab-editor', isEditor);
		this.element.classList.toggle('tab-terminal', !isEditor);

		if (!isEditor) {
			this._getOrCreateTerminalGroup(); // lazy: the terminal area is built on first use
			this._terminalGroup?.layout();
		} else {
			this._layoutEditorPart();
		}

		if (focus) {
			this.focus();
		}

		this._onDidChange.fire(undefined);
	}

	private _getOrCreateTerminalGroup(): EmbeddedTerminalGroup {
		if (!this._terminalGroup) {
			this._terminalGroup = this._register(this._instantiationService.createInstance(EmbeddedTerminalGroup, this._terminalHolder));
			this._terminalGroup.onDidChange(() => this._onDidChange.fire(undefined));
		}
		return this._terminalGroup;
	}

	private _layoutEditorPart(): void {
		const part = this._editorPart;
		if (!part) {
			return;
		}
		const width = Math.floor(this._editorPartContainer.clientWidth);
		const height = Math.floor(this._editorPartContainer.clientHeight);
		if (width > 0 && height > 0) {
			part.layout(width, height, 0, 0);
		}
	}

	//#endregion
}
