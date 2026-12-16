# Hosted GitHub Pages Dashboard (`SoftwareFactory Live Board`)

`buildStaticBoardPagesBundle` in `tools/engineering-factory/factory-board.mjs` (and CLI wrapper `scripts/build-factory-board-pages.mjs`) exports the **SoftwareFactory Live Board** as a zero-spend (`$0.00`), read-only static GitHub Pages bundle (`https://jamula.github.io/SoftwareFactory/`).

## Architecture & Security Invariants

1. **Zero secrets, zero external CDNs, zero infrastructure spend (`$0.00`):**
   - Emits `index.html`, `client.mjs`, `snapshot.json`, and `.nojekyll` into `dist/pages/`.
   - Embeds a strict `<meta http-equiv="Content-Security-Policy">` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.github.com; img-src 'self' data:; object-src 'none'; base-uri 'self'`).
2. **Instant baked snapshot + live browser REST refresh + contract-derived KPIs:**
   - Hydrates immediately from `./snapshot.json` (which includes full GraphQL `defaultBranchRef` + open-PR CI check rollups, Merge Queue positions, and `createdAt`/`mergedAt` PR cycle-time timestamps when built in GitHub Actions with `GITHUB_TOKEN`).
   - Renders the 6 single-repository `#kpi-grid` cards (`PR Cycle Time (Proxy)` vs `SLO: p50 <= 10m`, `Delivery Throughput (Proxy)` `PRs/d`, `CI & Default-Branch Health` vs `SLO: p50 < 75s`, `Review & Merge Queue` vs `SLO: <= 2m`, `Coverage & Gate Compliance`, and `Autonomous Spend & Safety`), updating dynamically across `This week (7d)` / `Last 30d` / `Last 90d` / `All` while keeping unverified or account-pooled spend, hard-stop, bypass, latency, and coverage receipts explicitly `Unavailable` (`UNVERIFIED` / `STALE`).
   - Renders the compact, read-only, deterministic **Needs Attention** summary (`computeBoardAttentionSummary`, `DEFAULT_MAX_ATTENTION_ITEMS = 8`) directly below `#kpi-grid` using the same strict CSP-compatible logic as loopback Canvas (`/client.mjs`):
     - Orders and deduplicates repository-scoped items across 8 deterministic tiers (`spend-violation` including verified spend/hard-stop breaches, verified `QUOTA EXHAUSTED`, and `QUOTA BLOCKED` without false exhaustion claims -> `gate-violation` -> `main-ci-fail` -> `pr-ci-fail` -> `pr-merge-conflict` -> `pr-changes-requested` -> `pr-review-required` -> `issue-label-attention` marked `LABEL-DERIVED` with exact quoted raw GitHub labels), validates every evidence link with `safeGitHubRepoUrl` (`https://github.com/<owner>/<repo>/...` only; receipt-derived spend/quota/gate alerts explicitly report `NO DIRECT LINK` with `url: null` instead of misleading commit or generic `/actions` links), and explicitly discloses truncation when `> 8` items exist.
     - Distinguishes `UNAVAILABLE` (including malformed `openPulls` entries with invalid or duplicate PR numbers), `STALE`, `PARTIAL EVIDENCE`, `ATTENTION · PARTIAL`, `NEEDS ATTENTION`, and `VERIFIED CLEAR`, requiring an explicit injected clock (`evalNowMs`) before presenting current claims. `classifyBoardSnapshotFreshness` treats the inclusive `300s` active-age boundary and the configured paused interval as the only accepted windows; missing/invalid/future `generatedAt`, missing/invalid/skewed clocks, producer-degraded snapshots, and older snapshots fail closed. The optional `stale` marker must be absent or an own enumerable boolean data property—accessor-backed, proxy-backed, revoked, hidden, or non-boolean values are rejected without invoking getters. The transport pill remains honest (`Live SSE` only for the loopback stream, `Static snapshot` / `Browser REST polling` on Pages), while the independent `#freshness-pill`, `#source-text`, `#updated-text`, alert banner, all 6 KPI cards, attention summary, and inventory notices surface `STALE` / `UNVERIFIED` without retaining pass/zero/queue values. Missing signals still surface alongside active attention items, and open-PR elapsed age is never treated as a violation of the 10-minute merged-PR objective.
     - Preserves keyboard accessibility (`aria-labelledby="attention-heading"`, `#attention-status` with `role="status" aria-live="polite"`, `data-focus-key` focus restoration) and narrow-screen usability (`<= 640px`, `>= 36px` mobile link touch targets and wrapping). Real deployed browser visual verification on `https://jamula.github.io/SoftwareFactory/` has not been observed yet and remains pending an authorized deployment and browser inspection.
     - Renders **Active Decisions / Human Blockers** from an independently refreshed, same-repository GitHub issue contract. Only open issues carrying the exact `owner-settings` label and one valid, schema-v1 `softwarefactory-human-decision` metadata block can supply an item. The record exposes the affected issue/workstream, decision needed, blocking reason, explicit options, awaiting-human status/age, and a same-repository GitHub issue action. Malformed, duplicate, truncated, cross-repository, future-dated, stale, or incomplete evidence is omitted with a deterministic reason; unknown evidence never becomes an invented blocker or approval. The static Board action is a deep link only: GitHub, not the Board, requires the human to authenticate and create the traceable decision record. It does not submit, approve, provision, write policy, expose a token, or grant authority.
     - Keeps active and incomplete milestones in the main Milestones grid. Verified completed milestones move into a native `<details>` section labeled exactly **Completed milestones**, collapsed by default, with the verified issue/progress counts and the same deep links retained inside.
   - Polls public read-only `https://api.github.com/repos/<owner>/<repo>/{milestones,issues,pulls}` directly in the browser (`10s`–`300s` interval selector, Pause/Resume, and Refresh Now) with automatic `x-ratelimit-remaining === "0"` / `x-ratelimit-reset` backoff.

