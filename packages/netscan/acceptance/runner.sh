#!/bin/sh
# Runs inside the runner container. Copies the repository without its
# node_modules, installs, and runs the scanner and network tools acceptance tests.
set -eu
apt-get update -qq >/dev/null
apt-get install -y -qq iputils-ping traceroute >/dev/null
tar -C /src --exclude=./node_modules --exclude='*/node_modules' --exclude=./.git -cf - . | tar -xf -
corepack enable
pnpm install --frozen-lockfile --ignore-scripts >/dev/null
pnpm exec vitest run --project netscan packages/netscan/src/acceptance
