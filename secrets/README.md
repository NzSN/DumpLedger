# Local container secrets

Do not commit files in this directory other than this README. Generate the
grant key and first-boot setup token from the repository root:

```sh
umask 077
pnpm run --silent generate:grant-key > secrets/grant_key
pnpm run --silent generate:setup-token > secrets/setup_token
```

`grant_key` must remain stable across restarts. Back it up separately from the
SQLite files and data volume. Import them into Podman's native secret store:

```sh
podman secret create dump_ledger_grant_key secrets/grant_key
podman secret create dump_ledger_setup_token secrets/setup_token
```

The setup token is mounted only during first boot. After completing `/setup`,
recreate the application without `dump_ledger_setup_token`, remove that Podman
secret, and securely delete the local setup-token file. See
[`../docs/podman-deployment.md`](../docs/podman-deployment.md).

For Kubernetes, create the equivalent namespaced Secrets directly from these
files as described in [`../docs/kubernetes-deployment.md`](../docs/kubernetes-deployment.md).
