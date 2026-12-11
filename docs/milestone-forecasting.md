# Milestone forecasting and delivery drift contract

The offline forecasting module (`tools/engineering-coordinator/milestone-forecast.mjs`)
implements a pure, deterministic, metadata-only, read-only, fail-closed milestone
forecast ledger, forward forecast evaluator, signed delivery drift reporter, and
`#205`-aligned repository-consented telemetry builder for `#211`.

No function in `tools/engineering-coordinator/milestone-forecast.mjs` reads or
mutates GitHub milestones, writes git refs, persists local files, invokes external
APIs, exports live telemetry, or incurs paid spend. Every result is frozen with
`shadow: true`, `readOnly: true`, and `liveMutation: false` (and `liveExport: false`
for telemetry receipts).

## 1. Repository-scoped immutable-baseline forecast record

`computeScopeDigest(scope)` computes a canonical, order-independent SHA-256 digest
over normalized milestone scope metadata (`issueNumbers`, `dependencies`,
`acceptanceCriteriaCount`, privacy-preserving non-zero 64-hex
`acceptanceCriteriaDigest`, and optional `deliverableKeys`). Binding
`acceptanceCriteriaDigest` ensures materially changed acceptance criteria produce a
distinct `scopeDigest` and increment `scopeVersion` even when
`acceptanceCriteriaCount` is unchanged—without storing sensitive criterion prose.

`createMilestoneForecastRecord(input)` initializes a version-1 record
(`MILESTONE_FORECAST_SCHEMA_VERSION = 1`) scoped to a single numeric `repositoryId`
and `milestoneId`, explicitly separating:

- `ownerTargetMs`: the repository owner's target date (nullable; never conflated
  with a forecast).
- `originalForecast`: the immutable baseline forecast snapshot (`forecastedAtMs`,
  `projectedAcceptanceMs`, `confidenceBandMs: null`, optional
  `uncalibratedScenarioRangeMs` with `statisticalConfidence: false`,
  `calibrationStatus`, `comparableOutcomeCount`, sanitized `assumptions`, and
  `basisDigest`). Non-null `confidenceBandMs` is rejected fail-closed
  (`UNSUPPORTED_CONFIDENCE_BAND`) because uncalibrated samples never justify
  statistical confidence intervals.
- `revisions` and `outcomeHistory`: append-only, unified hash-chained transition
  histories across every `casVersion` (`1..recordVersion`), preserving all prior
  forecasts, scope versions, and outcome state transitions without gaps.
- `outcome`: current lifecycle snapshot (`open`, `accepted`, `closed_unaccepted`,
  `cancelled`, `overdue`), separating `githubIssuesClosedAtMs` from verified
  `actualAcceptance` (initially `null`), matching the tail of `outcomeHistory`.
- Integrity digests: `baselineDigest` locks immutable genesis fields (including
  `baselineHeadSha`, `originalForecast`, `ownerTargetMs`, `baselineScope`, and
  `baselineScopeDigest`), `chainHeadDigest` locks the unified revision + outcome
  hash chain, and `recordDigest` locks the full record state. Every API returns
  `digestAuthenticatesWriter: false` (or `digestAuthenticatesInputs: false`):
  digests check payload integrity only and never authenticate writer identity,
  authorization, or external evidence truth.

All inputs are validated fail-closed: proxies, getter properties, sparse arrays,
extra keys, untrusted writer metadata, all-zero 40-hex commit sentinels or
all-zero 64-hex digest sentinels, invalid scenario ranges, future forecast
timestamps, ungrounded calibration claims, and secret-like strings are rejected.

## 2. CAS fencing, tamper verification, and history reconciliation

- **`verifyMilestoneForecastRecord(record)`**: deterministically validates record
  structure, trusted writer provenance, non-zero commit SHAs and digests,
  immutable `baselineScope` and `baselineDigest` (`TAMPERED_BASELINE`), canonical
  `scopeDigest` (`TAMPERED_SCOPE_DIGEST`), complete gap-free `1..recordVersion`
  hash-chain ancestry across both `revisions` and `outcomeHistory`, terminal
  fencing, chronological acceptance coherence (`ACCEPTANCE_PRECEDES_LATEST_FORECAST`),
  outcome invariants, and full `recordDigest` (`TAMPERED_HISTORY`).
