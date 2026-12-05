# Decentralized Repository Onboarding Guide

SoftwareFactory is an **independent-repository, cumulative-learning engineering pattern** orchestrated natively on GitHub:

- **Independent repositories (owned & executed in-repo):** Every adopting repository maintains its **own caller workflows, immutable version pins, policies, approvals (`"go"` gate), backlog, Live Dashboard, logical budget limits, and `1`-commit rollback**, executing inside that repository's own GitHub context rather than as a `Jamula/SoftwareFactory` project run.
- **Centralized, cumulative learnings (*target goal — planned across repos*):** De-identified, sanitized KPI, bottleneck, and engineering-pattern learnings are intended to accumulate centrally in `Jamula/SoftwareFactory` so verified improvements compound across projects and flow back out via consumer-selected immutable SHA upgrades—without centralizing code, prompts, prose, credentials, or private domain data.

> **Activation, telemetry & governance boundary:** This documentation is **neither live activation nor telemetry authorization**. Offline planning and disabled-at-rest shadow verification never grant live dispatch, merge, deployment, or cross-repository telemetry export authority. Live consumer execution requires verified `M01` ([#10](https://github.com/Jamula/SoftwareFactory/issues/10)) Customer One exit receipts, explicit repository-scoped owner `"go"` authorization (`ownerAuthorized: true`), verified `$0` overage hard-stops ([#105](https://github.com/Jamula/SoftwareFactory/issues/105)), and every repository-specific security, coverage, review, freeze, and release gate. Cross-repository telemetry sharing requires separate explicit owner approval. For low-level verifier schemas and denial reason codes, see [consumer onboarding reference](consumer-onboarding.md) and [consumer adoption contract](consumer-adoption-contract.md).

![Shared versioned SoftwareFactory core and isolated consumer repository boundaries](images/architecture.svg)

---

## 1. End-to-End Target Onboarding & Continuous-Learning Lifecycle (Shipped vs. Planned)

SoftwareFactory is designed around a **7-step repository-context lifecycle** (illustrated using `Jamula/Spellbook` as Pilot #1). Every step below explicitly distinguishes **shipped code on `main`** from **planned capabilities or current operational blockers**—unimplemented stages are **Planned**, not active today:

| Step | Target Repository Experience (e.g., `Jamula/Spellbook`) | Current Status on `main` | Authoritative Evidence & Open Dependencies |
| --- | --- | --- | --- |
| **1. Repo-context agent session** | AI agent session runs directly inside the target repository's own checkout/context (never via a central multi-repo admin bot) | **Partial — Portable Package Shipped ([#212](https://github.com/Jamula/SoftwareFactory/pull/212) `a1f9d77`); Host Checkout & `#195`/`#197` Opt-In Callers Open ([#193](https://github.com/Jamula/SoftwareFactory/issues/193))** | **Shipped (`#212` `a1f9d77`):** Portable `.github/skills/softwarefactory-onboard/SKILL.md`, `.github/agents/softwarefactory-onboard.agent.md`, and `.github/prompts/softwarefactory-onboard.prompt.md`, validated deterministically via **Path A** (clean `Jamula/SoftwareFactory` checkout at `<verifiedEvaluatorSha>`, required for the full 6-evaluator suite including standalone `evaluateValueMilestonePlan` and `evaluateConsumerGoApproval`) or **Path B** (operator-enrolled local MCP `build_consumer_onboarding_plan` via `SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES` / `.vscode/mcp.json`, covering discovery + embedded backlog/consent checks and optional Stage 1/2 success only; stopping fail-closed with `EVALUATOR_RUNTIME_UNAVAILABLE` / `UNAUTHORIZED_REPOSITORY` if neither is reachable). **Host-blocked:** On the current remote Linux host, launching a live `Jamula/Spellbook`-context session remains blocked by the host catalogue (`SoftwareFactory` is `remote_only: true` while `Spellbook` maps to Windows `C:\repos\Spellbook`). |
| **2. Issue, milestone & gate discovery** | Inspects the repo's live GitHub Issues, milestones, open PRs, branch rulesets, required status checks, and coverage gates (`0` mutations, `$0` spend) | **Partial — Portable Discovery, Universal Claim Lock & Loopback MCP Shipped (`#212`, `#209`, `#215`/`#221`); External Remote MCP Planned ([#197](https://github.com/Jamula/SoftwareFactory/issues/197))** | **Shipped:** `softwarefactory-onboard` Stage 0 discovery (`#212` `a1f9d77`), `buildReadOnlyOnboardingPlan` / `planConsumerBootstrap` (`consumer-onboarding.mjs`), universal GitHub-native issue claim lock (`evaluateUniversalIssueClaim`, `reconcileAutonomousIssueTrigger`, `claimAutonomousIssueLease`, `buildIssueClaimStampPayload` in [#209](https://github.com/Jamula/SoftwareFactory/pull/209) `337d25c` / [#194](https://github.com/Jamula/SoftwareFactory/issues/194)), `fetchFactoryBoardSnapshot` (`factory-board.mjs`), and local `stdio` + loopback `127.0.0.1:3847/mcp` Streamable HTTP MCP + `.vscode/mcp.json` ([#215](https://github.com/Jamula/SoftwareFactory/pull/215) `2ecfe18`, plan-bound & HTTP-hardened in [#221](https://github.com/Jamula/SoftwareFactory/pull/221) `3c193af`). **Planned:** external remote MCP hosting (`#197`, `remoteHostingAccepted: false`) and live workflow/orchestrator claim-lock wiring (`#194`). |
| **3. Collaborative prioritization, value milestones & selection** | Works with the user to group cohesive value milestones, prioritize GitHub Issues, and choose à-la-carte components (`<= 5` mandatory settings; GitHub Issues remain sole backlog) | **Partial — Backlog, Value-Milestone & Opt-In Evaluators Shipped (`#212` `a1f9d77`); `#195`/`#197` Callers & Forecast Ledger Planned (`#193`, `#195`, `#197`, [#211](https://github.com/Jamula/SoftwareFactory/issues/211))** | **Shipped (`#212` `a1f9d77`):** `buildReadOnlyOnboardingPlan` (`<= 5` settings, `competingBacklogsCreated === 0`, `LOCAL_GATE_WEAKENED` guard), `planLanes` (`tools/engineering-coordinator/planner.mjs`), `prioritizeConsumerOnboardingBacklog` (defers assigned, claim-labeled `in-progress`/`claimed`/`agent-working`, open-PR-linked, control-plane, and blocked issues; requires `userAgreedPriorityIssueNumbers`), `evaluateValueMilestonePlan` (`EXPLORATORY_COHORT_MIN_SAMPLES = 5`, `UNGROUNDED_ETA_FORECAST_FORBIDDEN`, `uncalibrated-exploratory`/`unknown`, `reliabilityVerified: false`, distinct `ownerTargetMs`/`baselineForecastMs`/`revisedForecastMs`/`verifiedCompletedMs`, `mutateConsumerMilestones: false`), and `ONBOARDING_OPT_IN_COMPONENTS` (`copilot-setup-steps` + `includeDependabot` ready; `#195` callers and `#197` `remote-mcp` fail closed with `COMPONENT_CONTRACT_UNAVAILABLE`). **Planned:** enabling `#195`/`#197` opt-in callers once Wave 2/remote contracts merge, plus durable cross-run forecast baseline persistence & calibration (`#211`, `persistedBaselineVerified: false`). |
| **4. Disabled-at-rest workflow installation** | Opens a reviewable Stage 1 PR installing thin 40-hex SHA-pinned `workflow_call` callers and `.github/softwarefactory-policy.json` with `mode: "disabled"` and `killSwitch: true` | **Partial — Read-Only Reusable Workflows, Reviewer Allowlists & Opt-In Generator Shipped (`#208`, `#212`, `#220`); Wave 2 Parameterization & Consumer Dispatch Planned ([#195](https://github.com/Jamula/SoftwareFactory/issues/195))** | **Shipped:** `shadow-tests.yml`, read-only `reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, and `reusable-board-pages.yml` ([#208](https://github.com/Jamula/SoftwareFactory/pull/208) `a9e7ff5`, all `enabled: false` default -> `DISABLED_BY_POLICY`), policy reviewer allowlists & non-bot branchless approvals ([#220](https://github.com/Jamula/SoftwareFactory/pull/220) `e4f9701`), `copilot-setup-steps` + `includeDependabot` zero-copy generation (`#212` `a1f9d77`), and Stage 1 replay merged disabled-at-rest in `Jamula/Spellbook#107` (`72fd9e0e`, `repositoryId: 1448979947`). **Planned:** `#195` Wave 2 `automode-enqueuer.mjs` parameterization/dogfooding, `#193` opt-in caller enablement for `#195` workflows (`COMPONENT_CONTRACT_UNAVAILABLE`), and consumer outer issue-dispatch workflow. |
| **5. Durable scoped owner `"go"` gate** | Nothing dispatches or merges autonomously until the repo owner explicitly approves (`"go"`), recorded as a durable repository-scoped gate | **Partial — Core Guards, Consent & Claim Stamping Shipped (`#207`, `#208`, `#209`, `#212`, `#220`); Native MQ Human Review, Live Transition & Hosted Chief-of-Staff Planned/Blocked ([#204](https://github.com/Jamula/SoftwareFactory/issues/204), [#214](https://github.com/Jamula/SoftwareFactory/issues/214))** | **Shipped:** `ownerAuthorized: true` bound to `repositoryId`, `evaluateConsumerGoApproval` (`#212` `a1f9d77`, distinct execution/attribution/billing checks, fails closed `LIVE_GO_TRANSITION_UNIMPLEMENTED`), `validateOnboardingConsent` + `evaluateAutonomousCloudAgentAdmission` + `buildIssueClaimStampPayload` (`#209` `337d25c` / `#194`), `automode-enqueuer.mjs` (`#207` `eba6e83`), `isProtectedControlPlanePath` / `isProtectedPathForPolicy` (`#208` `a9e7ff5`) + policy reviewer allowlists (`#220` `e4f9701`), and `$0` billing hard-stops (`#105`). **Planned / Blocked:** `#204` native Merge Queue independent human-review enforcement, `#195` Wave 2 `automode-enqueuer` parameterization, live `"shadow" -> "go"` transition (`LIVE_GO_TRANSITION_UNIMPLEMENTED`), consumer-repo `CODEOWNERS`/rulesets on `.github/softwarefactory-policy.json`, and durable hosted chief-of-staff execution (`#214`; offline handoff validation `#216` only). |
| **6. Per-repository Live Dashboard** | Target repository gets its own `$0.00` Live Board (`https://<owner>.github.io/<repo>/` + local Copilot Canvas) tracking its milestones, prioritized issues, PRs, and KPIs | **Partial — Engine, `#kpi-grid` KPI Cards & Bundle Workflow Shipped (`#208`, `#217`, [#222](https://github.com/Jamula/SoftwareFactory/pull/222) `b44def3`); Consumer Pages Deploy & Board Chat Planned ([#195](https://github.com/Jamula/SoftwareFactory/issues/195), [#202](https://github.com/Jamula/SoftwareFactory/issues/202))** | **Shipped:** `factory-board.mjs` (`#217` collapsed drawers, `7d` default filter, consumer-native milestones, uncalibrated proxy `PT` `ETA`; `#222` `b44def3` / [#203](https://github.com/Jamula/SoftwareFactory/issues/203) 6 single-repository `#kpi-grid` KPI/SLO cards + collision-safe milestone slugs, live on `Jamula/SoftwareFactory` Pages) + read-only `reusable-board-pages.yml` bundle builder (`#208`, zero `pages: write`). **Planned:** separate owner-authorized consumer Pages deployment job and board AI chat (`#202`). |
| **7. Sanitized telemetry & Kaizen learning** | Separately approved, sanitized KPI/stage-latency receipts feed SoftwareFactory's Kaizen loop so verified engine improvements propagate back via consumer-reviewed 40-hex SHA upgrades | **Partial — Offline Quarantine, Consent & Hardening Shipped (`#208`, `#212`, `#213`, [#219](https://github.com/Jamula/SoftwareFactory/pull/219) `19b0e24`); Live Cross-Repo Transport Planned/Blocked ([#205](https://github.com/Jamula/SoftwareFactory/issues/205))** | **Shipped:** caller-local `reusable-kpi-telemetry.yml` (`#208`), `evaluateCrossRepoLearningConsent` (`#212` `a1f9d77`, default-off, revocable, non-controlling), and offline `verifyConsumerTelemetryConsent`, `verifyAndQuarantineConsumerReceipts`, and `aggregateCrossConsumerFactoryLearning` (`#213` `cd2b36d` + `#219` `19b0e24` raw stage-latency consent guard `CATEGORY_NOT_CONSENTED` & `NO_RECURRING_CROSS_CONSUMER_BOTTLENECKS`; `advisoryOnly: true`, `consumerPolicyMutation: false`, `transportStatus: "OFFLINE_SYNTHETIC_ONLY"`). **Planned / Blocked (`#205` open):** live cross-repo receipt transport (`liveExport: false` today; separate owner approval required). |

---

## 2. Ownership, Pinning, Billing Attribution & Cumulative-Learning Boundaries

1. **Independent consumer ownership of workflows, policies, approvals & rollback:**
   - All caller workflows (`.github/workflows/*.yml`), repository policies (`.github/softwarefactory-policy.json`), branch rulesets, owner `"go"` approvals, logical credit/concurrency budgets, and `1`-commit rollback decisions are **owned and maintained inside the consumer repository** by its maintainers (`competingBacklogsCreated === 0`, `mandatoryExternalServices === 0`).
   - GitHub Issues, pull requests, rulesets, and Merge Queue inside the target repository remain the **sole authoritative backlog and merge authority**; repository names never grant authorization (`repositoryId` + explicit `ownerAuthorized: true` required).
2. **Independent shared-workflow pinning & technical availability dependency:**
   - Consumer maintainers may call shared `Jamula/SoftwareFactory` `workflow_call` definitions from their repo-owned caller workflows and **independently choose, review, hold, upgrade, or revert their immutable 40-lowercase-hex commit SHA pin** (`@main` and `@v1.0.0` fail closed; `verifyWorkflowPin` validates `shadow-tests.yml@<40-hex-sha>` + its internal `checkoutRef`, whereas callers of `reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, and `reusable-board-pages.yml` must pin and update **both** `uses: ...@<40-hex-sha>` and `with.factory_ref: <40-hex-sha>` together so the evaluator checkout never lags on an older commit).
   - **Technical dependency disclosure:** While governance, policy, and pin selection are completely independent per repository, any repo-owned caller referencing `uses: Jamula/SoftwareFactory/.github/workflows/<name>.yml@<40-hex-sha>` retains a **runtime workflow-resolution availability dependency** on `Jamula/SoftwareFactory` at that pinned commit (`upstreamAvailabilityDependency: true`). Read-only `shadow-tests.yml`, `reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, and `reusable-board-pages.yml` (`#208` `a9e7ff5`) plus policy reviewer allowlists (`#220` `e4f9701`) are on `main`, while `#195` Wave 2 `automode-enqueuer` parameterization and consumer outer issue-dispatch workflows remain **Planned**.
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
| **Read-only reusable Automode, KPI telemetry & Live Board bundle workflows (`workflow_call`) & policy reviewer allowlists** | **Shipped (`#208` `a9e7ff5` / `#220` `e4f9701`; [#195](https://github.com/Jamula/SoftwareFactory/issues/195) Wave 2 open)** | `.github/workflows/reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, `reusable-board-pages.yml` + `anti-rogue-audit.mjs` (`validateRepositoryGatePolicy`, `verifyCausalProvenanceChain`, `evaluateShadowPullRequestsForPolicy`) | All `enabled: false` default -> `DISABLED_BY_POLICY` pre-`"go"`, zero `write` scopes, zero consumer PR code execution, `with.factory_ref` 40-hex SHA pin, policy reviewer allowlists & non-bot branchless approvals (`BRANCHLESS_REVIEWER_UNAUTHORIZED`); `#195` Wave 2 `automode-enqueuer` parameterization and consumer Pages deploy job remain separate/planned |
| **Portable `softwarefactory-onboard` skill, custom agent, prompt & onboarding gates** | **Shipped (`#212` `a1f9d77`; [#193](https://github.com/Jamula/SoftwareFactory/issues/193) open for `#195`/`#197` opt-in callers)** | `.github/skills/softwarefactory-onboard/SKILL.md`, `.github/agents/softwarefactory-onboard.agent.md`, `.github/prompts/softwarefactory-onboard.prompt.md`, plus `tools/engineering-factory/consumer-onboarding.mjs` (`buildReadOnlyOnboardingPlan`, `prioritizeConsumerOnboardingBacklog`, `evaluateValueMilestonePlan`, `evaluateConsumerGoApproval`, `evaluateCrossRepoLearningConsent`, `ONBOARDING_OPT_IN_COMPONENTS`) | Read-only Stage 0 discovery (`<= 5` settings, `0` live mutations, `0` copied `.mjs` files, `$0` spend); executes full 6-evaluator validation (including standalone `evaluateValueMilestonePlan` and `evaluateConsumerGoApproval`) via Path A (`<verifiedEvaluatorSha>` checkout), or discovery + optional success only via Path B (operator-enrolled local MCP `build_consumer_onboarding_plan`, stopping fail-closed if unavailable); `copilot-setup-steps` & `includeDependabot` ready, while `#195`/`#197` opt-in callers stay `COMPONENT_CONTRACT_UNAVAILABLE` |
| **Universal GitHub-native issue claim lock & symmetric claim stamping** | **Shipped — Evaluators & Payload Builder (`#209` `337d25c`; [#194](https://github.com/Jamula/SoftwareFactory/issues/194) workflow wiring open)** | `tools/engineering-coordinator/work-queue-cas.mjs`, `tools/engineering-factory/issue-event.mjs`, `tools/engineering-factory/cloud-agent-admission.mjs` (`evaluateUniversalIssueClaim`, `reconcileAutonomousIssueTrigger`, `evaluateAutonomousCloudAgentAdmission`, `buildIssueClaimStampPayload`, `validateOnboardingConsent`) | Rejects `ISSUE_ALREADY_ASSIGNED`, `ISSUE_CLAIM_LABEL_ACTIVE` (`in-progress`/`claimed`/`agent-working`), `ACTIVE_LINKED_PR_EXISTS`, and repo-local `refs/heads/work-queue` CAS conflicts; enforces human `"go"` consent (`STAGE_2_AUTONOMOUS_ACCEPTED`) & fenced expired bot-lease reclamation |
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
3. `pinnedFactorySha`: Reviewed 40-lowercase-hex commit SHA for `Jamula/SoftwareFactory/.github/workflows/shadow-tests.yml@<sha>`. In `TRUSTED_WORKFLOW_CHECKOUT_PINS`, workflow commit `afc3d223f287b029db32672908097efc67a259c9` binds internal evaluator `checkoutRef` `1208481843e73d1d2506085c654e84255303541d`; any uncataloged SHA must supply matching `observedCheckoutRef` and `pinnedCheckoutSha` evidence or fail closed (`CHECKOUT_PIN_UNVERIFIED` / `PIN_SHA_MISMATCH`).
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
  pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9',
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

> **Repo-context discovery, universal claim checks & MCP execution (`#212` `a1f9d77` / `#209` `337d25c` / `#215` `2ecfe18` / `#221` `3c193af` shipped):** Invoke the shipped `softwarefactory-onboard` skill, custom agent, or prompt (`.github/{skills,agents,prompts}/softwarefactory-onboard*`) to inspect live GitHub Issues, milestones, open PRs, branch rulesets, and CI checks in read-only mode, collaborate with the owner via `prioritizeConsumerOnboardingBacklog` and `evaluateValueMilestonePlan` (alongside `planLanes` and `#209`'s universal GitHub-native claim lock), and select zero-copy components (`copilot-setup-steps` and `includeDependabot` ready; `#195` reusable callers and `#197` `remote-mcp` remain fail-closed `COMPONENT_CONTRACT_UNAVAILABLE`). Validate deterministically via **Path A** (a clean `Jamula/SoftwareFactory` checkout at `<verifiedEvaluatorSha>`, including remote read-only `gh api` discovery when no consumer checkout is mounted—**required** for standalone `evaluateValueMilestonePlan` and `evaluateConsumerGoApproval` validation), or via **Path B** (local `stdio` or loopback `http://127.0.0.1:3847/mcp` via `.vscode/mcp.json` with operator-enrolled `SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES`), which runs `build_consumer_onboarding_plan` (`buildReadOnlyOnboardingPlan`, including embedded `backlogDiscovery` and `telemetryOptIn`, plus optional Stage 1/2 `evaluateConsumerOnboardingSuccess`) **only** and cannot validate standalone milestone or `"go"`-approval gates. If neither verified evaluator runtime is reachable (or Path A is unavailable when milestone/`"go"` gates are required), stop fail-closed (`EVALUATOR_RUNTIME_UNAVAILABLE` / `UNAUTHORIZED_REPOSITORY`) rather than prose-emulating verdicts; separately, when the execution host lacks a mounted target-repository checkout, disclose that live repo-context session execution is unverified.

### Stage 1 — Disabled-at-Rest Shadow PR (`<= 15 min`, `STAGE_1_SHADOW_ONBOARDED`)

Stage 0 emits exactly **`2` reviewable repository-local files** (`overwrittenExistingFiles === 0`; any path collision fails closed with `EXISTING_FILE_CONFLICT`):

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
       uses: Jamula/SoftwareFactory/.github/workflows/shadow-tests.yml@afc3d223f287b029db32672908097efc67a259c9
   ```

2. **`.github/softwarefactory-policy.json`** — repository-local policy stored **disabled at rest** (`"mode": "disabled"`, `"killSwitch": true`) preserving every stricter local check producer, coverage floor, concurrency cap, reviewer rule (`allowCommentedBotApproval: false`), and path owner.

Before Stage 1 is scored `STAGE_1_SHADOW_ONBOARDED`, `verifyConsumerOnboardingPackage` and `evaluateConsumerOnboardingSuccess` require:

- Dual 40-hex SHA pin verification (`verifyWorkflowPin` on both workflow ref and internal `checkoutRef`) with `permissions: contents: read` and `persistCredentials: false`.
- Formal exact-head `APPROVED` independent review (`COMMENTED` bot summaries fail closed with `REVIEW_MISSING` on consumers).
- Repository-isolated read-only credential (`scope: "repo-read-only-shadow"`, `sharedAdminToken: false`, unique `credentialId`) and `$0` AI-credit/Actions overage hard-stops (`paidOverageAllowed: false`).
- All **`6` single-mutation negative shadow denials** proven (`staleReview`, `dismissedReview`, `commentedBotReview`, `wrongRepository`, `missingQuota`, and `killSwitchPolicy`).
- Verified **`1`-commit independent rollback** (`commitsToRevert === 1`).

### Durable Scoped Owner `"Go"` Gate, Per-Repo Live Dashboard & Stage 2 Acceptance

A conversational `"go"` in chat is **never** sufficient on its own to start live autonomous dispatch, merge PRs, or export telemetry. Transitioning a repository beyond disabled-at-rest Stage 1 requires a **durable, auditable, repository-scoped `"go"` gate**:

1. **Repository-scoped owner sign-off & consumer-policy protection prerequisite (`ownerAuthorized: true` + `humanOwnerSignOffVerified: true`):**
   - Bound strictly to the target repository's immutable numeric `repositoryId` (`ENROLLMENT_NOT_AUTHORIZED` otherwise; approvals never carry across repositories), paired with explicit default-off repository variables (`FACTORY_GHAW_ENABLED`, `FACTORY_AUTOMODE_ENABLED`), `evaluateConsumerGoApproval` (`#212` `a1f9d77`), and `validateOnboardingConsent` (`#209` `337d25c`, requiring non-bot `approvedBy` and `stage: "STAGE_2_AUTONOMOUS_ACCEPTED"`).
   - **Shipped vs. local consumer policy-path protection:** On `main` today (`#207` `eba6e83`, `#208` `a9e7ff5`, `#220` `e4f9701`), both `automode-enqueuer.mjs` (with [#204](https://github.com/Jamula/SoftwareFactory/issues/204) kept open for native Merge Queue independent human-review enforcement) and `anti-rogue-audit.mjs` (`isProtectedControlPlanePath`, `isProtectedPathForPolicy`, plus `#220`'s policy reviewer allowlist intersection on `verifyCausalProvenanceChain` and non-bot human `branchless` approvals) guard `.github/softwarefactory-policy.json` (`PROTECTED_CONTROL_PLANE_TOUCH` without `humanOwnerSignOffVerified: true`). Enforcing mandatory human owner `APPROVED` review on `.github/softwarefactory-policy.json` inside each consumer repository via its own `CODEOWNERS` and branch rulesets remains a **mandatory prerequisite before live activation**.
2. **Verified `$0` billing hard-stops & non-estimated quota:**
   - Provider-level `$0` overage hard-stops verified on the target billing scope (`paidOverageAllowed: false`, [#105](https://github.com/Jamula/SoftwareFactory/issues/105)) and non-estimated included AI-credit capacity verified before every admission (`cloud-agent-admission.mjs`, binding `billingEntitlement.attributedRepositoryId === repositoryId` in `evaluateAutonomousCloudAgentAdmission` via `#209` `337d25c`).
3. **Upstream `M01` exit receipts, local readiness gates & uncovered live-dispatch transition gap:**
   - Checked-in `M01` deterministic exit evidence passing `evaluateConsolidatedM01ExitGate` (`tools/engineering-factory/pilot-readiness.mjs`; note that while [#10](https://github.com/Jamula/SoftwareFactory/issues/10) was closed by the owner on `2026-11-28`, checked-in `docs/evidence/m01-08-readiness-audit.json` and `m01-08-cloud-agent-acceptance.json` still record `accepted: false` / `PARTIAL_COHORT_IN_PROGRESS` until a consolidated 3-cycle unattended receipt is committed) plus every stricter local coverage, check-producer, ruleset, migration-freeze, and production-isolation gate.
   - **Unimplemented `"shadow" -> "go"`, `#195` Wave 2, `#214` hosted chief-of-staff & outer consumer issue-dispatch gap (do not claim live):** `core.mjs` (`validPolicy`) currently accepts only `mode: "disabled" | "shadow"` and `.github/workflows/factory-orchestrator.md` hardcodes `Jamula/SoftwareFactory` (`1471342715`). Although `#194`'s universal claim-lock evaluators and claim-stamping payload builder shipped in `#209` (`337d25c`), a repo-owned consumer outer issue-dispatch workflow (`gh-aw` / Actions `@copilot` dispatcher + `refs/heads/work-queue` CAS), `#195` Wave 2 `automode-enqueuer` parameterization, durable hosted chief-of-staff execution ([#214](https://github.com/Jamula/SoftwareFactory/issues/214)), and a verified durable `"shadow" -> "go"` policy/activation transition (`LIVE_GO_TRANSITION_UNIMPLEMENTED` in `evaluateConsumerGoApproval`, `#212` `a1f9d77`) remain **Planned / Unimplemented**.
4. **Per-repository Live Dashboard (engine, layout, `#kpi-grid` KPI cards & read-only bundle workflow shipped; consumer Pages deploy & board chat planned in `#195` / `#202`):**
   - Each onboarded repository tracks its own milestones, prioritized issues, active PR checks/reviews, Merge Queue, and 6 contract-derived `#kpi-grid` KPI/SLO cards on its **own** isolated Live Board (`FACTORY_BOARD_REPO="<owner>/<repo>"` / `data-repo` in `scripts/build-factory-board-pages.mjs` and `tools/engineering-factory/factory-board.mjs`; `extractReferencedIssueNumbers(..., repo)` quarantines foreign `#N` links, `createBoardInstanceManager` guards Canvas `repo_conflict`, `#217` / `#201` ships collapsed drawers, `7d` default PR filter, consumer-native milestones, and uncalibrated proxy `PT` `ETA`, and `#222` `b44def3` / [#203](https://github.com/Jamula/SoftwareFactory/issues/203) ships the 6 single-repository `#kpi-grid` cards and collision-safe milestone slugs, live on `Jamula/SoftwareFactory` Pages).
   - **Visibility & private-metadata access-control boundary:** Browser-direct unauthenticated `https://api.github.com/repos/<owner>/<repo>/...` refresh works on **public** repositories only. A **private or internal** source repository does **not** automatically make its GitHub Pages site private, and an Actions-baked `dist/pages/snapshot.json` exposes issue/PR titles, branch names, and milestone names to anyone who can reach the Pages URL—require **verified private-site access controls** (such as GitHub Enterprise private Pages) before publishing private/internal metadata to Pages, and otherwise retain the **authenticated local loopback Copilot Canvas (`127.0.0.1`)** only.
   - **Shipped bundle builder & KPI cards vs. planned surfaces:** `.github/workflows/reusable-board-pages.yml` (`#208` `a9e7ff5` / [#195](https://github.com/Jamula/SoftwareFactory/issues/195) Wave 1) ships read-only static bundle generation (`enabled: false` default -> `BUNDLE_READY` when enabled, zero `pages: write` permission inside the shared workflow) including `#222`'s 6 fail-closed `#kpi-grid` cards, whereas publishing a live consumer Pages site requires a **separate, owner-authorized consumer deployment job** and Live Board AI chat ([#202](https://github.com/Jamula/SoftwareFactory/issues/202)) remains **Planned**.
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

3. **Dual-SHA & local-gate verification on every upgrade:** Every manual or future Dependabot SHA-bump PR runs through the target repository's own required checks, exact-head `APPROVED` review, and rulesets without copying `.mjs` modules or pushing unsolicited cross-repo commits: for `shadow-tests.yml`, run `verifyWorkflowPin` (which validates `shadow-tests.yml` and its internal `checkoutRef` SHA only); for `reusable-automode-enqueue.yml`, `reusable-kpi-telemetry.yml`, and `reusable-board-pages.yml`, review and update **both** the `uses: ...@<40-hex-sha>` ref and `with.factory_ref: <40-hex-sha>` in lockstep so the reusable workflow's internal evaluator checkout does not remain on the previous commit. Repositories can hold, skip, or revert any upgrade independently.

---

## 6. Independent `1`-Commit Rollback

Any opted-in repository can pause immediately or roll back completely without touching `Jamula/SoftwareFactory` or peer repositories:

1. **Immediate stop:** Keep or set `"mode": "disabled"` and `"killSwitch": true` in `.github/softwarefactory-policy.json` (evaluates immediately to `STOPPED`).
2. **Credential revocation:** Revoke only the target repository's isolated `credentialId`.
3. **Single-commit revert:** Revert the 2-file onboarding commit (`commitsToRevert === 1`) via a reviewed PR on the target repository and confirm `queuedLiveMutations === 0`.

![Single-consumer rollback isolation sequence diagram](images/diagrams/consumer-contract-rollback-sequence.svg)

`verifyIndependentRollback(targetRepository, rollbackReceipt, packages)` proves deterministically that stopping and reverting one consumer leaves `Jamula/SoftwareFactory` and every peer consumer unaffected (`SINGLE_REPO_ROLLBACK_VERIFIED`).

---

## 7. Public vs. Private Repository Execution & Rollout Guardrails

| Visibility | `gh-aw` `.lock.yml` + `@copilot` (`copilot-swe-agent[bot]`) + GitHub Actions Automode / `@microsoft/copilot-sdk` `2.0.3` | Repository Cloud Automations | Mandatory Billing & Credential Controls |
| --- | --- | --- | --- |
| `public` | Supported (`copilotCloudAgentSupported: true`) | Not available (`copilotCloudAutomationsSupported: false`) | Account/org-level `$0` overage hard-stops (`paidOverageAllowed: false`) + repo-maintained `creditLimit`/`maxActive` caps, isolated `repo-read-only-shadow` credential (`sharedAdminToken: false`), zero personal PATs |
| `private` / `internal` | Supported (`copilotCloudAgentSupported: true`) | Supported (`copilotCloudAutomationsSupported: true`) | Account/org-level `$0` overage hard-stops (`paidOverageAllowed: false`) + repo-maintained `creditLimit`/`maxActive` caps, isolated `repo-read-only-shadow` credential (`sharedAdminToken: false`), zero personal PATs |

### Preserved per-consumer pilot gates (`M03` → `M04` → `M05`)

While any repository can evaluate offline readiness independently, live rollout across tracked pilots follows `CONSUMER_ROLLOUT_ORDER` and preserves explicit repository-specific requirements:

- **1st Pilot — `Jamula/Spellbook` (`M03.02 P0`, [#11](https://github.com/Jamula/SoftwareFactory/issues/11); offline synthetic profile `example/spellbook` / `ios-webkit-97-90`):** Stage 1 disabled-at-rest files merged in `Jamula/Spellbook#107` (`repositoryId: 1448979947`, `mode: "disabled"`, `killSwitch: true`). Stage 2 remains gated on verified `M01` (`#10`) exit receipts, closed contract [#13](https://github.com/Jamula/SoftwareFactory/issues/13), `Jamula/Spellbook#103` (`>= 90%` branch coverage enforcement alongside `>= 97%` app line coverage), WebKit/iOS/release required check coverage, ruleset/exact-head `APPROVED` review alignment (`#195`/`#194`), `maxActive: 2` concurrency cap, zero production release (`productionReleaseEnabled: false`), and explicit Spellbook-scoped owner `"go"` authorization.
- **2nd Pilot — `Jamula/FamilyTree` (`M04.01 P1`, [#36](https://github.com/Jamula/SoftwareFactory/issues/36); offline synthetic profile `example/family-tree` / `web-genealogy-95-90`):** Gated on verified `M01` (`#10`), `#13`, `#11` Spellbook Stage 2 acceptance, and `Jamula/FamilyTree#128`/`#120`; retains `>= 95%` / `>= 90%` coverage, `maxActive: 1`, strict genealogy private-data isolation (synthetic fixtures only), formal `APPROVED` + independent auth/persistence review, and zero production deploy.
- **3rd Pilot — `Jamula/FamilyHub` (`M05.01 P1`, [#12](https://github.com/Jamula/SoftwareFactory/issues/12); offline synthetic fixture `example/family-hub` / `strict-up-to-date-migration-gated`):**
  - **Live repository vs. synthetic fixture distinction:** The public `Jamula/FamilyHub` repository (`repositoryId: 1431589772`, `visibility: public`) uses **`default_branch: "main"` and `squash`-only merge** (`Default-Ruleset` `25757630`) and is currently **`CONSUMER_FROZEN`** pending post-transfer migration completion (`Jamula/FamilyHub#104`), explicit owner freeze lift (`migrationFreezeClear: true`), `Jamula/FamilyHub#81` exact-head `APPROVED` & required-check (`validate` + `copilot-review`) alignment, strict up-to-date base freshness, production-deployment isolation (`liveProductionDeployAllowed: false` on production-connected `main`), `$0` hard-stop verification (`Jamula/FamilyHub#38`), and upstream `M01` (`#10`) + `#13` + `M03` `Spellbook` (`#11`) + `M04` `FamilyTree` (`#36`) Stage 2 acceptance (`CONSUMER_ROLLOUT_ORDER`).
  - **Synthetic contract fixture (`do not treat as live metadata or weaken`):** `ONBOARDING_STACK_PROFILES['strict-up-to-date-migration-gated']` (`defaultBranch: "trunk"`, `mergeMethod: "merge"`, `100%/100%` profile floor) and the immutable historical receipt `docs/evidence/m05-01-familyhub-shadow-readiness.json` (`example/family-hub`, `96%/92%` local gate fixture) are **synthetic offline test fixtures** proving `LOCAL_GATE_WEAKENED`, `CONSUMER_FROZEN`, and `PRODUCTION_ISOLATION_VIOLATION` fail-closed behavior—never live `Jamula/FamilyHub` branch settings, and never a license to weaken stricter profile or repository gates.

---

## 8. Verify Onboarding Contracts Locally (`$0` Spend, Zero Network)

```bash
node --test \
  tests/engineering-factory/profiles.test.mjs \
  tests/engineering-factory/consumer-onboarding.test.mjs \
  tests/engineering-factory/spellbook-pilot-readiness.test.mjs \
  tests/engineering-factory/familytree-pilot-readiness.test.mjs \
  tests/engineering-factory/familyhub-pilot-readiness.test.mjs
```

Next, read the [KPI & decentralized telemetry specification](kpi-metrics.md) to verify delivery speed, quality, rework, and `$0` spend across opted-in repositories.
