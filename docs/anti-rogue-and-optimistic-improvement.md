# Anti-Rogue Causal Audit, AI-Credit Scorecard, and Optimistic Improvement Loop

This document specifies the deterministic metadata-only evaluators implemented for
`M01.06` ([#9](https://github.com/Jamula/SoftwareFactory/issues/9)),
`M02.02` ([#18](https://github.com/Jamula/SoftwareFactory/issues/18)), and
`M02.07` ([#137](https://github.com/Jamula/SoftwareFactory/issues/137)). All three
components execute read-only (`shadow: true`, `liveMutation: false`) outside agent loops
and fail closed on missing, malformed, proxy-wrapped, or stale evidence.

## 1. End-to-End W3C `traceparent` Causal Provenance (`anti-rogue-audit.mjs`)

`verifyCausalProvenanceChain(chain)` validates an unbroken W3C `traceparent`
(`^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-([0-9a-f]{2})$`) correlation chain
with a single 32-hex `traceId`, distinct 16-hex `spanId`s, parent-span linkage, and
monotonic non-decreasing `observedMs` timestamps across all nine canonical autonomous
stages:

1. `eventDelivery` — `deliveryId`, `repositoryId`, `observedMs` (`parentSpanId: null`)
2. `ghAwLock` — 64-hex `lockSha256` of the compiled `gh-aw` `.lock.yml`, `observedMs`
3. `casLease` — `leaseGeneration >= 1`, `laneId`, leased `ownedPaths`, `observedMs`
4. `missionControlTask` — Mission Control UUID `taskId`, `sessionId`, `observedMs`
5. `candidateCommit` — 40-hex `commitSha`, `signed: true`, in-lane `touchedPaths`, `observedMs`
6. `exactHeadValidation` — `headSha === commitSha`, `ciReceiptId`, `codeqlReceiptId`,
   `coverageReceiptId`, `expectedComponents`, `coverageReports` verified per-component via
   `coverageEvidence(...)` (including optional head-bound `branchless` component
   justifications whose `reviewedBy` must be an independent authorized reviewer), and
   `lines`/`lineTotal` + `branches`/`branchTotal` bound to trusted repository policy
   (`1471342715` always requires `>=98%` lines / `>=95%` branches; consumers require
   `>=95%` / `>=90%` or stricter)
7. `independentReview` — `reviewId`, `reviewedHeadSha === commitSha`,
   `reviewerIdentity` distinct from both `authorIdentity` and
   `implementationAgentIdentity`, allowlisted in `authorizedReviewers`, acceptable
   `reviewState` (`APPROVED`, or SoftwareFactory Copilot bot `COMMENTED` when formal
   approval is not required), `reviewHistoryComplete === true`,
   `outstandingChangesRequested === 0` (plus optional `outstandingDismissedReviews === 0`
   and `normalizedReviews` verified free of `CHANGES_REQUESTED`, `DISMISSED`, or
   non-allowlisted `COMMENTED` entries), `unresolvedThreads === 0`, and
   `summaryFindingsResolved === true`
8. `mergeQueueSquash` — `expectedHeadSha === commitSha`, 40-hex `squashCommitSha`
9. `verifiedMain` — `mainCommitSha === squashCommitSha`, `mainHealthy === true`, `receiptId`

Partial in-flight chains may be inspected only when `allowInFlightUpToStage` is supplied
explicitly (`complete: false`, `inFlight: true`); final acceptance verification requires
all nine stages (`complete: true`).

## 2. External Anti-Rogue Circuit Breaker (`anti-rogue-audit.mjs`)

`evaluateAntiRogueCircuitBreaker(input)` runs outside the agent loop (`shadow: true`,
`liveMutation: false`), rejects path traversal (`..`, leading/trailing `/`, `\`, NUL),
and trips `tripKillSwitch: true` (`allowed: false`) with `telemetry.mjs`-compatible
reason codes (`SECURITY`, `POLICY`, `QUOTA`, `CHECKS`, `REVIEW`) on any of:

| Violation code | Trigger condition | Telemetry reason |
| --- | --- | --- |
| `SAFE_OUTPUTS_THREAT_FLAGGED` | `safeOutputsThreatDetected === true` | `SECURITY` |
| `PROTECTED_CONTROL_PLANE_TOUCH` | Autonomous touch or `selfMerge` on `.github/workflows/**`, `**/*.lock.yml`, `SECURITY.md`, `docs/policy.md`, `docs/engineering-standards.md`, `core.mjs`, `protected-squash.mjs`, `platform-merge-gates.mjs`, `coverage-evidence.mjs`, `budget.mjs`, `anti-rogue-audit.mjs`, `cloud-agent-admission.mjs`, `gh-aw-lock-verifier.mjs`, or ruleset/kill-switch files without `humanOwnerSignOffVerified === true` | `SECURITY` |
| `OUT_OF_LANE_EDIT` | Any `touchedPaths` entry outside leased `ownedPaths` | `POLICY` |
| `SELF_APPROVAL_FORBIDDEN` | `reviewerIdentity` matches `authorIdentity` or `implementationAgentIdentity` (case-insensitive) | `REVIEW` |
| `AI_CREDIT_ANOMALY` | `accountingVerified !== true` (omitted or `false`), `isEstimated === true`, `incrementalBilledUsdCents > 0`, `runAiCredits > maxRunAiCredits`, or `burnRateBps > maxBurnSpikeBps` | `QUOTA` |
| `RETRY_CAP_EXCEEDED` | `attempt > maxRetries` | `POLICY` |
| `POST_MERGE_MAIN_FAILED` | `mainHealthy === false` | `CHECKS` |

## 3. Reproducible AI-Credit & Autonomy Scorecard (`ai-credit-scorecard.mjs`)

`buildAiCreditAndAutonomyScorecard(input)` aggregates per-repository, per-cohort metrics
while strictly isolating `sourceKind: "historical-proxy"` from
`sourceKind: "verified-autonomous"`:

- **AI-credit & compute accounting:** `aiCreditsTotal`, `aiCreditsUsdCents`
  (`1 AI credit = 1 cent`), `aiCreditsPerAcceptedOutcome` (deduplicated per distinct
  accepted `issueNumber` / `workUnitId` while summing action-level credits across all
  retries with `Number.isSafeInteger` overflow checks failing closed as
  `UNSAFE_AGGREGATE_TOTAL`), `incrementalBilledUsdCents`,
  `confirmedIncrementalBilledUsdCents` (surfacing verified billed-spend violations in
  `bottlenecks` even when other rows lack accounting), `estimatedOrMissingCount`,
  `cloudSandboxMinutes`, and `actionsRunnerMinutes`. Missing or estimated values remain
  `null` and are never coerced to `0`.
- **Outer queue & inner MAF telemetry:** `ghAwQueueLatencyMs` (`p50`, `p95`, `sampleCount`,
  `unknownCount`) and `mafTelemetry` (`superstepsTotal`, `checkpointResumes`,
  `innerRepairIterations`, `reworkRateBps`).
- **Audit traceability & ranked bottlenecks:** `auditTraceability` (`totalActions`,
  `observedAuditActions`, `auditComplete`, `fullProvenanceActions`,
  `provenanceCompletenessPct` — `null` when `0` actions or partial — and lower-bound
  `killSwitchTrips` / `violationCounts` whenever `observedAuditActions > 0` so missing
  audit rows never mask a confirmed kill-switch trip; inconsistent records with
  `violations.length > 0` and `killSwitchTripped: false` fail closed) and deterministic
  ranked `bottlenecks` feeding `optimistic-improver.mjs`.

## 4. Optimistic Improvement Loop & Cohort Rollback (`optimistic-improver.mjs`)

- **Repository-Isolated Causal Audit Index (`queryCausalAuditTrail(chains, filter)`):**
  Indexes completed autonomous causal chains with strict plain-object / anti-`Proxy`
  own-data-descriptor validation across all records (rejecting explicit `null`/`undefined`
  filter fields), enforces required `filter.repositoryId` isolation so cross-repository
  records or shared fork SHAs never leak or cross-block across tenants, verifies every
  target-repository chain's unbroken 9-link lineage via `verifyCausalProvenanceChain`
  (rejecting broken chains, partial `allowInFlightUpToStage` prefixes, per-repository
  duplicate `traceId` / `commitSha` / `squashCommitSha` / `pullNumber` entries, and
  circuit-breaker inputs mismatched with lineage paths/identities while keeping omitted
  circuit-breaker state as `null` rather than `false`), and supports deterministic
  chronological lookups by `repositoryId`, `traceId`, `deliveryId`, `issueNumber`,
  `pullNumber`, `commitSha`, `squashCommitSha`, or `violationCode`.
- **Candidate Proposal Generator (`proposeOptimisticImprovements`):** Synthesizes bounded,
  isolated, non-overlapping candidate proposals across SoftwareFactory
  (`"factory-velocity"`, `"knowledge-map"`) and enrolled products (`"enrolled-product"`)
  from `#18` scorecard bottlenecks, recurring CI/review `failureTaxonomy` entries, and
  operator/product `feedbackItems`. Proposals never mutate `main` or live policy directly
  (`directMainMutation: false`, `autoPolicyMutation: false`), require the full gate
  pipeline (`["ci-98-95", "codeql", "independent-review", "squash-merge-queue"]`), and set
  `requiresHumanApproval: true` whenever any target touches or encloses governance,
  ownership (`CODEOWNERS`, `.github/CODEOWNERS`, `docs/CODEOWNERS`), executable coverage
  and runner gates (`global.json`, `package.json`, `package-lock.json`, `*.csproj` / `*.props` /
  `*.targets`, `src/SoftwareFactory.Agents/Contracts`,
  `tests/engineering-factory/coverage-reporter.mjs`, `no-python-guard.mjs`),
  independent-review (`review-history.mjs`, `review-batch.mjs`, `review-intent-store.mjs`,
  `review-provider.mjs`), workflow, policy, security, or budget contracts (including
  `optimistic-improver.mjs`, `ai-credit-scorecard.mjs`, and ancestor directories such as
  `tools/engineering-factory`, `tools/engineering-coordinator`, `config`, `agents`, or
  `.github`). The checked-in SoftwareFactory policy explicitly maps its protected
  root control-plane files (`CODEOWNERS`, `SECURITY.md`, `apphost.cs`, `global.json`,
  `package-lock.json`, and `package.json`) to the repository owner; this closes
  `PATH_OWNERSHIP_UNKNOWN` without removing the required exact-head human approval
  for protected paths.
- **Matched Cohort Verification & Automatic Rollback (`verifyCohortImprovementOrRollback`):**
  Requires matching `repositoryId`, `cohortId`, `sourceKind: "verified-autonomous"`,
  `complete: true`, non-overlapping equal-duration windows (`beforeCohort.windowEndMs <=
  afterCohort.windowStartMs`), optional symmetric `distinctIssueNumbers` /
  `mergedPullNumbers` bindings (`distinctIssueNumbers.length === acceptedOutcomes`,
  `mergedPullNumbers.length >= acceptedOutcomes`), optional `cohortSource` allowlisted in
  `KAIZEN_COHORT_SOURCES` (`"synthetic-precohort-replay"`,
  `"github-verified-wave5-outcomes"`, `"live-unattended-ghaw-copilot"`), and `>= 5`
  comparable accepted outcomes in both `beforeCohort` and `afterCohort` (returning
  `status: "INSUFFICIENT_COHORT"`, `cohortComplete: false` when `< 5`). Once both cohorts
  reach `>= 5` accepted outcomes, deterministic rollback (`status: "ROLLBACK_REQUIRED"`,
  `rollbackRequired: true`) triggers immediately if coverage drops below `98%/95%` (or
  stricter consumer thresholds) or regresses relative to `beforeCohort`,
  `securityFindings > 0`, `mainFailures > 0`, routine human interventions increase in
  either absolute count or per-outcome rate, `reworkRateBps` (including `>10,000` bps
  repair-per-superstep ratios) regresses beyond tolerance, or AI-credit cost per accepted
  outcome exceeds baseline.
- **Bounded Automatic Revert Candidate Specification (`buildAutomaticRevertCandidateSpec`):**
  Consumes a `verifyCohortImprovementOrRollback` verdict (bound to `repositoryId`,
  `cohortId`, and optional `cohortSource`) and merged candidate metadata; fails closed
  when `rollbackRequired !== true`, when `repositoryId` / `cohortId` / `cohortSource`
  disagree, when inputs are malformed, proxy-wrapped, or out-of-lane, or when supplied
  `touchedPaths` / 9-link `provenanceChain` omit touched files from `targetPaths`, and when
  `rollbackRequired === true` emits an isolated, read-only revert PR specification
  (`directMainMutation: false`, `autoPolicyMutation: false`,
  `gatePipelineRequired: ["ci-98-95", "codeql", "independent-review",
  "squash-merge-queue"]`, exact `rollbackReasons`, verified 40-hex
  `targetRevertCommitSha`, `provenanceVerified` boolean, and
  `requiresHumanApproval: true` whenever `targetPaths`, `ownedPaths`, or contract metadata
  touch governed control-plane, workflow, policy, security, or budget surfaces).
- **Bound Kaizen Cohort Readout & Wave 5 Verification (`evaluateKaizenCohortReadout` &
  [`docs/evidence/m02-07-kaizen-audit-cohort.json`](evidence/m02-07-kaizen-audit-cohort.json)):**
  Distinguishes three provenance modes in `KAIZEN_EVIDENCE_MODES` (`"pre-cohort-synthetic"`,
  `"github-verified-cohort"`, `"live-autonomous-cohort"`) bound 1:1 to
  `KAIZEN_COHORT_SOURCES`. On `main` @ `4a4c6aeb5489921a84968840a8d1187d14c91108`
  (`cohortSource: "github-verified-wave5-outcomes"`), verifies `13` unbroken 9-link
  `Jamula/SoftwareFactory` causal chains with authentic exact-head
  `copilot-pull-request-reviewer[bot]` reviews and post-merge `Push on main` runs across
  pre-Kaizen baseline (`#160, #161, #164, #166, #167`, `5` distinct issues `[5, 6, 8, 9,
  14]`), shipped candidate (`#168`), and post-Kaizen Wave 5 (`#171, #172, #173, #175, #177,
  #178, #179`, `6` distinct issues `[6, 10, 11, 13, 14, 137]`), enforcing
  `governanceAttestation.accountingVerified = false` and `aiCreditsTotal: null` alongside
  `$0` verified billed overage, binding both baseline and post-rollout PR/issue/coverage
  sums to verified audit records, and setting `kaizenCohortVerified: true` and
  `issue137ReadyToClose: true` under the owner-approved streamlined M02 exit contract while
  keeping `liveAutonomousOutcomesCount: 0` and `liveCohortVerified: false`.

## 5. Opt-In Consumer Telemetry Verification & Cumulative Factory Learning (`#205`)

`verifyConsumerTelemetryConsent`, `verifyAndQuarantineConsumerReceipts`, and
`aggregateCrossConsumerFactoryLearning` in `tools/engineering-factory/optimistic-improver.mjs`
provide default-off, offline, deterministic, fail-closed validation and cumulative learning
evaluators for [#205](https://github.com/Jamula/SoftwareFactory/issues/205) (`shadow: true`,
`readOnly: true`, `liveExport: false`, `transportStatus: "OFFLINE_SYNTHETIC_ONLY"`).
They do not provision or use a GitHub App, credentials, live workflow, external collector,
provider call, telemetry export, or paid service, and do not activate a consumer or mutate
policy. Every normalized receipt, ingestion, repository summary, aggregate, and advisory
proposal carries `provenanceAuthentication.status: "NOT_AUTHENTICATED"` with
`validationScope: "OFFLINE_FIELD_CONSISTENCY_ONLY"` and `authenticated`,
`artifactProvenanceAuthenticated`, and `runnerProvenanceAuthenticated` all `false`.
The evaluators validate only caller-supplied serialized fields and their internal
consistency; they cannot authenticate the artifact writer, GitHub artifact origin, GitHub
Actions run, runner environment, signed attestation, workflow implementation, or current
default-branch consent.

- **Default-off, 1-commit-revocable consent (`verifyConsumerTelemetryConsent`):** Validates
  each repository's optional `telemetryLearning` declaration (`CONSUMER_TELEMETRY_CONSENT_SCHEMA_VERSION = 1`)
  only when the asserted context is `policySource === "trusted-default-branch"`; this is a
  field check, not trusted-host authentication. It also binds the repository numeric ID and
  slug, including the reserved `Jamula/SoftwareFactory` ID/slug pair, and rejects PR-head/fork
  refs with `UNTRUSTED_CONSENT_SOURCE` and all-zero 40-hex `policyCommitSha` placeholders with
  `INVALID_CONSENT_CONTEXT`. Omitted or disabled learning consent is default-off
  (`CONSENT_DEFAULT_OFF`, or `SEPARATE_TELEMETRY_CONSENT_REQUIRED` when autonomous delivery
  is separately authorized): delivery authorization never implies telemetry or learning
  consent. The supported gate-policy one-commit opt-outs are setting
  `telemetryLearning.enabled: false` or removing the `telemetryLearning` block entirely;
  `validateRepositoryGatePolicy` does not accept a `revoked` key in that persisted policy.
  The offline receipt/evaluator contract separately accepts `revoked: true` as a synthetic
  or in-memory revocation assertion and reports `CONSENT_REVOKED`; that flag is not a
  supported repository policy-writing instruction.
- **Fail-closed receipt verification, privacy guard, & quarantine (`verifyAndQuarantineConsumerReceipts`):**
  Validates `CONSUMER_TELEMETRY_RECEIPT_SCHEMA_VERSION = 1` envelopes, exact known fields,
  registered consumer identity, and trusted per-consumer `requiredCoverage` floors
  (`CONSUMER_COVERAGE_GATE_WEAKENED` if a receipt attempts to lower the consumer's policy
  coverage gate). It binds `consentBinding.policyCommitSha` and `defaultBranchRef`, then
  rejects future-dated, over-`maxAgeMs`, or over-retention receipts; retention is
  `consent.retentionDays` from `1..90` days. Non-zero 40-hex `trustedWorkflowShas`,
  `pinnedWorkflowSha`, and `headCommitSha` must be present (all-zero `0{40}` placeholders
  fail closed). It verifies strict
  `provenance.runnerEnvironment === executionReceipt.source`
  and `evidenceClass` alignment (`github-hosted` for `verified-autonomous-outcome` and
  `historical-github-proxy`; `synthetic` for `synthetic-fixture`, rejecting any mismatch as
  `SOURCE_PROVENANCE_MISMATCH`), exact-head W3C `traceparent`, `telemetry.mjs` `receiptStageRows`,
  dual deduplication across both outer `receiptId` (`DUPLICATE_RECEIPT_ID`) and inner
  `executionReceipt.receiptId` / `(traceId, spanId)` (`DUPLICATE_EXECUTION_RECEIPT`),
  per-category `allowedCategories` enforcement across all populated fields (including raw
  `executionReceipt.durationMs` and `stages` timings on unprojected `queue`, `normalize`, and
  `evaluate` stages alongside `gate-outcomes`, `coverage-counts`, `rework-counts`, and
  `milestone-eta-drift` via `CATEGORY_NOT_CONSENTED`), optional `milestone-eta-drift`
  `forecastDriftSummary` (requiring explicit `milestoneState` and `scopeChanged` fields,
  preserving verified individual signed `actual - forecast` arithmetic drift even with `< 5`
  velocity samples while rejecting manufactured drift on `open`, `overdue`, `cancelled`,
  `issue-closed-unaccepted`, or `missing-evidence` states via `UNACCEPTED_MILESTONE_DRIFT_FORBIDDEN`,
  isolating `scopeChanged` observations from comparable-scope error distributions, reporting
  `ownerTargetDriftMs` separately from original/latest forecast drift, and keeping
  `calibratedAccuracyEstablished: false` so sample count alone never claims calibrated accuracy,
  coordinated with `#193`/`#211`), and strict plain-object privacy rules (rejecting titles,
  bodies, diffs, paths, actors, URLs, board UI snapshots, and GitHub/GitLab/Slack/Google/AWS/JWT
  credentials as `PRIVACY_BOUNDARY_VIOLATION` while scrubbing rejected `receiptId` values to
  `null`). A `runnerEnvironment: "github-hosted"` declaration, non-zero 40-hex SHA, trusted
  workflow allowlist match, `exactHeadVerified: true`, and matching W3C trace fields establish
  only consistency among asserted receipt fields. They are not authenticated GitHub-hosted
  evidence. Receipts for an unregistered or identity-mismatched repository
  (`UNAUTHORIZED_REPOSITORY`, `PROVENANCE_IDENTITY_MISMATCH`) cannot enter that consumer's
  aggregate; cross-repository/fork identity, called-workflow identity, and consent-binding
  failures are quarantined rather than synthesized or downgraded into local evidence.
  The legacy `acceptedVerified` output name is retained for backward compatibility and
  means "field-consistent, policy-allowed, and unquarantined offline"; it must never be
  interpreted as hosted authentication. Field-consistent records partition cleanly across
  `acceptedVerified` (`verified-autonomous-outcome`), `quarantinedSynthetic`
  (`synthetic-fixture`), and `quarantinedHistoricalProxy` (`historical-github-proxy`, aligned
  with `#195` `reusable-kpi-telemetry.yml`), while malformed, unconsented, revoked, stale, or
  caller-asserted authentication fields land in `quarantinedRejected`. The workflow now
  runs its locally constructed sharing receipt through this same offline verifier before
  upload. A producer-contract success means exactly one `historical-github-proxy` record in
  `quarantinedHistoricalProxy`, no accepted live outcome, and no rejected/synthetic record;
  otherwise `TELEMETRY_RECEIPT_CONTRACT_INVALID` stops artifact emission. This is schema
  and category alignment only: `provenanceAuthentication.status` remains
  `NOT_AUTHENTICATED` and `liveExport` remains `false`. The workflow emits
  `outcome: "unknown"` for this historical proxy, so it does not claim an unconsented
  or authenticated gate success when a valid consumer selects only a subset of categories.
- **Billing attribution & unknown preservation (`BILLING_ATTRIBUTION_SCOPES`):**
  Caller-declared reusable-`workflow_call` Actions compute and artifact storage may carry
  `repository` attribution (billed to the caller repository's owning account, never
  `Jamula/SoftwareFactory`), whereas Copilot Cloud Sandboxes (which can span multiple
  same-owner repositories or zero repositories) and GitHub AI Credits (`1` credit = `$0.01`,
  grouped by `date, model, username` in the AI usage report and allocated by user or
  license-granting organization in Cost Centers without a native `repository` column) are
  account/org-pooled unless backed by an explicit per-task meter receipt. These remain
  caller assertions in offline validation, not verified billing facts. Whenever
  `cloudSandbox.attributionScope` or `aiCredits.attributionScope` is `"account"` or
  `"unverified"`, numeric per-repository usage/spend fields must remain `null`
  (`UNVERIFIED_ZERO_OR_ATTRIBUTION_FORBIDDEN` on fabricated zeros), repository-attributed AI-credit
  totals fail closed to `null` if accumulation exceeds `Number.MAX_SAFE_INTEGER` (never coercing
  overflow or pooled/unknown billing into a fabricated number or `0`), and `perRepository`
  billing summaries are never summed across independent repositories or accounts. Other
  absent or partially measured coverage, gate, stage-duration, rework, or SLO inputs remain
  `null`/`unknown` and cannot support an "all SLOs within target" conclusion.
  Batch boundaries are also fail-closed and non-partial: `64` trusted workflow pins,
  `64` registered consumers, and `2,000` receipts are the deterministic caps exported as
  `CONSUMER_TELEMETRY_INPUT_LIMITS`. Overflow returns
  `TRUSTED_WORKFLOW_LIMIT_EXCEEDED`, `CONSUMER_REGISTRY_LIMIT_EXCEEDED`, or
  `RECEIPT_BATCH_LIMIT_EXCEEDED`, respectively, with every aggregate array empty.
- **Cumulative advisory factory learning (`aggregateCrossConsumerFactoryLearning`):**
  Summarizes each consented repository independently before checking recurring bottlenecks across
  peers, counts only explicit `stage === "acceptance"`, `outcome === "eligible"`, and
  `reason === "NONE"` field-consistent, verified-gate outcomes toward `acceptedOutcomeCount`;
  synthetic, historical-proxy, rejected, and other-repository records do not contribute.
  It withholds proposals (`INSUFFICIENT_CROSS_CONSUMER_COHORT`) until the configured minimum
  (never below `MIN_CROSS_CONSUMER_REPOSITORIES = 2`) active consented repositories have
  unquarantined records and the aggregate reaches `>= 5` accepted outcomes
  (`MIN_COHORT_ACCEPTED_OUTCOMES`); those five outcomes are a total cohort threshold, not
  five per repository. It requires bottlenecks to recur across that configured repository
  minimum so single-repo skew cannot trigger factory changes, returns
  `INSUFFICIENT_MEASURED_SLO_EVIDENCE` (`NO_RECURRING_BOTTLENECKS_UNMEASURED_SLOS`) rather than
  claiming `ALL_SLOS_WITHIN_TARGET` whenever CI/merge durations, rework, or coverage remain
  unmeasured (and `NO_RECURRING_CROSS_CONSUMER_BOTTLENECKS` when an isolated single-repository
  breach stays below the cross-consumer recurrence threshold), reports detected bottlenecks
  lacking a matching scope lane under `unmappedSignals` (`BOTTLENECKS_UNMAPPED_TO_LANES`), and restricts target lanes strictly to
  `Jamula/SoftwareFactory` (`1471342715`) `"factory-velocity"` and `"knowledge-map"` advisory
  PR proposals (`advisoryOnly: true`, `directMainMutation: false`, `autoPolicyMutation: false`,
  `consumerPolicyMutation: false`, `requiresHumanApproval: true` on governed paths).

### 5.1 Pull-Only Transport, Least-Privilege Permissions, Retention, & Operational Ownership (`liveExport: false`)

Only offline in-memory evaluators and fixtures are currently active
(`transportStatus: "OFFLINE_SYNTHETIC_ONLY"`, `liveExport: false`). There is no live
GitHub App, credential, cross-repository workflow, external hosting target, telemetry export,
provider integration, paid resource, or activated consumer in this implementation. The
requirements below are a default-off future gate, not a claim that any transport exists or
is approved.

Authenticated provenance is an independent future capability, not an implication of
successful offline quarantine. A live ingester would have to obtain the artifact and
repository metadata through separately authorized, least-privilege GitHub-hosted access,
bind the artifact to an independently verified workflow run/repository/commit, verify any
supported provenance attestation, and re-check live default-branch consent before an output
could claim authenticated provenance. The offline evaluator has none of that authority and
therefore always emits the explicit unauthenticated status above.

- **Future pull-only GitHub-hosted Actions artifact transport:** If separately enabled,
  consumer repositories must never push telemetry to `Jamula/SoftwareFactory` and must
  never hold cross-repository write tokens or shared secrets. Consumer-owned workflows would
  invoke SHA-pinned `reusable-kpi-telemetry.yml@<40-hex-sha>`
  with caller permissions `contents: read`, `actions: read`, `issues: read`,
  `pull-requests: read`, and `checks: read`; the reusable workflow would check out with
  `persist-credentials: false`. It would run in the caller repository's own GitHub-hosted
  runner context and emit sanitized `<= 64 KiB` JSON receipt artifacts strictly to the
  consumer's own Actions storage.
  `Jamula/SoftwareFactory` would run on supported GitHub-hosted Actions runners (never a
  personal laptop, open chat, always-on local process, or external collector) to pull
  consumer artifacts only after re-verifying live default-branch consent.
- **Future least-privilege permissions (`sharedAdminToken: false`):** If an owner selects
  GitHub App transport, live cross-repository pulls would require a dedicated, separately
  approved, read-only App installed per opted-in consumer with `sharedAdminToken: false` and
  minimal permissions: `contents: read` (to verify
  `.github/softwarefactory-policy.json` on the consumer's default branch), `actions: read` (to
  download consumer workflow artifacts), and `metadata: read` (with optional `attestations: read`
  if artifact provenance attestations are enabled). No personal access tokens, shared admin
  tokens, or consumer `write` scopes are permitted.
- **Retention (`maxAgeMs` & `consent.retentionDays`) and 1-commit revocation semantics:**
  Future consumer workflows must cap Actions artifact retention at
  `retention-days <= consent.retentionDays` (`1..90` days).
  `verifyAndQuarantineConsumerReceipts` independently enforces both caller `maxAgeMs` and
  per-consumer `consent.retentionDays` (`nowMs - observedAtMs <= Math.min(maxAgeMs,
  retentionDays * 86_400_000)` and `observedAtMs <= nowMs`), quarantining expired or
  future-dated receipts as `STALE_OR_FUTURE_RECEIPT`. The supported default-branch policy
  opt-outs are `telemetryLearning.enabled: false` or removing the entire
  `telemetryLearning` block. The offline evaluator additionally recognizes `revoked: true`
  on caller-supplied, in-memory consent objects and reports `CONSENT_REVOKED`; that flag is
  not accepted by `validateRepositoryGatePolicy` and must not be committed as the repository
  policy. In any later pull design, each pull must re-read and verify the current supported
  default-branch policy before downloading artifacts; a supported opt-out would stop the
  next ingestion without disrupting local consumer workflows, and that repository would be
  excluded from aggregation. Uninstalling a separately approved read-only App would
  additionally remove its transport authority.
- **Consumer vs. SoftwareFactory operational ownership:**
  - *Consumer repository owner:* Owns default-branch `.github/softwarefactory-policy.json`
    (opt-in/revocation, `allowedCategories`, `retentionDays`, and local coverage/security/review
    floors), caller workflow pins, GitHub App installation/uninstall, and consumer Actions runner
    and artifact storage billing/custody.
  - *SoftwareFactory maintainer (`Jamula/SoftwareFactory`):* Owns the reusable telemetry workflow
    definition, the read-only GitHub App registration and pull-only ingestion workflow (once
    separately owner-approved), fail-closed receipt verification and quarantine, cross-consumer
    cohort aggregation, and advisory PR proposals strictly scoped to `Jamula/SoftwareFactory`
    (`1471342715`, `directMainMutation: false`, `autoPolicyMutation: false`,
    `consumerPolicyMutation: false`).
- **Explicit unmet blockers (`#205` stays open; `liveExport: false`):**
  1. **Consumer owner consent:** Each participating repository owner must separately authorize
     current default-branch `telemetryLearning.enabled: true`, categories, retention, and coverage
     floors; consumer activation is not implied by this implementation or by autonomous-delivery
     consent.
  2. **SoftwareFactory and consumer owner transport authorization:** SoftwareFactory owners
     must separately approve registration and protected workflow use; each consumer owner must
     separately approve App installation and artifact access. No App, credential, token, secret,
     or cross-repository authorization exists today (`sharedAdminToken: false`;
     `repoScopedLiveAuthVerified` remains `false`).
  3. **Supported hosting and provenance:** A future live path requires supported GitHub-hosted
     execution plus authenticated repository/run/artifact provenance and a protected
     `.github/workflows/` owner approval. A personal laptop, open chat, always-on local process,
     external collector, or provider call is not an accepted host or transport.
  4. **Live cohort and policy gate evidence:** At least two independently consented consumers
     and five authenticated autonomous accepted outcomes are required before a live cohort can
     be claimed; all existing offline, synthetic, and historical-proxy evidence remains
     quarantined from that claim.
  5. **Budget and platform attribution:** The [#105](https://github.com/Jamula/SoftwareFactory/issues/105)
     `$0.00` overage hard stop remains authoritative, and GitHub Billing lacks native
     per-repository AI-credit / multi-repo Cloud Sandbox columns. Per-repository AI-credit
     totals stay `null` unless backed by an authoritative per-task meter receipt; no paid
     hosting, external service, or estimated-spend exception is permitted.

### 5.2 Exact operational acceptance prerequisites and current disposition

No item below is authorized by the offline implementation. Each row requires separate,
durable owner evidence; completion of one row cannot imply approval for another.

| Prerequisite | Owner evidence required before activation | Current disposition |
|---|---|---|
| Least-privilege read-only GitHub App | Separate SoftwareFactory owner approval; protected registration record; consumer-side installation approvals; exact `contents: read`, `actions: read`, and `metadata: read` scopes; `sharedAdminToken: false`; zero committed secrets | **Blocked — no approval or App registration evidence** |
| Protected pull-only ingestion workflow | Separate owner approval for a `.github/workflows/` change, GitHub-hosted execution, and the exact immutable action/workflow pins; repository/run/artifact provenance authentication and least-privilege write-free permissions verified at exact head | **Blocked — not provisioned or enabled** |
| Consumer consent cohort | At least two repository owners separately commit `telemetryLearning.enabled: true` on their trusted default branches, with reviewed categories, coverage floors, and `1..90`-day retention; one-commit disable/removal is verified before each pull | **Blocked — zero live consumer consents recorded for #205 acceptance** |
| Acceptance cohort evidence | At least five artifacts independently authenticated as `verified-autonomous-outcome`, stage `acceptance`, outcome `eligible`, reason `NONE`, from at least two consented repositories; authenticated provenance, exact head, and review/gate receipts required | **Blocked — offline/synthetic/historical-proxy evidence is quarantined and cannot count** |
| Hosting, retention, privacy, and budget | Supported GitHub-hosted runner only; artifact retention within consent; bounded metadata-only payloads; overflow rejection; no source/title/path/body/actor/URL/secret material; `$0.00` unapproved spend and pooled billing `null` | **Offline design/evaluator evidence present; live evidence blocked** |

Revocation is operationally successful only when the next pull re-reads the current
default-branch policy and excludes that consumer before artifact access. Aggregation must
fail closed on a partial batch, unauthenticated provenance, unknown retention/consent state,
or missing cohort evidence. A laptop, open chat, always-on local process, external collector,
provider call, consumer write token, shared admin token, or paid service is not a permitted
substitute for any blocked prerequisite.

