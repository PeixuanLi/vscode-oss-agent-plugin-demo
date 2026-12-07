/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (agent workspace docs: section refs and CJK notes in comments)

import * as dom from 'vs/base/browser/dom';
import { ActionBar, ActionsOrientation } from 'vs/base/browser/ui/actionbar/actionbar';
import { ActionViewItem } from 'vs/base/browser/ui/actionbar/actionViewItems';
import { AnchorAlignment } from 'vs/base/browser/ui/contextview/contextview';
import { Action, IAction, Separator } from 'vs/base/common/actions';
import { Codicon } from 'vs/base/common/codicons';
import { Emitter } from 'vs/base/common/event';
import { Disposable, DisposableStore, toDisposable } from 'vs/base/common/lifecycle';
import { isMacintosh } from 'vs/base/common/platform';
import { ThemeIcon } from 'vs/base/common/themables';
import { localize } from 'vs/nls';
import { IClipboardService } from 'vs/platform/clipboard/common/clipboardService';
import { IQuickInputService } from 'vs/platform/quickinput/common/quickInput';
import { IContextMenuService } from 'vs/platform/contextview/browser/contextView';
import { IInstantiationService } from 'vs/platform/instantiation/common/instantiation';
import { IShellLaunchConfig, TerminalExitReason } from 'vs/platform/terminal/common/terminal';
import { IAgentWorkspaceService, IAgentWorkspaceTerminalInfo } from 'vs/workbench/contrib/agentWorkspace/common/agentWorkspace';
import { ITerminalGroup, ITerminalInstance } from 'vs/workbench/contrib/terminal/browser/terminal';
import { TerminalGroup } from 'vs/workbench/contrib/terminal/browser/terminalGroup';

interface IGroupEntry {
	/** API id of the group: instance id of its first instance ("terminalId" for the Agent). */
	readonly id: number;
	readonly group: ITerminalGroup;
	readonly page: HTMLElement;
	readonly disposables: DisposableStore;
}

/**
 * Terminal area of the agent workspace tool area: a list of native `TerminalGroup`s
 * (POC design §3.8 "S2" route). One dropdown entry per group; selecting an entry shows
 * that group (`setVisible(true)`, others hidden) so a group's split instances are visible
 * side by side. Rename / close act on the whole group.
 *
 * The instances do not join `terminalService` / `terminalGroupService`: isolation from
 * the (hidden) native panel is a feature (POC T-7), at the price that global terminal
 * commands do not reach them. The essentials (context menu, copy / paste, clear) are
 * provided here; the Agent API drives them through `IAgentWorkspaceToolArea`.
 */
export class EmbeddedTerminalGroup extends Disposable {

	private readonly _element: HTMLElement;
	private readonly _bar: HTMLElement;
	private readonly _dropdownTrigger: HTMLElement;
	private readonly _dropdownLabel: HTMLElement;
	private readonly _pagesContainer: HTMLElement;
	private readonly _groups: IGroupEntry[] = [];
	private _activeIndex = -1;
	private readonly _listenedInstances = new Set<ITerminalInstance>();

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _onDidCloseLastGroup = this._register(new Emitter<void>());
	readonly onDidCloseLastGroup = this._onDidCloseLastGroup.event;

