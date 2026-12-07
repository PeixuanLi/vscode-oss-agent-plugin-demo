#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Agent workspace launcher (requirements v4.0, section 3.1)
#
#   scripts/agent-workspace.sh [path-to-open ...]
#
#  - one command start (`--agent-workspace`)
#  - fully isolated from the daily VS Code: own user-data / extensions / logs dirs
#    (AGENT_WORKSPACE_HOME, default ~/.agent-workspace), can run side by side
#  - clean startup: the isolated profile gets workbench.startupEditor=none,
#    update.mode=none, ... on first launch
#  - version lock: runs this checkout (packaged app if present, else out/ via the
#    dev Electron); never upgrades
#
# Environment:
#   AGENT_WORKSPACE_HOME   root of the isolated dirs (default ~/.agent-workspace)
#   AGENT_WORKSPACE_DEV=1  force the dev build (out/ + node_modules/electron)
#   AGENT_WORKSPACE_SMOKE=1  run the smoke driver of the Agent extension and quit
#   AGENT_WORKSPACE_SMOKE_REPORT=<file>  smoke report path (JSON lines)
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGENT_HOME="${AGENT_WORKSPACE_HOME:-$HOME/.agent-workspace}"
USER_DATA_DIR="$AGENT_HOME/user-data"
EXTENSIONS_DIR="$AGENT_HOME/extensions"
LOG_DIR="$AGENT_HOME/logs"
NORMAL_USER_DATA_DIR="$AGENT_HOME/normal-user-data"   # for "open normal VS Code"
mkdir -p "$USER_DATA_DIR" "$EXTENSIONS_DIR" "$LOG_DIR" "$NORMAL_USER_DATA_DIR"

# --- Clean startup settings for the isolated profile (only when absent) -------------
SETTINGS="$USER_DATA_DIR/User/settings.json"
if [ ! -f "$SETTINGS" ]; then
	mkdir -p "$(dirname "$SETTINGS")"
	cat > "$SETTINGS" <<'EOF'
{
	// Agent workspace isolated profile: no welcome page, no update prompts, no tips.
	"workbench.startupEditor": "none",
	"update.mode": "none",
	"extensions.autoUpdate": false,
	"extensions.autoCheckUpdates": false,
	"extensions.ignoreRecommendations": true,
	"workbench.tips.enabled": false,
	"telemetry.telemetryLevel": "off",
	"window.menuBarVisibility": "classic",
	"workbench.editor.restorePreviousSession": false
}
EOF
fi

# --- Install / refresh the sample Agent extension (copy: the extension scanner -----
# --- ignores symlinked folders)                                                    -----
AGENT_EXT_SRC="$ROOT/agent-extension/agent-ui"
if [ -d "$AGENT_EXT_SRC" ]; then
	EXT_DIR="$EXTENSIONS_DIR/agent-workspace.agent-ui"
	rm -rf "$EXT_DIR"
	mkdir -p "$EXT_DIR"
	cp -R "$AGENT_EXT_SRC/." "$EXT_DIR/"
fi

# --- Pick the binary: packaged app (preferred) or the dev build ----------------------
PACKAGED_APP="$ROOT/../VSCode-darwin-arm64/Code - OSS.app"
DEV_ELECTRON="$ROOT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
if [ -z "${AGENT_WORKSPACE_DEV:-}" ] && [ -x "$PACKAGED_APP/Contents/MacOS/Electron" ]; then
	APP_ROOT="$PACKAGED_APP/Contents/Resources/app"
	BIN="$PACKAGED_APP/Contents/MacOS/Electron"
	APP_ARGS=()
else
	if [ ! -x "$DEV_ELECTRON" ]; then
		echo "agent-workspace: no packaged app at $PACKAGED_APP and no dev Electron at $DEV_ELECTRON" >&2
		echo "  build one: yarn gulp vscode-darwin-arm64   (or run 'yarn compile' and use the dev Electron)" >&2
		exit 1
	fi
	if [ ! -f "$ROOT/out/vs/workbench/workbench.desktop.main.js" ]; then
		echo "agent-workspace: out/ is not compiled, run 'yarn compile' first" >&2
		exit 1
	fi
	APP_ROOT="$ROOT"
	BIN="$DEV_ELECTRON"
	APP_ARGS=("$ROOT")
	# Dev mode markers (mirrors scripts/code.sh): without VSCODE_DEV the non-dev
	# workbench.html is served and the renderer cannot bootstrap from out/.
	export VSCODE_DEV=1
	export VSCODE_CLI=1
	export NODE_ENV=development
fi

# Handed to the Agent extension (ext host inherits the env): how to spawn a normal instance.
export AGENT_WORKSPACE_APP_ROOT="$APP_ROOT"
export AGENT_WORKSPACE_NORMAL_USER_DATA="$NORMAL_USER_DATA_DIR"
export AGENT_WORKSPACE_NORMAL_EXTENSIONS="$AGENT_HOME/normal-extensions"
mkdir -p "$AGENT_WORKSPACE_NORMAL_EXTENSIONS"

SESSION_TAG="$(date +%Y%m%dT%H%M%S)"
echo "agent-workspace: $BIN"
echo "  user-data   : $USER_DATA_DIR"
echo "  extensions  : $EXTENSIONS_DIR"
echo "  logs        : $LOG_DIR (renderer/extension host logs under <user-data>/logs/)"

# `${arr[@]+"${arr[@]}"}` is the bash-3.2-safe empty-array expansion (macOS's
# system bash errors on `"${APP_ARGS[@]}"` with `set -u` when the array is empty,
# i.e. whenever the packaged app is used).
exec "$BIN" ${APP_ARGS[@]+"${APP_ARGS[@]}"} \
	--user-data-dir="$USER_DATA_DIR" \
	--extensions-dir="$EXTENSIONS_DIR" \
	--skip-welcome --skip-release-notes --disable-workspace-trust \
	--agent-workspace \
	"$@"
