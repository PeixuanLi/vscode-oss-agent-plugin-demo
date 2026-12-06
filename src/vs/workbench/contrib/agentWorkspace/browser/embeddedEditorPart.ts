/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { EditorPart } from 'vs/workbench/browser/parts/editor/editorPart';
import { IEditorPartsView } from 'vs/workbench/browser/parts/editor/editor';
import { IInstantiationService } from 'vs/platform/instantiation/common/instantiation';
import { IThemeService } from 'vs/platform/theme/common/themeService';
import { IConfigurationService } from 'vs/platform/configuration/common/configuration';
import { IStorageService } from 'vs/platform/storage/common/storage';
import { IWorkbenchLayoutService } from 'vs/workbench/services/layout/browser/layoutService';
import { IHostService } from 'vs/workbench/services/host/browser/host';
import { IContextKeyService } from 'vs/platform/contextkey/common/contextkey';

/**
 * A complete `EditorPart` that is mounted into the agent workspace tool area
 * instead of the workbench grid. Modeled after `AuxiliaryEditorPartImpl` but
 * without auxiliary window dependencies: the `ToolAreaPart` creates the container
 * and drives `layout()` through a `ResizeObserver`.
 *
 * Tabs (switch / close / drag-sort / dirty marker / close confirmation), split
 * groups, cross-group tab drag and all editor keybindings come with `EditorPart`
 * for free. UI state is not persisted (per requirements: opened files are not
 * restored across restarts). Patch B in `EditorParts.registerPart` compensates the
 * create → register order; patch A/D route global commands and `openEditor` here.
 */
export class EmbeddedEditorPart extends EditorPart {

	static readonly ID = 'workbench.parts.agentEmbeddedEditor';

	constructor(
		editorPartsView: IEditorPartsView,
		@IInstantiationService instantiationService: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService storageService: IStorageService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IHostService hostService: IHostService,
		@IContextKeyService contextKeyService: IContextKeyService
	) {
		super(
			editorPartsView, EmbeddedEditorPart.ID, 'AgentToolArea', /* isAuxiliary */ true,
			instantiationService, themeService, configurationService,
			storageService, layoutService, hostService, contextKeyService
		);
	}

	protected override saveState(): void {
		return; // do not persist embedded part UI state
	}
}
