# KPI & Decentralized Telemetry Specification

This specification defines the **standardized engineering KPIs, service-level objectives (SLOs), provenance rules, and decentralized telemetry surfaces** across `Jamula/SoftwareFactory` and independently opted-in repositories (`tools/engineering-factory/outcome-measurement.mjs`, `stage-aggregate.mjs`, `stage-latency.mjs`, `pr-iterations.mjs`, `coverage-evidence.mjs`, `telemetry.mjs`, `ai-credit-scorecard.mjs`, and `customer-one-usability-scorecard.mjs`).

> **Zero fabrication & gate-supremacy invariant:** Velocity SLOs are diagnostic targets—never authorization to skip security scans, exact-head independent review, coverage floors, rulesets, or `$0` spend limits. Missing, stale, or incomplete evidence evaluates to `null` (`unknown`), **never `0`**, open work is reported separately as right-censored (`censored`), and no live autonomous velocity claims are asserted before `#10` pilot receipts (`>= 5` comparable accepted units) are independently verified. Deep implementation references: [engineering metric contract](engineering-metric-contract.md), [verified outcome reporting](verified-outcome-reporting.md), [stage latency decomposition](stage-latency.md), and [engineering velocity program](engineering-velocity.md).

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
| **First-Pass Yield & Candidate Rework** | `prIterations` (`pr-iterations.mjs`) & `buildVelocityScorecard` | `1–2` candidate rounds (`maxReworkRateBps <= 1500` in `ai-credit-scorecard.mjs`) | `1` candidate round (`reworkRounds === 0`) | Counts distinct candidate `head` SHAs (`reworkRounds = candidateRounds - 1`) plus verified issue reopenings; separates same-head `infrastructureRetries` and `queueRevalidations`; `firstPass` (`heads.size === 1`) is reported on complete merged PRs only (`null` when open/censored) |
| **Exact-Head Line & Branch Coverage** | `coverageEvidence` (`coverage-evidence.mjs`) & `quality` | **SF:** `>= 98%` line / `>= 95%` branch; **Opted-in repo:** `>= 95%` / `>= 90%` or stricter local floor (e.g., `Spellbook >= 97% / >= 90%`) | Zero regressions; `100%` where profile-mandated | Exact `head` SHA match across every expected executable component **and** summed aggregate counts (never averaged percentages); `0` gate bypasses |
| **Routine Human Interventions** | `humanInterventions` (`outcome-measurement.mjs`) | `routineCount === 0` (`zeroRoutineVerified: true`) | `routineCount === 0` | Tracks `routineCount` separately from explicit owner `governanceCount`; missing or incomplete tracking sets `status: "unknown"` and `zeroRoutineVerified: false` (never `0`) |
| **Attributable Incremental Spend** | `cost` (`outcome-measurement.mjs`), `telemetry.mjs` & `#105` hard-stops | `$0.00` (`verified-zero`, `amountMicros: 0`) | `$0.00` (`overageHardStopUsdCents === 0`) | Requires verified `USD` receipt per accepted unit + provider-level `$0` overage hard-stops (`1 AI credit = $0.01`); missing receipts or `accepted === 0` evaluate to `status: "unknown"` (`null`) |

### Onboarding & portfolio usability KPIs (`customer-one-usability-scorecard.mjs`)

`evaluateCustomerOneUsabilityAndPortfolio(input)` tracks decentralized adoption overhead per authorized repository without a central telemetry service:

- **Read-only plan latency (`initialPlanMs`):** `<= 300,000 ms` (`<= 5 min`).
- **Stage 1 shadow integration (`basicIntegrationMs`):** `<= 900,000 ms` (`<= 15 min` after prerequisites).
- **Mandatory user-supplied settings (`mandatoryUserSettingsCount`):** `<= 5`.
- **Routine manual interventions / extra services / mandatory local installs / attributable spend:** `=== 0` each (`null` / `'unknown'` whenever incomplete; `'failed'` immediately on any observed breach).

---

## 2. Provenance Quarantine & Cohort Comparison Rules

Every KPI query and receipt enforces strict **provenance isolation** (`SCORECARD_PROVENANCES` in `stage-aggregate.mjs` and `evidenceClass` in `customer-one-usability-scorecard.mjs`):