	constructor(
		container: HTMLElement,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IContextMenuService private readonly _contextMenuService: IContextMenuService,
		@IClipboardService private readonly _clipboardService: IClipboardService,
		@IAgentWorkspaceService private readonly _agentWorkspaceService: IAgentWorkspaceService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService
	) {
		super();

		// Own root element inside the holder: the holder is the (absolute, toggled)
		// `display` box of the tool area and must not double as the flex column.
		this._element = dom.append(container, dom.$('.agent-workspace-terminal'));

		// --- Bar: [▼ label] [+] [⫶] [✎] [🗑] ---
		this._bar = dom.append(this._element, dom.$('.agent-terminal-bar'));
		this._dropdownTrigger = dom.append(this._bar, dom.$('.agent-terminal-dropdown'));
		// `dom.$` reads a tag selector: a space-separated class string ('codicon codicon-x')
		// silently becomes the tag name and no glyph renders — use the dotted form.
		dom.append(this._dropdownTrigger, dom.$('.codicon.codicon-chevron-down'));
		this._dropdownLabel = dom.append(this._dropdownTrigger, dom.$('.agent-terminal-dropdown-label'));
		this._register(dom.addDisposableListener(this._dropdownTrigger, dom.EventType.CLICK, () => this.showDropdown()));
		this._register(dom.addDisposableListener(this._dropdownTrigger, dom.EventType.CONTEXT_MENU, (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
			this.showDropdown();
		}));

		const actions = dom.append(this._bar, dom.$('.agent-terminal-actions'));
		const actionBar = this._register(new ActionBar(actions, {
			animated: false,
			orientation: ActionsOrientation.HORIZONTAL,
			actionViewItemProvider: (action, options) => new ActionViewItem(null, action, { ...options, icon: true, label: false })
		}));
		const iconAction = (id: string, icon: ThemeIcon, title: string, run: () => void): IAction =>
			new Action(`agentWorkspace.terminal.bar.${id}`, title, ThemeIcon.asClassName(icon), true, run);
		actionBar.push([
			iconAction('new', Codicon.plus, localize('agentWorkspace.terminal.new', "New Terminal"), () => this.createTerminal()),
			iconAction('split', Codicon.splitHorizontal, localize('agentWorkspace.terminal.split', "Split Terminal"), () => this.createTerminal({}, /* split */ true)),
			iconAction('rename', Codicon.edit, localize('agentWorkspace.terminal.rename', "Rename Terminal"), () => this._requestRename()),
			iconAction('close', Codicon.trash, localize('agentWorkspace.terminal.close', "Close Terminal"), () => { if (this._active) { this.closeGroup(this._active); } })
		]);

		// --- Pages: one per group ---
		this._pagesContainer = dom.append(this._element, dom.$('.agent-terminal-pages'));
		this._pagesContainer.setAttribute('data-empty-text', localize('agentWorkspace.terminal.emptyHint', "No terminal yet. Press + or run agentWorkspace.createTerminal"));

		// Container size changes must be forwarded to the active group
		const resizeObserver = new ResizeObserver(() => this._layout());
		resizeObserver.observe(this._pagesContainer);
		this._register(toDisposable(() => resizeObserver.disconnect()));

		// The native terminal context menu is registered by `TerminalTabbedView` on the
		// panel container, which these groups do not have: provide our own (capture
		// phase so xterm never sees the event).
		this._register(dom.addDisposableListener(this._pagesContainer, dom.EventType.CONTEXT_MENU, (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
			this._showContextMenu(event);
		}, true));

		// Global terminal commands (`workbench.action.terminal.paste` etc.) resolve their
		// target via `terminalService.activeInstance`, which never contains these
		// instances: handle the essential shortcuts here while a terminal has focus
		// (capture phase, before the keybinding service dispatches the global command).
		this._register(dom.addDisposableListener(this._pagesContainer, dom.EventType.KEY_DOWN, (event: KeyboardEvent) => {
			const instance = this.activeInstance;
			if (!instance) {
				return;
			}
			const modifier = isMacintosh ? event.metaKey : event.ctrlKey;
			if (!modifier) {
				return;
			}
			const key = event.key.toLowerCase();
			if (key === 'v') {
				event.preventDefault();
				event.stopPropagation();
				instance.paste();
			} else if (key === 'c' && instance.hasSelection()) {
				event.preventDefault();
				event.stopPropagation();
				this._clipboardService.writeText(instance.selection!);
				instance.clearSelection();
			}
		}, true));

		// Lifecycle: the groups are owned by this list (they do not join the
		// terminal group service), dispose the remaining ones here.
		this._register(toDisposable(() => {
			for (const entry of [...this._groups]) {
				entry.disposables.dispose();
				for (const instance of [...entry.group.terminalInstances]) {
					instance.dispose(TerminalExitReason.User);
				}
			}
			this._groups.length = 0;
		}));

		this._updateBar();
	}

	//#region Queries

	get activeInstance(): ITerminalInstance | undefined {
		return this._active?.group.activeInstance;
	}

	get activeTerminalId(): number | undefined {
		return this._active?.id;
	}

	get count(): number {
		return this._groups.length;
	}

	private get _active(): IGroupEntry | undefined {
		return this._activeIndex >= 0 ? this._groups[this._activeIndex] : undefined;
	}

	getTerminalInfos(): IAgentWorkspaceTerminalInfo[] {
		return this._groups.map(entry => ({
			terminalId: entry.id,
			title: entry.group.title,
			cwd: entry.group.activeInstance?.cwd,
			isActive: entry === this._active,
			splitCount: entry.group.terminalInstances.length
		}));
	}

	/** Finds the instance with the given id, or the group whose API id matches. */
	findTerminal(terminalId: number): { entry: IGroupEntry; instance: ITerminalInstance } | undefined {
		for (const entry of this._groups) {
			const exact = entry.group.terminalInstances.find(instance => instance.instanceId === terminalId);
			if (exact) {
				return { entry, instance: exact };
			}
		}
		for (const entry of this._groups) {
			if (entry.id === terminalId) {
				return { entry, instance: entry.group.activeInstance ?? entry.group.terminalInstances[0] };
			}
		}
		return undefined;
	}

