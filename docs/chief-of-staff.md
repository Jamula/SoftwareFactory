# Chief-of-staff coordinator contract

The named `chief-of-staff` role (`agents/chief-of-staff.md`) and pure evaluator
module (`tools/engineering-coordinator/chief-of-staff.mjs`) define an offline,
deterministic, metadata-only, read-only, fail-closed reconstruction and
advisory coordination contract for `#214`.

For a deterministic, zero-network operator check of the handoff and restart
contract, run `node --test
tests/engineering-coordinator/chief-of-staff.test.mjs` as part of the
[read-only onboarding walkthrough](onboarding.md#8-deterministic-read-only-operator-walkthrough-0-spend-zero-network).
Passing that command verifies the pure evaluator only; it does not complete the
hosted-persistence proof below.

No function in `tools/engineering-coordinator/chief-of-staff.mjs` reads GitHub,
writes refs, persists files, dispatches agents, merges pull requests, exports
telemetry, provisions credentials, or spends funds. All outputs are frozen
shadow structures with `shadow: true`, `liveDispatch: false`, and
`liveMerge: false`.

## Merge-to-completion delivery protocol

An implementation lane is not complete because it has a commit, pushed branch,
open pull request, passing local test, or idle worker. The lane remains active
until its scoped pull request merges through the supported Squash Merge Queue
after exact-head checks and independent review are satisfied. The coordinator
must continue across ordinary failures by repairing findings, rerunning the
narrowest proving checks, refreshing a stale base, recovering an eligible queue
entry, or routing a dependency into another non-overlapping lane. Because this
role is shadow-only, these are emitted as durable `next safe step` requests for a
separately authorized executor; the chief-of-staff evaluator does not perform,
authorize, or claim those mutations. The merge/post-merge evidence requirement
is an operating protocol for that executor, not an added enforcement field in
the current offline evaluator contract.

A human-only gate does not pause unrelated work. The coordinator records the
exact irreducible approval, account, billing, protected-path, or review
decision once and continues every independent safe lane. It must not infer or
fabricate approval, self-approve, bypass rulesets, provision credentials, enable
live operations, or incur paid usage to force completion. A lane may report an
external blocker only after bounded safe alternatives are exhausted, and an
issue cannot be represented as complete until its merge and post-merge evidence
exist. Alternatives consume the lane's persisted `attempts/maxAttempts` fence
and stop at `executionDeadlineMs`; exhausted attempts or time become terminal
`exhausted` / `EXECUTION_TIMEOUT` evidence rather than a fresh retry budget.

## Named role and fresh-execution reconstruction

`agents/chief-of-staff.md` defines how a fresh GitHub-hosted execution resumes
without a personal laptop, open interactive chat, or always-on local daemon:

- **Authoritative sources only:** GitHub issues, pull requests, milestones,
  branch rulesets, and reviewed trusted repository records remain the source of
  truth. Session summaries and optional Copilot Memory are non-authoritative
  hints (`authoritative: false`) that can never substitute for missing
  observations or claim approvals/completions
  (`UNTRUSTED_HINT_AUTHORITY_FORBIDDEN`).
- **Eight reconstructed reference kinds:** `priority`, `milestone`, `ownership`,
  `dependency`, `blocker`, `decision`, `evidence`, and `approval`, represented
  strictly as numeric IDs, source kinds, and SHA-256 metadata digests without
  raw issue/PR prose, prompts, secrets, or private consumer data.
- **No repository-name authorization:** Every resume, coordination, and
  milestone check requires the numeric `repositoryId` to appear in the caller's
  explicit `authorizedRepositoryIds` scope (`UNAUTHORIZED_REPOSITORY`), never
  trusting a repository name string.

## Offline contract evaluators

### 1. Reference reconciliation (`reconstructChiefOfStaff`)

Reconciles a version-1 handoff (`schemaVersion: 1`, numeric `repositoryId`,
40-hex `headSha`, `createdAtMs`, and bounded unique `references`) against
caller-supplied fresh observations (`current` or `revoked`, same repository ID,
no older than the handoff, within `maxAgeMs`). Missing, duplicated, stale,
future, malformed, proxy/getter, conflicting, revoked, or cross-repository
inputs fail closed.

### 2. Provenance-bound handoff and cold restart/resume (`createChiefOfStaffHandoff`, `resumeChiefOfStaffSession`)

- `createChiefOfStaffHandoff` builds a JSON-serializable, versioned handoff
  bound to `repositoryId`, `repository`, `headSha`, monotonic `sequence` and
  `generation`, `createdAtMs`, `maxAgeMs`, trusted workflow writer metadata
  (`source: "trusted-default-branch-workflow"`, `workflowRunId`, `runAttempt`,
  `actorType` in `["github-actions", "owner-approved-bot"]`), unique bounded
  `references`, and a canonical SHA-256 `handoffDigest`.
- `digestAuthenticatesWriter` is explicitly `false`: a digest checks payload
  integrity only and never proves writer identity, authorization, or truth.
- `resumeChiefOfStaffSession` reconstructs state after cold restart from a
  serialized handoff and fresh authoritative observations, enforcing numeric
  repository authorization, trusted writer provenance, monotonic `minSequence`
  and `minGeneration` fences (`STALE_HANDOFF_GENERATION`), digest verification
  (`HANDOFF_INTEGRITY_MISMATCH`), freshness (`Math.min(maxAgeMs, handoff.maxAgeMs)`),
  non-authoritative hint isolation, and structured `ownerDecisionRequests` on
  failure.

### 3. Hosted persistence owner-gate preflight (`evaluateChiefOfStaffHostedPersistenceGate`)

`evaluateChiefOfStaffHostedPersistenceGate` validates caller-supplied, bounded
read-only evidence for the prerequisites of one
`synthetic-two-run-reconstruction-recovery` proof. It binds the repository numeric ID and name,
trusted default-branch ref and exact head, fresh control-plane observation,
work-queue object/ref/ruleset identity, bounded retention, least-privilege
broker identity and capabilities, GitHub-hosted execution, broker readiness
without enabling persistence, visible stop and rollback controls, exact-scope
independent human owner approval, and included-only `$0` capacity for both
distinct runs. The work-queue ref must be distinct from the default branch.

The control-plane and owner approval each carry `writerId`, `writerRef` and
`writerCapabilities`. A configured writer must identify the exact
`refs/heads/work-queue` ref and have precisely `read` and `write-non-force`;
the approval must match the same identity, ref and capabilities (ordering does
not matter). The owner approval also carries `requester` and
`authorizedApprovers` (which may instead be supplied at the top level); the
approver must be an authorized, non-bot human distinct from the requester.
Null writer fields and an empty capability list are valid only for an
unconfigured writer; an unapproved decision can have null identities and an
empty approver list, but cannot satisfy the gate.

Supply `queueState` at the top level (or, exclusively, in `controlPlane`) as
`{evidenceSource: "github-work-queue-state", repositoryId, repository, ref,
refOid, observedAtMs, state}`. It must bind to the same repository, ref and
OID as the control plane and carry a fresh observation. `state` is the complete
persisted queue record: `schemaVersion`, `protocol` (`v3` or `v4`),
`sequence`, `nextGeneration`, `entries` (up to 250), `recoveryReceipts`
(up to 250), and optional `archivedTerminal` (up to 2000). An absent ref
requires `refOid: null`, empty collections, `sequence: 0`, and
`nextGeneration: 1` (or explicit `state: null` for absence); a present ref
requires its non-null OID and a complete state. Entries use the
existing work-queue CAS contract: malformed, duplicate, cross-repository,
future-dated, leased/active, expired-unrecovered, and terminal entries fail
closed; a `requeued` record must have an expiry no later than the snapshot and
attempts below its maximum. Recovery receipts and archived work IDs must stay
in the same repository; generation fences must be valid. Matching recovery
receipts must agree with the entry status and clamp expiry to their reclaim
time. Generation identities are unique across work, and retry attempts above
one require complete distinct prior-run history. Queue sequence must cover all
validated claims and non-leased transitions; receipt-free entries require
separate transitions. Same-time consecutive recovery receipts are ambiguous,
not proof of one batched update; without explicit transition evidence they
return `HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED`. Claim-time expiry fencing
is separately supported when the claimant and receipt evidence are verifiable.
Historical
claim generations remain evidence across recovery and retry, but cannot share
a batch later than their own recovery; receipt-free retries can retain an
unoccupied prior claim generation across other work, including in a full
receipt window, and validated external predecessor jumps retain their fencing
provenance; ordinary predecessor claims can only share adjacent generations.
A full receipt window with an older non-cancelled entry missing its recovery
receipt returns `HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED`; adjacency at
the retention boundary does not prove a shared update. Missing receipts
otherwise cannot establish batching. This blocker cannot be cleared by
`renewalEvidence` alone; it requires a separately reviewed producer/evaluator
transition contract.
Persisted retry predecessors must be nonterminal and expired at the retry;
their generations cannot belong to other work, and retained requeued retry
ceilings cannot increase. A predecessor must agree with the latest retained
same-work recovery, including its attempt and expiry. Terminal archived work
also blocks entry. The snapshot is
caller-supplied read-only metadata, not an independent GitHub attestation.
When sequence includes generation-preserving renewals, supply optional
`renewalEvidence` on `queueState` (or exclusively on `state`): each record
contains `workId`, `generation`, `sequence` and `renewedAtMs`. It must bind to
the retained claim, use unique sequence values, and precede any matching
recovery. Observable expiry extensions remain evidence for one renewal when
explicit transition records are absent.
The budget must provide valid numeric limits and a fresh observation; two
sequential runs require funding for both, but only one available execution slot.

The output reports every current owner action in one deterministic receipt. It
never turns a satisfied gate into live authorization: `accepted` remains
`false`, `liveActivation` remains `false`, and
`hostedPersistenceVerified` remains `false`. A `ready: true` result means only
that supplied preflight metadata is internally complete; it does not perform or
independently attest the two-run proof. The default command emits the full
JSON result, including `ownerDecisionRequests`; `--receipt` emits only a
sanitized telemetry summary (stage, outcome and reason), not that action list.
Run the bounded JSON-evidence check with:

```sh
FACTORY_INPUT_JSON='<sanitized metadata-only evidence JSON>' \
  node tools/engineering-factory/run.mjs --verify-hosted-persistence --receipt
```

For complete supported snapshots, pipe the same JSON through the bounded stdin
path instead of an environment variable (Linux can reject large environment
entries before Node starts):

```sh
cat '<sanitized metadata-only evidence JSON file>' | \
  node tools/engineering-factory/run.mjs --verify-hosted-persistence --input-stdin --receipt
```

The command performs no network or GitHub mutation. It reports missing ref
provisioning, protection, retention, writer, broker readiness, stop/rollback,
owner-scope approval, supported-host verification, and included-capacity
evidence as explicit `ownerDecisionRequests`. `--receipt` emits a sanitized
local `evaluate` receipt (not acceptance) unless the command runs from a
verified GitHub-hosted runner. The CLI evaluates freshness using its own
validated clock, not the input's `nowMs`, so replayed evidence cannot become
fresh by advancing that payload field.
The hosted-persistence CLI accepts up to `4,194,304` UTF-8 bytes for complete
supported snapshots; the hosted resume and recovery commands share that bound.
Other commands retain their `262,144`-byte bound.
The `persistEnabled` flag is informational only: `false` is valid for the
preflight, and a separate owner authorization remains necessary for activation.

### 4. GitHub-hosted replay evidence (`verifyChiefOfStaffHostedResumeEvidence`)

Verifies a caller-supplied, post-execution evidence chain for two distinct fresh
GitHub-hosted runs. The first run must commit a handoff to a protected
repository ref with verified non-force CAS, and the second must fetch that exact
object before reconstructing from fresh observations. The validator binds numeric
repository identity, repository name, direct-child GitHub workflow path
(`.github/workflows/<name>.yml` or `.yaml`), head, run IDs and attempts, trusted
actor type, ruleset identity, retention, least-privilege claim, non-null pre/post
source/ref object IDs, record timing, handoff creation within the write run and
no later than the commit's second-resolution timestamp, handoff digest, monotonic
fences, and the resulting
`resumeChiefOfStaffSession` decision.

Accepted evidence returns `HOSTED_RESUME_EVIDENCE_VALID` and
`hostedResumeEvidenceValidated: true`, but deliberately leaves
`hostedPersistenceVerified: false` and
`independentGitHubAttestationRequired: true`. The pure evaluator cannot inspect
GitHub itself or authenticate caller-supplied metadata; its local acceptance is
never independent proof that a hosted execution occurred. It rejects reused runs,
nested workflow paths, stale records, moved heads, cross-repository or conflicting
refs, null or unchanged CAS object IDs, unprotected or non-CAS stores, handoffs
created outside the write run or after the commit's recorded second, untrusted
writer bindings, and any recorded dispatch, merge, credential, telemetry-export,
or nonzero-paid outcome.

Run the pure verifier against captured sanitized JSON without network access:

```sh
node tools/engineering-factory/run.mjs --verify-hosted-resume --input-stdin --receipt
```

The CLI binds the caller's repository and default-branch ref before invoking
the evaluator, rejects cross-repository nested run/store/record metadata, and
uses its validated clock instead of a supplied `nowMs`. The default raw output
includes `ownerDecisionRequests`; `--receipt` emits only a sanitized `evaluate`
receipt. A locally valid replay reports `eligible` without proving acceptance
of live persistence. Both hosted proof commands preserve audit classifications
for inherited denials: stale handoffs or observations report `STALE`, while
integrity mismatches and untrusted writers or hint authority report `SECURITY`.

### 5. Synthetic stop/recovery receipt (`createChiefOfStaffRecoveryReceipt`)

Composes the hosted replay verifier (which in turn invokes
`resumeChiefOfStaffSession`) with two exact, synthetic run records. The receipt
requires a distinct write-run stop and fresh resume-run restart, matching work
and idempotency keys, distinct workers, a single fenced generation advance, a
fresh resumed lease, and non-force CAS on both records. The handoff commit and
its precise creation time must fall within the stopped worker's ownership
interval, from lease acquisition through its stop transition. The second-only
commit timestamp may equal the start of the acquisition second, but the precise
handoff creation time and stop cutoffs remain exact. Stop and restart
transitions may fall within GitHub's recorded completion second, while explicit
restart-boundary and `nowMs` cutoffs still reject transitions that cross into a
later run or the future. It rejects malformed or cross-repository records,
reused run identities or attempts, duplicate workers, idempotency conflicts,
active or stale leases, invalid stop/restart ordering, and force or non-CAS
claims. It also inherits all hosted ref-object provenance, OID, freshness,
repository checks, and matching-repository `ownerDecisionRequests` from
`verifyChiefOfStaffHostedResumeEvidence`, including on receipt-specific
failures.

`accepted` and `hostedPersistenceVerified` remain `false` even for a valid
synthetic receipt. `syntheticReceiptValidated: true` means only that the supplied
metadata is internally consistent; independent GitHub attestation and the
separate owner activation gate are still required.

```sh
node tools/engineering-factory/run.mjs --verify-hosted-recovery --input-stdin --receipt
```

This CLI command validates the same captured replay plus two synthetic
stop/restart records, binds both records to the same repository and runs, and
uses the validated clock for the nested proof. A valid synthetic receipt emits
an `eligible` sanitized evaluation; it never authorizes or performs recovery,
activation, dispatch, or merge.

### 6. Bounded multi-item coordination (`coordinateChiefOfStaff`)

Evaluates bounded shadow work selection for one authorized repository while
enforcing:

- **Policy and `$0` overage hard-stops:** Respects `policy.enabled`/`policy.stop`
  and requires fresh, verified included-only `$0` hard-stop budget evidence
  (`includedOnly: true`, `overageDisabled: true`, `authorityVerified: true`,
  `hardStopEnforced: true`, `paidUsageMicros: 0`). Unknown, stale, or nonzero
  paid budget fails closed with an owner decision request.
- **Duplicate and conflicting deliveries:** Deduplicates identical
  `(repositoryId, deliveryId)` deliveries in `deduplicatedDeliveryIds` and
  fails closed (`DELIVERY_CONFLICT`) when a duplicate ID has a conflicting
  kind, subject, or head.
- **Non-overlapping ownership and durable claim fencing:** Tracks unexpired
  durable leases, GitHub-native universal claim signals (`githubAssigned`,
  `hasClaimLabel`, `activeLinkedPr` per `#194`), terminal claim receipts
  (`WORK_TERMINAL`), expired lease generation advancement (`expiredClaims` with
  `nextGeneration = expiredGeneration + 1`), stale worker fencing
  (`STALE_GENERATION_FENCE`), and disjoint lanes and normalized path prefixes
  (`LANE_OCCUPIED`, `OWNERSHIP_OVERLAP`, `ACTIVE_OWNERSHIP_OVERLAP`).
- **Approval and independent review boundaries:** Rejects non-human approvals
  (`NON_HUMAN_APPROVAL_FORBIDDEN`), unauthorized approvers
  (`UNAUTHORIZED_APPROVER`), self-approvals (`SELF_APPROVAL_FORBIDDEN`),
  conflicting approval records (`CONFLICTING_APPROVAL`, order-independent),
  stale-head approvals (`STALE_APPROVAL_HEAD`), missing exact-head evidence on
  accepted items (`MISSING_ACCEPTED_HEAD`), and self-reviewed or bypassed
  reviews (`REVIEW_BYPASS_FORBIDDEN`). Protected control-plane paths (including
  `.github/workflows`, `.github/softwarefactory-policy.json`, owned directories
  containing protected files, and optional repository-specific
  `policy.protectedPaths`) and items with `requiresOwnerApproval: true` require
  an unrevoked exact-head human approval (`APPROVAL_REQUIRED` /
  `APPROVAL_REVOKED`). Closed issues without verified acceptance
  (`closed-unverified`) never satisfy dependencies and emit
  `CLOSED_NOT_VERIFIED_ACCEPTED` decision requests.

### 7. Value milestones, `#211` forecast handoff, and `#205` consent (`evaluateChiefOfStaffMilestones`)

- Validates acyclic, cohesive value milestones without mutating repository
  milestones (`mutatesMilestones: false`).
- Separates `ownerTargetMs`, immutable `originalForecastMs`,
  `revisedForecastMs` (rejected without `originalForecastMs`), and
  `verifiedAcceptedMs` (rejected unless every milestone issue is verified
  accepted). Enforces the `EXPLORATORY_FORECAST_MIN_SAMPLES = 5` floor
  (`UNGROUNDED_FORECAST`), distinguishes `closed-pending-verification` from
  `verified-accepted`, computes signed forecast drift separately from target
  variance, and reports `forecastLedgerAuthority: "issue-211-open"` and
  `calibrationStatus: "uncalibrated-pending-211"`.
- Enforces the `#205` default-off, revocable, separate-from-delivery-go,
  sanitized metadata-only cross-repository learning boundary
  (`PRIVATE_DATA_EXPORT_FORBIDDEN`, `LEARNING_CONSENT_REQUIRED`,
  `CROSS_REPO_LEARNING_PENDING_205`, `crossRepoExportEnabled: false`).

## Remaining blockers awaiting supported hosting and owner approval

The offline contract and synthetic verification tests do **not** establish live
hosted persistence or complete `#214` end-to-end. Every runtime output lists
`CHIEF_OF_STAFF_HOSTED_BLOCKERS`:

1. `SUPPORTED_HOSTED_EXECUTION_UNVERIFIED`: No live fresh GitHub-hosted
   execution has yet been verified end-to-end without personal infrastructure.
2. `DURABLE_CAS_WRITER_UNVERIFIED`: [#393](https://github.com/Jamula/SoftwareFactory/issues/393)
   now has a SoftwareFactory-only writer App and active exact-ref rulesets.
   The [operator checkpoint](operations.md#m01-rollout-checkpoint-2026-12-22-utc)
   records what was installed and verified. A hosted credential, committed
   ref, CAS-only behavior, retention and stop/rollback evidence are still
   missing; installation and protection do not satisfy this blocker.
   Historically, read-only ref lookups on 2026-12-15 and 2026-12-19 returned
   HTTP 404. Hosted runs `50419511564` and `50450267200` completed from
   `66d9fe4a7968254e2aaff24dc0077ea9a4bf570d`, but both emitted only one-day
   handoff/CAS-staging artifacts with `expectedWorkQueueOid` and `expectedOid`
   set to the all-zero OID and `staged: true`. They therefore demonstrate
   hosted execution and deterministic staging, not durable CAS persistence or
   a two-run read-after-write resume.
3. `OWNER_LIVE_ACTIVATION_REQUIRED`: Separate explicit owner approval is
   required before enabling live workflows, credentials, permissions, dispatch,
   or merge operations.
4. `FORECAST_HISTORY_PENDING_211`: Durable cross-run milestone forecast history
   and calibrated forward estimation remain owned by open `#211`.
5. `CROSS_REPO_LEARNING_PENDING_205`: Consented, sanitized cross-repository
   telemetry transport and aggregation remain owned by open `#205` (local
   telemetry remains loopback-only).

### Reproducible hosted-persistence proof

**Proof boundary for #214.** The current goal is one narrowly scoped
two-run proof, not a new persistent service or a delivery cohort. Prepare and
review the evidence requirements offline first. A separate owner decision
must identify the repository, exact ref and least-privilege writer, retention,
supported GitHub-hosted entry point, rollback/stop procedure and verified
included capacity for both runs. The proof must not dispatch a coding task,
merge a PR, or enable remote telemetry, forecasting or cross-repository learning.

The manual [proof evidence workflow](../.github/workflows/chief-of-staff-proof-evidence.yml)
is disabled unless `FACTORY_HOSTED_PROOF_CHECK_HEAD` equals the exact current
protected `main` SHA. It runs the existing `preflight` or `recovery` evidence
check against compact, sanitized metadata JSON; use the local bounded stdin
commands above for larger evidence. This workflow only validates captured
inputs. It does not produce the handoff, perform a ref transition, independently
attest GitHub evidence, or count as either of the two proof runs. Its opt-in
is not owner authorization to activate the writer or spend capacity.

The authenticated ref lookup on 2026-12-22 UTC still returned HTTP 404
after the exact-ref rulesets became active. Treat it as absent for backlog
occupancy, not as evidence of a usable store or writer. A candidate hosted
path is GitHub App workload federation for a dedicated protected workflow;
no policy or private key was configured. Keep the existing proof validator
read-only and keep #214 and cohort admission blocked until the writer/ref
boundary is verified. A write with an uncertain result requires authoritative
readback, not replay. A stopped or fenced worker must remain unable to settle
work after a fresh hosted run resumes it.

A synthetic serialized handoff or a restart from a local SQLite database is not
hosted-persistence evidence. A future owner-approved verification must prove two
distinct fresh GitHub-hosted executions from verified trusted default-branch
code. `verifyChiefOfStaffHostedResumeEvidence` can deterministically validate the
resulting metadata before independent GitHub attestation, but cannot supply that
attestation or remove the owner/hosting gates:

1. The first run writes only a sanitized repository-scoped handoff to an
   approved protected ref with non-force compare-and-swap. The proof retains
   the verified numeric repository identity, repository name, workflow source
   head, distinct run ID/attempt, authorized actor, ref/ruleset identity,
   pre-write and post-write object IDs, `sequence`, `generation`,
   `handoffDigest`, creation time, retention policy, and least-privilege writer
   boundary.
2. The second fresh run fetches that exact committed record without depending on
   a laptop, open chat, runner-local file, workflow artifact, cache, or optional
   Copilot Memory. It verifies writer/source allowlisting, repository identity,
   digest, exact source head, freshness, monotonic fences, and fresh
   authoritative GitHub observations before calling
   `resumeChiefOfStaffSession`.
3. The evidence demonstrates deterministic rejection and owner-visible
   decisions for missing, malformed, stale, conflicting, duplicate, revoked,
   cross-repository, superseded, or inaccessible records. It also records the
   no-dispatch/no-merge/no-credential/no-telemetry outcomes.

An unkeyed handoff digest checks payload integrity; it does not authenticate the
writer or prove the record true. Local SQLite, runner temporary storage,
one-day artifacts, caches, chat summaries, and session checkpoints remain
non-authoritative restart aids.

**OWNER ACTION REQUIRED — BLOCKED:** The owner must separately approve the
bounded hosted verification and its least-privilege access. Until protected-ref
availability, a supported fresh-run host, non-force CAS writer, ruleset,
retention, actor provenance, and permissions are independently verified,
hosted persistence remains unproven and
`SUPPORTED_HOSTED_EXECUTION_UNVERIFIED` and
`DURABLE_CAS_WRITER_UNVERIFIED` remain exact blockers. Do not enable workflows,
grant credentials, dispatch agents, merge, export telemetry, deploy, or incur
paid usage to make this proof pass.

Historical read-only repository observation on 2026-12-19 at `main`
`41b62acdeb51e9ba7ab7e477b98ec4b3486d9f67` still returns HTTP 404 for
`refs/heads/work-queue`; active ruleset `28054442` includes only
`~DEFAULT_BRANCH`; and Actions variables include
`FACTORY_AUTOMODE_ENABLED=true` and `FACTORY_GHAW_ENABLED=true`, but do not
include `FACTORY_GHAW_PERSIST_ENABLED` or a broker configuration. The existing
policy still records an unverified isolated billed account, per-repository
quota, and `$0` hard-stop. Those observations are evidence for the blocked
state, not authority to create, protect, enable, provision, or fund anything.

## Historical readiness inventory

The readiness audit identifies commit
`ec438f54088f30856c2df6ff626e894dde2a0100`. Its Git tree independently
enumerates 70 top-level `.mjs` files in `tools/engineering-coordinator` and
`tools/engineering-factory`. For the offline historical test, map each path
`tools/<package>/<stem>.mjs` to `<package>.<stem>`, sort using JavaScript's
default string ordering, serialize the resulting array using `JSON.stringify`,
encode as UTF-8 and calculate SHA-256:
`0774df4bd36a7a86de900ec11f7931233804792024ea3fe6c1529c9e9a006bcd`.
The recorded receipt instead contains 71 entries, including
`engineering-factory.automode-enqueuer`, which was **not present** in that
commit's tree. The test explicitly checks this discrepancy without modifying
the historical receipt or requiring Git history or network access.

This historical check is not current-head coverage evidence. The existing
coverage reporter independently inventories Git-tracked current source files,
binds its report to the candidate head and enforces existing per-component
coverage thresholds; a new module must be tracked and covered in the candidate.
