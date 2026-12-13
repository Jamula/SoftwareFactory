---
name: softwarefactory-project-triage
description: Triage a SoftwareFactory issue into an evidence-backed, dependency-aware, milestone-ready work item.
agent: softwarefactory-project-triage
argument-hint: "[issue number or URL]"
---

Run the **SoftwareFactory Project Triage** workflow for the requested work item using `.github/skills/softwarefactory-project-triage/SKILL.md`.

1. Collect the complete repository, issue, PR, milestone, dependency, downstream, claim, owner, and active-path evidence with paginated read-only GitHub calls.
2. Normalize the ask, value outcome, why the work matters, scope, and boundaries.
3. Evaluate concrete entry criteria, exit criteria, operational success, issue-specific performance/cost expectations, and exact acceptance evidence.
4. Establish `Blocked by` and `Blocks / waiting on this` relationships, differentiating hard, soft, and owner-gated dependencies.
5. Recommend the existing milestone and P0/P1/P2/P3 priority. P0 is emergency-only.
6. Check fit with SoftwareFactory's deterministic, GitHub-native, zero-copy, fail-closed, review-gated, `$0` operating motif.
7. Detect active path/contract conflicts and any decision that requires human intervention. Never infer approval.
8. Replace only the marked `softwarefactory-triage` issue-body block, and apply exactly one of `ready-to-execute` or `needs-clarity`.
9. Report the verdict, dependency graph, downstream work, conflicts, owner decisions, GitHub mutations, and missing evidence.

Do not dispatch, close, approve, merge, deploy, activate, provision credentials, change protected policy, or incur spend during triage.
