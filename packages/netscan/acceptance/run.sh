#!/bin/sh
# Starts the test network, runs the scanner acceptance test inside it and
# takes the network down again. Needs Docker with Compose.
set -eu
cd "$(dirname "$0")"
status=0
docker compose up -d ssh web quiet noping
docker compose run --rm runner || status=$?
docker compose down
exit "$status"
