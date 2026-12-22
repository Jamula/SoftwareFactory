# SoftwareFactory

**One shared engineering engine. Independent project execution.**

SoftwareFactory is an Apache-2.0, policy-driven autonomous software delivery engine orchestrated natively on GitHub. It eliminates idle handoff time between approved issues, specialist execution, exact-head validation, independent review, and protected Squash Merge Queue integration without weakening repository-specific security, coverage, budget, or release gates.

> **Current maturity (`0.1.0`): built, not accepted.** All `10 / 10` original `M01` foundation issues are closed, and the `M02` `.NET 11` + Microsoft Agent Framework `1.28.0` GA inner engine is shipped. Live exit acceptance is not complete: `accepted: false` and `0 / 3` unattended cycles. No consumer is activated.

## Project status

**Snapshot:** 2026-12-22, `main` `e8f4f8199344403b22ccec22cb370251a2225f20` ([#356](https://github.com/Jamula/SoftwareFactory/pull/356)). GitHub milestones and issues are the backlog. This section is a dated reading aid, not acceptance evidence and not permission to dispatch, spend, or enroll a repository.

Live views: [open milestones](https://github.com/Jamula/SoftwareFactory/milestones?state=open), [open issues](https://github.com/Jamula/SoftwareFactory/issues?q=is%3Aissue+is%3Aopen+sort%3Aupdated-desc), and the SoftwareFactory Live Board. Refresh the chart with `node scripts/refresh-roadmap-gantt.mjs` after the inventory changes.

| Milestone | Open | What is left | What closes it |
| --- | ---: | --- | --- |
| [M01 — Autonomous SoftwareFactory](https://github.com/Jamula/SoftwareFactory/milestone/2) | 9 | [#325](https://github.com/Jamula/SoftwareFactory/issues/325) CI restore; [#357](https://github.com/Jamula/SoftwareFactory/issues/357) checkout-finding disposition; [#214](https://github.com/Jamula/SoftwareFactory/issues/214) hosted recovery; [#332](https://github.com/Jamula/SoftwareFactory/issues/332) identity; [#334](https://github.com/Jamula/SoftwareFactory/issues/334) billing stops; [#279](https://github.com/Jamula/SoftwareFactory/issues/279) capacity; [#295](https://github.com/Jamula/SoftwareFactory/issues/295) preflight; [#259](https://github.com/Jamula/SoftwareFactory/issues/259) three cycles; [#261](https://github.com/Jamula/SoftwareFactory/issues/261) consolidated acceptance | Owner-attested identity, included capacity, and `$0` stops, then a separate cohort `go`. Code already on `main` does not close these. |
| [M02 — Fast SoftwareFactory](https://github.com/Jamula/SoftwareFactory/milestone/11) | 10 | [#197](https://github.com/Jamula/SoftwareFactory/issues/197) [#196](https://github.com/Jamula/SoftwareFactory/issues/196) [#205](https://github.com/Jamula/SoftwareFactory/issues/205) [#203](https://github.com/Jamula/SoftwareFactory/issues/203) [#211](https://github.com/Jamula/SoftwareFactory/issues/211) [#202](https://github.com/Jamula/SoftwareFactory/issues/202) [#278](https://github.com/Jamula/SoftwareFactory/issues/278) [#280](https://github.com/Jamula/SoftwareFactory/issues/280) [#315](https://github.com/Jamula/SoftwareFactory/issues/315) [#328](https://github.com/Jamula/SoftwareFactory/issues/328) | Independent speed and operability lanes. Not a prerequisite for M01 or consumer activation. Several still need owner settings. |
| [M03 — Spellbook](https://github.com/Jamula/SoftwareFactory/milestone/12) | 3 | [#193](https://github.com/Jamula/SoftwareFactory/issues/193) [#230](https://github.com/Jamula/SoftwareFactory/issues/230) [#11](https://github.com/Jamula/SoftwareFactory/issues/11) | Accepted M01, then Spellbook's own gates and a Spellbook-scoped `go`. |
| [M04 — FamilyTree](https://github.com/Jamula/SoftwareFactory/milestone/13) | 1 | [#36](https://github.com/Jamula/SoftwareFactory/issues/36) | Accepted M01 and Spellbook [#11](https://github.com/Jamula/SoftwareFactory/issues/11), plus FamilyTree authorization and privacy gates. |
| [M05 — FamilyHub](https://github.com/Jamula/SoftwareFactory/milestone/14) | 1 | [#12](https://github.com/Jamula/SoftwareFactory/issues/12) | Prior consumer acceptance, explicit freeze lift, and FamilyHub authorization. Still `CONSUMER_FROZEN`. |
| [Travel — independent onboarding](https://github.com/Jamula/SoftwareFactory/milestone/15) | 2 | [#316](https://github.com/Jamula/SoftwareFactory/issues/316) [#347](https://github.com/Jamula/SoftwareFactory/issues/347) | A fourth track. It does not reorder M03–M05 and does not authorize Stage 2. |

**26 open issues. 0 are `ready-to-execute`.** Every open issue is `needs-clarity`. No pull request was open at the later read. Merged [#354](https://github.com/Jamula/SoftwareFactory/pull/354) and [#356](https://github.com/Jamula/SoftwareFactory/pull/356) are not unattended-cycle evidence.

### What it takes to mature

Maturity here means M01 exit: three accepted non-synthetic unattended cycles and `accepted: true` on [#261](https://github.com/Jamula/SoftwareFactory/issues/261). Merged foundations, local tests, and this document are not that proof.

1. Restore and attest required `main` CI ([#325](https://github.com/Jamula/SoftwareFactory/issues/325)). Required checks on `e8f4f819` were not fully finished at this read, so CI is not recorded green or red.
2. Disposition the three open reusable-workflow checkout findings ([#357](https://github.com/Jamula/SoftwareFactory/issues/357)). [#326](https://github.com/Jamula/SoftwareFactory/issues/326) was closed while those alerts remained open. They are warnings to verify, not a confirmed vulnerability.
3. The owner records repository-scoped identity ([#332](https://github.com/Jamula/SoftwareFactory/issues/332)), enforceable `$0` stops ([#334](https://github.com/Jamula/SoftwareFactory/issues/334)), and included capacity ([#279](https://github.com/Jamula/SoftwareFactory/issues/279)). An agent cannot supply billing or identity evidence.
4. Prove hosted reconstruction across two fresh GitHub-hosted runs ([#214](https://github.com/Jamula/SoftwareFactory/issues/214)). The validators exist. The missing proof is on the supported host, with an approved writer and included capacity. The work-queue ref was absent (HTTP 404) at this snapshot; that is not writer readiness.
5. Read-only preflight names exactly three eligible issues and disjoint lanes ([#295](https://github.com/Jamula/SoftwareFactory/issues/295)). Fewer than three means stay blocked. Do not create placeholders.
6. After a separate cohort `go`, run those three issues unattended ([#259](https://github.com/Jamula/SoftwareFactory/issues/259)), including overlap, review repair, and stop/restart, with zero routine intervention, duplicate dispatch, unauthorized write, bypass, and incremental billed spend.
7. Record `accepted: true` only then ([#261](https://github.com/Jamula/SoftwareFactory/issues/261)).
8. Only after that: Spellbook ([#11](https://github.com/Jamula/SoftwareFactory/issues/11)), then FamilyTree ([#36](https://github.com/Jamula/SoftwareFactory/issues/36)), then FamilyHub ([#12](https://github.com/Jamula/SoftwareFactory/issues/12)). Travel may prepare read-only in parallel. Its Stage 2 still needs its own authorization.

Closed archive milestones still report stale open-issue counters. The issues API returned no open issues in those milestones. Do not treat the counter as a hidden backlog.

GitHub is the orchestrator. The pinned `github/gh-aw` (`v1.4.8`) outer workflow and Automode gatekeeper are registered with `FACTORY_GHAW_ENABLED=true` and `FACTORY_AUTOMODE_ENABLED=true` as of `2026-12-16`; the outer implementation still exposes only `shadow` / `smoke` / `verify-lock`, while Automode may optionally update a branch and enqueue an eligible pull request but cannot authorize protected control-plane edits, dequeue an entry, or activate a consumer. This is not proof of live autonomous dispatch, consumer onboarding, capacity, cost, or accepted unattended execution. All evaluators remain deterministic and fail-closed (`$0` unapproved incremental spend), and an eligible shadow or queue-action result is never live authorization.

![Target architecture: one shared versioned core with independently pinned consumer adapters, project policy and CI](docs/images/github-orchestration-v2.svg)

## System architecture, sequence, and data flow

### 1. Architecture diagram (`v2` GitHub-orchestrated engine)

![SoftwareFactory v2 GitHub-orchestrated system architecture across GitHub control plane, Node 26 moat, workers, protected integration, and SHA-pinned consumers](docs/images/diagrams/readme-architecture.svg)

### 2. Target sequence diagram (unattended issue-to-Squash-Merge-Queue loop; Node-to-MAF handoff is target M02 integration)

![Target unattended issue-to-Squash-Merge-Queue sequence diagram from trusted GitHub event through CAS lease, Copilot worker, exact-head CI, and atomic squash merge](docs/images/diagrams/readme-sequence.svg)

### 3. Data flow diagram (trust boundaries, sanitization, and receipts)

![Trust-boundary data flow diagram showing untrusted and trusted inputs normalized fail-closed before pure deterministic evaluation and sanitized read-only outputs](docs/images/diagrams/readme-dataflow.svg)

## Product direction

SoftwareFactory pairs **independent repository ownership and execution** with **centralized, cumulative sanitized learning**—never a centralized runtime orchestrator, mandatory SoftwareFactory-hosted service, separate issue tracker, external database, or laptop daemon:

- **Independent per-repository ownership:** Each repository maintains its own caller workflows, immutable 40-hex shared-workflow SHA pins (retaining a read-only availability dependency on pinned `Jamula/SoftwareFactory` workflow commits), local `.github/softwarefactory-policy.json`, approvals (`"go"` gate), Live Dashboard, logical budget limits, and `1`-commit rollback—keeping GitHub Issues, pull requests, rulesets, and Merge Queue as its sole authoritative backlog and merge authority.
- **Repo-context execution, verified-per-meter attribution contract & account billing guardrails:** Workflows and AI tasks execute in the adopting repository's own GitHub context rather than inside `Jamula/SoftwareFactory`. Repository-level attribution across Actions, Cloud Sandboxes, and AI meters is a **desired, verified-per-meter contract** (official product evidence tracked in [#205](https://github.com/Jamula/SoftwareFactory/issues/205))—never assumed as an established GitHub billing fact merely from workflow context, and kept `null`/`unknown` whenever unavailable—while `#105` `$0` paid-overage hard-stops operate at the owning GitHub account/organization boundary alongside repo-local `creditLimit`/`maxActive` caps.
- **Centralized, cumulative learning (*target goal — planned in [#205](https://github.com/Jamula/SoftwareFactory/issues/205)*):** Separately owner-approved, prose-free, secret-free KPI and bottleneck receipts are designed to accumulate into `Jamula/SoftwareFactory`'s Kaizen loop so improvements compound for every project without sharing source code or private data.

**Customer One is `Jamula/SoftwareFactory` itself (`M01` / `M02`), while tracked external pilot repositories retain independent per-repository authorization and local gates (`CONSUMER_ROLLOUT_ORDER`):**

1. **`M03` — Pilot #1 `Jamula/Spellbook` ([#11](https://github.com/Jamula/SoftwareFactory/issues/11), `M03.02 P0`)**: shared onboarding contract ([#13](https://github.com/Jamula/SoftwareFactory/issues/13), closed) + external pilot preserving `>=97%` app line / `>=90%` branch coverage, WebKit/iOS/release gates, formal `APPROVED` review, and a `2`-agent concurrency cap (Stage 1 disabled-at-rest replay merged in `Jamula/Spellbook#107`; Stage 2 gated on verified `M01` `#10` exit receipts, `Jamula/Spellbook#103`, and explicit Spellbook-scoped owner `"go"` authorization).
2. **`M04` — Pilot #2 `Jamula/FamilyTree` ([#36](https://github.com/Jamula/SoftwareFactory/issues/36), `M04.01 P1`)**: preserves `>=95%` line / `>=90%` branch coverage, `1`-agent cap, and strict genealogy private-data isolation under separate owner authorization after `M01` (`#10`), `#13`, and `#11`.
3. **`M05` — Pilot #3 `Jamula/FamilyHub` ([#12](https://github.com/Jamula/SoftwareFactory/issues/12), `M05.01 P1`)**: live public repository uses `default_branch: "main"` and `squash`-only merge (distinct from the synthetic `example/family-hub` / `strict-up-to-date-migration-gated` offline test fixture modeling `trunk`/`merge`/`100%`), and remains `CONSUMER_FROZEN` behind post-transfer migration completion, explicit owner freeze lift (`migrationFreezeClear: true`), `Jamula/FamilyHub#81` exact-head `APPROVED` & required-check alignment, strict base freshness, production isolation (`liveProductionDeployAllowed: false`), and `M01` (`#10`) + `#13` + `#11` + `#36` acceptance.

In the decentralized lifecycle on `main`, the portable `softwarefactory-onboard` skill, agent, prompt, and Stage 0 backlog/milestone/consent gates ([#212](https://github.com/Jamula/SoftwareFactory/pull/212) `a1f9d77`, `#193`) inspect issues/milestones and prioritize onboarding in read-only mode alongside the universal GitHub-native issue claim lock ([#209](https://github.com/Jamula/SoftwareFactory/pull/209) `337d25c`, `#194`) and local `stdio` + loopback Streamable HTTP MCP (`.vscode/mcp.json`, [#215](https://github.com/Jamula/SoftwareFactory/pull/215) `2ecfe18` / [#221](https://github.com/Jamula/SoftwareFactory/pull/221) `3c193af`; external remote MCP hosting `#197` planned). Read-only 40-hex SHA-pinned reusable workflows and policy reviewer allowlists are shipped ([#208](https://github.com/Jamula/SoftwareFactory/pull/208) `a9e7ff5` / [#220](https://github.com/Jamula/SoftwareFactory/pull/220) `e4f9701`), policy-driven Automode shipped in [#225](https://github.com/Jamula/SoftwareFactory/pull/225) (`54c0273a15823fe80ce9b5037cc898e5d0977059`), and optional disabled-at-rest callers/local MCP configuration shipped in [#226](https://github.com/Jamula/SoftwareFactory/pull/226) (`fe21aeaad7f079512328e27e384b4509033da2a9`); these do not prove hosted consumer autonomy. This repository's solo-maintainer ruleset `28054442` requires **zero native approvals** but retains exact-head Copilot summary disposition, resolved threads, stale-review dismissal, strict checks, `98%` coverage with zero drop, no bypass actors, and Squash Merge Queue `ALLGREEN`; protected control-plane Automode remains manual owner-attested and fail-closed, while ordinary eligible queue actions remain independently gated. Durable hosted chief-of-staff execution (`#214`) and the consumer outer issue-dispatch workflow remain planned/owner-gated. Each repository retains `1`-commit rollback and a durable repository-scoped owner `"go"` gate (`$0` overage hard-stops), builds its isolated `$0.00` Live Board with 6 contract-derived `#kpi-grid` KPI/SLO cards (`reusable-board-pages.yml` bundle builder `#208` and `#kpi-grid` cards [#222](https://github.com/Jamula/SoftwareFactory/pull/222) `b44def3` shipped), and uses offline sanitized KPI quarantine/learning evaluators ([#213](https://github.com/Jamula/SoftwareFactory/pull/213) `cd2b36d` / [#219](https://github.com/Jamula/SoftwareFactory/pull/219) `19b0e24`) ahead of separately owner-approved live cross-repo receipt transport (`#205` planned/blocked) without centralizing code or private data. The local Canvas chat shell is shipped disabled-by-default ([#276](https://github.com/Jamula/SoftwareFactory/pull/276)); Pages/provider activation and write-capable chat remain owner-gated. Start with the [decentralized onboarding guide](docs/onboarding.md) and [KPI & telemetry specification](docs/kpi-metrics.md).

## Start here

| I want to… | Read |
| --- | --- |
| Opt a new or existing repository into SoftwareFactory (zero-copy) | [Decentralized onboarding guide](docs/onboarding.md), [Consumer onboarding reference](docs/consumer-onboarding.md), [Consumer adoption contract](docs/consumer-adoption-contract.md) |
| Track delivery KPIs, SLOs, and decentralized telemetry receipts | [KPI & telemetry specification](docs/kpi-metrics.md), [Engineering metric contract](docs/engineering-metric-contract.md), [Verified outcome reporting](docs/verified-outcome-reporting.md) |
| Full documentation index across all guides | [Documentation index](docs/readme.md) |
| Run the Node `26.13.1` and `.NET 11.0.101` suites locally | [Quickstart](docs/quickstart.md), [Contributing](CONTRIBUTING.md) |
| Aspire `17.0.0` local development and OpenTelemetry | [Local development and observability](docs/local-development.md) |
| Understand module boundaries and inner/outer orchestration | [Architecture](docs/architecture.md), [MAF inner orchestration](docs/maf-inner-orchestration.md), [gh-aw orchestration](docs/gh-aw-orchestration.md) |
| Follow the issue-to-merge state machine | [Delivery lifecycle](docs/delivery-lifecycle.md), [Operations](docs/operations.md) |
| Inspect GitHub workflows, rulesets, and Merge Queue | [Workflow guide](docs/workflows.md) |
| Understand policy, provenance, and anti-rogue guardrails | [Policy guide](docs/policy.md), [Anti-rogue & Kaizen loop](docs/anti-rogue-and-optimistic-improvement.md) |
| Report a security issue or review trust boundaries | [Security policy](SECURITY.md), [Threat model](docs/threat-model.md) |
| Engineering standards, retrospective rules, and SLOs | [Engineering standards](docs/engineering-standards.md), [Agent rules](AGENTS.md) |
| Copilot delivery and issue-acceptance learning across repositories | [Delivery protocol](docs/copilot-delivery-instructions.md), [60-day session retrospective](docs/copilot-session-learnings.md) |
| Track milestone status (`M01`–`M05`) | [Roadmap v2](docs/roadmap.md) |

## Engineering expectations

| Metric | Objective |
| --- | --- |
| Source line / branch coverage | `>=98%` / `>=95%` per executable component and overall in `Jamula/SoftwareFactory` (Node `26.13.1` + `.NET 11.0.101`); consumer baseline `>=95%` / `>=90%` or stricter local gates |
| Eligible work dispatch / merge | `p95 <= 2 minutes` each |
| Full required automated CI | `p50 < 75 seconds` from candidate event to last required automated check |
| Small PR turnaround | `p50 <= 10 minutes` creation to merge; `<= 2 minutes` merge to verified `main` |
| Security bypass / duplicate dispatch / unapproved spend | `0` (`$0` overage hard-stops verified across AI Credits, Copilot Premium Requests, and Cloud Sandboxes/Actions per [#105](https://github.com/Jamula/SoftwareFactory/issues/105)) |

See [Engineering standards](docs/engineering-standards.md) and [KPI & telemetry specification](docs/kpi-metrics.md) for mandatory merge gates versus velocity SLOs and provenance-isolated telemetry receipts.

## Delivery milestones (`M01`–`M05`)

| Milestone | Scope & current status on `main` |
| --- | --- |
| **`M01`** | **Autonomous SoftwareFactory**: `github/gh-aw` (`v1.4.8`) `.lock.yml` + `safe-outputs` + Protocol v3 non-force git-ref CAS on `refs/heads/work-queue` + native `copilot-swe-agent[bot]` + GitHub Native Squash Merge Queue (`ALLGREEN`) — **all `10 / 10` original foundation issues are closed**, including owner-closed [#10](https://github.com/Jamula/SoftwareFactory/issues/10), but the recorded readiness receipt still has `accepted: false`, `m01ExitEvidenceReady: false`, and `0 / 3` unattended cycles. |
| **`M02`** | **Fast SoftwareFactory**: **`.NET 11.0.101` + Microsoft Agent Framework `1.28.0` GA** (`Microsoft.Agents.AI`, `Microsoft.Agents.AI.Workflows`, `Microsoft.Agents.AI.GitHub.Copilot` in `src/SoftwareFactory.Agents/`, superseding the earlier optional Rust execution-engine experiment and retired July 2026 GitHub Models), poison-safe exact-lockfile `~/.npm` + `NuGet` + `Aspire.Cli 17.0.0` CI caching ([#15](https://github.com/Jamula/SoftwareFactory/issues/15) / [#174](https://github.com/Jamula/SoftwareFactory/pull/174)), `factory-board` live Canvas ([#135](https://github.com/Jamula/SoftwareFactory/issues/135)), 9-link W3C `traceparent` anti-rogue audit & Kaizen loop ([#137](https://github.com/Jamula/SoftwareFactory/issues/137)), and MCP multi-agent connector ([#136](https://github.com/Jamula/SoftwareFactory/issues/136)). |
| **`M03`** | **Consumer #1 — `Jamula/Spellbook`** ([#13](https://github.com/Jamula/SoftwareFactory/issues/13) shared onboarding contract closed; [#11](https://github.com/Jamula/SoftwareFactory/issues/11) `M03.02 P0` pilot): `>=97%` line / `>=90%` branch app coverage, WebKit/iOS/release gates, `2`-agent cap, independent `1`-commit rollback. |
| **`M04`** | **Consumer #2 — `Jamula/FamilyTree`** ([#36](https://github.com/Jamula/SoftwareFactory/issues/36), `M04.01 P1`): `>=95%` line / `>=90%` branch coverage, genealogy private-data isolation; gated on `M01` (`#10`), `#13`, and `#11` Spellbook. |
| **`M05`** | **Consumer #3 — `Jamula/FamilyHub`** ([#12](https://github.com/Jamula/SoftwareFactory/issues/12), `M05.01 P1`): currently `CONSUMER_FROZEN` behind migration completion & explicit owner freeze lift (`migrationFreezeClear: true`), formal exact-head `APPROVED` review, strict base freshness (`main`/`squash` live repo; `trunk`/`merge` in synthetic `example/family-hub` fixture only), production isolation, and `M03` + `M04` acceptance. |

See [Project status](#project-status) for the open-issue path, and [roadmap v2](docs/roadmap.md) for complete entry/exit gates and historical milestone mapping. `M02` speed work does not block `M01` autonomy or consumer pilots.

![SoftwareFactory roadmap Gantt: dated issue counts, planned milestone lanes, and unscheduled open issues](docs/images/roadmap-gantt.svg)

The chart is a dated snapshot, not acceptance evidence or a live view. See the [live GitHub backlog](https://github.com/Jamula/SoftwareFactory/issues), the [freshness workflow](https://github.com/Jamula/SoftwareFactory/actions/workflows/roadmap-gantt.yml), or the [refresh instructions](docs/roadmap.md#refresh-the-readme-gantt).

## Local validation

Use the CI-pinned **Node.js `26.13.1`** and **`.NET SDK 11.0.101`** toolchains:

```sh
# 1. Install locked Node dependencies (OpenTelemetry + Cobertura) and enforce >=98% line / >=95% branch coverage across all 70+ .mjs components
npm ci --ignore-scripts && npm run test:coverage

# 2. Run the .NET 11.0.101 Microsoft Agent Framework 1.28.0 GA specialist test suite (18 xUnit tests; add -p:CollectCoverage=true for Coverlet 98%/95% gate)
dotnet test tests/SoftwareFactory.Agents.Tests/SoftwareFactory.Agents.Tests.csproj --configuration Release

# 3. Run the deterministic synthetic factory CLI smoke check
node tools/engineering-factory/run.mjs --smoke
```

Clean temporary coverage artifacts (`rm -rf .local coverage-evidence.json cobertura-coverage.xml`) before committing. All replay fixtures use synthetic repository identities, check producers, and disabled policies (`mode: "disabled"`, `killSwitch: true`).

## Target delivery loop

![Proposed issue-to-merge lifecycle with review and fail-closed gates](docs/images/lifecycle.svg)

Consumers adopt independently (`M03` Spellbook → `M04` FamilyTree → `M05` FamilyHub), pin immutable reviewed 40-hex commit SHAs, and retain their own CI, permissions, `$0` overage hard-stops, and kill switches. No consumer is activated by this documentation.

## License and provenance

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The initial evaluator and replay tests were ported from [FamilyTree commit 1b871b76895f0d4943eda441a3295e843a127f58](https://github.com/Jamula/FamilyTree/tree/1b871b76895f0d4943eda441a3295e843a127f58). Preserve applicable attribution.

## Platform standards

**Aspire `17.0.0` AppHost** (`apphost.cs` on `.NET 11.0.101`) orchestrates both the Node `synthetic-shadow` resource and the `.NET 11` `maf-specialist-shadow` resource for optional local development and GitHub-hosted Linux/Windows CI runtime verification ([#17](https://github.com/Jamula/SoftwareFactory/issues/17) and [#118](https://github.com/Jamula/SoftwareFactory/issues/118), closed). **OpenTelemetry/OTLP** exports sanitized traces, metrics, and correlated structured logs over authenticated loopback only ([#9](https://github.com/Jamula/SoftwareFactory/issues/9), closed). No personal laptop or open chat is ever an operational dependency. See [local development](docs/local-development.md).
