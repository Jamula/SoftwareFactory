# SoftwareFactory Live Board Canvas

Project-scoped Copilot CLI Extension Canvas and static Pages bundle providing a live, auto-refreshing, read-only view of any authorized target repository's native milestones (such as `M01`, `M02`, `Repo Onboarding`, and `SoftwareFactory Improvements` in `Jamula/SoftwareFactory`, or repo-native milestones like `Phase1`–`Phase4` in consumer repositories), open/closed issues (`P0`–`P2` and `priority:P0`–`P2`), active pull requests (CI check rollups, review status, merge-queue state), and merged pull request velocity.

## Layout and file ownership

| File | Responsibility |
| --- | --- |
| `.github/extensions/factory-board/extension.mjs` | Copilot CLI extension entrypoint registering canvas `factory-board` via `@microsoft/copilot-sdk/extension`. |
| `.github/extensions/factory-board/board-ui.mjs` | Declarative extension UI re-export binding the loopback HTTP/SSE server, themed renderer, and canvas specification from `tools/engineering-factory/factory-board.mjs`. |
| `tools/engineering-factory/factory-board.mjs` | Instrumented, coverage-enforced GitHub metadata fetcher (`gh` GraphQL + bounded paginated REST fallback), snapshot normalizer, polling coordinator, loopback HTTP/SSE server, and browser UI controller (`initFactoryBoardClient`). |
| `tests/engineering-factory/factory-board.test.mjs` | Headless `node:test` replay, browser controller, and loopback integration suite (`>=98%` line and `>=95%` branch coverage). |

Do not add a `package.json` or `node_modules` directory under `.github/extensions/factory-board/`; the Copilot CLI resolves `@microsoft/copilot-sdk/extension` automatically and reserves `stdout` for JSON-RPC over stdio.

## Opening in GitHub Copilot App / Copilot CLI

Because `.github/extensions/factory-board/extension.mjs` lives under `.github/extensions/`, Copilot CLI discovers it automatically as `project:factory-board`:

1. Ask Copilot to open the `factory-board` canvas (for example: *"Open the SoftwareFactory Live Board canvas"*), or invoke `open_canvas({ canvasId: "factory-board", instanceId: "board-1" })`.
2. Optional `open` input parameters:
   - `repo`: `"owner/name"` (defaults to `"Jamula/SoftwareFactory"`).
   - `intervalSeconds`: integer from `10` to `300` (defaults to `20`).
3. Supported agent-callable canvas actions on an open `instanceId`:
   - `refresh`: Immediately refreshes live GitHub metadata, broadcasts the updated snapshot over SSE to connected viewers, and returns the raw milestone/PR summary.
   - `set_interval`: Accepts `{ "intervalSeconds": <10..300> }` to reschedule background auto-refresh; throws `CanvasError("invalid_interval", ...)` if out of bounds.
