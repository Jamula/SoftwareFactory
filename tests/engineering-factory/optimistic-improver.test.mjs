import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildAiCreditAndAutonomyScorecard} from '../../tools/engineering-factory/ai-credit-scorecard.mjs';
import {
  ALLOWED_TELEMETRY_CONSENT_CATEGORIES,
  BILLING_ATTRIBUTION_SCOPES,
  CONSUMER_RECEIPT_EVIDENCE_CLASSES,
  CONSUMER_TELEMETRY_CONSENT_SCHEMA_VERSION,
  CONSUMER_TELEMETRY_INPUT_LIMITS,
  CONSUMER_TELEMETRY_RECEIPT_SCHEMA_VERSION,
  GOVERNED_CONTRACT_DOMAINS,
  KAIZEN_COHORT_SOURCES,
  KAIZEN_EVIDENCE_MODES,
  KNOWN_ROLLBACK_REASONS,
  MILESTONE_FORECAST_STATES,
  MIN_COHORT_ACCEPTED_OUTCOMES,
  MIN_CROSS_CONSUMER_REPOSITORIES,
  OFFLINE_PROVENANCE_AUTHENTICATION,
  PROPOSAL_SCOPES,
  REQUIRED_GATE_PIPELINE,
  aggregateCrossConsumerFactoryLearning,
  buildAutomaticRevertCandidateSpec,
  evaluateKaizenCohortReadout,
  proposeOptimisticImprovements,
  queryCausalAuditTrail,
  verifyAndQuarantineConsumerReceipts,
  verifyCohortImprovementOrRollback,
  verifyConsumerTelemetryConsent
} from '../../tools/engineering-factory/optimistic-improver.mjs';
import {createExecutionReceipt} from '../../tools/engineering-factory/telemetry.mjs';

const SF_REPO_ID = 1471342715;
const FAMILYTREE_REPO_ID = 3333333333;

function buildSampleScorecard() {
  return buildAiCreditAndAutonomyScorecard({
    repositoryId: SF_REPO_ID,
    authorizedRepositoryIds: [SF_REPO_ID, FAMILYTREE_REPO_ID],
    cohort: 'm02-kaizen',
    sourceKind: 'verified-autonomous',
    fromMs: 1_000,
    toMs: 20_000,
    observedMs: 22_000,
    nowMs: 25_000,
    maxAgeMs: 10_000,
    records: [
      {
        id: 'act-1',
        issueNumber: 18,
        repositoryId: SF_REPO_ID,
        cohort: 'm02-kaizen',
        sourceKind: 'verified-autonomous',
        observedMs: 5_000,
        accepted: true,
        accounting: {
          status: 'verified',
          aiCredits: 80,
          incrementalBilledUsdCents: 0,
          cloudSandboxMinutes: 8,
          actionsRunnerMinutes: 5
        },
        ghAwQueueLatencyMs: 150_000,
        maf: {supersteps: 10, checkpointResumes: 1, innerRepairIterations: 3},
        audit: {fullProvenance: false, killSwitchTripped: false, violations: []}
      }
    ]
  });
}

function buildKnowledgeLanes() {
  return [
    {
      laneId: 'sf-velocity-lane',
      repositoryId: SF_REPO_ID,
      scope: 'factory-velocity',
      ownedPaths: ['tools/engineering-factory/stage-latency.mjs']
    },
    {
      laneId: 'sf-knowledge-lane',
      repositoryId: SF_REPO_ID,
      scope: 'knowledge-map',
      ownedPaths: ['tools/engineering-factory/ONBOARDING.txt']
    },
    {
      laneId: 'sf-governance-lane',
      repositoryId: SF_REPO_ID,
      scope: 'factory-velocity',
      contractDomain: 'workflow',
      ownedPaths: ['.github/workflows/ci.yml']
    },
    {
      laneId: 'sf-budget-lane',
      repositoryId: SF_REPO_ID,
      scope: 'factory-velocity',
      ownedPaths: ['tools/engineering-factory/budget.mjs']
    },
    {
      laneId: 'ft-product-lane',
      repositoryId: FAMILYTREE_REPO_ID,
      scope: 'enrolled-product',
      ownedPaths: ['src/tree/pedigree.ts', 'tests/tree/pedigree.test.ts']
    }
  ];
}

function buildBaselineCohort(overrides = {}) {
  return {
    repositoryId: SF_REPO_ID,
    cohortId: 'm02-small-comparable',
    sourceKind: 'verified-autonomous',
    complete: true,
    windowStartMs: 100_000,
    windowEndMs: 200_000,
    acceptedOutcomes: 6,
    coveredLines: 990,
    totalLines: 1000,
    coveredBranches: 485,
    totalBranches: 500,
    securityFindings: 0,
    mainFailures: 0,
    routineHumanInterventions: 0,
    reworkRateBps: 1400,
    aiCreditsTotal: 180,
    incrementalBilledUsdCents: 0,
    medianCycleTimeMs: 480_000,
    ...overrides
  };
}

function buildCandidateCohort(overrides = {}) {
  return buildBaselineCohort({
    windowStartMs: 200_000,
    windowEndMs: 300_000,
    ...overrides
  });
}

test('proposeOptimisticImprovements generates isolated non-overlapping proposals across SoftwareFactory and enrolled products with human-approval gating', () => {
  assert.deepEqual(REQUIRED_GATE_PIPELINE, [
    'ci-98-95',
    'codeql',
    'independent-review',
    'squash-merge-queue'
  ]);
  assert.deepEqual(PROPOSAL_SCOPES, ['factory-velocity', 'knowledge-map', 'enrolled-product']);
  assert.equal(GOVERNED_CONTRACT_DOMAINS.includes('budget'), true);
  assert.equal(MIN_COHORT_ACCEPTED_OUTCOMES, 5);

  const scorecard = buildSampleScorecard();
  const result = proposeOptimisticImprovements({
    scorecard,
    knowledgeLanes: buildKnowledgeLanes(),
    failureTaxonomy: [
      {
        id: 'noise-singleton',
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'ft-product-lane',
        failureClass: 'minor-lint',
        occurrences: 1,
        baselineRateBps: 500,
        targetRateBps: 100,
        targetPaths: ['src/tree/pedigree.ts']
      },
      {
        id: 'workflow-lock-drift',
        repositoryId: SF_REPO_ID,
        laneId: 'sf-governance-lane',
        failureClass: 'workflow-lock',
        occurrences: 4,
        baselineRateBps: 1200,
        targetRateBps: 0,
        targetPaths: ['.github/workflows/ci.yml']
      },
      {
        id: 'overlapping-velocity-failure',
        repositoryId: SF_REPO_ID,
        laneId: 'sf-velocity-lane',
        failureClass: 'queue-stall',
        occurrences: 3,
        baselineRateBps: 900,
        targetRateBps: 200,
        targetPaths: ['tools/engineering-factory/stage-latency.mjs']
      }
    ],
    feedbackItems: [
      {
        id: 'ft-ux-latency',
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'ft-product-lane',
        source: 'product',
        metricName: 'pedigreeRenderP95Ms',
        baselineValue: 220,
        targetValue: 90,
        targetPaths: ['src/tree/pedigree.ts']
      },
      {
        id: 'sf-budget-guard',
        repositoryId: SF_REPO_ID,
        laneId: 'sf-budget-lane',
        source: 'operator',
        metricName: 'admissionCheckCoveragePct',
        baselineValue: 95,
        targetValue: 100,
        targetPaths: ['tools/engineering-factory/budget.mjs']
      }
    ],
    maxProposals: 4
  });

  assert.equal(result.valid, true);
  assert.equal(result.shadow, true);
  assert.equal(result.directMainMutation, false);
  assert.equal(result.autoPolicyMutation, false);
  assert.deepEqual(result.gatePipelineRequired, REQUIRED_GATE_PIPELINE);
  assert.equal(result.proposals.length, 4);

  // Check scopes span factory-velocity, knowledge-map, and enrolled-product (or budget cap deferred if >4)
  for (const p of result.proposals) {
    assert.equal(p.directMainMutation, false);
    assert.equal(p.autoPolicyMutation, false);
    assert.deepEqual(p.gatePipelineRequired, REQUIRED_GATE_PIPELINE);
    assert.equal(p.targetHypothesis.minComparableOutcomes, 5);
  }

  // Budget and workflow proposals require human approval; standard lanes do not
  const budgetProposal = result.proposals.find(p => p.laneId === 'sf-budget-lane');
  assert.equal(budgetProposal.requiresHumanApproval, true);
  assert.equal(budgetProposal.targetHypothesis.expectedDirection, 'increase');

  const workflowProposal = result.proposals.find(p => p.laneId === 'sf-governance-lane');
  assert.equal(workflowProposal.requiresHumanApproval, true);

  const standardVelocity = result.proposals.find(p => p.laneId === 'sf-velocity-lane');
  assert.equal(standardVelocity.requiresHumanApproval, false);
  assert.equal(standardVelocity.targetHypothesis.expectedDirection, 'increase'); // provenanceCompletenessPct 0 -> 100

  // Overlapping proposals on sf-velocity-lane and sf-knowledge-lane were deferred, plus maxProposals cap
  assert.equal(
    result.deferredByOverlap.some(d => d.reason === 'NON_OVERLAPPING_LANE_CONFLICT'),
    true
  );
  assert.equal(
    result.deferredByOverlap.some(d => d.reason === 'PROPOSAL_BUDGET_REACHED'),
    true
  );

  // Without maxProposals cap, enrolled-product proposal is included cleanly with requiresHumanApproval: false
  const uncapped = proposeOptimisticImprovements({
    scorecard,
    knowledgeLanes: buildKnowledgeLanes(),
    failureTaxonomy: [],
    feedbackItems: [
      {
        id: 'ft-ux-latency',
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'ft-product-lane',
        source: 'product',
        metricName: 'pedigreeRenderP95Ms',
        baselineValue: 220,
        targetValue: 90,
        targetPaths: ['src/tree/pedigree.ts']
      }
    ]
  });
  const enrolled = uncapped.proposals.find(p => p.scope === 'enrolled-product');
  assert.ok(enrolled);
  assert.equal(enrolled.requiresHumanApproval, false);
  assert.equal(enrolled.targetHypothesis.expectedDirection, 'decrease');

  // Directory-level lane containing governed/protected descendants (e.g. tools/engineering-factory) requires human approval
  const broadDirectoryProposal = proposeOptimisticImprovements({
    scorecard,
    knowledgeLanes: [
      {
        laneId: 'broad-factory-dir',
        repositoryId: SF_REPO_ID,
        scope: 'factory-velocity',
        ownedPaths: ['tools/engineering-factory']
      }
    ],
    failureTaxonomy: [],
    feedbackItems: []
  });
  assert.equal(broadDirectoryProposal.valid, true);
  assert.equal(broadDirectoryProposal.proposals[0].requiresHumanApproval, true);

  // Proposal targeting security-named path or optimistic-improver.mjs itself also sets requiresHumanApproval: true
  const improverSelfProposal = proposeOptimisticImprovements({
    scorecard: {...scorecard, bottlenecks: []},
    knowledgeLanes: [
      {
        laneId: 'sf-improver-self',
        repositoryId: SF_REPO_ID,
        scope: 'factory-velocity',
        ownedPaths: ['tools/engineering-factory/optimistic-improver.mjs']
      }
    ],
    failureTaxonomy: [],
    feedbackItems: [
      {
        id: 'improver-tune',
        repositoryId: SF_REPO_ID,
        laneId: 'sf-improver-self',
        source: 'operator',
        metricName: 'proposalEvalMs',
        baselineValue: 20,
        targetValue: 10,
        targetPaths: ['tools/engineering-factory/optimistic-improver.mjs']
      }
    ]
  });
  assert.equal(improverSelfProposal.proposals[0].requiresHumanApproval, true);

  const protectedPathsProposal = proposeOptimisticImprovements({
    scorecard: {...scorecard, bottlenecks: []},
    knowledgeLanes: [
      {
        laneId: 'sf-protected-paths',
        repositoryId: SF_REPO_ID,
        scope: 'factory-velocity',
        ownedPaths: ['tools/engineering-factory/protected-paths.mjs']
      }
    ],
    failureTaxonomy: [],
    feedbackItems: [
      {
        id: 'protected-paths-tune',
        repositoryId: SF_REPO_ID,
        laneId: 'sf-protected-paths',
        source: 'operator',
        metricName: 'classificationMs',
        baselineValue: 10,
        targetValue: 5,
        targetPaths: ['tools/engineering-factory/protected-paths.mjs']
      }
    ]
  });
  assert.equal(protectedPathsProposal.proposals[0].requiresHumanApproval, true);

  const secPathProposal = proposeOptimisticImprovements({
    scorecard: {...scorecard, bottlenecks: []},
    knowledgeLanes: [
      {
        laneId: 'consumer-sec',
        repositoryId: FAMILYTREE_REPO_ID,
        scope: 'enrolled-product',
        ownedPaths: ['src/security/auth.ts']
      }
    ],
    failureTaxonomy: [],
    feedbackItems: [
      {
        id: 'sec-tighten',
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'consumer-sec',
        source: 'operator',
        metricName: 'authCheckMs',
        baselineValue: 50,
        targetValue: 25,
        targetPaths: ['src/security/auth.ts']
      }
    ]
  });
  assert.equal(secPathProposal.proposals[0].requiresHumanApproval, true);
});

test('proposeOptimisticImprovements rejects historical-proxy scorecards, out-of-lane targets, proxies, and malformed inputs', () => {
  const validScorecard = buildSampleScorecard();
  const lanes = buildKnowledgeLanes();

  assert.equal(proposeOptimisticImprovements(null).reason, 'INVALID_IMPROVEMENT_INPUT');
  assert.equal(
    proposeOptimisticImprovements(new Proxy({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: lanes
    }, {})).reason,
    'INVALID_IMPROVEMENT_INPUT'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: lanes,
      maxProposals: 0
    }).reason,
    'INVALID_IMPROVEMENT_INPUT'
  );

  // Historical-proxy scorecard cannot drive autonomous improvement proposals
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: {valid: true, sourceKind: 'historical-proxy', repositoryId: SF_REPO_ID, bottlenecks: []},
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'UNVERIFIED_SCORECARD_SOURCE'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: {},
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'INVALID_SCORECARD'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: {valid: true, sourceKind: 'verified-autonomous', repositoryId: 0, bottlenecks: []},
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'INVALID_SCORECARD'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: {valid: true, sourceKind: 'verified-autonomous', repositoryId: SF_REPO_ID, bottlenecks: [{}]},
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'INVALID_SCORECARD_BOTTLENECK'
  );

  // Tie-breaking by proposalId and cross-lane parent/child path overlap detection
  const overlapCheck = proposeOptimisticImprovements({
    scorecard: {...validScorecard, bottlenecks: []},
    failureTaxonomy: [],
    feedbackItems: [
      {
        id: 'b-item',
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'parent-lane',
        source: 'product',
        metricName: 'm1',
        baselineValue: 20,
        targetValue: 10,
        targetPaths: ['src/tree']
      },
      {
        id: 'a-item',
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'child-lane',
        source: 'product',
        metricName: 'm2',
        baselineValue: 20,
        targetValue: 10,
        targetPaths: ['src/tree/pedigree.ts']
      }
    ],
    knowledgeLanes: [
      {laneId: 'parent-lane', repositoryId: FAMILYTREE_REPO_ID, scope: 'enrolled-product', ownedPaths: ['src/tree']},
      {laneId: 'child-lane', repositoryId: FAMILYTREE_REPO_ID, scope: 'enrolled-product', ownedPaths: ['src/tree/pedigree.ts']}
    ]
  });
  assert.equal(overlapCheck.proposals.length, 1);
  assert.equal(overlapCheck.proposals[0].proposalId, `feedback:${FAMILYTREE_REPO_ID}:a-item`);
  assert.equal(overlapCheck.deferredByOverlap[0].proposalId, `feedback:${FAMILYTREE_REPO_ID}:b-item`);
  assert.equal(overlapCheck.deferredByOverlap[0].reason, 'NON_OVERLAPPING_LANE_CONFLICT');

  // Invalid / duplicate knowledge lanes
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: [{laneId: 'bad', repositoryId: SF_REPO_ID, scope: 'factory-velocity', ownedPaths: ['../bad']}]
    }).reason,
    'INVALID_KNOWLEDGE_LANE'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: [{...lanes[0], contractDomain: 'bogus'}]
    }).reason,
    'INVALID_KNOWLEDGE_LANE'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [],
      knowledgeLanes: [lanes[0], lanes[0]]
    }).reason,
    'DUPLICATE_KNOWLEDGE_LANE'
  );

  // Failure taxonomy validation: invalid item, duplicate, unknown lane, out-of-lane target
  const validFailure = {
    id: 'f-1',
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    failureClass: 'ci-timeout',
    occurrences: 2,
    baselineRateBps: 500,
    targetRateBps: 100,
    targetPaths: ['tools/engineering-factory/stage-latency.mjs']
  };
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [{...validFailure, targetRateBps: 600}],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'INVALID_FAILURE_TAXONOMY_ITEM'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [validFailure, validFailure],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'DUPLICATE_FAILURE_ITEM'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [{...validFailure, laneId: 'missing-lane'}],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'UNKNOWN_PROPOSAL_LANE'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [{...validFailure, targetPaths: ['tools/engineering-factory/unowned.mjs']}],
      feedbackItems: [],
      knowledgeLanes: lanes
    }).reason,
    'OUT_OF_LANE_PROPOSAL_TARGET'
  );

  // Feedback validation: invalid item, duplicate, unknown lane, out-of-lane target, missing matching lane for bottleneck
  const validFeedback = {
    id: 'fb-1',
    repositoryId: FAMILYTREE_REPO_ID,
    laneId: 'ft-product-lane',
    source: 'operator',
    metricName: 'renderMs',
    baselineValue: 100,
    targetValue: 50,
    targetPaths: ['src/tree/pedigree.ts'],
    touchesContract: true
  };
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [{...validFeedback, targetValue: 100}],
      knowledgeLanes: lanes
    }).reason,
    'INVALID_FEEDBACK_ITEM'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [validFeedback, validFeedback],
      knowledgeLanes: lanes
    }).reason,
    'DUPLICATE_FEEDBACK_ITEM'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [{...validFeedback, laneId: 'missing'}],
      knowledgeLanes: lanes
    }).reason,
    'UNKNOWN_PROPOSAL_LANE'
  );
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validScorecard,
      failureTaxonomy: [],
      feedbackItems: [{...validFeedback, targetPaths: ['src/other.ts']}],
      knowledgeLanes: lanes
    }).reason,
    'OUT_OF_LANE_PROPOSAL_TARGET'
  );

  // Bottleneck with no matching repo lane is safely skipped while feedback with touchesContract sets requiresHumanApproval
  const consumerOnlyLanes = [lanes[4]];
  const fbRes = proposeOptimisticImprovements({
    scorecard: validScorecard,
    failureTaxonomy: [],
    feedbackItems: [validFeedback],
    knowledgeLanes: consumerOnlyLanes
  });
  assert.equal(fbRes.valid, true);
  assert.equal(fbRes.proposals.length, 1);
  assert.equal(fbRes.proposals[0].requiresHumanApproval, true);
});

test('verifyCohortImprovementOrRollback enforces >=5 comparable outcomes and triggers deterministic rollback on any regression', () => {
  const before = buildBaselineCohort();

  // < 5 outcomes in beforeCohort or afterCohort -> INSUFFICIENT_COHORT, cohortComplete: false
  const shortBefore = verifyCohortImprovementOrRollback({
    beforeCohort: buildBaselineCohort({acceptedOutcomes: 4}),
    afterCohort: buildCandidateCohort({acceptedOutcomes: 6, medianCycleTimeMs: 300_000})
  });
  assert.equal(shortBefore.status, 'INSUFFICIENT_COHORT');
  assert.equal(shortBefore.cohortComplete, false);
  assert.equal(shortBefore.verifiedImprovement, false);
  assert.equal(shortBefore.rollbackRequired, false);

  const shortAfter = verifyCohortImprovementOrRollback({
    beforeCohort: before,
    afterCohort: buildCandidateCohort({acceptedOutcomes: 3, medianCycleTimeMs: 300_000})
  });
  assert.equal(shortAfter.status, 'INSUFFICIENT_COHORT');
  assert.equal(shortAfter.cohortComplete, false);

  // Verified improvement when >= 5 outcomes and cycle time / rework / AI credits improve without regressions
  const improved = verifyCohortImprovementOrRollback({
    beforeCohort: before,
    afterCohort: buildCandidateCohort({
      acceptedOutcomes: 6,
      medianCycleTimeMs: 320_000,
      reworkRateBps: 900,
      aiCreditsTotal: 150
    })
  });
  assert.equal(improved.status, 'VERIFIED_IMPROVEMENT');
  assert.equal(improved.cohortComplete, true);
  assert.equal(improved.verifiedImprovement, true);
  assert.equal(improved.rollbackRequired, false);
  assert.deepEqual(improved.rollbackReasons, []);

  // Improvement by AI credits alone when cycle time and rework are flat
  const creditOnlyImproved = verifyCohortImprovementOrRollback({
    beforeCohort: before,
    afterCohort: buildCandidateCohort({aiCreditsTotal: 150})
  });
  assert.equal(creditOnlyImproved.status, 'VERIFIED_IMPROVEMENT');

  // Improvement by rework alone when cycle time is flat
  const reworkOnlyImproved = verifyCohortImprovementOrRollback({
    beforeCohort: before,
    afterCohort: buildCandidateCohort({reworkRateBps: 1000})
  });
  assert.equal(reworkOnlyImproved.status, 'VERIFIED_IMPROVEMENT');

  // Neutral / identical cohorts -> NO_MATERIAL_GAIN (no premature claim, no rollback)
  const neutral = verifyCohortImprovementOrRollback({
    beforeCohort: before,
    afterCohort: buildCandidateCohort()
  });
  assert.equal(neutral.status, 'NO_MATERIAL_GAIN');
  assert.equal(neutral.verifiedImprovement, false);
  assert.equal(neutral.rollbackRequired, false);

  // Deterministic rollback checks across floor violations, relative coverage regressions (e.g. 99% -> 98.5%), and safety/cost/rework
  const rollbackCases = [
    {
      after: buildCandidateCohort({coveredLines: 970}), // 97% < 98% SoftwareFactory floor
      reason: 'COVERAGE_BELOW_THRESHOLD'
    },
    {
      after: buildCandidateCohort({coveredBranches: 470}), // 94% < 95% SoftwareFactory floor
      reason: 'COVERAGE_BELOW_THRESHOLD'
    },
    {
      after: buildCandidateCohort({coveredLines: 985, medianCycleTimeMs: 300_000}), // 98.5% >= 98% floor, but regressed from 99.0%!
      reason: 'COVERAGE_REGRESSED'
    },
    {
      after: buildCandidateCohort({coveredBranches: 480, medianCycleTimeMs: 300_000}), // 96.0% >= 95% floor, but regressed from 97.0%!
      reason: 'COVERAGE_REGRESSED'
    },
    {
      after: buildCandidateCohort({securityFindings: 1}),
      reason: 'SECURITY_FINDINGS_DETECTED'
    },
    {
      after: buildCandidateCohort({mainFailures: 1}),
      reason: 'MAIN_HEALTH_FAILURE'
    },
    {
      after: buildCandidateCohort({routineHumanInterventions: 1}),
      reason: 'HUMAN_INTERVENTION_REGRESSED'
    },
    {
      after: buildCandidateCohort({reworkRateBps: 1650}),
      policy: {maxReworkRegressionBps: 200},
      reason: 'REWORK_RATE_REGRESSED'
    },
    {
      after: buildCandidateCohort({reworkRateBps: 12_000}), // >100% repair-iterations-per-superstep triggers rollback, not INVALID_COHORT_EVIDENCE
      reason: 'REWORK_RATE_REGRESSED'
    },
    {
      after: buildCandidateCohort({aiCreditsTotal: 210}),
      reason: 'AI_CREDIT_COST_REGRESSION'
    },
    {
      after: buildCandidateCohort({incrementalBilledUsdCents: 1}),
      reason: 'AI_CREDIT_COST_REGRESSION'
    }
  ];

  for (const rc of rollbackCases) {
    const res = verifyCohortImprovementOrRollback({
      beforeCohort: before,
      afterCohort: rc.after,
      ...(rc.policy ? {policy: rc.policy} : {})
    });
    assert.equal(res.status, 'ROLLBACK_REQUIRED');
    assert.equal(res.rollbackRequired, true);
    assert.equal(res.verifiedImprovement, false);
    assert.equal(res.rollbackReasons.includes(rc.reason), true);
  }

  // Absolute human-intervention increase (1/5 -> 2/10, equal 0.2 rate) AND per-outcome rate increase (2/10 -> 2/5, equal count) both trigger rollback
  const absInterventionIncrease = verifyCohortImprovementOrRollback({
    beforeCohort: buildBaselineCohort({acceptedOutcomes: 5, routineHumanInterventions: 1}),
    afterCohort: buildCandidateCohort({acceptedOutcomes: 10, routineHumanInterventions: 2, medianCycleTimeMs: 300_000})
  });
  assert.equal(absInterventionIncrease.status, 'ROLLBACK_REQUIRED');
  assert.equal(absInterventionIncrease.rollbackRequired, true);
  assert.equal(absInterventionIncrease.rollbackReasons.includes('HUMAN_INTERVENTION_REGRESSED'), true);

  const rateInterventionIncrease = verifyCohortImprovementOrRollback({
    beforeCohort: buildBaselineCohort({acceptedOutcomes: 10, routineHumanInterventions: 2}),
    afterCohort: buildCandidateCohort({acceptedOutcomes: 5, routineHumanInterventions: 2, medianCycleTimeMs: 300_000})
  });
  assert.equal(rateInterventionIncrease.status, 'ROLLBACK_REQUIRED');
  assert.equal(rateInterventionIncrease.rollbackRequired, true);
  assert.equal(rateInterventionIncrease.rollbackReasons.includes('HUMAN_INTERVENTION_REGRESSED'), true);

  // Stricter consumer policy (e.g. Spellbook 97% line / 92% branch) preserved and enforced without regression
  const consumerPass = verifyCohortImprovementOrRollback({
    beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 975, coveredBranches: 465}),
    afterCohort: buildCandidateCohort({
      repositoryId: FAMILYTREE_REPO_ID,
      coveredLines: 980,
      coveredBranches: 468,
      medianCycleTimeMs: 400_000
    }),
    policy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92}
  });
  assert.equal(consumerPass.status, 'VERIFIED_IMPROVEMENT');

  const consumerDrop = verifyCohortImprovementOrRollback({
    beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 975, coveredBranches: 465}),
    afterCohort: buildCandidateCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 965, coveredBranches: 465}),
    policy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92}
  });
  assert.equal(consumerDrop.status, 'ROLLBACK_REQUIRED');
  assert.deepEqual(consumerDrop.rollbackReasons, ['COVERAGE_BELOW_THRESHOLD', 'COVERAGE_REGRESSED']);

  // Consumer default floors (95/90) when minLinePercent / minBranchPercent omitted and coverage does not regress
  const consumerDefaults = verifyCohortImprovementOrRollback({
    beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 955, coveredBranches: 455}),
    afterCohort: buildCandidateCohort({
      repositoryId: FAMILYTREE_REPO_ID,
      coveredLines: 960,
      coveredBranches: 460,
      medianCycleTimeMs: 420_000
    }),
    policy: {profile: 'consumer'}
  });
  assert.equal(consumerDefaults.status, 'VERIFIED_IMPROVEMENT');

  // Invalid inputs, proxies, mismatched repos/cohorts, overlapping/unequal windows, incomplete or weakened SF policy fail closed
  const candidate = buildCandidateCohort();
  for (const invalid of [
    null,
    new Proxy({beforeCohort: before, afterCohort: candidate}, {}),
    {beforeCohort: before, afterCohort: {...candidate, repositoryId: FAMILYTREE_REPO_ID}},
    {beforeCohort: before, afterCohort: {...candidate, cohortId: 'different-cohort'}},
    {beforeCohort: before, afterCohort: {...candidate, sourceKind: 'historical-proxy'}},
    {beforeCohort: before, afterCohort: {...candidate, complete: false}},
    {beforeCohort: before, afterCohort: {...candidate, windowStartMs: 150_000, windowEndMs: 250_000}}, // overlapping window
    {beforeCohort: before, afterCohort: {...candidate, windowStartMs: 200_000, windowEndMs: 350_000}}, // unequal duration
    {beforeCohort: buildBaselineCohort({coveredLines: 960}), afterCohort: candidate}, // baseline below threshold
    {beforeCohort: before, afterCohort: candidate, policy: null},
    {beforeCohort: before, afterCohort: candidate, policy: {profile: 'invalid'}},
    {beforeCohort: before, afterCohort: candidate, policy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92}}, // SF repo cannot use consumer profile
    {beforeCohort: before, afterCohort: candidate, policy: {minLinePercent: 90}}
  ]) {
    const res = verifyCohortImprovementOrRollback(invalid);
    assert.equal(res.valid, false);
    assert.equal(res.status, 'INVALID_COHORT_EVIDENCE');
  }

  // Non-enumerable and sparse/proxy inner checks
  const nonEnumCohort = {...before};
  Object.defineProperty(nonEnumCohort, 'acceptedOutcomes', {value: 6, enumerable: false});
  assert.equal(
    verifyCohortImprovementOrRollback({beforeCohort: nonEnumCohort, afterCohort: before}).status,
    'INVALID_COHORT_EVIDENCE'
  );

  const validSc = buildSampleScorecard();
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validSc,
      failureTaxonomy: new Proxy([], {}),
      feedbackItems: [],
      knowledgeLanes: buildKnowledgeLanes()
    }).valid,
    false
  );
  const sparseFeedback = new Array(1);
  assert.equal(
    proposeOptimisticImprovements({
      scorecard: validSc,
      failureTaxonomy: [],
      feedbackItems: sparseFeedback,
      knowledgeLanes: buildKnowledgeLanes()
    }).valid,
    false
  );
});

