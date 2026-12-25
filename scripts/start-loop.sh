#!/usr/bin/env bash
# ─── MATS Start Loop ───
# v2.0.206: Wrapper for `npm start` that auto-restarts on crash (exit 137 = OOM).
# On 8GB Macs, the full trading system can get SIGKILL'd by macOS jetsam
# during peak memory (embeddings + WebSockets + trading engine all loaded).
# This wrapper detects the crash and restarts automatically, like engineer-loop.sh
# but without System Engineer enabled.
#
# Flow:
#   1. Start tsx src/index.ts (no SYSTEM_ENGINEER_ENABLED)
#   2. If crash (exit code != 0) → wait 5s → restart
#   3. If normal exit (exit code 0) → stop
#
# Use `npm run engineer` for autonomous code repair mode.

set -uo pipefail
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"

# v2.0.216: Auto git pull — only when on clean main branch so local feature branches are untouched.
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")"
if [ "$CURRENT_BRANCH" = "main" ] && [ -z "$(git status --porcelain 2>/dev/null)" ]; then
  echo "[start-loop] Checking for updates on main..."
  git fetch origin >/dev/null 2>&1 || true
  LOCAL_HASH=$(git rev-parse HEAD)
  REMOTE_HASH=$(git rev-parse origin/main 2>/dev/null || echo "")
  if [ -n "$REMOTE_HASH" ] && [ "$LOCAL_HASH" != "$REMOTE_HASH" ]; then
    echo "[start-loop] Update available: $LOCAL_HASH → $REMOTE_HASH"
    git pull --ff-only origin main 2>&1 | head -20
  else
    echo "[start-loop] Already up to date ($LOCAL_HASH)."
  fi
else
  echo "[start-loop] Skipping auto git pull (branch=${CURRENT_BRANCH:-unknown})."
fi

# Ensure built React UI exists so auto-opened dashboard renders immediately.
if [ ! -f "ui/dist/index.html" ]; then
  echo "[start-loop] Building dashboard UI (ui/dist missing)..."
  npm run build:ui || echo "[start-loop] Warning: UI build failed — starting API server anyway."
fi

echo "[start-loop] Starting MATS (no System Engineer)..."
echo "[start-loop] Press Ctrl+C to stop."

FIRST_START=1
while true; do
  if [ "$FIRST_START" -eq 1 ]; then
    FIRST_START=0
    MATS_AUTO_OPEN_BROWSER="${MATS_AUTO_OPEN_BROWSER:-1}" npx tsx src/index.ts
  else
    MATS_AUTO_OPEN_BROWSER=0 npx tsx src/index.ts
  fi
  EXIT_CODE=$?

  if [ "$EXIT_CODE" -eq 0 ]; then
    echo "[start-loop] Process exited normally — stopping."
    break
  else
    echo "[start-loop] Process crashed (exit code $EXIT_CODE) — restarting in 5s..."
    sleep 5
    continue
  fi
done