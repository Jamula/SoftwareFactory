# Unattended-cycle receipt contract

`m01-19-cycle-receipts.json` is an additive, documentation-only evidence log for #259. The schema authorizes no dispatch, workflow, policy, evaluator, activation, merge, production deployment, credential, or repository mutation.

The initial manifest remains `BLOCKED`, unaccepted, and empty (`cycles: []`). It is valid without an admission attestation because no cohort has been admitted. Do not infer authorization from a closed or successful prerequisite: every live transition requires the immutable evidence below.

PR #309 (head `990751fdc84136dac1a99d64308a51e5e8126286`, merge commit `4f37273e7bfb06f724cc292235c51fddcffd2019`) and PR #310 (head `3a31dbf87022bcc08e8894613c5348a8b928df35`, squash merge `470f4c803a61e95fb6edb09fbb37ec835a8340d4`) are retained as queue-before-review incident provenance. PR #310 merged before its exact-head Copilot `COMMENTED` review posted at `2026-12-19T06:42:42Z` and that completed review retained five open findings. Neither merged PR, its queue entry, nor its review is a cycle receipt or acceptance evidence; this repair preserves `accepted: false` and `cycles: []`.

## State transitions

Append a real `github-hosted` receipt only at the next `cycleOrdinal`; never rewrite an earlier receipt, source object, digest, or summary. Set the cohort to `PARTIAL` with `accepted: false` when one or two complete receipts exist. Set it to `COMPLETE` with `accepted: true` only when exactly three complete receipts, all schema conditions, and all external checks below pass.

Both `PARTIAL` and `COMPLETE` require one `cohortAdmissionAttestation`. Its immutable receipt must establish:

- accepted admission evidence for #204, #214, #279, and #295;
- verified `main` and ruleset `28054442` health at the attested SHA;
- tested, available kill-switch and rollback receipts;
- exactly three named, owner-selected, mutually disjoint candidate issues and lane receipts;
- an explicit owner `GO`, not inferred approval;
- exact repository-scoped included Cloud Agent and Sandbox capacity;
- the payer account, payer identity, GitHub installation ID, and installation identity;
- enabled hard stops of zero incremental billed spend and zero overage.

The schema fixes the count at three and binds repository identity and Boolean gate outcomes. The validator must additionally prove that candidate issue numbers, names, protected-path analyses, lane boundaries, and receipt IDs are distinct and that every cycle references one of the admitted candidates.

## Per-cycle requirements

Every counted cycle must provide:

- distinct work issue, PR, head, Cloud Agent run/job, independent review, and receipt IDs;
- equal `issueNumber`/`issue`, `pullRequestNumber`/`pr`, `headSha`/`head`, and `reviewedHeadSha`/`reviewedHead`;
- the exact independent review summary as returned by its immutable source and the immutable review receipt ID;
- an `APPROVED` review state, or a supported `COMMENTED` state from `copilot-pull-request-reviewer` or `copilot-pull-request-reviewer[bot]`; a `COMMENTED` state also requires `independentReviewerIsBot: true` copied from provider-verified actor metadata, not inferred from the login spelling;
- complete pinned review and dismissal histories, with immutable receipt IDs, chronological provider event sequences, immutable review IDs, provider actor identities, heads, states, timestamps, summaries, effective summary dispositions, unresolved-finding counts, and blocking counts; timestamps must be nondecreasing in sequence order, every dismissal event must have an exact reverse mapping, and the receipt's cited review must be the effective current-head state with a `clear` summary and zero unresolved or blocking reviews;
- `laptopOfflineVerified: true`, an immutable `laptopOfflineReceiptId`, and a matching `laptop-offline-receipt` source reference emitted by a supported provider-verified GitHub-hosted producer and bound to the cycle's Cloud Agent run/job; the actual offline interval must cover dispatch through `mainHealthVerifiedAt`, not merely merge;
- successful checks, security review, resolved threads, changed-file evidence, coverage, Squash Merge Queue, verified main, claim, recovery, owner, capacity, billing, and zero-overage evidence;
- a complete queue-admission history covering the initial admission and every re-entry; each admission must pin the head, queue entry, review ID/sequence, that admission's immutable review/check receipts, and timestamps proving the review and all required checks completed before admission; clear review state must be recomputed from all earlier review history at that admission rather than reused from a later final state;
- `productionDeploys: 0` and zero interventions, billed spend, unauthorized writes, duplicate dispatches, and gate bypasses;
- explicit restart-or-stop evidence; a cycle that did not exercise the operation uses `NOT_EXERCISED` and null operation/receipt IDs, while an exercised cycle uses a real operation type, terminal outcome, immutable operation and receipt IDs, and `duplicateWorkerCount: 0`;
- at least one `exercised: true` restart-or-stop operation for a `COMPLETE` cohort; an exercised restart ends `RESUMED`, while an exercised stop ends `STOPPED` or `DETERMINISTIC_HALT`;
- at least two parallel candidates, one review-repair cycle, and no overlapping changed files between concurrent candidates.

The Merge Queue entry ID is an opaque bounded string copied exactly from the provider response. It is not a queue position or another integer identifier.

Each coverage report must identify its exact component and head and carry covered/total line and branch counts, percent values, and thresholds. The schema rejects line coverage below 98% and branch coverage below 95%. Its covered totals and percentages must agree arithmetically: `lines / lineTotal * 100` and `branches / branchTotal * 100`, using the source's stated precision. A coverage set is incomplete unless sorted `coverageReports[].component` exactly equals sorted `expectedComponents`, with no missing or duplicate component. `expectedComponentsReceiptId` must identify the immutable inventory used at that head; aggregate or subset reports do not substitute for it.

