/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from 'vs/base/browser/dom';
import { Disposable, DisposableStore, toDisposable } from 'vs/base/common/lifecycle';
import { Emitter } from 'vs/base/common/event';
import { Action, IAction } from 'vs/base/common/actions';
import { isMacintosh } from 'vs/base/common/platform';
import { localize } from 'vs/nls';
import { IContextMenuService } from 'vs/platform/contextview/browser/contextView';
import { IClipboardService } from 'vs/platform/clipboard/common/clipboardService';
import { ITerminalInstance, ITerminalInstanceService } from 'vs/workbench/contrib/terminal/browser/terminal';
import { IShellLaunchConfig, TerminalExitReason, TerminalLocation } from 'vs/platform/terminal/common/terminal';

interface ITabEntry {
	readonly id: number;
	readonly instance: ITerminalInstance;
	readonly pageElement: HTMLElement; // one page div per tab, the instance attaches here
	readonly tabElement: HTMLElement; // tab header element
	readonly disposables: DisposableStore;
}

/**
 * A lightweight terminal tab group that renders detached terminal instances
 * into an arbitrary page container. Unlike the native `TerminalGroup` (which is
 * a split pane container), this class owns the tab semantics: one tab per
 * `TerminalInstance` with independent sessions.
 */
export class EmbeddedTerminalGroup extends Disposable {

	private readonly _tabStrip: HTMLElement;
	private readonly _pageContainer: HTMLElement;
	private readonly _tabs: ITabEntry[] = [];
	private _activeIndex = -1;

	private readonly _onDidCloseLastTab = this._register(new Emitter<void>());
	readonly onDidCloseLastTab = this._onDidCloseLastTab.event;