	hasFocus(): boolean {
		const activeElement = dom.getActiveDocument().activeElement;
		return !!activeElement && this._element.contains(activeElement);
	}

	//#endregion

	//#region Commands (Agent API + UI)

	/**
	 * Creates a terminal: a new group, or a split of the active group. Returns the
	 * instance; the API id of the target is `findTerminal`-resolvable.
	 */
	async createTerminal(launchConfig: IShellLaunchConfig = {}, split = false): Promise<ITerminalInstance> {
		if (split && this._active) {
			const instance = this._active.group.split(launchConfig);
			if (launchConfig.name) {
				// `IShellLaunchConfig.name` is applied asynchronously; make the API name
				// visible immediately (group title = first instance title)
				await instance.rename(launchConfig.name);
			}
			this._attachInstanceListeners(this._active);
			await instance.focusWhenReady();
			this._layout();
			this._onDidChange.fire();
			return instance;
		}

		const page = dom.append(this._pagesContainer, dom.$('.agent-terminal-page'));
		const group = this._instantiationService.createInstance(TerminalGroup, page, launchConfig);
		const instance = group.activeInstance!;
		if (launchConfig.name) {
			await instance.rename(launchConfig.name);
		}
		const entry: IGroupEntry = { id: instance.instanceId, group, page, disposables: new DisposableStore() };
		this._groups.push(entry);

		entry.disposables.add(group.onDisposed(() => this._removeGroup(entry)));
		entry.disposables.add(group.onInstancesChanged(() => {
			this._attachInstanceListeners(entry);
			this._updateBar();
			this._onDidChange.fire();
		}));
		entry.disposables.add(group.onDidChangeActiveInstance(() => this._onDidChange.fire()));
		this._attachInstanceListeners(entry);

		this.switchTo(this._groups.length - 1);

		// Lifecycle hardening: `setVisible(true)` only performs the initial `_open`
		// when the xterm already exists; the xterm.js constructor loads asynchronously.
		// Re-assert visibility and layout once it is ready (both idempotent).
		await instance.focusWhenReady();
		if (this._groups.includes(entry) && this._active === entry) {
			group.setVisible(true);
			this._layout();
		}
		this._onDidChange.fire();

		return instance;
	}

	switchTo(index: number): void {
		if (index < 0 || index >= this._groups.length || index === this._activeIndex) {
			return;
		}

		for (const entry of this._groups) {
			if (entry !== this._groups[index]) {
				entry.page.style.display = 'none';
				entry.group.setVisible(false);
			}
		}

		this._activeIndex = index;
		const next = this._groups[index];
		next.page.style.display = '';
		next.group.setVisible(true); // `_open` (if not yet open) + `_resize` + forceRefresh
		this._layout();

		this._updateBar();
		this._onDidChange.fire();
	}

	async sendText(terminalId: number, text: string, shouldExecute: boolean): Promise<void> {
		const target = this.findTerminal(terminalId) ?? (this._active ? { entry: this._active, instance: this._active.group.activeInstance! } : undefined);
		if (!target) {
			throw new Error(`[agentWorkspace] no terminal with id ${terminalId}`);
		}
		await target.instance.sendText(text, shouldExecute);
	}

	/** Closes the group that contains the terminal (rename / close act on the group). */
	closeTerminal(terminalId: number): void {
		const target = this.findTerminal(terminalId);
		if (!target) {
			throw new Error(`[agentWorkspace] no terminal with id ${terminalId}`);
		}
		this.closeGroup(target.entry);
	}

	async renameTerminal(terminalId: number, name: string): Promise<void> {
		const target = this.findTerminal(terminalId);
		if (!target) {
			throw new Error(`[agentWorkspace] no terminal with id ${terminalId}`);
		}
		for (const instance of [...target.entry.group.terminalInstances]) {
			await instance.rename(name);
		}
		this._updateBar();
		this._onDidChange.fire();
	}

	/** Current screen/buffer content of the terminal (scrollback included, capped). */
	getTerminalOutput(terminalId: number): string | undefined {
		const target = this.findTerminal(terminalId);
		if (!target) {
			return undefined;
		}
		return readTerminalBuffer(target.instance);
	}

	closeGroup(entry: IGroupEntry): void {
		if (!this._groups.includes(entry)) {
			return;
		}
		// `dispose()` does not remove the DOM on its own for every case; detach first
		for (const instance of [...entry.group.terminalInstances]) {
			instance.dispose(TerminalExitReason.User);
		}
		this._removeGroup(entry); // idempotent: `onDisposed` may also trigger this
	}

