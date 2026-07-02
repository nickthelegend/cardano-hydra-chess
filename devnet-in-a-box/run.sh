#!/usr/bin/env bash
#
# Hydra-Chess devnet-in-a-box
# ---------------------------
# Wraps Hydra's official `demo/` (cardano-node + 3 hydra-nodes) and hardens it
# for a non-TTY, Apple-Silicon host, plus optional ogmios + kupo for L1 queries.
#
# Usage:
#   ./run.sh up            # bring up cardano-node + hydra-node-{1,2,3}
#   ./run.sh up --infra    # ...also start ogmios (1337) + kupo (1442)
#   ./run.sh status        # node tip + hydra API health + peer check
#   ./run.sh logs <svc>    # follow a service's logs
#   ./run.sh tui <1|2|3>   # attach hydra-tui to a node (interactive)
#   ./run.sh down          # stop + remove containers and volumes
#   ./run.sh clean         # down + wipe vendored repo and devnet state
#
set -euo pipefail

# 2.1.0 (not 2.2.0): it's the newest release shipping aarch64-linux binaries,
# which we need — the official ghcr images are amd64-only and hydra-node's
# EMBEDDED etcd (a Go binary) crashes under QEMU emulation on Apple Silicon.
# We build a local arm64-native image instead; everything runs native.
TAG="2.1.0"
REPO="https://github.com/cardano-scaling/hydra"
HERE="$(cd "$(dirname "$0")" && pwd)"
# NOTE: vendored OUTSIDE the repo on purpose — this repo lives under
# "/Volumes/Extreme SSD/…" and upstream's scripts/compose mounts break on
# paths containing spaces (unquoted realpath/-v expansions).
CACHE="$HOME/.cache/hydra-chess"
VENDOR="$CACHE/hydra"
DEMO="$VENDOR/demo"
LOCAL_IMAGE="local/hydra-node:$TAG"
BIN_DIR="$CACHE/bin-$TAG"

export COMPOSE_PROJECT_NAME=demo

say() { printf "\033[1;36m▸ %s\033[0m\n" "$*"; }
die() { printf "\033[1;31m✗ %s\033[0m\n" "$*" >&2; exit 1; }

ensure_image() {
  if docker image inspect "$LOCAL_IMAGE" >/dev/null 2>&1; then return 0; fi
  say "Building $LOCAL_IMAGE (arm64-native, one-time)…"
  mkdir -p "$BIN_DIR"; cd "$BIN_DIR"
  if [ ! -f "hydra-aarch64-linux-$TAG.zip" ]; then
    curl -fsSL -o "hydra-aarch64-linux-$TAG.zip" \
      "https://github.com/cardano-scaling/hydra/releases/download/$TAG/hydra-aarch64-linux-$TAG.zip"
  fi
  unzip -o "hydra-aarch64-linux-$TAG.zip" >/dev/null && chmod +x hydra-node hydra-tui
  cat > Dockerfile <<'DOCKER'
# arm64-native hydra-node image for Apple Silicon.
# Official ghcr.io/cardano-scaling/hydra-node images are amd64-only, and the
# embedded etcd (Go) crashes under QEMU emulation. The aarch64-linux release
# binary is dynamically linked; this image supplies its native deps.
FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
      git build-essential autoconf automake libtool pkg-config ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/IntersectMBO/libsodium /src/libsodium \
 && cd /src/libsodium && git checkout dbb48cce5429cb6585c9034f002568964f1ce567 \
 && ./autogen.sh && ./configure --prefix=/usr/local && make -j"$(nproc)" && make install
RUN git clone --depth 1 --branch v0.3.11 https://github.com/supranational/blst /src/blst \
 && cd /src/blst && ./build.sh \
 && cc -shared -o /usr/local/lib/libblst.so -Wl,--whole-archive libblst.a -Wl,--no-whole-archive
RUN git clone --depth 1 --branch v0.4.1 https://github.com/bitcoin-core/secp256k1 /src/secp256k1 \
 && cd /src/secp256k1 && ./autogen.sh \
 && ./configure --prefix=/usr/local --enable-module-schnorrsig --enable-module-recovery \
 && make -j"$(nproc)" && make install

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends libnuma1 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/lib/libsodium.so.23* /usr/local/lib/
COPY --from=build /usr/local/lib/libblst.so /usr/local/lib/
COPY --from=build /usr/local/lib/libsecp256k1.so.2* /usr/local/lib/
RUN ldconfig /usr/local/lib
COPY hydra-node hydra-tui /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/hydra-node"]
DOCKER
  docker build --platform linux/arm64 -t "$LOCAL_IMAGE" . >/dev/null
  say "$LOCAL_IMAGE built: $(docker run --rm "$LOCAL_IMAGE" --version 2>/dev/null | tail -1)"
}