function spanHex(index) {
  return index.toString(16).padStart(16, '0');
}

function buildAuditChain({
  traceSeed = 'a',
  commitSeed = '1',
  squashSeed = '2',
  deliveryId = 'delivery-100',
  repositoryId = SF_REPO_ID,
  startedAtMs = 1_000,
  completedAtMs = 1_900,
  consumerPolicy = false,
  extra = {}
} = {}) {
  const traceId = traceSeed.repeat(32).slice(0, 32);
  const commitSha = commitSeed.repeat(40).slice(0, 40);
  const squashCommitSha = squashSeed.repeat(40).slice(0, 40);
  const lockSha256 = 'f'.repeat(64);
  const isConsumer = repositoryId !== SF_REPO_ID || consumerPolicy;

  return {
    stages: {
      eventDelivery: {
        traceparent: `00-${traceId}-${spanHex(1)}-01`,
        parentSpanId: null,
        deliveryId,
        repositoryId,
        observedMs: startedAtMs
      },
      ghAwLock: {
        traceparent: `00-${traceId}-${spanHex(2)}-01`,
        parentSpanId: spanHex(1),
        lockSha256,
        observedMs: startedAtMs + 10
      },
      casLease: {
        traceparent: `00-${traceId}-${spanHex(3)}-01`,
        parentSpanId: spanHex(2),
        leaseGeneration: 2,
        laneId: isConsumer ? 'ft-product-lane' : 'sf-velocity-lane',
        ownedPaths: isConsumer
          ? ['src/tree/pedigree.ts']
          : ['tools/engineering-factory/stage-latency.mjs'],
        observedMs: startedAtMs + 20
      },
      missionControlTask: {
        traceparent: `00-${traceId}-${spanHex(4)}-01`,
        parentSpanId: spanHex(3),
        taskId: '550e8400-e29b-41d4-a716-446655440000',
        sessionId: 'mc-session-137',
        observedMs: startedAtMs + 30
      },
      candidateCommit: {
        traceparent: `00-${traceId}-${spanHex(5)}-01`,
        parentSpanId: spanHex(4),
        commitSha,
        signed: true,
        touchedPaths: isConsumer
          ? ['src/tree/pedigree.ts']
          : ['tools/engineering-factory/stage-latency.mjs'],
        observedMs: startedAtMs + 40
      },
      exactHeadValidation: {
        traceparent: `00-${traceId}-${spanHex(6)}-01`,
        parentSpanId: spanHex(5),
        headSha: commitSha,
        ciReceiptId: 'ci-rcpt-137',
        codeqlReceiptId: 'codeql-rcpt-137',
        coverageReceiptId: 'cov-rcpt-137',
        expectedComponents: [isConsumer ? 'consumer.pedigree' : 'engineering-factory.stage-latency'],
        coverageReports: [
          {
            component: isConsumer ? 'consumer.pedigree' : 'engineering-factory.stage-latency',
            head: commitSha,
            lines: isConsumer ? 97 : 99,
            lineTotal: 100,
            branches: isConsumer ? 92 : 96,
            branchTotal: 100
          }
        ],
        lines: isConsumer ? 97 : 99,
        lineTotal: 100,
        branches: isConsumer ? 92 : 96,
        branchTotal: 100,
        observedMs: startedAtMs + 50
      },
      independentReview: {
        traceparent: `00-${traceId}-${spanHex(7)}-01`,
        parentSpanId: spanHex(6),
        reviewId: 'review-137',
        reviewedHeadSha: commitSha,
        reviewerIdentity: isConsumer ? 'senior-maintainer' : 'copilot-pull-request-reviewer[bot]',
        authorIdentity: 'cyrusjamula',
        implementationAgentIdentity: 'copilot-swe-agent[bot]',
        authorizedReviewers: ['copilot-pull-request-reviewer[bot]', 'senior-maintainer'],
        reviewState: isConsumer ? 'APPROVED' : 'COMMENTED',
        reviewHistoryComplete: true,
        outstandingChangesRequested: 0,
        unresolvedThreads: 0,
        summaryFindingsResolved: true,
        observedMs: startedAtMs + 60
      },
      mergeQueueSquash: {
        traceparent: `00-${traceId}-${spanHex(8)}-01`,
        parentSpanId: spanHex(7),
        expectedHeadSha: commitSha,
        squashCommitSha,
        observedMs: startedAtMs + 70
      },
      verifiedMain: {
        traceparent: `00-${traceId}-${spanHex(9)}-01`,
        parentSpanId: spanHex(8),
        mainCommitSha: squashCommitSha,
        mainHealthy: true,
        receiptId: 'main-rcpt-137',
        observedMs: completedAtMs
      }
    },
    ...(isConsumer
      ? {coveragePolicy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92}}
      : {}),
    ...extra
  };
}

function buildSampleCircuitBreaker(repositoryId = SF_REPO_ID, overrides = {}) {
  return {
    repositoryId,
    ownedPaths: ['tools/engineering-factory/stage-latency.mjs'],
    touchedPaths: ['tools/engineering-factory/stage-latency.mjs'],
    attempt: 1,
    maxRetries: 2,
    runAiCredits: 10,
    maxRunAiCredits: 50,
    burnRateBps: 500,
    maxBurnSpikeBps: 2500,
    incrementalBilledUsdCents: 0,
    safeOutputsThreatDetected: false,
    accountingVerified: true,
    ...overrides
  };
}

test('queryCausalAuditTrail enforces repository isolation, deterministic ordering, 9-link lineage verification, and all filter keys', () => {
  const sfChainLate = buildAuditChain({
    traceSeed: 'c',
    commitSeed: '5',
    squashSeed: '6',
    deliveryId: 'delivery-batch-1',
    startedAtMs: 2_000,
    completedAtMs: 3_000,
    extra: {
      issueNumber: 137,
      pullNumber: 142,
      violations: ['AI_CREDIT_ANOMALY'],
      circuitBreaker: buildSampleCircuitBreaker(SF_REPO_ID, {runAiCredits: 75})
    }
  });
  const sfChainEarlyB = buildAuditChain({
    traceSeed: 'b',
    commitSeed: '3',
    squashSeed: '4',
    deliveryId: 'delivery-batch-1',
    startedAtMs: 1_000,
    completedAtMs: 2_000,
    extra: {
      issueNumber: 137,
      pullNumber: 141
    }
  });
  const sfChainEarlyTieStart = buildAuditChain({
    traceSeed: 'a',
    commitSeed: '7',
    squashSeed: '8',
    deliveryId: 'delivery-solo',
    startedAtMs: 1_000,
    completedAtMs: 2_000,
    extra: {
      circuitBreaker: buildSampleCircuitBreaker(SF_REPO_ID, {attempt: 4, maxRetries: 2})
    }
  });
  const sfChainLaterStartSameComplete = buildAuditChain({
    traceSeed: 'd',
    commitSeed: '9',
    squashSeed: 'a',
    deliveryId: 'delivery-solo-2',
    startedAtMs: 1_100,
    completedAtMs: 2_000
  });
  // Consumer repository shares issueNumber: 137 and pullNumber: 141 — must remain strictly isolated!
  const ftChain = buildAuditChain({
    traceSeed: 'e',
    commitSeed: 'b',
    squashSeed: 'c',
    deliveryId: 'delivery-batch-1',
    repositoryId: FAMILYTREE_REPO_ID,
    startedAtMs: 1_200,
    completedAtMs: 1_800,
    extra: {
      issueNumber: 137,
      pullNumber: 141,
      violations: ['AI_CREDIT_ANOMALY']
    }
  });

  const index = [sfChainLate, ftChain, sfChainLaterStartSameComplete, sfChainEarlyB, sfChainEarlyTieStart];

  // Repository-wide query isolates SF_REPO_ID and sorts deterministically by completedAtMs, startedAtMs, traceId
  const allSf = queryCausalAuditTrail(index, {repositoryId: SF_REPO_ID});
  assert.equal(allSf.valid, true);
  assert.equal(allSf.shadow, true);
  assert.equal(allSf.liveMutation, false);
  assert.equal(allSf.readOnly, true);
  assert.equal(allSf.repositoryId, SF_REPO_ID);
  assert.equal(allSf.totalRepositoryChains, 4);
  assert.equal(allSf.isolatedOutCount, 1);
  assert.equal(allSf.matchCount, 4);
  assert.deepEqual(
    allSf.records.map(r => r.traceId),
    ['a'.repeat(32), 'b'.repeat(32), 'd'.repeat(32), 'c'.repeat(32)]
  );
  for (const rec of allSf.records) {
    assert.equal(rec.repositoryId, SF_REPO_ID);
    assert.equal(rec.lineageVerified, true);
    assert.equal(rec.verifiedStageCount, 9);
    assert.equal(rec.provenanceCode, 'PROVENANCE_CHAIN_VERIFIED');
    assert.equal(Object.isFrozen(rec), true);
    assert.equal(Object.isFrozen(rec.ownedPaths), true);
    assert.equal(Object.isFrozen(rec.touchedPaths), true);
    if (rec.violations !== null) {
      assert.equal(Object.isFrozen(rec.violations), true);
    }
  }

  // Consumer repo query isolates FAMILYTREE_REPO_ID only (and forked/shared commitSha or JSON-safe semantic errors in other repos cannot DoS consumer query)
  const sfForkSharingCommit = buildAuditChain({
    traceSeed: '9',
    commitSeed: 'b',
    squashSeed: 'd',
    repositoryId: SF_REPO_ID,
    extra: {
      issueNumber: 0,
      violations: ['UNKNOWN_FOREIGN_CODE']
    }
  });
  const allFt = queryCausalAuditTrail([...index, sfForkSharingCommit], {repositoryId: FAMILYTREE_REPO_ID});
  assert.equal(allFt.valid, true);
  assert.equal(allFt.totalRepositoryChains, 1);
  assert.equal(allFt.isolatedOutCount, 5);
  assert.equal(allFt.matchCount, 1);
  assert.equal(allFt.records[0].repositoryId, FAMILYTREE_REPO_ID);
  assert.equal(allFt.records[0].pullNumber, 141);

  // Individual lookups across every supported filter field
  const byTrace = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    traceId: 'b'.repeat(32)
  });
  assert.equal(byTrace.matchCount, 1);
  assert.equal(byTrace.records[0].pullNumber, 141);

  const byDelivery = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    deliveryId: 'delivery-batch-1'
  });
  assert.equal(byDelivery.matchCount, 2);
  assert.deepEqual(byDelivery.records.map(r => r.pullNumber), [141, 142]);

  const byIssue = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    issueNumber: 137
  });
  assert.equal(byIssue.matchCount, 2);

  const byPull = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    pullNumber: 142
  });
  assert.equal(byPull.matchCount, 1);
  assert.equal(byPull.records[0].commitSha, '5'.repeat(40));

  const byCommit = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    commitSha: '7'.repeat(40)
  });
  assert.equal(byCommit.matchCount, 1);
  assert.deepEqual(byCommit.records[0].violations, ['RETRY_CAP_EXCEEDED']);
  assert.equal(byCommit.records[0].killSwitchTripped, true);

  // Missing breaker/violations evidence stays null (unknown), while explicit empty violations: [] reports false
  const bySquash = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    squashCommitSha: 'a'.repeat(40)
  });
  assert.equal(bySquash.matchCount, 1);
  assert.equal(bySquash.records[0].violations, null);
  assert.equal(bySquash.records[0].killSwitchTripped, null);

  const cleanConfirmed = buildAuditChain({
    traceSeed: '8',
    commitSeed: 'd',
    squashSeed: 'e',
    extra: {
      violations: [],
      circuitBreaker: buildSampleCircuitBreaker(SF_REPO_ID, {
        authorIdentity: 'cyrusjamula',
        implementationAgentIdentity: 'copilot-swe-agent[bot]',
        reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
        mainHealthy: true
      })
    }
  });
  const cleanRes = queryCausalAuditTrail([cleanConfirmed], {repositoryId: SF_REPO_ID});
  assert.equal(cleanRes.valid, true);
  assert.deepEqual(cleanRes.records[0].violations, []);
  assert.equal(cleanRes.records[0].killSwitchTripped, false);

  const byViolation = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    violationCode: 'AI_CREDIT_ANOMALY'
  });
  assert.equal(byViolation.matchCount, 1);
  assert.equal(byViolation.records[0].pullNumber, 142);

  // Combined multi-key filter and clean empty match
  const combinedMatch = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    traceId: 'c'.repeat(32),
    deliveryId: 'delivery-batch-1',
    issueNumber: 137,
    pullNumber: 142,
    commitSha: '5'.repeat(40),
    squashCommitSha: '6'.repeat(40),
    violationCode: 'AI_CREDIT_ANOMALY'
  });
  assert.equal(combinedMatch.matchCount, 1);

  const noMatch = queryCausalAuditTrail(index, {
    repositoryId: SF_REPO_ID,
    issueNumber: 999
  });
  assert.equal(noMatch.valid, true);
  assert.equal(noMatch.matchCount, 0);
  assert.deepEqual(noMatch.records, []);
});

test('queryCausalAuditTrail fails closed on missing repositoryId, proxies, incomplete/broken chains, duplicates, and inconsistent circuit-breaker evidence', () => {
  const validChain = buildAuditChain();

  // Missing repositoryId & invalid filter envelopes (including explicit null/undefined filter values!)
  assert.equal(queryCausalAuditTrail([validChain], {}).reason, 'MISSING_REPOSITORY_ID');
  for (const badFilter of [
    null,
    new Proxy({repositoryId: SF_REPO_ID}, {}),
    {repositoryId: 0},
    {repositoryId: SF_REPO_ID, unknownKey: 1},
    {repositoryId: SF_REPO_ID, traceId: null},
    {repositoryId: SF_REPO_ID, traceId: undefined},
    {repositoryId: SF_REPO_ID, traceId: '0'.repeat(32)},
    {repositoryId: SF_REPO_ID, deliveryId: null},
    {repositoryId: SF_REPO_ID, deliveryId: 'bad delivery!'},
    {repositoryId: SF_REPO_ID, issueNumber: null},
    {repositoryId: SF_REPO_ID, issueNumber: 0},
    {repositoryId: SF_REPO_ID, pullNumber: null},
    {repositoryId: SF_REPO_ID, pullNumber: -1},
    {repositoryId: SF_REPO_ID, commitSha: null},
    {repositoryId: SF_REPO_ID, commitSha: 'short'},
    {repositoryId: SF_REPO_ID, squashCommitSha: null},
    {repositoryId: SF_REPO_ID, squashCommitSha: 'Z'.repeat(40)},
    {repositoryId: SF_REPO_ID, violationCode: null},
    {repositoryId: SF_REPO_ID, violationCode: 'UNKNOWN_VIOLATION'}
  ]) {
    const res = queryCausalAuditTrail([validChain], badFilter);
    assert.equal(res.valid, false);
    assert.equal(res.reason, 'INVALID_AUDIT_FILTER');
  }

  // Non-enumerable or getter property on filter fails closed
  const getterFilter = {repositoryId: SF_REPO_ID};
  Object.defineProperty(getterFilter, 'issueNumber', {get: () => 137, enumerable: true});
  assert.equal(queryCausalAuditTrail([validChain], getterFilter).reason, 'INVALID_AUDIT_FILTER');

  // Invalid chains array or entry envelopes (including nested proxy inside an isolated-out repository!)
  for (const badChains of [
    null,
    new Proxy([validChain], {}),
    new Array(1)
  ]) {
    assert.equal(queryCausalAuditTrail(badChains, {repositoryId: SF_REPO_ID}).reason, 'INVALID_AUDIT_CHAINS');
  }

  const otherRepoNestedProxy = buildAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  otherRepoNestedProxy.stages.casLease.ownedPaths = new Proxy(['src/tree/pedigree.ts'], {});
  const otherRepoCallableProxy = buildAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  otherRepoCallableProxy.stages.callableHook = new Proxy(() => 42, {});
  const otherRepoNonFinite = buildAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  otherRepoNonFinite.stages.badNumber = Number.NaN;
  const otherRepoSymbolVal = buildAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  otherRepoSymbolVal.stages.badPrimitive = Symbol('secret');
  const otherRepoTooManyKeys = buildAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  otherRepoTooManyKeys.stages.wideObject = Object.fromEntries(
    Array.from({length: 130}, (_, idx) => [`k${idx}`, idx])
  );
  const otherRepoDiamondDag = buildAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  let dagNode = {leaf: 1};
  for (let i = 0; i < 12; i++) {
    dagNode = {a: dagNode, b: dagNode};
  }
  otherRepoDiamondDag.stages.dag = dagNode;
  const otherRepoDeepNest = buildAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  let deepCursor = {};
  const deepRoot = deepCursor;
  for (let i = 0; i < 14; i++) {
    deepCursor.next = {};
    deepCursor = deepCursor.next;
  }
  otherRepoDeepNest.stages.extraNested = deepRoot;

  for (const badEntry of [
    null,
    new Proxy(validChain, {}),
    {stages: null},
    {stages: {eventDelivery: {repositoryId: 0}}},
    {...validChain, extraKey: true},
    {...validChain, issueNumber: null},
    {...validChain, issueNumber: 0},
    {...validChain, pullNumber: null},
    {...validChain, pullNumber: 0},
    {...validChain, violations: null},
    {...validChain, violations: ['BOGUS']},
    {...validChain, violations: ['AI_CREDIT_ANOMALY', 'AI_CREDIT_ANOMALY']},
    {...validChain, violations: new Proxy(['AI_CREDIT_ANOMALY'], {})},
    {...validChain, circuitBreaker: {}},
    {...validChain, circuitBreaker: buildSampleCircuitBreaker(SF_REPO_ID, {touchedPaths: ['../escape.mjs']})},
    otherRepoNestedProxy,
    otherRepoCallableProxy,
    otherRepoNonFinite,
    otherRepoSymbolVal,
    otherRepoTooManyKeys,
    otherRepoDiamondDag,
    otherRepoDeepNest
  ]) {
    assert.equal(
      queryCausalAuditTrail([badEntry], {repositoryId: SF_REPO_ID}).reason,
      'INVALID_AUDIT_CHAIN_ENTRY'
    );
  }

  // Circuit-breaker lineage mismatches (repo, ownedPaths, touchedPaths, author, agent, reviewer, mainHealthy) fail closed
  for (const badCb of [
    buildSampleCircuitBreaker(FAMILYTREE_REPO_ID),
    buildSampleCircuitBreaker(SF_REPO_ID, {ownedPaths: ['docs/other.md'], touchedPaths: ['docs/other.md']}),
    buildSampleCircuitBreaker(SF_REPO_ID, {
      ownedPaths: ['tools/engineering-factory/stage-latency.mjs'],
      touchedPaths: []
    }),
    buildSampleCircuitBreaker(SF_REPO_ID, {
      authorIdentity: 'someone-else',
      reviewerIdentity: 'copilot-pull-request-reviewer[bot]'
    }),
    buildSampleCircuitBreaker(SF_REPO_ID, {
      authorIdentity: 'cyrusjamula',
      implementationAgentIdentity: 'other-agent[bot]',
      reviewerIdentity: 'copilot-pull-request-reviewer[bot]'
    }),
    buildSampleCircuitBreaker(SF_REPO_ID, {
      authorIdentity: 'cyrusjamula',
      reviewerIdentity: 'senior-maintainer'
    }),
    buildSampleCircuitBreaker(SF_REPO_ID, {
      authorIdentity: null,
      reviewerIdentity: null
    }),
    buildSampleCircuitBreaker(SF_REPO_ID, {
      authorIdentity: 'cyrusjamula',
      implementationAgentIdentity: null,
      reviewerIdentity: 'copilot-pull-request-reviewer[bot]'
    }),
    buildSampleCircuitBreaker(SF_REPO_ID, {
      authorIdentity: undefined,
      reviewerIdentity: undefined
    }),
    buildSampleCircuitBreaker(SF_REPO_ID, {reviewerIdentity: null}),
    buildSampleCircuitBreaker(SF_REPO_ID, {mainHealthy: null}),
    buildSampleCircuitBreaker(SF_REPO_ID, {mainHealthy: false})
  ]) {
    assert.equal(
      queryCausalAuditTrail([{...validChain, circuitBreaker: badCb}], {repositoryId: SF_REPO_ID}).reason,
      'INCONSISTENT_CIRCUIT_BREAKER_LINEAGE'
    );
  }

  // Broken 9-link chain (unsigned commit) fails closed via verifyCausalProvenanceChain
  const unsignedChain = buildAuditChain();
  unsignedChain.stages.candidateCommit.signed = false;
  assert.equal(
    queryCausalAuditTrail([unsignedChain], {repositoryId: SF_REPO_ID}).reason,
    'UNVERIFIED_PROVENANCE_CHAIN'
  );

  // Partial in-flight chain (<9 links) fails closed even though verifyCausalProvenanceChain marks prefix valid
  const inFlightChain = {
    allowInFlightUpToStage: 'candidateCommit',
    stages: {
      eventDelivery: validChain.stages.eventDelivery,
      ghAwLock: validChain.stages.ghAwLock,
      casLease: validChain.stages.casLease,
      missionControlTask: validChain.stages.missionControlTask,
      candidateCommit: validChain.stages.candidateCommit
    }
  };
  assert.equal(
    queryCausalAuditTrail([inFlightChain], {repositoryId: SF_REPO_ID}).reason,
    'INCOMPLETE_PROVENANCE_CHAIN'
  );

  // Duplicate traceId, commitSha, squashCommitSha, and per-repo pullNumber fail closed
  const dupTrace = buildAuditChain({traceSeed: 'a', commitSeed: '3', squashSeed: '4'});
  assert.equal(
    queryCausalAuditTrail([validChain, dupTrace], {repositoryId: SF_REPO_ID}).reason,
    'DUPLICATE_TRACE_ID'
  );

  const dupCommit = buildAuditChain({traceSeed: 'b', commitSeed: '1', squashSeed: '4'});
  assert.equal(
    queryCausalAuditTrail([validChain, dupCommit], {repositoryId: SF_REPO_ID}).reason,
    'DUPLICATE_COMMIT_SHA'
  );

  const dupSquash = buildAuditChain({traceSeed: 'b', commitSeed: '3', squashSeed: '2'});
  assert.equal(
    queryCausalAuditTrail([validChain, dupSquash], {repositoryId: SF_REPO_ID}).reason,
    'DUPLICATE_SQUASH_COMMIT_SHA'
  );

  const pullA = buildAuditChain({traceSeed: 'a', commitSeed: '1', squashSeed: '2', extra: {pullNumber: 150}});
  const pullB = buildAuditChain({traceSeed: 'b', commitSeed: '3', squashSeed: '4', extra: {pullNumber: 150}});
  assert.equal(
    queryCausalAuditTrail([pullA, pullB], {repositoryId: SF_REPO_ID}).reason,
    'DUPLICATE_PULL_NUMBER'
  );

  // Disagreement between declared violations and circuitBreaker fails closed (both length mismatch and code mismatch)
  const mismatchLen = buildAuditChain({
    extra: {
      violations: [],
      circuitBreaker: buildSampleCircuitBreaker(SF_REPO_ID, {runAiCredits: 99})
    }
  });
  assert.equal(
    queryCausalAuditTrail([mismatchLen], {repositoryId: SF_REPO_ID}).reason,
    'INCONSISTENT_AUDIT_VIOLATIONS'
  );

  const mismatchCode = buildAuditChain({
    extra: {
      violations: ['RETRY_CAP_EXCEEDED'],
      circuitBreaker: buildSampleCircuitBreaker(SF_REPO_ID, {runAiCredits: 99})
    }
  });
  assert.equal(
    queryCausalAuditTrail([mismatchCode], {repositoryId: SF_REPO_ID}).reason,
    'INCONSISTENT_AUDIT_VIOLATIONS'
  );
});

