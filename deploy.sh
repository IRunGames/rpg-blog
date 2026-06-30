#!/usr/bin/env bash
#
# Deploy the built site (dist/) to the web host over SSH with rsync
# (fast, incremental — only changed files are sent).
#
# Password (never printed):
#   1. SFTP_PW from the environment, else
#   2. SFTP_PW from .env.local (gitignored).
#   If SFTP_PW is set AND `sshpass` is installed, it's fed to ssh automatically.
#   Otherwise ssh just prompts you for the password in your terminal.
#
# Usage:
#   ./deploy.sh            # dry run — shows what WOULD change, uploads nothing
#   ./deploy.sh --live      # the real upload
#
# Config below is NOT secret; can also be overridden via env:
#   DEPLOY_HOST=... DEPLOY_USER=... DEPLOY_PATH=... ./deploy.sh --live

set -euo pipefail

# ---- config (non-secret) ----
HOST="${DEPLOY_HOST:-iad1-shared-b7-19.dreamhost.com}"
USER="${DEPLOY_USER:-rpgirungames_ftp}"
REMOTE_PATH="${DEPLOY_PATH:-/home/rpgirungames_ftp/rpg.irun.games}"
PORT="${DEPLOY_PORT:-22}"
# ------------------------------

DIR="$(cd "$(dirname "$0")" && pwd)"
LOCAL_DIR="$DIR/dist/"
ENV_FILE="$DIR/.env.local"

[ -d "$LOCAL_DIR" ] || { echo "No dist/ found. Run 'npm run build' first." >&2; exit 1; }

# Load .env.local into the environment (set -a auto-exports what it defines).
# Values with spaces/special chars must be quoted, e.g. SFTP_PW='p@ss word'.
if [ -z "${SFTP_PW:-}" ] && [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

# --delete makes the remote an exact mirror of dist/ (removes stale files).
# It only touches REMOTE_PATH — make sure that's this site's own root.
SSH="ssh -p $PORT -o StrictHostKeyChecking=accept-new"
RSYNC_OPTS=(-avz --delete --human-readable -e "$SSH")
if [ "${1:-}" != "--live" ]; then
  echo "DRY RUN (no changes). Re-run with --live to upload."
  RSYNC_OPTS+=(--dry-run)
fi

echo "Syncing dist/ -> $USER@$HOST:$REMOTE_PATH"

if [ -n "${SFTP_PW:-}" ] && command -v sshpass >/dev/null 2>&1; then
  # sshpass -e reads the password from SSHPASS, so it's never on the
  # command line / visible in the process list.
  SSHPASS="$SFTP_PW" sshpass -e rsync "${RSYNC_OPTS[@]}" "$LOCAL_DIR" "$USER@$HOST:$REMOTE_PATH"
else
  [ -n "${SFTP_PW:-}" ] || echo "(no SFTP_PW found — ssh will prompt for your password)"
  [ -n "${SFTP_PW:-}" ] && echo "(SFTP_PW found but sshpass not installed — ssh will prompt; run 'brew install hudochenkov/sshpass/sshpass' for passwordless)"
  rsync "${RSYNC_OPTS[@]}" "$LOCAL_DIR" "$USER@$HOST:$REMOTE_PATH"
fi
echo "Done."
