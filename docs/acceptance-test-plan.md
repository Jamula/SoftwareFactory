# Remaining delivery acceptance test cases

**Owner-approved planning baseline (2026-12-21).** This is a process/workflow
test design, not an execution receipt or authorization. Criteria describe observable pass/fail
results. The referenced suites show where to start, not a claim that the
remaining cases pass. Review cases per issue and extend existing suites only
where an approved behavior is not covered. No executable tests, provider
calls, hosted runs or settings changes are part of this design review.
See the [remaining work and decision order](roadmap.md#remaining-work-and-approval-order).

## Evidence classes and shared safeguards

| Class | Proves | Does not prove |
| --- | --- | --- |
| Offline fixture | Exact-input outputs and denials using synthetic data, with no network or writes | Hosted execution, owner permission or real capacity |
| Hosted synthetic proof | Behavior of identified runs, records and stop/restart on supported GitHub infrastructure | A non-synthetic accepted issue or general activation |
| Hosted acceptance | Independently verified exact-run/issue/PR evidence under separately granted scope, after prerequisites | Authority over another repository, provider or release |

- Keep evaluators pure and metadata-only. Wrong repository or head, incomplete
  pagination, missing/expired proof, invalid clock, active or unrecovered lease,
  and unknown/estimated budget must deny the affected transition. Assert the
  documented stable reason and no write/dispatch/merge side effect. Never
  execute consumer PR code in a privileged job.
- Use the [required validation and negative-path matrix](../CONTRIBUTING.md#required-negative-path-regression-matrix).
  For implementation review, capture covered/total line and branch counts
  for the tested head on the pinned Node/.NET/Aspire stack. Require `>=98%`
  lines and `>=95%` branches per executable component and overall on
  SoftwareFactory, and each consumer's own floor (`>=95%` lines and `>=90%`
  branches or stronger). Keep all required security/platform checks, exact-head
  independent review (including summary-only findings) and Squash Merge Queue.
- Review expected state independently from observed state. For a live proof,
  independently re-read repository identity, head, writer, rulesets, capacity,
  kill switch and stop scope. Missing or nonzero paid evidence is never zero.
  Keep actual billing details, credentials, private data and raw prompts out of
  fixtures, artifacts and logs. A failed gate leaves that scope blocked even
  if all offline cases pass.

## Operating loop acceptance

These are cross-loop contracts, not replacements for the issue-level cases
below. Run them with synthetic data before seeking separately approved hosted
evidence. Report a pass/fail verdict, durations and a provenance link per
loop; report an unmeasured result as unknown, not zero. Keep release and
deployment evidence separate from M01 and consumer issue-to-main receipts.

| Case / loop | Pass condition | Required negative or independence case |
| --- | --- | --- |
| L0 Per-cycle security and quality | Use SoftwareFactory as the first target. At intake, exact candidate head, and verified `main`, independently record current security disposition, required checks and coverage. One confirmed defect fingerprint maps to one active issue; repair and independently verified `main` unblock only the affected scope. | Inherited red, skipped or wrong producer/head check, missing security disposition, or failed post-merge check prevents acceptance and downstream promotion. Replaying a finding does not duplicate its issue. Sensitive findings use private evidence; a stopped or human-repaired failed cycle is never reported as unattended success. |
| L1 Intake | One complete trusted issue snapshot yields one reasoned readiness decision; replay an identical delivery and verify only one decision. On representative hosted evidence, report event-to-decision p50/p95 and compare p95 to the `<=2 min` objective. | Missing page, ambiguous milestone, unresolved dependency, stale work-queue snapshot or overlapping claim produces a blocked result and zero dispatches. Intake still classifies other work while release is blocked. |
| L2 Code and test | A separately admitted disjoint lane produces exact-head required checks, independent review, merged SHA and verified-main evidence with recorded coverage and cost. | Move `HEAD` after checks/review or stop the lease owner: no stale evidence or worker can settle the work. Recovery neither re-dispatches nor merges twice. A passing code change does not request or imply a deployment. |
| L3 Release and deploy | In a synthetic rehearsal, select one exact artifact tied to verified `main` and approved environment scope; record one promotion and health decision, and verify a fenced return to the last known good artifact when the synthetic post-promotion health fails. Observed real deploy and spend counts are both zero. | Mismatched digest/environment, revoked or missing authorization, repeated event, or unknown budget performs zero additional mutations. Without release scope, record `not applicable` for non-release work or `blocked` for requested release work. Real release requires its own approved environment, artifact and rollback proof. |
| L4 Monitor and evaluate | Given independently sourced main or environment observations, report verified healthy, unhealthy, or unknown, with timestamps and distinct event IDs. Replay a missed-event reconciliation and verify a single observation per event. | A stale, missing or inconsistent observation cannot turn the board green or allow promotion; report unknown and a reason. A trusted failed health signal blocks affected promotion; repo-local monitoring still runs while delivery is stopped. |
| L5 Learn and reflect | With at least five comparable accepted outcomes per cohort, report the measured effect, sample, and uncertainty. Emit a provenance-bound proposal or revert recommendation for ordinary intake, with zero write-back. | Four outcomes means insufficient evidence; a quality/cost regression means no improvement claim and a rollback recommendation; revoked consent blocks export. A proposal does not self-approve, deploy, change policy, or dispatch. |
| L6 Handoff and restart | Reconcile the five fixtures as independent consumers of durable evidence. Resume after an interrupted loop from trusted persisted state, preserving known receipts and exactly one outcome per input. | A cross-repository receipt, changed revision or receipt from the wrong loop fails closed. Stop one repository or withhold release authorization: independent lanes and read-only loops continue where eligible; no downstream action dependent on the stopped/blocked receipt proceeds. |

## M01 unattended delivery

Treat SoftwareFactory itself as the first onboarding target; do not run the
consumer self-enrollment path. Before cohort selection, #325 must have verified
passing main validation and outer verification, and #326 must have independent
disposition of the applicable blocking security findings. Reuse the same
checks in L0 for every admitted cycle, not just the first one.

| Case / issue | Given / when | Pass condition and rejection case | Existing starting point |
| --- | --- | --- | --- |
| M01-T1 [#214](https://github.com/Jamula/SoftwareFactory/issues/214) | After separate approval, run on the trusted default branch; stop the first worker and start a distinct fresh GitHub-hosted run, with no local process or chat available. | Re-read the same committed handoff OID and reconstruct all eight reference kinds from authoritative metadata. Observe the fenced transition, no duplicate worker or unauthorized write, and independent source attestation. Reject same-run/artifact-only replay, stale generation, moved head, mismatched writer/repo, or revoked approval. A valid offline receipt does not mark hosted persistence verified. | [Chief-of-staff tests](../tests/engineering-coordinator/chief-of-staff.test.mjs), [CAS tests](../tests/engineering-coordinator/work-queue-cas.test.mjs) |
| M01-T2 [#279](https://github.com/Jamula/SoftwareFactory/issues/279) | Evaluate a fresh sanitized billing/identity receipt for SoftwareFactory repository 1471342715. | Payer attribution, intended App scope, included capacity for the bounded work and `$0` hard stops for AI Credits, Premium Requests, Sandbox/Actions and other applicable meters are independently verified. Omit a meter, return an estimated/pooled balance or remove enforcement: deny; do not treat a zero net bill or workflow soft cap as proof. | [Admission tests](../tests/engineering-factory/cloud-agent-admission.test.mjs), [Billing tests](../tests/engineering-factory/billing-hardstop-smoke.test.mjs) |
| M01-T3 [#295](https://github.com/Jamula/SoftwareFactory/issues/295) | Read complete same-repository metadata at a bounded time: healthy main, effective #204 review gate, current queue/PRs, accepted recovery/capacity proof, three candidate issues. | Return exactly three distinct eligible real issue/lane IDs, with a plan for parallel execution, review repair and stop/restart; no claims or dispatch. Two eligible issues, path/PR overlap, unreadable/expired queue evidence, stale checks, or an unresolved stop/ruleset conflict leaves preflight blocked. A verified 404 alone does not clear these gates. | [Admission tests](../tests/engineering-factory/cloud-agent-admission.test.mjs), [Claim/dispatch ledger tests](../tests/engineering-factory/shadow-dispatch-ledger.test.mjs) |
| M01-T4 [#259](https://github.com/Jamula/SoftwareFactory/issues/259) | After T1–T3, #204 evidence and a distinct cohort `go`, observe the exact three admitted issues. Record real review findings only. | Three unique non-synthetic receipts bind native Cloud Agent, claim/run and nine causal links through exact-head CI/review, queue SHA and healthy `main`. Two lanes overlap without colliding; one real repair has clear independent review on the repaired head; one stop/restart recovers or halts without duplicate work. Routine human interventions, unauthorized writes, duplicates, bypass and incremental billed spend all equal zero. A missing repair, late/ambiguous review, duplicate issue, synthetic receipt or incomplete cohort cannot pass. Stop on any hard gate. | [Cycle receipt tests](../tests/engineering-factory/unattended-cycle-receipt-schema.test.mjs), [Receipt contract](evidence/unattended-cycle-receipt.md), [Anti-rogue tests](../tests/engineering-factory/anti-rogue-audit.test.mjs) |
| M01-T5 [#261](https://github.com/Jamula/SoftwareFactory/issues/261) | Reconcile the completed #195/#305/#204 prerequisites and verified #214/#279/#295/#259 proof; feed the consolidated exit gate two accepted cycles, then three. | Two stays `accepted: false`; three passes only with every bound prerequisite, zero-cost/stop evidence and independent attestation. Historical issue/PR closure is not a substitute. Retain the blocked/partial evidence separately and do not close the parent early. | [Consolidated readiness tests](../tests/engineering-factory/pilot-readiness.test.mjs) |

## M02 speed and operability

Run local/synthetic cases first. Unless separately authorized, non-loopback
transport, telemetry export, hosted assistant and alternate providers stay off.
An excluded lane requires a recorded owner decision before final acceptance.

| Case / issue | Pass condition and rejection case | Existing starting point |
| --- | --- | --- |
| M02-T1 [#197](https://github.com/Jamula/SoftwareFactory/issues/197) | Stdio and loopback Streamable HTTP return the same sanitized, read-only contract; bad origin/host/identity and non-loopback by default are denied. If remote hosting is approved, a fresh external client must pass the same contract without a local checkout, with independent identity/permission and `$0` proof. | [MCP tests](../tests/engineering-factory/mcp-agent-connector.test.mjs) |
| M02-T2 [#196](https://github.com/Jamula/SoftwareFactory/issues/196) | Check out the documented main revision, follow the read-only onboarding/KPI walkthrough and compare each referenced metric field with the producer output; links/anchors/diagrams render. Inconsistent or missing fields, stale repository state or assumed hosted evidence fail the review. | [Doc/diagram tests](../tests/engineering-factory/doc-diagrams.test.mjs), [KPI contract](kpi-metrics.md) |
| M02-T3 [#205](https://github.com/Jamula/SoftwareFactory/issues/205) | Consented sanitized evidence is attributed to the right repository and allowed retention; no consent, revocation, mixed billing, stale or private data quarantines the record. No cross-repo export on an offline pass. | [Kaizen tests](../tests/engineering-factory/optimistic-improver.test.mjs) |
| M02-T4 [#203](https://github.com/Jamula/SoftwareFactory/issues/203) | Compare all six KPI cards to exact-source receipts on the deployed snapshot, including narrow/mobile views. Missing or censored values stay labeled and never show a fabricated value or passing SLO. | [Live Board tests](../tests/engineering-factory/factory-board.test.mjs), [Hosted board](hosted-dashboard.md) |
| M02-T5 [#211](https://github.com/Jamula/SoftwareFactory/issues/211) | Preserve the first forecast and separate owner target, revised estimate and verified acceptance. Duplicate, stale or crossed repository/sequence records do not rewrite history; report insufficient evidence below five comparable accepted outcomes. Hosted persistence additionally requires an approved writer and independent proof. | [Forecast tests](../tests/engineering-coordinator/milestone-forecast.test.mjs) |
| M02-T6 [#202](https://github.com/Jamula/SoftwareFactory/issues/202) | Authorized read-only Q&A cites sanitized evidence; ambiguous scope, untrusted instructions, private context or requests for control-plane actions return no answer/action. Disabled or unapproved hosting remains off. | [Board assistant tests](../tests/engineering-factory/factory-board-chat.test.mjs) |
| M02-T7 [#278](https://github.com/Jamula/SoftwareFactory/issues/278) | Default-off worker isolation: non-root, loopback-only model, no forwarded model port or host Docker socket. Wrong repo, revoked lease, exhausted quota and stop prevent work; no paid or live fallback. Evidence for one local runtime cannot pass a different hosted-runtime case. | [Local AI sandbox tests](../tests/engineering-factory/local-ai-sandbox.test.mjs) |
| M02-T8 [#280](https://github.com/Jamula/SoftwareFactory/issues/280) | Two synthetic tenants have distinct state, counters, identity and rollback; stopping one cannot change the other. Unknown/free-balance mismatch, cross-repo identity and exhausted counters fail before any provider call. No paid fallback; an actual smoke call needs separate owner approval. | [Cloudflare sandbox tests](../tests/engineering-factory/cloudflare-ai.test.mjs) |
| M02-T9 [#315](https://github.com/Jamula/SoftwareFactory/issues/315) | Declare matching rules/windows before comparing at least five accepted outcomes per cohort. Recompute throughput, p50/p95 latency, first-pass yield, rework and recovery from exact provenance and cost receipts, with all gates and `$0.00` attributable incremental spend. Underpowered, duplicate, incomparable, synthetic or incomplete samples fail acceptance; report censored work and SLO misses. | [Outcome tests](../tests/engineering-factory/outcome-measurement.test.mjs), [Metric contract](engineering-metric-contract.md) |

## Consumer onboarding and rollout

| Case / issue | Pass condition and rejection case | Existing starting point |
| --- | --- | --- |
| C-T1 [#193](https://github.com/Jamula/SoftwareFactory/issues/193) | Replaying current reviewed immutable pins and an upgrade generates only thin callers and local config, copies zero engine files, preserves stronger gates, and reverts in one commit without changing peers. Reject missing/incompatible pins, overwrite and unauthorized downgrades; reconcile historical review separately. | [Portable consumer tests](../tests/engineering-factory/consumer-onboarding.test.mjs) |
| C-T2 [#230](https://github.com/Jamula/SoftwareFactory/issues/230) | Replay at least two synthetic profiles, then separately authorized hosted Stage 0/1 on one ready target. Stage 0 audits all open issues/milestones in `<=300000` ms; Stage 1 emits a review-only plan in `<=900000` ms with `mode: "disabled"`, `killSwitch: true`, zero copies/overwrites, and one-commit revert. Wrong repo, missing pages, conflicts and unapproved Stage 2 must deny; hosted timing is wall-clock proof, not freshness. | [Onboarding tests](../tests/engineering-coordinator/autonomous-onboarding.test.mjs), [Collector tests](../tests/engineering-coordinator/autonomous-onboarding-collector.test.mjs) |
| C-T3 [#11](https://github.com/Jamula/SoftwareFactory/issues/11) | After M01 and C-T1/C-T2, only Spellbook-scoped `go` can precede one accepted unattended cycle. Require formal exact-head approval, >=97/90 app coverage, WebKit/iOS/release checks, cap 2 and one-repo rollback. Missing/weak platform evidence or shadow-only wiring cannot pass. | [Spellbook tests](../tests/engineering-factory/spellbook-pilot-readiness.test.mjs) |
| C-T4 [#36](https://github.com/Jamula/SoftwareFactory/issues/36) | After Spellbook acceptance, verify FamilyTree-local go, >=95/90 or stronger gates, formal exact-head approval, cap 1, isolated rollback, and one accepted cycle. Wrong ordering, real genealogy payloads, or shared credentials must deny and never export. | [FamilyTree tests](../tests/engineering-factory/familytree-pilot-readiness.test.mjs) |
| C-T5 [#12](https://github.com/Jamula/SoftwareFactory/issues/12) | After FamilyTree acceptance, verify FamilyHub-local go and explicit freeze lift, >=95/90 or stronger gates, `copilot-review`/`validate`, formal exact-head `APPROVED`, fresh base, and production isolation. An active/unknown freeze, stale base or `COMMENTED` review denies the cycle; no production deployment even on a passing delivery. | [FamilyHub tests](../tests/engineering-factory/familyhub-pilot-readiness.test.mjs) |

For C-T3 through C-T5, require separately verified per-repo `$0` hard stops,
pinned zero-copy policy with local checks, live shadow denial proof, and a
non-synthetic `STAGE_2_AUTONOMOUS_ACCEPTED` receipt from the bounded run to healthy
`main`. Routine interventions, duplicate dispatches, unauthorized writes and
deployments must be zero. Preserve historical synthetic receipts. A merged
disabled caller is not this receipt.

## Travel onboarding

[Travel #316](https://github.com/Jamula/SoftwareFactory/issues/316) inherits the
shared C-T1/C-T2 cases and applicable operating-loop cases. The following
target-specific requirements are in scope. Travel Stage 2 can be planned
independently after M01 and all shared and Travel-local gates. Milestone
placement and live authorization remain separate decisions.

| Case | Pass condition | Required negative case |
| --- | --- | --- |
| TR-T1 Discovery | Audit bound identity, complete native issue/milestone inventory, check producers and path conflicts in `<=300000` ms under Travel-scoped authorization. Produce a dated read-only readiness result and exact blockers without mutating Travel. | Empty eligible backlog, unavailable check/coverage proof, absent authorization or incomplete inventory cannot select a Stage 2 issue or skip a gate. Repository visibility is not approval. |
| TR-T2 Disabled wiring and .NET gates | Confirm a replayable .NET build and machine-readable exact-head coverage counts. Require `>=95%` line and `>=95%` branch coverage plus every stricter applicable rule (including the observed `minimum_coverage: 98` GitHub gate unless independently superseded without weakening requirements). Produce only reviewed SHA-pinned callers and disabled local policy, copying zero factory engine files. The pin/policy change can be reverted in one commit without changing peers. | Independently drop line and branch coverage just below 95% while the other passes; both candidates fail. A passing local percentage does not substitute for the stronger required GitHub gate, formal review or native queue evidence. Reject mutable pins and overwrite conflicts. |
| TR-T3 Authorized work and isolation | Rehearse a synthetic issue-to-reviewable-PR with L1/L2 and record the bound head/checks. After separate Stage 2 authorization, verify one bounded non-synthetic code-only issue through exact-head approval, native queue and healthy Travel `main`, zero routine interventions/unauthorized writes/duplicates, `$0` attributable extra spend, local stop and isolated rollback. | Wrong repo, stale review, missing go, or unreconciled lane blocks. A synthetic PR, disabled-wiring merge, or evidence from another repo never marks Travel Stage 2 accepted. No deployment or reservation actions. |
| TR-T4 Observe and learn safely | Correlate sanitized local traces, logs and metrics to issue/PR/run IDs and record queue, duration, retry, outcome, cost and coverage status. No sensitive booking/trip content is present in any Git, fixture, log or emitted receipt. | Reject or redact synthetic stand-ins for private data, never touch booking/seat systems, and demonstrate telemetry stays local and cross-repo learning remains off without separate consent. Missing cost or metrics stay unknown. |

## Approval and change triggers

The owner reviews the architecture, current scope and applicable case IDs
before approving an implementation lane. Before executing a hosted test, repeat
the evidence read on current main and stop if identity, permissions, refs,
quota, ruleset, PR ownership or upstream acceptance changed. Each live proof
has a separate authorization; a changed scope or newly missing prerequisite
returns to review. Record implementation, tests, independent review, merge,
operating proof and acceptance as separate states.