1. **`verified-autonomous-outcome` (`verified-live`):** Sanitized receipts emitted on verified GitHub-hosted runs (`RUNNER_ENVIRONMENT === "github-hosted"` and `GITHUB_ACTIONS === "true"`). Eligible for `autonomousSpeedClaimEligible: true` **only** when `accepted >= 5` (`MIN_COMPARABLE_ACCEPTED_UNITS = 5`), rework and utilization are measured, `zeroRoutineVerified === true`, `cost.status === "verified-zero"`, and `quality.status === "passed"`.
2. **`synthetic-fixture` (`synthetic`):** Deterministic offline replay or benchmark fixtures (`provisionalTargetsOnly: true`, `autonomousSpeedClaimEligible: false`). Mixing synthetic and verified-autonomous records fails closed with `PROVENANCE_ISOLATION_VIOLATION`.
3. **`historical-github-proxy` (`historical-proxy`):** Pre-autonomy public GitHub timing proxies (`issue-created-to-close`, `pr-created-to-merge`). Quarantined strictly under `historicalProxyContext` (`nonAutonomousProxyOnly: true`) and forbidden from populating autonomous throughput, stage latency, rework, cost, or multiplier fields (`PROVENANCE_ISOLATION_VIOLATION` / `EVIDENCE_CLASS_MIXING_FORBIDDEN`).

Matched-cohort improvement multipliers (`compareVelocityScorecards` across `2x`, `5x`, `10x`, `15x`, `20x`, and `25x` checkpoints) require two non-overlapping equal-duration windows of the **same `repositoryId`, `cohort`, and `provenance`**, `>= 5` comparable accepted units in both windows, passed quality with non-decreasing line/branch coverage counts, non-increasing rework and human interventions, and verified non-regressing `$0` spend.

---

## 3. Decentralized Telemetry Architecture (Zero Code or Private-Data Centralization)

SoftwareFactory verifies whether engine improvements improve KPIs across repositories **without** shipping source code, prompts, issue prose, tokens, actor names, or private datasets (such as `Jamula/FamilyTree` genealogy data) to any central server.

![Sanitized loopback telemetry and privacy allowlist filter flow](images/diagrams/local-dev-sanitized-telemetry.svg)

### Layer A — Sanitized Per-Repository Execution Receipts (`telemetry.mjs` & `run.mjs --receipt`)

- **Shipped today (`tools/engineering-factory/telemetry.mjs` + `node tools/engineering-factory/run.mjs ... --receipt`):**
  - `createExecutionReceipt(input)` emits a schema-validated, hook-free JSON receipt (`schemaVersion: 1`, `shadow: true`, `liveDispatch: false`, `liveMerge: false`, `source`, `repositoryId`, `receiptId`, `observedMs`, `stage`, `outcome`, `reason`, `durationMs`, `stages`, `quota`, `cost`, `humanTouches`, `correlation`) and rejects any extra keys, ES `Proxy` instances, getters, prompts, titles, actor names, or credentials.
  - `receiptStageRows(receipt)` projects non-overlapping stage durations (`reconcile`, `dispatch`, `ci`, `review`, `merge`, `verify-main`, `acceptance`) into `stage-aggregate.mjs` and `outcome-measurement.mjs` while preserving exact `source` provenance.
  - Across autonomous runs, `tools/engineering-factory/anti-rogue-audit.mjs` verifies the unbroken 9-link W3C `traceparent` provenance chain from trusted GitHub `eventDelivery` through `verifiedMain`.
