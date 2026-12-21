# Architecture (0.1.0)

## Current module boundaries

SoftwareFactory uses GitHub as its work inventory and orchestration authority. The code on `main` and the target operating model are not the same: a compiled workflow, positive shadow decision, or merged implementation is not proof of an authorized, unattended delivery.

1. **Node.js `26.13.1` ESM control plane** (`tools/engineering-factory/`, `tools/engineering-coordinator/`): Decision evaluators, evidence validation and read-only adapters. The coverage reporter enforces `>=98%` source line and `>=95%` branch coverage per executable component and overall.
2. **`.NET 11.0.101` + Microsoft Agent Framework `1.28.0` GA inner specialist engine** (`src/SoftwareFactory.Agents/`): Standalone synthetic specialist workflows, not the live dispatch path. Coverlet enforces `>=98%` line and `>=95%` branch coverage in `tests/SoftwareFactory.Agents.Tests/`. This engine supersedes the optional Rust experiment and does not depend on retired GitHub Models.
3. **Read-only live Canvas extension (`.github/extensions/factory-board/`, `#135`)**: Renders live milestones, open/closed issue activity, open/merged PR checks and review decisions, and merge-queue position/status without write credentials (it does not display lane ownership, CAS leases, or OTLP telemetry).

Evaluators are deterministic, metadata-only, read-only and fail-closed. Trusted adapters establish the origin and freshness of evidence; a shadow result never grants dispatch or merge authority. Privileged Actions jobs, where present, are separate from evaluators and untrusted PR builds. An isolated GitHub-hosted task, its exact-head CI/review evidence, and a healthy `main` after native Squash Merge Queue integration are distinct stages. Local Aspire and loopback OTLP are for development and hosted synthetic verification, not durable state or a dependency on a laptop. The zero-Python guard remains `tools/engineering-factory/no-python-guard.mjs`.

## Five independent operating loops

