# Milestone forecasting and delivery drift contract

The offline forecasting module (`tools/engineering-coordinator/milestone-forecast.mjs`)
implements a pure, deterministic, metadata-only, read-only, fail-closed milestone
forecast ledger, forward forecast evaluator, signed delivery drift reporter, and
`#205`-aligned repository-consented telemetry builder for `#211`.

No function in `tools/engineering-coordinator/milestone-forecast.mjs` reads or
mutates GitHub milestones, writes git refs, persists local files, invokes external
APIs, exports live telemetry, or incurs paid spend. It therefore proves neither
durable hosted persistence nor live empirical calibration. It does not claim
provider credentials, owner authorization, cross-repository telemetry, cost
evidence, or a date for any such hosted capability. Every result is frozen with
`shadow: true`, `readOnly: true`, and `liveMutation: false` (and
`liveExport: false` for telemetry receipts).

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
  structure, the allowlisted shape of claimed writer metadata, non-zero commit
  SHAs and digests, and strictly advancing claimed writer provenance across
  every revision and outcome transition. The next writer's GitHub
  `workflowRunId` must be greater than the previous transition's, or—only for
  the same run—its `runAttempt` must be greater. Stale, equal, reused, or
  regressing run/attempt metadata is rejected as
  `WRITER_PROVENANCE_REGRESSION`,
  immutable `baselineScope` and `baselineDigest` (`TAMPERED_BASELINE`), canonical
  `scopeDigest` (`TAMPERED_SCOPE_DIGEST`), complete gap-free `1..recordVersion`
  hash-chain ancestry across both `revisions` and `outcomeHistory`, terminal
  fencing, chronological acceptance coherence (`ACCEPTANCE_PRECEDES_LATEST_FORECAST`),
  outcome invariants, and full `recordDigest` (`TAMPERED_HISTORY`).
- **`appendForecastRevision(record, revision, options)`**: verifies the input
  record, and requires a single exact-record CAS fence containing
  `expectedVersion`, `expectedChainHeadDigest`, and `expectedRecordDigest`.
  Any missing digest or extra field is `INVALID_CAS_OPTIONS`; a version mismatch
  is `STALE_WRITE_CONFLICT`, and a digest mismatch is `REVISION_CONFLICT`. It
  rejects mutations on terminal (`accepted` / `cancelled`) milestones
  (`MILESTONE_TERMINAL`), enforces the
  `MAX_HISTORY_ENTRIES = 256` cap (`REVISION_HISTORY_LIMIT_REACHED`), and appends
  a new hash-chained revision while preserving `baselineHeadSha`,
  `originalForecast`, prior revisions, and `outcomeHistory` unchanged.
- **`recordMilestoneOutcome(record, outcome, options)`**: applies that same exact
  three-field CAS fence and appends a hash-chained entry to `outcomeHistory`
  with `MAX_HISTORY_ENTRIES = 256`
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

Both mutation functions (`appendForecastRevision` and `recordMilestoneOutcome`)
apply the same strict writer-provenance advancement check before producing a
transition; record verification independently checks the entire transition
sequence. `verifyMilestoneForecastRecord` exposes
`writerProvenanceConsistent: true` only when that claimed run/attempt sequence is
internally consistent. That flag does not authenticate the writer:
`digestAuthenticatesWriter` remains `false`, and no hosted workflow identity,
authorization, or durable write is established.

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

Writer labels are not writer authentication in this offline module. A writer is
accepted only when its exact metadata shape has
`source: "trusted-default-branch-workflow"`, an allowed `actorType`
(`github-actions` or `owner-approved-bot`), and positive workflow run ID and
attempt values. The verifier does not contact GitHub, inspect a workflow
definition, prove that the run executed on the default branch, verify an actor or
credential, or establish that the claimed run produced the transition. The
writer metadata is nevertheless payload-bound: baseline writer data participates
in `baselineDigest`; revision writer data participates in its `entryDigest`; and
outcome writer data participates in the outcome entry digest through the
`outcome` payload. Altering provenance metadata therefore fails integrity
verification. For otherwise-valid transition writer metadata, transition and
full-record integrity are verified before a `WRITER_PROVENANCE_REGRESSION`
result is emitted. A stale edit to a writer that would reuse or regress a
run/attempt with unrecomputed hashes is therefore rejected as
`TAMPERED_HISTORY`; digest-consistent reuse or regression still produces
`WRITER_PROVENANCE_REGRESSION`. Malformed or untrusted baseline or outcome
writer metadata instead returns `INVALID_WRITER` or `UNTRUSTED_WRITER` before
its digest is checked; the proof harness does not count either result as
tampering. Intact hashes and monotonic claimed identifiers still do not
authenticate that provenance.

