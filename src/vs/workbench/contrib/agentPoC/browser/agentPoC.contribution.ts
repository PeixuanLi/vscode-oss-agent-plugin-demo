/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'vs/css!./media/agentPoC';

import { mainWindow } from 'vs/base/browser/dom';
import { localize } from 'vs/nls';
import { Action2, registerAction2 } from 'vs/platform/actions/common/actions';
import { ServicesAccessor, IInstantiationService } from 'vs/platform/instantiation/common/instantiation';
import { DisposableStore, toDisposable } from 'vs/base/common/lifecycle';
import { URI } from 'vs/base/common/uri';
import { joinPath } from 'vs/base/common/resources';
import { IEditorGroupsService } from 'vs/workbench/services/editor/common/editorGroupsService';
import { IEditorPartsView } from 'vs/workbench/browser/parts/editor/editor';
import { IEditorService } from 'vs/workbench/services/editor/common/editorService';
import { IWorkbenchLayoutService } from 'vs/workbench/services/layout/browser/layoutService';
import { IWorkspaceContextService } from 'vs/platform/workspace/common/workspace';
import { INotificationService } from 'vs/platform/notification/common/notification';
import { EmbeddedEditorPart } from 'vs/workbench/contrib/agentPoC/browser/embeddedEditorPart';
import { EmbeddedTerminalGroup } from 'vs/workbench/contrib/agentPoC/browser/embeddedTerminalGroup';
import { FloatingEmbedContainer } from 'vs/workbench/contrib/agentPoC/browser/floatingEmbedContainer';

//#region PoC instance registries

const ROOT_CONTAINER_ID = 'agent-embed-root';

const editorPartsByArea = new Map<string, { part: EmbeddedEditorPart; disposables: DisposableStore }>();
const terminalGroupsByArea = new Map<string, EmbeddedTerminalGroup>();
const floatingContainers = new Map<string, FloatingEmbedContainer>();
let lastActiveTerminalAreaId: string | undefined;

function closeAllEmbeds(): void {
	for (const { part, disposables } of editorPartsByArea.values()) {
		part.dispose();
		disposables.dispose();
	}
	editorPartsByArea.clear();

	for (const group of terminalGroupsByArea.values()) {
		group.dispose(); // disposes remaining bare instances
	}
	terminalGroupsByArea.clear();
	lastActiveTerminalAreaId = undefined;

	for (const container of floatingContainers.values()) {
		container.dispose(); // removes the DOM
	}
	floatingContainers.clear();
}

//#endregion

//#region Floating container factory

interface IEmbedAreaOptions {
	kind: 'editor' | 'terminal';
	/**
	 * Optional selector of an existing element to embed into. When not
	 * provided, a floating container in the bottom right corner of the
	 * workbench is created (or reused).
	 */
	target?: string;
	containerId?: string;
}

function getOrCreateArea(layoutService: IWorkbenchLayoutService, options: IEmbedAreaOptions): { element: HTMLElement; key: string } {
	// Explicit target: embed into an existing element
	if (options.target) {
		const element = mainWindow.document.querySelector(options.target);
		if (element instanceof HTMLElement) {
			return { element, key: element.id || options.target };
		}

		throw new Error(`[agentPoC] target element not found: ${options.target}`);
	}

	// Floating container (default for the PoC demo)
	let container = floatingContainers.get(ROOT_CONTAINER_ID);
	if (!container) {
		container = new FloatingEmbedContainer(() => closeAllEmbeds());
		floatingContainers.set(ROOT_CONTAINER_ID, container);
		layoutService.mainContainer.appendChild(container.element); // must live inside `.monaco-workbench`
	}

	const areaId = `agent-embed-area-${options.kind}-${options.containerId ?? 'default'}`;
	let area = mainWindow.document.getElementById(areaId);
	if (!area) {
		area = document.createElement('div');
		area.id = areaId;
		area.classList.add('agent-embed-area', options.kind);
		container.contentElement.appendChild(area);
	}

	return { element: area, key: areaId };
}

//#endregion

//#region Editor part factory

function getOrCreateEditorPart(
	areaId: string,
	areaElement: HTMLElement,
	instantiationService: IInstantiationService,
	editorPartsView: IEditorPartsView
): EmbeddedEditorPart {
	const existing = editorPartsByArea.get(areaId);
	if (existing) {
		return existing.part;
	}

	// Replica of `auxiliaryEditorPart.ts`:86-90
	const editorPartContainer = document.createElement('div');
	editorPartContainer.classList.add('part', 'editor');
	editorPartContainer.setAttribute('role', 'main');
	editorPartContainer.style.position = 'relative';
	editorPartContainer.style.height = '100%';
	areaElement.appendChild(editorPartContainer);

	// create → registerPart (patch B in `EditorParts.registerPart` compensates
	// the initial `onDidAddGroup` event for this order)
	const part = instantiationService.createInstance(EmbeddedEditorPart, editorPartsView);
	part.create(editorPartContainer, { restorePreviousState: false });
	const registered = editorPartsView.registerPart(part);
	part.layout(Math.floor(editorPartContainer.clientWidth), Math.floor(editorPartContainer.clientHeight), 0, 0);

	// The part has no automatic layout driver: forward container resizes
	const resizeObserver = new ResizeObserver(() => {
		const width = Math.floor(editorPartContainer.clientWidth);
		const height = Math.floor(editorPartContainer.clientHeight);
		if (width > 0 && height > 0) {
			part.layout(width, height, 0, 0);
		}
	});
	resizeObserver.observe(editorPartContainer);

	const disposables = new DisposableStore();
	disposables.add(registered);
	disposables.add(toDisposable(() => resizeObserver.disconnect()));
	editorPartsByArea.set(areaId, { part, disposables });

	return part;
}

