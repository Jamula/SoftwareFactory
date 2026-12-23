# GitHub Agentic Workflows (`gh-aw`) Outer Orchestration & Git-Ref CAS Queue

Relates to [#4](https://github.com/Jamula/SoftwareFactory/issues/4), [#5](https://github.com/Jamula/SoftwareFactory/issues/5), and [#6](https://github.com/Jamula/SoftwareFactory/issues/6) (`M01.01`, `M01.03`, `M01.04`).

SoftwareFactory standardizes `M01` outer orchestration on **GitHub Agentic Workflows (`github/gh-aw`)** compiled to an immutable SHA-pinned `.lock.yml` workflow, paired with a zero-cost, non-force **git-ref Compare-and-Swap (`CAS`)** queue and lease state machine on ruleset-protected `refs/heads/work-queue` and SoftwareFactory's deterministic file-set lane, bounded-TTL, and native Squash Merge Queue moat.

---

## 1. Lock Verification Contract (`tools/engineering-factory/gh-aw-lock-verifier.mjs`)

`verifyGhAwWorkflowLock({ markdownSource, lockYamlSource, pinnedRelease, workQueueProtocol, workQueueRef, trustedControlPlaneShas, trustedDetectionScriptSha256s, trustedPolicyScanRunSha256s })` and `verifyEventTriggerMatrix(lockYamlSource, options)` are pure, deterministic, zero-network/zero-filesystem fail-closed evaluators that validate `.github/workflows/*.md` and compiled `.github/workflows/*.lock.yml` pairs and `#5`'s GitHub event + 10-minute recovery trigger contract before execution or CI acceptance:

| Verification rule | Enforced invariant | Fail-closed reason |
| --- | --- | --- |
| Strict input & proxy guard | Checks `types.isProxy(v)` **before** `Array.isArray(v)` (safe on revoked proxies), plain prototypes, dense 40/64-hex allowlists, and own enumerable data descriptors; rejects tabs/control characters | `INVALID_LOCK_INPUT` |
| Canonical `gh-aw` frontmatter & body SHA-256 binding | Computes `computeFrontmatterSha256` over sorted-key canonical JSON (`frontmatter-text`, plus `template-expressions` for `env.`/`vars.` interpolations or `body-text` when `inlined-imports: true`) and `computeBodySha256` matching `github/gh-aw` `v1.4.8` (`8320375318b28229673a6b518c5208d774f7f30c`), verifying `# gh-aw-metadata:` JSON (`schema_version` `v1`–`v4`, `frontmatter_hash`, optional `body_hash`, `compiler_version`) or legacy `# frontmatter-hash: <64-hex>` | `INVALID_FRONTMATTER`, `INVALID_LOCK_METADATA`, `FRONTMATTER_HASH_MISSING`, `FRONTMATTER_HASH_MISMATCH`, `BODY_HASH_MISMATCH` |
| Pinned `github/gh-aw` release & protocol compatibility | Verifies both protected workflows against `v1.4.8` (`8320375318b28229673a6b518c5208d774f7f30c`), including `compiler_version`, generated `github/gh-aw/actions/setup` refs, and the work-queue replay pin. The factory orchestrator does not enable the v1.4.8 built-in queue reader: its deterministic jobs preserve the repository's Protocol v3 CAS adapter, while v4/v5 migration remains separately owner-gated | `PINNED_RELEASE_INVALID`, `PINNED_RELEASE_MISMATCH`, `WORK_QUEUE_PROTOCOL_UNSUPPORTED` |
| Immutable Action SHA pins & trusted checkout provenance | Every `uses:` reference must match `owner/repo[/path]@<40-lowercase-hex>`; tags, branches, `docker://`, and relative local refs fail closed. Every `actions/checkout` step (matched case-insensitively, with `with:` keys normalized case-insensitively, duplicate/unknown keys rejected, and `INPUT_*` env overrides forbidden) must set `persist-credentials: false`, and in threat-scan and write-capable `safe-outputs` jobs must check out trusted control-plane provenance (`refs/heads/main` or an independently verified SHA in `trustedControlPlaneShas` on `Jamula/SoftwareFactory` / `${{ github.repository }}`, or `pinnedRelease.commit` on `github/gh-aw`; omitted `ref` in `safe-outputs`, `${{ github.workflow_sha }}` in `safe-outputs`, `path` overrides on scan jobs, and unallowlisted 40-hex SHAs fail closed) | `UNPINNED_ACTION_REFERENCE`, `CHECKOUT_CREDENTIALS_PERSISTED`, `UNTRUSTED_SAFE_OUTPUT_CHECKOUT` |
| Script injection prevention | Rejects any `${{ ... }}` GitHub expression interpolation inside `run:` blocks; untrusted or dispatch inputs must pass exclusively via `env:` | `UNSAFE_RUN_INTERPOLATION` |
| Least-privilege, executable plan binding & `safe-outputs` gate | The pinned v1.4.8 factory contract requires the exact nine-job permission/DAG matrix, a permanently false AI-agent condition, compiler-managed job-token bindings, no PR checkout, no live work-queue MCP, no detection issue reporter, and staged `safe-outputs` without mutation tools. Every generated/custom job's executable steps, outputs, embedded MCP configuration, CLI allowlist, and threat-detection chain are bound by exact SHA-256 plan digests; the custom `evaluate`, `policy_scan`, and CAS handoff producers retain their dedicated pins. This makes the restored deterministic jobs authoritative and prevents agent/detector inference without a separate future reviewed activation. Comment-prefixed or boolean-setter spoofs fail closed | `FACTORY_FRONTMATTER_POLICY_INVALID`, `FACTORY_JOB_PERMISSION_INVALID`, `FACTORY_MANAGED_IDENTITY_REQUIRED`, `FACTORY_TOOL_CONFIG_INVALID`, `FACTORY_DETECTION_PRODUCER_INVALID`, `FACTORY_SAFE_OUTPUTS_INVALID`, `FACTORY_COMPILED_JOB_PLAN_INVALID` |
| No `gh-aw` merge to `main` | Rejects any configured `safe-outputs.merge-pull-request` unless explicitly `false` or absent, plus merge jobs or `gh pr merge` steps; **GitHub Native Squash Merge Queue** is the sole merge path | `MAIN_MERGE_FORBIDDEN_IN_GHAW` |
| Bounded conjunctive AST default-off & bot loop guards | Bounds token count (`<= 64`) and nesting depth (`<= 16`), parses `if:` expressions into an AST (banning `always()`/`failure()`/`cancelled()`) on **both** `.md` source frontmatter `if:` and `.lock.yml` evaluation/activation jobs, proving `vars.FACTORY_GHAW_ENABLED == 'true'` and the non-bot guard (`!endsWith(github.actor, '[bot]')` or explicit bot exclusions) are top-level mandatory `&&` conjuncts | `MISSING_DEFAULT_OFF_GUARD`, `MISSING_BOT_LOOP_GUARD` |
| `#5` GitHub event trigger matrix & 10-minute default-off recovery (`verifyEventTriggerMatrix`) | Enforces the supported metadata trigger matrix, the off-minute 10-minute schedule, main-branch `workflow_run` scope, default-off guards, checkout provenance, and no untrusted PR text in shell execution. For the pinned v1.4.8 factory compiler shape, the verifier additionally requires a stable ref-scoped, non-cancelling workflow-level concurrency group with the maximum FIFO queue so the complete evaluate-to-persist transaction is serialized across every delivery; the stable conclusion job group may additionally serialize its publication. `evaluate` depends on `pre_activation` rather than write-role-gated `activation`, while the hard-disabled `agent` explicitly depends on `evaluate` so the compiler preserves the deterministic job as pre-agent work | `UNSUPPORTED_EVENT_TRIGGER`, `MISSING_RECOVERY_SCHEDULE`, `INVALID_RECOVERY_SCHEDULE`, `INVALID_EVENT_TRIGGER_CONFIG`, `FACTORY_CONCURRENCY_INVALID`, `FACTORY_PUBLIC_INPUT_ISOLATION_INVALID`, `UNTRUSTED_PR_CHECKOUT`, `MISSING_DEFAULT_OFF_GUARD` |

---

## 2. Default-Off Orchestrator Workflow (`.github/workflows/factory-orchestrator.*`)

- **`.github/workflows/factory-orchestrator.md`** defines the canonical outer orchestrator specification with the `github/gh-aw` `v1.4.8` compiler, the restored trusted `evaluate`, policy-scan, and staged Protocol v3 CAS handoff jobs, a hard-disabled compiler agent, read-only generated tooling, managed GitHub token bindings, and staged `safe-outputs` without any mutation or merge tool. It deliberately omits the v1.4.8 v5 work-queue tool. The top-level `permissions.id-token: none` records the intended no-OIDC policy, but v1.4.8 unconditionally emits `id-token: write` on compiler-generated `activation` and `conclusion`; removing that grant requires a separately reviewed compiler/source change or explicit owner approval. The same compiler also unconditionally resolves its optional `GH_AW_GITHUB_TOKEN` and `GH_AW_GITHUB_MCP_SERVER_TOKEN` OAuth-check bindings even though this workflow consumes only the managed `GITHUB_TOKEN`; these bindings cannot be removed by v1.4.8 frontmatter.
- **`.github/workflows/factory-orchestrator.lock.yml`** is generated from that source and triggers on `workflow_dispatch`, the 10-minute recovery schedule, `issues`, same-repository `workflow_run` events on allowlisted source branches (including `gh-readonly-queue/main/**`), and `push` on `main`. It has no pull-request or `merge_group` trigger. The evaluate job treats duplicate delivery and moved-head completion as harmless completed outcomes; retryable blocked evaluations first produce and verify a checkpoint handoff for the independent scan/CAS path, then fail the workflow only after that checkpoint has been persisted or staged. Raw `if` expressions on `evaluate` and persistence prevent `smoke` and `verify-lock` from entering a handoff-only path.
- Job pipeline:
  1. `pre_activation` and `activation` preserve the protected default-off repository/ref/actor guards. Metadata-only `evaluate` depends on `pre_activation`, not the compiler's write-role-gated `activation`, so contributor issue events are still reconciled when `activation` skips the agent admission.
  2. The custom `evaluate` job restores `shadow`, `smoke`, and `verify-lock`; `threat-and-policy-scan` independently verifies the lock; `safe-outputs-persist-journal` stages or persists the verified v3 CAS candidate/handoff before surfacing any retryable final failure.
  3. `agent` is permanently false and depends on `evaluate`, so no Copilot or budgeted inference runs. The compiler detector remains pinned and required to skip, and `conclusion` cannot create the detection-run issue.
  4. The workflow-level ref-scoped, non-cancelling group with the maximum FIFO queue serializes the complete evaluate-to-persist cycle across event deliveries. `safe_outputs` and `conclusion` remain staged/read-only. No live dispatch, merge, approval, or protected control-plane write is authorized by this migration.

**Observed queue saturation (2026-12-22 UTC):** The [outer run on `9252f6c`](https://github.com/Jamula/SoftwareFactory/actions/runs/51190013742)
was rejected before any job started because its concurrency queue was full.
The [GitHub `queue: max` limit](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)
is 100 pending runs per group. A subsequent read found 94 pending runs, 88
triggered by issue events and 87 on the predecessor head. Job conditions do
not prevent workflow-level queue admission. The closed lock-verifier issue
[#325](https://github.com/Jamula/SoftwareFactory/issues/325) records historical
evidence, not authorization for trigger changes. Address event fan-out and
recover current-main evidence in a dedicated workflow lane. Preserve the
serialized CAS transaction, readiness-event coverage and scheduled
reconciliation; do not retry into a full queue or hand-edit the generated lock.

**Offline issue replay (not connected to the workflow).** `replayShadowIssueMetadata`
accepts an explicit enable/stop decision, injected clock, and caller-verified
complete SoftwareFactory inventory of at most 500 open and closed issues. Each
row contains only the issue number, state, update time and a SHA-256 digest of
the normalized readiness metadata. The planner returns at most ten observations,
oldest pending first, and a JSON-serializable checkpoint. Pass `checkpoint: null`
only for an intentional initial scan. Resume with the last checkpoint; retain it
if the planner rejects evidence, and only save its successor together with the
observations it accounts for. A newer revision of an already-seen issue is
replayed, including closure and reopening. Partial inventories, missing tracked
issues, stale revisions, and conflicting versions are rejected rather than
discarded. Inventories more than ten minutes old need to be refreshed before
replay can resume. The latest inventory wins for a still-pending issue; this is
not a historical event log or proof of readiness, admission, or acceptance.

The offline caller supplies complete evidence and owns the checkpoint. Neither
assertion proves hosted provenance or durability. The planner reads and writes
no provider state, produces no live actions, and does not change the existing
triggers, heartbeat or CAS path. Keep hosted recovery gated on verified
cross-run checkpoint handling ([#214](https://github.com/Jamula/SoftwareFactory/issues/214))
and an independently reviewed trigger change.

---

## 3. Git-Ref CAS Work Queue & Crash Recovery (`tools/engineering-coordinator/work-queue-cas.mjs`)

Ephemeral GitHub Actions runner filesystems (`node:sqlite`, caches, and workflow artifacts) do not provide atomic cross-run lease fencing. `work-queue-cas.mjs` implements the zero-cost GitHub-hosted state machine over an injected git-ref adapter on `PROTECTED_WORK_QUEUE_REF = "refs/heads/work-queue"`:

- **Non-force git-ref CAS (`compareAndSwapRef`)**:
  - Reads `{ oid, state }` from `refs/heads/work-queue` (`ZERO_GIT_OID` when uninitialized) and commits state transitions only when `expectedOid === currentOid` with `force: false`.
  - Any attempt to pass `force: true` is unconditionally rejected (`FORCE_UPDATE_FORBIDDEN`) in both the state-machine entrypoints and `createInMemoryWorkQueueRefStore`.
  - Any ref other than `refs/heads/work-queue` is rejected (`UNPROTECTED_WORK_QUEUE_REF`).
- **Unified scheduler & ownership moat (`planUnifiedWorkQueue` + `claimWorkQueueLease`)**:
  - Bridges `shadow-runtime.mjs` `plan()` task inputs (`enabled`, `stop`, `capacity`, `quotaVerified`, `tasks`) directly into `planner.mjs` (`planLanes`) and `project-config.mjs` lane ownership rules, validating `task.dependencies` and optional scheduling `policy` (including `policy.ready`) as non-proxy own-data structures prior to planning and snapshotting validated inputs/options before any async `refStore` read across claim, renewal, settlement, and reconciliation.
  - Prevents duplicate active claims for `(repositoryId, issueNumber)` and `(repositoryId, pullNumber, headSha)` (`DUPLICATE_ACTIVE_CLAIM`), compacts oldest terminal (`completed`/`cancelled`/`exhausted`) entries into a bounded `archivedTerminal` ledger (up to `2,000` keys without eviction; fails closed with `ARCHIVE_CAPACITY_EXHAUSTED` once full so completed/cancelled/exhausted work is never forgotten) when `entries` reaches `250`, reserves `QUEUE_CAPACITY_EXCEEDED` strictly for `250` active/queued non-terminal entries, rejects candidate `maxAttempts` exceeding `config.limits.maxAttempts` (`RETRY_CEILING_EXCEEDED`), and rejects any candidate whose `ownedPaths` overlap an active non-expired lease (`OWNED_PATHS_OVERLAP`) or reserved lane (`LANE_RESERVED`).
- **Bounded execution TTL & monotonic fencing (`renewWorkQueueLease`, `settleWorkQueueLease`)**:
  - Enforces `1..3,600,000 ms` (`MAX_LEASE_TTL_MS`) bounds on both `leaseTtlMs` and `maxExecutionMs`.
  - Computes an immutable per-claim `executionDeadlineMs = claimedAtMs + maxExecutionMs`. Renewals clamp `clampedExpiry = Math.min(executionDeadlineMs, nowMs + leaseTtlMs)`, advance `leaseExpiresAtMs = Math.max(entry.leaseExpiresAtMs, clampedExpiry)` monotonically within a generation, reject stale/conflicting renewals after ownership reassignment, and fail closed with `EXECUTION_TTL_EXCEEDED` once reached.
  - Every claim atomically fences any expired leased entries (clamping against `Math.min(item.maxAttempts, config.limits.maxAttempts)` so exhausted entries remain archivable, bumping `generation`, and recording `lease_expired` receipts) before assigning ownership, and every orphan reclamation advances monotonic `nextGeneration`; stale workers presenting an older `generation` are fenced off with `STALE_GENERATION`.
- **GitHub run-state crash recovery (`reconcileWorkQueueRunStates`)**:
  - Rejects clock-skewed `nowMs < entry.claimedAtMs` fail-closed (`CLOCK_SKEW_REJECTED`) prior to evaluating any run transition or expiry.
  - Handles `launch_failed`, `worker_terminated`, `run_terminal` (requiring an explicit recognized `conclusion`), `run_missing`, and TTL-expired leases (`lease_expired`).
  - Matches run observations against the active lease's exact `(runId, runAttempt, leaseGeneration)` tuple; stale or mismatched observations are recorded as `STALE_OR_INACTIVE_RUN` while still evaluating whether the entry's current active lease has expired.
  - Rejects terminal `'success'` completion once `nowMs >= leaseExpiresAtMs` (treating the lease as expired rather than completing an expired claim), clamps retry limits to `Math.min(entry.maxAttempts, config.limits.maxAttempts)`, deterministically bumps `generation`, transitions failed/terminated/missing/expired runs to `'requeued'` or `'exhausted'`, and records sanitized structured `recoveryReceipts`.
  - Honors emergency `stop === true` (`STOPPED`) prior to any state mutation.
  - **Cloudflare Durable Objects (Free plan)** remains strictly an owner-approved escalation option only if git-ref CAS contention ever warrants it; Temporal and LangGraph are excluded.
