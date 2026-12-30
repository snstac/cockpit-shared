#!/bin/sh
set -eu

# Resolve the preset beside npm exec's isolated Stylelint, not in the
# source package's node_modules. No changes to the shared dependency tree.
modules=$(dirname "$(command -v stylelint)")/..
exec stylelint --config-basedir "$modules" 'src/**/*.{css,scss}' "$@"
