# Agent workspace GUI checks (Chrome DevTools Protocol)

Drives real keyboard / mouse input against a running instance started with
`--remote-debugging-port=<port>` and asserts on the live DOM. Needs a Node with global
`fetch`/`WebSocket` (Node ≥ 22; the repo's own Node 18 is not enough — use the system node).

```bash
# 1. start an instance with a debugging port (see ../agent-workspace.sh)
AGENT_WORKSPACE_DEV=1 AGENT_WORKSPACE_HOME=/tmp/aw scripts/agent-workspace.sh /tmp/scratch \
	--remote-debugging-port=9335

# 2. editor keyboard flow in the tool area editor (normal instance: scope '.part.editor')
node scripts/agent-workspace-gui/editor-flow.sh 9335 '.part.toolarea .part.editor'

# 3. terminal / dropdown / split sash / resize relayout / column sash checks
node scripts/agent-workspace-gui/cdp-gui-checks.mjs 9335
```

| File | Purpose |
|---|---|
| `cdp-eval.mjs` | one-shot `Runtime.evaluate` helper (`node cdp-eval.mjs <port> <expr>`) |
| `cdp-keys.mjs` | focus + dispatch a JSON array of key events, then evaluate |
| `editor-flow.sh` | Cmd+P quick open → open file → type → dirty → Cmd+S → Cmd+F → palette |
| `cdp-gui-checks.mjs` | terminal T-1/T-2/T-3/T-6, native menu model, dropdown, split + sash drag, viewport relayout, column sash, close |

Notes for whoever maintains these:
- Type letters with the UPPER-CASE virtual key code (65–90); lower-case codes 112–123 are F1–F12 for xterm.
- Action bar buttons are icon-only: locate them by `aria-label`, not text content.
- Context menus / dropdowns are native Electron popups on desktop (not in the DOM): the script hooks
  `ContextMenuService.showContextMenu` to capture the menu model instead.
- Electron does not expose `Browser.setWindowBounds` over CDP: window resize is emulated with
  `Emulation.setDeviceMetricsOverride`.
- `cdp-gui-checks.mjs` uses the scratch folder `/tmp/agent-ws-scratch` for the vim write check.
- After an `Emulation.setDeviceMetricsOverride` cycle the first following drag may no-op for
  ~0.5s (the override really resizes the Electron window): the script re-measures with retries.
- The column-sash check must skip the disabled edge sash (`x ≈ 0`): select `!disabled && x > 50`.
