# Windows Server 2025 container images

DumpLedger's published container build is a Linux image. `Containerfile` uses
`node:24-bookworm-slim`, and the Kubernetes pod runs `caddy:2-alpine` beside
it. Both are Linux images. A Windows node that only runs Windows containers
cannot start them.

This document adds a second build, for process-isolated containers on Windows
Server 2025 (host build 10.0.26100). It does not change `Containerfile`, the
Podman deployment, or the manifests under `deploy/k8s/`. It does not describe
a change to the running pod `s1/dumpledger-f-runtime` on the Linux WSL node
`win2025-wsl-cp`. That pod stays where it is. A Windows pod, when one is
created later, is a separate workload with its own data volume. Do not attach
the live ledger volume to a second writer.

The images were not built or started here. This environment is Linux and has
no Windows container daemon (`containerd-shim-runhcs-v1`). The sections below
separate what was checked from files and published checksums, and what still
has to be done on `win-21h02ks7in5`.

## Images

| File | Tag to use on the node | Process |
| --- | --- | --- |
| `Containerfile.windows` | `localhost/dump-ledger:windows` | Node.js 24, DumpLedger, loopback `:4080` |
| `Containerfile.windows-caddy` | `localhost/dump-ledger-caddy:windows` | Caddy 2.11.9, the HTTPS proxy |

Do not tag the Windows application image `localhost/dump-ledger:local`. That
tag is the Linux image.

## Why this base image

Kubernetes on Windows runs process-isolated containers only. Hyper-V
isolation is not available, so the image OS version must be less than or
equal to the node, on the same 10.0.26100 line. `mcr.microsoft.com/windows/servercore:ltsc2025`
is that line. Microsoft's image listing on 2026-12-10 reported OsVersion
`10.0.26100.34034` for tag `ltsc2025`. The node's update revision (UBR) has
to be at least that number, or the container will not start. An LTSC 2022
image will not start either.

`ARG WINDOWS_BASE` overrides the base on both files when the floating
`ltsc2025` tag is newer than the node. Use a published revision tag that is
not newer than the host, for example
`mcr.microsoft.com/windows/servercore:10.0.26100.<ubr>`.

Official `node` images on Docker Hub are Linux-only. The open
`nodejs/docker-node` change that would publish Windows tags is still a draft,
and the Hub tag list has no `windowsservercore` or `nanoserver` variant.
`Containerfile.windows` therefore downloads the official Windows zip
`node-v24.24.0-win-x64.zip` (Node 24 satisfies `engines.node` of `>=24 <25`)
and checks its SHA-256.

Nano Server is the wrong runtime for both processes:

- `node.exe` from that zip imports `USER32.dll`, `SHELL32.dll`, `WINMM.dll`,
  `dbghelp.dll`, `USERENV.dll`, `ole32.dll`, `CRYPT32.dll`, `WS2_32.dll`,
  `ADVAPI32.dll`, and `IPHLPAPI.DLL`. The zip contains no CRT DLL of its own.
  Those libraries are on Server Core and are not part of Nano Server.
- `caddy.exe` imports only `kernel32.dll`, but the Go runtime also names
  `user32.dll`, `winmm.dll`, `shell32.dll`, and `crypt32.dll` for later
  `LoadLibrary` calls. Server Core has them.

`better-sqlite3` 13.0.3 is the native module. It is an N-API build: the
package ships `prebuilds/win32-x64.node` (and the other platform files) and
has no `install` script. `gypfile` is false. The Windows prebuild's import
table is `KERNEL32.dll` only, so it does not need a private copy of the
Visual C++ runtime beyond what Server Core and `node.exe` already provide.
The image does not install Visual Studio or Python. `pnpm-workspace.yaml`
still allows a build of `better-sqlite3`; with this package that allowance
does not run `node-gyp`. If a future release starts compiling, this image
build fails instead of silently downloading a compiler toolchain.

The Windows application image does not copy the Linux image's pnpm symlink
tree. `pnpm deploy --legacy` (this workspace does not set
`inject-workspace-packages`) writes a production tree to `C:\out`, with
`node-linker=hoisted` and `package-import-method=copy`. The root package
gitignores `/dist`, so the Dockerfile copies `dist` in after deploy and
replaces `@dump-ledger/http-contracts` with a real directory. The build
fails if `better-sqlite3` or the contracts package resolve outside `C:\out`,
or if `new Database(':memory:')` fails, including when the final stage runs
as `ContainerUser`.

The application listens on `127.0.0.1:4080` and stores data in `C:\data`.
`/` paths are not used. The vault already treats directory `fsync` as
optional on `win32`; file `fsync`, rename, and byte-range locks still have
to work. Keep staging and the vault on one NTFS volume by mounting a single
data volume at `C:\data`. SMB storage is not a suitable ledger volume.

