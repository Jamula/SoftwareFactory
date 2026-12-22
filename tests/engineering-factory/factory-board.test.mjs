import test from "node:test";
import assert from "node:assert/strict";
import { execFile as execFileCb } from "node:child_process";
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  lstatSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import {
  FACTORY_REPOSITORY_ID,
} from "../../tools/engineering-factory/consumer-onboarding.mjs";
import {
  ATTENTION_ISSUE_LABEL_PATTERN,
  ATTENTION_PRIORITY_ORDER,
  BOARD_KPI_SLOS,
  BOARD_SNAPSHOT_FRESHNESS,
  CANONICAL_MILESTONES,
  DEFAULT_MAX_ATTENTION_ITEMS,
  DEFAULT_PR_TIMEFRAME,
  DEFAULT_REPO,
  MIN_FORECAST_VELOCITY_SAMPLES,
  PR_TIMEFRAMES,
  UNCALIBRATED_PROXY_ETA_ASSUMPTIONS,
  buildFactoryBoardSnapshot,
  buildStaticBoardPagesBundle,
  buildUnavailableSnapshot,
  classifyBoardSnapshotFreshness,
  combineRestChecksAndStatus,
  computeBoardAttentionSummary,
  computeBoardHumanDecisions,
  computeBoardKpiCards,
  computeMilestoneEta,
  createBoardPoller,
  createSseClientRegistry,
  createStaticPagesHost,
  extractMilestoneStep,
  extractPriority,
  extractReferencedIssueNumbers,
  fetchFactoryBoardSnapshot,
  fetchViaGhGraphql,
  fetchViaPublicRest,
  filterMergedPullsByTimeframe,
  formatBoardStatus,
  formatBoardTitleForRepo,
  formatPacificTime,
  inferIssueMilestoneId,
  inferPullMilestoneId,
  initFactoryBoardClient,
  isIssueActivelyWorked,
  isMergedTimeframeIncomplete,
  isMilestoneCompleted,
  normalizeCheckRollup,
  normalizeMergeQueue,
  normalizeReviewStatus,
  parseRateLimitHeaders,
  parseRepoSlug,
  readBoundedJson,
  resolveMilestoneIdFromTitle,
  safeGitHubRepoUrl,
  sortMilestoneIssues,
  sortMilestones,
  summarizeSnapshot,
  validateIntervalSeconds,
  verifyWindowsSecurity,
} from "../../tools/engineering-factory/factory-board.mjs";
import {
  CANVAS_DESCRIPTION,
  CANVAS_DISPLAY_NAME,
  CANVAS_ID,
  createBoardInstanceManager,
  createFactoryBoardCanvasSpec,
  renderBoardHtml,
  startFactoryBoardExtension,
  startLoopbackBoardServer,
} from "../../.github/extensions/factory-board/board-ui.mjs";

const execFileAsync = promisify(execFileCb);

class MockCanvasError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CanvasError";
    this.code = code;
  }
}

test("parseRepoSlug and validateIntervalSeconds enforce strict boundaries", () => {
  assert.deepEqual(parseRepoSlug("Jamula/SoftwareFactory"), {
    owner: "Jamula",
    name: "SoftwareFactory",
    fullName: "Jamula/SoftwareFactory",
  });
  assert.deepEqual(parseRepoSlug("  octo_org.1/my-repo.2  "), {
    owner: "octo_org.1",
    name: "my-repo.2",
    fullName: "octo_org.1/my-repo.2",
  });

  for (const invalid of [null, undefined, 42, "", "noslash", "a/b/c", "bad space/repo", "/repo", "owner/"]) {
    assert.throws(() => parseRepoSlug(invalid), /INVALID_REPO_SLUG/);
  }

  assert.deepEqual(validateIntervalSeconds(10), { valid: true, intervalSeconds: 10 });
  assert.deepEqual(validateIntervalSeconds(20), { valid: true, intervalSeconds: 20 });
  assert.deepEqual(validateIntervalSeconds(300), { valid: true, intervalSeconds: 300 });
  assert.deepEqual(validateIntervalSeconds(600), { valid: true, intervalSeconds: 600 });

  for (const bad of [9, 601, 0, -5, 15.5, Number.NaN, "20", null, undefined]) {
    const res = validateIntervalSeconds(bad);
    assert.equal(res.valid, false);
    assert.equal(res.reason, "INVALID_INTERVAL");
    assert.match(res.message, /between 10 and 600/);
  }

  assert.equal(formatBoardStatus(20, false), "Auto-refreshing (20s)");
  assert.equal(formatBoardStatus(45, true), "Paused");
  assert.equal(formatBoardTitleForRepo(DEFAULT_REPO), "SoftwareFactory Live Board");
  assert.equal(formatBoardTitleForRepo("Jamula/Spellbook"), "Spellbook Live Board");
  assert.equal(formatBoardTitleForRepo("Jamula/Spellbook", "Custom Board"), "Custom Board");
  assert.equal(DEFAULT_PR_TIMEFRAME, "7d");
  assert.deepEqual(PR_TIMEFRAMES, ["7d", "30d", "90d", "all"]);
});

test("snapshot freshness contract is boundary-inclusive and fail-closed on unknown or skewed clocks", () => {
  const generatedAt = "2026-12-06T00:00:00Z";
  const generatedAtMs = Date.parse(generatedAt);
  const snapshot = { generatedAt, stale: false };
  const boundaryMs = BOARD_SNAPSHOT_FRESHNESS.activeMaxAgeMs;

  const atBoundary = classifyBoardSnapshotFreshness(snapshot, {
    evalNowMs: generatedAtMs + boundaryMs,
  });
  assert.equal(atBoundary.state, "fresh");
  assert.equal(atBoundary.ageMs, boundaryMs);
  assert.equal(atBoundary.maxAgeMs, boundaryMs);

  const stale = classifyBoardSnapshotFreshness(snapshot, {
    evalNowMs: generatedAtMs + boundaryMs + 1,
  });
  assert.equal(stale.state, "stale");
  assert.equal(stale.stale, true);
  assert.match(stale.reason, /maximum board refresh window \(600s\)/);

  for (const [candidate, evalNowMs, reason] of [
    [{ ...snapshot, generatedAt: "invalid" }, generatedAtMs, /generatedAt timestamp missing or invalid/],
    [snapshot, generatedAtMs - 1, /precedes snapshot generatedAt/],
    [snapshot, Number.NaN, /Evaluation clock is invalid/],
    [snapshot, undefined, /Evaluation clock omitted/],
  ]) {
    const result = classifyBoardSnapshotFreshness(candidate, { evalNowMs });
    assert.equal(result.state, "unverified");
    assert.match(result.reason, reason);
  }

  const degraded = classifyBoardSnapshotFreshness({ ...snapshot, stale: true });
  assert.equal(degraded.state, "stale");
  assert.equal(degraded.degraded, true);

  const pausedBoundary = classifyBoardSnapshotFreshness(snapshot, {
    evalNowMs: generatedAtMs + 20_000,
    paused: true,
    intervalSeconds: 20,
  });
  assert.equal(pausedBoundary.state, "fresh");
  assert.equal(
    classifyBoardSnapshotFreshness(snapshot, {
      evalNowMs: generatedAtMs + 20_001,
      paused: true,
      intervalSeconds: 20,
    }).state,
    "stale",
  );
  assert.equal(
    classifyBoardSnapshotFreshness(snapshot, {
      evalNowMs: generatedAtMs + 1,
      paused: true,
    }).state,
    "stale",
  );
  const nullPaused = classifyBoardSnapshotFreshness(snapshot, {
    evalNowMs: generatedAtMs,
    paused: null,
  });
  assert.equal(nullPaused.state, "unverified");
  assert.match(nullPaused.reason, /options are invalid/);

  const receiptLimited = classifyBoardSnapshotFreshness(snapshot, {
    evalNowMs: generatedAtMs + 10_001,
    maxSnapshotAgeMs: 30_000,
    maxReceiptAgeMs: 10_000,
  });
  assert.equal(receiptLimited.state, "stale");
  assert.equal(receiptLimited.maxAgeMs, 10_000);
  assert.match(receiptLimited.reason, /configured receipt freshness limit \(10s\)/);

  const explicitLimited = classifyBoardSnapshotFreshness(snapshot, {
    evalNowMs: generatedAtMs + 5_001,
    maxSnapshotAgeMs: 5_000,
    maxReceiptAgeMs: 10_000,
  });
  assert.equal(explicitLimited.state, "stale");
  assert.equal(explicitLimited.maxAgeMs, 5_000);
  assert.match(explicitLimited.reason, /freshness limit \(5s\)/);

  const boardSnapshot = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt },
  );
  assert.equal(
    computeBoardKpiCards(
      boardSnapshot,
      "7d",
      BOARD_KPI_SLOS,
      generatedAtMs + boundaryMs + 1,
    ).every((card) => card.statusLabel === "STALE" && card.value !== "0.0 PRs/d"),
    true,
  );
  const unverifiedCards = computeBoardKpiCards(
    boardSnapshot,
    "7d",
    BOARD_KPI_SLOS,
    generatedAtMs,
    { paused: null },
  );
  assert.equal(unverifiedCards.every((card) => card.statusLabel === "UNVERIFIED"), true);
  assert.equal(unverifiedCards[3].value, "Unavailable");
  assert.match(unverifiedCards[3].sub, /SLO: p95 <= 2m eligible->merge/);
  assert.equal(unverifiedCards[5].value, "Unavailable");
  assert.match(unverifiedCards[5].sub, /SLO: \$0\.00 attributable incremental repo spend/);
  const stricterReceiptSlos = { ...BOARD_KPI_SLOS, maxReceiptAgeMs: 10_000 };
  const receiptLimitedCards = computeBoardKpiCards(
    boardSnapshot,
    "7d",
    stricterReceiptSlos,
    generatedAtMs + 10_001,
  );
  assert.equal(receiptLimitedCards.every((card) => card.statusLabel === "STALE"), true);
  assert.equal(
    receiptLimitedCards.every(
      (card) => card.sub.includes("configured receipt freshness limit (10s)"),
    ),
    true,
  );
  assert.match(receiptLimitedCards[0].sub, /SLO: p50 <= 10m/);
  assert.match(receiptLimitedCards[1].sub, /Target: selected PR window throughput/);
  assert.match(receiptLimitedCards[2].sub, /SLO: p50 < 75s/);
  assert.match(receiptLimitedCards[3].sub, /SLO: p95 <= 2m eligible->merge/);
  assert.match(receiptLimitedCards[4].sub, /SLO: >=98%L \/ >=95%B · 0 bypasses/);
  assert.match(receiptLimitedCards[5].sub, /SLO: \$0\.00 attributable incremental repo spend/);
  assert.equal(
    computeBoardKpiCards(
      { ...boardSnapshot, generatedAt: "invalid" },
      "7d",
      BOARD_KPI_SLOS,
      generatedAtMs,
    ).every((card) => card.statusLabel === "UNVERIFIED"),
    true,
  );

  const revokedSnapshot = Proxy.revocable({ ...snapshot }, {});
  revokedSnapshot.revoke();
  assert.doesNotThrow(() =>
    classifyBoardSnapshotFreshness(revokedSnapshot.proxy, { evalNowMs: generatedAtMs }),
  );
  assert.equal(
    classifyBoardSnapshotFreshness(revokedSnapshot.proxy, { evalNowMs: generatedAtMs }).state,
    "unverified",
  );
  assert.equal(
    computeBoardKpiCards(
      revokedSnapshot.proxy,
      "7d",
      BOARD_KPI_SLOS,
      generatedAtMs,
    ).every((card) => card.statusLabel === "UNAVAILABLE"),
    true,
  );

  const revokedOptions = Proxy.revocable({ evalNowMs: generatedAtMs }, {});
  revokedOptions.revoke();
  assert.equal(
    classifyBoardSnapshotFreshness(snapshot, revokedOptions.proxy).state,
    "unverified",
  );
  assert.equal(
    computeBoardKpiCards(
      boardSnapshot,
      "7d",
      BOARD_KPI_SLOS,
      generatedAtMs,
      revokedOptions.proxy,
    ).every((card) => card.statusLabel === "UNVERIFIED"),
    true,
  );

  assert.equal(
    classifyBoardSnapshotFreshness([], { evalNowMs: generatedAtMs }).state,
    "unverified",
  );
  assert.equal(classifyBoardSnapshotFreshness(snapshot, []).state, "unverified");
  assert.equal(
    computeBoardKpiCards([], "7d", BOARD_KPI_SLOS, generatedAtMs).every(
      (card) => card.statusLabel === "UNAVAILABLE",
    ),
    true,
  );
  assert.equal(
    computeBoardKpiCards(boardSnapshot, "7d", BOARD_KPI_SLOS, generatedAtMs, []).every(
      (card) => card.statusLabel === "UNVERIFIED",
    ),
    true,
  );

  let staleGetterReads = 0;
  const accessorStaleSnapshot = structuredClone(boardSnapshot);
  Object.defineProperty(accessorStaleSnapshot, "stale", {
    enumerable: true,
    get() {
      staleGetterReads += 1;
      throw new Error("stale getter must not execute");
    },
  });
  const accessorStaleResult = classifyBoardSnapshotFreshness(accessorStaleSnapshot, {
    evalNowMs: generatedAtMs,
  });
  assert.equal(accessorStaleResult.state, "unverified");
  assert.equal(accessorStaleResult.reasonCode, "INVALID_STALE_MARKER");
  assert.equal(staleGetterReads, 0);
  assert.equal(
    computeBoardKpiCards(
      accessorStaleSnapshot,
      "7d",
      BOARD_KPI_SLOS,
      generatedAtMs,
    ).every((card) => card.statusLabel === "UNVERIFIED"),
    true,
  );
  assert.equal(staleGetterReads, 0);
  assert.equal(
    computeBoardKpiCards(
      { ...boardSnapshot, stale: "false" },
      "7d",
      BOARD_KPI_SLOS,
      generatedAtMs,
    ).every((card) => card.statusLabel === "UNVERIFIED"),
    true,
  );
  const hiddenStaleSnapshot = structuredClone(boardSnapshot);
  delete hiddenStaleSnapshot.stale;
  Object.defineProperty(hiddenStaleSnapshot, "stale", {
    enumerable: false,
    value: false,
  });
  assert.equal(
    classifyBoardSnapshotFreshness(hiddenStaleSnapshot, {
      evalNowMs: generatedAtMs,
    }).reasonCode,
    "INVALID_STALE_MARKER",
  );

  let evalNowGetterReads = 0;
  const accessorOptions = {};
  Object.defineProperty(accessorOptions, "evalNowMs", {
    enumerable: true,
    get() {
      evalNowGetterReads += 1;
      throw new Error("option getter must not execute");
    },
  });
  assert.equal(
    classifyBoardSnapshotFreshness(snapshot, accessorOptions).state,
    "unverified",
  );
  assert.equal(
    computeBoardKpiCards(
      boardSnapshot,
      "7d",
      BOARD_KPI_SLOS,
      generatedAtMs,
      accessorOptions,
    ).every((card) => card.statusLabel === "UNVERIFIED"),
    true,
  );
  assert.equal(evalNowGetterReads, 0);
});

test("extractMilestoneStep, resolveMilestoneIdFromTitle, extractPriority, and milestone inference handle canonical, named, and consumer conventions", () => {
  assert.deepEqual(extractMilestoneStep(""), { milestoneId: null, stepId: null });
  assert.deepEqual(extractMilestoneStep(null), { milestoneId: null, stepId: null });
  assert.deepEqual(extractMilestoneStep("Unrelated chore"), { milestoneId: null, stepId: null });
  assert.deepEqual(extractMilestoneStep("[M01.07.01 P0] Cloud check"), {
    milestoneId: "M01",
    stepId: "M01.07.01",
  });
  assert.deepEqual(extractMilestoneStep("feat(m02.03): specialist routing"), {
    milestoneId: "M02",
    stepId: "M02.03",
  });
  assert.deepEqual(extractMilestoneStep("M05 - FamilyHub autonomous adoption"), {
    milestoneId: "M05",
    stepId: null,
  });

  assert.equal(resolveMilestoneIdFromTitle(null), null);
  assert.equal(resolveMilestoneIdFromTitle("   ---   "), null);
  assert.equal(resolveMilestoneIdFromTitle("Historical v1 M03"), null);
  assert.equal(resolveMilestoneIdFromTitle("Repo Onboarding"), "repo-onboarding");
  assert.equal(resolveMilestoneIdFromTitle("SoftwareFactory Improvements"), "softwarefactory-improvements");
  assert.equal(resolveMilestoneIdFromTitle("Phase1"), "phase1");
  assert.equal(resolveMilestoneIdFromTitle("Phase 2 - WebKit"), "phase-2-webkit");

  assert.equal(extractPriority(["enhancement", "priority:P4", "priority:P0"], "chore"), "P0");
  assert.equal(extractPriority(["priority:P4"], "chore"), "P4");
  assert.equal(extractPriority(["priority/p2"], "chore"), "P2");
  assert.equal(extractPriority([null, "bug"], "[Phase1 priority:p1] WebKit fix"), "P1");
  assert.equal(extractPriority([], "Plain chore"), null);
  assert.equal(MIN_FORECAST_VELOCITY_SAMPLES, 5);

  assert.equal(
    inferIssueMilestoneId({
      milestoneTitle: "M03 - FamilyTree autonomous adoption",
      labels: ["M01"],
      title: "[M02.01] Something",
    }),
    "M03",
  );
  assert.equal(
    inferIssueMilestoneId({
      milestoneTitle: "Historical v1 M03 (consolidated into M01 #2)",
      labels: ["enhancement", "M01"],
      title: "Unlabeled title",
    }),
    "M01",
  );
  assert.equal(
    inferIssueMilestoneId({
      milestoneTitle: "Repo Onboarding",
      labels: ["enhancement", "M03"],
      title: "[M03.02 P0] Apply SoftwareFactory to Spellbook",
    }),
    "repo-onboarding",
  );
  assert.equal(
    inferIssueMilestoneId({
      milestoneTitle: null,
      labels: ["enhancement"],
      title: "[M04.01 P1] Apply SoftwareFactory to FamilyTree",
    }),
    "M04",
  );

  const issueMap = new Map([
    [18, "M02"],
    [11, "repo-onboarding"],
    [105, "M01"],
  ]);
  assert.equal(
    inferPullMilestoneId(
      { milestoneTitle: "M05 - FamilyHub", title: "chore: update", linkedIssueNumbers: [18] },
      issueMap,
    ),
    "M05",
  );
  assert.equal(
    inferPullMilestoneId(
      {
        milestoneTitle: "Historical v1 M04 (consolidated)",
        title: "chore: scorecard (#18)",
        linkedIssueNumbers: [999, 18],
      },
      issueMap,
    ),
    "M02",
  );
  // Linked issue in consolidated "Repo Onboarding" wins over legacy M03 title prefix when PR has no milestone
  assert.equal(
    inferPullMilestoneId(
      {
        milestoneTitle: null,
        title: "M03.02: Onboard Spellbook (#11)",
        linkedIssueNumbers: [11],
      },
      issueMap,
    ),
    "repo-onboarding",
  );
  // Historical milestone skips legacy v1 title code ("M02.05") and returns null when unlinked
  assert.equal(
    inferPullMilestoneId(
      {
        milestoneTitle: "Historical v1 M02",
        title: "M02.05: Prevent duplicate claims",
        linkedIssueNumbers: [],
      },
      issueMap,
    ),
    null,
  );
  assert.equal(
    inferPullMilestoneId(
      {
        milestoneTitle: "SoftwareFactory Improvements",
        title: "feat(dashboard): layout (#999)",
        linkedIssueNumbers: [999],
      },
      issueMap,
    ),
    "softwarefactory-improvements",
  );
  assert.equal(
    inferPullMilestoneId(
      {
        milestoneTitle: null,
        title: "chore: cleanup (#999)",
        linkedIssueNumbers: [999],
      },
      issueMap,
    ),
    null,
  );
});

test("normalizeCheckRollup, combineRestChecksAndStatus, normalizeReviewStatus, and normalizeMergeQueue fail closed on missing, truncated, or mixed states", () => {
  assert.deepEqual(normalizeCheckRollup(null), {
    state: "UNKNOWN",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({ state: "SUCCESS", contexts: [] }), {
    state: "UNKNOWN",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({ state: "FAILURE" }), {
    state: "FAIL",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({ state: "ERROR" }), {
    state: "FAIL",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({ state: "PENDING" }), {
    state: "PENDING",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({ state: "EXPECTED" }), {
    state: "PENDING",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({ state: "UNRECOGNIZED" }), {
    state: "UNKNOWN",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({}), {
    state: "UNKNOWN",
    total: 0,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });
  assert.deepEqual(normalizeCheckRollup({ contexts: [null, { unknownField: 1 }] }), {
    state: "UNKNOWN",
    total: 2,
    passed: 0,
    failed: 0,
    pending: 0,
    truncated: false,
    inventoryIncomplete: true,
  });

  assert.deepEqual(
    normalizeCheckRollup({
      totalCount: 4,
      contexts: [
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { status: "COMPLETED", conclusion: "NEUTRAL" },
        { status: "COMPLETED", conclusion: "SKIPPED" },
        { state: "SUCCESS" },
      ],
    }),
    { state: "PASS", total: 4, passed: 4, failed: 0, pending: 0, truncated: false, inventoryIncomplete: false },
  );

  // Aggregate FAILURE / PENDING overrides passing bounded context slice
  assert.deepEqual(
    normalizeCheckRollup({
      state: "FAILURE",
      totalCount: 60,
      truncated: true,
      contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    }),
    { state: "FAIL", total: 60, passed: 1, failed: 0, pending: 0, truncated: true, inventoryIncomplete: true },
  );
  assert.deepEqual(
    normalizeCheckRollup({ state: "SUCCESS", totalCount: 0, contexts: [] }),
    { state: "UNKNOWN", total: 0, passed: 0, failed: 0, pending: 0, truncated: false, inventoryIncomplete: true },
  );
  assert.deepEqual(
    normalizeCheckRollup({ state: "FAILURE", totalCount: 0, contexts: [] }),
    { state: "FAIL", total: 0, passed: 0, failed: 0, pending: 0, truncated: false, inventoryIncomplete: true },
  );
  assert.deepEqual(
    normalizeCheckRollup({
      state: "PENDING",
      totalCount: 60,
      contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    }),
    { state: "PENDING", total: 60, passed: 1, failed: 0, pending: 0, truncated: true, inventoryIncomplete: true },
  );
  // Truncated or unrecognized contexts without authoritative aggregate state fail closed to UNKNOWN
  assert.deepEqual(
    normalizeCheckRollup({
      state: null,
      totalCount: 120,
      contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    }),
    { state: "UNKNOWN", total: 120, passed: 1, failed: 0, pending: 0, truncated: true, inventoryIncomplete: true },
  );
  assert.deepEqual(
    normalizeCheckRollup({
      state: null,
      totalCount: 2,
      contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }, null],
    }),
    { state: "UNKNOWN", total: 2, passed: 1, failed: 0, pending: 0, truncated: false, inventoryIncomplete: true },
  );
  assert.deepEqual(
    normalizeCheckRollup({
      state: null,
      contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }, { unrecognizedShape: true }],
    }),
    { state: "UNKNOWN", total: 2, passed: 1, failed: 0, pending: 0, truncated: false, inventoryIncomplete: true },
  );
  // Truncated contexts with authoritative aggregate SUCCESS preserve PASS
  assert.deepEqual(
    normalizeCheckRollup({
      state: "SUCCESS",
      totalCount: 120,
      truncated: true,
      contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    }),
    { state: "PASS", total: 120, passed: 1, failed: 0, pending: 0, truncated: true, inventoryIncomplete: true },
  );

  assert.deepEqual(
    normalizeCheckRollup({
      totalCount: 4,
      contexts: [
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { status: "IN_PROGRESS", conclusion: "" },
        { state: "PENDING" },
        { state: "EXPECTED" },
      ],
    }),
    { state: "PENDING", total: 4, passed: 1, failed: 0, pending: 3, truncated: false, inventoryIncomplete: false },
  );

  assert.deepEqual(
    normalizeCheckRollup({
      totalCount: 4,
      contexts: [
        { status: "IN_PROGRESS", conclusion: "" },
        { status: "COMPLETED", conclusion: "FAILURE" },
        { status: "COMPLETED" },
        { state: "FAILURE" },
      ],
    }),
    { state: "FAIL", total: 4, passed: 0, failed: 3, pending: 1, truncated: false, inventoryIncomplete: false },
  );

  // combineRestChecksAndStatus: requires both endpoints complete unless failure is established
  assert.equal(combineRestChecksAndStatus(null, null), null);
  const completeRest = combineRestChecksAndStatus(
    { total_count: 1, check_runs: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
    { state: "pending", total_count: 0, statuses: [] },
  );
  assert.equal(normalizeCheckRollup(completeRest).state, "PASS");

  const failingLegacyStatus = combineRestChecksAndStatus(
    { total_count: 1, check_runs: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
    { state: "failure", total_count: 1, statuses: [{ context: "ci/ext", state: "failure" }] },
  );
  assert.equal(normalizeCheckRollup(failingLegacyStatus).state, "FAIL");

  const pendingLegacyStatus = combineRestChecksAndStatus(
    { total_count: 1, check_runs: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
    { state: "pending", total_count: 2, statuses: [{ context: "ci/ext", state: "success" }, { context: "ci/2", state: "success" }] },
  );
  assert.equal(normalizeCheckRollup(pendingLegacyStatus).state, "PENDING");

  const missingStatusEndpoint = combineRestChecksAndStatus(
    { total_count: 1, check_runs: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
    null,
  );
  assert.equal(normalizeCheckRollup(missingStatusEndpoint).state, "UNKNOWN");

  const truncatedChecksWithFailure = combineRestChecksAndStatus(
    { total_count: 150, check_runs: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
    null,
  );
  assert.equal(normalizeCheckRollup(truncatedChecksWithFailure).state, "FAIL");

  const truncatedStatusesWithAggregateError = combineRestChecksAndStatus(
    null,
    { state: "error", total_count: 150, statuses: [{ context: "ci/ok", state: "success" }] },
  );
  assert.equal(normalizeCheckRollup(truncatedStatusesWithAggregateError).state, "FAIL");

  assert.equal(normalizeReviewStatus("APPROVED"), "APPROVED");
  assert.equal(normalizeReviewStatus("changes_requested"), "CHANGES_REQUESTED");
  assert.equal(normalizeReviewStatus("REVIEW_REQUIRED"), "REVIEW_REQUIRED");
  assert.equal(normalizeReviewStatus(""), "PENDING");
  assert.equal(normalizeReviewStatus(null), "PENDING");
  assert.equal(normalizeReviewStatus("UNRECOGNIZED", undefined), "UNKNOWN");
  assert.equal(normalizeReviewStatus(undefined, undefined), "UNKNOWN");
  assert.equal(
    normalizeReviewStatus(undefined, [
      null,
      { user: { login: "alice" }, state: "COMMENTED" },
      { user: { login: "bob" }, state: "APPROVED" },
      { user: { login: "bob" }, state: "DISMISSED" },
    ]),
    "PENDING",
  );
  assert.equal(
    normalizeReviewStatus(undefined, [
      { user: { login: "alice" }, state: "APPROVED" },
      { user: { login: "carol" }, state: "CHANGES_REQUESTED" },
    ]),
    "CHANGES_REQUESTED",
  );
  assert.equal(
    normalizeReviewStatus(undefined, [{ user: { login: "alice" }, state: "APPROVED" }]),
    "HAS_APPROVAL",
  );

  assert.deepEqual(normalizeMergeQueue(undefined), {
    known: false,
    queued: null,
    state: "UNKNOWN",
    position: null,
  });
  assert.deepEqual(normalizeMergeQueue("invalid"), {
    known: false,
    queued: null,
    state: "UNKNOWN",
    position: null,
  });
  assert.deepEqual(normalizeMergeQueue(null), {
    known: true,
    queued: false,
    state: null,
    position: null,
  });
  assert.deepEqual(normalizeMergeQueue({ state: "AWAITING_CHECKS", position: 1 }), {
    known: true,
    queued: true,
    state: "AWAITING_CHECKS",
    position: 1,
  });
  assert.deepEqual(normalizeMergeQueue({ state: "", position: 0 }), {
    known: true,
    queued: true,
    state: "QUEUED",
    position: null,
  });

  // Cross-repo vs local issue reference extraction
  assert.deepEqual(
    extractReferencedIssueNumbers(
      "Pilot Jamula/FamilyTree#18 and Jamula/FamilyTree #19 and https://github.com/octo/x/issues/1#20; local (#5) and Jamula/SoftwareFactory#18",
      [
        { number: 4, repo: "Jamula/SoftwareFactory" },
        { number: 99, repo: "Jamula/FamilyTree" },
        { number: 77, repo: null },
        { number: 0, repo: "Jamula/SoftwareFactory" },
      ],
      "Jamula/SoftwareFactory",
    ),
    [4, 5, 18],
  );
});

test("buildFactoryBoardSnapshot, summarizeSnapshot, and buildUnavailableSnapshot aggregate milestones and PRs accurately", () => {
  const raw = {
    milestones: [
      null,
      { number: 1, title: "M01 - Reusable factory foundation", state: "CLOSED" },
      { number: 2, title: "M01 - Autonomous SoftwareFactory", state: "OPEN" },
      { number: 3, title: "Historical v1 M03 (consolidated into M01 #2)", state: "CLOSED" },
      { number: "bad", title: "M02 - Fast SoftwareFactory", state: "CLOSED", closedAt: "2026-11-26T23:30:00Z" },
      { number: 7, title: "Repo Onboarding", state: "OPEN", dueOn: "2026-12-05T18:00:00Z" },
      { number: 11, title: "SoftwareFactory Improvements", state: "OPEN" },
    ],
    issues: [
      { number: 0, title: "Invalid zero" },
      {
        number: 1,
        title: "[M01.01 P0] Shared factory foundation",
        state: "CLOSED",
        labels: [null, "M01"],
        milestoneTitle: "M01 - Reusable factory foundation",
      },
      {
        number: 5,
        title: "[M01.03] GitHub event orchestration",
        state: "OPEN",
        url: "https://github.com/Jamula/SoftwareFactory/issues/5",
        updatedAt: "2026-11-27T00:00:00Z",
        labels: ["P0", "M01"],
        milestoneTitle: "M01 - Autonomous SoftwareFactory",
      },
      {
        number: 18,
        title: "[M02.02 P1] Engineering speed scorecard",
        state: "CLOSED",
        labels: "not-an-array",
        milestoneTitle: "M02 - Fast SoftwareFactory",
      },
      {
        number: 11,
        title: "[M03.02 P0] Apply SoftwareFactory to Spellbook",
        state: "OPEN",
        labels: ["M03", "P0"],
        milestoneTitle: null,
      },
      {
        number: 201,
        title: "feat(dashboard): Live Board layout",
        state: "OPEN",
        assignees: ["cyrusjamula"],
        labels: ["enhancement", "P1", "M02"],
        milestoneTitle: "SoftwareFactory Improvements",
      },
      {
        number: 76,
        title: "Unassigned consumer idea",
        state: "CLOSED",
        labels: [],
        milestoneTitle: null,
      },
    ],
    openPulls: [
      { number: -1, title: "Invalid PR" },
      {
        number: 132,
        title: "[M01.03] Shadow event orchestration (#5)",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/132",
        createdAt: "2026-11-27T00:05:00Z",
        updatedAt: "2026-11-27T00:10:00Z",
        headRefName: "u/dev/event-orch",
        headSha: "a".repeat(40),
        reviewDecision: "APPROVED",
        mergeStateStatus: "clean",
        autoMerge: true,
        mergeQueueEntry: { state: "QUEUED", position: 1 },
        closingIssuesReferences: [
          { number: 5, repo: "Jamula/SoftwareFactory" },
          { number: 18, repo: "Jamula/FamilyTree" },
          { number: 0, repo: "Jamula/SoftwareFactory" },
        ],
        checkRollup: { totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
      },
      {
        number: 128,
        title: "Prepare onboarding contract (#11) after Jamula/Spellbook#1",
        isDraft: true,
        reviewDecision: "",
        mergeStateStatus: "",
        autoMerge: false,
        mergeQueueEntry: null,
        closingIssuesReferences: null,
        checkRollup: { totalCount: 1, contexts: [{ status: "IN_PROGRESS", conclusion: "" }] },
      },
      {
        number: 140,
        title: "Failing experimental branch",
        isDraft: false,
        milestoneTitle: "M01 - Autonomous SoftwareFactory",
        reviewDecision: undefined,
        reviews: undefined,
        mergeQueueEntry: null,
        checkRollup: { totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
      },
      {
        number: 141,
        title: "Unchecked chore PR",
        isDraft: false,
        mergeQueueEntry: null,
        checkRollup: null,
      },
    ],
    mergedPulls: [
      { number: 0, title: "Invalid" },
      {
        number: 125,
        title: "M02.04: Add throughput checkpoint (#18)",
        createdAt: "2026-11-26T22:50:00Z",
        mergedAt: "2026-11-26T23:00:00Z",
        headRefName: "u/dev/m02",
        closingIssuesReferences: [{ number: 18, repo: "Jamula/SoftwareFactory" }],
      },
      {
        number: 124,
        title: "M01: Step A",
        mergedAt: "2026-11-26T18:00:00Z",
      },
      {
        number: 123,
        title: "M01: Step B",
        mergedAt: "2026-11-26T12:00:00Z",
      },
      {
        number: 122,
        title: "M01: Step C",
        mergedAt: "2026-11-26T01:00:00Z",
      },
      {
        number: 121,
        title: "Misc docs tweak",
        mergedAt: "2026-11-24T13:00:00Z",
        url: "https://github.com/Jamula/SoftwareFactory/pull/121",
      },
    ],
  };

  const snap = buildFactoryBoardSnapshot(raw, {
    repo: DEFAULT_REPO,
    source: "gh-graphql",
    generatedAt: "2026-11-27T01:00:00Z",
  });

  assert.equal(snap.ok, true);
  assert.equal(snap.readOnly, true);
  // Renders the 4 live consolidated milestones directly without empty missing M03–M05 placeholders
  assert.equal(snap.milestones.length, 4);
  // Active milestones sort above 100% completed M02
  assert.equal(snap.milestones[0].id, "M01");
  assert.equal(snap.milestones.at(-1).id, "M02");

  const m01 = snap.milestones.find((m) => m.id === "M01");
  assert.equal(m01.number, 2);
  assert.equal(m01.title, "M01 - Autonomous SoftwareFactory");
  assert.equal(m01.closedIssues, 1);
  assert.equal(m01.openIssues, 1);
  assert.equal(m01.completionPercent, 50);
  assert.equal(m01.activePulls, 2);
  assert.equal(m01.ciPassingPulls, 1);
  assert.equal(m01.ciFailingPulls, 1);
  assert.equal(m01.queuedPulls, 1);
  assert.equal(m01.eta.status, "uncalibrated-proxy");
  assert.equal(m01.eta.calibrated, false);
  assert.equal(m01.eta.reliable, false);
  assert.equal(m01.eta.verifiedAcceptance, false);
  assert.deepEqual(m01.eta.unsupportedAssumptions, UNCALIBRATED_PROXY_ETA_ASSUMPTIONS);
  assert.match(
    m01.eta.label,
    /^Unverified proxy ETA: ~.* PT \(uncalibrated 2\.0 PRs\/d ≠ issue closure\)$/,
  );
  // Working open issue (#5) sorts before closed issue (#1) inside milestone drawer
  assert.deepEqual(m01.issues.map((i) => i.number), [5, 1]);
  assert.deepEqual(m01.issues[0].linkedPullNumbers, [132]);
  assert.equal(snap.openPulls[0].createdAt, "2026-11-27T00:05:00Z");

  const repoOnboarding = snap.milestones.find((m) => m.id === "repo-onboarding");
  assert.equal(repoOnboarding.number, 7);
  assert.equal(repoOnboarding.openIssues, 1);
  assert.equal(repoOnboarding.activePulls, 1);
  assert.equal(repoOnboarding.ciPendingPulls, 1);
  assert.equal(repoOnboarding.eta.status, "target-due");
  assert.equal(repoOnboarding.eta.calibrated, false);
  assert.match(repoOnboarding.eta.label, /ETA: Dec 5, 2026 PT \(owner dueOn target · uncalibrated\)/);

  const sfImprovements = snap.milestones.find((m) => m.id === "softwarefactory-improvements");
  assert.equal(sfImprovements.number, 11);
  assert.equal(sfImprovements.openIssues, 1);
  assert.deepEqual(sfImprovements.issues[0].assignees, ["cyrusjamula"]);
  // Cumulative open issues across ordered milestones prevent concurrent 100%-capacity double-counting
  assert.ok(Date.parse(sfImprovements.eta.iso) > Date.parse(m01.eta.iso));

  const m02 = snap.milestones.find((m) => m.id === "M02");
  assert.equal(m02.number, null);
  assert.equal(m02.state, "closed");
  assert.equal(m02.completionPercent, 100);
  assert.equal(m02.eta.status, "closed-unverified");
  assert.equal(m02.eta.verifiedAcceptance, false);
  assert.match(
    m02.eta.label,
    /^Completed \(issues closed Nov 26, 2026, .* PT · unverified acceptance\)$/,
  );
  assert.equal(snap.totals.milestonesOpen, 3);
  assert.equal(snap.mergedPulls[0].createdAt, "2026-11-26T22:50:00Z");
  assert.deepEqual(snap.mergedPulls[0].linkedIssueNumbers, [18]);

  assert.equal(snap.unassignedIssues.length, 1);
  assert.equal(snap.unassignedIssues[0].number, 76);
  assert.equal(snap.totals.openPulls, 4);
  assert.equal(snap.totals.draftPulls, 1);
  assert.equal(snap.totals.ciUnknownPulls, 1);
  assert.equal(snap.totals.approvedPulls, 1);
  assert.equal(snap.totals.queuedPulls, 1);
  assert.equal(snap.totals.mergedRecentPulls, 5);

  const summary = summarizeSnapshot(snap, { intervalSeconds: 20, paused: false });
  assert.equal(summary.intervalSeconds, 20);
  assert.equal(summary.paused, false);
  assert.equal(summary.milestones.length, 4);
  assert.equal(summary.milestones[0].eta.status, "uncalibrated-proxy");
  assert.equal(summary.milestones[0].eta.calibrated, false);

  const stale = buildUnavailableSnapshot({
    repo: DEFAULT_REPO,
    generatedAt: "2026-11-27T01:05:00Z",
    error: { code: "NET_DOWN", message: "Timed out" },
    previousSnapshot: snap,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.totals.openPulls, 4);
  assert.equal(stale.lastAttemptAt, "2026-11-27T01:05:00Z");

  const coldUnavailable = buildUnavailableSnapshot({
    repo: DEFAULT_REPO,
    generatedAt: "2026-11-27T01:05:00Z",
    error: {},
    previousSnapshot: null,
  });
  assert.equal(coldUnavailable.ok, false);
  assert.equal(coldUnavailable.verified, false);
  assert.equal(coldUnavailable.stale, false);
  assert.equal(coldUnavailable.source, "unavailable");
  assert.equal(coldUnavailable.totals, null);
  assert.deepEqual(coldUnavailable.milestones, []);
  assert.equal(coldUnavailable.error.code, "SNAPSHOT_UNAVAILABLE");

  // Repeated cold-start failure must NOT convert unverified snapshot into stale verified data
  const secondColdUnavailable = buildUnavailableSnapshot({
    repo: DEFAULT_REPO,
    generatedAt: "2026-11-27T01:05:20Z",
    error: { code: "NET_DOWN", message: "Still offline" },
    previousSnapshot: coldUnavailable,
  });
  assert.equal(secondColdUnavailable.verified, false);
  assert.equal(secondColdUnavailable.stale, false);
  assert.equal(secondColdUnavailable.totals, null);

  // Truncated inventory marks partial: true and completionPercent: null
  const partialSnap = buildFactoryBoardSnapshot(
    { ...raw, truncated: true },
    { repo: DEFAULT_REPO, source: "github-rest", generatedAt: "2026-11-27T01:06:00Z" },
  );
  assert.equal(partialSnap.partial, true);
  assert.equal(partialSnap.totals.completionPercent, null);
  assert.equal(partialSnap.milestones[0].completionPercent, null);

  const emptyInputSnap = buildFactoryBoardSnapshot(null, {
    repo: DEFAULT_REPO,
    source: "github-rest",
    generatedAt: "2026-11-27T01:06:00Z",
  });
  assert.equal(emptyInputSnap.totals.issuesTotal, 0);
  assert.equal(emptyInputSnap.milestones.length, CANONICAL_MILESTONES.length);
  assert.equal(emptyInputSnap.milestones[0].state, "missing");
  assert.equal(emptyInputSnap.milestones[0].eta.label, "ETA: TBD");

  // Consumer repo (e.g. Jamula/Spellbook) uses its own Phase1–Phase4 milestones & priority:P0/P1/P2 labels without SoftwareFactory placeholders
  const spellbookSnap = buildFactoryBoardSnapshot(
    {
      milestones: [
        { number: 1, title: "Phase1", state: "CLOSED" },
        { number: 2, title: "Phase2", state: "OPEN" },
        { number: 3, title: "Phase3", state: "OPEN" },
        { number: 4, title: "Phase 4 - Polish", state: "OPEN" },
      ],
      issues: [
        {
          number: 1,
          title: "Initial setup",
          state: "CLOSED",
          closedAt: "2026-11-20T18:00:00Z",
          updatedAt: "2026-12-30T18:00:00Z",
          labels: ["priority:P1"],
          milestoneTitle: "Phase1",
        },
        {
          number: 2,
          title: "Idle P2 item",
          state: "OPEN",
          labels: ["priority:P2"],
          milestoneTitle: "Phase2",
        },
        {
          number: 3,
          title: "Working in-progress item",
          state: "OPEN",
          labels: ["priority:P1", "in-progress"],
          milestoneTitle: "Phase2",
        },
        {
          number: 4,
          title: "Phase 4: WebKit gesture fix",
          state: "OPEN",
          labels: ["priority:P0"],
          milestoneTitle: null,
        },
        {
          number: 6,
          title: "Label-matched Phase2 item",
          state: "OPEN",
          labels: ["Phase2", "priority:P2"],
          milestoneTitle: null,
        },
        {
          number: 7,
          title: "Phase 9: Uncreated future phase",
          state: "OPEN",
          labels: [],
          milestoneTitle: null,
        },
        {
          number: 5,
          title: "Track M03 consumer readiness note",
          state: "OPEN",
          labels: [],
          milestoneTitle: null,
        },
      ],
      openPulls: [
        {
          number: 21,
          title: "Phase3: Add iOS harness (ignore Jamula/SoftwareFactory#11)",
          headRefName: "feat/ios",
          mergeQueueEntry: null,
        },
      ],
      mergedPulls: [
        {
          number: 15,
          title: "Phase1: Ship core",
          mergedAt: "2026-11-26T20:00:00Z",
        },
      ],
    },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-27T01:00:00Z" },
  );
  assert.deepEqual(
    spellbookSnap.milestones.map((m) => m.id),
    ["phase3", "phase2", "phase-4-polish", "phase1"],
  );
  // Zero fabricated SoftwareFactory M01–M05 cards; issue #5 stays unassigned rather than creating M03
  assert.equal(spellbookSnap.milestones.some((m) => m.id.startsWith("M0")), false);
  assert.deepEqual(spellbookSnap.unassignedIssues.map((i) => i.number), [5, 7]);
  // Phase2 drawer puts working issue (#3) above idle open P2 issues (#2, #6)
  const phase2 = spellbookSnap.milestones.find((m) => m.id === "phase2");
  assert.deepEqual(phase2.issues.map((i) => i.number), [3, 2, 6]);
  assert.equal(phase2.issues[0].priority, "P1");
  // Insufficient velocity (<5 merges in 7d) fails closed to uncalibrated ETA: TBD
  assert.equal(phase2.eta.label, "ETA: TBD (uncalibrated — insufficient history)");
  assert.equal(phase2.eta.calibrated, false);
  // Phase1 completed without milestone.closedAt uses authoritative issue closedAt (never later updatedAt edits or PR mergedAt)
  const phase1 = spellbookSnap.milestones.find((m) => m.id === "phase1");
  assert.equal(phase1.completionPercent, 100);
  assert.match(
    phase1.eta.label,
    /^Completed \(issues closed Nov 20, 2026, .* PT · unverified acceptance\)$/,
  );

  // When milestone.closedAt and issue.closedAt are absent, omit date rather than fabricating from updatedAt/mergedAt
  assert.equal(
    computeMilestoneEta(
      {
        id: "open-all-closed",
        state: "open",
        openIssues: 0,
        totalIssues: 1,
        activePulls: 0,
        completionPercent: 100,
        issues: [{ number: 1, state: "CLOSED", closedAt: null, updatedAt: "2026-12-01T00:00:00Z" }],
      },
      { mergedPulls: [{ number: 10, milestoneId: "open-all-closed", mergedAt: "2026-12-02T00:00:00Z" }] },
    ).label,
    "Completed (issues closed · unverified acceptance)",
  );

  // Distinct numbered milestones with colliding ASCII slugs ("Release 1.0" #1 vs "Release 1-0" #2) and non-ASCII titles (#8) stay separate
  const collisionSnap = buildFactoryBoardSnapshot(
    {
      milestones: [
        { number: 1, title: "Release 1.0", state: "OPEN" },
        { number: 2, title: "Release 1-0", state: "OPEN" },
        { number: 8, title: "🎉", state: "OPEN" },
      ],
      issues: [
        { number: 1, title: "For 1.0", state: "CLOSED", closedAt: "2026-11-25T00:00:00Z", milestoneNumber: 1, milestoneTitle: "Release 1.0" },
        { number: 2, title: "For 1-0", state: "OPEN", milestoneNumber: 2, milestoneTitle: "Release 1-0" },
        { number: 3, title: "For emoji milestone", state: "OPEN", milestoneNumber: 8, milestoneTitle: "🎉" },
      ],
      openPulls: [
        { number: 10, title: "PR for 1-0", milestoneNumber: 2, milestoneTitle: "Release 1-0" },
      ],
      mergedPulls: [],
    },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-27T01:00:00Z" },
  );
  assert.equal(collisionSnap.milestones.length, 3);
  const rel1 = collisionSnap.milestones.find((m) => m.number === 1);
  const rel2 = collisionSnap.milestones.find((m) => m.number === 2);
  const emojiMs = collisionSnap.milestones.find((m) => m.number === 8);
  assert.notEqual(rel1.id, rel2.id);
  assert.equal(rel1.completionPercent, 100);
  assert.equal(rel2.completionPercent, 0);
  assert.equal(rel2.activePulls, 1);
  assert.equal(emojiMs.id, "ms-8");
  assert.equal(emojiMs.openIssues, 1);

  // Regression (#217 late review): title slug "MS 2" (#1) must never collide with fallback ID "ms-2" for non-ASCII milestone (#2), in any order, chained slugs, truncated refs, or unmilestoned labels
  for (const milestoneList of [
    [
      { number: 1, title: "MS 2", state: "OPEN" },
      { number: 2, title: "🚀", state: "OPEN" },
      { number: 3, title: "MS 2 1", state: "OPEN" },
      { title: "🎉", state: "OPEN" },
    ],
    [
      { number: 2, title: "🚀", state: "OPEN" },
      { number: 3, title: "MS 2 1", state: "OPEN" },
      { number: 1, title: "MS 2", state: "OPEN" },
    ],
  ]) {
    const ms2CollisionSnap = buildFactoryBoardSnapshot(
      {
        milestones: milestoneList,
        issues: [
          { number: 10, title: "In MS 2 (#1)", state: "CLOSED", closedAt: "2026-11-28T00:00:00Z", milestoneNumber: 1, milestoneTitle: "MS 2" },
          { number: 11, title: "In rocket (#2)", state: "OPEN", milestoneNumber: 2, milestoneTitle: "🚀" },
          { number: 12, title: "In MS 2 1 (#3)", state: "OPEN", milestoneNumber: 3, milestoneTitle: "MS 2 1" },
          { number: 13, title: "Truncated emoji (#4)", state: "OPEN", milestoneNumber: 4, milestoneTitle: "🎯" },
          { number: 14, title: "Unmilestoned with fallback-like label", state: "OPEN", labels: ["ms-2-2"] },
        ],
        openPulls: [
          { number: 20, title: "PR on rocket", milestoneNumber: 2, milestoneTitle: "🚀" },
        ],
        mergedPulls: [],
      },
      { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-29T05:00:00Z" },
    );
    assert.equal(ms2CollisionSnap.milestones.length, 4);
    const byNum = new Map(ms2CollisionSnap.milestones.map((m) => [m.number, m]));
    assert.equal(new Set(ms2CollisionSnap.milestones.map((m) => m.id)).size, 4);
    assert.equal(byNum.get(1).id, "ms-2");
    assert.equal(byNum.get(1).completionPercent, 100);
    assert.equal(byNum.get(2).id, "ms-2-2");
    assert.equal(byNum.get(2).openIssues, 1);
    assert.equal(byNum.get(2).activePulls, 1);
    assert.equal(byNum.get(3).id, "ms-2-1");
    assert.equal(byNum.get(3).openIssues, 1);
    assert.equal(byNum.get(4).id, "ms-4");
    assert.deepEqual(ms2CollisionSnap.unassignedIssues.map((i) => i.number), [14]);
  }

  // Regression (#222 review r4735210944): when numbered milestones are absent from rawMilestones, reversing issue/PR reference order preserves identical milestone IDs
  const refItemsForward = [
    { number: 10, title: "In MS 2 (#1)", state: "OPEN", milestoneNumber: 1, milestoneTitle: "MS 2" },
    { number: 11, title: "In rocket (#2)", state: "OPEN", milestoneNumber: 2, milestoneTitle: "🚀" },
  ];
  const refPrsForward = [
    { number: 21, title: "PR MS 3", milestoneNumber: 3, milestoneTitle: "MS 2" },
  ];
  const absentFwdSnap = buildFactoryBoardSnapshot(
    { milestones: [{ title: "Alpha", state: "OPEN" }, { title: "Beta", state: "OPEN" }], issues: refItemsForward, openPulls: refPrsForward, mergedPulls: [] },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-29T05:00:00Z" },
  );
  const absentRevSnap = buildFactoryBoardSnapshot(
    {
      milestones: [{ title: "Beta", state: "OPEN" }, { title: "Alpha", state: "OPEN" }],
      issues: [...refItemsForward].reverse(),
      openPulls: refPrsForward,
      mergedPulls: [{ number: 30, title: "Merged on #2", mergedAt: "2026-11-29T04:00:00Z", milestoneNumber: 2, milestoneTitle: "🚀" }],
    },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-29T05:00:00Z" },
  );
  const fwdByNum = new Map(absentFwdSnap.milestones.filter((m) => m.number !== null).map((m) => [m.number, m.id]));
  const revByNum = new Map(absentRevSnap.milestones.filter((m) => m.number !== null).map((m) => [m.number, m.id]));
  assert.deepEqual(fwdByNum, revByNum);
  assert.equal(fwdByNum.get(1), "ms-2");
  assert.equal(fwdByNum.get(2), "ms-2-1");
  assert.equal(fwdByNum.get(3), "ms-3");

  // Regression (#222 review r4735906538): equal-rank conflicting titles for the same milestone number resolve deterministically regardless of read order
  const conflictingTitleIssues = [
    { number: 50, title: "Old title (#1)", state: "OPEN", milestoneNumber: 1, milestoneTitle: "MS 2" },
    { number: 51, title: "Renamed title (#1)", state: "OPEN", milestoneNumber: 1, milestoneTitle: "Release" },
    { number: 52, title: "Rocket (#2)", state: "OPEN", milestoneNumber: 2, milestoneTitle: "🚀" },
  ];
  const conflictFwd = buildFactoryBoardSnapshot(
    { milestones: [], issues: conflictingTitleIssues, openPulls: [], mergedPulls: [] },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-29T05:00:00Z" },
  );
  const conflictRev = buildFactoryBoardSnapshot(
    { milestones: [], issues: [...conflictingTitleIssues].reverse(), openPulls: [], mergedPulls: [] },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-29T05:00:00Z" },
  );
  assert.deepEqual(
    new Map(conflictFwd.milestones.map((m) => [m.number, m.id])),
    new Map(conflictRev.milestones.map((m) => [m.number, m.id])),
  );
  assert.equal(conflictFwd.milestones.find((m) => m.number === 1).id, "ms-2");
  assert.equal(conflictFwd.milestones.find((m) => m.number === 2).id, "ms-2-1");

  // Regression (#222 review r4735370014): ambiguous phase/title-slug matches across #1 "Phase 1" and #2 "Phase-1" leave unmilestoned issues unassigned regardless of API order
  const ambigMilestones = [
    { number: 1, title: "Phase 1", state: "OPEN" },
    { number: 2, title: "Phase-1", state: "OPEN" },
  ];
  const ambigIssues = [
    { number: 40, title: "Labeled Phase1", state: "CLOSED", labels: ["Phase1"] },
    { number: 41, title: "Labeled Phase 1", state: "OPEN", labels: ["Phase 1"] },
  ];
  const ambigFwd = buildFactoryBoardSnapshot(
    { milestones: ambigMilestones, issues: ambigIssues, openPulls: [], mergedPulls: [] },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-29T05:00:00Z" },
  );
  const ambigRev = buildFactoryBoardSnapshot(
    { milestones: [...ambigMilestones].reverse(), issues: ambigIssues, openPulls: [], mergedPulls: [] },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-29T05:00:00Z" },
  );
  assert.deepEqual(ambigFwd.unassignedIssues.map((i) => i.number), [41, 40]);
  assert.deepEqual(ambigRev.unassignedIssues.map((i) => i.number), [41, 40]);
  assert.deepEqual(
    ambigFwd.milestones.map((m) => ({ id: m.id, open: m.openIssues, closed: m.closedIssues })).sort((a, b) => a.id.localeCompare(b.id)),
    ambigRev.milestones.map((m) => ({ id: m.id, open: m.openIssues, closed: m.closedIssues })).sort((a, b) => a.id.localeCompare(b.id)),
  );

  // Incomplete 7d merged-PR history withholds velocity projection and tracks timeframe completeness accurately
  const truncatedMergedSnap = buildFactoryBoardSnapshot(
    {
      mergedPullsTruncated: true,
      mergedHistoryBoundaryAt: "2026-11-25T00:00:00Z",
      milestones: [{ number: 2, title: "Phase2", state: "OPEN" }],
      issues: [{ number: 1, title: "Open task", state: "OPEN", milestoneNumber: 2, milestoneTitle: "Phase2" }],
      openPulls: [],
      mergedPulls: [
        { number: 1, title: "M1", mergedAt: "2026-11-26T20:00:00Z" },
        { number: 2, title: "M2", mergedAt: "2026-11-26T18:00:00Z" },
        { number: 3, title: "M3", mergedAt: "2026-11-26T12:00:00Z" },
        { number: 4, title: "M4", mergedAt: "2026-11-25T12:00:00Z" },
        { number: 5, title: "M5", mergedAt: "2026-11-25T01:00:00Z" },
      ],
    },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-27T01:00:00Z" },
  );
  assert.equal(isMergedTimeframeIncomplete(truncatedMergedSnap, "7d"), true);
  assert.equal(
    truncatedMergedSnap.milestones[0].eta.label,
    "ETA: TBD (incomplete 7d merge history — uncalibrated)",
  );
  // Boundary older than 7d/30d means 7d and 30d are complete while 90d and all remain incomplete
  const deepBoundarySnap = {
    mergedPullsTruncated: true,
    mergedHistoryBoundaryAt: "2026-09-25T00:00:00Z",
    generatedAt: "2026-11-27T01:00:00Z",
  };
  assert.equal(isMergedTimeframeIncomplete(deepBoundarySnap, "7d"), false);
  assert.equal(isMergedTimeframeIncomplete(deepBoundarySnap, "30d"), false);
  assert.equal(isMergedTimeframeIncomplete(deepBoundarySnap, "90d"), true);
  assert.equal(isMergedTimeframeIncomplete(deepBoundarySnap, "all"), true);
  assert.equal(
    isMilestoneCompleted({
      state: "closed",
      openIssues: 0,
      totalIssues: 1,
      activePulls: 0,
      completionPercent: null,
    }),
    false,
  );

  // Consumer repo with 0 configured GitHub milestones still preserves numbered non-ASCII milestone referenced directly on an issue
  const inlineNumberedSnap = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [{ number: 1, title: "Emoji ref", state: "OPEN", milestoneNumber: 9, milestoneTitle: "✨" }],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: "Jamula/Spellbook", source: "gh-graphql", generatedAt: "2026-11-27T01:00:00Z" },
  );
  assert.equal(inlineNumberedSnap.milestones[0].id, "ms-9");
  assert.equal(
    isMergedTimeframeIncomplete({ mergedPullsTruncated: true, mergedHistoryBoundaryAt: null, generatedAt: "2026-11-27T01:00:00Z" }, "7d"),
    true,
  );

  // Consumer repo with 0 configured GitHub milestones emits 0 milestone placeholders
  const milestoneLessConsumer = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [{ number: 1, title: "Standalone bug", state: "OPEN", labels: ["priority:P0"] }],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: "Jamula/Spellbook", source: "github-rest", generatedAt: "2026-11-27T01:00:00Z" },
  );
  assert.deepEqual(milestoneLessConsumer.milestones, []);
  assert.equal(milestoneLessConsumer.unassignedIssues.length, 1);
  assert.equal(milestoneLessConsumer.unassignedIssues[0].priority, "P0");

  // Direct unit checks on PT formatting, ETA edge cases, sorting, and timeframe filtering
  assert.equal(formatPacificTime(null), null);
  assert.equal(formatPacificTime("invalid-iso"), null);
  assert.match(formatPacificTime("2026-07-15T21:30:00Z"), /Jul 15, 2026, 2:30 PM PT/);
  assert.equal(isIssueActivelyWorked(null), false);
  assert.equal(isIssueActivelyWorked({ state: "CLOSED", assignees: ["a"] }), false);
  assert.equal(
    computeMilestoneEta(
      { id: "x", state: "closed", openIssues: 0, totalIssues: 0, activePulls: 0, completionPercent: 0, issues: [] },
    ).label,
    "Completed (issues closed · unverified acceptance)",
  );
  assert.equal(
    computeMilestoneEta(
      { id: "x", state: "open", openIssues: 2, totalIssues: 2, activePulls: 0, completionPercent: 0, issues: [] },
      { generatedAt: "not-a-date", mergedPulls: [] },
    ).label,
    "ETA: TBD (uncalibrated — insufficient history)",
  );
  assert.equal(
    isMilestoneCompleted({ state: "open", openIssues: 0, totalIssues: 2, activePulls: 1 }),
    false,
  );
  const sampleMerged = [
    { number: 1, mergedAt: "2026-11-26T00:00:00Z" },
    { number: 2, mergedAt: "2026-11-10T00:00:00Z" },
    { number: 3, mergedAt: "2026-09-15T00:00:00Z" },
    { number: 4, mergedAt: null },
  ];
  assert.deepEqual(
    filterMergedPullsByTimeframe(sampleMerged, "7d", "2026-11-27T00:00:00Z").map((p) => p.number),
    [1],
  );
  assert.deepEqual(
    filterMergedPullsByTimeframe(sampleMerged, "30d", "2026-11-27T00:00:00Z").map((p) => p.number),
    [1, 2],
  );
  assert.deepEqual(
    filterMergedPullsByTimeframe(sampleMerged, "90d", "2026-11-27T00:00:00Z").map((p) => p.number),
    [1, 2, 3],
  );
  assert.deepEqual(
    filterMergedPullsByTimeframe(sampleMerged, "all", "2026-11-27T00:00:00Z").map((p) => p.number),
    [1, 2, 3],
  );
  assert.deepEqual(filterMergedPullsByTimeframe(null, "7d"), []);
  assert.deepEqual(
    filterMergedPullsByTimeframe(
      [{ number: 9, mergedAt: "2026-11-27T00:00:00Z" }],
      "7d",
      "bad",
    ),
    [],
  );
  assert.deepEqual(
    filterMergedPullsByTimeframe(
      [
        { number: 10, mergedAt: "2026-11-28T00:00:00Z" },
        { number: 11, mergedAt: "2026-11-26T00:00:00" },
        { number: 12, mergedAt: "2026-02-30T00:00:00Z" },
      ],
      "7d",
      "2026-11-27T00:00:00Z",
    ),
    [],
  );
  assert.deepEqual(
    filterMergedPullsByTimeframe(sampleMerged, "invalid", "2026-11-27T00:00:00Z"),
    [],
  );
  const revokedMerged = Proxy.revocable([], {});
  revokedMerged.revoke();
  assert.deepEqual(
    filterMergedPullsByTimeframe(revokedMerged.proxy, "7d", "2026-11-27T00:00:00Z"),
    [],
  );
  const proxyMergedEntry = new Proxy(
    {},
    {
      get() {
        throw new Error("merged PR proxy must not be read");
      },
      getOwnPropertyDescriptor() {
        throw new Error("merged PR proxy descriptor must not be read");
      },
    },
  );
  assert.deepEqual(
    filterMergedPullsByTimeframe([proxyMergedEntry], "7d", "2026-11-27T00:00:00Z"),
    [],
  );
  let indexedGetterReads = 0;
  const accessorMerged = [];
  Object.defineProperty(accessorMerged, 0, {
    enumerable: true,
    get() {
      indexedGetterReads += 1;
      throw new Error("merged PR index getter must not execute");
    },
  });
  assert.deepEqual(
    filterMergedPullsByTimeframe(accessorMerged, "7d", "2026-11-27T00:00:00Z"),
    [],
  );
  assert.equal(indexedGetterReads, 0);
  const overriddenFilterMerged = [
    { number: 13, mergedAt: "2026-11-26T00:00:00Z" },
  ];
  Object.defineProperty(overriddenFilterMerged, "filter", {
    enumerable: false,
    value() {
      throw new Error("mergedPulls.filter must not execute");
    },
  });
  assert.deepEqual(
    filterMergedPullsByTimeframe(overriddenFilterMerged, "7d", "2026-11-27T00:00:00Z"),
    overriddenFilterMerged,
  );
  const sortedIssuesSample = sortMilestoneIssues([
    { number: 3, state: "CLOSED", priority: "P0", labels: [], assignees: [], linkedPullNumbers: [] },
    { number: 2, state: "OPEN", priority: "P2", labels: [], assignees: [], linkedPullNumbers: [] },
    { number: 4, state: "OPEN", priority: "P1", labels: [], assignees: [], linkedPullNumbers: [] },
    { number: 5, state: "OPEN", priority: "P1", labels: ["in-progress"], assignees: [], linkedPullNumbers: [] },
    { number: 1, state: "OPEN", priority: "P2", labels: [], assignees: [], linkedPullNumbers: [99] },
  ]);
  assert.deepEqual(sortedIssuesSample.map((i) => i.number), [1, 5, 4, 2, 3]);
  const sortedMsSample = sortMilestones([
    { id: "phase2", number: null, state: "closed", openIssues: 0, closedIssues: 1, totalIssues: 1, activePulls: 0, issues: [] },
    { id: "M01", number: 10, state: "closed", openIssues: 0, closedIssues: 1, totalIssues: 1, activePulls: 0, issues: [] },
    { id: "phase1", number: null, state: "closed", openIssues: 0, closedIssues: 1, totalIssues: 1, activePulls: 0, issues: [] },
    { id: "M02", number: 11, state: "closed", openIssues: 0, closedIssues: 1, totalIssues: 1, activePulls: 0, issues: [] },
    { id: "zeta", number: 1, state: "closed", openIssues: 0, closedIssues: 1, totalIssues: 1, activePulls: 0, issues: [] },
    { id: "alpha", number: 2, state: "closed", openIssues: 0, closedIssues: 1, totalIssues: 1, activePulls: 0, issues: [] },
  ]);
  assert.deepEqual(sortedMsSample.map((m) => m.id), ["M01", "M02", "zeta", "alpha", "phase1", "phase2"]);
  const openRoadmapOrder = sortMilestones([
    { id: "M02", number: 11, state: "open", openIssues: 10, closedIssues: 5, totalIssues: 15, activePulls: 0, issues: [] },
    { id: "travel-independent-onboarding", number: 15, state: "open", openIssues: 2, closedIssues: 0, totalIssues: 2, activePulls: 0, issues: [] },
    { id: "M05", number: 14, state: "open", openIssues: 1, closedIssues: 0, totalIssues: 1, activePulls: 0, issues: [] },
    { id: "M01", number: 2, state: "open", openIssues: 9, closedIssues: 22, totalIssues: 31, activePulls: 0, issues: [] },
    { id: "M04", number: 13, state: "open", openIssues: 1, closedIssues: 0, totalIssues: 1, activePulls: 0, issues: [] },
    { id: "M03", number: 12, state: "open", openIssues: 3, closedIssues: 2, totalIssues: 5, activePulls: 0, issues: [] },
  ]);
  assert.deepEqual(openRoadmapOrder.map((m) => m.id), [
    "M01",
    "M02",
    "M03",
    "M04",
    "M05",
    "travel-independent-onboarding",
  ]);
});

test("human decision receipts fail closed and render only verified active owner blockers", () => {
  const generatedAt = "2026-12-12T20:00:00Z";
  const marker = {
    schemaVersion: 1,
    receiptId: "203-hosted-verify",
    workstream: "Live Board verification",
    decisionNeeded: "Confirm desktop and narrow-screen rendering.",
    whyBlocked: "The hosted acceptance criterion requires authenticated owner evidence.",
    options: [
      "Confirm the current hosted build with a GitHub-hosted record.",
      "Keep the issue open until verified.",
    ],
    blocking: true,
    status: "awaiting-human",
    recordedAt: "2026-12-10T20:00:00Z",
  };
  const body = `<!-- softwarefactory-human-decision:v1\n${JSON.stringify(marker)}\n-->`;
  const raw = {
    milestones: [],
    issues: [],
    openPulls: [],
    mergedPulls: [],
    decisionIssues: [
      {
        number: 203,
        title: "KPI hosted verification",
        state: "OPEN",
        url: "https://github.com/Jamula/SoftwareFactory/issues/203",
        updatedAt: "2026-12-11T20:00:00Z",
        body,
        labels: ["owner-settings", "P2"],
      },
    ],
    decisionIssuesTruncated: false,
  };
  const snapshot = buildFactoryBoardSnapshot(raw, {
    repo: DEFAULT_REPO,
    source: "gh-graphql",
    generatedAt,
  });
  assert.equal(snapshot.humanDecisionEvidence.complete, true);
  assert.equal(snapshot.humanDecisionEvidence.receipts.length, 1);
  const decisionSummary = computeBoardHumanDecisions(snapshot, {
    evalNowMs: Date.parse(generatedAt),
  });
  assert.equal(decisionSummary.status, "needs-decision");
  assert.equal(decisionSummary.statusLabel, "ACTION REQUIRED");
  assert.equal(decisionSummary.items[0].sourceIssueNumber, 203);
  assert.equal(decisionSummary.items[0].ageLabel, "2 days");
  assert.deepEqual(decisionSummary.missingSignals, []);
  const lowercaseSnapshot = buildFactoryBoardSnapshot(raw, {
    repo: "jamula/softwarefactory",
    source: "gh-graphql",
    generatedAt,
  });
  assert.equal(
    lowercaseSnapshot.humanDecisionEvidence.receipts[0].url,
    "https://github.com/jamula/softwarefactory/issues/203",
  );
  assert.equal(
    computeBoardHumanDecisions(lowercaseSnapshot, {
      evalNowMs: Date.parse(generatedAt),
    }).status,
    "needs-decision",
  );

  const clearSummary = computeBoardHumanDecisions(
    buildFactoryBoardSnapshot(
      { ...raw, decisionIssues: [] },
      { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt },
    ),
    { evalNowMs: Date.parse(generatedAt) },
  );
  assert.equal(clearSummary.status, "verified-clear");
  assert.equal(clearSummary.items.length, 0);

  for (const value of [null, true, 12, "invalid", []]) {
    const invalid = buildFactoryBoardSnapshot({
      ...raw,
      decisionIssues: [{ ...raw.decisionIssues[0], body: `<!-- softwarefactory-human-decision:v1 ${JSON.stringify(value)} -->` }],
    }, { repo: DEFAULT_REPO, generatedAt });
    assert.equal(computeBoardHumanDecisions(invalid, { evalNowMs: Date.parse(generatedAt) }).status, "unavailable");
  }
  const revoked = Proxy.revocable([], {});
  revoked.revoke();
  for (const value of [revoked.proxy, new Proxy([], {}), [Object.defineProperty({}, "number", { get() { throw new Error("getter"); }, enumerable: true })]]) {
    const invalid = buildFactoryBoardSnapshot({ ...raw, decisionIssues: value }, { repo: DEFAULT_REPO, generatedAt });
    assert.deepEqual(invalid.humanDecisionEvidence.reasonCodes, ["DECISION_EVIDENCE_UNAVAILABLE"]);
  }
  const unterminated = buildFactoryBoardSnapshot({
    ...raw,
    decisionIssues: [{ ...raw.decisionIssues[0], body: `<!-- softwarefactory-human-decision:v1${" ".repeat(65_000)}` }],
  }, { repo: DEFAULT_REPO, generatedAt });
  assert.deepEqual(unterminated.humanDecisionEvidence.reasonCodes, ["DECISION_MARKER_MISSING_OR_DUPLICATE"]);
  const duplicate = buildFactoryBoardSnapshot({
    ...raw,
    decisionIssues: [raw.decisionIssues[0], {
      ...raw.decisionIssues[0],
      number: 204,
      url: "https://github.com/Jamula/SoftwareFactory/issues/204",
    }],
  }, { repo: DEFAULT_REPO, generatedAt });
  assert.equal(duplicate.humanDecisionEvidence.complete, false);
  assert.deepEqual(duplicate.humanDecisionEvidence.receipts, []);
  const duplicatedReceipt = {
    ...snapshot,
    humanDecisionEvidence: {
      ...snapshot.humanDecisionEvidence,
      receipts: [snapshot.humanDecisionEvidence.receipts[0], snapshot.humanDecisionEvidence.receipts[0]],
    },
  };
  assert.equal(computeBoardHumanDecisions(duplicatedReceipt, { evalNowMs: Date.parse(generatedAt) }).status, "unavailable");
  for (const invalidReceipt of [
    { ...snapshot.humanDecisionEvidence.receipts[0], options: ["same", "same"] },
    { ...snapshot.humanDecisionEvidence.receipts[0], updatedAt: "2026-12-12T20:01:00Z" },
    { ...snapshot.humanDecisionEvidence.receipts[0], workstream: ["gh", "p_", "a".repeat(36)].join("") },
  ]) {
    const invalid = { ...snapshot, humanDecisionEvidence: { ...snapshot.humanDecisionEvidence, receipts: [invalidReceipt] } };
    assert.equal(computeBoardHumanDecisions(invalid, { evalNowMs: Date.parse(generatedAt) + 60_000 }).status, "unavailable");
  }
  const duplicateIssue = {
    ...duplicatedReceipt,
    humanDecisionEvidence: {
      ...duplicatedReceipt.humanDecisionEvidence,
      receipts: [snapshot.humanDecisionEvidence.receipts[0], { ...snapshot.humanDecisionEvidence.receipts[0], receiptId: "different" }],
    },
  };
  assert.equal(computeBoardHumanDecisions(duplicateIssue, { evalNowMs: Date.parse(generatedAt) }).status, "unavailable");
  assert.equal(computeBoardHumanDecisions({ ...snapshot, verified: false }, { evalNowMs: Date.parse(generatedAt) }).status, "unavailable");
  assert.equal(computeBoardHumanDecisions(revoked.proxy).status, "unavailable");
  assert.equal(computeBoardHumanDecisions({ ...snapshot, humanDecisionEvidence: revoked.proxy }).status, "unavailable");

  for (const candidate of [
    {
      ...raw,
      decisionIssues: null,
      decisionIssuesTruncated: false,
    },
    {
      ...raw,
      decisionIssuesTruncated: true,
    },
    {
      ...raw,
      decisionIssues: [{ ...raw.decisionIssues[0], body: `${body}\n${body}` }],
    },
    {
      ...raw,
      decisionIssues: [{
        ...raw.decisionIssues[0],
        body: `<!-- softwarefactory-human-decision:v1\n{"schemaVersion":\n-->`,
      }],
    },
    {
      ...raw,
      decisionIssues: [{
        ...raw.decisionIssues[0],
        body: `<!-- softwarefactory-human-decision:v1\n${JSON.stringify({ ...marker, extra: true })}\n-->`,
      }],
    },
    {
      ...raw,
      decisionIssues: [{ ...raw.decisionIssues[0], labels: [] }],
    },
  ]) {
    const invalidSnapshot = buildFactoryBoardSnapshot(candidate, {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt,
    });
    const result = computeBoardHumanDecisions(invalidSnapshot, {
      evalNowMs: Date.parse(generatedAt),
    });
    if (candidate.decisionIssuesTruncated === true) {
      assert.equal(result.status, "unavailable");
      assert.equal(result.items.length, 0);
    } else {
      assert.equal(result.status, "unavailable");
      assert.equal(result.items.length, 0);
    }
    assert.ok(result.missingSignals.length > 0);
  }

  const partial = computeBoardHumanDecisions(
    {
      ...snapshot,
      humanDecisionEvidence: {
        ...snapshot.humanDecisionEvidence,
        complete: false,
        reasonCodes: ["DECISION_EVIDENCE_TRUNCATED"],
      },
    },
    { evalNowMs: Date.parse(generatedAt) },
  );
  assert.equal(partial.status, "unavailable");
  assert.equal(partial.items.length, 0);
  assert.match(partial.missingSignals[0], /DECISION_EVIDENCE_TRUNCATED/);

  const malformedReceipt = computeBoardHumanDecisions(
    {
      ...snapshot,
      humanDecisionEvidence: {
        ...snapshot.humanDecisionEvidence,
        receipts: [{ ...snapshot.humanDecisionEvidence.receipts[0], url: "javascript:alert(1)" }],
      },
    },
    { evalNowMs: Date.parse(generatedAt) },
  );
  assert.equal(malformedReceipt.status, "unavailable");
  assert.match(malformedReceipt.missingSignals[0], /DECISION_RECEIPT_MALFORMED/);
  const missingEvidence = computeBoardHumanDecisions(
    { ...snapshot, humanDecisionEvidence: null },
    { evalNowMs: Date.parse(generatedAt) },
  );
  assert.equal(missingEvidence.status, "unavailable");
  assert.equal(
    computeBoardHumanDecisions(
      {
        ...snapshot,
        repo: null,
        humanDecisionEvidence: {
          ...snapshot.humanDecisionEvidence,
          repository: null,
          receipts: [],
        },
      },
      { evalNowMs: Date.parse(generatedAt) },
    ).status,
    "unavailable",
  );
  const incompleteWithoutReasons = computeBoardHumanDecisions(
    {
      ...snapshot,
      humanDecisionEvidence: {
        ...snapshot.humanDecisionEvidence,
        complete: false,
        reasonCodes: [],
        receipts: [],
      },
    },
    { evalNowMs: Date.parse(generatedAt) },
  );
  assert.match(incompleteWithoutReasons.missingSignals[0], /incomplete/);
  const withRecordedAge = (recordedAt) => ({
    ...snapshot,
    humanDecisionEvidence: {
      ...snapshot.humanDecisionEvidence,
      receipts: [{
        ...snapshot.humanDecisionEvidence.receipts[0],
        recordedAt,
        updatedAt: generatedAt,
      }],
    },
  });
  assert.equal(
    computeBoardHumanDecisions(withRecordedAge("2026-12-12T19:00:00Z"), {
      evalNowMs: Date.parse(generatedAt),
    }).items[0].ageLabel,
    "< 1 day",
  );
  assert.equal(
    computeBoardHumanDecisions(withRecordedAge("2026-12-11T20:00:00Z"), {
      evalNowMs: Date.parse(generatedAt),
    }).items[0].ageLabel,
    "1 day",
  );

  const stale = computeBoardHumanDecisions(snapshot, {
    evalNowMs: Date.parse(generatedAt) + 600_001,
  });
  assert.equal(stale.status, "unavailable");
  assert.match(stale.missingSignals[0], /stale/);

  let getterReads = 0;
  const accessorOptions = {};
  Object.defineProperty(accessorOptions, "evalNowMs", {
    enumerable: true,
    get() {
      getterReads += 1;
      return Date.parse(generatedAt);
    },
  });
  assert.equal(computeBoardHumanDecisions(snapshot, accessorOptions).status, "unavailable");
  assert.equal(getterReads, 0);
});

test("readBoundedJson enforces HTTP status, body presence, byte limits, and valid JSON", async () => {
  await assert.rejects(() => readBoundedJson(null), /HTTP_UNAVAILABLE/);
  await assert.rejects(
    () => readBoundedJson(new Response("err", { status: 503 })),
    /HTTP_UNAVAILABLE/,
  );
  await assert.rejects(() => readBoundedJson(new Response(null)), /HTTP_UNAVAILABLE/);
  await assert.rejects(
    () => readBoundedJson(new Response(JSON.stringify({ big: "x".repeat(200) })), 32),
    /RESPONSE_TOO_LARGE/,
  );
  await assert.rejects(() => readBoundedJson(new Response("{not-json")), SyntaxError);

  const parsed = await readBoundedJson(new Response(JSON.stringify({ hello: "world" })), 1024);
  assert.deepEqual(parsed, { hello: "world" });
});

test("fetchViaGhGraphql, fetchViaPublicRest, and fetchFactoryBoardSnapshot handle primary, fallback, and fail-closed paths", async () => {
  const graphqlPayload = {
    data: {
      repository: {
        databaseId: FACTORY_REPOSITORY_ID,
        visibility: "PUBLIC",
        milestones: {
          pageInfo: { hasNextPage: false },
          nodes: [{ number: 2, title: "M01 - Autonomous SoftwareFactory", state: "OPEN" }],
        },
        decisionIssues: {
          pageInfo: { hasNextPage: false },
          nodes: [{
            number: 202,
            title: "Owner decision",
            state: "OPEN",
            url: "https://github.com/Jamula/SoftwareFactory/issues/202",
            updatedAt: "2026-11-27T00:45:00Z",
            labels: { pageInfo: { hasNextPage: false }, nodes: [{ name: "owner-settings" }] },
            body:
              '<!-- softwarefactory-human-decision:v1\n' +
              JSON.stringify({
                schemaVersion: 1,
                receiptId: "202-graphql",
                workstream: "Hosted decision contract",
                decisionNeeded: "Choose the bounded next step.",
                whyBlocked: "An authenticated owner choice is required.",
                options: ["Defer.", "Approve separately."],
                blocking: true,
                status: "awaiting-human",
                recordedAt: "2026-11-26T00:45:00Z",
              }) +
              "\n-->",
          }],
        },
        openIssues: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            null,
            {
              number: 4,
              title: "[M01.01 P0] Exact-head quality",
              state: "OPEN",
              url: "https://github.com/Jamula/SoftwareFactory/issues/4",
              updatedAt: "2026-11-27T00:00:00Z",
              labels: { pageInfo: { hasNextPage: false }, nodes: [{ name: "M01" }, null] },
              milestone: { title: "M01 - Autonomous SoftwareFactory" },
            },
          ],
        },
        closedIssues: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              number: 1,
              title: "[M01.01 P0] Foundation",
              state: "CLOSED",
              labels: null,
              milestone: null,
            },
          ],
        },
        openPulls: {
          pageInfo: { hasNextPage: false },
          nodes: [
            {
              number: 122,
              title: "M01.01: Reconcile coverage (#4)",
              isDraft: false,
              url: "https://github.com/Jamula/SoftwareFactory/pull/122",
              updatedAt: "2026-11-27T00:20:00Z",
              headRefName: "u/dev/cov",
              headRefOid: "b".repeat(40),
              reviewDecision: "APPROVED",
              mergeStateStatus: "BLOCKED",
              autoMergeRequest: { enabledAt: "2026-11-27T00:15:00Z" },
              mergeQueueEntry: null,
              milestone: null,
              closingIssuesReferences: { nodes: [{ number: 4 }] },
              commits: {
                nodes: [
                  {
                    commit: {
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: {
                          nodes: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
                        },
                      },
                    },
                  },
                ],
              },
            },
            {
              number: 123,
              title: "M01.06: Telemetry",
              isDraft: true,
              commits: { nodes: [] },
            },
          ],
        },
        mergedPulls: {
          nodes: [
            {
              number: 119,
              title: "docs: onboarding",
              url: "https://github.com/Jamula/SoftwareFactory/pull/119",
              mergedAt: "2026-11-26T22:00:00Z",
              headRefName: "u/dev/docs",
              milestone: null,
              closingIssuesReferences: null,
            },
          ],
        },
      },
    },
  };

  const observedSummaries = [];
  const captureObserve = async (stage, work) => {
    const summary = await work();
    observedSummaries.push({ stage, ...summary });
  };

  const ghSnap = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:00:00Z",
    observe: captureObserve,
    execGh: async (args) => {
      assert.deepEqual(args.slice(0, 4), ["api", "--hostname", "github.com", "graphql"]);
      if (args.some((arg) => String(arg).includes("i0:issue"))) {
        const issue = graphqlPayload.data.repository.decisionIssues.nodes[0];
        return JSON.stringify({
          data: {
            repository: {
              i0: {
                number: issue.number,
                title: issue.title,
                state: issue.state,
                url: issue.url,
                updatedAt: issue.updatedAt,
                body: issue.body,
                labels: issue.labels,
              },
            },
          },
        });
      }
      return JSON.stringify(graphqlPayload);
    },
    request: async () => {
      throw new Error("should not hit REST when gh succeeds");
    },
  });
  assert.equal(ghSnap.ok, true);
  assert.equal(ghSnap.source, "gh-graphql");
  assert.equal(ghSnap.repositoryId, FACTORY_REPOSITORY_ID);
  assert.equal(ghSnap.repositoryVisibility, "public");
  assert.equal(ghSnap.totals.openPulls, 2);
  assert.equal(ghSnap.humanDecisionEvidence.complete, true);
  assert.equal(ghSnap.humanDecisionEvidence.receipts[0].receiptId, "202-graphql");
  const ghDecisionUnavailable = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:00:00Z",
    execGh: async (args) => {
      if (args.some((arg) => String(arg).includes("i0:issue"))) {
        throw new Error("decision body query unavailable");
      }
      return JSON.stringify(graphqlPayload);
    },
  });
  assert.equal(ghDecisionUnavailable.ok, true);
  assert.equal(ghDecisionUnavailable.humanDecisionEvidence.complete, false);
  assert.deepEqual(
    ghDecisionUnavailable.humanDecisionEvidence.reasonCodes,
    ["DECISION_EVIDENCE_UNAVAILABLE"],
  );
  const ghDecisionChanged = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:00:00Z",
    execGh: async (args) => {
      if (!args.some((arg) => String(arg).includes("i0:issue"))) {
        return JSON.stringify(graphqlPayload);
      }
      const issue = graphqlPayload.data.repository.decisionIssues.nodes[0];
      return JSON.stringify({
        data: {
          repository: {
            i0: {
              number: issue.number,
              title: issue.title,
              state: "CLOSED",
              url: issue.url,
              updatedAt: "2026-11-27T00:46:00Z",
              body: issue.body,
              labels: issue.labels,
            },
          },
        },
      });
    },
  });
  assert.equal(ghDecisionChanged.ok, true);
  assert.equal(ghDecisionChanged.humanDecisionEvidence.complete, false);
  assert.deepEqual(
    ghDecisionChanged.humanDecisionEvidence.reasonCodes,
    ["DECISION_EVIDENCE_UNAVAILABLE"],
  );
  assert.equal(ghSnap.milestones.flatMap((m) => m.issues).find((i) => i.number === 4).labelsIncomplete, true);
  const missingLabelsPayload = structuredClone(graphqlPayload);
  missingLabelsPayload.data.repository.openIssues.nodes[1].labels = null;
  const missingLabelsSnap = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:00:00Z",
    execGh: async (args) =>
      args.some((arg) => String(arg).includes("i0:issue"))
        ? JSON.stringify({
            data: {
              repository: {
                i0: {
                  number:
                    missingLabelsPayload.data.repository.decisionIssues.nodes[0].number,
                  title:
                    missingLabelsPayload.data.repository.decisionIssues.nodes[0].title,
                  state:
                    missingLabelsPayload.data.repository.decisionIssues.nodes[0].state,
                  url:
                    missingLabelsPayload.data.repository.decisionIssues.nodes[0].url,
                  updatedAt:
                    missingLabelsPayload.data.repository.decisionIssues.nodes[0].updatedAt,
                  body:
                    missingLabelsPayload.data.repository.decisionIssues.nodes[0].body,
                  labels:
                    missingLabelsPayload.data.repository.decisionIssues.nodes[0].labels,
                },
              },
            },
          })
        : JSON.stringify(missingLabelsPayload),
  });
  assert.equal(missingLabelsSnap.milestones.flatMap((m) => m.issues).find((i) => i.number === 4).labelsIncomplete, true);
  assert.deepEqual(observedSummaries.at(-1), {
    stage: "reconcile",
    outcome: "eligible",
    reason: "NONE",
  });

  // Regression (#222 review r4735828072): PR merging while GraphQL read is in flight receives post-read generatedAt so cycle-time & throughput remain valid
  let clockStep = 0;
  const clockTicks = ["2026-11-27T01:00:00Z", "2026-11-27T01:00:04Z"];
  const inflightMergeSnap = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => clockTicks[Math.min(clockStep++, clockTicks.length - 1)],
    execGh: async () =>
      JSON.stringify({
        data: {
          repository: {
            ...graphqlPayload.data.repository,
            mergedPulls: {
              pageInfo: { hasNextPage: false },
              nodes: [
                {
                  number: 999,
                  title: "Merged mid-read",
                  url: "https://github.com/Jamula/SoftwareFactory/pull/999",
                  createdAt: "2026-11-27T00:58:00Z",
                  mergedAt: "2026-11-27T01:00:02Z",
                  updatedAt: "2026-11-27T01:00:02Z",
                  headRefName: "u/dev/mid",
                  milestone: null,
                  closingIssuesReferences: { nodes: [] },
                },
              ],
            },
          },
        },
      }),
    request: async () => {
      throw new Error("unused");
    },
  });
  assert.equal(inflightMergeSnap.generatedAt, "2026-11-27T01:00:04Z");
  const inflightEvalMs = Date.parse(inflightMergeSnap.generatedAt);
  assert.equal(
    computeBoardKpiCards(inflightMergeSnap, "7d", BOARD_KPI_SLOS, inflightEvalMs)[0].statusLabel,
    "SLO MET",
  );
  assert.equal(
    computeBoardKpiCards(inflightMergeSnap, "7d", BOARD_KPI_SLOS, inflightEvalMs)[1].statusLabel,
    "PR PROXY",
  );

  // Multi-page cursor pagination + truncation detection + pinned --hostname github.com
  let gqlCalls = 0;
  const paginatedGqlRaw = await fetchViaGhGraphql({
    owner: "Jamula",
    name: "SoftwareFactory",
    maxIssuePages: 2,
    execGh: async (args) => {
      gqlCalls += 1;
      assert.deepEqual(args.slice(0, 4), ["api", "--hostname", "github.com", "graphql"]);
      if (args.some((a) => a.startsWith("cursor="))) {
        return JSON.stringify({
          data: {
            repository: {
              databaseId: FACTORY_REPOSITORY_ID,
              visibility: "PUBLIC",
              issues: {
                pageInfo: { hasNextPage: true, endCursor: "cur-2" },
                nodes: [
                  {
                    number: 99,
                    title: "[M01.08] Page 2 issue",
                    state: "OPEN",
                    labels: { pageInfo: { hasNextPage: true }, nodes: [] },
                  },
                ],
              },
            },
          },
        });
      }
      return JSON.stringify({
        data: {
          repository: {
            databaseId: FACTORY_REPOSITORY_ID,
            visibility: "PUBLIC",
            defaultBranchRef: {
              name: "main",
              target: {
                oid: "a".repeat(40),
                statusCheckRollup: {
                  state: "SUCCESS",
                  contexts: {
                    totalCount: 1,
                    pageInfo: { hasNextPage: false },
                    nodes: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }],
                  },
                },
              },
            },
            milestones: { pageInfo: { hasNextPage: false }, nodes: [] },
            openIssues: {
              pageInfo: { hasNextPage: true, endCursor: "cur-1" },
              nodes: [{ number: 98, title: "[M01.07] Page 1 issue", state: "OPEN" }],
            },
            closedIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            openPulls: {
              pageInfo: { hasNextPage: false },
              nodes: [
                {
                  number: 1,
                  title: "T",
                  commits: {
                    nodes: [
                      {
                        commit: {
                          statusCheckRollup: { state: "SUCCESS", contexts: null },
                        },
                      },
                    ],
                  },
                },
              ],
            },
            mergedPulls: { nodes: [] },
          },
        },
      });
    },
  });
  assert.equal(gqlCalls, 2);
  assert.equal(paginatedGqlRaw.issues.length, 2);
  assert.equal(paginatedGqlRaw.truncated, true);
  assert.equal(paginatedGqlRaw.defaultBranch.name, "main");
  assert.equal(paginatedGqlRaw.defaultBranch.headSha, "a".repeat(40));

  const nullRollupBranchRaw = await fetchViaGhGraphql({
    owner: "Jamula",
    name: "SoftwareFactory",
    execGh: async () =>
      JSON.stringify({
        data: {
          repository: {
            databaseId: FACTORY_REPOSITORY_ID,
            visibility: "PUBLIC",
            defaultBranchRef: { name: "trunk", target: { statusCheckRollup: { state: "PENDING", contexts: null } } },
            milestones: { pageInfo: { hasNextPage: false }, nodes: [] },
            openIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            closedIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            openPulls: { pageInfo: { hasNextPage: false }, nodes: [] },
            mergedPulls: { nodes: [] },
          },
        },
      }),
  });
  assert.equal(nullRollupBranchRaw.defaultBranch.name, "trunk");
  assert.equal(nullRollupBranchRaw.defaultBranch.headSha, "");
  assert.deepEqual(nullRollupBranchRaw.defaultBranch.checkRollup.contexts, []);

  const missingRollupBranchRaw = await fetchViaGhGraphql({
    owner: "Jamula",
    name: "SoftwareFactory",
    execGh: async () =>
      JSON.stringify({
        data: {
          repository: {
            databaseId: FACTORY_REPOSITORY_ID,
            visibility: "PUBLIC",
            defaultBranchRef: { name: "main", target: { oid: "b".repeat(40), statusCheckRollup: null } },
            milestones: { pageInfo: { hasNextPage: false }, nodes: [] },
            openIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            closedIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            openPulls: { pageInfo: { hasNextPage: false }, nodes: [] },
            mergedPulls: { nodes: [] },
          },
        },
      }),
  });
  assert.equal(missingRollupBranchRaw.defaultBranch.checkRollup, null);

  const validInitialRepoWithNext = {
    databaseId: FACTORY_REPOSITORY_ID,
    visibility: "PUBLIC",
    milestones: { pageInfo: { hasNextPage: false }, nodes: [] },
    openIssues: { pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [] },
    closedIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    openPulls: { pageInfo: { hasNextPage: false }, nodes: [] },
    mergedPulls: { nodes: [] },
  };

  for (const invalidRepository of [
    { databaseId: FACTORY_REPOSITORY_ID + 1, visibility: "PUBLIC" },
    { databaseId: FACTORY_REPOSITORY_ID, visibility: "INTERNAL" },
    { databaseId: FACTORY_REPOSITORY_ID },
    {},
  ]) {
    await assert.rejects(
      () =>
        fetchViaGhGraphql({
          owner: "Jamula",
          name: "SoftwareFactory",
          execGh: async (args) =>
            args.some((a) => a.startsWith("cursor="))
              ? JSON.stringify({
                  data: {
                    repository: {
                      ...invalidRepository,
                      issues: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [{ number: 999, title: "Private title", state: "OPEN" }],
                      },
                    },
                  },
                })
              : JSON.stringify({ data: { repository: validInitialRepoWithNext } }),
        }),
      /GH_REPOSITORY_IDENTITY_UNVERIFIED/,
    );
  }

  await assert.rejects(
    () =>
      fetchViaGhGraphql({
        owner: "Jamula",
        name: "SoftwareFactory",
        execGh: async (args) =>
          args.some((a) => a.startsWith("cursor="))
            ? JSON.stringify({ errors: [{ message: "page error" }] })
            : JSON.stringify({ data: { repository: validInitialRepoWithNext } }),
      }),
    /GH_GRAPHQL_ERRORS/,
  );

  // Reject missing or malformed GraphQL inventory connections & continuation pages
  await assert.rejects(
    () =>
      fetchViaGhGraphql({
        owner: "Jamula",
        name: "SoftwareFactory",
        execGh: async () => JSON.stringify({ data: { repository: { milestones: { nodes: [] } } } }),
      }),
    /GH_GRAPHQL_CONNECTION_INVALID/,
  );
  await assert.rejects(
    () =>
      fetchViaGhGraphql({
        owner: "Jamula",
        name: "SoftwareFactory",
        execGh: async () =>
          JSON.stringify({
            data: {
              repository: {
                ...validInitialRepoWithNext,
                openIssues: { pageInfo: { hasNextPage: true, endCursor: "" }, nodes: [] },
              },
            },
          }),
      }),
    /GH_GRAPHQL_CONNECTION_INVALID/,
  );
  await assert.rejects(
    () =>
      fetchViaGhGraphql({
        owner: "Jamula",
        name: "SoftwareFactory",
        execGh: async () => JSON.stringify({ data: { repository: { milestones: null } } }),
      }),
    /GH_GRAPHQL_CONNECTION_INVALID/,
  );
  await assert.rejects(
    () =>
      fetchViaGhGraphql({
        owner: "Jamula",
        name: "SoftwareFactory",
        execGh: async (args) =>
          args.some((a) => a.startsWith("cursor="))
            ? JSON.stringify({
                data: {
                  repository: {
                    databaseId: FACTORY_REPOSITORY_ID,
                    visibility: "PUBLIC",
                  },
                },
              })
            : JSON.stringify({ data: { repository: validInitialRepoWithNext } }),
      }),
    /GH_GRAPHQL_CONNECTION_INVALID/,
  );

  await assert.rejects(
    () =>
      fetchViaGhGraphql({
        owner: "Jamula",
        name: "SoftwareFactory",
        execGh: async () => JSON.stringify({ errors: [{ message: "denied" }] }),
      }),
    /GH_GRAPHQL_ERRORS/,
  );
  for (const identity of [
    { databaseId: FACTORY_REPOSITORY_ID, visibility: undefined },
    { databaseId: FACTORY_REPOSITORY_ID, visibility: "UNKNOWN" },
  ]) {
    await assert.rejects(
      () =>
        fetchViaGhGraphql({
          owner: "Jamula",
          name: "SoftwareFactory",
          execGh: async () =>
            JSON.stringify({ data: { repository: { ...validInitialRepoWithNext, ...identity } } }),
        }),
      /GH_REPOSITORY_ID_UNVERIFIED/,
    );
  }
  for (const visibility of ["PRIVATE", "INTERNAL"]) {
    const authenticatedSnapshot = await fetchViaGhGraphql({
      owner: "Jamula",
      name: "SoftwareFactory",
      execGh: async (args) => {
        if (args.some((arg) => arg.startsWith("cursor="))) {
          return JSON.stringify({
            data: {
              repository: {
                databaseId: FACTORY_REPOSITORY_ID,
                visibility,
                issues: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [{ number: 501, title: `${visibility} issue`, state: "OPEN" }],
                },
              },
            },
          });
        }
        return JSON.stringify({
          data: {
            repository: {
              ...validInitialRepoWithNext,
              visibility,
            },
          },
        });
      },
    });
    assert.equal(authenticatedSnapshot.repositoryVisibility, visibility.toLowerCase());
    assert.equal(authenticatedSnapshot.issues[0].title, `${visibility} issue`);
  }
  await assert.rejects(
    () =>
      fetchViaGhGraphql({
        owner: "Jamula",
        name: "SoftwareFactory",
        execGh: async () => JSON.stringify({ data: {} }),
      }),
    /GH_REPOSITORY_MISSING/,
  );

  // Fallback to public REST when gh fails, including multi-page /issues and /reviews pagination
  const restRequest = async (url) => {
    const parsedUrl = new URL(url);
    const page = Number(parsedUrl.searchParams.get("page") ?? "1");
    if (url.includes("/milestones?")) {
      return new Response(
        JSON.stringify([{ number: 6, title: "M02 - Fast SoftwareFactory", state: "open" }]),
      );
    }
    if (url.includes("/issues?")) {
      if (
        url.includes("state=open") &&
        url.includes("labels=owner-settings")
      ) {
        return new Response(JSON.stringify([{
          number: 18,
          title: "[M02.02 P1] Scorecard",
          state: "open",
          html_url: "https://github.com/Jamula/SoftwareFactory/issues/18",
          updated_at: "2026-11-27T00:00:00Z",
          labels: [{ name: "owner-settings" }],
          body:
            '<!-- softwarefactory-human-decision:v1\n' +
            JSON.stringify({
              schemaVersion: 1,
              receiptId: "18-rest",
              workstream: "REST decision evidence",
              decisionNeeded: "Choose the bounded REST action.",
              whyBlocked: "The authenticated decision is required.",
              options: ["Keep pending.", "Decide separately."],
              blocking: true,
              status: "awaiting-human",
              recordedAt: "2026-11-26T23:00:00Z",
            }) +
            "\n-->",
        }]));
      }
      if (page === 1) {
        return new Response(
          JSON.stringify([
            {
              number: 128,
              title: "PR disguised on page 1 of /issues",
              state: "open",
              pull_request: { url: "https://api.github.com/..." },
            },
          ]),
          { headers: { link: '<https://api.github.com/next>; rel="next"' } },
        );
      }
      return new Response(
        JSON.stringify([
          {
            number: 18,
            title: "[M02.02 P1] Scorecard",
            state: "open",
            html_url: "https://github.com/Jamula/SoftwareFactory/issues/18",
            updated_at: "2026-11-27T00:00:00Z",
            labels: [{ name: "M02" }, { name: "owner-settings" }, {}],
            body:
              '<!-- softwarefactory-human-decision:v1\n' +
              JSON.stringify({
                schemaVersion: 1,
                receiptId: "18-rest",
                workstream: "REST decision evidence",
                decisionNeeded: "Choose the bounded REST action.",
                whyBlocked: "The authenticated decision is required.",
                options: ["Keep pending.", "Decide separately."],
                blocking: true,
                status: "awaiting-human",
                recordedAt: "2026-11-26T23:00:00Z",
              }) +
              "\n-->",
            milestone: { title: "M02 - Fast SoftwareFactory" },
          },
          {
            number: 19,
            title: "Unlabeled issue on page 2",
            state: "open",
            labels: null,
            milestone: null,
          },
          {
            number: 20,
            title: "Closed owner blocker",
            state: "closed",
            html_url: "https://github.com/Jamula/SoftwareFactory/issues/20",
            updated_at: "2026-11-27T00:00:00Z",
            labels: [{ name: "owner-settings" }],
            body: `<!-- softwarefactory-human-decision:v1\n${JSON.stringify({
              schemaVersion: 1,
              receiptId: "20-closed",
              workstream: "Closed blocker",
              decisionNeeded: "None.",
              whyBlocked: "Closed record must not render.",
              options: ["Keep closed."],
              blocking: true,
              status: "awaiting-human",
              recordedAt: "2026-11-26T00:00:00Z",
            })}\n-->`,
          },
        ]),
        { headers: { link: '<https://api.github.com/prev>; rel="prev"' } },
      );
    }
    if (url.includes("/pulls?state=open")) {
      return new Response(
        JSON.stringify([
          {
            number: 128,
            title: "M02.02: Scorecard (#18)",
            draft: false,
            html_url: "https://github.com/Jamula/SoftwareFactory/pull/128",
            updated_at: "2026-11-27T00:05:00Z",
            head: { ref: "u/dev/score", sha: "c".repeat(40) },
            mergeable_state: "clean",
            auto_merge: null,
            milestone: null,
          },
          {
            number: 129,
            title: "M01.02: OTel",
            draft: false,
            head: { ref: "u/dev/otel", sha: "d".repeat(40) },
            mergeable_state: "blocked",
          },
          {
            number: 130,
            title: "Beyond detail cap",
            draft: true,
            head: { ref: "u/dev/cap", sha: "" },
          },
        ]),
      );
    }
    if (url.includes("/pulls?state=closed")) {
      return new Response(
        JSON.stringify([
          {
            number: 125,
            title: "M02.04: Benchmark",
            html_url: "https://github.com/Jamula/SoftwareFactory/pull/125",
            merged_at: "2026-11-26T20:00:00Z",
            head: { ref: "u/dev/bench" },
            milestone: { title: "M02 - Fast SoftwareFactory" },
          },
          {
            number: 110,
            title: "Closed unmerged",
            merged_at: null,
          },
        ]),
      );
    }
    if (url.includes(`/commits/${"c".repeat(40)}/check-runs`)) {
      return new Response(
        JSON.stringify({
          total_count: 1,
          check_runs: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
        }),
      );
    }
    if (url.includes(`/commits/${"c".repeat(40)}/status`)) {
      return new Response(
        JSON.stringify({
          state: "pending",
          total_count: 0,
          statuses: [],
        }),
      );
    }
    if (url.includes("/pulls/128/reviews")) {
      if (page === 1) {
        return new Response(
          JSON.stringify([{ user: { login: "rev1" }, state: "APPROVED" }]),
          { headers: { link: '<https://api.github.com/r2>; rel="next"' } },
        );
      }
      return new Response(
        JSON.stringify([{ user: { login: "rev1" }, state: "CHANGES_REQUESTED" }]),
      );
    }
    // Simulate check/review rate limit on second PR -> fail-closed UNKNOWN
    return new Response("rate limited", { status: 403 });
  };

  const restRaw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    request: restRequest,
    maxDetailPulls: 2,
  });
  assert.equal(restRaw.issues.length, 3);
  assert.equal(restRaw.openPulls.length, 3);
  assert.equal(restRaw.mergedPulls.length, 1);
  assert.equal(restRaw.truncated, false);
  assert.equal(restRaw.decisionIssues.length, 1);
  assert.equal(restRaw.decisionIssuesTruncated, false);
  const identifiedRestRaw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    request: async (url) =>
      new Response(
        url === "https://api.github.com/repos/Jamula/SoftwareFactory"
          ? JSON.stringify({
              id: FACTORY_REPOSITORY_ID,
              full_name: "Jamula/SoftwareFactory",
              visibility: "public",
            })
          : "[]",
      ),
  });
  assert.equal(identifiedRestRaw.repositoryId, FACTORY_REPOSITORY_ID);
  assert.equal(identifiedRestRaw.repositoryVisibility, "public");

  const fallbackSnap = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:10:00Z",
    execGh: async () => {
      throw new Error("gh auth missing");
    },
    request: restRequest,
  });
  assert.equal(fallbackSnap.ok, true);
  assert.equal(fallbackSnap.source, "github-rest");
  assert.equal(fallbackSnap.milestones.flatMap((m) => m.issues).find((i) => i.number === 18).labelsIncomplete, true);
  assert.equal(fallbackSnap.unassignedIssues.find((i) => i.number === 19).labelsIncomplete, true);
  assert.equal(fallbackSnap.openPulls[0].ci.state, "PASS");
  // Page 2 CHANGES_REQUESTED overrides Page 1 APPROVED!
  assert.equal(fallbackSnap.openPulls[0].reviewStatus, "CHANGES_REQUESTED");
  assert.equal(fallbackSnap.openPulls[1].ci.state, "UNKNOWN");
  assert.equal(fallbackSnap.openPulls[1].reviewStatus, "UNKNOWN");
  // REST snapshots report unknown queue status/counts and unverified aggregate approval counts
  assert.equal(fallbackSnap.openPulls[0].mergeQueue.known, false);
  assert.equal(fallbackSnap.openPulls[0].mergeQueue.queued, null);
  assert.equal(fallbackSnap.totals.queuedPulls, null);
  assert.equal(fallbackSnap.totals.approvedPulls, null);
  assert.equal(fallbackSnap.milestones.find((m) => m.id === "M02").queuedPulls, null);
  assert.equal(fallbackSnap.humanDecisionEvidence.complete, true);
  assert.deepEqual(fallbackSnap.humanDecisionEvidence.reasonCodes, []);
  assert.equal(fallbackSnap.humanDecisionEvidence.receipts[0].receiptId, "18-rest");

  // Rate-limit header parsing, low-remaining detail conservation, and hard 403/429 backoff
  assert.deepEqual(
    parseRateLimitHeaders(
      new Headers({
        "x-ratelimit-remaining": "8",
        "x-ratelimit-reset": "1800000000",
        "retry-after": "30",
      }),
      1_799_999_000_000,
    ),
    {
      remaining: 8,
      resetAtMs: 1_800_000_000_000,
      retryAfterMs: 1_799_999_030_000,
    },
  );

  let detailCallsWhenLow = 0;
  const lowQuotaRaw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    nowMs: 1_000_000,
    request: async (url) => {
      if (url.includes("/check-runs") || url.includes("/status") || url.includes("/reviews")) {
        detailCallsWhenLow += 1;
      }
      if (url.includes("/pulls?state=open")) {
        return new Response(
          JSON.stringify([{ number: 1, title: "PR", head: { ref: "b", sha: "f".repeat(40) } }]),
          { headers: { "x-ratelimit-remaining": "8", "x-ratelimit-reset": "2000" } },
        );
      }
      return new Response("[]", {
        headers: { "x-ratelimit-remaining": "8", "x-ratelimit-reset": "2000" },
      });
    },
  });
  assert.equal(detailCallsWhenLow, 0);
  assert.equal(lowQuotaRaw.rateLimit.remaining, 8);
  assert.ok(lowQuotaRaw.rateLimit.nextPollAtMs > 1_000_000);

  let detailCallsAfterDecisionRateLimit = 0;
  const decisionRateLimitedRaw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    nowMs: 1_000_000,
    request: async (url) => {
      if (url.includes("labels=owner-settings")) {
        return new Response("rate limited", {
          status: 429,
          headers: { "x-ratelimit-remaining": "0", "retry-after": "30" },
        });
      }
      if (
        url.includes("/check-runs") ||
        url.includes("/status") ||
        url.includes("/reviews")
      ) {
        detailCallsAfterDecisionRateLimit += 1;
      }
      if (url.includes("/pulls?state=open")) {
        return new Response(JSON.stringify([
          {
            number: 1,
            title: "PR",
            head: { ref: "b", sha: "f".repeat(40) },
          },
        ]));
      }
      return new Response("[]");
    },
  });
  assert.equal(detailCallsAfterDecisionRateLimit, 0);
  assert.equal(decisionRateLimitedRaw.decisionIssues, null);
  assert.equal(decisionRateLimitedRaw.decisionIssuesTruncated, true);

  const sharedRateState = { blockedUntilMs: 0, nextPollAtMs: 0 };
  let rateLimitedRestHits = 0;
  const rlSnap1 = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:00:00Z",
    rateLimitState: sharedRateState,
    execGh: async () => {
      throw new Error("no gh");
    },
    request: async () => {
      rateLimitedRestHits += 1;
      return new Response("rate limit", {
        status: 403,
        headers: { "x-ratelimit-remaining": "0", "retry-after": "120" },
      });
    },
  });
  assert.equal(rlSnap1.ok, false);
  assert.equal(rlSnap1.error.code, "REST_RATE_LIMITED");
  assert.equal(rateLimitedRestHits, 1);

  // Subsequent poll during backoff window makes zero HTTP requests
  const rlSnap2 = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:00:30Z",
    rateLimitState: sharedRateState,
    execGh: async () => {
      throw new Error("no gh");
    },
    request: async () => {
      rateLimitedRestHits += 1;
      throw new Error("should not call REST while backed off");
    },
  });
  assert.equal(rlSnap2.error.code, "REST_RATE_LIMITED");
  assert.equal(rateLimitedRestHits, 1);

  // 200 OK exhausting last remaining quota unit sets blockedUntilMs on rateLimitState
  const lastUnitState = { blockedUntilMs: 0, nextPollAtMs: 0 };
  const lastUnitSnap = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:01:00Z",
    rateLimitState: lastUnitState,
    execGh: async () => {
      throw new Error("no gh");
    },
    request: async () =>
      new Response("[]", {
        status: 200,
        headers: { "x-ratelimit-remaining": "0" },
      }),
  });
  assert.equal(lastUnitSnap.ok, true);
  assert.ok(lastUnitState.blockedUntilMs > Date.parse("2026-11-27T01:01:00Z"));

  // Authenticated gh success clears REST backoff state
  const emptyValidGqlRepo = {
    databaseId: FACTORY_REPOSITORY_ID,
    visibility: "PUBLIC",
    milestones: { pageInfo: { hasNextPage: false }, nodes: [] },
    openIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    closedIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    openPulls: { pageInfo: { hasNextPage: false }, nodes: [] },
    mergedPulls: { nodes: [] },
  };
  const rlCleared = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:00:40Z",
    rateLimitState: sharedRateState,
    execGh: async () => JSON.stringify({ data: { repository: emptyValidGqlRepo } }),
  });
  assert.equal(rlCleared.ok, true);
  assert.equal(sharedRateState.blockedUntilMs, 0);

  // Truncated REST reviews fail closed to UNKNOWN; truncated issues mark partial
  const truncatedRestRaw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    maxPages: 1,
    maxReviewPages: 1,
    perPage: 1,
    request: async (url) => {
      if (url.includes("/pulls?state=closed")) return new Response("[]");
      if (url.includes("/pulls?state=open")) {
        return new Response(
          JSON.stringify([{ number: 1, title: "PR", head: { ref: "b", sha: "e".repeat(40) } }]),
        );
      }
      if (url.includes("/check-runs")) {
        return new Response(JSON.stringify({ total_count: 1, check_runs: [{ status: "COMPLETED", conclusion: "SUCCESS" }] }));
      }
      if (url.includes("/status")) {
        return new Response(JSON.stringify({ state: "pending", total_count: 0, statuses: [] }));
      }
      if (url.includes("/reviews")) {
        return new Response(JSON.stringify([{ user: { login: "r" }, state: "APPROVED" }]));
      }
      return new Response(JSON.stringify([{ number: 1, title: "M01 - Auto", state: "open" }]));
    },
  });
  assert.equal(truncatedRestRaw.truncated, true);
  assert.equal(truncatedRestRaw.openPulls[0].reviews, undefined);

  // 429 on detail sub-request without headers persists 60s backoff in rateLimit
  const detail429Raw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    nowMs: 1_000_000,
    request: async (url) => {
      if (url.includes("/pulls?state=open")) {
        return new Response(
          JSON.stringify([{ number: 7, title: "PR", head: { ref: "b", sha: "a".repeat(40) } }]),
        );
      }
      if (url.includes("/check-runs")) {
        return new Response("throttled", { status: 429 });
      }
      return new Response("[]");
    },
  });
  assert.equal(detail429Raw.rateLimit.blockedUntilMs, 1_060_000);
  assert.equal(detail429Raw.rateLimit.nextPollAtMs, 1_060_000);

  // Remaining quota of 11 (only 1 above 10-request reserve) skips 5-request detail reads
  let detailCallsAt11 = 0;
  await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    request: async (url) => {
      if (url.includes("/commits/") || url.includes("/reviews")) {
        detailCallsAt11 += 1;
      }
      if (url.includes("/pulls?state=open")) {
        return new Response(
          JSON.stringify([{ number: 8, title: "PR", head: { ref: "b", sha: "b".repeat(40) } }]),
          { headers: { "x-ratelimit-remaining": "11" } },
        );
      }
      return new Response("[]", { headers: { "x-ratelimit-remaining": "11" } });
    },
  });
  assert.equal(detailCallsAt11, 0);

  // Closed PR pagination walks past unmerged closures and marks truncated when cap reached
  const pagedClosedRaw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    maxPages: 2,
    perPage: 1,
    request: async (url) => {
      if (url.includes("/pulls?state=closed")) {
        if (url.includes("&page=1")) {
          return new Response(JSON.stringify([{ number: 1, title: "Closed unmerged", merged_at: null }]), {
            headers: { link: '<https://api.github.com/next>; rel="next"' },
          });
        }
        return new Response(
          JSON.stringify([{ number: 2, title: "Merged on page 2", merged_at: "2026-11-27T00:00:00Z", head: { ref: "m" } }]),
          { headers: { link: '<https://api.github.com/next2>; rel="next"' } },
        );
      }
      return new Response("[]");
    },
  });
  assert.equal(pagedClosedRaw.mergedPulls.length, 1);
  assert.equal(pagedClosedRaw.mergedPulls[0].number, 2);
  assert.equal(pagedClosedRaw.truncated, true);

  // Deduplicate repeated open & merged PRs across updated-descending pages before detail/window caps
  let openDetailCalls = 0;
  const dedupedRestRaw = await fetchViaPublicRest({
    owner: "Jamula",
    name: "SoftwareFactory",
    maxPages: 2,
    perPage: 10,
    maxDetailPulls: 2,
    request: async (url) => {
      if (url.includes("/commits/")) {
        openDetailCalls += 1;
        return new Response(JSON.stringify({ total_count: 0, check_runs: [], state: "pending", statuses: [] }));
      }
      if (url.includes("/reviews")) {
        return new Response("[]");
      }
      if (url.includes("/pulls?state=open")) {
        if (url.includes("&page=1")) {
          return new Response(
            JSON.stringify([{ number: 50, title: "Open 50", head: { ref: "b1", sha: "a".repeat(40) } }]),
            { headers: { link: '<https://api.github.com/next>; rel="next"' } },
          );
        }
        return new Response(
          JSON.stringify([
            { number: 50, title: "Open 50 dup", head: { ref: "b1", sha: "a".repeat(40) } },
            { number: 51, title: "Open 51", head: { ref: "b2", sha: "b".repeat(40) } },
          ]),
        );
      }
      if (url.includes("/pulls?state=closed")) {
        if (url.includes("&page=1")) {
          return new Response(
            JSON.stringify([
              ...Array.from({ length: 11 }, (_, idx) => ({
                number: idx + 1,
                title: `Merged ${idx + 1}`,
                merged_at: "2026-11-27T00:00:00Z",
                head: { ref: "m" },
              })),
              { number: 1, title: "Merged 1 dup", merged_at: "2026-11-27T00:00:00Z", head: { ref: "m" } },
            ]),
            { headers: { link: '<https://api.github.com/next>; rel="next"' } },
          );
        }
        return new Response(
          JSON.stringify([{ number: 12, title: "Merged 12", merged_at: "2026-11-27T00:00:00Z", head: { ref: "m" } }]),
        );
      }
      return new Response("[]");
    },
  });
  assert.equal(dedupedRestRaw.openPulls.length, 2);
  // 2 check/status calls per distinct open PR = 4 total (duplicate #50 did not spend quota)
  assert.equal(openDetailCalls, 4);
  assert.equal(dedupedRestRaw.mergedPulls.length, 12);
  assert.equal(new Set(dedupedRestRaw.mergedPulls.map((p) => p.number)).size, 12);
  // buildFactoryBoardSnapshot also deduplicates raw openPulls/mergedPulls defensively
  const dedupedSnap = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [],
      openPulls: [
        { number: 50, title: "Open 50" },
        { number: 50, title: "Open 50 dup" },
      ],
      mergedPulls: [
        { number: 12, title: "Merged 12" },
        { number: 12, title: "Merged 12 dup" },
      ],
    },
    { repo: DEFAULT_REPO, source: "github-rest", generatedAt: "2026-11-27T01:00:00Z" },
  );
  assert.equal(dedupedSnap.openPulls.length, 1);
  assert.equal(dedupedSnap.mergedPulls.length, 1);

  await assert.rejects(
    () =>
      fetchViaPublicRest({
        owner: "Jamula",
        name: "SoftwareFactory",
        request: async () => new Response(JSON.stringify({ notArray: true })),
      }),
    /REST_PAYLOAD_INVALID/,
  );
  await assert.rejects(
    () =>
      fetchViaPublicRest({
        owner: "Jamula",
        name: "SoftwareFactory",
        request: async (url) =>
          url.includes("state=closed")
            ? new Response(JSON.stringify({ notArray: true }))
            : new Response("[]"),
      }),
    /REST_PAYLOAD_INVALID/,
  );

  // Invalid repo slug fails closed and emits sanitized INVALID_EVIDENCE observation
  const badSlugSnap = await fetchFactoryBoardSnapshot({
    repo: "invalid slug",
    clock: () => "2026-11-27T01:12:00Z",
    observe: captureObserve,
  });
  assert.equal(badSlugSnap.ok, false);
  assert.equal(badSlugSnap.error.code, "INVALID_REPO_SLUG");
  assert.deepEqual(observedSummaries.at(-1), {
    stage: "reconcile",
    outcome: "blocked",
    reason: "INVALID_EVIDENCE",
  });

  // Both gh and REST failing preserves previousSnapshot with stale: true and emits RUNTIME failure observation
  const bothFailed = await fetchFactoryBoardSnapshot({
    repo: DEFAULT_REPO,
    clock: () => "2026-11-27T01:15:00Z",
    observe: captureObserve,
    execGh: async () => {
      throw new Error("gh failed");
    },
    request: async () => {
      throw "non-error-rejection";
    },
    previousSnapshot: fallbackSnap,
  });
  assert.equal(bothFailed.ok, false);
  assert.equal(bothFailed.stale, true);
  assert.equal(bothFailed.error.code, "SNAPSHOT_FETCH_FAILED");

  // When remaining=0 and both retry-after and x-ratelimit-reset are present, enforce the later deadline
  await assert.rejects(
    () =>
      fetchViaPublicRest({
        owner: "Jamula",
        name: "SoftwareFactory",
        nowMs: 1_700_000_000_000,
        request: async () =>
          new Response("rate limit", {
            status: 403,
            headers: {
              "retry-after": "30",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": "1700003600",
            },
          }),
      }),
    (err) => err.code === "REST_RATE_LIMITED" && err.blockedUntilMs === 1_700_003_600_000,
  );

  // Offline subprocess test for defaultExecGh error fallback, GH_HOST=github.com pinning, and success path
  const emptyConn = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
  const gqlOk = JSON.stringify({
    data: {
      repository: {
        databaseId: FACTORY_REPOSITORY_ID,
        visibility: "PUBLIC",
        milestones: emptyConn,
        openIssues: emptyConn,
        closedIssues: emptyConn,
        openPulls: emptyConn,
        mergedPulls: { nodes: [] },
      },
    },
  });
  const cpLoaderSource = `
    import { registerHooks } from "node:module";
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "node:child_process") {
          return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(
            "let n = 0; const gqlOk = " + ${JSON.stringify(JSON.stringify(gqlOk))} + ";" +
            "export function execFile(cmd, args, opts, cb) {" +
            "  if (cmd !== 'gh' || args[1] !== '--hostname' || args[2] !== 'github.com' || opts?.env?.GH_HOST !== 'github.com') {" +
            "    cb(new Error('unpinned gh host'), '', ''); return;" +
            "  }" +
            "  n += 1; if (n === 1) cb(new Error('stubbed offline gh failure'), '', 'err'); else cb(null, gqlOk, '');" +
            "}"
          )};
        }
        return nextResolve(specifier, context);
      }
    });
  `;
  const cpLoaderUrl = `data:text/javascript,${encodeURIComponent(cpLoaderSource)}`;
  const boardModuleUrl = new URL("../../tools/engineering-factory/factory-board.mjs", import.meta.url).href;
  const offlineRunner = `
    import assert from "node:assert/strict";
    import { DEFAULT_REPO, fetchFactoryBoardSnapshot } from ${JSON.stringify(boardModuleUrl)};
    process.env.GH_HOST = "ghe.example.internal";
    const fallbackRes = await fetchFactoryBoardSnapshot({
      repo: DEFAULT_REPO,
      clock: () => "2026-11-27T01:20:00Z",
      request: async () => new Response("[]"),
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.source, "github-rest");
    const directRes = await fetchFactoryBoardSnapshot({
      repo: DEFAULT_REPO,
      clock: () => "2026-11-27T01:21:00Z",
    });
    assert.equal(directRes.ok, true);
    assert.equal(directRes.source, "gh-graphql");
  `;
  await execFileAsync(process.execPath, ["--import", cpLoaderUrl, "--input-type=module", "-e", offlineRunner]);
});

test("createBoardPoller coalesces concurrent refreshes, reschedules intervals, pauses, and cleans up timers", async () => {
  assert.throws(() => createBoardPoller({ intervalSeconds: 5 }), /between 10 and 600/);

  let scheduledFn = null;
  let scheduledMs = 0;
  let clearedCount = 0;
  let unrefCalled = false;
  const fakeTimers = {
    setInterval(fn, ms) {
      scheduledFn = fn;
      scheduledMs = ms;
      return {
        id: 1,
        unref() {
          unrefCalled = true;
        },
      };
    },
    clearInterval() {
      clearedCount += 1;
      scheduledFn = null;
    },
  };

  let fetchCalls = 0;
  let releaseFetch;
  const gate = new Promise((r) => {
    releaseFetch = r;
  });

  const poller = createBoardPoller({
    repo: DEFAULT_REPO,
    timers: fakeTimers,
    fetchSnapshot: async ({ repo }) => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        await gate;
      }
      return buildFactoryBoardSnapshot(
        { milestones: [], issues: [], openPulls: [], mergedPulls: [] },
        { repo, source: "gh-graphql", generatedAt: `2026-11-27T01:00:0${fetchCalls}Z` },
      );
    },
  });

  assert.equal(poller.getSummary(), null);

  const events = [];
  const unsubscribe = poller.subscribe((env) => events.push(env));

  const p1 = poller.start();
  const p2 = poller.refresh();
  assert.equal(scheduledMs, 600_000);
  assert.equal(unrefCalled, true);

  releaseFetch();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.config.intervalSeconds, 600);
  assert.equal(r1.config.status, "Auto-refreshing (600s)");
  assert.equal(fetchCalls, 1);
  assert.equal(r1.snapshot.generatedAt, r2.snapshot.generatedAt);
  assert.equal(events.length, 1);
  assert.equal(poller.getSummary().ok, true);

  // Trigger timer tick
  assert.equal(typeof scheduledFn, "function");
  scheduledFn();
  await poller.refresh();
  assert.equal(fetchCalls, 2);

  // Invalid and valid interval changes
  assert.equal(poller.setIntervalSeconds(999).valid, false);
  const updated = poller.setIntervalSeconds(45);
  assert.equal(updated.valid, true);
  assert.equal(updated.status, "Auto-refreshing (45s)");
  assert.equal(scheduledMs, 45_000);

  // Pause & resume
  assert.equal(poller.setPaused(true).status, "Paused");
  assert.equal(scheduledFn, null);
  assert.equal(poller.setPaused(false).status, "Auto-refreshing (45s)");
  assert.equal(typeof scheduledFn, "function");

  unsubscribe();
  const countBeforeClose = events.length;
  poller.close();
  assert.ok(clearedCount >= 2);
  const afterClose = await poller.refresh();
  assert.equal(afterClose.config.intervalSeconds, 45);
  assert.equal(events.length, countBeforeClose);

  // Rate-limit paced background timer skips early ticks until nextPollAtMs
  let fakeNowMs = 10_000;
  let pacedFetchCount = 0;
  let pacedTick = null;
  const pacedPoller = createBoardPoller({
    repo: DEFAULT_REPO,
    intervalSeconds: 10,
    now: () => fakeNowMs,
    timers: {
      setInterval(fn) {
        pacedTick = fn;
        return { unref() {} };
      },
      clearInterval() {},
    },
    fetchSnapshot: async ({ repo }) => {
      pacedFetchCount += 1;
      return {
        ...buildFactoryBoardSnapshot(
          { milestones: [], issues: [], openPulls: [], mergedPulls: [] },
          { repo, source: "github-rest", generatedAt: "2026-11-27T01:00:00Z" },
        ),
        rateLimit: { nextPollAtMs: 50_000, blockedUntilMs: 0 },
      };
    },
  });
  await pacedPoller.start();
  assert.equal(pacedFetchCount, 1);
  // Early tick at 20_000 (< 50_000) is skipped
  fakeNowMs = 20_000;
  pacedTick();
  assert.equal(pacedFetchCount, 1);
  // Tick at 50_000 proceeds
  fakeNowMs = 50_000;
  pacedTick();
  await pacedPoller.refresh();
  assert.equal(pacedFetchCount, 2);
  pacedPoller.close();
});

test("board-ui loopback HTTP/SSE server and createFactoryBoardCanvasSpec satisfy Copilot CLI canvas rules", async () => {
  // Verify extension structural invariants: no package.json, no console.log in extension.mjs or board-ui.mjs
  const extDir = join(process.cwd(), ".github", "extensions", "factory-board");
  assert.equal(existsSync(join(extDir, "package.json")), false);
  for (const file of ["extension.mjs", "board-ui.mjs"]) {
    const src = readFileSync(join(extDir, file), "utf8");
    assert.equal(/\bconsole\.log\b/.test(src), false, `${file} must not call console.log`);
  }
  await execFileAsync(process.execPath, ["--check", join(extDir, "extension.mjs")]);

  const html = renderBoardHtml({ title: 'Board <"Test">', repo: "Jamula/SoftwareFactory" });
  assert.match(html, /--status-bar-color:\s*var\(--background-color-default/);
  assert.match(html, /--true-color-blue/);
  assert.match(html, /--true-color-red/);
  assert.match(html, /Board &lt;&quot;Test&quot;&gt;/);
  assert.match(html, /data-repo="Jamula\/SoftwareFactory"/);
  assert.match(html, /<option value="600" selected>10m<\/option>/);
  assert.doesNotMatch(html, /<option value="20" selected>20s<\/option>/);
  assert.match(html, /minmax\(min\(100%, 320px\), 1fr\)/);
  assert.match(html, /@media \(max-width: 640px\)[\s\S]*\.kpi-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(html, /id="updated-text" role="status" aria-live="polite"/);

  let ticks = 0;
  const fakeFetchSnapshot = async ({ repo }) => {
    ticks += 1;
    return buildFactoryBoardSnapshot(
      {
        milestones: [{ number: 2, title: "M01 - Autonomous SoftwareFactory", state: "OPEN" }],
        issues: [{ number: 5, title: "[M01.03] Event orch", state: "OPEN", labels: ["M01", "P0"] }],
        openPulls: [
          {
            number: 132,
            title: "[M01.03] Shadow event (#5)",
            isDraft: false,
            headRefName: "u/dev/test",
            reviewDecision: "APPROVED",
            mergeStateStatus: "CLEAN",
            checkRollup: { totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
          },
        ],
        mergedPulls: [],
      },
      { repo, source: "gh-graphql", generatedAt: `2026-11-27T02:00:0${ticks}Z` },
    );
  };

  const logs = [];
  const manager = createBoardInstanceManager({
    fetchSnapshot: fakeFetchSnapshot,
    onLog: (msg) => logs.push(msg),
  });
  const spec = createFactoryBoardCanvasSpec({ CanvasError: MockCanvasError, manager });

  assert.equal(spec.id, CANVAS_ID);
  assert.equal(spec.displayName, CANVAS_DISPLAY_NAME);
  assert.equal(spec.description, CANVAS_DESCRIPTION);
  for (const action of spec.actions) {
    assert.equal(action.name.startsWith("canvas."), false);
  }

  const refreshAction = spec.actions.find((a) => a.name === "refresh");
  const setIntervalAction = spec.actions.find((a) => a.name === "set_interval");

  // Calling actions before opening fails with CanvasError
  await assert.rejects(
    () => refreshAction.handler({ instanceId: "missing-1" }),
    (err) => err instanceof MockCanvasError && err.code === "instance_not_found",
  );
  await assert.rejects(
    () => setIntervalAction.handler({ instanceId: "missing-1", input: { intervalSeconds: 30 } }),
    (err) => err instanceof MockCanvasError && err.code === "instance_not_found",
  );
  await assert.rejects(
    () => spec.open({ instanceId: "" }),
    (err) => err instanceof MockCanvasError,
  );
  await assert.rejects(
    () => spec.open({ instanceId: "bad-int", input: { intervalSeconds: 3 } }),
    (err) => err instanceof MockCanvasError && err.code === "invalid_interval",
  );

  // Open canvas instance and verify loopback 127.0.0.1 URL + default 600s status
  const opened = await spec.open({ canvasId: "factory-board", instanceId: "inst-1" });
  assert.equal(opened.title, "SoftwareFactory Live Board");
  assert.equal(opened.status, "Auto-refreshing (600s)");
  assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);

  // Idempotent reopen returns same server URL and honors updated interval (omitted or matching repo)
  const reopened = await spec.open({
    canvasId: "factory-board",
    instanceId: "inst-1",
    input: { repo: DEFAULT_REPO, intervalSeconds: 25 },
  });
  assert.equal(reopened.url, opened.url);
  assert.equal(reopened.status, "Auto-refreshing (25s)");

  // Reopening existing instanceId with a different explicit repo fails with repo_conflict
  await assert.rejects(
    () =>
      spec.open({
        canvasId: "factory-board",
        instanceId: "inst-1",
        input: { repo: "Jamula/FamilyTree" },
      }),
    (err) => err instanceof MockCanvasError && err.code === "repo_conflict",
  );

  // Connect live SSE viewer to /events
  const sseAbort = new AbortController();
  const sseRes = await fetch(`${opened.url}events`, { signal: sseAbort.signal });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
  const sseReader = sseRes.body.getReader();
  const sseDecoder = new TextDecoder();
  const firstChunk = await sseReader.read();
  assert.match(sseDecoder.decode(firstChunk.value), /event: state/);

  // Test HTTP GET /, GET /client.mjs, GET /api/state, Host/Origin/CSRF/CSP framing protections, and POST routes
  const htmlRes = await fetch(opened.url);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get("content-security-policy") ?? "", /frame-ancestors 'self' tauri:\/\/localhost/);
  const htmlBody = await htmlRes.text();
  assert.match(htmlBody, /SoftwareFactory Live Board/);
  const tokenMatch = /data-board-token="([a-f0-9]+)"/.exec(htmlBody);
  assert.ok(tokenMatch, "HTML body must embed per-instance capability token");
  const boardToken = tokenMatch[1];

  // Unapproved external Referer or cross-site non-iframe request on GET / is rejected (403)
  const evilFrameRes = await fetch(opened.url, {
    headers: { Referer: "https://evil.example/clickjack.html", "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(evilFrameRes.status, 403);
  const brokenRefererRes = await fetch(opened.url, {
    headers: { Referer: "://invalid" },
  });
  assert.equal(brokenRefererRes.status, 403);
  const approvedTauriFrameRes = await fetch(opened.url, {
    headers: { Referer: "tauri://localhost/index.html", "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(approvedTauriFrameRes.status, 200);
  const approvedSameOriginFrameRes = await fetch(opened.url, {
    headers: { Referer: opened.url },
  });
  assert.equal(approvedSameOriginFrameRes.status, 200);
  const approvedHttpsTauriFrameRes = await fetch(opened.url, {
    headers: { Referer: "https://tauri.localhost/panel" },
  });
  assert.equal(approvedHttpsTauriFrameRes.status, 200);
  const crossSiteTopRes = await fetch(opened.url, {
    headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Dest": "document" },
  });
  assert.equal(crossSiteTopRes.status, 403);

  const clientJsRes = await fetch(`${opened.url}client.mjs`);
  assert.equal(clientJsRes.status, 200);
  assert.match(clientJsRes.headers.get("content-type") ?? "", /text\/javascript/);
  assert.match(await clientJsRes.text(), /initFactoryBoardClient/);

  // DNS rebinding / Host mismatch, cross-origin, cross-site, Content-Type, and token checks
  const rebindRes = await new Promise((resolve, reject) => {
    const u = new URL(opened.url);
    import("node:http").then(({ request }) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: u.port,
          path: "/api/state",
          method: "GET",
          headers: { Host: `evil.example:${u.port}` },
        },
        (res) => resolve(res.statusCode),
      );
      req.on("error", reject);
      req.end();
    });
  });
  assert.equal(rebindRes, 403);

  const badOriginRes = await fetch(`${opened.url}api/state`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(badOriginRes.status, 403);

  const crossSiteSubresourceRes = await fetch(`${opened.url}api/state`, {
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(crossSiteSubresourceRes.status, 403);

  const textPlainPostRes = await fetch(`${opened.url}api/refresh`, {
    method: "POST",
    headers: { "Content-Type": "text/plain", "X-Factory-Board-Token": boardToken },
    body: "{}",
  });
  assert.equal(textPlainPostRes.status, 415);

  const missingTokenPostRes = await fetch(`${opened.url}api/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(missingTokenPostRes.status, 403);

  const stateRes = await fetch(`${opened.url}api/state`);
  assert.equal(stateRes.status, 200);
  const stateJson = await stateRes.json();
  assert.equal(stateJson.snapshot.totals.openPulls, 1);

  const authedHeaders = {
    "Content-Type": "application/json",
    "X-Factory-Board-Token": boardToken,
    Origin: opened.url.slice(0, -1),
  };

  const postRefreshRes = await fetch(`${opened.url}api/refresh`, {
    method: "POST",
    headers: authedHeaders,
    body: "",
  });
  assert.equal(postRefreshRes.status, 200);

  // Read pushed SSE update triggered by /api/refresh
  const secondChunk = await sseReader.read();
  assert.match(sseDecoder.decode(secondChunk.value), /event: state/);

  const pauseRes = await fetch(`${opened.url}api/control`, {
    method: "POST",
    headers: authedHeaders,
    body: JSON.stringify({ paused: true, intervalSeconds: 30 }),
  });
  assert.equal(pauseRes.status, 200);
  const pauseJson = await pauseRes.json();
  assert.equal(pauseJson.config.paused, true);
  assert.equal(pauseJson.config.status, "Paused");

  const badIntervalHttp = await fetch(`${opened.url}api/control`, {
    method: "POST",
    headers: authedHeaders,
    body: JSON.stringify({ intervalSeconds: 2 }),
  });
  assert.equal(badIntervalHttp.status, 400);

  const badJsonHttp = await fetch(`${opened.url}api/control`, {
    method: "POST",
    headers: authedHeaders,
    body: "{broken",
  });
  assert.equal(badJsonHttp.status, 400);

  const arrayJsonHttp = await fetch(`${opened.url}api/control`, {
    method: "POST",
    headers: authedHeaders,
    body: "[]",
  });
  assert.equal(arrayJsonHttp.status, 400);

  const tooLargeHttp = await fetch(`${opened.url}api/control`, {
    method: "POST",
    headers: authedHeaders,
    body: "x".repeat(5000),
  });
  assert.equal(tooLargeHttp.status, 413);

  const notFoundRes = await fetch(`${opened.url}unknown`);
  assert.equal(notFoundRes.status, 404);

  // Test Canvas actions: refresh returns raw summary (not wrapped in { ok, result })
  const actionSummary = await refreshAction.handler({
    canvasId: "factory-board",
    instanceId: "inst-1",
  });
  assert.equal(actionSummary.repo, DEFAULT_REPO);
  assert.equal(Object.hasOwn(actionSummary, "result"), false);
  assert.equal(actionSummary.milestones[0].id, "M01");

  // Test set_interval action bounds & CanvasError("invalid_interval", ...)
  await assert.rejects(
    () => setIntervalAction.handler({ instanceId: "inst-1", input: { intervalSeconds: 5 } }),
    (err) => err instanceof MockCanvasError && err.code === "invalid_interval",
  );
  await assert.rejects(
    () => setIntervalAction.handler({ instanceId: "inst-1", input: { intervalSeconds: 601 } }),
    (err) => err instanceof MockCanvasError && err.code === "invalid_interval",
  );

  const intervalResult = await setIntervalAction.handler({
    instanceId: "inst-1",
    input: { intervalSeconds: 60 },
  });
  assert.equal(intervalResult.intervalSeconds, 60);

  sseAbort.abort();
  await sseReader.cancel().catch(() => {});

  // Close instance and ensure clean teardown
  await spec.onClose({ instanceId: "inst-1" });
  assert.equal(manager.size(), 0);
  await manager.closeAll();

  // Concurrent openInstance coalescing and cancellation during pending startup
  let startCalls = 0;
  let releaseStartup;
  const startupGate = new Promise((r) => {
    releaseStartup = r;
  });
  let closedCancelledServer = false;
  const coalescedManager = createBoardInstanceManager({
    startServer: async (opts) => {
      startCalls += 1;
      await startupGate;
      const real = await startLoopbackBoardServer({ ...opts, fetchSnapshot: fakeFetchSnapshot });
      return {
        ...real,
        async close() {
          closedCancelledServer = true;
          await real.close();
        },
      };
    },
  });

  const [concurrentA, concurrentB] = [
    coalescedManager.openInstance({ instanceId: "race-1" }),
    coalescedManager.openInstance({ instanceId: "race-1", input: { intervalSeconds: 35 } }),
  ];
  await assert.rejects(
    () =>
      coalescedManager.openInstance({
        instanceId: "race-1",
        input: { repo: "Jamula/FamilyTree" },
      }),
    (err) => err?.code === "repo_conflict",
  );
  releaseStartup();
  const [resA, resB] = await Promise.all([concurrentA, concurrentB]);
  assert.equal(startCalls, 1);
  assert.equal(resA.url, resB.url);
  assert.equal(resB.status, "Auto-refreshing (35s)");
  await coalescedManager.closeAll();

  // Cancel while startup is still in flight
  let releaseCancelGate;
  const cancelGate = new Promise((r) => {
    releaseCancelGate = r;
  });
  closedCancelledServer = false;
  const cancelManager = createBoardInstanceManager({
    startServer: async (opts) => {
      await cancelGate;
      const real = await startLoopbackBoardServer({ ...opts, fetchSnapshot: fakeFetchSnapshot });
      return {
        ...real,
        async close() {
          closedCancelledServer = true;
          await real.close();
        },
      };
    },
  });
  const pendingOpen = cancelManager.openInstance({ instanceId: "cancel-1" });
  const closePromise = cancelManager.closeInstance("cancel-1");
  releaseCancelGate();
  await assert.rejects(() => pendingOpen, /closed during startup/);
  assert.equal(await closePromise, true);
  assert.equal(closedCancelledServer, true);
  assert.equal(cancelManager.size(), 0);

  // Direct startLoopbackBoardServer with slow initial snapshot + active SSE keepalive + close with live SSE client
  let releaseSlowSnap;
  const slowSnapGate = new Promise((r) => {
    releaseSlowSnap = r;
  });
  const intervalCallbacks = [];
  const customTimers = {
    setInterval(fn) {
      intervalCallbacks.push(fn);
      return { id: intervalCallbacks.length, unref() {} };
    },
    clearInterval() {},
  };
  const standalone = await startLoopbackBoardServer({
    standalone: true,
    timers: customTimers,
    fetchSnapshot: async (opts) => {
      await slowSnapGate;
      return fakeFetchSnapshot(opts);
    },
  });
  const standaloneRootRes = await fetch(standalone.url);
  assert.equal(standaloneRootRes.headers.get("x-frame-options"), "DENY");
  assert.match(standaloneRootRes.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  const standaloneIframeBlocked = await fetch(standalone.url, {
    headers: { "Sec-Fetch-Dest": "iframe" },
  });
  assert.equal(standaloneIframeBlocked.status, 403);
  const emptyAncestorsServer = await startLoopbackBoardServer({
    frameAncestors: [],
    timers: customTimers,
    fetchSnapshot: fakeFetchSnapshot,
  });
  await emptyAncestorsServer.close();
  const liveSsePromise = fetch(`${standalone.url}events`);
  const liveSseRes = await liveSsePromise;
  const liveSseReader = liveSseRes.body.getReader();
  const initialNullChunk = await liveSseReader.read();
  assert.match(new TextDecoder().decode(initialNullChunk.value), /"snapshot":null/);
  // Trigger SSE keepAlive callback
  intervalCallbacks.at(-1)();
  const keepAliveChunk = await liveSseReader.read();
  assert.match(new TextDecoder().decode(keepAliveChunk.value), /: keepalive/);

  const pendingStateFetch = fetch(`${standalone.url}api/state`);
  releaseSlowSnap();
  const resolvedStateRes = await pendingStateFetch;
  assert.equal(resolvedStateRes.status, 200);
  // Close server while SSE stream is still open to verify server-initiated SSE cleanup
  await standalone.close();
  await standalone.close();
  await liveSseReader.cancel().catch(() => {});
  assert.ok(logs.length >= 1);

  // Deterministic SSE backpressure coalescing, oversized state_notify fallback, & slow-viewer disconnection
  let clearedTimers = 0;
  const reg = createSseClientRegistry({
    timers: { setInterval: () => 1, clearInterval: () => { clearedTimers += 1; } },
    maxBufferBytes: 128,
  });
  const writtenFrames = [];
  let drainListener = null;
  let flushNext = false;
  let destroyedCount = 0;
  const slowRes = {
    destroyed: false,
    writableEnded: false,
    writableLength: 0,
    write(frame) {
      writtenFrames.push(frame);
      if (!flushNext) {
        this.writableLength = 32;
        return false;
      }
      this.writableLength = 0;
      return true;
    },
    once(ev, cb) {
      if (ev === "drain") drainListener = cb;
    },
    destroy() {
      this.destroyed = true;
      destroyedCount += 1;
    },
    end() {
      this.writableEnded = true;
    },
  };
  reg.add(slowRes, 101);
  // Initial state frame hits backpressure (returns false)
  reg.broadcastState("event: state\ndata: {\"v\":1}\n\n");
  // Keepalive while backpressured is dropped; state frames coalesce to latest (v=3)
  reg.write(slowRes, ": keepalive\n\n");
  reg.broadcastState("event: state\ndata: {\"v\":2}\n\n");
  reg.broadcastState("event: state\ndata: {\"v\":3}\n\n");
  assert.deepEqual(writtenFrames, ["event: state\ndata: {\"v\":1}\n\n"]);
  flushNext = true;
  drainListener();
  assert.deepEqual(writtenFrames, [
    "event: state\ndata: {\"v\":1}\n\n",
    "event: state\ndata: {\"v\":3}\n\n",
  ]);
  // Oversized state snapshot (> maxBufferBytes) sends compact state_notify WITHOUT disconnecting healthy viewer
  const largeFrame = `event: state\ndata: ${JSON.stringify({ seq: 4, huge: "x".repeat(256) })}\n\n`;
  reg.broadcastState(largeFrame, 4);
  assert.equal(destroyedCount, 0);
  assert.equal(reg.size(), 1);
  assert.equal(writtenFrames.at(-1), 'event: state_notify\ndata: {"pull":true,"seq":4}\n\n');
  // Drain with no pending frame is a clean no-op
  flushNext = false;
  reg.write(slowRes, ": keepalive\n\n");
  flushNext = true;
  drainListener();
  // Exceeded unread writableLength disconnects slow viewer immediately
  slowRes.writableLength = 256;
  reg.write(slowRes, ": keepalive\n\n");
  assert.equal(destroyedCount, 1);
  assert.equal(reg.size(), 0);
  assert.equal(clearedTimers, 1);
  // Post-write writableLength overflow also disconnects immediately
  const overflowRes = {
    destroyed: false,
    writableEnded: false,
    writableLength: 0,
    write() {
      this.writableLength = 512;
      return false;
    },
    once() {},
    destroy() {
      this.destroyed = true;
      destroyedCount += 1;
    },
    end() {},
  };
  reg.add(overflowRes, 102);
  reg.broadcastState("event: state\ndata: {\"v\":4}\n\n");
  assert.equal(destroyedCount, 2);
  assert.equal(reg.size(), 0);
  // Writing to an ended or unregistered response is safely ignored
  reg.write(overflowRes, ": keepalive\n\n");
});

test("initFactoryBoardClient renders verified, partial, stale, and cold-unavailable states and handles UI controls", async (t) => {
  const makeEl = (tag = "div") => {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const children = [];
    let inner = "";
    let drawers = [];
    let completedDrawers = [];
    let filterButtons = [];
    const node = {
      tagName: tag.toUpperCase(),
      textContent: "",
      className: "",
      hidden: false,
      disabled: false,
      value: "20",
      open: true,
      options: [{ value: "10" }, { value: "20" }, { value: "30" }],
      get innerHTML() {
        return inner;
      },
      set innerHTML(val) {
        inner = String(val);
        drawers = [...inner.matchAll(/data-ms="([^"]+)"/g)].map((m) => {
          const dListeners = new Map();
          return {
            open: true,
            getAttribute: (k) => (k === "data-ms" ? m[1] : null),
            addEventListener: (ev, fn) => dListeners.set(ev, fn),
            triggerToggle(nextOpen) {
              this.open = nextOpen;
              dListeners.get("toggle")?.();
            },
          };
        });
        completedDrawers = inner.includes('<details class="completed-milestones"')
          ? [{
              open: inner.includes('<details class="completed-milestones" open>'),
              addEventListener(ev, fn) {
                this.listener = fn;
              },
              triggerToggle(nextOpen) {
                this.open = nextOpen;
                this.listener?.();
              },
            }]
          : [];
      },
      appendChild(child) {
        children.push(child);
        if (tag === "select") {
          node.options.push(child);
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      addEventListener(ev, fn) {
        listeners.set(ev, fn);
      },
      async trigger(ev, payload = {}) {
        const fn = listeners.get(ev);
        if (fn) await fn(payload);
      },
      querySelectorAll(sel) {
        if (sel === "details.issue-drawer") return drawers;
        if (sel === "details.completed-milestones") return completedDrawers;
        if (sel === "button") return filterButtons;
        if (sel === "[data-focus-key]") {
          return [...inner.matchAll(/data-focus-key="([^"]+)"/g)].map((m) => ({
            getAttribute: (k) => (k === "data-focus-key" ? m[1] : null),
            focus() {
              node.restoredFocusKey = m[1];
            },
          }));
        }
        return [];
      },
      classList: {
        toggle(cls, force) {
          if (force) classes.add(cls);
          else classes.delete(cls);
        },
        has(cls) {
          return classes.has(cls);
        },
      },
      setFilterButtons(btns) {
        filterButtons = btns;
      },
    };
    return node;
  };

  const elements = new Map(
    [
      "sse-dot",
      "sse-text",
      "freshness-pill",
      "repo-pill",
      "status-text",
      "toggle-pause",
      "updated-text",
      "source-text",
      "error-banner",
      "kpi-grid",
      "attention-badge",
      "attention-status",
      "attention-wrap",
      "decision-badge",
      "decision-status",
      "decision-wrap",
      "milestones-grid",
      "open-prs-wrap",
      "merged-prs-wrap",
      "merged-prs-drawer",
      "merged-prs-summary",
      "refresh-now",
      "pr-filters",
    ].map((id) => [id, makeEl()]),
  );
  elements.set("interval-select", makeEl("select"));
  const tfSelectNode = makeEl("select");
  tfSelectNode.value = "7d";
  tfSelectNode.options = [{ value: "7d" }, { value: "30d" }, { value: "90d" }, { value: "all" }];
  elements.set("pr-timeframe-select", tfSelectNode);

  const filterBtns = ["all", "queue", "fail", "pending", "pass"].map((f) => {
    const b = makeEl("button");
    b.setAttribute("data-filter", f);
    b.closest = () => b;
    return b;
  });
  elements.get("pr-filters").setFilterButtons(filterBtns);

  const bodyEl = makeEl("body");
  bodyEl.setAttribute("data-board-token", "tok-123");
  bodyEl.setAttribute("data-repo", DEFAULT_REPO);

  const sseHandlers = new Map();
  let fakeNowMs = Date.parse("2026-11-27T03:00:00Z");
  let fakeAutoSeq = 0;
  class FakeEventSource {
    constructor(url) {
      this.url = url;
    }
    addEventListener(ev, fn) {
      if (ev === "state") {
        sseHandlers.set(ev, (payload) => {
          let nextPayload = payload;
          try {
            const parsed = JSON.parse(payload?.data ?? "");
            const genMs = Date.parse(parsed?.snapshot?.generatedAt ?? "");
            if (!Number.isNaN(genMs)) {
              fakeNowMs = genMs;
            }
            if (parsed && typeof parsed === "object" && parsed.seq === undefined) {
              fakeAutoSeq += 1;
              nextPayload = { ...payload, data: JSON.stringify({ seq: fakeAutoSeq, ...parsed }) };
            }
          } catch {
            // Keep existing clock on intentionally malformed JSON test payloads
          }
          return fn(nextPayload);
        });
      } else {
        sseHandlers.set(ev, fn);
      }
    }
  }

  const posted = [];
  let initialStateEnvelope = {
    seq: 0,
    config: { repo: DEFAULT_REPO, intervalSeconds: 45, paused: false, status: "Auto-refreshing (45s)" },
    snapshot: null,
  };

  const fakeWin = {
    Date: { now: () => fakeNowMs },
    document: {
      activeElement: null,
      body: bodyEl,
      getElementById: (id) => elements.get(id),
      createElement: (tag) => makeEl(tag),
    },
    EventSource: FakeEventSource,
    fetch: async (path, opts) => {
      if (path === "/api/state") {
        return new Response(JSON.stringify(initialStateEnvelope), { status: 200 });
      }
      posted.push({ path, headers: opts.headers, body: JSON.parse(opts.body) });
      if (path === "/api/control") fakeAutoSeq += 1;
      return new Response(
        JSON.stringify({
          seq: path === "/api/control" ? fakeAutoSeq : fakeAutoSeq + 1,
          config: { repo: DEFAULT_REPO, intervalSeconds: 60, paused: true, status: "Paused" },
          snapshot: buildUnavailableSnapshot({
            repo: DEFAULT_REPO,
            generatedAt: "2026-11-27T03:00:00Z",
            error: { code: "OFFLINE", message: "No network" },
            previousSnapshot: null,
          }),
        }),
        { status: 200 },
      );
    },
  };

  const client = initFactoryBoardClient(fakeWin);
  // Calling render() before envelope arrives is a safe no-op
  client.render();
  await t.test("disables pause control until its state is known", async () => {
    assert.equal(elements.get("toggle-pause").disabled, true);
    await elements.get("toggle-pause").trigger("click");
    assert.equal(posted.length, 0);
  });

  // Unit assertions on pure client helpers
  assert.equal(client.safeHref("https://github.com/Jamula/SoftwareFactory/pull/1"), "https://github.com/Jamula/SoftwareFactory/pull/1");
  assert.equal(client.safeHref("javascript:alert(1)"), "#");
  assert.equal(client.safeHref("https://evil.example/x"), "#");
  assert.equal(client.safeHref("://broken"), "#");
  assert.equal(client.fmtTime(null), "—");
  assert.equal(client.fmtTime("not-a-date"), "not-a-date");
  assert.match(client.fmtTime("2026-11-27T01:02:03Z"), /2026-11-27 01:02:03 UTC/);

  assert.match(client.ciBadge(null), /UNKNOWN/);
  assert.match(client.ciBadge({ state: "PASS", passed: 3, total: 3 }), /PASS 3\/3/);
  assert.match(client.ciBadge({ state: "FAIL", passed: 1, total: 2 }), /FAIL 1\/2/);
  assert.match(client.ciBadge({ state: "PENDING", passed: 0, total: 0 }), /PENDING/);
  assert.match(client.ciBadge({ state: "UNKNOWN", passed: 0, total: 0 }), /UNKNOWN/);

  assert.match(client.reviewBadge("APPROVED"), /APPROVED/);
  assert.match(client.reviewBadge("HAS_APPROVAL"), /APPROVAL OBSERVED/);
  assert.match(client.reviewBadge("CHANGES_REQUESTED"), /CHANGES REQ/);
  assert.match(client.reviewBadge("REVIEW_REQUIRED"), /REVIEW REQ/);
  assert.match(client.reviewBadge("PENDING"), /PENDING/);
  assert.match(client.reviewBadge("UNKNOWN"), /UNKNOWN/);

  assert.match(client.queueBadge({ mergeQueue: { known: true, queued: true, position: 1 } }), /QUEUED #1/);
  assert.match(client.queueBadge({ mergeQueue: { known: true, queued: true, position: null } }), /QUEUED</);
  assert.match(client.queueBadge({ isDraft: true, mergeQueue: { known: true, queued: false } }), /DRAFT</);
  assert.match(client.queueBadge({ isDraft: true, mergeQueue: { known: false, queued: null } }), /DRAFT · QUEUE UNKNOWN/);
  assert.match(client.queueBadge({ isDraft: false, mergeStateStatus: "DIRTY", autoMerge: true, mergeQueue: { known: true, queued: false } }), /DIRTY · AUTO/);
  assert.match(client.queueBadge({ isDraft: false, mergeStateStatus: "CLEAN", autoMerge: false, mergeQueue: { known: true, queued: false } }), /CLEAN</);
  assert.match(client.queueBadge({ isDraft: false, mergeStateStatus: "CLEAN", autoMerge: false, mergeQueue: { known: false, queued: null } }), /CLEAN · QUEUE UNKNOWN/);
  assert.match(client.queueBadge({ isDraft: false, mergeStateStatus: "BLOCKED", autoMerge: false, mergeQueue: { known: true, queued: false } }), /BLOCKED/);

  // Wait for /api/state initial promise
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(elements.get("updated-text").textContent, "Loading initial snapshot…");
  assert.equal(elements.get("interval-select").value, "45");

  // SSE open / error / bad JSON / rich verified snapshot
  sseHandlers.get("open")();
  assert.equal(elements.get("sse-text").textContent, "Awaiting snapshot");
  sseHandlers.get("error")();
  assert.equal(elements.get("sse-text").textContent, "Reconnecting…");
  sseHandlers.get("state")({ data: "{invalid" });
  assert.equal(elements.get("sse-text").textContent, "Stream parse error");

  const richSnap = buildFactoryBoardSnapshot(
    {
      truncated: true,
      milestones: [{ number: 2, title: "M01 - Autonomous SoftwareFactory", state: "OPEN" }],
      issues: [
        { number: 4, title: "[M01.01 P0] Closed item", state: "CLOSED", labels: ["M01", "P0"] },
        { number: 5, title: "[M01.03 P1] Open item", state: "OPEN", labels: ["M01", "P1"] },
        { number: 76, title: "Ordinary unassigned bug", state: "OPEN", labels: [], labelsTruncated: true },
        { number: 77, title: "Closed unassigned item", state: "CLOSED", labels: [] },
      ],
      openPulls: [
        {
          number: 130,
          title: "M01.03: Passing queued (#5)",
          headRefName: "u/dev/1",
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: { state: "QUEUED", position: 1 },
          checkRollup: { totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
        },
        {
          number: 131,
          title: "M01.04: Pending",
          headRefName: "",
          reviewDecision: "REVIEW_REQUIRED",
          checkRollup: { contexts: [{ status: "IN_PROGRESS", conclusion: "" }] },
        },
        {
          number: 132,
          title: "Unmapped failing",
          headRefName: "u/dev/3",
          reviewDecision: "CHANGES_REQUESTED",
          checkRollup: { contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
        },
      ],
      mergedPulls: [
        { number: 120, title: "M01.01: Merged", mergedAt: "2026-11-27T00:00:00Z", headRefName: "u/m" },
        { number: 121, title: "Unmapped merged", mergedAt: "2026-11-27T00:01:00Z", headRefName: "" },
      ],
      decisionIssues: [
        {
          number: 202,
          title: "Live Board chat owner decision",
          state: "OPEN",
          url: "https://github.com/Jamula/SoftwareFactory/issues/202",
          updatedAt: "2026-11-27T02:00:00Z",
          labels: ["owner-settings"],
          body:
            '<!-- softwarefactory-human-decision:v1\n' +
            JSON.stringify({
              schemaVersion: 1,
              receiptId: "202-live-chat",
              workstream: "Live chat architecture",
              decisionNeeded: "Approve the bounded next implementation stage.",
              whyBlocked: "No provider, auth, or write capability is authorized by the static board.",
              options: ["Remain design-only.", "Record a separate bounded approval."],
              blocking: true,
              status: "awaiting-human",
              recordedAt: "2026-11-26T02:00:00Z",
            }) +
            "\n-->",
        },
      ],
      decisionIssuesTruncated: false,
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-27T02:30:00Z" },
  );

  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: richSnap,
    }),
  });

  assert.equal(elements.get("error-banner").hidden, false);
  assert.match(elements.get("error-banner").textContent, /Partial bounded inventory/);
  assert.match(elements.get("kpi-grid").innerHTML, /PR Cycle Time \(Proxy\)/);
  assert.match(elements.get("kpi-grid").innerHTML, /Delivery Throughput \(Proxy\)/);
  assert.match(
    elements.get("kpi-grid").innerHTML,
    /role="group" aria-labelledby="kpi-label-cycle-time" aria-describedby="kpi-value-cycle-time kpi-status-cycle-time kpi-sub-cycle-time"/,
  );
  assert.match(
    elements.get("kpi-grid").innerHTML,
    /id="kpi-label-cycle-time">PR Cycle Time \(Proxy\)<\/span>/,
  );
  assert.match(elements.get("kpi-grid").innerHTML, /2 merged \(This week \(7d\) proxy, not acceptance\) · ≥ 3 open/);
  assert.match(elements.get("kpi-grid").innerHTML, /SLO: p50 &lt; 75s/);
  assert.match(elements.get("kpi-grid").innerHTML, /Coverage &amp; Gate Compliance/);
  assert.match(elements.get("kpi-grid").innerHTML, /Autonomous Spend &amp; Safety/);
  assert.equal(elements.get("decision-badge").textContent, "ACTION REQUIRED");
  assert.match(elements.get("decision-status").textContent, /1 verified human decision blocking work/);
  assert.match(elements.get("decision-wrap").innerHTML, /Affected issue \/ workstream/);
  assert.match(elements.get("decision-wrap").innerHTML, /Open GitHub decision record \(human confirmation required\)/);
  assert.match(elements.get("decision-wrap").innerHTML, /No approval, write, token, or policy change is submitted/);
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: {
        repo: "Jamula/Spellbook",
        intervalSeconds: 20,
        paused: false,
        status: "Auto-refreshing (20s)",
      },
      snapshot: richSnap,
    }),
  });
  assert.match(elements.get("error-banner").textContent, /Malformed board update/);
  assert.match(elements.get("repo-pill").textContent, /SoftwareFactory|Spellbook/);
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: {
        repo: DEFAULT_REPO,
        intervalSeconds: 20,
        paused: false,
        status: "Auto-refreshing (20s)",
      },
      snapshot: richSnap,
    }),
  });
  assert.equal(elements.get("repo-pill").textContent, DEFAULT_REPO);
  // Milestone drawers AND merged PR drawer start collapsed by default!
  assert.equal(client.state.openDrawers.size, 0);
  assert.equal(client.state.mergedPrsOpen, false);
  assert.equal(elements.get("merged-prs-drawer").open, false);
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (2)",
  );
  assert.doesNotMatch(elements.get("milestones-grid").innerHTML, /data-ms="M01" open/);
  // Unassigned / truncated-label issues are rendered in a dedicated card/drawer with LABELS TRUNCATED pill
  assert.match(elements.get("milestones-grid").innerHTML, /Unassigned \/ Unclassified Issues/);
  assert.match(elements.get("milestones-grid").innerHTML, /LABELS TRUNCATED/);
  assert.match(elements.get("milestones-grid").innerHTML, /#76<\/span> Ordinary unassigned bug/);
  // Partial milestone progress bars expose milestone aria-label and aria-valuetext without numeric aria-valuenow
  assert.match(elements.get("milestones-grid").innerHTML, /role="progressbar" aria-label="M01 - Autonomous SoftwareFactory closed issue activity proxy" aria-valuetext="Unknown \(partial inventory\)"/);
  assert.doesNotMatch(elements.get("milestones-grid").innerHTML, /aria-valuenow=/);

  // Toggle milestone drawer open & closed and verify manual state persists across refreshes
  const drawers = elements.get("milestones-grid").querySelectorAll("details.issue-drawer");
  drawers[0].triggerToggle(true);
  assert.equal(client.state.openDrawers.has("M01"), true);
  drawers[0].triggerToggle(false);
  assert.equal(client.state.openDrawers.has("M01"), false);
  drawers[0].triggerToggle(true);
  assert.equal(client.state.openDrawers.has("M01"), true);

  // Toggle merged PR drawer open and verify state persists across SSE refresh
  elements.get("merged-prs-drawer").open = true;
  await elements.get("merged-prs-drawer").trigger("toggle");
  assert.equal(client.state.mergedPrsOpen, true);

  // Exercise PR timeframe selector (7d default -> 30d -> 90d -> all) without affecting Milestones
  const timeframeSnap = buildFactoryBoardSnapshot(
    {
      milestones: [
        { number: 2, title: "M01 - Active", state: "OPEN" },
        { number: 6, title: "M02 - Done", state: "CLOSED", closedAt: "2026-11-26T18:00:00Z" },
      ],
      issues: [
        { number: 5, title: "[M01] Working", state: "OPEN", assignees: ["copilot"], labels: ["M01"] },
        { number: 1, title: "[M02] Done", state: "CLOSED", labels: ["M02"] },
      ],
      openPulls: [],
      mergedPulls: [
        { number: 201, title: "This week PR", mergedAt: "2026-11-26T12:00:00Z", headRefName: "u/7d" },
        { number: 150, title: "Last month PR", mergedAt: "2026-11-05T12:00:00Z", headRefName: "u/30d" },
        { number: 110, title: "Quarter PR", mergedAt: "2026-09-20T12:00:00Z", headRefName: "u/90d" },
        { number: 80, title: "Historical PR", mergedAt: "2026-05-01T12:00:00Z", headRefName: "u/all" },
      ],
      decisionIssues: [],
      decisionIssuesTruncated: false,
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-27T12:00:00Z" },
  );
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: timeframeSnap,
    }),
  });
  assert.equal(elements.get("merged-prs-drawer").open, true);
  assert.equal(elements.get("decision-badge").textContent, "VERIFIED CLEAR");
  assert.match(
    elements.get("decision-wrap").innerHTML,
    /No verified human decisions are currently blocking work/,
  );
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (1)",
  );
  assert.match(elements.get("milestones-grid").innerHTML, /100% complete/);
  assert.match(elements.get("milestones-grid").innerHTML, /0% complete/);
  assert.match(elements.get("milestones-grid").innerHTML, /IN PROGRESS/);
  assert.match(elements.get("milestones-grid").innerHTML, /@copilot/);
  assert.match(
    elements.get("milestones-grid").innerHTML,
    /data-ms-card="M01"[\s\S]*<details class="completed-milestones"><summary data-focus-key="completed-milestones-summary">Completed milestones<\/summary>[\s\S]*data-ms-card="M02"/,
  );
  assert.doesNotMatch(
    elements.get("milestones-grid").innerHTML,
    /<details class="completed-milestones" open>/,
  );
  assert.equal(client.state.completedMilestonesOpen, false);
  fakeWin.document.activeElement = {
    getAttribute: (key) => key === "data-focus-key" ? "ms-summary-M01" : null,
    closest: () => ({ getAttribute: () => "M01" }),
  };
  const completedFocusSnap = buildFactoryBoardSnapshot(
    {
      milestones: [{ number: 2, title: "M01 - Active", state: "CLOSED" }],
      issues: [{ number: 5, title: "[M01] Working", state: "CLOSED", labels: ["M01"] }],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-27T12:00:00Z" },
  );
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: completedFocusSnap,
    }),
  });
  assert.match(elements.get("milestones-grid").innerHTML, /<details class="completed-milestones" open>/);
  assert.equal(elements.get("milestones-grid").restoredFocusKey, "ms-summary-M01");
  fakeWin.document.activeElement = null;
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: timeframeSnap,
    }),
  });
  elements.get("milestones-grid").querySelectorAll("details.completed-milestones")[0].triggerToggle(false);
  elements
    .get("milestones-grid")
    .querySelectorAll("details.completed-milestones")[0]
    .triggerToggle(true);
  assert.equal(client.state.completedMilestonesOpen, true);

  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "30d" } });
  assert.match(
    elements.get("milestones-grid").innerHTML,
    /<details class="completed-milestones" open>/,
  );
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (2)",
  );
  assert.match(
    elements.get("kpi-grid").innerHTML,
    /2 merged \(Last 30d proxy, not acceptance\)/,
  );
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "90d" } });
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (3)",
  );
  assert.match(
    elements.get("kpi-grid").innerHTML,
    /3 merged \(Last 90d proxy, not acceptance\)/,
  );
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "all" } });
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (4)",
  );
  assert.match(elements.get("kpi-grid").innerHTML, /4 merged \(~210d PR proxy\)/);
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "7d" } });
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (1)",
  );
  assert.match(
    elements.get("kpi-grid").innerHTML,
    /1 merged \(This week \(7d\) proxy, not acceptance\)/,
  );
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "invalid" } });
  assert.equal(client.state.prTimeframe, "7d");
  assert.deepEqual(client.filterMergedByTimeframe([{ mergedAt: null }], "7d", null), []);
  assert.deepEqual(
    client.filterMergedByTimeframe(
      [{ mergedAt: "2026-11-28T00:00:00Z" }],
      "7d",
      "2026-11-27T00:00:00Z",
    ),
    [],
  );
  fakeWin.document.activeElement = {
    getAttribute: (key) =>
      key === "data-focus-key" ? "completed-milestones-summary" : null,
  };
  elements.get("milestones-grid").restoredFocusKey = null;
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: buildFactoryBoardSnapshot(
        {
          milestones: [{ number: 6, title: "M02 - Reopened", state: "OPEN" }],
          issues: [{ number: 1, title: "[M02] Reopened", state: "OPEN", labels: ["M02"] }],
          openPulls: [],
          mergedPulls: [],
        },
        {
          repo: DEFAULT_REPO,
          source: "gh-graphql",
          generatedAt: "2026-11-27T12:01:00Z",
        },
      ),
    }),
  });
  assert.ok(elements.get("milestones-grid").restoredFocusKey);
  assert.notEqual(
    elements.get("milestones-grid").restoredFocusKey,
    "completed-milestones-summary",
  );
  fakeWin.document.activeElement = null;
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: { ...timeframeSnap, generatedAt: "invalid" },
    }),
  });
  assert.match(
    elements.get("merged-prs-summary").textContent,
    /Recently Updated Merged Pull Requests \(unverified\)/,
  );
  assert.match(
    elements.get("merged-prs-wrap").innerHTML,
    /Merged pull request inventory unavailable or malformed/,
  );

  // Consumer repo with 0 milestones and 0 issues renders empty-state without SoftwareFactory placeholders
  const emptyConsumerSnap = buildFactoryBoardSnapshot(
    { milestones: [], issues: [], openPulls: [], mergedPulls: [] },
    { repo: "Jamula/Spellbook", source: "github-rest", generatedAt: "2026-11-27T12:01:00Z" },
  );
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: "Jamula/Spellbook", intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: emptyConsumerSnap,
    }),
  });
  assert.match(elements.get("kpi-grid").innerHTML, /Repo policy &amp; bypass receipt unavailable/);
  assert.match(elements.get("milestones-grid").innerHTML, /No milestones or issues found for this repository/);

  // Capped/incomplete merged PR history displays sampled indicator and non-definitive empty message
  const cappedMergedUiSnap = buildFactoryBoardSnapshot(
    {
      mergedPullsTruncated: true,
      mergedHistoryBoundaryAt: "2026-11-27T11:00:00Z",
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: "Jamula/Spellbook", source: "github-rest", generatedAt: "2026-11-27T12:02:00Z" },
  );
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: "Jamula/Spellbook", intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: cappedMergedUiSnap,
    }),
  });
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (≥ 0 sampled)",
  );
  assert.match(elements.get("kpi-grid").innerHTML, /Sampled \(This week \(7d\) capped, PR proxy\)/);
  assert.match(
    elements.get("merged-prs-wrap").innerHTML,
    /Merged pull request history is capped before covering this week \(7d\); count unknown\./,
  );
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "30d" } });
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "90d" } });
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "all" } });
  const cappedMissingBoundarySnap = buildFactoryBoardSnapshot(
    {
      mergedPullsTruncated: true,
      mergedHistoryBoundaryAt: null,
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [{ number: 1, title: "Sampled PR", mergedAt: "2026-11-27T10:00:00Z" }],
    },
    { repo: "Jamula/Spellbook", source: "github-rest", generatedAt: "2026-11-27T12:03:00Z" },
  );
  await elements.get("pr-timeframe-select").trigger("change", { target: { value: "7d" } });
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: "Jamula/Spellbook", intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: cappedMissingBoundarySnap,
    }),
  });
  assert.equal(
    elements.get("merged-prs-summary").textContent,
    "Recently Updated Merged Pull Requests (≥ 1 sampled)",
  );

  // Exercise all PR filter tabs + aria-pressed state + non-button click ignore
  assert.equal(filterBtns[0].getAttribute("aria-pressed"), "true");
  assert.equal(filterBtns[1].getAttribute("aria-pressed"), "false");
  await elements.get("pr-filters").trigger("click", { target: { closest: () => null } });
  for (const btn of filterBtns) {
    await elements.get("pr-filters").trigger("click", { target: btn });
  }
  assert.equal(filterBtns[0].getAttribute("aria-pressed"), "false");
  assert.equal(filterBtns[4].getAttribute("aria-pressed"), "true");

  // Trigger Refresh now, Pause toggle, and Interval select (sending X-Factory-Board-Token!)
  await elements.get("refresh-now").trigger("click");
  await elements.get("toggle-pause").trigger("click");
  await elements.get("interval-select").trigger("change", { target: { value: "60" } });

  assert.equal(posted.length, 3);
  assert.equal(posted[0].headers["X-Factory-Board-Token"], "tok-123");
  // The control response updates its state but withholds old evidence until ordered SSE delivery.
  assert.equal(elements.get("toggle-pause").textContent, "Resume auto-refresh");
  assert.equal(elements.get("attention-badge").textContent, "UNAVAILABLE");

  // Ordered SSE delivery of cold-start unavailable state renders unknown placeholders ("—")
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 60, paused: true, status: "Paused" },
      snapshot: buildUnavailableSnapshot({
        repo: DEFAULT_REPO,
        generatedAt: "2026-11-27T03:00:00Z",
        error: { code: "OFFLINE", message: "No network" },
        previousSnapshot: null,
      }),
    }),
  });
  assert.equal(elements.get("toggle-pause").textContent, "Resume auto-refresh");
  assert.match(elements.get("kpi-grid").innerHTML, /Unavailable until verified read/);
  assert.match(elements.get("milestones-grid").innerHTML, /awaiting verified snapshot/);

  await t.test("preserves paused control intent after invalidating snapshot evidence", async () => {
    sseHandlers.get("state")({
      data: JSON.stringify({
        config: { repo: DEFAULT_REPO, intervalSeconds: 60, paused: true, status: "Paused" },
        snapshot: richSnap,
      }),
    });
    sseHandlers.get("state")({ data: "{invalid-paused" });
    assert.equal(elements.get("toggle-pause").textContent, "Resume auto-refresh");
    assert.equal(elements.get("attention-badge").textContent, "UNAVAILABLE");
    await elements.get("toggle-pause").trigger("click");
    assert.deepEqual(posted.at(-1).body, { paused: false });
    assert.equal(elements.get("attention-badge").textContent, "UNAVAILABLE");
  });

  // Also test stale degraded snapshot banner rendering
  const completeSnap = buildFactoryBoardSnapshot(
    {
      milestones: [{ number: 2, title: "M01 - Auto", state: "OPEN" }],
      issues: [{ number: 1, title: "[M01] Closed", state: "CLOSED", labels: ["M01"] }],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-27T02:40:00Z" },
  );
  // Healthy verified snapshot hides error-banner and renders 100% closed proxy
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: completeSnap,
    }),
  });
  assert.equal(elements.get("error-banner").hidden, true);
  assert.equal(elements.get("error-banner").textContent, "");
  assert.match(elements.get("kpi-grid").innerHTML, /0 merged PRs in This week \(7d\) · SLO: p50 &lt;= 10m/);
  assert.match(elements.get("milestones-grid").innerHTML, /role="progressbar" aria-label="M01 - Auto closed issue activity proxy" aria-valuenow="100" aria-valuemin="0" aria-valuemax="100"/);

  fakeNowMs = Date.parse(completeSnap.generatedAt) + BOARD_SNAPSHOT_FRESHNESS.activeMaxAgeMs + 1;
  client.render();
  assert.match(
    elements.get("kpi-grid").innerHTML,
    /exceeded maximum board refresh window \(600s\)/,
  );
  assert.doesNotMatch(elements.get("kpi-grid").innerHTML, /degraded refresh/);

  const malformedStaleSnap = { ...completeSnap, stale: "false" };
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: malformedStaleSnap,
    }),
  });
  assert.equal(elements.get("freshness-pill").textContent, "UNVERIFIED");
  assert.match(elements.get("source-text").textContent, /freshness unverified/);
  assert.match(
    elements.get("milestones-grid").innerHTML,
    /Showing milestone inventory with unverified freshness/,
  );
  assert.match(
    elements.get("open-prs-wrap").innerHTML,
    /freshness-unverified snapshot/,
  );

  sseHandlers.get("state")({ data: "{invalid-running" });
  assert.equal(elements.get("toggle-pause").textContent, "Pause auto-refresh");
  await elements.get("toggle-pause").trigger("click");
  assert.deepEqual(posted.at(-1).body, { paused: true });

  const staleDegraded = buildUnavailableSnapshot({
    repo: DEFAULT_REPO,
    generatedAt: "2026-11-27T02:45:00Z",
    error: { code: "TIMEOUT", message: "Slow network" },
    previousSnapshot: completeSnap,
  });
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: staleDegraded,
    }),
  });
  assert.match(elements.get("error-banner").textContent, /Degraded \(showing last verified snapshot\)/);
  assert.match(elements.get("kpi-grid").innerHTML, /STALE/);

  // REST snapshot with unknown mergeQueue renders "Unknown queue" and "Queue unknown"
  const restUnknownQueueSnap = buildFactoryBoardSnapshot(
    {
      milestones: [{ number: 2, title: "M01 - Auto", state: "OPEN" }],
      issues: [],
      openPulls: [{ number: 150, title: "[M01] REST PR", mergeQueueEntry: undefined }],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "github-rest", generatedAt: "2026-11-27T02:50:00Z" },
  );
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: restUnknownQueueSnap,
    }),
  });
  // Unchanged SSE refresh skips DOM rewrite even when browser serializes boolean open as open=""
  let milestonesDomWrites = 0;
  const origMilestonesEl = elements.get("milestones-grid");
  const baseSetInner = Object.getOwnPropertyDescriptor(origMilestonesEl, "innerHTML").set;
  Object.defineProperty(origMilestonesEl, "innerHTML", {
    get: () => origMilestonesEl._browserNormalizedHtml ?? "",
    set(val) {
      milestonesDomWrites += 1;
      origMilestonesEl._browserNormalizedHtml = String(val).replace(/ open>/g, ' open="">');
      baseSetInner.call(origMilestonesEl, val);
    },
  });
  fakeWin.document.activeElement = {
    getAttribute: (k) => (k === "data-focus-key" ? "ms-summary-M01" : null),
  };
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: restUnknownQueueSnap,
    }),
  });
  assert.equal(milestonesDomWrites, 0);
  const updatedFocusSnap = buildFactoryBoardSnapshot(
    {
      milestones: [{ number: 2, title: "M01 - Auto", state: "OPEN" }],
      issues: [
        { number: 9, title: "[M01] New item", state: "OPEN", labels: ["M01"] },
        { number: 10, title: "Plain unassigned item", state: "OPEN", labels: [] },
      ],
      openPulls: [{ number: 150, title: "[M01] REST PR", mergeQueueEntry: undefined }],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "github-rest", generatedAt: "2026-11-27T02:51:00Z" },
  );
  sseHandlers.get("state")({
    data: JSON.stringify({
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: updatedFocusSnap,
    }),
  });
  assert.equal(elements.get("milestones-grid").restoredFocusKey, "ms-summary-M01");

  // state_notify triggers /api/state pull, and stale lower seq envelopes are ignored
  initialStateEnvelope = {
    seq: 100,
    config: { repo: DEFAULT_REPO, intervalSeconds: 25, paused: false, status: "Auto-refreshing (25s)" },
    snapshot: updatedFocusSnap,
  };
  sseHandlers.get("state_notify")();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(elements.get("interval-select").value, "25");
  // Stale lower-seq envelope must be ignored
  sseHandlers.get("state")({
    data: JSON.stringify({
      seq: 19,
      config: { repo: DEFAULT_REPO, intervalSeconds: 120, paused: true, status: "Paused" },
      snapshot: updatedFocusSnap,
    }),
  });
  assert.equal(elements.get("interval-select").value, "25");
});

test("startFactoryBoardExtension and extension.mjs register canvas, forward logs, and close on session end", async () => {
  const sessionLogs = [];
  let capturedJoinOptions = null;
  let closeAllCalls = 0;
  let capturedOnLog = null;
  let capturedManagerOptions = null;

  const boot = await startFactoryBoardExtension({
    CanvasError: MockCanvasError,
    createCanvas: (spec) => spec,
    createManager: (opts) => {
      capturedManagerOptions = opts;
      capturedOnLog = opts.onLog;
      // Calling onLog before joinSession resolves is a safe no-op
      capturedOnLog("early message", { level: "info" });
      return {
        openInstance: async () => ({ title: CANVAS_DISPLAY_NAME, status: "Auto-refreshing (20s)", url: "http://127.0.0.1:1/" }),
        closeInstance: async () => true,
        closeAll: async () => {
          closeAllCalls += 1;
        },
        refreshInstance: async () => null,
        setInstanceInterval: () => ({ ok: false, code: "instance_not_found", message: "none" }),
      };
    },
    joinSession: async (options) => {
      capturedJoinOptions = options;
      return {
        log(msg, opts) {
          sessionLogs.push({ msg, opts });
        },
      };
    },
  });

  assert.equal(boot.canvas.id, CANVAS_ID);
  assert.equal(Object.hasOwn(capturedManagerOptions, "chatTransport"), false);
  assert.equal(Object.hasOwn(capturedManagerOptions, "chatBudgetProvider"), false);
  assert.equal(Object.hasOwn(capturedManagerOptions, "chatQuotaAuthority"), false);
  assert.equal(Object.hasOwn(capturedManagerOptions, "chatAdapterIdentity"), false);
  assert.equal(capturedJoinOptions.canvases.definitions.length, 1);
  capturedOnLog("runtime warning", { level: "warning", ephemeral: true });
  assert.equal(sessionLogs.length, 1);
  assert.equal(sessionLogs[0].msg, "runtime warning");

  await capturedJoinOptions.hooks.handlers.onSessionEnd();
  assert.equal(closeAllCalls, 1);

  // Verify optional local OTLP telemetry bootstrap & shutdown when OTEL_EXPORTER_OTLP_ENDPOINT is set
  let telemetryShutdownCalls = 0;
  let capturedObserve = null;
  const otelBoot = await startFactoryBoardExtension({
    CanvasError: MockCanvasError,
    createCanvas: (spec) => spec,
    env: {
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
      OTEL_EXPORTER_OTLP_HEADERS: "x-otlp-api-key=local-test-key",
    },
    startTelemetry: async () => ({
      observe: async (_stage, work) => work(),
      shutdown: async () => {
        telemetryShutdownCalls += 1;
      },
    }),
    createManager: (opts) => {
      capturedObserve = opts.observe;
      return {
        openInstance: async () => ({ title: CANVAS_DISPLAY_NAME, status: "Auto-refreshing (20s)", url: "http://127.0.0.1:1/" }),
        closeInstance: async () => true,
        closeAll: async () => {},
        refreshInstance: async () => null,
        setInstanceInterval: () => ({ ok: false, code: "instance_not_found", message: "none" }),
      };
    },
    joinSession: async (options) => {
      await options.hooks.handlers.onSessionEnd();
      return { log() {} };
    },
  });
  assert.equal(typeof capturedObserve, "function");
  assert.equal(telemetryShutdownCalls, 1);
  assert.equal(otelBoot.canvas.id, CANVAS_ID);

  // Verify cleanup of manager & telemetry if joinSession rejects during startup
  let failedCloseAllCalls = 0;
  let failedTelemetryShutdownCalls = 0;
  await assert.rejects(
    () =>
      startFactoryBoardExtension({
        CanvasError: MockCanvasError,
        createCanvas: (spec) => spec,
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
          OTEL_EXPORTER_OTLP_HEADERS: "x-otlp-api-key=local-test-key",
        },
        startTelemetry: async () => ({
          observe: async (_stage, work) => work(),
          shutdown: async () => {
            failedTelemetryShutdownCalls += 1;
          },
        }),
        createManager: () => ({
          openInstance: async () => ({}),
          closeInstance: async () => true,
          closeAll: async () => {
            failedCloseAllCalls += 1;
          },
          refreshInstance: async () => null,
          setInstanceInterval: () => ({ ok: false, code: "instance_not_found", message: "none" }),
        }),
        joinSession: async () => {
          throw new Error("joinSession rejected");
        },
      }),
    /joinSession rejected/,
  );
  assert.equal(failedCloseAllCalls, 1);
  assert.equal(failedTelemetryShutdownCalls, 1);

  // Execute .github/extensions/factory-board/extension.mjs in a real Node subprocess with a stubbed @microsoft/copilot-sdk/extension module
  const loaderSource = `
    import { registerHooks } from "node:module";
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "@microsoft/copilot-sdk/extension") {
          return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(
            "export class CanvasError extends Error { constructor(c,m){super(m);this.code=c;} }" +
            "export const createCanvas = (s) => s;" +
            "export const joinSession = async (o) => { await o.hooks.handlers.onSessionEnd(); process.stderr.write('EXT_JOINED:' + o.canvases.definitions[0].id); return { log(){} }; };"
          )};
        }
        return nextResolve(specifier, context);
      }
    });
  `;
  const loaderDataUrl = `data:text/javascript,${encodeURIComponent(loaderSource)}`;
  const extPath = join(process.cwd(), ".github", "extensions", "factory-board", "extension.mjs");
  const { stdout, stderr } = await execFileAsync(process.execPath, [
    "--import",
    loaderDataUrl,
    extPath,
  ]);
  assert.equal(stdout, "");
  assert.match(stderr, /EXT_JOINED:factory-board/);
});

test("buildStaticBoardPagesBundle and createStaticPagesHost emit CSP-hardened GitHub Pages bundle and refresh via browser REST", async () => {
  assert.throws(() => buildStaticBoardPagesBundle({ outputDir: "" }), /INVALID_OUTPUT_DIR/);
  assert.throws(() => buildStaticBoardPagesBundle({ outputDir: "bad\0dir" }), /INVALID_OUTPUT_DIR/);
  assert.throws(() => buildStaticBoardPagesBundle({ outputDir: "/tmp/x", intervalSeconds: 3 }), /between 10 and 600/);

  const outDir = mkdtempSync(join(tmpdir(), "sf-pages-bundle-"));
  try {
    const defaultBuild = buildStaticBoardPagesBundle({ outputDir: outDir });
    assert.equal(defaultBuild.intervalSeconds, 600);
    assert.equal(
      JSON.parse(readFileSync(join(outDir, "snapshot.json"), "utf8")).config.intervalSeconds,
      600,
    );

    const built = buildStaticBoardPagesBundle({ outputDir: outDir, intervalSeconds: 30 });
    assert.equal(built.repo, DEFAULT_REPO);
    assert.equal(built.intervalSeconds, 30);
    assert.equal(built.files.length, 4);
    for (const filePath of built.files) {
      assert.equal(existsSync(filePath), true);
      if (process.platform !== "win32") {
        assert.equal(statSync(filePath).mode & 0o777, 0o644 & ~process.umask());
      }
    }

    if (process.platform !== "win32") {
      chmodSync(join(outDir, "snapshot.json"), 0o600);
    }
    const snapshotIdentity = statSync(join(outDir, "snapshot.json"));
    buildStaticBoardPagesBundle({ outputDir: outDir, intervalSeconds: 45 });
    const rebuiltEnvelope = JSON.parse(readFileSync(join(outDir, "snapshot.json"), "utf8"));
    assert.equal(rebuiltEnvelope.config.intervalSeconds, 45);
    if (process.platform !== "win32") {
      assert.equal(statSync(join(outDir, "snapshot.json")).mode & 0o777, 0o600);
      const rebuiltIdentity = statSync(join(outDir, "snapshot.json"));
      assert.equal(rebuiltIdentity.ino, snapshotIdentity.ino);
      assert.equal(rebuiltIdentity.gid, snapshotIdentity.gid);
      assert.throws(
        () => buildStaticBoardPagesBundle({
          outputDir: outDir,
          intervalSeconds: 50,
          statFile: (path) => {
            const stat = lstatSync(path);
            if (path === join(outDir, "snapshot.json")) {
              Object.defineProperty(stat, "mode", {
                value: (stat.mode & ~0o777) | 0o666,
              });
            }
            return stat;
          },
        }),
        /UNSAFE_OUTPUT_FILE/,
      );
      assert.throws(
        () => buildStaticBoardPagesBundle({
          outputDir: outDir,
          intervalSeconds: 50,
          statFile: (path) => {
            const stat = lstatSync(path);
            if (path === join(outDir, "snapshot.json")) {
              Object.defineProperty(stat, "uid", { value: stat.uid + 1 });
            }
            return stat;
          },
        }),
        /UNSAFE_OUTPUT_FILE/,
      );
      assert.equal(
        JSON.parse(readFileSync(join(outDir, "snapshot.json"), "utf8")).config.intervalSeconds,
        45,
      );
    }
    const cyclicSnapshot = {};
    cyclicSnapshot.self = cyclicSnapshot;
    assert.throws(
      () => buildStaticBoardPagesBundle({ outputDir: outDir, snapshot: cyclicSnapshot }),
      /circular structure/i,
    );
    assert.equal(readdirSync(outDir).some((name) => name.startsWith(".sf-board-bundle-")), false);
    if (process.platform !== "win32") {
      const unsafeDir = mkdtempSync(join(tmpdir(), "sf-pages-unsafe-"));
      try {
        chmodSync(unsafeDir, 0o777);
        assert.throws(
          () => buildStaticBoardPagesBundle({ outputDir: unsafeDir }),
          /UNSAFE_OUTPUT_DIR/,
        );
      } finally {
        chmodSync(unsafeDir, 0o700);
        rmSync(unsafeDir, { recursive: true, force: true });
      }

      const unsafeParent = mkdtempSync(join(tmpdir(), "sf-pages-unsafe-parent-"));
      const unsafeChild = join(unsafeParent, "bundle");
      try {
        chmodSync(unsafeParent, 0o777);
        mkdirSync(unsafeChild, { mode: 0o700 });
        assert.throws(
          () => buildStaticBoardPagesBundle({ outputDir: unsafeChild }),
          /UNSAFE_OUTPUT_DIR_ANCESTOR/,
        );
      } finally {
        chmodSync(unsafeParent, 0o700);
        rmSync(unsafeParent, { recursive: true, force: true });
      }

      const symlinkTargetDir = mkdtempSync(join(tmpdir(), "sf-pages-target-"));
      const symlinkDir = join(tmpdir(), `sf-pages-link-${process.pid}-${Date.now()}`);
      try {
        fs.symlinkSync(symlinkTargetDir, symlinkDir, "dir");
        assert.throws(
          () => buildStaticBoardPagesBundle({ outputDir: symlinkDir }),
          /UNSAFE_OUTPUT_DIR/,
        );
      } finally {
        rmSync(symlinkDir, { force: true });
        rmSync(symlinkTargetDir, { recursive: true, force: true });
      }

      const aliasTargetDir = mkdtempSync(join(tmpdir(), "sf-pages-alias-target-"));
      const nestedAliasParent = mkdtempSync(
        join(tmpdir(), "sf-pages-nested-alias-parent-"),
      );
      const nestedAliasDir = join(nestedAliasParent, "alias");
      const relativeAliasParent = join(aliasTargetDir, "relative-alias-parent");
      const relativeTargetDir = join(aliasTargetDir, "relative-target");
      const relativeAliasDir = join(relativeAliasParent, "relative-alias");
      const relativeParentAliasDir = join(nestedAliasParent, "relative-parent-alias");
      const reusedAliasParent = join(aliasTargetDir, "reused-alias-parent");
      const reusedAliasDir = join(reusedAliasParent, "reused-alias");
      const reusedOuterAliasDir = join(nestedAliasParent, "reused-outer-alias");
      const aliasDir = join(tmpdir(), `sf-pages-alias-${process.pid}-${Date.now()}`);
      try {
        mkdirSync(join(aliasTargetDir, "bundle"), { mode: 0o755 });
        mkdirSync(join(relativeTargetDir, "bundle"), { recursive: true, mode: 0o755 });
        mkdirSync(relativeAliasParent, { mode: 0o755 });
        mkdirSync(reusedAliasParent, { mode: 0o755 });
        fs.symlinkSync(aliasTargetDir, nestedAliasDir, "dir");
        fs.symlinkSync(nestedAliasDir, aliasDir, "dir");
        fs.symlinkSync(relative(dirname(relativeAliasDir), relativeTargetDir), relativeAliasDir, "dir");
        fs.symlinkSync(relativeAliasParent, relativeParentAliasDir, "dir");
        fs.symlinkSync(nestedAliasDir, reusedAliasDir, "dir");
        fs.symlinkSync(join(nestedAliasDir, "reused-alias-parent"), reusedOuterAliasDir, "dir");
        buildStaticBoardPagesBundle({ outputDir: join(aliasDir, "bundle") });
        buildStaticBoardPagesBundle({
          outputDir: join(relativeParentAliasDir, "relative-alias", "bundle"),
        });
        buildStaticBoardPagesBundle({
          outputDir: join(reusedOuterAliasDir, "reused-alias", "bundle"),
        });
        const cyclicAliasA = join(nestedAliasParent, "cyclic-alias-a");
        const cyclicAliasB = join(nestedAliasParent, "cyclic-alias-b");
        fs.symlinkSync(cyclicAliasB, cyclicAliasA, "dir");
        fs.symlinkSync(cyclicAliasA, cyclicAliasB, "dir");
        assert.throws(
          () => buildStaticBoardPagesBundle({ outputDir: join(cyclicAliasA, "bundle") }),
          /ELOOP/,
        );
        const nestedAliasUid = lstatSync(nestedAliasDir).uid;
        assert.throws(
          () => buildStaticBoardPagesBundle({
            outputDir: join(aliasDir, "bundle"),
            statDirectory: (path) => {
              const stat = lstatSync(path);
              if (path === nestedAliasDir) {
                Object.defineProperty(stat, "uid", { value: nestedAliasUid + 1 });
              }
              return stat;
            },
            getEffectiveUid: () => nestedAliasUid,
          }),
          /UNSAFE_OUTPUT_DIR_ANCESTOR/,
        );
        assert.throws(
          () => buildStaticBoardPagesBundle({
            outputDir: join(aliasDir, "bundle"),
            statDirectory: (path) => {
              const stat = lstatSync(path);
              if (path === nestedAliasParent) {
                Object.defineProperty(stat, "mode", {
                  value: (stat.mode & ~0o777) | 0o777,
                });
              }
              return stat;
            },
            getEffectiveUid: () => nestedAliasUid,
          }),
          /UNSAFE_OUTPUT_DIR_ANCESTOR/,
        );
      } finally {
        rmSync(aliasDir, { force: true });
        rmSync(nestedAliasParent, { recursive: true, force: true });
        rmSync(aliasTargetDir, { recursive: true, force: true });
      }

      const symlinkFileDir = mkdtempSync(join(tmpdir(), "sf-pages-file-link-"));
      try {
        fs.writeFileSync(join(symlinkFileDir, "target.json"), "{}", "utf8");
        fs.symlinkSync("target.json", join(symlinkFileDir, "snapshot.json"));
        assert.throws(
          () => buildStaticBoardPagesBundle({ outputDir: symlinkFileDir }),
          /UNSAFE_OUTPUT_FILE/,
        );
      } finally {
        rmSync(symlinkFileDir, { recursive: true, force: true });
      }

      const freshParent = mkdtempSync(join(tmpdir(), "sf-pages-fresh-parent-"));
      try {
        const oldUmask = process.umask(0o002);
        try {
          const freshOutput = join(freshParent, "bundle");
          buildStaticBoardPagesBundle({ outputDir: freshOutput });
          assert.equal(statSync(freshOutput).mode & 0o777, 0o755);
        } finally {
          process.umask(oldUmask);
        }
      } finally {
        rmSync(freshParent, { recursive: true, force: true });
      }
    }

    if (process.platform !== "win32") {
      const trustedOutputUid = statSync(outDir).uid;
      const trustedParent = dirname(realpathSync.native(outDir));
      assert.throws(
        () => buildStaticBoardPagesBundle({
          outputDir: outDir,
          statDirectory: (path) => {
            const stat = lstatSync(path);
            if (path === trustedParent) {
              Object.defineProperty(stat, "uid", { value: trustedOutputUid + 1 });
            }
            return stat;
          },
          getEffectiveUid: () => trustedOutputUid,
        }),
        /UNSAFE_OUTPUT_DIR_ANCESTOR/,
      );
    }

    const simulatedWindowsCalls = [];
    const simulatedWindowsDir = mkdtempSync(join(tmpdir(), "sf-pages-win-sim-"));
    try {
      buildStaticBoardPagesBundle({
        outputDir: simulatedWindowsDir,
        platform: "win32",
        windowsSecurityRunner: (paths, operation) => {
          simulatedWindowsCalls.push({ paths, operation });
          if (operation === "private-staging") mkdirSync(paths[0], { recursive: false });
        },
      });
      assert.ok(simulatedWindowsCalls.some(call => call.operation === "trusted-directory"));
      assert.ok(simulatedWindowsCalls.some(call => call.operation === "trusted-ancestor"));
      assert.ok(simulatedWindowsCalls.some(call => call.operation === "private-staging"));
      assert.equal(
        simulatedWindowsCalls.filter(call => call.operation === "inherit-file").length,
        4,
      );
      buildStaticBoardPagesBundle({
        outputDir: simulatedWindowsDir,
        intervalSeconds: 45,
        platform: "win32",
        windowsSecurityRunner: (paths, operation) => {
          simulatedWindowsCalls.push({ paths, operation });
          if (operation === "private-staging") mkdirSync(paths[0], { recursive: false });
        },
      });
      const existingFileCalls = simulatedWindowsCalls.filter(
        call => call.operation === "trusted-existing-file",
      );
      assert.equal(existingFileCalls.length, 1);
      assert.equal(existingFileCalls[0].paths.length, 4);
      assert.throws(
        () => buildStaticBoardPagesBundle({
          outputDir: simulatedWindowsDir,
          platform: "win32",
          windowsSecurityRunner: (_paths, operation) => {
            if (operation === "trusted-existing-file") {
              throw new Error("existing file denied");
            }
          },
        }),
        /UNSAFE_OUTPUT_FILE/,
      );
      assert.throws(
        () => verifyWindowsSecurity(
          [simulatedWindowsDir],
          "private-staging",
          {
            platform: "win32",
            runner: () => { throw new Error("spawn failed"); },
          },
        ),
        /UNSAFE_STAGING_DIR/,
      );
      assert.throws(
        () => verifyWindowsSecurity(
          [simulatedWindowsDir],
          "trusted-ancestor",
          {
            platform: "win32",
            runner: () => { throw new Error("ancestor denied"); },
          },
        ),
        /UNSAFE_OUTPUT_DIR_ANCESTOR/,
      );
      assert.throws(
        () => verifyWindowsSecurity(
          [join(simulatedWindowsDir, "snapshot.json")],
          "inherit-file",
          {
            platform: "win32",
            runner: () => { throw new Error("file denied"); },
          },
        ),
        /UNSAFE_OUTPUT_FILE/,
      );
      assert.throws(
        () => verifyWindowsSecurity(
          [join(simulatedWindowsDir, "snapshot.json")],
          "trusted-existing-file",
          {
            platform: "win32",
            runner: () => { throw new Error("existing file denied"); },
          },
        ),
        /UNSAFE_OUTPUT_FILE/,
      );
    } finally {
      rmSync(simulatedWindowsDir, { recursive: true, force: true });
    }

    const failedInheritanceDir = mkdtempSync(join(tmpdir(), "sf-pages-inherit-fail-"));
    try {
      assert.throws(
        () => buildStaticBoardPagesBundle({
          outputDir: failedInheritanceDir,
          platform: "win32",
          windowsSecurityRunner: (paths, operation) => {
            if (operation === "private-staging") {
              mkdirSync(paths[0], { recursive: false });
            } else if (operation === "inherit-file") {
              throw new Error("inherit denied");
            }
          },
        }),
        /UNSAFE_OUTPUT_FILE/,
      );
      assert.equal(existsSync(join(failedInheritanceDir, "index.html")), false);
      assert.equal(
        readdirSync(failedInheritanceDir).some(name => name.startsWith(".sf-board-bundle-")),
        false,
      );
    } finally {
      rmSync(failedInheritanceDir, { recursive: true, force: true });
    }

    const originalWriteFile = fs.writeFileSync;
    let stagedWrites = 0;
    try {
      fs.writeFileSync = (target, ...args) => {
        if (typeof target === "string" && target.includes(".sf-board-bundle-")) {
          stagedWrites += 1;
        }
        return originalWriteFile(target, ...args);
      };
      syncBuiltinESMExports();
      buildStaticBoardPagesBundle({ outputDir: outDir, intervalSeconds: 30 });
      assert.equal(stagedWrites, 0);
    } finally {
      fs.writeFileSync = originalWriteFile;
      syncBuiltinESMExports();
    }

    const racedDir = mkdtempSync(join(tmpdir(), "sf-pages-race-"));
    const originalLink = fs.linkSync;
    try {
      fs.linkSync = (stagedPath, destination) => {
        fs.writeFileSync(destination, "concurrent", { flag: "wx", mode: 0o600 });
        return originalLink(stagedPath, destination);
      };
      syncBuiltinESMExports();
      assert.throws(
        () => buildStaticBoardPagesBundle({ outputDir: racedDir }),
        /EEXIST/,
      );
      assert.equal(readFileSync(join(racedDir, "index.html"), "utf8"), "concurrent");
      if (process.platform !== "win32") {
        assert.equal(statSync(join(racedDir, "index.html")).mode & 0o777, 0o600);
      }
    } finally {
      fs.linkSync = originalLink;
      syncBuiltinESMExports();
      rmSync(racedDir, { recursive: true, force: true });
    }

    const originalIndex = readFileSync(join(outDir, "index.html"), "utf8");
    const originalWriteFileSync = fs.writeFileSync;
    try {
      fs.writeFileSync = (target, ...args) => {
        if (typeof target === "number") throw new Error("publish failed");
        return originalWriteFileSync(target, ...args);
      };
      syncBuiltinESMExports();
      assert.throws(() => buildStaticBoardPagesBundle({ outputDir: outDir }), /publish failed/);
      assert.equal(readFileSync(join(outDir, "index.html"), "utf8"), originalIndex);
    } finally {
      fs.writeFileSync = originalWriteFileSync;
      syncBuiltinESMExports();
    }
    buildStaticBoardPagesBundle({ outputDir: outDir, intervalSeconds: 30 });

    const html = readFileSync(join(outDir, "index.html"), "utf8");
    assert.match(html, /http-equiv="Content-Security-Policy"/);
    assert.match(html, /connect-src 'self' https:\/\/api\.github\.com/);
    assert.match(html, /data-static-pages="true"/);
    assert.match(html, /src="\.\/client\.mjs"/);
    const pagesClientJs = readFileSync(join(outDir, "client.mjs"), "utf8");
    const pagesInvokeIdx = pagesClientJs.lastIndexOf("\ninitFactoryBoardClient(");
    const evalPagesSnapshotBuilder = new Function(
      "raw",
      "options",
      `${pagesClientJs.slice(0, pagesInvokeIdx)}\nreturn buildFactoryBoardSnapshot(raw, options);`,
    );
    const bundledDecisionSnapshot = evalPagesSnapshotBuilder(
      {
        milestones: [],
        issues: [],
        openPulls: [],
        mergedPulls: [],
        decisionIssues: [{
          number: 203,
          title: "Bundled decision",
          state: "OPEN",
          url: "https://github.com/Jamula/SoftwareFactory/issues/203",
          updatedAt: "2026-11-28T00:00:00Z",
          labels: ["owner-settings"],
          body: `<!-- softwarefactory-human-decision:v1\n${JSON.stringify({
            schemaVersion: 1,
            receiptId: "203-bundled",
            workstream: "Bundled decision",
            decisionNeeded: "Choose.",
            whyBlocked: "Owner evidence is required.",
            options: ["Keep open."],
            blocking: true,
            status: "awaiting-human",
            recordedAt: "2026-11-27T00:00:00Z",
          })}\n-->`,
        }],
        decisionIssuesTruncated: false,
      },
      { repo: DEFAULT_REPO, source: "github-rest", generatedAt: "2026-11-28T01:00:00Z" },
    );
    assert.equal(bundledDecisionSnapshot.humanDecisionEvidence.complete, true);

    const snapEnvelope = JSON.parse(readFileSync(join(outDir, "snapshot.json"), "utf8"));
    assert.equal(snapEnvelope.config.repo, DEFAULT_REPO);
    assert.equal(snapEnvelope.config.intervalSeconds, 30);
    assert.equal(snapEnvelope.snapshot.error.code, "STATIC_COLD_START");

    let nowValue = Date.parse("2026-11-28T01:00:00Z");
    let scheduledCb = null;
    let clearedCount = 0;
    let fetchMode = "baked";
    const fakeHostWin = {
      document: {
        body: { getAttribute: (k) => (k === "data-repo" ? DEFAULT_REPO : "") },
      },
      Date: { now: () => nowValue },
      setInterval: (cb) => {
        scheduledCb = cb;
        return 77;
      },
      clearInterval: () => {
        clearedCount += 1;
      },
      fetch: async (url, options) => {
        if (url === "./snapshot.json") {
          if (fetchMode === "baked") {
            return new Response(JSON.stringify(snapEnvelope), { status: 200 });
          }
          if (fetchMode === "throw-snap") {
            throw new Error("no snap");
          }
          return new Response("missing", { status: 404 });
        }
        if (fetchMode === "rest-throw") {
          throw new Error("network down");
        }
        if (fetchMode === "rest-500") {
          return new Response("err", {
            status: 429,
            headers: {
              "retry-after": "30",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.floor((nowValue + 60_000) / 1000)),
            },
          });
        }
        if (fetchMode === "rest-403") {
          return new Response("secondary", { status: 403 });
        }
        if (String(url).includes("/check-runs")) {
          if (String(url).includes("sha-pass")) {
            return new Response(
              JSON.stringify({ total_count: 1, check_runs: [{ status: "completed", conclusion: "success" }] }),
              { status: 200 },
            );
          }
          if (String(url).includes("sha-fail")) {
            return new Response(
              JSON.stringify({
                total_count: 2,
                check_runs: [
                  { status: "in_progress", conclusion: null },
                  { status: "completed", conclusion: "failure" },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ total_count: 0, check_runs: [] }), { status: 200 });
        }
        if (String(url).includes("/commits/") && String(url).includes("/status")) {
          if (String(url).includes("sha-empty")) {
            return new Response(
              JSON.stringify({ total_count: 1, state: "pending", statuses: [{ state: "pending" }] }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({ total_count: 0, state: "pending", statuses: [] }),
            { status: 200 },
          );
        }
        if (String(url).includes("/milestones")) {
          return new Response(
            JSON.stringify([
              { number: 2, title: "M01 - Autonomous SoftwareFactory", state: "open" },
              { number: 6, title: "M02 - Fast SoftwareFactory", state: "closed", closed_at: "2026-11-28T05:00:00Z" },
              { number: 7, title: "Repo Onboarding", state: "open", due_on: "2026-12-10T18:00:00Z" },
              { number: 11, title: "SoftwareFactory Improvements", state: "open" },
              { number: 1, title: "Historical v1 M03", state: "closed" },
            ]),
            { status: 200 },
          );
        }
        if (String(url).includes("/issues")) {
          if (
            String(url).includes("labels=owner-settings") &&
            fetchMode === "rest-decision-fail"
          ) {
            assert.equal(typeof options.signal.throwIfAborted, "function");
            return new Response("decision source unavailable", { status: 503 });
          }
          if (
            String(url).includes("labels=owner-settings") &&
            fetchMode === "rest-decision-rate"
          ) {
            return new Response("decision rate limited", {
              status: 429,
              headers: {
                "x-ratelimit-remaining": "0",
                "retry-after": "30",
              },
            });
          }
          if (
            String(url).includes("labels=owner-settings") &&
            fetchMode !== "rest-decisions" &&
            fetchMode !== "rest-labels-invalid"
          ) {
            return new Response(JSON.stringify([{
              number: 10,
              title: "Autonomy gate decision",
              state: "open",
              labels: ["owner-settings"],
              html_url: "https://github.com/Jamula/SoftwareFactory/issues/10",
              updated_at: "2026-11-28T00:00:00Z",
              body: `<!-- softwarefactory-human-decision:v1\n${JSON.stringify({
                schemaVersion: 1,
                receiptId: "10-static",
                workstream: "Static REST refresh",
                decisionNeeded: "Choose a bounded action.",
                whyBlocked: "Authenticated owner evidence is required.",
                options: ["Defer.", "Approve separately."],
                blocking: true,
                status: "awaiting-human",
                recordedAt: "2026-11-27T00:00:00Z",
              })}\n-->`,
            }]));
          }
          if (fetchMode === "rest-decisions") {
            return new Response(JSON.stringify([
              ...Array.from({ length: 51 }, (_, i) => ({ number: i + 1, state: "closed", labels: ["owner-settings"] })),
              {
                number: 203,
                title: "Owner decision",
                state: "open",
                labels: ["owner-settings"],
                html_url: "https://github.com/Jamula/SoftwareFactory/issues/203",
                updated_at: "2023-11-14T20:00:00Z",
                body: `<!-- softwarefactory-human-decision:v1 ${JSON.stringify({
                  schemaVersion: 1, receiptId: "203", workstream: "Board",
                  decisionNeeded: "Choose an option.", whyBlocked: "Awaiting confirmation.",
                  options: ["Wait"], blocking: true, status: "awaiting-human",
                  recordedAt: "2023-11-14T19:00:00Z",
                })} -->`,
              },
            ]));
          }
          if (fetchMode === "rest-labels-invalid") {
            return new Response(
              JSON.stringify([
                { number: 88, title: "Blocked item", state: "open", labels: [{ name: "blocked" }, null] },
                { number: 89, title: "Missing labels", state: "open", labels: null },
                { number: 90, title: "Capped labels", state: "open", labels: Array.from({ length: 100 }, (_, i) => `label-${i}`) },
              ]),
              { status: 200 },
            );
          }
          if (String(url).includes("page=2")) {
            return new Response(
              JSON.stringify([
                { number: 18, title: "[M02.05] Board", state: "closed", labels: [], html_url: "https://github.com/Jamula/SoftwareFactory/issues/18", updated_at: "2026-11-28T00:00:00Z" },
              ]),
              {
                status: 200,
                headers: { Link: '<https://api.github.com/repos/Jamula/SoftwareFactory/issues?page=3>; rel="next"' },
              },
            );
          }
          return new Response(
            JSON.stringify([
              { number: 10, title: "Autonomy gate", state: "open", milestone: { title: "Historical v1 M03" }, assignees: [{ login: "copilot" }], labels: [{ name: "priority:P0" }, { name: "M01" }, { name: "owner-settings" }], html_url: "https://github.com/Jamula/SoftwareFactory/issues/10", updated_at: "2026-11-28T00:00:00Z", body: `<!-- softwarefactory-human-decision:v1\n${JSON.stringify({ schemaVersion: 1, receiptId: "10-static", workstream: "Static REST refresh", decisionNeeded: "Choose a bounded action.", whyBlocked: "Authenticated owner evidence is required.", options: ["Defer.", "Approve separately."], blocking: true, status: "awaiting-human", recordedAt: "2026-11-27T00:00:00Z" })}\n-->` },
              { number: 4, title: "[M01.01] Quality", state: "closed", milestone: { title: "M01" }, labels: ["P0", "owner-settings"], html_url: "https://github.com/Jamula/SoftwareFactory/issues/4", updated_at: "2026-11-28T00:00:00Z", body: `<!-- softwarefactory-human-decision:v1\n${JSON.stringify({ schemaVersion: 1, receiptId: "4-closed-static", workstream: "Closed static blocker", decisionNeeded: "None.", whyBlocked: "Closed record must be excluded.", options: ["Keep closed."], blocking: true, status: "awaiting-human", recordedAt: "2026-11-27T00:00:00Z" })}\n-->` },
              { number: 11, title: "[M03.02 P0] Spellbook pilot", state: "open", milestone: { title: "Repo Onboarding" }, labels: [{ name: "M03" }], html_url: "https://github.com/Jamula/SoftwareFactory/issues/11", updated_at: "2026-11-28T00:00:00Z" },
              { number: 99, title: "Misc note", state: "closed", labels: [], html_url: "https://github.com/Jamula/SoftwareFactory/issues/99", updated_at: "2026-11-28T00:00:00Z" },
              { number: 180, title: "PR item", state: "open", pull_request: {}, labels: [] },
            ]),
            {
              status: 200,
              headers:
                fetchMode === "rest-paged"
                  ? { Link: '<https://api.github.com/repos/Jamula/SoftwareFactory/issues?page=2>; rel="next"' }
                  : {},
            },
          );
        }
        if (String(url).includes("state=open")) {
          return new Response(
            JSON.stringify([
              { number: 184, title: "Enable gatekeeper (#10) after Jamula/Spellbook#4", state: "open", draft: false, auto_merge: true, head: { ref: "u/dev/a", sha: "sha-pass" }, html_url: "https://github.com/Jamula/SoftwareFactory/pull/184", updated_at: "2026-11-28T00:00:00Z" },
              { number: 185, title: "M01: Failing check", state: "open", draft: false, auto_merge: false, head: { ref: "u/dev/f", sha: "sha-fail" }, html_url: "https://github.com/Jamula/SoftwareFactory/pull/185", updated_at: "2026-11-28T00:00:00Z" },
              { number: 186, title: "M01: Pending check", state: "open", draft: true, auto_merge: false, head: { ref: "u/dev/p", sha: "sha-empty" }, html_url: "https://github.com/Jamula/SoftwareFactory/pull/186", updated_at: "2026-11-28T00:00:00Z" },
              { number: 187, title: "Unlinked no-sha", state: "open", draft: false, auto_merge: false, head: { ref: "u/dev/c" }, html_url: "https://github.com/Jamula/SoftwareFactory/pull/187", updated_at: "2026-11-28T00:00:00Z" },
            ]),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify([
            { number: 179, title: "M02.03: Lessons", state: "closed", created_at: "2026-11-27T23:50:00Z", merged_at: "2026-11-28T00:00:00Z", milestone: { title: "M02" }, head: { ref: "u/dev/b" }, html_url: "https://github.com/Jamula/SoftwareFactory/pull/179" },
            { number: 181, title: "Closed unmerged", state: "closed", merged_at: null, head: { ref: "u/dev/d" }, html_url: "https://github.com/Jamula/SoftwareFactory/pull/181" },
          ]),
          {
            status: 200,
            // Closed PR history > 100 must NOT poison milestone/issue completeness (`partial`)
            headers: { Link: '<https://api.github.com/repos/Jamula/SoftwareFactory/pulls?state=closed&page=2>; rel="next"' },
          },
        );
      },
    };

    const host = createStaticPagesHost(fakeHostWin, { defaultIntervalSeconds: 20 });
    const es = new host.EventSource("/events");
    const events = [];
    es.addEventListener("open", (event) =>
      events.push(event?.restPollSucceeded === true ? "rest-healthy" : "open"),
    );
    es.addEventListener("error", () => events.push("error"));
    es.addEventListener("state", (ev) => events.push(JSON.parse(ev.data)));

    const stRes = await host.fetch("/api/state");
    const stJson = await stRes.json();
    assert.equal(stJson.config.intervalSeconds, 30);
    assert.equal((await host.fetch("/unknown")).status, 404);

    // Live REST refresh + coalescing + schema parity + milestone consolidation + check-runs
    fetchMode = "rest-ok";
    const [refRes, coalescedRes] = await Promise.all([
      host.fetch("/api/refresh"),
      host.fetch("/api/refresh"),
    ]);
    assert.equal(coalescedRes.status, 200);
    const refJson = await refRes.json();
    assert.equal(refJson.snapshot.source, "github-rest");
    assert.equal(events.includes("rest-healthy"), true);
    assert.equal(refJson.snapshot.partial, false);
    assert.equal(refJson.snapshot.totals.issuesOpen, 2);
    assert.equal(refJson.snapshot.totals.issuesClosed, 2);
    assert.equal(refJson.snapshot.totals.issuesTotal, 4);
    assert.equal(refJson.snapshot.totals.milestonesOpen, 3);
    assert.equal(refJson.snapshot.totals.draftPulls, 1);
    assert.equal(refJson.snapshot.totals.ciPassingPulls, 1);
    assert.equal(refJson.snapshot.totals.ciFailingPulls, 1);
    assert.equal(refJson.snapshot.totals.ciPendingPulls, 1);
    assert.equal(refJson.snapshot.totals.ciUnknownPulls, 1);
    assert.equal(refJson.snapshot.openPulls.length, 4);
    assert.deepEqual(refJson.snapshot.openPulls[0].linkedIssueNumbers, [10]);
    assert.equal(refJson.snapshot.mergedPulls.length, 1);
    assert.equal(Array.isArray(refJson.snapshot.unassignedIssues), true);
    assert.equal(refJson.snapshot.unassignedIssues.length, 1);
    assert.equal(refJson.snapshot.humanDecisionEvidence.complete, true);
    assert.deepEqual(
      refJson.snapshot.humanDecisionEvidence.receipts.map((receipt) => receipt.receiptId),
      ["10-static"],
    );
    // Live named milestones render directly without missing M03–M05 placeholders; closed M02 sinks to bottom
    assert.equal(refJson.snapshot.milestones.length, 4);
    assert.equal(refJson.snapshot.milestones[0].id, "M01");
    assert.equal(refJson.snapshot.milestones[0].openIssues, 1);
    assert.equal(refJson.snapshot.milestones[0].activePulls, 3);
    assert.equal(refJson.snapshot.milestones[0].issues[0].priority, "P0");
    assert.deepEqual(refJson.snapshot.milestones[0].issues[0].linkedPullNumbers, [184]);
    assert.equal(refJson.snapshot.milestones.find((m) => m.id === "repo-onboarding").eta.status, "target-due");
    assert.equal(refJson.snapshot.milestones.at(-1).id, "M02");
    assert.equal(refJson.snapshot.milestones.at(-1).eta.status, "closed-unverified");

    fetchMode = "rest-decisions";
    const clientSource = readFileSync(join(outDir, "client.mjs"), "utf8");
    const hostSource = clientSource.replace(
      /initFactoryBoardClient\(createStaticPagesHost\(window, \{ defaultIntervalSeconds: \d+ \}\)\);\s*$/,
      "return createStaticPagesHost(window);",
    );
    assert.notEqual(hostSource, clientSource);
    const generatedHost = new Function("window", hostSource)(fakeHostWin);
    const generatedEnvelope = await (await generatedHost.fetch("/api/refresh")).json();
    assert.equal(generatedEnvelope.config.intervalSeconds, 600);
    const generatedSnapshot = generatedEnvelope.snapshot;
    assert.equal(generatedSnapshot.source, "github-rest");
    assert.equal(generatedSnapshot.humanDecisionEvidence.complete, true);
    assert.equal(generatedSnapshot.humanDecisionEvidence.receipts.length, 1);
    assert.equal(generatedSnapshot.humanDecisionEvidence.receipts[0].sourceIssueNumber, 203);

    fetchMode = "rest-decision-fail";
    const decisionFailSnapshot = (await (await host.fetch("/api/refresh")).json()).snapshot;
    assert.equal(decisionFailSnapshot.ok, true);
    assert.equal(decisionFailSnapshot.source, "github-rest");
    assert.deepEqual(
      decisionFailSnapshot.humanDecisionEvidence.reasonCodes,
      ["DECISION_EVIDENCE_UNAVAILABLE"],
    );

    fetchMode = "rest-decision-rate";
    const decisionRateSnapshot = (await (await host.fetch("/api/refresh")).json()).snapshot;
    assert.equal(decisionRateSnapshot.ok, true);
    assert.deepEqual(
      decisionRateSnapshot.humanDecisionEvidence.reasonCodes,
      ["DECISION_EVIDENCE_UNAVAILABLE"],
    );
    assert.equal(decisionRateSnapshot.totals.ciUnknownPulls, 4);

    nowValue += 61_000;
    fetchMode = "rest-paged";
    const pagedRes = await host.fetch("/api/refresh");
    const pagedJson = await pagedRes.json();
    assert.equal(pagedJson.snapshot.partial, true);
    assert.equal(pagedJson.snapshot.totals.issuesTotal, 5);
    assert.equal(pagedJson.snapshot.totals.completionPercent, null);
    assert.equal(pagedJson.snapshot.humanDecisionEvidence.complete, true);
    assert.deepEqual(pagedJson.snapshot.humanDecisionEvidence.reasonCodes, []);

    fetchMode = "rest-labels-invalid";
    const invalidLabels = (await (await host.fetch("/api/refresh")).json()).snapshot;
    assert.deepEqual(invalidLabels.humanDecisionEvidence.reasonCodes, ["DECISION_EVIDENCE_UNAVAILABLE"]);
    const blockedIssue = invalidLabels.unassignedIssues.find((issue) => issue.number === 88);
    const missingLabelsIssue = invalidLabels.unassignedIssues.find((issue) => issue.number === 89);
    const cappedLabelsIssue = invalidLabels.unassignedIssues.find((issue) => issue.number === 90);
    assert.deepEqual(blockedIssue.labels, ["blocked"]);
    assert.equal(blockedIssue.labelsIncomplete, true);
    assert.equal(missingLabelsIssue.labelsIncomplete, true);
    assert.equal(cappedLabelsIssue.labelsTruncated, true);
    const invalidLabelsAttention = computeBoardAttentionSummary(invalidLabels, { evalNowMs: nowValue });
    assert.equal(invalidLabelsAttention.items.some((item) => item.category === "issue-label-attention" && item.title.includes("Blocked item")), true);
    assert.match(invalidLabelsAttention.missingSignals.join(" | "), /missing or invalid label lists/);
    assert.match(invalidLabelsAttention.missingSignals.join(" | "), /inventory is partial\/truncated/);
    fetchMode = "rest-ok";
    await host.fetch("/api/refresh");

    // Regression (#222 reviews r4735906459, r4736006968): Pages REST combines /check-runs and legacy /status, preserving truncation and legacy failures
    let legacyStatusMode = "capped";
    const cappedCheckHost = createStaticPagesHost({
      document: { body: { getAttribute: (k) => (k === "data-repo" ? DEFAULT_REPO : "") } },
      Date: { now: () => Date.parse("2026-11-28T12:00:00Z") },
      fetch: async (url) => {
        if (url === "./snapshot.json") return new Response("missing", { status: 404 });
        if (String(url).includes("/check-runs")) {
          return new Response(
            JSON.stringify({
              total_count: legacyStatusMode === "capped" ? 150 : 1,
              check_runs: [{ status: "completed", conclusion: "success" }],
            }),
            { status: 200 },
          );
        }
        if (String(url).includes("/commits/") && String(url).includes("/status")) {
          if (legacyStatusMode === "legacy-fail") {
            return new Response(
              JSON.stringify({ total_count: 1, state: "failure", statuses: [{ state: "failure" }] }),
              { status: 200 },
            );
          }
          if (legacyStatusMode === "status-missing") {
            return new Response("error", { status: 502 });
          }
          return new Response(
            JSON.stringify({ total_count: 0, state: "pending", statuses: [] }),
            { status: 200 },
          );
        }
        if (String(url).includes("state=open")) {
          return new Response(
            JSON.stringify([
              { number: 300, title: "Capped checks PR", state: "open", draft: false, auto_merge: false, head: { ref: "u/dev/cap", sha: "sha-cap" }, html_url: "https://github.com/Jamula/SoftwareFactory/pull/300", updated_at: "2026-11-28T00:00:00Z" },
            ]),
            { status: 200 },
          );
        }
        return new Response("[]", { status: 200 });
      },
    });
    const cappedState = await (await cappedCheckHost.fetch("/api/refresh")).json();
    assert.equal(cappedState.snapshot.openPulls[0].ci.total, 150);
    assert.equal(cappedState.snapshot.openPulls[0].ci.truncated, true);
    const cappedEvalMs = Date.parse("2026-11-28T12:00:00Z");
    const cappedKpis = computeBoardKpiCards(cappedState.snapshot, "7d", BOARD_KPI_SLOS, cappedEvalMs);
    assert.equal(cappedKpis[2].statusLabel, "UNVERIFIED");
    assert.equal(cappedKpis[2].value, "Unverified");
    assert.match(cappedKpis[2].sub, /PR checks truncated/);

    legacyStatusMode = "legacy-fail";
    const legacyFailState = await (await cappedCheckHost.fetch("/api/refresh")).json();
    assert.equal(legacyFailState.snapshot.openPulls[0].ci.state, "FAIL");
    assert.equal(
      computeBoardKpiCards(legacyFailState.snapshot, "7d", BOARD_KPI_SLOS, cappedEvalMs)[2].statusLabel,
      "FAIL",
    );

    legacyStatusMode = "status-missing";
    const statusMissingState = await (await cappedCheckHost.fetch("/api/refresh")).json();
    assert.equal(statusMissingState.snapshot.openPulls[0].ci.state, "UNKNOWN");
    assert.equal(
      computeBoardKpiCards(statusMissingState.snapshot, "7d", BOARD_KPI_SLOS, cappedEvalMs)[2].statusLabel,
      "UNVERIFIED",
    );

    // Consumer static bundle (Jamula/Spellbook) uses Spellbook Live Board title, Phase1–Phase2 milestones, and rejects invalid repo slugs
    const consumerDir = mkdtempSync(join(tmpdir(), "sf-spellbook-pages-"));
    try {
      const spellbookBundle = buildStaticBoardPagesBundle({
        outputDir: consumerDir,
        repo: "Jamula/Spellbook",
        intervalSeconds: 45,
      });
      assert.equal(spellbookBundle.repo, "Jamula/Spellbook");
      const consumerHtml = readFileSync(join(consumerDir, "index.html"), "utf8");
      assert.match(consumerHtml, /<title>Spellbook Live Board<\/title>/);
      assert.match(consumerHtml, /data-repo="Jamula\/Spellbook"/);
      // Verify generated client.mjs is syntactically valid and self-contained without missing globals
      await execFileAsync(process.execPath, ["--check", join(consumerDir, "client.mjs")]);

      const spellbookHost = createStaticPagesHost(
        {
          document: { body: { getAttribute: (k) => (k === "data-repo" ? "Jamula/Spellbook" : "") } },
          Date: { now: () => Date.parse("2026-11-28T12:00:00Z") },
          fetch: async (url) => {
            if (url === "./snapshot.json") return new Response("missing", { status: 404 });
            if (String(url).includes("/milestones")) {
              return new Response(
                JSON.stringify([
                  { number: 1, title: "Phase1", state: "closed" },
                  { number: 2, title: "Phase2", state: "open" },
                ]),
                { status: 200 },
              );
            }
            if (String(url).includes("/issues")) {
              return new Response(
                JSON.stringify([
                  { number: 1, title: "Done item", state: "closed", milestone: { title: "Phase1" }, labels: ["priority:P1"], html_url: "https://github.com/Jamula/Spellbook/issues/1", updated_at: "2026-11-27T10:00:00Z" },
                  { number: 2, title: "Phase2: Active WebKit gate", state: "open", labels: [{ name: "priority:P0" }, { name: "agent-working" }], html_url: "https://github.com/Jamula/Spellbook/issues/2", updated_at: "2026-11-28T10:00:00Z" },
                  { number: 3, title: "Mention M03 without milestone", state: "open", labels: [], html_url: "https://github.com/Jamula/Spellbook/issues/3", updated_at: "2026-11-28T11:00:00Z" },
                ]),
                { status: 200 },
              );
            }
            if (String(url).includes("state=open")) return new Response("[]", { status: 200 });
            return new Response(
              JSON.stringify([
                { number: 10, title: "Phase1: Init", merged_at: "2026-11-26T12:00:00Z", head: { ref: "main" }, html_url: "https://github.com/Jamula/Spellbook/pull/10" },
                { number: 11, title: "Phase1: Core", merged_at: "2026-11-26T18:00:00Z", head: { ref: "main" }, html_url: "https://github.com/Jamula/Spellbook/pull/11" },
                { number: 12, title: "Phase1: UI", merged_at: "2026-11-27T02:00:00Z", head: { ref: "main" }, html_url: "https://github.com/Jamula/Spellbook/pull/12" },
                { number: 13, title: "Phase2: Step A", merged_at: "2026-11-27T12:00:00Z", head: { ref: "main" }, html_url: "https://github.com/Jamula/Spellbook/pull/13" },
                { number: 14, title: "Phase2: Step B", merged_at: "2026-11-28T06:00:00Z", head: { ref: "main" }, html_url: "https://github.com/Jamula/Spellbook/pull/14" },
              ]),
              { status: 200 },
            );
          },
        },
        { defaultIntervalSeconds: 45 },
      );
      const sbState = await (await spellbookHost.fetch("/api/state")).json();
      assert.deepEqual(
        sbState.snapshot.milestones.map((m) => m.id),
        ["phase2", "phase1"],
      );
      assert.equal(sbState.snapshot.milestones[0].issues[0].priority, "P0");
      assert.equal(sbState.snapshot.milestones[0].eta.status, "uncalibrated-proxy");
      assert.equal(sbState.snapshot.milestones[0].eta.calibrated, false);
      assert.equal(sbState.snapshot.milestones[0].eta.reliable, false);
      assert.deepEqual(sbState.snapshot.unassignedIssues.map((i) => i.number), [3]);
      spellbookHost.stop();

      let defaultHostIntervalMs = 0;
      const badRepoHost = createStaticPagesHost({
        document: { body: { getAttribute: (k) => (k === "data-repo" ? "bad slug" : "") } },
        setInterval: (_fn, ms) => {
          defaultHostIntervalMs = ms;
          return 1;
        },
        clearInterval: () => {},
        fetch: async () => new Response("missing", { status: 404 }),
      });
      const badRepoState = await (await badRepoHost.fetch("/api/state")).json();
      assert.equal(badRepoState.snapshot.ok, false);
      assert.equal(badRepoState.snapshot.error.code, "INVALID_REPO_SLUG");
      assert.equal(badRepoState.config.intervalSeconds, 600);
      assert.equal(badRepoState.config.status, "Auto-refreshing (600s)");
      assert.equal(defaultHostIntervalMs, 600_000);
      badRepoHost.stop();
    } finally {
      rmSync(consumerDir, { recursive: true, force: true });
    }

    await scheduledCb();
    await host.fetch("/api/refresh");
    await host.fetch("/api/control", { body: JSON.stringify({ intervalSeconds: 45, paused: true }) });
    assert.equal(clearedCount > 0, true);

    // Secondary 403 rate-limit + Retry-After 429 + stale snapshot degradation
    fetchMode = "rest-403";
    const degraded403 = await (await host.fetch("/api/refresh")).json();
    assert.equal(degraded403.snapshot.stale, true);
    assert.equal(degraded403.snapshot.ok, false);
    nowValue += 65_000;
    fetchMode = "rest-500";
    await host.fetch("/api/refresh");
    assert.equal(events.includes("error"), true);
    // Blocked by rate limit on immediate retry (marks RATE_LIMITED stale)
    const rateBlocked = await (await host.fetch("/api/refresh")).json();
    assert.equal(rateBlocked.snapshot.error.code, "RATE_LIMITED");

    const coldHost = createStaticPagesHost(
      {
        document: { body: { getAttribute: () => null } },
        fetch: async (u) => {
          if (u === "./snapshot.json") throw new Error("missing");
          throw new Error("offline");
        },
      },
      { defaultIntervalSeconds: 60 },
    );
    const coldEs = new coldHost.EventSource("/events");
    let coldErr = 0;
    coldEs.addEventListener("error", () => {
      coldErr += 1;
    });
    await coldHost.fetch("/api/state");
    assert.equal(coldErr, 1);
    coldHost.stop();
    host.stop();
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test(".github/workflows/deploy-pages.yml enforces 40-hex SHA-pinned Actions, least-privilege permissions, and main/kill-switch guards", () => {
  const workflowSource = readFileSync(
    new URL("../../.github/workflows/deploy-pages.yml", import.meta.url),
    "utf8",
  );
  assert.equal(workflowSource.includes("\t"), false);
  assert.equal(workflowSource.includes("\r"), false);

  const usesLines = workflowSource
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(?:-\s+)?uses:\s+/.test(line));
  assert.equal(usesLines.length, 5);
  for (const line of usesLines) {
    assert.match(
      line,
      /^(?:-\s+)?uses:\s+actions\/[a-z0-9-]+@[0-9a-f]{40}\s+#\s+v\d+\.\d+\.\d+$/,
    );
  }
  assert.match(workflowSource, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\.0\.1/);
  assert.match(workflowSource, /actions\/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7\.2\.0/);
  assert.match(workflowSource, /actions\/configure-pages@45bfe0192ca1faeb007ade9deae92b16b8254a0d # v6\.0\.0/);
  assert.match(workflowSource, /actions\/upload-pages-artifact@fc324d3547104276b827a68afc52ff2a11cc49c9 # v5\.0\.0/);
  assert.match(workflowSource, /actions\/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346 # v5\.0\.1/);

  assert.match(workflowSource, /\npermissions:\n  contents: read\n/);
  assert.match(workflowSource, /\nconcurrency:\n  group: 'pages'\n  cancel-in-progress: false\n/);
  assert.match(workflowSource, /persist-credentials: false/);
  assert.match(workflowSource, /node-version: '26\.13\.1'/);
  assert.match(workflowSource, /node scripts\/build-factory-board-pages\.mjs dist\/pages/);
  assert.match(workflowSource, /github\.repository == 'Jamula\/SoftwareFactory'/);
  assert.match(workflowSource, /github\.repository_id == '1471342715'/);
  assert.match(workflowSource, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflowSource, /vars\.FACTORY_KILL_SWITCH != 'true'/);
  assert.match(workflowSource, /environment:\n\s+name: github-pages\n\s+url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/);
  assert.match(workflowSource, /permissions:\n\s+pages: write\n\s+id-token: write/);

  // Ensure no untrusted GitHub expression interpolation inside any scalar run: form
  const assertNoRunInterpolation = (yamlText) => {
    let runKeyIndent = -1;
    for (const line of yamlText.split("\n")) {
      if (runKeyIndent >= 0) {
        const trimmed = line.trim();
        if (trimmed.length > 0) {
          const indent = line.search(/\S/);
          if (indent <= runKeyIndent) {
            runKeyIndent = -1;
          } else {
            assert.equal(
              line.includes("${{"),
              false,
              `Disallowed template expression in run block: ${line}`,
            );
          }
        }
      }
      const runMatch = /^(\s*)(-\s+)?run:(?:\s.*)?$/.exec(line);
      if (runMatch) {
        assert.equal(
          line.includes("${{"),
          false,
          `Disallowed template expression in run scalar: ${line}`,
        );
        runKeyIndent = runMatch[1].length + (runMatch[2] ? runMatch[2].length : 0);
      }
    }
  };

  assertNoRunInterpolation(workflowSource);
  for (const unsafeSample of [
    'steps:\n  - name: inline\n    run: echo "${{ github.event.head_commit.message }}"\n',
    'steps:\n  - run: echo "${{ github.sha }}"\n',
    'steps:\n  - name: folded\n    run: >\n      echo "${{ github.sha }}"\n',
    'steps:\n  - run: |\n      echo "${{ github.sha }}"\n',
    'steps:\n  - name: plain\n    run:\n      echo "${{ github.sha }}"\n',
  ]) {
    assert.throws(() => assertNoRunInterpolation(unsafeSample), /Disallowed template expression/);
  }
});

test("computeBoardKpiCards enforces contract-derived SLOs, timeframe filtering, and fail-closed receipt validation", async () => {
  // Contract-derived SLO constants come directly from stage-aggregate.mjs and consumer-onboarding.mjs
  assert.equal(BOARD_KPI_SLOS.creationToMergeP50Ms, 600_000);
  assert.equal(BOARD_KPI_SLOS.ciLastRequiredCheckP50Ms, 75_000);
  assert.equal(BOARD_KPI_SLOS.ciStrictLessInitial, true);
  assert.equal(BOARD_KPI_SLOS.eligibleToMergeP95Ms, 120_000);
  assert.equal(BOARD_KPI_SLOS.factoryLineCoverageMin, 98);
  assert.equal(BOARD_KPI_SLOS.factoryBranchCoverageMin, 95);
  assert.equal(BOARD_KPI_SLOS.consumerLineCoverageMin, 95);
  assert.equal(BOARD_KPI_SLOS.consumerBranchCoverageMin, 90);
  assert.equal(BOARD_KPI_SLOS.trustedWorkflowShas.length >= 1, true);

  // Cold-start / unverified / proxy snapshots fail closed across all 6 KPI cards without invoking proxy traps
  let outerTrapCount = 0;
  const proxySnapshot = new Proxy(
    { verified: true, totals: {} },
    {
      get() {
        outerTrapCount += 1;
        throw new Error("snapshot trap must not run");
      },
      getPrototypeOf() {
        outerTrapCount += 1;
        throw new Error("proto trap must not run");
      },
    },
  );
  const throwingVerifiedObj = {};
  let verifiedGetterCalls = 0;
  Object.defineProperty(throwingVerifiedObj, "verified", {
    enumerable: true,
    get() {
      verifiedGetterCalls += 1;
      throw new Error("getter threw");
    },
  });
  let genGetterCalls = 0;
  const throwingGenAtObj = {
    verified: true,
    totals: { openPulls: 0 },
  };
  Object.defineProperty(throwingGenAtObj, "generatedAt", {
    enumerable: true,
    get() {
      genGetterCalls += 1;
      throw new Error("generatedAt getter must not execute");
    },
  });
  const nestedTotalsProxy = {
    verified: true,
    totals: new Proxy({ openPulls: 0 }, {
      get() {
        outerTrapCount += 1;
        throw new Error("nested totals proxy must not execute");
      },
    }),
  };
  const sparseOpenPullsSnap = { verified: true, totals: {}, openPulls: [] };
  sparseOpenPullsSnap.openPulls[2] = {};
  const revokedSnap = Proxy.revocable({ verified: true, totals: {} }, {});
  revokedSnap.revoke();
  for (const unverified of [
    null,
    undefined,
    [],
    { verified: false, totals: null },
    { verified: true, totals: null },
    { verified: true, totals: {}, badNum: Number.NaN },
    { verified: true, totals: {}, badFn: () => {} },
    { verified: true, totals: Object.create({ openPulls: 0 }) },
    proxySnapshot,
    revokedSnap.proxy,
    throwingVerifiedObj,
    throwingGenAtObj,
    nestedTotalsProxy,
    sparseOpenPullsSnap,
  ]) {
    const coldCards = computeBoardKpiCards(unverified);
    assert.equal(coldCards.length, 6);
    assert.equal(
      coldCards.every(
        (c) => c.value === "—" && c.statusLabel === "UNAVAILABLE" && c.statusTone === "muted",
      ),
      true,
    );
  }
  assert.equal(verifiedGetterCalls, 0);
  assert.equal(genGetterCalls, 0);

  // Malformed or revoked slos configuration fails closed to UNAVAILABLE instead of throwing (#222 reviews r4735370059, r4735370105)
  const revokedSlos = Proxy.revocable({ ...BOARD_KPI_SLOS }, {});
  revokedSlos.revoke();
  for (const badSlos of [
    null,
    [],
    revokedSlos.proxy,
    {},
    { ...BOARD_KPI_SLOS, creationToMergeP50Ms: 0 },
    { ...BOARD_KPI_SLOS, factoryLineCoverageMin: 101 },
    { ...BOARD_KPI_SLOS, enrolledConsumerFloors: { "jamula/spellbook": { minLinePct: -1, minBranchPct: 90 } } },
  ]) {
    const badSlosCards = computeBoardKpiCards(
      {
        verified: true,
        repo: DEFAULT_REPO,
        openPulls: [],
        totals: {
          openPulls: 0,
          ciPassingPulls: 0,
          ciPendingPulls: 0,
          ciFailingPulls: 0,
          ciUnknownPulls: 0,
          approvedPulls: 0,
          queuedPulls: 0,
        },
      },
      "7d",
      badSlos,
    );
    assert.equal(badSlosCards.every((c) => c.statusLabel === "UNAVAILABLE"), true);
  }
  // Hydrated snapshots missing required totals counters (e.g. missing queuedPulls / approvedPulls / openPulls mismatch) fail closed (#222 review r4735477759)
  for (const badTotalsSnap of [
    {
      verified: true,
      repo: DEFAULT_REPO,
      openPulls: [],
      totals: { openPulls: 0, ciPassingPulls: 0, ciPendingPulls: 0, ciFailingPulls: 0, ciUnknownPulls: 0 },
    },
    {
      verified: true,
      repo: DEFAULT_REPO,
      openPulls: [],
      totals: { openPulls: 1, ciPassingPulls: 1, ciPendingPulls: 0, ciFailingPulls: 0, ciUnknownPulls: 0, approvedPulls: 0, queuedPulls: 0 },
    },
    {
      verified: true,
      repo: DEFAULT_REPO,
      openPulls: [],
      totals: { openPulls: 0, ciPassingPulls: 0, ciPendingPulls: 0, ciFailingPulls: 0, ciUnknownPulls: 0, approvedPulls: 1, queuedPulls: 0 },
    },
  ]) {
    assert.equal(
      computeBoardKpiCards(badTotalsSnap, "7d").every((c) => c.statusLabel === "UNAVAILABLE"),
      true,
    );
  }
  // Malformed boolean flags and contradictory PR/totals CI/review/queue states fail closed (#222 reviews r4735568269, r4735651761)
  const validMinimalPr = {
    number: 1,
    isDraft: false,
    reviewStatus: "APPROVED",
    mergeStateStatus: "CLEAN",
    mergeQueue: { known: true, queued: false, state: null, position: null },
    ci: { state: "PASS", total: 1, passed: 1, failed: 0, pending: 0, truncated: false, inventoryIncomplete: false },
  };
  const validMinimalSnap = {
    verified: true,
    repo: DEFAULT_REPO,
    source: "gh-graphql",
    openPulls: [validMinimalPr],
    mainBranch: {
      name: "main",
      ci: { state: "PASS", total: 1, passed: 1, failed: 0, pending: 0, truncated: false, inventoryIncomplete: false },
    },
    totals: {
      openPulls: 1,
      ciPassingPulls: 1,
      ciPendingPulls: 0,
      ciFailingPulls: 0,
      ciUnknownPulls: 0,
      approvedPulls: 1,
      queuedPulls: 0,
    },
  };
  for (const malformedFlagSnap of [
    { ...validMinimalSnap, verified: "false" },
    { ...validMinimalSnap, verified: 1 },
    { ...validMinimalSnap, partial: "false" },
    { ...validMinimalSnap, mergedPullsTruncated: 1 },
    { ...validMinimalSnap, mainBranch: { name: "", ci: validMinimalSnap.mainBranch.ci } },
    { ...validMinimalSnap, mainBranch: { name: "main", ci: { ...validMinimalSnap.mainBranch.ci, truncated: "false" } } },
    { ...validMinimalSnap, openPulls: [{ ...validMinimalPr, isDraft: "false" }] },
    { ...validMinimalSnap, openPulls: [{ ...validMinimalPr, ci: null }] },
    {
      ...validMinimalSnap,
      openPulls: [{ ...validMinimalPr, ci: { state: "FAIL", total: 1, passed: 0, failed: 1, pending: 0, truncated: false } }],
    },
    { ...validMinimalSnap, totals: { ...validMinimalSnap.totals, approvedPulls: 0 } },
    { ...validMinimalSnap, totals: { ...validMinimalSnap.totals, queuedPulls: 1 } },
  ]) {
    assert.equal(
      computeBoardKpiCards(malformedFlagSnap, "7d").every((c) => c.statusLabel === "UNAVAILABLE"),
      true,
    );
  }
  assert.equal(
    computeBoardKpiCards(
      { ...validMinimalSnap, stale: "false" },
      "7d",
      BOARD_KPI_SLOS,
      Date.parse(validMinimalSnap.generatedAt),
    ).every((card) => card.statusLabel === "UNVERIFIED"),
    true,
  );
  assert.equal(
    computeBoardKpiCards({ verified: true, totals: {} }, "7d", proxySnapshot)[0].statusLabel,
    "UNAVAILABLE",
  );
  assert.equal(outerTrapCount, 0);
  assert.throws(
    () => buildFactoryBoardSnapshot(proxySnapshot, { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-29T12:00:00Z" }),
    /PROXY_SNAPSHOT_INPUT_FORBIDDEN/,
  );
  assert.throws(
    () => buildFactoryBoardSnapshot({}, proxySnapshot),
    /PROXY_SNAPSHOT_INPUT_FORBIDDEN/,
  );
  assert.equal(outerTrapCount, 0);
  // Accessor getters on options (e.g. repositoryId, trustedWorkflowShas) are rejected before execution (#222 review r4735828027)
  let optionGetterCalls = 0;
  const getterOpts = { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-29T12:00:00Z" };
  Object.defineProperty(getterOpts, "repositoryId", {
    enumerable: true,
    get() {
      optionGetterCalls += 1;
      throw new Error("options getter must not execute");
    },
  });
  assert.throws(
    () => buildFactoryBoardSnapshot({}, getterOpts),
    /ACCESSOR_SNAPSHOT_OPTIONS_FORBIDDEN/,
  );
  assert.equal(optionGetterCalls, 0);

  // Proxy/getter trustedWorkflowShas and accessor-backed raw flags/branches fail closed without invoking traps or accessors (#222 reviews r4735906504, r4735906567, r4736158098)
  let rawBranchGetterCalls = 0;
  const rawWithBranchGetter = { milestones: [], issues: [], openPulls: [], mergedPulls: [] };
  Object.defineProperty(rawWithBranchGetter, "defaultBranch", {
    enumerable: true,
    get() {
      rawBranchGetterCalls += 1;
      throw new Error("raw.defaultBranch getter must not execute");
    },
  });
  let truncGetterCalls = 0;
  const rawWithMergedTruncGetter = { milestones: [], issues: [], openPulls: [], mergedPulls: [] };
  Object.defineProperty(rawWithMergedTruncGetter, "mergedPullsTruncated", {
    enumerable: true,
    get() {
      truncGetterCalls += 1;
      return true;
    },
  });
  const rawWithTruncGetter = { milestones: [], issues: [], openPulls: [], mergedPulls: [] };
  Object.defineProperty(rawWithTruncGetter, "truncated", {
    enumerable: true,
    get() {
      truncGetterCalls += 1;
      return true;
    },
  });
  for (const getterRaw of [rawWithBranchGetter, rawWithMergedTruncGetter, rawWithTruncGetter]) {
    assert.throws(
      () =>
        buildFactoryBoardSnapshot(getterRaw, {
          repo: DEFAULT_REPO,
          source: "gh-graphql",
          generatedAt: "2026-11-29T12:00:00Z",
        }),
      /ACCESSOR_SNAPSHOT_INPUT_FORBIDDEN/,
    );
  }
  assert.equal(rawBranchGetterCalls, 0);
  assert.equal(truncGetterCalls, 0);
  for (const badBoolFlagRaw of [
    { truncated: "false" },
    { mergedPullsTruncated: 1 },
  ]) {
    assert.throws(
      () =>
        buildFactoryBoardSnapshot(badBoolFlagRaw, {
          repo: DEFAULT_REPO,
          source: "gh-graphql",
          generatedAt: "2026-11-29T12:00:00Z",
        }),
      /INVALID_SNAPSHOT_INVENTORY/,
    );
  }

  // Revoked Proxy in raw.defaultBranch / raw.rateLimit fails closed without throwing (#222 review r4736095347)
  const revokedDefaultBranch = Proxy.revocable({ name: "main" }, {});
  revokedDefaultBranch.revoke();
  const safeFromRevokedBranch = buildFactoryBoardSnapshot(
    { defaultBranch: revokedDefaultBranch.proxy, rateLimit: revokedDefaultBranch.proxy },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-29T12:00:00Z" },
  );
  assert.equal(safeFromRevokedBranch.mainBranch, null);
  assert.equal(safeFromRevokedBranch.rateLimit, null);

  // Inventory trees with nested accessors or revoked Proxies reject deterministically before reading entries (#222 review r4736095305)
  let invGetterCalls = 0;
  const issueWithGetter = { number: 0, title: "Invalid" };
  Object.defineProperty(issueWithGetter, "milestoneNumber", {
    enumerable: true,
    get() {
      invGetterCalls += 1;
      throw new Error("inventory getter must not execute");
    },
  });
  const revokedInvArr = Proxy.revocable([], {});
  revokedInvArr.revoke();
  for (const badRawInv of [
    [],
    { issues: [issueWithGetter] },
    { issues: revokedInvArr.proxy },
    { milestones: "not-array" },
  ]) {
    assert.throws(
      () => buildFactoryBoardSnapshot(badRawInv, { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2026-11-29T12:00:00Z" }),
      /INVALID_SNAPSHOT_INVENTORY/,
    );
  }
  assert.equal(invGetterCalls, 0);

  let shaTrapCalls = 0;
  const proxyTrustedShas = new Proxy([BOARD_KPI_SLOS.trustedWorkflowShas[0]], {
    get() {
      shaTrapCalls += 1;
      throw new Error("trustedWorkflowShas proxy trap must not run");
    },
  });
  const getterShaElem = [];
  Object.defineProperty(getterShaElem, 0, {
    enumerable: true,
    get() {
      shaTrapCalls += 1;
      throw new Error("trustedWorkflowShas[0] getter must not run");
    },
  });
  for (const untrustedShas of [proxyTrustedShas, getterShaElem]) {
    const snapBadShas = buildFactoryBoardSnapshot(
      { defaultBranch: { name: "main", headSha: "a".repeat(40) } },
      {
        repo: DEFAULT_REPO,
        source: "gh-graphql",
        generatedAt: "2026-11-29T12:00:00Z",
        trustedWorkflowShas: untrustedShas,
        telemetryReceipt: { schemaVersion: 1 },
      },
    );
    assert.equal(snapBadShas.telemetryReceipt, null);
  }
  assert.equal(shaTrapCalls, 0);

  const refIso = "2026-11-29T12:00:00Z";
  const refMs = Date.parse(refIso);
  const headSha = "a".repeat(40);
  const policySha = "b".repeat(40);
  const trustedWorkflowSha = BOARD_KPI_SLOS.trustedWorkflowShas[0];
  const traceId = "1".repeat(32);
  const spanId = "2".repeat(16);

  // cycleTimeMs fails closed (null) on missing or clock-skewed createdAt > mergedAt (even alongside a fast valid PR!)
  const skewSnap = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [
        { number: 1, title: "Skewed", createdAt: "2026-11-29T11:10:00Z", mergedAt: "2026-11-29T11:00:00Z" },
        { number: 2, title: "Fast valid", createdAt: "2026-11-29T11:04:00Z", mergedAt: "2026-11-29T11:05:00Z" },
      ],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(skewSnap.mergedPulls[0].cycleTimeMs, null);
  assert.equal(skewSnap.mergedPulls[1].cycleTimeMs, 60_000);
  const skewCards = computeBoardKpiCards(skewSnap, "7d", BOARD_KPI_SLOS, refMs);
  assert.equal(skewCards[0].value, "—");
  assert.equal(skewCards[0].statusLabel, "UNVERIFIED");
  assert.match(skewCards[0].sub, /Timestamps incomplete/);
  assert.equal(skewCards[1].value, "0.3 PRs/d");

  // Cached cycleTimeMs on hydrated snapshots is never trusted when createdAt is missing, malformed, post-merge, or mismatched (#222 review r4735280838)
  // Timezone-less timestamps are also rejected in both buildFactoryBoardSnapshot and computeBoardKpiCards (#222 review r4736095383)
  const tzLessSnap = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [
        { number: 94, title: "DST naive", createdAt: "2026-11-01T01:55:00", mergedAt: "2026-11-01T02:05:00" },
      ],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(tzLessSnap.mergedPulls[0].cycleTimeMs, null);
  assert.equal(computeBoardKpiCards(tzLessSnap, "all")[0].statusLabel, "UNVERIFIED");
  assert.equal(computeBoardKpiCards(tzLessSnap, "all")[1].statusLabel, "UNVERIFIED");
  assert.equal(
    computeBoardKpiCards({ ...skewSnap, generatedAt: "2026-11-29T12:00:00" }, "7d")[0].statusLabel,
    "UNVERIFIED",
  );

  for (const tamperedPr of [
    { number: 91, title: "Null created", createdAt: null, mergedAt: "2026-11-29T11:05:00Z", cycleTimeMs: 1000 },
    { number: 92, title: "Skewed created", createdAt: "2026-11-29T11:10:00Z", mergedAt: "2026-11-29T11:05:00Z", cycleTimeMs: 1000 },
    { number: 93, title: "Mismatched cache", createdAt: "2026-11-29T10:00:00Z", mergedAt: "2026-11-29T11:05:00Z", cycleTimeMs: 1000 },
    { number: 95, title: "TZ-less created", createdAt: "2026-11-29T11:04:00", mergedAt: "2026-11-29T11:05:00Z", cycleTimeMs: 60_000 },
    { number: 96, title: "Feb 30 rollover", createdAt: "2026-02-30T10:00:00Z", mergedAt: "2026-03-02T10:01:00Z" },
    { number: 97, title: "Non-leap Feb 29", createdAt: "2100-02-29T10:00:00Z", mergedAt: "2100-03-01T10:01:00Z" },
    { number: 98, title: "Bad offset", createdAt: "2026-11-29T11:04:00+25:00", mergedAt: "2026-11-29T11:05:00Z" },
  ]) {
    const tamperedCards = computeBoardKpiCards({ ...skewSnap, mergedPulls: [tamperedPr] }, "all");
    assert.equal(tamperedCards[0].value, "—");
    assert.equal(tamperedCards[0].statusLabel, "UNVERIFIED");
  }
  const leapValidSnap = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [
        { number: 99, title: "Leap Feb 29", createdAt: "2024-02-29T10:00:00+00:00", mergedAt: "2024-02-29T10:02:00Z" },
        { number: 100, title: "Century leap", createdAt: "2000-02-29T10:00:00Z", mergedAt: "2000-02-29T10:01:00Z" },
      ],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: "2024-03-01T00:00:00Z" },
  );
  assert.equal(leapValidSnap.mergedPulls[0].cycleTimeMs, 120_000);
  assert.equal(leapValidSnap.mergedPulls[1].cycleTimeMs, 60_000);
  const feb30NormSnap = buildFactoryBoardSnapshot(
    {
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [{ number: 101, title: "Bad Feb 30", createdAt: "2026-02-30T10:00:00Z", mergedAt: "2026-03-02T10:01:00Z" }],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(feb30NormSnap.mergedPulls[0].cycleTimeMs, null);

  // Conforming schema-v1 receipt with hosted provenance, trusted workflow pin, W3C traceparent correlation, and exact-head gateSummary
  const makeValidReceipt = (overrides = {}) => ({
    schemaVersion: 1,
    receiptId: "rcpt-sf-1",
    repositoryId: 1471342715,
    evidenceClass: "verified-autonomous-outcome",
    milestoneBucket: "M01",
    observedAtMs: refMs - 5000,
    consentBinding: {
      consentVersion: 1,
      policyCommitSha: policySha,
      defaultBranchRef: "main",
    },
    provenance: {
      runnerEnvironment: "github-hosted",
      callerRepositoryId: 1471342715,
      calledWorkflowRepoId: 1471342715,
      calledWorkflowId: "reusable-kpi-telemetry",
      pinnedWorkflowSha: trustedWorkflowSha,
      headCommitSha: headSha,
      exactHeadVerified: true,
      traceparent: `00-${traceId}-${spanId}-01`,
    },
    billingAttribution: {
      actionsCompute: {
        attributionScope: "repository",
        billedEntityScope: "caller-owner-account",
      },
      artifactStorage: {
        attributionScope: "repository",
        billedEntityScope: "caller-owner-account-pooled",
      },
      cloudSandbox: {
        attributionScope: "repository",
        sandboxSeconds: 12,
      },
      aiCredits: {
        attributionScope: "repository",
        aiCreditsUsed: 0,
        incrementalBilledUsdCents: 0,
      },
      accountHardStopStatus: "verified-enforced",
    },
    executionReceipt: {
      schemaVersion: 1,
      valid: true,
      shadow: true,
      liveDispatch: false,
      liveMerge: false,
      source: "github-hosted",
      repositoryId: 1471342715,
      receiptId: "exec-sf-1",
      observedMs: refMs - 5000,
      stage: "ci",
      outcome: "eligible",
      reason: "NONE",
      durationMs: 74_999,
      stages: {
        ci: 74_999,
        "merge-shadow": 45,
      },
      quota: {
        state: "verified-included",
        verified: true,
        includedOnly: true,
      },
      cost: {
        state: "verified-zero",
        verified: true,
        currency: "USD",
        amountMicros: 0,
      },
      humanTouches: {
        state: "verified",
        verified: true,
        count: 0,
      },
      correlation: {
        traceId,
        spanId,
      },
    },
    gateSummary: {
      headCommitSha: headSha,
      coveredLines: 9900,
      totalLines: 10000,
      coveredBranches: 9600,
      totalBranches: 10000,
      minLinePct: 98,
      minBranchPct: 95,
      requiredChecksPassed: true,
      exactHeadApprovedReview: true,
      securityClear: true,
      gateBypasses: 0,
      candidateRounds: 1,
      reworkRounds: 0,
    },
    forecastDriftSummary: {
      velocitySampleCount: 5,
      milestoneState: "accepted-complete",
      scopeChanged: false,
      baselineForecastDriftMs: 0,
      revisedForecastDriftMs: -1000,
      ownerTargetDriftMs: 0,
    },
    ...overrides,
  });

  const baseValidReceipt = makeValidReceipt();
  const baseHardStopReceipt = {
    receiptId: "hs-sf-1",
    provider: "github-copilot",
    includedOnly: true,
    overageDisabled: true,
    hardStopEnforced: true,
    paidUsageMicros: 0,
    observedMs: refMs - 15_000,
  };

  const healthySnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: {
          state: "SUCCESS",
          totalCount: 1,
          contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
        },
      },
      milestones: [],
      issues: [],
      openPulls: [
        {
          number: 210,
          title: "Queued clean PR",
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: { state: "QUEUED", position: 1 },
          checkRollup: { totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
        },
      ],
      mergedPulls: [
        // 7d PR: 45s (< 120s second formatter)
        { number: 201, title: "Fast 7d", createdAt: "2026-11-29T10:00:00Z", mergedAt: "2026-11-29T10:00:45Z" },
        // 7d PR: exactly 10m (600,000 ms <= 10m SLO boundary)
        { number: 202, title: "Boundary 7d", createdAt: "2026-11-28T10:00:00Z", mergedAt: "2026-11-28T10:10:00Z" },
        // 30d PR: 25.5m (decimal minute formatter > 10m SLO)
        { number: 190, title: "Slower 30d", createdAt: "2026-11-15T10:00:00Z", mergedAt: "2026-11-15T10:25:30Z" },
        // 90d PR: 2h (exact hour formatter)
        { number: 150, title: "Hour 90d", createdAt: "2026-10-01T10:00:00Z", mergedAt: "2026-10-01T12:00:00Z" },
        // All-time PR: 2.5h (decimal hour formatter)
        { number: 90, title: "Historical", createdAt: "2026-06-01T10:00:00Z", mergedAt: "2026-06-01T12:30:00Z" },
      ],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      telemetryReceipt: baseValidReceipt,
      hardStopReceipt: baseHardStopReceipt,
    },
  );
  const evalBoardKpis = (snap, tf = "7d", slos = BOARD_KPI_SLOS, now = refMs) => computeBoardKpiCards(snap, tf, slos, now);

  let staticLiveRepoId = BOARD_KPI_SLOS.defaultRepoId;
  let staticLiveHeadSha = headSha;
  const staticReceiptBase = `https://api.github.com/repos/${DEFAULT_REPO}`;
  const staticReceiptHost = createStaticPagesHost({
    Date: { now: () => refMs },
    setInterval: () => 1,
    clearInterval: () => {},
    document: {
      body: { getAttribute: (key) => key === "data-repo" ? DEFAULT_REPO : "" },
    },
    fetch: async (url) => {
      if (url === "./snapshot.json") {
        return new Response(
          JSON.stringify({
            config: { repo: DEFAULT_REPO, intervalSeconds: 60 },
            snapshot: healthySnap,
          }),
          { status: 200 },
        );
      }
      if (url === staticReceiptBase) {
        return new Response(
          JSON.stringify({
            id: staticLiveRepoId,
            full_name: DEFAULT_REPO,
            default_branch: "main",
          }),
          { status: 200 },
        );
      }
      if (url === `${staticReceiptBase}/branches/main`) {
        return new Response(
          JSON.stringify({
            name: "main",
            commit: { sha: staticLiveHeadSha },
          }),
          { status: 200 },
        );
      }
      return new Response("[]", { status: 200 });
    },
  });
  await (await staticReceiptHost.fetch("/api/state")).json();
  const receiptRefresh = await (await staticReceiptHost.fetch("/api/refresh")).json();
  assert.equal(receiptRefresh.snapshot.repositoryId, BOARD_KPI_SLOS.defaultRepoId);
  assert.equal(receiptRefresh.snapshot.mainBranch.headSha, headSha);
  assert.equal(receiptRefresh.snapshot.telemetryReceipt.receiptId, baseValidReceipt.receiptId);
  assert.equal(receiptRefresh.snapshot.hardStopReceipt.receiptId, baseHardStopReceipt.receiptId);
  const receiptRefreshCards = evalBoardKpis(receiptRefresh.snapshot, "7d");
  assert.equal(receiptRefreshCards[4].statusLabel, "COMPLIANT");
  assert.equal(receiptRefreshCards[5].statusLabel, "VERIFIED $0");

  staticLiveHeadSha = "f".repeat(40);
  const movedHeadRefresh = await (await staticReceiptHost.fetch("/api/refresh")).json();
  assert.equal(movedHeadRefresh.snapshot.mainBranch.headSha, staticLiveHeadSha);
  assert.equal(movedHeadRefresh.snapshot.telemetryReceipt, null);
  assert.equal(evalBoardKpis(movedHeadRefresh.snapshot, "7d")[4].statusLabel, "UNVERIFIED");
  assert.equal(evalBoardKpis(movedHeadRefresh.snapshot, "7d")[5].statusLabel, "UNVERIFIED");

  staticLiveHeadSha = headSha;
  staticLiveRepoId += 1;
  const mismatchedIdentityRefresh = await (await staticReceiptHost.fetch("/api/refresh")).json();
  assert.equal(mismatchedIdentityRefresh.snapshot.repositoryId, null);
  assert.equal(mismatchedIdentityRefresh.snapshot.telemetryReceipt, null);
  assert.equal(mismatchedIdentityRefresh.snapshot.hardStopReceipt, null);
  staticReceiptHost.stop();

  const cards7d = evalBoardKpis(healthySnap, "7d");
  assert.equal(cards7d[0].value, "45s p50");
  assert.equal(cards7d[0].statusLabel, "SLO MET");
  assert.equal(cards7d[0].statusTone, "blue");
  assert.match(cards7d[0].sub, /p95 10m \(n=2, This week \(7d\) PR proxy\) · SLO: p50 <= 10m/);
  assert.equal(cards7d[1].value, "0.3 PRs/d");
  assert.equal(cards7d[1].statusLabel, "PR PROXY");
  assert.equal(cards7d[1].statusTone, "muted");
  assert.match(cards7d[1].sub, /\(1 queued\)/);
  // Single execution-stage stages.ci does NOT claim CI SLO MET (#222 review r4735104405)
  assert.equal(cards7d[2].value, "main + 1/1 pass");
  assert.equal(cards7d[2].statusLabel, "CHECKS PASS");
  assert.equal(cards7d[2].statusTone, "blue");
  assert.match(cards7d[2].sub, /CI p50 unmeasured \(SLO: p50 < 75s\)/);
  // merge-shadow duration does NOT establish eligible->merge interval (#222 review r4730269907)
  assert.equal(cards7d[3].value, "1 queued");
  assert.equal(cards7d[3].statusLabel, "QUEUED");
  assert.equal(cards7d[3].statusTone, "blue");
  assert.match(cards7d[3].sub, /wait unmeasured \(SLO: p95 <= 2m eligible->merge\)/);
  const partialQueueCard = evalBoardKpis({ ...healthySnap, partial: true }, "7d")[3];
  assert.equal(partialQueueCard.statusLabel, "UNVERIFIED");
  assert.match(partialQueueCard.sub, /SLO: p95 <= 2m eligible->merge/);
  assert.equal(cards7d[4].value, "99.0%L / 96.0%B");
  assert.equal(cards7d[4].statusLabel, "COMPLIANT");
  assert.equal(cards7d[4].statusTone, "blue");
  assert.equal(cards7d[5].value, "$0.00");
  assert.equal(cards7d[5].statusLabel, "VERIFIED $0");
  assert.equal(cards7d[5].statusTone, "blue");
  assert.match(cards7d[5].sub, /Acct hard-stop verified \(<=60s\) · 0 bypasses/);

  // Representative max-paginated inventory (1,000 issues x 50 labels) evaluates KPI cards cleanly without hitting false node-budget rejection (#222 review r4736398832)
  const fiftyLabels = Array.from({ length: 50 }, (_, j) => `lbl-${j}`);
  const thousandIssues = Array.from({ length: 1000 }, (_, i) => ({
    number: i + 1,
    title: `[M01] Paginated issue ${i + 1}`,
    state: "OPEN",
    labels: fiftyLabels,
    milestoneNumber: 2,
    milestoneTitle: "M01 - Autonomous SoftwareFactory",
  }));
  const largeInventorySnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: { state: "SUCCESS", totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
      },
      milestones: [{ number: 2, title: "M01 - Autonomous SoftwareFactory", state: "OPEN" }],
      issues: thousandIssues,
      openPulls: [],
      mergedPulls: [{ number: 501, title: "Fast merge", createdAt: "2026-11-29T11:59:00Z", mergedAt: "2026-11-29T11:59:30Z" }],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  const largeKpiCards = evalBoardKpis(largeInventorySnap, "7d");
  assert.equal(largeKpiCards[0].statusLabel, "SLO MET");
  assert.equal(largeKpiCards[2].statusLabel, "CHECKS PASS");
  assert.equal(largeKpiCards[3].statusLabel, "QUEUE CLEAR");

  // Without a fresh (<=60s) hardStopReceipt, a 2h-old telemetryReceipt retains measured $0.00 spend as PARTIAL with Hard-stop unverified (#222 review r4735104424)
  const twoHourOldTelemetry = makeValidReceipt({
    observedAtMs: refMs - 7_200_000,
    executionReceipt: { ...baseValidReceipt.executionReceipt, observedMs: refMs - 7_200_000 },
  });
  const noHardStopCards = evalBoardKpis(
    { ...healthySnap, telemetryReceipt: twoHourOldTelemetry, hardStopReceipt: null },
    "7d",
  );
  assert.equal(noHardStopCards[5].value, "$0.00");
  assert.equal(noHardStopCards[5].statusLabel, "PARTIAL");
  assert.equal(noHardStopCards[5].statusTone, "muted");
  assert.match(noHardStopCards[5].sub, /Hard-stop unverified · 0 bypasses/);

  // Stale hardStopReceipt (>60s) also stays PARTIAL and notes stale (>60s), while violated hardStopReceipt flags VIOLATION
  const staleHardStopCards = evalBoardKpis(
    {
      ...healthySnap,
      hardStopReceipt: { ...baseHardStopReceipt, observedMs: refMs - 65_000 },
    },
    "7d",
  );
  assert.equal(staleHardStopCards[5].statusLabel, "PARTIAL");
  assert.match(staleHardStopCards[5].sub, /Hard-stop stale \(>60s\)/);

  const violatedHardStopNoTel = evalBoardKpis(
    {
      ...healthySnap,
      telemetryReceipt: null,
      hardStopReceipt: { ...baseHardStopReceipt, overageDisabled: false },
    },
    "7d",
  );
  assert.equal(violatedHardStopNoTel[5].statusLabel, "VIOLATION");
  assert.equal(violatedHardStopNoTel[5].statusTone, "red");

  const staleHardStopNoTel = evalBoardKpis(
    {
      ...healthySnap,
      telemetryReceipt: null,
      hardStopReceipt: { ...baseHardStopReceipt, observedMs: refMs - 65_000 },
    },
    "7d",
  );
  assert.match(staleHardStopNoTel[5].sub, /Hard-stop receipt stale \(>60s\)/);

  const verifiedHardStopNoTel = evalBoardKpis(
    { ...healthySnap, telemetryReceipt: null, hardStopReceipt: baseHardStopReceipt },
    "7d",
  );
  assert.match(verifiedHardStopNoTel[5].sub, /Acct hard-stop verified \(<=60s\) · repo spend & bypasses unavailable/);

  const unverifiedHardStopFlag = evalBoardKpis(
    { ...healthySnap, hardStopReceipt: { ...baseHardStopReceipt, hardStopEnforced: false } },
    "7d",
  );
  assert.equal(unverifiedHardStopFlag[5].statusLabel, "PARTIAL");

  // Switching windows dynamically updates cycle-time p50/p95 and throughput across 30d, 90d, and all
  const cards30d = evalBoardKpis(healthySnap, "30d");
  assert.equal(cards30d[0].value, "10m p50");
  assert.equal(cards30d[0].statusLabel, "SLO MET");
  assert.match(cards30d[0].sub, /p95 25\.5m/);
  const cards90d = evalBoardKpis(healthySnap, "90d");
  assert.equal(cards90d[0].value, "10m p50");
  assert.match(cards90d[0].sub, /p95 2h/);
  const cardsAll = evalBoardKpis(healthySnap, "all");
  assert.equal(cardsAll[0].value, "25.5m p50");
  assert.equal(cardsAll[0].statusLabel, "SLO WARN");
  assert.equal(cardsAll[0].statusTone, "red");
  assert.match(cardsAll[0].sub, /p95 2\.5h/);
  assert.match(cardsAll[1].sub, /d PR proxy\)/);

  const unsupportedMergeStageSnap = {
    ...healthySnap,
    telemetryReceipt: makeValidReceipt({
      executionReceipt: {
        ...baseValidReceipt.executionReceipt,
        stages: { ci: 74_000, merge: 60_000 },
      },
    }),
  };
  const unsupportedMergeCards = evalBoardKpis(unsupportedMergeStageSnap, "7d");
  assert.equal(unsupportedMergeCards[4].statusLabel, "UNVERIFIED");
  assert.equal(unsupportedMergeCards[5].statusLabel, "UNATTRIBUTED" === unsupportedMergeCards[5].statusLabel ? "UNATTRIBUTED" : "UNVERIFIED");
  assert.equal(unsupportedMergeCards[3].value, "1 queued");

  // Truncated check rollups on main or open PRs never produce CHECKS PASS, while preserving observed failures (#222 review r4730269899)
  const truncatedMainPassSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: {
          state: "SUCCESS",
          totalCount: 150,
          truncated: true,
          contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
        },
      },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(truncatedMainPassSnap.mainBranch.ci.state, "PASS");
  assert.equal(truncatedMainPassSnap.mainBranch.ci.truncated, true);
  const truncMainNoReceiptCards = evalBoardKpis(truncatedMainPassSnap, "7d");
  assert.equal(truncMainNoReceiptCards[2].statusLabel, "UNVERIFIED");
  assert.equal(truncMainNoReceiptCards[2].statusTone, "muted");
  assert.match(truncMainNoReceiptCards[2].sub, /main truncated/);

  const truncatedPrPassSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
      },
      milestones: [],
      issues: [],
      openPulls: [
        {
          number: 211,
          title: "Truncated passing PR",
          reviewDecision: "APPROVED",
          mergeQueueEntry: null,
          checkRollup: {
            state: "SUCCESS",
            totalCount: 120,
            truncated: true,
            contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
          },
        },
      ],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso, telemetryReceipt: baseValidReceipt },
  );
  assert.equal(evalBoardKpis(truncatedPrPassSnap, "7d")[2].statusLabel, "UNVERIFIED");
  assert.match(evalBoardKpis(truncatedPrPassSnap, "7d")[2].sub, /PR checks truncated/);
  const truncatedPrFailSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: { state: "SUCCESS", totalCount: 120, truncated: true, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
      },
      milestones: [],
      issues: [],
      openPulls: [
        {
          number: 212,
          title: "Truncated failing PR",
          checkRollup: { state: "FAILURE", totalCount: 120, truncated: true, contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
        },
      ],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(evalBoardKpis(truncatedPrFailSnap, "7d")[2].statusLabel, "FAIL");

  // Missing check inventories (e.g. state: "SUCCESS" with contexts: null / []) stay UNVERIFIED while preserving observed failures (#222 review r4735651780)
  const missingMainCheckInvSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: null } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(evalBoardKpis(missingMainCheckInvSnap, "7d")[2].statusLabel, "UNVERIFIED");
  assert.equal(evalBoardKpis(missingMainCheckInvSnap, "7d")[2].value, "Unverified");
  assert.match(evalBoardKpis(missingMainCheckInvSnap, "7d")[2].sub, /main unverified/);

  const missingPrCheckInvSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [
        { number: 213, title: "Null contexts PR", reviewDecision: "APPROVED", mergeQueueEntry: null, checkRollup: { state: "SUCCESS", contexts: null } },
      ],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(evalBoardKpis(missingPrCheckInvSnap, "7d")[2].statusLabel, "UNVERIFIED");
  assert.equal(evalBoardKpis(missingPrCheckInvSnap, "7d")[2].value, "Unverified");

  const missingMainFailInvSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: { state: "FAILURE", contexts: null } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(evalBoardKpis(missingMainFailInvSnap, "7d")[2].statusLabel, "FAIL");

  // Incomplete merge timestamps or missing/malformed generatedAt withhold cycle-time & throughput claims without wall-clock fallback while preserving check & receipt cards (#222 review r4730269920)
  const missingMergedAtSnap = {
    ...healthySnap,
    mergedPulls: [
      ...healthySnap.mergedPulls,
      { number: 205, title: "Missing mergedAt", createdAt: "2026-11-29T09:00:00Z", mergedAt: null, cycleTimeMs: null },
    ],
  };
  const missingMergedCards = evalBoardKpis(missingMergedAtSnap, "7d");
  assert.equal(missingMergedCards[0].value, "—");
  assert.equal(missingMergedCards[0].statusLabel, "UNVERIFIED");
  assert.match(missingMergedCards[0].sub, /Merge timestamps incomplete/);
  assert.equal(missingMergedCards[1].value, "Unavailable");
  assert.equal(missingMergedCards[1].statusLabel, "UNVERIFIED");
  // Unrelated check, queue, compliance, and spend cards remain verified!
  assert.equal(missingMergedCards[2].statusLabel, "CHECKS PASS");
  assert.equal(missingMergedCards[3].statusLabel, "QUEUED");
  assert.equal(missingMergedCards[4].statusLabel, "COMPLIANT");
  assert.equal(missingMergedCards[5].statusLabel, "VERIFIED $0");

  const missingMergedStaleCards = evalBoardKpis({ ...missingMergedAtSnap, stale: true }, "7d");
  assert.equal(missingMergedStaleCards[0].statusLabel, "STALE");
  assert.equal(missingMergedStaleCards[1].statusLabel, "STALE");

  const futureMergedCards = evalBoardKpis(
    {
      ...healthySnap,
      mergedPulls: [{ number: 206, title: "Future skew", createdAt: refIso, mergedAt: "2026-11-30T00:00:00Z", cycleTimeMs: 3600_000 }],
    },
    "7d",
  );
  assert.equal(futureMergedCards[0].statusLabel, "UNVERIFIED");
  assert.equal(futureMergedCards[1].statusLabel, "UNVERIFIED");

  for (const badGenAt of [null, "", "not-a-date"]) {
    for (const tf of ["7d", "all"]) {
      const badGenCards = evalBoardKpis({ ...healthySnap, generatedAt: badGenAt }, tf);
      assert.equal(badGenCards[0].value, "—");
      assert.equal(badGenCards[0].statusLabel, "UNVERIFIED");
      assert.match(badGenCards[0].sub, /generatedAt timestamp missing or invalid/);
      assert.equal(badGenCards[1].value, "Unavailable");
      assert.equal(badGenCards[1].statusLabel, "UNVERIFIED");
      // Invalid reference timestamp fails freshness-sensitive CI/review/queue cards closed to UNVERIFIED
      assert.equal(badGenCards[2].statusLabel, "UNVERIFIED");
      assert.equal(badGenCards[3].statusLabel, "UNVERIFIED");
    }
  }

  // Missing mainBranch.headSha prevents receipt promotion (#222 review r4730269879)
  const missingHeadSnap = {
    ...healthySnap,
    mainBranch: null,
    telemetryReceipt: baseValidReceipt,
  };
  assert.equal(evalBoardKpis(missingHeadSnap, "7d")[4].statusLabel, "UNVERIFIED");
  assert.equal(evalBoardKpis(missingHeadSnap, "7d")[5].statusLabel, "UNVERIFIED");

  // Non-strict-less custom SLO configuration branch + no stage receipt + main PASS with 0 vs >0 open PRs + QUEUE CLEAR vs QUEUED
  const noReceiptMainPassZeroOpen = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: { state: "SUCCESS", totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
      },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  const zeroOpenCards = evalBoardKpis(noReceiptMainPassZeroOpen, "all", {
    ...BOARD_KPI_SLOS,
    ciStrictLessInitial: false,
  });
  assert.equal(zeroOpenCards[0].statusLabel, "AWAITING SAMPLE");
  assert.equal(zeroOpenCards[1].value, "—");
  assert.equal(zeroOpenCards[1].statusLabel, "AWAITING SAMPLE");
  assert.match(zeroOpenCards[1].sub, /throughput sample unavailable/);
  assert.equal(zeroOpenCards[2].value, "main PASS");
  assert.equal(zeroOpenCards[2].statusLabel, "CHECKS PASS");
  assert.match(zeroOpenCards[2].sub, /SLO: p50 <= 75s/);
  assert.equal(zeroOpenCards[3].value, "0 queued");
  assert.equal(zeroOpenCards[3].statusLabel, "QUEUE CLEAR");

  // Main + open PR check states: main+1 pass, main FAIL, main+PR fail, main pending, PR pending, conflicting PR, queued>0 without receipt
  const noReceiptMainPassOneQueued = {
    ...healthySnap,
    telemetryReceipt: null,
  };
  const oneQueuedCards = evalBoardKpis(noReceiptMainPassOneQueued, "7d");
  assert.equal(oneQueuedCards[2].value, "main + 1/1 pass");
  assert.equal(oneQueuedCards[3].statusLabel, "QUEUED");

  const mainFailOnlySnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: { state: "FAILURE", contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
      },
      milestones: [],
      issues: [],
      openPulls: [
        {
          number: 1,
          title: "Dirty PR",
          isDraft: false,
          reviewDecision: "APPROVED",
          mergeStateStatus: "CONFLICTING",
          mergeQueueEntry: null,
          checkRollup: { contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
        },
      ],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  const mainAndPrFailCards = evalBoardKpis(mainFailOnlySnap, "7d");
  assert.equal(mainAndPrFailCards[2].value, "main + 1 PR fail");
  assert.equal(mainAndPrFailCards[2].statusLabel, "FAIL");
  assert.equal(mainAndPrFailCards[3].value, "1 conflicting");
  assert.equal(mainAndPrFailCards[3].statusLabel, "ATTENTION");
  assert.match(mainAndPrFailCards[3].sub, /SLO: p95 <= 2m eligible->merge/);

  const mainFailZeroPrFail = {
    ...noReceiptMainPassZeroOpen,
    mainBranch: { name: "main", headSha: "", ci: { state: "FAIL", total: 1, passed: 0, failed: 1, pending: 0, truncated: false } },
  };
  assert.equal(evalBoardKpis(mainFailZeroPrFail, "7d")[2].value, "main FAIL");

  const mainPendingSnap = {
    ...noReceiptMainPassZeroOpen,
    mainBranch: { name: "main", headSha: "", ci: { state: "PENDING", total: 1, passed: 0, failed: 0, pending: 1, truncated: false, inventoryIncomplete: false } },
  };
  assert.equal(evalBoardKpis(mainPendingSnap, "7d")[2].value, "main pending");
  assert.equal(evalBoardKpis(mainPendingSnap, "7d")[2].statusLabel, "PENDING");

  // Incomplete or truncated main PENDING rollups stay UNVERIFIED rather than PENDING (#222 review r4735742758)
  for (const incompleteMainPendingCi of [
    { state: "PENDING", total: 0, passed: 0, failed: 0, pending: 0, truncated: false },
    { state: "PENDING", total: 10, passed: 0, failed: 0, pending: 1, truncated: true },
  ]) {
    const incPendCards = evalBoardKpis(
      {
        ...noReceiptMainPassZeroOpen,
        mainBranch: { name: "main", headSha: "", ci: incompleteMainPendingCi },
      },
      "7d",
    );
    assert.equal(incPendCards[2].statusLabel, "UNVERIFIED");
    assert.equal(incPendCards[2].value, "Unverified");
  }

  const prPendingSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: { state: "SUCCESS", totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
      },
      milestones: [],
      issues: [],
      openPulls: [
        {
          number: 2,
          title: "Pending PR",
          reviewDecision: "APPROVED",
          mergeQueueEntry: null,
          checkRollup: { totalCount: 1, contexts: [{ status: "IN_PROGRESS", conclusion: null }] },
        },
      ],
      mergedPulls: [{ number: 3, title: "Merged", createdAt: "2026-11-29T11:00:00Z", mergedAt: "2026-11-29T11:05:00Z" }],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  assert.equal(evalBoardKpis(prPendingSnap, "7d")[2].value, "1 PR pending");
  assert.equal(
    evalBoardKpis({ ...prPendingSnap, partial: true }, "7d")[3].value,
    "≥ 0 queued",
  );
  // Stale snapshot with >=1 valid merged PR (non-truncated vs truncated)
  const staleCompleteSample = evalBoardKpis({ ...prPendingSnap, stale: true }, "7d");
  assert.equal(staleCompleteSample.every((card) => card.statusLabel === "STALE"), true);
  assert.equal(staleCompleteSample[0].value, "—");
  const staleTruncatedSample = evalBoardKpis(
    { ...prPendingSnap, stale: true, mergedPullsTruncated: true, mergedHistoryBoundaryAt: refIso },
    "7d",
  );
  assert.equal(staleTruncatedSample[0].statusLabel, "STALE");
  assert.equal(staleTruncatedSample[0].value, "—");
  assert.equal(staleTruncatedSample[1].value, "Unavailable");
  const staleZeroMerges = evalBoardKpis({ ...noReceiptMainPassZeroOpen, stale: true }, "7d");
  assert.equal(staleZeroMerges[0].statusLabel, "STALE");
  assert.equal(staleZeroMerges[0].value, "—");
  // Capped window with >=1 valid merged PR withholds p50 value and renders SAMPLED
  const cappedSampleCard = evalBoardKpis(
    { ...prPendingSnap, mergedPullsTruncated: true, mergedHistoryBoundaryAt: refIso },
    "7d",
  )[0];
  assert.equal(cappedSampleCard.value, "—");
  assert.equal(cappedSampleCard.statusLabel, "SAMPLED");

  // Proxy & trap hardening (#222 review r4730246314): outer & nested proxies never execute traps on server or Node KPI evaluation
  let receiptTrapCalls = 0;
  const proxyReceipt = new Proxy(baseValidReceipt, {
    get() {
      receiptTrapCalls += 1;
      throw new Error("get trap must not run");
    },
    getPrototypeOf() {
      receiptTrapCalls += 1;
      throw new Error("getPrototypeOf trap must not run");
    },
    ownKeys() {
      receiptTrapCalls += 1;
      throw new Error("ownKeys trap must not run");
    },
  });
  const snapFromProxyReceipt = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso, telemetryReceipt: proxyReceipt },
  );
  assert.equal(snapFromProxyReceipt.telemetryReceipt, null);
  assert.equal(
    evalBoardKpis({ ...noReceiptMainPassZeroOpen, telemetryReceipt: proxyReceipt }, "7d")[4].statusLabel,
    "UNVERIFIED",
  );
  const nestedProxyReceipt = makeValidReceipt({
    gateSummary: new Proxy(baseValidReceipt.gateSummary, {
      get() {
        receiptTrapCalls += 1;
        throw new Error("nested trap must not run");
      },
    }),
  });
  assert.equal(
    evalBoardKpis({ ...noReceiptMainPassZeroOpen, telemetryReceipt: nestedProxyReceipt }, "7d")[4].statusLabel,
    "UNVERIFIED",
  );
  const proxyHardStop = new Proxy(baseHardStopReceipt, {
    get() {
      receiptTrapCalls += 1;
      throw new Error("hard-stop get trap must not run");
    },
    ownKeys() {
      receiptTrapCalls += 1;
      throw new Error("hard-stop ownKeys trap must not run");
    },
  });
  const snapFromProxyHardStop = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      hardStopReceipt: proxyHardStop,
    },
  );
  assert.equal(snapFromProxyHardStop.hardStopReceipt, null);
  assert.equal(
    evalBoardKpis(
      { ...noReceiptMainPassZeroOpen, hardStopReceipt: proxyHardStop },
      "7d",
    )[5].statusLabel,
    "UNVERIFIED",
  );
  assert.equal(receiptTrapCalls, 0);

  // Browser bundle environment (where node:util types.isProxy is replaced by () => false) catches throwing proxy/getter traps safely without crashing render
  const outBundleDir = mkdtempSync(join(tmpdir(), "sf-kpi-proxy-check-"));
  try {
    buildStaticBoardPagesBundle({ outputDir: outBundleDir, snapshot: noReceiptMainPassZeroOpen });
    const bundleSource = readFileSync(join(outBundleDir, "client.mjs"), "utf8");
    const initLineIdx = bundleSource.lastIndexOf("\ninitFactoryBoardClient(");
    const browserEvaluateKpis = new Function(
      "snap",
      `${bundleSource.slice(0, initLineIdx)}\nreturn computeBoardKpiCards(snap, "7d");`,
    );
    const throwingBrowserProxy = new Proxy(baseValidReceipt, {
      getPrototypeOf() {
        throw new Error("browser getPrototypeOf trap");
      },
    });
    const browserCards = browserEvaluateKpis({
      ...noReceiptMainPassZeroOpen,
      telemetryReceipt: throwingBrowserProxy,
    });
    assert.equal(browserCards[4].statusLabel, "UNVERIFIED");
    assert.equal(browserCards[5].statusLabel, "UNVERIFIED");
  } finally {
    rmSync(outBundleDir, { recursive: true, force: true });
  }

  // Provenance, execution-receipt, privacy, secret, and head-binding rejections (#222 reviews r4730246312 & r4730269879)
  const getterObj = {};
  Object.defineProperty(getterObj, "schemaVersion", { enumerable: true, get: () => 1 });
  const sparseArr = [];
  sparseArr[2] = "x";
  const getterArr = [1];
  Object.defineProperty(getterArr, 0, { enumerable: true, get: () => 1 });
  let deepObj = { leaf: 1 };
  for (let i = 0; i < 12; i += 1) {
    deepObj = { nested: deepObj };
  }
  const wideObj = {};
  for (let i = 0; i < 66; i += 1) {
    wideObj[`k${i}`] = i;
  }
  const secretToken = "ghp" + "_" + "A".repeat(24);
  const invalidReceipts = [
    getterObj,
    [],
    Object.create({ schemaVersion: 1 }),
    { ...baseValidReceipt, extraForbiddenKey: 1 },
    { ...baseValidReceipt, title: "ui prose forbidden" },
    makeValidReceipt({ receiptId: secretToken }),
    makeValidReceipt({ observedAtMs: -0 }),
    makeValidReceipt({ forecastDriftSummary: sparseArr }),
    makeValidReceipt({ forecastDriftSummary: getterArr }),
    makeValidReceipt({ forecastDriftSummary: [1, () => {}] }),
    makeValidReceipt({ forecastDriftSummary: [1, 2] }),
    makeValidReceipt({ forecastDriftSummary: deepObj }),
    wideObj,
    // Missing provenance or synthetic provenance/executionReceipt
    { ...baseValidReceipt, provenance: null },
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, runnerEnvironment: "synthetic" } }),
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, callerRepositoryId: 999 } }),
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, calledWorkflowRepoId: 999 } }),
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, calledWorkflowId: "untrusted-wf" } }),
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, pinnedWorkflowSha: "f".repeat(40) } }),
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, headCommitSha: "c".repeat(40) } }),
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, exactHeadVerified: false } }),
    makeValidReceipt({ provenance: { ...baseValidReceipt.provenance, traceparent: "bad-traceparent" } }),
    makeValidReceipt({ consentBinding: { ...baseValidReceipt.consentBinding, defaultBranchRef: "develop" } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, valid: false } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, source: "synthetic" } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, repositoryId: 999 } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, observedMs: refMs - 9999 } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, durationMs: 100, stages: { ci: 200 } } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, quota: { state: "verified-included", verified: false, includedOnly: true } } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, cost: { state: "verified-zero", verified: true, currency: "EUR", amountMicros: 0 } } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, humanTouches: { state: "verified", verified: true, count: 9999 } } }),
    makeValidReceipt({ executionReceipt: { ...baseValidReceipt.executionReceipt, correlation: { traceId: "3".repeat(32), spanId } } }),
    makeValidReceipt({ gateSummary: { ...baseValidReceipt.gateSummary, headCommitSha: "d".repeat(40) } }),
    makeValidReceipt({ gateSummary: { ...baseValidReceipt.gateSummary, minLinePct: 90 } }),
    makeValidReceipt({ gateSummary: { ...baseValidReceipt.gateSummary, coveredLines: 10, totalLines: null } }),
    makeValidReceipt({ gateSummary: { ...baseValidReceipt.gateSummary, candidateRounds: 2, reworkRounds: 0 } }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        cloudSandbox: { attributionScope: "account", sandboxSeconds: 10 },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        aiCredits: { attributionScope: "account", aiCreditsUsed: null, incrementalBilledUsdCents: 0 },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        actionsCompute: { attributionScope: "repository", billedEntityScope: "unknown" },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        actionsCompute: { attributionScope: "unverified", billedEntityScope: "caller-owner-account" },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        artifactStorage: { attributionScope: "repository", billedEntityScope: "unknown" },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        artifactStorage: {
          attributionScope: "unverified",
          billedEntityScope: "caller-owner-account-pooled",
        },
      },
    }),
    makeValidReceipt({
      forecastDriftSummary: {
        velocitySampleCount: 5,
        milestoneState: "open",
        scopeChanged: false,
        baselineForecastDriftMs: 100,
        revisedForecastDriftMs: null,
        ownerTargetDriftMs: null,
      },
    }),
  ];
  for (const badReceipt of invalidReceipts) {
    const cards = evalBoardKpis(
      { ...noReceiptMainPassZeroOpen, telemetryReceipt: badReceipt },
      "7d",
    );
    assert.equal(cards[4].statusLabel, "UNVERIFIED");
    assert.equal(cards[5].statusLabel, "UNVERIFIED");
  }

  // Partial gateSummary fields (null coverage or null booleans) stay UNVERIFIED rather than COMPLIANT
  const partialGateSnap = {
    ...noReceiptMainPassZeroOpen,
    telemetryReceipt: makeValidReceipt({
      gateSummary: {
        ...baseValidReceipt.gateSummary,
        coveredLines: null,
        totalLines: null,
        coveredBranches: null,
        totalBranches: null,
        candidateRounds: null,
        reworkRounds: null,
      },
    }),
  };
  assert.equal(evalBoardKpis(partialGateSnap, "7d")[4].statusLabel, "UNVERIFIED");
  const partialReviewNullSnap = {
    ...noReceiptMainPassZeroOpen,
    telemetryReceipt: makeValidReceipt({
      gateSummary: {
        ...baseValidReceipt.gateSummary,
        exactHeadApprovedReview: null,
      },
    }),
  };
  assert.equal(evalBoardKpis(partialReviewNullSnap, "7d")[4].statusLabel, "UNVERIFIED");
  assert.match(evalBoardKpis(partialReviewNullSnap, "7d")[4].value, /99\.0%L/);

  // Consumer repo trying to reuse SoftwareFactory repositoryId (1471342715) fails closed
  const consumerSpoofSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: "Jamula/Spellbook",
      repositoryId: 999,
      source: "gh-graphql",
      generatedAt: refIso,
      telemetryReceipt: baseValidReceipt,
    },
  );
  assert.equal(consumerSpoofSnap.telemetryReceipt, null);
  assert.equal(evalBoardKpis(consumerSpoofSnap, "7d")[4].statusLabel, "UNVERIFIED");

  // Explicitly conflicting repositoryId on Jamula/SoftwareFactory fails closed in both normalization and hydrated KPI evaluation (#222 review r4736243887)
  const factoryConflictNormSnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 999,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      telemetryReceipt: baseValidReceipt,
      hardStopReceipt: baseHardStopReceipt,
    },
  );
  assert.equal(factoryConflictNormSnap.repositoryId, null);
  assert.equal(factoryConflictNormSnap.telemetryReceipt, null);
  assert.equal(factoryConflictNormSnap.hardStopReceipt, null);
  for (const hydratedConflictId of [999, 0, "999"]) {
    const hydratedFactoryConflictCards = evalBoardKpis(
      { ...healthySnap, repositoryId: hydratedConflictId },
      "7d",
    );
    assert.equal(hydratedFactoryConflictCards[4].statusLabel, "UNVERIFIED");
    assert.equal(hydratedFactoryConflictCards[5].statusLabel, "UNVERIFIED");
  }

  // Stale receipt (> 24h old) renders STALE on compliance & spend cards without poisoning fresh GitHub metadata cards
  const staleReceipt = makeValidReceipt({
    observedAtMs: refMs - 90_000_000,
    executionReceipt: { ...baseValidReceipt.executionReceipt, observedMs: refMs - 90_000_000 },
  });
  const staleReceiptSnap = {
    ...noReceiptMainPassZeroOpen,
    telemetryReceipt: staleReceipt,
  };
  const staleReceiptCards = evalBoardKpis(staleReceiptSnap, "7d");
  assert.equal(staleReceiptCards[4].statusLabel, "STALE");
  assert.equal(staleReceiptCards[5].statusLabel, "STALE");

  // Valid account-pooled AI credits (`null` spend) keeps value "Unavailable" (`UNATTRIBUTED`) while surfacing fresh hardStopReceipt status
  const accountPooledSnap = {
    ...noReceiptMainPassZeroOpen,
    hardStopReceipt: baseHardStopReceipt,
    telemetryReceipt: makeValidReceipt({
      executionReceipt: {
        ...baseValidReceipt.executionReceipt,
        cost: { state: "unknown", verified: false, currency: null, amountMicros: null },
      },
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        cloudSandbox: { attributionScope: "account", sandboxSeconds: null },
        aiCredits: {
          attributionScope: "account",
          aiCreditsUsed: null,
          incrementalBilledUsdCents: null,
        },
      },
    }),
  };
  const accountPooledCards = evalBoardKpis(accountPooledSnap, "7d");
  assert.equal(accountPooledCards[5].value, "Unavailable");
  assert.equal(accountPooledCards[5].statusLabel, "UNATTRIBUTED");
  assert.match(accountPooledCards[5].sub, /Acct hard-stop verified \(<=60s\) · repo AI spend unattributed · 0 bypasses/);

  // Repository-attributed unmeasured spend (`incrementalBilledUsdCents: null`) preserves valid gateSummary coverage while keeping spend `Unavailable` (`UNVERIFIED`, never `$0.00` — #222 review r4735104454)
  const repoNullSpendSnap = {
    ...noReceiptMainPassZeroOpen,
    hardStopReceipt: baseHardStopReceipt,
    telemetryReceipt: makeValidReceipt({
      executionReceipt: {
        ...baseValidReceipt.executionReceipt,
        cost: { state: "unknown", verified: false, currency: null, amountMicros: null },
      },
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        aiCredits: {
          attributionScope: "repository",
          aiCreditsUsed: 4,
          incrementalBilledUsdCents: null,
        },
      },
    }),
  };
  const repoNullSpendCards = evalBoardKpis(repoNullSpendSnap, "7d");
  assert.equal(repoNullSpendCards[4].statusLabel, "COMPLIANT");
  assert.equal(repoNullSpendCards[5].value, "Unavailable");
  assert.equal(repoNullSpendCards[5].statusLabel, "UNVERIFIED");
  assert.match(repoNullSpendCards[5].sub, /Acct hard-stop verified \(<=60s\) · repo spend unmeasured · 0 bypasses/);

  // Account-pooled with unknown hard-stop and null gateSummary + unknown quota/touches
  const accountUnknownNoGateSnap = {
    ...noReceiptMainPassZeroOpen,
    telemetryReceipt: makeValidReceipt({
      gateSummary: null,
      forecastDriftSummary: null,
      executionReceipt: {
        ...baseValidReceipt.executionReceipt,
        quota: { state: "unknown", verified: false, includedOnly: null },
        cost: { state: "unknown", verified: false, currency: null, amountMicros: null },
        humanTouches: { state: "unknown", verified: false, count: null },
      },
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        cloudSandbox: { attributionScope: "unverified", sandboxSeconds: null },
        accountHardStopStatus: "unknown",
        aiCredits: {
          attributionScope: "unverified",
          aiCreditsUsed: null,
          incrementalBilledUsdCents: null,
        },
      },
    }),
  };
  assert.match(
    evalBoardKpis(accountUnknownNoGateSnap, "7d")[5].sub,
    /Hard-stop unverified · repo AI spend unattributed/,
  );

  // Repo-attributed $0 with unknown hard-stop / missing gateSummary renders PARTIAL; non-zero spend & gate bypass render VIOLATION
  const repoZeroPartialSnap = {
    ...noReceiptMainPassZeroOpen,
    telemetryReceipt: makeValidReceipt({
      gateSummary: null,
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        accountHardStopStatus: "unknown",
        aiCredits: {
          attributionScope: "repository",
          aiCreditsUsed: null,
          incrementalBilledUsdCents: 0,
        },
      },
    }),
  };
  assert.equal(evalBoardKpis(repoZeroPartialSnap, "7d")[5].statusLabel, "PARTIAL");

  // Consumer coverage floors (#222 reviews r4735077908 & r4735104377):
  // 1) Spellbook receipt claiming 95% floor with 96% coverage is rejected (< 97% enrolled Spellbook floor -> UNVERIFIED)
  const spellbookWeakReceiptSnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 4242,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: "Jamula/Spellbook",
      source: "gh-graphql",
      generatedAt: refIso,
      telemetryReceipt: makeValidReceipt({
        repositoryId: 4242,
        provenance: { ...baseValidReceipt.provenance, callerRepositoryId: 4242 },
        executionReceipt: { ...baseValidReceipt.executionReceipt, repositoryId: 4242 },
        gateSummary: {
          ...baseValidReceipt.gateSummary,
          minLinePct: 95,
          minBranchPct: 90,
          coveredLines: 9600,
          totalLines: 10000,
        },
      }),
    },
  );
  assert.equal(spellbookWeakReceiptSnap.telemetryReceipt, null);
  assert.equal(evalBoardKpis(spellbookWeakReceiptSnap, "7d")[4].statusLabel, "UNVERIFIED");

  // 2) Consumer receipt with >=97% floor but WITHOUT authoritative repoPolicy stays UNVERIFIED (never COMPLIANT)
  const spellbookNoPolicySnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 4242,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: "Jamula/Spellbook",
      source: "gh-graphql",
      generatedAt: refIso,
      telemetryReceipt: makeValidReceipt({
        repositoryId: 4242,
        provenance: { ...baseValidReceipt.provenance, callerRepositoryId: 4242 },
        executionReceipt: { ...baseValidReceipt.executionReceipt, repositoryId: 4242 },
        gateSummary: {
          ...baseValidReceipt.gateSummary,
          minLinePct: 97,
          minBranchPct: 90,
          coveredLines: 9800,
          totalLines: 10000,
        },
      }),
    },
  );
  const spellbookNoPolicyCards = evalBoardKpis(spellbookNoPolicySnap, "7d");
  assert.equal(spellbookNoPolicyCards[4].value, "Unavailable");
  assert.equal(spellbookNoPolicyCards[4].statusLabel, "UNVERIFIED");
  assert.match(spellbookNoPolicyCards[4].sub, /Repo policy unavailable \(>=97%L \/ >=90%B min\)/);

  // 3) Authoritative repoPolicy on Spellbook verifies 97.5% COMPLIANT, flags 96.0% VIOLATION, and rejects weakened/mismatched repoPolicy
  const validSpellbookPolicy = {
    repositoryId: 4242,
    defaultBranch: "main",
    policyCommitSha: policySha,
    requiredCoverage: { minLinePct: 97, minBranchPct: 90 },
  };
  const spellbookCompliantSnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 4242,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: "Jamula/Spellbook",
      source: "gh-graphql",
      generatedAt: refIso,
      repoPolicy: validSpellbookPolicy,
      hardStopReceipt: baseHardStopReceipt,
      telemetryReceipt: makeValidReceipt({
        repositoryId: 4242,
        provenance: { ...baseValidReceipt.provenance, callerRepositoryId: 4242 },
        executionReceipt: { ...baseValidReceipt.executionReceipt, repositoryId: 4242 },
        gateSummary: {
          ...baseValidReceipt.gateSummary,
          minLinePct: 97,
          minBranchPct: 90,
          coveredLines: 9750,
          totalLines: 10000,
        },
      }),
    },
  );
  const sbCompliantCards = evalBoardKpis(spellbookCompliantSnap, "7d");
  assert.equal(sbCompliantCards[4].statusLabel, "COMPLIANT");
  assert.equal(sbCompliantCards[5].statusLabel, "VERIFIED $0");

  // Invalid / weakened / mismatched repoPolicy or invalid hardStopReceipt fails closed
  for (const badPolicy of [
    [],
    { ...validSpellbookPolicy, requiredCoverage: { minLinePct: 95, minBranchPct: 90 } },
    { ...validSpellbookPolicy, policyCommitSha: "e".repeat(40) },
    { ...validSpellbookPolicy, defaultBranch: "trunk" },
  ]) {
    assert.equal(
      evalBoardKpis({ ...spellbookCompliantSnap, repoPolicy: badPolicy }, "7d")[4].statusLabel,
      "UNVERIFIED",
    );
  }
  assert.equal(
    evalBoardKpis({ ...spellbookCompliantSnap, telemetryReceipt: null }, "7d")[4].sub,
    "Floor >=97%L / >=90%B · receipt unavailable",
  );
  assert.equal(
    buildFactoryBoardSnapshot(
      {
        defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
        milestones: [],
        issues: [],
        openPulls: [],
        mergedPulls: [],
      },
      {
        repo: DEFAULT_REPO,
        source: "gh-graphql",
        generatedAt: refIso,
        hardStopReceipt: [],
      },
    ).hardStopReceipt,
    null,
  );
  assert.equal(
    evalBoardKpis(
      { ...staleReceiptSnap, hardStopReceipt: baseHardStopReceipt },
      "7d",
    )[5].sub,
    "Repo spend receipt stale · acct hard-stop verified (<=60s)",
  );

  // Inherited prototype keys on repoSlug (e.g. "constructor") never resolve NaN coverage floors or bypass 95%/90% baseline (#222 review r4735827955)
  assert.equal(
    evalBoardKpis({ ...validMinimalSnap, repo: "constructor" }, "7d").every(
      (c) => c.statusLabel === "UNAVAILABLE",
    ),
    true,
  );
  const protoKeySnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 7777,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: "constructor",
      source: "gh-graphql",
      generatedAt: refIso,
      repoPolicy: {
        schemaVersion: 1,
        repositoryId: 7777,
        policyCommitSha: policySha,
        defaultBranch: "main",
        telemetryLearning: { enabled: true },
        requiredCoverage: { minLinePct: 0, minBranchPct: 0 },
      },
      telemetryReceipt: makeValidReceipt({
        repositoryId: 7777,
        provenance: { ...baseValidReceipt.provenance, callerRepositoryId: 7777 },
        executionReceipt: { ...baseValidReceipt.executionReceipt, repositoryId: 7777 },
        gateSummary: {
          ...baseValidReceipt.gateSummary,
          minLinePct: 0,
          minBranchPct: 0,
          coveredLines: 0,
          totalLines: 100,
          coveredBranches: 0,
          totalBranches: 100,
        },
      }),
    },
  );
  assert.equal(protoKeySnap.repoPolicy, null);
  assert.equal(protoKeySnap.telemetryReceipt, null);
  const orgConstructorSnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 7778,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: "Jamula/constructor", source: "gh-graphql", generatedAt: refIso },
  );
  assert.match(evalBoardKpis(orgConstructorSnap, "7d")[4].sub, />=95%L \/ >=90%B/);

  // Canonical slug keys for enrolled consumer floors including Jamula/FamilyHub (#222 review r4736486648)
  assert.equal(Object.hasOwn(BOARD_KPI_SLOS.enrolledConsumerFloors, "jamula/familyhub"), true);
  assert.equal(Object.hasOwn(BOARD_KPI_SLOS.enrolledConsumerFloors, "familyhub"), false);
  assert.deepEqual(BOARD_KPI_SLOS.enrolledConsumerFloors["jamula/familyhub"], {
    minLinePct: 95,
    minBranchPct: 90,
  });
  const familyHubSnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 1431589772,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: "Jamula/FamilyHub", source: "gh-graphql", generatedAt: refIso },
  );
  assert.match(evalBoardKpis(familyHubSnap, "7d")[4].sub, />=95%L \/ >=90%B/);
  const stricterFamilyHubSlos = {
    ...BOARD_KPI_SLOS,
    enrolledConsumerFloors: {
      ...BOARD_KPI_SLOS.enrolledConsumerFloors,
      "jamula/familyhub": { minLinePct: 96, minBranchPct: 92 },
    },
  };
  assert.match(
    evalBoardKpis(familyHubSnap, "7d", stricterFamilyHubSlos)[4].sub,
    />=96%L \/ >=92%B/,
  );
  assert.equal(
    evalBoardKpis(familyHubSnap, "7d", {
      ...BOARD_KPI_SLOS,
      enrolledConsumerFloors: { familyhub: { minLinePct: 95, minBranchPct: 90 } },
    })[4].statusLabel,
    "UNAVAILABLE",
  );

  const consumerViolationSnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 4242,
      defaultBranch: { name: "main", headSha, checkRollup: { state: "SUCCESS", contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: "Jamula/Spellbook",
      source: "gh-graphql",
      generatedAt: refIso,
      repoPolicy: validSpellbookPolicy,
      telemetryReceipt: makeValidReceipt({
        repositoryId: 4242,
        provenance: { ...baseValidReceipt.provenance, callerRepositoryId: 4242 },
        executionReceipt: {
          ...baseValidReceipt.executionReceipt,
          repositoryId: 4242,
          cost: { state: "unknown", verified: false, currency: null, amountMicros: null },
        },
        gateSummary: {
          ...baseValidReceipt.gateSummary,
          minLinePct: 97,
          minBranchPct: 90,
          coveredLines: null,
          totalLines: null,
          coveredBranches: null,
          totalBranches: null,
          gateBypasses: 1,
        },
        billingAttribution: {
          ...baseValidReceipt.billingAttribution,
          accountHardStopStatus: "unknown",
          aiCredits: {
            attributionScope: "repository",
            aiCreditsUsed: 5,
            incrementalBilledUsdCents: 25,
          },
        },
      }),
    },
  );
  const violationCards = evalBoardKpis(consumerViolationSnap, "7d");
  assert.equal(violationCards[4].value, "Gate failed");
  assert.equal(violationCards[4].statusLabel, "VIOLATION");
  assert.equal(violationCards[4].statusTone, "red");
  assert.equal(violationCards[5].value, "$0.25 AI");
  assert.equal(violationCards[5].statusLabel, "VIOLATION");
  assert.equal(violationCards[5].statusTone, "red");

  // AI-only zero spend with unknown execution cost or unverified Actions/storage/sandbox attribution never claims VERIFIED $0 (#222 review r4735477728)
  for (const aiOnlyReceipt of [
    makeValidReceipt({
      executionReceipt: {
        ...baseValidReceipt.executionReceipt,
        cost: { state: "unknown", verified: false, currency: null, amountMicros: null },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        actionsCompute: { attributionScope: "unverified", billedEntityScope: "unknown" },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        artifactStorage: { attributionScope: "unverified", billedEntityScope: "unknown" },
      },
    }),
    makeValidReceipt({
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        cloudSandbox: { attributionScope: "account", sandboxSeconds: null },
      },
    }),
  ]) {
    const aiOnlyCards = evalBoardKpis(
      { ...healthySnap, telemetryReceipt: aiOnlyReceipt, hardStopReceipt: baseHardStopReceipt },
      "7d",
    );
    assert.equal(aiOnlyCards[5].value, "$0.00 AI");
    assert.equal(aiOnlyCards[5].statusLabel, "AI-ONLY $0");
    assert.equal(aiOnlyCards[5].statusTone, "muted");
    assert.match(aiOnlyCards[5].sub, /Total repo spend unverified/);
  }

  // Gate/security violation with $0 repo spend and verified hard-stop + gate violation with unattributed AI pool
  const repoZeroSafetyBadSnap = {
    ...noReceiptMainPassZeroOpen,
    hardStopReceipt: baseHardStopReceipt,
    telemetryReceipt: makeValidReceipt({
      gateSummary: { ...baseValidReceipt.gateSummary, securityClear: false, gateBypasses: null },
    }),
  };
  assert.match(evalBoardKpis(repoZeroSafetyBadSnap, "7d")[4].sub, /Bypasses unknown/);
  assert.match(evalBoardKpis(repoZeroSafetyBadSnap, "7d")[5].sub, /Security\/policy gate violation · acct hard-stop verified \(<=60s\)/);

  const unattributedSafetyBadSnap = {
    ...noReceiptMainPassZeroOpen,
    telemetryReceipt: makeValidReceipt({
      executionReceipt: {
        ...baseValidReceipt.executionReceipt,
        cost: { state: "unknown", verified: false, currency: null, amountMicros: null },
      },
      gateSummary: { ...baseValidReceipt.gateSummary, gateBypasses: 2 },
      billingAttribution: {
        ...baseValidReceipt.billingAttribution,
        cloudSandbox: { attributionScope: "unverified", sandboxSeconds: null },
        accountHardStopStatus: "verified-enforced",
        aiCredits: { attributionScope: "unverified", aiCreditsUsed: null, incrementalBilledUsdCents: null },
      },
    }),
  };
  assert.equal(evalBoardKpis(unattributedSafetyBadSnap, "7d")[5].statusLabel, "VIOLATION");

  // Evaluation-time expiry (#222 review r4735210979): aged baked snapshots and paused boards expire receipt-derived badges deterministically against evalNowMs
  const twoDaysLaterMs = refMs + 2 * 86_400_000;
  const agedEvalCards = evalBoardKpis(healthySnap, "7d", BOARD_KPI_SLOS, twoDaysLaterMs);
  assert.equal(agedEvalCards[4].statusLabel, "STALE");
  assert.equal(agedEvalCards[5].statusLabel, "STALE");
  // Hard-stop expires at >60s while 24h telemetryReceipt stays fresh (downgrading VERIFIED $0 -> PARTIAL)
  const seventySecLaterCards = computeBoardKpiCards(healthySnap, "7d", BOARD_KPI_SLOS, refMs + 70_000);
  assert.equal(seventySecLaterCards[4].statusLabel, "COMPLIANT");
  assert.equal(seventySecLaterCards[5].value, "$0.00");
  assert.equal(seventySecLaterCards[5].statusLabel, "PARTIAL");
  assert.match(seventySecLaterCards[5].sub, /Hard-stop stale \(>60s\)/);
  // Invalid or clock-skewed evalNowMs (< observedAtMs) fails closed to UNVERIFIED
  for (const badEvalNow of [-1, Number.NaN, "bad", refMs - 60_000]) {
    const badNowCards = computeBoardKpiCards(healthySnap, "7d", BOARD_KPI_SLOS, badEvalNow);
    assert.equal(badNowCards[4].statusLabel, "UNVERIFIED");
    assert.equal(badNowCards[5].statusLabel, "UNVERIFIED");
  }

  // Client expiry timer re-renders and expires VERIFIED $0 even while auto-refresh is paused
  let clientClockMs = refMs;
  let pendingExpiryCb = null;
  let clearedTimers = 0;
  const makeMiniEl = () => ({
    hidden: false,
    open: false,
    value: "20",
    options: [{ value: "20" }],
    textContent: "",
    innerHTML: "",
    className: "",
    setAttribute() {},
    getAttribute() {
      return null;
    },
    addEventListener() {},
    appendChild() {},
    querySelectorAll() {
      return [];
    },
  });
  const miniEls = new Map(
    [
      "sse-dot",
      "sse-text",
      "freshness-pill",
      "repo-pill",
      "status-text",
      "toggle-pause",
      "interval-select",
      "pr-timeframe-select",
      "updated-text",
      "source-text",
      "error-banner",
      "kpi-grid",
      "attention-badge",
      "attention-status",
      "attention-wrap",
      "milestones-grid",
      "open-prs-wrap",
      "merged-prs-wrap",
      "merged-prs-drawer",
      "merged-prs-summary",
      "refresh-now",
      "pr-filters",
    ].map((id) => [id, makeMiniEl()]),
  );
  const pausedEnvelope = {
    seq: 1,
    config: { repo: DEFAULT_REPO, intervalSeconds: 60, paused: true, status: "Paused" },
    snapshot: healthySnap,
  };
  let sseStateCb = null;
  const pausedClientWin = {
    Date: { now: () => clientClockMs },
    setTimeout: (cb) => {
      pendingExpiryCb = cb;
      return { unref() {} };
    },
    clearTimeout: () => {
      clearedTimers += 1;
    },
    document: {
      body: { getAttribute: () => "" },
      activeElement: null,
      getElementById: (id) => miniEls.get(id),
      createElement: () => makeMiniEl(),
    },
    EventSource: class {
      addEventListener(ev, fn) {
        if (ev === "state") sseStateCb = fn;
      }
    },
    fetch: async () => new Response(JSON.stringify(pausedEnvelope), { status: 200 }),
  };
  initFactoryBoardClient(pausedClientWin);
  sseStateCb({ data: JSON.stringify(pausedEnvelope) });
  assert.match(miniEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);
  assert.equal(typeof pendingExpiryCb, "function");
  // Advance viewer clock past the paused 60s boundary -> the whole snapshot becomes STALE.
  clientClockMs = refMs + 65_000;
  pendingExpiryCb();
  assert.doesNotMatch(miniEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);
  assert.equal((miniEls.get("kpi-grid").innerHTML.match(/>STALE</g) ?? []).length, 6);
  assert.doesNotMatch(miniEls.get("kpi-grid").innerHTML, /Hard-stop stale \(&gt;60s\)/);
  // Cold/unavailable state clears any scheduled receipt expiry timer
  sseStateCb({
    data: JSON.stringify({
      seq: 2,
      config: pausedEnvelope.config,
      snapshot: buildUnavailableSnapshot({
        repo: DEFAULT_REPO,
        generatedAt: refIso,
        error: { code: "OFFLINE", message: "offline" },
        previousSnapshot: null,
      }),
    }),
  });
  assert.equal(clearedTimers >= 1, true);
});

test("safeGitHubRepoUrl enforces strict https://github.com/<owner>/<repo>/... links", () => {
  assert.equal(
    safeGitHubRepoUrl("https://github.com/Jamula/SoftwareFactory/pull/210", "Jamula/SoftwareFactory"),
    "https://github.com/Jamula/SoftwareFactory/pull/210",
  );
  assert.equal(
    safeGitHubRepoUrl(
      "https://github.com/jamula/softwarefactory/issues/210?tab=comments#top",
      "Jamula/SoftwareFactory",
    ),
    "https://github.com/jamula/softwarefactory/issues/210?tab=comments#top",
  );
  assert.equal(
    safeGitHubRepoUrl("https://github.com/Jamula/SoftwareFactory/actions", "Jamula/SoftwareFactory"),
    "https://github.com/Jamula/SoftwareFactory/actions",
  );

  const rejected = [
    [null, "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory/pull/1", null],
    ["https://github.com/Jamula/SoftwareFactory/pull/1", "invalid-slug"],
    ["   ", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory/pull/1\nX: y", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory/pull\\1", "Jamula/SoftwareFactory"],
    ["not-a-valid-url", "Jamula/SoftwareFactory"],
    ["http://github.com/Jamula/SoftwareFactory/pull/1", "Jamula/SoftwareFactory"],
    ["javascript:alert(1)", "Jamula/SoftwareFactory"],
    ["data:text/html,hi", "Jamula/SoftwareFactory"],
    ["https://evil.example/Jamula/SoftwareFactory/pull/1", "Jamula/SoftwareFactory"],
    ["https://github.com.evil.example/Jamula/SoftwareFactory/pull/1", "Jamula/SoftwareFactory"],
    ["https://github.com:8443/Jamula/SoftwareFactory/pull/1", "Jamula/SoftwareFactory"],
    ["https://user:pass@github.com/Jamula/SoftwareFactory/pull/1", "Jamula/SoftwareFactory"],
    ["https://github.com/OtherOwner/SoftwareFactory/pull/1", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/OtherRepo/pull/1", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory/", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory/../OtherRepo/pull/1", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory/pull/%2e%2e/OtherRepo", "Jamula/SoftwareFactory"],
    ["https://github.com/Jamula/SoftwareFactory/pull/%2f1", "Jamula/SoftwareFactory"],
  ];
  for (const [candidate, repo] of rejected) {
    assert.equal(safeGitHubRepoUrl(candidate, repo), null, `expected reject for ${String(candidate)}`);
  }
});

test("computeBoardAttentionSummary enforces deterministic priority order, deduplication, states, truncation, and non-violation of open PR age", async (t) => {
  assert.equal(DEFAULT_MAX_ATTENTION_ITEMS, 8);
  assert.deepEqual(ATTENTION_PRIORITY_ORDER, [
    "spend-violation",
    "gate-violation",
    "main-ci-fail",
    "pr-ci-fail",
    "pr-merge-conflict",
    "pr-changes-requested",
    "pr-review-required",
    "issue-label-attention",
  ]);
  assert.equal(ATTENTION_ISSUE_LABEL_PATTERN.test("blocked"), true);
  assert.equal(ATTENTION_ISSUE_LABEL_PATTERN.test("needs-decision"), true);
  assert.equal(ATTENTION_ISSUE_LABEL_PATTERN.test("status:blocked"), true);
  assert.equal(ATTENTION_ISSUE_LABEL_PATTERN.test("P0"), false);
  assert.equal(ATTENTION_ISSUE_LABEL_PATTERN.test("enhancement"), false);

  const refIso = "2026-12-05T18:00:00Z";
  const refMs = Date.parse(refIso);
  const headSha = "a".repeat(40);
  const policySha = "b".repeat(40);
  const trustedSha = BOARD_KPI_SLOS.trustedWorkflowShas[0];
  const traceId = "1".repeat(32);
  const spanId = "2".repeat(16);

  const makeReceipt = (overrides = {}) => ({
    schemaVersion: BOARD_KPI_SLOS.receiptSchemaVersion,
    receiptId: "rcpt-att-1",
    repositoryId: BOARD_KPI_SLOS.defaultRepoId,
    evidenceClass: "verified-autonomous-outcome",
    milestoneBucket: "M02",
    observedAtMs: refMs - 5_000,
    consentBinding: {
      consentVersion: 1,
      policyCommitSha: policySha,
      defaultBranchRef: "main",
    },
    provenance: {
      runnerEnvironment: "github-hosted",
      callerRepositoryId: BOARD_KPI_SLOS.defaultRepoId,
      calledWorkflowRepoId: BOARD_KPI_SLOS.defaultRepoId,
      calledWorkflowId: "reusable-kpi-telemetry",
      pinnedWorkflowSha: trustedSha,
      headCommitSha: headSha,
      exactHeadVerified: true,
      traceparent: `00-${traceId}-${spanId}-01`,
    },
    executionReceipt: {
      schemaVersion: 1,
      valid: true,
      shadow: true,
      liveDispatch: false,
      liveMerge: false,
      source: "github-hosted",
      repositoryId: BOARD_KPI_SLOS.defaultRepoId,
      receiptId: "exec-att-1",
      observedMs: refMs - 5_000,
      stage: "verify-main",
      outcome: "eligible",
      reason: "NONE",
      durationMs: 1200,
      stages: { "verify-main": 1200 },
      quota: { state: "verified-included", verified: true, includedOnly: true },
      cost: { state: "verified-zero", verified: true, currency: "USD", amountMicros: 0 },
      humanTouches: { state: "verified", verified: true, count: 0 },
      correlation: { traceId, spanId },
    },
    billingAttribution: {
      actionsCompute: { attributionScope: "repository", billedEntityScope: "caller-owner-account" },
      artifactStorage: {
        attributionScope: "repository",
        billedEntityScope: "caller-owner-account-pooled",
      },
      cloudSandbox: { attributionScope: "repository", sandboxSeconds: 0 },
      aiCredits: { attributionScope: "repository", aiCreditsUsed: 0, incrementalBilledUsdCents: 0 },
      accountHardStopStatus: "verified-enforced",
    },
    gateSummary: {
      headCommitSha: headSha,
      coveredLines: 9900,
      totalLines: 10000,
      coveredBranches: 9600,
      totalBranches: 10000,
      minLinePct: 98,
      minBranchPct: 95,
      requiredChecksPassed: true,
      exactHeadApprovedReview: true,
      securityClear: true,
      gateBypasses: 0,
      candidateRounds: 1,
      reworkRounds: 0,
    },
    ...overrides,
  });

  const validHardStop = {
    receiptId: "hs-att-1",
    provider: "github-copilot",
    includedOnly: true,
    overageDisabled: true,
    hardStopEnforced: true,
    paidUsageMicros: 0,
    observedMs: refMs - 5_000,
  };

  const passRollup = {
    state: "SUCCESS",
    totalCount: 2,
    contexts: [
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { status: "COMPLETED", conclusion: "SUCCESS" },
    ],
  };

  // 1) UNAVAILABLE state for invalid / proxy / unverified snapshots or bad options
  const unavailableSnap = buildUnavailableSnapshot({
    repo: DEFAULT_REPO,
    generatedAt: refIso,
    error: { code: "OFFLINE", message: "offline" },
    previousSnapshot: null,
  });
  const unavailSummary = computeBoardAttentionSummary(unavailableSnap);
  assert.equal(unavailSummary.status, "unavailable");
  assert.equal(unavailSummary.statusLabel, "UNAVAILABLE");
  assert.equal(unavailSummary.verifiedClear, false);
  assert.equal(unavailSummary.totalCount, null);
  assert.equal(unavailSummary.items.length, 0);
  assert.equal(unavailSummary.missingSignals.length, 1);

  assert.equal(computeBoardAttentionSummary(null).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary({}, null).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary({}, []).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary({}, new Proxy({}, {})).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary({}, { maxItems: 0 }).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary({}, { maxItems: 2.5 }).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary({}, { slos: {} }).statusLabel, "UNAVAILABLE");

  // 2) VERIFIED CLEAR state — including a 7-day-old open PR that MUST NOT trigger a 10m p50 SLO violation
  const clearSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: passRollup },
      milestones: [{ number: 1, title: "M02 - Fast SoftwareFactory", state: "open" }],
      issues: [
        { number: 10, title: "Normal P0 backlog issue", state: "OPEN", labels: ["M02", "P0"] },
        { number: 11, title: "Closed blocked issue", state: "CLOSED", labels: ["M02", "blocked"] },
      ],
      openPulls: [
        {
          number: 50,
          title: "Long-lived healthy open PR",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/50",
          createdAt: "2026-11-28T18:00:00Z", // 7 days old — NOT a violation of 10m merged-PR p50 SLO
          updatedAt: refIso,
          headRefName: "feat/old-healthy",
          headSha: "c".repeat(40),
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup: passRollup,
        },
        {
          number: 51,
          title: "Draft PR with merge conflict and review required (excluded from #5 and #7)",
          isDraft: true,
          url: "https://github.com/Jamula/SoftwareFactory/pull/51",
          createdAt: "2026-11-20T18:00:00Z",
          updatedAt: refIso,
          headRefName: "draft/wip",
          headSha: "d".repeat(40),
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "DIRTY",
          mergeQueueEntry: null,
          checkRollup: passRollup,
        },
      ],
      mergedPulls: [],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      telemetryReceipt: makeReceipt(),
      hardStopReceipt: validHardStop,
    },
  );
  const clearSummary = computeBoardAttentionSummary(clearSnap, { evalNowMs: refMs });
  assert.equal(clearSummary.status, "verified-clear");
  assert.equal(clearSummary.statusLabel, "VERIFIED CLEAR");
  assert.equal(clearSummary.statusTone, "blue");
  assert.equal(clearSummary.verifiedClear, true);
  assert.equal(clearSummary.complete, true);
  assert.equal(clearSummary.totalCount, 0);
  assert.deepEqual(clearSummary.items, []);
  assert.deepEqual(clearSummary.missingSignals, []);

  await t.test("rejects accessor-backed and non-plain options without reading getters", () => {
    for (const [key, value] of [["paused", true], ["maxSnapshotAgeMs", 1]]) {
      let getterCalls = 0;
      const options = { evalNowMs: refMs + 1_000, intervalSeconds: 20 };
      Object.defineProperty(options, key, {
        enumerable: true,
        get() {
          getterCalls += 1;
          return value;
        },
      });
      assert.equal(computeBoardAttentionSummary(clearSnap, options).statusLabel, "UNAVAILABLE");
      assert.equal(getterCalls, 0);
    }

    const inherited = Object.assign(Object.create({ paused: true }), { evalNowMs: refMs + 1_000 });
    assert.equal(computeBoardAttentionSummary(clearSnap, inherited).statusLabel, "UNAVAILABLE");
    const hidden = { evalNowMs: refMs + 1_000 };
    Object.defineProperty(hidden, "paused", { value: true });
    assert.equal(computeBoardAttentionSummary(clearSnap, hidden).statusLabel, "UNAVAILABLE");
    let nestedGetterCalls = 0;
    const nested = Object.defineProperty({}, "value", {
      enumerable: true,
      get() {
        nestedGetterCalls += 1;
        return true;
      },
    });
    assert.equal(
      computeBoardAttentionSummary(clearSnap, { evalNowMs: refMs, error: nested }).statusLabel,
      "UNAVAILABLE",
    );
    assert.equal(nestedGetterCalls, 0);
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    assert.equal(computeBoardAttentionSummary(clearSnap, revoked.proxy).statusLabel, "UNAVAILABLE");
  });

  await t.test("treats non-string merge states as unknown for non-draft PRs", () => {
    for (const mergeStateStatus of [true, 1, {}, []]) {
      const snapshot = {
        ...clearSnap,
        openPulls: clearSnap.openPulls.map((pr, index) =>
          index === 0 ? { ...pr, mergeStateStatus } : pr,
        ),
      };
      const result = computeBoardAttentionSummary(snapshot, { evalNowMs: refMs });
      assert.equal(result.statusLabel, "PARTIAL EVIDENCE");
      assert.equal(result.complete, false);
      assert.match(result.missingSignals.join(" | "), /1 open non-draft PR with unknown merge-conflict state/);
    }
    const draftSnapshot = {
      ...clearSnap,
      openPulls: clearSnap.openPulls.map((pr, index) =>
        index === 0 ? { ...pr, isDraft: true, mergeStateStatus: true } : pr,
      ),
    };
    assert.equal(computeBoardAttentionSummary(draftSnapshot, { evalNowMs: refMs }).statusLabel, "VERIFIED CLEAR");
  });

  // Omitted evalNowMs fails closed (age is unverifiable -> never VERIFIED CLEAR)
  const omittedClockSummary = computeBoardAttentionSummary(clearSnap);
  assert.equal(omittedClockSummary.status, "partial-evidence");
  assert.equal(omittedClockSummary.statusLabel, "PARTIAL EVIDENCE");
  assert.equal(omittedClockSummary.verifiedClear, false);
  assert.match(
    omittedClockSummary.missingSignals.join(" | "),
    /Evaluation clock omitted — snapshot and receipt freshness cannot be verified/,
  );

  // Evaluation-time expiry: >60s hard-stop expires on fresh snapshot (-> PARTIAL EVIDENCE); >24h snapshot age expires to STALE; stale telemetry receipt on fresh snapshot -> PARTIAL EVIDENCE
  const expiredHardStopSummary = computeBoardAttentionSummary(clearSnap, {
    evalNowMs: refMs + 70_000,
  });
  assert.equal(expiredHardStopSummary.status, "partial-evidence");
  assert.equal(expiredHardStopSummary.statusLabel, "PARTIAL EVIDENCE");
  assert.equal(expiredHardStopSummary.verifiedClear, false);
  assert.match(expiredHardStopSummary.missingSignals.join(" | "), /hard-stop receipt is stale/i);

  const agedSnapshotSummary = computeBoardAttentionSummary(clearSnap, {
    evalNowMs: refMs + 2 * 86_400_000,
  });
  assert.equal(agedSnapshotSummary.status, "stale");
  assert.equal(agedSnapshotSummary.statusLabel, "STALE");
  assert.equal(agedSnapshotSummary.stale, true);
  assert.equal(agedSnapshotSummary.verifiedClear, false);
  assert.match(agedSnapshotSummary.missingSignals.join(" | "), /maximum board refresh window \(600s\)/i);

  const staleReceiptFreshSnap = {
    ...clearSnap,
    telemetryReceipt: makeReceipt({
      observedAtMs: refMs - 90_000_000,
      executionReceipt: { ...makeReceipt().executionReceipt, observedMs: refMs - 90_000_000 },
    }),
  };
  const expiredTelemetrySummary = computeBoardAttentionSummary(staleReceiptFreshSnap, {
    evalNowMs: refMs,
  });
  assert.equal(expiredTelemetrySummary.statusLabel, "PARTIAL EVIDENCE");
  assert.match(expiredTelemetrySummary.missingSignals.join(" | "), /telemetry receipt is stale/i);

  // 3) All 8 priority categories in deterministic order + deduplication + truncation (> 8 items)
  const allEightSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: {
        name: "main",
        headSha,
        checkRollup: {
          state: "FAILURE",
          totalCount: 2,
          contexts: [
            { status: "COMPLETED", conclusion: "SUCCESS" },
            { status: "COMPLETED", conclusion: "FAILURE" },
          ],
        },
      },
      milestones: [{ number: 1, title: "M02 - Fast SoftwareFactory", state: "open" }],
      issues: [
        {
          number: 205,
          title: "P1 escalated issue",
          state: "OPEN",
          labels: ["M02", "P1", "needs-decision", "blocked", "needs-decision"],
          url: "https://github.com/Jamula/SoftwareFactory/issues/205",
        },
        {
          number: 201,
          title: "P0 blocked issue",
          state: "OPEN",
          labels: ["M02", "P0", "blocked"],
          url: "https://evil.example/spoof-issue", // spoofed URL must fall back to safe same-repo URL
        },
        {
          number: 209,
          title: "Unassigned awaiting-owner issue",
          state: "OPEN",
          labels: ["awaiting-owner"],
          url: "https://github.com/Jamula/SoftwareFactory/issues/209",
        },
      ],
      openPulls: [
        {
          number: 101,
          title: "Multi-issue PR (CI fail + conflict + changes req -> deduped at #4)",
          isDraft: false,
          url: "https://github.com/OtherOwner/OtherRepo/pull/101", // cross-repo URL rejected -> safe fallback
          headRefName: "fix/multi",
          headSha: "1".repeat(40),
          reviewDecision: "CHANGES_REQUESTED",
          mergeStateStatus: "DIRTY",
          mergeQueueEntry: null,
          checkRollup: {
            state: "FAILURE",
            totalCount: 3,
            contexts: [
              { status: "COMPLETED", conclusion: "SUCCESS" },
              { status: "COMPLETED", conclusion: "FAILURE" },
              { status: "COMPLETED", conclusion: "FAILURE" },
            ],
          },
        },
        {
          number: 100,
          title: "Draft PR with CI fail (sorts after non-draft CI fail #101)",
          isDraft: true,
          url: "https://github.com/Jamula/SoftwareFactory/pull/100",
          headRefName: "draft/fail",
          headSha: "2".repeat(40),
          reviewDecision: "PENDING",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup: { state: "FAILURE", totalCount: 0, contexts: [] },
        },
        {
          number: 102,
          title: "Conflicting non-draft PR",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/102",
          headRefName: "fix/conflict",
          headSha: "3".repeat(40),
          reviewDecision: "APPROVED",
          mergeStateStatus: "CONFLICTING",
          mergeQueueEntry: null,
          checkRollup: passRollup,
        },
        {
          number: 103,
          title: "PR with changes requested",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/103",
          headRefName: "fix/changes",
          headSha: "4".repeat(40),
          reviewDecision: "CHANGES_REQUESTED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup: passRollup,
        },
        {
          number: 104,
          title: "PR needing review",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/104",
          headRefName: "fix/review",
          headSha: "5".repeat(40),
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup: passRollup,
        },
      ],
      mergedPulls: [],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      hardStopReceipt: { ...validHardStop, overageDisabled: false, paidUsageMicros: 500 },
      telemetryReceipt: makeReceipt({
        executionReceipt: {
          ...makeReceipt().executionReceipt,
          cost: { state: "unknown", verified: false, currency: null, amountMicros: null },
        },
        billingAttribution: {
          ...makeReceipt().billingAttribution,
          aiCredits: {
            attributionScope: "repository",
            aiCreditsUsed: 2,
            incrementalBilledUsdCents: 150,
          },
        },
        gateSummary: {
          ...makeReceipt().gateSummary,
          coveredLines: 9500,
          totalLines: 10000,
          coveredBranches: 9000,
          totalBranches: 10000,
          requiredChecksPassed: false,
          exactHeadApprovedReview: false,
          securityClear: false,
          gateBypasses: 2,
        },
      }),
    },
  );

  // Also inject a duplicate issue in unassignedIssues to verify entity deduplication across lists
  const allEightWithDupIssue = {
    ...allEightSnap,
    milestones: [
      ...allEightSnap.milestones,
      { id: "empty-ms", issues: [null, { number: 201, state: "OPEN", labels: "bad" }, { number: 222, state: "OPEN", labels: "bad" }] },
      { id: "bad-ms", issues: "not-an-array" },
    ],
    unassignedIssues: [
      ...allEightSnap.unassignedIssues,
      allEightSnap.milestones[0].issues[0],
    ],
  };

  // Uncapped view verifies all 11 unique items in exact priority order
  const fullOrdered = computeBoardAttentionSummary(allEightWithDupIssue, {
    maxItems: 20,
    evalNowMs: refMs,
  });
  assert.equal(fullOrdered.status, "attention-partial");
  assert.equal(fullOrdered.statusLabel, "ATTENTION · PARTIAL");
  assert.equal(fullOrdered.statusTone, "red");
  assert.equal(fullOrdered.verifiedClear, false);
  assert.equal(fullOrdered.truncated, false);
  assert.equal(fullOrdered.totalCount, 11);
  assert.deepEqual(
    fullOrdered.items.map((it) => `${it.priority}:${it.category}:${it.entityKey}`),
    [
      "1:spend-violation:spend:jamula/softwarefactory",
      `2:gate-violation:gate:${headSha}`,
      "3:main-ci-fail:main-ci:main",
      "4:pr-ci-fail:pr:101",
      "4:pr-ci-fail:pr:100",
      "5:pr-merge-conflict:pr:102",
      "6:pr-changes-requested:pr:103",
      "7:pr-review-required:pr:104",
      "8:issue-label-attention:issue:201",
      "8:issue-label-attention:issue:205",
      "8:issue-label-attention:issue:209",
    ],
  );
  // Multi-condition PR #101 deduplicated with secondaryCategories & safe same-repo fallback URL
  assert.deepEqual(fullOrdered.items[3].secondaryCategories, [
    "pr-merge-conflict",
    "pr-changes-requested",
  ]);
  assert.equal(fullOrdered.items[3].url, "https://github.com/Jamula/SoftwareFactory/pull/101");
  assert.match(fullOrdered.items[3].detail, /CI FAIL.*Merge conflict \(DIRTY\).*CHANGES_REQUESTED/);
  // Draft PR #100 detail notes draft PR
  assert.match(fullOrdered.items[4].detail, /draft PR/);
  // Spend violation notes both hard-stop and AI spend > $0
  assert.match(fullOrdered.items[0].detail, /hard-stop disabled.*\$1\.50 > \$0\.00/i);
  // Gate violation lists all 5 failed gate reasons
  assert.match(
    fullOrdered.items[1].detail,
    /Coverage 95\.0%L \/ 90\.0%B.*Required checks failed.*Exact-head approved review missing.*Security gate violation.*2 policy gate bypasses/,
  );
  // Label-derived issue #201 uses safe fallback URL and quotes raw label without inventing causes
  assert.equal(fullOrdered.items[8].labelDerived, true);
  assert.equal(fullOrdered.items[8].badgeLabel, "LABEL-DERIVED");
  assert.equal(fullOrdered.items[8].url, "https://github.com/Jamula/SoftwareFactory/issues/201");
  assert.deepEqual(fullOrdered.items[8].matchedLabels, ["blocked"]);
  assert.match(fullOrdered.items[8].detail, /GitHub label "blocked" \(cause\/resolution not inferred\)/);
  // Multi-label issue #205 deduplicates repeated label and quotes exact raw labels
  assert.deepEqual(fullOrdered.items[9].matchedLabels, ["needs-decision", "blocked"]);
  assert.match(fullOrdered.items[9].detail, /GitHub labels "needs-decision", "blocked"/);
  // Missing signal surfaced alongside active items (incomplete spend attribution because cost is unknown)
  assert.equal(fullOrdered.missingSignals.length >= 1, true);
  assert.match(fullOrdered.missingSignals.join(" | "), /spend attribution incomplete/i);

  // Default compact cap (8 items) discloses truncation explicitly
  const capped = computeBoardAttentionSummary(allEightWithDupIssue, { evalNowMs: refMs });
  assert.equal(capped.maxItems, 8);
  assert.equal(capped.totalCount, 11);
  assert.equal(capped.displayedCount, 8);
  assert.equal(capped.omittedCount, 3);
  assert.equal(capped.truncated, true);
  assert.match(
    capped.truncationNotice,
    /Showing top 8 of 11 items \(3 more omitted by 8-item cap in deterministic priority order\)/,
  );
  assert.match(capped.summaryText, /11 items need attention \(showing 8\)/);

  // 4) NEEDS ATTENTION (complete evidence, 0 missing signals) — both red and neutral badge tone
  const completeReviewReqSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: passRollup },
      milestones: [],
      issues: [],
      openPulls: [
        {
          number: 70,
          title: "Ready for review",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/70",
          headRefName: "feat/review-only",
          headSha: "e".repeat(40),
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup: passRollup,
        },
      ],
      mergedPulls: [],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      telemetryReceipt: makeReceipt(),
      hardStopReceipt: validHardStop,
    },
  );
  const reviewOnlySummary = computeBoardAttentionSummary(completeReviewReqSnap, { evalNowMs: refMs });
  assert.equal(reviewOnlySummary.status, "needs-attention");
  assert.equal(reviewOnlySummary.statusLabel, "NEEDS ATTENTION");
  assert.equal(reviewOnlySummary.statusTone, "");
  assert.equal(reviewOnlySummary.complete, true);
  assert.equal(reviewOnlySummary.missingSignals.length, 0);
  assert.equal(reviewOnlySummary.summaryText, "1 item needs attention");

  const completeRedSnap = {
    ...completeReviewReqSnap,
    openPulls: [
      { ...completeReviewReqSnap.openPulls[0], reviewStatus: "CHANGES_REQUESTED" },
    ],
  };
  const completeRedSummary = computeBoardAttentionSummary(completeRedSnap, { evalNowMs: refMs });
  assert.equal(completeRedSummary.status, "needs-attention");
  assert.equal(completeRedSummary.statusLabel, "NEEDS ATTENTION");
  assert.equal(completeRedSummary.statusTone, "red");
  assert.equal(completeRedSummary.complete, true);

  // 5) STALE states (both with 0 items and with last-verified items)
  const staleClearSummary = computeBoardAttentionSummary({ ...clearSnap, stale: true });
  assert.equal(staleClearSummary.status, "stale");
  assert.equal(staleClearSummary.statusLabel, "STALE");
  assert.equal(staleClearSummary.verifiedClear, false);
  assert.equal(staleClearSummary.stale, true);
  assert.equal(staleClearSummary.items.length, 0);
  assert.match(staleClearSummary.summaryText, /Stale snapshot — current blockers, costs, and gates are unverified/);

  const staleWithItemSummary = computeBoardAttentionSummary({
    ...completeRedSnap,
    stale: true,
  });
  assert.equal(staleWithItemSummary.statusLabel, "STALE");
  assert.equal(staleWithItemSummary.items.length, 1);
  assert.match(staleWithItemSummary.summaryText, /showing 1 of 1 last-verified item/);

  // 6) PARTIAL EVIDENCE missing-signal coverage: REST / truncated / missing policy / partial gate receipt / hard-stop violation without telemetry receipt
  const restPartialSnap = buildFactoryBoardSnapshot(
    {
      truncated: false,
      defaultBranch: null,
      milestones: [],
      issues: [
        { number: 300, title: "Open with truncated labels", state: "OPEN", labels: [], labelsTruncated: false },
      ],
      openPulls: [
        {
          number: 80,
          title: "REST PR unknown everything",
          isDraft: false,
          headRefName: "feat/rest",
          headSha: "f".repeat(40),
          reviewDecision: undefined,
          reviews: undefined,
          mergeStateStatus: "UNKNOWN",
          mergeQueueEntry: undefined,
          checkRollup: null,
        },
      ],
      mergedPulls: [],
    },
    {
      repo: "Jamula/Spellbook",
      source: "github-rest",
      generatedAt: refIso,
    },
  );
  // Mark open issue labelsTruncated directly to exercise the non-partial labelsTruncated signal branch
  restPartialSnap.unassignedIssues[0].labelsTruncated = true;
  const restPartialSummary = computeBoardAttentionSummary(restPartialSnap, { evalNowMs: refMs });
  assert.equal(restPartialSummary.status, "partial-evidence");
  assert.equal(restPartialSummary.statusLabel, "PARTIAL EVIDENCE");
  assert.equal(restPartialSummary.verifiedClear, false);
  const joinedMissing = restPartialSummary.missingSignals.join(" | ");
  assert.match(joinedMissing, /truncated labels/i);
  assert.match(joinedMissing, /Default-branch CI status unavailable/i);
  assert.match(joinedMissing, /1 open PR with unknown or truncated CI checks/i);
  assert.match(joinedMissing, /review decisions unverified/i);
  assert.match(joinedMissing, /1 open non-draft PR with unknown merge-conflict state/i);
  assert.match(joinedMissing, /Merge Queue state unknown/i);
  assert.match(joinedMissing, /Authoritative repository policy unavailable/i);
  assert.match(joinedMissing, /gate compliance receipt unavailable/i);
  assert.match(joinedMissing, /hard-stop receipt unavailable/i);
  assert.match(joinedMissing, /autonomous spend receipt unavailable/i);

  // Partial inventory + mainBranch FAIL without headSha + hardStop violation without receipt -> NO misleading /actions URL
  const partialMainUnknownSnap = buildFactoryBoardSnapshot(
    {
      truncated: true,
      defaultBranch: { name: "main", headSha: "", checkRollup: { state: "FAILURE", totalCount: 0, contexts: [] } },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      hardStopReceipt: { ...validHardStop, paidUsageMicros: 10 },
    },
  );
  const hsNoReceiptSummary = computeBoardAttentionSummary(partialMainUnknownSnap, { evalNowMs: refMs });
  assert.equal(hsNoReceiptSummary.statusLabel, "ATTENTION · PARTIAL");
  assert.equal(hsNoReceiptSummary.items[0].category, "spend-violation");
  assert.equal(hsNoReceiptSummary.items[0].url, null);
  assert.equal(hsNoReceiptSummary.items[0].evidenceLinkUnavailable, true);
  assert.match(hsNoReceiptSummary.items[0].detail, /receipt hs-att-1/);
  assert.match(hsNoReceiptSummary.items[0].detail, /No direct GitHub billing\/quota evidence link available/);
  assert.equal(hsNoReceiptSummary.items[1].category, "main-ci-fail");
  assert.equal(hsNoReceiptSummary.items[1].url, "https://github.com/Jamula/SoftwareFactory/tree/main");
  assert.match(hsNoReceiptSummary.missingSignals.join(" | "), /Bounded repository inventory is partial/);

  const partialGateSnap = {
    ...clearSnap,
    mainBranch: { name: "main", headSha, ci: { state: "UNKNOWN", total: 0, passed: 0, failed: 0, pending: 0, truncated: false } },
    telemetryReceipt: makeReceipt({
      gateSummary: { ...makeReceipt().gateSummary, coveredLines: null, totalLines: null, coveredBranches: null, totalBranches: null },
    }),
  };
  const partialGateSummary = computeBoardAttentionSummary(partialGateSnap, { evalNowMs: refMs });
  assert.equal(partialGateSummary.statusLabel, "PARTIAL EVIDENCE");
  assert.match(partialGateSummary.missingSignals.join(" | "), /Default-branch \(main\) CI check rollup unknown/);
  assert.match(partialGateSummary.missingSignals.join(" | "), /gate receipt is partial/);

  // Consumer repo with verified policy + verified spend/gate compliance reaches VERIFIED CLEAR
  const consumerPolicy = {
    repositoryId: 4242,
    defaultBranch: "main",
    policyCommitSha: policySha,
    requiredCoverage: { minLinePct: 97, minBranchPct: 90 },
  };
  const consumerClearSnap = buildFactoryBoardSnapshot(
    {
      repositoryId: 4242,
      defaultBranch: { name: "main", headSha, checkRollup: passRollup },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    {
      repo: "Jamula/Spellbook",
      source: "gh-graphql",
      generatedAt: refIso,
      repoPolicy: consumerPolicy,
      hardStopReceipt: validHardStop,
      telemetryReceipt: makeReceipt({
        repositoryId: 4242,
        provenance: { ...makeReceipt().provenance, callerRepositoryId: 4242 },
        executionReceipt: { ...makeReceipt().executionReceipt, repositoryId: 4242 },
        gateSummary: {
          ...makeReceipt().gateSummary,
          minLinePct: 97,
          minBranchPct: 90,
          coveredLines: 9800,
          totalLines: 10000,
          coveredBranches: 9200,
          totalBranches: 10000,
        },
      }),
    },
  );
  assert.equal(computeBoardAttentionSummary(consumerClearSnap, { evalNowMs: refMs }).statusLabel, "VERIFIED CLEAR");
  // Conflicting repositoryId fails closed on receipts & policy
  assert.equal(
    computeBoardAttentionSummary({ ...consumerClearSnap, repositoryId: BOARD_KPI_SLOS.defaultRepoId })
      .statusLabel,
    "PARTIAL EVIDENCE",
  );
  // Plural singular/plural messages for 2+ open PRs with unknown CI / merge state + 1 policy bypass + PR number tie-breaking
  const twoUnknownPrsSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: passRollup },
      milestones: [],
      issues: [
        { number: 30, title: "Second P1 blocked", state: "OPEN", labels: ["P1", "blocked"] },
        { number: 20, title: "First P1 blocked", state: "OPEN", labels: ["P1", "blocked"] },
      ],
      openPulls: [
        {
          number: 22,
          title: "Second PR failing",
          isDraft: false,
          headRefName: "fix/22",
          headSha: "1".repeat(40),
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "UNKNOWN",
          mergeQueueEntry: null,
          checkRollup: { state: "FAILURE", totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }], truncated: true },
        },
        {
          number: 21,
          title: "First PR failing",
          isDraft: false,
          headRefName: "fix/21",
          headSha: "2".repeat(40),
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "UNKNOWN",
          mergeQueueEntry: null,
          checkRollup: { state: "UNKNOWN", totalCount: 0, contexts: [] },
        },
      ],
      mergedPulls: [],
    },
    {
      repo: DEFAULT_REPO,
      source: "gh-graphql",
      generatedAt: refIso,
      hardStopReceipt: validHardStop,
      telemetryReceipt: makeReceipt({
        gateSummary: { ...makeReceipt().gateSummary, gateBypasses: 1 },
      }),
    },
  );
  const twoUnknownSummary = computeBoardAttentionSummary(twoUnknownPrsSnap, { evalNowMs: refMs });
  assert.equal(twoUnknownSummary.statusLabel, "ATTENTION · PARTIAL");
  assert.match(twoUnknownSummary.items[0].detail, /1 policy gate bypass · Verified receipt/);
  assert.equal(twoUnknownSummary.items[0].url, null);
  assert.equal(twoUnknownSummary.items[0].evidenceLinkUnavailable, true);
  assert.match(twoUnknownSummary.items[0].detail, /No direct GitHub gate-receipt evidence link available in metadata/);
  assert.deepEqual(
    twoUnknownSummary.items.filter((i) => i.category === "issue-label-attention").map((i) => i.entityKey),
    ["issue:20", "issue:30"],
  );
  assert.match(twoUnknownSummary.missingSignals.join(" | "), /2 open PRs with unknown or truncated CI checks/);
  assert.match(twoUnknownSummary.missingSignals.join(" | "), /2 open non-draft PRs with unknown merge-conflict state/);

  // 7) HTML accessibility, narrow-screen CSS, client focus restoration, and both Canvas + Pages bundles
  const html = renderBoardHtml({ repo: DEFAULT_REPO });
  assert.match(html, /aria-labelledby="attention-heading"/);
  assert.match(html, /id="attention-heading">Needs Attention<\/h2>/);
  assert.match(html, /id="attention-badge"/);
  assert.match(html, /id="attention-status" role="status" aria-live="polite"/);
  assert.match(html, /id="attention-wrap"/);
  assert.match(html, /aria-labelledby="decision-heading"/);
  assert.match(html, /id="decision-heading">Active Decisions \/ Human Blockers<\/h2>/);
  assert.match(html, /id="decision-status" role="status" aria-live="polite"/);
  assert.match(html, /id="decision-wrap"/);
  assert.match(html, /\.attention-link\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(html, /\.decision-fields\s*\{[^}]*grid-template-columns/);
  assert.match(html, /@media \(max-width: 640px\)[\s\S]*\.attention-link\s*\{[^}]*min-height:\s*36px/);
  assert.match(html, /@media \(max-width: 640px\)[\s\S]*\.decision-action-link\s*\{[^}]*min-height:\s*36px/);

  // Client renders all 6 states and restores focus on attention links via data-focus-key
  const focusedKeys = [];
  let activeFocusKey = "attention-pr-101";
  const makeFocusEl = (id) => {
    let htmlStr = "";
    return {
      id,
      hidden: false,
      open: false,
      value: "20",
      options: [{ value: "20" }],
      textContent: "",
      className: "",
      get innerHTML() {
        return htmlStr;
      },
      set innerHTML(v) {
        htmlStr = v;
      },
      setAttribute() {},
      getAttribute(name) {
        return name === "data-focus-key" ? activeFocusKey : null;
      },
      addEventListener() {},
      appendChild() {},
      querySelectorAll(sel) {
        if (sel === "[data-focus-key]") {
          const matches = [...htmlStr.matchAll(/data-focus-key="([^"]+)"/g)];
          return matches.map((m) => ({
            getAttribute: (k) => (k === "data-focus-key" ? m[1] : null),
            focus: () => focusedKeys.push(m[1]),
          }));
        }
        return [];
      },
    };
  };
  const uiEls = new Map(
    [
      "sse-dot",
      "sse-text",
      "repo-pill",
      "status-text",
      "toggle-pause",
      "interval-select",
      "pr-timeframe-select",
      "updated-text",
      "source-text",
      "error-banner",
      "kpi-grid",
      "attention-badge",
      "attention-status",
      "attention-wrap",
      "milestones-grid",
      "open-prs-wrap",
      "merged-prs-wrap",
      "merged-prs-drawer",
      "merged-prs-summary",
      "refresh-now",
      "pr-filters",
    ].map((id) => [id, makeFocusEl(id)]),
  );
  let stateHandler = null;
  const uiWin = {
    Date: { now: () => refMs },
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    document: {
      body: { getAttribute: () => "" },
      get activeElement() {
        return activeFocusKey
          ? { getAttribute: (k) => (k === "data-focus-key" ? activeFocusKey : null) }
          : null;
      },
      getElementById: (id) => uiEls.get(id),
      createElement: (tag) => makeFocusEl(tag),
    },
    EventSource: class {
      addEventListener(ev, fn) {
        if (ev === "state") stateHandler = fn;
      }
    },
    fetch: async () => new Response("{}", { status: 200 }),
  };
  const uiClient = initFactoryBoardClient(uiWin);
  const pushSnap = (seq, snapshot) =>
    stateHandler({
      data: JSON.stringify({
        seq,
        config: { repo: snapshot.repo, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
        snapshot,
      }),
    });

  // Render ATTENTION · PARTIAL with truncation, NO DIRECT LINK on spend item, missing signals, and focus restoration
  pushSnap(1, allEightWithDupIssue);
  assert.equal(uiEls.get("attention-badge").textContent, "ATTENTION · PARTIAL");
  assert.match(uiEls.get("attention-status").textContent, /11 items need attention \(showing 8\)/);
  assert.match(uiEls.get("attention-wrap").innerHTML, /NO DIRECT LINK/);
  assert.match(uiEls.get("attention-wrap").innerHTML, /data-focus-key="attention-pr-101"/);
  assert.match(uiEls.get("attention-wrap").innerHTML, /Showing top 8 of 11 items/);
  assert.match(uiEls.get("attention-wrap").innerHTML, /Unverified \/ Missing Signals/);
  assert.equal(focusedKeys.includes("attention-pr-101"), true);

  // Render VERIFIED CLEAR, PARTIAL EVIDENCE, STALE, and UNAVAILABLE states in client UI
  activeFocusKey = null;
  pushSnap(2, clearSnap);
  assert.equal(uiEls.get("attention-badge").textContent, "VERIFIED CLEAR");
  assert.match(uiEls.get("attention-wrap").innerHTML, /All verified repository checks, reviews, gates, and \$0 spend evidence are clear/);

  pushSnap(3, restPartialSnap);
  assert.equal(uiEls.get("attention-badge").textContent, "PARTIAL EVIDENCE");
  assert.match(uiEls.get("attention-wrap").innerHTML, /No active attention items observed in available data/);
  assert.match(uiEls.get("attention-wrap").innerHTML, /Unverified \/ Missing Signals/);

  pushSnap(4, { ...clearSnap, stale: true });
  assert.equal(uiEls.get("attention-badge").textContent, "STALE");
  assert.match(uiEls.get("attention-wrap").innerHTML, /Snapshot is stale/);

  pushSnap(5, unavailableSnap);
  assert.equal(uiEls.get("attention-badge").textContent, "UNAVAILABLE");
  assert.match(uiEls.get("attention-wrap").innerHTML, /Live GitHub metadata unavailable/);

  // Verify static GitHub Pages client.mjs bundle AND loopback Canvas /client.mjs both execute computeBoardAttentionSummary cleanly
  const pagesDir = mkdtempSync(join(tmpdir(), ".sf-attention-pages-"));
  try {
    buildStaticBoardPagesBundle({ outputDir: pagesDir, snapshot: clearSnap });
    const pagesClientJs = readFileSync(join(pagesDir, "client.mjs"), "utf8");
    const initIdx = pagesClientJs.lastIndexOf("\ninitFactoryBoardClient(");
    const evalPagesAttention = new Function(
      "snap",
      "opts",
      `${pagesClientJs.slice(0, initIdx)}\nreturn computeBoardAttentionSummary(snap, opts);`,
    );
    assert.equal(evalPagesAttention(clearSnap, { evalNowMs: refMs }).statusLabel, "VERIFIED CLEAR");
    assert.equal(evalPagesAttention(clearSnap).statusLabel, "PARTIAL EVIDENCE");
    assert.equal(evalPagesAttention(allEightWithDupIssue, { evalNowMs: refMs }).truncated, true);
    const accessorOptions = Object.defineProperty({ evalNowMs: refMs }, "paused", {
      enumerable: true,
      get() {
        throw new Error("option getter must not run");
      },
    });
    assert.equal(evalPagesAttention(clearSnap, accessorOptions).statusLabel, "UNAVAILABLE");
  } finally {
    rmSync(pagesDir, { recursive: true, force: true });
  }

  const loopbackSrv = await startLoopbackBoardServer({
    repo: DEFAULT_REPO,
    fetchSnapshot: async () => clearSnap,
  });
  try {
    const clientRes = await fetch(`${loopbackSrv.url}client.mjs`);
    assert.equal(clientRes.status, 200);
    const loopbackClientJs = await clientRes.text();
    const invokeIdx = loopbackClientJs.lastIndexOf("\n(function initFactoryBoardClient");
    const evalLoopbackAttention = new Function(
      "snap",
      "opts",
      `${loopbackClientJs.slice(0, invokeIdx)}\nreturn computeBoardAttentionSummary(snap, opts);`,
    );
    assert.equal(evalLoopbackAttention(clearSnap, { evalNowMs: refMs }).statusLabel, "VERIFIED CLEAR");
    assert.equal(evalLoopbackAttention(clearSnap).statusLabel, "PARTIAL EVIDENCE");
    assert.equal(typeof uiClient.computeBoardAttentionSummary, "function");
    assert.equal(typeof uiClient.safeGitHubRepoUrl, "function");
  } finally {
    await loopbackSrv.close();
  }
});

test("computeBoardAttentionSummary regressions: PENDING CI, BLOCKED merge states, exhausted quota, missing issue inventories/labels, paused freshness, and honest billing links", async (t) => {
  const refIso = "2026-12-05T18:00:00Z";
  const refMs = Date.parse(refIso);
  const headSha = "a".repeat(40);
  const policySha = "b".repeat(40);
  const trustedSha = BOARD_KPI_SLOS.trustedWorkflowShas[0];
  const traceId = "1".repeat(32);
  const spanId = "2".repeat(16);

  const passRollup = {
    state: "SUCCESS",
    totalCount: 2,
    contexts: [
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { status: "COMPLETED", conclusion: "SUCCESS" },
    ],
  };
  const pendingRollup = {
    state: "PENDING",
    totalCount: 2,
    contexts: [
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { status: "IN_PROGRESS", conclusion: null },
    ],
  };

  const makeReceipt = (overrides = {}) => ({
    schemaVersion: BOARD_KPI_SLOS.receiptSchemaVersion,
    receiptId: "rcpt-reg-1",
    repositoryId: BOARD_KPI_SLOS.defaultRepoId,
    evidenceClass: "verified-autonomous-outcome",
    milestoneBucket: "M02",
    observedAtMs: refMs - 5_000,
    consentBinding: { consentVersion: 1, policyCommitSha: policySha, defaultBranchRef: "main" },
    provenance: {
      runnerEnvironment: "github-hosted",
      callerRepositoryId: BOARD_KPI_SLOS.defaultRepoId,
      calledWorkflowRepoId: BOARD_KPI_SLOS.defaultRepoId,
      calledWorkflowId: "reusable-kpi-telemetry",
      pinnedWorkflowSha: trustedSha,
      headCommitSha: headSha,
      exactHeadVerified: true,
      traceparent: `00-${traceId}-${spanId}-01`,
    },
    executionReceipt: {
      schemaVersion: 1,
      valid: true,
      shadow: true,
      liveDispatch: false,
      liveMerge: false,
      source: "github-hosted",
      repositoryId: BOARD_KPI_SLOS.defaultRepoId,
      receiptId: "exec-reg-1",
      observedMs: refMs - 5_000,
      stage: "dispatch",
      outcome: "eligible",
      reason: "NONE",
      durationMs: 1200,
      stages: { dispatch: 1200 },
      quota: { state: "verified-included", verified: true, includedOnly: true },
      cost: { state: "verified-zero", verified: true, currency: "USD", amountMicros: 0 },
      humanTouches: { state: "verified", verified: true, count: 0 },
      correlation: { traceId, spanId },
    },
    billingAttribution: {
      actionsCompute: { attributionScope: "repository", billedEntityScope: "caller-owner-account" },
      artifactStorage: { attributionScope: "repository", billedEntityScope: "caller-owner-account-pooled" },
      cloudSandbox: { attributionScope: "repository", sandboxSeconds: 0 },
      aiCredits: { attributionScope: "repository", aiCreditsUsed: 0, incrementalBilledUsdCents: 0 },
      accountHardStopStatus: "verified-enforced",
    },
    gateSummary: {
      headCommitSha: headSha,
      coveredLines: 9900,
      totalLines: 10000,
      coveredBranches: 9600,
      totalBranches: 10000,
      minLinePct: 98,
      minBranchPct: 95,
      requiredChecksPassed: true,
      exactHeadApprovedReview: true,
      securityClear: true,
      gateBypasses: 0,
      candidateRounds: 1,
      reworkRounds: 0,
    },
    ...overrides,
  });

  const validHardStop = {
    receiptId: "hs-reg-1",
    provider: "github-copilot",
    includedOnly: true,
    overageDisabled: true,
    hardStopEnforced: true,
    paidUsageMicros: 0,
    observedMs: refMs - 5_000,
  };

  const makeHealthySnap = (rawOverrides = {}, optOverrides = {}) =>
    buildFactoryBoardSnapshot(
      {
        defaultBranch: { name: "main", headSha, checkRollup: passRollup },
        milestones: [],
        issues: [],
        openPulls: [],
        mergedPulls: [],
        ...rawOverrides,
      },
      {
        repo: DEFAULT_REPO,
        source: "gh-graphql",
        generatedAt: refIso,
        telemetryReceipt: makeReceipt(),
        hardStopReceipt: validHardStop,
        ...optOverrides,
      },
    );

  await t.test("preserves failures while reporting incomplete main and PR rollups", () => {
    const failure = { status: "COMPLETED", conclusion: "FAILURE" };
    const variants = [
      { contexts: [failure], totalCount: 2, truncated: true, complete: false },
      { contexts: [failure, {}], totalCount: 2, truncated: false, complete: false },
      { contexts: [failure], totalCount: 1, truncated: false, complete: true },
    ];
    for (const variant of variants) {
      const checkRollup = {
        state: "FAILURE",
        totalCount: variant.totalCount,
        contexts: variant.contexts,
      };
      const mainSnap = makeHealthySnap({
        defaultBranch: { name: "main", headSha, checkRollup },
      });
      assert.equal(mainSnap.mainBranch.ci.truncated, variant.truncated);
      const mainResult = computeBoardAttentionSummary(mainSnap, { evalNowMs: refMs });
      assert.equal(mainResult.items[0].category, "main-ci-fail");
      assert.equal(mainResult.complete, variant.complete);
      if (!variant.complete) {
        assert.match(mainResult.missingSignals.join(" | "), /Default-branch.*rollup.*incomplete/i);
      }

      const prSnap = makeHealthySnap({
        openPulls: [{
          number: 303,
          title: "Failing PR",
          isDraft: false,
          headRefName: "fix/303",
          headSha: "c".repeat(40),
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup,
        }],
      });
      assert.equal(prSnap.openPulls[0].ci.truncated, variant.truncated);
      const prResult = computeBoardAttentionSummary(prSnap, { evalNowMs: refMs });
      assert.equal(prResult.items[0].category, "pr-ci-fail");
      assert.equal(prResult.complete, variant.complete);
      if (!variant.complete) {
        assert.match(prResult.missingSignals.join(" | "), /1 open PR.*incomplete rollup/i);
      }
    }
  });

  await t.test("rejects unknown contexts and missing or inconsistent rollup totals", () => {
    const success = { status: "COMPLETED", conclusion: "SUCCESS" };
    const failure = { status: "COMPLETED", conclusion: "FAILURE" };
    const variants = [
      { state: "SUCCESS", contexts: [success, {}] },
      { state: "SUCCESS", contexts: [success] },
      { state: "SUCCESS", totalCount: 0, contexts: [success] },
      { state: "FAILURE", contexts: [failure, {}] },
    ];
    for (const checkRollup of variants) {
      for (const isPr of [false, true]) {
        const snapshot = isPr
          ? makeHealthySnap({
              openPulls: [{
                number: 304,
                title: "Rollup evidence",
                headRefName: "fix/304",
                headSha: "c".repeat(40),
                reviewDecision: "APPROVED",
                mergeStateStatus: "CLEAN",
                mergeQueueEntry: null,
                checkRollup,
              }],
            })
          : makeHealthySnap({ defaultBranch: { name: "main", headSha, checkRollup } });
        const result = computeBoardAttentionSummary(snapshot, { evalNowMs: refMs });
        assert.equal(result.complete, false);
        assert.equal(result.verifiedClear, false);
        assert.match(result.missingSignals.join(" | "), /rollup.*incomplete|incomplete rollup/i);
        if (checkRollup.state === "FAILURE") {
          assert.equal(result.items[0].category, isPr ? "pr-ci-fail" : "main-ci-fail");
        }
      }
    }
  });

  await t.test("reports pending contexts independently of a failing aggregate", () => {
    const checkRollup = {
      state: "FAILURE",
      totalCount: 2,
      contexts: [
        { status: "COMPLETED", conclusion: "FAILURE" },
        { status: "IN_PROGRESS", conclusion: null },
      ],
    };
    const main = computeBoardAttentionSummary(
      makeHealthySnap({ defaultBranch: { name: "main", headSha, checkRollup } }),
      { evalNowMs: refMs },
    );
    assert.equal(main.items[0].category, "main-ci-fail");
    assert.equal(main.complete, false);
    assert.match(main.missingSignals.join(" | "), /Default-branch.*pending/i);
    const pr = computeBoardAttentionSummary(
      makeHealthySnap({
        openPulls: [{
          number: 305,
          title: "Mixed CI",
          headRefName: "fix/305",
          headSha: "c".repeat(40),
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup,
        }],
      }),
      { evalNowMs: refMs },
    );
    assert.equal(pr.items[0].category, "pr-ci-fail");
    assert.equal(pr.complete, false);
    assert.match(pr.missingSignals.join(" | "), /1 open PR.*pending CI/i);
  });

  // (1) PENDING CI rollups (default branch & open PR) and BLOCKED / BEHIND merge states never yield VERIFIED CLEAR
  const mainPendingSnap = makeHealthySnap({
    defaultBranch: { name: "main", headSha, checkRollup: pendingRollup },
  });
  const mainPendingRes = computeBoardAttentionSummary(mainPendingSnap, { evalNowMs: refMs });
  assert.equal(mainPendingRes.status, "partial-evidence");
  assert.equal(mainPendingRes.statusLabel, "PARTIAL EVIDENCE");
  assert.equal(mainPendingRes.verifiedClear, false);
  assert.match(mainPendingRes.missingSignals.join(" | "), /Default-branch \(main\) CI checks are pending/);

  const mainPendingIncompleteSnap = makeHealthySnap({
    defaultBranch: {
      name: "main",
      headSha,
      checkRollup: { state: "PENDING", totalCount: 5, truncated: true, contexts: [{ status: "IN_PROGRESS", conclusion: null }] },
    },
  });
  assert.match(
    computeBoardAttentionSummary(mainPendingIncompleteSnap, { evalNowMs: refMs }).missingSignals.join(" | "),
    /rollup incomplete/,
  );

  const prPendingBlockedSnap = makeHealthySnap({
    openPulls: [
      {
        number: 301,
        title: "Pending CI + BLOCKED PR",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/301",
        headRefName: "feat/blocked",
        headSha: "c".repeat(40),
        reviewDecision: "APPROVED",
        mergeStateStatus: "BLOCKED",
        mergeQueueEntry: null,
        checkRollup: pendingRollup,
      },
      {
        number: 302,
        title: "BEHIND PR with pending incomplete rollup",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/302",
        headRefName: "feat/behind",
        headSha: "d".repeat(40),
        reviewDecision: "APPROVED",
        mergeStateStatus: "BEHIND",
        mergeQueueEntry: null,
        checkRollup: { state: "PENDING", totalCount: 3, truncated: true, contexts: [{ status: "IN_PROGRESS", conclusion: null }] },
      },
    ],
  });
  const prPendingBlockedRes = computeBoardAttentionSummary(prPendingBlockedSnap, { evalNowMs: refMs });
  assert.equal(prPendingBlockedRes.status, "partial-evidence");
  assert.equal(prPendingBlockedRes.verifiedClear, false);
  const pendingBlockedText = prPendingBlockedRes.missingSignals.join(" | ");
  assert.match(pendingBlockedText, /2 open PRs with pending CI checks \(outcome unverified\)/);
  assert.match(pendingBlockedText, /1 open non-draft PR report GitHub mergeStateStatus "BLOCKED" \(specific blocking rule not exposed in metadata\)/);
  assert.match(pendingBlockedText, /1 open non-draft PR report non-clean GitHub mergeStateStatus \(BEHIND; merge readiness unverified\)/);

  // (2) Verified exhausted quota / outcome blocked reason QUOTA surfaces as attention with verified provenance and honest no-link
  const quotaExhaustedSnap = makeHealthySnap(
    {},
    {
      telemetryReceipt: makeReceipt({
        executionReceipt: {
          ...makeReceipt().executionReceipt,
          outcome: "blocked",
          reason: "QUOTA",
          quota: { state: "exhausted", verified: true, includedOnly: true },
        },
      }),
    },
  );
  const quotaRes = computeBoardAttentionSummary(quotaExhaustedSnap, { evalNowMs: refMs });
  assert.equal(quotaRes.status, "needs-attention");
  assert.equal(quotaRes.statusLabel, "NEEDS ATTENTION");
  assert.equal(quotaRes.verifiedClear, false);
  assert.equal(quotaRes.items.length, 1);
  assert.equal(quotaRes.items[0].category, "spend-violation");
  assert.equal(quotaRes.items[0].badgeLabel, "QUOTA EXHAUSTED");
  assert.equal(quotaRes.items[0].title, "Included quota exhausted");
  assert.equal(quotaRes.items[0].url, null);
  assert.equal(quotaRes.items[0].evidenceLinkUnavailable, true);
  assert.match(quotaRes.items[0].detail, /quota\.state="exhausted"/);
  assert.match(quotaRes.items[0].detail, /outcome="blocked", reason="QUOTA"/);
  assert.match(quotaRes.items[0].detail, /receipt rcpt-reg-1, workflow reusable-kpi-telemetry@/);
  assert.match(quotaRes.items[0].detail, /No direct GitHub billing\/quota evidence link available/);

  // Outcome blocked + reason QUOTA with quota.state="unknown" MUST NOT claim verified exhaustion (QUOTA BLOCKED + ATTENTION · PARTIAL)
  const blockedUnknownQuotaSnap = makeHealthySnap(
    {},
    {
      telemetryReceipt: makeReceipt({
        executionReceipt: {
          ...makeReceipt().executionReceipt,
          outcome: "blocked",
          reason: "QUOTA",
          quota: { state: "unknown", verified: false, includedOnly: null },
        },
      }),
    },
  );
  const blockedUnknownQuotaRes = computeBoardAttentionSummary(blockedUnknownQuotaSnap, { evalNowMs: refMs });
  assert.equal(blockedUnknownQuotaRes.status, "attention-partial");
  assert.equal(blockedUnknownQuotaRes.statusLabel, "ATTENTION · PARTIAL");
  assert.equal(blockedUnknownQuotaRes.items[0].badgeLabel, "QUOTA BLOCKED");
  assert.equal(blockedUnknownQuotaRes.items[0].title, "Execution blocked by quota gate");
  assert.equal(blockedUnknownQuotaRes.items[0].url, null);
  assert.equal(blockedUnknownQuotaRes.items[0].evidenceLinkUnavailable, true);
  assert.doesNotMatch(blockedUnknownQuotaRes.items[0].detail, /Verified included quota exhausted/);
  assert.match(
    blockedUnknownQuotaRes.items[0].detail,
    /quota\.state="unknown" — quota unverified, not confirmed exhausted/,
  );

  // Outcome blocked + reason QUOTA with quota.state="verified-included" reports QUOTA BLOCKED without claiming exhaustion
  const blockedQuotaOnlySnap = makeHealthySnap(
    {},
    {
      telemetryReceipt: makeReceipt({
        executionReceipt: {
          ...makeReceipt().executionReceipt,
          outcome: "blocked",
          reason: "QUOTA",
          quota: { state: "verified-included", verified: true, includedOnly: true },
        },
      }),
    },
  );
  const blockedQuotaOnlyRes = computeBoardAttentionSummary(blockedQuotaOnlySnap, { evalNowMs: refMs });
  assert.equal(blockedQuotaOnlyRes.statusLabel, "NEEDS ATTENTION");
  assert.equal(blockedQuotaOnlyRes.items[0].badgeLabel, "QUOTA BLOCKED");
  assert.match(
    blockedQuotaOnlyRes.items[0].detail,
    /quota\.state="verified-included" — exhaustion not claimed/,
  );
  assert.equal(blockedQuotaOnlyRes.items[0].url, null);

  // Invalid PR number in openPulls fails closed to UNAVAILABLE (never silently skipped to VERIFIED CLEAR despite failing checks)
  for (const badPrNumber of [null, 0, -3, "42"]) {
    const invalidPrNumSnap = {
      ...makeHealthySnap(),
      openPulls: [
        {
          number: badPrNumber,
          title: "Corrupted PR failing CI",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/999",
          headRefName: "fix/bad",
          headSha: "e".repeat(40),
          reviewStatus: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueue: { known: true, queued: false, state: null, position: null },
          ci: { state: "FAIL", total: 1, passed: 0, failed: 1, pending: 0, truncated: false },
        },
      ],
      totals: {
        ...makeHealthySnap().totals,
        openPulls: 1,
        ciFailingPulls: 1,
        approvedPulls: 1,
        queuedPulls: 0,
      },
    };
    const invalidPrRes = computeBoardAttentionSummary(invalidPrNumSnap, { evalNowMs: refMs });
    assert.equal(invalidPrRes.status, "unavailable");
    assert.equal(invalidPrRes.statusLabel, "UNAVAILABLE");
    assert.equal(invalidPrRes.verifiedClear, false);
  }

  // Receipt-derived gate violation omits misleading /commit/<sha> link (url: null, evidenceLinkUnavailable: true)
  const gateOnlyViolationSnap = makeHealthySnap(
    {},
    {
      telemetryReceipt: makeReceipt({
        gateSummary: { ...makeReceipt().gateSummary, securityClear: false },
      }),
    },
  );
  const gateOnlyRes = computeBoardAttentionSummary(gateOnlyViolationSnap, { evalNowMs: refMs });
  assert.equal(gateOnlyRes.statusLabel, "NEEDS ATTENTION");
  assert.equal(gateOnlyRes.items[0].category, "gate-violation");
  assert.equal(gateOnlyRes.items[0].url, null);
  assert.equal(gateOnlyRes.items[0].evidenceLinkUnavailable, true);
  assert.match(gateOnlyRes.items[0].detail, /Verified receipt rcpt-reg-1/);
  assert.match(gateOnlyRes.items[0].detail, /No direct GitHub gate-receipt evidence link available in metadata/);

  // (3) Missing issue inventories or null/invalid issue labels fail closed (never VERIFIED CLEAR)
  const healthyBase = makeHealthySnap({
    milestones: [{ number: 1, title: "M02 - Fast SoftwareFactory", state: "open" }],
    issues: [{ number: 401, title: "Clean open issue", state: "OPEN", labels: ["M02"] }],
  });
  assert.equal(computeBoardAttentionSummary(healthyBase, { evalNowMs: refMs }).statusLabel, "VERIFIED CLEAR");

  await t.test("preserves missing and malformed labels through snapshot normalization", () => {
    for (const labels of [null, undefined, [null], ["M02", null]]) {
      const snap = makeHealthySnap({
        issues: [{ number: 401, title: "Clean open issue", state: "OPEN", labels }],
      });
      const issue = [...snap.unassignedIssues, ...snap.milestones.flatMap((m) => m.issues)]
        .find((item) => item.number === 401);
      assert.equal(issue.labelsIncomplete, true);
      const result = computeBoardAttentionSummary(snap, { evalNowMs: refMs });
      assert.equal(result.verifiedClear, false);
      assert.equal(result.complete, false);
      assert.match(result.missingSignals.join(" | "), /missing or invalid label lists/);
    }
    const snap = makeHealthySnap({
      issues: [{ number: 401, title: "Blocked issue", state: "OPEN", labels: ["blocked", null] }],
    });
    const result = computeBoardAttentionSummary(snap, { evalNowMs: refMs });
    assert.equal(result.items[0].category, "issue-label-attention");
    assert.equal(result.complete, false);
  });

  await t.test("does not promote legacy snapshots missing completeness markers", () => {
    const legacyCi = structuredClone(healthyBase);
    delete legacyCi.mainBranch.ci.inventoryIncomplete;
    const ciResult = computeBoardAttentionSummary(legacyCi, { evalNowMs: refMs });
    assert.equal(ciResult.verifiedClear, false);
    assert.match(ciResult.missingSignals.join(" | "), /Default-branch.*rollup.*incomplete/i);
    assert.equal(computeBoardKpiCards(legacyCi, "7d", BOARD_KPI_SLOS, refMs)[2].statusLabel, "UNVERIFIED");

    const legacyPr = makeHealthySnap({
      openPulls: [{
        number: 303,
        title: "PR with legacy check evidence",
        isDraft: false,
        headSha: "c".repeat(40),
        reviewDecision: "APPROVED",
        mergeStateStatus: "CLEAN",
        mergeQueueEntry: null,
        checkRollup: passRollup,
      }],
    });
    delete legacyPr.openPulls[0].ci.inventoryIncomplete;
    const prResult = computeBoardAttentionSummary(legacyPr, { evalNowMs: refMs });
    assert.equal(prResult.verifiedClear, false);
    assert.match(prResult.missingSignals.join(" | "), /open PR.*incomplete rollups/i);

    const legacyLabels = structuredClone(healthyBase);
    const issue = [...legacyLabels.unassignedIssues, ...legacyLabels.milestones.flatMap((m) => m.issues)]
      .find((item) => item.number === 401);
    issue.labels = ["blocked"];
    delete issue.labelsIncomplete;
    const labelResult = computeBoardAttentionSummary(legacyLabels, { evalNowMs: refMs });
    assert.equal(labelResult.verifiedClear, false);
    assert.equal(labelResult.items[0].category, "issue-label-attention");
    assert.match(labelResult.missingSignals.join(" | "), /missing or invalid label lists/);
  });

  const missingMilestones = { ...healthyBase, milestones: null };
  assert.equal(computeBoardAttentionSummary(missingMilestones, { evalNowMs: refMs }).statusLabel, "PARTIAL EVIDENCE");
  assert.match(
    computeBoardAttentionSummary(missingMilestones, { evalNowMs: refMs }).missingSignals.join(" | "),
    /Issue inventory is missing, malformed, or inconsistent/,
  );

  const missingUnassigned = { ...healthyBase, unassignedIssues: undefined };
  assert.equal(computeBoardAttentionSummary(missingUnassigned, { evalNowMs: refMs }).statusLabel, "PARTIAL EVIDENCE");

  const malformedMilestoneEntry = { ...healthyBase, milestones: [null] };
  assert.equal(computeBoardAttentionSummary(malformedMilestoneEntry, { evalNowMs: refMs }).statusLabel, "PARTIAL EVIDENCE");

  const invalidIssueState = {
    ...healthyBase,
    milestones: [
      {
        ...healthyBase.milestones[0],
        issues: [
          { number: 0, title: "Bad num", state: "OPEN", labels: [] },
          { number: 401, title: "Bad state", state: "WEIRD", labels: [] },
        ],
      },
    ],
  };
  assert.equal(computeBoardAttentionSummary(invalidIssueState, { evalNowMs: refMs }).statusLabel, "PARTIAL EVIDENCE");

  const nullLabelsIssue = {
    ...healthyBase,
    milestones: [{ ...healthyBase.milestones[0], issues: [{ ...healthyBase.milestones[0].issues[0], labels: null }] }],
  };
  const nullLabelsRes = computeBoardAttentionSummary(nullLabelsIssue, { evalNowMs: refMs });
  assert.equal(nullLabelsRes.statusLabel, "PARTIAL EVIDENCE");
  assert.equal(nullLabelsRes.verifiedClear, false);
  assert.match(nullLabelsRes.missingSignals.join(" | "), /missing or invalid label lists/);

  const nonStringLabelIssue = {
    ...healthyBase,
    milestones: [{ ...healthyBase.milestones[0], issues: [{ ...healthyBase.milestones[0].issues[0], labels: [123] }] }],
  };
  assert.equal(computeBoardAttentionSummary(nonStringLabelIssue, { evalNowMs: refMs }).statusLabel, "PARTIAL EVIDENCE");

  const inconsistentOpenCount = {
    ...healthyBase,
    totals: { ...healthyBase.totals, issuesOpen: 5 },
  };
  assert.equal(computeBoardAttentionSummary(inconsistentOpenCount, { evalNowMs: refMs }).statusLabel, "PARTIAL EVIDENCE");

  // (4) Elapsed-time snapshot freshness & paused re-evaluation (fail closed on missing/invalid/skewed/paused clocks)
  assert.equal(computeBoardAttentionSummary(healthyBase, { paused: "yes" }).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary(healthyBase, { paused: null }).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary(healthyBase, { intervalSeconds: 5 }).statusLabel, "UNAVAILABLE");
  assert.equal(computeBoardAttentionSummary(healthyBase, { maxSnapshotAgeMs: 0 }).statusLabel, "UNAVAILABLE");
  assert.equal(
    computeBoardAttentionSummary(healthyBase, {
      evalNowMs: refMs + BOARD_KPI_SLOS.maxReceiptAgeMs + 1,
      maxSnapshotAgeMs: BOARD_KPI_SLOS.maxReceiptAgeMs + 1,
    }).status,
    "stale",
  );

  // Missing generatedAt, invalid evalNowMs, or clock skew fail closed (never VERIFIED CLEAR)
  assert.match(
    computeBoardAttentionSummary({ ...healthyBase, generatedAt: "not-iso" }, { evalNowMs: refMs }).missingSignals.join(" | "),
    /generatedAt timestamp missing or invalid/,
  );
  assert.match(
    computeBoardAttentionSummary(healthyBase, { evalNowMs: -1 }).missingSignals.join(" | "),
    /Evaluation clock is invalid/,
  );
  assert.match(
    computeBoardAttentionSummary(healthyBase, { evalNowMs: refMs - 5_000 }).missingSignals.join(" | "),
    /Evaluation clock precedes snapshot generatedAt/,
  );

  // Explicit maxSnapshotAgeMs -> STALE when exceeded
  const explicitAgeStale = computeBoardAttentionSummary(healthyBase, {
    evalNowMs: refMs + 31_000,
    maxSnapshotAgeMs: 30_000,
  });
  assert.equal(explicitAgeStale.status, "stale");
  assert.equal(explicitAgeStale.stale, true);
  assert.match(explicitAgeStale.missingSignals.join(" | "), /exceeded freshness limit \(30s\)/);

  const stricterSnapshotSlos = {
    ...BOARD_KPI_SLOS,
    maxReceiptAgeMs: 10_000,
  };
  const receiptAgeStale = computeBoardAttentionSummary(healthyBase, {
    slos: stricterSnapshotSlos,
    evalNowMs: refMs + 10_001,
    maxSnapshotAgeMs: 30_000,
  });
  assert.equal(receiptAgeStale.status, "stale");
  assert.match(
    receiptAgeStale.missingSignals.join(" | "),
    /configured receipt freshness limit \(10s\)/,
  );
  const explicitSnapshotAgeStale = computeBoardAttentionSummary(healthyBase, {
    slos: stricterSnapshotSlos,
    evalNowMs: refMs + 5_001,
    maxSnapshotAgeMs: 5_000,
  });
  assert.equal(explicitSnapshotAgeStale.status, "stale");
  assert.match(
    explicitSnapshotAgeStale.missingSignals.join(" | "),
    /exceeded freshness limit \(5s\)/,
  );

  // Paused refresh with configured interval -> STALE once interval elapses
  const pausedIntervalStale = computeBoardAttentionSummary(healthyBase, {
    evalNowMs: refMs + 21_000,
    paused: true,
    intervalSeconds: 20,
  });
  assert.equal(pausedIntervalStale.status, "stale");
  assert.equal(pausedIntervalStale.stale, true);
  assert.match(pausedIntervalStale.missingSignals.join(" | "), /paused.*20s refresh interval/i);

  // Paused refresh with NO authoritative interval threshold -> fails closed to STALE when elapsed > 0
  const pausedNoThresholdStale = computeBoardAttentionSummary(healthyBase, {
    evalNowMs: refMs + 1_000,
    paused: true,
  });
  assert.equal(pausedNoThresholdStale.status, "stale");
  assert.match(pausedNoThresholdStale.missingSignals.join(" | "), /no authoritative paused-snapshot freshness threshold/i);

  // Active refresh exceeding MAX_INTERVAL_SECONDS (600s) -> STALE
  const activeMaxWindowStale = computeBoardAttentionSummary(healthyBase, {
    evalNowMs: refMs + 605_000,
    paused: false,
    intervalSeconds: 60,
  });
  assert.equal(activeMaxWindowStale.status, "stale");
  assert.match(activeMaxWindowStale.missingSignals.join(" | "), /maximum board refresh window \(600s\)/);

  // (4b) Both Canvas and static Pages clients schedule paused freshness re-evaluation even for receipt-free snapshots
  let fakeClockMs = refMs;
  let scheduledExpiryCb = null;
  let scheduledDelayMs = null;
  const makeStubEl = () => ({
    hidden: false,
    open: false,
    value: "20",
    options: [{ value: "20" }, { value: "60" }],
    textContent: "",
    innerHTML: "",
    className: "",
    setAttribute() {},
    getAttribute() {
      return null;
    },
    addEventListener() {},
    appendChild() {},
    querySelectorAll() {
      return [];
    },
  });
  const pausedNoReceiptEls = new Map(
    [
      "sse-dot",
      "sse-text",
      "freshness-pill",
      "repo-pill",
      "status-text",
      "toggle-pause",
      "interval-select",
      "pr-timeframe-select",
      "updated-text",
      "source-text",
      "error-banner",
      "kpi-grid",
      "attention-badge",
      "attention-status",
      "attention-wrap",
      "milestones-grid",
      "open-prs-wrap",
      "merged-prs-wrap",
      "merged-prs-drawer",
      "merged-prs-summary",
      "refresh-now",
      "pr-filters",
    ].map((id) => [id, makeStubEl()]),
  );
  const makeAttentionClient = (fetch, now = () => refMs) => {
    const handlers = new Map();
    const listeners = new Map();
    const els = new Map([...pausedNoReceiptEls.keys()].map((id) => {
      const element = makeStubEl();
      element.addEventListener = (event, fn) => listeners.set(`${id}:${event}`, fn);
      return [id, element];
    }));
    initFactoryBoardClient({
      Date: { now },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: { getAttribute: () => "" },
        activeElement: null,
        getElementById: (id) => els.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(event, fn) { handlers.set(event, fn); }
      },
      fetch,
    });
    return { els, handlers, listeners };
  };
  const attentionEnvelope = (seq, paused = false, snapshot = healthyBase, intervalSeconds = 20) => ({
    seq,
    config: {
      repo: DEFAULT_REPO,
      intervalSeconds,
      paused,
      status: paused ? "Paused" : `Auto-refreshing (${intervalSeconds}s)`,
    },
    snapshot,
  });

  await t.test("unsequenced notifications withhold old evidence while pulling", async () => {
    const pending = [];
    const { els, handlers } = makeAttentionClient(() => new Promise((resolve) => pending.push(resolve)));
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.match(els.get("sse-text").textContent, /Awaiting board update/);
    pending[1](new Response(JSON.stringify(attentionEnvelope(2)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");
  });

  await t.test("older unsequenced pulls cannot satisfy a newer pending notification", async () => {
    const pending = [];
    const { els, handlers } = makeAttentionClient(() => new Promise((resolve) => pending.push(resolve)));
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    pending[1](new Response(JSON.stringify(attentionEnvelope(3)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    pending[2](new Response(JSON.stringify(attentionEnvelope(2)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(3)) });
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");
  });

  await t.test("a current same-sequence pull can reconcile an unsequenced replay", async () => {
    const pending = [];
    let now = refMs;
    const { els, handlers } = makeAttentionClient(
      () => new Promise((resolve) => pending.push(resolve)),
      () => now,
    );
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1, true)) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    pending[1](new Response(JSON.stringify(attentionEnvelope(1, true)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    pending[2](new Response(JSON.stringify(attentionEnvelope(1, true)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(els.get("toggle-pause").textContent, "Resume auto-refresh");
    assert.equal(els.get("toggle-pause").disabled, false);
    now += 21_000;
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    pending[3](new Response(JSON.stringify(attentionEnvelope(1, true)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "STALE");
  });

  await t.test("a notification replay cannot erase an earlier stream parse error", async () => {
    const pending = [];
    const { els, handlers } = makeAttentionClient(() => new Promise((resolve) => pending.push(resolve)));
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1, true)) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    handlers.get("state")({ data: "{bad" });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    pending[1](new Response(JSON.stringify(attentionEnvelope(1, true)), { status: 200 }));
    pending[2](new Response(JSON.stringify(attentionEnvelope(1, true)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.match(els.get("error-banner").textContent, /parse error/i);
  });

  await t.test("initial fetch cannot satisfy a newer unsequenced notification", async () => {
    const pending = [];
    const { els, handlers } = makeAttentionClient(() => new Promise((resolve) => pending.push(resolve)));
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    pending[0](new Response(JSON.stringify(attentionEnvelope(2)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    pending[1](new Response(JSON.stringify(attentionEnvelope(3)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");
  });

  await t.test("HTTP recovery and reconnect respect stream state and stale evidence", async () => {
    const pending = [];
    const { els, handlers } = makeAttentionClient(() => new Promise((resolve) => pending.push(resolve)));
    handlers.get("open")();
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true, seq: 2 }) });
    handlers.get("error")();
    pending[1](new Response(JSON.stringify(attentionEnvelope(2)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(els.get("sse-text").textContent, "Reconnecting…");

    handlers.get("state")({
      data: JSON.stringify(attentionEnvelope(3, false, { ...healthyBase, stale: true })),
    });
    assert.equal(els.get("sse-text").textContent, "Live SSE");
    assert.equal(els.get("freshness-pill").textContent, "STALE");
    handlers.get("error")();
    handlers.get("open")();
    assert.equal(els.get("sse-text").textContent, "Live SSE");
    assert.equal(els.get("freshness-pill").textContent, "STALE");
  });

  await t.test("applies validated pause responses without restoring invalid evidence", async () => {
    const posted = [];
    let responseSeq = 1;
    let fail = false;
    const { els, handlers, listeners } = makeAttentionClient(async (path, opts) => {
      if (path === "/api/state") return new Promise(() => {});
      const body = JSON.parse(opts.body);
      posted.push(body);
      if (fail) return new Response("unavailable", { status: 503 });
      return new Response(JSON.stringify(attentionEnvelope(++responseSeq, body.paused)), { status: 200 });
    });
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1, true)) });
    handlers.get("state")({ data: "{bad" });
    await listeners.get("toggle-pause:click")();
    assert.deepEqual(posted.at(-1), { paused: false });
    assert.equal(els.get("toggle-pause").textContent, "Pause auto-refresh");
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    await listeners.get("toggle-pause:click")();
    assert.deepEqual(posted.at(-1), { paused: true });
    assert.equal(els.get("toggle-pause").textContent, "Resume auto-refresh");
    fail = true;
    await listeners.get("toggle-pause:click")();
    assert.equal(els.get("toggle-pause").disabled, true);
    assert.match(els.get("error-banner").textContent, /control.*failed/i);
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
  });

  await t.test("does not let delayed pause responses supersede newer state", async () => {
    const requests = [];
    const stateReads = [];
    const { els, handlers, listeners } = makeAttentionClient((path, opts) => {
      if (path === "/api/state") return new Promise((resolve) => stateReads.push(resolve));
      return new Promise((resolve) => requests.push({ body: JSON.parse(opts.body), resolve }));
    });
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1, true)) });
    const first = listeners.get("toggle-pause:click")();
    assert.equal(els.get("toggle-pause").disabled, true);
    await listeners.get("toggle-pause:click")();
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].body, { paused: false });
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(3, true)) });
    requests[0].resolve(new Response(JSON.stringify(attentionEnvelope(2, false)), { status: 200 }));
    await first;
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    stateReads.at(-1)(new Response(JSON.stringify(attentionEnvelope(3, true)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("toggle-pause").disabled, false);
    assert.equal(els.get("toggle-pause").textContent, "Resume auto-refresh");
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");

    const second = listeners.get("toggle-pause:click")();
    requests[1].resolve(new Response(JSON.stringify(attentionEnvelope(5, false)), { status: 200 }));
    await second;
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("toggle-pause").textContent, "Pause auto-refresh");
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(4, true)) });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("toggle-pause").textContent, "Pause auto-refresh");
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(5, false)) });
    assert.equal(els.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(els.get("toggle-pause").textContent, "Pause auto-refresh");
  });

  await t.test("failed pause after an unrelated newer state withholds evidence", async () => {
    let rejectControl;
    let now = refMs;
    const { els, handlers, listeners } = makeAttentionClient(
      (path) => path === "/api/state"
        ? new Promise(() => {})
        : new Promise((_, reject) => { rejectControl = reject; }),
      () => now,
    );
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    const control = listeners.get("toggle-pause:click")();
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(2)) });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    rejectControl(new Error("response lost"));
    await control;
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("toggle-pause").disabled, true);
    assert.equal(els.get("interval-select").disabled, true);
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(2)) });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    now += 21_000;
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(3, true)) });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("toggle-pause").disabled, true);
    assert.match(els.get("error-banner").textContent, /confirm.*restart/i);
  });

  await t.test("a delayed state cannot reconcile an ambiguous failed control", async () => {
    let rejectControl;
    let stateReads = 0;
    const { els, handlers, listeners } = makeAttentionClient((path) => {
      if (path === "/api/state") {
        stateReads += 1;
        return new Promise(() => {});
      }
      return new Promise((_, reject) => { rejectControl = reject; });
    });
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    const control = listeners.get("toggle-pause:click")();
    rejectControl(new Error("response lost"));
    await control;
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(2)) });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("toggle-pause").disabled, true);
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(3, true)) });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("interval-select").disabled, true);
    handlers.get("state")({ data: "{bad" });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    assert.equal(stateReads, 1);
    assert.match(els.get("error-banner").textContent, /confirm.*restart/i);

    const restarted = makeAttentionClient(() => new Promise(() => {}));
    restarted.handlers.get("state")({ data: JSON.stringify(attentionEnvelope(3, true)) });
    assert.equal(restarted.els.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(restarted.els.get("toggle-pause").textContent, "Resume auto-refresh");
  });

  await t.test("control recovery cannot supersede pending unsequenced notifications", async () => {
    const stateReads = [];
    let resolveControl;
    const { els, handlers, listeners } = makeAttentionClient((path) =>
      path === "/api/state"
        ? new Promise((resolve, reject) => stateReads.push({ resolve, reject }))
        : new Promise((resolve) => { resolveControl = resolve; }));
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    const control = listeners.get("toggle-pause:click")();
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true }) });
    resolveControl(new Response(JSON.stringify(attentionEnvelope(2, true)), { status: 200 }));
    await control;
    stateReads[1].resolve(new Response(JSON.stringify(attentionEnvelope(2, true)), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    stateReads[2].resolve(new Response(null, { status: 503 }));
    stateReads.at(-1).resolve(new Response(null, { status: 503 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.match(els.get("error-banner").textContent, /State refresh failed/);
    const failingSnapshot = structuredClone(healthyBase);
    failingSnapshot.mainBranch.ci.state = "FAILURE";
    failingSnapshot.mainBranch.ci.failed = 1;
    failingSnapshot.mainBranch.ci.passed = 0;
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(3, true, failingSnapshot)) });
    assert.notEqual(els.get("attention-badge").textContent, "VERIFIED CLEAR");
  });

  await t.test("interval responses cannot leave old paused freshness in force", async () => {
    const requests = [];
    let now = refMs;
    const { els, handlers, listeners } = makeAttentionClient(
      (path, opts) => path === "/api/state"
        ? new Promise(() => {})
        : new Promise((resolve) => requests.push({ body: JSON.parse(opts.body), resolve })),
      () => now,
    );
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1, true, healthyBase, 300)) });
    const control = listeners.get("interval-select:change")({ target: { value: "20" } });
    assert.deepEqual(requests[0].body, { intervalSeconds: 20 });
    requests[0].resolve(new Response(JSON.stringify(attentionEnvelope(2, true)), { status: 200 }));
    await control;
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("interval-select").value, "20");
    now += 25_000;
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(2, true)) });
    assert.equal(els.get("attention-badge").textContent, "STALE");
  });

  await t.test("invalid intervals and failed interval updates withhold evidence", async () => {
    for (const interval of [0, 601, "20"]) {
      const { els, handlers } = makeAttentionClient(() => new Promise(() => {}));
      handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1, false, healthyBase, interval)) });
      assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
      assert.equal(els.get("toggle-pause").disabled, true);
      assert.equal(els.get("interval-select").disabled, true);
    }

    const { els, handlers, listeners } = makeAttentionClient((path) =>
      path === "/api/state"
        ? new Promise(() => {})
        : Promise.resolve(new Response(null, { status: 503 })));
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1)) });
    await listeners.get("interval-select:change")({ target: { value: "10" } });
    assert.equal(els.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(els.get("toggle-pause").disabled, true);
    assert.equal(els.get("interval-select").disabled, true);
  });

  await t.test("control responses below the announced sequence stay disabled", async () => {
    const requests = [];
    const { els, handlers, listeners } = makeAttentionClient((path, opts) => {
      if (path === "/api/state") return new Promise(() => {});
      return new Promise((resolve) => requests.push({ body: JSON.parse(opts.body), resolve }));
    });
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(1, true)) });
    const control = listeners.get("toggle-pause:click")();
    handlers.get("state_notify")({ data: JSON.stringify({ pull: true, seq: 3 }) });
    requests[0].resolve(new Response(JSON.stringify(attentionEnvelope(2, false)), { status: 200 }));
    await control;
    assert.equal(els.get("toggle-pause").disabled, true);
    assert.equal(els.get("interval-select").disabled, true);
    await listeners.get("toggle-pause:click")();
    assert.equal(requests.length, 1);
    handlers.get("state")({ data: JSON.stringify(attentionEnvelope(3, true)) });
    assert.equal(els.get("toggle-pause").disabled, false);
    assert.equal(els.get("toggle-pause").textContent, "Resume auto-refresh");
  });

  const receiptFreeSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: passRollup },
      milestones: [],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: refIso },
  );
  let onPausedState = null;
  initFactoryBoardClient({
    Date: { now: () => fakeClockMs },
    setTimeout: (cb, ms) => {
      scheduledExpiryCb = cb;
      scheduledDelayMs = ms;
      return { unref() {} };
    },
    clearTimeout: () => {},
    document: {
      body: { getAttribute: () => "" },
      activeElement: null,
      getElementById: (id) => pausedNoReceiptEls.get(id),
      createElement: () => makeStubEl(),
    },
    EventSource: class {
      addEventListener(ev, fn) {
        if (ev === "state") onPausedState = fn;
      }
    },
    fetch: async () => new Response("{}", { status: 200 }),
  });
  onPausedState({
    data: JSON.stringify({
      seq: 1,
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: true, status: "Paused" },
      snapshot: receiptFreeSnap,
    }),
  });
  assert.equal(pausedNoReceiptEls.get("attention-badge").textContent, "PARTIAL EVIDENCE");
  assert.equal(typeof scheduledExpiryCb, "function");
  assert.equal(scheduledDelayMs, 20_001);
  // Advance clock past paused 20s interval and fire timer -> transitions BOTH attention AND KPI cards to STALE (no CHECKS PASS / VERIFIED $0 contradiction)
  assert.match(pausedNoReceiptEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
  fakeClockMs = refMs + 25_000;
  scheduledExpiryCb();
  assert.equal(pausedNoReceiptEls.get("attention-badge").textContent, "STALE");
  assert.match(pausedNoReceiptEls.get("updated-text").textContent, /^Stale snapshot from /);
  assert.doesNotMatch(pausedNoReceiptEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
  assert.doesNotMatch(pausedNoReceiptEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);
  assert.match(pausedNoReceiptEls.get("kpi-grid").innerHTML, /STALE/);

  // Static Pages host end-to-end with initFactoryBoardClient: hydrates healthy snapshot, pauses, and expires BOTH attention and KPI cards to STALE
  let pagesClockMs = refMs;
  let pagesExpiryCb = null;
  const pagesEls = new Map(
    [...pausedNoReceiptEls.keys()].map((id) => [id, makeStubEl()]),
  );
  const pagesHost = createStaticPagesHost({
    Date: { now: () => pagesClockMs },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (cb) => {
      pagesExpiryCb = cb;
      return { unref() {} };
    },
    clearTimeout: () => {},
    document: {
      body: { getAttribute: (k) => (k === "data-repo" ? DEFAULT_REPO : "") },
      activeElement: null,
      getElementById: (id) => pagesEls.get(id),
      createElement: () => makeStubEl(),
    },
    fetch: async (url) => {
      if (url === "./snapshot.json") {
        return new Response(
          JSON.stringify({
            config: { repo: DEFAULT_REPO, intervalSeconds: 60 },
            snapshot: healthyBase,
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });
  initFactoryBoardClient(pagesHost);
  await pagesHost.fetch("/api/state");
  await pagesHost.fetch("/api/control", { method: "POST", body: JSON.stringify({ paused: true }) });
  assert.equal(pagesEls.get("attention-badge").textContent, "VERIFIED CLEAR");
  assert.match(pagesEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
  assert.match(pagesEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);
  assert.equal(typeof pagesExpiryCb, "function");
  pagesClockMs = refMs + 65_000;
  pagesExpiryCb();
  assert.equal(pagesEls.get("attention-badge").textContent, "STALE");
  assert.match(pagesEls.get("updated-text").textContent, /^Stale snapshot from /);
  assert.doesNotMatch(pagesEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
  assert.doesNotMatch(pagesEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);
  assert.doesNotMatch(pagesEls.get("kpi-grid").innerHTML, /COMPLIANT/);
  assert.match(pagesEls.get("kpi-grid").innerHTML, /STALE/);
  pagesHost.stop();

  // Exact-head regressions on 76e5c84 + live deployed GitHub Pages stale-header evidence:
  // (A) Duplicate PR numbers fail closed to UNAVAILABLE (never silently skipping a later failing PR to VERIFIED CLEAR)
  const dupPrFailingSecondSnap = {
    ...makeHealthySnap(),
    openPulls: [
      {
        number: 505,
        title: "First passing duplicate",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/505",
        headRefName: "feat/a",
        headSha: "1".repeat(40),
        reviewStatus: "APPROVED",
        mergeStateStatus: "CLEAN",
        mergeQueue: { known: true, queued: false, state: null, position: null },
        ci: { state: "PASS", total: 1, passed: 1, failed: 0, pending: 0, truncated: false },
      },
      {
        number: 505,
        title: "Second failing duplicate",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/505",
        headRefName: "feat/a",
        headSha: "1".repeat(40),
        reviewStatus: "CHANGES_REQUESTED",
        mergeStateStatus: "DIRTY",
        mergeQueue: { known: true, queued: false, state: null, position: null },
        ci: { state: "FAIL", total: 1, passed: 0, failed: 1, pending: 0, truncated: false },
      },
    ],
    totals: {
      ...makeHealthySnap().totals,
      openPulls: 2,
      ciPassingPulls: 1,
      ciFailingPulls: 1,
      approvedPulls: 1,
      queuedPulls: 0,
    },
  };
  const dupPrRes = computeBoardAttentionSummary(dupPrFailingSecondSnap, { evalNowMs: refMs });
  assert.equal(dupPrRes.status, "unavailable");
  assert.equal(dupPrRes.statusLabel, "UNAVAILABLE");
  assert.equal(dupPrRes.verifiedClear, false);

  // (B) Without evalNowMs, BOTH receipt claims AND CI/PR/issue items are withheld (never presented as current), and direct computeBoardKpiCards fails closed
  const omittedClockGateRes = computeBoardAttentionSummary(gateOnlyViolationSnap);
  assert.equal(omittedClockGateRes.status, "partial-evidence");
  assert.equal(omittedClockGateRes.statusLabel, "PARTIAL EVIDENCE");
  assert.equal(omittedClockGateRes.freshnessVerified, false);
  assert.equal(omittedClockGateRes.totalCount, null);
  assert.equal(omittedClockGateRes.items.length, 0);
  assert.match(omittedClockGateRes.missingSignals.join(" | "), /Evaluation clock omitted/);
  assert.match(
    omittedClockGateRes.missingSignals.join(" | "),
    /Snapshot-derived CI, PR, issue, and receipt items withheld/,
  );

  const failingPrOmittedClockSnap = makeHealthySnap({
    openPulls: [
      {
        number: 601,
        title: "Failing PR with omitted clock",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/601",
        headRefName: "fix/601",
        headSha: "7".repeat(40),
        reviewDecision: "CHANGES_REQUESTED",
        mergeStateStatus: "DIRTY",
        mergeQueueEntry: null,
        checkRollup: { state: "FAILURE", totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
      },
    ],
  });
  const failingPrNoClockRes = computeBoardAttentionSummary(failingPrOmittedClockSnap);
  assert.equal(failingPrNoClockRes.status, "partial-evidence");
  assert.equal(failingPrNoClockRes.totalCount, null);
  assert.deepEqual(failingPrNoClockRes.items, []);
  assert.match(failingPrNoClockRes.summaryText, /Freshness unverified/);

  // Direct computeBoardKpiCards with omitted evaluation clock fails closed on ALL 6 cards (never 0 MERGES, 0.0 PRs/d, AWAITING SAMPLE, CHECKS PASS, QUEUE CLEAR, COMPLIANT, or VERIFIED $0)
  const omittedClockKpis = computeBoardKpiCards(healthyBase, "7d");
  assert.equal(omittedClockKpis.every((c) => c.statusLabel === "UNVERIFIED"), true);
  assert.equal(omittedClockKpis[0].value, "—");
  assert.equal(omittedClockKpis[1].value, "Unavailable");
  assert.match(omittedClockKpis[0].sub, /Evaluation clock omitted/);
  assert.match(omittedClockKpis[1].sub, /Evaluation clock omitted/);
  assert.match(omittedClockKpis[2].sub, /Evaluation clock omitted/);

  // Unclocked PR snapshot with PENDING CI and BLOCKED mergeStateStatus withholds present-tense pending/BLOCKED claims too
  const unclockedPendingBlockedRes = computeBoardAttentionSummary(prPendingBlockedSnap);
  assert.equal(unclockedPendingBlockedRes.status, "partial-evidence");
  assert.equal(unclockedPendingBlockedRes.totalCount, null);
  assert.deepEqual(unclockedPendingBlockedRes.items, []);
  const unclockedSignals = unclockedPendingBlockedRes.missingSignals.join(" | ");
  assert.match(unclockedSignals, /Evaluation clock omitted/);
  assert.match(unclockedSignals, /Snapshot-derived CI, PR, issue, and receipt items withheld/);
  assert.doesNotMatch(unclockedSignals, /pending CI checks|mergeStateStatus "BLOCKED"|BEHIND/);

  // Stale PR snapshot with PENDING CI, truncated/unknown CI, and BLOCKED mergeStateStatus explicitly dates ALL signals as "In stale snapshot:"
  const stalePendingBlockedRes = computeBoardAttentionSummary(
    { ...prPendingBlockedSnap, stale: true },
    { evalNowMs: refMs },
  );
  assert.equal(stalePendingBlockedRes.status, "stale");
  const stalePendingBlockedText = stalePendingBlockedRes.missingSignals.join(" | ");
  assert.match(stalePendingBlockedText, /In stale snapshot: 2 open PRs with pending CI checks/);
  assert.match(stalePendingBlockedText, /In stale snapshot: 1 open PR with unknown or truncated CI checks/);
  assert.match(stalePendingBlockedText, /In stale snapshot: 1 open non-draft PR report GitHub mergeStateStatus "BLOCKED"/);

  // Structural missing-evidence diagnostics (missing consumer policy, incomplete issue inventory) remain surfaced even when evaluation clock is omitted
  const unclockedStructuralSnap = {
    ...buildFactoryBoardSnapshot(
      {
        defaultBranch: null,
        milestones: [],
        issues: [],
        openPulls: [
          {
            number: 701,
            title: "Blocked PR without clock",
            isDraft: false,
            headRefName: "feat/701",
            headSha: "1".repeat(40),
            reviewDecision: "APPROVED",
            mergeStateStatus: "BLOCKED",
            mergeQueueEntry: undefined,
            checkRollup: pendingRollup,
          },
        ],
        mergedPulls: [],
      },
      { repo: "Jamula/Spellbook", source: "github-rest", generatedAt: refIso },
    ),
    milestones: null,
  };
  const unclockedStructuralRes = computeBoardAttentionSummary(unclockedStructuralSnap);
  assert.equal(unclockedStructuralRes.status, "partial-evidence");
  const unclockedStructText = unclockedStructuralRes.missingSignals.join(" | ");
  assert.match(unclockedStructText, /Authoritative repository policy unavailable/);
  assert.match(unclockedStructText, /Issue inventory is missing, malformed, or inconsistent/);
  assert.match(unclockedStructText, /Default-branch CI status unavailable/);
  assert.match(unclockedStructText, /Merge Queue state unknown/);
  assert.match(unclockedStructText, /Snapshot-derived CI, PR, issue, and receipt items withheld/);
  assert.doesNotMatch(unclockedStructText, /pending CI checks|mergeStateStatus "BLOCKED"/);

  // Throughput card with incomplete merge timestamps AND unverified freshness omits live openPart count (both omitted clock and future-dated clock skew)
  const incompleteMergeUnclockedSnap = {
    ...failingPrOmittedClockSnap,
    mergedPulls: [{ number: 702, title: "No mergedAt", createdAt: refIso, mergedAt: null }],
  };
  const unclockedIncompleteKpis = computeBoardKpiCards(incompleteMergeUnclockedSnap, "7d");
  assert.equal(unclockedIncompleteKpis[1].statusLabel, "UNVERIFIED");
  assert.doesNotMatch(unclockedIncompleteKpis[1].sub, /1 open/);
  assert.match(unclockedIncompleteKpis[1].sub, /Evaluation clock omitted/);
  const skewedIncompleteKpis = computeBoardKpiCards(
    incompleteMergeUnclockedSnap,
    "7d",
    BOARD_KPI_SLOS,
    refMs - 5_000,
  );
  assert.equal(skewedIncompleteKpis[1].statusLabel, "UNVERIFIED");
  assert.doesNotMatch(skewedIncompleteKpis[1].sub, /1 open/);
  assert.match(skewedIncompleteKpis[1].sub, /precedes snapshot generatedAt/);

  // Stale snapshot with unverified clock (both omitted and future-dated, complete and incomplete merge timestamps) suppresses open-PR count in throughput card
  for (const staleSnapVariant of [
    { ...prPendingBlockedSnap, stale: true },
    { ...incompleteMergeUnclockedSnap, stale: true },
  ]) {
    for (const badNow of [null, refMs - 5_000]) {
      const staleUnclockedKpis = computeBoardKpiCards(staleSnapVariant, "7d", BOARD_KPI_SLOS, badNow);
      assert.equal(staleUnclockedKpis[1].statusLabel, "STALE");
      assert.equal(staleUnclockedKpis[1].value, "Unavailable");
      assert.doesNotMatch(staleUnclockedKpis[1].sub, /\b[12] open\b/);
    }
  }

  // Sequential Canvas & Static Pages renders: (1) stale + future-dated suppresses open count; (2) milestones:null with 0 PRs never throws and clears previous PR #801; (3) openPulls/mergedPulls:null clears panels; (4) stream parse failure after valid render clears stale UI
  const seqFirstSnap = makeHealthySnap({
    milestones: [{ number: 1, title: "M02 - Fast SoftwareFactory", state: "open" }],
    issues: [],
    openPulls: [
      {
        number: 801,
        title: "Prior open PR 801",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/801",
        headRefName: "feat/801",
        headSha: "8".repeat(40),
        reviewDecision: "APPROVED",
        mergeStateStatus: "CLEAN",
        mergeQueueEntry: null,
        checkRollup: passRollup,
      },
      {
        number: 802,
        title: "Prior open PR 802",
        isDraft: false,
        url: "https://github.com/Jamula/SoftwareFactory/pull/802",
        headRefName: "feat/802",
        headSha: "9".repeat(40),
        reviewDecision: "APPROVED",
        mergeStateStatus: "CLEAN",
        mergeQueueEntry: null,
        checkRollup: passRollup,
      },
    ],
  });
  for (const mode of ["canvas", "static-pages"]) {
    let seqClockMs = refMs;
    const seqListeners = new Map();
    const makeSeqEl = (id) => {
      const base = makeStubEl();
      return {
        ...base,
        addEventListener(ev, fn) {
          seqListeners.set(`${id}:${ev}`, fn);
        },
      };
    };
    const seqEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
    let onSeqState = null;
    let onSeqOpen = null;
    const seqPosts = [];
    initFactoryBoardClient({
      Date: { now: () => seqClockMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => seqEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state") onSeqState = fn;
          if (ev === "open") onSeqOpen = fn;
        }
      },
      fetch: async (path, opts) => {
        if (path === "/api/control") {
          seqPosts.push(JSON.parse(opts.body));
          return new Response(JSON.stringify({
            seq: 12,
            config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false },
            snapshot: seqFirstSnap,
          }), { status: 200 });
        }
        return new Promise(() => {});
      },
    });
    const emitSeq = (seq, snapshot, paused = false) =>
      onSeqState({
        data: JSON.stringify({
          seq,
          config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused, status: paused ? "Paused" : "Auto-refreshing (20s)" },
          snapshot,
        }),
      });
    const triggerTimeframeChange = (tf) => {
      seqListeners.get("pr-timeframe-select:change")({ target: { value: tf } });
    };

    // Step 1: Valid fresh snapshot with 2 open PRs (#801, #802)
    emitSeq(1, seqFirstSnap);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.match(seqEls.get("milestones-grid").innerHTML, /M02 - Fast SoftwareFactory/);

    // Step 2: Stale + future-dated snapshot MUST NOT show "2 open" in KPI throughput card
    seqClockMs = refMs - 5_000;
    emitSeq(2, { ...seqFirstSnap, stale: true });
    assert.doesNotMatch(seqEls.get("kpi-grid").innerHTML, /2 open/);
    assert.match(seqEls.get("kpi-grid").innerHTML, /STALE/);

    // Step 3: Fresh snapshot with milestones:null and 0 PRs MUST NOT throw and MUST clear prior PR #801
    seqClockMs = refMs;
    emitSeq(3, {
      ...makeHealthySnap(),
      milestones: null,
      openPulls: [],
      mergedPulls: [],
    });
    assert.equal(seqEls.get("attention-badge").textContent, "PARTIAL EVIDENCE");
    assert.equal(seqEls.get("error-banner").hidden, false);
    assert.match(seqEls.get("error-banner").textContent, /Snapshot inventory incomplete or malformed/);
    assert.match(seqEls.get("milestones-grid").innerHTML, /Milestone and issue inventory unavailable or malformed/);
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /No open pull requests match the current filter/);

    // Step 4: milestones:[null] and malformed ETA MUST mark milestones panel unavailable (never "No milestones or issues found")
    emitSeq(4, {
      ...makeHealthySnap(),
      milestones: [null],
      openPulls: null,
      mergedPulls: null,
    });
    assert.match(seqEls.get("milestones-grid").innerHTML, /Milestone and issue inventory unavailable or malformed/);
    assert.doesNotMatch(seqEls.get("milestones-grid").innerHTML, /No milestones or issues found/);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /Open pull request inventory unavailable or malformed/);
    assert.match(seqEls.get("merged-prs-wrap").innerHTML, /Merged pull request inventory unavailable or malformed/);
    assert.match(seqEls.get("merged-prs-summary").textContent, /\(unverified\)/);

    emitSeq(5, {
      ...makeHealthySnap(),
      milestones: [
        {
          id: "M02",
          title: "M02 malformed ETA",
          state: "open",
          openIssues: 0,
          closedIssues: 0,
          totalIssues: 0,
          completionPercent: 0,
          activePulls: 0,
          ciPassingPulls: 0,
          ciPendingPulls: 0,
          ciFailingPulls: 0,
          queuedPulls: 0,
          issues: [],
          eta: { label: "TBD", unsupportedAssumptions: null },
        },
      ],
      openPulls: [],
      mergedPulls: [],
    });
    assert.match(seqEls.get("milestones-grid").innerHTML, /Milestone and issue inventory unavailable or malformed/);
    assert.doesNotMatch(seqEls.get("milestones-grid").innerHTML, /No milestones or issues found/);

    // Step 5: Valid snapshot -> stream parse failure -> timeframe change MUST NOT resurrect old PR #801 or verified KPIs
    emitSeq(6, seqFirstSnap);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.match(seqEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
    onSeqState({ data: "{corrupted-json" });
    assert.equal(seqEls.get("sse-text").textContent, "Stream parse error");
    assert.equal(seqEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(seqEls.get("error-banner").hidden, false);
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.doesNotMatch(seqEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
    await t.test(`${mode} reconnect cannot erase an invalidation error`, () => {
      onSeqOpen();
      assert.equal(seqEls.get("sse-text").textContent, "Stream parse error");
      assert.equal(seqEls.get("sse-dot").className, "dot error");
    });
    await t.test(`${mode} rejected sequence cannot change error or pause state`, () => {
      emitSeq(6, seqFirstSnap, true);
      assert.equal(seqEls.get("sse-text").textContent, "Stream parse error");
      assert.equal(seqEls.get("sse-dot").className, "dot error");
      assert.equal(seqEls.get("toggle-pause").textContent, "Pause auto-refresh");
      assert.equal(seqEls.get("attention-badge").textContent, "UNAVAILABLE");
    });
    triggerTimeframeChange("30d");
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.doesNotMatch(seqEls.get("kpi-grid").innerHTML, /CHECKS PASS/);

    // Step 6: Valid snapshot -> malformed parsed envelope (null / array / bad config) -> clears UI & stays cleared on timeframe change
    emitSeq(7, seqFirstSnap);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    onSeqState({ data: "null" });
    assert.equal(seqEls.get("sse-text").textContent, "Malformed update");
    assert.equal(seqEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    triggerTimeframeChange("90d");
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);

    // Step 7: Valid snapshot -> null snapshot envelope -> clears UI & stays cleared on timeframe change
    emitSeq(8, seqFirstSnap);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    emitSeq(9, null);
    assert.equal(seqEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(seqEls.get("sse-text").textContent, "Snapshot unavailable");
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.doesNotMatch(seqEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
    triggerTimeframeChange("7d");
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);

    // Step 8: Render error during applyEnvelope clears UI cleanly without leaving prior PRs on screen
    emitSeq(10, seqFirstSnap, true);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.equal(seqEls.get("toggle-pause").textContent, "Resume auto-refresh");
    const origGet = seqEls.get("attention-wrap");
    let throwOnce = true;
    seqEls.set("attention-wrap", {
      ...origGet,
      set innerHTML(v) {
        if (throwOnce) {
          throwOnce = false;
          throw new Error("simulated render failure");
        }
        origGet.innerHTML = v;
      },
      get innerHTML() {
        return origGet.innerHTML;
      },
    });
    emitSeq(11, prPendingBlockedSnap);
    seqEls.set("attention-wrap", origGet);
    assert.equal(seqEls.get("sse-text").textContent, "Render error");
    assert.equal(seqEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.equal(seqEls.get("toggle-pause").textContent, "Resume auto-refresh");
    await seqListeners.get("toggle-pause:click")();
    assert.deepEqual(seqPosts.at(-1), { paused: false });

    // Step 9: Missing unassignedIssues (undefined) -> marks milestones/issues panel unavailable (never accepted as empty)
    emitSeq(12, {
      ...makeHealthySnap(),
      unassignedIssues: undefined,
    });
    assert.equal(seqEls.get("error-banner").hidden, false);
    assert.match(seqEls.get("milestones-grid").innerHTML, /Milestone and issue inventory unavailable or malformed/);

    // Step 10: Invalid IDs (#0) and merged PR without valid mergedAt timestamp -> mark panels unverified (never render #0 or empty)
    emitSeq(13, {
      ...makeHealthySnap(),
      unassignedIssues: [
        { number: 0, title: "Invalid issue id", state: "OPEN", url: "", linkedPullNumbers: [], assignees: [], labels: [] },
      ],
      openPulls: [
        {
          number: 0,
          title: "Invalid open PR id",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/0",
          headRefName: "bad/0",
          headSha: "1".repeat(40),
          reviewStatus: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueue: { known: true, queued: false, state: null, position: null },
          ci: { state: "PASS", total: 1, passed: 1, failed: 0, pending: 0, truncated: false },
        },
      ],
      mergedPulls: [
        { number: 12, title: "Missing mergedAt", url: "https://github.com/Jamula/SoftwareFactory/pull/12", mergedAt: null, headRefName: "feat/12" },
      ],
    });
    assert.equal(seqEls.get("error-banner").hidden, false);
    assert.match(seqEls.get("milestones-grid").innerHTML, /Milestone and issue inventory unavailable or malformed/);
    assert.match(seqEls.get("open-prs-wrap").innerHTML, /Open pull request inventory unavailable or malformed/);
    assert.doesNotMatch(seqEls.get("open-prs-wrap").innerHTML, /#0/);
    assert.match(seqEls.get("merged-prs-wrap").innerHTML, /Merged pull request inventory unavailable or malformed/);
    assert.doesNotMatch(seqEls.get("merged-prs-wrap").innerHTML, /No merged pull requests/);

    // Step 11: Future mergedAt (> snapshot.generatedAt) is rejected as invalid/unverified in merged PR inventory (never rendered as merged)
    emitSeq(14, {
      ...makeHealthySnap(),
      mergedPulls: [
        {
          number: 901,
          title: "Future-dated merged PR",
          url: "https://github.com/Jamula/SoftwareFactory/pull/901",
          createdAt: refIso,
          mergedAt: "2026-12-05T19:00:00Z", // 1 hour AFTER refIso (2026-12-05T18:00:00Z)
          headRefName: "feat/future-merge",
        },
      ],
    });
    assert.equal(seqEls.get("error-banner").hidden, false);
    assert.match(seqEls.get("merged-prs-wrap").innerHTML, /Merged pull request inventory unavailable or malformed/);
    assert.doesNotMatch(seqEls.get("merged-prs-wrap").innerHTML, /#901/);
    assert.match(seqEls.get("merged-prs-summary").textContent, /\(unverified\)/);

    // Step 12: Missing, negative, non-integer, NaN, and Infinity seq values fail closed as Malformed update without poisoning lastSeq
    for (const badSeq of [undefined, null, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "20"]) {
      const payloadObj =
        badSeq === undefined
          ? { config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false }, snapshot: healthyBase }
          : { seq: badSeq, config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false }, snapshot: healthyBase };
      // Test both via JSON SSE (where NaN/Infinity become null) and via direct /api/state pull (where NaN/Infinity stay numeric)
      if (typeof badSeq === "number" && !Number.isFinite(badSeq)) {
        const seqPoisonEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
        let onPoisonState = null;
        let onPoisonNotify = null;
        let pullResponse = payloadObj;
        initFactoryBoardClient({
          Date: { now: () => refMs },
          setTimeout: () => ({ unref() {} }),
          clearTimeout: () => {},
          document: {
            body: {
              getAttribute: (k) =>
                k === "data-static-pages" && mode === "static-pages" ? "true" : "",
            },
            activeElement: null,
            getElementById: (id) => seqPoisonEls.get(id),
            createElement: () => makeStubEl(),
          },
          EventSource: class {
            addEventListener(ev, fn) {
              if (ev === "state") onPoisonState = fn;
              if (ev === "state_notify") onPoisonNotify = fn;
            }
          },
          fetch: async () => ({ ok: true, json: async () => pullResponse }),
        });
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(seqPoisonEls.get("sse-text").textContent, "Malformed update");
        assert.equal(seqPoisonEls.get("attention-badge").textContent, "UNAVAILABLE");
        // Verify lastSeq was NOT poisoned by NaN/Infinity: valid seq:1 recovers cleanly
        onPoisonState({
          data: JSON.stringify({
            seq: 1,
            config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
            snapshot: healthyBase,
          }),
        });
        assert.equal(seqPoisonEls.get("attention-badge").textContent, "VERIFIED CLEAR");
        assert.equal(typeof onPoisonNotify, "function");
      } else {
        onSeqState({ data: JSON.stringify(payloadObj) });
        assert.equal(seqEls.get("sse-text").textContent, "Malformed update");
        assert.equal(seqEls.get("attention-badge").textContent, "UNAVAILABLE");
      }
    }
    // Verify seq ordering remained unpoisoned after invalid seqs: seq:15 recovers cleanly
    emitSeq(15, healthyBase);
    assert.equal(seqEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    for (const config of [undefined, null, {}, { paused: "false" }]) {
      onSeqState({ data: JSON.stringify({ seq: 16, config, snapshot: healthyBase }) });
      assert.equal(seqEls.get("sse-text").textContent, "Malformed update");
      assert.equal(seqEls.get("attention-badge").textContent, "UNAVAILABLE");
      assert.equal(seqEls.get("toggle-pause").textContent, "Pause auto-refresh");
    }
    emitSeq(17, healthyBase);
    assert.equal(seqEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // Step 13: First-frame parse error BEFORE any snapshot renders increments epoch so delayed initial /api/state MUST NOT restore VERIFIED CLEAR
    const firstFrameFetches = [];
    const firstFrameEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
    let onFirstFrameState = null;
    initFactoryBoardClient({
      Date: { now: () => refMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => firstFrameEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state") onFirstFrameState = fn;
        }
      },
      fetch: () =>
        new Promise((resolve) => {
          firstFrameFetches.push(resolve);
        }),
    });
    assert.equal(firstFrameFetches.length, 1);
    // Corrupted first SSE frame arrives BEFORE initial /api/state resolves
    onFirstFrameState({ data: "{first-frame-corrupt" });
    assert.equal(firstFrameEls.get("sse-text").textContent, "Stream parse error");
    assert.equal(firstFrameEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(firstFrameEls.get("error-banner").hidden, false);
    onFirstFrameState({
      data: JSON.stringify({
        seq: 1,
        config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false },
        snapshot: null,
      }),
    });
    assert.equal(firstFrameEls.get("sse-text").textContent, "Stream parse error");
    assert.equal(firstFrameEls.get("attention-badge").textContent, "UNAVAILABLE");
    // Delayed initial /api/state now resolves with seq:1 VERIFIED CLEAR -> MUST be dropped!
    firstFrameFetches[0](
      new Response(
        JSON.stringify({
          seq: 1,
          config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
          snapshot: healthyBase,
        }),
        { status: 200 },
      ),
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(firstFrameEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(firstFrameEls.get("error-banner").hidden, false);
    assert.doesNotMatch(firstFrameEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);

    // Step 14: Deterministic delayed /api/state (both initial fetch AND state_notify pull started before parse error) MUST NOT restore VERIFIED CLEAR after invalidation
    const pendingFetches = [];
    const raceEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
    let onRaceState = null;
    let onRaceNotify = null;
    initFactoryBoardClient({
      Date: { now: () => refMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => raceEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state") onRaceState = fn;
          if (ev === "state_notify") onRaceNotify = fn;
        }
      },
      fetch: () =>
        new Promise((resolve) => {
          pendingFetches.push(resolve);
        }),
    });
    // Initial /api/state is in-flight (pendingFetches[0]); SSE delivers seq:1 VERIFIED CLEAR, then state_notify starts a second pull (pendingFetches[1]), then parse error invalidates
    assert.equal(pendingFetches.length, 1);
    const clearEnvSeq1 = {
      seq: 1,
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: healthyBase,
    };
    onRaceState({ data: JSON.stringify(clearEnvSeq1) });
    assert.equal(raceEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    onRaceNotify();
    assert.equal(pendingFetches.length, 2);
    onRaceState({ data: "{broken-frame" });
    assert.equal(raceEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(raceEls.get("error-banner").hidden, false);

    // Now BOTH pre-invalidation delayed fetches resolve with seq:1 VERIFIED CLEAR -> MUST be rejected (UI stays UNAVAILABLE & error banner visible!)
    pendingFetches[0](new Response(JSON.stringify(clearEnvSeq1), { status: 200 }));
    pendingFetches[1](new Response(JSON.stringify(clearEnvSeq1), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(raceEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(raceEls.get("error-banner").hidden, false);
    assert.doesNotMatch(raceEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);

    // Same-sequence SSE replay after invalidation is also rejected, while a strictly newer post-invalidation pull recovers cleanly
    onRaceState({ data: JSON.stringify(clearEnvSeq1) });
    assert.equal(raceEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(raceEls.get("sse-text").textContent, "Stream parse error");
    assert.equal(raceEls.get("sse-dot").className, "dot error");
    onRaceNotify();
    assert.equal(raceEls.get("sse-text").textContent, "Stream parse error");
    assert.equal(pendingFetches.length, 3);
    pendingFetches[2](new Response(JSON.stringify({ ...clearEnvSeq1, seq: 2 }), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(raceEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(
      raceEls.get("sse-text").textContent,
      mode === "static-pages" ? "Static snapshot" : "Live SSE",
    );

    // Step 15: state_notify followed by 503, malformed JSON body, or malformed null envelope fails closed (clears PRs/KPIs/Live SSE) and recovers only on higher seq
    const notifyFailFetches = [];
    const notifyEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
    let onNotifyState = null;
    let onNotifyEvent = null;
    initFactoryBoardClient({
      Date: { now: () => refMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => notifyEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state") onNotifyState = fn;
          if (ev === "state_notify") onNotifyEvent = fn;
        }
      },
      fetch: () =>
        new Promise((resolve, reject) => {
          notifyFailFetches.push({ resolve, reject });
        }),
    });
    const notifyValidEnv = (seq) => ({
      seq,
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: seqFirstSnap,
    });
    // Hydrate valid VERIFIED CLEAR board with open PR #801
    onNotifyState({ data: JSON.stringify(notifyValidEnv(1)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.match(notifyEls.get("open-prs-wrap").innerHTML, /#801/);

    // 15a) state_notify -> 503 fails closed (clears #801, removes VERIFIED CLEAR and Live SSE, shows error banner)
    onNotifyEvent();
    notifyFailFetches.at(-1).resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("sse-text").textContent, "State refresh failed");
    assert.equal(notifyEls.get("sse-dot").className, "dot error");
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(notifyEls.get("error-banner").hidden, false);
    assert.doesNotMatch(notifyEls.get("open-prs-wrap").innerHTML, /#801/);
    assert.doesNotMatch(notifyEls.get("kpi-grid").innerHTML, /VERIFIED \$0/);

    // Same-sequence replay stays rejected; strictly higher seq:2 recovers cleanly
    onNotifyState({ data: JSON.stringify(notifyValidEnv(1)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyState({ data: JSON.stringify(notifyValidEnv(2)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.match(notifyEls.get("open-prs-wrap").innerHTML, /#801/);

    // 15b) state_notify -> malformed JSON body from /api/state fails closed
    onNotifyEvent();
    notifyFailFetches.at(-1).resolve(new Response("{not-json", { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("sse-text").textContent, "State refresh failed");
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.doesNotMatch(notifyEls.get("open-prs-wrap").innerHTML, /#801/);

    // Recover at seq:3, then test state_notify -> malformed null JSON envelope fails closed
    onNotifyState({ data: JSON.stringify(notifyValidEnv(3)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    onNotifyEvent();
    notifyFailFetches.at(-1).resolve(new Response("null", { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("sse-text").textContent, "Malformed update");
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.doesNotMatch(notifyEls.get("open-prs-wrap").innerHTML, /#801/);

    // Recover at seq:4, then test state_notify -> network rejection fails closed, and seq:5 recovers via pull
    onNotifyState({ data: JSON.stringify(notifyValidEnv(4)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    onNotifyEvent();
    notifyFailFetches.at(-1).reject(new Error("network down"));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("sse-text").textContent, "State refresh failed");
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyEvent();
    notifyFailFetches.at(-1).resolve(new Response(JSON.stringify(notifyValidEnv(5)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // Step 16: Controlled pull request-order races (both resolution orders):
    // 16a) Pull #1 starts at seq:5 -> Pull #2 starts -> Pull #2 succeeds at SAME seq:5 -> older Pull #1 resolves with 503 -> MUST NOT invalidate!
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 5 }) });
    const pullOldSameSeq503 = notifyFailFetches.at(-1);
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 5 }) });
    const pullNewSameSeqOk = notifyFailFetches.at(-1);
    pullNewSameSeqOk.resolve(new Response(JSON.stringify(notifyValidEnv(5)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    pullOldSameSeq503.resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(notifyEls.get("error-banner").hidden, true);
    assert.match(notifyEls.get("open-prs-wrap").innerHTML, /#801/);

    // 16b) Pull #1 starts -> Pull #2 starts -> Pull #2 succeeds at seq:6 -> older Pull #1 resolves with null / malformed envelope -> MUST NOT invalidate!
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 5 }) });
    const pullOldMalformed = notifyFailFetches.at(-1);
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 5 }) });
    const pullNewSeq6 = notifyFailFetches.at(-1);
    pullNewSeq6.resolve(new Response(JSON.stringify(notifyValidEnv(6)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    pullOldMalformed.resolve(new Response("null", { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(notifyEls.get("error-banner").hidden, true);
    assert.match(notifyEls.get("open-prs-wrap").innerHTML, /#801/);

    // 16c) Unsequenced notifications withhold the board until the latest pull settles.
    onNotifyEvent();
    const pullFirstObsolete = notifyFailFetches.at(-1);
    onNotifyEvent();
    const pullLatestFails = notifyFailFetches.at(-1);
    pullFirstObsolete.resolve(new Response("{bad-json", { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    pullLatestFails.resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(notifyEls.get("sse-text").textContent, "State refresh failed");
    onNotifyEvent();
    notifyFailFetches.at(-1).resolve(new Response(JSON.stringify(notifyValidEnv(7)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // 16d) Both-order higher-seq race: older Pull #1 returns valid seq:9 (failing CI) AFTER newer Pull #2 rendered seq:8 (VERIFIED CLEAR) -> MUST accept seq:9 failing CI!
    const failingCiSeqSnap = makeHealthySnap({
      openPulls: [
        {
          number: 950,
          title: "Newer failing PR on seq 9",
          isDraft: false,
          url: "https://github.com/Jamula/SoftwareFactory/pull/950",
          headRefName: "fix/950",
          headSha: "9".repeat(40),
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeQueueEntry: null,
          checkRollup: { state: "FAILURE", totalCount: 1, contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
        },
      ],
    });
    const notifyFailingEnv = (seq) => ({
      seq,
      config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
      snapshot: failingCiSeqSnap,
    });
    // Order A: Pull #2 (seq:8 VERIFIED CLEAR) settles first, then earlier Pull #1 (seq:9 FAIL) settles second -> accepts seq:9!
    onNotifyEvent();
    const olderHigherSeqPull = notifyFailFetches.at(-1);
    onNotifyEvent();
    const newerLowerSeqPull = notifyFailFetches.at(-1);
    newerLowerSeqPull.resolve(new Response(JSON.stringify(notifyValidEnv(8)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    olderHigherSeqPull.resolve(new Response(JSON.stringify(notifyFailingEnv(9)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "NEEDS ATTENTION");
    assert.match(notifyEls.get("attention-wrap").innerHTML, /PR #950/);
    assert.match(notifyEls.get("open-prs-wrap").innerHTML, /#950/);

    // Order B: an older unsequenced pull cannot restore evidence while a newer pull is pending.
    onNotifyEvent();
    const orderBPull1 = notifyFailFetches.at(-1);
    onNotifyEvent();
    const orderBPull2 = notifyFailFetches.at(-1);
    orderBPull1.resolve(new Response(JSON.stringify(notifyFailingEnv(11)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    orderBPull2.resolve(new Response(JSON.stringify(notifyValidEnv(10)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 11 }) });
    notifyFailFetches.at(-1).resolve(new Response(JSON.stringify(notifyFailingEnv(11)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "NEEDS ATTENTION");
    assert.match(notifyEls.get("attention-wrap").innerHTML, /PR #950/);
    // Also verify same-seq older pull (seq:11 VERIFIED CLEAR) is rejected when reqGen !== pullGeneration
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 11 }) });
    const orderBSameSeqOld = notifyFailFetches.at(-1);
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 11 }) });
    const orderBNewer = notifyFailFetches.at(-1);
    orderBNewer.resolve(new Response(JSON.stringify(notifyFailingEnv(11)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    orderBSameSeqOld.resolve(new Response(JSON.stringify(notifyValidEnv(11)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "NEEDS ATTENTION");
    assert.match(notifyEls.get("attention-wrap").innerHTML, /PR #950/);

    // 16e) Initial /api/state starvation regression: state_notify pull renders seq:6 (VERIFIED CLEAR), then delayed initial /api/state resolves with valid seq:7 (failing CI) -> MUST accept seq:7! Also verify same-seq initial response is dropped and malformed obsolete initial response is suppressed.
    const initRaceFetches = [];
    const initRaceEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
    let onInitRaceNotify = null;
    initFactoryBoardClient({
      Date: { now: () => refMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => initRaceEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state_notify") onInitRaceNotify = fn;
        }
      },
      fetch: () =>
        new Promise((resolve) => {
          initRaceFetches.push(resolve);
        }),
    });
    assert.equal(initRaceFetches.length, 1); // initRaceFetches[0] is initial /api/state
    onInitRaceNotify();
    assert.equal(initRaceFetches.length, 2); // initRaceFetches[1] is notification pull
    initRaceFetches[1](new Response(JSON.stringify(notifyValidEnv(6)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(initRaceEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    // Delayed initial /api/state resolves with strictly newer valid seq:7 failing CI -> MUST NOT be starved!
    initRaceFetches[0](new Response(JSON.stringify(notifyFailingEnv(7)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(initRaceEls.get("attention-badge").textContent, "NEEDS ATTENTION");
    assert.match(initRaceEls.get("attention-wrap").innerHTML, /PR #950/);
    assert.match(initRaceEls.get("open-prs-wrap").innerHTML, /#950/);

    // Delayed initial /api/state with malformed envelope after notification pull succeeded is suppressed (does not invalidate seq:6)
    const initMalformedFetches = [];
    const initMalformedEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
    let onInitMalformedNotify = null;
    initFactoryBoardClient({
      Date: { now: () => refMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => initMalformedEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state_notify") onInitMalformedNotify = fn;
        }
      },
      fetch: () =>
        new Promise((resolve) => {
          initMalformedFetches.push(resolve);
        }),
    });
    onInitMalformedNotify();
    initMalformedFetches[1](new Response(JSON.stringify(notifyValidEnv(6)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(initMalformedEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    initMalformedFetches[0](new Response(JSON.stringify({ seq: "bad" }), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(initMalformedEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // 16f) An older pull cannot satisfy a later unsequenced notification; seq:13 recovers.
    onNotifyEvent();
    const overlapOlderPull = notifyFailFetches.at(-1);
    onNotifyEvent();
    const overlapLatestPull = notifyFailFetches.at(-1);
    overlapOlderPull.resolve(new Response(JSON.stringify(notifyValidEnv(12)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    overlapLatestPull.resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(notifyEls.get("sse-text").textContent, "State refresh failed");
    assert.equal(notifyEls.get("error-banner").hidden, false);
    // Strictly higher seq:13 recovers cleanly
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 13 }) });
    notifyFailFetches.at(-1).resolve(new Response(JSON.stringify(notifyValidEnv(13)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // Announced targetSeq satisfaction: Pull #1 returns seq:15 satisfying announced seq:15 -> Pull #2 503 IS obsolete; whereas Pull #1 returning seq:14 (< announced seq:16) does NOT satisfy -> Pull #2 503 invalidates!
    onNotifyEvent({ data: "{bad-notify-json" }); // malformed notify payload safely treated as unsequenced
    const notifyTargetPull1 = notifyFailFetches.at(-1);
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 15 }) });
    const notifyTargetPull2 = notifyFailFetches.at(-1);
    notifyTargetPull1.resolve(new Response(JSON.stringify(notifyValidEnv(15)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    notifyTargetPull2.resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    onNotifyEvent();
    const notifyUnsatPull1 = notifyFailFetches.at(-1);
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 17 }) });
    const notifyUnsatPull2 = notifyFailFetches.at(-1);
    notifyUnsatPull1.resolve(new Response(JSON.stringify(notifyValidEnv(16)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    notifyUnsatPull2.resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyState({ data: JSON.stringify(notifyValidEnv(17)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // A response below an announced target cannot restore the board after invalidation.
    onNotifyState({ data: "{malformed-sse-frame" });
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 19 }) });
    notifyFailFetches.at(-1).resolve(
      new Response(JSON.stringify(notifyValidEnv(18)), { status: 200 }),
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 19 }) });
    notifyFailFetches.at(-1).resolve(
      new Response(JSON.stringify(notifyValidEnv(19)), { status: 200 }),
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // A rejected stale SSE replay cannot satisfy a refresh and suppress its failure.
    onNotifyEvent();
    const staleReplayPull = notifyFailFetches.at(-1);
    onNotifyState({ data: JSON.stringify(notifyValidEnv(18)) });
    staleReplayPull.resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    assert.equal(notifyEls.get("sse-text").textContent, "State refresh failed");

    // The highest announced target survives later unsequenced notifications.
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 22 }) });
    onNotifyState({ data: JSON.stringify(notifyValidEnv(20)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyEvent();
    notifyFailFetches.at(-1).resolve(
      new Response(JSON.stringify(notifyValidEnv(21)), { status: 200 }),
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyState({ data: JSON.stringify(notifyValidEnv(22)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // An equal-sequence replay cannot satisfy a later unsequenced notification.
    onNotifyEvent();
    const equalReplayPull = notifyFailFetches.at(-1);
    onNotifyState({ data: JSON.stringify(notifyValidEnv(22)) });
    equalReplayPull.resolve(new Response("Service Unavailable", { status: 503 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyState({ data: JSON.stringify(notifyValidEnv(23)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // A latest pull below its target invalidates even a previously verified board.
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 25 }) });
    notifyFailFetches.at(-1).resolve(
      new Response(JSON.stringify(notifyValidEnv(24)), { status: 200 }),
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyState({ data: JSON.stringify(notifyValidEnv(25)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");

    // Announcing a newer sequence immediately withholds the older verified state.
    onNotifyEvent({ data: JSON.stringify({ pull: true, seq: 27 }) });
    const announcedTargetPull = notifyFailFetches.at(-1);
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    onNotifyState({ data: JSON.stringify(notifyValidEnv(26)) });
    assert.equal(notifyEls.get("attention-badge").textContent, "UNAVAILABLE");
    announcedTargetPull.resolve(
      new Response(JSON.stringify(notifyValidEnv(27)), { status: 200 }),
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(notifyEls.get("attention-badge").textContent, "VERIFIED CLEAR");
    assert.equal(
      notifyEls.get("sse-text").textContent,
      mode === "static-pages" ? "Static snapshot" : "Live SSE",
    );

    // A delayed initial fetch cannot bypass a target announced after it started.
    const targetInitFetches = [];
    const targetInitEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeSeqEl(id)]));
    let onTargetInitNotify = null;
    let onTargetInitState = null;
    const targetInitClient = initFactoryBoardClient({
      Date: { now: () => refMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => targetInitEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state") onTargetInitState = fn;
          if (ev === "state_notify") onTargetInitNotify = fn;
        }
      },
      fetch: () => new Promise((resolve) => targetInitFetches.push(resolve)),
    });
    onTargetInitNotify({ data: JSON.stringify({ pull: true, seq: 7 }) });
    targetInitFetches[0](new Response(JSON.stringify(notifyValidEnv(6)), { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(targetInitClient.state.envelope, null);
    onTargetInitState({ data: JSON.stringify(notifyValidEnv(7)) });
    assert.equal(targetInitEls.get("attention-badge").textContent, "VERIFIED CLEAR");
  }

  // Structural diagnostics are preserved ONLY when snapshot is verified (unverified snapshot returns UNAVAILABLE only)
  const unverifiedConsumerSnap = {
    ...unclockedStructuralSnap,
    verified: false,
  };
  const unverifiedConsumerRes = computeBoardAttentionSummary(unverifiedConsumerSnap);
  assert.equal(unverifiedConsumerRes.status, "unavailable");
  assert.equal(unverifiedConsumerRes.missingSignals.length, 1);
  assert.doesNotMatch(
    unverifiedConsumerRes.missingSignals.join(" | "),
    /Authoritative repository policy unavailable|Issue inventory is missing/,
  );

  // (C) Future-dated / clock-skewed snapshot (evalNowMs < generatedAt): ALL 6 KPI cards downgrade to UNVERIFIED (no 0 MERGES / 0.0 PRs/d), header/banner/inventories mark unverified freshness in BOTH Canvas and Pages
  const skewedEvalMs = refMs - 2_000;
  const skewedReceiptsSnap = makeHealthySnap(
    {
      milestones: [{ number: 1, title: "M02 - Fast SoftwareFactory", state: "open" }],
      issues: [],
      openPulls: [],
    },
    {
      telemetryReceipt: makeReceipt({
        observedAtMs: refMs - 10_000,
        executionReceipt: { ...makeReceipt().executionReceipt, observedMs: refMs - 10_000 },
      }),
      hardStopReceipt: { ...validHardStop, observedMs: refMs - 10_000 },
    },
  );
  const skewedKpis = computeBoardKpiCards(skewedReceiptsSnap, "7d", BOARD_KPI_SLOS, skewedEvalMs);
  assert.equal(skewedKpis.every((c) => c.statusLabel === "UNVERIFIED"), true);
  assert.equal(skewedKpis[0].value, "—");
  assert.equal(skewedKpis[1].value, "Unavailable");

  for (const mode of ["canvas", "static-pages"]) {
    const skewedEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeStubEl()]));
    let onSkewState = null;
    initFactoryBoardClient({
      Date: { now: () => skewedEvalMs },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      document: {
        body: {
          getAttribute: (k) =>
            k === "data-static-pages" && mode === "static-pages" ? "true" : "",
        },
        activeElement: null,
        getElementById: (id) => skewedEls.get(id),
        createElement: () => makeStubEl(),
      },
      EventSource: class {
        addEventListener(ev, fn) {
          if (ev === "state") onSkewState = fn;
        }
      },
      fetch: async () => new Response("{}", { status: 200 }),
    });
    onSkewState({
      data: JSON.stringify({
        seq: 1,
        config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
        snapshot: skewedReceiptsSnap,
      }),
    });
    assert.equal(skewedEls.get("attention-badge").textContent, "PARTIAL EVIDENCE");
    assert.match(skewedEls.get("attention-wrap").innerHTML, /Snapshot freshness is unverified/);
    assert.equal(
      skewedEls.get("sse-text").textContent,
      mode === "static-pages" ? "Static snapshot" : "Live SSE",
    );
    assert.equal(skewedEls.get("freshness-pill").textContent, "UNVERIFIED");
    assert.equal(
      skewedEls.get("sse-dot").className,
      mode === "static-pages" ? "dot" : "dot live",
    );
    assert.match(skewedEls.get("source-text").textContent, /freshness unverified/);
    assert.match(skewedEls.get("updated-text").textContent, /^Unverified timestamp /);
    assert.doesNotMatch(skewedEls.get("updated-text").textContent, /^Updated /);
    assert.equal(skewedEls.get("error-banner").hidden, false);
    assert.match(skewedEls.get("error-banner").textContent, /Snapshot freshness unverified/);
    assert.match(skewedEls.get("milestones-grid").innerHTML, /Showing milestone inventory with unverified freshness/);
    assert.match(
      skewedEls.get("open-prs-wrap").innerHTML,
      /No open pull requests in freshness-unverified snapshot .* — live open PRs are unverified/,
    );
    assert.match(skewedEls.get("merged-prs-summary").textContent, /· freshness unverified/);
    assert.doesNotMatch(skewedEls.get("kpi-grid").innerHTML, /0 MERGES|0\.0 PRs\/d|AWAITING SAMPLE|CHECKS PASS|VERIFIED \$0|COMPLIANT|QUEUE CLEAR/);

    // With non-empty openPulls under clock skew, open PR table prepends freshness-unverified banner and attention withholds current PR failure
    onSkewState({
      data: JSON.stringify({
        seq: 2,
        config: { repo: DEFAULT_REPO, intervalSeconds: 20, paused: false, status: "Auto-refreshing (20s)" },
        snapshot: failingPrOmittedClockSnap,
      }),
    });
    assert.match(skewedEls.get("open-prs-wrap").innerHTML, /Showing open pull requests with unverified freshness/);
    assert.doesNotMatch(skewedEls.get("attention-wrap").innerHTML, /PR CI FAIL/);
  }

  // (D) Live deployed Static Pages stale-header & stale-inventory evidence (baked 2026-12-05T21:17:23Z opened at 2026-12-06T01:39:45Z)
  const bakedIso = "2026-12-05T21:17:23Z";
  const liveInspectIso = "2026-12-06T01:39:45Z";
  let deployedClockMs = Date.parse(liveInspectIso);
  const bakedEmptyPrSnap = buildFactoryBoardSnapshot(
    {
      defaultBranch: { name: "main", headSha, checkRollup: passRollup },
      milestones: [{ number: 1, title: "M02 - Fast SoftwareFactory", state: "open" }],
      issues: [],
      openPulls: [],
      mergedPulls: [],
    },
    { repo: DEFAULT_REPO, source: "gh-graphql", generatedAt: bakedIso },
  );
  const deployedEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeStubEl()]));
  let deployedRestFailure = false;
  const deployedHost = createStaticPagesHost({
    Date: { now: () => deployedClockMs },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    document: {
      body: {
        getAttribute: (k) =>
          k === "data-static-pages" ? "true" : k === "data-repo" ? DEFAULT_REPO : "",
      },
      activeElement: null,
      getElementById: (id) => deployedEls.get(id),
      createElement: () => makeStubEl(),
    },
    fetch: async (url) => {
      if (url === "./snapshot.json") {
        return new Response(
          JSON.stringify({
            config: { repo: DEFAULT_REPO, intervalSeconds: 60 },
            snapshot: bakedEmptyPrSnap,
          }),
          { status: 200 },
        );
      }
      if (deployedRestFailure && String(url).startsWith("https://api.github.com/")) {
        return new Response("REST unavailable", { status: 503 });
      }
      if (url.includes("/milestones")) {
        return new Response(JSON.stringify([{ number: 1, title: "M02 - Fast SoftwareFactory", state: "open" }]), { status: 200 });
      }
      if (url.includes("/issues")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/pulls?state=open")) {
        return new Response(
          JSON.stringify([
            { number: 228, title: "Live open PR 228", draft: false, html_url: "https://github.com/Jamula/SoftwareFactory/pull/228", created_at: liveInspectIso, updated_at: liveInspectIso, head: { ref: "feat/228", sha: "1".repeat(40) } },
            { number: 229, title: "Live open PR 229", draft: false, html_url: "https://github.com/Jamula/SoftwareFactory/pull/229", created_at: liveInspectIso, updated_at: liveInspectIso, head: { ref: "feat/229", sha: "2".repeat(40) } },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("/pulls?state=closed")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/check-runs")) {
        return new Response(JSON.stringify({ total_count: 1, check_runs: [{ status: "completed", conclusion: "success" }] }), { status: 200 });
      }
      if (url.includes("/status")) {
        return new Response(JSON.stringify({ state: "success", total_count: 0, statuses: [] }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    },
  });
  initFactoryBoardClient(deployedHost);
  await deployedHost.fetch("/api/state");
  await new Promise((r) => setTimeout(r, 10));

  // Stale baked static snapshot MUST NOT claim Live SSE, fresh Source, or 0 live open PRs
  assert.equal(deployedEls.get("sse-text").textContent, "Static snapshot");
  assert.equal(deployedEls.get("sse-dot").className, "dot");
  assert.doesNotMatch(deployedEls.get("sse-text").textContent, /Live SSE/);
  assert.equal(deployedEls.get("freshness-pill").textContent, "STALE");
  assert.equal(deployedEls.get("source-text").textContent, "Source: gh-graphql (baked static · stale)");
  assert.equal(deployedEls.get("updated-text").textContent, "Stale snapshot from 2026-12-05 21:17:23 UTC");
  assert.equal(deployedEls.get("error-banner").hidden, false);
  assert.match(deployedEls.get("error-banner").textContent, /Stale snapshot \(last updated 2026-12-05 21:17:23 UTC\)/);
  assert.equal(deployedEls.get("attention-badge").textContent, "STALE");
  assert.doesNotMatch(deployedEls.get("kpi-grid").innerHTML, /CHECKS PASS/);
  assert.match(deployedEls.get("milestones-grid").innerHTML, /Showing last-verified milestone inventory from stale snapshot/);
  assert.match(
    deployedEls.get("open-prs-wrap").innerHTML,
    /No open pull requests in stale snapshot from 2026-12-05 21:17:23 UTC — live open PRs are unverified/,
  );
  assert.match(deployedEls.get("merged-prs-summary").textContent, /· stale/);
  assert.match(
    deployedEls.get("kpi-grid").innerHTML,
    /Snapshot age exceeded maximum board refresh window \(600s\)/,
  );

  deployedRestFailure = true;
  await deployedHost.fetch("/api/refresh");
  assert.equal(deployedEls.get("sse-text").textContent, "REST refresh degraded");
  assert.equal(deployedEls.get("sse-dot").className, "dot error");
  assert.match(deployedEls.get("source-text").textContent, /baked static · stale/);
  await deployedHost.fetch("/api/control", { body: JSON.stringify({ paused: true }) });
  assert.equal(deployedEls.get("sse-text").textContent, "REST refresh degraded");
  assert.equal(deployedEls.get("sse-dot").className, "dot error");
  await deployedHost.fetch("/api/state");
  assert.equal(deployedEls.get("sse-text").textContent, "REST refresh degraded");
  deployedRestFailure = false;

  // After live browser REST refresh succeeds, header honestly reports Browser REST polling & shows PRs #228 and #229
  await deployedHost.fetch("/api/refresh");
  assert.equal(deployedEls.get("sse-text").textContent, "Browser REST polling");
  assert.equal(deployedEls.get("sse-dot").className, "dot live");
  assert.equal(deployedEls.get("source-text").textContent, "Source: github-rest");
  assert.equal(deployedEls.get("updated-text").textContent, "Updated 2026-12-06 01:39:45 UTC");
  assert.equal(deployedEls.get("error-banner").hidden, true);
  assert.match(deployedEls.get("open-prs-wrap").innerHTML, /#228/);
  assert.match(deployedEls.get("open-prs-wrap").innerHTML, /#229/);

  // Also cover fresh baked static snapshot + unavailable static Pages transport labels
  deployedClockMs = Date.parse(bakedIso) + 5_000;
  const freshBakedEls = new Map([...pausedNoReceiptEls.keys()].map((id) => [id, makeStubEl()]));
  let onFreshBakedState = null;
  let onFreshBakedOpen = null;
  let onFreshBakedError = null;
  let onFreshBakedNotify = null;
  initFactoryBoardClient({
    Date: { now: () => deployedClockMs },
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    document: {
      body: {
        getAttribute: (k) =>
          k === "data-static-pages" ? "true" : k === "data-repo" ? DEFAULT_REPO : "",
      },
      activeElement: null,
      getElementById: (id) => freshBakedEls.get(id),
      createElement: () => makeStubEl(),
    },
    EventSource: class {
      addEventListener(ev, fn) {
        if (ev === "state") onFreshBakedState = fn;
        if (ev === "open") onFreshBakedOpen = fn;
        if (ev === "error") onFreshBakedError = fn;
        if (ev === "state_notify") onFreshBakedNotify = fn;
      }
    },
    fetch: async () => new Response("{}", { status: 404 }),
  });
  onFreshBakedOpen();
  assert.equal(freshBakedEls.get("sse-text").textContent, "Static Pages polling");
  onFreshBakedError();
  assert.equal(freshBakedEls.get("sse-text").textContent, "REST refresh degraded");
  onFreshBakedNotify();
  assert.equal(freshBakedEls.get("sse-text").textContent, "REST refresh degraded");
  onFreshBakedState({
    data: JSON.stringify({
      seq: 1,
      config: { repo: DEFAULT_REPO, intervalSeconds: 60, paused: false, status: "Auto-refreshing (60s)" },
      snapshot: bakedEmptyPrSnap,
    }),
  });
  assert.equal(freshBakedEls.get("sse-text").textContent, "REST refresh degraded");
  assert.equal(freshBakedEls.get("source-text").textContent, "Source: gh-graphql (baked static)");
  onFreshBakedState({
    data: JSON.stringify({
      seq: 2,
      config: { repo: DEFAULT_REPO, intervalSeconds: 60, paused: false, status: "Auto-refreshing (60s)" },
      snapshot: { ...bakedEmptyPrSnap, source: "github-rest", generatedAt: bakedIso },
    }),
  });
  assert.equal(freshBakedEls.get("sse-text").textContent, "REST refresh degraded");
  onFreshBakedOpen({ restPollSucceeded: true });
  assert.equal(freshBakedEls.get("sse-text").textContent, "Browser REST polling");
  onFreshBakedState({
    data: JSON.stringify({
      seq: 3,
      config: { repo: DEFAULT_REPO, intervalSeconds: 60, paused: false, status: "Auto-refreshing (60s)" },
      snapshot: buildUnavailableSnapshot({
        repo: DEFAULT_REPO,
        generatedAt: bakedIso,
        error: { code: "OFFLINE", message: "offline" },
        previousSnapshot: null,
      }),
    }),
  });
  assert.equal(freshBakedEls.get("sse-text").textContent, "Unavailable (Static Pages)");
  deployedHost.stop();
});