vendor() {
  if [ -d "$DEMO" ] && [ -f "$DEMO/.hydra-chess-patched" ]; then
    # the override is our file — keep the vendored copy in sync
    cp "$HERE/docker-compose.override.yml" "$DEMO/docker-compose.override.yml"
    return 0
  fi
  say "Vendoring hydra $TAG (sparse: demo + hydra-cluster/config)…"
  rm -rf "$VENDOR"
  git clone --depth 1 --filter=blob:none --sparse --branch "$TAG" "$REPO" "$VENDOR" 2>&1 | tail -2
  git -C "$VENDOR" sparse-checkout set demo hydra-cluster/config >/dev/null

  say "Patching genesis: epochLength 5 → 43200 (0.5s epochs break the ledger's
       time-forecast horizon — script txs with validity bounds start failing
       with OutsideForecast ~11min after node start)…"
  sed -i '' 's/"epochLength": 5,/"epochLength": 43200,/' "$VENDOR/hydra-cluster/config/devnet/genesis-shelley.json"

  say "Patching seed-devnet.sh for a non-TTY host + local arm64 image…"
  # compose exec needs -T (no pseudo-tty); `docker run -it` must drop -it;
  # publish-scripts must use the local arm64 image (ghcr is amd64-only)
  sed -i '' 's/exec cardano-node/exec -T cardano-node/g' "$DEMO/seed-devnet.sh"
  sed -i '' 's/docker run --rm -it/docker run --rm/g' "$DEMO/seed-devnet.sh"
  sed -i '' 's/--pull always//' "$DEMO/seed-devnet.sh"
  sed -i '' "s#ghcr.io/cardano-scaling/hydra-node:$TAG#$LOCAL_IMAGE#g" "$DEMO/seed-devnet.sh"

  say "Installing arm64+ogmios+kupo override…"
  cp "$HERE/docker-compose.override.yml" "$DEMO/docker-compose.override.yml"
  touch "$DEMO/.hydra-chess-patched"
}

dc() { ( cd "$DEMO" && docker compose "$@" ); }

wait_node() {
  say "Waiting for cardano-node to produce a tip…"
  for _ in $(seq 1 90); do
    if dc exec -T cardano-node cardano-cli query tip --testnet-magic 42 \
         --socket-path /devnet/node.socket >/dev/null 2>&1; then
      local tip
      tip=$(dc exec -T cardano-node cardano-cli query tip --testnet-magic 42 \
              --socket-path /devnet/node.socket 2>/dev/null | tr -d '\r')
      say "cardano-node is live: $(echo "$tip" | jq -c '{slot,block,epoch}' 2>/dev/null || echo "$tip")"
      return 0
    fi
    sleep 2
  done
  die "cardano-node did not come up (see: ./run.sh logs cardano-node)"
}

api_up() { # $1 = port
  curl -fsS -m 3 "http://localhost:$1/protocol-parameters" >/dev/null 2>&1 && return 0
  (echo >"/dev/tcp/localhost/$1") 2>/dev/null && return 0
  return 1
}

wait_hydra() {
  say "Waiting for hydra-node APIs (4001/4002)…"
  for _ in $(seq 1 60); do
    if api_up 4001 && api_up 4002; then
      say "both hydra-node APIs are up"
      return 0
    fi
    sleep 2
  done
  printf "\033[1;33m! hydra APIs slow to answer; check ./run.sh logs hydra-node-1\033[0m\n"
}

cmd_up() {
  ensure_image
  vendor
  say "Pulling cardano-node image (arm64-native)…"
  dc pull cardano-node
  say "prepare-devnet.sh (fresh genesis start time — done right before node start)…"
  ( cd "$DEMO" && bash prepare-devnet.sh )
  say "Starting cardano-node…"
  dc up -d cardano-node
  wait_node
  say "seed-devnet.sh (fund alice/bob/carol, publish Hydra scripts)…"
  ( cd "$DEMO" && bash seed-devnet.sh )
  say "HYDRA_SCRIPTS_TX_ID → $(cd "$DEMO" && cat .env 2>/dev/null || echo '?')"
  say "Starting hydra-node-{1,2} (2-party head)…"
  dc up -d hydra-node-1 hydra-node-2
  wait_hydra
  if [ "${1:-}" = "--infra" ]; then
    say "Starting ogmios (1337) + kupo (1442)…"
    dc pull ogmios kupo
    dc up -d ogmios kupo
  fi
  cmd_status
}

cmd_status() {
  say "Containers:"; dc ps 2>/dev/null || true
  echo
  say "cardano-node tip:"
  dc exec -T cardano-node cardano-cli query tip --testnet-magic 42 \
    --socket-path /devnet/node.socket 2>/dev/null | jq -c '{slot,block,epoch,syncProgress}' 2>/dev/null \
    || echo "  (node not ready)"
  for n in 1 2; do
    port=$((4000 + n))
    if api_up "$port"; then echo "  hydra-node-$n API :$port  ✓ up"; else echo "  hydra-node-$n API :$port  ✗ down"; fi
  done
  echo
  say "peer connections (from hydra-node-1 log):"
  dc logs --tail 400 hydra-node-1 2>/dev/null | grep -oE 'PeerConnected[^}]*peer[^,}]*' | tail -3 || echo "  (none yet)"
}

case "${1:-}" in
  up)      shift; cmd_up "${1:-}";;
  status|smoke) cmd_status;;
  rehearsal) node "$HERE/rehearsal.mjs";;  # deterministic GREEN/RED e2e check
  logs)    dc logs -f "${2:-}";;
  tui)     dc run --rm "hydra-tui-${2:-1}";;
  ps)      dc ps;;
  down)    dc down -v || true; say "stopped";;
  clean)   dc down -v 2>/dev/null || true; rm -rf "$VENDOR"; say "wiped vendor + state";;
  *) echo "usage: ./run.sh {up [--infra]|status|rehearsal|logs <svc>|tui <n>|ps|down|clean}"; exit 1;;
esac