## Human Decision Receipt Contract

The board fetches a bounded set of open `owner-settings` issues independently from the general issue inventory. GitHub Pages and the Canvas REST fallback poll the filtered collection in small pages, and authenticated GraphQL metadata fetches bodies in batches of at most five issues so the synchronous command buffer cannot be exceeded by 50 full bodies. A decision-source failure makes only the decision panel unavailable while the rest of the Board can still refresh. A qualifying issue body contains exactly one hidden HTML comment in this form:

```text
<!-- softwarefactory-human-decision:v1
{"schemaVersion":1,"receiptId":"<stable-id>","workstream":"<bounded public workstream>","decisionNeeded":"<decision>","whyBlocked":"<verified blocking reason>","options":["<option>"],"blocking":true,"status":"awaiting-human","recordedAt":"<ISO-8601 timestamp>"}
-->
```

All fields and bounds are exact. The issue URL, number, open state, `owner-settings` label, body marker, timestamp order, and snapshot freshness are verified before rendering. Resolving or closing the issue removes the blocker from the next fresh snapshot; revoking the structured marker is a metadata-only change. No free-form issue prose is treated as a decision instruction.

## Live Chat Architecture Boundary (#202)

The Board remains static and read-only. Phase 1 adds only a disabled-by-default Local Canvas shell; the static Pages bundle emits no chat markup, request endpoint, provider origin, or credential path. Local Canvas can use an optional host-mediated GitHub Copilot adapter only when the host independently supplies fresh included-capacity and `$0` hard-stop receipts, while keeping the transcript in memory and limiting the session to read-only text plus same-repository review links. The Pages CSP is unchanged and permits no chat/provider proxy origin beyond the checked-in allowlist. Credentials, static token entry, `localStorage`, external hosting, provider calls, live writes, and spend remain disabled. Live Pages/provider hosting and any human-confirmed write capability remain separate owner gates requiring reviewed authorization.

For the #204 hosted proof, independent review and Automode admission evidence must bind to the exact PR head; a later commit, including a docs-only clarification, invalidates prior approval and requires a fresh exact-head review without activating any chat or hosting capability.

## Local Build & Preview

```bash
node scripts/build-factory-board-pages.mjs dist/pages
```

## Enabling GitHub Pages Deployment (Owner Settings)

1. In **Repository Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.
2. Once owner-approved under protected control-plane review, add `.github/workflows/deploy-pages.yml` running `node scripts/build-factory-board-pages.mjs dist/pages` (`permissions: { contents: read, pages: write, id-token: write }`) and uploading `dist/pages` via `actions/upload-pages-artifact` + `actions/deploy-pages`.
