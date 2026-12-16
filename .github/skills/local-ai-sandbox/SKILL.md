---
name: local-ai-sandbox
description: Engage the opt-in local-only Ollama development sandbox, or inspect the disabled OCI worker contract, without cloud models or live GitHub mutations.
license: Apache-2.0
---

# Local AI sandbox

Use from a trusted fresh SoftwareFactory checkout. Read
`docs/local-ai-sandbox.md` and `.devcontainer/worker-contract.json` first.
Never interpret opening a sandbox as authority to spend money or mutate GitHub.

1. Run `node --test tests/engineering-factory/local-ai-sandbox.test.mjs`.
   Missing dependencies must be restored with `npm ci --ignore-scripts` in the
   trusted checkout, not in an untrusted consumer PR.
2. Local: use VS Code **Dev Containers: Reopen in Container**. Codespaces:
   require owner-verified included capacity and a $0 spending hard stop before
   explicit creation; otherwise stop. Never provision cloud resources yourself.
3. In the container run `sh .devcontainer/local-ai.sh serve`. In another terminal
   run `sh .devcontainer/local-ai.sh pull`, then `health`. This downloads public
   model weights only. Do not sign in to a model provider or select cloud models.
4. Select `.continue/config.yaml` as the local Continue configuration using the
   documented copy procedure. Use chat/edit, review the diff, and run tests.
   Never let model output approve its own changes or change authorization.
5. OCI: use the documented Compose command only on an already bootstrapped,
   owner-authorized host. The supplied container is a development shell, not a
   live task dispatcher. Report `LIVE_ADAPTER_NOT_IMPLEMENTED` for requests to
   start autonomous GitHub work. Do not synthesize a token, lease, budget receipt,
   repository allowlist, supervisor, or cloud account.
6. Shut down using the documented environment-specific cleanup. Never forward
   11434, mount a Docker socket, attach host credentials, or enable privileges.

No human interaction is needed for routine local inference after startup.
Unattended repository work requires the separately reviewed adapter and one-time
bootstrap specified in the contract; this skill does not supply either authority.
