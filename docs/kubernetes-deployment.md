# Kubernetes deployment

The Kustomize deployment creates one StatefulSet replica with two containers in
the same pod:

```text
Kubernetes pod
  |-- app    (DumpLedger, embedded SQLite, 127.0.0.1:4080)
  `-- proxy  (Caddy HTTPS, ports 80 and 443)

Retained StatefulSet PVCs
  |-- data           -> /data in the application
  |-- caddy-data     -> /data in Caddy
  `-- caddy-config   -> /config in Caddy
```

Only Caddy is exposed through the Service. SQLite remains embedded in the
application process, and the application socket is reachable only through pod
loopback. Keep `replicas: 1`; the storage and process model is single-writer.

## Prerequisites

- Kubernetes 1.30 or newer and `kubectl` with Kustomize support.
- Podman for building and publishing the OCI image.
- A default StorageClass, or an overlay selecting another StorageClass.
- A LoadBalancer implementation for the public overlay.

The manifests use retained PVCs, `RuntimeDefault` seccomp, read-only root
filesystems, no API-token automount, and no privilege escalation. The app runs
as UID/GID 1000 without capabilities. Caddy runs with only `NET_BIND_SERVICE`
so it can terminate public HTTP/HTTPS traffic.

## Create secrets

Generate the grant key and first-boot setup token from the repository root:

```sh
umask 077
pnpm run --silent generate:grant-key > secrets/grant_key
pnpm run --silent generate:setup-token > secrets/setup_token
```

Create or update the namespace and Kubernetes Secrets:

```sh
kubectl create namespace dump-ledger \
  --dry-run=client -o yaml | kubectl apply -f -

kubectl -n dump-ledger create secret generic dump-ledger-grant-key \
  --from-file=grant_key=secrets/grant_key \
  --dry-run=client -o yaml | kubectl apply -f -

kubectl -n dump-ledger create secret generic dump-ledger-setup-token \
  --from-file=setup_token=secrets/setup_token \
  --dry-run=client -o yaml | kubectl apply -f -
```

The grant key must remain stable and be backed up separately from the data
volume. An external secrets controller can create these same Secret names and
keys instead.

## Local cluster

The local overlay uses `localhost/dump-ledger:local`, a ClusterIP Service, and
`https://localhost:8443`. Build the image and make it available to the cluster:

```sh
podman build --file Containerfile --tag localhost/dump-ledger:local .
```

For example, a kind cluster can import an OCI archive produced by Podman:

```sh
podman save --format oci-archive \
  --output /tmp/dump-ledger-local.tar \
  localhost/dump-ledger:local
kind load image-archive /tmp/dump-ledger-local.tar
```

For other local distributions, use their OCI-image import mechanism or push to
a registry and change the overlay's image name.

Apply the first-boot overlay after creating both Secrets:

```sh
kubectl apply -k deploy/k8s/overlays/local-bootstrap
kubectl -n dump-ledger rollout status statefulset/dump-ledger --timeout=5m
```

In another terminal, forward the proxy ports:

```sh
kubectl -n dump-ledger port-forward service/dump-ledger 8443:8443 8080:80
```

Open `https://localhost:8443/setup`. Caddy's local CA may require an explicit
local trust decision. Complete root setup, then remove the setup-secret mount
by applying the ordinary local overlay:

```sh
kubectl apply -k deploy/k8s/overlays/local
kubectl -n dump-ledger rollout status statefulset/dump-ledger --timeout=5m
kubectl -n dump-ledger delete secret dump-ledger-setup-token
```

Securely delete `secrets/setup_token` after the rollout succeeds. Retain the
grant-key Secret and a separate protected backup of the grant key.

## Public deployment

Edit `deploy/k8s/overlays/public/settings.yaml` and replace
`https://dumps.example.com` with the real HTTPS DNS name. The default public
image reference is `ghcr.io/nzsn/dump-ledger:0.1.0`; change the `images` entry
in `deploy/k8s/overlays/public/kustomization.yaml` when using another registry
or immutable digest.

Build and push the image with Podman:

```sh
podman build --file Containerfile \
  --tag ghcr.io/nzsn/dump-ledger:0.1.0 .
podman push ghcr.io/nzsn/dump-ledger:0.1.0
```

Configure DNS and allow inbound TCP ports 80 and 443 to the Service's external
address. The Service uses `externalTrafficPolicy: Local` so a compatible
LoadBalancer can preserve the client source address for Caddy's forwarding
headers and DumpLedger's rate limits. If another proxy terminates the client
connection instead, its forwarding chain must be reviewed separately rather
than blindly trusted.

Apply the public first-boot overlay:

```sh
kubectl apply -k deploy/k8s/overlays/public-bootstrap
kubectl -n dump-ledger rollout status statefulset/dump-ledger --timeout=5m
kubectl -n dump-ledger get service dump-ledger
```

Caddy obtains and renews the public certificate. Complete `/setup`, then remove
the setup-secret mount and Secret:

```sh
kubectl apply -k deploy/k8s/overlays/public
kubectl -n dump-ledger rollout status statefulset/dump-ledger --timeout=5m
kubectl -n dump-ledger delete secret dump-ledger-setup-token
```

For a private registry, add the appropriate registry credentials and an
`imagePullSecrets` entry through a private overlay rather than committing them.

## Storage

The data PVC requests 20Gi; the Caddy PVCs request 1Gi and 256Mi. Adjust these
values before first creation for the expected dump volume and available
StorageClass. PVC retention is `Retain` for both scaling and StatefulSet
deletion, so removing the manifests does not intentionally erase dump data.

The storage must provide POSIX rename, locking, and fsync semantics. Provide
encryption at the storage layer. `ReadWriteOnce` is used for broad
compatibility; the single StatefulSet replica remains the primary single-writer
control.

Inspect state and events with:

```sh
kubectl -n dump-ledger get pods,pvc,services
kubectl -n dump-ledger describe pod dump-ledger-0
kubectl -n dump-ledger logs dump-ledger-0 -c app
kubectl -n dump-ledger logs dump-ledger-0 -c proxy
```

## Upgrades

Push a new immutable image tag or digest, update the public overlay, and apply
the ordinary non-bootstrap overlay. StatefulSet rolling replacement terminates
the old single-writer pod before starting its replacement. Browser sessions end
when the application process restarts.

Preview changes before applying:

```sh
kubectl kustomize deploy/k8s/overlays/public > /tmp/dump-ledger-rendered.yaml
kubectl diff -k deploy/k8s/overlays/public
```

Do not scale the StatefulSet above one or manually attach its data PVC to a
second active DumpLedger writer.

## Operational boundary

`/health` is process liveness, not a database or vault integrity check. The
probes therefore establish process availability only. They execute inside the
application container because the health socket is intentionally confined to
pod loopback rather than the pod IP. A coordinated SQLite-plus-vault backup and
tested restore remain required; a SQLite copy or PVC snapshot alone is not
automatically a consistent DumpLedger backup.

## Windows Server containers

The manifests in this directory run Linux images (`Containerfile` and
`caddy:2-alpine`). A Windows node cannot start those images. The Windows
Server 2025 build is `Containerfile.windows` plus `Containerfile.windows-caddy`,
documented in [`windows-container.md`](windows-container.md). Nothing on this
page applies that build, and the Linux overlays are unchanged.
