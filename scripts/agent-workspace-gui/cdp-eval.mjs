/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
const [port, expr] = process.argv.slice(2);
const t = setTimeout(() => { console.error('timeout'); process.exit(2); }, 15000);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(x => x.type === 'page' && x.url.includes('workbench'));
if (!page) { console.error('no page target', targets.map(x => x.url)); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = e => rej(new Error('ws error')); });
const id = 1;
const result = await new Promise((res) => {
	ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id === id) res(m); });
	ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
});
clearTimeout(t);
console.log(JSON.stringify(result.result?.result?.value ?? result.result?.exceptionDetails ?? result, null, 1));
process.exit(0);
