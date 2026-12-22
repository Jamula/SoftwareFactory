# Operations and troubleshooting

## Current operational posture (`M01` `10 / 10` original issues closed; live exit `0 / 3` recorded)

SoftwareFactory operates with **GitHub as the orchestrator**—never a laptop daemon, local polling loop, or open chat session:

- **Outer orchestration (`#5`, `#6`)**: `.github/workflows/factory-orchestrator.md` + SHA-256 hash-locked `.lock.yml` (`github/gh-aw` `v1.4.8`, `safe-outputs` `staged: true`) has `FACTORY_GHAW_ENABLED=true`, but its implemented modes remain `shadow` / `smoke` / `verify-lock`. `FACTORY_AUTOMODE_ENABLED=true` admits the separate exact-head queue gatekeeper, whose `apply-queue-actions` job can update a branch and enqueue an eligible PR but has no dequeue path. That setting conflicts with [#259's blocked-cohort expectation](https://github.com/Jamula/SoftwareFactory/issues/259) and must be reconciled before admission. The manual fallback `.github/workflows/shadow-reconcile.yml` (`vars.FACTORY_SHADOW_ENABLED == 'true'`) and non-force git-ref Compare-and-Swap (`CAS`) leases are separate guarded surfaces.
- **Admission & `$0` billing hard-stops (`#7`, `#105`)**: Provider-level stops, effective payer scope and non-estimated, repository-attributed included capacity are separate checks. `billing-hardstop-smoke.mjs` and `cloud-agent-admission.mjs` fail closed when the required evidence is missing. Configured budgets do not establish live admission or `$0` observed incremental spend.
- **Inner specialist engine & Merge Queue (`#8`, `#14`, `#16`)**: `.NET 11.0.101` + Microsoft Agent Framework `1.28.0` GA (`src/SoftwareFactory.Agents/`) executes shadow Pregel supersteps with SHA-256-verified checkpoints (`priorSuperstepsRepeated: 0`). `main` uses **GitHub Native Squash Merge Queue** (`Default-Branch-Ruleset` `28054442`, `ALLGREEN`). The observed `review_on_push: true` differs from the documented `false` target; neither setting replaces exact-head independent review.
- **Consumer rollout (`M03` → `M04` → `M05`)**: Shared onboarding contract (`#13`) is closed; external consumer pilots remain disabled at rest (`mode: "disabled"`, `killSwitch: true`) in strict sequence: **`M03` `Jamula/Spellbook` (`#11` P0)** → **`M04` `Jamula/FamilyTree` (`#36` P1)** → **`M05` `FamilyHub` (`#12` P1)**.

### M01 rollout checkpoint (2026-12-22 UTC)

**Blocked: `accepted: false`, `0 / 3` unattended cycles.** This is a point-in-time operator record, not a live receipt or authorization. See the [milestone](https://github.com/Jamula/SoftwareFactory/milestone/2) and [consolidated gate #261](https://github.com/Jamula/SoftwareFactory/issues/261).

| Gate | Verified | Still required |
| --- | --- | --- |
| Protected queue writer [#393](https://github.com/Jamula/SoftwareFactory/issues/393) | Private Jamula ASF Q-Writer installed only on `Jamula/SoftwareFactory` (repository ID `1471342715`), with Contents write and Metadata read. [Writer ruleset `30271985`](https://github.com/Jamula/SoftwareFactory/rules/30271985) restricts creation and updates to that App. [History ruleset `30271982`](https://github.com/Jamula/SoftwareFactory/rules/30271982) requires linear history and blocks force pushes and deletion with no bypass. Both target exactly `refs/heads/work-queue`; neither applies to `main`. | No queue ref was created (HTTP 404). No App key pair or workload federation policy exists. Verify a separately reviewed hosted identity, CAS-only behavior, retention and rollback. Repository-level App installation does not itself enforce the writer's exact-ref behavior. |
| Hosted recovery [#214](https://github.com/Jamula/SoftwareFactory/issues/214) | The existing validator and the orchestrator's staging path are available; neither writes the protected handoff for this proof. | Review a dedicated, default-disabled workflow on protected `main`. [GitHub workload federation](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/workload-federation-in-github-apps) is a keyless candidate in public preview, not configured trust. Bind any future policy to the exact workflow, repository, branch and allowed event; do not grant the generated outer workflow this identity. Verify included capacity and obtain separate owner authorization before the independently attested two-run CAS and fenced restart proof. Historical approval reconciliation stays in [#364](https://github.com/Jamula/SoftwareFactory/issues/364). |
| Native launch [#332](https://github.com/Jamula/SoftwareFactory/issues/332), [#394](https://github.com/Jamula/SoftwareFactory/issues/394) | GitHub reported native Copilot as assignable for the checked repository and caller; organization Cloud access remains **All repositories**. The queue-writer App is not a Copilot launch identity. | Verify an approved repository-scoped launch identity and user authorization. [Built-in gh-aw assignment](https://github.github.io/gh-aw/reference/copilot-cloud-agent/#authentication) requires a personal PAT in Actions, which is not allowed. The [GitHub Issues API user-token path](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api#using-the-issues-api) remains a candidate, not an installed launch path. Prove the disabled-at-rest handoff in #394 and native-agent exact-head CI in [#395](https://github.com/Jamula/SoftwareFactory/issues/395); do not assign an issue to test identity. |
| Billing [#334](https://github.com/Jamula/SoftwareFactory/issues/334), capacity [#279](https://github.com/Jamula/SoftwareFactory/issues/279) | Configured `$0` stop controls for AI Credits, Sandbox and Actions were observed. | Reverify effective scope and applicability for the intended payer and launch path. [Premium Requests](https://docs.github.com/en/copilot/reference/copilot-billing/request-based-billing-legacy/what-changed-with-billing) are a legacy plan meter; do not infer non-applicability from an empty report. The included credits view did not prove repository-attributed capacity. Keep #334 and #279 open; no balances or private reports are published. |
| Main health and review [#325](https://github.com/Jamula/SoftwareFactory/issues/325) | On `9252f6cd63aae7dfc64971ca2f09674babd6b26a`, [Factory validation](https://github.com/Jamula/SoftwareFactory/actions/runs/51190013695) and [Windows Aspire](https://github.com/Jamula/SoftwareFactory/actions/runs/51190013930) passed. The [outer run](https://github.com/Jamula/SoftwareFactory/actions/runs/51190013742) failed before jobs started because its concurrency queue was full, before the new ref rules were created. The earlier merged verifier patch is separate; its [exact-head review](https://github.com/Jamula/SoftwareFactory/pull/323#pullrequestreview-6446137752) was not clear. | Resolve the saturation in the existing CI lane and verify a successful outer run on the same protected head. Separately disposition the historical review gap without treating a post-merge recheck as pre-merge clearance. |

## Unified diagnostic CLI commands

```sh
# Deterministic synthetic smoke check + sanitized stage receipt
node tools/engineering-factory/run.mjs --smoke --receipt

# Read-only public metadata inventory, PR/issue/event reconciliation, lane planning, squash & admission gates
node tools/engineering-factory/run.mjs \
  [--inventory | --reconcile-pull | --reconcile-issue | --reconcile-event | \
   --plan-lanes | --evaluate-squash | --verify-admission | --verify-m01-readiness] \
  [--receipt]

# .NET 11.0.101 MAF 1.28.0 GA superstep + checkpoint smoke and 12/50/100 lane benchmark
dotnet run --project src/SoftwareFactory.Agents/SoftwareFactory.Agents.csproj --configuration Release -- --smoke
dotnet run --project src/SoftwareFactory.Agents/SoftwareFactory.Agents.csproj --configuration Release -- --benchmark
```

## Operational architecture, recovery sequence, and CLI data flow diagrams

### 1. Operational control plane & circuit-breaker architecture diagram

![Operational control plane and automated external circuit-breaker diagram mapping human operator controls and automated verifiers to deterministic fail-closed stop states](images/diagrams/operations-control-plane.svg)

### 2. Lease crash-recovery and post-merge wave-halt sequence diagram

![Lease crash-recovery and post-merge wave-halt sequence diagram showing stale worker generation fencing on refs/heads/work-queue and post-merge main health checks](images/diagrams/operations-lease-recovery-sequence.svg)

### 3. Unified `run.mjs` CLI and Kaizen telemetry data flow diagram

`run.mjs --receipt` serializes a sanitized JSON execution receipt to `stdout` only—its default `observe` adapter is a no-op and `run.mjs` constructs no OTLP SDK or exporter. Loopback OTLP export occurs only when an explicit local/AppHost bootstrap (`local-otel-sdk.mjs` + `telemetry.mjs` `createSignals`) injects an `observe` callback around the runner.

![Unified run.mjs CLI and Kaizen telemetry data flow diagram showing bounded input, nine CLI stage flags, sanitized stdout JSON receipts, optional loopback OTLP injection, and Kaizen cohort evaluation](images/diagrams/operations-cli-telemetry-dataflow.svg)

## Incident response and troubleshooting

| Symptom / reason code | Operational response |
| --- | --- |
| `.lock.yml` hash or trigger drift (`gh-aw-lock-verifier.mjs`) | Do **not** hand-edit `.github/workflows/factory-orchestrator.md` or `.lock.yml` independently; recompile with pinned `gh aw compile` (`v1.4.8`) in a dedicated workflow lane with human owner review |
| Outer orchestrator reports `Queue is full` before a job starts | Read run annotations, effective concurrency, counts by event and source head, and the oldest active and pending runs. Track in [#325](https://github.com/Jamula/SoftwareFactory/issues/325); do not repeatedly rerun, cancel in-flight work, or weaken CAS serialization to clear the symptom. Any recovery must preserve reconciliation of missed events and reverify the exact protected head. |
| `refs/heads/work-queue` CAS conflict or expired lease (`work-queue-cas.mjs`) | Run bounded CAS reconciliation via `reconcileWorkQueueRunStates({refStore, observedRuns, nowMs})` to fence stale generations; never force-push `refs/heads/work-queue` |
| Anti-rogue circuit breaker tripped (`anti-rogue-audit.mjs`) | Triggered outside the agent loop on protected control-plane edits (`.github/workflows/`, `*.lock.yml`, rulesets, policy, gate evaluators, kill switches), out-of-lane edits, retry-cap breaches, AI-credit burn spikes, `safe-outputs` threat flags, or post-merge `main` failures; keep `killSwitch: true` / `FACTORY_GHAW_ENABLED != 'true'` until human root-cause sign-off |
| Missing/estimated quota or overage risk (`BUDGET_UNKNOWN` / `PAID_OVERAGE_ALLOWED`) | Block dispatch immediately; reverify effective `$0` overage stops for every applicable meter and fresh included capacity attributable to the repository before resuming. |
| Post-merge `main` check or CodeQL failure (`main-health-audit.mjs`) | Halt subsequent Merge Queue wave dispatch (`HALTED_ON_POST_MERGE_MAIN_FAILURE`), remediate via reviewed PR through Squash Merge Queue, and record `mainRecoveryVerified: true` before unblocking dependents |
| Suspected credential exposure or unintended privilege | Disable `FACTORY_GHAW_ENABLED` and `FACTORY_SHADOW_ENABLED` repository variables, set consumer `killSwitch: true`, revoke only the affected repository-scoped `credentialId`, and follow [private security reporting](../SECURITY.md) |

## Emergency stop and independent `1`-commit consumer rollback

1. **SoftwareFactory pause**: Set `FACTORY_KILL_SWITCH=true` and `FACTORY_AUTOMODE_ENABLED=false`, and unset or set `FACTORY_GHAW_ENABLED=false` and `FACTORY_SHADOW_ENABLED=false` in GitHub repository variables (plus policy `killSwitch: true`) to block future orchestration, Automode enqueue ticks, and issue-intake callers/shared job. Set `FACTORY_ISSUE_INTAKE_ENABLED=false` to pause intake alone; unset or `false` also keeps intake disabled at rest. **Inspect and cancel any in-flight Actions runs or Cloud Agent sessions**, and **explicitly dequeue (`dequeuePullRequest`) any pending PRs already admitted to GitHub's Native Squash Merge Queue** (because the native merge queue operates independently of `gh-aw` and will still merge already-queued entries once `merge_group` checks pass unless withdrawn).
2. **Single-consumer rollback (`verifyIndependentRollback`)**: Set `mode: "disabled"` and `killSwitch: true`, revoke only that consumer's `credentialId`, revert its 2-file onboarding commit (`commitsToRevert === 1`) via reviewed PR, and verify `queuedLiveMutations === 0`. `Jamula/SoftwareFactory` and peer consumers remain unaffected. Preserve all audit receipts and git history.

## Telemetry, causal audit, and Kaizen measurement

Every autonomous cycle must preserve the unbroken **9-link W3C `traceparent` causal provenance chain** (`Issue/Event deliveryId -> gh-aw .lock.yml SHA-256 -> git-ref CAS lease generation -> Mission Control taskId/sessionId -> signed commit SHA -> exact-head CI/CodeQL/coverage receipts -> independent review ID -> Merge Queue squash SHA -> verified main receipt`, [#9](https://github.com/Jamula/SoftwareFactory/issues/9) / [#137](https://github.com/Jamula/SoftwareFactory/issues/137)). Track p50/p95 stage latencies, AI Credits (`1 AI credit = $0.01`, [#18](https://github.com/Jamula/SoftwareFactory/issues/18)), rework rates, and matched `>=5`-outcome Kaizen cohorts (`optimistic-improver.mjs`, auto-proposing revert specs on quality or cost regression) per [Engineering standards](engineering-standards.md). Never log raw issue prose, prompts, private genealogy/consumer records, or tokens.