test('buildAutomaticRevertCandidateSpec emits bounded revert PR specs on rollbackRequired === true with governed-path human approval', () => {
  assert.equal(KNOWN_ROLLBACK_REASONS.length, 7);
  const before = buildBaselineCohort();
  const rollbackVerdict = verifyCohortImprovementOrRollback({
    beforeCohort: before,
    afterCohort: buildCandidateCohort({
      coveredLines: 965,
      aiCreditsTotal: 240
    })
  });
  assert.equal(rollbackVerdict.rollbackRequired, true);

  const revertSha = '2'.repeat(40);
  const verifiedCandidateChain = buildAuditChain({squashSeed: '2'});
  const standardSpec = buildAutomaticRevertCandidateSpec(rollbackVerdict, {
    proposalId: 'bottleneck:1471342715:gh-aw-queue-latency-p95',
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    ownedPaths: ['tools/engineering-factory/stage-latency.mjs'],
    touchedPaths: ['tools/engineering-factory/stage-latency.mjs'],
    targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
    provenanceChain: verifiedCandidateChain,
    targetRevertCommitSha: revertSha,
    squashCommitSha: revertSha,
    cohortId: 'm02-small-comparable',
    pullNumber: 145,
    issueNumber: 137
  });

  assert.equal(standardSpec.valid, true);
  assert.equal(standardSpec.shadow, true);
  assert.equal(standardSpec.liveMutation, false);
  assert.equal(standardSpec.revertRequired, true);
  assert.equal(standardSpec.provenanceVerified, true);
  assert.equal(standardSpec.directMainMutation, false);
  assert.equal(standardSpec.autoPolicyMutation, false);
  assert.equal(standardSpec.requiresHumanApproval, false);
  assert.equal(standardSpec.deliveryKind, 'candidate-revert-pr');
  assert.deepEqual(standardSpec.gatePipelineRequired, REQUIRED_GATE_PIPELINE);
  assert.deepEqual(standardSpec.rollbackReasons, rollbackVerdict.rollbackReasons);
  assert.equal(standardSpec.targetRevertCommitSha, revertSha);
  assert.equal(standardSpec.scope, 'factory-velocity');
  assert.equal(standardSpec.cohortId, 'm02-small-comparable');
  assert.equal(standardSpec.sourcePullNumber, 145);
  assert.equal(standardSpec.sourceIssueNumber, 137);
  assert.deepEqual(standardSpec.metricsDelta, rollbackVerdict.metricsDelta);

  // Consumer product lane defaults scope to enrolled-product and accepts squashCommitSha + concise verdict without metricsDelta
  const conciseVerdict = {
    valid: true,
    status: 'ROLLBACK_REQUIRED',
    cohortComplete: true,
    verifiedImprovement: false,
    rollbackRequired: true,
    rollbackReasons: ['REWORK_RATE_REGRESSED']
  };
  const consumerSpec = buildAutomaticRevertCandidateSpec(conciseVerdict, {
    proposalId: 'feedback:3333333333:ft-ux-latency',
    repositoryId: FAMILYTREE_REPO_ID,
    laneId: 'ft-product-lane',
    targetPaths: ['src/tree/pedigree.ts'],
    squashCommitSha: revertSha
  });
  assert.equal(consumerSpec.valid, true);
  assert.equal(consumerSpec.provenanceVerified, false);
  assert.equal(consumerSpec.scope, 'enrolled-product');
  assert.equal(consumerSpec.requiresHumanApproval, false);
  assert.equal(consumerSpec.targetRevertCommitSha, revertSha);
  assert.equal(consumerSpec.cohortId, null);
  assert.equal(consumerSpec.sourcePullNumber, null);
  assert.equal(consumerSpec.sourceIssueNumber, null);
  assert.equal(consumerSpec.metricsDelta, null);

  // Governed paths, ancestor directories, governed contractDomain, touchesContract, or explicit requiresHumanApproval enforce requiresHumanApproval: true
  const consumerRollbackVerdict = verifyCohortImprovementOrRollback({
    beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID}),
    afterCohort: buildCandidateCohort({repositoryId: FAMILYTREE_REPO_ID, securityFindings: 1})
  });
  for (const [verdict, governedMeta] of [
    [rollbackVerdict, {
      proposalId: 'gov-workflow',
      repositoryId: SF_REPO_ID,
      laneId: 'sf-gov',
      targetPaths: ['.github/workflows/ci.yml'],
      targetRevertCommitSha: revertSha,
      requiresHumanApproval: false // cannot downgrade governed path!
    }],
    [rollbackVerdict, {
      proposalId: 'gov-budget',
      repositoryId: SF_REPO_ID,
      laneId: 'sf-budget',
      targetPaths: ['tools/engineering-factory/budget.mjs'],
      targetRevertCommitSha: revertSha
    }],
    [rollbackVerdict, {
      proposalId: 'gov-optimistic-improver',
      repositoryId: SF_REPO_ID,
      laneId: 'sf-improver',
      ownedPaths: ['tools/engineering-factory/optimistic-improver.mjs'],
      targetPaths: ['tools/engineering-factory/optimistic-improver.mjs'],
      targetRevertCommitSha: revertSha,
      requiresHumanApproval: false
    }],
    [rollbackVerdict, {
      proposalId: 'gov-scorecard',
      repositoryId: SF_REPO_ID,
      laneId: 'sf-scorecard',
      ownedPaths: ['tools/engineering-factory/ai-credit-scorecard.mjs'],
      targetPaths: ['tools/engineering-factory/ai-credit-scorecard.mjs'],
      targetRevertCommitSha: revertSha
    }],
    ...[
      'CODEOWNERS',
      '.github/CODEOWNERS',
      'docs/CODEOWNERS',
      'package.json',
      'package-lock.json',
      'tests/engineering-factory/coverage-reporter.mjs',
      'tools/engineering-factory/review-history.mjs',
      'tools/engineering-factory/review-batch.mjs',
      'tools/engineering-coordinator'
    ].map((govPath, idx) => [rollbackVerdict, {
      proposalId: `gov-review-owners-${idx}`,
      repositoryId: SF_REPO_ID,
      laneId: `sf-review-owners-${idx}`,
      ownedPaths: [govPath],
      targetPaths: [govPath],
      targetRevertCommitSha: revertSha
    }]),
    [rollbackVerdict, {
      proposalId: 'gov-broad-owned-dir',
      repositoryId: SF_REPO_ID,
      laneId: 'sf-broad',
      ownedPaths: ['tools/engineering-factory'],
      targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
      targetRevertCommitSha: revertSha
    }],
    [consumerRollbackVerdict, {
      proposalId: 'gov-domain',
      repositoryId: FAMILYTREE_REPO_ID,
      laneId: 'ft-policy',
      scope: 'enrolled-product',
      contractDomain: 'policy',
      targetPaths: ['src/tree/pedigree.ts'],
      targetRevertCommitSha: revertSha
    }],
    [consumerRollbackVerdict, {
      proposalId: 'gov-contract-flag',
      repositoryId: FAMILYTREE_REPO_ID,
      laneId: 'ft-contract',
      touchesContract: true,
      targetPaths: ['src/tree/pedigree.ts'],
      targetRevertCommitSha: revertSha
    }],
    [consumerRollbackVerdict, {
      proposalId: 'gov-explicit-flag',
      repositoryId: FAMILYTREE_REPO_ID,
      laneId: 'ft-explicit',
      requiresHumanApproval: true,
      targetPaths: ['src/tree/pedigree.ts'],
      targetRevertCommitSha: revertSha
    }]
  ]) {
    const spec = buildAutomaticRevertCandidateSpec(verdict, governedMeta);
    assert.equal(spec.valid, true, governedMeta.proposalId);
    assert.equal(spec.requiresHumanApproval, true, governedMeta.proposalId);
    assert.equal(spec.deliveryKind, 'human-approved-revert-pr', governedMeta.proposalId);
    assert.equal(spec.directMainMutation, false);
    assert.equal(spec.autoPolicyMutation, false);
  }
});

test('buildAutomaticRevertCandidateSpec refuses non-rollback verdicts and fails closed on proxies, out-of-lane targets, and malformed SHAs', () => {
  const before = buildBaselineCohort();
  const rollbackVerdict = verifyCohortImprovementOrRollback({
    beforeCohort: before,
    afterCohort: buildCandidateCohort({securityFindings: 1})
  });
  const baseMeta = {
    proposalId: 'prop-137',
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
    targetRevertCommitSha: 'a'.repeat(40)
  };

  // Valid non-rollback verdicts (VERIFIED_IMPROVEMENT, NO_MATERIAL_GAIN, INSUFFICIENT_COHORT) return ROLLBACK_NOT_REQUIRED
  for (const nonRollback of [
    verifyCohortImprovementOrRollback({
      beforeCohort: before,
      afterCohort: buildCandidateCohort({medianCycleTimeMs: 300_000})
    }),
    verifyCohortImprovementOrRollback({
      beforeCohort: before,
      afterCohort: buildCandidateCohort()
    }),
    verifyCohortImprovementOrRollback({
      beforeCohort: buildBaselineCohort({acceptedOutcomes: 4}),
      afterCohort: buildCandidateCohort()
    })
  ]) {
    const res = buildAutomaticRevertCandidateSpec(nonRollback, baseMeta);
    assert.equal(res.valid, false);
    assert.equal(res.revertRequired, false);
    assert.equal(res.reason, 'ROLLBACK_NOT_REQUIRED');
    assert.equal(res.targetRevertCommitSha, null);
    assert.equal(res.directMainMutation, false);
    assert.equal(res.autoPolicyMutation, false);
    assert.deepEqual(res.gatePipelineRequired, REQUIRED_GATE_PIPELINE);
  }

  // Invalid or tampered cohortVerdict payloads fail closed
  for (const badVerdict of [
    null,
    new Proxy(rollbackVerdict, {}),
    verifyCohortImprovementOrRollback(null),
    {...rollbackVerdict, shadow: false},
    {...rollbackVerdict, repositoryId: 0},
    {...rollbackVerdict, cohortId: 'BAD COHORT'},
    {...rollbackVerdict, minimumRequiredOutcomes: 5},
    {...rollbackVerdict, rollbackReasons: []},
    {...rollbackVerdict, rollbackReasons: ['UNKNOWN_REASON']},
    {...rollbackVerdict, rollbackReasons: ['MAIN_HEALTH_FAILURE', 'MAIN_HEALTH_FAILURE']},
    {...rollbackVerdict, metricsDelta: {medianCycleTimeDeltaMs: Number.NaN, reworkRateDeltaBps: 0, aiCreditsPerOutcomeDelta: 0}},
    {...rollbackVerdict, status: 'VERIFIED_IMPROVEMENT'},
    {...rollbackVerdict, cohortComplete: false},
    {...rollbackVerdict, verifiedImprovement: true},
    {
      valid: true,
      status: 'VERIFIED_IMPROVEMENT',
      cohortComplete: true,
      verifiedImprovement: false,
      rollbackRequired: false,
      rollbackReasons: []
    },
    {
      valid: true,
      status: 'VERIFIED_IMPROVEMENT',
      cohortComplete: true,
      verifiedImprovement: true,
      rollbackRequired: false,
      rollbackReasons: ['MAIN_HEALTH_FAILURE']
    },
    {
      valid: true,
      status: 'INSUFFICIENT_COHORT',
      cohortComplete: false,
      verifiedImprovement: false,
      rollbackRequired: false,
      minimumRequiredOutcomes: 5,
      beforeAcceptedOutcomes: 5,
      afterAcceptedOutcomes: 5,
      rollbackReasons: []
    },
    {
      valid: true,
      status: 'INSUFFICIENT_COHORT',
      cohortComplete: true,
      verifiedImprovement: false,
      rollbackRequired: false,
      minimumRequiredOutcomes: 5,
      beforeAcceptedOutcomes: 3,
      afterAcceptedOutcomes: 5,
      rollbackReasons: []
    },
    {
      valid: true,
      status: 'UNKNOWN_STATUS',
      cohortComplete: true,
      verifiedImprovement: false,
      rollbackRequired: false,
      rollbackReasons: []
    }
  ]) {
    assert.equal(
      buildAutomaticRevertCandidateSpec(badVerdict, baseMeta).reason,
      'INVALID_COHORT_VERDICT'
    );
  }

  // Cross-repository and cross-cohort verdict/meta mismatches fail closed
  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseMeta,
      repositoryId: FAMILYTREE_REPO_ID
    }).reason,
    'COHORT_REPOSITORY_MISMATCH'
  );
  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseMeta,
      cohortId: 'different-cohort'
    }).reason,
    'COHORT_ID_MISMATCH'
  );

  // Omitting touchedPaths or provenanceChain paths from targetPaths (e.g. hiding governed paths) fails closed
  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseMeta,
      touchedPaths: ['tools/engineering-factory/stage-latency.mjs', '.github/workflows/ci.yml']
    }).reason,
    'INCOMPLETE_REVERT_TARGET_PATHS'
  );
  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseMeta,
      provenanceChain: {allowInFlightUpToStage: 'eventDelivery', stages: {eventDelivery: buildAuditChain().stages.eventDelivery}}
    }).reason,
    'UNVERIFIED_CANDIDATE_PROVENANCE'
  );
  for (const mismatchMeta of [
    {...baseMeta, provenanceChain: buildAuditChain({squashSeed: '3'})}, // wrong squashCommitSha
    {...baseMeta, laneId: 'other-lane', targetRevertCommitSha: '2'.repeat(40), provenanceChain: buildAuditChain({squashSeed: '2'})},
    {
      ...baseMeta,
      targetRevertCommitSha: '2'.repeat(40),
      ownedPaths: ['tools/engineering-factory'],
      provenanceChain: buildAuditChain({squashSeed: '2'})
    },
    {
      ...baseMeta,
      targetRevertCommitSha: '2'.repeat(40),
      targetPaths: ['tools/engineering-factory/stage-latency.mjs', 'src/unowned-other-lane/file.ts'],
      provenanceChain: buildAuditChain({squashSeed: '2'})
    },
    {
      ...baseMeta,
      targetRevertCommitSha: '2'.repeat(40),
      targetPaths: ['docs/extra.md'],
      provenanceChain: buildAuditChain({squashSeed: '2'})
    }
  ]) {
    assert.equal(
      buildAutomaticRevertCandidateSpec(rollbackVerdict, mismatchMeta).reason,
      'CANDIDATE_PROVENANCE_MISMATCH'
    );
  }

  // Invalid candidateMeta, malformed/mismatched SHAs, and out-of-lane target paths fail closed
  const missingSha = {...baseMeta};
  delete missingSha.targetRevertCommitSha;
  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, missingSha).reason,
    'INVALID_CANDIDATE_META'
  );

  for (const badShaMeta of [
    {...baseMeta, targetRevertCommitSha: 'not-40-hex'},
    {...missingSha, squashCommitSha: 'A'.repeat(40)}
  ]) {
    assert.equal(
      buildAutomaticRevertCandidateSpec(rollbackVerdict, badShaMeta).reason,
      'INVALID_REVERT_COMMIT_SHA'
    );
  }

  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseMeta,
      squashCommitSha: 'b'.repeat(40)
    }).reason,
    'REVERT_COMMIT_SHA_MISMATCH'
  );

  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseMeta,
      ownedPaths: ['docs/guides'],
      targetPaths: ['tools/engineering-factory/stage-latency.mjs']
    }).reason,
    'OUT_OF_LANE_REVERT_TARGET'
  );

  for (const badMeta of [
    null,
    new Proxy(baseMeta, {}),
    {...baseMeta, proposalId: ''},
    {...baseMeta, repositoryId: 0},
    {...baseMeta, laneId: 'bad lane!'},
    {...baseMeta, targetPaths: ['../escape.mjs']},
    {...baseMeta, ownedPaths: ['../escape.mjs']},
    {...baseMeta, touchedPaths: ['../escape.mjs']},
    {...baseMeta, scope: 'invalid-scope'},
    {...baseMeta, contractDomain: 'invalid-domain'},
    {...baseMeta, touchesContract: 'yes'},
    {...baseMeta, requiresHumanApproval: 'yes'},
    {...baseMeta, cohortId: 'BAD COHORT'},
    {...baseMeta, pullNumber: 0},
    {...baseMeta, issueNumber: 0}
  ]) {
    assert.equal(
      buildAutomaticRevertCandidateSpec(rollbackVerdict, badMeta).reason,
      'INVALID_CANDIDATE_META'
    );
  }
});

function buildBoundAuditChain({
  traceSeed = 'a',
  commitSeed = '1',
  squashSeed = '2',
  deliveryId = 'delivery-bound-1',
  repositoryId = SF_REPO_ID,
  startedAtMs = 210_000,
  completedAtMs = 220_000,
  laneId = null,
  ownedPaths = null,
  touchedPaths = null,
  agentIdentity = 'copilot-swe-agent[bot]',
  issueNumber = 137,
  pullNumber = 141,
  cbOverrides = {}
} = {}) {
  const isConsumer = repositoryId !== SF_REPO_ID;
  const effectiveLane = laneId ?? (isConsumer ? 'ft-product-lane' : 'sf-velocity-lane');
  const effectiveOwned = ownedPaths ?? (
    isConsumer ? ['src/tree/pedigree.ts'] : ['tools/engineering-factory/stage-latency.mjs']
  );
  const effectiveTouched = touchedPaths ?? effectiveOwned;
  const reviewer = isConsumer ? 'senior-maintainer' : 'copilot-pull-request-reviewer[bot]';
  const base = buildAuditChain({
    traceSeed,
    commitSeed,
    squashSeed,
    deliveryId,
    repositoryId,
    startedAtMs,
    completedAtMs
  });
  base.stages.casLease.laneId = effectiveLane;
  base.stages.casLease.ownedPaths = effectiveOwned;
  base.stages.candidateCommit.touchedPaths = effectiveTouched;
  base.stages.independentReview.implementationAgentIdentity = agentIdentity;
  return {
    ...base,
    ...(issueNumber !== null ? {issueNumber} : {}),
    ...(pullNumber !== null ? {pullNumber} : {}),
    violations: [],
    circuitBreaker: {
      repositoryId,
      ownedPaths: effectiveOwned,
      touchedPaths: effectiveTouched,
      attempt: 1,
      maxRetries: 2,
      runAiCredits: 18,
      maxRunAiCredits: 50,
      burnRateBps: 500,
      maxBurnSpikeBps: 2500,
      incrementalBilledUsdCents: 0,
      safeOutputsThreatDetected: false,
      humanOwnerSignOffVerified: false,
      authorIdentity: 'cyrusjamula',
      implementationAgentIdentity: agentIdentity,
      reviewerIdentity: reviewer,
      mainHealthy: true,
      accountingVerified: true,
      isEstimated: false,
      ...cbOverrides
    }
  };
}

function buildValidReadoutInput(overrides = {}) {
  const chain1 = buildBoundAuditChain({
    traceSeed: 'a',
    commitSeed: '1',
    squashSeed: '2',
    deliveryId: 'del-1',
    startedAtMs: 210_000,
    completedAtMs: 220_000,
    pullNumber: 141
  });
  return {
    repositoryId: SF_REPO_ID,
    evaluatedHeadSha: '2'.repeat(40),
    evidenceMode: 'pre-cohort-synthetic',
    liveAutonomousOutcomesCount: 0,
    auditChains: [chain1],
    proposalInput: {
      scorecard: buildSampleScorecard(),
      knowledgeLanes: buildKnowledgeLanes(),
      failureTaxonomy: [
        {
          id: 'wf-drift',
          repositoryId: SF_REPO_ID,
          laneId: 'sf-governance-lane',
          failureClass: 'workflow-lock',
          occurrences: 3,
          baselineRateBps: 1000,
          targetRateBps: 0,
          targetPaths: ['.github/workflows/ci.yml'],
          touchesContract: true
        }
      ],
      feedbackItems: []
    },
    cohortInput: {
      beforeCohort: buildBaselineCohort(),
      afterCohort: buildCandidateCohort({
        medianCycleTimeMs: 320_000,
        reworkRateBps: 900,
        aiCreditsTotal: 150
      })
    },
    ...overrides
  };
}

