/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (agent workspace docs: section refs and CJK notes in comments)

import { DisposableStore } from 'vs/base/common/lifecycle';
import { extHostNamedCustomer, IExtHostContext } from 'vs/workbench/services/extensions/common/extHostCustomers';
import { ExtHostContext, ExtHostAgentWorkspaceShape, MainContext, MainThreadAgentWorkspaceShape } from '../common/extHost.protocol';
import { IAgentWorkspaceService } from 'vs/workbench/contrib/agentWorkspace/common/agentWorkspace';

/**
 * Agent workspace event bridge, main side (design §4.2): forwards the agent terminals'
 * output / exit events to the ext host (`vscode.agentWorkspace.onTerminalOutput` / `onTerminalExit`).
 *
 * Output is coalesced per terminal and flushed every {@link FLUSH_INTERVAL_MS} or as
 * soon as a batch reaches {@link FLUSH_BYTES}. Backpressure: a batch counts as in
 * flight until the ext host has dispatched it (the RPC promise resolves); while more
 * than {@link MAX_IN_FLIGHT} batches are in flight nothing new is sent and the data
 * keeps accumulating in the pending buffer, which is capped at {@link MAX_PENDING_BYTES}
 * (oldest data is dropped with a marker so the Agent sees the truncation).
 */
@extHostNamedCustomer(MainContext.MainThreadAgentWorkspace)
export class MainThreadAgentWorkspace implements MainThreadAgentWorkspaceShape {

	private static readonly FLUSH_INTERVAL_MS = 16;
	private static readonly FLUSH_BYTES = 4 * 1024;
	private static readonly MAX_IN_FLIGHT = 16;
	private static readonly RESUME_IN_FLIGHT = 4;
	private static readonly MAX_PENDING_BYTES = 1024 * 1024;
	private static readonly TRUNCATION_MARKER = '\r\n[agentWorkspace] … output truncated (slow consumer) …\r\n';

	private readonly _proxy: ExtHostAgentWorkspaceShape;
	private readonly _toDispose = new DisposableStore();
	private readonly _pending = new Map<number, string>();
	private _flushTimer: ReturnType<typeof setTimeout> | undefined;
	private _inFlight = 0;
	private _paused = false;

	constructor(
		extHostContext: IExtHostContext,
		@IAgentWorkspaceService agentWorkspaceService: IAgentWorkspaceService
	) {
		this._proxy = extHostContext.getProxy(ExtHostContext.ExtHostAgentWorkspace);

		this._toDispose.add(agentWorkspaceService.onTerminalOutput(({ terminalId, data }) => this.enqueue(terminalId, data)));
		this._toDispose.add(agentWorkspaceService.onTerminalExit(({ terminalId, exitCode }) => this._proxy.$onTerminalExit(terminalId, exitCode)));
	}

	enqueue(terminalId: number, data: string): void {
		if (!data) {
			return;
		}

		const existing = this._pending.get(terminalId);
		let merged = existing ? existing + data : data;
		if (merged.length > MainThreadAgentWorkspace.MAX_PENDING_BYTES) {
			// Keep the most recent output; tell the consumer that data was dropped
			merged = MainThreadAgentWorkspace.TRUNCATION_MARKER + merged.slice(-Math.floor(MainThreadAgentWorkspace.MAX_PENDING_BYTES / 2));
		}
		this._pending.set(terminalId, merged);

		if (!this._paused && merged.length >= MainThreadAgentWorkspace.FLUSH_BYTES) {
			this.flushTerminal(terminalId);
			return;
		}

		if (this._flushTimer === undefined) {
			this._flushTimer = setTimeout(() => {
				this._flushTimer = undefined;
				this.flush();
			}, MainThreadAgentWorkspace.FLUSH_INTERVAL_MS);
		}
	}

	flush(): void {
		if (this._paused) {
			return;
		}
		for (const terminalId of Array.from(this._pending.keys())) {
			this.flushTerminal(terminalId);
		}
	}

	private flushTerminal(terminalId: number): void {
		if (this._paused) {
			return;
		}
		const data = this._pending.get(terminalId);
		if (!data) {
			this._pending.delete(terminalId);
			return;
		}
		this._pending.delete(terminalId);

		this._inFlight++;
		if (this._inFlight >= MainThreadAgentWorkspace.MAX_IN_FLIGHT) {
			this._paused = true; // ext host is slower than the terminals produce
		}

		Promise.resolve(this._proxy.$onTerminalOutput(terminalId, data))
			.catch(() => { /* ext host gone (e.g. restarting): drop the batch */ })
			.finally(() => {
				this._inFlight--;
				if (this._paused && this._inFlight <= MainThreadAgentWorkspace.RESUME_IN_FLIGHT) {
					this._paused = false;
					this.flush();
				}
			});
	}

	dispose(): void {
		if (this._flushTimer !== undefined) {
			clearTimeout(this._flushTimer);
			this._flushTimer = undefined;
		}
		this._toDispose.dispose();
	}
}