## Provenance and append audit

Each cycle requires at least eight source references. Together they must cover the issue, PR, run/job, cited review, complete review history, complete dismissal history, required checks, laptop-offline proof, every queue admission, changed files, coverage, queue/merge/main evidence, and restart/recovery or hard-stop evidence. Dedicated `laptop-offline-receipt`, `review-history`, `review-dismissal-history`, and `queue-admission` source-reference kinds are mandatory. A source reference contains:

- an immutable GitHub or GitHub API URL scoped to this repository;
- the immutable GitHub object/receipt ID named by that URL;
- the lowercase SHA-256 digest of the exact externally retrieved bytes used to build the receipt.

`receiptSha256` is computed over the cycle's parsed JSON after removing only `receiptSha256`, recursively sorting object keys by Unicode code-point order, preserving array order, and serializing as UTF-8 JSON with no insignificant whitespace. `predecessorReceiptSha256` is the exact `receiptSha256` of the immediately preceding cycle. Cycle 1 uses 64 zero digits as its documented genesis value. Externally reserialize each cycle and verify every source digest, cycle digest, predecessor link, and ordinal; do not accept a digest label without recomputation.

JSON Schema 2020-12 enforces the closed shape, fixed identities, conditional admission requirement, provider-verified `COMMENTED` bot flag, mandatory source-reference kinds, complete-history attestation fields, provider-verified hosted offline producer fields, actual-offline interval flag, main-health timestamp, per-admission review ID/sequence, pre-admission attestation flags, zero-spend/deployment constants, coverage minimums, genesis predecessor, three-cycle order, scenario counts, and at least one exercised restart-or-stop operation. Portable JSON Schema cannot express cross-object equality, receipt-ID resolution, effective history state, interval containment, timestamp ordering, or arithmetic.

## External validation and fail-closed rules

Before changing `BLOCKED` or appending a cycle, the reviewer must:

1. Use the pinned GitHub references and immutable IDs to fetch the exact source objects and raw bytes; reject stale, missing, private-inaccessible, edited, redirected, proxy-derived, or unverifiable evidence.
2. Verify repository and installation identity, payer identity, exact capacity, owner `GO`, #204/#214/#279/#295 admission, ruleset/main health, kill switch, rollback, and $0 controls from independently retrieved receipts.
3. Cross-check every duplicated issue/PR/head field, check and review head, laptop-offline result and immutable receipt, opaque Merge Queue entry ID, merge group, merge commit, and main SHA. Require the offline receipt and producer metadata to be provider-verified, bound to the cycle run/job, and resolve to the matching immutable GitHub source; prove that the actual interval starts no later than `startedAt` and ends no earlier than `mainHealthVerifiedAt`, and require main-health verification after merge.
4. Recompute coverage arithmetic and compare the complete component set; independently recompute every source and receipt SHA-256 digest and predecessor link.
5. Verify the complete, pinned review and dismissal histories and recompute their effective per-reviewer and overall state. Enforce strictly ordered sequences, nondecreasing event timestamps, exact bidirectional review-dismissal mappings, and a clear timestamp no earlier than the cited review event. Track decision state separately from comments and summary recency: a `CHANGES_REQUESTED` event remains outstanding through later comments and head changes until a later decision clears it, including when that request targets an older head. The cited ID, exact head, provider identity, bot flag, summary, disposition, unresolved count, and blocking count must equal the effective source state. `APPROVED` is accepted, while `COMMENTED` is accepted only for the allowlisted provider-verified Copilot bot.
6. Verify `queueAdmissions` is complete and recompute the effective review state at every `INITIAL` or `REENTRY` admission using only history events no later than that admission. Resolve each admission's own review and required-check receipt IDs to matching immutable source references, require its cited review event to precede `reviewClearAt`, and require both clear review and all successful checks strictly before admission. Match each queue entry and source reference and ensure the final `mergeQueueEntryId` and final cycle review/check receipts match the last admission; a later review, dismissal, repair, or rerun cannot cure queue-before-review.
7. Verify timestamps, queue completion, changed-file disjointness, no duplicate worker, and exactly three admitted candidates.
8. Run schema validation and `git diff --check`.

Any missing field, parse failure, schema failure, stale pin, digest mismatch, source-reference mismatch, arithmetic mismatch, incomplete component set, non-disjoint candidate, unverified bot identity, incomplete or temporally inconsistent review/dismissal history, ineffective or ambiguous review state, outstanding change request, cited-clear timestamp before its event, missing or unclear effective summary disposition, unresolved summary finding, blocking review, queue admission without per-admission clear review and successfully resolved checks, duplicate ID, unexpected predecessor, exercised-operation mismatch, unverified hosted offline producer, incomplete actual-offline interval, positive cost/deployment, or unavailable external proof is a hard stop. Leave the manifest `BLOCKED` or preserve the last valid prefix; do not repair by inference, substitution, synthetic evidence, or partial acceptance.

Local manifest validation:

```powershell
$schema = Get-Content -Raw docs/evidence/unattended-cycle-receipt.schema.json
$manifest = Get-Content -Raw docs/evidence/m01-19-cycle-receipts.json
Test-Json -Json $manifest -Schema $schema
git diff --check
```
