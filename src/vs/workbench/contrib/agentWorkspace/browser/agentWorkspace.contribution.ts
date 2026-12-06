/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (agent workspace docs: section refs and CJK notes in comments)

import { Disposable } from 'vs/base/common/lifecycle';
import { localize } from 'vs/nls';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions, ConfigurationScope } from 'vs/platform/configuration/common/configurationRegistry';
import { IContextKeyService } from 'vs/platform/contextkey/common/contextkey';
import { IExtensionService } from 'vs/workbench/services/extensions/common/extensions';
import { IInstantiationService } from 'vs/platform/instantiation/common/instantiation';
import { Registry } from 'vs/platform/registry/common/platform';
import { ILogService } from 'vs/platform/log/common/log';
import { Extensions as WorkbenchExtensions, IWorkbenchContribution, IWorkbenchContributionsRegistry } from 'vs/workbench/common/contributions';
import { IViewDescriptorService, IViewsService } from 'vs/workbench/common/views';
import { LifecyclePhase } from 'vs/workbench/services/lifecycle/common/lifecycle';
import { IWorkbenchLayoutService } from 'vs/workbench/services/layout/browser/layoutService';
import { AGENT_VIEW_CONTAINER_FULL_ID } from 'vs/workbench/contrib/agentWorkspace/common/agentWorkspace';
import 'vs/workbench/contrib/agentWorkspace/browser/agentWorkspaceService'; // registers the IAgentWorkspaceService singleton (used by the ext-host bridge in every window)
import { registerAgentWorkspaceCommands } from 'vs/workbench/contrib/agentWorkspace/browser/agentApi';
import { AgentWorkspaceContext } from 'vs/workbench/contrib/agentWorkspace/browser/agentWorkspaceContext';
import { ToolAreaPart } from 'vs/workbench/contrib/agentWorkspace/browser/toolAreaPart';

//#region Configuration

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'agentWorkspace',
	order: 30,
	title: localize('agentWorkspace.configurationTitle', "Agent Workspace"),
	scope: ConfigurationScope.WINDOW,
	type: 'object',
	properties: {
		'agentWorkspace.autoSwitchOnAgentAction': {
			type: 'boolean',
			default: true,
			description: localize('agentWorkspace.autoSwitchOnAgentAction', "Switch the tool area to the \"editor\" tab when the Agent opens a file and to the \"terminal\" tab when the Agent drives a terminal (requirement 3.6 / #27).")
		}
	}
});

//#endregion

//#region Contribution (gating + part registration)

/**
 * Gates the agent workspace on the `--agent-workspace` launch argument (design §2.3):
 * argument based, synchronous and independent of whether the Agent extension is
 * installed, so the layout is right from the first frame. Runs in the `Starting`
 * phase, i.e. before `renderWorkbench` creates the part containers.
 */
export class AgentWorkspaceContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentWorkspace';

	constructor(
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IExtensionService extensionService: IExtensionService,
		@IViewsService viewsService: IViewsService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		registerAgentWorkspaceCommands();

		if (!layoutService.isAgentWorkspace) {
			return; // normal window: the layout patches are inert (POC E-7 fallback性质)
		}

		AgentWorkspaceContext.Active.bindTo(contextKeyService).set(true);

		// Register the tool area part before the grid is created (`Layout.initLayoutState`
		// already wrote the hidden native parts into the state model).
		this._register(instantiationService.createInstance(ToolAreaPart));

		// The left column is the Agent UI: reveal the Agent view container once the
		// extension has contributed it. When the extension is missing the side bar keeps
		// whatever it restored (empty state hint is the extension's responsibility).
		// The left column is the Agent UI: reveal the Agent view container once the
		// extension has contributed it. When the extension is missing the side bar keeps
		// whatever it restored (empty state hint is the extension's responsibility).
		this._register(extensionService.onDidRegisterExtensions(() => this.revealAgentView(viewDescriptorService, viewsService)));
	}

	private revealAgentView(viewDescriptorService: IViewDescriptorService, viewsService: IViewsService): void {
		if (!viewDescriptorService.getViewContainerById(AGENT_VIEW_CONTAINER_FULL_ID)) {
			return; // Agent extension not installed: the side bar keeps whatever it restored
		}
		this.logService.info('[agentWorkspace] revealing the Agent view container in the side bar');
		viewsService.openViewContainer(AGENT_VIEW_CONTAINER_FULL_ID, false);
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).registerWorkbenchContribution(AgentWorkspaceContribution, LifecyclePhase.Starting);

//#endregion