4. Interactive controls and layout hierarchy inside the canvas and static Pages panel:
   - **Refresh now** (`POST /api/refresh`) for an immediate snapshot pull.
   - **Pause / Resume auto-refresh** (`POST /api/control`) and **Interval selector** (`10s`–`300s`).
   - **Top-row SoftwareFactory KPIs & SLOs (`#kpi-grid`)**: Replaces raw inventory boxes with 6 single-repository, contract-derived KPI cards (`BOARD_KPI_SLOS` imported from `stage-aggregate.mjs`, `consumer-onboarding.mjs`, and `optimistic-improver.mjs`):
     1. `PR Cycle Time (Proxy)`: Nearest-rank `p50` (and `p95` + sample size `n`) across merged PRs in the selected timeframe (`7d` default / `30d` / `90d` / `all`) vs. `SLO: p50 <= 10m` (`creation->merge`), failing closed (`UNVERIFIED` / `SAMPLED` / `—`) on missing or clock-skewed `createdAt`/`mergedAt` timestamps or capped merge history.
     2. `Delivery Throughput (Proxy)`: Merged PR velocity (`PRs/d` and merged count in the selected timeframe, styled `muted` as a GitHub merge proxy rather than verified outcome acceptance) alongside active open/queued PR counts.
     3. `CI & Default-Branch Health`: Default-branch (`main`) and open-PR check rollups plus `SLO: p50 < 75s` (`ciEvent->lastRequiredCheck`), keeping truncated check rollups `UNVERIFIED` (never `CHECKS PASS` unless all check rollups are complete) and keeping full-pipeline CI `p50` latency explicitly unmeasured (`CI p50 unmeasured`) rather than substituting single-stage execution durations.
     4. `Review & Merge Queue`: Active Merge Queue count (`Queue unknown` on public REST), `APPROVED` / `CHANGES_REQUESTED` review and merge-conflict signals, and unmeasured `SLO: <= 2m` (`eligible->merge` wait requires lifecycle timeline evidence rather than execution-stage durations).
     5. `Coverage & Gate Compliance`: Repo-local coverage floor (`>=98%L / >=95%B` in `Jamula/SoftwareFactory`; trusted `repoPolicy` required for consumers, enforcing enrolled consumer floors such as `>=97%L / >=90%B` on `Jamula/Spellbook` and `>=95%L / >=90%B` baseline) and gate-bypass count, rendering `Unavailable` (`UNVERIFIED` / `STALE`) whenever a fresh, proxy-free, provenance- and head-verified (`provenance.headCommitSha === gateSummary.headCommitSha === mainBranch.headSha`, `consentBinding.policyCommitSha === repoPolicy.policyCommitSha`, allowlisted `pinnedWorkflowSha`, and W3C `traceparent`-correlated `github-hosted` `executionReceipt`) same-repo `telemetryReceipt` (`CONSUMER_TELEMETRY_RECEIPT_SCHEMA_VERSION = 1`) or consumer `repoPolicy` is absent.
     6. `Autonomous Spend & Safety`: Distinguishes caller-repo execution from account-pooled GitHub AI billing (`aiCredits.attributionScope === "repository"` with non-`null` `incrementalBilledUsdCents` required before displaying measured AI spend; `null` unmeasured repo spend stays `Unavailable`). Displaying total `$0.00` requires verified zero execution cost, included-only quota, and repository attribution across Actions compute, artifact storage, Cloud Sandboxes, and AI credits; when any non-AI meter or execution cost is unverified, zero AI-credit spend is labeled `$0.00 AI` / `AI-ONLY $0` with total repo spend explicitly unverified. Promoting total `$0.00` from `PARTIAL` to `VERIFIED $0` additionally requires `0` gate bypasses, `securityClear: true`, and a separate fresh (`<= 60s`) `hardStopReceipt` passing `verifyHardStopReceipt` (`budget.mjs`); missing or stale hard-stop evidence retains `$0.00` with a `PARTIAL` badge.
   - **Compact Evidence-Backed Needs Attention (`#attention-wrap`, `#attention-badge`, `#attention-status`)**: Read-only, deterministic, metadata-only summary (`computeBoardAttentionSummary`, `safeGitHubRepoUrl`, `ATTENTION_PRIORITY_ORDER`, `ATTENTION_ISSUE_LABEL_PATTERN`, `DEFAULT_MAX_ATTENTION_ITEMS = 8`) shared across both the loopback Canvas (`/client.mjs`) and static GitHub Pages (`client.mjs`, strict CSP, zero secrets, zero AI/provider/write calls):
     - **Deterministic priority order & deduplication** (`ATTENTION_PRIORITY_ORDER`):
       1. `spend-violation`: Verified repository AI spend `> $0.00`, `$0` hard-stop disabled / paid overage `> $0`, or verified included quota exhaustion (`executionReceipt.quota.state === "exhausted"` or `outcome === "blocked"` with `reason === "QUOTA"`), citing verified receipt IDs/provenance and explicitly reporting `url: null` (`NO DIRECT LINK` — no misleading commit or generic Actions link when billing/quota metadata carries no evidence URL).
       2. `gate-violation`: Verified coverage below repository floor, failed required checks, missing exact-head approved review, security gate failure, or policy gate bypasses `> 0`.
       3. `main-ci-fail`: Default-branch CI check rollup failure (`FAIL`).
       4. `pr-ci-fail`: Open PR CI failure (non-draft PRs precede draft PRs, then ascending PR number).
       5. `pr-merge-conflict`: Open non-draft PR merge conflicts (`DIRTY` / `CONFLICTING`).
       6. `pr-changes-requested`: Open PR with `CHANGES_REQUESTED` review decision.
       7. `pr-review-required`: Open non-draft PR with `REVIEW_REQUIRED` review decision.
       8. `issue-label-attention`: Explicitly labeled open issues matching `ATTENTION_ISSUE_LABEL_PATTERN` (`blocked`, `blocker`, `needs-attention`, `needs-decision`, `awaiting-owner`, etc.), ordered by priority rank then ascending issue number, explicitly tagged `LABEL-DERIVED` with exact quoted raw GitHub labels (never inventing causes or resolutions).
       - Items are deduplicated by repository entity (`spend`, `gate`, `main-ci`, `pr:<N>`, `issue:<N>`): a PR with multiple active conditions appears once at its highest-priority category with secondary conditions listed in its detail text.
     - **Strict same-repo evidence links & truncation disclosure**: Every evidence link is validated by `safeGitHubRepoUrl` (`https://github.com/<owner>/<repo>/...` only; rejecting non-HTTPS, other hosts, cross-repo links, `javascript:`, path traversal, or malformed URLs); items without an authoritative GitHub evidence URL (such as receipt-only spend/quota alerts) omit the anchor and display `NO DIRECT LINK` explicitly rather than linking to an unrelated commit or generic `/actions` tab. When more than `DEFAULT_MAX_ATTENTION_ITEMS` (`8`) items exist, the panel caps the visible list to the top `8` and renders an explicit truncation notice (`Showing top 8 of N items (M more omitted by 8-item cap in deterministic priority order)`).
     - **Six distinct evidence states & elapsed-time freshness**: Distinguishes `UNAVAILABLE` (`totalCount: null`), `STALE`, `PARTIAL EVIDENCE`, `ATTENTION · PARTIAL`, `NEEDS ATTENTION`, and `VERIFIED CLEAR`. Missing, stale, pending, blocked, truncated, or unverified signals (`PENDING` default-branch or PR CI rollups, `BLOCKED`/`BEHIND`/`UNSTABLE` non-draft PR merge states without inventing causes, missing/malformed/inconsistent issue inventories or null/invalid issue label arrays, open-PR reviews/merge-conflict visibility, Merge Queue visibility, consumer policy, coverage/gate receipt, `$0` hard-stop receipt, spend attribution, or truncated issue labels) are **always** surfaced in `Unverified / Missing Signals`—even when active attention items are present—so unknown blockers, costs, or gates are never reported as `0` or `VERIFIED CLEAR`. Freshness is evaluated against the injected clock (`evalNowMs`) using repository-supported bounds (`maxSnapshotAgeMs <= 24h`, configured refresh interval while auto-refresh is paused — failing closed immediately if paused with no authoritative threshold, `MAX_INTERVAL_SECONDS = 300s` active board refresh ceiling, and `24h` repository ceiling), with both Canvas and Pages clients scheduling re-evaluation while paused and failing closed on missing/skewed timestamps.
     - **Open-PR age non-violation**: Individual open PR elapsed age is **never** treated as a violation of the 10-minute `p50` merged-PR objective (`creation->merge`).
     - **Accessibility & narrow-screen layout**: Uses `aria-labelledby="attention-heading"`, `#attention-status` (`role="status" aria-live="polite"`), `data-focus-key` focus restoration across SSE/REST refreshes, wrapping text (`overflow-wrap: anywhere`), and `>= 36px` mobile link touch targets at `<= 640px`. Real deployed browser visual verification of desktop and narrow-screen rendering remains pending an authorized deployment and live browser inspection.
   - **PR progress timeframe selector** (`This week (7d)` default, `Last 30d`, `Last 90d`, `All`) scoping `PR Cycle Time (Proxy)`, `Delivery Throughput (Proxy)`, and the collapsible `<details id="merged-prs-drawer">` table while keeping Milestone cards all-time.
   - **Active-first sorting & compact drawers**: Active/in-progress milestones render at the top with `100%` completed/closed milestones at the bottom; inside each milestone drawer, actively worked open issues (linked open PRs, assignees, or `in-progress` labels) sort above idle open issues and closed issues. All milestone `Issues (N)` drawers and `Recently Updated Merged Pull Requests (N)` start collapsed by default and preserve manual open/close state across SSE and REST refreshes.
   - **Explicit `% complete` & Pacific Time (`PT`) `ETA` (strictly proxy-qualified & uncalibrated)**:
     - Milestone cards keep the issue-closure proxy qualifier inside and adjacent to every count (`closed · open (closure proxy, not verified acceptance)`), `% complete (issue proxy)` badge, and progress bar, and style all proxy/ETA pills as `muted` (never verified `blue`).
     - Closed milestones render `Completed (issues closed <PT> · unverified acceptance)` (`verifiedAcceptance: false`) so GitHub issue/milestone closure cannot masquerade as verified outcome acceptance.
     - Milestones with GitHub `dueOn` render `ETA: <PT date> (owner dueOn target · uncalibrated)`.
     - Open milestones without `dueOn` fail closed to `ETA: TBD (uncalibrated — insufficient history)` below `MIN_FORECAST_VELOCITY_SAMPLES = 5`, and otherwise render date-only `Unverified proxy ETA: ~<PT date> (uncalibrated X.Y PRs/d ≠ issue closure)` (`status: "uncalibrated-proxy"`, `calibrated: false`, `reliable: false`, `verifiedAcceptance: false`) using cumulative open-issue counts across ordered milestones.
     - **Documented unsupported assumptions (`UNCALIBRATED_PROXY_ETA_ASSUMPTIONS`; durable forecast system owned by `#211`)**:
       1. A `>= 5` merged-PR window is an uncalibrated spot rate and does **not** establish forecast calibration, accuracy, or statistical confidence.
       2. PR merge throughput (`PRs/d`) is **not** equivalent to issue closure (chore/refactor PRs close `0` issues, while multi-PR or partial-acceptance issues require `> 1` PR before closing).
       3. GitHub issue closure (`CLOSED`) is an activity proxy, **not** verified milestone outcome acceptance on the default branch.
       4. Stateless GitHub metadata reads omit immutable baseline forecasts, timestamped forecast revisions, signed delivery drift, dependency critical paths, scope-change history, and comparable-outcome task sizing (`#211`).
   - **Mobile layout, touch targets, and dynamic live status**: Responsive CSS (`minmax(min(100%, 320px), 1fr)` grids, static mobile topbar, and `>= 36px` mobile interactive controls under `640px`) prevents narrow-screen horizontal overflow, while `#updated-text` (`role="status" aria-live="polite"`) and `#error-banner` (`role="alert"`) announce refresh and degraded-state transitions cleanly.
   - **PR filter tabs** (`All`, `Merge Queue`, `CI Failing`, `CI Pending`, `CI Passing`).

