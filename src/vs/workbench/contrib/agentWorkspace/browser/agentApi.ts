/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (agent workspace docs: section refs and CJK notes in comments)

import { mainWindow } from 'vs/base/browser/window';
import { KeyCode, KeyMod } from 'vs/base/common/keyCodes';
import { URI } from 'vs/base/common/uri';
import { localize } from 'vs/nls';
import { Action2, registerAction2 } from 'vs/platform/actions/common/actions';
import { ICommandService, CommandsRegistry } from 'vs/platform/commands/common/commands';
import { ContextKeyExpr } from 'vs/platform/contextkey/common/contextkey';
import { ServicesAccessor } from 'vs/platform/instantiation/common/instantiation';
import { INotificationService, Severity } from 'vs/platform/notification/common/notification';
import { KeybindingWeight } from 'vs/platform/keybinding/common/keybindingsRegistry';
import { IKeybindingService } from 'vs/platform/keybinding/common/keybinding';
import { AgentWorkspaceLayoutMode, IWorkbenchLayoutService, Parts } from 'vs/workbench/services/layout/browser/layoutService';
import { IQuickInputService } from 'vs/platform/quickinput/common/quickInput';
import { promptTerminalName } from 'vs/workbench/contrib/agentWorkspace/browser/embeddedTerminalGroup';
import { IViewsService } from 'vs/workbench/common/views';
import {
	AGENT_WORKSPACE_CATEGORY,
	AGENT_VIEW_CONTAINER_FULL_ID,
	AgentWorkspaceCommandId,
	IAgentWorkspaceCloseFileArgs,
	IAgentWorkspaceCloseTerminalArgs,
	IAgentWorkspaceCreateTerminalArgs,
	IAgentWorkspaceGetOutputArgs,
	IAgentWorkspaceOpenFileArgs,
	IAgentWorkspaceRenameTerminalArgs,
	IAgentWorkspaceSendTextArgs,
	IAgentWorkspaceService,
	IAgentWorkspaceSetLayoutArgs,
	IAgentWorkspaceSwitchTabArgs,
	IAgentWorkspaceToolArea
} from 'vs/workbench/contrib/agentWorkspace/common/agentWorkspace';

/**
 * Agent workspace command family (requirements §3.5 / B-9). Every command is callable
 * from the Agent extension through `vscode.commands.executeCommand(id, args)` and from
 * the command palette / keybindings. Arguments are plain JSON (string URIs) so they
 * cross the ext-host boundary unchanged.
 */
export function getToolArea(accessor: ServicesAccessor): IAgentWorkspaceToolArea | undefined {
	return accessor.get(IAgentWorkspaceService).toolArea;
}

function parseResource(value: string | URI | { toString(): string } | undefined): URI | undefined {
	if (value === undefined || value === null) {
		return undefined;
	}
	if (URI.isUri(value)) {
		return value;
	}
	if (typeof value === 'string') {
		return URI.parse(value);
	}
	if (typeof value === 'object' && typeof (value as URI).toString === 'function') {
		return URI.parse((value as URI).toString(true));
	}
	return undefined;
}

function requireToolArea(accessor: ServicesAccessor): IAgentWorkspaceToolArea | undefined {
	const toolArea = getToolArea(accessor);
	if (!toolArea) {
		accessor.get(INotificationService).warn(localize('agentWorkspace.notAvailable', "The Agent workspace tool area is not available in this window (start with --agent-workspace)."));
	}
	return toolArea;
}

const agentWorkspaceOnly = ContextKeyExpr.deserialize('agentWorkspaceActive');