	//#endregion

	//#region UI

	showDropdown(): void {
		const actions: IAction[] = [];

		if (this._groups.length === 0) {
			actions.push(new Action('agentWorkspace.terminal.none', localize('agentWorkspace.terminal.none', "No Terminals"), undefined, /* enabled */ false));
		}

		this._groups.forEach((entry, index) => {
			const splitCount = entry.group.terminalInstances.length;
			// `group.title` derives from the instance titles and is still empty right
			// after creation: fall back to the placeholder the dropdown label uses.
			const title = entry.group.title || localize('agentWorkspace.terminal.empty', "Terminal");
			const label = splitCount > 1
				? localize('agentWorkspace.terminal.entrySplit', "{0} ({1} splits)", title, splitCount)
				: title;
			const action = new Action(`agentWorkspace.terminal.switch.${entry.id}`, label, undefined, true, () => this.switchTo(index));
			action.checked = index === this._activeIndex;
			actions.push(action);
		});

		actions.push(new Separator());
		actions.push(new Action('agentWorkspace.terminal.dropdown.new', localize('agentWorkspace.terminal.new', "New Terminal"), undefined, true, async () => { await this.createTerminal(); }));
		if (this._active) {
			const active = this._active;
			actions.push(new Action('agentWorkspace.terminal.dropdown.split', localize('agentWorkspace.terminal.split', "Split Terminal"), undefined, true, async () => { await this.createTerminal({}, true); }));
			actions.push(new Action('agentWorkspace.terminal.dropdown.rename', localize('agentWorkspace.terminal.rename', "Rename Terminal"), undefined, true, () => this._requestRename()));
			actions.push(new Action('agentWorkspace.terminal.dropdown.close', localize('agentWorkspace.terminal.close', "Close Terminal"), undefined, true, () => this.closeGroup(active)));
		}

		this._contextMenuService.showContextMenu({
			getAnchor: () => this._dropdownTrigger,
			anchorAlignment: AnchorAlignment.LEFT,
			getActions: () => actions,
			getCheckedActionsRepresentation: () => 'radio'
		});
	}

	private async _requestRename(): Promise<void> {
		const entry = this._active;
		if (!entry) {
			return;
		}
		const name = await promptTerminalName(this._quickInputService, entry.group.terminalInstances[0]?.title ?? '');
		if (typeof name === 'string' && name.trim().length > 0) {
			await this.renameTerminal(entry.id, name.trim());
		}
	}

	private _showContextMenu(event: MouseEvent): void {
		const instance = this.activeInstance;
		const entry = this._active;
		const actions: IAction[] = [];

		if (instance) {
			actions.push(new Action('agentWorkspace.terminal.copy', localize('agentWorkspace.terminal.copy', "Copy"), undefined, instance.hasSelection(), async () => {
				if (instance.hasSelection()) {
					await this._clipboardService.writeText(instance.selection!);
					instance.clearSelection();
				}
			}));
			actions.push(new Action('agentWorkspace.terminal.paste', localize('agentWorkspace.terminal.paste', "Paste"), undefined, true, async () => {
				await instance.paste();
			}));
			actions.push(new Action('agentWorkspace.terminal.clear', localize('agentWorkspace.terminal.clear', "Clear"), undefined, true, () => {
				instance.clearBuffer();
			}));
			actions.push(new Separator());
		}

		actions.push(new Action('agentWorkspace.terminal.new', localize('agentWorkspace.terminal.new', "New Terminal"), undefined, true, async () => {
			await this.createTerminal();
		}));
		if (entry) {
			actions.push(new Action('agentWorkspace.terminal.split', localize('agentWorkspace.terminal.split', "Split Terminal"), undefined, true, async () => {
				await this.createTerminal({}, true);
			}));
			actions.push(new Action('agentWorkspace.terminal.rename', localize('agentWorkspace.terminal.rename', "Rename Terminal"), undefined, true, () => this._requestRename()));
			actions.push(new Action('agentWorkspace.terminal.close', localize('agentWorkspace.terminal.close', "Close Terminal"), undefined, true, () => this.closeGroup(entry)));
		}

		this._contextMenuService.showContextMenu({
			getAnchor: () => ({ x: event.clientX, y: event.clientY }),
			getActions: () => actions
		});
	}

	//#endregion

	//#region Internals