- **Planned zero-copy workflow packaging ([#195](https://github.com/Jamula/SoftwareFactory/issues/195)):**
  - Issue `#195` tracks packaging per-repository KPI scorecard and stage-latency JSON receipt emission as an opt-in SHA-pinned `workflow_call` workflow (`reusable-kpi-telemetry.yml`) driven by each repository's own `.github/softwarefactory-policy.json`. Do not add `reusable-kpi-telemetry.yml` caller YAML until `#195` lands and its workflow commit SHA is verified on `main`.

![Nine-link W3C traceparent causal provenance and external anti-rogue circuit breaker flow](images/diagrams/architecture-traceparent-provenance.svg)

### Layer B — Authenticated Loopback OpenTelemetry & Aspire `17.0.0` (`apphost.cs`)

- **Shipped today (`tools/engineering-factory/local-otel-sdk.mjs`, `src/SoftwareFactory.Agents/Telemetry/`, and `apphost.cs`):**
  - Both the Node `26.13.1` `synthetic-shadow` resource and `.NET 10.0.404` `maf-specialist-shadow` resource export low-cardinality allowlisted OpenTelemetry traces, metrics, and correlated structured logs (`outcome`, `reason`, `stage`, `lane`, `superstep`, plus W3C `traceId`/`spanId`) exclusively over **authenticated local loopback (`127.0.0.1` / `[::1]`)** to the local or hosted CI **Aspire `17.0.0` Dashboard** ([#17](https://github.com/Jamula/SoftwareFactory/issues/17), [#118](https://github.com/Jamula/SoftwareFactory/issues/118)).
  - Remote cloud OTLP exporters and third-party vendor SDK tracing remain disabled (`telemetryExportAllowed: false`, `OPENAI_AGENTS_DISABLE_TRACING=1`). Opted-in repositories can adopt the same isolated local pattern via the [Aspire consumer reference](aspire-consumer-reference.md).

### Layer C — Read-Only Live Board & Hosted Static Bundle (`factory-board.mjs`)

- **Shipped today (`tools/engineering-factory/factory-board.mjs`, `.github/extensions/factory-board/`, `scripts/build-factory-board-pages.mjs`):**
  - Renders read-only milestone, issue, pull request, check-rollup, and Merge Queue telemetry locally in the Copilot CLI `factory-board` Canvas (`127.0.0.1` loopback SSE) and as a `$0.00` CSP-hardened static GitHub Pages bundle (`dist/pages/snapshot.json` + rate-limit-aware public GitHub REST refresh; see [Live Board Canvas](factory-board-canvas.md) and [hosted dashboard](hosted-dashboard.md)).
  - Truncated or unavailable check/queue reads stay fail-closed (`UNKNOWN` / `queuedPulls: null`) rather than fabricating `0`, and raw closed-issue / merged-PR counts are labeled explicitly as GitHub activity proxies rather than verified acceptance outcomes.
- **Planned KPI summary cards & reusable Pages workflow ([#203](https://github.com/Jamula/SoftwareFactory/issues/203), [#195](https://github.com/Jamula/SoftwareFactory/issues/195)):**
  - Issue `#203` tracks replacing the Live Board's top `#kpi-grid` inventory counters with live KPI & SLO cards (`creation->merge` vs. `<= 10m`, `PRs/day` throughput, CI `< 75s` / `main` health, `eligible->merge <= 2m` & first-pass/rework, coverage floor compliance, and `$0.00` spend, preserving `—` / `"Awaiting sample"` when unmeasured). Issue `#195` tracks exposing static board generation via a parameterized `reusable-board-pages.yml` `workflow_call` workflow.

### Layer D — Read-Only MCP Inspection Surface (`bin/softwarefactory-mcp.mjs`)

- **Shipped today (`stdio` transport, `MCP_PROTOCOL_VERSION = "2025-06-18"`):**
  - Run `node bin/softwarefactory-mcp.mjs` (or `npm run --silent mcp`; see [MCP server & multi-agent connector](mcp-multi-agent-connector.md)). Every tool is strictly read-only (`readOnlyHint: true`, `externalMergeAuthorityOnly: true`, `allowDirectMergeOrPolicyWrite: false`) and scoped to explicit `authorizedRepositories` entries (`perRepository` isolation, zero embedded tokens).
  - The **8 currently shipped read-only MCP tools** are:
    1. `get_factory_board_snapshot` — read-only milestone, issue, PR, check, and Merge Queue snapshot inspection (requires an explicitly injected read-only `boardTransport`; default CLI makes zero live network calls).
    2. `evaluate_gate_status` — deterministic candidate (`core.mjs`) and `protected-squash` (`protected-squash.mjs`) gate evaluation under the repository's enforced coverage floors.
    3. `get_repo_knowledge_map` — lane ownership, component boundaries, and immutable architecture invariants.
    4. `get_bounded_work_item_context` — W3C `traceparent`-validated, secret-scrubbed lane context.
    5. `validate_provider_isolation` — fail-closed Copilot/Codex/Claude provider and `$0` spend isolation check.
    6. `plan_disjoint_lanes` — conflict-free file-ownership DAG planning (`planner.mjs`).
    7. `build_consumer_onboarding_plan` — read-only `<= 5`-setting onboarding plan & Stage 1/2 success scorecard evaluation.
    8. `select_scoped_guidance_and_lessons` — provenance-bound curated lesson selection (`curated-lessons.mjs`).
- **Planned remote transport & status aliases ([#197](https://github.com/Jamula/SoftwareFactory/issues/197)):**
  - Issue `#197` tracks adding stateless **Streamable HTTP** server-hosted MCP support (`POST /mcp`, `/healthz`) alongside `stdio`; coordinate with `#197` before referencing remote HTTP endpoints or any new status tool aliases beyond the 8 shipped `stdio` tools above.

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