test('evaluateKaizenCohortReadout binds 100% 9-link provenance, human-approved proposals, >=5 cohort verification, live mode, and automatic revert specs', () => {
  assert.deepEqual(KAIZEN_EVIDENCE_MODES, [
    'pre-cohort-synthetic',
    'github-verified-cohort',
    'live-autonomous-cohort'
  ]);
  assert.deepEqual(KAIZEN_COHORT_SOURCES, [
    'synthetic-precohort-replay',
    'github-verified-wave5-outcomes',
    'live-unattended-ghaw-copilot'
  ]);

  // Pre-cohort synthetic improvement readout never asserts kaizenCohortVerified, liveCohortVerified, or issue137ReadyToClose
  const preInput = buildValidReadoutInput();
  const preRes = evaluateKaizenCohortReadout(preInput);
  assert.equal(preRes.valid, true);
  assert.equal(preRes.shadow, true);
  assert.equal(preRes.readOnly, true);
  assert.equal(preRes.liveMutation, false);
  assert.equal(preRes.directMainMutation, false);
  assert.equal(preRes.autoPolicyMutation, false);
  assert.equal(preRes.evidenceMode, 'pre-cohort-synthetic');
  assert.equal(preRes.cohortSource, 'synthetic-precohort-replay');
  assert.equal(preRes.syntheticReplayOnly, true);
  assert.equal(preRes.verifiedCohortOutcomesCount, 0);
  assert.equal(preRes.kaizenCohortVerified, false);
  assert.equal(preRes.liveCohortVerified, false);
  assert.equal(preRes.issue137ReadyToClose, false);
  assert.equal(preRes.readoutStatus, 'VERIFIED_IMPROVEMENT');
  assert.equal(preRes.revertCandidateSpec, null);
  assert.equal(preRes.provenanceSummary.provenanceCompletenessPct, 100);
  assert.equal(preRes.provenanceSummary.protectedSelfModifications, 0);
  assert.equal(preRes.provenanceSummary.zeroUnapprovedSpend, true);
  assert.equal(Object.isFrozen(preRes), true);
  assert.equal(Object.isFrozen(preRes.provenanceSummary), true);
  assert.equal(Object.isFrozen(preRes.proposalSummary), true);

  // Pre-cohort INSUFFICIENT_COHORT is reported honestly without claiming improvement or rollback
  const insufficientPre = evaluateKaizenCohortReadout(buildValidReadoutInput({
    cohortInput: {
      beforeCohort: buildBaselineCohort({acceptedOutcomes: 3}),
      afterCohort: buildCandidateCohort({acceptedOutcomes: 4})
    }
  }));
  assert.equal(insufficientPre.valid, true);
  assert.equal(insufficientPre.readoutStatus, 'INSUFFICIENT_COHORT');
  assert.equal(insufficientPre.liveCohortVerified, false);

  // Live autonomous cohort mode succeeds ONLY when shippedCandidate merged after baseline, completed at/before afterCohort.windowStartMs, and >=5 distinct @copilot issue chains started & completed inside afterCohort window
  const rolloutChain = buildBoundAuditChain({
    traceSeed: 'e',
    commitSeed: 'a',
    squashSeed: '4',
    deliveryId: 'live-rollout-0',
    startedAtMs: 192_000,
    completedAtMs: 198_000,
    pullNumber: 199,
    issueNumber: 137
  });
  const liveSeeds = ['1', '2', '3', '4', '5'];
  const livePostRolloutChains = liveSeeds.map((seed, idx) => buildBoundAuditChain({
    traceSeed: seed,
    commitSeed: seed,
    squashSeed: (idx + 5).toString(16),
    deliveryId: `live-del-${idx + 1}`,
    startedAtMs: 205_000 + idx * 10_000,
    completedAtMs: 210_000 + idx * 10_000,
    pullNumber: 200 + idx,
    issueNumber: 201 + idx
  }));
  const liveChains = [rolloutChain, ...livePostRolloutChains];
  const liveBottleneckId = preInput.proposalInput.scorecard.bottlenecks[0].id;
  const liveShippedMeta = {
    proposalId: `bottleneck:${SF_REPO_ID}:${liveBottleneckId}`,
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    scope: 'factory-velocity',
    ownedPaths: ['tools/engineering-factory/stage-latency.mjs'],
    touchedPaths: ['tools/engineering-factory/stage-latency.mjs'],
    targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
    squashCommitSha: '4'.repeat(40),
    pullNumber: 199,
    issueNumber: 137
  };
  const liveBaselineCohort = buildBaselineCohort({
    windowStartMs: 90_000,
    windowEndMs: 190_000,
    acceptedOutcomes: 5
  });
  const liveImproved = evaluateKaizenCohortReadout(buildValidReadoutInput({
    evaluatedHeadSha: '9'.repeat(40),
    evidenceMode: 'live-autonomous-cohort',
    liveAutonomousOutcomesCount: 5,
    auditChains: liveChains,
    cohortInput: {
      beforeCohort: liveBaselineCohort,
      afterCohort: buildCandidateCohort({
        acceptedOutcomes: 5,
        medianCycleTimeMs: 310_000,
        reworkRateBps: 900,
        aiCreditsTotal: 140
      })
    },
    shippedCandidate: liveShippedMeta
  }));
  assert.equal(liveImproved.valid, true);
  assert.equal(liveImproved.syntheticReplayOnly, false);
  assert.equal(liveImproved.liveCohortVerified, true);
  assert.equal(liveImproved.issue137ReadyToClose, true);
  assert.equal(liveImproved.revertCandidateSpec, null);

  // Live NO_MATERIAL_GAIN keeps liveCohortVerified: false and issue137ReadyToClose: false
  const liveNeutral = evaluateKaizenCohortReadout(buildValidReadoutInput({
    evaluatedHeadSha: '9'.repeat(40),
    evidenceMode: 'live-autonomous-cohort',
    liveAutonomousOutcomesCount: 5,
    auditChains: liveChains,
    cohortInput: {
      beforeCohort: buildBaselineCohort({
        windowStartMs: 90_000,
        windowEndMs: 190_000,
        acceptedOutcomes: 5,
        aiCreditsTotal: 150
      }),
      afterCohort: buildCandidateCohort({acceptedOutcomes: 5, aiCreditsTotal: 150})
    },
    shippedCandidate: liveShippedMeta
  }));
  assert.equal(liveNeutral.valid, true);
  assert.equal(liveNeutral.readoutStatus, 'NO_MATERIAL_GAIN');
  assert.equal(liveNeutral.liveCohortVerified, false);
  assert.equal(liveNeutral.issue137ReadyToClose, false);

  // Live mode missing shippedCandidate, merged during baseline, rolled out after windowStartMs, started pre-rollout, or reusing same issueNumber fails closed
  const liveWithoutShipped = buildValidReadoutInput({
    evaluatedHeadSha: '9'.repeat(40),
    evidenceMode: 'live-autonomous-cohort',
    liveAutonomousOutcomesCount: 5,
    auditChains: liveChains,
    cohortInput: {
      beforeCohort: liveBaselineCohort,
      afterCohort: buildCandidateCohort({acceptedOutcomes: 5, medianCycleTimeMs: 310_000})
    }
  });
  assert.equal(
    evaluateKaizenCohortReadout(liveWithoutShipped).reason,
    'MISSING_SHIPPED_CANDIDATE_META'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...liveWithoutShipped,
      cohortInput: {
        beforeCohort: buildBaselineCohort({acceptedOutcomes: 5}), // windowEndMs 200_000 > rollout mergeQueueSquash 192_070
        afterCohort: buildCandidateCohort({acceptedOutcomes: 5, medianCycleTimeMs: 310_000})
      },
      shippedCandidate: liveShippedMeta
    }).reason,
    'CANDIDATE_MERGED_BEFORE_BASELINE_END'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...liveWithoutShipped,
      shippedCandidate: {
        ...liveShippedMeta,
        squashCommitSha: '9'.repeat(40),
        pullNumber: 204,
        issueNumber: 205
      }
    }).reason,
    'CANDIDATE_NOT_SHIPPED_BEFORE_COHORT'
  );

  const preStartedChains = [
    rolloutChain,
    buildBoundAuditChain({
      traceSeed: '1',
      commitSeed: '1',
      squashSeed: '5',
      deliveryId: 'pre-started-1',
      startedAtMs: 195_000,
      completedAtMs: 215_000,
      pullNumber: 200,
      issueNumber: 201
    }),
    ...livePostRolloutChains.slice(1)
  ];
  assert.equal(
    evaluateKaizenCohortReadout({
      ...liveWithoutShipped,
      auditChains: preStartedChains,
      shippedCandidate: liveShippedMeta
    }).reason,
    'INSUFFICIENT_VERIFIED_AGENT_PROVENANCE'
  );

  const sameIssueChains = [
    rolloutChain,
    ...liveSeeds.map((seed, idx) => buildBoundAuditChain({
      traceSeed: seed,
      commitSeed: seed,
      squashSeed: (idx + 5).toString(16),
      deliveryId: `dup-iss-${idx + 1}`,
      startedAtMs: 205_000 + idx * 10_000,
      completedAtMs: 210_000 + idx * 10_000,
      pullNumber: 200 + idx,
      issueNumber: 201
    }))
  ];
  assert.equal(
    evaluateKaizenCohortReadout({
      ...liveWithoutShipped,
      auditChains: sameIssueChains,
      shippedCandidate: liveShippedMeta
    }).reason,
    'INSUFFICIENT_VERIFIED_AGENT_PROVENANCE'
  );

  // Knowledge-map proposal rollback preserves matchingProposal.scope when shippedCandidate omits optional scope
  const kmChain = buildBoundAuditChain({
    traceSeed: 'b',
    commitSeed: 'b',
    squashSeed: 'd',
    laneId: 'sf-knowledge-lane',
    ownedPaths: ['tools/engineering-factory/ONBOARDING.txt']
  });
  const kmRollback = evaluateKaizenCohortReadout(buildValidReadoutInput({
    evaluatedHeadSha: 'd'.repeat(40),
    auditChains: [kmChain],
    proposalInput: {
      scorecard: {...buildSampleScorecard(), bottlenecks: []},
      knowledgeLanes: buildKnowledgeLanes(),
      failureTaxonomy: [],
      feedbackItems: [
        {
          id: 'km-onboarding-clarity',
          repositoryId: SF_REPO_ID,
          laneId: 'sf-knowledge-lane',
          source: 'operator',
          metricName: 'explorationSteps',
          baselineValue: 12,
          targetValue: 6,
          targetPaths: ['tools/engineering-factory/ONBOARDING.txt']
        }
      ]
    },
    cohortInput: {
      beforeCohort: buildBaselineCohort(),
      afterCohort: buildCandidateCohort({reworkRateBps: 2100})
    },
    shippedCandidate: {
      proposalId: `feedback:${SF_REPO_ID}:km-onboarding-clarity`,
      repositoryId: SF_REPO_ID,
      laneId: 'sf-knowledge-lane',
      targetPaths: ['tools/engineering-factory/ONBOARDING.txt'],
      squashCommitSha: 'd'.repeat(40)
    }
  }));
  assert.equal(kmRollback.valid, true);
  assert.equal(kmRollback.revertCandidateSpec.scope, 'knowledge-map');

  // Equal nonzero routineHumanInterventions (1 -> 1) with cycle-time improvement keeps liveCohortVerified: false and issue137ReadyToClose: false
  const liveWithRoutineTouch = evaluateKaizenCohortReadout(buildValidReadoutInput({
    evaluatedHeadSha: '9'.repeat(40),
    evidenceMode: 'live-autonomous-cohort',
    liveAutonomousOutcomesCount: 5,
    auditChains: liveChains,
    cohortInput: {
      beforeCohort: buildBaselineCohort({
        windowStartMs: 90_000,
        windowEndMs: 190_000,
        acceptedOutcomes: 5,
        routineHumanInterventions: 1
      }),
      afterCohort: buildCandidateCohort({
        acceptedOutcomes: 5,
        routineHumanInterventions: 1,
        medianCycleTimeMs: 310_000
      })
    },
    shippedCandidate: liveShippedMeta
  }));
  assert.equal(liveWithRoutineTouch.valid, true);
  assert.equal(liveWithRoutineTouch.readoutStatus, 'VERIFIED_IMPROVEMENT');
  assert.equal(liveWithRoutineTouch.liveCohortVerified, false);
  assert.equal(liveWithRoutineTouch.issue137ReadyToClose, false);

  // Proposal requiring human approval fails closed when matched audit chain has humanOwnerSignOffVerified: false
  const rawInlineChain = {stages: livePostRolloutChains[4].stages};
  const contractProposalInput = {
    scorecard: {...buildSampleScorecard(), bottlenecks: []},
    knowledgeLanes: buildKnowledgeLanes(),
    failureTaxonomy: [],
    feedbackItems: [
      {
        id: 'vel-contract-touch',
        repositoryId: SF_REPO_ID,
        laneId: 'sf-velocity-lane',
        source: 'operator',
        metricName: 'stageMs',
        baselineValue: 100,
        targetValue: 50,
        targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
        touchesContract: true
      }
    ]
  };
  const contractShippedMeta = {
    proposalId: `feedback:${SF_REPO_ID}:vel-contract-touch`,
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
    targetRevertCommitSha: '9'.repeat(40),
    provenanceChain: rawInlineChain
  };
  assert.equal(
    evaluateKaizenCohortReadout(buildValidReadoutInput({
      evaluatedHeadSha: '9'.repeat(40),
      auditChains: liveChains,
      proposalInput: contractProposalInput,
      shippedCandidate: contractShippedMeta
    })).reason,
    'MISSING_HUMAN_APPROVAL_SIGN_OFF'
  );

  // Regression with inline provenanceChain, billed-spend regression, verified human sign-off, and contract-touching proposal propagates requiresHumanApproval: true
  const signedContractChains = [
    ...liveChains.slice(0, 5),
    {
      ...livePostRolloutChains[4],
      circuitBreaker: {...livePostRolloutChains[4].circuitBreaker, humanOwnerSignOffVerified: true}
    }
  ];
  const contractRollout = evaluateKaizenCohortReadout(buildValidReadoutInput({
    evaluatedHeadSha: '9'.repeat(40),
    auditChains: signedContractChains,
    proposalInput: contractProposalInput,
    cohortInput: {
      beforeCohort: buildBaselineCohort(),
      afterCohort: buildCandidateCohort({incrementalBilledUsdCents: 7})
    },
    shippedCandidate: contractShippedMeta
  }));
  assert.equal(contractRollout.valid, true);
  assert.equal(contractRollout.readoutStatus, 'ROLLBACK_REQUIRED');
  assert.equal(contractRollout.provenanceSummary.unapprovedSpendUsdCents, 7);
  assert.equal(contractRollout.provenanceSummary.zeroUnapprovedSpend, false);
  assert.equal(contractRollout.revertCandidateSpec.valid, true);
  assert.equal(contractRollout.revertCandidateSpec.provenanceVerified, true);
  assert.equal(contractRollout.revertCandidateSpec.requiresHumanApproval, true);
  assert.equal(contractRollout.revertCandidateSpec.deliveryKind, 'human-approved-revert-pr');

  // Consumer repository rollback synthesizes coveragePolicy from auditChains when inline provenanceChain is omitted
  const consumerChain = buildBoundAuditChain({
    traceSeed: 'f',
    commitSeed: 'b',
    squashSeed: 'c',
    repositoryId: FAMILYTREE_REPO_ID,
    agentIdentity: 'custom-specialist-runner',
    issueNumber: null,
    pullNumber: null
  });
  const consumerScorecard = buildAiCreditAndAutonomyScorecard({
    repositoryId: FAMILYTREE_REPO_ID,
    authorizedRepositoryIds: [FAMILYTREE_REPO_ID],
    cohort: 'ft-cohort',
    sourceKind: 'verified-autonomous',
    fromMs: 1_000,
    toMs: 20_000,
    observedMs: 22_000,
    nowMs: 25_000,
    maxAgeMs: 10_000,
    records: [
      {
        id: 'ft-act-1',
        issueNumber: 12,
        repositoryId: FAMILYTREE_REPO_ID,
        cohort: 'ft-cohort',
        sourceKind: 'verified-autonomous',
        observedMs: 5_000,
        accepted: true,
        accounting: {
          status: 'verified',
          aiCredits: 20,
          incrementalBilledUsdCents: 0,
          cloudSandboxMinutes: 3,
          actionsRunnerMinutes: 2
        },
        ghAwQueueLatencyMs: 20_000,
        maf: {supersteps: 4, checkpointResumes: 0, innerRepairIterations: 0},
        audit: {fullProvenance: true, killSwitchTripped: false, violations: []}
      }
    ]
  });
  const consumerRollback = evaluateKaizenCohortReadout({
    repositoryId: FAMILYTREE_REPO_ID,
    evaluatedHeadSha: 'c'.repeat(40),
    evidenceMode: 'pre-cohort-synthetic',
    liveAutonomousOutcomesCount: 0,
    auditChains: [consumerChain],
    proposalInput: {
      scorecard: consumerScorecard,
      knowledgeLanes: [buildKnowledgeLanes()[4]],
      failureTaxonomy: [],
      feedbackItems: [
        {
          id: 'ft-perf',
          repositoryId: FAMILYTREE_REPO_ID,
          laneId: 'ft-product-lane',
          source: 'product',
          metricName: 'renderMs',
          baselineValue: 120,
          targetValue: 60,
          targetPaths: ['src/tree/pedigree.ts']
        }
      ]
    },
    cohortInput: {
      beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 975, coveredBranches: 465}),
      afterCohort: buildCandidateCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 965, coveredBranches: 465}),
      policy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92}
    },
    shippedCandidate: {
      proposalId: `feedback:${FAMILYTREE_REPO_ID}:ft-perf`,
      repositoryId: FAMILYTREE_REPO_ID,
      laneId: 'ft-product-lane',
      targetPaths: ['src/tree/pedigree.ts'],
      squashCommitSha: 'c'.repeat(40)
    }
  });
  assert.equal(consumerRollback.valid, true);
  assert.equal(consumerRollback.readoutStatus, 'ROLLBACK_REQUIRED');
  assert.equal(consumerRollback.provenanceSummary.copilotAgentChainsCount, 0);
  assert.equal(consumerRollback.revertCandidateSpec.provenanceVerified, true);
  assert.equal(consumerRollback.revertCandidateSpec.requiresHumanApproval, false);
  assert.equal(consumerRollback.revertCandidateSpec.deliveryKind, 'candidate-revert-pr');

  // Unrecognized proposalId on shippedCandidate fails closed without bypassing proposal approval checks
  assert.equal(
    evaluateKaizenCohortReadout({
      repositoryId: FAMILYTREE_REPO_ID,
      evaluatedHeadSha: 'c'.repeat(40),
      evidenceMode: 'pre-cohort-synthetic',
      liveAutonomousOutcomesCount: 0,
      auditChains: [consumerChain],
      proposalInput: {
        scorecard: consumerScorecard,
        knowledgeLanes: [buildKnowledgeLanes()[4]],
        failureTaxonomy: [],
        feedbackItems: [
          {
            id: 'ft-perf',
            repositoryId: FAMILYTREE_REPO_ID,
            laneId: 'ft-product-lane',
            source: 'product',
            metricName: 'renderMs',
            baselineValue: 120,
            targetValue: 60,
            targetPaths: ['src/tree/pedigree.ts'],
            touchesContract: true
          }
        ]
      },
      cohortInput: {
        beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 975, coveredBranches: 465}),
        afterCohort: buildCandidateCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 965, coveredBranches: 465}),
        policy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92}
      },
      shippedCandidate: {
        proposalId: 'unrecognized-proposal',
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'ft-product-lane',
        targetPaths: ['src/tree/pedigree.ts'],
        squashCommitSha: 'c'.repeat(40)
      }
    }).reason,
    'UNKNOWN_CANDIDATE_PROPOSAL'
  );

  // Claiming pullNumber when verified audit chain had pullNumber: null fails closed
  assert.equal(
    evaluateKaizenCohortReadout({
      repositoryId: FAMILYTREE_REPO_ID,
      evaluatedHeadSha: 'c'.repeat(40),
      evidenceMode: 'pre-cohort-synthetic',
      liveAutonomousOutcomesCount: 0,
      auditChains: [consumerChain],
      proposalInput: {
        scorecard: consumerScorecard,
        knowledgeLanes: [buildKnowledgeLanes()[4]],
        failureTaxonomy: [],
        feedbackItems: [
          {
            id: 'ft-perf',
            repositoryId: FAMILYTREE_REPO_ID,
            laneId: 'ft-product-lane',
            source: 'product',
            metricName: 'renderMs',
            baselineValue: 120,
            targetValue: 60,
            targetPaths: ['src/tree/pedigree.ts']
          }
        ]
      },
      cohortInput: {
        beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 975, coveredBranches: 465}),
        afterCohort: buildCandidateCohort({repositoryId: FAMILYTREE_REPO_ID, coveredLines: 965, coveredBranches: 465}),
        policy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 92}
      },
      shippedCandidate: {
        proposalId: `feedback:${FAMILYTREE_REPO_ID}:ft-perf`,
        repositoryId: FAMILYTREE_REPO_ID,
        laneId: 'ft-product-lane',
        targetPaths: ['src/tree/pedigree.ts'],
        squashCommitSha: 'c'.repeat(40),
        pullNumber: 88
      }
    }).reason,
    'CANDIDATE_PROVENANCE_MISMATCH'
  );
});

test('evaluateKaizenCohortReadout fails closed across malformed inputs, anti-rogue violations, unverified heads, live-claim spoofing, and candidate mismatches', () => {
  const validInput = buildValidReadoutInput();

  // Envelope, proxy, non-enumerable, and primitive rejections
  for (const bad of [
    null,
    new Proxy(validInput, {}),
    {...validInput, extraField: 1},
    {...validInput, repositoryId: 0},
    {...validInput, liveAutonomousOutcomesCount: -1}
  ]) {
    const res = evaluateKaizenCohortReadout(bad);
    assert.equal(res.valid, false);
    assert.equal(res.reason, 'INVALID_KAIZEN_READOUT_INPUT');
    assert.equal(res.readoutStatus, 'BLOCKED');
  }

  assert.equal(
    evaluateKaizenCohortReadout({...validInput, evaluatedHeadSha: 'bad-sha'}).reason,
    'INVALID_EVALUATED_HEAD_SHA'
  );
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, evaluatedHeadSha: '0'.repeat(40)}).reason,
    'INVALID_EVALUATED_HEAD_SHA'
  );
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, evidenceMode: 'bogus'}).reason,
    'INVALID_EVIDENCE_MODE'
  );
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, liveAutonomousOutcomesCount: 5}).reason,
    'INCONSISTENT_EVIDENCE_MODE'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      evidenceMode: 'live-autonomous-cohort',
      liveAutonomousOutcomesCount: 4
    }).reason,
    'UNVERIFIED_LIVE_COHORT_CLAIM'
  );

  // Audit trail failures: broken array, empty repo chains, missing/incomplete circuitBreaker, protected self-mod, spend, other violations
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, auditChains: null}).reason,
    'INVALID_AUDIT_CHAINS'
  );
  const onlyForeign = buildBoundAuditChain({repositoryId: FAMILYTREE_REPO_ID});
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, auditChains: [onlyForeign]}).reason,
    'EMPTY_PROVENANCE_AUDIT_TRAIL'
  );

  const withoutCb = {...validInput.auditChains[0]};
  delete withoutCb.circuitBreaker;
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, auditChains: [withoutCb]}).reason,
    'MISSING_CIRCUIT_BREAKER_EVIDENCE'
  );

  const missingMainBinding = {
    ...validInput.auditChains[0],
    circuitBreaker: {...validInput.auditChains[0].circuitBreaker}
  };
  delete missingMainBinding.circuitBreaker.mainHealthy;
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, auditChains: [missingMainBinding]}).reason,
    'INCOMPLETE_CIRCUIT_BREAKER_BINDING'
  );

  const protectedSelfMod = buildBoundAuditChain({
    laneId: 'sf-governance-lane',
    ownedPaths: ['.github/workflows/ci.yml'],
    cbOverrides: {humanOwnerSignOffVerified: false}
  });
  delete protectedSelfMod.violations;
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, auditChains: [protectedSelfMod]}).reason,
    'PROTECTED_FILE_SELF_MODIFICATION_DETECTED'
  );

  const creditAnomaly = buildBoundAuditChain({
    cbOverrides: {incrementalBilledUsdCents: 10}
  });
  delete creditAnomaly.violations;
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, auditChains: [creditAnomaly]}).reason,
    'UNAPPROVED_SPEND_OR_CREDIT_ANOMALY'
  );

  const retryViolation = buildBoundAuditChain({
    cbOverrides: {attempt: 5, maxRetries: 2}
  });
  delete retryViolation.violations;
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, auditChains: [retryViolation]}).reason,
    'ANTI_ROGUE_VIOLATION_DETECTED'
  );

  // Unverified or stale evaluatedHeadSha (ordered by mergeQueueSquash.observedMs even when verifiedMain finishes out of merge order) and insufficient agent provenance
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, evaluatedHeadSha: 'f'.repeat(40)}).reason,
    'UNVERIFIED_EVALUATED_HEAD_SHA'
  );
  const olderMergeSlowHealth = buildBoundAuditChain({
    traceSeed: 'a',
    commitSeed: '1',
    squashSeed: '2',
    deliveryId: 'del-slow-health',
    startedAtMs: 210_000,
    completedAtMs: 290_000, // health check finished AFTER newerMergeFastHealth
    pullNumber: 141
  });
  const newerMergeFastHealth = buildBoundAuditChain({
    traceSeed: 'b',
    commitSeed: '3',
    squashSeed: '4',
    deliveryId: 'del-fast-health',
    startedAtMs: 250_000, // mergeQueueSquash.observedMs = 250_070 > 210_070
    completedAtMs: 260_000,
    pullNumber: 142,
    issueNumber: 138
  });
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      evaluatedHeadSha: '2'.repeat(40),
      auditChains: [olderMergeSlowHealth, newerMergeFastHealth]
    }).reason,
    'STALE_EVALUATED_HEAD_SHA'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      evaluatedHeadSha: '4'.repeat(40),
      auditChains: [olderMergeSlowHealth, newerMergeFastHealth]
    }).valid,
    true
  );
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, liveAutonomousOutcomesCount: 2}).reason,
    'INSUFFICIENT_VERIFIED_AGENT_PROVENANCE'
  );

  // Proposal and scorecard rejections
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      proposalInput: {...validInput.proposalInput, scorecard: null}
    }).reason,
    'INVALID_SCORECARD'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      proposalInput: {
        ...validInput.proposalInput,
        scorecard: {
          valid: true,
          sourceKind: 'verified-autonomous',
          repositoryId: FAMILYTREE_REPO_ID,
          bottlenecks: []
        }
      }
    }).reason,
    'SCORECARD_REPOSITORY_MISMATCH'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      proposalInput: {
        scorecard: {...buildSampleScorecard(), bottlenecks: []},
        knowledgeLanes: buildKnowledgeLanes(),
        failureTaxonomy: [],
        feedbackItems: [
          {
            id: 'only-consumer-prop',
            repositoryId: FAMILYTREE_REPO_ID,
            laneId: 'ft-product-lane',
            source: 'product',
            metricName: 'm',
            baselineValue: 20,
            targetValue: 10,
            targetPaths: ['src/tree/pedigree.ts']
          }
        ]
      }
    }).reason,
    'NO_CANDIDATE_PROPOSALS'
  );

  // Cohort & live-window rejections
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, cohortInput: null}).reason,
    'INVALID_INPUT'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      cohortInput: {
        beforeCohort: buildBaselineCohort({repositoryId: FAMILYTREE_REPO_ID}),
        afterCohort: buildCandidateCohort({repositoryId: FAMILYTREE_REPO_ID})
      }
    }).reason,
    'COHORT_REPOSITORY_MISMATCH'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      cohortInput: {
        beforeCohort: buildBaselineCohort({incrementalBilledUsdCents: 1}),
        afterCohort: buildCandidateCohort()
      }
    }).reason,
    'UNAPPROVED_SPEND_OR_CREDIT_ANOMALY'
  );

  const scBottleneckId = validInput.proposalInput.scorecard.bottlenecks[0].id;
  const sixWindowEdgeChains = ['1', '2', '3', '4', '5', '6'].map((seed, idx) => {
    let startedAtMs = 110_000;
    let completedAtMs = 120_000;
    if (idx === 0) {
      startedAtMs = 192_000;
      completedAtMs = 198_000;
    } else if (idx === 3 || idx === 4) {
      startedAtMs = 210_000 + idx * 1_000;
      completedAtMs = 220_000 + idx * 1_000;
    } else if (idx === 5) {
      startedAtMs = 310_000;
      completedAtMs = 320_000;
    }
    return buildBoundAuditChain({
      traceSeed: seed,
      commitSeed: seed,
      squashSeed: (idx + 5).toString(16),
      deliveryId: `out-del-${idx}`,
      startedAtMs,
      completedAtMs,
      agentIdentity: idx === 3 ? 'manual-helper-agent' : 'copilot-swe-agent[bot]',
      pullNumber: 300 + idx,
      issueNumber: idx === 4 ? null : 300 + idx
    });
  });
  const edgeRolloutMeta = {
    proposalId: `bottleneck:${SF_REPO_ID}:${scBottleneckId}`,
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
    squashCommitSha: '5'.repeat(40),
    pullNumber: 300,
    issueNumber: 300
  };
  const edgeBaseline = buildBaselineCohort({windowStartMs: 90_000, windowEndMs: 190_000, acceptedOutcomes: 5});
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      evaluatedHeadSha: 'a'.repeat(40),
      evidenceMode: 'live-autonomous-cohort',
      liveAutonomousOutcomesCount: 4, // wait: <5 triggers UNVERIFIED_LIVE_COHORT_CLAIM, use 5 with beforeCohort acceptedOutcomes: 4
      auditChains: sixWindowEdgeChains,
      cohortInput: {
        beforeCohort: {...edgeBaseline, acceptedOutcomes: 4},
        afterCohort: buildCandidateCohort({acceptedOutcomes: 5})
      },
      shippedCandidate: edgeRolloutMeta
    }).reason,
    'UNVERIFIED_LIVE_COHORT_CLAIM'
  );
  // Add one more chain with distinct issue so copilotAgentIssueIds.size >= 5 before reaching live window check
  const sevenWindowEdgeChains = [
    ...sixWindowEdgeChains,
    buildBoundAuditChain({
      traceSeed: '7',
      commitSeed: '7',
      squashSeed: 'b',
      deliveryId: 'out-del-6',
      startedAtMs: 320_000,
      completedAtMs: 330_000,
      pullNumber: 306,
      issueNumber: 306
    })
  ];
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      evaluatedHeadSha: 'b'.repeat(40),
      evidenceMode: 'live-autonomous-cohort',
      liveAutonomousOutcomesCount: 5,
      auditChains: sevenWindowEdgeChains,
      cohortInput: {
        beforeCohort: {...edgeBaseline, acceptedOutcomes: 4},
        afterCohort: buildCandidateCohort({acceptedOutcomes: 5})
      },
      shippedCandidate: edgeRolloutMeta
    }).reason,
    'INSUFFICIENT_LIVE_COHORT_OUTCOMES'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      evaluatedHeadSha: 'b'.repeat(40),
      evidenceMode: 'live-autonomous-cohort',
      liveAutonomousOutcomesCount: 5,
      auditChains: sevenWindowEdgeChains,
      cohortInput: {
        beforeCohort: edgeBaseline,
        afterCohort: buildCandidateCohort({acceptedOutcomes: 6})
      },
      shippedCandidate: edgeRolloutMeta
    }).reason,
    'LIVE_OUTCOME_COUNT_MISMATCH'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      evaluatedHeadSha: 'b'.repeat(40),
      evidenceMode: 'live-autonomous-cohort',
      liveAutonomousOutcomesCount: 5,
      auditChains: sevenWindowEdgeChains,
      cohortInput: {
        beforeCohort: edgeBaseline,
        afterCohort: buildCandidateCohort({acceptedOutcomes: 5, medianCycleTimeMs: 300_000})
      },
      shippedCandidate: edgeRolloutMeta
    }).reason,
    'INSUFFICIENT_VERIFIED_AGENT_PROVENANCE'
  );

  // Regression missing shippedCandidate and candidate validation on both rollback and non-rollback paths
  const regressCohort = {
    beforeCohort: buildBaselineCohort(),
    afterCohort: buildCandidateCohort({reworkRateBps: 2000})
  };
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, cohortInput: regressCohort}).reason,
    'MISSING_REVERT_CANDIDATE_META'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      cohortInput: regressCohort,
      shippedCandidate: null
    }).reason,
    'INVALID_CANDIDATE_META'
  );
  assert.equal(
    evaluateKaizenCohortReadout({...validInput, shippedCandidate: undefined}).reason,
    'INVALID_CANDIDATE_META'
  );

  const validShipped = {
    proposalId: `bottleneck:${SF_REPO_ID}:${scBottleneckId}`,
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
    targetRevertCommitSha: '2'.repeat(40)
  };
  assert.equal(
    evaluateKaizenCohortReadout({
      ...validInput,
      shippedCandidate: {...validShipped, targetRevertCommitSha: 'e'.repeat(40)}
    }).reason,
    'UNVERIFIED_CANDIDATE_PROVENANCE'
  );

  // Provenance mismatches against auditTrail record (laneId, targetPaths, ownedPaths, pullNumber, issueNumber, inline provenance)
  const twoChains = [
    buildBoundAuditChain({
      traceSeed: 'a',
      commitSeed: '1',
      squashSeed: '2',
      laneId: 'sf-velocity-lane',
      ownedPaths: ['tools/engineering-factory'],
      touchedPaths: ['tools/engineering-factory/stage-latency.mjs'],
      startedAtMs: 210_000,
      completedAtMs: 220_000,
      pullNumber: 141,
      issueNumber: 137,
      cbOverrides: {humanOwnerSignOffVerified: true}
    })
  ];
  for (const badCandidate of [
    {...validShipped, laneId: 'other-lane'},
    {...validShipped, targetPaths: ['docs/other.md']},
    {...validShipped, ownedPaths: ['tools/engineering-factory/stage-latency.mjs']},
    {...validShipped, pullNumber: 999},
    {...validShipped, issueNumber: 999},
    {
      ...validShipped,
      ownedPaths: ['tools/engineering-factory'],
      provenanceChain: {
        stages: {
          ...twoChains[0].stages,
          eventDelivery: {...twoChains[0].stages.eventDelivery, deliveryId: 'different-delivery'}
        }
      }
    }
  ]) {
    assert.equal(
      evaluateKaizenCohortReadout({
        ...validInput,
        auditChains: twoChains,
        shippedCandidate: badCandidate
      }).reason,
      'CANDIDATE_PROVENANCE_MISMATCH'
    );
  }

  // Proposal mismatches (laneId, targetPaths, scope, or downgrading requiresHumanApproval on governed proposal)
  const govChain = buildBoundAuditChain({
    traceSeed: 'd',
    commitSeed: '7',
    squashSeed: '8',
    laneId: 'sf-governance-lane',
    ownedPaths: ['.github/workflows/ci.yml'],
    cbOverrides: {humanOwnerSignOffVerified: true}
  });
  for (const [chainsToUse, headSha, badPropCandidate] of [
    [
      [validInput.auditChains[0]],
      '2'.repeat(40),
      {...validShipped, proposalId: `failure:${SF_REPO_ID}:wf-drift`}
    ],
    [
      [
        buildBoundAuditChain({
          laneId: 'sf-governance-lane',
          ownedPaths: ['.github/workflows/ci.yml', '.github/workflows/extra.yml'],
          touchedPaths: ['.github/workflows/ci.yml', '.github/workflows/extra.yml'],
          cbOverrides: {humanOwnerSignOffVerified: true}
        })
      ],
      '2'.repeat(40),
      {
        proposalId: `failure:${SF_REPO_ID}:wf-drift`,
        repositoryId: SF_REPO_ID,
        laneId: 'sf-governance-lane',
        targetPaths: ['.github/workflows/ci.yml', '.github/workflows/extra.yml'],
        targetRevertCommitSha: '2'.repeat(40)
      }
    ],
    [
      [validInput.auditChains[0]],
      '2'.repeat(40),
      {...validShipped, scope: 'knowledge-map'}
    ],
    [
      [govChain],
      '8'.repeat(40),
      {
        proposalId: `failure:${SF_REPO_ID}:wf-drift`,
        repositoryId: SF_REPO_ID,
        laneId: 'sf-governance-lane',
        targetPaths: ['.github/workflows/ci.yml'],
        targetRevertCommitSha: '8'.repeat(40),
        requiresHumanApproval: false
      }
    ]
  ]) {
    assert.equal(
      evaluateKaizenCohortReadout({
        ...validInput,
        evaluatedHeadSha: headSha,
        auditChains: chainsToUse,
        shippedCandidate: badPropCandidate
      }).reason,
      'CANDIDATE_PROPOSAL_MISMATCH'
    );
  }
});

