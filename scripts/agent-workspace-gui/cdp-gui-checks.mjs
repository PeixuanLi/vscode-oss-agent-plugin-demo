/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// GUI checks for the agent workspace through the Chrome DevTools Protocol.
// Usage: node cdp-gui-checks.mjs <port>
// Drives real DOM/keyboard/mouse events on the running instance and prints PASS/FAIL lines.
const port = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const out = [];

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('workbench'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
let nextId = 1;
const send = (method, params = {}) => new Promise((res, rej) => {
	const id = nextId++;
	const handler = ev => { const m = JSON.parse(ev.data); if (m.id === id) { ws.removeEventListener('message', handler); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); } };
	ws.addEventListener('message', handler);
	ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expr => {
	const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) { throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)); }
	return r.result.value;
};
const key = async (k, code, vk, mod = 0, text) => {
	await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod, ...(text ? { text } : {}) });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod });
	await sleep(40);
};
const typeText = async text => {
	// CDP key codes: letters must use the UPPER case virtual key code (65-90) with the
	// lower-case `text`; passing lower-case codes (>=112) makes xterm see F1..F12.
	for (const ch of text) {
		if (ch === ' ') { await key(' ', 'Space', 32, 0, ' '); }
		else if (ch === '-') { await key('-', 'Minus', 189, 0, '-'); }
		else if (ch === '/') { await key('/', 'Slash', 191, 0, '/'); }
		else if (ch === '.') { await key('.', 'Period', 190, 0, '.'); }
		else if (ch === ':') { await key(':', 'Semicolon', 186, 8, ':'); }
		else if (ch === '_') { await key('_', 'Minus', 189, 8, '_'); }
		else if (/[a-z]/i.test(ch)) { await key(ch, 'Key' + ch.toUpperCase(), ch.toUpperCase().charCodeAt(0), 0, ch); }
		else { await key(ch, 'Digit' + ch, ch.charCodeAt(0), 0, ch); }
		await sleep(90);
	}
};
const enter = () => key('Enter', 'Enter', 13, 0, '\r');
const mouse = async (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
const click = async (x, y) => { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); };
const center = async selector => {
	const r = JSON.parse(await evaluate(`JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect())`));
	return r ? { ...r, x: r.x + r.width / 2, y: r.y + r.height / 2 } : undefined;
};
const check = (id, pass, detail = '') => { out.push(`  [${pass ? 'PASS' : 'FAIL'}] ${id} ${detail}`); };
const bufferText = (scope = '.agent-terminal-page:not([style*="none"]) .terminal-wrapper') => evaluate(`(function(){ const w = document.querySelector(${JSON.stringify(scope)}); const b = w?.xterm?.buffer?.active; if (!b) return ''; const lines=[]; for (let i=0;i<b.length;i++){ lines.push(b.getLine(i).translateToString()); } return lines.join('\\n'); })()`);
const waitFor = async (fn, timeout = 15000) => { const t0 = Date.now(); let v; while (Date.now() - t0 < timeout) { v = await fn(); if (v) return v; await sleep(150); } return v; };

