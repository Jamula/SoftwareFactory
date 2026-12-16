# Opt-in local AI sandbox

This development environment keeps model inference on the machine running the
container. Nothing starts on checkout: no lifecycle hooks, model pulls, inference,
cloud resources, GitHub writes, or telemetry export. It does not switch existing
factory agents to a new provider. Aspire 17.0.0 remains the application orchestration
standard; the image supplies Node 26.13.1 and .NET SDK 11.0.101 for headless tests.
It intentionally does not auto-install/run Aspire, a Docker daemon, or an agent.

## Local VS Code Dev Containers

Install Docker (prefer rootless Docker on Linux), VS Code, and Dev Containers.
Use a dedicated VS Code profile with Settings Sync disabled, no cloud AI extensions,
no forwarded SSH/GPG agent, and no credentials. Trust only reviewed source.
Open this checkout and run **Dev Containers: Reopen in Container**. Image builds
download public SDKs and Ollama 0.17.6; review image tags before use (version tags
are not immutable digest pins). The non-root `vscode` user has no sudo grant.
This container mounts your workspace read/write, but not the Docker socket.

In the container's integrated terminal:

```sh
sh .devcontainer/local-ai.sh serve
# Keep the server in the foreground. In a second container terminal:
sh .devcontainer/local-ai.sh pull
sh .devcontainer/local-ai.sh health
sh .devcontainer/local-ai.sh chat
```

The explicit pull downloads `qwen2.5-coder:1.5b` (roughly 1 GB of quantized weights).
Allow at least 8 GB RAM for the combined editor, model, and builds; simultaneous
.NET builds may need more. CPU inference is slower than hosted services. The
4096-token context, 1024-token output, single loaded model, and serial requests
favor bounded refactors, tests, and docs, not reliable large autonomous agents.
Tags can change upstream: record `ollama list` model ID for repeatability.
No GPU, API key, sign-in, cloud fallback, embedding service, or web search is used.
`OLLAMA_NO_CLOUD=1` disables Ollama cloud features.

Continue is installed in the remote container. In a fresh profile, copy the supplied
configuration to Continue's user config (do not overwrite an existing configuration):

```sh
mkdir -p "$HOME/.continue"
test ! -e "$HOME/.continue/config.yaml" &&
  cp .continue/config.yaml "$HOME/.continue/config.yaml"
```

If that file already exists, back it up outside the repository and explicitly
replace it after review; never merge in cloud defaults. Select **SoftwareFactory
local only** in Continue's config picker and reload the window. Verify the only
model is **Local CPU coder**, and **Allow Anonymous Telemetry** is off. Start in
Chat/Edit, not Agent mode. The configuration provides no tool-use capability,
MCP server, remote context, development-data destination, or embedding model.
Review every diff; generated tests are not independent review.

Optional official chat: VS Code 1.127+ can use `Ollama.ollama` (install in the
**remote** extension host). Choose the local model in Chat; local models require
no sign-in. If it runs on the desktop instead or asks to forward the API port,
do not forward: use Continue or the container CLI instead. Do not select Copilot
Auto/cloud models or grant terminal/tool approvals. The editor profile is part
of the trust boundary; workspace settings cannot disable every installed extension.

## GitHub Codespaces

Before creating a Codespace, the owner must verify available included core-hours
and storage, and enforce a provider-level $0 overage hard stop. Unknown capacity,
unavailable free machines, or a request to add a payment method means stop.
This repository cannot prove the account's billing configuration.
Create explicitly from a reviewed branch using this devcontainer, preferably the
smallest available CPU machine with 8 GB RAM. Do not enable prebuilds, secrets,
dotfiles bootstraps, extra permissions, or a paid fallback. Use desktop VS Code
connected to the Codespace for the remote extensions; CLI chat also works.
Then use the same commands and Continue setup as local development.