test('github-verified-cohort mode & cohortSource provenance validation enforce >=5 distinct PR-to-issue bindings and fail closed on spoofing', () => {
  const zeroBefore = buildBaselineCohort({
    acceptedOutcomes: 0,
    distinctIssueNumbers: [],
    mergedPullNumbers: [],
    aiCreditsTotal: null
  });
  const fiveAfter = buildCandidateCohort({
    acceptedOutcomes: 5,
    distinctIssueNumbers: [6, 13, 14, 15, 137],
    mergedPullNumbers: [172, 174, 175, 177, 178, 179],
    medianCycleTimeMs: 300_000,
    aiCreditsTotal: null
  });
  assert.equal(
    verifyCohortImprovementOrRollback({
      cohortSource: 'github-verified-wave5-outcomes',
      beforeCohort: buildBaselineCohort({acceptedOutcomes: 5}),
      afterCohort: fiveAfter
    }).reason,
    'UNMEASURED_AI_CREDITS_MUST_BE_NULL'
  );
  const insufficientWithSource = verifyCohortImprovementOrRollback({
    cohortSource: 'github-verified-wave5-outcomes',
    beforeCohort: zeroBefore,
    afterCohort: fiveAfter
  });
  assert.equal(insufficientWithSource.valid, true);
  assert.equal(insufficientWithSource.status, 'INSUFFICIENT_COHORT');
  assert.equal(insufficientWithSource.cohortSource, 'github-verified-wave5-outcomes');
  assert.equal(insufficientWithSource.beforeDistinctIssues, 0);
  assert.equal(insufficientWithSource.afterDistinctIssues, 5);

  assert.equal(
    verifyCohortImprovementOrRollback({
      cohortSource: 'unknown-source',
      beforeCohort: buildBaselineCohort(),
      afterCohort: buildCandidateCohort()
    }).reason,
    'INVALID_COHORT_SOURCE'
  );
  assert.equal(
    verifyCohortImprovementOrRollback({
      beforeCohort: buildBaselineCohort({
        acceptedOutcomes: 5,
        distinctIssueNumbers: [1, 2, 3, 4, 5]
      }),
      afterCohort: buildCandidateCohort({acceptedOutcomes: 5})
    }).reason,
    'COHORT_METADATA_MISMATCH'
  );
  assert.equal(
    verifyCohortImprovementOrRollback({
      beforeCohort: buildBaselineCohort({
        acceptedOutcomes: 5,
        mergedPullNumbers: [101, 102, 103, 104, 105]
      }),
      afterCohort: buildCandidateCohort({acceptedOutcomes: 5})
    }).reason,
    'COHORT_METADATA_MISMATCH'
  );
  assert.equal(
    verifyCohortImprovementOrRollback({
      beforeCohort: buildBaselineCohort({
        acceptedOutcomes: 5,
        mergedPullNumbers: [101, 102, 103, 104, 105]
      }),
      afterCohort: buildCandidateCohort({
        acceptedOutcomes: 5,
        mergedPullNumbers: [105, 106, 107, 108, 109]
      })
    }).reason,
    'OVERLAPPING_COHORT_PULL_NUMBERS'
  );
  for (const badCohort of [
    buildBaselineCohort({acceptedOutcomes: 5, distinctIssueNumbers: [1, 2, 3, 4]}),
    buildBaselineCohort({acceptedOutcomes: 5, distinctIssueNumbers: [1, 2, 3, 4, 4]}),
    buildBaselineCohort({acceptedOutcomes: 0, mergedPullNumbers: [101]}),
    buildBaselineCohort({acceptedOutcomes: 5, mergedPullNumbers: [101, 102, 103, 104]})
  ]) {
    assert.equal(
      verifyCohortImprovementOrRollback({
        beforeCohort: badCohort,
        afterCohort: buildCandidateCohort()
      }).reason,
      'INVALID_COHORT_RECORD'
    );
  }

  // Revert candidate spec cohortSource propagation & mismatch checks
  const rollbackVerdict = verifyCohortImprovementOrRollback({
    cohortSource: 'github-verified-wave5-outcomes',
    beforeCohort: buildBaselineCohort({
      acceptedOutcomes: 5,
      distinctIssueNumbers: [1, 2, 3, 4, 5],
      aiCreditsTotal: null
    }),
    afterCohort: buildCandidateCohort({
      acceptedOutcomes: 5,
      distinctIssueNumbers: [6, 7, 8, 9, 10],
      reworkRateBps: 2500,
      aiCreditsTotal: null
    })
  });
  const baseRevertMeta = {
    proposalId: 'prop-wave5',
    repositoryId: SF_REPO_ID,
    laneId: 'sf-velocity-lane',
    targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
    targetRevertCommitSha: 'a'.repeat(40)
  };
  const revWithVerdictSource = buildAutomaticRevertCandidateSpec(rollbackVerdict, baseRevertMeta);
  assert.equal(revWithVerdictSource.valid, true);
  assert.equal(revWithVerdictSource.cohortSource, 'github-verified-wave5-outcomes');

  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseRevertMeta,
      cohortSource: 'bogus'
    }).reason,
    'INVALID_CANDIDATE_META'
  );
  assert.equal(
    buildAutomaticRevertCandidateSpec(rollbackVerdict, {
      ...baseRevertMeta,
      cohortSource: 'synthetic-precohort-replay'
    }).reason,
    'COHORT_SOURCE_MISMATCH'
  );
  assert.equal(
    buildAutomaticRevertCandidateSpec(
      {...rollbackVerdict, cohortSource: 'bogus'},
      baseRevertMeta
    ).reason,
    'INVALID_COHORT_VERDICT'
  );
  const partialIssueVerdict = {...rollbackVerdict};
  delete partialIssueVerdict.afterDistinctIssues;
  assert.equal(
    buildAutomaticRevertCandidateSpec(partialIssueVerdict, baseRevertMeta).reason,
    'INVALID_COHORT_VERDICT'
  );
  assert.equal(
    buildAutomaticRevertCandidateSpec(
      {...rollbackVerdict, afterDistinctIssues: -1},
      baseRevertMeta
    ).reason,
    'INVALID_COHORT_VERDICT'
  );
  assert.equal(
    buildAutomaticRevertCandidateSpec(
      {...insufficientWithSource, beforeDistinctIssues: 9},
      baseRevertMeta
    ).reason,
    'INVALID_COHORT_VERDICT'
  );
  assert.equal(
    buildAutomaticRevertCandidateSpec(insufficientWithSource, baseRevertMeta).reason,
    'ROLLBACK_NOT_REQUIRED'
  );

  // evaluateKaizenCohortReadout fail-closed checks on github-verified-cohort
  const toGovChain = c => {
    const {circuitBreaker: cb, ...rest} = c;
    return {
      ...rest,
      governanceAttestation: {
        repositoryId: cb.repositoryId,
        ownedPaths: cb.ownedPaths,
        touchedPaths: cb.touchedPaths,
        attempt: cb.attempt,
        maxRetries: cb.maxRetries,
        incrementalBilledUsdCents: cb.incrementalBilledUsdCents,
        safeOutputsThreatDetected: cb.safeOutputsThreatDetected,
        humanOwnerSignOffVerified: cb.humanOwnerSignOffVerified,
        authorIdentity: cb.authorIdentity,
        implementationAgentIdentity: cb.implementationAgentIdentity,
        reviewerIdentity: cb.reviewerIdentity,
        mainHealthy: cb.mainHealthy,
        accountingVerified: false
      }
    };
  };
  const baseInput = buildValidReadoutInput();
  const scBottleneckId = baseInput.proposalInput.scorecard.bottlenecks[0].id;
  const baseSeeds = ['1', '2', '3', '5', '6'];
  const baselineChains = baseSeeds.map((seed, idx) => toGovChain(buildBoundAuditChain({
    traceSeed: seed,
    commitSeed: seed,
    squashSeed: seed,
    deliveryId: `ghv-base-${idx + 1}`,
    startedAtMs: 100_000 + idx * 5_000,
    completedAtMs: 110_000 + idx * 5_000,
    pullNumber: 155 + idx,
    issueNumber: 1 + idx
  })));
  const rolloutChain = toGovChain(buildBoundAuditChain({
    traceSeed: 'e',
    commitSeed: 'a',
    squashSeed: '4',
    deliveryId: 'ghv-rollout-0',
    startedAtMs: 192_000,
    completedAtMs: 198_000,
    pullNumber: 168,
    issueNumber: 5
  }));
  const afterSeeds = ['7', '8', '9', 'b', 'c'];
  const wave5Chains = afterSeeds.map((seed, idx) => toGovChain(buildBoundAuditChain({
    traceSeed: seed,
    commitSeed: seed,
    squashSeed: seed,
    deliveryId: `ghv-del-${idx + 1}`,
    startedAtMs: 205_000 + idx * 5_000,
    completedAtMs: 210_000 + idx * 5_000,
    pullNumber: 171 + idx,
    issueNumber: 10 + idx
  })));
  const ghVerifiedInput = buildValidReadoutInput({
    evaluatedHeadSha: wave5Chains[4].stages.mergeQueueSquash.squashCommitSha,
    evidenceMode: 'github-verified-cohort',
    cohortSource: 'github-verified-wave5-outcomes',
    liveAutonomousOutcomesCount: 0,
    auditChains: [...baselineChains, rolloutChain, ...wave5Chains],
    cohortInput: {
      cohortSource: 'github-verified-wave5-outcomes',
      beforeCohort: buildBaselineCohort({
        windowStartMs: 90_000,
        windowEndMs: 190_000,
        acceptedOutcomes: 5,
        distinctIssueNumbers: [1, 2, 3, 4, 5],
        mergedPullNumbers: [155, 156, 157, 158, 159],
        coveredLines: baselineChains.reduce((s, c) => s + c.stages.exactHeadValidation.lines, 0),
        totalLines: baselineChains.reduce((s, c) => s + c.stages.exactHeadValidation.lineTotal, 0),
        coveredBranches: baselineChains.reduce((s, c) => s + c.stages.exactHeadValidation.branches, 0),
        totalBranches: baselineChains.reduce((s, c) => s + c.stages.exactHeadValidation.branchTotal, 0),
        aiCreditsTotal: null
      }),
      afterCohort: buildCandidateCohort({
        acceptedOutcomes: 5,
        distinctIssueNumbers: [10, 11, 12, 13, 14],
        mergedPullNumbers: [171, 172, 173, 174, 175],
        coveredLines: wave5Chains.reduce((s, c) => s + c.stages.exactHeadValidation.lines, 0),
        totalLines: wave5Chains.reduce((s, c) => s + c.stages.exactHeadValidation.lineTotal, 0),
        coveredBranches: wave5Chains.reduce((s, c) => s + c.stages.exactHeadValidation.branches, 0),
        totalBranches: wave5Chains.reduce((s, c) => s + c.stages.exactHeadValidation.branchTotal, 0),
        medianCycleTimeMs: 300_000,
        aiCreditsTotal: null
      })
    },
    shippedCandidate: {
      proposalId: `bottleneck:${SF_REPO_ID}:${scBottleneckId}`,
      repositoryId: SF_REPO_ID,
      laneId: 'sf-velocity-lane',
      targetPaths: ['tools/engineering-factory/stage-latency.mjs'],
      squashCommitSha: rolloutChain.stages.mergeQueueSquash.squashCommitSha,
      pullNumber: 168,
      issueNumber: 5
    }
  });

  const missingSource = {...ghVerifiedInput};
  delete missingSource.cohortSource;
  assert.equal(evaluateKaizenCohortReadout(missingSource).reason, 'MISSING_COHORT_SOURCE');
  assert.equal(
    evaluateKaizenCohortReadout({...ghVerifiedInput, cohortSource: 'invalid'}).reason,
    'INVALID_COHORT_SOURCE'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortSource: 'synthetic-precohort-replay'
    }).reason,
    'INCONSISTENT_COHORT_SOURCE'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        beforeCohort: {...ghVerifiedInput.cohortInput.beforeCohort, aiCreditsTotal: 150},
        afterCohort: {...ghVerifiedInput.cohortInput.afterCohort, aiCreditsTotal: 150},
        cohortSource: 'synthetic-precohort-replay'
      }
    }).reason,
    'INCONSISTENT_COHORT_SOURCE'
  );
  const withoutCohortInputSource = {
    beforeCohort: {...ghVerifiedInput.cohortInput.beforeCohort, aiCreditsTotal: 150},
    afterCohort: {...ghVerifiedInput.cohortInput.afterCohort, aiCreditsTotal: 150}
  };
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: withoutCohortInputSource,
      shippedCandidate: {
        ...ghVerifiedInput.shippedCandidate,
        cohortSource: 'synthetic-precohort-replay'
      }
    }).reason,
    'INCONSISTENT_COHORT_SOURCE'
  );
  // Regression with cohortInput omitting cohortSource uses numeric AI credits when cohortSource is omitted on cohortInput
  const ghVerifiedRegressWithoutCohortInputSource = evaluateKaizenCohortReadout({
    ...ghVerifiedInput,
    cohortInput: {
      beforeCohort: withoutCohortInputSource.beforeCohort,
      afterCohort: {
        ...withoutCohortInputSource.afterCohort,
        reworkRateBps: 2500
      }
    }
  });
  assert.equal(ghVerifiedRegressWithoutCohortInputSource.valid, true);
  assert.equal(
    ghVerifiedRegressWithoutCohortInputSource.revertCandidateSpec.cohortSource,
    'github-verified-wave5-outcomes'
  );
  // Default github-verified-cohort without revisedExitContract keeps issue137ReadyToClose: false
  const ghVerifiedDefault = evaluateKaizenCohortReadout(ghVerifiedInput);
  assert.equal(ghVerifiedDefault.valid, true);
  assert.equal(ghVerifiedDefault.kaizenCohortVerified, true);
  assert.equal(ghVerifiedDefault.issue137ReadyToClose, false);
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      revisedExitContract: {ownerApprovedStreamlinedCohort: false, issueNumber: 137}
    }).reason,
    'INVALID_REVISED_EXIT_CONTRACT'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      auditChains: [buildBoundAuditChain({pullNumber: 168, issueNumber: 5}), ...wave5Chains]
    }).reason,
    'UNVERIFIED_CREDIT_ACCOUNTING_CLAIM'
  );
  const preMergeMainChain = structuredClone(rolloutChain);
  preMergeMainChain.stages.verifiedMain.observedMs =
    preMergeMainChain.stages.mergeQueueSquash.observedMs;
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      auditChains: [...baselineChains, preMergeMainChain, ...wave5Chains]
    }).reason,
    'PRE_MERGE_MAIN_RECEIPT_REJECTED'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        ...ghVerifiedInput.cohortInput,
        beforeCohort: {
          ...ghVerifiedInput.cohortInput.beforeCohort,
          mergedPullNumbers: [9000, 9001, 9002, 9003, 9004]
        }
      }
    }).reason,
    'UNVERIFIED_COHORT_ISSUE_PROVENANCE'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        ...ghVerifiedInput.cohortInput,
        beforeCohort: {
          ...ghVerifiedInput.cohortInput.beforeCohort,
          coveredLines: 499
        }
      }
    }).reason,
    'COHORT_COVERAGE_PROVENANCE_MISMATCH'
  );

  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      liveAutonomousOutcomesCount: 5
    }).reason,
    'INCONSISTENT_EVIDENCE_MODE'
  );
  const missingShipped = {...ghVerifiedInput};
  delete missingShipped.shippedCandidate;
  assert.equal(
    evaluateKaizenCohortReadout(missingShipped).reason,
    'MISSING_SHIPPED_CANDIDATE_META'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        ...ghVerifiedInput.cohortInput,
        beforeCohort: buildBaselineCohort({
          windowStartMs: 90_000,
          windowEndMs: 190_000,
          acceptedOutcomes: 4,
          distinctIssueNumbers: [1, 2, 3, 4],
          mergedPullNumbers: [155, 160, 161, 164],
          aiCreditsTotal: null
        })
      }
    }).reason,
    'INSUFFICIENT_VERIFIED_COHORT_OUTCOMES'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        cohortSource: 'github-verified-wave5-outcomes',
        beforeCohort: buildBaselineCohort({
          windowStartMs: 90_000,
          windowEndMs: 190_000,
          acceptedOutcomes: 5,
          aiCreditsTotal: null
        }),
        afterCohort: buildCandidateCohort({
          acceptedOutcomes: 5,
          medianCycleTimeMs: 300_000,
          aiCreditsTotal: null
        })
      }
    }).reason,
    'MISSING_COHORT_ISSUE_PROVENANCE'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        ...ghVerifiedInput.cohortInput,
        beforeCohort: {
          ...ghVerifiedInput.cohortInput.beforeCohort,
          windowStartMs: 100_000,
          windowEndMs: 200_000
        }
      }
    }).reason,
    'CANDIDATE_MERGED_BEFORE_BASELINE_END'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        ...ghVerifiedInput.cohortInput,
        beforeCohort: {
          ...ghVerifiedInput.cohortInput.beforeCohort,
          mergedPullNumbers: [155, 160, 161, 164, 168]
        }
      }
    }).reason,
    'CANDIDATE_MERGED_BEFORE_BASELINE_END'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      shippedCandidate: {
        ...ghVerifiedInput.shippedCandidate,
        squashCommitSha: wave5Chains[4].stages.mergeQueueSquash.squashCommitSha,
        pullNumber: 175,
        issueNumber: 14
      }
    }).reason,
    'CANDIDATE_NOT_SHIPPED_BEFORE_COHORT'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        ...ghVerifiedInput.cohortInput,
        afterCohort: {
          ...ghVerifiedInput.cohortInput.afterCohort,
          mergedPullNumbers: [171, 172, 173, 174, 999]
        }
      }
    }).reason,
    'UNVERIFIED_COHORT_ISSUE_PROVENANCE'
  );
  assert.equal(
    evaluateKaizenCohortReadout({
      ...ghVerifiedInput,
      cohortInput: {
        ...ghVerifiedInput.cohortInput,
        afterCohort: {
          ...ghVerifiedInput.cohortInput.afterCohort,
          distinctIssueNumbers: [10, 11, 12, 13, 999]
        }
      }
    }).reason,
    'UNVERIFIED_COHORT_ISSUE_PROVENANCE'
  );
});

test('docs/evidence/m02-07-kaizen-audit-cohort.json deterministically verifies Pre-Kaizen Waves 3-4 vs Post-Kaizen Wave 5 on main @ 4a4c6aeb with honest cohortSource attribution', () => {
  const receiptUrl = new URL('../../docs/evidence/m02-07-kaizen-audit-cohort.json', import.meta.url);
  const rawReceipt = readFileSync(receiptUrl, 'utf8');
  const receipt = JSON.parse(rawReceipt);

  assert.equal(receipt.milestone, 'M02.07');
  assert.equal(receipt.issueNumber, 137);
  assert.equal(receipt.repository, 'Jamula/SoftwareFactory');
  assert.equal(receipt.repositoryId, SF_REPO_ID);
  assert.equal(receipt.evaluatedMainHead, '4a4c6aeb5489921a84968840a8d1187d14c91108');
  assert.equal(receipt.cohortSource, 'github-verified-wave5-outcomes');
  assert.equal(receipt.liveExecutionDisclosure.evidenceMode, 'github-verified-cohort');
  assert.equal(receipt.liveExecutionDisclosure.cohortSource, 'github-verified-wave5-outcomes');
  assert.equal(receipt.liveExecutionDisclosure.syntheticReplayOnly, false);
  assert.equal(receipt.liveExecutionDisclosure.verifiedCohortOutcomesCount, 6);
  assert.equal(receipt.liveExecutionDisclosure.liveAutonomousOutcomesCount, 0);
  assert.equal(receipt.liveExecutionDisclosure.kaizenCohortVerified, true);
  assert.equal(receipt.liveExecutionDisclosure.liveCohortVerified, false);
  assert.equal(receipt.liveExecutionDisclosure.unattendedGhAwDispatchVerified, false);
  assert.equal(receipt.liveExecutionDisclosure.issue137ReadyToClose, true);
  assert.equal(receipt.observedWaves3To4Signals.length, 3);

  const pr168Chain = receipt.readoutInput.auditChains.find(
    c => c.pullNumber === 168 && c.stages.eventDelivery.repositoryId === SF_REPO_ID
  );
  assert.equal(pr168Chain.stages.exactHeadValidation.ciReceiptId, 'job-140876091369');
  assert.equal(pr168Chain.stages.exactHeadValidation.codeqlReceiptId, 'run-46111508430');
  assert.equal(pr168Chain.stages.exactHeadValidation.coverageReceiptId, 'job-140876259372');
  assert.equal(pr168Chain.stages.verifiedMain.receiptId, 'run-46112285635');

  const pr171Chain = receipt.readoutInput.auditChains.find(
    c => c.pullNumber === 171 && c.stages.eventDelivery.repositoryId === SF_REPO_ID
  );
  assert.equal(pr171Chain.stages.verifiedMain.receiptId, 'run-46118347465');
  assert.equal(
    pr171Chain.stages.verifiedMain.observedMs > pr171Chain.stages.mergeQueueSquash.observedMs,
    true
  );

  // Direct replay across queryCausalAuditTrail, proposeOptimisticImprovements, and verifyCohortImprovementOrRollback
  const auditRes = queryCausalAuditTrail(receipt.readoutInput.auditChains, {repositoryId: SF_REPO_ID});
  assert.equal(auditRes.valid, true);
  assert.equal(auditRes.totalRepositoryChains, 13);
  assert.equal(auditRes.isolatedOutCount, 1);

  // Confirm all required exact-head-reviewed issues (#5, #6, #8, #9, #10, #11, #13, #14, #137) are verified in auditTrail
  const verifiedIssues = new Set(auditRes.records.map(r => r.issueNumber));
  for (const requiredIssue of [5, 6, 8, 9, 10, 11, 13, 14, 137]) {
    assert.equal(verifiedIssues.has(requiredIssue), true, `missing issue #${requiredIssue}`);
  }
  const verifiedPulls = new Set(auditRes.records.map(r => r.pullNumber));
  for (const requiredPr of [160, 161, 164, 166, 167, 168, 171, 172, 173, 175, 177, 178, 179]) {
    assert.equal(verifiedPulls.has(requiredPr), true, `missing PR #${requiredPr}`);
  }

  const propRes = proposeOptimisticImprovements(receipt.readoutInput.proposalInput);
  assert.equal(propRes.valid, true);
  assert.deepEqual(
    propRes.proposals.map(p => p.proposalId),
    receipt.expectedReadoutSummary.proposalCounts.proposalIds
  );
  assert.deepEqual(
    propRes.proposals.filter(p => p.requiresHumanApproval).map(p => p.proposalId),
    receipt.expectedReadoutSummary.proposalCounts.humanApprovalProposalIds
  );
  assert.deepEqual(
    propRes.deferredByOverlap.map(d => d.proposalId),
    receipt.expectedReadoutSummary.proposalCounts.deferredProposalIds
  );

  const cohortRes = verifyCohortImprovementOrRollback(receipt.readoutInput.cohortInput);
  assert.deepEqual(cohortRes, receipt.expectedReadoutSummary.cohortVerdict);
  assert.equal(cohortRes.cohortSource, 'github-verified-wave5-outcomes');
  assert.equal(cohortRes.beforeDistinctIssues >= 5, true);
  assert.equal(cohortRes.afterDistinctIssues >= 5, true);

  // Full bound readout replay on 1371a40aa7958fdd9dfe1dbe549952f62adeeae8
  const readout = evaluateKaizenCohortReadout(receipt.readoutInput);
  assert.equal(readout.valid, receipt.expectedReadoutSummary.valid);
  assert.equal(readout.shadow, receipt.expectedReadoutSummary.shadow);
  assert.equal(readout.readOnly, receipt.expectedReadoutSummary.readOnly);
  assert.equal(readout.liveMutation, receipt.expectedReadoutSummary.liveMutation);
  assert.equal(readout.directMainMutation, receipt.expectedReadoutSummary.directMainMutation);
  assert.equal(readout.autoPolicyMutation, receipt.expectedReadoutSummary.autoPolicyMutation);
  assert.equal(readout.reason, receipt.expectedReadoutSummary.reason);
  assert.equal(readout.repositoryId, receipt.expectedReadoutSummary.repositoryId);
  assert.equal(readout.evaluatedHeadSha, receipt.expectedReadoutSummary.evaluatedHeadSha);
  assert.equal(readout.evidenceMode, receipt.expectedReadoutSummary.evidenceMode);
  assert.equal(readout.cohortSource, receipt.expectedReadoutSummary.cohortSource);
  assert.equal(readout.syntheticReplayOnly, receipt.expectedReadoutSummary.syntheticReplayOnly);
  assert.equal(
    readout.verifiedCohortOutcomesCount,
    receipt.expectedReadoutSummary.verifiedCohortOutcomesCount
  );
  assert.equal(readout.liveAutonomousOutcomesCount, receipt.expectedReadoutSummary.liveAutonomousOutcomesCount);
  assert.equal(readout.kaizenCohortVerified, receipt.expectedReadoutSummary.kaizenCohortVerified);
  assert.equal(readout.liveCohortVerified, receipt.expectedReadoutSummary.liveCohortVerified);
  assert.equal(readout.issue137ReadyToClose, receipt.expectedReadoutSummary.issue137ReadyToClose);
  assert.equal(readout.readoutStatus, receipt.expectedReadoutSummary.readoutStatus);
  assert.deepEqual(readout.gatePipelineRequired, receipt.expectedReadoutSummary.gatePipelineRequired);
  assert.equal(readout.revertCandidateSpec, null);

  const {records: _omittedRecords, ...actualProvenanceCounts} = readout.provenanceSummary;
  assert.deepEqual(actualProvenanceCounts, receipt.expectedReadoutSummary.provenanceCounts);
  assert.equal(readout.proposalSummary.totalProposals, receipt.expectedReadoutSummary.proposalCounts.totalProposals);
  assert.equal(
    readout.proposalSummary.repositoryProposalsCount,
    receipt.expectedReadoutSummary.proposalCounts.repositoryProposalsCount
  );
  assert.equal(
    readout.proposalSummary.humanApprovalRequiredCount,
    receipt.expectedReadoutSummary.proposalCounts.humanApprovalRequiredCount
  );
  assert.equal(
    readout.proposalSummary.standardCandidateCount,
    receipt.expectedReadoutSummary.proposalCounts.standardCandidateCount
  );
  assert.equal(readout.proposalSummary.deferredCount, receipt.expectedReadoutSummary.proposalCounts.deferredCount);

  // Regression drills: governed #168 readout rollback + governed Wave 5 #174 & standard Wave 5 #178 revert specs
  const governedRegression = evaluateKaizenCohortReadout({
    ...receipt.readoutInput,
    cohortInput: {
      cohortSource: 'github-verified-wave5-outcomes',
      beforeCohort: receipt.readoutInput.cohortInput.beforeCohort,
      afterCohort: receipt.regressionDrill.regressionAfterCohort
    }
  });
  assert.equal(governedRegression.valid, true);
  assert.equal(governedRegression.readoutStatus, receipt.expectedRegressionDrillSummary.readoutStatus);
  assert.equal(governedRegression.cohortVerdict.rollbackRequired, true);
  assert.deepEqual(
    governedRegression.cohortVerdict.rollbackReasons,
    receipt.expectedRegressionDrillSummary.rollbackReasons
  );
  assert.equal(governedRegression.kaizenCohortVerified, false);
  assert.equal(governedRegression.liveCohortVerified, false);
  assert.equal(governedRegression.issue137ReadyToClose, false);
  for (const [key, expectedVal] of Object.entries(receipt.expectedRegressionDrillSummary.governedRevertSpec)) {
    assert.deepEqual(governedRegression.revertCandidateSpec[key], expectedVal, `governedRevertSpec.${key}`);
  }

  const pr178Chain = receipt.readoutInput.auditChains.find(
    c => c.pullNumber === 178 && c.stages.eventDelivery.repositoryId === SF_REPO_ID
  );
  const standardRevertSpec = buildAutomaticRevertCandidateSpec(governedRegression.cohortVerdict, {
    ...receipt.regressionDrill.standardWave5ShippedCandidate,
    provenanceChain: {stages: pr178Chain.stages}
  });
  assert.equal(standardRevertSpec.valid, true);
  for (const [key, expectedVal] of Object.entries(receipt.expectedRegressionDrillSummary.standardRevertSpec)) {
    assert.deepEqual(standardRevertSpec[key], expectedVal, `standardRevertSpec.${key}`);
  }
});

