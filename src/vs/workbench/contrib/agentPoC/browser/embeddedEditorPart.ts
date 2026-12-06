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
 * An `EditorPart` that can be mounted into an arbitrary page container.
 * Modeled after `AuxiliaryEditorPartImpl`, but without any auxiliary window
 * dependencies: the caller creates the container DOM and drives `layout()`
 * (e.g. through a `ResizeObserver`). No UI state is persisted.
 */
export class EmbeddedEditorPart extends EditorPart {

	private static COUNTER = 1;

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
		const id = `workbench.parts.agentEmbeddedEditor.${EmbeddedEditorPart.COUNTER++}`;
		super(
			editorPartsView, id, 'Embedded', /* isAuxiliary */ true,
			instantiationService, themeService, configurationService,
			storageService, layoutService, hostService, contextKeyService
		);
	}

	protected override saveState(): void {
		return; // do not persist embedded part UI state
	}
}
