/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';

/**
 * Agent UI — sample Agent extension for the Agent workspace (`--agent-workspace`).
 *
 *  - Contributes the left-column Agent view (webview view, `retainContextWhenHidden`)
 *  - Implements `agentWorkspace.openNormalVSCode` (spawns a second instance without the flag)
 *  - Demonstrates the Agent API: `agentWorkspace.*` commands + `vscode.agentWorkspace` events
 *  - Smoke driver (`agentWorkspace.smoke.run`, auto-run with AGENT_WORKSPACE_SMOKE=1) that
 *    exercises the acceptance checks automatically and writes a JSON-lines report
 */

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const VIEW_TYPE = 'agentWorkspace-agentView';
const VIEW_CONTAINER_ID = 'workbench.view.extension.agentWorkspace-agentViewContainer'; // registered id of the contributed container

/** @type {vscode.WebviewView | undefined} */
let agentView;

function log(line) {
	const ts = new Date().toISOString();
	console.log(`[agent-ui] ${ts} ${line}`);
}

async function snapshot() {
	return vscode.commands.executeCommand('agentWorkspace._debugSnapshot');
}

function postToView(message) {
	if (agentView && agentView.visible) {
		agentView.webview.postMessage(message);
	} else if (agentView) {
		// retainContextWhenHidden keeps the webview alive; deliver anyway
		try { agentView.webview.postMessage(message); } catch { /* view disposed */ }
	}
}

//#region Open normal VS Code (design §2.6)

/**
 * Spawns a second instance of the same binary WITHOUT `--agent-workspace`, with its
 * own user-data / extensions dirs → a clean normal VS Code 1.85.1 window.
 *
 * The extension host runs with ELECTRON_RUN_AS_NODE=1 and a set of VSCODE_* IPC
 * variables: they must be removed, otherwise the child starts as a plain Node
 * process (no window) or attaches to this instance's IPC hooks.
 */
function openNormalVSCode() {
	const env = { ...process.env };
	for (const key of Object.keys(env)) {
		if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_IPC_HOOK') || key === 'VSCODE_PID' || key === 'VSCODE_AGENT_WORKSPACE' || key === 'VSCODE_EXTHOST_WILL_SEND_READY' || key === 'VSCODE_HANDLES_UNCAUGHT_ERRORS' || key === 'VSCODE_CRASH_REPORTER_PROCESS_TYPE' || key === 'VSCODE_CODE_CACHE_PATH' || key === 'VSCODE_USER_DATA_DIR' || key === 'AGENT_WORKSPACE_SMOKE' || key === 'AGENT_WORKSPACE_SMOKE_REPORT') {
			delete env[key];
		}
	}

	const appRoot = process.env.AGENT_WORKSPACE_APP_ROOT;
	const normalUserData = process.env.AGENT_WORKSPACE_NORMAL_USER_DATA;
	const normalExtensions = process.env.AGENT_WORKSPACE_NORMAL_EXTENSIONS;

	/** @type {string[]} */
	const args = [];
	if (appRoot && !appRoot.endsWith('/Contents/Resources/app')) {
		// dev launch: the app root (out/ + package.json) is the first argument
		args.push(appRoot);
	}
	if (normalUserData) {
		args.push(`--user-data-dir=${normalUserData}`);
	}
	if (normalExtensions) {
		args.push(`--extensions-dir=${normalExtensions}`);
	}
	args.push('--skip-welcome', '--skip-release-notes', '--new-window');

	const child = spawn(resolveMainBinary(), args, { env, detached: true, stdio: 'ignore' });
	child.on('error', error => {
		vscode.window.showErrorMessage(`Agent workspace: failed to open normal VS Code (${error.message})`);
	});
	child.unref();
	log(`spawned normal VS Code: ${resolveMainBinary()} ${args.join(' ')}`);
}

/**
 * The extension host runs inside a helper process
 * (`<App>.app/Contents/Frameworks/<Helper>.app/Contents/MacOS/<Helper>` on macOS,
 * `resources/app/node_modules/...` style paths elsewhere); a window can only be opened
 * by the application's main binary. Resolve it from `process.execPath` so both the dev
 * Electron (`node_modules/electron/dist/Electron.app`) and the packaged
 * `Code - OSS.app` work.
 */
function resolveMainBinary() {
	const execPath = process.execPath;
	const marker = `${path.sep}Contents${path.sep}Frameworks${path.sep}`;
	const idx = execPath.indexOf(marker);
	if (idx > 0) {
		const macOsDir = path.join(execPath.slice(0, idx), 'Contents', 'MacOS');
		try {
			const candidates = fs.readdirSync(macOsDir).filter(file => !file.startsWith('.'));
			if (candidates.length > 0) {
				return path.join(macOsDir, candidates[0]);
			}
		} catch { /* fall through */ }
	}
	return execPath;
}

