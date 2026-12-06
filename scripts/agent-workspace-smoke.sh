#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Agent workspace smoke test (self-verification of requirements v4.0)
#
#   scripts/agent-workspace-smoke.sh [workspace-folder]
#
# Launches the agent workspace twice with an isolated throw-away profile:
#   phase 1: layout / three states / editor + terminal API / tab switching / hidden
#            keeps alive / keybindings / configuration  (then quits itself)
#   phase 2: fresh process on the same profile → layout memory (width / tab / mode)
# The Agent extension (agent-extension/agent-ui) drives the checks through the
# `agentWorkspace.*` commands and `vscode.agentWorkspace` events and writes a
# JSON-lines report; this script prints the summary and exits non-zero on failure.
#
# Environment: AGENT_WORKSPACE_DEV=1 forces the dev build; see agent-workspace.sh.
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKSPACE="${1:-$ROOT}"
export AGENT_WORKSPACE_HOME="${AGENT_WORKSPACE_SMOKE_HOME:-/tmp/agent-workspace-smoke}"
REPORT="$AGENT_WORKSPACE_HOME/report.jsonl"
mkdir -p "$AGENT_WORKSPACE_HOME"
rm -f "$REPORT" "$REPORT.phase1" "$REPORT.phase2"

run_phase() {
	local phase="$1"
	local started="$(date +%s)"
	echo "--- phase $phase: launching agent workspace on $WORKSPACE ---"
	AGENT_WORKSPACE_SMOKE=1 \
	AGENT_WORKSPACE_SMOKE_PHASE="$phase" \
	AGENT_WORKSPACE_SMOKE_REPORT="$REPORT" \
	"$ROOT/scripts/agent-workspace.sh" "$WORKSPACE" >"$AGENT_WORKSPACE_HOME/phase$phase.log" 2>&1 || true
	local elapsed=$(( $(date +%s) - started ))
	echo "    exited after ${elapsed}s (log: $AGENT_WORKSPACE_HOME/phase$phase.log)"
	if [ "$phase" = "1" ]; then
		cp "$REPORT" "$REPORT.phase1" 2>/dev/null || true
	else
		cp "$REPORT" "$REPORT.phase2" 2>/dev/null || true
	fi
}

run_phase 1
run_phase 2

# --- phase 3: "open normal VS Code" icon → second instance without the flag (B-10) ---
echo "--- phase 3: agentWorkspace.openNormalVSCode spawns a normal instance ---"
NORMAL_DIR="$AGENT_WORKSPACE_HOME/normal-user-data"
# pgrep exits 1 when nothing matches: keep `set -e -o pipefail` happy
BEFORE="$( (pgrep -f "user-data-dir=$NORMAL_DIR" || true) | wc -l | tr -d ' ')"
AGENT_WORKSPACE_SMOKE=1 \
AGENT_WORKSPACE_SMOKE_PHASE=3 \
AGENT_WORKSPACE_SMOKE_REPORT="$REPORT.phase3" \
"$ROOT/scripts/agent-workspace.sh" "$WORKSPACE" >"$AGENT_WORKSPACE_HOME/phase3.log" 2>&1 || true
sleep 12
AFTER="$( (pgrep -f "user-data-dir=$NORMAL_DIR" || true) | wc -l | tr -d ' ')"
echo "{\"id\":\"S10.1\",\"title\":\"openNormalVSCode spawns a second instance (normal user-data dir)\",\"pass\":$([ "$AFTER" -gt "$BEFORE" ] && echo true || echo false),\"detail\":\"processes before=$BEFORE after=$AFTER\"}" >> "$REPORT.phase3"
# The normal instance stays open (that is the point); close it for the automated run
pkill -f "user-data-dir=$NORMAL_DIR" 2>/dev/null || true
echo "    normal instance processes: before=$BEFORE after=$AFTER"

echo
echo "=== smoke report ==="
python3 - "$REPORT.phase1" "$REPORT.phase2" "$REPORT.phase3" <<'EOF2'
import json, os, sys
passed = failed = 0
for path in sys.argv[1:]:
	if not os.path.exists(path):
		continue
	print(f"--- {os.path.basename(path)} ---")
	for line in open(path, encoding='utf-8'):
		line = line.strip()
		if not line:
			continue
		try:
			r = json.loads(line)
		except Exception:
			continue
		status = 'PASS' if r['pass'] else 'FAIL'
		if r.get('id') == 'SUMMARY':
			print(f"  [{status}] phase summary: {r['detail']}")
			continue
		if r['pass']:
			passed += 1
		else:
			failed += 1
		detail = r.get('detail') or ''
		detail = detail if len(detail) < 160 else detail[:157] + '...'
		print(f"  [{status}] {r.get('id')}: {r.get('title', '')[:80]}" + (f"  -- {detail}" if detail else ''))
print(f"\n  total: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
EOF2
