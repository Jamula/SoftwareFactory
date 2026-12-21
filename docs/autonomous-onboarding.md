# Autonomous zero-copy onboarding

`tools/engineering-coordinator/autonomous-onboarding.mjs` coordinates the
reviewable, offline part of consumer onboarding. It is metadata-only: it does
not read consumer source, execute consumer code, contact a provider, create
issues or pull requests, change rulesets, dispatch workflows, provision
credentials, deploy, merge, or spend.

The coordinator reuses these existing evaluators instead of reimplementing
their contracts:

- `buildReadOnlyOnboardingPlan` for zero-copy consumer wiring and local-gate
  preservation.
- `auditOnboardingIssuesAndMilestones` for open issue and milestone readiness.
- `auditRepositoryIssueReadiness` for the canonical issue-body readiness
  parser.
- `evaluateConsumerGoApproval` for the durable consumer go boundary.

See [consumer onboarding](consumer-onboarding.md) and the
[cloud-agent issue readiness gate](cloud-agent-admission.md) for the underlying
contracts.

## Remaining proof and ownership

SoftwareFactory itself is the first onboarding target. Prove its native
GitHub-hosted delivery through the [M01 baseline and cohort](roadmap.md#restore-the-baseline-then-onboard-softwarefactory)
with per-cycle security and quality evidence. Do not run external consumer
self-enrollment against `Jamula/SoftwareFactory`. External read-only preparation
is not external onboarding acceptance or authority to run Stage 1/2.

The [remaining-work plan](roadmap.md#consumers-and-travel-onboarding) separates
three decisions. [#193](https://github.com/Jamula/SoftwareFactory/issues/193)
owns the portable package, current immutable pins, upgrade/rollback and
historical governance reconciliation. [#230](https://github.com/Jamula/SoftwareFactory/issues/230)
owns the separately authorized hosted Stage 0/1 proof on one ready target.
[#11](https://github.com/Jamula/SoftwareFactory/issues/11) owns Spellbook's first
Stage 2 acceptance. A package test, disabled wiring merge, or denied discovery
must not be counted in the next stage.

Before any hosted proof, agree the target, exact owner authorization, scope
and [acceptance cases](acceptance-test-plan.md#consumer-onboarding-and-rollout).
Read complete issue/milestone, check, ruleset, ownership and existing-path
metadata for one authorized repository. Measure end-to-end wall time, not
just the evidence freshness window: at most `300000` ms for Stage 0 and
`900000` ms for Stage 1 generation once prerequisites are verified. If an
existing policy/caller would be overwritten or a gate is missing, keep the
result blocked and preserve the finding without changing the consumer.
The output is a review-only disabled wiring plan. Stage 2 still requires
consolidated M01 acceptance, separately approved target scope and the ordered
consumer receipts; the Stage 0/1 authorization cannot grant it.

### Travel onboarding design

[#316](https://github.com/Jamula/SoftwareFactory/issues/316) uses the same
contract on `Jamula/Travel`; it does not add a Travel-specific orchestrator.
An initial metadata read is not a deterministic Stage 0 receipt. Start by
agreeing on native Travel milestones, approved work, and the .NET check and
coverage contract. Verify both the requested `95/95` floor and any stricter
effective gate without assuming a coverage rule creates a working producer.
Propose only disabled, SHA-pinned, Travel-owned wiring after discovery passes.
Follow the [Travel test cases](acceptance-test-plan.md#travel-onboarding) for
receipt, rollback, and privacy boundaries. Keep real travel records, booking
identifiers, and reservation systems outside fixtures, logs and automation.
Travel's release and learning permissions are separate from onboarding and
delivery approval.

## State machine

| State | Entry | Exit |
| --- | --- | --- |
| Stage 0: discovery and audit | Fresh, owner-authorized repository, ruleset, issue, milestone, coverage, billing, and privacy evidence | Deterministic readiness report and a valid disabled-at-rest plan |
| Stage 1: wiring plan | Stage 0 ready result | Review-only patchset with zero copied engine files, no overwrite, preserved gates, and one-commit rollback |
| Stage 2: owner-gated go evaluation | Stage 1 plan and durable, non-synthetic owner evidence | A fail-closed offline decision; live transition remains unimplemented |

Every transition returns `{valid, ready, stage, reason}`. `readOnly`,
`offline`, and `mutatesGitHub: false` make the no-mutation boundary explicit.
Unknown, malformed, proxied, accessor-backed, stale, ambiguous, or mismatched
evidence is denied with a stable reason code.

## Stage 0 evidence contract

`evaluateAutonomousStage0` accepts one plain-data input:

```js
{
  schemaVersion: 1,
  repository: "example/consumer",
  repositoryId: 123,
  nowMs: 1800000000000,
  maxAgeMs: 300000,
  discovery: {
    repository: "example/consumer",
    repositoryId: 123,
    headSha: "<same exact 40-hex evidence repository head>",
    observedAtMs: 1799999999000,
    pinnedFactorySha: "<immutable 40-hex workflow SHA>",
    stackProfile: "baseline-95-90",
    mode: "existing-repository",
    discoveredRepository: {
      defaultBranch: "main",
      mergeMethod: "squash",
      checks: [{name: "build-test", appId: 12345}],
      reviewers: ["example-owner"],
      owners: [{prefix: "src/", owner: "example-owner"}],
      coverage: {line: 95, branch: 90},
      maxConcurrency: 1,
      // Path strings only; file contents are not accepted.
      existingFiles: []
    },
    optInComponents: [
      "reusable-automode-enqueue",
      "reusable-kpi-telemetry",
      "reusable-board-pages"
    ]
  },
  evidence: {
    repository: {/* identity, head, owner authorization, freshness */},
    ruleset: {/* same repository and ID, checks, approval, freshness */},
    issues: {/* same repository and ID, complete issue/milestone inventory */},
    coverage: {
      repository: "example/consumer",
      repositoryId: 123,
      headSha: "<same exact 40-hex head>",
      expectedComponents: ["consumer-app"],
      coverageReports: [{
        component: "consumer-app",
        head: "<same exact 40-hex head>",
        lines: 9550,
        lineTotal: 10000,
        branches: 9075,
        branchTotal: 10000
      }],
      overall: {
        repository: "example/consumer",
        repositoryId: 123,
        headSha: "<same exact 40-hex head>",
        lines: 9550,
        lineTotal: 10000,
        branches: 9075,
        branchTotal: 10000
      },
      observedAtMs: 1799999999000
    },
    budget: {/* repository/account identity, meter attribution, verified $0 hard stop */},
    privacy: {/* metadata-only, isolated, no export evidence */}
  }
}
```

The full field set is defined by the evaluator and exercised in
`tests/engineering-coordinator/autonomous-onboarding.test.mjs`. All evidence
must be no older than `maxAgeMs`, never exceed five minutes, and bind to the
same repository, repository ID, and exact `headSha`. A Stage 0 report blocks
on missing inventory, stale evidence, discovered-branch divergence from
verified repository/ruleset branch evidence, ruleset weakening, unready
open-work records, cross-repository ruleset, issue, coverage, or budget
records, missing readiness sections, inadequate coverage, and privacy leakage.
The planned branch must match both verified repository and ruleset evidence,
and a discovered `squash` merge method is required before Squash Merge Queue
readiness can be accepted. Required checks are compared bidirectionally:
neither discovery nor verified ruleset evidence may contain an extra check.
Coverage evidence is count-based: the complete component inventory and
overall repository totals must match, and component and aggregate percentages
are derived without rounding before the finite fractional policy floors are
enforced. Coverage-gate denials retain the shared verifier's reason and
details while preserving the stable top-level `COVERAGE_GATE_WEAKENED` reason.
Existing-file inventories are path-only metadata and reject content
objects. The discovery inventory observation must be fresh and no older than
the verified repository-head observation, preventing a newer head from being
paired with stale zero-overwrite path evidence. Optional documented branchless
components use the shared `coverage-evidence` shape: each exact-head `0/0`
report requires a substantive justification reviewed by an authorized
non-bot reviewer, while line counts and repository totals remain enforced.
An explicitly present `branchless` field must be a dense array; the canonical
bot classifier also rejects connector logins such as
`chatgpt-codex-connector` as reviewers.

Accepted Stage 0 output now includes an exact transition receipt bound to the
repository slug, immutable repository ID, explicit owner authorization, and
the disabled-only Stage 1 destination. Stage 1 rejects missing, normalized,
case-changed, consent-weakened, or replay-mismatched transition evidence
before it accepts the disabled wiring plan. Stage 0 also reports the observed
fresh-evidence window against a `300000` ms deadline. That window is not a
claim that hosted collection completed within five minutes: until a trusted
hosted receipt supplies the wall-clock duration, the receipt remains
`accepted: false` with `LIVE_HOSTED_COLLECTION_TIMING_REQUIRED`.
Legacy version-1 Stage 0 artifacts that predate the additive transition and
timing receipts remain replayable because Stage 1 rebuilds and compares the
canonical accepted source snapshot; current outputs always include both
receipts.

Closed historical issues and unreferenced closed milestones are skipped by
the reused audits. Every open issue and milestone must be substantive:
placeholder, HTML-entity-only, markup-only, `TBD.`, `N/A.`, and pending values
do not count. Markdown and visible HTML headings, inline-fence formatting,
trailing colons, aliases, comments, and nested heading sections are normalized
by the shared readiness parsers. Denials retain every open-milestone finding,
remediation item, and failing milestone ID. When milestone open-issue metadata
is lower than the listed open-issue inventory it is denied. Where the two
issue-readiness audits disagree, their per-issue reasons are merged and
deduplicated. When `backlogDiscovery` is present,
its milestones and issues must exactly match the audited inventory and every
prioritized issue must remain ready.

Budget evidence must bind to the repository and repository ID, identify the
trusted consumer owner account scope, preserve repository-level attribution
for Actions, storage, sandbox, and AI-credit meters, and include both
account-level hard-stop evidence and a fresh hard-stop receipt. Included usage
may be non-zero, but incremental billed usage must remain zero. Positive
`gh-aw` soft caps alone are not billing proof, and both the fixed verifier
window and caller-supplied `maxAgeMs` apply to the hard-stop observation.
The receipt itself must repeat the billed account scope and cover Actions
compute, artifact storage, Cloud Sandbox, and AI-credit product scopes. Its
binding is replayed at Stage 1.
Nested discovery identity and budget values are canonicalized as hook-free
data before normalization, so malformed, proxied, or accessor-backed values
are denied without invoking hooks.

## Stage 1 disabled-at-rest plan

`planAutonomousStage1Wiring` replays Stage 0 from the source snapshot before
accepting the result. The caller must provide `evaluationNowMs`; it cannot
precede Stage 0 or exceed one minute of clock skew, and all evidence plus the
hard-stop receipt is rechecked for freshness at that timestamp. Stage 0
captures a deep-frozen, hook-free canonical snapshot of the accepted
evaluation and plan. Canonicalization memoizes shared acyclic data while
still rejecting cycles and depth-limit bypasses. Stage 1 canonicalizes the
supplied plan again and requires coverage and concurrency values to be
hook-free primitive numbers before comparing them. It also requires exact
bidirectional equality of the replayed policy, checks, planned files,
component selection, and rollback plan against that snapshot and rejects any
post-acceptance mutation. The Stage 1 result carries the replayed repository
slug, ID, and trusted billing attribution for Stage 2 comparison. The
generated plan contains:

- `.github/softwarefactory-policy.json` with `mode: "disabled"` and
  `killSwitch: true`.
- SHA-pinned shadow replay and the three Wave 2 reusable workflow callers.
- `.github/ISSUE_TEMPLATE/factory-task.yml`.
- Optional Copilot setup and Dependabot configuration already validated by
  `buildReadOnlyOnboardingPlan`.

The plan copies `0` `.mjs` or `.cs` engine files, overwrites `0` existing
files, retains all stronger checks, reviewers, coverage floors, and
concurrency constraints, and records a single-commit revert. Proposed runtime
mutations are rejected; generated paths are a human-reviewed patch plan, not
permission to write. Existing policy, workflow, issue-template, or alias
conflicts fail closed, including existing paths that are ancestors or
descendants of a generated path. The appended issue template rejects both
case-insensitive `.yml` and `.yaml` spellings, including directory collisions.
Stage 1 also carries the accepted `maxAiCredits` and `maxDailyAiCredits` into
the disabled `gh-aw` contract instead of replacing stricter caps with defaults.
Its own transition receipt is bound to the same repository, ID, and explicit
owner authorization and names the Stage 2 owner gate without enabling it.
Stage 2 rejects a missing or weakened transition receipt before evaluating
the still-unimplemented live transition.

## Default-off `gh-aw` onboarding contract

`.github/workflows/autonomous-onboarding.md` and its compiler-generated
`.lock.yml` implement this workflow as a manual dispatch behind both
`FACTORY_GHAW_ENABLED` and `FACTORY_GHAW_ONBOARDING_ENABLED`, plus a literal
`owner_authorized == true` activation condition. Recompile only against the
pinned `github/gh-aw` `v1.4.8` commit shared by the protected workflow migration.
The factory orchestrator and autonomous onboarding retain independent policy
contracts while using the same verified compiler and action commit.

```sh
gh aw compile autonomous-onboarding --staged --no-check-update \
  --gh-aw-ref 8320375318b28229673a6b518c5208d774f7f30c
```

The dispatch accepts exactly the target repository, immutable numeric ID,
verified factory workflow SHA, one of the three collector-supported
squash profiles (`baseline-95-90`, `ios-webkit-97-90`, or
`web-genealogy-95-90`), and separate owner authorization. The cataloged
`strict-up-to-date-migration-gated` profile remains available to the
standalone onboarding evaluator as a synthetic/offline contract, but is not a
workflow dispatch option until the collector and Stage 0 can satisfy its
locked `trunk` + `merge` requirements. Dispatch inputs stay in the trusted
event-file boundary and are never interpolated into the model prompt or a
shell. The compiled model job remains explicitly non-executing
(`jobs.agent.if: false`); the deterministic
custom jobs own collection and evaluation. The disabled model job has no bash
or edit tool, exposes only an allowlisted metadata subset of local GitHub
tools, has read-only repository, issue, pull-request, check, and Actions
scopes, and explicitly denies `id-token`. The activation and conclusion helper
jobs also explicitly deny `id-token`; the verifier rejects `write` on those
compiler-managed helper jobs as well as on the model and custom evaluation jobs.
GitHub-managed
`copilot-requests: write` is the inference identity; no personal Copilot PAT is
referenced. The compiled `conclusion` safe-output job also has
`actions: read` plus `issues: write`; this compiler-managed grant supports its
reporting scaffold, but automatic issue/comment/failure/missing/incomplete
reports are disabled and the `noop` safe output remains staged. Threat scanning
and that staged `noop` are separate compiler-managed jobs. The sparse checkout
is bound to the exact workflow SHA, PR checkout is disabled, and it never checks
out the consumer. The workflow does not expose a consumer PR, approval,
dispatch, merge, deployment, or credential action.

The `stage-0-discovery` custom job is independent of model authority. It runs
`autonomous-onboarding-collector.mjs` with a fixed public-REST endpoint list,
bounded pagination and response size, exact-head re-read, and fail-closed
`DISCOVERY_INVENTORY_INCOMPLETE` handling. It combines only collected metadata
with owner-supplied reviewers, ownership, coverage, budget, and privacy
evidence from `FACTORY_GHAW_ONBOARDING_EVALUATION_EVIDENCE`, then invokes both
Stage 0 and Stage 1 evaluators. The job uploads a sanitized report and exact
`plannedFiles` JSON for one day. The upload step accepts only an empty/default
or literal `1` retention setting and is skipped for every override; the
downstream evaluation then fails when the required artifact is absent. Raw
issue and milestone bodies are retained only in memory for deterministic
auditing and are never written to the artifact. Private consumers remain
unsupported here and must use a separate
consumer-scoped private execution boundary. Classic target-branch protection
and ruleset-bypass metadata that requires Administration read access also must
come from that owner-approved target-scoped boundary; an absent or unauthorized
token is a fail-closed blocker rather than a reason to broaden this workflow's
SoftwareFactory token.

The collector independently requires the dispatch's `owner_authorized` value
to be exactly true instead of inferring authorization from the presence of
owner-managed evaluation evidence. A successful artifact is classified as
`blocked-owner-action-required` and records `0` copied engine files,
overwrites, gate regressions, live mutations, and deployments, plus the
one-commit rollback plan. It explicitly records both remaining gates:
`LIVE_GO_TRANSITION_UNIMPLEMENTED` for live owner-go and
`LIVE_HOSTED_CONSUMER_RECEIPT_REQUIRED` for authenticated hosted-consumer
proof. This receipt is review evidence, not activation authorization.

Before the agent or detection job is schedulable, the custom
`pre-inference-admission` prerequisite requires the owner-managed
`FACTORY_GHAW_ONBOARDING_ADMISSION_EVIDENCE` repository secret. Its compact
JSON form binds `Jamula/SoftwareFactory` (`1471342715`), a billed account
scope, affirmative authority and entitlement verification, a
`source: "verified"` / `isEstimated: false` accounting record, positive net
remaining included AI credits after authoritative reserved and active
commitments, and the combined 200-credit agent-plus-detection run allowance to
a fresh enforceable hard-stop receipt. The reservation records must name the
same billed account and a verified reservation ID. The same owner-managed
evidence must bind a fresh, explicitly authorized public target repository and
ID, preventing private-consumer content from entering the public runner
boundary. The receipt must repeat the billed account, enumerate the Actions
compute, artifact storage, Cloud Sandbox, and AI-credit product scopes, retain
included-only billing, disable overage, enforce the hard stop, and record
`paidUsageMicros: 0`. Missing, malformed, stale, estimated, mismatched, private,
paid, or exhausted evidence fails the prerequisite before inference and skips
both agent and detection jobs. The main and detection `100`-credit caps remain
runtime limits, with a separate `1000` daily guardrail. The daily guardrail is
not admission evidence. Accounting and hard-stop evidence must both be no
older than 60 seconds at admission.

`GHAW_ONBOARDING_WORKFLOW_CONTRACT` version `2` is the canonical verifier
input; version-1 contracts fail with `GHAW_CONTRACT_VERSION_UNSUPPORTED`
because they cannot assert the discovery duration:

- `enabled: false`.
- `safeOutputs.staged: true`.
- positive, bounded `maxAiCredits: 100` and
  `maxDailyAiCredits: 1000`; the daily cap is not admission evidence.
- A read-only discovery maximum duration of `300000` ms. The verifier treats
  a missing, non-positive, or longer duration as invalid contract evidence.
- Read-only `contents: read`, `issues: read`, `pull-requests: read`,
  `checks: read`, and `actions: read` discovery for private-consumer metadata;
  any write scope is rejected.
- A distinct write/PR job, disabled by default, owner-approved, and gated
  after threat scanning.
- Metadata-only untrusted input, never executed in a shell and never
  forwarded to the write job.

`verifyGhAwOnboardingContract` rejects any deviation. It verifies a contract;
it requires the distinct canonical `stage-0-discovery` and
`stage-1-reviewable-pr` job names and does not create, compile, enable, or
dispatch a workflow. The executable workflow remains discovery-only: its Stage
1 patch and disabled policy are report data, and its future abstract write job
is absent rather than enabled. Soft caps are not proof of billing safety; the
separate verified account-level `$0` overage hard stop remains mandatory.

## Stage 2 remains an offline owner gate

`evaluateAutonomousStage2Go` requires a valid Stage 1 plan plus:

- non-synthetic, durable `github-reviewed-pr` or `github-issue-approval`
  evidence;
- explicit authorization by a human repository owner;
- hardened rules, independent formal `APPROVED` review, and Squash Merge
  Queue;
- verified repo-scoped credentials and `$0` overage hard stops; and
- offline evaluation.

Synthetic proof, bots, proxies, chat approvals, missing owner authorization,
weak governance, or missing billing proof fail closed. Even fully supplied
explicit-owner evidence remains `LIVE_GO_TRANSITION_UNIMPLEMENTED`: this
module cannot activate, dispatch, or mutate a consumer. Stage 2 requires the
Stage 1 replayed repository slug, ID, and billing attribution to match the
go-approval target exactly, and accepts only the `live-autonomous-delivery`
target stage.

## External acceptance gates

Local evaluation proves deterministic Stage 0, Stage 1, and negative Stage 2
behavior only. Actual authorized-consumer Stage 0/1 proof (for example,
`Jamula/FamilyTree`), exact-head independent `APPROVED` review, pinned hosted
CI, Squash Merge Queue landing, and separate owner authorization for any live
Stage 2 transition remain externally gated.