- **`appendForecastRevision(record, revision, options)`**: verifies the input
  record, enforces compare-and-swap fencing via `options.expectedVersion`
  (`STALE_WRITE_CONFLICT`) and optional `expectedChainHeadDigest` /
  `expectedRecordDigest` (`REVISION_CONFLICT`), rejects mutations on terminal
  (`accepted` / `cancelled`) milestones (`MILESTONE_TERMINAL`), enforces the
  `MAX_HISTORY_ENTRIES = 256` cap (`REVISION_HISTORY_LIMIT_REACHED`), and appends
  a new hash-chained revision while preserving `baselineHeadSha`,
  `originalForecast`, prior revisions, and `outcomeHistory` unchanged.
- **`recordMilestoneOutcome(record, outcome, options)`**: appends a hash-chained
  entry to `outcomeHistory` with CAS fencing and `MAX_HISTORY_ENTRIES = 256`
  bounding for non-terminal transitions (`OUTCOME_HISTORY_LIMIT_REACHED`), while
  reserving a single bounded 257th slot (`MAX_HISTORY_ENTRIES + 1`) exclusively
  for valid terminal completion (`accepted` or `cancelled`) so a full 256-entry
  non-terminal ledger can still terminate without losing prior ancestry:
  - `accepted` requires a non-null `actualAcceptance` with a non-zero 40-hex
    `exactHeadSha`, `independentReviewVerified: true`, `requiredChecksPassed: true`
    (`UNVERIFIED_ACCEPTANCE`), `acceptedAtMs` no earlier than the latest forecast
    or revision timestamp (`ACCEPTANCE_PRECEDES_LATEST_FORECAST`, preventing
    retrospective forecast revisions), and `verifiedIssueNumbers` matching every
    issue in the current milestone scope (`INCOMPLETE_ACCEPTANCE_SCOPE`).
  - `closed_unaccepted` requires `githubIssuesClosedAtMs` and `actualAcceptance: null`
    (`MISSING_ISSUE_CLOSURE_TIMESTAMP` if closure time is omitted).
  - `open`, `overdue`, and `cancelled` forbid a non-null `actualAcceptance`.
- **`reconcileMilestoneForecastHistory(baseRecord, incomingRecord)`**: verifies
  both records and accepts only identical (`NO_OP_IDENTICAL`) or strictly monotonic
  fast-forward extensions (`FAST_FORWARD_ACCEPTED`) whose complete ordered
  `1..baseRecord.recordVersion` revision-and-outcome hash chain matches
  `baseRecord` entry-for-entry. Cross-repo or cross-milestone inputs
  (`IDENTITY_MISMATCH`), differing baselines (`BASELINE_CONFLICT`), regressed CAS
  versions (`STALE_WRITE_CONFLICT`), and divergent revision or outcome histories
  (`CONFLICTING_HISTORY_FORK`) fail closed rather than silently overwriting
  original forecasts or losing prior outcome transitions (such as
  `closed_unaccepted`).

### Reproducible offline hosted-CAS proof harness

`verifyMilestoneForecastPersistenceProof(input)` replays the contract a future
GitHub-hosted persistence adapter must satisfy without reading or writing a
repository, ref, object store, or milestone:

- `acceptedSnapshots` must begin with the version-0 baseline and contain at
  least two snapshots from strictly increasing trusted workflow runs. Each
  snapshot run ID and attempt must match the writer of its latest hash-chain
  transition, and every later snapshot must be a monotonic `FAST_FORWARD_ACCEPTED`
  extension of the previous durable view.
- `rejectedSnapshots` must include exact, deterministically verified rejections for
  stale input (`STALE_WRITE_CONFLICT`), a same-version fork
  (`CONFLICTING_HISTORY_FORK`), tampered history, and a different repository
  (`IDENTITY_MISMATCH`).
- A successful result is only `proofStatus: "OFFLINE_REPLAY_ONLY"`. It sets
  `hostedPersistenceVerified: false`,
  `durableWriterAuthenticationVerified: false`, `liveMutation: false`, and
  `digestAuthenticatesWriter: false`; its deterministic proof digest binds the
  replayed metadata but does not authenticate a writer, storage round trip, or
  external evidence.

This harness makes the expected compare-and-swap, ordering, tamper, and
repository-isolation behavior reproducible while leaving live persistence
unclaimed. A hosted adapter must not weaken the contract: it must atomically
fence writes with the expected record version, chain digest, and record digest,
verify owner-approved default-branch workflow provenance, and reject a write
rather than repair partial, stale, conflicting, or cross-repository state.

## 3. Forward milestone forecast evaluator and calibration guardrails

`evaluateForwardMilestoneForecast(input)` produces deterministic,
evidence-provenanced projections using integer nearest-rank percentiles over
same-repository comparable outcomes, blocked dependency unblock timestamps,
verified active agent capacity and `$0` budget authority, and positive scope-delta
risk buffers:

