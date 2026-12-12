#!/bin/sh
# Runs inside the runner container. Copies the repository without its
# node_modules, installs, and runs the VNC acceptance test.
set -eu
tar -C /src --exclude=./node_modules --exclude='*/node_modules' --exclude=./.git -cf - . | tar -xf -
corepack enable
pnpm install --frozen-lockfile --ignore-scripts >/dev/null
pnpm exec vitest run --project vnc packages/vnc/src/acceptance