Caddy uses the same `deploy/k8s/base/Caddyfile` as the Linux sidecar.
`XDG_DATA_HOME=C:\caddy-data` and `XDG_CONFIG_HOME=C:\caddy-config` match the
Linux image's `/data` and `/config` roles. The site address still comes from
`DUMP_LEDGER_SITE_ADDRESS`. The Caddy process stays `ContainerAdministrator`
so it can bind 80 and 443; that is the Windows counterpart of the Linux
proxy running as root. Running it as `ContainerUser` was not tested.

## Build on the Windows node

Build on `win-21h02ks7in5` (or another Windows Server 2025 host whose UBR is
at least the base image's revision). Podman cannot build Windows containers.
The node uses containerd with `containerd-shim-runhcs-v1`, so prefer
`nerdctl` in the Kubernetes namespace. A `docker build` on a Docker engine
that is not that containerd will produce an image kubelet cannot see.

Compare versions before the build. On the node:

```powershell
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
'{0}.{1}.{2}.{3}' -f $cv.CurrentMajorVersionNumber, $cv.CurrentMinorVersionNumber, $cv.CurrentBuildNumber, $cv.UBR
```

After pulling the base image, read its OS version
(`nerdctl image inspect mcr.microsoft.com/windows/servercore:ltsc2025` and
the `OsVersion` field). If the image revision is greater than the host UBR,
pass an older published tag:

```powershell
--build-arg WINDOWS_BASE=mcr.microsoft.com/windows/servercore:10.0.26100.<host-ubr-or-older>
```

Use the same `WINDOWS_BASE` for both files. From the repository root, with
network access to `nodejs.org`, `registry.npmjs.org`, and `github.com`:

```powershell
nerdctl --namespace k8s.io build --file Containerfile.windows --tag localhost/dump-ledger:windows .
nerdctl --namespace k8s.io build --file Containerfile.windows-caddy --tag localhost/dump-ledger-caddy:windows .
```

`Node >=24 <25` is pinned at 24.24.0. Override `NODE_VERSION` only together
with `NODE_SHA256` of that exact `node-v<version>-win-x64.zip` from
`https://nodejs.org/dist/v<version>/SHASUMS256.txt`. Override `CADDY_VERSION`
only together with `CADDY_SHA256`.

The application build deletes the local `mirrorecma` devDependency before
`pnpm install --no-frozen-lockfile`, same as the Linux image, because that
package is a link to a checkout that is not in the build. Build from a tree
that does not already contain `node_modules`; a Linux install tree in the
context is not a Windows dependency tree. Server Core is a large base layer.
The hoisted copy install needs several extra gigabytes of scratch space
during the build.

The Dockerfile's own smoke tests are the build gate: Node starts and reports
24.x, Caddy validates the Caddyfile, and DumpLedger opens an in-memory
SQLite database from the copied production tree as `ContainerUser`. A failed
build is the signal to stop. Do not deploy past a failed smoke test.

## What was checked without a Windows daemon

These checks used the published artifacts and the repository. They are not a
substitute for the build above.

- `node-v24.24.0-win-x64.zip` SHA-256 is
  `97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc`, matching
  `https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt` (Node.js 24.24.0,
  2026-12-09). The zip contains `node.exe` and `corepack.cmd` and no `.dll`.
- `caddy_2.11.9_windows_amd64.zip` SHA-256 is
  `ad93112d335ee687100c4c9f11bced16ca590377976b7fe7883882b9e797e472`.
  SHA-512 of the same bytes matches `caddy_2.11.9_checksums.txt` on the
  GitHub release (that file publishes SHA-512, not SHA-256). The zip contains
  `caddy.exe`.
- PGP signatures on those checksum files were not verified.
- `better-sqlite3@13.0.3` `package.json` has `gypfile: false`, no `install`
  script, and `prebuilds/win32-x64.node`. That file's PE import table is
  `KERNEL32.dll` only.
- `pnpm-lock.yaml` already lists the Windows optional packages the production
  build needs on win32-x64: `@rolldown/binding-win32-x64-msvc`,
  `lightningcss-win32-x64-msvc`, and `@typescript/typescript-win32-x64`.
- Docker Hub's `node` tag list and the Node.js Docker library docs show Linux
  architectures only.
- Microsoft's `windows/servercore` listing shows `ltsc2025` at OS version
  `10.0.26100.34034`.
- The application code already has a `win32` path for directory `fsync`
  (`src/vault/filesystem-vault.ts`, `src/transfer/export-session.ts`). Data
  paths go through `node:path`.

## What is still unverified

Nothing below has been executed on Windows Server 2025 or in this environment.

1. `nerdctl build` / `docker build` of either Containerfile, including the
   PowerShell steps, corepack's download of pnpm 11.5.1, `pnpm install`, the
   Vite/TypeScript production build, and `pnpm deploy --legacy`.
2. Whether the host UBR on `win-21h02ks7in5` is greater than or equal to the
   pulled `ltsc2025` image. The host was described as build 10.0.26100
   without a revision.
3. Loading `prebuilds/win32-x64.node` under `node.exe` on Server Core. The
   import table says `KERNEL32.dll` only; delay-load or `LoadLibrary` usage
   inside the addon was not fully enumerated. The image smoke test covers
   this once the build actually runs.
4. `caddy.exe version` and `caddy validate` on Server Core, then `caddy run`
   binding ports 80, 443, or 8443 and writing certificates under
   `C:\caddy-data`.
5. `ContainerUser` write access to a mounted volume. The image ACL on
   `C:\data` does not apply to a volume mounted over that path.
6. Pod loopback between the two containers. Kubernetes documents that Windows
   containers in a pod share one network endpoint, so `127.0.0.1:4080` should
   work, but only if containerd brings the loopback interface up
   (`use_internal_loopback` or the CNI loopback plugin). That setting on
   this node was not inspected.
7. The address Fastify records for the Caddy connection. Trust defaults to
   `127.0.0.1` and `::1` (`DUMP_LEDGER_TRUSTED_PROXIES`). If Windows presents
   the pod IP as the peer, forwarded headers are ignored until that setting
   is the observed peer. Do not widen it to a broad CIDR.
8. SQLite and the vault on the chosen volume (rename, byte-range locks, file
   `fsync`). NTFS local disk is the intended medium.
9. Kubernetes exec probes, secret-file mounts at `C:\secrets\...`, and
   `STOPSIGNAL SIGTERM` through `containerd-shim-runhcs-v1`.
10. Whether the Linux resource numbers (512Mi request / 2Gi limit for the
    app) are enough once Server Core's working set is included.
11. The node's taints. The example tolerates `os=windows:NoSchedule`. A
    different taint leaves the pod Pending.

## Before a pod can run on the Windows node

Do not apply these steps as part of adding the image files. They are the
remaining operator work, and they must not modify `s1/dumpledger-f-runtime`.

1. Build and tag both images as above, in containerd namespace `k8s.io`.
2. Read the node taints and the exact OS revision. Adjust `WINDOWS_BASE` and
   the example toleration if they differ.
3. Create a new namespace and a new grant-key Secret. Keep the grant key
   stable and out of git. Use a new data volume. Do not reuse the live pod's
   PVC.
4. The volume StorageClass has to be NTFS (or another filesystem with
   byte-range locks and atomic rename), `ReadWriteOnce`, one writer.
5. Schedule with `spec.os.name: windows` and
   `nodeSelector: kubernetes.io/os: windows`. Pin
   `kubernetes.io/hostname: win-21h02ks7in5` so the pod cannot land on
   `win2025-wsl-cp`.
6. Do not copy the Linux security context. Windows rejects or ignores
   `runAsUser` / `runAsGroup`, `fsGroup`, `seccompProfile`, `capabilities`,
   and `readOnlyRootFilesystem`. The app user is
   `windowsOptions.runAsUserName: ContainerUser`. Mount paths are Windows
   paths: `C:\data`, `C:\secrets\dump_ledger_grant_key`, `C:\caddy\Caddyfile`,
   `C:\caddy-data`, `C:\caddy-config`.
7. Set `DUMP_LEDGER_DATA_DIR=C:\data`, `DUMP_LEDGER_HOST=127.0.0.1`,
   `DUMP_LEDGER_PORT=4080`, `DUMP_LEDGER_HTTPS=true`, and
   `DUMP_LEDGER_GRANT_KEY_FILE` to the secret file. First boot also needs
   `DUMP_LEDGER_SETUP_TOKEN_FILE` on its own secret mount, removed after
   setup, same lifecycle as the Linux deployment.
8. Point `DUMP_LEDGER_SITE_ADDRESS` at the URL Caddy should serve. The
   Caddyfile listens on the port in that URL (`https://localhost:8443`
   listens on 8443; a name without a port listens on 443).
9. Confirm from the proxy container that `127.0.0.1:4080` accepts a
   connection, then confirm the application treats that peer as a trusted
   proxy. Only then is the sidecar equivalent to the Linux pod.
10. `deploy/windows/statefulset.example.yaml` is a sketch of those fields.
    It is not referenced by `deploy/k8s/` and it has not been applied.

`/health` remains process liveness only. A Windows volume snapshot is not by
itself a consistent DumpLedger backup.