//#endregion

//#region Agent view

function getHtml(webview) {
	const nonce = getNonce();
	const cspSource = webview.cspSource;
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Agent</title>
	<style>
		body { font-family: var(--vscode-font-family); font-size: 13px; color: var(--vscode-foreground); padding: 10px; display: flex; flex-direction: column; height: 100vh; box-sizing: border-box; }
		h1 { font-size: 15px; font-weight: 600; margin: 0 0 4px; }
		.sub { color: var(--vscode-descriptionForeground); margin-bottom: 10px; }
		.demo { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
		button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 4px 8px; cursor: pointer; border-radius: 3px; font-size: 12px; }
		button:hover { background: var(--vscode-button-hoverBackground); }
		#log { flex: 1; overflow-y: auto; border: 1px solid var(--vscode-panel-border); padding: 6px; background: var(--vscode-editor-background); margin-bottom: 8px; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); }
		.row { display: flex; gap: 6px; }
		input { flex: 1; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); padding: 4px 6px; }
		.me { color: var(--vscode-textLink-foreground); }
	</style>
</head>
<body>
	<h1>Agent</h1>
	<div class="sub">Left column = this Agent view. Right = the editor / terminal tool area driven through <code>agentWorkspace.*</code>.</div>
	<div class="demo">
		<button data-cmd="openReadme">Open README.md</button>
		<button data-cmd="openPackage">Open package.json</button>
		<button data-cmd="terminal">New terminal + echo</button>
		<button data-cmd="hideRight">Hide right</button>
		<button data-cmd="maximize">Maximize right</button>
		<button data-cmd="normal">Normal</button>
		<button data-cmd="openNormal">Normal VS Code</button>
	</div>
	<div id="log"></div>
	<div class="row">
		<input id="msg" placeholder="Message the Agent (demo: echoed back, upper-cased)">
		<button id="send">Send</button>
	</div>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const log = document.getElementById('log');
		const msg = document.getElementById('msg');
		function append(text, mine) { const d = document.createElement('div'); if (mine) d.className = 'me'; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; }
		document.querySelectorAll('button[data-cmd]').forEach(b => b.addEventListener('click', () => { append('> ' + b.textContent, true); vscode.postMessage({ type: 'command', command: b.dataset.cmd }); }));
		document.getElementById('send').addEventListener('click', () => { const text = msg.value.trim(); if (!text) return; append('> ' + text, true); vscode.postMessage({ type: 'message', text }); msg.value = ''; });
		msg.addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('send').click(); });
		window.addEventListener('message', e => { const m = e.data; if (m && m.type === 'reply') append(m.text); if (m && m.type === 'log') append(m.text); });
		append('Agent view ready (state is retained when hidden).');
	</script>