## Local standalone preview

To preview the loopback board in a local browser outside a Copilot Canvas host session, start `startLoopbackBoardServer` directly with Node.js:

```bash
node -e '
import("./.github/extensions/factory-board/board-ui.mjs").then(async ({ startLoopbackBoardServer }) => {
  const srv = await startLoopbackBoardServer();
  process.stderr.write("Factory Board listening at " + srv.url + "\n");
});
'
```

Press `Ctrl+C` to stop the preview process.

## Safety, telemetry, and governance boundaries

- **Read-only and metadata-only**: Reads milestone, issue, PR, check-run, commit-status, review, and merge-queue metadata via bounded paginated `gh api --hostname github.com graphql` (`GH_HOST=github.com`, `GH_PAGER=""`) when authenticated locally, falling back automatically to rate-limit-aware bounded paginated `GET` requests against `https://api.github.com/repos/Jamula/SoftwareFactory/...` (`AbortSignal.timeout(5000)`, `redirect: "error"`, 1 MiB response cap, honoring `x-ratelimit-remaining`/`x-ratelimit-reset`/`retry-after` headers without adding credentials). Emits sanitized `"reconcile"` stage telemetry observations (`eligible` / `blocked` / `failed`) through the local-only OpenTelemetry bootstrap (`local-otel-sdk.mjs`) when configured, keeping headless operation independent and remote export disabled.
- **Cross-repository isolation**: Only issue references targeting the board's own repository (`#N`, `owner/repo#N`, or GraphQL `closingIssuesReferences` matching `nameWithOwner`) are correlated to local issues and milestones.
- **Loopback authority, capability protection, and bounded SSE streaming**: Validates the exact bound `127.0.0.1:<port>` `Host` authority on every route, rejects cross-origin/cross-site requests, requires `Content-Type: application/json` plus a per-instance cryptographic `X-Factory-Board-Token` capability header on `POST` control routes, coalesces backpressured `/events` SSE updates to a single pending frame with a 256 KiB unread-buffer cap for slow viewers, and sends compact `state_notify` pull triggers whenever a snapshot exceeds 256 KiB so healthy viewers never drop.
- **Fail-closed and completeness-aware**: Truncated or partially unavailable check/status/review reads report `UNKNOWN` unless a failure is established, and REST snapshots report `queuedPulls: null` (`Queue unknown` / `QUEUE UNKNOWN`) rather than fabricating `0 queued`. Repository inventories exceeding pagination caps mark `partial: true` (`completionPercent: null`) rather than presenting sampled subsets as complete totals. Cold-start failures keep aggregates `null`/unavailable rather than fabricating zero counts, and only `verified: true` snapshots are preserved as `stale: true` across subsequent failures.
- **Activity proxy vs. verified acceptance**: Closed (`CLOSED`) issues and active (`OPEN`) pull requests are labeled and reported separately as GitHub activity proxies rather than verified acceptance outcomes per [engineering standards](engineering-standards.md). GitHub Issues and PRs remain authoritative; the canvas does not persist a competing backlog or authorize dispatch/merge actions.
