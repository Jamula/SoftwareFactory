# SoftwareFactory Documentation Index

Complete index of all shipped guides under `docs/`, organized by domain. See also [Repository README](../README.md) · [Decentralized onboarding](onboarding.md) · [KPI & telemetry spec](kpi-metrics.md) · [Contributing](../CONTRIBUTING.md) · [Agent rules](../AGENTS.md) · [Security policy](../SECURITY.md).

## 1. Core architecture, roadmap, and standards

| Document | Audience | Purpose |
| --- | --- | --- |
| [Quickstart](quickstart.md) | Developers | Run the Node `26.13.1`, `.NET 11.0.101` MAF `1.28.0` GA, and `run.mjs` smoke/coverage suites locally |
| [Architecture](architecture.md) | Engineers | Module boundaries across `tools/engineering-factory/`, `tools/engineering-coordinator/`, `src/SoftwareFactory.Agents/`, and workflows |
| [Roadmap v2](roadmap.md) | Owners / contributors | `M01` foundations (`10/10` issues closed; live exit still `0/3` recorded cycles), `M02` `.NET 11` MAF speed, and `M03` Spellbook → `M04` FamilyTree → `M05` FamilyHub rollout. Open-issue status is in the [README project status](../README.md#project-status). |
| [Engineering standards](engineering-standards.md) | All contributors / operators | Mandatory `98%/95%` coverage, exact-head independent review, Squash Merge Queue gates, velocity SLOs, and Chronicle retrospective rules |
| [Delivery lifecycle](delivery-lifecycle.md) | Maintainers | End-to-end event-to-acceptance state machine from `gh-aw` ingress to verified `main` |
| [Copilot delivery protocol](copilot-delivery-instructions.md) | All repositories / owners | Portable issue-to-acceptance instructions for safe follow-through, blockers, and evidence |
| [60-day Copilot session retrospective](copilot-session-learnings.md) | Owners / maintainers | Scope, recurring PR/issue closure gaps, evidence, and cross-repository sharing guidance |
| [Policy guide](policy.md) | Security reviewers | Closed v1 policy schema, caller-supplied vs. verified provenance, and fail-closed decision rules |
| [Threat model](threat-model.md) | Security reviewers | Trust boundaries, privilege separation, and negative-path security invariants |
| [Operations](operations.md) | Operators | Unified CLI diagnostics, kill switches, anti-rogue circuit breakers, `$0` billing hard-stops, and rollback |

## 2. Outer orchestration, durable queue, and merge gates (`M01`)

| Document | Audience | Purpose |
| --- | --- | --- |
| [Workflow guide](workflows.md) | CI maintainers | Inventory of the current GitHub Actions / `gh-aw` workflows, solo-maintainer `Default-Branch-Ruleset` `28054442` (`0` native approvals; exact-head summary, checks, threads, coverage, no bypass, and Merge Queue retained), and poison-safe CI caching |
| [M01 rollout checkpoint](operations.md#m01-rollout-checkpoint-2026-12-22-utc) | Operators / owners | Installed writer, exact-ref rules, outer CI saturation, billing and identity evidence, and prerequisites still blocking the hosted proof and cohort |
| [GitHub Agentic Workflows (`gh-aw`) orchestration](gh-aw-orchestration.md) | Orchestration engineers | `github/gh-aw` (`v1.4.8`) `.md` → `.lock.yml` SHA-256 verification, `safe-outputs`, and `refs/heads/work-queue` non-force git-ref CAS |
| [GitHub-hosted Copilot pilot](github-hosted-copilot-pilot.md) | Operators / billing owners | `#105` provider-level `$0` overage hard-stops (`1 AI credit = $0.01`), native `copilot-swe-agent[bot]` / Cloud Automations smoke receipts |
| [Cloud Agent admission gate and unified CLI](cloud-agent-admission.md) | Orchestration engineers | `#7` fail-closed non-estimated AI-credit admission gate, `#194` universal GitHub-native issue claim lock (`#209` `337d25c`), worker ladder (`1→12`), and unified `run.mjs` CLI |
| [Native merge queue readiness and PR merge latency SLO](merge-queue-readiness.md) | Maintainers | `ALLGREEN` Squash Merge Queue readiness, `merge_group` check parity, and eligible-to-merge latency evaluation |
| [Protected squash simulation](shadow-protected-squash.md) | Engineers | Serialized expected-head squash state machine, GraphQL `enqueuePullRequest` builder, and post-merge `main` health gate |
| [Queue inspection](queue-inspection.md) | Operators | Read-only protected Merge Queue diagnostics and candidate ordering |
| [Queue reconciliation](queue-reconciliation.md) | Engineers | Read-only reconciliation of candidate PRs, required checks, and review states |
| [Shadow dispatch ledger](shadow-dispatch-ledger.md) | Engineers | Cross-run `work-queue-cas` binding, duplicate-dispatch prevention, and `$0` hard-stop reservation contract |
| [Shadow reconcile operations](shadow-reconcile-operations.md) | Operators | Default-off read-only metadata inventory and event-driven PR/issue reconciliation |
| [Shadow runtime](shadow-runtime.md) | Developers | Bounded unauthenticated public-metadata inventory and smoke adapter (`shadow-runtime.mjs`) |
| [M03 operational adapters](m03-operational-adapters.md) | Engineers | Historical M03 increment covering event-envelope normalization, pull signals, and shadow adapter boundaries |

## 3. Coordinator, `.NET 11` MAF inner workflows, Canvas, and connectors (`M02`)

| Document | Audience | Purpose |
| --- | --- | --- |
| [Microsoft Agent Framework (`.NET 11`) inner orchestration](maf-inner-orchestration.md) | `.NET` / AI engineers | `#14` / `#16` `.NET 11.0.101` + MAF `1.28.0` GA Pregel superstep workflows, `IntegrityVerifiedJsonCheckpointStore`, and wave-train cohort receipt |
| [Curated lessons & scoped repository memory](curated-lessons-memory.md) | Engineers | `#14` provenance-bound selective context loader (`curated-lessons.mjs`) and exploration/rework reduction gate |
| [Portable Engineering Coordinator](engineering-coordinator.md) | Engineers | Provider-neutral lane planner (`planner.mjs`), bounded TTL runner (`coordinator.mjs`), and closed project schema |
| [Coordinator event journal](coordinator-event-journal.md) | Engineers | Bounded 10,000-entry deduplicated local SQLite reconciliation journal (`event-journal.mjs`) |
| [Coordinator review provider](coordinator-review-provider.md) | Engineers | Atomic `repo:pr:head` Copilot review-request intent store and capacity-gated shadow review provider |
| [Chief-of-staff handoff validation](chief-of-staff.md) | Orchestration engineers | `#214` bounded offline handoff-reference evaluator (`#216`) verifying identity, freshness, and observations without treating session summaries as authority (durable hosted chief-of-staff execution planned/owner-gated in `#214`) |
| [Durable local shadow host](local-shadow-host.md) | Developers | Local SQLite-fenced shadow tick harness (`local-shadow-host.mjs`) for offline testing |
| [SoftwareFactory live board Canvas](factory-board-canvas.md) | Developers / operators | `#135` / `#203` (`#222` `b44def3`) read-only `.github/extensions/factory-board` live milestones, 6 contract-derived `#kpi-grid` KPI/SLO cards, issue activity, PR checks/reviews, and merge-queue status board |
| [Hosted Live Board dashboard](hosted-dashboard.md) | Operators / stakeholders | `#180` / `#203` (`#222` `b44def3`) zero-spend CSP-hardened static GitHub Pages bundle with `#kpi-grid` KPI/SLO cards for the SoftwareFactory Live Board |
| [MCP server and multi-agent isolation connector](mcp-multi-agent-connector.md) | Engineers | `#197` (`#215` `2ecfe18` / `#221` `3c193af`) read-only `stdio` + loopback Streamable HTTP MCP server & `.vscode/mcp.json` (external remote hosting planned/owner-gated) and `#136` (`M02.06 P2` deferred) external-gate isolation for Codex/Claude connectors |

## 4. KPIs, observability, Aspire `17.0.0`, CI acceleration, and Kaizen (`M01.02` / `M02`)

| Document | Audience | Purpose |
| --- | --- | --- |
| [KPI & decentralized telemetry specification](kpi-metrics.md) | All teams / org leads / operators | Front-door KPI & SLO dictionary, source-checked reusable receipt/output fields (`#225`/`#226`), repo-context usage attribution vs. account-level `$0` billing boundary, Live Board `#kpi-grid` cards (`#222`) & `stdio` / loopback HTTP MCP (`.vscode/mcp.json`, `#215`/`#221`), and offline vs. planned centralized Kaizen learning (`#213`/`#219`; `#205` live transport planned) |
| [Local development and observability](local-development.md) | Developers / operators | Aspire `17.0.0` AppHost (`apphost.cs`), loopback OTLP traces/metrics/logs, and zero-Python verification |
| [Local Aspire synthetic smoke](aspire-synthetic-smoke.md) | Developers | Step-by-step local Aspire AppHost launch, `STOPPED` + `LOCAL_SDK_SHUTDOWN_COMPLETE` markers, and clean stop |
| [Local telemetry acceptance](aspire-telemetry-acceptance.md) | Platform engineers | `#17` / `#118` Linux ZIP export, Windows HTTPS API readback, and `Run`-mode SQLite metric persistence verification |
| [Aspire consumer reference](aspire-consumer-reference.md) | Consumer owners | Reference pattern for isolated consumer AppHost/OTLP adoption without cross-repo secrets or remote collectors |
| [Optional workstation compatibility](workstation-compatibility.md) | Developers | `#66` (`M02.05 P2` non-blocking) offline workstation preflight and OS-neutral verification |
| [Anti-rogue causal audit, AI-credit scorecard, and Kaizen loop](anti-rogue-and-optimistic-improvement.md) | Owners / security / operators | `#9` 9-link W3C `traceparent` audit, `#195` policy reviewer allowlists (`#220` `e4f9701`), `#18` AI-credit scorecard, `#205` offline cross-consumer quarantine (`#213`/`#219`; live transport planned), and `#137` bounded `>=5`-outcome Kaizen improvement/rollback loop |
| [Consolidated CI migration](ci-consolidation.md) | CI maintainers | `#15` poison-safe exact-lockfile `~/.npm` + `NuGet` + `Aspire.Cli 17.0.0` caching and deduplicated check topology |
| [Change-aware validation](change-aware-validation.md) | Engineers | `#15` subsystem contract-graph fast-feedback planning without weakening full required merge gates |
| [Engineering velocity program](engineering-velocity.md) | All contributors | Measured bottleneck register, review-batching protocol, and prioritized speed experiments |
| [Engineering metric contract](engineering-metric-contract.md) | Maintainers / analysts | Canonical definitions for dispatch, CI, review, Merge Queue, and accepted-outcome metrics |
| [Stage latency decomposition](stage-latency.md) | Analysts / operators | `#9` / `#18` non-overlapping stage latency decomposition and hosted execution receipts |
| [Validation timing baseline](validation-timing-baseline.md) | CI maintainers | Cold/warm CI timing baselines and stage instrumentation |
| [Historical GitHub timing proxies](historical-github-proxies.md) | Analysts | Pre-autonomy historical GitHub PR/check timing proxy dataset and caveats |
| [Verified outcome reporting](verified-outcome-reporting.md) | Owners / maintainers | Cohort reporting rules (`>=5` comparable accepted units), censored-work disclosure, and zero-fabrication policy |

## 5. Decentralized repository onboarding (`M03`–`M05` & opt-in repos)

| Document | Audience | Purpose |
| --- | --- | --- |
| [Decentralized repository onboarding guide](onboarding.md) | Repository owners / adopting teams | Front-door 7-step lifecycle (shipped vs. planned): portable `softwarefactory-onboard` package (`#212`), universal claim lock (`#209`), reusable workflows & reviewer allowlists (`#208`/`#220`), policy-driven Automode (`#225`), optional callers/local MCP (`#226`), solo-maintainer owner-attested control-plane policy, durable `"go"` gate, Live Board `#kpi-grid` (`#222`) and disabled local chat shell (`#276`), `1`-commit rollback, and exact `#196` live-evidence blockers |
| [Consumer onboarding reference](consumer-onboarding.md) | Repository owners / maintainers | `#13` 3-stage onboarding rubric (`Discovery <=5 min` → `Stage 1 Shadow PR <=15 min` → `Stage 2 @copilot Merge`), public/private matrix, and `M03` Spellbook / `M04` FamilyTree / `M05` FamilyHub pilot gates |
| [Consumer adoption contract](consumer-adoption-contract.md) | Security / consumer leads | Version-1 onboarding package verification, dual 40-hex SHA pins (`consumer-shadow-tests.yml`), 6 shadow denials, and `1`-commit independent rollback |

Reusable caller example: [`consumer-shadow-tests.yml`](consumer-shadow-tests.yml).

## Architecture, sequence, and data flow diagrams

### Static SVG diagrams (`images/`)

- [GitHub-hosted orchestration architecture (`v2`)](images/github-orchestration-v2.svg)
- [Milestone dependencies (`M01`–`M05`)](images/milestone-dependencies-v2.svg)
- [Shared engine and isolated consumer boundaries](images/architecture.svg)
- [Issue-to-merge delivery lifecycle](images/lifecycle.svg)

### Mobile-compatible SVG diagrams across the documentation suite (`images/diagrams/*.svg`)

All `32` architecture, sequence, state-machine, and data-flow diagrams across `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `agents/engineering-coordinator.md`, and `docs/*.md` are rendered deterministically via `node scripts/render-doc-diagrams.mjs` (verified with `node scripts/render-doc-diagrams.mjs --check`) into self-contained, opaque high-contrast `.svg` assets so every diagram renders natively on GitHub Mobile (iOS/Android), mobile browsers, desktop `github.com`, and IDE previews without client-side Mermaid JS.

| Diagram type | Where to view |
| --- | --- |
| **System & module architecture diagrams** | [Repository README](../README.md), [Architecture](architecture.md), [Workflow guide](workflows.md), [Operations](operations.md), [Consumer onboarding](consumer-onboarding.md), [Local development](local-development.md) |
| **End-to-end sequence diagrams** | [Repository README](../README.md), [Architecture](architecture.md), [Delivery lifecycle](delivery-lifecycle.md), [Workflow guide](workflows.md), [Operations](operations.md), [Consumer onboarding](consumer-onboarding.md), [Consumer adoption contract](consumer-adoption-contract.md), [Contributing](../CONTRIBUTING.md), [Local development](local-development.md), [Aspire consumer reference](aspire-consumer-reference.md) |
| **Data flow & trust-boundary diagrams** | [Repository README](../README.md), [Architecture](architecture.md), [Delivery lifecycle](delivery-lifecycle.md), [Workflow guide](workflows.md), [Operations](operations.md), [Consumer onboarding](consumer-onboarding.md), [Consumer adoption contract](consumer-adoption-contract.md), [Engineering standards](engineering-standards.md), [Local development](local-development.md), [Quickstart](quickstart.md), [Security policy](../SECURITY.md), [Contributing](../CONTRIBUTING.md) |

### Documentation map overview

![Documentation map overview connecting README.md and quickstart.md through architecture.md and roadmap.md to five domain guide tracks](images/diagrams/docs-map-overview.svg)
