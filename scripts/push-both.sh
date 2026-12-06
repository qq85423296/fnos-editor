#!/bin/bash
# Push to both GitHub (origin) and Gitee remotes.
# Usage: bash scripts/push-both.sh [main|tag-name|all]
set -euo pipefail

SSH_KEY="$(cd ~ && pwd)/.ssh/id_ed25519"
export GIT_SSH_COMMAND="ssh -i $SSH_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=$(cd ~ && pwd)/.ssh/known_hosts"

TARGET="${1:-main}"

push_to() {
  local remote="$1" ref="$2"
  echo "  → $remote $ref"
  git push "$remote" "$ref" 2>&1 | grep -E '^[a-f0-9]|new tag|->' | head -3 || true
}

case "$TARGET" in
  all)
    echo "推送 main + 所有 tag 到双平台…"
    for remote in origin gitee; do
      push_to "$remote" main
      git push "$remote" --tags 2>&1 | grep 'new tag' | head -5 || true
    done
    ;;
  main)
    echo "推送 main 到双平台…"
    for remote in origin gitee; do push_to "$remote" main; done
    ;;
  v*)
    echo "推送 tag $TARGET 到双平台…"
    for remote in origin gitee; do push_to "$remote" "$TARGET"; done
    ;;
  *)
    echo "用法: $0 [main|tag名|all]" >&2
    exit 1
    ;;
esac
echo "✓ 双平台推送完成"
