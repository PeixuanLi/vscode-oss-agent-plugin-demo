/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from 'vs/base/common/event';
import { Disposable, IDisposable } from 'vs/base/common/lifecycle';
import { InstantiationType, registerSingleton } from 'vs/platform/instantiation/common/extensions';
import { IAgentWorkspaceService, IAgentWorkspaceTerminalExitEvent, IAgentWorkspaceTerminalOutputEvent, IAgentWorkspaceToolArea } from 'vs/workbench/contrib/agentWorkspace/common/agentWorkspace';

export class AgentWorkspaceService extends Disposable implements IAgentWorkspaceService {

	declare readonly _serviceBrand: undefined;

	private readonly _onTerminalOutput = this._register(new Emitter<IAgentWorkspaceTerminalOutputEvent>());
	readonly onTerminalOutput = this._onTerminalOutput.event;

	private readonly _onTerminalExit = this._register(new Emitter<IAgentWorkspaceTerminalExitEvent>());
	readonly onTerminalExit = this._onTerminalExit.event;

	private readonly _onDidRegisterToolArea = this._register(new Emitter<IAgentWorkspaceToolArea>());
	readonly onDidRegisterToolArea = this._onDidRegisterToolArea.event;

	private _toolArea: IAgentWorkspaceToolArea | undefined;

	get toolArea(): IAgentWorkspaceToolArea | undefined {
		return this._toolArea;
	}

	registerToolArea(toolArea: IAgentWorkspaceToolArea): IDisposable {
		this._toolArea = toolArea;
		this._onDidRegisterToolArea.fire(toolArea);

		return {
			dispose: () => {
				if (this._toolArea === toolArea) {
					this._toolArea = undefined;
				}
			}
		};
	}

	fireTerminalOutput(terminalId: number, data: string): void {
		if (data.length > 0) {
			this._onTerminalOutput.fire({ terminalId, data });
		}
	}

	fireTerminalExit(terminalId: number, exitCode: number | undefined): void {
		this._onTerminalExit.fire({ terminalId, exitCode });
	}
}

registerSingleton(IAgentWorkspaceService, AgentWorkspaceService, InstantiationType.Delayed);