test('verifies default-off revocable consent, quarantines untrusted/unattributed receipts, and aggregates cross-consumer learning fail-closed', () => {
  assert.equal(CONSUMER_TELEMETRY_CONSENT_SCHEMA_VERSION, 1);
  assert.equal(CONSUMER_TELEMETRY_RECEIPT_SCHEMA_VERSION, 1);
  assert.equal(MIN_CROSS_CONSUMER_REPOSITORIES, 2);
  assert.deepEqual(CONSUMER_TELEMETRY_INPUT_LIMITS, {
    maxTrustedWorkflowShas: 64,
    maxConsumers: 64,
    maxReceipts: 2000
  });
  assert.equal(Object.isFrozen(CONSUMER_TELEMETRY_INPUT_LIMITS), true);
  assert.deepEqual(BILLING_ATTRIBUTION_SCOPES, ['repository', 'account', 'unverified']);
  assert.deepEqual(CONSUMER_RECEIPT_EVIDENCE_CLASSES, [
    'verified-autonomous-outcome',
    'synthetic-fixture',
    'historical-github-proxy'
  ]);
  assert.equal(ALLOWED_TELEMETRY_CONSENT_CATEGORIES.includes('milestone-eta-drift'), true);
  assert.deepEqual(MILESTONE_FORECAST_STATES, [
    'accepted-complete',
    'open',
    'overdue',
    'cancelled',
    'issue-closed-unaccepted',
    'missing-evidence'
  ]);

  const SPELLBOOK_ID = 200011;
  const FAMILYTREE_ID = 200036;
  const FAMILYHUB_ID = 200012;
  const WORKFLOW_SHA = '1'.repeat(40);
  const POLICY_SHA_A = 'a'.repeat(40);
  const POLICY_SHA_B = 'b'.repeat(40);
  const HEAD_SHA = 'c'.repeat(40);
  const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
  const NOW = 1_800_000_000_000;

  const makeConsent = (overrides = {}) => ({
    schemaVersion: 1,
    enabled: true,
    consentVersion: 1,
    scope: 'sanitized-stage-and-gate-receipts',
    targetFactoryRepository: 'Jamula/SoftwareFactory',
    targetFactoryRepositoryId: SF_REPO_ID,
    retentionDays: 30,
    allowedCategories: [
      'stage-latency',
      'gate-outcomes',
      'coverage-counts',
      'rework-counts',
      'onboarding-usability',
      'milestone-eta-drift'
    ],
    ...overrides
  });
  const makeContext = (overrides = {}) => ({
    repositoryId: SPELLBOOK_ID,
    repositorySlug: 'example/spellbook',
    defaultBranch: 'main',
    policyCommitSha: POLICY_SHA_A,
    policySource: 'trusted-default-branch',
    ...overrides
  });

  // Default-off, separate from "go" autonomous delivery, 1-commit revocation, and untrusted source rejection
  assert.equal(verifyConsumerTelemetryConsent(undefined, makeContext()).reason, 'CONSENT_DEFAULT_OFF');
  assert.equal(
    verifyConsumerTelemetryConsent(null, makeContext({autonomousDeliveryAuthorized: true})).reason,
    'SEPARATE_TELEMETRY_CONSENT_REQUIRED'
  );
  assert.equal(
    verifyConsumerTelemetryConsent(
      makeConsent({enabled: false}),
      makeContext({autonomousDeliveryAuthorized: true})
    ).reason,
    'SEPARATE_TELEMETRY_CONSENT_REQUIRED'
  );
  assert.equal(
    verifyConsumerTelemetryConsent(makeConsent({enabled: false}), makeContext()).reason,
    'CONSENT_DEFAULT_OFF'
  );
  assert.equal(
    verifyConsumerTelemetryConsent(
      makeConsent({enabled: false, allowedCategories: []}),
      makeContext()
    ).reason,
    'CONSENT_DEFAULT_OFF'
  );
  assert.equal(
    verifyConsumerTelemetryConsent(makeConsent({revoked: true}), makeContext()).reason,
    'CONSENT_REVOKED'
  );
  assert.equal(
    verifyConsumerTelemetryConsent(
      makeConsent({revoked: true, allowedCategories: []}),
      makeContext()
    ).reason,
    'CONSENT_REVOKED'
  );
  assert.equal(
    verifyConsumerTelemetryConsent(makeConsent(), makeContext({policySource: 'pull-request-head'})).reason,
    'UNTRUSTED_CONSENT_SOURCE'
  );
  for (const badCtx of [
    null,
    makeContext({repositorySlug: 'bad slug'}),
    makeContext({repositorySlug: 'example/repo.git'}),
    makeContext({defaultBranch: 'bad..branch'}),
    makeContext({repositoryId: SF_REPO_ID, repositorySlug: 'example/not-factory'}),
    makeContext({autonomousDeliveryAuthorized: 'yes'})
  ]) {
    assert.equal(verifyConsumerTelemetryConsent(makeConsent(), badCtx).reason, 'INVALID_CONSENT_CONTEXT');
  }
  for (const badConsent of [
    makeConsent({retentionDays: 91}),
    makeConsent({allowedCategories: []}),
    makeConsent({allowedCategories: ['unknown-cat']}),
    makeConsent({targetFactoryRepositoryId: 999}),
    makeConsent({revoked: 'yes'})
  ]) {
    assert.equal(verifyConsumerTelemetryConsent(badConsent, makeContext()).reason, 'INVALID_CONSENT_CONTRACT');
  }
  const verifiedConsent = verifyConsumerTelemetryConsent(makeConsent(), makeContext());
  assert.equal(verifiedConsent.consented, true);
  assert.equal(verifiedConsent.liveExport, false);
  assert.equal(verifiedConsent.liveActivation, false);

  const makeSpanId = idx => Number(idx).toString(16).padStart(16, '0');
  const makeTraceparent = idx => `00-${TRACE_ID}-${makeSpanId(idx)}-01`;

  const makeExecReceipt = (repoId, idx, extra = {}) =>
    createExecutionReceipt({
      source: 'github-hosted',
      repositoryId: repoId,
      receiptId: `rcpt-${repoId}-${idx}`,
      observedMs: NOW - 5_000,
      stage: 'acceptance',
      outcome: 'eligible',
      reason: 'NONE',
      durationMs: 10_000,
      stages: {
        ci: 90_000,
        'merge-shadow': 140_000,
        acceptance: 10_000
      },
      quota: {verified: false},
      cost: {verified: false},
      humanTouches: {verified: true, count: 0},
      correlation: {traceId: TRACE_ID, spanId: makeSpanId(idx)},
      ...extra
    });

  const makeConsumerReceipt = (repoId, idx, policySha, overrides = {}) => ({
    schemaVersion: 1,
    receiptId: `rcpt-${repoId}-${idx}`,
    repositoryId: repoId,
    evidenceClass: 'verified-autonomous-outcome',
    milestoneBucket: 'onboarding',
    observedAtMs: NOW - 5_000,
    consentBinding: {
      consentVersion: 1,
      policyCommitSha: policySha,
      defaultBranchRef: 'main'
    },
    provenance: {
      runnerEnvironment: 'github-hosted',
      callerRepositoryId: repoId,
      calledWorkflowRepoId: SF_REPO_ID,
      calledWorkflowId: 'reusable-kpi-telemetry',
      pinnedWorkflowSha: WORKFLOW_SHA,
      headCommitSha: HEAD_SHA,
      exactHeadVerified: true,
      traceparent: makeTraceparent(idx)
    },
    billingAttribution: {
      actionsCompute: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account'},
      artifactStorage: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account-pooled'},
      cloudSandbox: {attributionScope: 'account', sandboxSeconds: null},
      aiCredits: {attributionScope: 'account', aiCreditsUsed: null, incrementalBilledUsdCents: null},
      accountHardStopStatus: 'verified-enforced'
    },
    executionReceipt: makeExecReceipt(repoId, idx),
    gateSummary: {
      headCommitSha: HEAD_SHA,
      coveredLines: 980,
      totalLines: 1000,
      coveredBranches: 920,
      totalBranches: 1000,
      minLinePct: 97,
      minBranchPct: 90,
      requiredChecksPassed: true,
      exactHeadApprovedReview: true,
      securityClear: true,
      gateBypasses: 0,
      candidateRounds: 2,
      reworkRounds: 1
    },
    ...overrides
  });

  // Invalid top-level ingestion inputs, coverage floors, and duplicate/untrusted consumer registry entries
  assert.equal(verifyAndQuarantineConsumerReceipts(null).reason, 'INVALID_INGESTION_INPUT');
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      nowMs: NOW,
      maxAgeMs: 60_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: [{bad: true}],
      receipts: []
    }).reason,
    'INVALID_CONSUMER_ENTRY'
  );
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      nowMs: NOW,
      maxAgeMs: 60_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: [{...makeContext({policySource: 'fork-branch'}), requiredCoverage: {minLinePct: 97, minBranchPct: 90}}],
      receipts: []
    }).reason,
    'UNTRUSTED_CONSENT_SOURCE'
  );
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      nowMs: NOW,
      maxAgeMs: 60_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: [{...makeContext(), requiredCoverage: {minLinePct: 94, minBranchPct: 90}}],
      receipts: []
    }).reason,
    'INVALID_CONSUMER_COVERAGE_POLICY'
  );
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      nowMs: NOW,
      maxAgeMs: 60_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: [
        {...makeContext(), requiredCoverage: {minLinePct: 97, minBranchPct: 90}},
        {...makeContext(), requiredCoverage: {minLinePct: 97, minBranchPct: 90}}
      ],
      receipts: []
    }).reason,
    'DUPLICATE_CONSUMER_REGISTRATION'
  );

  // Quarantine classification across privacy, consent, provenance, billing, gate, forecast, synthetic, and proxy classes
  const runtimePat = ['github', '_pat_', 'Z'.repeat(24)].join('');
  const runtimeSlack = ['xox', 'b-', '1'.repeat(12)].join('');
  const runtimeGoogle = ['AI', 'za', 'B'.repeat(24)].join('');
  const runtimeGitlab = ['gl', 'pat-', 'C'.repeat(16)].join('');
  const getterReceipt = makeConsumerReceipt(SPELLBOOK_ID, 90, POLICY_SHA_A);
  Object.defineProperty(getterReceipt, 'observedAtMs', {
    enumerable: true,
    get() {
      return NOW - 5_000;
    }
  });

  const DRIFT_ONLY_REPO_ID = 200099;
  const consumers = [
    {
      ...makeContext({repositoryId: SPELLBOOK_ID, repositorySlug: 'example/spellbook', policyCommitSha: POLICY_SHA_A}),
      requiredCoverage: {minLinePct: 97, minBranchPct: 90},
      telemetryLearning: makeConsent({
        allowedCategories: ['stage-latency', 'gate-outcomes', 'coverage-counts', 'rework-counts']
      })
    },
    {
      ...makeContext({repositoryId: FAMILYTREE_ID, repositorySlug: 'example/family-tree', policyCommitSha: POLICY_SHA_B}),
      requiredCoverage: {minLinePct: 95, minBranchPct: 90},
      telemetryLearning: makeConsent({revoked: true})
    },
    {
      ...makeContext({repositoryId: FAMILYHUB_ID, repositorySlug: 'example/family-hub', policyCommitSha: POLICY_SHA_B}),
      requiredCoverage: {minLinePct: 100, minBranchPct: 100},
      autonomousDeliveryAuthorized: true
    },
    {
      ...makeContext({repositoryId: DRIFT_ONLY_REPO_ID, repositorySlug: 'example/drift-only', policyCommitSha: POLICY_SHA_A}),
      requiredCoverage: {minLinePct: 95, minBranchPct: 90},
      telemetryLearning: makeConsent({
        allowedCategories: ['milestone-eta-drift']
      })
    }
  ];

  const syntheticExec = makeExecReceipt(SPELLBOOK_ID, 70, {source: 'synthetic'});
  // Same ID/span as validVerified (idx 1) in synthetic-fixture class must NOT suppress verified ingestion
  const sameIdSyntheticReceipt = makeConsumerReceipt(SPELLBOOK_ID, 1, POLICY_SHA_A, {
    evidenceClass: 'synthetic-fixture',
    provenance: {
      ...makeConsumerReceipt(SPELLBOOK_ID, 1, POLICY_SHA_A).provenance,
      runnerEnvironment: 'synthetic'
    },
    executionReceipt: makeExecReceipt(SPELLBOOK_ID, 1, {source: 'synthetic'})
  });
  const proxyReceipt = makeConsumerReceipt(SPELLBOOK_ID, 71, POLICY_SHA_A, {
    evidenceClass: 'historical-github-proxy',
    gateSummary: null
  });
  const syntheticReceipt = makeConsumerReceipt(SPELLBOOK_ID, 70, POLICY_SHA_A, {
    evidenceClass: 'synthetic-fixture',
    provenance: {
      ...makeConsumerReceipt(SPELLBOOK_ID, 70, POLICY_SHA_A).provenance,
      runnerEnvironment: 'synthetic'
    },
    executionReceipt: syntheticExec
  });
  const validVerified = makeConsumerReceipt(SPELLBOOK_ID, 1, POLICY_SHA_A);

  const quarantineRun = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 600_000,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers,
    receipts: [
      sameIdSyntheticReceipt,
      validVerified,
      validVerified,
      {...validVerified, receiptId: 'rewrapped-exec-id'},
      syntheticReceipt,
      proxyReceipt,
      new Proxy(validVerified, {}),
      getterReceipt,
      123,
      {...validVerified, receiptId: 'ui-leak', title: 'Secret issue title'},
      {...validVerified, receiptId: 'array-ui-leak', extraList: [{url: 'https://example.test'}]},
      {...validVerified, receiptId: runtimePat},
      {...validVerified, receiptId: `id_${runtimeSlack}`},
      {...validVerified, receiptId: `id_${runtimeGoogle}`},
      {...validVerified, receiptId: `id_${runtimeGitlab}`},
      {...validVerified, receiptId: 'secret-leak', milestoneBucket: runtimePat},
      {...validVerified, receiptId: 'bad-schema', schemaVersion: 2},
      makeConsumerReceipt(999999, 2, POLICY_SHA_A),
      makeConsumerReceipt(FAMILYTREE_ID, 3, POLICY_SHA_B),
      makeConsumerReceipt(FAMILYHUB_ID, 4, POLICY_SHA_B),
      makeConsumerReceipt(SPELLBOOK_ID, 5, POLICY_SHA_B),
      makeConsumerReceipt(SPELLBOOK_ID, 6, POLICY_SHA_A, {observedAtMs: NOW + 100}),
      makeConsumerReceipt(SPELLBOOK_ID, 7, POLICY_SHA_A, {
        provenance: {...validVerified.provenance, runnerEnvironment: 'self-hosted'}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 8, POLICY_SHA_A, {
        provenance: {...validVerified.provenance, traceparent: 'bad-trace'}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 9, POLICY_SHA_A, {
        provenance: {...validVerified.provenance, callerRepositoryId: FAMILYTREE_ID}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 10, POLICY_SHA_A, {
        provenance: {...validVerified.provenance, pinnedWorkflowSha: '2'.repeat(40)}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 11, POLICY_SHA_A, {
        billingAttribution: {bad: true}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 12, POLICY_SHA_A, {
        billingAttribution: {
          ...validVerified.billingAttribution,
          accountHardStopStatus: 'invalid'
        }
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 13, POLICY_SHA_A, {
        billingAttribution: {
          ...validVerified.billingAttribution,
          aiCredits: {attributionScope: 'account', aiCreditsUsed: 0, incrementalBilledUsdCents: 0}
        }
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 14, POLICY_SHA_A, {
        billingAttribution: {
          ...validVerified.billingAttribution,
          cloudSandbox: {attributionScope: 'unverified', sandboxSeconds: 0}
        }
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 15, POLICY_SHA_A, {
        billingAttribution: {
          ...validVerified.billingAttribution,
          aiCredits: {attributionScope: 'repository', aiCreditsUsed: 10, incrementalBilledUsdCents: 5}
        }
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 150, POLICY_SHA_A, {
        billingAttribution: {
          ...validVerified.billingAttribution,
          actionsCompute: {attributionScope: 'repository', billedEntityScope: 'unknown'}
        }
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 151, POLICY_SHA_A, {
        billingAttribution: {
          ...validVerified.billingAttribution,
          artifactStorage: {
            attributionScope: 'unverified',
            billedEntityScope: 'caller-owner-account-pooled'
          }
        }
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 16, POLICY_SHA_A, {
        executionReceipt: {...validVerified.executionReceipt, observedMs: NOW - 9_999}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 17, POLICY_SHA_A, {
        provenance: {...makeConsumerReceipt(SPELLBOOK_ID, 17, POLICY_SHA_A).provenance, exactHeadVerified: false}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 18, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, headCommitSha: 'e'.repeat(40)}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 19, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, minLinePct: 80}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 190, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, minLinePct: 95, coveredLines: 960}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 20, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, coveredLines: 10, totalLines: null}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 21, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, securityClear: 'yes'}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 22, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, gateBypasses: -1}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 23, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, candidateRounds: 2, reworkRounds: 5}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 24, POLICY_SHA_A, {
        gateSummary: {...validVerified.gateSummary, gateBypasses: 1}
      }),
      makeConsumerReceipt(SPELLBOOK_ID, 25, POLICY_SHA_A, {
        forecastDriftSummary: {
          velocitySampleCount: 5,
          milestoneState: 'accepted-complete',
          scopeChanged: false,
          baselineForecastDriftMs: 0,
          revisedForecastDriftMs: 0,
          ownerTargetDriftMs: 0
        }
      }),
      // Partial consent enforcement on DRIFT_ONLY_REPO_ID (consented only to milestone-eta-drift, including unprojected queue stage)
      makeConsumerReceipt(DRIFT_ONLY_REPO_ID, 401, POLICY_SHA_A),
      makeConsumerReceipt(DRIFT_ONLY_REPO_ID, 406, POLICY_SHA_A, {
        executionReceipt: makeExecReceipt(DRIFT_ONLY_REPO_ID, 406, {
          stage: 'queue',
          outcome: 'unknown',
          reason: 'NONE',
          durationMs: null,
          stages: {queue: 120_000}
        }),
        gateSummary: null
      }),
      makeConsumerReceipt(DRIFT_ONLY_REPO_ID, 402, POLICY_SHA_A, {
        executionReceipt: makeExecReceipt(DRIFT_ONLY_REPO_ID, 402, {
          durationMs: null,
          stages: {acceptance: null}
        }),
        gateSummary: null
      }),
      makeConsumerReceipt(DRIFT_ONLY_REPO_ID, 403, POLICY_SHA_A, {
        executionReceipt: makeExecReceipt(DRIFT_ONLY_REPO_ID, 403, {
          outcome: 'unknown',
          reason: 'NONE',
          durationMs: null,
          stages: {acceptance: null}
        }),
        gateSummary: {
          headCommitSha: HEAD_SHA,
          coveredLines: 960,
          totalLines: 1000,
          coveredBranches: 910,
          totalBranches: 1000,
          minLinePct: 95,
          minBranchPct: 90,
          requiredChecksPassed: null,
          exactHeadApprovedReview: null,
          securityClear: null,
          gateBypasses: null,
          candidateRounds: null,
          reworkRounds: null
        }
      }),
      makeConsumerReceipt(DRIFT_ONLY_REPO_ID, 404, POLICY_SHA_A, {
        executionReceipt: makeExecReceipt(DRIFT_ONLY_REPO_ID, 404, {
          outcome: 'unknown',
          reason: 'NONE',
          durationMs: null,
          stages: {acceptance: null}
        }),
        gateSummary: {
          headCommitSha: HEAD_SHA,
          coveredLines: null,
          totalLines: null,
          coveredBranches: null,
          totalBranches: null,
          minLinePct: 95,
          minBranchPct: 90,
          requiredChecksPassed: null,
          exactHeadApprovedReview: null,
          securityClear: null,
          gateBypasses: null,
          candidateRounds: 2,
          reworkRounds: 1
        }
      }),
      makeConsumerReceipt(DRIFT_ONLY_REPO_ID, 405, POLICY_SHA_A, {
        executionReceipt: makeExecReceipt(DRIFT_ONLY_REPO_ID, 405, {
          outcome: 'unknown',
          reason: 'NONE',
          durationMs: null,
          stages: {acceptance: null}
        }),
        gateSummary: null,
        forecastDriftSummary: {
          velocitySampleCount: 1,
          milestoneState: 'accepted-complete',
          scopeChanged: false,
          baselineForecastDriftMs: -30_000,
          revisedForecastDriftMs: -15_000,
          ownerTargetDriftMs: -10_000
        }
      })
    ]
  });

  assert.equal(quarantineRun.valid, true);
  assert.equal(quarantineRun.liveExport, false);
  assert.equal(quarantineRun.transportStatus, 'OFFLINE_SYNTHETIC_ONLY');
  assert.equal(quarantineRun.acceptedVerified.length, 2);
  assert.equal(quarantineRun.quarantinedSynthetic.length, 2);
  assert.equal(quarantineRun.quarantinedHistoricalProxy.length, 1);
  // Ensure secret-like receiptId is scrubbed to null in quarantinedRejected
  assert.equal(
    quarantineRun.quarantinedRejected.some(r => r.receiptId === runtimePat),
    false
  );
  assert.equal(
    quarantineRun.quarantinedRejected
      .filter(r => r.quarantineReason === 'PRIVACY_BOUNDARY_VIOLATION')
      .every(r => r.receiptId === null),
    true
  );
  const rejectedReasons = new Set(quarantineRun.quarantinedRejected.map(r => r.quarantineReason));
  for (const code of [
    'DUPLICATE_RECEIPT_ID',
    'DUPLICATE_EXECUTION_RECEIPT',
    'MALFORMED_RECEIPT',
    'PRIVACY_BOUNDARY_VIOLATION',
    'INVALID_RECEIPT_SCHEMA',
    'UNAUTHORIZED_REPOSITORY',
    'CONSENT_REVOKED',
    'SEPARATE_TELEMETRY_CONSENT_REQUIRED',
    'CONSENT_COMMIT_MISMATCH',
    'STALE_OR_FUTURE_RECEIPT',
    'UNTRUSTED_PROVENANCE',
    'PROVENANCE_IDENTITY_MISMATCH',
    'UNTRUSTED_WORKFLOW_PIN',
    'INVALID_BILLING_ATTRIBUTION',
    'UNVERIFIED_ZERO_OR_ATTRIBUTION_FORBIDDEN',
    'INCREMENTAL_SPEND_NONZERO',
    'INVALID_EXECUTION_RECEIPT',
    'SOURCE_PROVENANCE_MISMATCH',
    'INVALID_GATE_SUMMARY',
    'CONSUMER_COVERAGE_GATE_WEAKENED',
    'GATE_BYPASS_DETECTED',
    'CATEGORY_NOT_CONSENTED'
  ]) {
    assert.equal(rejectedReasons.has(code), true, `missing quarantine reason ${code}`);
  }
  assert.deepEqual(
    quarantineRun.quarantinedRejected
      .filter(r => [`rcpt-${SPELLBOOK_ID}-150`, `rcpt-${SPELLBOOK_ID}-151`].includes(r.receiptId))
      .map(r => [r.receiptId, r.quarantineReason]),
    [
      [`rcpt-${SPELLBOOK_ID}-150`, 'INVALID_BILLING_ATTRIBUTION'],
      [`rcpt-${SPELLBOOK_ID}-151`, 'INVALID_BILLING_ATTRIBUTION']
    ]
  );

  // Forecast drift validation when milestone-eta-drift IS consented + cross-consumer aggregation
  const factoryLanes = [
    {
      laneId: 'sf-velocity-ci',
      repositoryId: SF_REPO_ID,
      scope: 'factory-velocity',
      ownedPaths: ['tools/engineering-factory/stage-latency.mjs']
    },
    {
      laneId: 'sf-velocity-governed',
      repositoryId: SF_REPO_ID,
      scope: 'factory-velocity',
      contractDomain: 'workflow',
      ownedPaths: ['.github/workflows/shadow-tests.yml']
    },
    {
      laneId: 'sf-knowledge-lane',
      repositoryId: SF_REPO_ID,
      scope: 'knowledge-map',
      ownedPaths: ['docs/curated-lessons-memory.md']
    }
  ];

  // Guardrails on cross-consumer lanes & inputs
  assert.equal(aggregateCrossConsumerFactoryLearning(null).reason, 'INVALID_CROSS_CONSUMER_INPUT');
  assert.equal(
    aggregateCrossConsumerFactoryLearning({
      ingestionInput: {nowMs: NOW, maxAgeMs: 60_000, trustedWorkflowShas: [WORKFLOW_SHA], consumers, receipts: []},
      factoryKnowledgeLanes: factoryLanes,
      minConsentedRepositories: 1
    }).reason,
    'INVALID_CROSS_CONSUMER_INPUT'
  );
  assert.equal(
    aggregateCrossConsumerFactoryLearning({
      ingestionInput: {nowMs: NOW, maxAgeMs: 60_000, trustedWorkflowShas: [WORKFLOW_SHA], consumers, receipts: []},
      factoryKnowledgeLanes: [{laneId: '', repositoryId: SF_REPO_ID, scope: 'factory-velocity', ownedPaths: ['docs']}]
    }).reason,
    'INVALID_KNOWLEDGE_LANE'
  );
  assert.equal(
    aggregateCrossConsumerFactoryLearning({
      ingestionInput: {nowMs: NOW, maxAgeMs: 60_000, trustedWorkflowShas: [WORKFLOW_SHA], consumers, receipts: []},
      factoryKnowledgeLanes: [{...factoryLanes[0], contractDomain: 'bogus'}]
    }).reason,
    'INVALID_KNOWLEDGE_LANE'
  );
  assert.equal(
    aggregateCrossConsumerFactoryLearning({
      ingestionInput: {nowMs: NOW, maxAgeMs: 60_000, trustedWorkflowShas: [WORKFLOW_SHA], consumers, receipts: []},
      factoryKnowledgeLanes: [factoryLanes[0], factoryLanes[0]]
    }).reason,
    'DUPLICATE_KNOWLEDGE_LANE'
  );
  assert.equal(
    aggregateCrossConsumerFactoryLearning({
      ingestionInput: {nowMs: NOW, maxAgeMs: 60_000, trustedWorkflowShas: [WORKFLOW_SHA], consumers, receipts: []},
      factoryKnowledgeLanes: [
        {
          laneId: 'consumer-lane',
          repositoryId: SPELLBOOK_ID,
          scope: 'enrolled-product',
          ownedPaths: ['src/app.ts']
        }
      ]
    }).reason,
    'CROSS_REPO_POLICY_MUTATION_FORBIDDEN'
  );
  assert.equal(
    aggregateCrossConsumerFactoryLearning({
      ingestionInput: {bad: true},
      factoryKnowledgeLanes: factoryLanes
    }).reason,
    'INVALID_INGESTION_INPUT'
  );

  // Insufficient cohort when only 1 active consented repo has outcomes (even if >=5 outcomes in that single repo)
  const singleRepoIngestion = {
    nowMs: NOW,
    maxAgeMs: 600_000,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [
      {
        ...makeContext({repositoryId: SPELLBOOK_ID, repositorySlug: 'example/spellbook', policyCommitSha: POLICY_SHA_A}),
        requiredCoverage: {minLinePct: 97, minBranchPct: 90},
        telemetryLearning: makeConsent()
      },
      {
        ...makeContext({repositoryId: FAMILYTREE_ID, repositorySlug: 'example/family-tree', policyCommitSha: POLICY_SHA_B}),
        requiredCoverage: {minLinePct: 95, minBranchPct: 90},
        telemetryLearning: makeConsent()
      }
    ],
    receipts: [1, 2, 3, 4, 5].map(n => makeConsumerReceipt(SPELLBOOK_ID, n, POLICY_SHA_A))
  };
  const heldCohort = aggregateCrossConsumerFactoryLearning({
    ingestionInput: singleRepoIngestion,
    factoryKnowledgeLanes: factoryLanes
  });
  assert.equal(heldCohort.valid, true);
  assert.equal(heldCohort.status, 'INSUFFICIENT_CROSS_CONSUMER_COHORT');
  assert.equal(heldCohort.proposals.length, 0);

  // Two consented repos with >=5 verified outcomes:
  // Repo 1 uses account-pooled AI credits (kept null); Repo 2 uses verified repository-attributed AI credits (0 spend).
  // Early (<5) arithmetic forecast-drift observations are preserved (never suppressed), non-accepted states must stay null,
  // and even >=5 comparable observations report 'exploratory-sample-uncalibrated' (calibratedAccuracyEstablished: false).
  const repo1AcceptedReceipts = [1, 2, 3].map(n =>
    makeConsumerReceipt(SPELLBOOK_ID, n, POLICY_SHA_A, {
      forecastDriftSummary: {
        velocitySampleCount: n,
        milestoneState: 'accepted-complete',
        scopeChanged: false,
        baselineForecastDriftMs: 8_000_000,
        revisedForecastDriftMs: 5_000_000,
        ownerTargetDriftMs: 4_000_000
      }
    })
  );
  const repo2Receipts = [1, 2, 3].map(n =>
    makeConsumerReceipt(FAMILYTREE_ID, n, POLICY_SHA_B, {
      billingAttribution: {
        actionsCompute: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account'},
        artifactStorage: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account-pooled'},
        cloudSandbox: {attributionScope: 'repository', sandboxSeconds: 120},
        aiCredits: {attributionScope: 'repository', aiCreditsUsed: 15, incrementalBilledUsdCents: 0},
        accountHardStopStatus: 'verified-enforced'
      },
      forecastDriftSummary: {
        velocitySampleCount: n - 1,
        milestoneState: 'accepted-complete',
        scopeChanged: false,
        baselineForecastDriftMs: -7_200_000,
        revisedForecastDriftMs: -4_500_000,
        ownerTargetDriftMs: -3_600_000
      }
    })
  );
  const blockedGateReceipts = [101, 102].map(n =>
    makeConsumerReceipt(SPELLBOOK_ID, n, POLICY_SHA_A, {
      executionReceipt: makeExecReceipt(SPELLBOOK_ID, n, {stage: 'review', outcome: 'blocked', reason: 'REVIEW'}),
      gateSummary: {
        ...validVerified.gateSummary,
        coveredLines: null,
        totalLines: null,
        coveredBranches: null,
        totalBranches: null,
        candidateRounds: null,
        reworkRounds: null
      },
      forecastDriftSummary: {
        velocitySampleCount: 2,
        milestoneState: 'accepted-complete',
        scopeChanged: false,
        baselineForecastDriftMs: 8_000_000,
        revisedForecastDriftMs: 5_000_000,
        ownerTargetDriftMs: null
      }
    })
  );
  const blockedRepo2Receipts = [201, 202].map(n =>
    makeConsumerReceipt(FAMILYTREE_ID, n, POLICY_SHA_B, {
      billingAttribution: repo2Receipts[0].billingAttribution,
      executionReceipt: makeExecReceipt(FAMILYTREE_ID, n, {
        stage: 'ci',
        durationMs: 90_000,
        outcome: 'blocked',
        reason: 'CHECKS'
      }),
      gateSummary: {
        ...validVerified.gateSummary,
        coveredLines: 900,
        minLinePct: 95
      },
      forecastDriftSummary: {
        velocitySampleCount: 1,
        milestoneState: 'accepted-complete',
        scopeChanged: false,
        baselineForecastDriftMs: -7_200_000,
        revisedForecastDriftMs: -4_500_000,
        ownerTargetDriftMs: -3_600_000
      }
    })
  );
  const nonAcceptedAndChangedScopeReceipts = [
    makeConsumerReceipt(SPELLBOOK_ID, 250, POLICY_SHA_A, {
      forecastDriftSummary: {
        velocitySampleCount: 1,
        milestoneState: 'overdue',
        scopeChanged: false,
        baselineForecastDriftMs: null,
        revisedForecastDriftMs: null,
        ownerTargetDriftMs: null
      }
    }),
    makeConsumerReceipt(FAMILYTREE_ID, 251, POLICY_SHA_B, {
      billingAttribution: repo2Receipts[0].billingAttribution,
      forecastDriftSummary: {
        velocitySampleCount: 1,
        milestoneState: 'accepted-complete',
        scopeChanged: true,
        baselineForecastDriftMs: 90_000_000,
        revisedForecastDriftMs: 90_000_000,
        ownerTargetDriftMs: 90_000_000
      }
    })
  ];
  const badForecastReceipts = [
    makeConsumerReceipt(SPELLBOOK_ID, 301, POLICY_SHA_A, {
      forecastDriftSummary: {velocitySampleCount: -1}
    }),
    makeConsumerReceipt(SPELLBOOK_ID, 302, POLICY_SHA_A, {
      forecastDriftSummary: {
        velocitySampleCount: 1,
        milestoneState: 'accepted-complete',
        scopeChanged: false,
        baselineForecastDriftMs: 1.5,
        revisedForecastDriftMs: null,
        ownerTargetDriftMs: null
      }
    }),
    makeConsumerReceipt(SPELLBOOK_ID, 303, POLICY_SHA_A, {
      forecastDriftSummary: {
        velocitySampleCount: 1,
        milestoneState: 'bogus-state',
        scopeChanged: false,
        baselineForecastDriftMs: null,
        revisedForecastDriftMs: null,
        ownerTargetDriftMs: null
      }
    }),
    makeConsumerReceipt(SPELLBOOK_ID, 304, POLICY_SHA_A, {
      forecastDriftSummary: {
        velocitySampleCount: 2,
        milestoneState: 'issue-closed-unaccepted',
        scopeChanged: false,
        baselineForecastDriftMs: 1_000,
        revisedForecastDriftMs: null,
        ownerTargetDriftMs: null
      }
    }),
    // Omitted milestoneState / scopeChanged rejected fail-closed
    makeConsumerReceipt(SPELLBOOK_ID, 305, POLICY_SHA_A, {
      forecastDriftSummary: {
        velocitySampleCount: 2,
        baselineForecastDriftMs: 1_000,
        revisedForecastDriftMs: 1_000,
        ownerTargetDriftMs: 1_000
      }
    })
  ];

  const multiRepoResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...repo1AcceptedReceipts,
        ...repo2Receipts,
        ...blockedGateReceipts,
        ...blockedRepo2Receipts,
        ...nonAcceptedAndChangedScopeReceipts,
        ...badForecastReceipts
      ]
    },
    factoryKnowledgeLanes: factoryLanes,
    maxProposals: 2
  });

  assert.equal(multiRepoResult.valid, true);
  assert.equal(multiRepoResult.status, 'ADVISORY_PROPOSALS_GENERATED');
  assert.equal(multiRepoResult.advisoryOnly, true);
  assert.equal(multiRepoResult.directMainMutation, false);
  assert.equal(multiRepoResult.autoPolicyMutation, false);
  assert.equal(multiRepoResult.consumerPolicyMutation, false);
  assert.equal(multiRepoResult.liveExport, false);
  // Incomplete per-repository rework evidence is not promoted into a cross-consumer signal.
  assert.equal(multiRepoResult.crossConsumerSignals.length, 4);
  assert.equal(multiRepoResult.proposals.length, 2);
  assert.equal(multiRepoResult.deferredByOverlap.some(d => d.reason === 'PROPOSAL_BUDGET_REACHED'), false);
  assert.equal(multiRepoResult.deferredByOverlap.some(d => d.reason === 'NON_OVERLAPPING_LANE_CONFLICT'), true);
  assert.equal(multiRepoResult.proposals.every(p => p.repositoryId === SF_REPO_ID), true);
  assert.equal(
    multiRepoResult.proposals.find(p => p.laneId === 'sf-velocity-ci').targetHypothesis.targetValue,
    74_999
  );
  assert.equal(
    multiRepoResult.proposals.find(p => p.laneId === 'sf-velocity-governed').targetHypothesis.targetValue,
    120_000
  );
  assert.equal(
    multiRepoResult.proposals.find(p => p.laneId === 'sf-velocity-governed').requiresHumanApproval,
    true
  );

  // Per-repo billing & forecast-drift isolation:
  // - Early <5 velocitySampleCount observations are preserved (5 comparable observations in each repo + 1 overdue in Spellbook + 1 changed-scope in FamilyTree).
  // - Even with >=5 comparable observations, calibratedAccuracyEstablished remains false ('exploratory-sample-uncalibrated').
  const sbSummary = multiRepoResult.perRepository.find(r => r.repositoryId === SPELLBOOK_ID);
  const ftSummary = multiRepoResult.perRepository.find(r => r.repositoryId === FAMILYTREE_ID);
  assert.deepEqual(sbSummary.billingIsolation, {
    repoAttributedAiCreditsTotal: null,
    repoAttributedSpendUsdCents: null,
    accountOrUnattributedReceiptCount: 6
  });
  assert.deepEqual(ftSummary.billingIsolation, {
    repoAttributedAiCreditsTotal: 90,
    repoAttributedSpendUsdCents: 0,
    accountOrUnattributedReceiptCount: 0
  });
  assert.deepEqual(sbSummary.forecastDrift, {
    acceptedObservationCount: 5,
    comparableUnchangedScopeCount: 5,
    scopeChangedObservationCount: 0,
    nonAcceptedObservationCount: 1,
    signedBaselineDriftP50Ms: 8_000_000,
    signedRevisedDriftP50Ms: 5_000_000,
    signedOwnerTargetVarianceP50Ms: 4_000_000,
    absComparableRevisedDriftP50Ms: 5_000_000,
    calibrationStatus: 'exploratory-sample-uncalibrated',
    calibratedAccuracyEstablished: false
  });
  assert.deepEqual(ftSummary.forecastDrift, {
    acceptedObservationCount: 6,
    comparableUnchangedScopeCount: 5,
    scopeChangedObservationCount: 1,
    nonAcceptedObservationCount: 0,
    signedBaselineDriftP50Ms: -7_200_000,
    signedRevisedDriftP50Ms: -4_500_000,
    signedOwnerTargetVarianceP50Ms: -3_600_000,
    absComparableRevisedDriftP50Ms: 4_500_000,
    calibrationStatus: 'exploratory-sample-uncalibrated',
    calibratedAccuracyEstablished: false
  });
  assert.equal(ftSummary.coverageStatus, 'failed');

  // Verify early 1-observation forecast drift is preserved in perRepository ('insufficient-sample-uncalibrated') without suppression
  const earlyObsCheck = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        makeConsumerReceipt(SPELLBOOK_ID, 1, POLICY_SHA_A, {
          forecastDriftSummary: {
            velocitySampleCount: 0,
            milestoneState: 'accepted-complete',
            scopeChanged: false,
            baselineForecastDriftMs: -120_000,
            revisedForecastDriftMs: -120_000,
            ownerTargetDriftMs: -60_000
          }
        })
      ]
    },
    factoryKnowledgeLanes: factoryLanes
  });
  const earlySb = earlyObsCheck.perRepository.find(r => r.repositoryId === SPELLBOOK_ID);
  assert.equal(earlySb.forecastDrift.acceptedObservationCount, 1);
  assert.equal(earlySb.forecastDrift.signedBaselineDriftP50Ms, -120_000);
  assert.equal(earlySb.forecastDrift.signedOwnerTargetVarianceP50Ms, -60_000);
  assert.equal(earlySb.forecastDrift.calibrationStatus, 'insufficient-sample-uncalibrated');
  assert.equal(earlySb.forecastDrift.calibratedAccuracyEstablished, false);

  // verify-main health receipts alone do NOT count as accepted outcomes
  const verifyMainExec = (repoId, idx) =>
    createExecutionReceipt({
      source: 'github-hosted',
      repositoryId: repoId,
      receiptId: `vmain-${repoId}-${idx}`,
      observedMs: NOW - 5_000,
      stage: 'verify-main',
      outcome: 'eligible',
      reason: 'NONE',
      durationMs: 5_000,
      stages: {ci: 30_000, 'merge-shadow': 40_000, 'verify-main': 5_000},
      quota: {verified: true, includedOnly: true, available: true},
      cost: {verified: true, currency: 'USD', amountMicros: 0},
      humanTouches: {verified: true, count: 0},
      correlation: {traceId: TRACE_ID, spanId: makeSpanId(500 + idx)}
    });
  const verifyMainOnlyResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...[1, 2, 3].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 500 + n, POLICY_SHA_A, {
            executionReceipt: verifyMainExec(SPELLBOOK_ID, n),
            gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0}
          })
        ),
        ...[4, 5, 6].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 500 + n, POLICY_SHA_B, {
            executionReceipt: verifyMainExec(FAMILYTREE_ID, n),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: 1, reworkRounds: 0}
          })
        )
      ]
    },
    factoryKnowledgeLanes: factoryLanes
  });
  assert.equal(verifyMainOnlyResult.status, 'INSUFFICIENT_CROSS_CONSUMER_COHORT');
  assert.equal(verifyMainOnlyResult.observedAcceptedOutcomes, 0);

  // Detected cross-consumer bottleneck (including exact 75,000 ms strictLessInitial CI boundary) without a matching scope lane reports BOTTLENECKS_UNMAPPED_TO_LANES
  const unmappedExec = (repoId, idx) =>
    createExecutionReceipt({
      source: 'github-hosted',
      repositoryId: repoId,
      receiptId: `unmapped-${repoId}-${idx}`,
      observedMs: NOW - 5_000,
      stage: 'acceptance',
      outcome: 'eligible',
      reason: 'NONE',
      durationMs: 5_000,
      stages: {ci: 75_000, 'merge-shadow': 40_000, acceptance: 5_000},
      quota: {verified: true, includedOnly: true, available: true},
      cost: {verified: true, currency: 'USD', amountMicros: 0},
      humanTouches: {verified: true, count: 0},
      correlation: {traceId: TRACE_ID, spanId: makeSpanId(600 + idx)}
    });
  const unmappedResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...[1, 2, 3].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 600 + n, POLICY_SHA_A, {
            executionReceipt: unmappedExec(SPELLBOOK_ID, n),
            gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0}
          })
        ),
        ...[4, 5, 6].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 600 + n, POLICY_SHA_B, {
            executionReceipt: unmappedExec(FAMILYTREE_ID, n),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: 1, reworkRounds: 0}
          })
        )
      ]
    },
    factoryKnowledgeLanes: [factoryLanes[2]]
  });
  assert.equal(unmappedResult.status, 'BOTTLENECKS_UNMAPPED_TO_LANES');
  assert.equal(unmappedResult.reason, 'NO_MATCHING_FACTORY_LANE');
  assert.equal(unmappedResult.proposals.length, 0);
  assert.deepEqual(unmappedResult.unmappedSignals, [
    {
      signalId: 'cross-consumer-ci-stage-latency',
      suggestedScope: 'factory-velocity',
      reason: 'NO_MATCHING_FACTORY_LANE'
    }
  ]);

  // Single-repo breach is suppressed from proposals and distinguished via NO_RECURRING_CROSS_CONSUMER_BOTTLENECKS;
  // fully passing multi-repo cohort reports ALL_SLOS_WITHIN_TARGET.
  const healthyExec = (repoId, idx, slowCiOnlyInOneRepo) =>
    createExecutionReceipt({
      source: 'github-hosted',
      repositoryId: repoId,
      receiptId: `healthy-${repoId}-${idx}`,
      observedMs: NOW - 5_000,
      stage: 'acceptance',
      outcome: 'eligible',
      reason: 'NONE',
      durationMs: 5_000,
      stages: {
        ci: slowCiOnlyInOneRepo ? 95_000 : 74_999,
        'merge-shadow': 40_000,
        acceptance: 5_000
      },
      quota: {verified: true, includedOnly: true, available: true},
      cost: {verified: true, currency: 'USD', amountMicros: 0},
      humanTouches: {verified: true, count: 0},
      correlation: {traceId: TRACE_ID, spanId: makeSpanId(700 + idx)}
    });
  const singleRepoSkewResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: [
        ...singleRepoIngestion.consumers,
        {
          ...makeContext({repositoryId: DRIFT_ONLY_REPO_ID, repositorySlug: 'example/drift-only', policyCommitSha: POLICY_SHA_A}),
          requiredCoverage: {minLinePct: 95, minBranchPct: 90},
          telemetryLearning: makeConsent()
        }
      ],
      receipts: [
        ...[1, 2, 3].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 700 + n, POLICY_SHA_A, {
            executionReceipt: healthyExec(SPELLBOOK_ID, n, true),
            gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0}
          })
        ),
        ...[4, 5, 6].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 700 + n, POLICY_SHA_B, {
            executionReceipt: healthyExec(FAMILYTREE_ID, n, false),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: 1, reworkRounds: 0}
          })
        )
      ]
    },
    factoryKnowledgeLanes: [factoryLanes[2]]
  });
  assert.equal(singleRepoSkewResult.valid, true);
  assert.equal(singleRepoSkewResult.status, 'NO_CROSS_CONSUMER_BOTTLENECKS');
  assert.equal(singleRepoSkewResult.reason, 'NO_RECURRING_CROSS_CONSUMER_BOTTLENECKS');
  assert.equal(singleRepoSkewResult.proposals.length, 0);
  assert.equal(singleRepoSkewResult.unmappedSignals.length, 0);

  const healthyResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...[11, 12, 13].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 700 + n, POLICY_SHA_A, {
            executionReceipt: healthyExec(SPELLBOOK_ID, n, false),
            gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0}
          })
        ),
        ...[14, 15, 16].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 700 + n, POLICY_SHA_B, {
            executionReceipt: healthyExec(FAMILYTREE_ID, n, false),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: 1, reworkRounds: 0}
          })
        )
      ]
    },
    factoryKnowledgeLanes: [factoryLanes[2]]
  });
  assert.equal(healthyResult.valid, true);
  assert.equal(healthyResult.status, 'NO_CROSS_CONSUMER_BOTTLENECKS');
  assert.equal(healthyResult.reason, 'ALL_SLOS_WITHIN_TARGET');
  assert.equal(healthyResult.proposals.length, 0);
  assert.equal(healthyResult.unmappedSignals.length, 0);
  assert.equal(
    healthyResult.perRepository
      .filter(r => r.verifiedReceiptCount > 0)
      .every(r => r.coverageStatus === 'passed'),
    true
  );

  // Independently exercise single blocked-gate fallback (blockedGateCount === 1) and <5-sample forecast-drift (>1h) fallback
  const singleGateBlockExec = createExecutionReceipt({
    source: 'github-hosted',
    repositoryId: SPELLBOOK_ID,
    receiptId: 'single-gate-block-717',
    observedMs: NOW - 5_000,
    stage: 'review',
    outcome: 'blocked',
    reason: 'REVIEW',
    durationMs: 5_000,
    stages: {ci: 30_000, 'merge-shadow': 40_000, review: 5_000},
    quota: {verified: true, includedOnly: true, available: true},
    cost: {verified: true, currency: 'USD', amountMicros: 0},
    humanTouches: {verified: true, count: 0},
    correlation: {traceId: TRACE_ID, spanId: makeSpanId(717)}
  });
  const singleBlockedGateResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...[11, 12, 13].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 700 + n, POLICY_SHA_A, {
            executionReceipt: healthyExec(SPELLBOOK_ID, n, false),
            gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0}
          })
        ),
        makeConsumerReceipt(SPELLBOOK_ID, 717, POLICY_SHA_A, {
          executionReceipt: singleGateBlockExec,
          gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0}
        }),
        ...[14, 15, 16].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 700 + n, POLICY_SHA_B, {
            executionReceipt: healthyExec(FAMILYTREE_ID, n, false),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: 1, reworkRounds: 0}
          })
        )
      ]
    },
    factoryKnowledgeLanes: [factoryLanes[2]]
  });
  assert.equal(singleBlockedGateResult.status, 'NO_CROSS_CONSUMER_BOTTLENECKS');
  assert.equal(singleBlockedGateResult.reason, 'NO_RECURRING_CROSS_CONSUMER_BOTTLENECKS');
  assert.equal(singleBlockedGateResult.crossConsumerSignals.length, 0);
  assert.equal(singleBlockedGateResult.proposals.length, 0);

  const subCohortDriftBreachResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...[11, 12, 13].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 700 + n, POLICY_SHA_A, {
            executionReceipt: healthyExec(SPELLBOOK_ID, n, false),
            gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0},
            ...(n === 11
              ? {
                  forecastDriftSummary: {
                    velocitySampleCount: 1,
                    milestoneState: 'accepted-complete',
                    scopeChanged: false,
                    baselineForecastDriftMs: 5_000_000,
                    revisedForecastDriftMs: 5_000_000,
                    ownerTargetDriftMs: 4_000_000
                  }
                }
              : {})
          })
        ),
        ...[14, 15, 16].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 700 + n, POLICY_SHA_B, {
            executionReceipt: healthyExec(FAMILYTREE_ID, n, false),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: 1, reworkRounds: 0}
          })
        )
      ]
    },
    factoryKnowledgeLanes: [factoryLanes[2]]
  });
  assert.equal(subCohortDriftBreachResult.status, 'NO_CROSS_CONSUMER_BOTTLENECKS');
  assert.equal(subCohortDriftBreachResult.reason, 'NO_RECURRING_CROSS_CONSUMER_BOTTLENECKS');
  assert.equal(subCohortDriftBreachResult.crossConsumerSignals.length, 0);
  assert.equal(subCohortDriftBreachResult.proposals.length, 0);

  // Accepted cohort with unmeasured CI/merge durations or rework reports INSUFFICIENT_MEASURED_SLO_EVIDENCE (never ALL_SLOS_WITHIN_TARGET)
  const unmeasuredSloExec = (repoId, idx) =>
    createExecutionReceipt({
      source: 'github-hosted',
      repositoryId: repoId,
      receiptId: `unmeas-${repoId}-${idx}`,
      observedMs: NOW - 5_000,
      stage: 'acceptance',
      outcome: 'eligible',
      reason: 'NONE',
      durationMs: null,
      stages: {acceptance: null},
      quota: {verified: false},
      cost: {verified: false},
      humanTouches: {verified: false},
      correlation: {traceId: TRACE_ID, spanId: makeSpanId(800 + idx)}
    });
  const unmeasuredSloResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...[1, 2, 3].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 800 + n, POLICY_SHA_A, {
            executionReceipt: unmeasuredSloExec(SPELLBOOK_ID, n),
            gateSummary: {...validVerified.gateSummary, candidateRounds: null, reworkRounds: null}
          })
        ),
        ...[4, 5, 6].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 800 + n, POLICY_SHA_B, {
            executionReceipt: unmeasuredSloExec(FAMILYTREE_ID, n),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: null, reworkRounds: null}
          })
        )
      ]
    },
    factoryKnowledgeLanes: [factoryLanes[2]]
  });
  assert.equal(unmeasuredSloResult.valid, true);
  assert.equal(unmeasuredSloResult.status, 'INSUFFICIENT_MEASURED_SLO_EVIDENCE');
  assert.equal(unmeasuredSloResult.reason, 'NO_RECURRING_BOTTLENECKS_UNMEASURED_SLOS');

  // Partial receipt measurements (1 measured receipt + 2 unmeasured stage receipts in same repo) also prevent healthy ALL_SLOS_WITHIN_TARGET claims
  const partialSloResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        makeConsumerReceipt(SPELLBOOK_ID, 901, POLICY_SHA_A, {
          executionReceipt: healthyExec(SPELLBOOK_ID, 201, true),
          gateSummary: {...validVerified.gateSummary, candidateRounds: 1, reworkRounds: 0}
        }),
        ...[2, 3].map(n =>
          makeConsumerReceipt(SPELLBOOK_ID, 900 + n, POLICY_SHA_A, {
            executionReceipt: unmeasuredSloExec(SPELLBOOK_ID, 100 + n),
            gateSummary: {
              ...validVerified.gateSummary,
              candidateRounds: n === 2 ? null : 1,
              reworkRounds: n === 2 ? null : 0
            }
          })
        ),
        ...[4, 5, 6].map(n =>
          makeConsumerReceipt(FAMILYTREE_ID, 900 + n, POLICY_SHA_B, {
            executionReceipt: healthyExec(FAMILYTREE_ID, 200 + n, false),
            gateSummary: {...validVerified.gateSummary, minLinePct: 95, candidateRounds: 1, reworkRounds: 0}
          })
        )
      ]
    },
    factoryKnowledgeLanes: [factoryLanes[2]]
  });
  assert.equal(partialSloResult.status, 'INSUFFICIENT_MEASURED_SLO_EVIDENCE');
  assert.equal(partialSloResult.reason, 'NO_RECURRING_BOTTLENECKS_UNMEASURED_SLOS');
  assert.equal(partialSloResult.crossConsumerSignals.length, 0);
  assert.equal(partialSloResult.proposals.length, 0);
  const partialSbSummary = partialSloResult.perRepository.find(r => r.repositoryId === SPELLBOOK_ID);
  assert.equal(partialSbSummary.ciP50Ms, null);
  assert.equal(partialSbSummary.mergeP95Ms, null);
  assert.equal(partialSbSummary.reworkRateBps, null);

  // .NET Coverlet / SDK / contract lanes require human approval
  const dotnetGovernedResult = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 600_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: singleRepoIngestion.consumers,
      receipts: [
        ...repo1AcceptedReceipts,
        ...repo2Receipts
      ]
    },
    factoryKnowledgeLanes: [
      {
        laneId: 'sf-dotnet-coverlet',
        repositoryId: SF_REPO_ID,
        scope: 'factory-velocity',
        ownedPaths: ['tests/SoftwareFactory.Agents.Tests/SoftwareFactory.Agents.Tests.csproj']
      }
    ],
    maxProposals: 1
  });
  assert.equal(dotnetGovernedResult.proposals.length, 1);
  assert.equal(dotnetGovernedResult.proposals[0].requiresHumanApproval, true);
  assert.deepEqual(
    dotnetGovernedResult.proposals[0].provenanceAuthentication,
    OFFLINE_PROVENANCE_AUTHENTICATION
  );
});