	constructor(
		container: HTMLElement,
		@ITerminalInstanceService private readonly _terminalInstanceService: ITerminalInstanceService,
		@IContextMenuService private readonly _contextMenuService: IContextMenuService,
		@IClipboardService private readonly _clipboardService: IClipboardService
	) {
		super();

		container.classList.add('agent-embed-terminal');
		this._tabStrip = dom.append(container, dom.$('.agent-embed-tab-strip'));
		this._pageContainer = dom.append(container, dom.$('.agent-embed-page-container'));

		// Container size changes must be forwarded to all attached instances
		// (`TerminalInstance` has no internal ResizeObserver).
		const resizeObserver = new ResizeObserver(() => this._layout());
		resizeObserver.observe(container);
		this._register(toDisposable(() => resizeObserver.disconnect()));

		// "+" button to create a new terminal tab
		const addButton = dom.append(this._tabStrip, dom.$('.agent-embed-tab-add'));
		addButton.textContent = '+';
		addButton.title = 'New Terminal';
		this._register(dom.addDisposableListener(addButton, dom.EventType.CLICK, () => this.newTerminal()));

		// Lifecycle: bare instances are owned by this group (they do not join
		// `terminalService.instances`), so dispose remaining ones with the group.
		this._register(toDisposable(() => {
			for (const entry of [...this._tabs]) {
				entry.disposables.dispose();
				entry.instance.dispose(TerminalExitReason.User);
			}
		}));

		// The native terminal context menu is registered by `TerminalTabbedView`
		// on the panel container, which bare instances do not have. Provide our
		// own menu (capture phase so xterm never sees the event).
		this._register(dom.addDisposableListener(this._pageContainer, dom.EventType.CONTEXT_MENU, (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
			this._showContextMenu(event);
		}, true));

		// Global terminal commands (`workbench.action.terminal.paste` etc.)
		// resolve their target via `terminalService.activeInstance`, which never
		// contains bare instances. Handle the essential shortcuts ourselves
		// while an embedded terminal has focus (capture phase, before the
		// keybinding service dispatches the global command).
		this._register(dom.addDisposableListener(this._pageContainer, dom.EventType.KEY_DOWN, (event: KeyboardEvent) => {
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
	}

	get activeInstance(): ITerminalInstance | undefined {
		return this._tabs[this._activeIndex]?.instance;
	}

	get count(): number {
		return this._tabs.length;
	}

	async newTerminal(launchConfig: IShellLaunchConfig = {}): Promise<ITerminalInstance> {
		// 1) Create a bare instance, bypassing the group/editor services. The
		// instance does not join `terminalService.instances` and thus does not
		// affect the native panel.
		const instance = this._terminalInstanceService.createInstance(launchConfig, TerminalLocation.Panel);

		// 2) Create the DOM and add it to the document (required before attach:
		// the container must be connected).
		const page = document.createElement('div');
		page.className = 'agent-embed-page';
		this._pageContainer.appendChild(page);
		const tab = document.createElement('div');
		tab.className = 'agent-embed-tab';
		const label = dom.append(tab, dom.$('.agent-embed-tab-label'));
		label.textContent = `terminal ${instance.instanceId}`;
		const closeButton = dom.append(tab, dom.$('.agent-embed-tab-close'));
		closeButton.textContent = '×';
		closeButton.title = 'Close Terminal';
		this._tabStrip.insertBefore(tab, this._tabStrip.lastElementChild);

		const entry: ITabEntry = { id: instance.instanceId, instance, pageElement: page, tabElement: tab, disposables: new DisposableStore() };
		this._tabs.push(entry);

		// 3) Attach and immediately layout so the process starts with real
		// dimensions (opens the 100ms `containerReadyBarrier` early).
		instance.attachToElement(page);
		const dimension = this._currentDimension();
		if (dimension) {
			instance.layout(dimension);
		}

		// 4) Events
		entry.disposables.add(instance.onDisposed(() => this._removeTabEntry(entry)));
		entry.disposables.add(dom.addDisposableListener(tab, dom.EventType.MOUSE_DOWN, (event) => {
			if (event.target === closeButton) {
				event.preventDefault();
				event.stopPropagation();
				this.closeTab(this._tabs.indexOf(entry));
			} else {
				this.switchTo(this._tabs.indexOf(entry));
			}
		}));

		// 5) Activate the new tab (setVisible triggers `_open` / `_resize` / forceRefresh)
		this.switchTo(this._tabs.length - 1);
		await instance.focusWhenReady();

		return instance;
	}

	switchTo(index: number): void {
		if (index < 0 || index >= this._tabs.length) {
			return;
		}

		const previous = this._tabs[this._activeIndex];
		if (previous) {
			previous.instance.setVisible(false);
			previous.pageElement.style.display = 'none';
			previous.tabElement.classList.remove('active');
		}

		this._activeIndex = index;
		const next = this._tabs[index];
		next.pageElement.style.display = '';
		next.tabElement.classList.add('active');
		next.instance.setVisible(true); // `_open` (if not yet open) + `_resize` + forceRefresh

		const dimension = this._currentDimension();
		if (dimension) {
			next.instance.layout(dimension); // correct with the latest size when switching back
		}

		next.instance.focus();

		// Lifecycle hardening: `setVisible(true)` above only performs the
		// initial `_open` when the instance's xterm already exists. Since the
		// xterm.js constructor loads asynchronously, the instance may not have
		// been openable at this point yet. Re-assert visibility and layout once
		// the xterm is ready (`focusWhenReady` resolves after both the xterm
		// and the attach barriers); both calls are idempotent.
		next.instance.focusWhenReady().then(() => {
			if (this._activeIndex === index) {
				next.instance.setVisible(true);
				const readyDimension = this._currentDimension();
				if (readyDimension) {
					next.instance.layout(readyDimension);
				}

				// PoC diagnostics: verify the xterm DOM actually opened
				const opened = next.instance.xterm?.raw.element;
				console.info(`[agentPoC] tab ${next.instance.instanceId} xterm ${opened ? 'opened' : 'NOT OPENED'} (textarea: ${!!next.instance.xterm?.raw.textarea})`);
			}
		}).catch(error => console.error('[agentPoC] focusWhenReady failed', error));
	}

	closeTab(index: number): void {
		const entry = this._tabs[index];
		if (!entry) {
			return;
		}

		// `dispose()` does not remove the DOM, so detach first
		entry.instance.detachFromElement();
		entry.instance.dispose(TerminalExitReason.User);
		this._removeTabEntry(entry); // idempotent: `onDisposed` may also trigger this
	}

	private _removeTabEntry(entry: ITabEntry): void {
		const index = this._tabs.indexOf(entry);
		if (index === -1) {
			return; // already removed
		}

		this._tabs.splice(index, 1);
		entry.disposables.dispose();
		entry.pageElement.remove();
		entry.tabElement.remove();

		if (this._tabs.length === 0) {
			this._activeIndex = -1;
			this._onDidCloseLastTab.fire(); // the owner decides: keep the empty state or dispose
		} else {
			this._activeIndex = -1; // force reactivation
			this.switchTo(Math.min(index, this._tabs.length - 1));
		}
	}

	private _showContextMenu(event: MouseEvent): void {
		const instance = this.activeInstance;
		const actions: IAction[] = [];

		if (instance) {
			actions.push(new Action('agentPoC.terminal.copy', localize('agentPoC.terminal.copy', "Copy"), undefined, instance.hasSelection(), async () => {
				if (instance.hasSelection()) {
					await this._clipboardService.writeText(instance.selection!);
					instance.clearSelection();
				}
			}));
			actions.push(new Action('agentPoC.terminal.paste', localize('agentPoC.terminal.paste', "Paste"), undefined, true, async () => {
				await instance.paste();
			}));
			actions.push(new Action('agentPoC.terminal.clear', localize('agentPoC.terminal.clear', "Clear"), undefined, true, () => {
				instance.clearBuffer();
			}));
		}

		actions.push(new Action('agentPoC.terminal.new', localize('agentPoC.terminal.new', "New Terminal"), undefined, true, async () => {
			await this.newTerminal();
		}));

		if (instance) {
			const index = this._tabs.findIndex(entry => entry.instance === instance);
			actions.push(new Action('agentPoC.terminal.close', localize('agentPoC.terminal.close', "Close Terminal"), undefined, index !== -1, () => {
				this.closeTab(index);
			}));
		}

		this._contextMenuService.showContextMenu({
			getAnchor: () => ({ x: event.clientX, y: event.clientY }),
			getActions: () => actions
		});
	}

	private _currentDimension(): dom.Dimension | undefined {
		const rect = this._pageContainer.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) {
			return undefined;
		}

		return new dom.Dimension(Math.floor(rect.width), Math.floor(rect.height));
	}

	private _layout(): void {
		const dimension = this._currentDimension();
		if (!dimension) {
			return; // skip when hidden or zero-sized
		}

		for (const tab of this._tabs) {
			tab.instance.layout(dimension); // hidden tabs ignore the layout while `display: none`, harmless
		}
	}
}