- **Input-bound `basisDigest`**: `basisDigest` commits to all normalized inputs
  driving the projection—including each comparable outcome's `milestoneId`,
  `issueCount`, `actualDurationMs`, and `evidenceDigest` (as well as excluded
  outcome metadata, `scopeDigest`, capacity, blocked dependencies, and
  `scopeDeltaIssues`)—so altering measured durations or issue counts always
  changes `basisDigest`. Dependency IDs use locale-independent ordinal ordering.
  The result explicitly sets
  `digestAuthenticatesInputs: false`.
- **Repository and evidence isolation**: cross-repository comparable outcomes fail
  closed (`CROSS_REPO_EVIDENCE_FORBIDDEN`). Outcomes marked `closedOnly: true`,
  `verifiedAccepted: false`, or `scopeChanged: true` are excluded from baseline
  velocity and counted explicitly in provenance metadata.
- **Insufficient-evidence fail-closed behavior**:
  - `remainingIssueCount === 0` returns `status: "unknown"`
    (`NO_REMAINING_ISSUES_AWAITING_ACCEPTANCE`) with `projectedAcceptanceMs: null`.
  - Unverified capacity, unverified `$0` budget, or zero active agents returns
    `status: "unknown"` (`CAPACITY_OR_BUDGET_UNVERIFIED`) with
    `projectedAcceptanceMs: null`.
  - Any blocked dependency with `expectedUnblockAtMs === null` returns
    `status: "unknown"` (`DEPENDENCY_UNBLOCK_UNKNOWN`) with
    `projectedAcceptanceMs: null`.
  - A blocked dependency whose estimated unblock time is earlier than `asOfMs`
    returns `status: "unknown"` (`DEPENDENCY_UNBLOCK_STALE`) with no projection.
  - Zero usable comparable verified outcomes returns `status: "unknown"`
    (`INSUFFICIENT_COMPARABLE_OUTCOMES`); `1..4` usable outcomes (`< MIN_CALIBRATED_OUTCOMES = 5`)
    returns `status: "uncalibrated"` (`INSUFFICIENT_SAMPLE_UNCALIBRATED`), both with
    `projectedAcceptanceMs: null`, `confidenceBandMs: null`, and
    `uncalibratedScenarioRangeMs: null`.
- **Uncalibrated sample-count and non-statistical scenario guardrail**: even when
  `>= 5` comparable verified outcomes are present, the evaluator emits
  `calibrationStatus: "exploratory-uncalibrated"`,
  `calibratedAccuracyEstablished: false`, `sampleCountEstablishesAccuracy: false`,
  and `confidenceBandMs: null`, exposing percentile spreads solely as an
  explicitly named `uncalibratedScenarioRangeMs` (`optimisticScenarioMs`,
  `pessimisticScenarioMs`, `statisticalConfidence: false`). A raw sample count
  alone never establishes forecast accuracy or statistical confidence. Integer
  arithmetic is exact; an out-of-range projection or scenario fails closed
  (`FORECAST_TIMESTAMP_OUT_OF_RANGE`).

## 4. Signed delivery drift semantics

`measureMilestoneDeliveryDrift(record, options)` reports signed delivery drift
(`actualAcceptedAtMs - forecastMs`, where positive values mean late, negative values
mean early, and `0` means on-time without `-0`) separately for:

- `originalForecastDriftMs`: drift against the immutable `originalForecast`.
- `latestForecastDriftMs`: drift against the latest revision (or `originalForecast`
  when no revisions exist).
- `ownerTargetVarianceMs`: variance against `ownerTargetMs`, kept strictly separate
  from forecast drift.
- `forecastRevisionShiftMs`: signed movement between `originalForecast` and
  `latestForecast`.

Lifecycle handling without manufacturing outcomes or accuracy:

| Milestone state | `outcomeMeasured` | Signed drift fields | Notes |
| --- | --- | --- | --- |
| `accepted-complete` | `true` | Computed against `actualAcceptance.acceptedAtMs` | `comparableForCalibration` is `false` when scope changed or baseline/latest forecast is `null`; `forecastAccuracyEstablished` stays `false`. |
| `issue-closed-unaccepted` | `false` | `null` | Preserves `githubIssuesClosedAtMs` separately; issue closure never counts as acceptance. |
| `open` | `false` | `null` | Unfinished milestone; no fabricated outcome. |
| `overdue` | `false` | `null` | Triggered by explicit `overdue` outcome or `options.asOfMs` past forecast/target; optional `elapsedPastLatestForecastMs` is advisory only. |
| `cancelled` | `false` | `null` | Cancelled milestone; no fabricated outcome. |
| `missing-evidence` | `false` | `null` | Triggered when `options.missingEvidence === true`. |

