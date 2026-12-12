#!/bin/sh
# Starts a VNC server and an SSH server, runs the VNC viewer acceptance test
# inside their network and takes the network down again. Needs Docker with
# Compose.
set -eu
cd "$(dirname "$0")"
status=0
docker compose up -d vnc ssh
docker compose run --rm runner || status=$?
docker compose down -v
exit "$status"
