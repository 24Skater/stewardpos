#!/bin/sh
# Prints "changed=true" or "changed=false": did the range BASE..HEAD touch a
# dependency manifest or lockfile? Usage: deps-changed.sh <base-sha>
# An empty, all-zero, unknown or unreadable base (new branch, force push) counts
# as changed, so the audit runs rather than being skipped by mistake.
base="$1"

if [ -z "$base" ] || [ -z "$(printf '%s' "$base" | tr -d 0)" ]; then
  echo "changed=true"
  echo "no usable base, audit will run" >&2
  exit 0
fi

if ! git cat-file -e "$base^{commit}" 2>/dev/null; then
  echo "changed=true"
  echo "base $base not found in clone, audit will run" >&2
  exit 0
fi

if ! files=$(git diff --name-only "$base" HEAD); then
  echo "changed=true"
  exit 0
fi

if printf '%s\n' "$files" | grep -Eq '^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|backend/package\.json|backend/package-lock\.json)$'; then
  echo "changed=true"
else
  echo "changed=false"
fi
