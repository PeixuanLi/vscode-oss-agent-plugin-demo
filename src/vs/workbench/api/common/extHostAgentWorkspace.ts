/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from 'vs/base/common/event';
import { IDisposable } from 'vs/base/common/lifecycle';
import { ExtHostAgentWorkspaceShape, IMainContext, MainContext } from 'vs/workbench/api/common/extHost.protocol';
import type * as vscode from 'vscode';

/**
 * Ext-host side of the agent workspace event bridge: receives the batched terminal
 * output / exit events pushed by `MainThreadAgentWorkspace` and exposes them as the
 * `vscode.agentWorkspace` namespace. The `$onTerminalOutput` promise resolves once
 * the listeners have been dispatched; the main side uses that as the backpressure signal.
 */
export class ExtHostAgentWorkspace implements ExtHostAgentWorkspaceShape, IDisposable {

	private readonly _onTerminalOutput = new Emitter<vscode.agentWorkspace.TerminalOutputEvent>();
	private readonly _onTerminalExit = new Emitter<vscode.agentWorkspace.TerminalExitEvent>();

	readonly value: typeof vscode.agentWorkspace;

	constructor(mainContext: IMainContext) {
		mainContext.getProxy(MainContext.MainThreadAgentWorkspace); // make sure the main side customer is alive

		this.value = Object.freeze({
			onTerminalOutput: (listener, thisArgs?, disposables?) => this._onTerminalOutput.event(listener, thisArgs, disposables),
			onTerminalExit: (listener, thisArgs?, disposables?) => this._onTerminalExit.event(listener, thisArgs, disposables)
		});
	}

	async $onTerminalOutput(terminalId: number, data: string): Promise<void> {
		this._onTerminalOutput.fire({ terminalId, data });
	}

	async $onTerminalExit(terminalId: number, exitCode: number | undefined): Promise<void> {
		this._onTerminalExit.fire({ terminalId, exitCode });
	}

	dispose(): void {
		this._onTerminalOutput.dispose();
		this._onTerminalExit.dispose();
	}
}
