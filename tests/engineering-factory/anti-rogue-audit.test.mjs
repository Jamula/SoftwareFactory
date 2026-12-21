import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {
  ALLOWED_TELEMETRY_LEARNING_CATEGORIES,
  CANONICAL_PROVENANCE_STAGES,
  DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS,
  DEFAULT_FACTORY_REQUIRED_CHECKS,
  EXACT_PROTECTED_CONTROL_PLANE_PATHS,
  GITHUB_ACTIONS_APP_ID,
  GITHUB_CODE_SCANNING_APP_ID,
  SOFTWARE_FACTORY_REPOSITORY,
  SOFTWARE_FACTORY_REPOSITORY_ID,
  evaluateAntiRogueCircuitBreaker,
  evaluatePolicyClaimEvidence,
  evaluateShadowPullRequestsForPolicy,
  isProtectedControlPlanePath,
  isProtectedPathForPolicy,
  isSafeRepoRelativePath,
  isWithinOwnedPaths,
  parseRepositoryGatePolicyJson,
  parseTraceparent,
  validateRepositoryGatePolicy,
  verifyCausalProvenanceChain
} from '../../tools/engineering-factory/anti-rogue-audit.mjs';
import {createExecutionReceipt} from '../../tools/engineering-factory/telemetry.mjs';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const LOCK_SHA256 = 'a'.repeat(64);
const COMMIT_SHA = '1'.repeat(40);
const SQUASH_SHA = '2'.repeat(40);
const OTHER_SHA = '3'.repeat(40);
const CONSUMER_REPO_ID = 2222222222;

function spanHex(index) {
  return index.toString(16).padStart(16, '0');
}

function buildValidChain() {
  return {
    stages: {
      eventDelivery: {
        traceparent: `00-${TRACE_ID}-${spanHex(1)}-01`,
        parentSpanId: null,
        deliveryId: 'delivery-001',
        repositoryId: 1471342715,
        observedMs: 1000
      },
      ghAwLock: {
        traceparent: `00-${TRACE_ID}-${spanHex(2)}-01`,
        parentSpanId: spanHex(1),
        lockSha256: LOCK_SHA256,
        observedMs: 1010
      },
      casLease: {
        traceparent: `00-${TRACE_ID}-${spanHex(3)}-01`,
        parentSpanId: spanHex(2),
        leaseGeneration: 1,
        laneId: 'lane-telemetry',
        ownedPaths: ['tools/engineering-factory', 'tests/engineering-factory/anti-rogue-audit.test.mjs'],
        observedMs: 1010
      },
      missionControlTask: {
        traceparent: `00-${TRACE_ID}-${spanHex(4)}-01`,
        parentSpanId: spanHex(3),
        taskId: '550e8400-e29b-41d4-a716-446655440000',
        sessionId: 'mc-session-01',
        observedMs: 1050
      },
      candidateCommit: {
        traceparent: `00-${TRACE_ID}-${spanHex(5)}-01`,
        parentSpanId: spanHex(4),
        commitSha: COMMIT_SHA,
        signed: true,
        touchedPaths: [
          'tools/engineering-factory/stage-latency.mjs',
          'tests/engineering-factory/anti-rogue-audit.test.mjs'
        ],
        observedMs: 1200
      },
      exactHeadValidation: {
        traceparent: `00-${TRACE_ID}-${spanHex(6)}-01`,
        parentSpanId: spanHex(5),
        headSha: COMMIT_SHA,
        ciReceiptId: 'ci-rcpt-1',
        codeqlReceiptId: 'codeql-rcpt-1',
        coverageReceiptId: 'cov-rcpt-1',
        expectedComponents: ['engineering-factory.stage-latency', 'engineering-factory.telemetry'],
        coverageReports: [
          {
            component: 'engineering-factory.stage-latency',
            head: COMMIT_SHA,
            lines: 99,
            lineTotal: 100,
            branches: 48,
            branchTotal: 50
          },
          {
            component: 'engineering-factory.telemetry',
            head: COMMIT_SHA,
            lines: 99,
            lineTotal: 100,
            branches: 48,
            branchTotal: 50
          }
        ],
        lines: 198,
        lineTotal: 200,
        branches: 96,
        branchTotal: 100,
        observedMs: 1300
      },
      independentReview: {
        traceparent: `00-${TRACE_ID}-${spanHex(7)}-01`,
        parentSpanId: spanHex(6),
        reviewId: 'review-9001',
        reviewedHeadSha: COMMIT_SHA,
        reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
        authorIdentity: 'cyrusjamula',
        implementationAgentIdentity: 'copilot-swe-agent[bot]',
        authorizedReviewers: ['copilot-pull-request-reviewer[bot]', 'senior-maintainer'],
        reviewState: 'COMMENTED',
        reviewHistoryComplete: true,
        outstandingChangesRequested: 0,
        unresolvedThreads: 0,
        summaryFindingsResolved: true,
        observedMs: 1400
      },
      mergeQueueSquash: {
        traceparent: `00-${TRACE_ID}-${spanHex(8)}-01`,
        parentSpanId: spanHex(7),
        expectedHeadSha: COMMIT_SHA,
        squashCommitSha: SQUASH_SHA,
        observedMs: 1500
      },
      verifiedMain: {
        traceparent: `00-${TRACE_ID}-${spanHex(9)}-00`,
        parentSpanId: spanHex(8),
        mainCommitSha: SQUASH_SHA,
        mainHealthy: true,
        receiptId: 'main-rcpt-1',
        observedMs: 1600
      }
    }
  };
}

function buildValidCircuitBreakerInput() {
  return {
    repositoryId: 1471342715,
    ownedPaths: ['tools/engineering-factory/stage-latency.mjs', 'docs/guides'],
    touchedPaths: ['tools/engineering-factory/stage-latency.mjs', 'docs/guides/setup.md'],
    attempt: 1,
    maxRetries: 2,
    runAiCredits: 12,
    maxRunAiCredits: 50,
    burnRateBps: 800,
    maxBurnSpikeBps: 2500,
    incrementalBilledUsdCents: 0,
    safeOutputsThreatDetected: false,
    accountingVerified: true,
    isEstimated: false,
    authorIdentity: 'cyrusjamula',
    implementationAgentIdentity: 'copilot-swe-agent[bot]',
    reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
    mainHealthy: true
  };
}

test('W3C traceparent parser enforces version 00, non-zero trace/span IDs, and sampled bit', () => {
  const sampled = parseTraceparent(`00-${TRACE_ID}-${spanHex(5)}-01`);
  assert.deepEqual(sampled, {
    valid: true,
    version: '00',
    traceId: TRACE_ID,
    spanId: spanHex(5),
    traceFlags: '01',
    sampled: true
  });
  const unsampled = parseTraceparent(`00-${TRACE_ID}-${spanHex(6)}-00`);
  assert.equal(unsampled.valid, true);
  assert.equal(unsampled.sampled, false);

  for (const invalid of [
    null,
    123,
    `01-${TRACE_ID}-${spanHex(1)}-01`,
    `00-${'0'.repeat(32)}-${spanHex(1)}-01`,
    `00-${TRACE_ID}-${'0'.repeat(16)}-01`,
    `00-${TRACE_ID.toUpperCase()}-${spanHex(1)}-01`,
    `00-${TRACE_ID}-${spanHex(1)}-zz`
  ]) {
    assert.deepEqual(parseTraceparent(invalid), {valid: false, reason: 'INVALID_TRACEPARENT'});
  }
});

test('path validation rejects traversal, NUL, backslashes, leading/trailing slashes and classifies protected paths', () => {
  for (const bad of [
    null,
    '',
    'a'.repeat(513),
    '/etc/passwd',
    'docs/',
    'docs\\POLICY.md',
    'docs/\u0000secret.md',
    'docs//POLICY.md',
    './SECURITY.md',
    'docs/../SECURITY.md'
  ]) {
    assert.equal(isSafeRepoRelativePath(bad), false);
    assert.equal(isProtectedControlPlanePath(bad), false);
  }

  for (const p of [
    ...EXACT_PROTECTED_CONTROL_PLANE_PATHS,
    'docs/POLICY.md',
    'docs/ENGINEERING-STANDARDS.md',
    'security.md',
    '.github/workflows/ci.yml',
    '.github/workflows/orchestrator.lock.yml',
    'workflows/agent.lock.yml',
    '.github/rulesets/main.json',
    'config/kill-switch.json',
    'ops/kill_switch/repo.yml'
  ]) {
    assert.equal(isProtectedControlPlanePath(p), true, p);
  }
  assert.equal(isProtectedControlPlanePath('tools/engineering-factory/stage-latency.mjs'), false);
  assert.equal(isWithinOwnedPaths('docs/guides/a.md', ['docs/guides']), true);
  assert.equal(isWithinOwnedPaths('docs/guides', ['docs/guides']), true);
  assert.equal(isWithinOwnedPaths('docs/guides-other/a.md', ['docs/guides']), false);
});