export function registerAgentWorkspaceCommands(): void {

	//#region Editor

	registerAction2(class OpenFileAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.OpenFile,
				title: { value: localize('agentWorkspace.openFile', "Agent Workspace: Open File in Tool Area"), original: 'Agent Workspace: Open File in Tool Area' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor, args?: IAgentWorkspaceOpenFileArgs | string): Promise<void> {
			const toolArea = requireToolArea(accessor);
			if (!toolArea) {
				return;
			}
			const normalized: IAgentWorkspaceOpenFileArgs = typeof args === 'string' ? { resource: args } : (args ?? {});
			const resource = parseResource(normalized.resource);
			if (!resource) {
				throw new Error(`${AgentWorkspaceCommandId.OpenFile}: { resource } (string URI) is required`);
			}
			await toolArea.openFile(resource, normalized.options, normalized.preserveFocus);
		}
	});

	registerAction2(class CloseFileAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.CloseFile,
				title: { value: localize('agentWorkspace.closeFile', "Agent Workspace: Close File in Tool Area"), original: 'Agent Workspace: Close File in Tool Area' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor, args?: IAgentWorkspaceCloseFileArgs | string): Promise<void> {
			const toolArea = getToolArea(accessor);
			if (!toolArea) {
				return;
			}
			const normalized: IAgentWorkspaceCloseFileArgs = typeof args === 'string' ? { resource: args } : (args ?? {});
			const resource = parseResource(normalized.resource);
			if (!resource) {
				return;
			}
			await toolArea.closeFile(resource);
		}
	});

	//#endregion

	//#region Terminal

	registerAction2(class CreateTerminalAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.CreateTerminal,
				title: { value: localize('agentWorkspace.createTerminal', "Agent Workspace: Create Terminal"), original: 'Agent Workspace: Create Terminal' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor, args?: IAgentWorkspaceCreateTerminalArgs): Promise<number | undefined> {
			const toolArea = requireToolArea(accessor);
			if (!toolArea) {
				return undefined;
			}
			return toolArea.createTerminal(args?.cwd, args?.name, args?.split);
		}
	});

	registerAction2(class NewTerminalAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.NewTerminal,
				title: { value: localize('agentWorkspace.newTerminal', "Agent Workspace: New Terminal"), original: 'Agent Workspace: New Terminal' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor, args?: IAgentWorkspaceCreateTerminalArgs): Promise<number | undefined> {
			const toolArea = requireToolArea(accessor);
			if (!toolArea) {
				return undefined;
			}
			return toolArea.createTerminal(args?.cwd, args?.name, args?.split);
		}
	});

	registerAction2(class SplitTerminalAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.SplitTerminal,
				title: { value: localize('agentWorkspace.splitTerminal', "Agent Workspace: Split Terminal"), original: 'Agent Workspace: Split Terminal' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor): Promise<number | undefined> {
			const toolArea = requireToolArea(accessor);
			if (!toolArea) {
				return undefined;
			}
			return toolArea.createTerminal(undefined, undefined, true);
		}
	});

	registerAction2(class SendTerminalTextAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.SendTerminalText,
				title: { value: localize('agentWorkspace.sendTerminalText', "Agent Workspace: Send Text to Terminal"), original: 'Agent Workspace: Send Text to Terminal' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor, args: IAgentWorkspaceSendTextArgs): Promise<void> {
			const toolArea = requireToolArea(accessor);
			if (!toolArea) {
				return;
			}
			if (!args || typeof args.terminalId !== 'number' || typeof args.text !== 'string') {
				throw new Error(`${AgentWorkspaceCommandId.SendTerminalText}: { terminalId: number, text: string } is required`);
			}
			await toolArea.sendText(args.terminalId, args.text, args.shouldExecute);
		}
	});

	registerAction2(class CloseTerminalAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.CloseTerminal,
				title: { value: localize('agentWorkspace.closeTerminal', "Agent Workspace: Close Terminal"), original: 'Agent Workspace: Close Terminal' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor, args: IAgentWorkspaceCloseTerminalArgs | number): Promise<void> {
			const toolArea = getToolArea(accessor);
			if (!toolArea) {
				return;
			}
			const terminalId = typeof args === 'number' ? args : args?.terminalId;
			if (typeof terminalId !== 'number') {
				return;
			}
			await toolArea.closeTerminal(terminalId);
		}
	});

	registerAction2(class GetTerminalOutputAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.GetTerminalOutput,
				title: { value: localize('agentWorkspace.getTerminalOutput', "Agent Workspace: Read Terminal Output"), original: 'Agent Workspace: Read Terminal Output' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor, args: IAgentWorkspaceGetOutputArgs | number): string | undefined {
			const toolArea = getToolArea(accessor);
			if (!toolArea) {
				return undefined;
			}
			const terminalId = typeof args === 'number' ? args : args?.terminalId;
			if (typeof terminalId !== 'number') {
				return undefined;
			}
			return toolArea.getTerminalOutput(terminalId);
		}
	});

	registerAction2(class RenameTerminalAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.RenameTerminal,
				title: { value: localize('agentWorkspace.renameTerminal', "Agent Workspace: Rename Terminal"), original: 'Agent Workspace: Rename Terminal' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor, args?: IAgentWorkspaceRenameTerminalArgs): Promise<void> {
			const toolArea = requireToolArea(accessor);
			if (!toolArea) {
				return;
			}
			const terminalId = typeof args?.terminalId === 'number' ? args.terminalId : toolArea.activeTerminalId;
			if (typeof terminalId !== 'number') {
				return;
			}
			const name = args?.name ?? await promptTerminalName(accessor.get(IQuickInputService), '');
			if (typeof name === 'string' && name.trim().length > 0) {
				await toolArea.renameTerminal(terminalId, name.trim());
			}
		}
	});

	//#endregion

	//#region Layout

	registerAction2(class SetLayoutAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.SetLayout,
				title: { value: localize('agentWorkspace.setLayout', "Agent Workspace: Set Layout"), original: 'Agent Workspace: Set Layout' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor, args: IAgentWorkspaceSetLayoutArgs | string): void {
			const layoutService = accessor.get(IWorkbenchLayoutService);
			const normalized: IAgentWorkspaceSetLayoutArgs = typeof args === 'string' ? { mode: args as IAgentWorkspaceSetLayoutArgs['mode'] } : (args ?? { mode: 'normal' });
			const mode = normalized.mode;
			if (mode !== 'normal' && mode !== 'rightHidden' && mode !== 'rightMaximized') {
				throw new Error(`${AgentWorkspaceCommandId.SetLayout}: unknown mode '${mode}' (expected normal | rightHidden | rightMaximized)`);
			}
			layoutService.setAgentWorkspaceLayout(mode as AgentWorkspaceLayoutMode, normalized.widthRatio);
		}
	});

	registerAction2(class SwitchTabAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.SwitchTab,
				title: { value: localize('agentWorkspace.switchTab', "Agent Workspace: Switch Tool Area Tab"), original: 'Agent Workspace: Switch Tool Area Tab' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor, args: IAgentWorkspaceSwitchTabArgs | string): void {
			const toolArea = requireToolArea(accessor);
			if (!toolArea) {
				return;
			}
			const tab = typeof args === 'string' ? args : args?.tab;
			if (tab !== 'editor' && tab !== 'terminal') {
				throw new Error(`${AgentWorkspaceCommandId.SwitchTab}: expected { tab: 'editor' | 'terminal' }`);
			}
			toolArea.switchTab(tab, false);
		}
	});

	registerAction2(class ToggleRightAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.ToggleRight,
				title: { value: localize('agentWorkspace.toggleRight', "Agent Workspace: Toggle Right Tool Area"), original: 'Agent Workspace: Toggle Right Tool Area' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				keybinding: {
					primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | KeyCode.KeyH,
					when: agentWorkspaceOnly,
					weight: KeybindingWeight.WorkbenchContrib
				},
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor): void {
			const layoutService = accessor.get(IWorkbenchLayoutService);
			layoutService.setAgentWorkspaceLayout(layoutService.agentWorkspaceLayoutMode === AgentWorkspaceLayoutMode.RightHidden ? AgentWorkspaceLayoutMode.Normal : AgentWorkspaceLayoutMode.RightHidden);
		}
	});

	registerAction2(class ToggleMaximizeRightAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.ToggleMaximizeRight,
				title: { value: localize('agentWorkspace.toggleMaximizeRight', "Agent Workspace: Toggle Maximize Right Tool Area"), original: 'Agent Workspace: Toggle Maximize Right Tool Area' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				keybinding: {
					primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | KeyCode.KeyM,
					when: agentWorkspaceOnly,
					weight: KeybindingWeight.WorkbenchContrib
				},
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor): void {
			const layoutService = accessor.get(IWorkbenchLayoutService);
			layoutService.setAgentWorkspaceLayout(layoutService.agentWorkspaceLayoutMode === AgentWorkspaceLayoutMode.RightMaximized ? AgentWorkspaceLayoutMode.Normal : AgentWorkspaceLayoutMode.RightMaximized);
		}
	});

	registerAction2(class ShowRightAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.ShowRight,
				title: { value: localize('agentWorkspace.showRight', "Agent Workspace: Show Right Tool Area"), original: 'Agent Workspace: Show Right Tool Area' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor): void {
			accessor.get(IWorkbenchLayoutService).setAgentWorkspaceLayout(AgentWorkspaceLayoutMode.Normal);
		}
	});

	registerAction2(class HideRightAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.HideRight,
				title: { value: localize('agentWorkspace.hideRight', "Agent Workspace: Hide Right Tool Area"), original: 'Agent Workspace: Hide Right Tool Area' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor): void {
			accessor.get(IWorkbenchLayoutService).setAgentWorkspaceLayout(AgentWorkspaceLayoutMode.RightHidden);
		}
	});

	registerAction2(class FocusToolAreaAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.FocusToolArea,
				title: { value: localize('agentWorkspace.focusToolArea', "Agent Workspace: Focus Tool Area"), original: 'Agent Workspace: Focus Tool Area' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		run(accessor: ServicesAccessor): void {
			accessor.get(IWorkbenchLayoutService).focusPart(Parts.TOOLAREA_PART);
		}
	});

	registerAction2(class OpenAgentViewAction extends Action2 {
		constructor() {
			super({
				id: AgentWorkspaceCommandId.OpenAgentView,
				title: { value: localize('agentWorkspace.openAgentView', "Agent Workspace: Open Agent View"), original: 'Agent Workspace: Open Agent View' },
				category: { value: AGENT_WORKSPACE_CATEGORY, original: AGENT_WORKSPACE_CATEGORY },
				f1: true,
				precondition: agentWorkspaceOnly
			});
		}
		async run(accessor: ServicesAccessor): Promise<void> {
			await accessor.get(IViewsService).openViewContainer(AGENT_VIEW_CONTAINER_FULL_ID, true);
		}
	});

	//#endregion

	//#region Diagnostics

	/**
	 * Returns a JSON snapshot of the layout / tool area state. Used by the smoke
	 * test driver to verify layout facts from the extension host.
	 */
	CommandsRegistry.registerCommand(AgentWorkspaceCommandId.DebugSnapshot, accessor => {
		const layoutService = accessor.get(IWorkbenchLayoutService);
		const toolArea = getToolArea(accessor);
		return {
			isAgentWorkspace: layoutService.isAgentWorkspace,
			layoutClasses: layoutService.getContainer(mainWindow)?.className,
			...toolArea?.getSnapshot()
		};
	});

	/**
	 * Resolved keybindings of the layout commands (smoke test evidence for B-7
	 * "快捷键和命令", and a quick way to check conflicts from the palette).
	 */
	CommandsRegistry.registerCommand('agentWorkspace._debugKeybindings', accessor => {
		const keybindingService = accessor.get(IKeybindingService);
		const describe = (command: string): string | undefined => keybindingService.lookupKeybinding(command)?.getUserSettingsLabel() ?? undefined;
		const conflictsFor = (command: string) => {
			const label = keybindingService.lookupKeybinding(command)?.getAriaLabel();
			if (!label) {
				return [];
			}
			return keybindingService.getKeybindings()
				.filter(item => item.command !== command && item.resolvedKeybinding?.getAriaLabel() === label)
				.map(item => ({ command: item.command, keybinding: item.resolvedKeybinding?.getUserSettingsLabel() }));
		};
		return {
			agentWorkspaceToggleRight: describe(AgentWorkspaceCommandId.ToggleRight) ?? null,
			agentWorkspaceToggleMaximizeRight: describe(AgentWorkspaceCommandId.ToggleMaximizeRight) ?? null,
			toggleSidebarVisibility: describe('workbench.action.toggleSidebarVisibility') ?? null,
			conflicts: [...conflictsFor(AgentWorkspaceCommandId.ToggleRight), ...conflictsFor(AgentWorkspaceCommandId.ToggleMaximizeRight)]
		};
	});

	//#endregion
}

/**
 * Runs the "open normal VS Code" command. The implementation lives in the Agent
 * extension (it needs Node access to spawn a second instance); when the extension
 * is not installed the core reports it instead of failing silently.
 */
export async function openNormalVSCode(accessor: ServicesAccessor): Promise<void> {
	const commandService = accessor.get(ICommandService);
	const notificationService = accessor.get(INotificationService);
	try {
		await commandService.executeCommand(AgentWorkspaceCommandId.OpenNormalVSCode);
	} catch (error) {
		notificationService.notify({
			severity: Severity.Info,
			message: localize('agentWorkspace.openNormalVSCode.missing', "The Agent extension is not installed: 'agentWorkspace.openNormalVSCode' has no implementation. Open the application without --agent-workspace to get a normal VS Code window."),
			source: AGENT_WORKSPACE_CATEGORY
		});
	}
}