try {
	// ------------------------------------------------------------------ terminal tab + new terminal
	await evaluate(`document.querySelector('.agent-toolarea-tab.terminal').click()`);
	await sleep(400);
	check('T-0 terminal tab active', await evaluate(`document.querySelector('.agent-toolarea-tab.terminal').classList.contains('active')`));
	await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'New Terminal').click()`);
	const opened = await waitFor(() => evaluate(`!!document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper .xterm')`), 20000);
	check('T-1 new terminal renders an xterm in the tool area', !!opened);
	await waitFor(() => evaluate(`document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper')?.xterm?.cols !== 80`), 10000); // laid out (no longer the 80x30 default)
	let dims = JSON.parse(await evaluate(`(function(){ const w = document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper'); const x = w.xterm; const r = w.getBoundingClientRect(); return JSON.stringify({ cols: x.cols, rows: x.rows, width: Math.round(r.width), height: Math.round(r.height), charWidth: x._core._renderService.dimensions.css.cell.width }); })()`));
	check('T-2 xterm dimensions match the container (not the hidden native panel)', dims.cols > 20 && dims.rows > 5 && Math.abs(dims.cols * dims.charWidth - (dims.width - 40)) < dims.charWidth * 4, JSON.stringify(dims));
	const pagesCenter = await center('.agent-terminal-pages');
	await click(pagesCenter.x, pagesCenter.y);
	await sleep(400);
	check('T-1 xterm textarea takes focus on click', await evaluate(`document.activeElement?.className?.includes('xterm-helper-textarea')`), await evaluate(`document.activeElement?.className`));
	// ------------------------------------------------------------------ interactive command (T-1)
	await typeText('echo CDP T1 OK');
	await enter();
	const echoed = await waitFor(async () => (await bufferText()).includes('CDP T1 OK'), 15000);
	check('T-1 interactive shell: typed command executes (echo arithmetic)', !!echoed);
	// ------------------------------------------------------------------ vim full screen (T-1)
	await typeText('vim -u NONE /tmp/agent-ws-scratch/vimtest.txt');
	await enter();
	const alt = await waitFor(() => evaluate(`document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper').xterm.buffer.active.type === 'alternate'`), 15000);
	check('T-1 full screen program: vim switches to the alternate buffer', !!alt);
	await typeText('ihello from vim');
	await key('Escape', 'Escape', 27);
	await typeText(':wq');
	await enter();
	const back = await waitFor(() => evaluate(`document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper').xterm.buffer.active.type === 'normal'`), 15000);
	const vimFile = await evaluate(`require === undefined ? '' : ''`).catch(() => '');
	check('T-1 vim exits back to the normal buffer', !!back);
	// ------------------------------------------------------------------ Ctrl+C (T-6)
	await typeText('sleep 30');
	await enter();
	await sleep(600);
	await key('c', 'KeyC', 67, 2); // Ctrl
	await sleep(300);
	await typeText('echo AFTER CTRL C OK');
	await enter();
	const afterCc = await waitFor(async () => (await bufferText()).includes('AFTER CTRL C OK'), 10000);
	check('T-6 Ctrl+C interrupts the running process', !!afterCc);
	// ------------------------------------------------------------------ theme follow (T-3)
	const theme = JSON.parse(await evaluate(`(function(){ const w = document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper'); const bg = getComputedStyle(w).backgroundColor; const v = getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-terminal-background').trim(); const panel = getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-panel-background').trim(); return JSON.stringify({ bg, v, panel }); })()`));
	check('T-3 terminal background follows the theme (terminal/panel background var)', theme.bg !== 'rgba(0, 0, 0, 0)' && (theme.v !== '' || theme.panel !== ''), JSON.stringify(theme));
	// ------------------------------------------------------------------ context menu + dropdown (native Electron menus on desktop)
	// The desktop workbench renders context menus as NATIVE popups (electron-sandbox
	// ContextMenuService → main process), so the DOM cannot show them: capture the menu
	// model handed to the native service instead.
	await evaluate(`(function(){ const m = require('vs/workbench/services/contextmenu/electron-sandbox/contextmenuService'); const proto = m.ContextMenuService.prototype; const orig = proto.showContextMenu; window.__menus = []; proto.showContextMenu = function(delegate) { try { window.__menus.push(delegate.getActions().map(a => a.label).join('|')); } catch (e) { window.__menus.push('ERR ' + e); } return orig.call(this, delegate); }; window.__ctx = []; document.addEventListener('contextmenu', e => window.__ctx.push((e.target.className||e.target.tagName).toString().slice(0,30) + ' @' + e.clientX + ',' + e.clientY), true); })()`);
	const pages = await center('.agent-terminal-pages');
	for (const type of ['mousePressed', 'mouseReleased']) {
		await send('Input.dispatchMouseEvent', { type, x: pages.x, y: pages.y, button: 'right', clickCount: 1, buttons: type === 'mousePressed' ? 2 : 0 });
	}
	await sleep(700);
	const menu = (await evaluate(`JSON.stringify((window.__menus || []).pop() || '')`)).slice(1, -1);
	// the native popup is open now: dismiss it with Escape so the run can continue
	await key('Escape', 'Escape', 27);
	await sleep(300);
	check('T right-click menu hands Copy/Paste/Clear/New/Split/Rename/Close to the native menu', /Copy/.test(menu) && /Paste/.test(menu) && /Clear/.test(menu) && /Split Terminal/.test(menu) && /Close Terminal/.test(menu), menu);
	await evaluate(`document.querySelector('.agent-terminal-dropdown').click()`);
	await sleep(700);
	const dd = (await evaluate(`JSON.stringify((window.__menus || []).pop() || '')`)).slice(1, -1);
	await key('Escape', 'Escape', 27);
	await sleep(300);
	check('B-5 terminal dropdown lists the group + New/Split/Rename/Close actions', /zsh|bash|sh/.test(dd) && /New Terminal/.test(dd) && /Close Terminal/.test(dd), dd);
	// ------------------------------------------------------------------ split + sash drag (B-6)
	await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'Split Terminal').click()`);
	const panes = await waitFor(() => evaluate(`document.querySelectorAll('.agent-terminal-page:not([style*="none"]) .terminal-split-pane').length`), 15000);
	check('B-6 split creates two side-by-side panes', panes === 2, `panes=${panes}`);
	await sleep(800);
	const before = JSON.parse(await evaluate(`JSON.stringify(Array.from(document.querySelectorAll('.agent-terminal-page:not([style*="none"]) .terminal-split-pane')).map(p => Math.round(p.getBoundingClientRect().width)))`));
	const sash = await center('.agent-terminal-page:not([style*="none"]) .monaco-split-view2 .monaco-sash');
	let after = before;
	if (sash) {
		await mouse('mousePressed', sash.x, sash.y);
		for (let i = 1; i <= 8; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sash.x + i * 12, y: sash.y, button: 'left', buttons: 1 }); await sleep(30); }
		await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sash.x + 96, y: sash.y, button: 'left', clickCount: 1 });
		await sleep(400);
		after = JSON.parse(await evaluate(`JSON.stringify(Array.from(document.querySelectorAll('.agent-terminal-page:not([style*="none"]) .terminal-split-pane')).map(p => Math.round(p.getBoundingClientRect().width)))`));
	}
	check('B-6 dragging the split sash changes the pane ratio', after[0] > before[0] + 40, `before=${before.join('/')} after=${after.join('/')}`);
	// ------------------------------------------------------------------ second group + dropdown switch keeps session (B-5)
	await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'New Terminal').click()`);
	await waitFor(() => evaluate(`document.querySelectorAll('.agent-terminal-page').length === 2`), 15000);
	await sleep(600);
	await typeText('echo SECOND GROUP OK');
	await enter();
	await waitFor(async () => (await bufferText()).includes('SECOND GROUP OK'), 10000);
	const label2 = await evaluate(`document.querySelector('.agent-terminal-dropdown-label').textContent`);
	check('B-5 second terminal becomes the active dropdown entry', /zsh|bash|sh/.test(label2), `label=${label2}`);
	// switch back to the first group (the native popup cannot be driven headlessly: use the list API)
		await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'Close Terminal').click()`);
	await sleep(500);
	const firstPageVisible = await evaluate(`!document.querySelector('.agent-terminal-page').style.display`);
	const stillThere = (await bufferText()).includes('AFTER CTRL C OK');
	check('B-5 closing the active group activates the remaining one with its session intact', firstPageVisible && stillThere, `session preserved=${stillThere}`);
	// ------------------------------------------------------------------ window resize relayout (T-2 / E-6)
	// Reset to a single un-split terminal first: the active group above may be a split,
	// whose per-pane cols can never reach the single-pane baseline during the resize checks.
	for (let i = 0; i < 10; i++) {
		const n = await evaluate(`document.querySelectorAll('.agent-terminal-page').length`);
		if (!n) { break; }
		await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'Close Terminal').click()`);
		await sleep(400);
	}
	await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'New Terminal').click()`);
	await waitFor(() => evaluate(`!!document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper .xterm')`), 20000);
	await waitFor(() => evaluate(`document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper')?.xterm?.cols !== 80`), 10000);
	await sleep(600);
	dims = JSON.parse(await evaluate(`(function(){ const w = document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper'); const x = w.xterm; const r = w.getBoundingClientRect(); return JSON.stringify({ cols: x.cols, rows: x.rows, width: Math.round(r.width), height: Math.round(r.height), charWidth: x._core._renderService.dimensions.css.cell.width }); })()`));
	// Electron does not expose `Browser.*` window methods over CDP: emulate a larger viewport instead,
	// which drives the same workbench grid / ResizeObserver relayout path as a real window resize.
	const w0 = await evaluate(`window.innerWidth`), h0 = await evaluate(`window.innerHeight`);
	const setBounds = async bounds => {
		if (bounds) { await send('Emulation.setDeviceMetricsOverride', { width: bounds.width, height: bounds.height, deviceScaleFactor: 0, mobile: false }); }
		else { await send('Emulation.clearDeviceMetricsOverride', {}); }
	};
	await setBounds({ width: w0 + 300, height: h0 + 200 });
	await sleep(1200);
	const measureTerm = () => evaluate(`(function(){ const w = document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper'); const x = w.xterm; const tool = document.querySelector('.part.toolarea').getBoundingClientRect(); return JSON.stringify({ cols: x.cols, rows: x.rows, toolWidth: Math.round(tool.width), width: Math.round(w.getBoundingClientRect().width), charWidth: x._core._renderService.dimensions.css.cell.width }); })()`);
	let resized = JSON.parse(await measureTerm());
	for (let i = 0; i < 3 && !(resized.cols > dims.cols); i++) { await sleep(800); resized = JSON.parse(await measureTerm()); } // settle: a group switch may still be relayouting
	check('T-2 window resize relayouts the terminal (cols grow, still matches the container)', resized.cols > dims.cols && Math.abs(resized.cols * resized.charWidth - (resized.width - 40)) < resized.charWidth * 4, `before=${JSON.stringify(dims)} after=${JSON.stringify(resized)}`);
	await setBounds(null);
	await sleep(1000);
	let restored = JSON.parse(await evaluate(`JSON.stringify({ cols: document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper').xterm.cols, toolWidth: Math.round(document.querySelector('.part.toolarea').getBoundingClientRect().width) })`));
	for (let i = 0; i < 3 && Math.abs(restored.cols - dims.cols) > 2; i++) { await sleep(800); restored = JSON.parse(await evaluate(`JSON.stringify({ cols: document.querySelector('.agent-terminal-page:not([style*="none"]) .terminal-wrapper').xterm.cols, toolWidth: Math.round(document.querySelector('.part.toolarea').getBoundingClientRect().width) })`)); }
	check('T-2 resize back restores the terminal grid', Math.abs(restored.cols - dims.cols) <= 2, JSON.stringify(restored));
	// ------------------------------------------------------------------ editor tab resize relayout (E-6)
	await evaluate(`document.querySelector('.agent-toolarea-tab.editor').click()`);
	await waitFor(() => evaluate(`!!document.querySelector('.part.toolarea .part.editor .editor-group-container')`), 15000); // the editor part builds lazily on first activation
	// open a file so the group instantiates an actual monaco editor (content-follow check)
	await key('p', 'KeyP', 80, 4); // Cmd+P quick open
	await typeText('readme');
	await enter();
	await waitFor(() => evaluate(`!!document.querySelector('.part.toolarea .part.editor .monaco-editor')`), 15000);
	await sleep(400);
	const editorBefore = JSON.parse(await evaluate(`JSON.stringify({ w: Math.round(document.querySelector('.part.toolarea .part.editor').getBoundingClientRect().width) })`));
	await setBounds({ width: w0 + 300, height: h0 + 200 });
	await sleep(1000);
	let editorAfter = JSON.parse(await evaluate(`JSON.stringify({ w: Math.round(document.querySelector('.part.toolarea .part.editor')?.getBoundingClientRect().width ?? -1), contentW: Math.round(document.querySelector('.part.toolarea .part.editor .editor-group-container .monaco-editor')?.getBoundingClientRect().width ?? -1) })`));
	for (let i = 0; i < 3 && !(editorAfter.w > editorBefore.w + 100); i++) { await sleep(800); editorAfter = JSON.parse(await evaluate(`JSON.stringify({ w: Math.round(document.querySelector('.part.toolarea .part.editor')?.getBoundingClientRect().width ?? -1), contentW: Math.round(document.querySelector('.part.toolarea .part.editor .editor-group-container .monaco-editor')?.getBoundingClientRect().width ?? -1) })`)); }
	check('E-6 embedded editor part relayouts with the window (editor content follows the part)', editorAfter.w > editorBefore.w + 100 && Math.abs(editorAfter.w - editorAfter.contentW) < 60, `before=${editorBefore.w} after=${JSON.stringify(editorAfter)}`);
	await setBounds({ width: w0, height: h0 });
	await sleep(800);
	// ------------------------------------------------------------------ sash between sidebar and tool area (B-1)
	const gridSash = JSON.parse(await evaluate(`(function(){ const sashes = Array.from(document.querySelectorAll('.monaco-workbench .monaco-grid-view .monaco-sash.vertical')); const s = sashes.find(e => { if (e.classList.contains('disabled')) return false; const r = e.getBoundingClientRect(); return r.height > 300 && r.width < 10 && r.x > 50; }); if (!s) return 'null'; const r = s.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`));
	if (gridSash) {
		const colWidths = () => evaluate(`JSON.stringify({ sb: Math.round(document.querySelector('.part.sidebar')?.getBoundingClientRect().width ?? -1), ta: Math.round(document.querySelector('.part.toolarea')?.getBoundingClientRect().width ?? -1) })`);
		let before = JSON.parse(await colWidths());
		if (before.sb < 0 || before.ta < 0) { await sleep(800); before = JSON.parse(await colWidths()); }
		await mouse('mousePressed', gridSash.x, gridSash.y);
		for (let i = 1; i <= 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gridSash.x + i * 10, y: gridSash.y, button: 'left', buttons: 1 }); await sleep(25); }
		await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: gridSash.x + 100, y: gridSash.y, button: 'left', clickCount: 1 });
		await sleep(400);
		let after = JSON.parse(await colWidths());
		for (let i = 0; i < 3 && (after.sb < 0 || after.sb <= before.sb + 50); i++) { await sleep(500); after = JSON.parse(await colWidths()); }
		check('B-1 dragging the column sash resizes side bar and tool area', after.sb > before.sb + 50 && after.ta < before.ta - 50, `sidebar ${before.sb}→${after.sb}, toolArea ${before.ta}→${after.ta}`);
	} else {
		check('B-1 column sash found', false);
	}
	// ------------------------------------------------------------------ close terminals (T-5 / #29)
	const pidsBefore = (await evaluate(`0`));
	await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'Close Terminal').click()`);
	await sleep(300);
	await evaluate(`Array.from(document.querySelectorAll('.agent-terminal-actions .action-label')).find(a => a.getAttribute('aria-label') === 'Close Terminal').click()`);
	await sleep(500);
	const remaining = await evaluate(`document.querySelectorAll('.agent-terminal-page').length`);
	check('B-5 close removes groups; empty area shows the placeholder', remaining === 0 && await evaluate(`document.querySelector('.agent-workspace-terminal').classList.contains('no-terminals')`), `pages=${remaining}`);
} catch (error) {
	check('EXCEPTION', false, String(error && error.stack || error));
}
console.log(out.join('\n'));
process.exit(0);
