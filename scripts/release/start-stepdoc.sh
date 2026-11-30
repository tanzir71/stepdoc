#!/bin/sh
CDPATH= cd -P "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'StepDoc needs Node.js 22.12 or newer. No app build or package install is needed.' >&2
  exit 1
fi
exec node ./serve.mjs --open "$@"
