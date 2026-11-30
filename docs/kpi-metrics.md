# KPI & Decentralized Telemetry Specification

This specification defines the **standardized engineering KPIs, service-level objectives (SLOs), provenance rules, and decentralized telemetry surfaces** across `Jamula/SoftwareFactory` and independently opted-in repositories (`tools/engineering-factory/outcome-measurement.mjs`, `stage-aggregate.mjs`, `stage-latency.mjs`, `pr-iterations.mjs`, `coverage-evidence.mjs`, `telemetry.mjs`, `ai-credit-scorecard.mjs`, and `customer-one-usability-scorecard.mjs`).

> **Zero fabrication, telemetry-authorization & gate-supremacy invariant:** This specification is **neither live activation nor cross-repository telemetry authorization**. Velocity SLOs are diagnostic targets—never authorization to skip security scans, exact-head independent review, coverage floors, rulesets, or `$0` spend limits. Missing, stale, or incomplete evidence evaluates to `null` (`unknown`), **never `0`**, open work is reported separately as right-censored (`censored`), and no live autonomous velocity claims are asserted before consolidated `#10` pilot exit receipts (`>= 5` comparable accepted units for cohort multipliers) are independently verified. Deep implementation references: [engineering metric contract](engineering-metric-contract.md), [verified outcome reporting](verified-outcome-reporting.md), [stage latency decomposition](stage-latency.md), [anti-rogue & Kaizen loop](anti-rogue-and-optimistic-improvement.md), and [engineering velocity program](engineering-velocity.md).

![Hard merge gates versus velocity SLOs and Kaizen feedback loop diagram](images/diagrams/engineering-standards-gates-slos.svg)

---

## 1. Core Delivery, Quality, Autonomy & Spend KPIs

Every opted-in repository evaluates the same canonical KPI dictionary against its own authorized `repositoryId` (`authorizedRepositoryIds`, `1..32` positive integers; cross-repository blending fails closed):

