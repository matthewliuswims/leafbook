#!/usr/bin/env bash
# Start a task in its own sibling worktree with a branch and draft PR.
set -euo pipefail

cd "${LEAFBOOK_ROOT:-.}"
command -v gh >/dev/null || { echo "Install and sign in to GitHub CLI first." >&2; exit 1; }
git remote get-url origin >/dev/null
main_root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
slug=${1:-sess-$(date +%s)-$$}
if ! [[ $slug =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  echo "error: name must use a-z, 0-9, and -." >&2
  exit 1
fi
wt="$(dirname "$main_root")/$(basename "$main_root")-$slug"
if [ -e "$wt" ]; then
  echo "error: $wt already exists; pick a different name." >&2
  exit 1
fi

git -C "$main_root" fetch -q origin main
git -C "$main_root" worktree add -q -b "$slug" "$wt" origin/main
cd "$wt"
# Install before the first commit: a notes repo's commit and push hooks run
# the locally installed leafbook, which a new worktree does not have yet.
if [ -f package.json ]; then
  npm install --no-audit --no-fund
fi
echo "Worktree ready at $wt"
git commit --allow-empty -q -m "Bootstrap worktree $slug"
git push -q -u origin "$slug"
gh pr create --draft --base main --head "$slug" \
  --title "Worktree $slug" --body "Draft. Description to follow."
printf 'From the worktree, run npx leafbook preview.\n'
