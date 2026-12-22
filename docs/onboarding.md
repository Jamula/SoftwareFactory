# Decentralized Repository Onboarding Guide

SoftwareFactory is an **independent-repository, cumulative-learning engineering pattern** orchestrated natively on GitHub:

- Every onboarded consumer installs the separate [standard issue-intake caller](consumer-onboarding.md#standard-issue-intake-for-every-onboarded-repository) for milestone routing and readiness labels; the existing two-file shadow onboarding scorecard remains unchanged.
- **Independent repositories (owned & executed in-repo):** Every adopting repository maintains its **own caller workflows, immutable version pins, policies, approvals (`"go"` gate), backlog, Live Dashboard, logical budget limits, and `1`-commit rollback**, executing inside that repository's own GitHub context rather than as a `Jamula/SoftwareFactory` project run.
- **Centralized, cumulative learnings (*target goal — planned across repos*):** De-identified, sanitized KPI, bottleneck, and engineering-pattern learnings are intended to accumulate centrally in `Jamula/SoftwareFactory` so verified improvements compound across projects and flow back out via consumer-selected immutable SHA upgrades—without centralizing code, prompts, prose, credentials, or private domain data.

> **Activation, telemetry & governance boundary:** This documentation is **neither live activation nor telemetry authorization**. Offline planning and disabled-at-rest shadow verification never grant live dispatch, merge, deployment, or cross-repository telemetry export authority. Live consumer execution requires verified `M01` ([#10](https://github.com/Jamula/SoftwareFactory/issues/10)) Customer One exit receipts, explicit repository-scoped owner `"go"` authorization (`ownerAuthorized: true`), verified `$0` overage hard-stops ([#105](https://github.com/Jamula/SoftwareFactory/issues/105)), and every repository-specific security, coverage, review, freeze, and release gate. Cross-repository telemetry sharing requires separate explicit owner approval. For low-level verifier schemas and denial reason codes, see [consumer onboarding reference](consumer-onboarding.md) and [consumer adoption contract](consumer-adoption-contract.md).

**Read-only governance snapshot (2026-12-16):** These are historical observations, not current-state evidence or authorization. At that observation, SoftwareFactory `main` was `15196c3a8f44df36cba9c297d2d1de848a831eb8` ([#276](https://github.com/Jamula/SoftwareFactory/pull/276)). The observed `Default-Branch-Ruleset` `28054442` used the **solo-maintainer policy recorded at that time**: `required_approving_review_count: 0` because no second maintainer existed, while the exact-head Copilot summary still had to be dispositioned `clear`. The observed ruleset required resolved review threads, dismissed stale reviews on push, required `build-test`, `upload-coverage-javascript`, and `windows-aspire-runtime` with strict required-check matching, enforced `>=98%` coverage with zero permitted coverage drop, permitted no bypass actors, and routed protected squash merges through the Native Merge Queue (`ALLGREEN`, 60-minute check-response timeout, five build/merge entries). The observed Copilot `review_on_push: false` meant the summary was not continuously refreshed; a Copilot summary is never a human `APPROVED` review. This repository-scoped API observation did not establish organization-level policy; the token used then could not read organization ruleset `16162572`. Before any policy-dependent operation, operators must reverify effective repository and organization policy and independent review of the exact candidate head, preserving every stricter local gate.

The same historical snapshot recorded repository variables `FACTORY_GHAW_ENABLED=true` and `FACTORY_AUTOMODE_ENABLED=true`; their current values have not been reverified here. Its implementation notes recorded the outer orchestrator's modes as `shadow` / `smoke` / `verify-lock` and described Automode's separate `apply-queue-actions` job as follows: it can optionally update a branch and enqueue an eligible pull request after exact-head policy evaluation, but it has no dequeue path. Neither variable activates a consumer or authorizes a protected control-plane write. Protected `.github/workflows`, workflow lock files, rulesets, policy, gates, evaluators, kill switches, and other control-plane paths remain owner-attested/manual and fail closed. The M01 readiness receipt recorded at that time was `accepted: false` with `0 / 3` live unattended cycles. Variable state, workflow registration, queue actions, synthetic tests, and a GitHub-hosted run context are not live-autonomy, billing, capacity, or acceptance proof.

The Sandbox budget reported at that time (`$1` with `prevent_further_usage: false`) was **not a hard stop**; that snapshot did not independently retrieve billing settings and does not establish current billing state. Billing settings and included capacity must be verified for every relevant meter before admission; unknown or estimated evidence blocks execution.

**Read-only governance observation (2026-12-22 UTC):** At SoftwareFactory `main` `50af4ac99e087ad3fbaeaeded1ff49a2116364b6`, repository ruleset `28054442` remained active with zero required approving reviews, resolved threads, stale-review dismissal, the three named strict checks, `98%` minimum coverage and zero permitted drop, no bypass actors, and the `ALLGREEN` Squash Merge Queue. Unlike the 2026-12-16 snapshot, its Copilot `review_on_push` was **`true`**. The effective branch-rules API also reported organization ruleset `16162572` with zero required approving reviews and `review_on_push: true`; this is not a substitute for rechecking all effective policy. Both repository variables above were observed as `true`. These point-in-time observations neither grant authorization nor replace exact-head review, consumer-specific gates, or fresh billing evidence.

The later [M01 rollout checkpoint](operations.md#m01-rollout-checkpoint-2026-12-22-utc)
records the SoftwareFactory-only queue-writer App, exact-ref rules and pending
hosted proof. Those controls don't apply to consumer repositories or change
their onboarding order. The first-repository M01 gate remains `accepted: false`
with `0 / 3` unattended cycles; offline preparation is not activation.

**Policy target vs. observed configuration:** The [workflow guide](workflows.md#effective-main-rulesets-vs-exact-head-merge-gates) reports `review_on_push: false` from its December 16 snapshot; it is not current enforcement evidence. The [engineering standards](engineering-standards.md#mandatory-quality-and-acceptance-gates) prescribe `false` as the SoftwareFactory policy target. The observed `true` is unresolved drift for the owner to reconcile, not a policy change or permission to change settings. Neither value waives independent exact-head review or disposition of inline and summary-only findings.

![Shared versioned SoftwareFactory core and isolated consumer repository boundaries](images/architecture.svg)

### Reconciled `#225` / `#226` evidence

| Merged evidence | What it proves | What it does not prove |
| --- | --- | --- |
| [#225](https://github.com/Jamula/SoftwareFactory/pull/225), merge commit `54c0273a15823fe80ce9b5037cc898e5d0977059` | Policy-driven Automode parameterization and repository-policy dogfooding are implemented and covered by merged deterministic tests. | No consumer live dispatch, Merge Queue admission, hosted write-job operation, or unattended autonomy. Protected control-plane changes still require manual owner attestation and fail closed. |
| [#226](https://github.com/Jamula/SoftwareFactory/pull/226), merge commit `fe21aeaad7f079512328e27e384b4509033da2a9` | The onboarding package can generate optional disabled-at-rest reusable callers, local MCP configuration, and expired-lease triage contracts. | No real target-repository walkthrough, hosted KPI artifact, live consumer enrollment, cross-repository export, or live-autonomy acceptance. |
| [#272](https://github.com/Jamula/SoftwareFactory/pull/272), merge commit `237e8b1d84b96b5a82675214c587475ab23c8811` | Owner-authorized Stage 0/1 collectors can emit deterministic disabled-at-rest evidence and reject missing owner authorization. | It does not establish an accepted real target walkthrough; `LIVE_HOSTED_CONSUMER_RECEIPT_REQUIRED` / `LIVE_GO_TRANSITION_UNIMPLEMENTED` remain blockers. |
| [#273](https://github.com/Jamula/SoftwareFactory/pull/273), merge commit `a7f2fa1b11012972231a6ccd036a43456e3fb559` | Loopback Streamable HTTP client E2E, tool discovery, identity rejection, and offline owner gates are deterministically tested. | No external MCP host, authenticated live provider call, or target-repository walkthrough is proved. |
| [#274](https://github.com/Jamula/SoftwareFactory/pull/274), merge commit `8f89ebd89b90d34d3745d58b29436214efa5a8de` / [#275](https://github.com/Jamula/SoftwareFactory/pull/275), merge commit `15af37443a50d2d951cd52b7cabd50d90bbd95a8` | Offline cross-consumer quarantine and Board receipt/provenance continuity fail closed on inconsistent, stale, or partial evidence. | These changes do not establish live receipt transport or an active consumer KPI receipt. |
| [#276](https://github.com/Jamula/SoftwareFactory/pull/276), merge commit `15196c3a8f44df36cba9c297d2d1de848a831eb8` | A disabled-by-default, in-memory Local Canvas chat shell is shipped behind host and fresh-budget gates. | No Pages UI, provider, credential, persistence, prompt telemetry, write action, dispatch, merge, or live provider acceptance. |

---

## 1. End-to-End Target Onboarding & Continuous-Learning Lifecycle (Shipped vs. Planned)

SoftwareFactory is designed around a **7-step repository-context lifecycle** (illustrated using `Jamula/Spellbook` as Pilot #1). Every step below explicitly distinguishes **shipped code on `main`** from **planned capabilities or current operational blockers**—unimplemented stages are **Planned**, not active today:

| Step | Target Repository Experience (e.g., `Jamula/Spellbook`) | Current Status on `main` | Authoritative Evidence & Open Dependencies |
| --- | --- | --- | --- |
| **1. Repo-context agent session** | AI agent session runs directly inside the target repository's own checkout/context (never via a central multi-repo admin bot) | **Partial — portable package shipped ([#212](https://github.com/Jamula/SoftwareFactory/pull/212) `a1f9d77`, [#226](https://github.com/Jamula/SoftwareFactory/pull/226) `fe21aea`); accepted real walkthrough unverified** | Use [Path A](../.github/skills/softwarefactory-onboard/SKILL.md#execution-paths--zero-copy-runtime-boundary) for the full evaluator suite from a verified checkout, or Path B for read-only planning and optional success evaluation through operator-enrolled local MCP. Stop if the required runtime is unavailable; a deterministic plan is not an accepted real repository-context walkthrough. |
| **2. Issue, milestone & gate discovery** | Inspects the repo's live GitHub Issues, milestones, open PRs, branch rulesets, required status checks, and coverage gates (`0` mutations, `$0` spend) | **Partial — Portable Discovery, Universal Claim Lock & Loopback MCP Shipped (`#212`, `#209`, `#215`/`#221`); External Remote MCP Planned ([#197](https://github.com/Jamula/SoftwareFactory/issues/197))** | **Shipped:** `softwarefactory-onboard` Stage 0 discovery (`#212` `a1f9d77`), `buildReadOnlyOnboardingPlan` / `planConsumerBootstrap` (`consumer-onboarding.mjs`), universal GitHub-native issue claim lock (`evaluateUniversalIssueClaim`, `reconcileAutonomousIssueTrigger`, `claimAutonomousIssueLease`, `buildIssueClaimStampPayload` in [#209](https://github.com/Jamula/SoftwareFactory/pull/209) `337d25c`; [#194](https://github.com/Jamula/SoftwareFactory/issues/194) closed with hosted contention/reclamation evidence), `fetchFactoryBoardSnapshot` (`factory-board.mjs`), and local `stdio` + loopback `127.0.0.1:3847/mcp` Streamable HTTP MCP + `.vscode/mcp.json` ([#215](https://github.com/Jamula/SoftwareFactory/pull/215) `2ecfe18`, plan-bound & HTTP-hardened in [#221](https://github.com/Jamula/SoftwareFactory/pull/221) `3c193af`). **Planned:** external remote MCP hosting (`#197`, `remoteHostingAccepted: false`) and any consumer-specific live dispatch transition. The #194 proofs do not establish end-to-end M01 autonomy. |
| **3. Collaborative prioritization, value milestones & selection** | Choose à-la-carte components and prioritize GitHub Issues with the owner. | **Partial — evaluators shipped; forecast ledger and remote hosting remain open** | `#212` provides backlog and value-milestone evaluators. `#226` `fe21aea` adds three reusable callers and local MCP configuration; expired leases require fenced recovery. Forecasts remain uncalibrated without the durable ledger ([#211](https://github.com/Jamula/SoftwareFactory/issues/211)). |
| **4. Disabled-at-rest workflow installation** | Plan reviewed SHA-pinned callers and a disabled policy in the consumer repository. | **Partial — caller generator and policy-driven evaluator shipped** | `#225` `54c0273` parameterizes Automode and dogfoods repository policy; `#226` `fe21aea` generates optional dispatch-only, disabled reusable callers. The outer consumer issue-dispatch workflow and consumer Pages deployment remain unimplemented. A disabled policy does not disable a PR-triggered workflow. |
| **5. Durable scoped owner `"go"` gate** | Owner approval is necessary but never sufficient for live dispatch or merge. | **Partial — offline guards and chief-of-staff contract shipped; live activation blocked** | `evaluateConsumerGoApproval` fails closed with `LIVE_GO_TRANSITION_UNIMPLEMENTED`. `#223` `cb80c20` adds offline chief-of-staff handoff and coordination contracts, not hosted durable execution. Independent human review, protected consumer policy, verified billing hard-stops and all local gates remain prerequisites. |
| **6. Per-repository Live Dashboard** | Target repository gets its own `$0.00` Live Board (`https://<owner>.github.io/<repo>/` + local Copilot Canvas) tracking its milestones, prioritized issues, PRs, and KPIs | **Partial — Engine, `#kpi-grid` KPI Cards, Bundle Workflow & Disabled Local Chat Shell Shipped (`#208`, `#217`, [#222](https://github.com/Jamula/SoftwareFactory/pull/222) `b44def3`, [#276](https://github.com/Jamula/SoftwareFactory/pull/276) `15196c3`); Consumer Pages Deploy & Provider-Backed Chat Planned ([#195](https://github.com/Jamula/SoftwareFactory/issues/195), [#202](https://github.com/Jamula/SoftwareFactory/issues/202))** | **Shipped:** `factory-board.mjs` (`#217` collapsed drawers, `7d` default filter, consumer-native milestones, uncalibrated proxy `PT` `ETA`; `#222` `b44def3` / [#203](https://github.com/Jamula/SoftwareFactory/issues/203) 6 single-repository `#kpi-grid` KPI/SLO cards + collision-safe milestone slugs, live on `Jamula/SoftwareFactory` Pages) + read-only `reusable-board-pages.yml` bundle builder (`#208`, zero `pages: write`) + disabled-by-default in-memory Local Canvas chat shell (`#276`, no provider, credential, persistence, Pages endpoint, or write capability). **Planned:** separate owner-authorized consumer Pages deployment job and provider-backed board chat (`#202`). |
| **7. Sanitized telemetry & Kaizen learning** | Separately approved, sanitized KPI/stage-latency receipts feed SoftwareFactory's Kaizen loop so verified engine improvements propagate back via consumer-reviewed 40-hex SHA upgrades | **Partial — Offline Quarantine, Consent & Hardening Shipped (`#208`, `#212`, `#213`, [#219](https://github.com/Jamula/SoftwareFactory/pull/219) `19b0e24`); Live Cross-Repo Transport Planned/Blocked ([#205](https://github.com/Jamula/SoftwareFactory/issues/205))** | **Shipped:** caller-local `reusable-kpi-telemetry.yml` (`#208`), `evaluateCrossRepoLearningConsent` (`#212` `a1f9d77`, default-off, revocable, non-controlling), and offline `verifyConsumerTelemetryConsent`, `verifyAndQuarantineConsumerReceipts`, and `aggregateCrossConsumerFactoryLearning` (`#213` `cd2b36d` + `#219` `19b0e24` raw stage-latency consent guard `CATEGORY_NOT_CONSENTED` & `NO_RECURRING_CROSS_CONSUMER_BOTTLENECKS`; `advisoryOnly: true`, `consumerPolicyMutation: false`, `transportStatus: "OFFLINE_SYNTHETIC_ONLY"`). **Planned / Blocked (`#205` open):** live cross-repo receipt transport (`liveExport: false` today; separate owner approval required). |

---

## 2. Ownership, Pinning, Billing Attribution & Cumulative-Learning Boundaries

1. **Independent consumer ownership of workflows, policies, approvals & rollback:**
   - All caller workflows (`.github/workflows/*.yml`), repository policies (`.github/softwarefactory-policy.json`), branch rulesets, owner `"go"` approvals, logical credit/concurrency budgets, and `1`-commit rollback decisions are **owned and maintained inside the consumer repository** by its maintainers (`competingBacklogsCreated === 0`, `mandatoryExternalServices === 0`).
   - GitHub Issues, pull requests, rulesets, and Merge Queue inside the target repository remain the **sole authoritative backlog and merge authority**; repository names never grant authorization (`repositoryId` + explicit `ownerAuthorized: true` required).
   - A consumer with one maintainer may adopt this same zero-required-native-approval model, but stricter consumer gates remain authoritative: formal `APPROVED`, CODEOWNERS, security, coverage, migration-freeze, release, and stricter review requirements are never weakened by SoftwareFactory's solo-maintainer setting.
2. **Independent shared-workflow pinning & technical availability dependency:**
   - Consumer maintainers may call shared `Jamula/SoftwareFactory` `workflow_call` definitions from their repo-owned caller workflows and **independently choose, review, hold, upgrade, or revert their immutable 40-lowercase-hex commit SHA pin** (`@main` and `@v1.0.0` fail closed; `verifyWorkflowPin` validates `shadow-tests.yml@<40-hex-sha>` + its internal `checkoutRef`, whereas callers of `reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, and `reusable-board-pages.yml` must pin and update **both** `uses: ...@<40-hex-sha>` and `with.factory_ref: <40-hex-sha>` together so the evaluator checkout never lags on an older commit).
   - **Technical dependency disclosure:** A repo-owned caller referencing `Jamula/SoftwareFactory` retains a runtime workflow-resolution dependency on that upstream commit (`upstreamAvailabilityDependency: true`). Read-only reusable workflows and policy reviewer allowlists are on `main`; policy-driven Automode parameterization shipped in [#225](https://github.com/Jamula/SoftwareFactory/pull/225) `54c0273`. A consumer outer issue-dispatch workflow remains planned.
3. **Stronger local gates always win:**
   - The shared consumer floor is `>= 95%` source-line and `>= 90%` branch coverage per executable component and overall (`SoftwareFactory` itself enforces `>= 98%` / `>= 95%`).
   - Any stricter local coverage floor, required check producer (`appId`), concurrency cap (`maxActive <= maxConcurrency`), strict base-freshness rule, migration-freeze gate (`migrationFreezeClear`), or formal exact-head `APPROVED` review rule is preserved intact; lowering any local gate fails closed (`LOCAL_GATE_WEAKENED`).
4. **Execution context vs. verified per-meter attribution (`#205`) vs. billed account (`$0` unapproved spend):**
   - **Execution context:** Workflows, Actions jobs, and `@copilot` tasks execute **in the context of the consumer repository where the workflow runs** (never inside `Jamula/SoftwareFactory` `1471342715`), using repository-isolated credentials (`scope: "repo-read-only-shadow"`, `sharedAdminToken: false`, zero personal PATs).
   - **Verified per-product usage attribution (do not infer from workflow context alone):** Repository-level attribution across Actions runner minutes/storage, Cloud Sandboxes, AI Credits, and Copilot Premium Requests is a **desired contract verified per meter** (official GitHub product evidence tracked in [#205](https://github.com/Jamula/SoftwareFactory/issues/205))—not an established GitHub billing fact guaranteed across every meter merely by running in a repository's context (for example, Copilot Cloud Sandboxes and AI Credits pool at the owning account/org/cost-center without native per-repo AI billing lines unless provider-evidenced; `evaluateConsumerGoApproval` in `#212` `a1f9d77` rejects false platform repo-billing claims with `UNVERIFIED_PLATFORM_REPO_BILLING_CLAIM`, while `evaluateAutonomousCloudAgentAdmission` in `#209` `337d25c` binds `billingEntitlement.attributedRepositoryId === repositoryId`). Whenever verified per-repository meter evidence is unavailable or estimated, evaluators (`telemetry.mjs`, `outcome-measurement.mjs`, `ai-credit-scorecard.mjs`, `cloud-agent-admission.mjs`) keep attribution `null`/`unknown` (never `0`).
   - **Billed account & soft vs. hard caps:** GitHub meters included entitlements and enforces `$0` paid-overage spending limits (`paidOverageAllowed: false`, [#105](https://github.com/Jamula/SoftwareFactory/issues/105)) at the **consumer repository's owning GitHub user/organization account (or verified enterprise cost-center) level** (`billedAccountIsolated: false` when repos share an account), while `policy.creditLimit` and `policy.maxActive` act as repo-maintained logical soft caps (`AI_CREDIT_ANOMALY`).
5. **Centralized, cumulative learnings (*target goal — offline evaluators shipped in `#212`/`#213`/`#219`; live cross-repo transport planned/blocked in [#205](https://github.com/Jamula/SoftwareFactory/issues/205)*):**
   - While execution and governance stay independent per repository, sanitized KPI, bottleneck, and de-identified pattern learnings are designed to accumulate centrally in `Jamula/SoftwareFactory` (`optimistic-improver.mjs`, `curated-lessons.mjs`) behind separate default-off owner consent (`evaluateCrossRepoLearningConsent` in `#212` `a1f9d77`, `verifyConsumerTelemetryConsent`, `verifyAndQuarantineConsumerReceipts`, and `aggregateCrossConsumerFactoryLearning` shipped offline in `#213` `cd2b36d` / `#219` `19b0e24`; live cross-repository receipt transport remains **Planned / Blocked (`#205`)** with `liveExport: false`).

---

## 3. À-la-Carte Component Menu (Shipped vs. Planned)

Repositories adopt only the surfaces they need. The table below distinguishes **shipped, verified interfaces on `main`** from **planned capabilities** currently tracked in open issues—do not wire unmerged workflows or speculative inputs before their interfaces and commit SHAs land on `main`.

| Capability | Status on `main` | Authoritative Surface / Tracking Issue | Isolation & Zero-Copy Contract |
| --- | --- | --- | --- |
| **Synthetic shadow replay (`workflow_call`)** | **Shipped (`v1`)** | `.github/workflows/shadow-tests.yml` (`CONSUMER_COMPONENT_CATALOG`: `shadow-replay-workflow`) | Thin caller with `permissions: contents: read` and `persist-credentials: false`; dual 40-hex SHA verified by `verifyWorkflowPin` |
| **Read-only reusable Automode, KPI telemetry & Live Board bundle workflows (`workflow_call`) & policy reviewer allowlists** | **Shipped (`#208`, `#220`, `#225`)** | `.github/workflows/reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, `reusable-board-pages.yml`, `anti-rogue-audit.mjs` and `automode-enqueuer.mjs` | Reusable workflows default to `enabled: false`, have no write scopes, and require matching immutable `uses:` and `factory_ref` pins. Policy-driven Automode shipped in `#225`; consumer Pages deployment remains separate and owner-gated. |
| **Portable `softwarefactory-onboard` skill, custom agent, prompt & onboarding gates** | **Shipped (`#212` `a1f9d77`, `#226` `fe21aea`; [#193](https://github.com/Jamula/SoftwareFactory/issues/193) remains open)** | `.github/skills/softwarefactory-onboard/SKILL.md`, `.github/agents/softwarefactory-onboard.agent.md`, `.github/prompts/softwarefactory-onboard.prompt.md`, `tools/engineering-factory/consumer-onboarding.mjs` | Read-only Stage 0; Path A validates the full suite, Path B only discovery and optional success. `#226` supports three optional reusable callers and local MCP config. The old pre-`#195` pin fails closed for those callers; external remote MCP hosting remains unapproved. |
| **Universal GitHub-native issue claim lock & symmetric claim stamping** | **Shipped — [#194](https://github.com/Jamula/SoftwareFactory/issues/194) closed with hosted contention and expired-lease reclamation proof (`#209` `337d25c`)** | `tools/engineering-coordinator/work-queue-cas.mjs`, `tools/engineering-factory/issue-event.mjs`, `tools/engineering-factory/cloud-agent-admission.mjs` (`evaluateUniversalIssueClaim`, `reconcileAutonomousIssueTrigger`, `evaluateAutonomousCloudAgentAdmission`, `buildIssueClaimStampPayload`, `validateOnboardingConsent`) | Rejects `ISSUE_ALREADY_ASSIGNED`, `ISSUE_CLAIM_LABEL_ACTIVE` (`in-progress`/`claimed`/`agent-working`), `ACTIVE_LINKED_PR_EXISTS`, and repo-local `refs/heads/work-queue` CAS conflicts; enforces human `"go"` consent (`STAGE_2_AUTONOMOUS_ACCEPTED`) & fenced expired bot-lease reclamation. The component proof is not M01 live-autonomy acceptance. |
| **Deterministic gate evaluator (`core.mjs`)** | **Shipped (`v1`)** | `tools/engineering-factory/core.mjs` (`evaluate`, `validPolicy`; MCP tool `evaluate_gate_status`) | Pure snapshot evaluation (`shadow: true`, `externalMergeAuthorityOnly: true`); rejects `COMMENTED` bot approvals on consumers |
| **Read-only `stdio` + loopback Streamable HTTP MCP server (`8` tools) & `.vscode/mcp.json`** | **Shipped (`#215` `2ecfe18` / `#221` `3c193af`; external remote hosting [#197](https://github.com/Jamula/SoftwareFactory/issues/197) open)** | `bin/softwarefactory-mcp.mjs --transport stdio|http`, `.vscode/mcp.json` (`softwarefactory` + `softwarefactory-http`), `tools/engineering-factory/mcp-agent-connector.mjs`, `apphost.cs` `softwarefactory-mcp-http` | `stdio` default + loopback `127.0.0.1:3847/mcp` (`loopbackOnly: true`, `remoteHostingAccepted: false`, `<= 64 KiB`, `readOnlyHint: true`, plan-bound `build_consumer_onboarding_plan` -> `PLAN_SUCCESS_SELECTION_MISMATCH`); external remote hosting requires separate owner approval |
| **Isolated Aspire `17.0.0` / loopback OTLP pattern** | **Shipped (reference)** | [Aspire consumer reference](aspire-consumer-reference.md) | Authenticated loopback (`127.0.0.1` / `[::1]`) OTLP only; zero cross-repo secrets or remote telemetry collectors |

---

## 4. 3-Stage Onboarding, Durable Owner `"Go"` Gate & Per-Repo Dashboard

Onboarding separates read-only repo-context discovery (`Stage 0`) and disabled-at-rest wiring (`Stage 1`) from durable owner `"go"` approval and unattended autonomous delivery (`Stage 2`), scored deterministically by `evaluateConsumerOnboardingSuccess(input)` in `tools/engineering-factory/consumer-onboarding.mjs`.

![Three-stage consumer onboarding and independent 1-commit rollback sequence diagram](images/diagrams/consumer-onboarding-3stage-sequence.svg)

### Stage 0 — Read-Only Discovery & Dry-Run Plan (`<= 5 min`, `$0` spend)

`buildReadOnlyOnboardingPlan(discoveryInput)` synthesizes a conflict-checked onboarding plan from **`<= 5` user settings** (`MANDATORY_ONBOARDING_SETTINGS` + optional override; `> 5` mandatory inputs fail closed with `MANDATORY_SETTINGS_LIMIT_EXCEEDED`):

1. `repository`: Target `owner/repo` slug (never `Jamula/SoftwareFactory`).
2. `repositoryId`: Authoritative positive integer GitHub repository ID (never `1471342715`).
3. `pinnedFactorySha`: Reviewed 40-lowercase-hex commit SHA for `shadow-tests.yml`. The current published optional reusable-caller pin is `d30aa69e2d1df56b6ea56ac4489df0e75bad7e4f` (`PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA`); the previous pin `e4f970140a047d2231da93d0417f4841b87ea589` remains cataloged for compatible one-commit rollback. Both support the same validated optional callers and, like legacy `shadow-tests.yml`-only pin `afc3d223f287b029db32672908097efc67a259c9`, bind internal evaluator `checkoutRef` `1208481843e73d1d2506085c654e84255303541d`. The legacy pin predates optional reusable callers and fails `COMPONENT_CONTRACT_UNAVAILABLE` for them. Uncataloged baseline workflow pins require matching `observedCheckoutRef` and `pinnedCheckoutSha` evidence or fail closed; this evidence does not establish optional-caller availability, which requires positive catalog membership or fails `COMPONENT_CONTRACT_UNAVAILABLE`. Consumers retain their reviewed pins and all local gates; upgrades remain consumer-reviewed, not automatic.
4. `stackProfile`: One of `ONBOARDING_STACK_PROFILES` (`baseline-95-90`, `ios-webkit-97-90`, `web-genealogy-95-90`, or `strict-up-to-date-migration-gated`).
5. `stricterCoverageThresholds` *(optional 5th setting)*: `{ line, branch }` raising local coverage above the profile/discovered floor.

![Discovery-to-scorecard onboarding data flow diagram](images/diagrams/consumer-onboarding-discovery-dataflow.svg)

Run the shipped read-only planner locally against synthetic repository metadata (for example, the `ios-webkit-97-90` profile modeling `Jamula/Spellbook`'s stricter gates without live GitHub mutations):

```js
import { buildReadOnlyOnboardingPlan } from './tools/engineering-factory/consumer-onboarding.mjs';

const plan = buildReadOnlyOnboardingPlan({
  mode: 'existing-repository',
  repository: 'example/spellbook',
  repositoryId: 900202,
  pinnedFactorySha: 'd30aa69e2d1df56b6ea56ac4489df0e75bad7e4f',
  stackProfile: 'ios-webkit-97-90',
  stricterCoverageThresholds: { line: 98, branch: 92 },
  discoveredRepository: {
    defaultBranch: 'main',
    mergeMethod: 'squash',
    checks: [
      { name: 'fictional-webkit-gate', appId: 34567 },
      { name: 'fictional-ios-gate', appId: 34568 }
    ],
    reviewers: ['synthetic-spellbook-reviewer'],
    owners: [
      { prefix: 'ios/', owner: 'synthetic-ios-owner' },
      { prefix: 'src/', owner: 'synthetic-spellbook-owner' }
    ],
    coverage: { line: 97, branch: 90 },
    maxConcurrency: 2,
    existingFiles: ['.github/workflows/ios-ci.yml', 'src/bridge.ts']
  }
});
// Returns valid: true, reason: 'READ_ONLY_ONBOARDING_PLAN_READY', liveMutations: 0,
// incrementalSpendUsd: 0, and plannedFiles (.github/workflows/softwarefactory-shadow-replay.yml
// + .github/softwarefactory-policy.json)
```

> **Repo-context discovery and MCP execution:** Invoke the `softwarefactory-onboard` skill, agent, or prompt for read-only discovery and owner-selected components. `#226` supports optional reusable callers and local MCP config, not external MCP hosting. Use **Path A** (a clean verified evaluator checkout) for the full suite, including standalone milestone and `"go"` checks; **Path B** (operator-enrolled local MCP) covers discovery, embedded backlog/consent checks and optional Stage 1/2 success only. Stop fail-closed if the required runtime is unavailable; a remote metadata read is not proof of a real repository-context walkthrough.

**Target Git object IDs are not factory pins.** Public metadata collection accepts native 40- or 64-hex target head, tree, and blob IDs of one width. The portable planner accepts either width for the verified tree ID; a match still requires exact content and a regular blob from that tree. Public collection alone supplies path-only evidence and cannot verify existing-file matches. Hosted Stage 0 acceptance, open PR head checks, and work-queue ref and PR lease checks still require 40 hex characters. Do not truncate IDs or substitute a factory pin. The separate workflow, checkout, and evaluator pins remain immutable 40-hex values.

### Stage 1 — Disabled-at-Rest Shadow PR (`<= 15 min`, `STAGE_1_SHADOW_ONBOARDED`)

The base Stage 0 plan emits **`2` reviewable repository-local files** (`overwrittenExistingFiles === 0`; head-bound regular-file exact-content matches are idempotent, while unknown or structural/content path collisions fail closed with `EXISTING_FILE_CONFLICT`). Selected optional components add files:

1. **`.github/workflows/softwarefactory-shadow-replay.yml`** — thin, least-privilege caller pinned to a reviewed 40-hex commit SHA (see also [`docs/consumer-shadow-tests.yml`](consumer-shadow-tests.yml)):

   ```yaml
   name: SoftwareFactory synthetic replay
   on:
     pull_request:
     workflow_dispatch:
   permissions:
     contents: read
   jobs:
     replay:
       uses: Jamula/SoftwareFactory/.github/workflows/shadow-tests.yml@d30aa69e2d1df56b6ea56ac4489df0e75bad7e4f
   ```

2. **`.github/softwarefactory-policy.json`** — repository-local policy stored **disabled at rest** (`"mode": "disabled"`, `"killSwitch": true`) preserving every stricter local check producer, coverage floor, concurrency cap, reviewer rule (`allowCommentedBotApproval: false`), and path owner.

The example caller subscribes to `pull_request`: `shadow-tests.yml` does not read the consumer policy, so a disabled policy does **not** prevent this synthetic replay from starting or consuming Actions resources. Inspect and control workflow triggers and repository Actions settings separately; do not infer a stopped workflow from policy state.

Before Stage 1 is scored `STAGE_1_SHADOW_ONBOARDED`, `verifyConsumerOnboardingPackage` and `evaluateConsumerOnboardingSuccess` require:

- Dual 40-hex SHA pin verification (`verifyWorkflowPin` on both workflow ref and internal `checkoutRef`) with `permissions: contents: read` and `persistCredentials: false`.
- The consumer's formal exact-head review rule, including `APPROVED` independent review where its repository requires it (`COMMENTED` bot summaries fail closed with `REVIEW_MISSING` on those consumers). For `Jamula/SoftwareFactory` itself, the observed zero-native-approval ruleset is accompanied by a clear exact-head Copilot summary and manual owner attestation for protected control-plane paths; reverify effective policy.
- Repository-isolated read-only credential (`scope: "repo-read-only-shadow"`, `sharedAdminToken: false`, unique `credentialId`) and `$0` AI-credit/Actions overage hard-stops (`paidOverageAllowed: false`).
- All **`6` single-mutation negative shadow denials** proven (`staleReview`, `dismissedReview`, `commentedBotReview`, `wrongRepository`, `missingQuota`, and `killSwitchPolicy`).
- Verified **`1`-commit independent rollback** (`commitsToRevert === 1`).

### Durable Scoped Owner `"Go"` Gate, Per-Repo Live Dashboard & Stage 2 Acceptance

A conversational `"go"` in chat is **never** sufficient on its own to start live autonomous dispatch, merge PRs, or export telemetry. Transitioning a repository beyond disabled-at-rest Stage 1 requires a **durable, auditable, repository-scoped `"go"` gate**:

1. **Repository-scoped owner sign-off & consumer-policy protection prerequisite (`ownerAuthorized: true` + `humanOwnerSignOffVerified: true`):**
   - Bound strictly to the target repository's immutable numeric `repositoryId` (`ENROLLMENT_NOT_AUTHORIZED` otherwise; approvals never carry across repositories), paired with explicit default-off repository variables (`FACTORY_GHAW_ENABLED`, `FACTORY_AUTOMODE_ENABLED`), `evaluateConsumerGoApproval` (`#212` `a1f9d77`), and `validateOnboardingConsent` (`#209` `337d25c`, requiring non-bot `approvedBy` and `stage: "STAGE_2_AUTONOMOUS_ACCEPTED"`).
   - **Shipped vs. local consumer policy-path protection:** On `main` today (`#207` `eba6e83`, `#208` `a9e7ff5`, `#220` `e4f9701`, `#225` `54c0273`), both `automode-enqueuer.mjs` and `anti-rogue-audit.mjs` recognize protected control-plane paths and fail closed without `humanOwnerSignOffVerified: true`. The 2026-12-16 snapshot recorded native ruleset `28054442` with zero required approving reviews (recorded rationale: "no second maintainer exists"); this is historical evidence, not current effective policy. Protected control-plane Automode remains **owner-attested/manual, not autonomous**; exact-head Copilot summary disposition, resolved threads, required checks, coverage, no-bypass policy, and Merge Queue still apply and must be reverified for the exact candidate head. Consumer repositories must enforce their own CODEOWNERS and ruleset requirements, including formal `APPROVED` review where locally required.
2. **Verified `$0` billing hard-stops & non-estimated quota:**
   - Provider-level `$0` overage hard-stops verified on the target billing scope (`paidOverageAllowed: false`, [#105](https://github.com/Jamula/SoftwareFactory/issues/105)) and non-estimated included AI-credit capacity verified before every admission (`cloud-agent-admission.mjs`, binding `billingEntitlement.attributedRepositoryId === repositoryId` in `evaluateAutonomousCloudAgentAdmission` via `#209` `337d25c`).
3. **Upstream `M01` exit receipts, local readiness gates & uncovered live-dispatch transition gap:**
   - Checked-in `M01` deterministic exit evidence passing `evaluateConsolidatedM01ExitGate` (`tools/engineering-factory/pilot-readiness.mjs`; note that while [#10](https://github.com/Jamula/SoftwareFactory/issues/10) was closed by the owner on `2026-11-28`, checked-in `docs/evidence/m01-08-readiness-audit.json` and `m01-08-cloud-agent-acceptance.json` still record `accepted: false` / `PARTIAL_COHORT_IN_PROGRESS` until a consolidated 3-cycle unattended receipt is committed) plus every stricter local coverage, check-producer, ruleset, migration-freeze, and production-isolation gate.
   - **Unimplemented live transition, consumer dispatch and hosted chief-of-staff:** `core.mjs` accepts only `mode: "disabled" | "shadow"` and the orchestrator remains scoped to SoftwareFactory. `#225` shipped policy-driven Automode and `#223` shipped offline coordinator contracts; neither establishes a consumer outer dispatcher, durable hosted execution, or a `"shadow" -> "go"` transition (`LIVE_GO_TRANSITION_UNIMPLEMENTED`).
4. **Per-repository Live Dashboard (engine, layout, `#kpi-grid` KPI cards, read-only bundle workflow & disabled Local Canvas chat shell shipped; consumer Pages deploy & provider-backed chat planned in `#195` / `#202`):**
   - Each onboarded repository tracks its own milestones, prioritized issues, active PR checks/reviews, Merge Queue, and 6 contract-derived `#kpi-grid` KPI/SLO cards on its **own** isolated Live Board (`FACTORY_BOARD_REPO="<owner>/<repo>"` / `data-repo` in `scripts/build-factory-board-pages.mjs` and `tools/engineering-factory/factory-board.mjs`; `extractReferencedIssueNumbers(..., repo)` quarantines foreign `#N` links, `createBoardInstanceManager` guards Canvas `repo_conflict`, `#217` / `#201` ships collapsed drawers, `7d` default PR filter, consumer-native milestones, and uncalibrated proxy `PT` `ETA`, and `#222` `b44def3` / [#203](https://github.com/Jamula/SoftwareFactory/issues/203) ships the 6 single-repository `#kpi-grid` cards and collision-safe milestone slugs, live on `Jamula/SoftwareFactory` Pages).
   - **Visibility & private-metadata access-control boundary:** Browser-direct unauthenticated `https://api.github.com/repos/<owner>/<repo>/...` refresh works on **public** repositories only. A **private or internal** source repository does **not** automatically make its GitHub Pages site private, and an Actions-baked `dist/pages/snapshot.json` exposes issue/PR titles, branch names, and milestone names to anyone who can reach the Pages URL—require **verified private-site access controls** (such as GitHub Enterprise private Pages) before publishing private/internal metadata to Pages, and otherwise retain the **authenticated local loopback Copilot Canvas (`127.0.0.1`)** only.
   - **Shipped bundle builder, KPI cards & disabled local chat vs. planned surfaces:** `.github/workflows/reusable-board-pages.yml` (`#208` `a9e7ff5` / [#195](https://github.com/Jamula/SoftwareFactory/issues/195) Wave 1) ships read-only static bundle generation (`enabled: false` default -> `BUNDLE_READY` when enabled, zero `pages: write` permission inside the shared workflow) including `#222`'s 6 fail-closed `#kpi-grid` cards. [#276](https://github.com/Jamula/SoftwareFactory/pull/276) additionally ships a disabled-by-default in-memory Local Canvas chat shell with no provider, credential, persistence, Pages endpoint, dispatch, or merge capability. Publishing a live consumer Pages site still requires a **separate, owner-authorized consumer deployment job** and provider-backed Live Board chat ([#202](https://github.com/Jamula/SoftwareFactory/issues/202)) remains **Planned**.
5. **Stage 2 autonomous acceptance (`STAGE_2_AUTONOMOUS_ACCEPTED`):**
   - `evaluateConsumerOnboardingSuccess` grants `STAGE_2_AUTONOMOUS_ACCEPTED` (`accepted: true`, `autonomousAccepted: true`, `liveActivation: false`) **only** when Stage 0 + Stage 1 pass **and** a non-synthetic (`synthetic === false`) receipt bound to the exact `repository` and `repositoryId` (`AUTONOMOUS_PROOF_REPO_MISMATCH` on cross-repo reuse; `SYNTHETIC_RUN_CANNOT_ACCEPT_STAGE_2` on synthetic fixtures) proves `unattendedCopilotIssuesLanded >= 1` by `@copilot` (`copilot-swe-agent[bot]`) onto the healthy protected `defaultBranch` with exact-head `APPROVED` review, `humanInterventions === 0`, `unauthorizedWrites === 0`, `productionDeployments === 0`, and `incrementalBilledUsdCents === 0` (`$0.00`).
6. **Separately approved sanitized telemetry & Kaizen feedback loop (caller-local receipt workflow & offline evaluators shipped in `#208`/`#212`/`#213`/`#219`; live cross-repo transport planned/blocked in `#205`):**
   - Sanitized KPI/stage-latency receipts feed SoftwareFactory's Kaizen learning loop **only** when separately approved via a default-off, `1`-commit-revocable `telemetryLearning` consent block (`evaluateCrossRepoLearningConsent` in `#212` `a1f9d77`; `verifyConsumerTelemetryConsent`, `verifyAndQuarantineConsumerReceipts`, and `aggregateCrossConsumerFactoryLearning` shipped offline in `#213` `cd2b36d` / `#219` `19b0e24`; live cross-repo receipt transport remains **Planned / Blocked** in [#205](https://github.com/Jamula/SoftwareFactory/issues/205) with `liveExport: false`—see [KPI & decentralized telemetry specification](kpi-metrics.md)).

---

## 5. Upstream Propagation via Reviewed 40-Hex SHA Bumps (+ Tag-Prerequisite Dependabot)

Because opted-in repositories reference `Jamula/SoftwareFactory` workflows by immutable 40-hex commit SHA instead of copying code, upstream engine improvements propagate only through consumer-reviewed pull requests:

1. **Reviewed manual 40-hex SHA-bump PRs (active path today):** `Jamula/SoftwareFactory` currently publishes **`0` git version tags** (`0.1.0` pre-MVP), and Dependabot's `github-actions` updater requires upstream version tags to detect newer commits and update a pinned SHA. Until an owner-approved version-tag release process exists on `Jamula/SoftwareFactory`, consumer maintainers update `@<40-hex-sha>` pins via **reviewed manual SHA-bump pull requests** in their own repository.
2. **Optional Dependabot configuration (active once upstream version tags are published):** Preparing `.github/dependabot.yml` with `package-ecosystem: "github-actions"` enables automatic SHA-bump PRs once `Jamula/SoftwareFactory` publishes immutable version tags alongside reviewed commits:

   ```yaml
   version: 2
   updates:
     - package-ecosystem: "github-actions"
       directory: "/"
       schedule:
         interval: "weekly"
   ```

3. **Dual-SHA & local-gate verification on every upgrade:** Every manual or future Dependabot SHA-bump PR runs through the target repository's own required checks, exact-head `APPROVED` review, and rulesets without copying `.mjs` modules or pushing unsolicited cross-repo commits: for `shadow-tests.yml`, run `verifyWorkflowPin` (which validates `shadow-tests.yml` and its internal `checkoutRef` SHA only); for `reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, and `reusable-board-pages.yml`, review and update **both** the `uses: ...@<40-hex-sha>` ref and `with.factory_ref: <40-hex-sha>` in lockstep so the reusable workflow's internal evaluator checkout does not remain on the previous commit. All three run-metadata revisions require `actions: read` in each consumer caller's explicit `permissions` block, except the verified rollback pin `e4f970140a047d2231da93d0417f4841b87ea589`. Automode callers pinned exactly to that rollback pin or `d30aa69e2d1df56b6ea56ac4489df0e75bad7e4f` may omit `statuses: read` for backward compatibility; the fixed historical allowlist never expands with release pointers, and newer Automode pins plus all Live Board callers require it. An explicit job-level permissions block must retain every required permission and cannot grant a read scope outside that reusable component's contract. Workflow-level `permissions: read-all` is accepted only when an explicit contract-compliant job map supplies the effective permissions; unsupported scope names, invalid values (including `read` for `id-token` or `copilot-requests`), and every write permission are denied. The resolver fails closed unless `referenced_workflows` contains exactly one reference to that reusable-workflow path with its expected 40-hex SHA, so duplicate or multiple same-path references reject the run. Repositories can hold, skip, or revert any upgrade independently.

---

## 6. Independent `1`-Commit Rollback

An opted-in repository can plan an independent rollback without changing `Jamula/SoftwareFactory` or peer repositories:

1. **Policy stop:** Keep or set `"mode": "disabled"` and `"killSwitch": true` for policy-aware evaluators. This does not cancel running jobs or disable PR-triggered shadow replay; separately control the caller and Actions settings.
2. **Credential revocation:** Revoke only the target repository's isolated `credentialId`.
3. **Single-commit revert:** If the reviewed onboarding package was installed in one commit, revert that commit via a reviewed PR and verify the resulting workflows and queued operations; optional components may add files. `commitsToRevert === 1` is an evaluator requirement, not proof of a real rollback.

![Single-consumer rollback isolation sequence diagram](images/diagrams/consumer-contract-rollback-sequence.svg)

`verifyIndependentRollback(targetRepository, rollbackReceipt, packages)` checks supplied rollback evidence for isolation (`SINGLE_REPO_ROLLBACK_VERIFIED`); a synthetic verdict is not a real rollback receipt.

---

## 7. Public vs. Private Repository Execution & Rollout Guardrails

| Visibility | `gh-aw` `.lock.yml` + `@copilot` (`copilot-swe-agent[bot]`) + GitHub Actions Automode / `@microsoft/copilot-sdk` `2.0.3` | Repository Cloud Automations | Mandatory Billing & Credential Controls |
| --- | --- | --- | --- |
| `public` | Supported (`copilotCloudAgentSupported: true`) | Not available (`copilotCloudAutomationsSupported: false`) | Account/org-level `$0` overage hard-stops (`paidOverageAllowed: false`) + repo-maintained `creditLimit`/`maxActive` caps, isolated `repo-read-only-shadow` credential (`sharedAdminToken: false`), zero personal PATs |
| `private` / `internal` | Supported (`copilotCloudAgentSupported: true`) | Supported (`copilotCloudAutomationsSupported: true`) | Account/org-level `$0` overage hard-stops (`paidOverageAllowed: false`) + repo-maintained `creditLimit`/`maxActive` caps, isolated `repo-read-only-shadow` credential (`sharedAdminToken: false`), zero personal PATs |

### Preserved per-consumer pilot gates (`M03` → `M04` → `M05`)

While any repository can evaluate offline readiness independently, live rollout across tracked pilots follows `CONSUMER_ROLLOUT_ORDER` and preserves explicit repository-specific requirements:

- **1st Pilot — `Jamula/Spellbook` (`M03.02 P0`, [#11](https://github.com/Jamula/SoftwareFactory/issues/11); offline synthetic profile `example/spellbook` / `ios-webkit-97-90`):** Stage 1 files merged in `Jamula/Spellbook#107` (`repositoryId: 1448979947`; that merge recorded `mode: "disabled"`, `killSwitch: true`). Current Spellbook `main` is `mode: "shadow"` and `killSwitch: false`, which is not owner `"go"`, a hosted receipt, or Stage 2 acceptance. Stage 2 remains gated on verified `M01` (`#10`) exit receipts, closed contract [#13](https://github.com/Jamula/SoftwareFactory/issues/13), `Jamula/Spellbook#103` (`>= 90%` branch coverage enforcement alongside `>= 97%` app line coverage), WebKit/iOS/release required check coverage, ruleset/exact-head `APPROVED` review alignment (`#195`/`#194`), `maxActive: 2` concurrency cap, zero production release (`productionReleaseEnabled: false`), and explicit Spellbook-scoped owner `"go"` authorization.
- **2nd Pilot — `Jamula/FamilyTree` (`M04.01 P1`, [#36](https://github.com/Jamula/SoftwareFactory/issues/36); offline synthetic profile `example/family-tree` / `web-genealogy-95-90`):** Gated on verified `M01` (`#10`), `#13`, `#11` Spellbook Stage 2 acceptance, and `Jamula/FamilyTree#128`/`#120`; retains `>= 95%` / `>= 90%` coverage, `maxActive: 1`, strict genealogy private-data isolation (synthetic fixtures only), formal `APPROVED` + independent auth/persistence review, and zero production deploy.
  - **Staged, not accepted:** [Jamula/FamilyTree#130](https://github.com/Jamula/FamilyTree/pull/130) merged as `b40c74ec8200ca9144b91900f3138fb931fd392e` with a disabled policy and PR-triggered shadow caller. This does not stop that caller or establish review, billing, privacy or Stage 1/2 acceptance. On 2026-12-05 its active repository ruleset `27853141` required **zero** approving reviews; the stricter independent formal approval requirement above remains unmet until separately verified.
- **3rd Pilot — `Jamula/FamilyHub` (`M05.01 P1`, [#12](https://github.com/Jamula/SoftwareFactory/issues/12); offline synthetic fixture `example/family-hub` / `strict-up-to-date-migration-gated`):**
  - **Live repository vs. synthetic fixture distinction:** The public `Jamula/FamilyHub` repository (`repositoryId: 1431589772`, `visibility: public`) uses **`default_branch: "main"` and `squash`-only merge** (`Default-Ruleset` `25757630`) and is currently **`CONSUMER_FROZEN`** until verified post-transfer migration completion (merged `Jamula/FamilyHub#104` does not clear the freeze), explicit owner freeze lift (`migrationFreezeClear: true`), `Jamula/FamilyHub#81` exact-head `APPROVED` & required-check (`validate` + `copilot-review`) alignment, strict up-to-date base freshness, production-deployment isolation (`liveProductionDeployAllowed: false` on production-connected `main`), `$0` hard-stop verification (`Jamula/FamilyHub#38`), and upstream `M01` (`#10`) + `#13` + `M03` `Spellbook` (`#11`) + `M04` `FamilyTree` (`#36`) Stage 2 acceptance (`CONSUMER_ROLLOUT_ORDER`).
  - **Synthetic contract fixture (`do not treat as live metadata or weaken`):** `ONBOARDING_STACK_PROFILES['strict-up-to-date-migration-gated']` (`defaultBranch: "trunk"`, `mergeMethod: "merge"`, `100%/100%` profile floor) and the immutable historical receipt `docs/evidence/m05-01-familyhub-shadow-readiness.json` (`example/family-hub`, `96%/92%` local gate fixture) are **synthetic offline test fixtures** proving `LOCAL_GATE_WEAKENED`, `CONSUMER_FROZEN`, and `PRODUCTION_ISOLATION_VIOLATION` fail-closed behavior—never live `Jamula/FamilyHub` branch settings, and never a license to weaken stricter profile or repository gates.

---

## 8. Deterministic Read-Only Operator Walkthrough (`$0` Spend, Zero Network)

This walkthrough verifies the shipped contracts and the immutable recorded evidence; it does not perform discovery against a live repository, install callers, dispatch an agent, run `workflow_call`, modify a ruleset, authorize telemetry, merge, or prove hosted persistence.

**Verify SoftwareFactory first.** Before accepting a hosted factory cycle or advancing a consumer rollout, verify the required checks on SoftwareFactory's exact head and confirm protected `main` is healthy. A failed, skipped, stale, missing, or untrusted required check, or an unresolved blocking security finding, stops the affected work, even if the failure was inherited. Do not waive the check. Reuse or create exactly one tracking issue with an accountable owner for each confirmed security or quality defect. Keep sensitive evidence private, repair in an authorized lane, and verify independent review, required checks on the repaired head, and healthy `main` after integration.

1. **Inspect the recorded M01 audit.** The following command must report exactly the immutable receipt summary stored in this repository:

   ```bash
   node -e "const a=require('./docs/evidence/m01-08-readiness-audit.json').summary; const expected={status:'BLOCKED_ON_LIVE_OPERATIONAL_PREREQUISITES_AND_UNATTENDED_CYCLES',engineeringFoundationsDeliveredCount:9,pilotEntryBlockingCount:1,pilotEntryReady:false,m01ExitEvidenceReady:false,liveActivation:false,accepted:false,deliveredLiveUnattendedCycles:0,requiredLiveUnattendedCycles:3}; require('node:assert/strict').deepEqual(a,expected); console.log(JSON.stringify(a));"
   ```

   Expected interpretation: the audit records nine engineering foundations delivered, but no live activation or accepted unattended cycle. Its status is not a fresh provider, billing, capacity, or `main` check.

2. **Verify Stage 0/1 planning and fail-closed denial contracts against synthetic profiles:**

   ```bash
   node --test \
     --test-name-pattern='buildReadOnlyOnboardingPlan|evaluateConsumerOnboardingSuccess|supports zero-copy opt-in components' \
     tests/engineering-factory/consumer-onboarding.test.mjs
   ```

   These tests must pass without network or credentials. A synthetic `STAGE_1_SHADOW_ONBOARDED` result is not a real onboarding receipt, and a synthetic Stage 2 input must remain `SYNTHETIC_RUN_CANNOT_ACCEPT_STAGE_2`.

3. **Verify the pure chief-of-staff handoff, reconstruction, and restart contract:**

   ```bash
   node --test tests/engineering-coordinator/chief-of-staff.test.mjs
   ```

   Passing tests verify only the offline evaluator. They do not remove `#214`'s hosted persistence, protected-ref, or owner-activation blockers.

4. **Verify the deterministic shadow CLI and documentation diagrams:**

   ```bash
   node tools/engineering-factory/run.mjs --smoke
   node scripts/render-doc-diagrams.mjs --check
   node --test tests/engineering-factory/doc-diagrams.test.mjs
   ```

   `--smoke` must remain `SHADOW_PLAN` with `liveDispatch: false` and `liveMerge: false`; diagram verification must report the current diagram and Markdown counts with zero raw Mermaid fences or broken links.

Live-only operator blockers remain intentionally outside this walkthrough: fresh included-capacity and account-level `$0` overage evidence, owner attestation for protected control-plane changes, protected consumer policy, at least three independently accepted unattended cycles, an active caller-owned hosted consumer KPI artifact, consumer-local deployment authorization, and supported durable hosted chief-of-staff execution. The `main` and repository-ruleset observations above are point-in-time, not admission receipts.

## Hosted evidence outside the documentation closeout

[#196](https://github.com/Jamula/SoftwareFactory/issues/196) covers the guides, their links and diagrams, and the documented readiness and receipt contracts. The following hosted proofs are tracked separately: target onboarding in [#230](https://github.com/Jamula/SoftwareFactory/issues/230), Spellbook acceptance in [#11](https://github.com/Jamula/SoftwareFactory/issues/11), and matched KPI evidence in [#315](https://github.com/Jamula/SoftwareFactory/issues/315).

1. **Authorize one concrete target repository for a read-only Stage 0 dry run** (`OWNER_AUTHORIZATION_REQUIRED`), then retain a receipt bound to its numeric `repositoryId`, observed default-branch head, exact planner/runtime inputs, `0` mutations, `0` deployments, verified `$0.00` incremental spend, and `<= 5`-minute duration. The attempted Spellbook walkthrough reported in [#230](https://github.com/Jamula/SoftwareFactory/issues/230) failed readiness and file-conflict criteria; it is not acceptance. [#193](https://github.com/Jamula/SoftwareFactory/issues/193#issuecomment-7926107097) records offline pin and rollback tests, not a live consumer rollback or independent governance approval.
2. **Verify the relevant account/org billing scope and included capacity before that hosted run**, with provider evidence for every required meter and a paid-overage hard stop; unknown or estimated attribution remains `unknown` and blocks admission.
3. **Owner-enable a caller of `reusable-kpi-telemetry.yml` for a real GitHub-hosted, caller-local run** (`LIVE_HOSTED_CONSUMER_RECEIPT_REQUIRED`), then retain the uploaded receipt with the dual reviewed 40-hex pin, default-branch policy SHA, consent status, billing fields, and exact workflow output fields documented in [KPI & decentralized telemetry specification](kpi-metrics.md). Do not enable external export or infer live autonomy from the artifact.

The historical blocker receipt is retained in [M01.13 front-door state evidence](evidence/m01-13-front-door-state.json). A later [#195 evidence record](https://github.com/Jamula/SoftwareFactory/issues/195#issuecomment-7727863102) reports a hosted **disabled** replay and KPI artifact; it does not establish an active consumer receipt, verified billing, or acceptance. The linked run and artifact were not retrievable during the 2026-12-22 observation, so their contents were not independently revalidated.

Next, read the [KPI & decentralized telemetry specification](kpi-metrics.md) to verify delivery speed, quality, rework, and `$0` spend across opted-in repositories.