	private _attachInstanceListeners(entry: IGroupEntry): void {
		for (const instance of entry.group.terminalInstances) {
			if (this._listenedInstances.has(instance)) {
				continue;
			}
			this._listenedInstances.add(instance);
			const disposables = new DisposableStore();
			let exitReported = false;
			disposables.add(instance.onData(data => this._agentWorkspaceService.fireTerminalOutput(instance.instanceId, data)));
			disposables.add(instance.onExit(exitCode => {
				exitReported = true;
				this._agentWorkspaceService.fireTerminalExit(instance.instanceId, typeof exitCode === 'number' ? exitCode : undefined);
			}));
			disposables.add(instance.onTitleChanged(() => this._updateBar())); // group title = instance titles (dropdown label)
			disposables.add(instance.onDisposed(() => {
				// `dispose()` (closeTerminal) tears the listeners down before the process
				// exit is observed in some cases: still report the exit exactly once
				if (!exitReported) {
					this._agentWorkspaceService.fireTerminalExit(instance.instanceId, undefined);
				}
				disposables.dispose();
				this._listenedInstances.delete(instance);
			}));
		}
	}

	private _removeGroup(entry: IGroupEntry): void {
		const index = this._groups.indexOf(entry);
		if (index === -1) {
			return;
		}

		this._groups.splice(index, 1);
		entry.disposables.dispose();
		entry.page.remove();

		if (this._groups.length === 0) {
			this._activeIndex = -1;
			this._updateBar();
			this._onDidChange.fire();
			this._onDidCloseLastGroup.fire(); // the owner decides: keep the empty state or dispose
		} else {
			const wasActive = this._activeIndex === index;
			if (this._activeIndex > index) {
				this._activeIndex--; // entries after the removed one shift down
			}
			if (wasActive) {
				this._activeIndex = -1; // force reactivation of the neighbour
				this.switchTo(Math.min(index, this._groups.length - 1));
			}
		}
	}

	private _updateBar(): void {
		const entry = this._active;
		const title = entry ? entry.group.title : '';
		this._dropdownLabel.textContent = title || localize('agentWorkspace.terminal.empty', "Terminal");
		this._dropdownTrigger.title = entry ? entry.group.title : localize('agentWorkspace.terminal.empty', "Terminal");
		this._element.classList.toggle('no-terminals', this._groups.length === 0);
	}

	/** Lays out the active group with the current container size (no-op while hidden). */
	layout(): void {
		this._layout();
	}

	private _currentDimension(): dom.Dimension | undefined {
		const rect = this._pagesContainer.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) {
			return undefined; // hidden or zero-sized
		}
		return new dom.Dimension(Math.floor(rect.width), Math.floor(rect.height));
	}

	private _layout(): void {
		const dimension = this._currentDimension();
		const entry = this._active;
		if (!dimension || !entry) {
			return;
		}
		entry.group.layout(dimension.width, dimension.height);
	}

	//#endregion
}

/**
 * Shows the rename input box (1.85 has no `IInputService`, use `IQuickInputService`).
 * Resolves with the new name, or `undefined` when dismissed.
 */
export async function promptTerminalName(quickInputService: IQuickInputService, currentName: string): Promise<string | undefined> {
	const inputBox = quickInputService.createInputBox();
	inputBox.placeholder = localize('agentWorkspace.terminal.renamePrompt', "Enter terminal name");
	inputBox.value = currentName;
	inputBox.prompt = localize('agentWorkspace.terminal.renamePrompt', "Enter terminal name");

	return new Promise<string | undefined>(resolve => {
		let resolved = false;
		const finish = (value: string | undefined) => {
			if (resolved) {
				return;
			}
			resolved = true;
			inputBox.dispose();
			resolve(value);
		};
		inputBox.onDidAccept(() => finish(inputBox.value));
		inputBox.onDidHide(() => finish(undefined));
		inputBox.show();
	});
}

/**
 * Reads the current buffer of a terminal instance (visible screen + scrollback).
 * Trailing blank lines are trimmed and the result is capped so that a runaway
 * process cannot blow up the IPC payload.
 */
export function readTerminalBuffer(instance: ITerminalInstance, maxLines = 5000, maxChars = 256 * 1024): string {
	const buffer = instance.xterm?.raw.buffer.active;
	if (!buffer) {
		return '';
	}

	const start = Math.max(0, buffer.length - maxLines);
	const lines: string[] = [];
	let total = 0;
	for (let i = buffer.length - 1; i >= start; i--) {
		const line = buffer.getLine(i)?.translateToString() ?? '';
		if (lines.length === 0 && line.trim().length === 0) {
			continue; // skip trailing blank lines
		}
		total += line.length + 1;
		if (total > maxChars) {
			break;
		}
		lines.push(line);
	}

	return lines.reverse().join('\n');
}