//#endregion

//#region Commands

interface IOpenEmbeddedArgs {
	/** Selector of an existing element to embed into */
	target?: string;
	/** Logical id to distinguish multiple floating containers */
	containerId?: string;
	/** URI of the file to open (defaults to the currently active editor resource) */
	resource?: string;
}

/**
 * Gets the terminal group for the requested container, creating the floating
 * terminal area (and the group) on demand when it does not exist yet.
 */
function getOrCreateTerminalGroup(
	layoutService: IWorkbenchLayoutService,
	instantiationService: IInstantiationService,
	args?: IOpenTerminalGroupArgs
): EmbeddedTerminalGroup {
	const { element, key } = getOrCreateArea(layoutService, { kind: 'terminal', target: args?.target, containerId: args?.containerId });

	let group = terminalGroupsByArea.get(key);
	if (!group) {
		group = instantiationService.createInstance(EmbeddedTerminalGroup, element);
		terminalGroupsByArea.set(key, group);
	}

	lastActiveTerminalAreaId = key;
	return group;
}

registerAction2(class OpenEmbeddedEditorAction extends Action2 {
	constructor() {
		super({
			id: 'agent.poc.openEmbedded',
			title: { value: localize('agentPoC.openEmbedded', 'Agent PoC: Open Embedded Editor'), original: 'Agent PoC: Open Embedded Editor' },
			category: { value: localize('agentPoC.category', 'Agent PoC'), original: 'Agent PoC' },
			f1: true
		});
	}

	async run(accessor: ServicesAccessor, args?: IOpenEmbeddedArgs): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		try {
			const layoutService = accessor.get(IWorkbenchLayoutService);
			const instantiationService = accessor.get(IInstantiationService);
			const editorService = accessor.get(IEditorService);
			const workspaceContextService = accessor.get(IWorkspaceContextService);
			const editorPartsView = accessor.get(IEditorGroupsService) as unknown as IEditorPartsView;

			const { element, key } = getOrCreateArea(layoutService, { kind: 'editor', target: args?.target, containerId: args?.containerId });
			const part = getOrCreateEditorPart(key, element, instantiationService, editorPartsView);

			// Resolve the file to open: explicit resource > active editor > README.md
			let resource = args?.resource ? URI.parse(args.resource) : editorService.activeEditor?.resource;
			if (!resource) {
				const firstFolder = workspaceContextService.getWorkspace().folders[0];
				if (firstFolder) {
					resource = joinPath(firstFolder.uri, 'README.md');
				}
			}
			if (!resource) {
				notificationService.warn('[agentPoC] no resource to open: pass { resource } or open a file first');
				return;
			}

			// Explicitly target the embedded part's group (bypasses activeGroup resolution)
			await editorService.openEditor({ resource, options: { pinned: true } }, part.activeGroup);
		} catch (error) {
			notificationService.error(`[agentPoC] openEmbedded failed: ${String(error)}`);
		}
	}
});

interface IOpenTerminalGroupArgs {
	/** Selector of an existing element to embed into */
	target?: string;
	/** Logical id to distinguish multiple floating containers */
	containerId?: string;
	/** Working directory for the first terminal */
	cwd?: string;
}

registerAction2(class OpenTerminalGroupAction extends Action2 {
	constructor() {
		super({
			id: 'agent.poc.openTerminalGroup',
			title: { value: localize('agentPoC.openTerminalGroup', 'Agent PoC: Open Embedded Terminal Group'), original: 'Agent PoC: Open Embedded Terminal Group' },
			category: { value: localize('agentPoC.category', 'Agent PoC'), original: 'Agent PoC' },
			f1: true
		});
	}

	async run(accessor: ServicesAccessor, args?: IOpenTerminalGroupArgs): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		try {
			const layoutService = accessor.get(IWorkbenchLayoutService);
			const instantiationService = accessor.get(IInstantiationService);

			const group = getOrCreateTerminalGroup(layoutService, instantiationService, args);
			await group.newTerminal(args?.cwd ? { cwd: args.cwd } : {});
		} catch (error) {
			notificationService.error(`[agentPoC] openTerminalGroup failed: ${String(error)}`);
		}
	}
});

registerAction2(class NewTerminalAction extends Action2 {
	constructor() {
		super({
			id: 'agent.poc.newTerminal',
			title: { value: localize('agentPoC.newTerminal', 'Agent PoC: New Terminal in Embedded Group'), original: 'Agent PoC: New Terminal in Embedded Group' },
			category: { value: localize('agentPoC.category', 'Agent PoC'), original: 'Agent PoC' },
			f1: true
		});
	}

	async run(accessor: ServicesAccessor, args?: { containerId?: string }): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		try {
			const layoutService = accessor.get(IWorkbenchLayoutService);
			const instantiationService = accessor.get(IInstantiationService);

			// Prefer the last active group (or the explicitly requested one);
			// fall back to creating the floating terminal area on demand.
			const explicitKey = args?.containerId ? `agent-embed-area-terminal-${args.containerId}` : undefined;
			let group = explicitKey
				? terminalGroupsByArea.get(explicitKey)
				: (lastActiveTerminalAreaId ? terminalGroupsByArea.get(lastActiveTerminalAreaId) : undefined);

			if (!group) {
				group = getOrCreateTerminalGroup(layoutService, instantiationService, args);
			} else {
				lastActiveTerminalAreaId = explicitKey ?? lastActiveTerminalAreaId;
			}

			await group.newTerminal();
		} catch (error) {
			notificationService.error(`[agentPoC] newTerminal failed: ${String(error)}`);
		}
	}
});

//#endregion
