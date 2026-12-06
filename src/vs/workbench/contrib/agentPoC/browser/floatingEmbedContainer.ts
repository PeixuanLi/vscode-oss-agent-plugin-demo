/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from 'vs/base/browser/dom';
import { Disposable, DisposableStore } from 'vs/base/common/lifecycle';
import { localize } from 'vs/nls';

/**
 * A floating, draggable, resizable container that hosts embedded areas
 * (editor part and/or terminal group) for the PoC. Provides a slim title
 * bar with a drag handle and a close button; resizing uses the native CSS
 * `resize` handle (downstream `ResizeObserver`s forward the new size).
 */
export class FloatingEmbedContainer extends Disposable {

	readonly element: HTMLElement;
	private readonly _content: HTMLElement;
	private readonly _dragListeners = this._register(new DisposableStore());

	constructor(
		private readonly _onRequestClose: () => void
	) {
		super();

		this.element = document.createElement('div');
		this.element.id = 'agent-embed-root';
		this.element.classList.add('agent-embed-root');
		this.element.style.cssText = [
			'position:absolute',
			'right:16px',
			'bottom:16px',
			'width:900px',
			'height:480px',
			// Above all workbench parts (titlebar = 2500) but BELOW the context
			// view (context menus, z-index 2575) so menus render on top of us.
			'z-index:2550',
			'box-shadow: 0 4px 16px var(--vscode-widget-shadow)',
			'border:1px solid var(--vscode-widget-border, var(--vscode-focusBorder))'
		].join(';');

		// Title bar: drag to move, button to close
		const titlebar = dom.append(this.element, dom.$('.agent-embed-titlebar'));
		const title = dom.append(titlebar, dom.$('.agent-embed-title'));
		title.textContent = localize('agentPoC.embedTitle', "Agent PoC Embed");
		const closeButton = dom.append(titlebar, dom.$('.agent-embed-titlebar-close'));
		closeButton.textContent = '×';
		closeButton.title = localize('agentPoC.embedClose', "Close");
		this._register(dom.addDisposableListener(closeButton, dom.EventType.CLICK, () => this._onRequestClose()));

		// Drag to move: switch from right/bottom to left/top anchoring on first move
		this._register(dom.addDisposableListener(titlebar, dom.EventType.MOUSE_DOWN, (event: MouseEvent) => {
			if (event.button !== 0 || event.target === closeButton) {
				return;
			}

			const rect = this.element.getBoundingClientRect();
			const startLeft = rect.left;
			const startTop = rect.top;
			const startX = event.clientX;
			const startY = event.clientY;
			const doc = this.element.ownerDocument;

			const move = (moveEvent: MouseEvent) => {
				this.element.style.left = `${Math.round(startLeft + moveEvent.clientX - startX)}px`;
				this.element.style.top = `${Math.round(startTop + moveEvent.clientY - startY)}px`;
				this.element.style.right = 'auto';
				this.element.style.bottom = 'auto';
			};
			const up = () => this._dragListeners.clear();
			this._dragListeners.add(dom.addDisposableListener(doc, 'mousemove', move));
			this._dragListeners.add(dom.addDisposableListener(doc, 'mouseup', up, true));
			event.preventDefault();
		}));

		this._content = dom.append(this.element, dom.$('.agent-embed-content'));
	}

	get contentElement(): HTMLElement {
		return this._content;
	}

	override dispose(): void {
		this.element.remove();
		super.dispose();
	}
}