| KPI | Canonical Key / Evaluator | Initial Objective | Stretch Objective | Fail-Closed Measurement Rule |
| --- | --- | --- | --- | --- |
| **Ready to First PR** | `ready->firstPr` (`VELOCITY_STAGE_OBJECTIVES`) | `p50 <= 10 min` (`600,000 ms`) | `<= 2 min` (`120,000 ms`) | Verified issue readiness → first candidate PR creation; open/unreached items are right-censored (`null` when zero completed samples) |
| **CI Required-Check Speed** | `ciEvent->lastRequiredCheck` (`VELOCITY_STAGE_OBJECTIVES`) | `p50 < 75 s` (`75,000 ms`, strict `<`) | `<= 30 s` (`30,000 ms`) | Trusted candidate event → completion of **last** required automated check (security, coverage, Linux/Windows runtime); single-job times never substitute for full CI |
| **Eligible-to-Merge Latency** | `eligible->merge` (`VELOCITY_STAGE_OBJECTIVES`) | `p95 <= 2 min` (`120,000 ms`) | `<= 30 s` (`30,000 ms`) | Fresh verified merge eligibility + authority → protected Squash Merge Queue receipt |
| **PR Turnaround (`creation->merge`)** | `creation->merge` (`VELOCITY_STAGE_OBJECTIVES`) | `p50 <= 10 min` (`600,000 ms`) | `<= 4 min` (`240,000 ms`) | Authoritative PR creation → protected merge (`draft->publish <= 3 min` / `1 min` stretch; `publish->merge <= 7 min` / `3 min` stretch; never reset on re-draft or head push) |
| **Post-Merge `main` Verification** | `merge->verifiedMain` (`VELOCITY_STAGE_OBJECTIVES`) | `p50 <= 2 min` (`120,000 ms`) | `<= 1 min` (`60,000 ms`) | Actual merge → exact merged commit independently verified healthy on default branch |
| **Accepted Throughput** | `measureAcceptedCohort` / `buildVelocityScorecard` | Measured baseline → `2x` / `5x` | `10x` / `15x` / `20x` / `25x` (`THROUGHPUT_CHECKPOINTS`) | Distinct comparable issues with verified acceptance, linked PRs, and exact merge-SHA `main` verification in `[fromMs, toMs)` per elapsed day; raw PR counts are secondary |
| **First-Pass Yield & Candidate Rework** | `prIterations` (`pr-iterations.mjs`) & `buildVelocityScorecard.rework` (`outcome-measurement.mjs`) | `1–2` candidate rounds (`rework.reworkRoundsPerAccepted <= 1.0`) | `1` candidate round (`reworkRounds === 0`, `rework.firstPassYield === 1.0`) | Counts distinct candidate `head` SHAs (`reworkRounds = candidateRounds - 1`) plus verified issue reopenings via `buildVelocityScorecard.rework.reworkRoundsPerAccepted` and `rework.firstPassYield`, separating same-head `infrastructureRetries` and `queueRevalidations` (`firstPass` reported on complete merged PRs only; `null` when open/censored; distinct from `.NET` MAF inner superstep repair `mafTelemetry.reworkRateBps` in `ai-credit-scorecard.mjs`) |
| **Exact-Head Line & Branch Coverage** | `coverageEvidence` (`coverage-evidence.mjs`) & `quality` | **SF:** `>= 98%` line / `>= 95%` branch; **Opted-in repo:** `>= 95%` / `>= 90%` or stricter local floor (e.g., `Spellbook >= 97% / >= 90%`) | Zero regressions; `100%` where profile-mandated | Exact `head` SHA match across every expected executable component **and** summed aggregate counts (never averaged percentages); `0` gate bypasses |
| **Routine Human Interventions** | `humanInterventions` (`outcome-measurement.mjs`) | `routineCount === 0` (`zeroRoutineVerified: true`) | `routineCount === 0` | Tracks `routineCount` separately from explicit owner `governanceCount`; missing or incomplete tracking returns unverified `status: "partial"` (when some accepted units have verified tracking and others do not) or `status: "unknown"` (when none do), keeping `routineCount: null` and `zeroRoutineVerified: false` (never `0`) |
| **Attributable Incremental Spend & Per-Meter Attribution** | `cost` (`outcome-measurement.mjs`), `telemetry.mjs`, `ai-credit-scorecard.mjs` & `#105` hard-stops | `$0.00` (`verified-zero`, `amountMicros: 0`) | `$0.00` (`overageHardStopUsdCents === 0`) | Repo-level attribution across Actions, Cloud Sandboxes, and AI meters is a **desired contract verified per meter** ([#205](https://github.com/Jamula/SoftwareFactory/issues/205))—never assumed as a GitHub billing fact merely from workflow context; unavailable/estimated attribution stays `unknown` (`null`, never `0`), while `#105` `$0` paid-overage hard-stops operate at the **account/org** level |

### Onboarding, value-milestone forecast & portfolio usability KPIs (`customer-one-usability-scorecard.mjs` & `#193`)

`evaluateCustomerOneUsabilityAndPortfolio(input)` tracks decentralized adoption overhead per authorized repository without a central telemetry service:

- **Read-only plan latency (`initialPlanMs`):** `<= 300,000 ms` (`<= 5 min`).
- **Stage 1 shadow integration (`basicIntegrationMs`):** `<= 900,000 ms` (`<= 15 min` after prerequisites).
- **Mandatory user-supplied settings (`mandatoryUserSettingsCount`):** `<= 5`.
- **Routine manual interventions / extra services / mandatory local installs / attributable spend:** `=== 0` each (`null` / `'unknown'` whenever incomplete; `'failed'` immediately on any observed breach).
- **Value-milestone forecast vs. actual drift (planned in [#193](https://github.com/Jamula/SoftwareFactory/issues/193) `evaluateValueMilestonePlan`):** Validates cohesive `valueOutcome`, `acceptanceCriteria`, and acyclic DAG dependencies before `"go"`, gates velocity forecasts on `MIN_FORECAST_VELOCITY_SAMPLES = 5` comparable completed samples (`null` / unforecasted below `5`—never invented ETAs), and keeps `ownerTargetMs`, `baselineForecastMs`, `revisedForecastMs`, and `verifiedCompletedMs` distinct on a supplied plan snapshot (because the evaluator is stateless, cross-run `baselineForecastMs` continuity requires caller-supplied or commit-audited prior state rather than in-function persistence).

---

## 2. Provenance Quarantine & Cohort Comparison Rules

Every KPI query and receipt enforces strict **provenance isolation** (`SCORECARD_PROVENANCES` in `stage-aggregate.mjs` and `evidenceClass` in `customer-one-usability-scorecard.mjs`):

1. **`verified-autonomous-outcome` (`verified-live`):** Independently verified, non-synthetic autonomous acceptance outcomes recorded from real GitHub-hosted delivery (`RUNNER_ENVIRONMENT === "github-hosted"` and `GITHUB_ACTIONS === "true"` establish runner hosting context only—hosted synthetic smoke and replay runs such as `run.mjs --smoke` and `shadow-tests.yml` still emit `source: "synthetic"` and stay in `synthetic-fixture`, never live outcomes). Eligible for `autonomousSpeedClaimEligible: true` **only** when `accepted >= 5` (`MIN_COMPARABLE_ACCEPTED_UNITS = 5`), rework and utilization are measured, `zeroRoutineVerified === true`, `cost.status === "verified-zero"`, and `quality.status === "passed"`.
2. **`synthetic-fixture` (`synthetic`):** Deterministic offline or CI-hosted synthetic replay/benchmark fixtures (`provisionalTargetsOnly: true`, `autonomousSpeedClaimEligible: false`). Mixing synthetic and verified-autonomous records fails closed with `PROVENANCE_ISOLATION_VIOLATION`.
3. **`historical-github-proxy` (`historical-proxy`):** Pre-autonomy public GitHub timing proxies (`issue-created-to-close`, `pr-created-to-merge`). Quarantined strictly under `historicalProxyContext` (`nonAutonomousProxyOnly: true`) and forbidden from populating autonomous throughput, stage latency, rework, cost, or multiplier fields (`PROVENANCE_ISOLATION_VIOLATION` / `EVIDENCE_CLASS_MIXING_FORBIDDEN`).

Matched-cohort improvement multipliers (`compareVelocityScorecards` across `2x`, `5x`, `10x`, `15x`, `20x`, and `25x` checkpoints) require two non-overlapping equal-duration windows of the **same `repositoryId`, `cohort`, and `provenance`**, `>= 5` comparable accepted units in both windows, passed quality with **identical `minLinePercent`/`minBranchPercent` floors and non-decreasing aggregate covered/total line and branch ratios** (`candidateCovered * baselineTotal >= baselineCovered * candidateTotal`—rejecting any coverage-ratio drop even if raw covered counts grow, while permitting code-size reductions that maintain or raise the ratio), non-increasing rework and human interventions, and verified non-regressing `$0` spend.

---

## 3. Decentralized Telemetry Architecture (Zero Code or Private-Data Centralization)

SoftwareFactory verifies whether engine improvements improve KPIs across repositories **without** shipping source code, prompts, issue prose, tokens, actor names, or private datasets (such as `Jamula/FamilyTree` genealogy data) to any central server.

![Sanitized loopback telemetry and privacy allowlist filter flow](images/diagrams/local-dev-sanitized-telemetry.svg)

### Layer A — Sanitized Per-Repository Execution Receipts (`telemetry.mjs` & `run.mjs --receipt`)

- **Shipped today (`tools/engineering-factory/telemetry.mjs` + `node tools/engineering-factory/run.mjs ... --receipt`):**
  - `createExecutionReceipt(input)` emits a schema-validated, hook-free JSON receipt (`schemaVersion: 1`, `shadow: true`, `liveDispatch: false`, `liveMerge: false`, `source`, `repositoryId`, `receiptId`, `observedMs`, `stage`, `outcome`, `reason`, `durationMs`, `stages`, `quota`, `cost`, `humanTouches`, `correlation`) and rejects unexpected keys, ES `Proxy` instances, and property getters. Note that `receiptId` (and `cohort` labels) are checked only for bounded alphanumeric/token syntax—not semantic PII—so producers must generate opaque, non-identifying `receiptId` values and never embed actor handles, branch/path names, or issue prose inside identifier tokens.
  - `receiptStageRows(receipt)` projects legacy stage-duration rows (`reconcile`, `dispatch`, `ci`, `review`, `merge`, `verify-main`, `acceptance`) for synthetic `aggregateStage(...)` in `stage-aggregate.mjs` only; passing them directly to `aggregateScorecardStages` or `buildVelocityScorecard` fails closed with `INVALID_SAMPLE`. Canonical KPI ingestion into `buildVelocityScorecard` is **Planned (not yet shipped)** and requires separate authoritative stage boundary timestamps (`startedMs`, `endedMs`), `cohort` / `provenance`, and completion/censoring `state` across the 7 canonical velocity stages ([#195](https://github.com/Jamula/SoftwareFactory/issues/195) / [#205](https://github.com/Jamula/SoftwareFactory/issues/205)).
  - Across autonomous runs, `tools/engineering-factory/anti-rogue-audit.mjs` verifies the unbroken 9-link W3C `traceparent` provenance chain from trusted GitHub `eventDelivery` through `verifiedMain`.
- **Shipped caller-local receipt workflow (`.github/workflows/reusable-kpi-telemetry.yml`, [#208](https://github.com/Jamula/SoftwareFactory/pull/208) / [#195](https://github.com/Jamula/SoftwareFactory/issues/195) Wave 1; Wave 2 dogfooding open):**
  - Exposes a read-only `workflow_call` workflow (`factory_ref`, `policy_path`, `enabled: false` default, `window_days`, `share_with_software_factory: false` default, `milestone_bucket`, `artifact_name`) that keeps all outputs in caller Actions storage (`learning_loop_shared: false`, zero external export) and emits **three distinct `schemaVersion: 1` JSON shapes** (only the third is accepted by `verifyAndQuarantineConsumerReceipts`):
    1. **Disabled status artifact** (`status: "DISABLED_BY_POLICY"`, `localArtifactOnly: true`) when `enabled: false`, `FACTORY_KILL_SWITCH` is set, policy is disabled, or neither local telemetry nor learning consent is enabled;
    2. **Active caller-local summary artifact** (`status: "KPI_RECEIPT_EMITTED"`, `localArtifactOnly: true`, `historicalProxySummary`) when `policy.telemetry.enabled === true` without both `share_with_software_factory === true` and `policy.telemetryLearning.enabled === true` (not a consumer-ingestion receipt); and
    3. **Consented `historical-github-proxy` consumer-ingestion envelope** (`CONSUMER_TELEMETRY_RECEIPT_SCHEMA_VERSION = 1` with `evidenceClass: "historical-github-proxy"`, `consentBinding`, `provenance`, `executionReceipt`, `accountHardStopStatus: "unknown"`, `aiCreditsUsed: null`, `incrementalBilledUsdCents: null`) emitted **only** when both `share_with_software_factory === true` and `policy.telemetryLearning.enabled === true`. Pin reviewed 40-hex commit SHAs on both `uses:` and `with.factory_ref`.

![Nine-link W3C traceparent causal provenance and external anti-rogue circuit breaker flow](images/diagrams/architecture-traceparent-provenance.svg)

### Layer B — Authenticated Loopback OpenTelemetry & Aspire `17.0.0` (`apphost.cs`)

- **Shipped today (`tools/engineering-factory/local-otel-sdk.mjs`, `src/SoftwareFactory.Agents/Telemetry/`, and `apphost.cs`):**
  - Node `26.13.1` `synthetic-shadow`, `.NET 10.0.404` `maf-specialist-shadow`, and `softwarefactory-mcp-http` export low-cardinality allowlisted OpenTelemetry traces, metrics, and correlated structured logs (`outcome`, `reason`, `stage`, `lane`, `superstep`, plus W3C `traceId`/`spanId`) exclusively over **authenticated local loopback (`127.0.0.1` / `[::1]`)**. In hosted CI ([#17](https://github.com/Jamula/SoftwareFactory/issues/17), [#118](https://github.com/Jamula/SoftwareFactory/issues/118)), `validate.yml` and `windows-aspire.yml` start and verify `synthetic-shadow` against the **Aspire `17.0.0` Dashboard**, while `maf-specialist-shadow` and `softwarefactory-mcp-http` remain `.WithExplicitStart()` local resources verified by dedicated loopback/in-memory telemetry suites rather than hosted Dashboard CI runs.
  - Remote cloud OTLP exporters and third-party vendor SDK tracing remain disabled (`telemetryExportAllowed: false`, `OPENAI_AGENTS_DISABLE_TRACING=1`). Opted-in repositories can adopt the same isolated local pattern via the [Aspire consumer reference](aspire-consumer-reference.md).

### Layer C — Per-Repository Read-Only Live Board & Hosted Static Bundle (`factory-board.mjs`)

- **Shipped today (`tools/engineering-factory/factory-board.mjs`, `.github/extensions/factory-board/`, `scripts/build-factory-board-pages.mjs`):**
  - Parameterized by `FACTORY_BOARD_REPO` / `data-repo` / `repo: "owner/name"` (defaulting to `"Jamula/SoftwareFactory"`), with `extractReferencedIssueNumbers(..., repo)` quarantining foreign `owner/repo#N` references and `createBoardInstanceManager` enforcing per-repo Canvas isolation (`repo_conflict` guard) so issue/PR titles, branches, and milestones never cross-contaminate peer repositories across `127.0.0.1` loopback Copilot Canvas instances or authorized static Pages bundles (`dist/pages/snapshot.json`; live for public `Jamula/SoftwareFactory` via `.github/workflows/deploy-pages.yml`—see [Live Board Canvas](factory-board-canvas.md) and [hosted dashboard](hosted-dashboard.md)).
  - **Public vs. private/internal access-control boundary:** Unauthenticated browser REST polling (`https://api.github.com/repos/<owner>/<repo>/...`) works on **public** repositories only. A **private or internal** source repository does **not** automatically make its GitHub Pages site private, and an Actions-baked `dist/pages/snapshot.json` exposes issue/PR titles, branch names, and milestone names to anyone who can reach the Pages URL—require **verified private-site access controls** (such as GitHub Enterprise private Pages) before publishing private/internal metadata to Pages, and otherwise retain the **authenticated local loopback Copilot Canvas (`127.0.0.1`)** only.
  - Truncated or unavailable check/queue reads stay fail-closed (`UNKNOWN` / `queuedPulls: null`) rather than fabricating `0`, raw closed-issue / merged-PR counts are labeled explicitly as GitHub activity proxies rather than verified acceptance outcomes, and milestone drawers start collapsed by default with active-top sorting, `This week (7d)` default PR timeframe (`7d`/`30d`/`90d`/`all`), `% complete`, consumer-native milestone normalization, and uncalibrated proxy `PT` `ETA` (`calibrated: false`, `reliable: false`, `MIN_FORECAST_VELOCITY_SAMPLES = 5` via [#217](https://github.com/Jamula/SoftwareFactory/pull/217) / [#201](https://github.com/Jamula/SoftwareFactory/issues/201)).
- **Shipped read-only bundle builder (`reusable-board-pages.yml`) vs. planned consumer deploy & KPI cards ([#195](https://github.com/Jamula/SoftwareFactory/issues/195), [#202](https://github.com/Jamula/SoftwareFactory/issues/202), [#203](https://github.com/Jamula/SoftwareFactory/issues/203)):**
  - `.github/workflows/reusable-board-pages.yml` ([#208](https://github.com/Jamula/SoftwareFactory/pull/208) / `#195` Wave 1) ships as a **read-only static bundle builder** (`BUNDLE_READY` / `bundle_ready: true`, controlled by `enabled: false` default and caller `.github/softwarefactory-policy.json` with **zero `pages: write` permission** inside the shared workflow, since `.github/workflows/deploy-pages.yml` is hard-guarded to `1471342715`). Publishing a live GitHub Pages site (`https://<owner>.github.io/<repo>/`) requires a **separate, consumer-owned deployment job** (`actions/deploy-pages` with `pages: write` + `id-token: write`) explicitly authorized by that repository's owner.
  - Issue `#203` (**Planned**) tracks replacing the top `#kpi-grid` inventory counters with contract-derived KPI & SLO cards (`VELOCITY_STAGE_OBJECTIVES`, `verifyHardStopReceipt`, and `coverageEvidence`, displaying `—` / `Unavailable` whenever receipts are absent or stale); Issue `#202` (**Planned**) tracks owner-gated Live Board AI chat discovery.

### Layer D — Read-Only MCP Inspection Surface (`bin/softwarefactory-mcp.mjs`)

- **Shipped today (`stdio` default + loopback-only Streamable HTTP `POST /mcp`, `MCP_PROTOCOL_VERSION = "2025-06-18"`):**
  - Run `node bin/softwarefactory-mcp.mjs` (`--transport stdio` default, or `--transport http` bound strictly to numeric loopback `127.0.0.1` / `::1` with `GET /healthz` reporting `loopbackOnly: true` and `remoteHostingAccepted: false`, plus explicit-start `apphost.cs` `softwarefactory-mcp-http` via [#215](https://github.com/Jamula/SoftwareFactory/pull/215); see [MCP server & multi-agent connector](mcp-multi-agent-connector.md)). Every tool is strictly read-only (`readOnlyHint: true`, `externalMergeAuthorityOnly: true`, `allowDirectMergeOrPolicyWrite: false`), `Authorization` headers and non-loopback hosts/origins fail closed (`403`), and requests are scoped to explicit `authorizedRepositories` entries (`perRepository` isolation, zero embedded tokens). Because loopback `--transport http` rejects `Authorization` headers and has no per-caller authentication, any local process on the same host can query the repositories enrolled in `SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES`—on shared multi-user machines, prefer parent-pipe-isolated `--transport stdio`.
  - The **8 canonical read-only MCP tools** (`get_factory_board_snapshot` is the canonical board/status tool—there is no `get_factory_status` tool; repository names never grant access without numeric `repositoryId` enrollment, and MCP never executes owner `"go"` activation):
    1. `get_factory_board_snapshot` — read-only milestone, issue, PR, check, and Merge Queue snapshot inspection (`{ repositoryId, repository? }`; requires an explicitly injected read-only `boardTransport`, defaulting to `BOARD_TRANSPORT_REQUIRED` with `0` live network calls).
    2. `evaluate_gate_status` — deterministic candidate (`core.mjs`) and `protected-squash` (`protected-squash.mjs`) gate evaluation under the repository's enforced coverage floors.
    3. `get_repo_knowledge_map` — lane ownership, component boundaries, and immutable architecture invariants.
    4. `get_bounded_work_item_context` — W3C `traceparent`-validated, secret-scrubbed lane context.
    5. `validate_provider_isolation` — fail-closed Copilot/Codex/Claude provider and `$0` spend isolation check.
    6. `plan_disjoint_lanes` — conflict-free file-ownership DAG planning (`planner.mjs`).
    7. `build_consumer_onboarding_plan` — read-only `<= 5`-setting onboarding plan & Stage 1/2 success scorecard evaluation.
    8. `select_scoped_guidance_and_lessons` — provenance-bound curated lesson selection isolated per `repositoryId` (`curated-lessons.mjs`; `CROSS_REPO_DATA_REJECTED` / `CROSS_REPO_PRIVATE_DATA_REJECTED` on cross-repo access).
- **Planned external remote MCP hosting ([#197](https://github.com/Jamula/SoftwareFactory/issues/197) open):**
  - External/remote non-loopback MCP edge hosting remains intentionally disabled (`remoteHostingAccepted: false`) pending separate owner approval, and cross-repo KPI/Kaizen telemetry ingestion does not run over MCP (tracked in [#205](https://github.com/Jamula/SoftwareFactory/issues/205)).

### Layer E — Centralized, Cumulative Sanitized Learning Loop (`optimistic-improver.mjs`)

While workflows, policies, approvals, and execution remain independent per repository, SoftwareFactory's target learning model **accumulates sanitized, de-identified learnings centrally in `Jamula/SoftwareFactory`** so verified improvements compound across projects—without centralizing private repository code or auto-mutating policies:

- **Shipped today (offline single-repo & cross-consumer quarantine evaluators in [`anti-rogue-and-optimistic-improvement.md`](anti-rogue-and-optimistic-improvement.md)):**
  - `queryCausalAuditTrail(chains, filter)` and `proposeOptimisticImprovements` (`tools/engineering-factory/optimistic-improver.mjs`) enforce mandatory per-`repositoryId` isolation, `directMainMutation: false`, `autoPolicyMutation: false`, the full gate pipeline (`["ci-98-95", "codeql", "independent-review", "squash-merge-queue"]`), and `requiresHumanApproval: true` on governed control-plane, workflow, policy, coverage, review, `.NET` manifest/lock, or budget paths.
  - `verifyCohortImprovementOrRollback` and `buildAutomaticRevertCandidateSpec` compare matched `>= 5`-outcome before/after cohorts of the same `repositoryId` and emit a reviewable revert PR specification immediately (`ROLLBACK_REQUIRED`) if coverage, security, `main` health, rework, human interventions, or cost regresses. On measured-credit cohorts (`synthetic-precohort-replay` and `live-unattended-ghaw-copilot` with non-null `aiCreditsTotal`), `verifyCohortImprovementOrRollback` enforces non-increasing AI-credit usage per accepted outcome within `maxAiCreditIncreaseBps`; in `github-verified-wave5-outcomes` mode, `aiCreditsTotal` must be `null` (`aiCreditsPerOutcomeDelta: null`) and only `incrementalBilledUsdCents === 0` is checked, so a passing Wave 5 verdict does **not** verify unchanged AI-credit consumption.
  - Offline cross-consumer learning & consent verifiers ([#213](https://github.com/Jamula/SoftwareFactory/pull/213) / [#205](https://github.com/Jamula/SoftwareFactory/issues/205)) ship `verifyConsumerTelemetryConsent` (`CONSENT_DEFAULT_OFF`, trusted-default-branch only, separate from `"go"`), `verifyAndQuarantineConsumerReceipts` (partitioning `acceptedVerified` `verified-autonomous-outcome` records strictly apart from `quarantinedSynthetic` and `quarantinedHistoricalProxy`—so `reusable-kpi-telemetry.yml`'s `historical-github-proxy` envelopes stay quarantined under `quarantinedHistoricalProxy` and never count toward `acceptedVerified` autonomous outcomes), `BILLING_ATTRIBUTION_SCOPES` / `SPEND_ATTRIBUTION_SCOPES` (keeping account/org-pooled Sandboxes and AI Credits `null` whenever `attributionScope !== "repository"` and never summing spend across repositories), `aggregateCrossConsumerFactoryLearning` (requiring `>= 2` consented repos and `>= 5` verified `stage === "acceptance"` outcomes; `advisoryOnly: true`, `consumerPolicyMutation: false`), `validateDeidentifiedFactoryLessonCandidate` (`curated-lessons.mjs`), and up to `64` consumer/canonical milestone buckets (`allowConsumerMilestones` in `customer-one-usability-scorecard.mjs`). Verified improvements land on `Jamula/SoftwareFactory` via Squash Merge Queue and are adopted by opted-in repositories via reviewed manual 40-hex SHA-bump PRs today (or automated Dependabot `github-actions` PRs once an owner-approved version-tag release process exists on `Jamula/SoftwareFactory`, which currently has `0` git tags).
- **Planned live cross-repository transport & onboarding consent wiring ([#205](https://github.com/Jamula/SoftwareFactory/issues/205) & [#193](https://github.com/Jamula/SoftwareFactory/issues/193) open; `transportStatus: "OFFLINE_SYNTHETIC_ONLY"`):**
  - Live cross-repository artifact ingestion (`liveExport: false` today) remains unimplemented and blocked pending separate owner approval for a least-privilege read-only GitHub App (`sharedAdminToken: false`), separate owner approval for any protected `.github/workflows/` ingestion workflow, and onboarding consent-generator wiring in `consumer-onboarding.mjs` (`#193`).

---

## 4. Verify KPI & Telemetry Contracts Locally (`$0` Spend, `>= 98% / 95%` Coverage)

Run the deterministic KPI, latency, iteration, AI-credit, and usability scorecard suites offline without network access or credentials:

```bash
node --test --experimental-test-coverage \
  --test-coverage-include='tools/engineering-factory/outcome-measurement.mjs' \
  --test-coverage-include='tools/engineering-factory/stage-aggregate.mjs' \
  --test-coverage-include='tools/engineering-factory/stage-latency.mjs' \
  --test-coverage-include='tools/engineering-factory/pr-iterations.mjs' \
  --test-coverage-include='tools/engineering-factory/telemetry.mjs' \
  --test-coverage-include='tools/engineering-factory/ai-credit-scorecard.mjs' \
  --test-coverage-include='tools/engineering-factory/customer-one-usability-scorecard.mjs' \
  --test-coverage-lines=98 \
  --test-coverage-branches=95 \
  tests/engineering-factory/outcome-measurement.test.mjs \
  tests/engineering-factory/stage-aggregate.test.mjs \
  tests/engineering-factory/stage-latency.test.mjs \
  tests/engineering-factory/pr-iterations.test.mjs \
  tests/engineering-factory/telemetry.test.mjs \
  tests/engineering-factory/ai-credit-scorecard.test.mjs \
  tests/engineering-factory/customer-one-usability-scorecard.test.mjs
```

See the [decentralized onboarding guide](onboarding.md) for opting a repository into SoftwareFactory with zero copied code and `1`-commit rollback.
