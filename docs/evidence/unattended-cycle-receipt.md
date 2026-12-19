# Unattended-cycle receipt contract

`m01-19-cycle-receipts.json` is an additive, documentation-only evidence log for #259. The schema authorizes no dispatch, workflow, policy, evaluator, activation, merge, production deployment, credential, or repository mutation.

The initial manifest remains `BLOCKED`, unaccepted, and empty (`cycles: []`). It is valid without an admission attestation because no cohort has been admitted. Do not infer authorization from a closed or successful prerequisite: every live transition requires the immutable evidence below.

PR #309 (head `990751fdc84136dac1a99d64308a51e5e8126286`, merge commit `4f37273e7bfb06f724cc292235c51fddcffd2019`) is retained as an incident provenance record: its queue was entered before the exact-head Copilot `COMMENTED` review identified these contract gaps. The merged PR and its review are neither a cycle receipt nor acceptance evidence; this repair preserves `accepted: false` and `cycles: []`.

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
- an `APPROVED` review state, or a supported `COMMENTED` state from `copilot-pull-request-reviewer` or `copilot-pull-request-reviewer[bot]`, plus a verified `clear` summary disposition, zero unresolved summary findings, and zero blocking reviews;
- `laptopOfflineVerified: true` bound to an immutable `laptopOfflineReceiptId` proving the complete cycle was executed without an operational dependency on a personal laptop, open chat, or always-on local process;
- successful checks, security review, resolved threads, changed-file evidence, coverage, Squash Merge Queue, verified main, claim, recovery, owner, capacity, billing, and zero-overage evidence;
- `productionDeploys: 0` and zero interventions, billed spend, unauthorized writes, duplicate dispatches, and gate bypasses;
- explicit restart-or-stop evidence; a cycle that did not exercise the operation uses `NOT_EXERCISED` and null operation/receipt IDs, while an exercised cycle uses a real operation type, terminal outcome, immutable operation and receipt IDs, and `duplicateWorkerCount: 0`;
- at least one `exercised: true` restart-or-stop operation for a `COMPLETE` cohort; an exercised restart ends `RESUMED`, while an exercised stop ends `STOPPED` or `DETERMINISTIC_HALT`;
- at least two parallel candidates, one review-repair cycle, and no overlapping changed files between concurrent candidates.

The Merge Queue entry ID is an opaque bounded string copied exactly from the provider response. It is not a queue position or another integer identifier.

Each coverage report must identify its exact component and head and carry covered/total line and branch counts, percent values, and thresholds. The schema rejects line coverage below 98% and branch coverage below 95%. Its covered totals and percentages must agree arithmetically: `lines / lineTotal * 100` and `branches / branchTotal * 100`, using the source's stated precision. A coverage set is incomplete unless sorted `coverageReports[].component` exactly equals sorted `expectedComponents`, with no missing or duplicate component. `expectedComponentsReceiptId` must identify the immutable inventory used at that head; aggregate or subset reports do not substitute for it.

## Provenance and append audit

Each cycle requires at least eight source references. Together they must cover the issue, PR, run/job, review, required checks, changed files, coverage, queue/merge/main evidence, and restart/recovery or hard-stop evidence. A source reference contains:

- an immutable GitHub or GitHub API URL scoped to this repository;
- the immutable GitHub object/receipt ID named by that URL;
- the lowercase SHA-256 digest of the exact externally retrieved bytes used to build the receipt.

`receiptSha256` is computed over the cycle's parsed JSON after removing only `receiptSha256`, recursively sorting object keys by Unicode code-point order, preserving array order, and serializing as UTF-8 JSON with no insignificant whitespace. `predecessorReceiptSha256` is the exact `receiptSha256` of the immediately preceding cycle. Cycle 1 uses 64 zero digits as its documented genesis value. Externally reserialize each cycle and verify every source digest, cycle digest, predecessor link, and ordinal; do not accept a digest label without recomputation.

JSON Schema 2020-12 enforces the closed shape, fixed identities, conditional admission requirement, zero-spend/deployment constants, coverage minimums, genesis predecessor, three-cycle order, scenario counts, and at least one exercised restart-or-stop operation. Portable JSON Schema cannot express cross-object equality or arithmetic.

## External validation and fail-closed rules

Before changing `BLOCKED` or appending a cycle, the reviewer must:

1. Use the pinned GitHub references and immutable IDs to fetch the exact source objects and raw bytes; reject stale, missing, private-inaccessible, edited, redirected, proxy-derived, or unverifiable evidence.
2. Verify repository and installation identity, payer identity, exact capacity, owner `GO`, #204/#214/#279/#295 admission, ruleset/main health, kill switch, rollback, and $0 controls from independently retrieved receipts.
3. Cross-check every duplicated issue/PR/head field, check and review head, laptop-offline result and immutable receipt, opaque Merge Queue entry ID, merge group, merge commit, and main SHA.
4. Recompute coverage arithmetic and compare the complete component set; independently recompute every source and receipt SHA-256 digest and predecessor link.
5. Verify review and receipt IDs are distinct; the summary exactly matches the immutable source; the state is `APPROVED` or an allowlisted Copilot `COMMENTED` review; and the verified summary disposition is `clear` with zero unresolved summary findings and zero blocking reviews.
6. Verify timestamps, queue completion, changed-file disjointness, no duplicate worker, and exactly three admitted candidates.
7. Verify the laptop-offline result was emitted by a supported GitHub-hosted execution, is bound to the cycle's immutable receipt, and has no personal-laptop or open-chat operational dependency.
8. Run schema validation and `git diff --check`.

Any missing field, parse failure, schema failure, stale pin, digest mismatch, arithmetic mismatch, incomplete component set, non-disjoint candidate, unsupported or ambiguous review state, missing or unclear summary disposition, unresolved summary finding, blocking review, duplicate ID, unexpected predecessor, exercised-operation mismatch, unverified laptop-offline proof, positive cost/deployment, or unavailable external proof is a hard stop. Leave the manifest `BLOCKED` or preserve the last valid prefix; do not repair by inference, substitution, synthetic evidence, or partial acceptance.

Local manifest validation:

```powershell
$schema = Get-Content -Raw docs/evidence/unattended-cycle-receipt.schema.json
$manifest = Get-Content -Raw docs/evidence/m01-19-cycle-receipts.json
Test-Json -Json $manifest -Schema $schema
git diff --check
```
