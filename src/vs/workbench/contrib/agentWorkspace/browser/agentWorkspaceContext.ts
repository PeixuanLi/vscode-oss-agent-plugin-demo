/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from 'vs/nls';
import { RawContextKey } from 'vs/platform/contextkey/common/contextkey';

export namespace AgentWorkspaceContext {
	/**
	 * Whether this window runs the agent workspace layout (`--agent-workspace`). Gates
	 * the command family / keybindings so they are no-ops in normal windows.
	 */
	export const Active = new RawContextKey<boolean>('agentWorkspaceActive', false, localize('agentWorkspaceContext.active', "Whether the window runs the Agent workspace layout"));

	/** The tool area currently shows the editor tab. */
	export const ToolAreaTab = new RawContextKey<string>('agentWorkspaceToolAreaTab', 'editor', localize('agentWorkspaceContext.tab', "Active primary tab of the Agent workspace tool area (editor | terminal)"));
}