Port 11434 must never appear in the Ports panel. Automatic forwarding and restoration
are disabled, `forwardPorts` is empty, and its auto-forward action is `ignore`.
Do not manually forward it, make it public/private, proxy it, or create a tunnel.
Private Codespaces forwarding would still violate this loopback-only design.
Set the shortest practical idle timeout, stop when idle, and delete finished
Codespaces: stopped Codespaces still consume storage quota.

**Hosted does not mean data stays on your laptop.** Repository files, prompts,
and weights live on GitHub's infrastructure. A Codespace has its own GitHub
identity and repository/network access. A container is not a hard boundary from
that identity; do not assume tokens are absent because no secret was configured.
Do not run hostile code there. For adversarial tasks, use the separate isolated,
credential-free execution design below, not the interactive development shell.

## OCI operator workflow and autonomy contract

`.devcontainer/worker-contract.json` is a **disabled-at-rest specification**, not
an authorization file or implemented dispatcher. The portable
`local-ai-sandbox` skill guides startup from a fresh trusted checkout. All live
writes, dispatch and merge are off, and the repository allowlist is empty.
There is deliberately no GitHub workflow, token minter, polling daemon, or live
adapter. `liveAdapterIncluded: false` is an explicit capability limitation.

The default-disabled `.devcontainer/synthetic-worker-control.mjs` models only
offline decisions. It accepts caller-supplied synthetic identity, exact repository
allowlist, state, time and lease snapshots; none are authenticated or durable.
Each repository has its own stop state and monotonic lease generation. A stop
blocks admission; an active synthetic unit transitions to stopped only when the
repository, owner, work ID, generation and expiry match one unexpired lease.
Repeated shutdown returns the same receipt while the lease is still unexpired;
an expired retry is rejected without changing state. Missing, duplicate, malformed,
stale, or cross-repository evidence is rejected. This model neither stops a real process
nor supplies an external CAS lease, kill switch, identity, or live authorization.
The eventual adapter must independently provide and verify those boundaries.

An owner can bootstrap an OCI Always Free-style Linux amd64/arm64 VM and rootless
container runtime, then use the same image as an on-demand development shell:

```sh
docker compose -p sf-local-ai -f .devcontainer/compose.oci.yaml up -d --build
docker compose -p sf-local-ai -f .devcontainer/compose.oci.yaml exec sandbox bash
# Inside: obtain a reviewed checkout in /workspaces using a separately approved
# short-lived identity; never put the token in command arguments or clone URLs.
# Then run the same local-ai.sh serve / pull commands from that checkout.
```

The OCI shell has named workspace/model volumes, no host credential/socket mounts,
no published ports, dropped capabilities, no privilege escalation, bounded CPU,
memory and process count, and no automatic restart. It is not a disposable
untrusted-task executor, and its bridge network still permits egress.
Always Free availability, shapes, storage/egress quotas, idle reclamation and
account billing are provider/account-specific; "Always Free" is not a guarantee
of available capacity or $0. Never upgrade shape, attach a paid disk/IP, or fall
back to another host/provider automatically. No OCI resources are created here.

### One-time human bootstrap (cannot be inferred)

The owner must establish tenancy/capacity, SSH/bootstrap, verified $0 billing
controls, host patching, a separately reviewed GitHub App installation with only
the permitted repositories/permissions, a repository-ID allowlist, scoped secret
injection, a kill switch and revocation path, and a reviewed supervisor/adapter.
App private keys stay in the trusted broker, never in task containers. Use
repository-scoped installation tokens expiring within one hour; no personal/admin
token and no shared token across consumers. A missing credential, authorization,
budget verification or capacity receipt must block, not fall back.

### Unattended steady state (design for the future adapter)

