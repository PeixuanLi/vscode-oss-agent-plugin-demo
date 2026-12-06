#!/usr/bin/env bash
# Usage: scripts/agent-workspace-gui/editor-flow.sh <port> <editorContainerSelector>
# Drives the editor keyboard flows through the Chrome DevTools Protocol (see README.md).
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE="${CDP_NODE:-node}"   # needs a Node with global WebSocket/fetch (>= 22)
# Drives the real keyboard flows of a VS Code editor through CDP:
#   Cmd+P quick open → open README.md → type → dirty marker → Cmd+S → clean → Cmd+F → Cmd+Shift+P
PORT="$1"; SCOPE="$2"
KEYS='[{"type":"keyDown","key":"p","code":"KeyP","vk":80,"mod":4},{"type":"keyUp","key":"p","code":"KeyP","vk":80,"mod":4}]'
eval_cdp() { timeout 40 "$NODE" "$ROOT/scripts/agent-workspace-gui/cdp-eval.mjs" "$PORT" "$1"; }
keys() { timeout 40 "$NODE" "$ROOT/scripts/agent-workspace-gui/cdp-keys.mjs" "$PORT" "$1" "$2"; }
echo "scope: $SCOPE"
keys '[{"type":"keyDown","key":"Escape","code":"Escape","vk":27},{"type":"keyUp","key":"Escape","code":"Escape","vk":27}]' "'escaped'"
echo -n "E-quick-open: "; keys "$KEYS" "JSON.stringify({ quickInput: getComputedStyle(document.querySelector('.quick-input-widget')).display !== 'none' })"
# type "readme" into quick open (letter keys with text), wait for the filtered list, Enter
TYPE_README='[{"type":"keyDown","key":"r","code":"KeyR","vk":82,"text":"r"},{"type":"keyUp","key":"r","code":"KeyR","vk":82},{"type":"keyDown","key":"e","code":"KeyE","vk":69,"text":"e"},{"type":"keyUp","key":"e","code":"KeyE","vk":69},{"type":"keyDown","key":"a","code":"KeyA","vk":65,"text":"a"},{"type":"keyUp","key":"a","code":"KeyA","vk":65},{"type":"keyDown","key":"d","code":"KeyD","vk":68,"text":"d"},{"type":"keyUp","key":"d","code":"KeyD","vk":68},{"type":"keyDown","key":"m","code":"KeyM","vk":77,"text":"m"},{"type":"keyUp","key":"m","code":"KeyM","vk":77},{"type":"keyDown","key":"e","code":"KeyE","vk":69,"text":"e"},{"type":"keyUp","key":"e","code":"KeyE","vk":69}]'
echo -n "E-quick-open-filter: "; keys "$TYPE_README" "JSON.stringify({ value: document.querySelector('.quick-input-widget .quick-input-box input')?.value, rows: Array.from(document.querySelectorAll('.quick-input-widget .monaco-list-row')).slice(0,3).map(r => r.textContent.trim().slice(0,40)) })"
sleep 1
echo -n "E-open-file: "; keys '[{"type":"keyDown","key":"Enter","code":"Enter","vk":13},{"type":"keyUp","key":"Enter","code":"Enter","vk":13}]' "(function(){ const tabs = Array.from(document.querySelectorAll('$SCOPE .editor-group-container .tab .label-name')).map(e => e.textContent); return JSON.stringify({ tabs, editor: !!document.querySelector('$SCOPE .monaco-editor') }); })()"
# Focus the editor text and type
sleep 1.5
echo -n "E-focus+type: "; keys '[{"type":"keyDown","key":"F24","code":"F24","vk":135},{"type":"keyUp","key":"F24","code":"F24","vk":135}]' "(function(){ const el = document.querySelector('$SCOPE .monaco-editor .view-lines'); el.focus(); return 'focused ' + (document.activeElement.className||'').slice(0,30); })()"
sleep 0.3
timeout 40 node "$ROOT/scripts/agent-workspace-gui/cdp-keys.mjs" "$PORT" '[{"type":"keyDown","key":"a","code":"KeyA","vk":65,"text":"a"},{"type":"keyUp","key":"a","code":"KeyA","vk":65}]' "(function(){ const tab = document.querySelector('$SCOPE .editor-group-container .tab.active'); return JSON.stringify({ dirty: tab?.classList.contains('dirty'), tabClass: tab?.className }); })()"
sleep 0.5
echo -n "E-save: "; keys '[{"type":"keyDown","key":"s","code":"KeyS","vk":83,"mod":4},{"type":"keyUp","key":"s","code":"KeyS","vk":83,"mod":4}]' "(function(){ const tab = document.querySelector('$SCOPE .editor-group-container .tab.active'); return JSON.stringify({ dirtyAfterSave: tab?.classList.contains('dirty') }); })()"
sleep 0.5
echo -n "E-save-file-content: "; cat /tmp/agent-ws-scratch/README.md
echo -n "E-find: "; keys '[{"type":"keyDown","key":"f","code":"KeyF","vk":70,"mod":4},{"type":"keyUp","key":"f","code":"KeyF","vk":70,"mod":4}]' "JSON.stringify({ findVisible: !!document.querySelector('$SCOPE .find-widget') && getComputedStyle(document.querySelector('$SCOPE .find-widget')).display !== 'none', findInputFocused: document.activeElement?.className?.includes('monaco-inputbox') })"
keys '[{"type":"keyDown","key":"Escape","code":"Escape","vk":27},{"type":"keyUp","key":"Escape","code":"Escape","vk":27}]' "'escaped'"
echo -n "E-palette: "; keys '[{"type":"keyDown","key":"P","code":"KeyP","vk":80,"mod":12},{"type":"keyUp","key":"P","code":"KeyP","vk":80,"mod":12}]' "JSON.stringify({ palette: getComputedStyle(document.querySelector('.quick-input-widget')).display !== 'none' })"
keys '[{"type":"keyDown","key":"Escape","code":"Escape","vk":27},{"type":"keyUp","key":"Escape","code":"Escape","vk":27}]' "'escaped'"
