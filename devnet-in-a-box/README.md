# devnet-in-a-box

Local rehearsal stack for Hydra-Chess: **cardano-node + 2 hydra-nodes** — a TRUE
2-party head (the head = the two players) built on Hydra's official `demo/` at
tag `2.1.0`, plus optional **ogmios + kupo**. Carol's node is parked behind the
`threeparty` compose profile for the upstream demo. Hardened for a
non-TTY, Apple-Silicon host.

**Why 2.1.0 + a local image:** the official `hydra-node` docker images are
amd64-only, and hydra-node's *embedded etcd* (a Go binary) crashes under QEMU
emulation on Apple Silicon. 2.1.0 is the newest release with `aarch64-linux`
binaries, so `run.sh` builds a local **arm64-native** image
(`local/hydra-node:2.1.0`) from them — everything runs native, no emulation.

## Quick start

```bash
./run.sh up            # cardano-node + hydra-node-{1,2,3}
./run.sh up --infra    # ...also ogmios (:1337) + kupo (:1442)
./run.sh rehearsal     # GREEN/RED e2e: Init→deposits→L2 pay→Close→Fanout→L1 check
./run.sh status        # tip + API health + peers
./run.sh down          # stop + remove
./run.sh clean         # also wipe vendored repo + devnet state
```

`rehearsal` (rehearsal.mjs) is the no-vibes check — it drives a full Head
lifecycle with real funds and verifies the L2 payment settled **exactly** on L1.
It's also the reference implementation of the hydra 2.x API quirks (no
`HeadIsInitializing`; heads open empty; funds enter via post-open `/commit`
deposits; deposit confirmation = poll `/snapshot/utxo`, not tags).

First `up` builds the local arm64 image, clones Hydra into
`~/.cache/hydra-chess/hydra` (sparse; **outside the repo** — this repo's path
contains a space, which upstream scripts/mounts can't handle), and pulls the
multi-arch cardano-node image. Expect a few minutes; re-runs are fast.

## Endpoints

| service | url |
|---|---|
| hydra-node-1 API | ws://localhost:4001 |
| hydra-node-2 API | ws://localhost:4002 |
| hydra-node-3 API | ws://localhost:4003 |
| ogmios (`--infra`) | ws://localhost:1337 |
| kupo (`--infra`) | http://localhost:1442 |

## Notes

- `run.sh` patches the upstream seed script so it works headless and uses the
  local arm64 image (`compose exec -T`, drop `docker run -it`/`--pull always`,
  swap the ghcr image ref).
- Devnet keys are **demo keys** — never reuse them anywhere real.
- Open a head interactively with `./run.sh tui 1` (and `2`,`3`): `[i]` init,
  `[c]` commit; the head opens once all parties commit.