After that bootstrap a non-root supervisor may run on demand or as a hardened
always-on user service. It must recheck the kill switch, capacity and fresh exact
billing evidence each poll; stop on unknown/stale data, quota exhaustion, token
expiry or lease loss. Poll only trusted read-only GitHub metadata. Before any
task, acquire an external durable CAS lease for repository ID, task ID, exact head,
owner, expiry and a monotonically increasing fencing generation. Local files,
VM disks and container names are not cross-worker lease authority. Renew before
expiry and revalidate the fence/head before any broker publication; a stale
worker cannot publish. Do not silently steal or extend another worker's claim.

A reviewed rootless launcher (not an agent-accessible Docker socket) creates a
new unprivileged container and disposable worktree per task. Task code receives
no GitHub token, private key, SSH agent, host home or cloud metadata access;
drop all capabilities, enforce CPU/RAM/PID/time/disk limits and no network.
Inference can use Ollama in the **same task container** on loopback with preloaded
read-only model weights. Never expose a host Ollama port to make this work.
Dependency restore requires a separately reviewed allowlisted preparation stage,
not opening arbitrary egress to hostile code. Destroy the task environment on
completion, timeout or lease loss; return only bounded artifacts to a trusted
scanner/broker. An independent authorized broker can publish proposals only after
fence, policy, budget and artifact checks; it must not execute returned code.
No privileged host workflow executes consumer PR code.

This can make authorized runtime tasks unattended, but a small local model is
not proof of correct refactors, reliable tool use, independent approval or safe
merging. Existing quality/review/release gates remain mandatory. Implementing
and independently reviewing that supervisor, durable lease adapter, credential
broker and publisher is still required; opening this shell does not activate them.

## Security boundary, shutdown and cleanup

Loopback protects against network clients, not other processes in the container.
Ollama's local API has no authentication. Extensions, generated shell commands,
dependencies and model output are untrusted; do not run them with host credentials.
Dev Containers may inherit VS Code credential helpers/agent access; use a clean
profile and disable Git credential sharing/agent forwarding before opening.
Containers share a host kernel and are not VMs. Use a disposable VM for hostile
code and separately enforce egress if a strict no-exfiltration guarantee is needed.
This configuration routes inference locally; it is **not** a network firewall.
SDK/image/extension/model downloads contact public registries, and the editor,
Git, extensions or malicious code could still send data externally.

Stop foreground Ollama with Ctrl+C; `ollama stop qwen2.5-coder:1.5b` unloads a model,
not the server. Reopening locally closes/stops the Dev Container. Weights stay
outside the repository in a named volume; remove a model with
`ollama rm qwen2.5-coder:1.5b`. To erase local model storage after stopping and
removing its container, remove only `softwarefactory-local-ai-models` with
`docker volume rm softwarefactory-local-ai-models`. Never run broad volume prune.
Codespaces storage lifetime follows that Codespace: delete it to reclaim storage.
OCI cleanup:

```sh
docker compose -p sf-local-ai -f .devcontainer/compose.oci.yaml down
# Only after exporting wanted diffs: deletes this project's workspace AND weights.
docker compose -p sf-local-ai -f .devcontainer/compose.oci.yaml down --volumes
```

Never commit weights, local Continue history, model caches, credentials or prompts.
The narrow `.gitignore` rules are defense in depth, not a secret scanner.

## Deterministic validation

```sh
npm ci --ignore-scripts
node --test tests/engineering-factory/local-ai-sandbox.test.mjs
node tools/engineering-factory/run.mjs --smoke
```

Configuration tests require no Docker, cloud account, credentials, inference or
network. The sandbox test also enforces 98% line and 95% branch coverage on the
synthetic control component independently of the factory coverage inventory.
They do not prove container/extension compatibility or actual egress
isolation. Test an image build and interactive inference separately on the chosen
host before relying on it; never infer billing authorization from passing tests.

References: [Ollama local-only mode](https://docs.ollama.com/faq),
[official VS Code integration](https://docs.ollama.com/integrations/vscode),
[Continue config](https://docs.continue.dev/reference),
[Continue offline setup](https://docs.continue.dev/guides/running-continue-without-internet).
