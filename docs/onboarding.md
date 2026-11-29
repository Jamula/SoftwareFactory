# Decentralized Repository Onboarding Guide

SoftwareFactory is an **opt-in, repository-local, zero-copy engineering pattern** orchestrated natively on GitHub. Each repository owns its authoritative GitHub Issues backlog, branch rulesets, local CI checks, credentials, `$0` billing hard-stops, and kill switch—with **zero centralized orchestrator, zero shared admin tokens, and zero copied evaluator `.mjs` files**.

> **Activation & governance boundary:** Offline planning and disabled-at-rest shadow verification never grant live dispatch, merge, or deployment authority. Live consumer adoption remains gated on verified `M01` ([#10](https://github.com/Jamula/SoftwareFactory/issues/10)) Customer One proof, explicit per-repository owner authorization (`ownerAuthorized: true`), verified `$0` overage hard-stops ([#105](https://github.com/Jamula/SoftwareFactory/issues/105)), and every repository-specific security, coverage, review, and release gate. For low-level verifier schemas and denial reason codes, see [consumer onboarding reference](consumer-onboarding.md) and [consumer adoption contract](consumer-adoption-contract.md).

![Shared versioned SoftwareFactory core and isolated consumer repository boundaries](images/architecture.svg)

---

## 1. Core Principles of the Decentralized Opt-In Model

1. **Repository sovereignty (zero central orchestrator):**
   - GitHub Issues, pull requests, branch rulesets, and Merge Queue inside the target repository remain the **sole authoritative backlog and merge authority** (`competingBacklogsCreated === 0`, `mandatoryExternalServices === 0`).
   - Repository names never grant authorization; enrollment binds to an immutable numeric `repositoryId` (never SoftwareFactory's `1471342715`) and explicit `ownerAuthorized: true`.
2. **Zero-copy reuse via immutable 40-hex SHA pins:**
   - Repositories consume SoftwareFactory surfaces through thin `workflow_call` callers pinned to reviewed 40-lowercase-hex commit SHAs plus a local `.github/softwarefactory-policy.json`—never by copying `tools/engineering-factory/*.mjs` into consumer repositories.
   - Branch or tag refs (`@main`, `@v1.0.0`), short/uppercase SHAs, and mismatched internal `checkoutRef` SHAs fail closed immediately (`PIN_REF_NOT_IMMUTABLE_SHA`, `PIN_SHA_MISMATCH` in `verifyWorkflowPin`).
3. **Stronger local gates always win:**
   - The shared consumer floor is `>= 95%` source-line and `>= 90%` branch coverage per executable component and overall (`SoftwareFactory` itself enforces `>= 98%` / `>= 95%`).
   - Any stricter local coverage floor, required check producer (`appId`), concurrency cap (`maxActive <= maxConcurrency`), strict base-freshness rule, migration-freeze gate (`migrationFreezeClear`), or formal exact-head `APPROVED` review rule is preserved intact; lowering any local gate fails closed (`LOCAL_GATE_WEAKENED`).
4. **Per-repository credential, failure, and `$0` spend isolation:**
   - Shadow metadata access uses a repository-scoped `repo-read-only-shadow` credential (`sharedAdminToken: false`, `persistedInCheckout: false`, unique `credentialId` per repository) and zero personal PATs in Actions secrets.
   - Every repository enforces independent provider-level `$0` overage hard-stops (`paidOverageAllowed: false`, `incrementalBilledUsdCents === 0`) across AI Credits (`1 AI credit = $0.01`), Copilot Premium Requests, and Cloud Sandboxes/Actions ([#105](https://github.com/Jamula/SoftwareFactory/issues/105)).
   - Tripping a `killSwitch` or rolling back one repository in `1` commit leaves `Jamula/SoftwareFactory` and all peer repositories untouched (`SINGLE_REPO_ROLLBACK_VERIFIED`).

---

## 2. À-la-Carte Component Menu (Shipped vs. Planned)

Repositories adopt only the surfaces they need. The table below distinguishes **shipped, verified interfaces on `main`** from **planned capabilities** currently tracked in open issues—do not wire unmerged workflows or speculative inputs before their interfaces and commit SHAs land on `main`.

| Capability | Status on `main` | Authoritative Surface / Tracking Issue | Isolation & Zero-Copy Contract |
| --- | --- | --- | --- |
| **Synthetic shadow replay (`workflow_call`)** | **Shipped (`v1`)** | `.github/workflows/shadow-tests.yml` (`CONSUMER_COMPONENT_CATALOG`: `shadow-replay-workflow`) | Thin caller with `permissions: contents: read` and `persist-credentials: false`; dual 40-hex SHA verified by `verifyWorkflowPin` |
| **Read-only onboarding planner & contract verifier** | **Shipped (`v1`)** | `tools/engineering-factory/consumer-onboarding.mjs` (`buildReadOnlyOnboardingPlan`, `planConsumerBootstrap`, `verifyConsumerOnboardingPackage`, `evaluateConsumerOnboardingSuccess`) | Metadata-only (`<= 5` user settings, `0` live mutations, `0` overwritten files, `$0` spend); also exposed via shipped `stdio` MCP tool `build_consumer_onboarding_plan` |
| **Deterministic gate evaluator (`core.mjs`)** | **Shipped (`v1`)** | `tools/engineering-factory/core.mjs` (`evaluate`, `validPolicy`; MCP tool `evaluate_gate_status`) | Pure snapshot evaluation (`shadow: true`, `externalMergeAuthorityOnly: true`); rejects `COMMENTED` bot approvals on consumers |
| **Read-only `stdio` MCP server (`8` tools)** | **Shipped (`1.0.0`)** | `bin/softwarefactory-mcp.mjs` (`tools/engineering-factory/mcp-agent-connector.mjs`) | Local `stdio` JSON-RPC `2.0` (`<= 64 KiB`, `readOnlyHint: true`); consumer context requires operator-supplied `SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES` |
| **Isolated Aspire `17.0.0` / loopback OTLP pattern** | **Shipped (reference)** | [Aspire consumer reference](aspire-consumer-reference.md) | Authenticated loopback (`127.0.0.1` / `[::1]`) OTLP only; zero cross-repo secrets or remote telemetry collectors |
| **Portable `softwarefactory-onboard` skill, custom agent & prompt** | **Planned ([#193](https://github.com/Jamula/SoftwareFactory/issues/193))** | Tracked in `#193` (`.github/skills/`, `.github/agents/`, `.github/prompts/`) | Interactive read-only Stage 0 repository inspection and zero-copy caller generation; use `buildReadOnlyOnboardingPlan` / `build_consumer_onboarding_plan` until `#193` lands |
| **Parameterized reusable Automode enqueue, KPI telemetry & Live Board workflows** | **Planned ([#195](https://github.com/Jamula/SoftwareFactory/issues/195))** | Tracked in `#195` (reusable `workflow_call` surfaces driven by caller `.github/softwarefactory-policy.json`) | Today only `.github/workflows/shadow-tests.yml` exposes `workflow_call`; wait for `#195` to merge and verify its 40-hex SHA before adding operational `workflow_call` callers |
| **Server-hosted Streamable HTTP MCP transport** | **Planned ([#197](https://github.com/Jamula/SoftwareFactory/issues/197))** | Tracked in `#197` (stateless Streamable HTTP alongside `stdio`) | Only local `stdio` (`bin/softwarefactory-mcp.mjs`) is active today; coordinate with `#197` before configuring remote HTTP MCP clients |

---

## 3. 3-Stage Onboarding Journey (Discovery → Shadow PR → Unattended Acceptance)

Onboarding separates read-only planning (`Stage 0`) and disabled-at-rest wiring (`Stage 1`) from real unattended autonomous delivery (`Stage 2`), scored deterministically by `evaluateConsumerOnboardingSuccess(input)` in `tools/engineering-factory/consumer-onboarding.mjs`.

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

> **Note on interactive onboarding (`#193`, planned):** Once [#193](https://github.com/Jamula/SoftwareFactory/issues/193) lands and is verified on `main`, teams will also be able to invoke the portable `softwarefactory-onboard` skill/agent/prompt directly inside a target repository to gather `discoveredRepository` metadata via read-only inspection and emit the same zero-copy files. Today, invoke `buildReadOnlyOnboardingPlan` directly or through the shipped `stdio` MCP tool `build_consumer_onboarding_plan`.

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

### Stage 2 — Autonomous Acceptance (`STAGE_2_AUTONOMOUS_ACCEPTED`)

Merging a disabled shadow PR never counts as full autonomous acceptance. `evaluateConsumerOnboardingSuccess` grants `STAGE_2_AUTONOMOUS_ACCEPTED` (`accepted: true`, `autonomousAccepted: true`, `liveActivation: false`) **only** when all Stage 0 + Stage 1 gates pass **and** a non-synthetic (`synthetic === false`) receipt bound to the exact `repository` and `repositoryId` (`AUTONOMOUS_PROOF_REPO_MISMATCH` on cross-repo reuse; `SYNTHETIC_RUN_CANNOT_ACCEPT_STAGE_2` on synthetic fixtures) proves:

- `unattendedCopilotIssuesLanded >= 1` by `@copilot` (`copilot-swe-agent[bot]`) onto the healthy protected `defaultBranch` with bounded scope and exact-head `APPROVED` review.
- `humanInterventions === 0`, `unauthorizedWrites === 0`, `productionDeployments === 0`, and `incrementalBilledUsdCents === 0` (`$0.00`).

---

## 4. Upstream Propagation via SHA-Pinned `workflow_call` + Dependabot

Because opted-in repositories reference `Jamula/SoftwareFactory` workflows by immutable 40-hex commit SHA instead of copying code, upstream engine improvements propagate cleanly through standard GitHub pull requests:

1. **Configure GitHub Actions Dependabot updates** in the target repository (`.github/dependabot.yml` with `package-ecosystem: "github-actions"`):

   ```yaml
   version: 2
   updates:
     - package-ecosystem: "github-actions"
       directory: "/"
       schedule:
         interval: "weekly"
   ```

2. **Reviewable SHA-bump pull requests:** When `Jamula/SoftwareFactory` ships an updated reusable workflow commit, Dependabot opens a normal PR in each opted-in repository updating the 40-hex `@<sha>` pin—without copying `.mjs` modules or pushing unsolicited cross-repo commits.
3. **Dual-SHA & local-gate verification on every upgrade:** Each upgrade PR runs through the target repository's own required checks, exact-head `APPROVED` review, rulesets, and `verifyWorkflowPin` check (confirming both the called workflow SHA and its internal `checkoutRef` SHA are reviewed and immutable). Repositories can hold, skip, or revert any upgrade independently.

---

## 5. Independent `1`-Commit Rollback

Any opted-in repository can pause immediately or roll back completely without touching `Jamula/SoftwareFactory` or peer repositories:

1. **Immediate stop:** Keep or set `"mode": "disabled"` and `"killSwitch": true` in `.github/softwarefactory-policy.json` (evaluates immediately to `STOPPED`).
2. **Credential revocation:** Revoke only the target repository's isolated `credentialId`.
3. **Single-commit revert:** Revert the 2-file onboarding commit (`commitsToRevert === 1`) via a reviewed PR on the target repository and confirm `queuedLiveMutations === 0`.

![Single-consumer rollback isolation sequence diagram](images/diagrams/consumer-contract-rollback-sequence.svg)

`verifyIndependentRollback(targetRepository, rollbackReceipt, packages)` proves deterministically that stopping and reverting one consumer leaves `Jamula/SoftwareFactory` and every peer consumer unaffected (`SINGLE_REPO_ROLLBACK_VERIFIED`).

---

## 6. Public vs. Private Repository Execution & Rollout Guardrails

| Visibility | `gh-aw` `.lock.yml` + `@copilot` (`copilot-swe-agent[bot]`) + GitHub Actions Automode / `@microsoft/copilot-sdk` `2.0.3` | Repository Cloud Automations | Mandatory Billing & Credential Controls |
| --- | --- | --- | --- |
| `public` | Supported (`copilotCloudAgentSupported: true`) | Not available (`copilotCloudAutomationsSupported: false`) | Per-repo `$0` overage hard-stops (`paidOverageAllowed: false`), isolated `repo-read-only-shadow` credential (`sharedAdminToken: false`), zero personal PATs |
| `private` / `internal` | Supported (`copilotCloudAgentSupported: true`) | Supported (`copilotCloudAutomationsSupported: true`) | Per-repo `$0` overage hard-stops (`paidOverageAllowed: false`), isolated `repo-read-only-shadow` credential (`sharedAdminToken: false`), zero personal PATs |

### Preserved per-consumer pilot gates (`M03` → `M04` → `M05`)

While any repository can evaluate offline readiness independently, live rollout across tracked pilots preserves explicit repository-specific requirements (`CONSUMER_ROLLOUT_ORDER`):

- **1st Pilot — `Jamula/Spellbook` (`M03.02 P0`, [#11](https://github.com/Jamula/SoftwareFactory/issues/11); offline profile `ios-webkit-97-90`):** Gated on `M01` (`#10`), closed contract [#13](https://github.com/Jamula/SoftwareFactory/issues/13), and `Jamula/Spellbook#103`; retains `>= 97%` app line / `>= 90%` branch coverage, WebKit/iOS/release check producers, formal `APPROVED` review, `maxActive: 2` concurrency cap, and zero production release.
- **2nd Pilot — `Jamula/FamilyTree` (`M04.01 P1`, [#36](https://github.com/Jamula/SoftwareFactory/issues/36); offline profile `web-genealogy-95-90`):** Gated on `M01` (`#10`), `#13`, `#11` Spellbook acceptance, and `Jamula/FamilyTree#128`/`#120`; retains `>= 95%` / `>= 90%` coverage, `maxActive: 1`, strict genealogy private-data isolation (synthetic fixtures only), independent auth/persistence review, and zero production deploy.
- **3rd Pilot — `FamilyHub` (`M05.01 P1`, [#12](https://github.com/Jamula/SoftwareFactory/issues/12); offline profile `strict-up-to-date-migration-gated`):** Gated on `M01` (`#10`), `#13`, `#11` Spellbook acceptance, verified repository identity, and explicit owner migration-freeze clearance (`migrationFreezeClear: true`); retains `trunk` strict up-to-date base freshness, formal exact-head `APPROVED` review, and production isolation.

---

## 7. Verify Onboarding Contracts Locally (`$0` Spend, Zero Network)

```bash
node --test \
  tests/engineering-factory/profiles.test.mjs \
  tests/engineering-factory/consumer-onboarding.test.mjs \
  tests/engineering-factory/spellbook-pilot-readiness.test.mjs \
  tests/engineering-factory/familytree-pilot-readiness.test.mjs \
  tests/engineering-factory/familyhub-pilot-readiness.test.mjs
```

Next, read the [KPI & decentralized telemetry specification](kpi-metrics.md) to verify delivery speed, quality, rework, and `$0` spend across opted-in repositories.
