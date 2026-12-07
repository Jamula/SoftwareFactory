# Chief-of-staff coordinator contract

The named `chief-of-staff` role (`agents/chief-of-staff.md`) and pure evaluator
module (`tools/engineering-coordinator/chief-of-staff.mjs`) define an offline,
deterministic, metadata-only, read-only, fail-closed reconstruction and
advisory coordination contract for `#214`.

No function in `tools/engineering-coordinator/chief-of-staff.mjs` reads GitHub,
writes refs, persists files, dispatches agents, merges pull requests, exports
telemetry, provisions credentials, or spends funds. All outputs are frozen
shadow structures with `shadow: true`, `liveDispatch: false`, and
`liveMerge: false`.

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

### 3. Bounded multi-item coordination (`coordinateChiefOfStaff`)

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
  issue and PR leases, GitHub-native claim signals (assignees, claim labels,
  and open linked PRs per `#194`), archived terminal issue claims
  (`WORK_TERMINAL`), stale worker fencing (`STALE_GENERATION_FENCE`), and
  disjoint lanes and normalized path prefixes (`LANE_OCCUPIED`,
  `OWNERSHIP_OVERLAP`, `ACTIVE_OWNERSHIP_OVERLAP`). The queue's
  `nextGeneration` is repository-wide. The plan reports it as
  `workQueueNextGeneration` and as the `minimumNextGeneration` for each
  scheduled item or expired claim; these are lower bounds, not allocated lease
  generations. CAS may advance the counter while fencing other expired leases.
  An item marked active requires a matching unexpired durable lease and exact
  generation (`ACTIVE_WORK_STALE_GENERATION`); a native GitHub claim alone does
  not establish that ownership.
- **Fresh claim inventories before scheduling:** Requires a complete
  `claimInventory` containing `repositoryId`, `ref`, `refOid`, `observedAtMs`,
  `complete: true`, and the full `work-queue-cas.mjs` queue `state`, including
  its entries, recovery receipts, and any `archivedTerminal` entries. The ref
  must be `refs/heads/work-queue` with a nonzero commit OID. Each
  `issueClaimObservations` entry contains `repositoryId`, `observedAtMs`,
  `complete: true`, and an `issue` with `number`, `state`, `assignees`,
  `labels`, and `openLinkedPullRequests` (`number`, `isDraft`, and optional
  `state`). Observations must be no older than the lesser of `maxAgeMs` and
  60 seconds; each issue observation must be at least as recent as the queue
  observation. Missing evidence for a candidate blocks that item. A native
  claim, or missing evidence for a queue issue or non-accepted work item,
  conservatively reserves its lane, paths, and capacity before prioritization;
  missing evidence does not prove active ownership. A missing, incomplete,
  stale, malformed, or cross-repository queue inventory fails the plan closed. A
  current issue assignment, active claim label, open linked draft or ready PR,
  or closed issue cannot be scheduled, even if the queue is empty. Duplicate
  work IDs and an exhausted queue generation fail closed. A stamped
  expired bot claim is not reclaimed by this coordinator; it remains blocked
  until the separate fenced reclamation protocol verifies the same harness.
  The resulting `workQueueRefOid` and `issueClaimObservedAtMs` identify the
  snapshots used for the shadow plan, not permission to dispatch.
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
  `CLOSED_NOT_VERIFIED_ACCEPTED` decision requests. A policy disabling
  independent review is invalid.

The inventory fields are caller assertions, not authenticated GitHub reads or
proof that the queue state matches its ref OID or that issue and work-item
inventories were complete. A future hosted adapter must independently verify
repository identity, ref provenance, trusted time, and pagination, then
re-read issue state and fence the queue ref immediately before any separately
authorized dispatch. An empty list after a failed read is never evidence of an
empty inventory.

### 4. Value milestones, `#211` forecast handoff, and `#205` consent (`evaluateChiefOfStaffMilestones`)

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
2. `DURABLE_CAS_WRITER_UNVERIFIED`: No repository-scoped protected ref writer
   (such as non-force CAS on `refs/heads/work-queue`), ruleset, retention
   policy, and least-privilege workflow token have been independently verified
   and authorized.
3. `OWNER_LIVE_ACTIVATION_REQUIRED`: Separate explicit owner approval is
   required before enabling live workflows, credentials, permissions, dispatch,
   or merge operations.
4. `FORECAST_HISTORY_PENDING_211`: Durable cross-run milestone forecast history
   and calibrated forward estimation remain owned by open `#211`.
5. `CROSS_REPO_LEARNING_PENDING_205`: Consented, sanitized cross-repository
   telemetry transport and aggregation remain owned by open `#205` (local
   telemetry remains loopback-only).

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
