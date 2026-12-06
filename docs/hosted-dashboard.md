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
     - Distinguishes `UNAVAILABLE` (including malformed `openPulls` entries with invalid or duplicate PR numbers), `STALE`, `PARTIAL EVIDENCE`, `ATTENTION · PARTIAL`, `NEEDS ATTENTION`, and `VERIFIED CLEAR`, requiring an explicit injected clock (`evalNowMs`) in both `computeBoardAttentionSummary` and `computeBoardKpiCards` before presenting current snapshot/receipt/pending/blocked claims or any verified/non-`UNVERIFIED` KPI card (`0 MERGES`, `0.0 PRs/d`, `CHECKS PASS`, `COMPLIANT`, `VERIFIED $0`, `VERIFIED CLEAR`), propagating both effective age-based staleness and clock-skew unverified freshness consistently across `#sse-text` (honest Static Pages transport labels: `Static snapshot`, `Browser REST polling`, `Stale static snapshot`, `Freshness unverified (Static Pages)`, `Unavailable (Static Pages)` — never claiming `Live SSE`), `#source-text` (`(baked static · stale)` / `(baked static · freshness unverified)`), `#updated-text` (`Stale snapshot from ...` / `Unverified timestamp ...`), `#error-banner`, `#kpi-grid`, `#attention-badge`, and milestone/PR inventory notices (so stale or clock-skewed snapshots never appear live or report `0` current open PRs), and surfacing missing, pending, blocked, or unverified signals even alongside active attention items—never reporting unknown blockers, costs, or gates as zero or clear, and never treating open-PR elapsed age as a violation of the 10-minute `p50` merged-PR objective.
     - Preserves keyboard accessibility (`aria-labelledby="attention-heading"`, `#attention-status` with `role="status" aria-live="polite"`, `data-focus-key` focus restoration) and narrow-screen usability (`<= 640px`, `>= 36px` mobile link touch targets and wrapping). Real deployed browser visual verification on `https://jamula.github.io/SoftwareFactory/` has not been observed yet and remains pending an authorized deployment and browser inspection.
   - Polls public read-only `https://api.github.com/repos/<owner>/<repo>/{milestones,issues,pulls}` directly in the browser (`10s`–`300s` interval selector, Pause/Resume, and Refresh Now) with automatic `x-ratelimit-remaining === "0"` / `x-ratelimit-reset` backoff.

## Local Build & Preview

```bash
node scripts/build-factory-board-pages.mjs dist/pages
```

## Enabling GitHub Pages Deployment (Owner Settings)

1. In **Repository Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.
2. Once owner-approved under protected control-plane review, add `.github/workflows/deploy-pages.yml` running `node scripts/build-factory-board-pages.mjs dist/pages` (`permissions: { contents: read, pages: write, id-token: write }`) and uploading `dist/pages` via `actions/upload-pages-artifact` + `actions/deploy-pages`.
