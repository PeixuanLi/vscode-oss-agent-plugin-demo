/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from 'vs/base/common/event';
import { createDecorator } from 'vs/platform/instantiation/common/instantiation';
import { IDisposable } from 'vs/base/common/lifecycle';
import { IEditorOptions } from 'vs/platform/editor/common/editor';
import { URI } from 'vs/base/common/uri';

/**
 * Agent workspace (`--agent-workspace`): contract shared between the tool area part,
 * the Agent command family, the ext-host event bridge and the Agent extension.
 *
 * Layout: left = native side bar hosting the Agent webview view, right = `ToolAreaPart`
 * with a self-drawn primary tab bar ("editor" | "terminal").
 */

export const AGENT_WORKSPACE_CATEGORY = 'Agent Workspace';

/**
 * Id of the view container the Agent extension contributes to the side bar. The
 * core reveals it on startup when present (`contributes.viewsContainers[].id` of the
 * extension must match). Extension view container ids only allow `[a-z0-9_-]`, hence
 * the dash.
 */
export const AGENT_VIEW_CONTAINER_ID = 'agentWorkspace-agentViewContainer';

/**
 * Id under which the workbench registers an extension-contributed view container
 * (`viewsExtensionPoint`: `workbench.view.extension.<id>`); this is the id the core
 * looks up / opens. The palette command to focus it is `${AGENT_VIEW_CONTAINER_FULL_ID}.focus`.
 */
export const AGENT_VIEW_CONTAINER_FULL_ID = `workbench.view.extension.${AGENT_VIEW_CONTAINER_ID}`;

export const enum AgentWorkspaceCommandId {
	OpenFile = 'agentWorkspace.openFile',
	CloseFile = 'agentWorkspace.closeFile',
	CreateTerminal = 'agentWorkspace.createTerminal',
	SendTerminalText = 'agentWorkspace.sendTerminalText',
	CloseTerminal = 'agentWorkspace.closeTerminal',
	GetTerminalOutput = 'agentWorkspace.getTerminalOutput',
	SetLayout = 'agentWorkspace.setLayout',
	SwitchTab = 'agentWorkspace.switchTab',
	NewTerminal = 'agentWorkspace.newTerminal',
	SplitTerminal = 'agentWorkspace.splitTerminal',
	RenameTerminal = 'agentWorkspace.renameTerminal',
	ToggleRight = 'agentWorkspace.toggleRight',
	ToggleMaximizeRight = 'agentWorkspace.toggleMaximizeRight',
	ShowRight = 'agentWorkspace.showRight',
	HideRight = 'agentWorkspace.hideRight',
	ShowTerminalDropdown = 'agentWorkspace.showTerminalDropdown',
	OpenNormalVSCode = 'agentWorkspace.openNormalVSCode',
	OpenAgentView = 'agentWorkspace.openAgentView',
	FocusToolArea = 'agentWorkspace.focusToolArea',
	DebugSnapshot = 'agentWorkspace._debugSnapshot'
}

/** Primary tab of the tool area. String values are part of the command contract. */
export type AgentWorkspaceTab = 'editor' | 'terminal';

export interface IAgentWorkspaceOpenFileArgs {
	/** File to open; `resource` (string URI) or `uri` are accepted. */
	resource?: string;
	options?: IEditorOptions;
	/** Do not reveal the editor tab (default: reveal, see `agentWorkspace.autoSwitchOnAgentAction`). */
	preserveFocus?: boolean;
}

export interface IAgentWorkspaceCloseFileArgs {
	resource?: string;
}

export interface IAgentWorkspaceCreateTerminalArgs {
	/** Working directory of the new terminal. */
	cwd?: string;
	/** Name of the new terminal (group title). */
	name?: string;
	/** Split the active group instead of creating a new group. */
	split?: boolean;
}

export interface IAgentWorkspaceSendTextArgs {
	terminalId: number;
	text: string;
	/** Execute (send `\r`) after the text. Default `false`. */
	shouldExecute?: boolean;
}

export interface IAgentWorkspaceCloseTerminalArgs {
	terminalId: number;
}

export interface IAgentWorkspaceGetOutputArgs {
	terminalId: number;
}