The [loop contracts](delivery-lifecycle.md#five-operating-loop-contracts) describe the target operating model. Each loop has a GitHub-hosted trigger, a bounded execution lane, a measured outcome, and independently replayable evidence. They work together by consuming verified receipts, not by sharing credentials or granting each other authority.

| Loop | Responsibility and evidence handed forward |
| --- | --- |
| Intake | Validates incoming work, checks ownership and prerequisites, and records ready, deferred or rejected with reasons. A ready receipt is not a claim or permission to dispatch. |
| Code and test | Works only within an admitted lane; preserves the review and coverage gates; hands off the tested revision, merge record and verified healthy `main`. |
| Release and deploy | Validates a specific reviewed artifact for a specific environment under repository-local policy. Records verified release, rollback or explicit not-applicable status; merge alone never authorizes deployment. |
| Monitor and evaluate | Independently reads main/release health, reconciles missing observations, and emits attributed health, cost, recovery and KPI evidence. Missing data remains unknown; unhealthy or unverified dependencies block promotion. |
| Learn and reflect | Compares accepted outcomes, proposes a reviewable improvement or revert, and sends it back through intake. It cannot change policy, deploy, or move another repository's work. |

Autonomy means a loop can resume and run without routine human action **within its approved scope**, not that it can approve its own changes. Intake and monitoring can continue when a release is blocked; a downstream action cannot proceed without its input receipt. A stop is repository- and action-scoped and must leave peers untouched. Production release, new privileges, external telemetry and any paid usage retain separate approval.

`Jamula/SoftwareFactory` is the first onboarding target, using its native
GitHub-hosted M01 control plane rather than installing its own consumer
package. Every cycle checks current security and quality at the evidence
boundaries. Track confirmed faults in an existing or new GitHub issue,
repair within the exclusive owner lane, and verify the resulting revision.
An inherited failure, missing security disposition, or passing candidate PR
without healthy `main` cannot clear the gate.

## Layered `v2` architecture, sequence, and data flow

### 1. Layered system architecture diagram

![SoftwareFactory v2 system architecture showing outer GitHub orchestration, the Node control plane, the standalone .NET specialist engine, and protected integration](images/diagrams/architecture-layered-system.svg)

### 2. Target cross-runtime orchestration and checkpoint resume sequence diagram

> **Implementation boundary:** `run.mjs` does not spawn `SoftwareFactory.Agents` or transmit a live `WorkItemContract`. The specialist engine runs independently via its synthetic CLI (`--smoke` / `--benchmark`) and explicit-start AppHost resource. Native `copilot-swe-agent[bot]` is the intended M01 worker; the diagram shows a possible M02 integration, not an accepted M01 dependency or a live connection.

![Target cross-runtime orchestration and SHA-256 checkpoint resume sequence diagram from factory-orchestrator.lock.yml and Node 26 run.mjs to .NET 11 MAF executors and Squash Merge Queue](images/diagrams/architecture-cross-runtime-sequence.svg)

### 3. 9-link W3C `traceparent` provenance and anti-rogue data flow diagram

![Nine-link W3C traceparent causal provenance chain flowing into anti-rogue-audit.mjs circuit breaker with Kaizen scorecard approval or immediate repository kill switch](images/diagrams/architecture-traceparent-provenance.svg)

### `tools/engineering-factory/` — policy evaluators, admission/audit gates, metadata adapters, and telemetry

- **Pure policy, coverage, review, and Squash Merge Queue evaluators** (zero I/O, rejecting sparse arrays and stale heads; receipt/boundary verifiers such as `coverage-evidence.mjs`, `platform-merge-gates.mjs`, `protected-squash.mjs`, `automode-enqueuer.mjs`, `queue-reread.mjs`, `anti-rogue-audit.mjs`, `curated-lessons.mjs`, `consumer-onboarding.mjs`, and `run.mjs` inspect own enumerable data descriptors to reject `Proxy` traps, getters, and custom prototypes, whereas `core.mjs`, `review-history.mjs`, `review-batch.mjs`, and remaining snapshot evaluators check own-key presence and read properties directly—requiring callers/adapters or `protected-squash.mjs` to strip getters/proxies and supply trusted, normalized plain JSON data upstream):
  - `core.mjs`: validates closed version-1 repository policies (`validPolicy`) and normalized plain-JSON snapshots (`evaluate`), returning frozen `{ state, reason, shadow: true }` decisions. `policySource: "trusted-default-branch"` and snapshot fields are caller assertions rather than proof of live authority—adapters must enforce independent upstream default-branch provenance validation before invoking `evaluate`.
  - `coverage-evidence.mjs`: validates exact-head component and aggregate line/branch counts (`coverageEvidence`, `coverageFromNodeSummary`) against SoftwareFactory's `98%/95%` floor or consumer `>=95%/90%` (preserving stricter floors such as Spellbook `97%/90%`), requires reviewed justifications for branchless (`0/0`) components, and reconciles effective `main` ruleset, fork-PR, `merge_group`, `CodeQL`, summary-finding, and `minimum_coverage >= 98` gates (`verifyCandidateGateReceipt`).
  - `review-history.mjs` and `review-batch.mjs`: normalize chronological review sequences (permitting exact-head allowlisted `copilot-pull-request-reviewer[bot]` `COMMENTED` reviews with `summaryDisposition: "clear"` only on `Jamula/SoftwareFactory`, while requiring formal `APPROVED` for all consumers) and batch inline plus summary-only findings.
  - `platform-merge-gates.mjs`, `protected-squash.mjs`, `automode-enqueuer.mjs`, `merge-queue-slo.mjs`, `integration-train.mjs`, `portfolio-train-benchmark.mjs`, `queue-inspection.mjs`, `queue-reread.mjs`, and `main-health-audit.mjs`: compose candidate platform checks, serialized shadow squash state machines with post-merge `main` health verification, zero-trust Automode Merge Queue enqueue/dequeue planning (`#8`, `#10`), inert GraphQL `enqueuePullRequest` (`expectedHeadOid`, `jump: false`) request builders, queue SLOs, and multi-wave integration-train simulations (`#16`).
- **Outer `gh-aw` verification, `$0` billing admission, 9-link anti-rogue audit, Kaizen, and multi-agent boundaries**:
  - `gh-aw-lock-verifier.mjs` (`#5`): verifies the repository-wide `github/gh-aw` `v1.4.8` pin, the Protocol v3 factory orchestrator, `.md` ↔ `.lock.yml` SHA-256 frontmatter/body integrity, trigger parity, `safe-outputs` read/write separation, and `persist-credentials: false`.
  - `billing-hardstop-smoke.mjs` (`#105`), `cloud-agent-admission.mjs` (`#7`), `budget.mjs`, `capacity-scale.mjs`, and `worker-ladder-handoff.mjs`: enforce provider-level `$0` overage hard-stops (`1 AI credit = $0.01`) across AI Credits, Copilot Premium Requests, and Cloud Sandboxes/Actions, reject missing or estimated AI-credit accounting before dispatch (treating `gh-aw` `max-ai-credits` / `max-daily-ai-credits` as soft caps only), and gate `1→2→4→8→10→12` worker scaling.
  - `anti-rogue-audit.mjs` (`#9` / `#137`), `ai-credit-scorecard.mjs` (`#18`), and `optimistic-improver.mjs` (`#137`): verify the unbroken **9-link W3C `traceparent` causal provenance chain** (`Issue/Event deliveryId -> gh-aw .lock.yml SHA-256 -> git-ref CAS lease generation -> Mission Control taskId/sessionId -> signed commit SHA -> exact-head CI/CodeQL/coverage receipts -> independent review ID -> Merge Queue squash SHA -> verified main receipt`), trip deterministic kill-switch circuit breakers outside the agent loop on protected control-plane touches or out-of-lane edits, compute read-only AI-credit scorecards, and evaluate bounded `>=5`-outcome Kaizen improvement/auto-revert cohorts.
  - `curated-lessons.mjs` (`#14`), `contract-routing.mjs`, `locked-build-cache.mjs` (`#15`), `ci-stage-benchmark.mjs` (`#15`), `validation-diagnosis.mjs`, `factory-board.mjs` (`#135` live milestone, issue, PR check/review, and merge-queue snapshot projection), `mcp-agent-connector.mjs` (`#136`), and `workstation-preflight.mjs` (`#66`): selective provenance-bound repository guidance/lessons memory, subsystem fast-feedback routing, poison-safe build-cache verification, read-only Canvas board snapshots, deferred Codex/Claude MCP isolation, and optional workstation preflight.
  - `consumer-onboarding.mjs` (`#13`), `customer-one-usability-scorecard.mjs`, `spellbook-pilot-readiness.mjs` (`#11`), `familytree-pilot-readiness.mjs` (`#36`), `familyhub-pilot-readiness.mjs` (`#12`), and `pilot-readiness.mjs` (`#10`): enforce the 3-stage consumer onboarding rubric, independent `1`-commit rollback, and pilot exit dossiers across **`M03` Spellbook → `M04` FamilyTree → `M05` FamilyHub**.
- **Read-only GitHub metadata adapters and unified shadow CLI** (bounded unauthenticated reads, `<= 262,144`-byte payload cap, no write credentials):
  - `run.mjs`, `shadow-runtime.mjs`, `event-envelope.mjs`, `issue-event.mjs`, `pull-signals.mjs`, `shadow-dispatch-ledger.mjs`, and `local-shadow-host.mjs`: provide the unified CLI (`--smoke`, `--inventory`, `--reconcile-pull`, `--reconcile-issue`, `--reconcile-event`, `--plan-lanes`, `--evaluate-squash`, `--verify-admission`, `--verify-m01-readiness`, plus `--receipt`), bounded same-repository REST reads that discard raw user prose, and cross-run `work-queue-cas`-bound reservation checks.
- **Local and hosted synthetic Aspire `17.0.0` / OpenTelemetry boundary**:
  - `apphost.cs`, `telemetry.mjs`, `local-otel-sdk.mjs`, `aspire-smoke.mjs`, `aspire-telemetry-smoke.mjs`, `aspire-hosted-receipt.mjs`, `verify-dashboard-export.mjs`, `verify-dashboard-api.mjs`, `verify-dashboard-metric-receipt.mjs`, `inspect-dashboard-metric-schema.mjs`, and `no-python-guard.mjs`: register both `synthetic-shadow` (Node `26.13.1`) and `maf-specialist-shadow` (`.NET 11.0.101`) with `WithExplicitStart()` under Aspire AppHost (`17.0.0`). Hosted Linux and Windows CI workflows currently start and verify authenticated loopback OTLP traces, correlated structured logs, and SQLite-persisted metrics for the Node `synthetic-shadow` resource (`#17`, `#118`), while `maf-specialist-shadow` runs headlessly in `dotnet-agents.yml` and hosted dashboard telemetry verification for the `.NET` resource remains outstanding.

### `tools/engineering-coordinator/` — lane planner, git-ref CAS queue, and SQLite fencing

- **Cross-run Git-Ref CAS & lane planning**:
  - `work-queue-cas.mjs` (`#6`): implements the SoftwareFactory Protocol v3 non-force git-ref Compare-and-Swap (`CAS`) contract for `refs/heads/work-queue`: exclusive leases, fencing, heartbeat renewal, crash recovery, terminal transitions and bounded TTLs (`<= 3,600,000 ms`). On 2026-12-21 the same-repository ref read returned HTTP 404. This is absent for the occupancy check, not proof of a provisioned store, protected writer, or ready-to-run lane. `gh-aw` v1.4.8's v5 queue reader is not deployed.
  - `chief-of-staff.mjs` (`#214`): validates a handoff, replay, and stop/recovery evidence. GitHub-hosted staging artifacts and local SQLite do not prove durable cross-run reconstruction. The [coordinator proof](chief-of-staff.md#reproducible-hosted-persistence-proof) needs separately authorized GitHub-hosted runs and independent source attestation.
  - `project-config.mjs` and `planner.mjs`: validate closed project schemas (`config/engineering-coordinator.schema.json`), disjoint lane/subsystem `knowledgeMap` ownership, acyclic task dependencies, risk ceilings, aging priority, and critical-path tie-breaking.
  - `retry.mjs`, `provider-adapters.mjs`, `coordinator.mjs`, and `review-provider.mjs`: enforce bounded exponential retry with `retry-after`, `readAfterUncertainWrite` reconciliation, `AbortController` cancellation on lease loss, and capacity-gated shadow Copilot review intent claims.
- **Local `node:sqlite` harness stores**:
  - `sqlite-state-store.mjs`, `event-journal.mjs`, and `review-intent-store.mjs`: provide transactional local generation leases, a bounded 10,000-entry deduplicated event journal, and write-once `repo:pr:head` review intents for local testing (ephemeral Actions runner disks are never used as cross-run authoritative lease storage).

### `src/SoftwareFactory.Agents/` — `.NET 11.0.101` + Microsoft Agent Framework `1.28.0` GA (`#14`, `#16`)

- **Pregel superstep specialist workflow (`SpecialistWorkflowEngine`)**: Executes `PlannerExecutor` → `CoderExecutor` → parallel `AddFanOutEdge` (`TestAndCoverageExecutor` + `SecurityAndReviewExecutor`) → `AddFanInBarrierEdge` (`GateAggregatorExecutor`) → bounded repair loop (`MaxRepairIterations <= 5`) or terminal `DecisionOutputExecutor`.
- **Ownership & offline shadow guards (`WorkItemContract`, `PathOwnershipGuard`, `GitHubCopilotAgentAdapter`)**: Reject protected control-plane paths without human sign-off, out-of-lane paths, cross-repository mismatches, and non-offline `IChatClient` instances in shadow mode (`<CopilotSkipCliDownload>true</CopilotSkipCliDownload>`).
- **Cryptographic JSON checkpointing & OTel (`IntegrityVerifiedJsonCheckpointStore`, `LocalOtlpBootstrap`)**: Implements atomic, SHA-256 integrity-verified `ICheckpointStore<JsonElement>` (`priorSuperstepsRepeated: 0` on resume) and emits W3C `traceparent`-correlated spans on `ActivitySource("Microsoft.Agents.AI.Workflows")` and `ActivitySource("SoftwareFactory.Agents")` to authenticated loopback OTLP. See [MAF inner orchestration](maf-inner-orchestration.md).

## Workflows and effective `main` protection boundary

SoftwareFactory maintains `15` registered workflows (`17` source and compiled files under `.github/workflows/`, documented in [Workflow guide](workflows.md)):

1. `factory-orchestrator.md` + `factory-orchestrator.lock.yml` (**Factory gh-aw outer orchestrator**): SHA-256 hash-locked `github/gh-aw` (`v1.4.8`) outer orchestrator with restored deterministic `shadow` / `smoke` / `verify-lock` jobs, the Protocol v3 CAS handoff, and staged read-only outputs across `workflow_dispatch`, 10-minute `schedule`, `issues`, `workflow_run`, and `push` (`main`). The generated agent and detector are hard-disabled, the v5 queue reader is absent, and the workflow has no pull-request trigger; the observed `FACTORY_GHAW_ENABLED=true` value is not live dispatch authorization.
2. `factory-automode-enqueue.yml` (**Factory automode Merge Queue gatekeeper**): separate read-only `evaluate` and privileged `apply-queue-actions` jobs, gated on `vars.FACTORY_KILL_SWITCH != 'true' && vars.FACTORY_AUTOMODE_ENABLED == 'true'`. Workflow eligibility does not override exact-head review, required checks, protected-path authorization, or cohort admission.
3. `validate.yml` (**Factory validation**): exact-head Linux Node `26.13.1` test/`98%-95%` coverage gate, poison-safe exact-lockfile `~/.npm` + NuGet + `Aspire.Cli 17.0.0` caching (`#15`/`#174`), isolated Linux Aspire OTLP/SQLite runtime validation, `build-test`, and `upload-coverage-javascript`.
4. `dotnet-agents.yml` (**.NET MAF specialist agents**): exact-head Linux and Windows `.NET 11.0.101` MAF `1.28.0` GA build, poison-safe NuGet cache, `18` xUnit tests with Coverlet `98%/95%` gate, and `--smoke` / `--benchmark` CLI verification.
5. `windows-aspire.yml` (**Windows Aspire runtime**): exact-head `windows-aspire-runtime` check on `windows-latest` with poison-safe `~/.npm` + NuGet + `Aspire.Cli 17.0.0` caching, scoped ephemeral PEM TLS trust, loopback HTTPS OTLP API readback, and SQLite metric receipt verification.
6. `shadow-reconcile.yml` (**Factory shadow reconciliation**): default-off (`FACTORY_SHADOW_ENABLED=true`) manual `workflow_dispatch` fallback listener running `run.mjs` (`--inventory`, `--reconcile-issue`, etc.) on protected `refs/heads/main`.
7. `reusable-replay-smoke.yml` (**Reusable replay smoke**): exercises the pinned consumer reusable workflow (`afc3d223f287b029db32672908097efc67a259c9`) on contract changes, `merge_group`, and `main`.
8. `shadow-tests.yml` (**Engineering factory shadow replay**): `workflow_call` synthetic replay of pinned SoftwareFactory tests (`1208481843e73d1d2506085c654e84255303541d`); [docs/consumer-shadow-tests.yml](consumer-shadow-tests.yml) remains an inert example pinned to `fbecbf99b4c8e1696194bd6fa5220b2328cd1379`.
9. `otel-sdk-lock-evidence.yml` (**OpenTelemetry SDK dependency evidence**): isolated `@opentelemetry/*` lockfile integrity and registry provenance check on same-repo PRs.
10. `copilot-setup-steps.yml` (**Copilot Setup Steps**): pre-firewall Node `26.13.1` + `.NET 11.0.101` dependency restore setup for native GitHub Copilot Cloud Agent (`copilot-swe-agent[bot]`, `#10`).
11. `reusable-automode-enqueue.yml`: default-disabled, caller-scoped read-only Automode shadow eligibility receipt with paired workflow/evaluator SHA verification.
12. `reusable-kpi-telemetry.yml`: default-disabled caller-local historical-proxy KPI artifact with no cross-repository export.
13. `reusable-board-pages.yml`: default-disabled read-only static board bundle builder; consumer deployment remains separately authorized.
14. `deploy-pages.yml` (**SoftwareFactory Live Board Pages**): repository-hardcoded build and `pages: write` deployment for `Jamula/SoftwareFactory` only.
15. `autonomous-onboarding.md` + `autonomous-onboarding.lock.yml`: manual, owner-authorized Stage 0 audit path gated by both `FACTORY_GHAW_ENABLED` and `FACTORY_GHAW_ONBOARDING_ENABLED`; the source agent remains disabled and output is review-only.

### Ruleset vs. independent review reconciliation

The `main` protection contract combines repository `Default-Branch-Ruleset` (`28054442`) and organization ruleset (`16162572`). Read both effective rulesets and the exact head again before relying on them for any admission decision.

- **Repository ruleset contract (`28054442`)**: `build-test`, `upload-coverage-javascript`, and `windows-aspire-runtime` from trusted producers, strict base freshness, `minimum_coverage: 98`, zero allowed coverage drop, required thread resolution, squash-only integration and native `ALLGREEN` Merge Queue. The 2026-12-21 read confirmed active enforcement, zero bypass actors, stale-review dismissal, `0` native approving reviews and `ALLGREEN` squash. It also returned `review_on_push: true`, whereas [the contributor standard](../CONTRIBUTING.md) says `false`. This is a governance discrepancy for the owner to reconcile, not permission to change the ruleset or waive exact-head independent review.
- **Enforced by organization ruleset (`16162572`)**: `CodeQL` (`medium_or_higher` security alerts, `errors_and_warnings` alerts), secret-scanning alert resolution, linear history, and non-fast-forward/deletion protections.
- **Exact-head independent review & summary-finding enforcement (`required_approving_review_count: 0` ruleset gap)**: because GitHub's `pull_request` rulesets set `required_approving_review_count: 0` and inline thread resolution does not clear summary-only review text, SoftwareFactory's evaluators (`core.mjs`, `review-history.mjs`, `verifyCandidateGateReceipt`) require verified exact-head independent review from `trustedReviewers` (`APPROVED`, or allowlisted `copilot-pull-request-reviewer[bot]` `COMMENTED` on `Jamula/SoftwareFactory`) with `summaryDisposition: "clear"`, zero unresolved inline or summary-only findings, and zero blocking reviews. Fork PRs skip platform runtime/coverage-upload jobs and fail closed (`FORK_PR_PLATFORM_GATES_UNTRUSTED`).

## Current milestone status (`M01`–`M05`)

- **`M01` Autonomous SoftwareFactory**: All `10 / 10` original foundation issues are closed; [the cycle manifest](evidence/m01-19-cycle-receipts.json) remains `accepted: false` and `0 / 3`. The compiled outer workflow provides deterministic shadow/smoke/lock verification and staged handoff; the generated agent and detector are disabled. The separate Automode apply job can update or enqueue an eligible PR under its own gates, but no integrated unattended delivery has been accepted. Both `FACTORY_GHAW_ENABLED` and `FACTORY_AUTOMODE_ENABLED` were `true` on 2026-12-21. The latter conflicts with the blocked-cohort expectation recorded by [#259](https://github.com/Jamula/SoftwareFactory/issues/259); resolve it explicitly before any cohort. Flags are not approval or billing evidence.
- **`M02` Fast SoftwareFactory**: The standalone MAF engine, locked CI cache, read-only Canvas/Pages board, audit/Kaizen evaluators, and local MCP transports have landed. Remote transport, live opt-in learning, persistent forecasting and runtime experiments have separate gates. The [matched acceptance receipt](https://github.com/Jamula/SoftwareFactory/issues/315) still needs at least five comparable accepted outcomes; M02 does not unblock or gate M01, nor is it a consumer activation prerequisite.
- **`M03` → `M04` → `M05`**: Consolidated M01 acceptance precedes Stage 2 activation. The shared [consumer contract](consumer-adoption-contract.md) ships, but portable pin/rollback evidence ([#193](https://github.com/Jamula/SoftwareFactory/issues/193)) and authorized hosted Stage 0/1 proof ([#230](https://github.com/Jamula/SoftwareFactory/issues/230)) remain open. Stage 2 receipts proceed strictly in order: [Spellbook #11](https://github.com/Jamula/SoftwareFactory/issues/11) (`>=97%/90%`, WebKit/iOS/release checks, cap 2), [FamilyTree #36](https://github.com/Jamula/SoftwareFactory/issues/36) (`>=95%/90%` or stronger, cap 1, synthetic genealogy only), then [FamilyHub #12](https://github.com/Jamula/SoftwareFactory/issues/12) (freeze lift, formal exact-head `APPROVED`, fresh base, production isolation). Disabled wiring or denied shadow runs do not count as Stage 2.
- **Travel** ([#316](https://github.com/Jamula/SoftwareFactory/issues/316)): Included as a fourth, separately gated onboarding track. Reuse thin pinned workflows and Travel-owned policy with `.NET` validation, `>=95%/95%` coverage or stricter effective gates, and no private travel or booking data. The [approved planning order](roadmap.md#consumers-and-travel-onboarding) allows an independent post-M01 proof without reordering the three existing consumers or granting live authority over Travel.

Every consumer pins an immutable 40-hex commit SHA, retains its own CI, permissions, `$0` overage hard-stops, and kill switch, and can revert onboarding in `1` commit without affecting `Jamula/SoftwareFactory` or peer consumers.

### GitHub-hosted execution topology

![GitHub orchestration, durable coordinator state, conditional workers, protected integration and independently authorized repositories](images/github-orchestration-v2.svg)

GitHub issues, PRs, rulesets, and supported GitHub-hosted runners/sandboxes orchestrate all work; no personal laptop or open chat is ever part of the operational path. See [local development](local-development.md), the [remaining work and approval order](roadmap.md#remaining-work-and-approval-order) and the [acceptance test cases](acceptance-test-plan.md).
