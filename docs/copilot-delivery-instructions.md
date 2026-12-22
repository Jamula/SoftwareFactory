# Copilot delivery protocol: close the issue, not just the PR

This is the portable Jamula guidance for GitHub-hosted and local Copilot sessions. It is not a policy override, authorization to merge or deploy, or a requirement to activate a service. Repository-specific security, review, coverage, ownership, budget, release, and privacy gates remain in force. Keep sensitive data and raw session transcripts out of shared guidance.

## Jamula organization guidance

The [organization profile](https://github.com/Jamula/.github/blob/main/profile/README.md) puts people in control of priorities and agent actions, makes decisions traceable through issues, PRs and tests, favors user/provider choice and low costs, and keeps family data private. Do not publish personal information or credentials.

The [organization rules documentation PR](https://github.com/Jamula/.github/pull/2) was open when reviewed on 2026-12-21. It documents organization ruleset `16162572`: a default-branch PR, zero required approvals, resolved review conversations, squash-only/linear history, no force pushes or deletions, Copilot review on pushes but not drafts, and generic/provider secret-scanning gates. It distinguishes shared rules from repository-specific status checks and Merge Queue, and describes a 98% line-coverage floor with no drop where already configured. The proposal and profile are not proof of live organization Copilot custom instructions or effective repository rules; verify current settings when an operation depends on them. SoftwareFactory's stricter independent exact-head review, `98%`/`95%` coverage, native Squash Merge Queue and `$0` gates still apply. No organization-wide instruction file was found in the profile repository; the organization Copilot settings API returned `404`, so live settings remain unknown.

## Organization-wide instructions

Use the text below as GitHub organization custom instructions or copy it into a repository's `.github/copilot-instructions.md` when organization instructions are unavailable to that client. Preserve existing repository instructions; append this guidance rather than replacing them.

```text
Own the issue outcome, not just a commit, PR, local test pass, or merge. Read the issue and linked dependencies for explicit exit criteria and identify the accountable owner before starting.
When publication is authorized, validate, commit, push the owned branch, and open or update the PR; verify its URL, base, and exact head in GitHub. A pending integration decision is not a reason to leave a reviewable change local. For read-only work or withheld publication authority, do not open a PR.
For delegated work, assign one owner through publication and follow-through. Verify the child's actual PR and current head; an idle agent or successful local test is not a delivery receipt. Resume the existing owner on the next action, or transfer ownership explicitly before another owner changes the same lane.
Continue safe, scoped work after failures: re-read live state, fix attributable findings and conflicts, rerun targeted validation, refresh the base when safe, and obtain exact-head independent review after material changes. Keep the same issue and PR for repairs within the agreed scope; track distinct unfinished work in a separate linked issue rather than expanding the original. Avoid duplicate work, overlapping edits, and repeated reports without new evidence.
Rebase or repair only when authorized; never rewrite someone else's published history without permission. A merge, if explicitly authorized and repository policy permits it, is not acceptance: verify the resulting default branch and the issue's observable exit criteria. Keep partial issues open with non-closing PR linkage; never infer deployment, live execution, or owner acceptance from a green check or closed dependency.
Escalate only a specific external blocker: identify the exact decision, permission, owner, and evidence needed; state what was attempted, what remains, and whether independent work can continue. Do not ask for a human retry, an already-delegated action, or permission to bypass repository policy.
Never self-approve, bypass reviews or checks, change protected policy/settings, enable live dispatch, provision credentials or paid services, merge without authorization, or deploy without separate approval. Treat a blocked, missing, stale, ambiguous, or failed gate as unresolved; never claim success from a proxy.
Record distinct states for implementation, validation, review, integration, and issue acceptance. Link durable evidence to the issue: exact commit/PR, checks and covered/total counts where applicable, review disposition, and the remaining criterion or external dependency. Do not publish raw prompts, private data, or secrets.
```

## Delivery checklist

| Stage | Exit evidence |
| --- | --- |
| Start | Read the issue, linked dependencies, existing PRs and current branch state; list each exit criterion and identify whether it is engineering-owned or externally gated. Reuse existing tracking and ownership. |
| Publish | If permitted, commit validated work, push the owned branch, and open or update the existing PR. Verify the GitHub URL, base, and exact head. Use non-closing linkage for partial work; record a specific publication gate if no PR can safely be opened. |
| Repair | For a failed check, conflict or review finding, read the exact head/base and failure, fix the attributable cause, and rerun the relevant checks. Re-review material head changes; do not treat a stale review as current. |
| Integration | Only when authorized and eligible, use the repository's protected integration process. Verify the merge and default branch; address attributable post-merge failures. Do not equate a merge with issue closure. |
| Acceptance | Verify each exit criterion separately. Keep non-closing linkage for partial increments; for a closed dependency, verify its evidence rather than inferring the parent outcome. Separate a genuine external prerequisite from work that can continue safely. |
| Handoff | Update the issue or PR with exact evidence and remaining criteria. Distinguish `implemented`, `validated`, `reviewed`, `integrated`, and `accepted`; identify an owner and next action for each blocker. Keep blocked work in the backlog rather than silently dropping it. |

## Sharing and adoption

- GitHub organization custom instructions apply to supported GitHub website sessions (cloud sandboxes or GitHub Actions) and Copilot code review; they do **not** apply to local clients. An organization owner can add the block above under **Settings → Copilot → Custom instructions**. GitHub documents this as requiring Copilot Business or Enterprise. Existing organization instructions should be preserved.
- Repository-wide `.github/copilot-instructions.md` also reaches supported local clients and cloud/code-review surfaces. Copy the block, do not replace unrelated repository rules, and retain the target repository's stricter gates. The organization `.github` profile repository is not an automatic instruction-inheritance mechanism.
- SoftwareFactory applies this protocol in its [repository Copilot instructions](../.github/copilot-instructions.md) and [AGENTS.md](../AGENTS.md).
- The [60-day retrospective](copilot-session-learnings.md) records the evidence and limits of this guidance. See [GitHub's organization custom-instructions guide](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/add-custom-instructions/add-organization-instructions) and [custom-instruction scope](https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions).
