# Podman deployment

This deployment uses one Podman pod with two containers:

```text
Podman pod: dump-ledger
  |-- dump-ledger-app   (Node.js + embedded SQLite, loopback only)
  `-- dump-ledger-proxy (Caddy HTTPS, the only published ports)

Named volumes
  |-- dump-ledger-data   -> /data in the application
  |-- dump-ledger-caddy-data
  `-- dump-ledger-caddy-config
```

SQLite runs inside the application process. The database, authentication data,
dump and symbol vaults, staging, and exports all persist beneath the single
`dump-ledger-data` volume. Do not attach that volume to a second writer.

## Prerequisites

- Podman 4.9 or newer.
- Node.js 24 and pnpm on the build host for the one-time secret generators.
- Ports 8080 and 8443 available for the local configuration.

This Podman layout builds the Linux image in `Containerfile`. Windows Server
containers are a separate build, documented in
[`windows-container.md`](windows-container.md).

The application image is built directly by Podman from `Containerfile`. Pin
image digests for an actual production rollout rather than mutable tags.

## Generate and import secrets

From the repository root:

```sh
umask 077
pnpm run --silent generate:grant-key > secrets/grant_key
pnpm run --silent generate:setup-token > secrets/setup_token

podman secret create dump_ledger_grant_key secrets/grant_key
podman secret create dump_ledger_setup_token secrets/setup_token
```

Keep the grant key stable and back it up separately from the data volume. The
setup token is needed only while initializing a fresh identity database.

## Build and create the pod

```sh
podman build --file Containerfile --tag localhost/dump-ledger:local .

podman volume create dump-ledger-data
podman volume create dump-ledger-caddy-data
podman volume create dump-ledger-caddy-config

podman pod create \
  --name dump-ledger \
  --publish 8080:80 \
  --publish 8443:8443
```

No application port is published. Port 4080 is accessible only between the two
containers through pod loopback.

## First boot

Create the application with both secrets:

```sh
podman run --detach \
  --pod dump-ledger \
  --name dump-ledger-app \
  --restart unless-stopped \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --volume dump-ledger-data:/data \
  --secret dump_ledger_grant_key,type=mount \
  --secret dump_ledger_setup_token,type=mount \
  --env DUMP_LEDGER_DATA_DIR=/data \
  --env DUMP_LEDGER_HOST=127.0.0.1 \
  --env DUMP_LEDGER_PORT=4080 \
  --env DUMP_LEDGER_HTTPS=true \
  --env DUMP_LEDGER_GRANT_KEY_FILE=/run/secrets/dump_ledger_grant_key \
  --env DUMP_LEDGER_SETUP_TOKEN_FILE=/run/secrets/dump_ledger_setup_token \
  localhost/dump-ledger:local
```

Start the HTTPS proxy in the same pod:

```sh
podman run --detach \
  --pod dump-ledger \
  --name dump-ledger-proxy \
  --restart unless-stopped \
  --read-only \
  --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --volume "$PWD/deploy/k8s/base/Caddyfile:/etc/caddy/Caddyfile:ro" \
  --volume dump-ledger-caddy-data:/data \
  --volume dump-ledger-caddy-config:/config \
  --env DUMP_LEDGER_SITE_ADDRESS=https://localhost:8443 \
  caddy:2-alpine
```

Verify application health:

```sh
podman healthcheck run dump-ledger-app
podman ps --pod
```

Open `https://localhost:8443/setup`. Caddy's local CA may require an explicit
local trust decision. Complete root setup before removing the setup secret.

## Remove the first-boot secret

Stop and remove only the two workload containers; retain the pod, volumes, and
grant secret:

```sh
podman stop dump-ledger-proxy dump-ledger-app
podman rm dump-ledger-proxy dump-ledger-app
podman secret rm dump_ledger_setup_token
```

Securely delete `secrets/setup_token`. Recreate the application with the same
`podman run` command used for first boot, but omit both:

```sh
  --secret dump_ledger_setup_token,type=mount
  --env DUMP_LEDGER_SETUP_TOKEN_FILE=/run/secrets/dump_ledger_setup_token
```

Then recreate the proxy with its unchanged command. The existing identity
database does not need a setup token on subsequent starts.

## Public HTTPS

For a public name such as `dumps.example.com`, configure DNS and allow inbound
TCP ports 80 and 443. Recreate the pod with:

```sh
podman pod create \
  --name dump-ledger \
  --publish 80:80 \
  --publish 443:443
```

Set `DUMP_LEDGER_SITE_ADDRESS=https://dumps.example.com` for the proxy. Caddy
then obtains and renews a public certificate. Publishing privileged ports from
rootless Podman may require the host administrator to permit them.

Caddy overwrites `Host`, `X-Forwarded-Proto`, `X-Forwarded-Host`, and
`X-Forwarded-For`. DumpLedger trusts those headers only from the loopback proxy
peer. Access logs remain disabled because grant URLs and dump metadata are
sensitive.

## Upgrade or rebuild

Build the replacement image, stop and remove both workload containers, and
recreate them with the normal non-setup commands:

```sh
podman build --file Containerfile --tag localhost/dump-ledger:local .
podman stop dump-ledger-proxy dump-ledger-app
podman rm dump-ledger-proxy dump-ledger-app
```

Retain the pod, all three volumes, and `dump_ledger_grant_key`. The persistent
volume remains single-writer, and browser sessions end when the application
process restarts.

## Storage and operational boundary

`dump-ledger-data` contains `ledger.sqlite`, `auth.sqlite`, their SQLite WAL
files, dumps, symbols, staging, and exports. Keep staging and vault data on this
one filesystem. Use storage with the required POSIX rename, locking, and fsync
semantics and provide volume encryption at the host/storage layer.

`/health` is process liveness, not a database or vault integrity check. A
coordinated SQLite-plus-vault backup and tested restore are still required;
the container packaging does not turn a SQLite copy alone into a valid backup.