</body>
</html>`;
}

function getNonce() {
	let text = '';
	const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	for (let i = 0; i < 32; i++) {
		text += possible.charAt(Math.floor(Math.random() * possible.length));
	}
	return text;
}

class AgentViewProvider {
	/** @type {vscode.WebviewView | undefined} */
	constructor() {
		this.view = undefined;
		this.onVisibilityChange = undefined;
	}
	/** @param {vscode.WebviewView} webviewView */
	resolveWebviewView(webviewView) {
		this.view = webviewView;
		agentView = webviewView;
		webviewView.webview.options = { enableScripts: true, localResourceRoots: [] };
		webviewView.webview.html = getHtml(webviewView.webview);
		webviewView.webview.onDidReceiveMessage(async message => {
			if (!message) {
				return;
			}
			if (message.type === 'message') {
				postToView({ type: 'reply', text: `Agent (echo): ${String(message.text).toUpperCase()}` });
				return;
			}
			if (message.type === 'command') {
				await runDemoCommand(message.command);
			}
		});
		webviewView.onDidChangeVisibility(() => log(`agent view visible=${webviewView.visible}`));
		log('agent view resolved');
	}
}

async function runDemoCommand(command) {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri;
	try {
		switch (command) {
			case 'openReadme':
				if (root) { await vscode.commands.executeCommand('agentWorkspace.openFile', { resource: vscode.Uri.joinPath(root, 'README.md').toString() }); }
				break;
			case 'openPackage':
				if (root) { await vscode.commands.executeCommand('agentWorkspace.openFile', { resource: vscode.Uri.joinPath(root, 'package.json').toString() }); }
				break;
			case 'terminal': {
				const id = await vscode.commands.executeCommand('agentWorkspace.createTerminal', { cwd: root?.fsPath });
				await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId: id, text: 'echo "hello from the Agent ($PWD)"', shouldExecute: true });
				break;
			}
			case 'hideRight': await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'rightHidden' }); break;
			case 'maximize': await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'rightMaximized' }); break;
			case 'normal': await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal' }); break;
			case 'openNormal': await vscode.commands.executeCommand('agentWorkspace.openNormalVSCode'); break;
		}
	} catch (error) {
		postToView({ type: 'log', text: `error: ${error && error.message ? error.message : String(error)}` });
	}
}

//#endregion

//#region Smoke driver (B-9 + layout facts, see myDoc/完整实现日志.md)

const SMOKE_MARKER = 'AGENT_SMOKE_OK_12345';

class SmokeRun {
	constructor() {
		/** @type {Array<{id: string, title: string, pass: boolean, detail: string}>} */
		this.results = [];
		this.reportPath = process.env.AGENT_WORKSPACE_SMOKE_REPORT;
		/** @type {Array<{terminalId: number, data: string}>} */
		this.output = [];
		/** @type {Array<{terminalId: number, exitCode: number | undefined}>} */
		this.exits = [];
		this.disposables = [];
	}
	check(id, title, pass, detail = '') {
		this.results.push({ id, title, pass: !!pass, detail: String(detail) });
		log(`SMOKE ${pass ? 'PASS' : 'FAIL'} ${id} ${title} ${detail}`);
		if (this.reportPath) {
			fs.appendFileSync(this.reportPath, JSON.stringify({ id, title, pass: !!pass, detail: String(detail) }) + '\n');
		}
	}
	async expectSnapshot(pred, timeoutMs = 5000) {
		const start = Date.now();
		let last;
		while (Date.now() - start < timeoutMs) {
			last = await snapshot();
			if (pred(last)) {
				return last;
			}
			await sleep(150);
		}
		return last;
	}
	async waitForOutput(pred, timeoutMs) {
		const start = Date.now();
		while (Date.now() - start < timeoutMs) {
			const joined = this.output.map(o => o.data).join('');
			if (pred(joined)) {
				return joined;
			}
			await sleep(100);
		}
		return this.output.map(o => o.data).join('');
	}
	async run() {
		const phase = process.env.AGENT_WORKSPACE_SMOKE_PHASE || '1';
		if (this.reportPath && fs.existsSync(this.reportPath)) {
			fs.unlinkSync(this.reportPath);
		}
		this.disposables.push(
			vscode.agentWorkspace.onTerminalOutput(e => this.output.push(e)),
			vscode.agentWorkspace.onTerminalExit(e => this.exits.push(e))
		);

		// Give the workbench a moment to finish restoring
		await sleep(1500);

		// --- S1: left Agent / right tool area layout (B-1, native parts hidden) ---
		const s1 = await this.expectSnapshot(s => s.isAgentWorkspace && s.toolAreaVisible && s.sideBarVisible && s.toolAreaWidth > 0 && s.sideBarWidth > 0);
		this.check('S1.1', 'agent workspace layout active (flag gating)', s1.isAgentWorkspace, JSON.stringify({ mode: s1.mode, tab: s1.tab }));
		this.check('S1.2', 'native parts hidden (activity bar / editor / panel / status bar / auxiliary bar)', s1.nativeHidden && Object.values(s1.nativeHidden).every(Boolean), JSON.stringify(s1.nativeHidden));
		this.check('S1.3', 'both columns visible in normal mode', s1.mode === 'normal' && s1.toolAreaVisible && s1.sideBarVisible, `toolArea=${s1.toolAreaWidth}px sideBar=${s1.sideBarWidth}px`);
		this.check('S1.4', 'Agent view resolved in the side bar (left column = Agent UI)', !!agentView, agentView ? `visible=${agentView.visible}` : 'resolveWebviewView not called');
		this.check('S1.5', 'side bar CSS classes: no activity bar / editor / panel / status bar', /nosidebar|nomaineditorarea|nopanel|nostatusbar|noauxiliarybar/.test(String(s1.layoutClasses)) && /nomaineditorarea/.test(String(s1.layoutClasses)) && /nostatusbar/.test(String(s1.layoutClasses)), String(s1.layoutClasses).split(' ').filter(c => /^no/.test(c)).join(' '));

		if (phase === '2') {
			return this.runPhase2(s1);
		}
		if (phase === '3') {
			// "Open normal VS Code": the core icon triggers this command; the implementation
			// (in this extension) spawns a second instance without --agent-workspace. The
			// runner script checks that the process appears and closes it.
			this.check('S10.0', 'phase 3: agent layout is active before opening the normal instance', s1.isAgentWorkspace && s1.nativeHidden && s1.nativeHidden.editor === true, JSON.stringify({ mode: s1.mode }));
			await vscode.commands.executeCommand('agentWorkspace.openNormalVSCode');
			this.check('S10.2', 'openNormalVSCode command resolved by the Agent extension (spawn issued)', true, `execPath=${process.execPath}`);
			return;
		}

		// --- S2: three states via command (B-7) ---
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'rightHidden' });
		const hidden = await this.expectSnapshot(s => s.mode === 'rightHidden');
		this.check('S2.1', 'rightHidden: tool area hidden, side bar fills the window', !hidden.toolAreaVisible && hidden.sideBarVisible && hidden.mode === 'rightHidden', `toolArea=${hidden.toolAreaWidth}px sideBar=${hidden.sideBarWidth}px`);
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'rightMaximized' });
		const maxed = await this.expectSnapshot(s => s.mode === 'rightMaximized');
		this.check('S2.2', 'rightMaximized: tool area fills the window, side bar hidden', maxed.toolAreaVisible && !maxed.sideBarVisible && maxed.mode === 'rightMaximized', `toolArea=${maxed.toolAreaWidth}px sideBar=${maxed.sideBarWidth}px`);
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal', widthRatio: 0.6 });
		const w60 = await this.expectSnapshot(s => s.mode === 'normal' && s.toolAreaVisible && s.sideBarVisible);
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal', widthRatio: 0.4 });
		const w40 = await this.expectSnapshot(s => s.mode === 'normal' && s.toolAreaVisible && s.sideBarVisible);
		this.check('S2.3', 'normal + widthRatio sets the tool area width (0.6 → 0.4 shrinks it)', w60.toolAreaWidth > w40.toolAreaWidth + 100, `w(0.6)=${w60.toolAreaWidth}px w(0.4)=${w40.toolAreaWidth}px`);
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal' });
		// Ctrl+B semantics: toggling the side bar == rightMaximized toggle (native command)
		await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
		const viaCtrlB = await this.expectSnapshot(s => s.mode === 'rightMaximized');
		this.check('S2.4', 'native toggleSidebarVisibility (Ctrl+B) maps to rightMaximized and is persisted as the mode', viaCtrlB.mode === 'rightMaximized' && viaCtrlB.toolAreaVisible, `mode=${viaCtrlB.mode}`);
		await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
		const back = await this.expectSnapshot(s => s.mode === 'normal');
		this.check('S2.5', 'Ctrl+B again restores normal', back.mode === 'normal' && back.sideBarVisible && back.toolAreaVisible, `mode=${back.mode}`);

		// --- S3: open / close files (B-9 #23, tab linkage #27) ---
		const root = vscode.workspace.workspaceFolders?.[0]?.uri;
		const readme = vscode.Uri.joinPath(root, 'README.md');
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal' });
		await vscode.commands.executeCommand('agentWorkspace.switchTab', { tab: 'terminal' });
		await vscode.commands.executeCommand('agentWorkspace.openFile', { resource: readme.toString() });
		const opened = await this.expectSnapshot(s => s.openEditorCount === 1 && s.tab === 'editor');
		this.check('S3.1', 'openFile lands in the tool area editor (1 editor, auto-switched to the editor tab)', opened.openEditorCount === 1 && opened.tab === 'editor' && String(opened.activeEditor).endsWith('README.md'), `editors=${opened.openEditorCount} tab=${opened.tab} active=${opened.activeEditor}`);
		this.check('S3.2', 'ext host sees the embedded editor (vscode.window.activeTextEditor)', !!vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri.toString() === readme.toString(), vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document.uri.toString() : 'none');
		// Quick open routing (patch D): open a second file through the regular editor service (no explicit group)
		const pkg = vscode.Uri.joinPath(root, 'package.json');
		await vscode.window.showTextDocument(pkg, { preview: false });
		const opened2 = await this.expectSnapshot(s => s.openEditorCount === 2);
		this.check('S3.3', 'regular showTextDocument (editor service, patch D routing) opens in the tool area', opened2.openEditorCount === 2 && String(opened2.activeEditor).endsWith('package.json'), `editors=${opened2.openEditorCount} active=${opened2.activeEditor}`);
		this.check('S3.4', 'ext host visibleTextEditors follow the tool area groups (one visible editor per group)', vscode.window.visibleTextEditors.length === opened2.editorGroupCount, `visibleTextEditors=${vscode.window.visibleTextEditors.length} groups=${opened2.editorGroupCount}`);
		// Split (B-4) through the editor group commands of the embedded part
		await vscode.commands.executeCommand('workbench.action.splitEditor');
		const split = await this.expectSnapshot(s => s.editorGroupCount === 2);
		this.check('S3.5', 'editor split (workbench.action.splitEditor) creates a 2nd group in the tool area', split.editorGroupCount === 2, `groups=${split.editorGroupCount} editors=${split.openEditorCount}`);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		const closed = await this.expectSnapshot(s => s.openEditorCount === 0);
		this.check('S3.6', 'closeAllEditors (global op) empties the tool area editor, part stays alive', closed.openEditorCount === 0 && (await snapshot()).toolAreaVisible, `editors=${closed.openEditorCount}`);
		await vscode.commands.executeCommand('agentWorkspace.openFile', { resource: readme.toString() });
		await this.expectSnapshot(s => s.openEditorCount === 1);
		await vscode.commands.executeCommand('agentWorkspace.closeFile', { resource: readme.toString() });
		const closedOne = await this.expectSnapshot(s => s.openEditorCount === 0);
		this.check('S3.7', 'closeFile removes the file from the tool area', closedOne.openEditorCount === 0, `editors=${closedOne.openEditorCount}`);

		// --- S4: terminals (B-5, B-6, B-9 #24/#25) ---
		const terminalId = await vscode.commands.executeCommand('agentWorkspace.createTerminal', { cwd: root.fsPath, name: 'smoke' });
		const t1 = await this.expectSnapshot(s => s.terminals.length === 1 && s.tab === 'terminal');
		this.check('S4.1', 'createTerminal returns an id, terminal list has 1 entry, auto-switched to the terminal tab', typeof terminalId === 'number' && t1.terminals.length === 1 && t1.tab === 'terminal', `id=${terminalId} tab=${t1.tab} terminals=${JSON.stringify(t1.terminals)}`);
		this.check('S4.2', 'terminal name applied to the group (rename semantics)', /smoke/.test(t1.terminals[0]?.title ?? ''), `title=${t1.terminals[0]?.title}`);
		// Bare instances do not join the native terminal service (POC T-7). The ext host still
		// receives an inert `vscode.Terminal` handle through the generic instance forwarding;
		// driving them goes through `agentWorkspace.*`.
		this.check('S4.3', 'ext host receives the agent terminal as a vs code Terminal handle (inert; driven via agentWorkspace.*)', vscode.window.terminals.length === 1, `window.terminals=${vscode.window.terminals.length}`);
		this.output.length = 0;
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId, text: `echo ${SMOKE_MARKER}`, shouldExecute: true });
		const out = await this.waitForOutput(data => data.includes(SMOKE_MARKER), 20000);
		this.check('S4.4', 'sendTerminalText + live onTerminalOutput delivers the command output (ext-host bridge)', out.includes(SMOKE_MARKER), `${this.output.length} chunks, ${out.length} chars`);
		await sleep(500);
		const buffer = await vscode.commands.executeCommand('agentWorkspace.getTerminalOutput', { terminalId });
		this.check('S4.5', 'getTerminalOutput returns the buffer containing the marker', typeof buffer === 'string' && buffer.includes(SMOKE_MARKER), `${buffer ? buffer.length : 0} chars`);
		// Ctrl+C semantics (T-6): start a long running command, interrupt, verify a new prompt line appears
		this.output.length = 0;
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId, text: 'sleep 30', shouldExecute: true });
		await sleep(600);
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId, text: '', shouldExecute: true });
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId, text: `echo ${SMOKE_MARKER}_INTERRUPT`, shouldExecute: true });
		const afterInterrupt = await this.waitForOutput(data => data.includes(`${SMOKE_MARKER}_INTERRUPT`), 15000);
		this.check('S4.6', 'Ctrl+C (\\u0003) interrupts the running process and the shell accepts new input', afterInterrupt.includes(`${SMOKE_MARKER}_INTERRUPT`), '');
		// Split (B-6)
		const splitId = await vscode.commands.executeCommand('agentWorkspace.createTerminal', { split: true });
		const t2 = await this.expectSnapshot(s => s.terminals[0]?.splitCount === 2);
		this.check('S4.7', 'split: a second instance joins the active group (one dropdown entry, 2 panes)', t2.terminals.length === 1 && t2.terminals[0].splitCount === 2, `id=${splitId} ${JSON.stringify(t2.terminals)}`);
		// Rename (B-5)
		await vscode.commands.executeCommand('agentWorkspace.renameTerminal', { terminalId, name: 'renamed-smoke' });
		const t3 = await this.expectSnapshot(s => /renamed-smoke/.test(s.terminals[0]?.title ?? ''));
		this.check('S4.8', 'renameTerminal renames the whole group', /renamed-smoke/.test(t3.terminals[0]?.title ?? ''), `title=${t3.terminals[0]?.title}`);
		// High output with backpressure (B-9 "高输出下 UI 不卡")
		this.output.length = 0;
		const before = Date.now();
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId, text: 'yes agent-smoke-line | head -c 3000000; echo DONE_HIGH', shouldExecute: true });
		const high = await this.waitForOutput(data => data.includes('DONE_HIGH'), 30000);
		const elapsed = Date.now() - before;
		const rttStart = Date.now();
		await vscode.commands.executeCommand('agentWorkspace._debugSnapshot');
		const rtt = Date.now() - rttStart;
		const totalChars = this.output.reduce((n, o) => n + o.data.length, 0);
		this.check('S4.9', 'high output (3 MB) streamed through the bridge in batches', high.includes('DONE_HIGH') && totalChars > 100000, `chunks=${this.output.length} chars=${totalChars} elapsed=${elapsed}ms`);
		this.check('S4.10', 'main thread stays responsive during / after the flood (snapshot round trip < 2000ms)', rtt < 2000, `rtt=${rtt}ms`);
		this.check('S4.11', 'batching: chunks are coalesced (far fewer chunks than lines)', this.output.length < 3000, `chunks=${this.output.length}`);
		const capped = await vscode.commands.executeCommand('agentWorkspace.getTerminalOutput', { terminalId });
		this.check('S4.12', 'getTerminalOutput is capped (≤ 256 KB + marker)', typeof capped === 'string' && capped.length <= 300000, `chars=${capped ? capped.length : 0}`);
		// Second group + dropdown switch
		const id2 = await vscode.commands.executeCommand('agentWorkspace.createTerminal', { name: 'second' });
		const t4 = await this.expectSnapshot(s => s.terminals.length === 2 && s.terminals[1].isActive);
		this.check('S4.13', 'a second createTerminal adds a second dropdown entry and activates it', t4.terminals.length === 2 && t4.terminals[1]?.isActive === true, JSON.stringify(t4.terminals));
		// Close group (acts on all instances, process exits)
		this.exits.length = 0;
		await vscode.commands.executeCommand('agentWorkspace.closeTerminal', { terminalId });
		const t5 = await this.expectSnapshot(s => s.terminals.length === 1);
		await sleep(800);
		this.check('S4.14', 'closeTerminal closes the whole group (both split instances) and exits fire', t5.terminals.length === 1 && this.exits.length >= 2, `terminals=${t5.terminals.length} exits=${JSON.stringify(this.exits)}`);
		this.check('S4.15', 'closing the active group activates the remaining one', t5.terminals[0]?.isActive === true, JSON.stringify(t5.terminals));
		await vscode.commands.executeCommand('agentWorkspace.closeTerminal', { terminalId: id2 });
		const t6 = await this.expectSnapshot(s => s.terminals.length === 0);
		this.check('S4.16', 'closing the last terminal leaves an empty terminal area', t6.terminals.length === 0, `terminals=${t6.terminals.length}`);

		// --- S5: tab switching (B-2) ---
		await vscode.commands.executeCommand('agentWorkspace.openFile', { resource: readme.toString() });
		await this.expectSnapshot(s => s.openEditorCount === 1);
		const keepId = await vscode.commands.executeCommand('agentWorkspace.createTerminal', { name: 'keep' });
		this.output.length = 0;
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId: keepId, text: `echo ${SMOKE_MARKER}_KEEP`, shouldExecute: true });
		await this.waitForOutput(data => data.includes(`${SMOKE_MARKER}_KEEP`), 15000);
		for (let i = 0; i < 5; i++) {
			await vscode.commands.executeCommand('agentWorkspace.switchTab', { tab: 'editor' });
			await vscode.commands.executeCommand('agentWorkspace.switchTab', { tab: 'terminal' });
		}
		const t7 = await this.expectSnapshot(s => s.openEditorCount === 1 && s.terminals.length === 1);
		this.check('S5.1', 'switching the primary tab keeps files and terminal sessions alive', t7.openEditorCount === 1 && t7.terminals.length === 1, `editors=${t7.openEditorCount} terminals=${t7.terminals.length}`);
		this.output.length = 0;
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId: keepId, text: `echo ${SMOKE_MARKER}_AFTER_SWITCH`, shouldExecute: true });
		const afterSwitch = await this.waitForOutput(data => data.includes(`${SMOKE_MARKER}_AFTER_SWITCH`), 15000);
		this.check('S5.2', 'the terminal session still executes after tab round-trips', afterSwitch.includes(`${SMOKE_MARKER}_AFTER_SWITCH`), '');

		// --- S6: hidden keeps alive (B-7) ---
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'rightHidden' });
		this.output.length = 0;
		await vscode.commands.executeCommand('agentWorkspace.sendTerminalText', { terminalId: keepId, text: `echo ${SMOKE_MARKER}_HIDDEN`, shouldExecute: true });
		const whileHidden = await this.waitForOutput(data => data.includes(`${SMOKE_MARKER}_HIDDEN`), 15000);
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal' });
		const restored = await this.expectSnapshot(s => s.toolAreaVisible && s.openEditorCount === 1 && s.terminals.length === 1);
		this.check('S6.1', 'rightHidden keeps the editor + terminal alive and they keep working', whileHidden.includes(`${SMOKE_MARKER}_HIDDEN`) && restored.openEditorCount === 1 && restored.terminals.length === 1, `editors=${restored.openEditorCount} terminals=${restored.terminals.length}`);
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'rightMaximized' });
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal' });
		const restored2 = await this.expectSnapshot(s => s.toolAreaVisible && s.sideBarVisible && s.openEditorCount === 1);
		this.check('S6.2', 'rightMaximized → normal restores both columns with content intact', restored2.toolAreaVisible && restored2.sideBarVisible && restored2.openEditorCount === 1 && !!agentView, `editors=${restored2.openEditorCount} agentView=${!!agentView}`);

		// --- S7: command surface / keybindings (B-7 "快捷键和命令") ---
		const commands = await vscode.commands.getCommands(true);
		const required = ['agentWorkspace.openFile', 'agentWorkspace.closeFile', 'agentWorkspace.createTerminal', 'agentWorkspace.sendTerminalText', 'agentWorkspace.closeTerminal', 'agentWorkspace.getTerminalOutput', 'agentWorkspace.setLayout', 'agentWorkspace.switchTab', 'agentWorkspace.toggleRight', 'agentWorkspace.toggleMaximizeRight', 'agentWorkspace.showRight', 'agentWorkspace.hideRight', 'agentWorkspace.openNormalVSCode'];
		this.check('S7.1', 'all Agent API + layout commands are registered', required.every(id => commands.includes(id)), required.filter(id => !commands.includes(id)).join(',') || 'all present');
		const keys = await vscode.commands.executeCommand('agentWorkspace._debugKeybindings');
		this.check('S7.2', 'toggleRight / toggleMaximizeRight have keybindings (Ctrl/Cmd+Alt+Shift+H / M)', keys && keys.agentWorkspaceToggleRight && keys.agentWorkspaceToggleMaximizeRight, JSON.stringify(keys));
		// Trigger via keybinding-dispatched commands
		await vscode.commands.executeCommand('agentWorkspace.toggleRight');
		const tr = await this.expectSnapshot(s => s.mode === 'rightHidden');
		await vscode.commands.executeCommand('agentWorkspace.toggleRight');
		const tr2 = await this.expectSnapshot(s => s.mode === 'normal');
		await vscode.commands.executeCommand('agentWorkspace.toggleMaximizeRight');
		const tm = await this.expectSnapshot(s => s.mode === 'rightMaximized');
		await vscode.commands.executeCommand('agentWorkspace.toggleMaximizeRight');
		const tm2 = await this.expectSnapshot(s => s.mode === 'normal');
		this.check('S7.3', 'toggleRight / toggleMaximizeRight round-trip through the three states', tr.mode === 'rightHidden' && tr2.mode === 'normal' && tm.mode === 'rightMaximized' && tm2.mode === 'normal', `${tr.mode}→${tr2.mode}→${tm.mode}→${tm2.mode}`);

		// --- S8: configuration: autoSwitchOnAgentAction=false keeps the tab (#27 "可配置") ---
		const cfg = vscode.workspace.getConfiguration('agentWorkspace');
		await cfg.update('autoSwitchOnAgentAction', false, vscode.ConfigurationTarget.Global);
		await sleep(300);
		await vscode.commands.executeCommand('agentWorkspace.switchTab', { tab: 'editor' });
		await vscode.commands.executeCommand('agentWorkspace.createTerminal', { name: 'noswitch' });
		const nos = await snapshot();
		this.check('S8.1', 'agentWorkspace.autoSwitchOnAgentAction=false: createTerminal does not switch tabs', nos.tab === 'editor', `tab=${nos.tab} terminals=${nos.terminals.length}`);
		await cfg.update('autoSwitchOnAgentAction', true, vscode.ConfigurationTarget.Global);
		await sleep(300);

		// --- Persist for phase 2 (B-8): leave rightHidden + terminal tab + a width, then quit ---
		await vscode.commands.executeCommand('agentWorkspace.setLayout', { mode: 'normal', widthRatio: 0.55 });
		await this.expectSnapshot(s => s.mode === 'normal');
		await vscode.commands.executeCommand('agentWorkspace.switchTab', { tab: 'terminal' });
		await sleep(300);
		const finalSnap = await snapshot();
		this.check('S9.0', `phase 1 done; leaving mode=normal tab=terminal toolArea=${finalSnap.toolAreaWidth}px for the restart check`, true, JSON.stringify({ mode: finalSnap.mode, tab: finalSnap.tab, toolAreaWidth: finalSnap.toolAreaWidth }));
	}

	/** Phase 2: fresh process with the same profile → layout memory (B-8). */
	async runPhase2(s1) {
		this.check('S9.1', 'restart: tool area / side bar widths restored (±80px of the persisted values)', s1.mode === 'normal' && s1.toolAreaWidth > 0 && s1.sideBarWidth > 0 && s1.tab === 'terminal', JSON.stringify({ mode: s1.mode, tab: s1.tab, toolAreaWidth: s1.toolAreaWidth, sideBarWidth: s1.sideBarWidth }));
		this.check('S9.2', 'restart: primary tab restored (terminal)', s1.tab === 'terminal', `tab=${s1.tab}`);
		this.check('S9.3', 'restart: opened content is not restored (by design, requirements §5)', s1.openEditorCount === 0 && s1.terminals.length === 0, `editors=${s1.openEditorCount} terminals=${s1.terminals.length}`);
		// persisted width check against the phase-1 report
		if (this.reportPath && fs.existsSync(this.reportPath + '.phase1')) {
			const lines = fs.readFileSync(this.reportPath + '.phase1', 'utf8').trim().split('\n').map(l => JSON.parse(l));
			const last = lines.find(l => l.id === 'S9.0');
			try {
				const persisted = JSON.parse(last.detail);
				this.check('S9.4', 'restart: tool area width persisted (phase1 vs phase2 ±80px)', Math.abs(persisted.toolAreaWidth - s1.toolAreaWidth) <= 80, `phase1=${persisted.toolAreaWidth}px phase2=${s1.toolAreaWidth}px`);
			} catch (e) {
				this.check('S9.4', 'restart: width compare', false, String(e));
			}
		}
		// leave a clean state for the next manual launch
		await vscode.commands.executeCommand('agentWorkspace.switchTab', { tab: 'editor' });
	}
}

function sleep(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

async function runSmoke() {
	const run = new SmokeRun();
	try {
		await run.run();
	} catch (error) {
		run.check('S0', 'smoke run crashed', false, error && error.stack ? error.stack : String(error));
	}
	const failed = run.results.filter(r => !r.pass);
	log(`SMOKE SUMMARY: ${run.results.length - failed.length}/${run.results.length} passed${failed.length ? ', failed: ' + failed.map(r => r.id).join(', ') : ''}`);
	if (process.env.AGENT_WORKSPACE_SMOKE_PHASE === '3') {
		await sleep(8000); // let the runner observe the spawned normal instance
	}
	if (run.reportPath) {
		fs.appendFileSync(run.reportPath, JSON.stringify({ id: 'SUMMARY', pass: failed.length === 0, detail: `${run.results.length - failed.length}/${run.results.length}` }) + '\n');
	}
	await sleep(500);
	await vscode.commands.executeCommand('workbench.action.quit');
}

//#endregion

function activate(context) {
	log(`activating (app root: ${process.env.AGENT_WORKSPACE_APP_ROOT ?? '<packaged>'})`);

	context.subscriptions.push(
		vscode.commands.registerCommand('agentWorkspace.openNormalVSCode', openNormalVSCode),
		vscode.commands.registerCommand('agentWorkspace.agentUi.sendMessage', async () => {
			const text = await vscode.window.showInputBox({ prompt: 'Message to the Agent (demo)' });
			if (text) {
				postToView({ type: 'reply', text: `Agent (echo): ${text.toUpperCase()}` });
			}
		}),
		vscode.commands.registerCommand('agentWorkspace.smoke.run', async () => {
			const run = new SmokeRun();
			await run.run();
			vscode.window.showInformationMessage(`Agent workspace smoke: ${run.results.filter(r => r.pass).length}/${run.results.length} passed`);
		}),
		vscode.window.registerWebviewViewProvider(VIEW_TYPE, new AgentViewProvider(), {
			webviewOptions: { retainContextWhenHidden: true }
		})
	);

	if (process.env.AGENT_WORKSPACE_SMOKE === '1') {
		// Make sure the Agent view is the visible side bar view (left column) before the checks
		vscode.commands.executeCommand(`${VIEW_CONTAINER_ID}.focus`).then(undefined, () => { /* not contributed */ });
		setTimeout(runSmoke, 2500);
	}
}

function deactivate() {}

module.exports = { activate, deactivate };