### Reproducible offline hosted-CAS proof harness

`verifyMilestoneForecastPersistenceProof(input)` replays the contract a future
GitHub-hosted persistence adapter must satisfy without reading or writing a
repository, ref, object store, or milestone:

- `acceptedSnapshots` must begin with the version-0 baseline and contain at
  least two snapshots whose claimed workflow runs have strictly increasing IDs.
  Each
  snapshot run ID and attempt must match the writer of its latest hash-chain
  transition, and every later snapshot must be a monotonic `FAST_FORWARD_ACCEPTED`
  extension of the previous durable view.
- `rejectedSnapshots` must include exact, deterministically verified rejections for
  stale input (`STALE_WRITE_CONFLICT`), a same-version fork
  (`CONFLICTING_HISTORY_FORK`), tampered history, writer-provenance regression
  (`WRITER_PROVENANCE_REGRESSION`), and a different repository
  (`IDENTITY_MISMATCH`). The proof therefore requires at least five rejection
  fixtures and records all five rejection categories.
- A successful result is only `proofStatus: "OFFLINE_REPLAY_ONLY"`. It sets
  `hostedPersistenceVerified: false`,
  `durableWriterAuthenticationVerified: false`,
  `writerProvenanceConsistent: true`, `liveMutation: false`, and
  `digestAuthenticatesWriter: false`. Accepted snapshot receipts retain the
  claimed writer source, actor type, run ID, and attempt with
  `authenticated: false`; the deterministic proof digest binds the replayed
  metadata but does not authenticate a writer, storage round trip, or external
  evidence.

`durableWriterAuthenticationVerified` remains `false` even when
`writerProvenanceConsistent` is `true`. The latter reports only internal
run/attempt ordering and does not establish a default-branch workflow run, actor
identity, credential, repository permission, owner approval, or successful
durable persistence.

This harness makes the expected compare-and-swap, ordering, tamper, and
repository-isolation behavior reproducible while leaving live persistence
unclaimed. It is an offline replay proof, not hosted verification and not
cryptographic proof of writer identity.

### Required hosted-adapter contract

A future GitHub-hosted persistence adapter must satisfy all of the following
before the module's shadow results may be treated as durable:

1. **Authenticated writer provenance.** Independently verify from GitHub-hosted
   evidence that the exact workflow run and attempt belong to this repository,
   executed from the owner-approved default-branch workflow definition, have the
   permitted workflow/actor identity, and were the run that authored the proposed
   transition. A caller-supplied label or digest is insufficient, as are
   personal-laptop, chat, pull-request, or foreign-repository claims.
2. **Atomic provenance-bound CAS.** Read the durable current state and atomically
   commit the proposed next state only when the supplied expected
   `recordVersion` equals the durable version and the expected
   `chainHeadDigest` equals the durable transition head. Requiring the expected
   full `recordDigest` as an additional fence is the defense in depth implemented
   by the offline APIs. Version, head digest, full-state digest, repository and
   milestone identity, and independently verified writer evidence must refer to
   the same transition; no disconnected check-and-write sequence is permitted.
3. **Transition binding.** Every revision or outcome transition must bind its
   sequence number, timestamp, head SHA, previous entry digest, scope/forecast or
   outcome payload, and verified writer provenance into the hash chain. The
   baseline and complete record must remain digest-bound to their writer and
   immutable baseline fields.
4. **Fast-forward-only reconciliation.** Only an identical no-op or a strictly
   monotonic extension with an identical baseline and identical ordered prefix
   may replace the durable view. The adapter must never rebase, merge, truncate,
   repair, or choose a winner between histories.
5. **Fail-closed rejection.** It must reject without mutation on stale version
   (`STALE_WRITE_CONFLICT`), same-version or divergent prefix history
   (`CONFLICTING_HISTORY_FORK`), mismatched transition or record head
   (`REVISION_CONFLICT`), tampered baseline/history/scope
   (`TAMPERED_*`), terminal transition, malformed evidence, or cross-repository
   or cross-milestone identity (`IDENTITY_MISMATCH`). A failed authenticated CAS
   must remain a failed write; the adapter must not synthesize recovery state.