export interface IAgentWorkspaceSetLayoutArgs {
	mode: 'normal' | 'rightHidden' | 'rightMaximized';
	/** Tool area width as a ratio of the window width (0..1), only for `normal`. */
	widthRatio?: number;
}

export interface IAgentWorkspaceSwitchTabArgs {
	tab: AgentWorkspaceTab;
}

export interface IAgentWorkspaceRenameTerminalArgs {
	terminalId: number;
	name?: string;
}

export interface IAgentWorkspaceTerminalOutputEvent {
	readonly terminalId: number;
	readonly data: string;
}

export interface IAgentWorkspaceTerminalExitEvent {
	readonly terminalId: number;
	readonly exitCode: number | undefined;
}

/** A terminal group entry of the tool area's terminal dropdown. */
export interface IAgentWorkspaceTerminalInfo {
	readonly terminalId: number;
	/** Title of the group (first instance title + splits). */
	readonly title: string;
	readonly cwd: string | undefined;
	readonly isActive: boolean;
	/** Number of split instances in the group. */
	readonly splitCount: number;
}

/**
 * The part of the tool area that the Agent command family and the ext-host bridge
 * talk to. Implemented by `ToolAreaPart` and registered on `IAgentWorkspaceService`.
 */
export interface IAgentWorkspaceToolArea {
	readonly currentTab: AgentWorkspaceTab;
	switchTab(tab: AgentWorkspaceTab, focus?: boolean): void;
	openFile(resource: URI, options?: IEditorOptions, preserveFocus?: boolean): Promise<void>;
	closeFile(resource: URI): Promise<void>;
	createTerminal(cwd?: string, name?: string, split?: boolean): Promise<number>;
	sendText(terminalId: number, text: string, shouldExecute?: boolean): Promise<void>;
	closeTerminal(terminalId: number): Promise<void>;
	getTerminalOutput(terminalId: number): string | undefined;
	renameTerminal(terminalId: number, name: string): Promise<void>;
	getTerminalInfos(): IAgentWorkspaceTerminalInfo[];
	get activeTerminalId(): number | undefined;
	/** Whether any terminal currently has focus inside the tool area. */
	hasTerminalFocus(): boolean;
	focus(): void;
	/** Layout facts for verification / debugging. */
	getSnapshot(): IAgentWorkspaceSnapshot;
}

export interface IAgentWorkspaceSnapshot {
	readonly tab: AgentWorkspaceTab;
	readonly mode: string;
	readonly toolAreaWidth: number;
	readonly sideBarWidth: number;
	readonly toolAreaVisible: boolean;
	readonly sideBarVisible: boolean;
	readonly editorGroupCount: number;
	readonly openEditorCount: number;
	readonly activeEditor: string | undefined;
	readonly terminals: IAgentWorkspaceTerminalInfo[];
	readonly nativeHidden: { activityBar: boolean; editor: boolean; panel: boolean; statusBar: boolean; auxiliaryBar: boolean };
}

export const IAgentWorkspaceService = createDecorator<IAgentWorkspaceService>('agentWorkspaceService');

/**
 * Meeting point between the tool area (producer), the Agent commands and the
 * ext-host event bridge (consumers). Registered as a delayed singleton so the
 * main-thread customer can subscribe before the tool area exists.
 */
export interface IAgentWorkspaceService {
	readonly _serviceBrand: undefined;

	/** Live terminal output of every agent terminal (for `onTerminalOutput`). */
	readonly onTerminalOutput: Event<IAgentWorkspaceTerminalOutputEvent>;
	readonly onTerminalExit: Event<IAgentWorkspaceTerminalExitEvent>;

	/** The tool area, once its part has been created. */
	readonly toolArea: IAgentWorkspaceToolArea | undefined;
	readonly onDidRegisterToolArea: Event<IAgentWorkspaceToolArea>;
	registerToolArea(toolArea: IAgentWorkspaceToolArea): IDisposable;

	/** Terminal area reports raw data chunks here (also used for batching in the ext-host bridge). */
	fireTerminalOutput(terminalId: number, data: string): void;
	fireTerminalExit(terminalId: number, exitCode: number | undefined): void;
}