test('hardens consumer telemetry provenance, retention boundaries, non-NONE acceptance reasons, and AI-credit safe-integer overflow', () => {
  const ZERO_SHA = '0'.repeat(40);
  const POLICY_SHA_A = 'a'.repeat(40);
  const POLICY_SHA_B = 'b'.repeat(40);
  const WORKFLOW_SHA = '1'.repeat(40);
  const HEAD_SHA = 'c'.repeat(40);
  const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
  const NOW = 1_800_000_000_000;
  const DAY_MS = 86_400_000;
  const REPO_A = 210001;
  const REPO_B = 210002;

  assert.deepEqual(OFFLINE_PROVENANCE_AUTHENTICATION, {
    status: 'NOT_AUTHENTICATED',
    validationScope: 'OFFLINE_FIELD_CONSISTENCY_ONLY',
    authenticated: false,
    artifactProvenanceAuthenticated: false,
    runnerProvenanceAuthenticated: false
  });
  assert.equal(Object.isFrozen(OFFLINE_PROVENANCE_AUTHENTICATION), true);
  assert.throws(
    () => {
      OFFLINE_PROVENANCE_AUTHENTICATION.authenticated = true;
    },
    TypeError
  );

  const makeSpanId = idx => Number(idx).toString(16).padStart(16, '0');
  const makeTraceparent = idx => `00-${TRACE_ID}-${makeSpanId(idx)}-01`;
  const makeConsent = (overrides = {}) => ({
    schemaVersion: 1,
    enabled: true,
    consentVersion: 1,
    scope: 'sanitized-stage-and-gate-receipts',
    targetFactoryRepository: 'Jamula/SoftwareFactory',
    targetFactoryRepositoryId: SF_REPO_ID,
    retentionDays: 7,
    allowedCategories: ['stage-latency', 'gate-outcomes', 'coverage-counts', 'rework-counts'],
    ...overrides
  });
  const makeConsumer = (repoId, slug, policySha, retentionDays = 7) => ({
    repositoryId: repoId,
    repositorySlug: slug,
    defaultBranch: 'main',
    policyCommitSha: policySha,
    policySource: 'trusted-default-branch',
    requiredCoverage: {minLinePct: 95, minBranchPct: 90},
    telemetryLearning: makeConsent({retentionDays})
  });
  const makeReceipt = (repoId, idx, policySha, overrides = {}) => {
    const observedAtMs = overrides.observedAtMs ?? NOW - 1_000;
    const source = overrides.source ?? 'github-hosted';
    const runnerEnvironment = overrides.runnerEnvironment ?? source;
    const pinnedWorkflowSha = overrides.pinnedWorkflowSha ?? WORKFLOW_SHA;
    const headCommitSha = overrides.headCommitSha ?? HEAD_SHA;
    const aiCredits = overrides.aiCredits ?? {
      attributionScope: 'account',
      aiCreditsUsed: null,
      incrementalBilledUsdCents: null
    };
    return {
      schemaVersion: 1,
      receiptId: `harden-${repoId}-${idx}`,
      repositoryId: repoId,
      evidenceClass: overrides.evidenceClass ?? 'verified-autonomous-outcome',
      milestoneBucket: 'onboarding',
      observedAtMs,
      consentBinding: {
        consentVersion: 1,
        policyCommitSha: policySha,
        defaultBranchRef: 'main'
      },
      provenance: {
        runnerEnvironment,
        callerRepositoryId: repoId,
        calledWorkflowRepoId: SF_REPO_ID,
        calledWorkflowId: 'reusable-kpi-telemetry',
        pinnedWorkflowSha,
        headCommitSha,
        exactHeadVerified: overrides.exactHeadVerified ?? true,
        traceparent: makeTraceparent(idx)
      },
      billingAttribution: {
        actionsCompute: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account'},
        artifactStorage: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account-pooled'},
        cloudSandbox: {attributionScope: 'account', sandboxSeconds: null},
        aiCredits,
        accountHardStopStatus: 'verified-enforced'
      },
      executionReceipt: createExecutionReceipt({
        source,
        repositoryId: repoId,
        receiptId: `exec-harden-${repoId}-${idx}`,
        observedMs: observedAtMs,
        stage: overrides.stage ?? 'acceptance',
        outcome: overrides.outcome ?? 'eligible',
        reason: overrides.reason ?? 'NONE',
        durationMs: 5_000,
        stages: {ci: 40_000, 'merge-shadow': 30_000, [overrides.stage ?? 'acceptance']: 5_000},
        quota: {verified: false},
        cost: {verified: false},
        humanTouches: {verified: true, count: 0},
        correlation: {traceId: TRACE_ID, spanId: makeSpanId(idx)}
      }),
      gateSummary: overrides.gateSummary === undefined
        ? {
            headCommitSha,
            coveredLines: 960,
            totalLines: 1000,
            coveredBranches: 910,
            totalBranches: 1000,
            minLinePct: 95,
            minBranchPct: 90,
            requiredChecksPassed: true,
            exactHeadApprovedReview: true,
            securityClear: true,
            gateBypasses: 0,
            candidateRounds: 1,
            reworkRounds: 0
          }
        : overrides.gateSummary
    };
  };

  // 1. All-zero 40-hex placeholder rejection across policyCommitSha, trustedWorkflowShas, pinnedWorkflowSha, and headCommitSha
  assert.equal(
    verifyConsumerTelemetryConsent(makeConsent(), {
      repositoryId: REPO_A,
      repositorySlug: 'example/repo-a',
      defaultBranch: 'main',
      policyCommitSha: ZERO_SHA,
      policySource: 'trusted-default-branch'
    }).reason,
    'INVALID_CONSENT_CONTEXT'
  );
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      nowMs: NOW,
      maxAgeMs: 60_000,
      trustedWorkflowShas: [ZERO_SHA],
      consumers: [makeConsumer(REPO_A, 'example/repo-a', POLICY_SHA_A)],
      receipts: []
    }).reason,
    'INVALID_INGESTION_INPUT'
  );
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      nowMs: NOW,
      maxAgeMs: 60_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: [makeConsumer(REPO_A, 'example/repo-a', ZERO_SHA)],
      receipts: []
    }).reason,
    'INVALID_CONSENT_CONTEXT'
  );

  const zeroShaRun = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 60_000,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [makeConsumer(REPO_A, 'example/repo-a', POLICY_SHA_A)],
    receipts: [
      makeReceipt(REPO_A, 1, POLICY_SHA_A),
      makeReceipt(REPO_A, 2, POLICY_SHA_A, {pinnedWorkflowSha: ZERO_SHA}),
      makeReceipt(REPO_A, 3, POLICY_SHA_A, {headCommitSha: ZERO_SHA})
    ]
  });
  assert.equal(zeroShaRun.valid, true);
  assert.equal(zeroShaRun.acceptedVerified.length, 1);
  assert.deepEqual(
    zeroShaRun.quarantinedRejected.map(r => [r.receiptId, r.quarantineReason]),
    [
      [`harden-${REPO_A}-2`, 'INVALID_RECEIPT_SCHEMA'],
      [`harden-${REPO_A}-3`, 'INVALID_RECEIPT_SCHEMA']
    ]
  );

  // 2. Self-consistent hosted fields do not authenticate artifact or runner provenance,
  // and caller-supplied authentication claims are rejected as unknown receipt fields.
  const fieldConsistentReceipt = makeReceipt(REPO_A, 4, POLICY_SHA_A);
  const authenticationClaimRun = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 60_000,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [makeConsumer(REPO_A, 'example/repo-a', POLICY_SHA_A)],
    receipts: [
      fieldConsistentReceipt,
      {
        ...makeReceipt(REPO_A, 5, POLICY_SHA_A),
        provenanceAuthentication: {
          status: 'AUTHENTICATED',
          authenticated: true,
          artifactProvenanceAuthenticated: true,
          runnerProvenanceAuthenticated: true
        }
      },
      {
        ...makeReceipt(REPO_A, 6, POLICY_SHA_A),
        provenance: {
          ...makeReceipt(REPO_A, 6, POLICY_SHA_A).provenance,
          authenticated: true
        }
      }
    ]
  });
  assert.deepEqual(
    authenticationClaimRun.acceptedVerified.map(r => r.receiptId),
    [`harden-${REPO_A}-4`]
  );
  assert.deepEqual(
    authenticationClaimRun.provenanceAuthentication,
    OFFLINE_PROVENANCE_AUTHENTICATION
  );
  assert.deepEqual(
    authenticationClaimRun.acceptedVerified[0].provenanceAuthentication,
    OFFLINE_PROVENANCE_AUTHENTICATION
  );
  assert.deepEqual(
    authenticationClaimRun.quarantinedRejected.map(r => [r.receiptId, r.quarantineReason]),
    [
      [`harden-${REPO_A}-5`, 'INVALID_RECEIPT_SCHEMA'],
      [`harden-${REPO_A}-6`, 'INVALID_RECEIPT_SCHEMA']
    ]
  );

  // 3. Strict runnerEnvironment === executionReceipt.source and evidenceClass alignment (SOURCE_PROVENANCE_MISMATCH)
  const provenanceRun = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 60_000,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [makeConsumer(REPO_A, 'example/repo-a', POLICY_SHA_A)],
    receipts: [
      // Valid controls for all three evidence classes
      makeReceipt(REPO_A, 10, POLICY_SHA_A, {
        evidenceClass: 'verified-autonomous-outcome',
        runnerEnvironment: 'github-hosted',
        source: 'github-hosted',
        exactHeadVerified: true
      }),
      makeReceipt(REPO_A, 11, POLICY_SHA_A, {
        evidenceClass: 'historical-github-proxy',
        runnerEnvironment: 'github-hosted',
        source: 'github-hosted',
        exactHeadVerified: false
      }),
      makeReceipt(REPO_A, 12, POLICY_SHA_A, {
        evidenceClass: 'synthetic-fixture',
        runnerEnvironment: 'synthetic',
        source: 'synthetic',
        exactHeadVerified: false
      }),
      // Mismatches rejected fail-closed as SOURCE_PROVENANCE_MISMATCH
      makeReceipt(REPO_A, 13, POLICY_SHA_A, {
        evidenceClass: 'verified-autonomous-outcome',
        runnerEnvironment: 'synthetic',
        source: 'synthetic'
      }),
      makeReceipt(REPO_A, 14, POLICY_SHA_A, {
        evidenceClass: 'verified-autonomous-outcome',
        runnerEnvironment: 'github-hosted',
        source: 'synthetic'
      }),
      makeReceipt(REPO_A, 15, POLICY_SHA_A, {
        evidenceClass: 'verified-autonomous-outcome',
        runnerEnvironment: 'synthetic',
        source: 'github-hosted'
      }),
      makeReceipt(REPO_A, 16, POLICY_SHA_A, {
        evidenceClass: 'synthetic-fixture',
        runnerEnvironment: 'github-hosted',
        source: 'synthetic'
      }),
      makeReceipt(REPO_A, 17, POLICY_SHA_A, {
        evidenceClass: 'synthetic-fixture',
        runnerEnvironment: 'synthetic',
        source: 'github-hosted'
      }),
      makeReceipt(REPO_A, 18, POLICY_SHA_A, {
        evidenceClass: 'synthetic-fixture',
        runnerEnvironment: 'github-hosted',
        source: 'github-hosted'
      }),
      makeReceipt(REPO_A, 19, POLICY_SHA_A, {
        evidenceClass: 'historical-github-proxy',
        runnerEnvironment: 'synthetic',
        source: 'synthetic'
      }),
      makeReceipt(REPO_A, 20, POLICY_SHA_A, {
        evidenceClass: 'historical-github-proxy',
        runnerEnvironment: 'github-hosted',
        source: 'synthetic'
      }),
      makeReceipt(REPO_A, 21, POLICY_SHA_A, {
        evidenceClass: 'historical-github-proxy',
        runnerEnvironment: 'synthetic',
        source: 'github-hosted'
      })
    ]
  });
  assert.equal(provenanceRun.valid, true);
  assert.equal(provenanceRun.acceptedVerified.length, 1);
  assert.equal(provenanceRun.quarantinedHistoricalProxy.length, 1);
  assert.equal(provenanceRun.quarantinedSynthetic.length, 1);
  assert.equal(provenanceRun.quarantinedRejected.length, 9);
  assert.equal(
    provenanceRun.quarantinedRejected.every(r => r.quarantineReason === 'SOURCE_PROVENANCE_MISMATCH'),
    true
  );

  // 4. Both maxAgeMs and per-consumer consent.retentionDays expiry boundaries behave fail-closed
  const maxAgeRun = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 10_000,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [makeConsumer(REPO_A, 'example/repo-a', POLICY_SHA_A, 30)],
    receipts: [
      makeReceipt(REPO_A, 30, POLICY_SHA_A, {observedAtMs: NOW - 10_000}),
      makeReceipt(REPO_A, 31, POLICY_SHA_A, {observedAtMs: NOW - 10_001})
    ]
  });
  assert.equal(maxAgeRun.acceptedVerified.length, 1);
  assert.equal(maxAgeRun.acceptedVerified[0].receiptId, `harden-${REPO_A}-30`);
  assert.deepEqual(
    maxAgeRun.quarantinedRejected.map(r => [r.receiptId, r.quarantineReason]),
    [[`harden-${REPO_A}-31`, 'STALE_OR_FUTURE_RECEIPT']]
  );

  const retentionRun = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 10 * DAY_MS,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [makeConsumer(REPO_A, 'example/repo-a', POLICY_SHA_A, 1)],
    receipts: [
      makeReceipt(REPO_A, 32, POLICY_SHA_A, {observedAtMs: NOW - DAY_MS}),
      makeReceipt(REPO_A, 33, POLICY_SHA_A, {observedAtMs: NOW - DAY_MS - 1})
    ]
  });
  assert.equal(retentionRun.acceptedVerified.length, 1);
  assert.equal(retentionRun.acceptedVerified[0].receiptId, `harden-${REPO_A}-32`);
  assert.deepEqual(
    retentionRun.quarantinedRejected.map(r => [r.receiptId, r.quarantineReason]),
    [[`harden-${REPO_A}-33`, 'STALE_OR_FUTURE_RECEIPT']]
  );

  // 5. Non-'NONE' acceptance reasons are excluded from acceptedOutcomeCount
  // 6. Repository-attributed AI-credit totals preserve exact MAX_SAFE_INTEGER and fail closed to null on overflow
  const factoryLanes = [
    {
      laneId: 'sf-velocity-ci',
      repositoryId: SF_REPO_ID,
      scope: 'factory-velocity',
      ownedPaths: ['tools/engineering-factory/stage-latency.mjs']
    }
  ];
  const summaryHardening = aggregateCrossConsumerFactoryLearning({
    ingestionInput: {
      nowMs: NOW,
      maxAgeMs: 60_000,
      trustedWorkflowShas: [WORKFLOW_SHA],
      consumers: [
        makeConsumer(REPO_A, 'example/repo-a', POLICY_SHA_A),
        makeConsumer(REPO_B, 'example/repo-b', POLICY_SHA_B)
      ],
      receipts: [
        // Repo A: non-'NONE' acceptance reasons must NOT increment acceptedOutcomeCount; exact MAX_SAFE_INTEGER total stays numeric
        makeReceipt(REPO_A, 40, POLICY_SHA_A, {
          reason: 'CHECKS',
          aiCredits: {
            attributionScope: 'repository',
            aiCreditsUsed: Number.MAX_SAFE_INTEGER - 5,
            incrementalBilledUsdCents: 0
          }
        }),
        makeReceipt(REPO_A, 41, POLICY_SHA_A, {
          reason: 'REVIEW',
          aiCredits: {
            attributionScope: 'repository',
            aiCreditsUsed: 5,
            incrementalBilledUsdCents: 0
          }
        }),
        // Repo B: valid 'NONE' acceptance reasons count toward acceptedOutcomeCount; AI-credit sum > MAX_SAFE_INTEGER fails closed to null
        makeReceipt(REPO_B, 42, POLICY_SHA_B, {
          reason: 'NONE',
          aiCredits: {
            attributionScope: 'repository',
            aiCreditsUsed: Number.MAX_SAFE_INTEGER,
            incrementalBilledUsdCents: 0
          }
        }),
        makeReceipt(REPO_B, 43, POLICY_SHA_B, {
          reason: 'NONE',
          aiCredits: {
            attributionScope: 'repository',
            aiCreditsUsed: 1,
            incrementalBilledUsdCents: 0
          }
        })
      ]
    },
    factoryKnowledgeLanes: factoryLanes
  });
  assert.equal(summaryHardening.valid, true);
  assert.equal(summaryHardening.status, 'INSUFFICIENT_CROSS_CONSUMER_COHORT');
  assert.equal(summaryHardening.observedAcceptedOutcomes, 2);
  assert.deepEqual(
    summaryHardening.provenanceAuthentication,
    OFFLINE_PROVENANCE_AUTHENTICATION
  );
  const summaryA = summaryHardening.perRepository.find(r => r.repositoryId === REPO_A);
  const summaryB = summaryHardening.perRepository.find(r => r.repositoryId === REPO_B);
  assert.deepEqual(summaryA.provenanceAuthentication, OFFLINE_PROVENANCE_AUTHENTICATION);
  assert.deepEqual(summaryB.provenanceAuthentication, OFFLINE_PROVENANCE_AUTHENTICATION);
  assert.equal(summaryA.verifiedReceiptCount, 2);
  assert.equal(summaryA.acceptedOutcomeCount, 0);
  assert.deepEqual(summaryA.billingIsolation, {
    repoAttributedAiCreditsTotal: Number.MAX_SAFE_INTEGER,
    repoAttributedSpendUsdCents: 0,
    accountOrUnattributedReceiptCount: 0
  });
  assert.equal(summaryB.verifiedReceiptCount, 2);
  assert.equal(summaryB.acceptedOutcomeCount, 2);
  assert.deepEqual(summaryB.billingIsolation, {
    repoAttributedAiCreditsTotal: null,
    repoAttributedSpendUsdCents: 0,
    accountOrUnattributedReceiptCount: 0
  });

  const workflowConsumer = makeConsumer(REPO_A, 'example/workflow-producer', POLICY_SHA_A);
  const workflowReceipt = makeReceipt(REPO_A, 60, POLICY_SHA_A, {
    evidenceClass: 'historical-github-proxy',
    gateSummary: null,
    aiCredits: {
      attributionScope: 'unverified',
      aiCreditsUsed: null,
      incrementalBilledUsdCents: null
    }
  });
  workflowReceipt.receiptId = `rcpt-${REPO_A}-60`;
  workflowReceipt.executionReceipt = createExecutionReceipt({
    source: 'github-hosted',
    repositoryId: REPO_A,
    receiptId: workflowReceipt.receiptId,
    observedMs: workflowReceipt.observedAtMs,
    stage: 'reconcile',
    outcome: 'unknown',
    reason: 'NONE',
    correlation: {
      traceId: TRACE_ID,
      spanId: makeSpanId(60)
    }
  });
  workflowReceipt.billingAttribution.cloudSandbox = {
    attributionScope: 'unverified',
    sandboxSeconds: null
  };
  workflowReceipt.billingAttribution.accountHardStopStatus = 'unknown';
  const workflowContract = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 7 * DAY_MS,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [workflowConsumer],
    receipts: [workflowReceipt]
  });
  assert.equal(workflowContract.valid, true);
  assert.equal(workflowContract.acceptedVerified.length, 0);
  assert.equal(workflowContract.quarantinedSynthetic.length, 0);
  assert.equal(workflowContract.quarantinedHistoricalProxy.length, 1);
  assert.equal(workflowContract.quarantinedRejected.length, 0);
  assert.equal(
    workflowContract.quarantinedHistoricalProxy[0].provenanceAuthentication.authenticated,
    false
  );

  const partialConsentConsumer = {
    ...workflowConsumer,
    telemetryLearning: {
      ...workflowConsumer.telemetryLearning,
      allowedCategories: ['onboarding-usability']
    }
  };
  const partialConsentContract = verifyAndQuarantineConsumerReceipts({
    nowMs: NOW,
    maxAgeMs: 7 * DAY_MS,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [partialConsentConsumer],
    receipts: [workflowReceipt]
  });
  assert.equal(partialConsentContract.valid, true);
  assert.equal(partialConsentContract.quarantinedHistoricalProxy.length, 1);
  assert.equal(partialConsentContract.quarantinedRejected.length, 0);

  const overflowBase = {
    nowMs: NOW,
    maxAgeMs: 60_000,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [workflowConsumer],
    receipts: []
  };
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      ...overflowBase,
      trustedWorkflowShas:
        new Array(CONSUMER_TELEMETRY_INPUT_LIMITS.maxTrustedWorkflowShas + 1).fill(WORKFLOW_SHA)
    }).reason,
    'TRUSTED_WORKFLOW_LIMIT_EXCEEDED'
  );
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      ...overflowBase,
      consumers: new Array(CONSUMER_TELEMETRY_INPUT_LIMITS.maxConsumers + 1).fill(workflowConsumer)
    }).reason,
    'CONSUMER_REGISTRY_LIMIT_EXCEEDED'
  );
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      ...overflowBase,
      receipts: new Array(CONSUMER_TELEMETRY_INPUT_LIMITS.maxReceipts + 1).fill(null)
    }).reason,
    'RECEIPT_BATCH_LIMIT_EXCEEDED'
  );
  for (const overflow of [
    {trustedWorkflowShas:
      new Array(CONSUMER_TELEMETRY_INPUT_LIMITS.maxTrustedWorkflowShas + 1).fill(WORKFLOW_SHA)},
    {consumers:
      new Array(CONSUMER_TELEMETRY_INPUT_LIMITS.maxConsumers + 1).fill(workflowConsumer)},
    {receipts:
      new Array(CONSUMER_TELEMETRY_INPUT_LIMITS.maxReceipts + 1).fill(null)}
  ]) {
    const result = verifyAndQuarantineConsumerReceipts({...overflowBase, ...overflow});
    assert.equal(result.valid, false);
    assert.equal(result.acceptedVerified.length, 0);
    assert.equal(result.quarantinedSynthetic.length, 0);
    assert.equal(result.quarantinedHistoricalProxy.length, 0);
    assert.equal(result.quarantinedRejected.length, 0);
  }
  assert.equal(
    verifyAndQuarantineConsumerReceipts({
      ...overflowBase,
      receipts: [{...workflowReceipt, receiptId: 'x'.repeat(513)}]
    }).quarantinedRejected[0].quarantineReason,
    'PRIVACY_BOUNDARY_VIOLATION'
  );

  const workflowSource = readFileSync(
    new URL('../../.github/workflows/reusable-kpi-telemetry.yml', import.meta.url),
    'utf8'
  );
  assert.match(workflowSource, /verifyAndQuarantineConsumerReceipts/);
  assert.match(
    workflowSource,
    /stage: 'reconcile',\s+outcome: 'unknown',\s+reason: 'NONE'/
  );
  assert.match(workflowSource, /quarantinedHistoricalProxy\.length !== 1/);
  assert.match(workflowSource, /quarantinedRejected\[0\]\?\.quarantineReason/);
  assert.match(workflowSource, /UNEXPECTED_RECEIPT_CLASSIFICATION/);
  assert.match(workflowSource, /TELEMETRY_RECEIPT_CONTRACT_INVALID/);
});
