#!/usr/bin/env bash
# dsh-chat-width build script (plugin production line).
#
# Pure-JS plugin: there is no src/ → lib/ compile step — the script validates
# both bundle halves and emits the npm pack tgz that `dsh plugin add` and
# dev_release_plugin consume. DSH_CHECKOUT is accepted for convention parity
# with compiled plugins, but is not required here.
#
# Deps: bash, node, npm on PATH.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Optional DSH checkout (used only when a src/ → lib/ compile exists; absent here).
if [[ -n "${DSH_CHECKOUT:-}" && ! -d "$DSH_CHECKOUT" ]]; then
  echo "warn: DSH_CHECKOUT=${DSH_CHECKOUT} does not exist; continuing without it" >&2
fi

# Gate: every shipped bundle asset must be present.
for file in package.json lib/index.js lib/client.js cordis.patch.yml; do
  [[ -f "$file" ]] || { echo "fatal: missing $file" >&2; exit 1; }
done

# Syntax gate (no extra deps): `node --check` parses per package "type".
node --check lib/index.js
node --check lib/client.js

NAME="$(node -p "require('./package.json').name.split('/').pop()")"
VERSION="$(node -p "require('./package.json').version")"
echo "building ${NAME}@${VERSION}"

# npm pack respects the "files" field and emits <name>-<version>.tgz.
OUT="$(npm pack --pack-destination "$ROOT")"
echo "artifact: $ROOT/$OUT"