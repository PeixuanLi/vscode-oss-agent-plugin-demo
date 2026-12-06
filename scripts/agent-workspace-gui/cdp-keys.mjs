/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Usage: node cdp-keys.mjs <port> <json-array-of-{type,key,code,windowsVirtualKeyCode,modifiers}> <evalExpr>
const [port, keysJson, expr] = process.argv.slice(2);
const t = setTimeout(() => { console.error('timeout'); process.exit(2); }, 20000);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(x => x.type === 'page' && x.url.includes('workbench'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
let nextId = 1;
const send = (method, params) => new Promise((res) => {
	const id = nextId++;
	const handler = ev => { const m = JSON.parse(ev.data); if (m.id === id) { ws.removeEventListener('message', handler); res(m); } };
	ws.addEventListener('message', handler);
	ws.send(JSON.stringify({ id, method, params }));
});
await send('Runtime.evaluate', { expression: 'document.querySelector(".part.editor .editor-group-container .monaco-editor")?.focus(); window.focus(); true', returnByValue: true });
for (const k of JSON.parse(keysJson)) {
	await send('Input.dispatchKeyEvent', { type: k.type, key: k.key, code: k.code, windowsVirtualKeyCode: k.vk ?? 0, modifiers: k.mod ?? 0, text: k.text });
	await new Promise(r => setTimeout(r, 60));
}
await new Promise(r => setTimeout(r, 500));
const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
clearTimeout(t);
console.log(JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails ?? r, null, 1));
process.exit(0);