The offline proof can verify only the deterministic replay consequences of
these rules. It cannot verify the hosting primitive, atomic storage operation,
workflow identity, credential boundary, durable replay, or failed-write
non-mutation across real GitHub-hosted runs.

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
  velocity and counted explicitly in provenance metadata. Every comparable
  `evidenceDigest` must be unique across the supplied outcomes, including
  outcomes later excluded from the usable sample. Replaying one digest under
  multiple milestone IDs is rejected as `DUPLICATE_COMPARABLE_EVIDENCE` before
  any zero-, below-five-, or five-plus-sample threshold is applied. This is an
  internal evidence-reuse guard, not external authentication of the evidence.
  The evaluator also
  exposes ordered `comparableEvidenceDigests` for usable outcomes and
  `excludedEvidenceDigests` for excluded outcomes; both are deterministically
  sorted. Their presence does not authenticate the underlying evidence, and
  `digestAuthenticatesInputs` remains `false`.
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
    (`INSUFFICIENT_COMPARABLE_OUTCOMES`); `1..4` usable outcomes
    (`< MIN_CALIBRATED_OUTCOMES = 5`) returns `status: "uncalibrated"`
    (`INSUFFICIENT_SAMPLE_UNCALIBRATED`). Both return
    `projectedAcceptanceMs: null`, `confidenceBandMs: null`, and
    `uncalibratedScenarioRangeMs: null`. In particular, no estimate is emitted
    below five comparable verified accepted outcomes.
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
  Five samples only clear the implementation's deterministic threshold for an
  exploratory scenario calculation; they do not calibrate the model or create a
  live empirical accuracy claim. Evidence source, repository identity,
  acceptance verification, scope stability, closure state, measured durations,
  issue counts, and the normalized `basisDigest` remain provenance inputs to
  every calculation.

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

## 6. Remaining live-persistence and owner/hosting blockers

This offline implementation does **not** claim live persistence, live calibration,
or live cross-repository telemetry export. Every ledger/evaluator/telemetry output
surfaces exactly `MILESTONE_FORECAST_HOSTED_BLOCKERS`. Persistence and telemetry
remain disabled until all applicable owner and hosting gates below have
independent evidence:

1. `SUPPORTED_HOSTED_PERSISTENCE_UNVERIFIED`: GitHub-hosted durable forecast
   storage with compare-and-swap fencing (not ephemeral runner storage, local disks,
   or open chat transcripts) is not yet provisioned or verified. The exact blocked
   dependency is repository-owner approval and provisioning of a supported
   GitHub-hosted durable object with atomic CAS semantics and cross-run replay.
2. `DURABLE_CAS_WRITER_UNVERIFIED`: trusted workflow writer authentication and
   atomic CAS persistence across runs remain pending that owner-approved storage
   plus verified default-branch workflow provenance. Verified provenance must bind
   repository, milestone, workflow run, attempt, actor type, approved default-branch
   workflow definition, and each transition before persistence; no provider
   credential is presently proven.
3. `OWNER_APPROVAL_REQUIRED_FOR_MILESTONE_MUTATION`: separate repository-owner
   authorization is required before reading or writing live consumer milestone
   metadata. This code does not imply or generate that approval.
4. `OWNER_CONSENT_REQUIRED_FOR_LIVE_TELEMETRY_205`: separate opt-in repository
   consent and verified `#205` transport are required before enabling live telemetry
   export. No consent, cross-repository export, or live telemetry transport is
   established by the offline receipt.
5. `LIVE_EMPIRICAL_CALIBRATION_PENDING`: live calibration over `>= 5` independently
   verified completed milestones across runs has not yet been performed; fewer
   samples remain `unknown` or `uncalibrated`, never fabricated accuracy. A future
   hosted study must provide verifiable same-repository evidence for each outcome;
   a sample count alone still cannot establish accuracy.

The first, second, and third gates are prerequisites for persistence. The fourth
gate is a separate prerequisite for telemetry export; telemetry consent does not
authorize milestone mutation. The fifth is a separate evidence requirement for
any future empirical calibration claim. Offline replay, test fixtures, and
synthetic receipts do not satisfy any live gate and provide no cost, owner,
provider, or hosting evidence.
