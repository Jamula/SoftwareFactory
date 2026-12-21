# SoftwareFactory

**One shared engineering engine. Independent project execution.**

SoftwareFactory is an Apache-2.0, policy-driven autonomous software delivery engine orchestrated natively on GitHub. It eliminates idle handoff time between approved issues, specialist execution, exact-head validation, independent review, and protected Squash Merge Queue integration without weakening repository-specific security, coverage, budget, or release gates.

> **Current maturity (`0.1.0`): all `10 / 10` original `M01` foundation issues are closed, but `M01` live exit acceptance is not complete (`0 / 3` unattended cycles in the recorded readiness audit); `M02` `.NET 11` + Microsoft Agent Framework `1.28.0` GA inner engine is shipped.** GitHub is the orchestrator. The pinned `github/gh-aw` (`v1.4.8`) outer workflow and Automode gatekeeper are registered with `FACTORY_GHAW_ENABLED=true` and `FACTORY_AUTOMODE_ENABLED=true` as of `2026-12-16`; the outer implementation still exposes only `shadow` / `smoke` / `verify-lock`, while Automode may optionally update a branch and enqueue an eligible pull request but cannot authorize protected control-plane edits, dequeue an entry, or activate a consumer. This is not proof of live autonomous dispatch, consumer onboarding, capacity, cost, or accepted unattended execution. All evaluators remain deterministic and fail-closed (`$0` unapproved incremental spend), and an eligible shadow or queue-action result is never live authorization.

![Target architecture: one shared versioned core with independently pinned consumer adapters, project policy and CI](docs/images/github-orchestration-v2.svg)

## Delivery Gantt

![SoftwareFactory issue-backed delivery Gantt: self-onboarding is first, independent preparation overlaps, and external work waits for accepted prerequisites](docs/images/roadmap-gantt.svg)

**Relative-day scenario, not an ETA.** The chart assumes agents can prepare independent work around the clock and two live SoftwareFactory worker slots are independently verified and authorized. Same-repository integration remains protected and ordered. Red or missing CI, unresolved blocking security findings, unverified capacity, or absent owner approval move dependent work to the right. Live release/deployment is outside this scenario.

SoftwareFactory's first accepted issue counts toward the exact three required by [M01](https://github.com/Jamula/SoftwareFactory/milestone/2); only consolidated acceptance unblocks external hosted onboarding. See the [dependencies and acceptance evidence](docs/roadmap.md#restore-the-baseline-then-onboard-softwarefactory), [all live issues](https://github.com/Jamula/SoftwareFactory/issues), and [active milestones](https://github.com/Jamula/SoftwareFactory/milestones). A closed GitHub issue is not proof of operating acceptance.

**Refresh on every issue opened, closed, reopened, or moved between milestones.** The issue owner or coordinator refreshes the GitHub inventory and regenerates the chart in the next reviewed docs update. New issues without an agreed schedule appear as unscheduled; do not invent dates. Review changes to status estimates and [source data](docs/roadmap-gantt.json) alongside the generated SVG. The live links reflect issue events immediately; the embedded chart is a dated snapshot and does not write to GitHub itself.

```powershell
node scripts\refresh-roadmap-issues.mjs
node scripts\render-roadmap-gantt.mjs
node scripts\render-roadmap-gantt.mjs --check
```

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

**Customer One is `Jamula/SoftwareFactory` itself.** Its consolidated [M01 acceptance](https://github.com/Jamula/SoftwareFactory/issues/261), not a consumer self-enrollment workflow, is the first verified onboarding. Tracked external pilot repositories retain independent per-repository authorization and local gates:

1. **`M03` — First external pilot: `Jamula/Spellbook` ([#11](https://github.com/Jamula/SoftwareFactory/issues/11))**: shared onboarding contract ([#13](https://github.com/Jamula/SoftwareFactory/issues/13), closed), `>=97%` app line / `>=90%` branch coverage, WebKit/iOS/release gates, formal `APPROVED` review, and a `2`-agent concurrency cap. Stage 2 requires consolidated M01, the shared hosted onboarding proof, [Jamula/Spellbook#103](https://github.com/Jamula/Spellbook/issues/103), and separate Spellbook owner authorization.
2. **`M04` — `Jamula/FamilyTree` ([#36](https://github.com/Jamula/SoftwareFactory/issues/36))**: preserves `>=95%` line / `>=90%` branch coverage or stricter, `1`-agent cap, and strict genealogy private-data isolation under separate owner authorization after M01 and Spellbook acceptance.
3. **`M05` — `Jamula/FamilyHub` ([#12](https://github.com/Jamula/SoftwareFactory/issues/12))**: remains `CONSUMER_FROZEN` pending explicit freeze lift, strict fresh base, formal exact-head `APPROVED`, required `copilot-review` and `validate`, production isolation, and M01, Spellbook, and FamilyTree acceptance.

**Travel ([#316](https://github.com/Jamula/SoftwareFactory/issues/316))** may prepare read-only in parallel and run an independent pilot after M01 and the shared onboarding proof. It must preserve its own `>=95%` line / `>=95%` branch coverage or stronger gates, privacy, formal review, independent rollback, and separate authorization. It does not reorder M03–M05.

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

See [roadmap v2](docs/roadmap.md) for complete entry/exit gates and historical milestone mapping. `M02` speed work does not block `M01` autonomy or consumer pilots.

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