## 5. `#205`-aligned repository-consented telemetry contract

`buildConsentedForecastTelemetry(input)` constructs a sanitized, metadata-only
consumer telemetry receipt (`schemaVersion: 1`, `liveExport: false`,
`transportStatus: "OFFLINE_SYNTHETIC_ONLY"`) directly compatible with
`verifyAndQuarantineConsumerReceipts` in
`tools/engineering-factory/optimistic-improver.mjs`:

- **Explicit opt-in consent**: validates consumer consent via
  `verifyConsumerTelemetryConsent`, binds `repositoryId`, `policyCommitSha`, and
  `defaultBranch`, and requires `milestone-eta-drift` plus every populated
  execution/gate category (`CATEGORY_NOT_CONSENTED`).
- **Source provenance**: synthetic fixtures require both the runner and
  execution receipt source to be `synthetic`; verified outcomes require both
  to be `github-hosted` and exact-head verification. Accepted milestone telemetry
  must use the recorded acceptance SHA (`ACCEPTANCE_HEAD_MISMATCH`).
- **Complete gate validation**: a populated `gateSummary` requires the caller's
  `requiredCoverage` policy (`minLinePct`, `minBranchPct`), and its thresholds,
  coverage counts, nullable boolean gates, bypass count, and paired rework counts
  must meet the `#205` contract before consent is checked for populated categories.
  The supplied policy is caller-asserted; `#205` ingestion independently checks
  the registered consumer policy and may reject a weakened threshold.
- **Privacy boundary**: rejects forbidden privacy keys (`title`, `paths`, `body`,
  `author`, `prompt`, `secret`, etc.), secret-like patterns, proxies, and getters
  across all non-record telemetry inputs while validating `record` directly via
  `verifyMilestoneForecastRecord` (so valid multi-transition histories up to
  `MAX_HISTORY_ENTRIES` never hit node-budget false rejections). Record creation
  and verification also reject secret-like milestone buckets. The emitted
  `forecastDriftSummary` contains only numeric counts/drifts, enum state, and
  `scopeChanged` boolean—never assumptions text, issue numbers, paths, or private
  repository data.
- **Cost and billing boundary**: when `billingAttribution` is omitted or `null`,
  all unverified fields default to `unverified` / `unknown` / `null` rather than
  coercing missing cost or budget to `0`. Any non-null credit/sandbox figure under
  non-repository scope fails closed (`UNVERIFIED_ZERO_OR_ATTRIBUTION_FORBIDDEN`),
  and any positive incremental spend fails closed (`INCREMENTAL_SPEND_NONZERO`).
- **Unaccepted drift invariant**: for every non-`accepted-complete` state,
  `baselineForecastDriftMs`, `revisedForecastDriftMs`, and `ownerTargetDriftMs` are
  emitted as `null`, matching `#205`'s `UNACCEPTED_MILESTONE_DRIFT_FORBIDDEN` check.
  Drift evaluation uses the receipt's `observedAtMs`; an explicit
  `driftOptions.asOfMs` must match it (`DRIFT_AS_OF_MISMATCH`) because the receipt
  does not carry a separate evaluation time.

## 6. Remaining live-persistence and owner-approval blockers

This offline implementation does **not** claim live persistence, live calibration,
or live cross-repository telemetry export. Every ledger/evaluator/telemetry output
surfaces `MILESTONE_FORECAST_HOSTED_BLOCKERS`:

1. `SUPPORTED_HOSTED_PERSISTENCE_UNVERIFIED`: GitHub-hosted durable forecast
   storage with compare-and-swap fencing (not ephemeral runner storage, local disks,
   or open chat transcripts) is not yet provisioned or verified. The exact blocked
   dependency is repository-owner approval and provisioning of a supported
   GitHub-hosted durable object with atomic CAS semantics and cross-run replay.
2. `DURABLE_CAS_WRITER_UNVERIFIED`: trusted workflow writer authentication and
   atomic CAS persistence across runs remain pending that owner-approved storage
   plus verified default-branch workflow provenance.
3. `OWNER_APPROVAL_REQUIRED_FOR_MILESTONE_MUTATION`: separate repository-owner
   authorization is required before reading/writing live consumer milestone metadata.
4. `OWNER_CONSENT_REQUIRED_FOR_LIVE_TELEMETRY_205`: separate opt-in repository
   consent and verified `#205` transport are required before enabling live telemetry
   export.
5. `LIVE_EMPIRICAL_CALIBRATION_PENDING`: live calibration over `>= 5` independently
   verified completed milestones across runs has not yet been performed; fewer
   samples remain `unknown` or `uncalibrated`, never fabricated accuracy.
