# 60-day Copilot session retrospective: close the issue loop

**Window:** 2026-10-22 06:27:57 UTC through 2026-12-21 06:27:57 UTC (60 days ending at the request time); the current audit session was excluded. This is a history review, not a claim that any issue was closed or that all work was accepted. The portable outcome is the [Copilot delivery protocol](copilot-delivery-instructions.md).

## Scope and method

The available cloud and local session stores were inventoried independently and their session IDs deduplicated. The cloud store was searched across all available records, including unscoped automated sessions; local history supplied newer and otherwise missing records. Cloud and local overlap; the following counts must not be added together.

| Inventory | Sessions |
| --- | ---: |
| Cloud: named `Jamula/*` repositories | 857 |
| Cloud: named `cyrusjamula/dotfiles` (outside the organization) | 4 |
| Cloud: repository not recorded | 3,131 |
| Cloud: total | 3,992 |
| Local: total | 561 |
| Exact ID overlap between the two stores | 495 |
| Distinct IDs in the union | 4,058 |

Of the cloud sessions without a repository, 3,077 had turns and 2,784 contained PR-metadata prompts; 54 had no turns in the available store. The PR-metadata prompts are not 2,784 distinct implementations or proof of organization ownership. The 857 named organization sessions are broken out below; local-only records for the organization profile, Games-STO and Travel were also inspected. The cloud repository field is not a complete organization-wide index, and no API was available here to enumerate all GitHub-hosted Copilot sessions. The review therefore covers every available local/cloud record in the window, but not unseen or inaccessible sessions, private history outside these stores, or the full content of every automated turn. Summary, keyword and checkpoint signals were used to select and inspect representative transcripts; this is not a claim that every turn was manually read.

| Named repository | Cloud sessions | Local sessions |
| --- | ---: | ---: |
| `Jamula/stfc` | 276 | 125 |
| `Jamula/Jamula-www-Website` | 208 | 159 |
| `Jamula/SoftwareFactory` | 164 | 96 |
| `Jamula/Andreja` | 82 | 54 |
| `Jamula/Spellbook` | 51 | 47 |
| `Jamula/FamilyHub` | 48 | 35 |
| `Jamula/FamilyTree` | 28 | 36 |
| `Jamula/.github` | 0 | 1 |
| `Jamula/Games-STO` | 0 | 1 |
| `Jamula/Travel` | 0 | 1 |

Cloud and local rows overlap; `Jamula/FamilyTree` has additional local history not present in the cloud inventory. The cloud named repository rows total 857. The local total also includes unscoped and personal-repository records. Session summaries were not treated as evidence of completion: named sessions with turns were checked for patterns including `blocked`, `stale`, `re-review`, `acceptance criteria`, `close the loop`, `not complete`, `give up`, and `keep working`. These are search signals, not causal rates; text can mention a blocker without being blocked, and there is no reliable session-level denominator for actual abandonment.

## Recurring learnings

