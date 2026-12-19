#!/usr/bin/env bash
# Builds the Linux installers (AppImage, .deb, .rpm) inside a Linux container,
# then collects them into installers/. Use it on macOS or Windows: node-pty has
# no prebuilt Linux binary, so a Linux package built outside Linux has no
# working local terminal.
# Usage: scripts/linux-installers-docker.sh [x64|arm64]   (default: this machine's architecture)
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
arch="${1:-}"
if [ -z "$arch" ]; then
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    *) arch=x64 ;;
  esac
fi
case "$arch" in
  x64) platform=linux/amd64 ;;
  arm64) platform=linux/arm64 ;;
  *)
    echo "Unknown architecture: $arch (use x64 or arm64)" >&2
    exit 1
    ;;
esac

node_version="$(tr -d 'v \n' < "$root/.nvmrc")"
mkdir -p "$root/apps/desktop/release"

# The source is mounted read-only and copied without node_modules, so the
# container installs Linux binaries and never touches the host's dependencies.
docker run --rm --platform "$platform" \
  -v "$root:/src:ro" \
  -v "$root/apps/desktop/release:/out" \
  "node:${node_version}-bookworm" \
  bash -euo pipefail -c "
    apt-get update -qq && apt-get install -y -qq rpm > /dev/null
    mkdir /build
    tar -C /src --exclude=./node_modules --exclude='*/node_modules' --exclude=./.claude \
      --exclude=./installers --exclude=./apps/desktop/release --exclude=./apps/desktop/out \
      -cf - . | tar -C /build -xf -
    cd /build
    corepack enable
    CI=true pnpm install --frozen-lockfile
    pnpm --filter @boafodesk/desktop exec electron-vite build
    node scripts/generate-third-party-licenses.mjs
    pnpm --filter @boafodesk/desktop exec electron-builder --linux --$arch --publish never
    cp apps/desktop/release/*.AppImage apps/desktop/release/*.deb apps/desktop/release/*.rpm /out/
  "

node "$root/scripts/collect-installers.mjs"
