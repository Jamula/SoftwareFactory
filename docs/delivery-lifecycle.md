# Delivery lifecycle (`v2` event-to-acceptance state machine)

![Target issue-to-merge lifecycle](images/lifecycle.svg)

SoftwareFactory's five operating loops are event-driven, dependency-aware, and **orchestrated natively on GitHub**. M01's recorded live delivery proof is `0 / 3` and `accepted: false`; the [roadmap](roadmap.md#consumers-and-travel-onboarding) tracks the ordered M03–M05 consumers and separate Travel onboarding. No personal laptop, local polling loop, or open chat session is part of the target operation.

## Five operating loop contracts

**Planning baseline, not operating proof.** Each loop must start, stop, replay, and be evaluated on its
own. Its output is evidence for other loops, not authority to run them.
Loops may overlap where their permissions, repositories, and owned paths
permit it. They must not treat a failed or missing prerequisite as a pass.
The boundaries below do not claim new hosted capabilities.

| Loop | Trigger and verified input | Successful output | Failure and authority boundary |
| --- | --- | --- | --- |
| Intake | Trusted GitHub issue/milestone event or bounded reconciliation; complete repository-local readiness, dependency and claim metadata | Each item has a reasoned ready/deferred/rejected decision; repeated identical input records one decision; event-to-decision p95 objective `<=2 min` | Malformed/truncated input, unresolved dependency, ambiguous route or occupied lane stays blocked. Intake never dispatches, creates an approval, or changes the work's scope. |
| Code and test | Separately authorized admitted work, fresh repository/lane lease and current capacity | Reviewed exact-head change meets CI, security, coverage and ownership gates, reaches native Squash Merge Queue, and is verified on `main`; rework, intervention and `$0` cost are recorded | Changed head invalidates prior review/check evidence. Stale fencing, failed checks or missing capacity stop the lane. A merged change is not a release authorization. |
| Release and deploy | Repo-owned release policy plus verified healthy `main`, exact artifact provenance, eligible target environment and separate release scope | Authorized target receives only the approved artifact; verify environment health and record release/deploy and rollback evidence. Non-release work records release `not applicable` | Deny stale/mismatched artifact or environment, missing approval, or unknown cost. If post-deploy health fails, stop promotion and request or execute rollback only within the pre-approved scope. Initial verification is a synthetic rehearsal with no real deployment. |
| Monitor and evaluate | Trusted GitHub check, environment health or scheduled reconciliation observation; repository, run, artifact and revision identity | Project healthy/unhealthy/unknown with source, duration and coverage/cost evidence where applicable; surface failures and reconcile missed observations without duplicates | Missing, stale or cross-repo signals stay unknown and cannot green-light a release. Independent monitoring remains active for its approved scope even when delivery or promotion is stopped. No external collector by default. |
| Learn and reflect | Verified, comparable outcome receipts plus repository-local policy or separate revocable learning consent | Record what changed, measured effect, sample/uncertainty and a bounded proposal or revert recommendation for intake; use at least five comparable accepted outcomes for a claimed effect | Insufficient or tainted evidence yields no improvement claim. No automatic policy change, deployments or cross-repo control; improvement and revert proposals follow the same review gates as other work. |

Record a loop result against the repository ID, exact subject (issue/head, run,
or artifact/environment), source, timestamp, outcome and reason. Verify source,
scope and freshness at the receiving boundary. Retries reuse the applicable
work key and fencing; when a mutation's result is uncertain, read authoritative
state before any follow-up. Stop/restart must not duplicate ownership, release
or measurement. Keep release and observation evidence linked to, but distinct
from, the [nine-link issue-to-main receipt](anti-rogue-and-optimistic-improvement.md).
Measure each loop against its own acceptance cases in the
[test plan](acceptance-test-plan.md#operating-loop-acceptance); do not infer
one loop's success from another loop's pass.

## Per-cycle security and quality checkpoint

1. **Before choosing or claiming work:** On SoftwareFactory first, read fresh
   protected-main health, required check producers, coverage and open
   security findings. Reject unknown or incomplete evidence. Independently
   verify that a repaired baseline is healthy before resuming the cohort.
2. **Before enqueue:** Verify the exact candidate head and required checks,
   including security, coverage, and independent review. An inherited red
   check, skip, stale run or alternative non-required check cannot substitute.
3. **After integration:** Independently re-read `main`, including required
   post-merge checks and affected orchestration. Do not accept the cycle or
   unblock dependents while main health is failing or unknown.

On failure, record the revision and sanitized reason, stop the affected
cycle, and link or open one GitHub issue for the defect. Confirm the
exclusive owner before repair; route protected changes to the independent
owner rather than the failing worker. Use
[private security reporting](../SECURITY.md#reporting-a-vulnerability) for
sensitive evidence. A transient failure can be retried under the existing
bounded policy; a deterministic failure requires a fix. Neither a blind
rerun nor a test exclusion clears a persistent failure. Keep the issue open
through independently verified repair and record intervention or failed
cycles separately from the unattended count.

## Issue-to-main state machine

| Stage | Shipped `v2` gate / evaluator | Required exit evidence |
| --- | --- | --- |
| **1. Discover** | Outer `github/gh-aw` (`v1.4.8`) `.lock.yml` (`gh-aw-lock-verifier.mjs`) + `run.mjs --inventory` / `--reconcile-event` (`contents: read`, `safe-outputs` `staged: true`) | Verified trusted default-branch provenance, SHA-256 `.lock.yml` parity, stable `repositoryId`, and sanitized issue/PR metadata |
| **2. Ready & Admit** | `planner.mjs` non-overlapping file-set/lane scheduler + `work-queue-cas.mjs` non-force git-ref CAS on `refs/heads/work-queue` + `cloud-agent-admission.mjs` / `billing-hardstop-smoke.mjs` (`#6`, `#7`, `#105`) | Acyclic dependencies clear, disjoint path lease fenced with bounded TTL (`<= 3,600,000 ms`), verified non-estimated quota, and `$0` overage hard-stops across AI Credits, Copilot Premium Requests, and Cloud Sandboxes/Actions |
| **3. Specialist Execution** | Native GitHub Copilot Cloud Agent (`copilot-swe-agent[bot]`) / Cloud Automations (private/internal repos); **target `M02` inner integration**: `.NET 11.0.101` Microsoft Agent Framework `1.28.0` GA Pregel superstep workflow (`src/SoftwareFactory.Agents/`, currently standalone synthetic CLI/AppHost, `#14`, `#16`) + `curated-lessons.mjs` | Mission Control `taskId`/`sessionId` recorded and zero protected control-plane or out-of-lane edits; under target `M02` inner handoff, scoped context loaded without private cross-repo data and SHA-256 JSON checkpoint integrity (`priorSuperstepsRepeated: 0`) |
| **4. Validate & Review** | Exact-head CI (`validate.yml` Node `26.13.1`, `dotnet-agents.yml` `.NET 11.0.101`, `windows-aspire.yml` Aspire `17.0.0`, `CodeQL`) + effective `Default-Branch-Ruleset` `28054442` + `review-history.mjs` (`#4`, `#15`, `#17`, `#118`) | `>=98%` line / `>=95%` branch coverage per executable component and overall for SoftwareFactory, or the applicable consumer gates; zero blocking `CodeQL`/secret findings, exact-head independent review (`summaryDisposition: "clear"`), and zero unresolved inline or summary findings |
| **5. Eligible** | `core.mjs`, `coverage-evidence.mjs` (`verifyCandidateGateReceipt`), `protected-squash.mjs`, and `anti-rogue-audit.mjs` (`run.mjs --evaluate-squash`) | Fresh authoritative head/base match, unbroken pre-merge W3C `traceparent` links, and zero tripped circuit breakers (shadow decision only—never self-merge authority) |
| **6. Squash Merge Queue** | **GitHub Native Squash Merge Queue** (`Default-Branch-Ruleset` `28054442`, `grouping_strategy: "ALLGREEN"`, GraphQL `enqueuePullRequest` with `expectedHeadOid` and `jump: false`; `gh-aw` never merges directly) | Independent `merge_group` (`checks_requested`) green across required Linux/Windows checks and atomic squash commit on `main` |
| **7. Verify `main` & Audit** | `main-health-audit.mjs` + `anti-rogue-audit.mjs` (`#8`, `#9`, `#137`) | Protected `main` push checks green, complete **9-link W3C `traceparent` causal provenance receipt**, and `$0` incremental billed spend verified |
| **8. Unblock & Kaizen** | `work-queue-cas.mjs` terminal release + `ai-credit-scorecard.mjs` (`#18`) + `optimistic-improver.mjs` (`#137`) | Dependent issues unblocked, lane lease released cleanly, and matched `>=5`-outcome Kaizen cohort evaluated (auto-proposing revert spec on regression) |

Any moved `HEAD` SHA, stale/dismissed review, unresolved summary-only finding, unknown or estimated AI-credit balance, out-of-lane or protected-path touch, failed `main` check, or stop variable routes deterministically to `blocked` and trips the repository kill switch when required (`anti-rogue-audit.mjs`). Partial PRs use non-closing issue linkage so parent acceptance issues remain open until every exit criterion is evidenced. See [roadmap v2](roadmap.md), [operations](operations.md), and [engineering standards](engineering-standards.md).

## Lifecycle state machine, sequence, and data flow diagrams

### 1. Issue-to-acceptance state machine

![Issue-to-acceptance lifecycle state machine showing ten progressive states from Discovered to Accepted, bounded repair loops, and fail-closed Blocked and KillSwitchTripped transitions](images/diagrams/delivery-lifecycle-states.svg)

### 2. Review-repair and Squash Merge Queue sequence diagram

![Review-repair and Squash Merge Queue sequence diagram showing HEAD_1 review findings, consolidated HEAD_2 repair push, explicit final-head re-review, and ALLGREEN squash integration](images/diagrams/delivery-lifecycle-review-sequence.svg)

### 3. Stage-gate evidence data flow diagram (including target `M02` inner handoff)

![Seven-stage delivery lifecycle evidence data flow diagram from raw GitHub payloads through prose stripping, CAS lease, $0 billing admission, worker execution, exact-head gates, 9-link audit, and Kaizen readout](images/diagrams/delivery-lifecycle-stage-dataflow.svg)