| Finding | Observed evidence | Required change |
| --- | --- | --- |
| **A PR is a checkpoint, not the outcome.** Sessions repeatedly described an implementation, green local tests, or even a merged PR as progress without establishing acceptance. | In SoftwareFactory, the #214 recovery lane explicitly retained open parent acceptance even while preparing a PR; #259 still asks for exactly three accepted unattended cycles. Both [#214](https://github.com/Jamula/SoftwareFactory/issues/214) and [#259](https://github.com/Jamula/SoftwareFactory/issues/259) were open at verification. The STFC #112 session reported a merged contract PR and a closed dependency, but 59 available deployment runs had skipped the deploy job; [#112](https://github.com/Jamula/stfc/issues/112) was still open. | Keep a criterion-level issue checklist; use non-closing PR linkage for partial work; separately verify merge, default branch, and actual acceptance. |
| **A locally fixed rebase is not a published, reviewed revision.** Work stalled between conflict resolution, permission to publish, eligible authorship, fresh checks and approval. | The existing website retrospective (session `a68e41f3-6ff1-46f7-bea4-435603a0aa53`) reported 35 merged PRs, a one-hour median and six over a day; it traced [website PR #124](https://github.com/Jamula/Jamula-www-Website/pull/124) at 8.7 days and [#149](https://github.com/Jamula/Jamula-www-Website/pull/149) at 7.2 days. It also recorded a child merge in 70 seconds for [#155](https://github.com/Jamula/Jamula-www-Website/pull/155) that did not prove its parent revision was eligible. These are the prior report's figures, not a new timing calculation. | Keep one accountable delivery owner through publication, independent review and integration; prevent duplicate rebase workers; ask for permission only when authority is actually missing. |
| **Early stopping was observable, but not reliably quantifiable.** Several follow-ups explicitly told agents not to stop at a commit, push, PR, local pass or a single failed attempt. Other sessions paused after a dependency or a transient local setup error. | SoftwareFactory sessions `8cf7d190-3d8c-41e0-9dc6-21703ebb783d` and `8f96874d-c0aa-4b4a-8494-a8a5c75c3530` explicitly supplied a merge-to-completion protocol. A STFC session (`151848d1-66ee-425c-90a0-9cec522df880`) stopped after the commit hook could not resolve `@azure/functions`; another (`241a8497-c8f1-4fd0-a736-61c805711181`) restored dependencies after a missing-tool failure and reran focused checks. | Re-read exact state after failure; try one bounded, safe alternative (restore pinned dependencies, repair attributable failures, refresh base, request exact-head review); then continue independent lanes or escalate the specific blocker. Do not call a retry a completion. |
| **Review state is exact-head, not historical.** Review and repair repeatedly happened after head changes; a clear review for an earlier commit or one arriving after merge is not proof of pre-merge review. | SoftwareFactory session `01081cfb-0d15-416d-8c06-3a3f3ddfd6a2` explicitly reported that PR #301's native review arrived after merge and exposed a compatibility finding. The #204 follow-up in session `940e1459-abd8-41c4-88e2-b093deb5d594` distinguished a merged implementation from remaining ruleset/Automode acceptance evidence. | Track exact head/base, all unresolved inline and summary findings, and a fresh independent review after material edits. Keep post-merge findings as real follow-up work. |
| **Unproven external gates must stay distinct from engineering work.** Owner authorization, billing, permissions, platform capability and live end-to-end verification were repeatedly conflated with a PR's readiness. | Spellbook session `7299d0bc-6c40-40a1-a05f-01c0139279d1` recorded shadow readiness but missing billing/review/pilot evidence; [SoftwareFactory #11](https://github.com/Jamula/SoftwareFactory/issues/11) was open at verification. FamilyHub checkpoint `48dbe184-cdd2-4c01-b1d0-fe4ef70ec474` kept platform limitations and later base conflicts separate from implemented PR work. Andreja session `9d9d8827-095b-4cc5-8f97-33215e3d91ae` explicitly instructed implementation of #311 rather than more dependency scaffolding. | Record the external prerequisite and exact decision/evidence needed; continue safe independent work. Never treat repository names, a local run, a merged dependency or an agent's claim as authorization for activation, spending or deployment. |
| **Shared learning must stay sanitized and explicit.** The cloud store includes automated PR prompts; named sessions include user and child-agent messages. These are not all interchangeable human actions or verified production events. | The cloud inventory includes 2,784 unscoped PR-metadata sessions; `session_refs` stores bare issue/PR numbers and is not sufficient alone to assign repository identity. The local history independently identified `Jamula/.github`, `Jamula/Games-STO` and `Jamula/Travel`. | Share a generic delivery rule, not raw transcripts, secrets, private data or consumer-specific policy. Preserve provenance for evidence; do not promote a pattern to automatic policy mutation or claim that all repositories inherit a file in `Jamula/.github`. |

## Adoption and measurement

1. The [portable instruction block](copilot-delivery-instructions.md#organization-wide-instructions) is published in [Jamula/.github#3](https://github.com/Jamula/.github/issues/3) for organization-wide sharing. Use it as organization settings or copy it to each repository's `.github/copilot-instructions.md`; preserve repository-specific rules. GitHub organization instructions are for supported website/Actions sessions and code review, not local clients. The organization `.github` repository is not automatic inheritance. Publication in the tracking issue does not mean the organization setting or each repository was changed.
2. For each active issue, record `implemented`, `validated`, `reviewed`, `integrated` and `accepted` separately, with exact commit/PR, covered/total counts when applicable, review disposition and remaining external criteria. Do not close a parent issue because a partial or prerequisite PR merged.
3. Pilot on comparable, explicitly selected issues across at least two organization repositories. Track issue-to-acceptance time, distinct tested heads, repeat blocker reports without new evidence, exact-head review delays, and the proportion of parent issues still open after a partial PR. Record blocked/abandoned work and external gates separately; do not equate a zero denominator with a success rate.
4. Use a matched cohort of at least five comparable outcomes before claiming improvement. Include elapsed time, failure/repair rate and cost only when measured; do not infer AI spend from interaction counts or treat `0` as a replacement for `unknown`. Retain every existing safety gate; this document does not activate live learning transport or change policy.

This audit is a sanitized retrospective, not a consumer telemetry receipt or an authorization for live dispatch, merge, approval generation, deployment or paid services. The existing [curated-lesson isolation rules](curated-lessons-memory.md) and [verified outcome reporting](verified-outcome-reporting.md) remain applicable.