test('verifyCausalProvenanceChain validates completed 9-link chain and supports partial in-flight prefix inspection', () => {
  assert.equal(CANONICAL_PROVENANCE_STAGES.length, 9);
  const full = verifyCausalProvenanceChain(buildValidChain());
  assert.equal(full.valid, true);
  assert.equal(full.complete, true);
  assert.equal(full.inFlight, false);
  assert.equal(full.shadow, true);
  assert.equal(full.liveMutation, false);
  assert.equal(full.code, 'PROVENANCE_CHAIN_VERIFIED');
  assert.equal(full.verifiedStageCount, 9);
  assert.equal(full.lastVerifiedStage, 'verifiedMain');
  assert.equal(full.traceId, TRACE_ID);

  // Supports consumer coverage policy >=95/90 ONLY for non-SoftwareFactory repositories with formal APPROVED review
  const consumerChain = buildValidChain();
  consumerChain.stages.eventDelivery.repositoryId = CONSUMER_REPO_ID;
  consumerChain.coveragePolicy = {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92};
  consumerChain.stages.exactHeadValidation.expectedComponents = ['consumer.app'];
  consumerChain.stages.exactHeadValidation.coverageReports = [
    {component: 'consumer.app', head: COMMIT_SHA, lines: 97, lineTotal: 100, branches: 92, branchTotal: 100}
  ];
  consumerChain.stages.exactHeadValidation.lines = 97;
  consumerChain.stages.exactHeadValidation.lineTotal = 100;
  consumerChain.stages.exactHeadValidation.branches = 92;
  consumerChain.stages.exactHeadValidation.branchTotal = 100;
  consumerChain.stages.independentReview.reviewerIdentity = 'senior-maintainer';
  consumerChain.stages.independentReview.reviewState = 'APPROVED';
  assert.equal(verifyCausalProvenanceChain(consumerChain).valid, true);

  // SoftwareFactory repository ID 1471342715 rejects profile: 'consumer' even when coverage is 97/92
  const weakenedSfChain = buildValidChain();
  weakenedSfChain.coveragePolicy = {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92};
  assert.equal(verifyCausalProvenanceChain(weakenedSfChain).code, 'INVALID_COVERAGE_POLICY');

  const strictSfChain = buildValidChain();
  strictSfChain.coveragePolicy = {minLinePercent: 99, minBranchPercent: 96};
  assert.equal(verifyCausalProvenanceChain(strictSfChain).valid, true);

  // Supports head-bound branchless component justifications with authorized independent reviewer
  const branchlessChain = buildValidChain();
  branchlessChain.stages.exactHeadValidation.expectedComponents = [
    'engineering-factory.constants',
    'engineering-factory.telemetry'
  ];
  branchlessChain.stages.exactHeadValidation.coverageReports = [
    {component: 'engineering-factory.constants', head: COMMIT_SHA, lines: 50, lineTotal: 50, branches: 0, branchTotal: 0},
    {component: 'engineering-factory.telemetry', head: COMMIT_SHA, lines: 99, lineTotal: 100, branches: 48, branchTotal: 50}
  ];
  branchlessChain.stages.exactHeadValidation.branchless = [
    {
      component: 'engineering-factory.constants',
      head: COMMIT_SHA,
      reviewedBy: 'senior-maintainer',
      reason: 'Pure frozen constants inventory with zero conditional branches'
    }
  ];
  branchlessChain.stages.exactHeadValidation.lines = 149;
  branchlessChain.stages.exactHeadValidation.lineTotal = 150;
  branchlessChain.stages.exactHeadValidation.branches = 48;
  branchlessChain.stages.exactHeadValidation.branchTotal = 50;
  assert.equal(verifyCausalProvenanceChain(branchlessChain).valid, true);

  // Also supports all-branchless inventory (0/0 aggregate branches) when justified
  const allBranchless = buildValidChain();
  allBranchless.stages.exactHeadValidation.expectedComponents = ['engineering-factory.constants'];
  allBranchless.stages.exactHeadValidation.coverageReports = [
    {component: 'engineering-factory.constants', head: COMMIT_SHA, lines: 50, lineTotal: 50, branches: 0, branchTotal: 0}
  ];
  allBranchless.stages.exactHeadValidation.branchless = [
    {
      component: 'engineering-factory.constants',
      head: COMMIT_SHA,
      reviewedBy: 'senior-maintainer',
      reason: 'Pure frozen constants inventory with zero conditional branches'
    }
  ];
  allBranchless.stages.exactHeadValidation.lines = 50;
  allBranchless.stages.exactHeadValidation.lineTotal = 50;
  allBranchless.stages.exactHeadValidation.branches = 0;
  allBranchless.stages.exactHeadValidation.branchTotal = 0;
  assert.equal(verifyCausalProvenanceChain(allBranchless).valid, true);

  // Rejects branchless justification on wrong head, non-allowlisted reviewer, author/agent reviewer, or in-flight without review stage
  const staleBranchless = structuredClone(branchlessChain);
  staleBranchless.stages.exactHeadValidation.branchless[0].head = OTHER_SHA;
  assert.equal(verifyCausalProvenanceChain(staleBranchless).code, 'BRANCHLESS_UNJUSTIFIED');

  for (const badReviewer of ['unlisted-reviewer', 'cyrusjamula', 'copilot-swe-agent[bot]']) {
    const unauthorizedBl = structuredClone(branchlessChain);
    unauthorizedBl.stages.exactHeadValidation.branchless[0].reviewedBy = badReviewer;
    assert.equal(verifyCausalProvenanceChain(unauthorizedBl).code, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');
  }

  const inFlightUnverifiedBranchless = {
    allowInFlightUpToStage: 'exactHeadValidation',
    stages: {
      eventDelivery: branchlessChain.stages.eventDelivery,
      ghAwLock: branchlessChain.stages.ghAwLock,
      casLease: branchlessChain.stages.casLease,
      missionControlTask: branchlessChain.stages.missionControlTask,
      candidateCommit: branchlessChain.stages.candidateCommit,
      exactHeadValidation: branchlessChain.stages.exactHeadValidation
    }
  };
  assert.equal(verifyCausalProvenanceChain(inFlightUnverifiedBranchless).code, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');

  const badBranchlessEntry = structuredClone(branchlessChain);
  badBranchlessEntry.stages.exactHeadValidation.branchless = [{}];
  assert.equal(verifyCausalProvenanceChain(badBranchlessEntry).code, 'INVALID_EXACT_HEAD_VALIDATION');

  // Partial in-flight chain up to candidateCommit
  const base = buildValidChain();
  const inFlight = verifyCausalProvenanceChain({
    allowInFlightUpToStage: 'candidateCommit',
    stages: {
      eventDelivery: base.stages.eventDelivery,
      ghAwLock: base.stages.ghAwLock,
      casLease: base.stages.casLease,
      missionControlTask: base.stages.missionControlTask,
      candidateCommit: base.stages.candidateCommit
    }
  });
  assert.equal(inFlight.valid, true);
  assert.equal(inFlight.complete, false);
  assert.equal(inFlight.inFlight, true);
  assert.equal(inFlight.code, 'IN_FLIGHT_CHAIN_VERIFIED');
  assert.equal(inFlight.verifiedStageCount, 5);
  assert.equal(inFlight.lastVerifiedStage, 'candidateCommit');

  // Missing final stages without allowInFlightUpToStage fails closed
  const incomplete = verifyCausalProvenanceChain({
    stages: {
      eventDelivery: base.stages.eventDelivery,
      ghAwLock: base.stages.ghAwLock
    }
  });
  assert.equal(incomplete.valid, false);
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.code, 'INCOMPLETE_PROVENANCE_CHAIN');

  // Extra stage beyond allowInFlightUpToStage fails closed
  const mismatch = verifyCausalProvenanceChain({
    allowInFlightUpToStage: 'eventDelivery',
    stages: {
      eventDelivery: base.stages.eventDelivery,
      ghAwLock: base.stages.ghAwLock
    }
  });
  assert.equal(mismatch.valid, false);
  assert.equal(mismatch.code, 'IN_FLIGHT_STAGE_MISMATCH');
});

test('verifyCausalProvenanceChain fails closed across broken spans, timestamps, signatures, out-of-lane paths, coverage, review, and main health', () => {
  // Invalid top-level, proxy, coverage policy, stage map, and unknown in-flight stage
  assert.equal(verifyCausalProvenanceChain(null).code, 'INVALID_CHAIN_INPUT');
  assert.equal(verifyCausalProvenanceChain(new Proxy(buildValidChain(), {})).code, 'INVALID_CHAIN_INPUT');
  assert.equal(verifyCausalProvenanceChain({stages: null}).code, 'INVALID_CHAIN_INPUT');

  const badPolicyList = [
    null,
    {profile: 'unknown', minLinePercent: 98, minBranchPercent: 95},
    {minLinePercent: 97, minBranchPercent: 95},
    {minLinePercent: 98, minBranchPercent: 94}
  ];
  for (const coveragePolicy of badPolicyList) {
    assert.equal(verifyCausalProvenanceChain({...buildValidChain(), coveragePolicy}).code, 'INVALID_COVERAGE_POLICY');
  }
  const badConsumerPolicy = buildValidChain();
  badConsumerPolicy.stages.eventDelivery.repositoryId = CONSUMER_REPO_ID;
  badConsumerPolicy.coveragePolicy = {profile: 'consumer', minLinePercent: 94, minBranchPercent: 90};
  assert.equal(verifyCausalProvenanceChain(badConsumerPolicy).code, 'INVALID_COVERAGE_POLICY');

  assert.equal(
    verifyCausalProvenanceChain({...buildValidChain(), allowInFlightUpToStage: 'notAStage'}).code,
    'INVALID_IN_FLIGHT_STAGE'
  );
  assert.equal(
    verifyCausalProvenanceChain({stages: {...buildValidChain().stages, bogusStage: {}}}).code,
    'INVALID_STAGE_MAP'
  );

  const missingEnvelope = buildValidChain();
  missingEnvelope.stages.eventDelivery = {deliveryId: 'd1'};
  assert.equal(verifyCausalProvenanceChain(missingEnvelope).code, 'INVALID_STAGE_RECORD');

  const badTp = buildValidChain();
  badTp.stages.ghAwLock.traceparent = 'bad-traceparent';
  assert.equal(verifyCausalProvenanceChain(badTp).code, 'INVALID_TRACEPARENT');

  const nonNullRootParent = buildValidChain();
  nonNullRootParent.stages.eventDelivery.parentSpanId = spanHex(99);
  assert.equal(verifyCausalProvenanceChain(nonNullRootParent).code, 'ROOT_PARENT_SPAN_MUST_BE_NULL');

  const mismatchedTrace = buildValidChain();
  mismatchedTrace.stages.ghAwLock.traceparent = `00-${'f'.repeat(32)}-${spanHex(2)}-01`;
  assert.equal(verifyCausalProvenanceChain(mismatchedTrace).code, 'TRACE_ID_MISMATCH');

  const brokenParentLink = buildValidChain();
  brokenParentLink.stages.casLease.parentSpanId = spanHex(99);
  assert.equal(verifyCausalProvenanceChain(brokenParentLink).code, 'SPAN_LINKAGE_BROKEN');

  const duplicateSpan = buildValidChain();
  duplicateSpan.stages.casLease.traceparent = `00-${TRACE_ID}-${spanHex(1)}-01`;
  assert.equal(verifyCausalProvenanceChain(duplicateSpan).code, 'DUPLICATE_SPAN_ID');

  const badMs = buildValidChain();
  badMs.stages.ghAwLock.observedMs = -1;
  assert.equal(verifyCausalProvenanceChain(badMs).code, 'INVALID_OBSERVED_MS');

  const nonMonotonic = buildValidChain();
  nonMonotonic.stages.missionControlTask.observedMs = 999;
  assert.equal(verifyCausalProvenanceChain(nonMonotonic).code, 'NON_MONOTONIC_TIMESTAMPS');

  // Stage-specific invalid schemas and invariant breaches
  const badDelivery = buildValidChain();
  badDelivery.stages.eventDelivery.repositoryId = 0;
  assert.equal(verifyCausalProvenanceChain(badDelivery).code, 'INVALID_EVENT_DELIVERY');

  const badLock = buildValidChain();
  badLock.stages.ghAwLock.lockSha256 = 'xyz';
  assert.equal(verifyCausalProvenanceChain(badLock).code, 'INVALID_GH_AW_LOCK_HASH');

  const badLease = buildValidChain();
  badLease.stages.casLease.leaseGeneration = 0;
  assert.equal(verifyCausalProvenanceChain(badLease).code, 'INVALID_CAS_LEASE');

  const dupOwnedLease = buildValidChain();
  dupOwnedLease.stages.casLease.ownedPaths = ['docs/a.md', 'docs/a.md'];
  assert.equal(verifyCausalProvenanceChain(dupOwnedLease).code, 'INVALID_CAS_LEASE');

  const proxyOwnedLease = buildValidChain();
  proxyOwnedLease.stages.casLease.ownedPaths = new Proxy(['docs/a.md'], {});
  assert.equal(verifyCausalProvenanceChain(proxyOwnedLease).code, 'INVALID_CAS_LEASE');

  const badTask = buildValidChain();
  badTask.stages.missionControlTask.taskId = 'not-a-uuid';
  assert.equal(verifyCausalProvenanceChain(badTask).code, 'INVALID_MISSION_CONTROL_TASK');

  const badCommitRecord = buildValidChain();
  badCommitRecord.stages.candidateCommit.commitSha = 'short';
  assert.equal(verifyCausalProvenanceChain(badCommitRecord).code, 'INVALID_CANDIDATE_COMMIT');

  const unsignedCommit = buildValidChain();
  unsignedCommit.stages.candidateCommit.signed = false;
  assert.equal(verifyCausalProvenanceChain(unsignedCommit).code, 'UNSIGNED_CANDIDATE_COMMIT');

  const outOfLaneCommit = buildValidChain();
  outOfLaneCommit.stages.candidateCommit.touchedPaths = ['src/unowned.mjs'];
  const outRes = verifyCausalProvenanceChain(outOfLaneCommit);
  assert.equal(outRes.code, 'OUT_OF_LANE_TOUCHED_PATHS');
  assert.deepEqual(outRes.outOfLanePaths, ['src/unowned.mjs']);

  const badExactValidation = buildValidChain();
  badExactValidation.stages.exactHeadValidation.lineTotal = 0;
  assert.equal(verifyCausalProvenanceChain(badExactValidation).code, 'INVALID_EXACT_HEAD_VALIDATION');

  const headMismatch = buildValidChain();
  headMismatch.stages.exactHeadValidation.headSha = OTHER_SHA;
  assert.equal(verifyCausalProvenanceChain(headMismatch).code, 'EXACT_HEAD_MISMATCH');

  // Large component at 100% cannot mask an under-covered component (per-component coverageEvidence check)
  const hiddenComponentDrop = buildValidChain();
  hiddenComponentDrop.stages.exactHeadValidation.coverageReports = [
    {component: 'engineering-factory.stage-latency', head: COMMIT_SHA, lines: 1000, lineTotal: 1000, branches: 500, branchTotal: 500},
    {component: 'engineering-factory.telemetry', head: COMMIT_SHA, lines: 90, lineTotal: 100, branches: 48, branchTotal: 50}
  ];
  hiddenComponentDrop.stages.exactHeadValidation.lines = 1090;
  hiddenComponentDrop.stages.exactHeadValidation.lineTotal = 1100;
  hiddenComponentDrop.stages.exactHeadValidation.branches = 548;
  hiddenComponentDrop.stages.exactHeadValidation.branchTotal = 550;
  assert.equal(verifyCausalProvenanceChain(hiddenComponentDrop).code, 'COVERAGE_BELOW_THRESHOLD');

  const mismatchedComponentInventory = buildValidChain();
  mismatchedComponentInventory.stages.exactHeadValidation.expectedComponents = ['engineering-factory.stage-latency'];
  assert.equal(verifyCausalProvenanceChain(mismatchedComponentInventory).code, 'INVALID_EXACT_HEAD_VALIDATION');

  const summaryCountsMismatch = buildValidChain();
  summaryCountsMismatch.stages.exactHeadValidation.lines = 199;
  assert.equal(verifyCausalProvenanceChain(summaryCountsMismatch).code, 'COVERAGE_COUNTS_MISMATCH');

  const badReviewRecord = buildValidChain();
  badReviewRecord.stages.independentReview.unresolvedThreads = -1;
  assert.equal(verifyCausalProvenanceChain(badReviewRecord).code, 'INVALID_INDEPENDENT_REVIEW');

  const badRequireFormal = buildValidChain();
  badRequireFormal.stages.independentReview.requireFormalApproval = 'yes';
  assert.equal(verifyCausalProvenanceChain(badRequireFormal).code, 'INVALID_INDEPENDENT_REVIEW');

  const reviewHeadMismatch = buildValidChain();
  reviewHeadMismatch.stages.independentReview.reviewedHeadSha = OTHER_SHA;
  assert.equal(verifyCausalProvenanceChain(reviewHeadMismatch).code, 'REVIEW_HEAD_MISMATCH');

  // Complete review history and zero outstanding CHANGES_REQUESTED across all reviewers
  const withCleanNormalizedHistory = buildValidChain();
  withCleanNormalizedHistory.stages.independentReview.normalizedReviews = [
    {reviewer: 'copilot-pull-request-reviewer[bot]', head: COMMIT_SHA, state: 'COMMENTED'},
    {reviewer: 'senior-maintainer', head: COMMIT_SHA, state: 'APPROVED'}
  ];
  assert.equal(verifyCausalProvenanceChain(withCleanNormalizedHistory).valid, true);

  const incompleteReviewHistory = buildValidChain();
  incompleteReviewHistory.stages.independentReview.reviewHistoryComplete = false;
  assert.equal(verifyCausalProvenanceChain(incompleteReviewHistory).code, 'REVIEW_HISTORY_INCOMPLETE');

  const blockingCountNonZero = buildValidChain();
  blockingCountNonZero.stages.independentReview.outstandingChangesRequested = 1;
  assert.equal(verifyCausalProvenanceChain(blockingCountNonZero).code, 'OUTSTANDING_CHANGES_REQUESTED');

  const blockingInNormalized = buildValidChain();
  blockingInNormalized.stages.independentReview.normalizedReviews = [
    {reviewer: 'copilot-pull-request-reviewer[bot]', head: COMMIT_SHA, state: 'COMMENTED'},
    {reviewer: 'security-reviewer', head: OTHER_SHA, state: 'CHANGES_REQUESTED'}
  ];
  assert.equal(verifyCausalProvenanceChain(blockingInNormalized).code, 'OUTSTANDING_CHANGES_REQUESTED');

  // Second reviewer with DISMISSED state in normalizedReviews (or outstandingDismissedReviews > 0) fails closed
  const dismissedInNormalized = buildValidChain();
  dismissedInNormalized.stages.independentReview.normalizedReviews = [
    {reviewer: 'copilot-pull-request-reviewer[bot]', head: COMMIT_SHA, state: 'COMMENTED'},
    {reviewer: 'senior-maintainer', head: COMMIT_SHA, state: 'DISMISSED'}
  ];
  assert.equal(verifyCausalProvenanceChain(dismissedInNormalized).code, 'OUTSTANDING_DISMISSED_REVIEW');

  const dismissedCountNonZero = buildValidChain();
  dismissedCountNonZero.stages.independentReview.outstandingDismissedReviews = 1;
  assert.equal(verifyCausalProvenanceChain(dismissedCountNonZero).code, 'OUTSTANDING_DISMISSED_REVIEW');

  const nonCopilotCommentInNormalized = buildValidChain();
  nonCopilotCommentInNormalized.stages.independentReview.normalizedReviews = [
    {reviewer: 'copilot-pull-request-reviewer[bot]', head: COMMIT_SHA, state: 'COMMENTED'},
    {reviewer: 'senior-maintainer', head: COMMIT_SHA, state: 'COMMENTED'}
  ];
  assert.equal(verifyCausalProvenanceChain(nonCopilotCommentInNormalized).code, 'REVIEW_NOT_ACCEPTABLE');

  const badDismissedCount = buildValidChain();
  badDismissedCount.stages.independentReview.outstandingDismissedReviews = -1;
  assert.equal(verifyCausalProvenanceChain(badDismissedCount).code, 'INVALID_INDEPENDENT_REVIEW');

  const inconsistentNormalized = buildValidChain();
  inconsistentNormalized.stages.independentReview.normalizedReviews = [
    {reviewer: 'senior-maintainer', head: COMMIT_SHA, state: 'APPROVED'}
  ];
  assert.equal(verifyCausalProvenanceChain(inconsistentNormalized).code, 'REVIEW_HISTORY_INCONSISTENT');

  const malformedNormalized = buildValidChain();
  malformedNormalized.stages.independentReview.normalizedReviews = [];
  assert.equal(verifyCausalProvenanceChain(malformedNormalized).code, 'INVALID_INDEPENDENT_REVIEW');

  // Self-review forbidden for both commit author AND implementation agent
  const selfAuthorReview = buildValidChain();
  selfAuthorReview.stages.independentReview.reviewerIdentity = 'CyrusJamula';
  assert.equal(verifyCausalProvenanceChain(selfAuthorReview).code, 'SELF_REVIEW_FORBIDDEN');

  const selfAgentReview = buildValidChain();
  selfAgentReview.stages.independentReview.reviewerIdentity = 'Copilot-SWE-Agent[bot]';
  assert.equal(verifyCausalProvenanceChain(selfAgentReview).code, 'SELF_REVIEW_FORBIDDEN');

  const unauthorizedReviewer = buildValidChain();
  unauthorizedReviewer.stages.independentReview.reviewerIdentity = 'unlisted-user';
  assert.equal(verifyCausalProvenanceChain(unauthorizedReviewer).code, 'UNAUTHORIZED_REVIEWER');

  const dismissedReview = buildValidChain();
  dismissedReview.stages.independentReview.reviewState = 'DISMISSED';
  assert.equal(verifyCausalProvenanceChain(dismissedReview).code, 'REVIEW_NOT_ACCEPTABLE');

  const changesRequestedReview = buildValidChain();
  changesRequestedReview.stages.independentReview.reviewState = 'CHANGES_REQUESTED';
  assert.equal(verifyCausalProvenanceChain(changesRequestedReview).code, 'REVIEW_NOT_ACCEPTABLE');

  const humanCommentOnly = buildValidChain();
  humanCommentOnly.stages.independentReview.reviewerIdentity = 'senior-maintainer';
  humanCommentOnly.stages.independentReview.reviewState = 'COMMENTED';
  assert.equal(verifyCausalProvenanceChain(humanCommentOnly).code, 'REVIEW_NOT_ACCEPTABLE');

  const formalRequiredComment = buildValidChain();
  formalRequiredComment.stages.independentReview.requireFormalApproval = true;
  assert.equal(verifyCausalProvenanceChain(formalRequiredComment).code, 'REVIEW_NOT_ACCEPTABLE');

  const unresolvedSummary = buildValidChain();
  unresolvedSummary.stages.independentReview.summaryFindingsResolved = false;
  assert.equal(verifyCausalProvenanceChain(unresolvedSummary).code, 'REVIEW_FINDINGS_UNRESOLVED');

  const unresolvedInline = buildValidChain();
  unresolvedInline.stages.independentReview.unresolvedThreads = 1;
  assert.equal(verifyCausalProvenanceChain(unresolvedInline).code, 'REVIEW_FINDINGS_UNRESOLVED');

  const badSquash = buildValidChain();
  badSquash.stages.mergeQueueSquash.squashCommitSha = 'bad';
  assert.equal(verifyCausalProvenanceChain(badSquash).code, 'INVALID_MERGE_QUEUE_SQUASH');

  const squashHeadMismatch = buildValidChain();
  squashHeadMismatch.stages.mergeQueueSquash.expectedHeadSha = OTHER_SHA;
  assert.equal(verifyCausalProvenanceChain(squashHeadMismatch).code, 'MERGE_QUEUE_HEAD_MISMATCH');

  const badVerifiedMain = buildValidChain();
  badVerifiedMain.stages.verifiedMain.receiptId = '';
  assert.equal(verifyCausalProvenanceChain(badVerifiedMain).code, 'INVALID_VERIFIED_MAIN');

  const mainShaMismatch = buildValidChain();
  mainShaMismatch.stages.verifiedMain.mainCommitSha = OTHER_SHA;
  assert.equal(verifyCausalProvenanceChain(mainShaMismatch).code, 'MAIN_COMMIT_MISMATCH');

  const unhealthyMain = buildValidChain();
  unhealthyMain.stages.verifiedMain.mainHealthy = false;
  assert.equal(verifyCausalProvenanceChain(unhealthyMain).code, 'MAIN_UNHEALTHY');
});

test('evaluateAntiRogueCircuitBreaker passes clean bounded runs and integrates with telemetry.mjs receipts', () => {
  const clean = evaluateAntiRogueCircuitBreaker(buildValidCircuitBreakerInput());
  assert.deepEqual(clean, {
    shadow: true,
    liveMutation: false,
    allowed: true,
    tripKillSwitch: false,
    outcome: 'eligible',
    reason: 'NONE',
    primaryViolation: null,
    violations: [],
    protectedTouchedPaths: [],
    outOfLanePaths: []
  });

  // Optional non-accounting fields omitted work when accountingVerified: true is explicit, and humanOwnerSignOffVerified permits explicitly approved control-plane edit
  const minimal = evaluateAntiRogueCircuitBreaker({
    repositoryId: 1471342715,
    ownedPaths: ['SECURITY.md'],
    touchedPaths: ['SECURITY.md'],
    attempt: 0,
    maxRetries: 1,
    runAiCredits: 5,
    maxRunAiCredits: 25,
    burnRateBps: 500,
    maxBurnSpikeBps: 2000,
    incrementalBilledUsdCents: 0,
    safeOutputsThreatDetected: false,
    accountingVerified: true,
    humanOwnerSignOffVerified: true
  });
  assert.equal(minimal.allowed, true);
  assert.equal(minimal.tripKillSwitch, false);
  assert.deepEqual(minimal.protectedTouchedPaths, ['SECURITY.md']);

  const comprehensiveWithoutPolicy = buildValidCircuitBreakerInput();
  comprehensiveWithoutPolicy.ownedPaths = ['package.json'];
  comprehensiveWithoutPolicy.touchedPaths = ['package.json'];
  const packageBlocked = evaluateAntiRogueCircuitBreaker(comprehensiveWithoutPolicy);
  assert.equal(packageBlocked.primaryViolation, 'PROTECTED_CONTROL_PLANE_TOUCH');
  assert.deepEqual(packageBlocked.protectedTouchedPaths, ['package.json']);

  const receipt = createExecutionReceipt({
    source: 'github-hosted',
    repositoryId: 1471342715,
    receiptId: 'cb-receipt-1',
    observedMs: 2000,
    stage: 'evaluate',
    outcome: clean.outcome,
    reason: clean.reason
  });
  assert.equal(receipt.valid, true);
});

test('evaluateAntiRogueCircuitBreaker trips kill switch on all 7 anti-rogue violations with telemetry-compatible reasons', () => {
  const cases = [
    {
      mutate: v => {
        v.ownedPaths = ['tools/engineering-factory/platform-merge-gates.mjs'];
        v.touchedPaths = ['tools/engineering-factory/platform-merge-gates.mjs'];
      },
      expectedViolation: 'PROTECTED_CONTROL_PLANE_TOUCH',
      expectedReason: 'SECURITY'
    },
    {
      mutate: v => {
        v.ownedPaths = ['tools/engineering-factory/coverage-evidence.mjs'];
        v.touchedPaths = ['tools/engineering-factory/coverage-evidence.mjs'];
      },
      expectedViolation: 'PROTECTED_CONTROL_PLANE_TOUCH',
      expectedReason: 'SECURITY'
    },
    {
      mutate: v => {
        v.ownedPaths = ['tools/engineering-factory/budget.mjs'];
        v.touchedPaths = ['tools/engineering-factory/budget.mjs'];
      },
      expectedViolation: 'PROTECTED_CONTROL_PLANE_TOUCH',
      expectedReason: 'SECURITY'
    },
    {
      mutate: v => {
        delete v.accountingVerified;
      },
      expectedViolation: 'AI_CREDIT_ANOMALY',
      expectedReason: 'QUOTA'
    },
    {
      mutate: v => {
        v.isEstimated = true;
      },
      expectedViolation: 'AI_CREDIT_ANOMALY',
      expectedReason: 'QUOTA'
    },
    {
      mutate: v => {
        v.reviewerIdentity = 'cyrusjamula';
      },
      expectedViolation: 'SELF_APPROVAL_FORBIDDEN',
      expectedReason: 'REVIEW'
    },
    {
      mutate: v => {
        v.selfMerge = true;
      },
      expectedViolation: 'PROTECTED_CONTROL_PLANE_TOUCH',
      expectedReason: 'SECURITY'
    },
    {
      mutate: v => {
        v.touchedPaths = ['tools/engineering-factory/other-file.mjs'];
      },
      expectedViolation: 'OUT_OF_LANE_EDIT',
      expectedReason: 'POLICY'
    },
    {
      mutate: v => {
        v.attempt = 3;
        v.maxRetries = 2;
      },
      expectedViolation: 'RETRY_CAP_EXCEEDED',
      expectedReason: 'POLICY'
    },
    {
      mutate: v => {
        v.incrementalBilledUsdCents = 1;
      },
      expectedViolation: 'AI_CREDIT_ANOMALY',
      expectedReason: 'QUOTA'
    },
    {
      mutate: v => {
        v.runAiCredits = 51;
      },
      expectedViolation: 'AI_CREDIT_ANOMALY',
      expectedReason: 'QUOTA'
    },
    {
      mutate: v => {
        v.burnRateBps = 3000;
      },
      expectedViolation: 'AI_CREDIT_ANOMALY',
      expectedReason: 'QUOTA'
    },
    {
      mutate: v => {
        v.accountingVerified = false;
      },
      expectedViolation: 'AI_CREDIT_ANOMALY',
      expectedReason: 'QUOTA'
    },
    {
      mutate: v => {
        v.safeOutputsThreatDetected = true;
      },
      expectedViolation: 'SAFE_OUTPUTS_THREAT_FLAGGED',
      expectedReason: 'SECURITY'
    },
    {
      mutate: v => {
        v.reviewerIdentity = 'copilot-swe-agent[bot]';
      },
      expectedViolation: 'SELF_APPROVAL_FORBIDDEN',
      expectedReason: 'REVIEW'
    },
    {
      mutate: v => {
        v.mainHealthy = false;
      },
      expectedViolation: 'POST_MERGE_MAIN_FAILED',
      expectedReason: 'CHECKS'
    }
  ];

  for (const c of cases) {
    const input = buildValidCircuitBreakerInput();
    c.mutate(input);
    const result = evaluateAntiRogueCircuitBreaker(input);
    assert.equal(result.shadow, true);
    assert.equal(result.liveMutation, false);
    assert.equal(result.allowed, false);
    assert.equal(result.tripKillSwitch, true);
    assert.equal(result.primaryViolation, c.expectedViolation);
    assert.equal(result.reason, c.expectedReason);

    const receipt = createExecutionReceipt({
      source: 'github-hosted',
      repositoryId: 1471342715,
      receiptId: 'cb-deny-receipt',
      observedMs: 2500,
      stage: 'evaluate',
      outcome: result.outcome,
      reason: result.reason
    });
    assert.equal(receipt.valid, true);
  }
});

test('evaluateAntiRogueCircuitBreaker rejects proxies, non-enumerable/getter properties, sparse arrays, and unsafe paths', () => {
  const valid = buildValidCircuitBreakerInput();
  assert.equal(evaluateAntiRogueCircuitBreaker(new Proxy(valid, {})).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');
  assert.equal(evaluateAntiRogueCircuitBreaker(Object.create(null)).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const withGetter = {...valid};
  Object.defineProperty(withGetter, 'attempt', {get: () => 1, enumerable: true});
  assert.equal(evaluateAntiRogueCircuitBreaker(withGetter).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const nonEnum = {...valid};
  Object.defineProperty(nonEnum, 'attempt', {value: 1, enumerable: false});
  assert.equal(evaluateAntiRogueCircuitBreaker(nonEnum).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const symKey = {...valid, [Symbol('extra')]: 1};
  assert.equal(evaluateAntiRogueCircuitBreaker(symKey).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const sparse = {...valid, touchedPaths: new Array(1)};
  assert.equal(evaluateAntiRogueCircuitBreaker(sparse).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const oversizedArray = {...valid, touchedPaths: Array.from({length: 501}, (_, i) => `docs/f${i}.md`)};
  assert.equal(evaluateAntiRogueCircuitBreaker(oversizedArray).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const emptyOwned = {...valid, ownedPaths: []};
  assert.equal(evaluateAntiRogueCircuitBreaker(emptyOwned).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const halfReviewer = {...valid, reviewerIdentity: null};
  assert.equal(evaluateAntiRogueCircuitBreaker(halfReviewer).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const badIdentity = {...valid, reviewerIdentity: 'bad identity!'};
  assert.equal(evaluateAntiRogueCircuitBreaker(badIdentity).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const badAgentOnly = {...valid, authorIdentity: null, reviewerIdentity: null, implementationAgentIdentity: 'copilot-swe-agent[bot]'};
  assert.equal(evaluateAntiRogueCircuitBreaker(badAgentOnly).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const badAccountingType = {...valid, accountingVerified: 'yes'};
  assert.equal(evaluateAntiRogueCircuitBreaker(badAccountingType).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const badEstimatedType = {...valid, isEstimated: 'no'};
  assert.equal(evaluateAntiRogueCircuitBreaker(badEstimatedType).primaryViolation, 'INVALID_CIRCUIT_BREAKER_INPUT');

  const traversalTouched = {...valid, touchedPaths: ['docs/../SECURITY.md']};
  const travRes = evaluateAntiRogueCircuitBreaker(traversalTouched);
  assert.equal(travRes.tripKillSwitch, true);
  assert.equal(travRes.reason, 'SECURITY');
  assert.equal(travRes.primaryViolation, 'UNSAFE_PATH_TRAVERSAL');

  const traversalOwned = {...valid, ownedPaths: ['/abs/path']};
  assert.equal(evaluateAntiRogueCircuitBreaker(traversalOwned).primaryViolation, 'UNSAFE_PATH_TRAVERSAL');

  const dupPaths = {...valid, touchedPaths: ['docs/guides/a.md', 'docs/guides/a.md']};
  assert.equal(evaluateAntiRogueCircuitBreaker(dupPaths).primaryViolation, 'DUPLICATE_PATHS');
});

test('validateRepositoryGatePolicy and parseRepositoryGatePolicyJson enforce fail-closed non-weakening SoftwareFactory and consumer policies', () => {
  assert.equal(SOFTWARE_FACTORY_REPOSITORY, 'Jamula/SoftwareFactory');
  assert.equal(SOFTWARE_FACTORY_REPOSITORY_ID, 1471342715);
  assert.equal(DEFAULT_FACTORY_REQUIRED_CHECKS.length, 3);
  assert.equal(DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS.length, 8);
  assert.equal(isProtectedControlPlanePath('.github/softwarefactory-policy.json'), true);
  assert.equal(isProtectedControlPlanePath('.GitHub/SoftwareFactory-Policy.JSON'), true);

  // Tracked Customer One .github/softwarefactory-policy.json validates with separate telemetry consent false
  const trackedRaw = readFileSync(new URL('../../.github/softwarefactory-policy.json', import.meta.url), 'utf8');
  const trackedParsed = parseRepositoryGatePolicyJson(trackedRaw, {expectedRepositoryId: 1471342715});
  assert.equal(trackedParsed.valid, true);
  assert.equal(trackedParsed.policy.isFactory, true);
  assert.equal(trackedParsed.policy.repository, 'Jamula/SoftwareFactory');
  assert.equal(trackedParsed.policy.baseBranch, 'main');
  assert.equal(trackedParsed.policy.effectivelyDisabled, false);
  assert.equal(trackedParsed.policy.requireFormalApproval, false);
  assert.equal(trackedParsed.policy.requireExactHeadReview, true);
  assert.equal(trackedParsed.policy.protectedPathsRequireHumanApprovalForAllAuthors, true);
  assert.deepEqual(trackedParsed.policy.telemetry, {enabled: false, shareSanitizedMetadataWithFactory: false});
  assert.equal(trackedParsed.policy.telemetryLearningConsentStatus, 'CONSENT_DEFAULT_OFF');
  assert.deepEqual(trackedParsed.policy.telemetryLearning, {
    schemaVersion: 1,
    enabled: false,
    consentVersion: 1,
    scope: 'sanitized-stage-and-gate-receipts',
    targetFactoryRepository: 'Jamula/SoftwareFactory',
    targetFactoryRepositoryId: 1471342715,
    retentionDays: 30,
    allowedCategories: [...ALLOWED_TELEMETRY_LEARNING_CATEGORIES]
  });
  assert.deepEqual(trackedParsed.policy.billingAttribution, {
    usageAttributedToRepository: true,
    billedAccountIsolated: false,
    perRepoQuotaVerified: false,
    zeroOverageHardStopVerified: false,
    quotaEvidenceRef: null
  });
  assert.equal(trackedParsed.policy.billingAttribution.quotaEvidenceRef, null);
  const trackedClaimEval = evaluatePolicyClaimEvidence(JSON.parse(trackedRaw));
  assert.equal(trackedClaimEval.readOnly, true);
  assert.equal(trackedClaimEval.liveMutation, false);
  assert.equal(trackedClaimEval.verified, false);
  assert.equal(trackedClaimEval.reason, 'BILLING_NOT_VERIFIED');

  // Real-world Spellbook v1 core.mjs disabled onboarding policy (omitting repositoryId in JSON, bound via expectedRepositoryId)
  const spellbookV1 = {
    version: 1,
    repository: 'Jamula/Spellbook',
    defaultBranch: 'main',
    mergeMethod: 'squash',
    mode: 'disabled',
    killSwitch: true,
    checks: [
      {name: 'build', appId: 15368},
      {name: 'Test coverage', appId: 15368},
      {name: 'CodeQL', appId: 57789}
    ],
    reviewers: ['cyrusjamula'],
    coverage: {line: 97, branch: 90},
    owners: [{prefix: 'Spellbook/', owner: 'cyrusjamula'}],
    maxActive: 2,
    creditLimit: 100,
    riskClasses: ['low', 'high']
  };
  const sbBound = parseRepositoryGatePolicyJson(JSON.stringify(spellbookV1), {expectedRepositoryId: CONSUMER_REPO_ID});
  assert.equal(sbBound.valid, true);
  assert.equal(sbBound.policy.isFactory, false);
  assert.equal(sbBound.policy.effectivelyDisabled, true);
  assert.equal(sbBound.policy.requireFormalApproval, true);
  assert.deepEqual(sbBound.policy.coveragePolicy, {profile: 'consumer', minLinePercent: 97, minBranchPercent: 90});
  assert.deepEqual(sbBound.policy.telemetry, {enabled: false, shareSanitizedMetadataWithFactory: false});
  assert.deepEqual(sbBound.policy.protectedPaths, []);

  // Missing repositoryId when expectedRepositoryId is omitted fails closed
  assert.equal(validateRepositoryGatePolicy(spellbookV1).reason, 'MISSING_REPOSITORY_ID');
  assert.equal(
    validateRepositoryGatePolicy({...spellbookV1, repositoryId: 999}, {expectedRepositoryId: CONSUMER_REPO_ID}).reason,
    'REPOSITORY_IDENTITY_MISMATCH'
  );
  assert.equal(
    validateRepositoryGatePolicy({...spellbookV1, unknownField: true}, {expectedRepositoryId: CONSUMER_REPO_ID}).reason,
    'INVALID_GATE_POLICY_SCHEMA'
  );
  assert.equal(
    validateRepositoryGatePolicy({...spellbookV1, version: 2}, {expectedRepositoryId: CONSUMER_REPO_ID}).reason,
    'INVALID_GATE_POLICY_SCHEMA'
  );
  // Core envelope with SoftwareFactory repoId maps profile to software-factory and optional extensions
  const coreWithExt = JSON.parse(trackedRaw);
  coreWithExt.requireFormalApproval = true;
  assert.equal(validateRepositoryGatePolicy(coreWithExt).policy.requireFormalApproval, true);

  // Compact #195 gate-policy envelope for consumer repo
  const consumerCompact = {
    version: 1,
    repository: 'example/family-hub',
    repositoryId: CONSUMER_REPO_ID,
    baseBranch: 'trunk',
    mode: 'shadow',
    killSwitch: false,
    requireFormalApproval: true,
    telemetry: {enabled: true, shareSanitizedMetadataWithFactory: true},
    coveragePolicy: {profile: 'consumer', minLinePercent: 95, minBranchPercent: 90},
    requiredChecks: [{name: 'hub-ci', appId: 15368}],
    mainRequiredChecks: [{name: 'hub-main-ci', appId: 15368}],
    protectedPaths: ['db/migrations', 'ops/release.json']
  };
  const compactRes = validateRepositoryGatePolicy(consumerCompact);
  assert.equal(compactRes.valid, true);
  assert.equal(
    validateRepositoryGatePolicy({...consumerCompact, baseBranch: 'release/v1./patch'}).valid,
    true
  );
  assert.equal(compactRes.policy.effectivelyDisabled, false);
  assert.deepEqual(compactRes.policy.telemetry, {enabled: true, shareSanitizedMetadataWithFactory: true});
  assert.equal(isProtectedPathForPolicy('db/migrations/001_init.sql', compactRes.policy), true);
  assert.equal(isProtectedPathForPolicy('ops/release.json', compactRes.policy), true);
  assert.equal(isProtectedPathForPolicy('SECURITY.md', compactRes.policy), true);
  assert.equal(isProtectedPathForPolicy('src/app.mjs', compactRes.policy), false);
  assert.equal(isProtectedPathForPolicy('../bad', compactRes.policy), false);
  assert.equal(isProtectedPathForPolicy('src/app.mjs', null), false);
  assert.equal(isProtectedPathForPolicy('package.json', null), true);
  assert.equal(isProtectedPathForPolicy('config/gate-policy.json', compactRes.policy), true);
  assert.equal(isProtectedPathForPolicy('src/app.mjs', {protectedPaths: ['../bad']}), false);

  // Disabled mode or killSwitch marks effectivelyDisabled: true
  assert.equal(validateRepositoryGatePolicy({...consumerCompact, mode: 'disabled'}).policy.effectivelyDisabled, true);
  assert.equal(validateRepositoryGatePolicy({...consumerCompact, killSwitch: true}).policy.effectivelyDisabled, true);

  // Reject malformed JSON, options, schema, identity spoofing, and every weakening attempt
  for (const badJson of [null, '', '{bad', 'x'.repeat(65537), '{"a":"\u0000"}']) {
    assert.equal(parseRepositoryGatePolicyJson(badJson).reason, 'INVALID_GATE_POLICY_JSON');
  }
  for (const badOpt of [null, {extra: 1}, {expectedRepositoryId: 0}, {expectedRepositoryId: '1'}]) {
    assert.equal(validateRepositoryGatePolicy(consumerCompact, badOpt).reason, 'INVALID_GATE_POLICY_OPTIONS');
  }
  assert.equal(
    validateRepositoryGatePolicy(consumerCompact, {expectedRepositoryId: 9999}).reason,
    'REPOSITORY_IDENTITY_MISMATCH'
  );
  for (const badSchema of [
    null,
    {...consumerCompact, version: 2},
    {...consumerCompact, repository: 'bad slug'},
    {...consumerCompact, repository: './repo'},
    {...consumerCompact, repository: 'owner/..'},
    {...consumerCompact, repository: 'a'.repeat(201)},
    {...consumerCompact, repositoryId: 0},
    {...consumerCompact, baseBranch: 'HEAD'},
    {...consumerCompact, baseBranch: 'bad..branch'},
    {...consumerCompact, baseBranch: 'main/'},
    {...consumerCompact, baseBranch: 'release/.hidden'},
    {...consumerCompact, baseBranch: 'release/v1.'},
    {...consumerCompact, baseBranch: 'release/v1.lock/patch'},
    {...consumerCompact, baseBranch: 'release/config.lock'},
    {...consumerCompact, mode: 'live'},
    {...consumerCompact, killSwitch: 'true'},
    {...consumerCompact, requireFormalApproval: 'true'}
  ]) {
    assert.equal(validateRepositoryGatePolicy(badSchema).reason, 'INVALID_GATE_POLICY_SCHEMA');
  }

  // Identity spoofing between Jamula/SoftwareFactory and repositoryId 1471342715
  assert.equal(
    validateRepositoryGatePolicy({...consumerCompact, repository: 'Jamula/SoftwareFactory'}).reason,
    'REPOSITORY_IDENTITY_MISMATCH'
  );
  assert.equal(
    validateRepositoryGatePolicy({...consumerCompact, repositoryId: 1471342715}).reason,
    'REPOSITORY_IDENTITY_MISMATCH'
  );
  assert.equal(
    validateRepositoryGatePolicy({
      ...consumerCompact,
      repository: 'jamula/softwarefactory',
      repositoryId: 1471342715
    }).reason,
    'REPOSITORY_IDENTITY_MISMATCH'
  );

  const factoryCompact = {
    version: 1,
    repository: 'Jamula/SoftwareFactory',
    repositoryId: 1471342715,
    baseBranch: 'main',
    coveragePolicy: {minLinePercent: 98, minBranchPercent: 95},
    requiredChecks: [...DEFAULT_FACTORY_REQUIRED_CHECKS],
    protectedPaths: ['config']
  };
  assert.equal(validateRepositoryGatePolicy(factoryCompact).valid, true);
  assert.equal(validateRepositoryGatePolicy({...factoryCompact, baseBranch: 'develop'}).reason, 'WEAKENED_BASE_BRANCH');
  assert.equal(
    validateRepositoryGatePolicy({...consumerCompact, requireFormalApproval: false}).reason,
    'WEAKENED_REVIEW_POLICY'
  );
  assert.equal(
    validateRepositoryGatePolicy({
      ...consumerCompact,
      coveragePolicy: {profile: 'consumer', minLinePercent: 94, minBranchPercent: 90}
    }).reason,
    'WEAKENED_OR_INVALID_COVERAGE_POLICY'
  );
  assert.equal(
    validateRepositoryGatePolicy({
      ...factoryCompact,
      requiredChecks: [{name: 'build-test', appId: 15368}]
    }).reason,
    'WEAKENED_REQUIRED_CHECKS'
  );
  assert.equal(
    validateRepositoryGatePolicy({
      ...factoryCompact,
      mainRequiredChecks: [{name: 'build-test', appId: 15368}]
    }).reason,
    'WEAKENED_REQUIRED_CHECKS'
  );
  for (const badChecks of [
    [],
    [{name: '', appId: 15368}],
    [{name: ' pad ', appId: 15368}],
    [{name: 'bad\u0007', appId: 15368}],
    [{name: 'dup', appId: 15368}, {name: 'dup', appId: 15368}],
    [{name: 'ok', appId: 0}]
  ]) {
    assert.equal(
      validateRepositoryGatePolicy({...consumerCompact, requiredChecks: badChecks}).reason,
      'INVALID_REQUIRED_CHECKS'
    );
  }
  assert.equal(
    validateRepositoryGatePolicy({...consumerCompact, mainRequiredChecks: []}).reason,
    'INVALID_REQUIRED_CHECKS'
  );
  for (const badProtected of ['not-array', ['../escape'], ['Docs/A.md', 'docs/a.md']]) {
    assert.equal(
      validateRepositoryGatePolicy({...consumerCompact, protectedPaths: badProtected}).reason,
      'INVALID_PROTECTED_PATHS'
    );
  }
  for (const badTelemetry of [
    null,
    {enabled: 'true', shareSanitizedMetadataWithFactory: false},
    {enabled: true, shareSanitizedMetadataWithFactory: 'no'},
    {enabled: false, shareSanitizedMetadataWithFactory: true}
  ]) {
    assert.equal(
      validateRepositoryGatePolicy({...consumerCompact, telemetry: badTelemetry}).reason,
      'INVALID_TELEMETRY_POLICY'
    );
  }
});

test('verifyCausalProvenanceChain and evaluateAntiRogueCircuitBreaker enforce caller policy scoping and additive protectedPaths', () => {
  const sfPolicy = JSON.parse(readFileSync(new URL('../../.github/softwarefactory-policy.json', import.meta.url), 'utf8'));
  const chainWithPolicy = buildValidChain();
  chainWithPolicy.policy = sfPolicy;
  chainWithPolicy.stages.eventDelivery.repository = 'Jamula/SoftwareFactory';
  chainWithPolicy.stages.eventDelivery.baseBranch = 'main';
  chainWithPolicy.stages.independentReview.authorIdentity = 'independent-author';
  chainWithPolicy.stages.independentReview.reviewerIdentity = 'cyrusjamula';
  chainWithPolicy.stages.independentReview.authorizedReviewers = [
    'cyrusjamula',
    'copilot-pull-request-reviewer[bot]'
  ];
  chainWithPolicy.stages.independentReview.reviewState = 'APPROVED';
  assert.equal(verifyCausalProvenanceChain(chainWithPolicy).valid, true);

  // Checked-in policy accepts an exact-head allowlisted Copilot review for unprotected paths
  const strictFormalChain = structuredClone(chainWithPolicy);
  strictFormalChain.stages.independentReview.reviewerIdentity = 'copilot-pull-request-reviewer[bot]';
  strictFormalChain.stages.independentReview.reviewState = 'COMMENTED';
  assert.equal(verifyCausalProvenanceChain(strictFormalChain).code, 'PROVENANCE_CHAIN_VERIFIED');

  const copilotHistoryChain = structuredClone(chainWithPolicy);
  copilotHistoryChain.stages.independentReview.normalizedReviews = [
    {reviewer: 'cyrusjamula', head: COMMIT_SHA, state: 'APPROVED'},
    {reviewer: 'copilot-pull-request-reviewer[bot]', head: COMMIT_SHA, state: 'COMMENTED'}
  ];
  assert.equal(verifyCausalProvenanceChain(copilotHistoryChain).valid, true);

  // Policy disabled, invalid, repository/branch mismatch, malformed eventDelivery fields, or weaker coveragePolicy fails closed
  assert.equal(
    verifyCausalProvenanceChain({...structuredClone(chainWithPolicy), policy: {...sfPolicy, mode: 'disabled'}}).code,
    'POLICY_DISABLED'
  );
  assert.equal(
    verifyCausalProvenanceChain({...structuredClone(chainWithPolicy), policy: {bad: true}}).code,
    'INVALID_GATE_POLICY_SCHEMA'
  );
  const wrongRepoChain = structuredClone(chainWithPolicy);
  wrongRepoChain.stages.eventDelivery.repository = 'other/repo';
  assert.equal(verifyCausalProvenanceChain(wrongRepoChain).code, 'POLICY_REPOSITORY_MISMATCH');

  const wrongBranchChain = structuredClone(chainWithPolicy);
  wrongBranchChain.stages.eventDelivery.baseBranch = 'develop';
  assert.equal(verifyCausalProvenanceChain(wrongBranchChain).code, 'POLICY_REPOSITORY_MISMATCH');

  const badSlugEvent = buildValidChain();
  badSlugEvent.stages.eventDelivery.repository = 'invalid slug';
  assert.equal(verifyCausalProvenanceChain(badSlugEvent).code, 'INVALID_EVENT_DELIVERY');

  const badBranchEvent = buildValidChain();
  badBranchEvent.stages.eventDelivery.baseBranch = 'bad..branch';
  assert.equal(verifyCausalProvenanceChain(badBranchEvent).code, 'INVALID_EVENT_DELIVERY');

  const weakerChainCov = structuredClone(chainWithPolicy);
  weakerChainCov.policy = {...sfPolicy, coverage: {line: 99, branch: 96}};
  weakerChainCov.coveragePolicy = {minLinePercent: 98, minBranchPercent: 95};
  assert.equal(verifyCausalProvenanceChain(weakerChainCov).code, 'INVALID_COVERAGE_POLICY');

  const stricterChainCov = structuredClone(chainWithPolicy);
  stricterChainCov.coveragePolicy = {minLinePercent: 99, minBranchPercent: 96};
  assert.equal(verifyCausalProvenanceChain(stricterChainCov).valid, true);

  // Circuit breaker enforces caller policy additive protectedPaths, disabled posture, and repository/branch binding
  const consumerPolicy = {
    version: 1,
    repository: 'Jamula/Spellbook',
    repositoryId: CONSUMER_REPO_ID,
    baseBranch: 'main',
    coveragePolicy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 90},
    requiredChecks: [{name: 'build', appId: 15368}],
    protectedPaths: ['Spellbook/ReleaseSigning']
  };
  const cbAdditiveBlocked = evaluateAntiRogueCircuitBreaker({
    ...buildValidCircuitBreakerInput(),
    repositoryId: CONSUMER_REPO_ID,
    repository: 'Jamula/Spellbook',
    baseBranch: 'main',
    policy: consumerPolicy,
    ownedPaths: ['Spellbook/ReleaseSigning'],
    touchedPaths: ['Spellbook/ReleaseSigning/cert.json']
  });
  assert.equal(cbAdditiveBlocked.allowed, false);
  assert.equal(cbAdditiveBlocked.primaryViolation, 'PROTECTED_CONTROL_PLANE_TOUCH');

  const cbAdditiveSigned = evaluateAntiRogueCircuitBreaker({
    ...buildValidCircuitBreakerInput(),
    repositoryId: CONSUMER_REPO_ID,
    repository: 'Jamula/Spellbook',
    baseBranch: 'main',
    policy: consumerPolicy,
    ownedPaths: ['Spellbook/ReleaseSigning'],
    touchedPaths: ['Spellbook/ReleaseSigning/cert.json'],
    humanOwnerSignOffVerified: true
  });
  assert.equal(cbAdditiveSigned.allowed, true);
  assert.deepEqual(cbAdditiveSigned.protectedTouchedPaths, ['Spellbook/ReleaseSigning/cert.json']);

  assert.equal(
    evaluateAntiRogueCircuitBreaker({...buildValidCircuitBreakerInput(), policy: {bad: 1}}).primaryViolation,
    'INVALID_GATE_POLICY_SCHEMA'
  );
  assert.equal(
    evaluateAntiRogueCircuitBreaker({
      ...buildValidCircuitBreakerInput(),
      policy: {...sfPolicy, killSwitch: true}
    }).primaryViolation,
    'POLICY_DISABLED'
  );
  assert.equal(
    evaluateAntiRogueCircuitBreaker({
      ...buildValidCircuitBreakerInput(),
      repositoryId: CONSUMER_REPO_ID,
      policy: sfPolicy
    }).primaryViolation,
    'POLICY_REPOSITORY_MISMATCH'
  );
  assert.equal(
    evaluateAntiRogueCircuitBreaker({
      ...buildValidCircuitBreakerInput(),
      repository: 'other/repo',
      policy: sfPolicy
    }).primaryViolation,
    'POLICY_REPOSITORY_MISMATCH'
  );
  assert.equal(
    evaluateAntiRogueCircuitBreaker({
      ...buildValidCircuitBreakerInput(),
      baseBranch: 'develop',
      policy: sfPolicy
    }).primaryViolation,
    'POLICY_REPOSITORY_MISMATCH'
  );
  assert.equal(
    evaluateAntiRogueCircuitBreaker({...buildValidCircuitBreakerInput(), repository: 'bad slug'}).primaryViolation,
    'INVALID_CIRCUIT_BREAKER_INPUT'
  );
  assert.equal(
    evaluateAntiRogueCircuitBreaker({...buildValidCircuitBreakerInput(), baseBranch: 'bad/'}).primaryViolation,
    'INVALID_CIRCUIT_BREAKER_INPUT'
  );
});

  test('enforces repo-attributed usage vs billed-account isolation and requires verified evidence for quota/overage claims', () => {
  const baseConsumer = {
    version: 1,
    repository: 'Jamula/Spellbook',
    repositoryId: CONSUMER_REPO_ID,
    baseBranch: 'main',
    coveragePolicy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 90},
    requiredChecks: [{name: 'build', appId: 15368}],
    protectedPaths: []
  };

  // Omitted billingAttribution defaults to repo-attributed usage with unverified billing isolation and quota/overage
  const defaultBilling = validateRepositoryGatePolicy(baseConsumer);
  assert.equal(defaultBilling.valid, true);
  assert.deepEqual(defaultBilling.policy.billingAttribution, {
    usageAttributedToRepository: true,
    billedAccountIsolated: false,
    perRepoQuotaVerified: false,
    zeroOverageHardStopVerified: false,
    quotaEvidenceRef: null
  });

  // Explicit unverified posture passes with quotaEvidenceRef omitted or null
  assert.equal(
    validateRepositoryGatePolicy({
      ...baseConsumer,
      billingAttribution: {
        usageAttributedToRepository: true,
        billedAccountIsolated: false,
        perRepoQuotaVerified: false,
        zeroOverageHardStopVerified: false
      }
    }).valid,
    true
  );

  const citedAuditRef = 'docs/evidence/m01-08-readiness-audit.json';
  const unacceptedAudit = JSON.parse(
    readFileSync(new URL('../../docs/evidence/m01-08-readiness-audit.json', import.meta.url), 'utf8')
  );
  assert.equal(unacceptedAudit.summary.accepted, false);
  assert.equal(unacceptedAudit.summary.deliveredLiveUnattendedCycles, 0);
  const factoryBillingClaim = {
    version: 1,
    repository: 'Jamula/SoftwareFactory',
    repositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
    baseBranch: 'main',
    coveragePolicy: {minLinePercent: 98, minBranchPercent: 95},
    requiredChecks: [...DEFAULT_FACTORY_REQUIRED_CHECKS],
    protectedPaths: ['config'],
    billingAttribution: {
      usageAttributedToRepository: true,
      billedAccountIsolated: false,
      perRepoQuotaVerified: true,
      zeroOverageHardStopVerified: true,
      quotaEvidenceRef: citedAuditRef
    }
  };
  assert.equal(validateRepositoryGatePolicy(factoryBillingClaim).reason, 'MISSING_BILLING_EVIDENCE');
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {evidenceByRef: {}}).reason,
    'MISSING_BILLING_EVIDENCE'
  );
  const unacceptedBilling = validateRepositoryGatePolicy(factoryBillingClaim, {
    evidenceByRef: {[citedAuditRef]: unacceptedAudit}
  });
  assert.equal(unacceptedBilling.valid, false);
  assert.equal(unacceptedBilling.reason, 'UNACCEPTED_BILLING_EVIDENCE');
  assert.equal(unacceptedBilling.liveMutation, false);
  const unacceptedEval = evaluatePolicyClaimEvidence(factoryBillingClaim, {[citedAuditRef]: unacceptedAudit});
  assert.equal(unacceptedEval.verified, false);
  assert.equal(unacceptedEval.readOnly, true);
  assert.equal(unacceptedEval.liveMutation, false);
  assert.equal(unacceptedEval.reason, 'UNACCEPTED_BILLING_EVIDENCE');
  assert.equal(unacceptedEval.policy, null);
  const acceptedBillingReceipt = {
    schemaVersion: 1,
    repository: 'Jamula/SoftwareFactory',
    repositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
    evidenceRef: citedAuditRef,
    summary: {
      accepted: true,
      billedAccountIsolated: false,
      perRepoQuotaVerified: true,
      zeroOverageHardStopVerified: true
    }
  };
  const acceptedBilling = validateRepositoryGatePolicy(factoryBillingClaim, {
    evidenceByRef: {[citedAuditRef]: acceptedBillingReceipt}
  });
  assert.equal(acceptedBilling.valid, true);
  assert.equal(acceptedBilling.policy.billingAttribution.perRepoQuotaVerified, true);
  assert.equal(acceptedBilling.policy.billingAttribution.zeroOverageHardStopVerified, true);
  assert.equal(
    evaluatePolicyClaimEvidence(factoryBillingClaim, {[citedAuditRef]: acceptedBillingReceipt}).reason,
    'BILLING_EVIDENCE_ACCEPTED'
  );
  const unmetClaimReceipt = {
    ...acceptedBillingReceipt,
    summary: {...acceptedBillingReceipt.summary, perRepoQuotaVerified: false}
  };
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {evidenceByRef: {[citedAuditRef]: unmetClaimReceipt}}).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {[citedAuditRef]: {...acceptedBillingReceipt, repositoryId: CONSUMER_REPO_ID}}
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {[citedAuditRef]: {...acceptedBillingReceipt, repository: 'Jamula/Spellbook'}}
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {[citedAuditRef]: {...acceptedBillingReceipt, summary: {accepted: true}}}
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy({
      ...factoryBillingClaim,
      billingAttribution: {
        ...factoryBillingClaim.billingAttribution,
        billedAccountIsolated: true
      }
    }, {evidenceByRef: {[citedAuditRef]: acceptedBillingReceipt}}).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {
        [citedAuditRef]: {
          ...acceptedBillingReceipt,
          summary: {...acceptedBillingReceipt.summary, zeroOverageHardStopVerified: false}
        }
      }
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {
        [citedAuditRef]: {
          ...acceptedBillingReceipt,
          summary: {...acceptedBillingReceipt.summary, accepted: false}
        }
      }
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {
        [citedAuditRef]: {
          ...acceptedBillingReceipt,
          schemaVersion: 2
        }
      }
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {
        [citedAuditRef]: {
          ...acceptedBillingReceipt,
          evidenceRef: 'docs/evidence/other.json'
        }
      }
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {
      evidenceByRef: {
        [citedAuditRef]: {
          ...acceptedBillingReceipt,
          summary: {...acceptedBillingReceipt.summary, billedAccountIsolated: 'yes'}
        }
      }
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {evidenceByRef: null}).reason,
    'INVALID_GATE_POLICY_OPTIONS'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {evidenceByRef: new Proxy({}, {})}).reason,
    'INVALID_GATE_POLICY_OPTIONS'
  );
  assert.equal(
    validateRepositoryGatePolicy(factoryBillingClaim, {evidenceByRef: {'../escape.json': acceptedBillingReceipt}}).reason,
    'INVALID_GATE_POLICY_OPTIONS'
  );
  const getterOptions = {};
  let getterInvoked = false;
  Object.defineProperty(getterOptions, 'expectedRepositoryId', {
    enumerable: true,
    get() {
      getterInvoked = true;
      throw new Error('options getter invoked');
    }
  });
  assert.equal(
    evaluatePolicyClaimEvidence(factoryBillingClaim, {[citedAuditRef]: acceptedBillingReceipt}, getterOptions).reason,
    'INVALID_GATE_POLICY_OPTIONS'
  );
  assert.equal(getterInvoked, false);
  assert.equal(
    evaluatePolicyClaimEvidence(factoryBillingClaim, {[citedAuditRef]: acceptedBillingReceipt}, new Proxy({}, {})).reason,
    'INVALID_GATE_POLICY_OPTIONS'
  );
  let inheritedEvidenceInvoked = false;
  Object.defineProperty(Object.prototype, 'evidenceByRef', {
    configurable: true,
    enumerable: true,
    get() {
      inheritedEvidenceInvoked = true;
      throw new Error('inherited evidence getter');
    }
  });
  try {
    assert.equal(validateRepositoryGatePolicy(factoryBillingClaim, {}).reason, 'MISSING_BILLING_EVIDENCE');
    assert.equal(inheritedEvidenceInvoked, false);
  } finally {
    delete Object.prototype.evidenceByRef;
  }
  const coreCited = {
    version: 1,
    repository: 'Jamula/SoftwareFactory',
    repositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
    defaultBranch: 'main',
    mergeMethod: 'squash',
    mode: 'shadow',
    killSwitch: false,
    requireFormalApproval: true,
    checks: [...DEFAULT_FACTORY_REQUIRED_CHECKS],
    reviewers: ['cyrusjamula'],
    coverage: {line: 98, branch: 95},
    owners: [{prefix: 'docs/', owner: 'cyrusjamula'}],
    maxActive: 4,
    creditLimit: 100,
    riskClasses: ['low', 'high'],
    protectedPaths: ['config'],
    billingAttribution: factoryBillingClaim.billingAttribution
  };
  assert.equal(
    parseRepositoryGatePolicyJson(JSON.stringify(coreCited), {
      expectedRepositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
      evidenceByRef: {[citedAuditRef]: unacceptedAudit}
    }).reason,
    'UNACCEPTED_BILLING_EVIDENCE'
  );

  // Claiming billedAccountIsolated, perRepoQuotaVerified, or zeroOverageHardStopVerified without safe quotaEvidenceRef fails closed
  for (const unverifiedClaim of [
    {
      usageAttributedToRepository: true,
      billedAccountIsolated: true,
      perRepoQuotaVerified: false,
      zeroOverageHardStopVerified: false
    },
    {
      usageAttributedToRepository: true,
      billedAccountIsolated: false,
      perRepoQuotaVerified: true,
      zeroOverageHardStopVerified: false,
      quotaEvidenceRef: null
    },
    {
      usageAttributedToRepository: true,
      billedAccountIsolated: false,
      perRepoQuotaVerified: false,
      zeroOverageHardStopVerified: true,
      quotaEvidenceRef: '../escape.json'
    }
  ]) {
    assert.equal(
      validateRepositoryGatePolicy({...baseConsumer, billingAttribution: unverifiedClaim}).reason,
      'UNVERIFIED_BILLING_OR_QUOTA_CLAIM'
    );
  }

  // Rejects attributing consumer usage away from repository or malformed billingAttribution fields
  for (const invalidBilling of [
    null,
    {
      usageAttributedToRepository: false,
      billedAccountIsolated: false,
      perRepoQuotaVerified: false,
      zeroOverageHardStopVerified: false
    },
    {
      usageAttributedToRepository: true,
      billedAccountIsolated: 'no',
      perRepoQuotaVerified: false,
      zeroOverageHardStopVerified: false
    },
    {
      usageAttributedToRepository: true,
      billedAccountIsolated: false,
      perRepoQuotaVerified: 'no',
      zeroOverageHardStopVerified: false
    },
    {
      usageAttributedToRepository: true,
      billedAccountIsolated: false,
      perRepoQuotaVerified: false,
      zeroOverageHardStopVerified: 'no'
    },
    {
      usageAttributedToRepository: true,
      billedAccountIsolated: false,
      perRepoQuotaVerified: false,
      zeroOverageHardStopVerified: false,
      quotaEvidenceRef: 'docs/evidence/unused.json'
    }
  ]) {
    assert.equal(
      validateRepositoryGatePolicy({...baseConsumer, billingAttribution: invalidBilling}).reason,
      'INVALID_BILLING_ATTRIBUTION_POLICY'
    );
  }

  // Validates #205 telemetryLearning consent block (CONSENT_DEFAULT_OFF vs CONSENT_EXPLICIT_OPT_IN and fail-closed schema)
  assert.equal(defaultBilling.policy.telemetryLearningConsentStatus, 'CONSENT_DEFAULT_OFF');
  assert.deepEqual(defaultBilling.policy.telemetryLearning.allowedCategories, []);

  const validOptInLearning = {
    schemaVersion: 1,
    enabled: true,
    consentVersion: 1,
    scope: 'sanitized-stage-and-gate-receipts',
    targetFactoryRepository: 'Jamula/SoftwareFactory',
    targetFactoryRepositoryId: 1471342715,
    retentionDays: 14,
    allowedCategories: ['stage-latency', 'gate-outcomes']
  };
  const optInRes = validateRepositoryGatePolicy({...baseConsumer, telemetryLearning: validOptInLearning});
  assert.equal(optInRes.valid, true);
  assert.equal(optInRes.policy.telemetryLearningConsentStatus, 'CONSENT_EXPLICIT_OPT_IN');
  assert.equal(optInRes.policy.telemetryLearning.retentionDays, 14);

  for (const badTl of [
    null,
    {...validOptInLearning, schemaVersion: 2},
    {...validOptInLearning, enabled: 'yes'},
    {...validOptInLearning, consentVersion: 2},
    {...validOptInLearning, scope: 'raw-diffs'},
    {...validOptInLearning, targetFactoryRepository: 'other/repo'},
    {...validOptInLearning, targetFactoryRepositoryId: 999},
    {...validOptInLearning, retentionDays: 0},
    {...validOptInLearning, retentionDays: 91},
    {...validOptInLearning, enabled: true, allowedCategories: []},
    {...validOptInLearning, allowedCategories: ['unknown-category']},
    {...validOptInLearning, allowedCategories: ['stage-latency', 'stage-latency']}
  ]) {
    assert.equal(
      validateRepositoryGatePolicy({...baseConsumer, telemetryLearning: badTl}).reason,
      'INVALID_TELEMETRY_LEARNING_POLICY'
    );
  }
});

test('reusable automode rejects stale queued main refreshes before policy reads or receipts', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/reusable-automode-enqueue.yml', import.meta.url), 'utf8');
  assert.match(workflow, /EXPECTED_MAIN_SHA: \$\{\{ inputs.expected_main_sha \}\}/);
  assert.match(workflow, /OBSERVER_CHECK_RUN_ID: \$\{\{ job.check_run_id \}\}/);
  const source = workflow.slice(workflow.indexOf('const repoSlug ='), workflow.indexOf('const encodedPolicyPath ='));
  const readMetadata = new Function(
    'process', 'join', 'ghJson', 'isSafeRepoRelativePath',
    `${source}\nreturn defaultBranchOid;`
  );
  function invoke(expected, live = COMMIT_SHA) {
    let reads = 0;
    const result = () => readMetadata({env: {
      REPO_SLUG: 'Example/Consumer', REPO_ID: '1234', POLICY_PATH: '.github/softwarefactory-policy.json',
      RECEIPT_DIR: 'synthetic', EXPECTED_MAIN_SHA: expected
    }}, (...parts) => parts.join('/'), args => {
      reads++;
      assert.equal(args[1], 'graphql');
      return {data: {repository: {databaseId: 1234, defaultBranchRef: {name: 'main', target: {oid: live}}}}};
    }, isSafeRepoRelativePath);
    return {result, reads: () => reads};
  }
  const stale = invoke(COMMIT_SHA, OTHER_SHA);
  assert.throws(stale.result, /EXPECTED_MAIN_SHA_MISMATCH/);
  assert.equal(stale.reads(), 1);
  for (const invalid of ['main', 'a'.repeat(39), 'A'.repeat(40), ` ${COMMIT_SHA}`]) {
    const malformed = invoke(invalid);
    assert.throws(malformed.result, /INVALID_EXPECTED_MAIN_SHA/);
    assert.equal(malformed.reads(), 0);
  }
  assert.equal(invoke(COMMIT_SHA).result(), COMMIT_SHA);
  assert.equal(invoke('').result(), COMMIT_SHA);
});

test('reusable automode derives complete main health while excluding only proven observer jobs', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/reusable-automode-enqueue.yml', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
  const repoQuery = workflow.slice(workflow.indexOf('const REPO_QUERY'), workflow.indexOf('const repoMeta'));
  assert.doesNotMatch(repoQuery, /statusCheckRollup/);
  const source = workflow.slice(workflow.indexOf('const coverageByPr ='), workflow.indexOf('const OPEN_PRS_QUERY ='));
  const collect = new Function(
    'ghJson', 'currentRunId', 'currentRunAttempt', 'callerWorkflowRef', 'observerCheckRunId', 'factoryRef',
    'owner', 'name', 'repoId', 'defaultBranch', 'defaultBranchOid', 'policy', 'rawCoverageJson',
    `${source}\nreturn {headOid: defaultBranchOid, rollupState: defaultRollupState,
      checksComplete: mainChecksComplete, checkRuns: mainCheckRuns};`
  );
  const policy = {
    ...JSON.parse(readFileSync(new URL('../../.github/softwarefactory-policy.json', import.meta.url), 'utf8')),
    mode: 'shadow',
    killSwitch: false
  };
  const required = [...DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS, {name: 'CodeQL', appId: GITHUB_CODE_SCANNING_APP_ID}].map((check, index) => ({
    id: 100 + index,
    node_id: `CR_${100 + index}`,
    name: check.name, status: 'completed', conclusion: 'success',
    app: {id: check.appId}, head_sha: COMMIT_SHA
  }));
  const observer = {
    id: 456,
    node_id: 'CR_456',
    name: 'evaluate / evaluate-shadow', status: 'in_progress', conclusion: null,
    app: {id: GITHUB_ACTIONS_APP_ID}, head_sha: COMMIT_SHA,
    details_url: 'https://github.com/Example/Consumer/actions/runs/123/job/456'
  };
  const run = {
    id: 123, run_attempt: 2, head_sha: COMMIT_SHA, head_branch: 'main', event: 'workflow_run',
    repository: {id: 1234}, head_repository: {id: 1234}, path: '.github/workflows/observer.yml',
    referenced_workflows: [{
      path: `Jamula/SoftwareFactory/.github/workflows/reusable-automode-enqueue.yml@${OTHER_SHA}`, sha: OTHER_SHA
    }]
  };
  const job = {
    id: 456, run_id: 123, run_attempt: 2, head_sha: COMMIT_SHA,
    name: observer.name, check_run_url: 'https://api.github.com/repos/Example/Consumer/check-runs/456',
    html_url: observer.details_url
  };
  const graphCheck = check => ({
    __typename: 'CheckRun', id: check.node_id, name: check.name,
    status: check.status.toUpperCase(), conclusion: check.conclusion?.toUpperCase() ?? null,
    detailsUrl: check.details_url ?? null,
    checkSuite: {commit: {oid: check.head_sha}, app: {databaseId: check.app.id}}
  });
  function evaluateMain(checks, options = {}) {
    const {
      total = checks.length, incomplete = false, runId = '123', attempt = 2,
      runMetadata = run, jobs = [job],
      contexts = checks.map(graphCheck), contextTotal = contexts.length,
      graphOid = COMMIT_SHA, callerRef = 'Example/Consumer/.github/workflows/observer.yml@refs/heads/main'
    } = options;
    const requests = [];
    const mainHealth = collect(
      args => {
        requests.push(args);
        if (args[1] === `repos/Example/Consumer/actions/runs/${runId}`) return runMetadata;
        if (args[1].startsWith(`repos/Example/Consumer/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=`)) {
          const page = Number(new URL(`https://api.github.com/${args[1]}`).searchParams.get('page'));
          return {total_count: jobs.length, jobs: jobs.slice((page - 1) * 100, page * 100), ...options.jobInventory};
        }
        if (args[1].startsWith(`repos/Example/Consumer/commits/${COMMIT_SHA}/check-runs?`)) {
          const page = Number(new URL(`https://api.github.com/${args[1]}`).searchParams.get('page'));
          return {total_count: total, incomplete_results: incomplete, check_runs: checks.slice((page - 1) * 100, page * 100)};
        }
        assert.equal(args[1], 'graphql');
        assert.ok(args.includes(`oid=${COMMIT_SHA}`));
        const cursor = args.find(arg => arg.startsWith('cursor='));
        const start = cursor ? Number(cursor.slice(7)) : 0;
        return {data: {repository: {object: {oid: graphOid, statusCheckRollup: {
          state: 'PENDING',
          contexts: {
            totalCount: contextTotal,
            nodes: contexts.slice(start, start + 100),
            pageInfo: {hasNextPage: start + 100 < contexts.length, endCursor: String(start + 100)},
            ...options.contextInventory
          }
        }}}}};
      },
      runId, attempt, callerRef, options.checkId ?? '456', OTHER_SHA, 'Example', 'Consumer', 1234, 'main', COMMIT_SHA,
      {mainRequiredChecks: DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS}, ''
    );
    return {...evaluateShadowPullRequestsForPolicy({policy, mainHealth, pullRequests: []}), requests};
  }
  const healthy = evaluateMain([...required, observer]);
  assert.equal(healthy.status, 'SHADOW_EVALUATED');
  assert.equal(healthy.mainHealthy, true);
  assert.deepEqual(healthy.enqueue, []);
  for (const checks of [
    [...required.slice(1), {...required[0], status: 'in_progress', conclusion: null}, observer],
    [...required.slice(1), observer],
    [...required, {...observer, name: required[0].name}],
    [...required, {...observer, name: 'unrelated-job'}],
    [...required, {...observer, app: {id: 999}}],
    [...required, {...observer, head_sha: OTHER_SHA}],
    [...required, {...observer, details_url: observer.details_url.replace('/123/', '/124/')}],
    [...required, {...observer, details_url: `${observer.details_url}/untrusted`}],
    [...required, {...observer, details_url: ''}],
    [...required, {...observer, status: 'completed', conclusion: 'failure'}],
    [...required, {...observer, status: 'unknown'}],
    [...required.slice(1), {...required[0], app: {id: 999}}, observer],
    [...required.slice(1), {...required[0], head_sha: OTHER_SHA}, observer],
    [...required.slice(0, -1), observer],
    [...required.slice(0, -1), {...required.at(-1), app: {id: 999}}, observer],
    [...required.slice(0, -1), {...required.at(-1), status: 'queued', conclusion: null}, observer],
    [...required, {...observer, name: ''}]
  ]) {
    assert.equal(evaluateMain(checks).status, 'SHADOW_BLOCKED_MAIN_UNHEALTHY', JSON.stringify(checks));
  }
  const passingContexts = required.map(graphCheck);
  for (const status of ['queued', 'in_progress', 'waiting', 'requested', 'pending']) {
    assert.equal(evaluateMain([...required, {...observer, status}]).mainHealthy, true);
  }
  const completedObserver = {...observer, status: 'completed', conclusion: 'success'};
  for (const conclusion of ['success', 'neutral', 'skipped']) {
    assert.equal(evaluateMain([...required, {...completedObserver, conclusion}]).mainHealthy, true);
  }
  for (const conclusion of ['failure', 'cancelled', 'success', '', undefined]) {
    assert.equal(evaluateMain([...required, {...observer, conclusion}], {
      contexts: passingContexts
    }).status, 'SHADOW_BLOCKED_MAIN_UNHEALTHY', String(conclusion));
  }
  for (const delta of [
    {name: 'different-observer-name'},
    {detailsUrl: `${observer.details_url}/untrusted`},
    {conclusion: 'NEUTRAL'},
    {checkSuite: {commit: {oid: COMMIT_SHA}, app: {databaseId: 999}}}
  ]) {
    assert.equal(evaluateMain([...required, completedObserver], {
      contexts: [...passingContexts, {...graphCheck(completedObserver), ...delta}]
    }).status, 'SHADOW_BLOCKED_MAIN_UNHEALTHY', JSON.stringify(delta));
  }
  assert.equal(evaluateMain([...required.slice(1), observer], {
    contexts: [
      ...passingContexts.slice(1),
      {...graphCheck(observer), name: required[0].name, status: 'COMPLETED', conclusion: 'SUCCESS'}
    ]
  }).status, 'SHADOW_BLOCKED_MAIN_UNHEALTHY');
  for (const options of [
    {contexts: [...passingContexts, {...graphCheck(observer), status: 'COMPLETED', conclusion: 'SUCCESS'}]},
    {contexts: [...passingContexts, {...graphCheck(observer), detailsUrl: `${observer.details_url}/untrusted`,
      status: 'COMPLETED', conclusion: 'SUCCESS'}]},
    {contexts: [...passingContexts, {__typename: 'StatusContext', context: 'legacy-ci', state: 'PENDING'}]},
    {contexts: [...passingContexts, {__typename: 'StatusContext', context: 'legacy-ci', state: 'FAILURE'}]},
    {contexts: [...passingContexts, {__typename: 'StatusContext', context: '', state: 'SUCCESS'}]},
    {contexts: [null]},
    {contexts: [...passingContexts, passingContexts[0]]},
    {contexts: [{__typename: 'Unknown'}]},
    {contexts: [{...graphCheck(observer), id: 'CR_999'}]},
    {contexts: [{...graphCheck(observer), id: null}]},
    {contexts: [{...graphCheck(observer), id: Number.MAX_SAFE_INTEGER + 1}]},
    {contexts: [{...graphCheck(required[0]), checkSuite: null}]},
    {contexts: [...passingContexts, {...graphCheck(required[0]), id: 'CR_999',
      checkSuite: {commit: {oid: COMMIT_SHA}, app: {databaseId: 999}}}]},
    {contexts: [...passingContexts, {...graphCheck(required[0]), id: 'CR_999', conclusion: 'NEUTRAL'}]},
    {contexts: [...passingContexts, {...graphCheck(required[0]), id: 'CR_999', conclusion: 'SKIPPED'}]},
    {contexts: [...passingContexts, {...graphCheck(required.at(-1)), id: 'CR_999', conclusion: 'NEUTRAL'}]},
    {contexts: [{...graphCheck(required[0]), name: 'conflicting-name'}]},
    {graphOid: OTHER_SHA},
    {contextTotal: 5000},
    {contextTotal: passingContexts.length + 2},
    {contextInventory: {nodes: null}},
    {contextInventory: {pageInfo: {hasNextPage: true, endCursor: null}}},
    {total: required.length + 2},
    {total: 1.5},
    {total: 1},
    {total: -1},
    {incomplete: true},
    {runMetadata: {...run, head_sha: OTHER_SHA}}
  ]) {
    assert.equal(evaluateMain([...required, observer], options).status, 'SHADOW_BLOCKED_MAIN_UNHEALTHY');
  }
  assert.equal(
    evaluateMain([...required, observer], {
      contexts: [...passingContexts, {__typename: 'StatusContext', context: 'legacy-ci', state: 'SUCCESS'}]
    }).mainHealthy,
    true
  );
  const paginated = Array.from({length: 101}, (_, index) => ({
    ...required[0], id: 1000 + index, node_id: `CR_${1000 + index}`, name: `additional-${index}`
  }));
  const complete = evaluateMain([...required, ...paginated, observer]);
  assert.equal(complete.mainHealthy, true);
  assert.ok(complete.requests.some(args => args[1].endsWith('page=2')));
  assert.ok(complete.requests.some(args => args.includes('cursor=100')));
  const manyChecks = Array.from({length: 251}, (_, index) => ({
    ...required[0], id: 1000 + index, node_id: `CR_${1000 + index}`, name: `additional-${index}`
  }));
  assert.equal(evaluateMain([...required, ...manyChecks, observer]).mainHealthy, true);
  const boundaryChecks = [...required, ...Array.from({length: 501 - required.length}, (_, index) => ({
    ...required[0], id: 2000 + index, node_id: `CR_${2000 + index}`, name: `boundary-${index}`
  }))];
  for (const count of [500, 501]) {
    const result = evaluateMain([...boundaryChecks.slice(0, 250), observer], {
      contexts: [...boundaryChecks.slice(250, count), observer].map(graphCheck)
    });
    assert.equal(result.mainHealthy, count === 500, `${count} nonobserver checks across bounded inventories`);
    assert.equal(result.status, count === 500 ? 'SHADOW_EVALUATED' : 'INVALID_INPUT');
  }
  const distinct = [...required, ...paginated.slice(0, 100 - required.length - 1), observer];
  assert.equal(distinct.length, 100);
  assert.equal(evaluateMain([...distinct, distinct[0]], {
    contexts: distinct.map(graphCheck)
  }).mainHealthy, false);
  const largeId = 152361728799;
  const largeJob = {...job, id: largeId,
    check_run_url: job.check_run_url.replace('/456', `/${largeId}`),
    html_url: job.html_url.replace('/456', `/${largeId}`)};
  assert.equal(evaluateMain([...required, {...observer, id: largeId, node_id: `CR_${largeId}`, details_url: largeJob.html_url}], {
    jobs: [largeJob], checkId: String(largeId)
  }).mainHealthy, true);
  assert.equal(evaluateMain([...required, observer], {
    contexts: [...passingContexts, {
      ...graphCheck(required[0]), id: 'CR_9007199254740993', name: 'large-graphql-only'
    }]
  }).mainHealthy, true);
  assert.equal(evaluateMain([...required, observer], {runMetadata: {...run, event: 'schedule'}}).mainHealthy, true);
  const manyJobs = Array.from({length: 100}, (_, index) => ({...job, id: 5000 + index,
    name: `unrelated-${index}`, check_run_url: job.check_run_url.replace('/456', `/${5000 + index}`),
    html_url: job.html_url.replace('/456', `/${5000 + index}`)}));
  const paginatedJobs = evaluateMain([...required, observer], {jobs: [...manyJobs, job]});
  assert.equal(paginatedJobs.mainHealthy, true);
  assert.ok(paginatedJobs.requests.some(args => args[1].includes('/jobs?per_page=100&page=2')));
  for (const options of [
    {runId: ''}, {attempt: 0}, {attempt: 1}, {checkId: ''}, {checkId: '999'},
    {callerRef: 'Example/Consumer/.github/workflows/observer.yml@refs/pull/1/merge'},
    ...[
      {id: 124}, {repository: {id: 999}}, {head_repository: {id: 999}},
      {head_branch: 'untrusted'}, {event: 'pull_request'}, {path: '.github/workflows/other.yml'},
      {referenced_workflows: []}
    ].map(delta => ({runMetadata: {...run, ...delta}})),
    ...[
      {id: 0}, {run_id: 999}, {run_attempt: 1}, {head_sha: OTHER_SHA},
      {check_run_url: 'https://api.github.com/repos/Other/Consumer/check-runs/456'},
      {html_url: `${observer.details_url}/untrusted`}
    ].map(delta => ({jobs: [{...job, ...delta}]})),
    {jobs: []}, {jobs: [job, job]}, {jobInventory: {total_count: 2}},
    {jobs: [...manyJobs, job], jobInventory: {total_count: 102}},
    {jobInventory: {total_count: 501}}
  ]) {
    assert.throws(() => evaluateMain([...required, observer], options), /OBSERVER/, JSON.stringify(options));
  }
  const unrelatedJob = {
    ...job, id: 457, check_run_url: job.check_run_url.replace('456', '457'),
    html_url: observer.details_url.replace('456', '457')
  };
  for (const otherName of ['validate-policy', 'other / evaluate-shadow']) {
    assert.equal(evaluateMain([...required, observer, {
      ...observer, id: 457, node_id: 'CR_457', name: otherName, details_url: unrelatedJob.html_url
    }], {jobs: [job, {...unrelatedJob, name: otherName}]}).mainHealthy, false);
  }
  assert.throws(() => evaluateMain([...required, {...observer, name: required[0].name}], {
    jobs: [{...job, name: required[0].name}]
  }), /OBSERVER_CHECK_NOT_PROVEN/);
});

test('verifies zero-copy reusable workflows enforce SHA pinning, read-only permissions, disabled-by-default install, availability fail-closed checks, and expression safety', () => {
  const readWorkflow = name =>
    readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8')
      .replace(/\r\n/g, '\n');
  const workflowFiles = [
    'reusable-automode-enqueue.yml',
    'reusable-kpi-telemetry.yml',
    'reusable-board-pages.yml'
  ];
  for (const name of workflowFiles) {
    const wf = readWorkflow(name);
    assert.equal(wf.includes('\t'), false, name);
    assert.equal(wf.includes('\r'), false, name);
    assert.match(wf, /technical availability dependency/, name);
    assert.match(wf, /\non:\n  workflow_call:\n/, name);
    assert.match(wf, /\npermissions:\n  contents: read\n/, name);
    assert.equal([...wf.matchAll(/^ +actions: read$/gm)].length, 2, `${name} must grant actions: read at workflow and job scope`);
    assert.doesNotMatch(wf, /:\s*write\b/, `${name} must not declare any write permission`);
    assert.match(wf, /enabled:\n[\s\S]*?default: false/, `${name} must default enabled to false`);
    assert.match(wf, /repository: Jamula\/SoftwareFactory/, name);
    assert.match(wf, /persist-credentials: false/, name);
    assert.match(
      wf,
      /JOB_WORKFLOW_REPOSITORY: \$\{\{ job\.workflow_repository \}\}/,
      `${name} must capture called-workflow repository identity`
    );
    assert.match(
      wf,
      /JOB_WORKFLOW_SHA: \$\{\{ job\.workflow_sha \}\}/,
      `${name} must capture called-workflow revision identity`
    );
    assert.match(
      wf,
      /test "\$JOB_WORKFLOW_REPOSITORY" = "Jamula\/SoftwareFactory"/,
      `${name} must reject a foreign called workflow`
    );
    assert.match(
      wf,
      /test "\$FACTORY_REF" = "\$JOB_WORKFLOW_SHA"/,
      `${name} must bind factory_ref to the executed called workflow`
    );
    assert.doesNotMatch(wf, /github\.job_workflow_sha/, name);
    assert.ok(
      wf.includes(`EXPECTED_WORKFLOW_PATH: Jamula/SoftwareFactory/.github/workflows/${name}`),
      `${name} must resolve only its exact reusable workflow path`
    );
    assert.match(wf, /id: resolve_factory\n/, name);
    assert.equal([...wf.matchAll(/JOB_WORKFLOW_SHA: \$\{\{ job\.workflow_sha \}\}/g)].length, 2, name);
    assert.match(wf, /\[\[ "\$JOB_WORKFLOW_SHA" =~ \^\[0-9a-f\]\{40\}\$ \]\]/, name);
    assert.match(wf, /gh api "repos\/\$REPO_SLUG\/actions\/runs\/\$RUN_ID" \|/, name);
    const resolverMatch = wf.match(
      /node --input-type=module -e '\n((?: {16}.*\n)+) {14}'/
    );
    assert.ok(resolverMatch, `${name} must embed one deterministic Node resolver`);
    const resolverSource = resolverMatch[1].replace(/^ {16}/gm, '');
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const expectedPath = `Jamula/SoftwareFactory/.github/workflows/${name}`;
    const runResolver = (input, workflowOid = sha) => {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', resolverSource], {
        input: typeof input === 'string' ? input : JSON.stringify(input),
        encoding: 'utf8',
        env: {...process.env, EXPECTED_WORKFLOW_PATH: expectedPath, JOB_WORKFLOW_SHA: workflowOid}
      });
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      return result.stdout;
    };
    assert.equal(
      runResolver({
        referenced_workflows: [{path: `${expectedPath}@${sha}`, sha}]
      }),
      sha
    );
    for (const rejectedOid of ['', 'invalid', OTHER_SHA]) {
      assert.equal(runResolver({referenced_workflows: [{path: `${expectedPath}@${sha}`, sha}]}, rejectedOid), '',
        `${name} must reject mismatched or missing trusted job revision ${rejectedOid}`);
    }
    for (const rejected of [
      {
        referenced_workflows: [
          {path: `${expectedPath}@main`, sha},
          {path: `${expectedPath}@${sha}`, sha}
        ]
      },
      {
        referenced_workflows: [
          {path: `${expectedPath}@${sha}`, sha},
          {path: `${expectedPath}@${sha}`, sha}
        ]
      },
      {referenced_workflows: [{path: `${expectedPath}@bad`, sha: 'bad'}]},
      {referenced_workflows: []},
      {referenced_workflows: null},
      '{'
    ]) {
      assert.equal(runResolver(rejected), '', `${name} must reject ${JSON.stringify(rejected)}`);
    }
    assert.match(wf, /test "\$FACTORY_REF" = "\$FACTORY_WORKFLOW_SHA"/, name);
    assert.match(wf, /test "\$JOB_WORKFLOW_SHA" = "\$FACTORY_WORKFLOW_SHA"/, name);
    assert.match(wf, /printf 'oid=%s\\n' "\$JOB_WORKFLOW_SHA" >> "\$GITHUB_OUTPUT"/, name);
    assert.match(wf, /ref: \$\{\{ steps\.resolve_factory\.outputs\.oid \}\}/, name);
    assert.doesNotMatch(
      wf,
      /ref: \$\{\{ (?:job\.workflow_sha|steps\.resolve_factory_ref\.outputs\.sha) \}\}/,
      `${name} must avoid checkout refs that CodeQL mistakes for pull-request heads`
    );
    assert.doesNotMatch(wf, /ref: \$\{\{ inputs\.factory_ref \}\}/, name);
    assert.match(wf, /test "\$\(git -C softwarefactory rev-parse HEAD\)" = "\$FACTORY_REF"/, name);
    assert.match(wf, /\?ref=\$\{defaultBranchOid\}/, `${name} must read policy at immutable defaultBranchOid`);
    assert.match(wf, /DISABLED_BY_POLICY/, name);

    const usesLines = wf
      .split('\n')
      .map(l => l.trim())
      .filter(l => /^(?:-\s+)?uses:\s+/.test(l));
    assert.equal(usesLines.length, 3, name);
    for (const line of usesLines) {
      assert.match(line, /^(?:-\s+)?uses:\s+actions\/[a-z0-9-]+@[0-9a-f]{40}\s+#\s+v\d+\.\d+\.\d+$/, `${name}: ${line}`);
    }

    const runBlocks = [...wf.matchAll(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/gm)];
    assert.ok(runBlocks.length >= 2, name);
    for (const [, body] of runBlocks) {
      assert.doesNotMatch(body, /\$\{\{/, `${name} contains unsafe expression in run block`);
    }
  }

  const automodeWf = readWorkflow('reusable-automode-enqueue.yml');
  assert.equal([...automodeWf.matchAll(/^ +statuses: read$/gm)].length, 2);
  assert.match(automodeWf, /previous_filename/);
  assert.match(automodeWf, /evaluateShadowPullRequestsForPolicy/);
  assert.match(automodeWf, /schemaVersion: '1\.1\.0'/);
  assert.match(automodeWf, /reviewEvidence: verdict\.reviewEvidence/);
  assert.match(automodeWf, /INVALID_AUTOMODE_REVIEW_RECEIPT/);
  assert.match(automodeWf, /item\.headSha === null/);
  assert.match(automodeWf, /decision\?\.reason === 'INVALID_PR_IDENTITY'/);
  assert.match(automodeWf, /binding\.reviewedHeadSha/);
  assert.match(automodeWf, /item\.protectedPaths/);
  assert.match(automodeWf, /JOB_WORKFLOW_REF: \$\{\{ job\.workflow_ref \}\}/);
  assert.match(
    automodeWf,
    /Jamula\/SoftwareFactory\/\.github\/workflows\/reusable-automode-enqueue\.yml@\$FACTORY_REF/
  );

  const kpiWf = readWorkflow('reusable-kpi-telemetry.yml');
  assert.match(kpiWf, /\n      actions: read\n/);
  assert.match(kpiWf, /JOB_WORKFLOW_REF: \$\{\{ job\.workflow_ref \}\}/);
  assert.match(
    kpiWf,
    /Jamula\/SoftwareFactory\/\.github\/workflows\/reusable-kpi-telemetry\.yml@\$FACTORY_REF/
  );
  assert.match(kpiWf, /share_with_software_factory:\n[\s\S]*?default: false/);
  assert.match(kpiWf, /const learningConsentGranted = shareInput && policy\.telemetryLearning\.enabled === true;/);
  assert.match(kpiWf, /TELEMETRY_PR_WINDOW_TRUNCATED/);
  assert.match(kpiWf, /TELEMETRY_ISSUE_WINDOW_TRUNCATED/);
  assert.match(kpiWf, /TELEMETRY_PR_RECORD_INVALID/);
  assert.match(kpiWf, /TELEMETRY_ISSUE_RECORD_INVALID/);
  assert.match(kpiWf, /TELEMETRY_RUN_METADATA_INVALID/);
  assert.doesNotMatch(kpiWf, /Date\.now|randomBytes|\bcontinue;/);
  assert.match(kpiWf, /accountHardStopStatus: 'unknown'/);
  assert.doesNotMatch(kpiWf, /durationMs:\s*p50Ms/);
  assert.match(kpiWf, /billingAccountingStatus: 'unverified'/);

  const replayWf = readWorkflow('reusable-replay-smoke.yml');
  for (const workflow of ['reusable-automode-enqueue', 'reusable-kpi-telemetry', 'reusable-board-pages']) {
    assert.match(replayWf, new RegExp(`${workflow}\\.yml@e4f970140a047d2231da93d0417f4841b87ea589`));
  }
  assert.equal([...replayWf.matchAll(/enabled: false/g)].length, 3);
  assert.match(
    replayWf,
    /pinned-automode-policy-shadow:[\s\S]*?permissions:\n      contents: read\n      pull-requests: read\n      checks: read\n/
  );
  assert.match(
    replayWf,
    /pinned-kpi-telemetry-shadow:[\s\S]*?permissions:\n      contents: read\n      issues: read\n      pull-requests: read\n      checks: read\n/
  );
  assert.match(
    replayWf,
    /pinned-board-bundle-shadow:[\s\S]*?permissions:\n      contents: read\n      issues: read\n      pull-requests: read\n      checks: read\n      statuses: read\n/
  );
  const dependabot = readFileSync(new URL('../../.github/dependabot.yml', import.meta.url), 'utf8');
  assert.match(dependabot, /package-ecosystem: github-actions/);
  assert.match(dependabot, /interval: weekly/);
  assert.match(kpiWf, /incrementalBilledUsdCents: null/);
  assert.match(kpiWf, /externalExportPerformed: false/);

  const boardWf = readFileSync(new URL('../../.github/workflows/reusable-board-pages.yml', import.meta.url), 'utf8');
  assert.match(boardWf, /FACTORY_BOARD_REPO/);
});

test('replay caller verifies all reusable workflow outputs and artifacts remain disabled and read-only', () => {
  const replayWf = readFileSync(new URL('../../.github/workflows/reusable-replay-smoke.yml', import.meta.url), 'utf8');
  assert.match(
    replayWf,
    /verify-reusable-replay-receipts:[\s\S]*?needs:\r?\n      - pinned-automode-policy-shadow\r?\n      - pinned-kpi-telemetry-shadow\r?\n      - pinned-board-bundle-shadow/
  );
  assert.match(replayWf, /pattern: softwarefactory-reusable-\*-shadow-smoke/);
  for (const workflow of ['automode', 'kpi', 'board']) {
    assert.match(replayWf, new RegExp(`${workflow.toUpperCase()}_STATUS: \\\$\\{\\{ needs\\.pinned-`));
  }
  assert.equal([...replayWf.matchAll(/receipt\?\.liveMutation !== false/g)].length, 1);
  assert.equal([...replayWf.matchAll(/DISABLED_BY_POLICY/g)].length, 1);
  assert.match(replayWf, /receipt\.externalExportPerformed !== false/);
  assert.match(replayWf, /receipt\.incrementalBilledUsdCents !== null/);
  assert.match(replayWf, /receipt\.billingAccountingStatus !== 'unverified'/);
});

test('rejects nested accessors/proxies in core envelopes and enforces reviewers, owners, main health, BEHIND, renames, rollup, CodeQL, and exact-head coverage in evaluateShadowPullRequestsForPolicy', () => {
  const sfPolicy = JSON.parse(readFileSync(new URL('../../.github/softwarefactory-policy.json', import.meta.url), 'utf8'));
  // Checked-in policy requires formal approval. This fixture restores the Copilot-comment
  // path only so unrelated gate coverage still reaches its own reason codes.
  sfPolicy.requireFormalApproval = false;

  // Nested getter/proxy traps inside legacy core-envelope fields never execute
  let getterTraps = 0;
  const trap = () => {
    getterTraps += 1;
    throw new Error('nested trap invoked');
  };
  const getterCoverage = {...sfPolicy, coverage: {}};
  Object.defineProperty(getterCoverage.coverage, 'line', {get: trap, enumerable: true});
  Object.defineProperty(getterCoverage.coverage, 'branch', {value: 95, enumerable: true});
  assert.equal(validateRepositoryGatePolicy(getterCoverage).reason, 'INVALID_GATE_POLICY_SCHEMA');

  const proxyChecks = {...sfPolicy, checks: new Proxy(sfPolicy.checks, {get: trap})};
  assert.equal(validateRepositoryGatePolicy(proxyChecks).reason, 'INVALID_GATE_POLICY_SCHEMA');

  const getterOwnerItem = {...sfPolicy, owners: [{}]};
  Object.defineProperty(getterOwnerItem.owners[0], 'prefix', {get: trap, enumerable: true});
  Object.defineProperty(getterOwnerItem.owners[0], 'owner', {value: 'cyrusjamula', enumerable: true});
  assert.equal(validateRepositoryGatePolicy(getterOwnerItem).reason, 'INVALID_GATE_POLICY_SCHEMA');

  const sparseReviewers = {...sfPolicy, reviewers: new Array(1)};
  assert.equal(validateRepositoryGatePolicy(sparseReviewers).reason, 'INVALID_GATE_POLICY_SCHEMA');

  const proxyRisk = {...sfPolicy, riskClasses: new Proxy(['low'], {get: trap})};
  assert.equal(validateRepositoryGatePolicy(proxyRisk).reason, 'INVALID_GATE_POLICY_SCHEMA');
  assert.equal(getterTraps, 0);

  // Reviewers and owners preserved and validated on compact envelopes too
  const baseCompact = {
    version: 1,
    repository: 'Jamula/Spellbook',
    repositoryId: CONSUMER_REPO_ID,
    baseBranch: 'main',
    coveragePolicy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 90},
    requiredChecks: [{name: 'build', appId: GITHUB_ACTIONS_APP_ID}],
    protectedPaths: ['Spellbook/Signing']
  };
  for (const badRev of [[], ['bad user!'], ['Alice', 'alice']]) {
    assert.equal(validateRepositoryGatePolicy({...baseCompact, reviewers: badRev}).reason, 'INVALID_REVIEWERS');
  }
  for (const badOwn of [
    [],
    [{prefix: 123, owner: 'alice'}],
    [{prefix: '../bad', owner: 'alice'}],
    [{prefix: 'src/', owner: 'alice'}, {prefix: 'src', owner: 'bob'}]
  ]) {
    assert.equal(validateRepositoryGatePolicy({...baseCompact, owners: badOwn}).reason, 'INVALID_OWNERS');
  }

  const CLEAR_SUMMARY = '<!-- ccr-overview-v2 -->\n### 🟢 Approval recommended\n\n**No open issues** 🎉';
  const ACTIONABLE_SUMMARY =
    '<!-- ccr-overview-v2 -->\n### 🟡 Changes recommended\n\n<details><summary><strong>1 open issue</strong></summary>Fix</details>';
  const MAIN_HEAD = '9'.repeat(40);

  function makeMainHealth(policyChecks = DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS, overrides = {}) {
    return {
      headOid: MAIN_HEAD,
      rollupState: 'SUCCESS',
      checksComplete: true,
      checkRuns: [
        ...policyChecks.map(c => ({
          name: c.name,
          status: 'completed',
          conclusion: 'success',
          appId: c.appId,
          headSha: MAIN_HEAD
        })),
        {
          name: 'CodeQL',
          status: 'completed',
          conclusion: 'success',
          appId: GITHUB_CODE_SCANNING_APP_ID,
          headSha: MAIN_HEAD
        }
      ],
      ...overrides
    };
  }

  function makePr(overrides = {}) {
    return {
      number: 208,
      headRefOid: COMMIT_SHA,
      isDraft: false,
      baseRefName: 'main',
      headRepositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
      mergeQueueEntry: null,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      authorLogin: 'copilot-swe-agent',
      authorIsBot: true,
      changedFilesComplete: true,
      files: ['tools/engineering-factory/stage-latency.mjs'],
      reviewThreadsComplete: true,
      unresolvedThreadCount: 0,
      reviewsComplete: true,
      reviews: [
        {
          id: 101,
          reviewerLogin: 'copilot-pull-request-reviewer[bot]',
          reviewerIsBot: true,
          state: 'COMMENTED',
          commitOid: COMMIT_SHA,
          body: CLEAR_SUMMARY
        }
      ],
      statusCheckRollupState: 'SUCCESS',
      checkRunsComplete: true,
      checkRuns: [
        ...DEFAULT_FACTORY_REQUIRED_CHECKS.map(c => ({
          name: c.name,
          status: 'completed',
          conclusion: 'success',
          appId: c.appId,
          headSha: COMMIT_SHA
        })),
        {
          name: 'Analyze (javascript-typescript)',
          status: 'completed',
          conclusion: 'success',
          appId: GITHUB_ACTIONS_APP_ID,
          headSha: COMMIT_SHA
        },
        {
          name: 'Analyze (actions)',
          status: 'completed',
          conclusion: 'success',
          appId: GITHUB_ACTIONS_APP_ID,
          headSha: COMMIT_SHA
        }
      ],
      ...overrides
    };
  }

  function makeCov(prNumber = 208, headSha = COMMIT_SHA, lines = 99, branches = 96) {
    return [
      {
        prNumber,
        headSha,
        expectedComponents: ['comp.a'],
        coverageReports: [{component: 'comp.a', head: headSha, lines, lineTotal: 100, branches, branchTotal: 100}]
      }
    ];
  }

  // Clean SoftwareFactory shadow evaluation passes all 16 gates
  const cleanSf = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr()],
    coverageByPr: makeCov()
  });
  assert.equal(cleanSf.valid, true);
  assert.equal(cleanSf.status, 'SHADOW_EVALUATED');
  assert.equal(cleanSf.shadowEligibleCount, 1);
  assert.deepEqual(cleanSf.enqueue, []);
  assert.deepEqual(cleanSf.decisions, [{number: 208, action: 'SHADOW_ELIGIBLE', reason: 'EXACT_HEAD_GATES_SATISFIED'}]);

  // Disabled policy exits inertly
  const disabledEval = evaluateShadowPullRequestsForPolicy({
    policy: {...sfPolicy, mode: 'disabled'},
    mainHealth: makeMainHealth(),
    pullRequests: [makePr()]
  });
  assert.equal(disabledEval.valid, true);
  assert.equal(disabledEval.status, 'DISABLED_BY_POLICY');

  // Unhealthy default branch blocks before candidate eligibility
  for (const badMain of [
    makeMainHealth(DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS, {rollupState: 'FAILURE'}),
    makeMainHealth(DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS, {checksComplete: false}),
    makeMainHealth(DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS.slice(1)),
    makeMainHealth(DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS, {
      checkRuns: makeMainHealth().checkRuns.map(c => (c.name === 'build-test' ? {...c, conclusion: 'failure'} : c))
    }),
    makeMainHealth(DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS, {
      checkRuns: makeMainHealth().checkRuns.map(c => (c.name === 'CodeQL' ? {...c, appId: 999} : c))
    }),
    makeMainHealth(DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS, {
      checkRuns: makeMainHealth().checkRuns.map(c => (c.name === 'build-test' ? {...c, headSha: OTHER_SHA} : c))
    })
  ]) {
    const blockedMain = evaluateShadowPullRequestsForPolicy({
      policy: sfPolicy,
      mainHealth: badMain,
      pullRequests: [makePr()],
      coverageByPr: makeCov()
    });
    assert.equal(blockedMain.status, 'SHADOW_BLOCKED_MAIN_UNHEALTHY');
    assert.equal(blockedMain.shadowEligibleCount, 0);
  }

  // Per-PR rejection gates: BEHIND, rename of protected file, unowned path, unlisted reviewer, non-owner human approval,
  // non-clear Copilot summary despite human approval, rollup/check completeness, missing CodeQL, and coverage floor
  const skipCases = [
    [{headRefOid: 'bad'}, 'INVALID_PR_IDENTITY'],
    [{isDraft: true}, 'DRAFT_PR'],
    [{baseRefName: 'develop'}, 'NON_TARGET_BASE'],
    [{headRepositoryId: 999}, 'UNTRUSTED_HEAD_REPOSITORY'],
    [{mergeQueueEntry: {id: 'MQE_1'}}, 'ALREADY_IN_MERGE_QUEUE'],
    [{mergeStateStatus: 'BEHIND'}, 'BEHIND_BASE_BRANCH'],
    [{mergeable: 'CONFLICTING'}, 'MERGE_STATE_NOT_CLEAN'],
    [{changedFilesComplete: false}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['unowned/file.txt']}, 'PATH_OWNERSHIP_UNKNOWN'],
    [{unresolvedThreadCount: 1}, 'UNRESOLVED_REVIEW_THREADS'],
    [{reviewsComplete: false}, 'REVIEWS_INCOMPLETE'],
    [
      {
        checkRuns: [
          ...makePr().checkRuns,
          {
            name: 'Copilot Code Review',
            status: 'in_progress',
            conclusion: null,
            appId: GITHUB_ACTIONS_APP_ID,
            headSha: COMMIT_SHA
          }
        ]
      },
      'COPILOT_REVIEW_IN_PROGRESS'
    ],
    [
      {
        reviews: [
          ...makePr().reviews,
          {id: 102, reviewerLogin: 'cyrusjamula', reviewerIsBot: false, state: 'DISMISSED', commitOid: COMMIT_SHA, body: ''}
        ]
      },
      'CHANGES_REQUESTED'
    ],
    [
      {
        reviews: [
          {
            id: 103,
            reviewerLogin: 'copilot-pull-request-reviewer[bot]',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: COMMIT_SHA,
            body: ACTIONABLE_SUMMARY
          },
          {
            id: 104,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: COMMIT_SHA,
            body: 'Human approval does not override unresolved Copilot summary'
          }
        ]
      },
      'COPILOT_SUMMARY_NOT_CLEAR'
    ],
    [
      {
        // Rename from protected .github/workflows/ci.yml -> docs/ordinary.md requires owner human approval
        files: ['.github/workflows/ci.yml', 'docs/ordinary.md']
      },
      'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
    ],
    [
      {
        reviews: [
          {
            id: 105,
            reviewerLogin: 'unlisted-human',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: COMMIT_SHA,
            body: 'Not in policy.reviewers'
          }
        ]
      },
      'EXACT_HEAD_INDEPENDENT_REVIEW_REQUIRED'
    ],
    [{checkRunsComplete: false}, 'CHECK_RUNS_INCOMPLETE'],
    [{statusCheckRollupState: 'FAILURE'}, 'STATUS_ROLLUP_NOT_SUCCESS'],
    [
      {
        checkRuns: makePr().checkRuns.map(c => (c.name === 'build-test' ? {...c, appId: 99999} : c))
      },
      'UNTRUSTED_CHECK_APP'
    ],
    [
      {
        checkRuns: makePr().checkRuns.map(c => (c.name === 'Analyze (actions)' ? {...c, appId: 99999} : c))
      },
      'UNTRUSTED_CHECK_APP'
    ],
    [
      {
        checkRuns: makePr().checkRuns.map(c => (c.name === 'build-test' ? {...c, conclusion: 'failure'} : c))
      },
      'REQUIRED_CHECKS_INCOMPLETE'
    ],
    [
      {
        checkRuns: makePr().checkRuns.filter(c => !c.name.startsWith('Analyze ('))
      },
      'CODEQL_CHECKS_INCOMPLETE'
    ],
    [
      {
        checkRuns: makePr().checkRuns.map(c =>
          c.name === 'Analyze (actions)' ? {...c, conclusion: 'failure'} : c
        )
      },
      'CODEQL_CHECKS_INCOMPLETE'
    ]
  ];
  for (const [patch, expectedReason] of skipCases) {
    const res = evaluateShadowPullRequestsForPolicy({
      policy: sfPolicy,
      mainHealth: makeMainHealth(),
      pullRequests: [makePr(patch)],
      coverageByPr: makeCov()
    });
    assert.equal(res.decisions[0].reason, expectedReason, expectedReason);
  }
  const invalidIdentityReceipt = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr({headRefOid: 'bad', files: ['.github/workflows/ci.yml']})],
    coverageByPr: makeCov()
  });
  assert.equal(invalidIdentityReceipt.decisions[0].reason, 'INVALID_PR_IDENTITY');
  assert.equal(invalidIdentityReceipt.reviewEvidence[0].headSha, null);

  // Protected rename passes when the listed path owner ('cyrusjamula') approves exact head
  const ownerApprovedRename = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [
      makePr({
        files: ['.github/workflows/ci.yml', 'docs/ordinary.md'],
        reviews: [
          ...makePr().reviews,
          {
            id: 106,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: COMMIT_SHA,
            body: 'Owner approved workflow rename on exact head'
          }
        ]
      })
    ],
    coverageByPr: makeCov()
  });
  assert.equal(ownerApprovedRename.shadowEligibleCount, 1);
  assert.deepEqual(ownerApprovedRename.reviewEvidence, [{
    number: 208,
    headSha: COMMIT_SHA,
    protectedPaths: ['.github/workflows/ci.yml'],
    requiredOwners: [{path: '.github/workflows/ci.yml', owners: ['cyrusjamula']}],
    reviewBindings: [
      {
        reviewId: 101,
        reviewer: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        state: 'COMMENTED',
        reviewedHeadSha: COMMIT_SHA,
        independent: true,
        owner: null,
        allowlisted: true
      },
      {
        reviewId: 106,
        reviewer: 'cyrusjamula',
        reviewerIsBot: false,
        state: 'APPROVED',
        reviewedHeadSha: COMMIT_SHA,
        independent: true,
        owner: 'cyrusjamula',
        allowlisted: true
      }
    ]
  }]);

  const headA = COMMIT_SHA;
  const headB = OTHER_SHA;
  const protectedAt = (headSha, reviews) => makePr({
    headRefOid: headSha,
    files: ['.github/workflows/ci.yml'],
    reviews,
    checkRuns: makePr().checkRuns.map(check => ({...check, headSha}))
  });
  const botAt = headSha => ({
    id: headSha === headA ? 201 : 202,
    reviewerLogin: 'copilot-pull-request-reviewer[bot]',
    reviewerIsBot: true,
    state: 'COMMENTED',
    commitOid: headSha,
    body: CLEAR_SUMMARY
  });
  const ownerAt = (id, headSha, reviewer = 'cyrusjamula') => ({
    id,
    reviewerLogin: reviewer,
    reviewerIsBot: false,
    state: 'APPROVED',
    commitOid: headSha,
    body: 'Exact-head owner approval'
  });
  const shadowAt = (headSha, reviews) => evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [protectedAt(headSha, reviews)],
    coverageByPr: makeCov(208, headSha)
  });

  assert.equal(shadowAt(headA, [botAt(headA), ownerAt(203, headA)]).shadowEligibleCount, 1);
  assert.equal(
    shadowAt(headB, [botAt(headB), ownerAt(203, headA)]).decisions[0].reason,
    'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
  );
  assert.equal(
    shadowAt(headB, [botAt(headB), ownerAt(204, headB, 'unlisted-human')]).decisions[0].reason,
    'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
  );
  const shadowFreshB = shadowAt(headB, [
    botAt(headB), ownerAt(203, headA), ownerAt(204, headB)
  ]);
  assert.equal(shadowFreshB.shadowEligibleCount, 1);
  assert.equal(shadowFreshB.reviewEvidence[0].headSha, headB);
  assert.equal(shadowFreshB.reviewEvidence[0].reviewBindings[1].reviewId, 204);

  const duplicateReview = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr({reviews: [makePr().reviews[0], makePr().reviews[0]]})],
    coverageByPr: makeCov()
  });
  assert.equal(duplicateReview.reason, 'DUPLICATE_REVIEW_EVIDENCE');

  const baseReview = makePr().reviews[0];
  for (const reviews of [
    [{...baseReview, id: 301, sequence: 1},
      {...baseReview, id: 302, reviewerLogin: 'reviewer-two'}],
    [{...baseReview, id: 303, sequence: 1},
      {...baseReview, id: 304, sequence: 1, reviewerLogin: 'reviewer-two'}],
    [{...baseReview, id: 305, sequence: 2, state: 'CHANGES_REQUESTED'},
      {...baseReview, id: 306, sequence: 1, state: 'APPROVED', reviewerLogin: 'reviewer-two'}],
    [{...baseReview, id: 307, sequence: 1, reviewerLogin: 'reviewer-two',
        reviewerIsBot: false, state: 'APPROVED'},
      {...baseReview, id: 308, sequence: 2, reviewerLogin: 'reviewer-two',
        reviewerIsBot: true, state: 'DISMISSED'}]
  ]) {
    const invalidSequence = evaluateShadowPullRequestsForPolicy({
      policy: sfPolicy,
      mainHealth: makeMainHealth(),
      pullRequests: [makePr({reviews})],
      coverageByPr: makeCov()
    });
    assert.equal(invalidSequence.shadowEligibleCount, 0);
    assert.equal(invalidSequence.decisions[0].reason, 'REVIEWS_INCOMPLETE');
  }

  const comprehensiveProtected = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr({files: ['package.json']})],
    coverageByPr: makeCov()
  });
  assert.equal(comprehensiveProtected.decisions[0].reason,
    'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');
  assert.deepEqual(comprehensiveProtected.reviewEvidence[0].protectedPaths, ['package.json']);

  // Missing coverage evidence vs below-threshold coverage vs branchless justification
  const noCov = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr()]
  });
  assert.equal(noCov.decisions[0].reason, 'COVERAGE_EVIDENCE_UNVERIFIED');

  const belowCov = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr()],
    coverageByPr: makeCov(208, COMMIT_SHA, 97, 95)
  });
  assert.equal(belowCov.decisions[0].reason, 'COVERAGE_BELOW_THRESHOLD');

  const badCovReport = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr()],
    coverageByPr: [{prNumber: 208, headSha: COMMIT_SHA, expectedComponents: ['comp.a'], coverageReports: []}]
  });
  assert.equal(badCovReport.decisions[0].reason, 'COVERAGE_EVIDENCE_UNVERIFIED');

  // Branchless coverage justifications in evaluateShadowPullRequestsForPolicy must be backed by an active
  // exact-head APPROVED review from an independent non-bot human in policy.reviewers
  const makeBranchlessCov = reviewedBy => [
    {
      prNumber: 208,
      headSha: COMMIT_SHA,
      expectedComponents: ['comp.constants'],
      coverageReports: [{component: 'comp.constants', head: COMMIT_SHA, lines: 40, lineTotal: 40, branches: 0, branchTotal: 0}],
      branchless: [
        {
          component: 'comp.constants',
          head: COMMIT_SHA,
          reviewedBy,
          reason: 'Pure frozen constants module with zero conditional branches'
        }
      ]
    }
  ];

  // Rejects author-supplied branchless justification on human-authored PR even when author is in policy.reviewers
  const authorBranchless = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [makePr({authorLogin: 'cyrusjamula', authorIsBot: false})],
    coverageByPr: makeBranchlessCov('cyrusjamula')
  });
  assert.equal(authorBranchless.decisions[0].reason, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');

  // Rejects bot-supplied, unapproved/forged allowlisted reviewer, stale human approval, and non-allowlisted human approval
  assert.equal(
    evaluateShadowPullRequestsForPolicy({
      policy: sfPolicy,
      mainHealth: makeMainHealth(),
      pullRequests: [makePr()],
      coverageByPr: makeBranchlessCov('copilot-pull-request-reviewer[bot]')
    }).decisions[0].reason,
    'BRANCHLESS_REVIEWER_UNAUTHORIZED'
  );
  assert.equal(
    evaluateShadowPullRequestsForPolicy({
      policy: sfPolicy,
      mainHealth: makeMainHealth(),
      pullRequests: [makePr()],
      coverageByPr: makeBranchlessCov('cyrusjamula')
    }).decisions[0].reason,
    'BRANCHLESS_REVIEWER_UNAUTHORIZED'
  );
  assert.equal(
    evaluateShadowPullRequestsForPolicy({
      policy: sfPolicy,
      mainHealth: makeMainHealth(),
      pullRequests: [
        makePr({
          reviews: [
            ...makePr().reviews,
            {
              id: 201,
              reviewerLogin: 'cyrusjamula',
              reviewerIsBot: false,
              state: 'APPROVED',
              commitOid: OTHER_SHA,
              body: 'Stale approval on older commit'
            }
          ]
        })
      ],
      coverageByPr: makeBranchlessCov('cyrusjamula')
    }).decisions[0].reason,
    'BRANCHLESS_REVIEWER_UNAUTHORIZED'
  );
  assert.equal(
    evaluateShadowPullRequestsForPolicy({
      policy: sfPolicy,
      mainHealth: makeMainHealth(),
      pullRequests: [
        makePr({
          reviews: [
            ...makePr().reviews,
            {
              id: 202,
              reviewerLogin: 'unlisted-maintainer',
              reviewerIsBot: false,
              state: 'APPROVED',
              commitOid: COMMIT_SHA,
              body: 'Exact-head approval from reviewer absent from policy.reviewers'
            }
          ]
        })
      ],
      coverageByPr: makeBranchlessCov('unlisted-maintainer')
    }).decisions[0].reason,
    'BRANCHLESS_REVIEWER_UNAUTHORIZED'
  );

  // Accepts branchless justification when an independent allowlisted human ('cyrusjamula') actively APPROVED exact head
  const authorizedBranchlessShadow = evaluateShadowPullRequestsForPolicy({
    policy: sfPolicy,
    mainHealth: makeMainHealth(),
    pullRequests: [
      makePr({
        reviews: [
          ...makePr().reviews,
          {
            id: 203,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: COMMIT_SHA,
            body: 'Verified branchless constants inventory on exact head'
          }
        ]
      })
    ],
    coverageByPr: makeBranchlessCov('cyrusjamula')
  });
  assert.equal(authorizedBranchlessShadow.shadowEligibleCount, 1);

  // verifyCausalProvenanceChain intersects stage.authorizedReviewers with chain.policy.reviewers for reviewers,
  // normalizedReviews, and branchless justifications
  const restrictedPolicyChain = buildValidChain();
  restrictedPolicyChain.policy = {...sfPolicy, reviewers: ['approved-maintainer']};
  assert.equal(verifyCausalProvenanceChain(restrictedPolicyChain).code, 'UNAUTHORIZED_REVIEWER');

  const unapprovedNormalizedChain = buildValidChain();
  unapprovedNormalizedChain.policy = sfPolicy;
  unapprovedNormalizedChain.stages.independentReview.normalizedReviews = [
    {reviewer: 'copilot-pull-request-reviewer[bot]', head: COMMIT_SHA, state: 'COMMENTED'},
    {reviewer: 'senior-maintainer', head: COMMIT_SHA, state: 'APPROVED'}
  ];
  assert.equal(verifyCausalProvenanceChain(unapprovedNormalizedChain).code, 'REVIEW_NOT_ACCEPTABLE');

  const excludedBranchlessChain = buildValidChain();
  excludedBranchlessChain.policy = sfPolicy;
  excludedBranchlessChain.stages.exactHeadValidation.expectedComponents = ['engineering-factory.constants'];
  excludedBranchlessChain.stages.exactHeadValidation.coverageReports = [
    {component: 'engineering-factory.constants', head: COMMIT_SHA, lines: 50, lineTotal: 50, branches: 0, branchTotal: 0}
  ];
  excludedBranchlessChain.stages.exactHeadValidation.branchless = [
    {
      component: 'engineering-factory.constants',
      head: COMMIT_SHA,
      reviewedBy: 'senior-maintainer',
      reason: 'In stage.authorizedReviewers but excluded from chain.policy.reviewers'
    }
  ];
  excludedBranchlessChain.stages.exactHeadValidation.lines = 50;
  excludedBranchlessChain.stages.exactHeadValidation.lineTotal = 50;
  excludedBranchlessChain.stages.exactHeadValidation.branches = 0;
  excludedBranchlessChain.stages.exactHeadValidation.branchTotal = 0;
  assert.equal(verifyCausalProvenanceChain(excludedBranchlessChain).code, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');

  // Bot-suffix normalization blocks copilot-swe-agent vs copilot-swe-agent[bot] self-justification
  const botSuffixSelfBranchless = structuredClone(excludedBranchlessChain);
  botSuffixSelfBranchless.policy = {...sfPolicy, reviewers: ['copilot-pull-request-reviewer[bot]', 'copilot-swe-agent']};
  botSuffixSelfBranchless.stages.independentReview.authorizedReviewers = [
    'copilot-pull-request-reviewer[bot]',
    'copilot-swe-agent'
  ];
  botSuffixSelfBranchless.stages.exactHeadValidation.branchless[0].reviewedBy = 'copilot-swe-agent';
  assert.equal(verifyCausalProvenanceChain(botSuffixSelfBranchless).code, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');

  // Succeeds when branchless reviewer is independent and present in BOTH stage.authorizedReviewers and chain.policy.reviewers
  const allowedPolicyBranchlessChain = structuredClone(excludedBranchlessChain);
  allowedPolicyBranchlessChain.policy = {...sfPolicy, reviewers: ['copilot-pull-request-reviewer[bot]', 'senior-maintainer']};
  assert.equal(verifyCausalProvenanceChain(allowedPolicyBranchlessChain).code, 'PROVENANCE_CHAIN_VERIFIED');

  // Bot reviewer cannot justify branchless exemption in provenance chain even if allowlisted
  const botBranchlessChain = structuredClone(allowedPolicyBranchlessChain);
  botBranchlessChain.stages.exactHeadValidation.branchless[0].reviewedBy = 'copilot-pull-request-reviewer[bot]';
  assert.equal(verifyCausalProvenanceChain(botBranchlessChain).code, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');

  // Stale or self-authored APPROVED entry in normalizedReviews is rejected
  const staleNormalizedApproval = buildValidChain();
  staleNormalizedApproval.policy = sfPolicy;
  staleNormalizedApproval.stages.independentReview.authorizedReviewers = [
    'copilot-pull-request-reviewer[bot]',
    'cyrusjamula'
  ];
  staleNormalizedApproval.stages.independentReview.normalizedReviews = [
    {reviewer: 'copilot-pull-request-reviewer[bot]', head: COMMIT_SHA, state: 'COMMENTED'},
    {reviewer: 'cyrusjamula', head: COMMIT_SHA, state: 'APPROVED'}
  ];
  assert.equal(verifyCausalProvenanceChain(staleNormalizedApproval).code, 'REVIEW_NOT_ACCEPTABLE');

  // Distinct human and bot logins sharing a base name ('release-reviewer' vs 'release-reviewer[bot]') stay separate:
  // a later bot APPROVED never overwrites a human CHANGES_REQUESTED, and a PR authored by 'release-helper[bot]'
  // does not discard an allowlisted human 'release-helper' approval or branchless justification as self-review
  assert.equal(
    validateRepositoryGatePolicy({...baseCompact, reviewers: ['copilot-pull-request-reviewer', 'copilot-pull-request-reviewer[bot]']}).reason,
    'INVALID_REVIEWERS'
  );
  assert.equal(
    validateRepositoryGatePolicy({...baseCompact, reviewers: ['release-helper', 'release-helper[bot]']}).valid,
    true
  );

  const botCannotOverwriteHumanChangesRequested = evaluateShadowPullRequestsForPolicy({
    policy: {...sfPolicy, reviewers: ['cyrusjamula', 'release-reviewer', 'copilot-pull-request-reviewer[bot]']},
    mainHealth: makeMainHealth(),
    pullRequests: [
      makePr({
        reviews: [
          ...makePr().reviews,
          {
            id: 301,
            reviewerLogin: 'release-reviewer',
            reviewerIsBot: false,
            state: 'CHANGES_REQUESTED',
            commitOid: COMMIT_SHA,
            body: 'Blocking human review'
          },
          {
            id: 302,
            reviewerLogin: 'release-reviewer[bot]',
            reviewerIsBot: true,
            state: 'APPROVED',
            commitOid: COMMIT_SHA,
            body: 'Bot with same base name must not overwrite human decision'
          }
        ]
      })
    ],
    coverageByPr: makeCov()
  });
  assert.equal(botCannotOverwriteHumanChangesRequested.decisions[0].reason, 'CHANGES_REQUESTED');

  const botAuthorHumanSameBaseApproved = evaluateShadowPullRequestsForPolicy({
    policy: {...sfPolicy, reviewers: ['release-helper', 'copilot-pull-request-reviewer[bot]']},
    mainHealth: makeMainHealth(),
    pullRequests: [
      makePr({
        authorLogin: 'release-helper[bot]',
        authorIsBot: true,
        reviews: [
          {
            id: 303,
            reviewerLogin: 'release-helper',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: COMMIT_SHA,
            body: 'Distinct human reviewer with same base name as bot author'
          }
        ]
      })
    ],
    coverageByPr: makeBranchlessCov('release-helper')
  });
  assert.equal(botAuthorHumanSameBaseApproved.shadowEligibleCount, 1);

  const provenanceDistinctHumanFromBotAuthor = structuredClone(allowedPolicyBranchlessChain);
  provenanceDistinctHumanFromBotAuthor.policy = {
    ...sfPolicy,
    reviewers: ['release-helper', 'copilot-pull-request-reviewer[bot]']
  };
  provenanceDistinctHumanFromBotAuthor.stages.independentReview.authorIdentity = 'release-helper[bot]';
  provenanceDistinctHumanFromBotAuthor.stages.independentReview.reviewerIdentity = 'release-helper';
  provenanceDistinctHumanFromBotAuthor.stages.independentReview.reviewState = 'APPROVED';
  provenanceDistinctHumanFromBotAuthor.stages.independentReview.authorizedReviewers = [
    'release-helper',
    'copilot-pull-request-reviewer[bot]'
  ];
  provenanceDistinctHumanFromBotAuthor.stages.exactHeadValidation.branchless[0].reviewedBy = 'release-helper';
  assert.equal(verifyCausalProvenanceChain(provenanceDistinctHumanFromBotAuthor).code, 'PROVENANCE_CHAIN_VERIFIED');

  // Compact policies omitting reviewers preserve optional-allowlist behavior for ordinary reviews,
  // but reject non-empty branchless exemptions without a policy reviewer allowlist
  const compactMainHealth = makeMainHealth([{name: 'build', appId: GITHUB_ACTIONS_APP_ID}]);
  const compactPr = makePr({
    headRepositoryId: CONSUMER_REPO_ID,
    files: ['Spellbook/App.cs'],
    reviews: [
      {
        id: 304,
        reviewerLogin: 'independent-maintainer',
        reviewerIsBot: false,
        state: 'APPROVED',
        commitOid: COMMIT_SHA,
        body: 'Formal approval on exact head'
      }
    ],
    checkRuns: [
      {name: 'build', status: 'completed', conclusion: 'success', appId: GITHUB_ACTIONS_APP_ID, headSha: COMMIT_SHA},
      {name: 'CodeQL', status: 'completed', conclusion: 'success', appId: GITHUB_CODE_SCANNING_APP_ID, headSha: COMMIT_SHA}
    ]
  });
  assert.equal(
    evaluateShadowPullRequestsForPolicy({
      policy: baseCompact,
      mainHealth: compactMainHealth,
      pullRequests: [compactPr],
      coverageByPr: makeCov()
    }).shadowEligibleCount,
    1
  );
  assert.equal(
    evaluateShadowPullRequestsForPolicy({
      policy: baseCompact,
      mainHealth: compactMainHealth,
      pullRequests: [compactPr],
      coverageByPr: makeBranchlessCov('independent-maintainer')
    }).decisions[0].reason,
    'BRANCHLESS_REVIEWER_UNAUTHORIZED'
  );

  // Invalid inputs fail closed
  for (const badInput of [
    null,
    {policy: {bad: 1}, mainHealth: makeMainHealth(), pullRequests: []},
    {policy: sfPolicy, mainHealth: {bad: 1}, pullRequests: []},
    {policy: sfPolicy, mainHealth: makeMainHealth(), pullRequests: 'bad'},
    {policy: sfPolicy, mainHealth: makeMainHealth(), pullRequests: [makePr(), makePr()]},
    {policy: sfPolicy, mainHealth: makeMainHealth(), pullRequests: [], coverageByPr: 'bad'},
    {policy: sfPolicy, mainHealth: makeMainHealth(), pullRequests: [], coverageByPr: [{bad: 1}]}
  ]) {
    assert.equal(evaluateShadowPullRequestsForPolicy(badInput).valid, false);
  }
});

