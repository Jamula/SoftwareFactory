# Checkpoint record and retrospective

Use this as the shape of the checkpoint handoff, not a second issue tracker.
Keep working notes in the session workspace. Publish only verified,
sanitized results to the appropriate existing issue or approved repository
document. Do not publish raw logs, prompts, financial account data, or private
security evidence.

## Snapshot

- Repository and numeric ID; protected `main` SHA; observed time and review
  window; previous accepted checkpoint or `unknown`.
- Instruction sources, versions, and applicability; evidence coverage
  including pagination, unavailable inputs and their effect.
- Scope and authorized mutations; unchanged protected boundaries.

## Remaining work

| Issue or milestone | Planned outcome | Verified state and evidence | Hard prerequisite or owner decision | Next owned action |
| --- | --- | --- | --- | --- |

Use source links and exact SHAs for gates. Flag discrepancies such as a late
review, red baseline, missing budget or lease proof, and a synthetic receipt
being counted as live. Show the first blocked outcome, actions that can
overlap safely, and any recommended scope/sequence change. Track matched
performance separately from correctness and do not present a conditional
schedule as a committed ETA.

## Quality and repair

| Finding fingerprint | Affected revision and gate | Tracking issue / repair PR | Current evidence | What remains blocked |
| --- | --- | --- | --- | --- |

Record dependency changes or deferrals, security dispositions by an
independent reviewer, exact-head test/check results and covered/total line and
branch counts when applicable, plus post-merge health if integrated. Mark
unreadable scans and checks as unknown. Do not elevate a local pass, flaky
rerun, closed alert, or merged PR into unsupported acceptance.

## Deep retrospective

1. **Compare plan with outcome.** Trace one verified success and one failed or
   blocked path if available through the five loops from intake to learning.
   Record handoff inputs and receipts, known times, who or what owned a
   decision, and where evidence stopped. Release/deploy can be not applicable;
   never infer one from merge.
2. **Explain causes and uncertainty.** Distinguish engineering defects,
   flaky infrastructure, queue/review delays, owner/provider gating, capacity,
   and process debt. Say which fact supports each causal claim and what would
   disprove it. Report censored work and intervention; do not equate activity
   with progress. Use at least five comparable accepted outcomes per matched
   cohort before claiming a measured improvement.
3. **Choose what changes.** Record what to keep, stop, and change. For each
   proposed change name its owner or issue, the expected observable effect,
   acceptance test, and rollback or revision trigger. Apply authorized
   process adjustments to the plan; route broader instruction changes and
   cross-repository learning through separate consent and review.
4. **Check follow-through.** Compare each prior learning action to current
   evidence and retain or revise it. Never call it effective merely because
   instructions were published or a PR merged.

## Recorded changes and handoff

List the actual docs, milestones, issue bodies/links, and repair revisions
changed, distinguishing proposed or blocked actions. Confirm the snapshot
refresh after issue events and report the first missing proof, its owner,
and what can proceed without it.
