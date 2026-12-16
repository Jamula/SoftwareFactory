// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  MILESTONE_FORECAST_SCHEMA_VERSION,
  MIN_CALIBRATED_OUTCOMES,
  MAX_HISTORY_ENTRIES,
  MILESTONE_FORECAST_HOSTED_BLOCKERS,
  computeScopeDigest,
  createMilestoneForecastRecord,
  appendForecastRevision,
  recordMilestoneOutcome,
  verifyMilestoneForecastRecord,
  reconcileMilestoneForecastHistory,
  verifyMilestoneForecastPersistenceProof,
  evaluateForwardMilestoneForecast,
  measureMilestoneDeliveryDrift,
  buildConsentedForecastTelemetry
} from '../../tools/engineering-coordinator/milestone-forecast.mjs';
import {
  SOFTWARE_FACTORY_REPOSITORY_ID
} from '../../tools/engineering-factory/anti-rogue-audit.mjs';
import {
  verifyAndQuarantineConsumerReceipts
} from '../../tools/engineering-factory/optimistic-improver.mjs';
import {
  createExecutionReceipt
} from '../../tools/engineering-factory/telemetry.mjs';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const HEAD_C = 'c'.repeat(40);
const HEAD_D = 'd'.repeat(40);
const POLICY_SHA = 'd'.repeat(40);
const WORKFLOW_SHA = 'e'.repeat(40);
const BASIS_A = '1'.repeat(64);
const BASIS_B = '2'.repeat(64);
const CRITERIA_V1 = '3'.repeat(64);
const CRITERIA_V2 = '4'.repeat(64);
const ZERO_SHA40 = '0'.repeat(40);
const ZERO_SHA64 = '0'.repeat(64);
const TRACE_ID = '11223344556677889900aabbccddeeff';
const SPAN_ID = '1122334455667788';
const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;
const DAY_MS = 86_400_000;
const BASE_TIME = 1_760_000_000_000;
const REQUIRED_COVERAGE = Object.freeze({minLinePct: 95, minBranchPct: 90});

const trustedWriter = (runId = 1001, attempt = 1) => ({
  source: 'trusted-default-branch-workflow',
  workflowRunId: runId,
  runAttempt: attempt,
  actorType: 'github-actions'
});

const baseScope = (overrides = {}) => ({
  issueNumbers: [211, 205, 201],
  dependencies: ['M01', 'dep:105'],
  acceptanceCriteriaCount: 6,
  acceptanceCriteriaDigest: CRITERIA_V1,
  deliverableKeys: ['ledger', 'telemetry'],
  ...overrides
});

const baseForecast = (overrides = {}) => ({
  forecastedAtMs: BASE_TIME,
  projectedAcceptanceMs: BASE_TIME + 10 * DAY_MS,
  confidenceBandMs: null,
  uncalibratedScenarioRangeMs: {
    optimisticScenarioMs: BASE_TIME + 8 * DAY_MS,
    pessimisticScenarioMs: BASE_TIME + 14 * DAY_MS,
    statisticalConfidence: false
  },
  calibrationStatus: 'exploratory-uncalibrated',
  comparableOutcomeCount: 5,
  assumptions: ['two-agent-cap', 'included-capacity-verified'],
  basisDigest: BASIS_A,
  ...overrides
});

const makeRecordInput = (overrides = {}) => ({
  repositoryId: 4201,
  milestoneId: 211,
  milestoneBucket: 'M02',
  headSha: HEAD_A,
  createdAtMs: BASE_TIME,
  writer: trustedWriter(),
  ownerTargetMs: BASE_TIME + 12 * DAY_MS,
  originalForecast: baseForecast(),
  scope: baseScope(),
  ...overrides
});

const createValidRecord = (overrides = {}) => {
  const res = createMilestoneForecastRecord(makeRecordInput(overrides));
  assert.equal(res.valid, true, `expected valid record, got ${res.reason}`);
  return res.record;
};

const casFence = (record, overrides = {}) => ({
  expectedVersion: record.recordVersion,
  expectedChainHeadDigest: record.chainHeadDigest,
  expectedRecordDigest: record.recordDigest,
  ...overrides
});

const canonicalJson = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
};

const sha256Json = value =>
  createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');

const recordDigest = record => sha256Json({
  schemaVersion: record.schemaVersion,
  repositoryId: record.repositoryId,
  milestoneId: record.milestoneId,
  milestoneBucket: record.milestoneBucket,
  baselineHeadSha: record.baselineHeadSha,
  headSha: record.headSha,
  createdAtMs: record.createdAtMs,
  updatedAtMs: record.updatedAtMs,
  recordVersion: record.recordVersion,
  scopeVersion: record.scopeVersion,
  scopeDigest: record.scopeDigest,
  baselineScopeDigest: record.baselineScopeDigest,
  baselineScope: record.baselineScope,
  scope: record.scope,
  writer: record.writer,
  ownerTargetMs: record.ownerTargetMs,
  originalForecast: record.originalForecast,
  revisions: record.revisions,
  outcomeHistory: record.outcomeHistory,
  outcome: record.outcome,
  baselineDigest: record.baselineDigest,
  chainHeadDigest: record.chainHeadDigest
});

const revisionEntryDigest = entry => sha256Json({
  revisionIndex: entry.revisionIndex,
  casVersion: entry.casVersion,
  recordedAtMs: entry.recordedAtMs,
  headSha: entry.headSha,
  reasonCode: entry.reasonCode,
  writer: entry.writer,
  forecast: entry.forecast,
  scopeVersion: entry.scopeVersion,
  scopeDigest: entry.scopeDigest,
  scopeChanged: entry.scopeChanged,
  scope: entry.scope,
  previousEntryDigest: entry.previousEntryDigest
});

const outcomeEntryDigest = entry => sha256Json({
  outcomeIndex: entry.outcomeIndex,
  casVersion: entry.casVersion,
  recordedAtMs: entry.recordedAtMs,
  headSha: entry.headSha,
  outcome: entry.outcome,
  previousEntryDigest: entry.previousEntryDigest
});

const withRevisionWriterRegression = (record, writer) => {
  const mutated = JSON.parse(JSON.stringify(record));
  const entry = mutated.revisions[mutated.revisions.length - 1];
  entry.writer = writer;
  entry.entryDigest = revisionEntryDigest(entry);
  mutated.chainHeadDigest = entry.entryDigest;
  mutated.recordDigest = recordDigest(mutated);
  return mutated;
};

const withOutcomeWriterRegression = (record, writer) => {
  const mutated = JSON.parse(JSON.stringify(record));
  const entry = mutated.outcomeHistory[mutated.outcomeHistory.length - 1];
  entry.outcome.writer = writer;
  entry.entryDigest = outcomeEntryDigest(entry);
  mutated.outcome = {...entry.outcome};
  mutated.chainHeadDigest = entry.entryDigest;
  mutated.recordDigest = recordDigest(mutated);
  return mutated;
};

const resealHistory = record => {
  const mutated = JSON.parse(JSON.stringify(record));
  let previousEntryDigest = mutated.baselineDigest;
  let revisionIndex = 0;
  let outcomeIndex = 0;
  for (let casVersion = 1; casVersion <= mutated.recordVersion; casVersion += 1) {
    const revision = mutated.revisions[revisionIndex];
    if (revision?.casVersion === casVersion) {
      revision.previousEntryDigest = previousEntryDigest;
      revision.entryDigest = revisionEntryDigest(revision);
      previousEntryDigest = revision.entryDigest;
      revisionIndex += 1;
    } else {
      const outcome = mutated.outcomeHistory[outcomeIndex];
      outcome.previousEntryDigest = previousEntryDigest;
      outcome.entryDigest = outcomeEntryDigest(outcome);
      previousEntryDigest = outcome.entryDigest;
      outcomeIndex += 1;
    }
  }
  if (mutated.outcomeHistory.length > 0) {
    mutated.outcome = {...mutated.outcomeHistory[mutated.outcomeHistory.length - 1].outcome};
  }
  mutated.chainHeadDigest = previousEntryDigest;
  mutated.recordDigest = recordDigest(mutated);
  return mutated;
};

const makeComparableOutcomes = (count, overrides = {}) =>
  Array.from({length: count}, (_, idx) => ({
    repositoryId: 4201,
    milestoneId: 100 + idx,
    issueCount: 2,
    actualDurationMs: (4 + idx) * DAY_MS,
    verifiedAccepted: true,
    closedOnly: false,
    scopeChanged: false,
    evidenceDigest: `${(idx + 1).toString(16).padStart(64, '0')}`,
    ...overrides
  }));

const makeConsentContext = (overrides = {}) => ({
  repositoryId: 4201,
  repositorySlug: 'example-org/sample-consumer',
  defaultBranch: 'main',
  policyCommitSha: POLICY_SHA,
  policySource: 'trusted-default-branch',
  autonomousDeliveryAuthorized: true,
  ...overrides
});

const makeConsent = (overrides = {}) => ({
  schemaVersion: 1,
  enabled: true,
  consentVersion: 1,
  scope: 'sanitized-stage-and-gate-receipts',
  targetFactoryRepository: 'Jamula/SoftwareFactory',
  targetFactoryRepositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
  retentionDays: 30,
  allowedCategories: ['stage-latency', 'gate-outcomes', 'coverage-counts', 'rework-counts', 'milestone-eta-drift'],
  ...overrides
});

const makeExecutionReceipt = (overrides = {}) => createExecutionReceipt({
  source: 'github-hosted',
  repositoryId: 4201,
  receiptId: 'exec-211-001',
  observedMs: BASE_TIME + 15 * DAY_MS,
  stage: 'acceptance',
  outcome: 'eligible',
  reason: 'NONE',
  durationMs: 1200,
  stages: {ci: 5000, 'merge-shadow': 800, acceptance: 1200},
  quota: {verified: false},
  cost: {verified: false},
  humanTouches: {verified: false},
  correlation: {traceId: TRACE_ID, spanId: SPAN_ID},
  ...overrides
});

const makeGateSummary = (overrides = {}) => ({
  headCommitSha: HEAD_C,
  coveredLines: 990,
  totalLines: 1000,
  coveredBranches: 480,
  totalBranches: 500,
  minLinePct: 95,
  minBranchPct: 90,
  requiredChecksPassed: true,
  exactHeadApprovedReview: true,
  securityClear: true,
  gateBypasses: 0,
  candidateRounds: 1,
  reworkRounds: 0,
  ...overrides
});

const makeTelemetryInput = (overrides = {}) => {
  const observedAtMs = BASE_TIME + 15 * DAY_MS;
  return {
    record: createValidRecord(),
    consent: makeConsent(),
    consentContext: makeConsentContext(),
    receiptId: 'forecast-regression',
    evidenceClass: 'verified-autonomous-outcome',
    observedAtMs,
    provenance: {
      runnerEnvironment: 'github-hosted',
      calledWorkflowId: 'reusable-kpi-telemetry',
      pinnedWorkflowSha: WORKFLOW_SHA,
      headCommitSha: HEAD_C,
      exactHeadVerified: true,
      traceparent: TRACEPARENT
    },
    executionReceipt: makeExecutionReceipt({observedMs: observedAtMs}),
    ...overrides
  };
};

test('computeScopeDigest produces deterministic order-independent digests, binds criterion identity digest, and rejects invalid scopes', () => {
  const first = computeScopeDigest({
    issueNumbers: [30, 10, 20],
    dependencies: ['dep:b', 'dep:a'],
    acceptanceCriteriaCount: 4,
    acceptanceCriteriaDigest: CRITERIA_V1,
    deliverableKeys: ['z-doc', 'a-module']
  });
  const second = computeScopeDigest({
    issueNumbers: [20, 30, 10],
    dependencies: ['dep:a', 'dep:b'],
    acceptanceCriteriaCount: 4,
    acceptanceCriteriaDigest: CRITERIA_V1,
    deliverableKeys: ['a-module', 'z-doc']
  });
  const withoutDeliverables = computeScopeDigest({
    issueNumbers: [10, 20, 30],
    dependencies: ['dep:a', 'dep:b'],
    acceptanceCriteriaCount: 4,
    acceptanceCriteriaDigest: CRITERIA_V1
  });
  // Finding (5): same acceptanceCriteriaCount with materially changed criteria identity digest MUST change scopeDigest
  const changedCriteriaOnly = computeScopeDigest({
    issueNumbers: [10, 20, 30],
    dependencies: ['dep:a', 'dep:b'],
    acceptanceCriteriaCount: 4,
    acceptanceCriteriaDigest: CRITERIA_V2,
    deliverableKeys: ['a-module', 'z-doc']
  });
  const changed = computeScopeDigest({
    issueNumbers: [10, 20, 30, 40],
    dependencies: ['dep:a', 'dep:b'],
    acceptanceCriteriaCount: 4,
    acceptanceCriteriaDigest: CRITERIA_V1,
    deliverableKeys: ['a-module', 'z-doc']
  });

  assert.equal(first.valid, true);
  assert.equal(first.digestAuthenticatesInputs, false);
  assert.equal(first.scopeDigest, second.scopeDigest);
  assert.deepEqual(first.normalizedScope.issueNumbers, [10, 20, 30]);
  assert.deepEqual(first.normalizedScope.dependencies, ['dep:a', 'dep:b']);
  assert.deepEqual(first.normalizedScope.deliverableKeys, ['a-module', 'z-doc']);
  assert.equal(first.normalizedScope.acceptanceCriteriaDigest, CRITERIA_V1);
  assert.notEqual(first.scopeDigest, withoutDeliverables.scopeDigest);
  assert.notEqual(first.scopeDigest, changedCriteriaOnly.scopeDigest);
  assert.notEqual(first.scopeDigest, changed.scopeDigest);

  // Reject malformed, missing/all-zero criteria digest, duplicate, proxy, and getter inputs
  assert.equal(computeScopeDigest(null).valid, false);
  assert.equal(computeScopeDigest({issueNumbers: [1], dependencies: [], acceptanceCriteriaCount: 1}).valid, false);
  assert.equal(computeScopeDigest({issueNumbers: [1], dependencies: [], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: ZERO_SHA64}).valid, false);
  assert.equal(computeScopeDigest({issueNumbers: [], dependencies: [], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: CRITERIA_V1}).valid, false);
  assert.equal(computeScopeDigest({issueNumbers: [1, 1], dependencies: [], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: CRITERIA_V1}).valid, false);
  assert.equal(computeScopeDigest({issueNumbers: [1], dependencies: ['a', 'a'], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: CRITERIA_V1}).valid, false);
  assert.equal(computeScopeDigest({issueNumbers: [1], dependencies: [], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: CRITERIA_V1, deliverableKeys: ['x', 'x']}).valid, false);
  assert.equal(computeScopeDigest(new Proxy(baseScope(), {})).valid, false);

  const withGetter = {issueNumbers: [1], dependencies: [], acceptanceCriteriaDigest: CRITERIA_V1};
  Object.defineProperty(withGetter, 'acceptanceCriteriaCount', {enumerable: true, get: () => 2});
  assert.equal(computeScopeDigest(withGetter).valid, false);

  const sparse = [1];
  sparse.length = 2;
  assert.equal(computeScopeDigest({issueNumbers: sparse, dependencies: [], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: CRITERIA_V1}).valid, false);
});

test('createMilestoneForecastRecord creates immutable baseline record and fails closed on invalid inputs', () => {
  const created = createMilestoneForecastRecord({
    repositoryId: 4201,
    milestoneId: 211,
    milestoneBucket: 'M02',
    headSha: HEAD_A,
    createdAtMs: BASE_TIME,
    writer: trustedWriter(),
    ownerTargetMs: BASE_TIME + 12 * DAY_MS,
    originalForecast: baseForecast(),
    scope: baseScope()
  });

  assert.equal(created.valid, true);
  assert.equal(created.shadow, true);
  assert.equal(created.liveMutation, false);
  assert.equal(created.digestAuthenticatesWriter, false);
  assert.deepEqual(created.hostedBlockers, MILESTONE_FORECAST_HOSTED_BLOCKERS);
  const rec = created.record;
  assert.equal(rec.schemaVersion, MILESTONE_FORECAST_SCHEMA_VERSION);
  assert.equal(rec.recordVersion, 0);
  assert.equal(rec.scopeVersion, 1);
  assert.equal(rec.scopeDigest, rec.baselineScopeDigest);
  assert.equal(rec.ownerTargetMs, BASE_TIME + 12 * DAY_MS);
  assert.equal(rec.originalForecast.projectedAcceptanceMs, BASE_TIME + 10 * DAY_MS);
  assert.equal(rec.originalForecast.confidenceBandMs, null);
  assert.equal(rec.outcome.status, 'open');
  assert.equal(rec.outcome.actualAcceptance, null);
  assert.equal(rec.outcome.githubIssuesClosedAtMs, null);
  assert.deepEqual(rec.outcomeHistory, []);
  assert.equal(Object.isFrozen(rec), true);
  assert.equal(Object.isFrozen(rec.originalForecast), true);

  // Unknown/null baseline forecast is valid when calibrationStatus is unknown/uncalibrated
  const unknownBaseline = createMilestoneForecastRecord({
    repositoryId: 4201,
    milestoneId: 212,
    milestoneBucket: 'm03-spellbook',
    headSha: HEAD_A,
    createdAtMs: BASE_TIME,
    writer: trustedWriter(),
    ownerTargetMs: null,
    originalForecast: baseForecast({
      projectedAcceptanceMs: null,
      confidenceBandMs: null,
      uncalibratedScenarioRangeMs: null,
      calibrationStatus: 'unknown',
      comparableOutcomeCount: 0
    }),
    scope: baseScope()
  });
  assert.equal(unknownBaseline.valid, true);

  // Failure cases (including Finding (3) all-zero commit sentinel & Finding (6) non-null confidenceBandMs)
  assert.equal(createMilestoneForecastRecord(null).reason, 'INVALID_FORECAST_RECORD_INPUT');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: ZERO_SHA40,
    createdAtMs: BASE_TIME, writer: trustedWriter(),
    ownerTargetMs: null, originalForecast: baseForecast(), scope: baseScope()
  }).reason, 'INVALID_FORECAST_RECORD_INPUT');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: {...trustedWriter(), source: 'laptop-chat'},
    ownerTargetMs: null, originalForecast: baseForecast(), scope: baseScope()
  }).reason, 'UNTRUSTED_WRITER');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: {source: 'bad'},
    ownerTargetMs: null, originalForecast: baseForecast(), scope: baseScope()
  }).reason, 'INVALID_WRITER');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast({forecastedAtMs: BASE_TIME + 1}), scope: baseScope()
  }).reason, 'FUTURE_FORECAST_TIMESTAMP');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast({comparableOutcomeCount: 3, calibrationStatus: 'exploratory-uncalibrated'}),
    scope: baseScope()
  }).reason, 'UNGROUNDED_CALIBRATION_STATUS');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast({
      confidenceBandMs: {optimisticMs: BASE_TIME + 8 * DAY_MS, pessimisticMs: BASE_TIME + 14 * DAY_MS}
    }),
    scope: baseScope()
  }).reason, 'UNSUPPORTED_CONFIDENCE_BAND');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast({
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 12 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 14 * DAY_MS,
        statisticalConfidence: false
      }
    }),
    scope: baseScope()
  }).reason, 'INVALID_SCENARIO_RANGE');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast({
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 8 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 14 * DAY_MS,
        statisticalConfidence: true
      }
    }),
    scope: baseScope()
  }).reason, 'INVALID_SCENARIO_RANGE');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast({
      projectedAcceptanceMs: null,
      uncalibratedScenarioRangeMs: null,
      calibrationStatus: 'exploratory-uncalibrated'
    }),
    scope: baseScope()
  }).reason, 'INVALID_FORECAST');
  // Secret-like string constructed at runtime must fail closed in assumptions
  const runtimeSecret = ['gh', 'p_', 'A'.repeat(24)].join('');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast({assumptions: [runtimeSecret]}),
    scope: baseScope()
  }).reason, 'INVALID_FORECAST');
  assert.equal(createMilestoneForecastRecord({
    repositoryId: 4201, milestoneId: 211, milestoneBucket: 'M02', headSha: HEAD_A,
    createdAtMs: BASE_TIME, writer: trustedWriter(), ownerTargetMs: null,
    originalForecast: baseForecast(),
    scope: {issueNumbers: [], dependencies: [], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: CRITERIA_V1}
  }).reason, 'INVALID_SCOPE');
});

test('secret-shaped milestone buckets cannot be created, verified, or emitted', () => {
  const secretBucket = ['s', 'k', '-', 'a'.repeat(24)].join('');
  assert.equal(
    createMilestoneForecastRecord(makeRecordInput({milestoneBucket: secretBucket})).reason,
    'INVALID_FORECAST_RECORD_INPUT'
  );
  const forgedRecord = {...createValidRecord(), milestoneBucket: secretBucket};
  assert.equal(verifyMilestoneForecastRecord(forgedRecord).reason, 'INVALID_RECORD');
  const result = buildConsentedForecastTelemetry(makeTelemetryInput({record: forgedRecord}));
  assert.equal(result.reason, 'INVALID_RECORD');
  assert.equal(result.receipt, null);
});

test('appendForecastRevision preserves immutable baseline across revisions and scope versions with CAS fencing', () => {
  const genesis = createValidRecord();

  // Revision 1: capacity update without scope change
  const rev1 = appendForecastRevision(
    genesis,
    {
      recordedAtMs: BASE_TIME + 2 * DAY_MS,
      headSha: HEAD_B,
      writer: trustedWriter(1002),
      reasonCode: 'CAPACITY_UPDATE',
      forecast: baseForecast({
        forecastedAtMs: BASE_TIME + 2 * DAY_MS,
        projectedAcceptanceMs: BASE_TIME + 11 * DAY_MS,
        uncalibratedScenarioRangeMs: {
          optimisticScenarioMs: BASE_TIME + 9 * DAY_MS,
          pessimisticScenarioMs: BASE_TIME + 15 * DAY_MS,
          statisticalConfidence: false
        },
        basisDigest: BASIS_B
      })
    },
    casFence(genesis, {expectedVersion: 0, expectedChainHeadDigest: genesis.chainHeadDigest, expectedRecordDigest: genesis.recordDigest})
  );
  assert.equal(rev1.valid, true);
  assert.equal(rev1.scopeChanged, false);
  assert.equal(rev1.scopeVersion, 1);
  assert.equal(rev1.recordVersion, 1);
  assert.deepEqual(rev1.record.originalForecast, genesis.originalForecast);
  assert.equal(rev1.record.baselineDigest, genesis.baselineDigest);

  // Revision 2: criteria digest change with SAME acceptanceCriteriaCount increments scopeVersion (Finding 5)
  const criteriaUpdatedScope = baseScope({acceptanceCriteriaDigest: CRITERIA_V2});
  const rev2 = appendForecastRevision(
    rev1.record,
    {
      recordedAtMs: BASE_TIME + 4 * DAY_MS,
      headSha: HEAD_C,
      writer: trustedWriter(1003),
      reasonCode: 'SCOPE_CHANGE',
      scope: criteriaUpdatedScope,
      forecast: baseForecast({
        forecastedAtMs: BASE_TIME + 4 * DAY_MS,
        projectedAcceptanceMs: BASE_TIME + 14 * DAY_MS,
        uncalibratedScenarioRangeMs: null,
        calibrationStatus: 'uncalibrated',
        comparableOutcomeCount: 3
      })
    },
    casFence(rev1.record, {expectedVersion: 1})
  );
  assert.equal(rev2.valid, true);
  assert.equal(rev2.scopeChanged, true);
  assert.equal(rev2.scopeVersion, 2);
  assert.equal(rev2.recordVersion, 2);
  assert.equal(rev2.record.revisions.length, 2);
  assert.equal(rev2.record.revisions[0].entryDigest, rev1.record.chainHeadDigest);
  assert.equal(rev2.record.revisions[1].previousEntryDigest, rev1.record.chainHeadDigest);
  assert.equal(rev2.record.originalForecast.projectedAcceptanceMs, BASE_TIME + 10 * DAY_MS);

  const verified = verifyMilestoneForecastRecord(rev2.record);
  assert.equal(verified.valid, true);
  assert.equal(verified.digestAuthenticatesWriter, false);
  assert.equal(verified.revisionCount, 2);
  assert.equal(verified.outcomeTransitionCount, 0);
  assert.equal(verified.scopeVersion, 2);
  assert.equal(verified.scopeChangedSinceBaseline, true);

  // CAS conflicts fail closed
  const stale = appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(1004),
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 5 * DAY_MS})
  }, casFence(rev2.record, {expectedVersion: 1}));
  assert.equal(stale.valid, false);
  assert.equal(stale.reason, 'STALE_WRITE_CONFLICT');

  const wrongChain = appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(1004),
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 5 * DAY_MS})
  }, casFence(rev2.record, {expectedVersion: 2, expectedChainHeadDigest: 'f'.repeat(64)}));
  assert.equal(wrongChain.reason, 'REVISION_CONFLICT');

  const wrongRecDigest = appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(1004),
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 5 * DAY_MS})
  }, casFence(rev2.record, {expectedVersion: 2, expectedRecordDigest: 'f'.repeat(64)}));
  assert.equal(wrongRecDigest.reason, 'REVISION_CONFLICT');

  assert.equal(appendForecastRevision(rev2.record, {}, null).reason, 'INVALID_CAS_OPTIONS');

  // Backdated revision, all-zero headSha, untrusted writer, invalid forecast, invalid scope fail closed
  assert.equal(appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 3 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(1005),
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 3 * DAY_MS})
  }, casFence(rev2.record, {expectedVersion: 2})).reason, 'INVALID_REVISION_INPUT');
  assert.equal(appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: ZERO_SHA40, writer: trustedWriter(1005),
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 5 * DAY_MS})
  }, casFence(rev2.record, {expectedVersion: 2})).reason, 'INVALID_REVISION_INPUT');
  assert.equal(appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: HEAD_C, writer: {...trustedWriter(1005), actorType: 'unknown-bot'},
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 5 * DAY_MS})
  }, casFence(rev2.record, {expectedVersion: 2})).reason, 'UNTRUSTED_WRITER');
  assert.equal(appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(1005),
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 6 * DAY_MS})
  }, casFence(rev2.record, {expectedVersion: 2})).reason, 'FUTURE_FORECAST_TIMESTAMP');
  assert.equal(appendForecastRevision(rev2.record, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(1005),
    reasonCode: 'SCOPE_CHANGE', forecast: baseForecast({forecastedAtMs: BASE_TIME + 5 * DAY_MS}),
    scope: {issueNumbers: [], dependencies: [], acceptanceCriteriaCount: 1, acceptanceCriteriaDigest: CRITERIA_V1}
  }, casFence(rev2.record, {expectedVersion: 2})).reason, 'INVALID_SCOPE');
});

test('CAS mutations fail closed on writer and option proxies or getters without authenticating writers', () => {
  const genesis = createValidRecord();
  const revision = {
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_B,
    writer: trustedWriter(1020),
    reasonCode: 'CAPACITY_UPDATE',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + DAY_MS})
  };
  const outcome = {
    status: 'overdue',
    recordedAtMs: BASE_TIME + DAY_MS,
    writer: trustedWriter(1021)
  };

  const proxyWriter = new Proxy(trustedWriter(1020), {});
  assert.equal(appendForecastRevision(genesis, {
    ...revision,
    writer: proxyWriter
  }, casFence(genesis, {expectedVersion: 0})).reason, 'INVALID_WRITER');
  assert.equal(recordMilestoneOutcome(genesis, {
    ...outcome,
    writer: proxyWriter
  }, casFence(genesis, {expectedVersion: 0})).reason, 'INVALID_WRITER');

  let getterReads = 0;
  const writerWithGetter = trustedWriter(1020);
  Object.defineProperty(writerWithGetter, 'workflowRunId', {
    enumerable: true,
    get() {
      getterReads += 1;
      throw new Error('writer getter must not execute');
    }
  });
  assert.equal(appendForecastRevision(genesis, {
    ...revision,
    writer: writerWithGetter
  }, casFence(genesis, {expectedVersion: 0})).reason, 'INVALID_WRITER');
  assert.equal(recordMilestoneOutcome(genesis, {
    ...outcome,
    writer: writerWithGetter
  }, casFence(genesis, {expectedVersion: 0})).reason, 'INVALID_WRITER');
  assert.equal(getterReads, 0);

  const casWithGetter = casFence(genesis);
  Object.defineProperty(casWithGetter, 'expectedVersion', {
    enumerable: true,
    get() {
      getterReads += 1;
      throw new Error('CAS getter must not execute');
    }
  });
  const casWithProxy = new Proxy(casFence(genesis), {});
  assert.equal(
    appendForecastRevision(genesis, revision, casWithProxy).reason,
    'INVALID_CAS_OPTIONS'
  );
  assert.equal(
    recordMilestoneOutcome(genesis, outcome, casWithProxy).reason,
    'INVALID_CAS_OPTIONS'
  );
  assert.equal(appendForecastRevision(genesis, revision, casWithGetter).reason, 'INVALID_CAS_OPTIONS');
  assert.equal(recordMilestoneOutcome(genesis, outcome, casWithGetter).reason, 'INVALID_CAS_OPTIONS');
  assert.equal(getterReads, 0);

  const wrongChain = appendForecastRevision(genesis, revision, {
    expectedVersion: 0,
    expectedChainHeadDigest: 'f'.repeat(64),
    expectedRecordDigest: genesis.recordDigest
  });
  const wrongRecord = recordMilestoneOutcome(genesis, outcome, {
    expectedVersion: 0,
    expectedChainHeadDigest: genesis.chainHeadDigest,
    expectedRecordDigest: 'f'.repeat(64)
  });
  assert.equal(wrongChain.valid, false);
  assert.equal(wrongChain.reason, 'REVISION_CONFLICT');
  assert.equal(wrongRecord.valid, false);
  assert.equal(wrongRecord.reason, 'REVISION_CONFLICT');
  assert.equal(wrongChain.digestAuthenticatesWriter, false);
  assert.equal(wrongRecord.digestAuthenticatesWriter, false);
  assert.equal(wrongChain.record, null);
  assert.equal(wrongRecord.record, null);

  const incompleteFences = [
    {expectedVersion: genesis.recordVersion, expectedChainHeadDigest: genesis.chainHeadDigest},
    {expectedVersion: genesis.recordVersion, expectedRecordDigest: genesis.recordDigest},
    {expectedChainHeadDigest: genesis.chainHeadDigest, expectedRecordDigest: genesis.recordDigest},
    {...casFence(genesis), extraField: true},
    casFence(genesis, {expectedChainHeadDigest: ZERO_SHA64}),
    casFence(genesis, {expectedRecordDigest: 'not-a-digest'})
  ];
  for (const fence of incompleteFences) {
    assert.equal(appendForecastRevision(genesis, revision, fence).reason, 'INVALID_CAS_OPTIONS');
    assert.equal(recordMilestoneOutcome(genesis, outcome, fence).reason, 'INVALID_CAS_OPTIONS');
  }
});

test('ledger transitions reject reused or regressing writer provenance', () => {
  const genesis = createValidRecord({
    writer: trustedWriter(1100, 2)
  });
  const makeRevision = writer => ({
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_B,
    writer,
    reasonCode: 'CAPACITY_UPDATE',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + DAY_MS})
  });
  const makeOutcome = writer => ({
    status: 'overdue',
    recordedAtMs: BASE_TIME + DAY_MS,
    writer
  });

  for (const writer of [
    trustedWriter(1100, 2),
    trustedWriter(1099, 9),
    trustedWriter(1100, 1)
  ]) {
    const revisionResult = appendForecastRevision(
      genesis,
      makeRevision(writer),
      casFence(genesis, {expectedVersion: 0})
    );
    const outcomeResult = recordMilestoneOutcome(
      genesis,
      makeOutcome(writer),
      casFence(genesis, {expectedVersion: 0})
    );
    assert.equal(revisionResult.reason, 'WRITER_PROVENANCE_REGRESSION');
    assert.equal(outcomeResult.reason, 'WRITER_PROVENANCE_REGRESSION');
    assert.equal(revisionResult.digestAuthenticatesWriter, false);
    assert.equal(outcomeResult.digestAuthenticatesWriter, false);
  }

  const advanced = appendForecastRevision(
    genesis,
    makeRevision(trustedWriter(1100, 3)),
    casFence(genesis, {expectedVersion: 0})
  );
  assert.equal(advanced.valid, true);
  const verified = verifyMilestoneForecastRecord(advanced.record);
  assert.equal(verified.valid, true);
  assert.equal(verified.writerProvenanceConsistent, true);
  assert.equal(verified.digestAuthenticatesWriter, false);

  const tamperedReuse = JSON.parse(JSON.stringify(advanced.record));
  tamperedReuse.revisions[0].writer = trustedWriter(1100, 2);
  assert.equal(
    verifyMilestoneForecastRecord(tamperedReuse).reason,
    'TAMPERED_HISTORY'
  );
  assert.equal(
    verifyMilestoneForecastRecord(
      withRevisionWriterRegression(advanced.record, trustedWriter(1100, 2))
    ).reason,
    'WRITER_PROVENANCE_REGRESSION'
  );
  const revisionRegressionWithStaleRecordDigest =
    withRevisionWriterRegression(advanced.record, trustedWriter(1100, 2));
  revisionRegressionWithStaleRecordDigest.recordDigest = 'f'.repeat(64);
  assert.equal(
    verifyMilestoneForecastRecord(revisionRegressionWithStaleRecordDigest).reason,
    'TAMPERED_HISTORY'
  );

  const advancedOutcome = recordMilestoneOutcome(
    genesis,
    makeOutcome(trustedWriter(1100, 3)),
    casFence(genesis, {expectedVersion: 0})
  );
  assert.equal(advancedOutcome.valid, true);
  const tamperedOutcomeReuse = JSON.parse(JSON.stringify(advancedOutcome.record));
  tamperedOutcomeReuse.outcomeHistory[0].outcome.writer = trustedWriter(1100, 2);
  tamperedOutcomeReuse.outcome.writer = trustedWriter(1100, 2);
  assert.equal(
    verifyMilestoneForecastRecord(tamperedOutcomeReuse).reason,
    'TAMPERED_HISTORY'
  );
  assert.equal(
    verifyMilestoneForecastRecord(
      withOutcomeWriterRegression(advancedOutcome.record, trustedWriter(1100, 2))
    ).reason,
    'WRITER_PROVENANCE_REGRESSION'
  );
  const outcomeRegressionWithStaleRecordDigest =
    withOutcomeWriterRegression(advancedOutcome.record, trustedWriter(1100, 2));
  outcomeRegressionWithStaleRecordDigest.recordDigest = 'f'.repeat(64);
  assert.equal(
    verifyMilestoneForecastRecord(outcomeRegressionWithStaleRecordDigest).reason,
    'TAMPERED_HISTORY'
  );

  const revisionThenOutcome = recordMilestoneOutcome(
    advanced.record,
    {
      ...makeOutcome(trustedWriter(1100, 4)),
      recordedAtMs: BASE_TIME + 2 * DAY_MS
    },
    casFence(advanced.record)
  );
  assert.equal(revisionThenOutcome.valid, true);
  const revisionThenOutcomeRegression = JSON.parse(
    JSON.stringify(revisionThenOutcome.record)
  );
  revisionThenOutcomeRegression.revisions[0].writer = trustedWriter(1100, 2);
  const resealedRevisionThenOutcome = resealHistory(revisionThenOutcomeRegression);
  assert.equal(
    verifyMilestoneForecastRecord(resealedRevisionThenOutcome).reason,
    'WRITER_PROVENANCE_REGRESSION'
  );
  const revisionThenOutcomeTamper = JSON.parse(
    JSON.stringify(resealedRevisionThenOutcome)
  );
  revisionThenOutcomeTamper.outcomeHistory[0].entryDigest = 'f'.repeat(64);
  revisionThenOutcomeTamper.recordDigest = recordDigest(revisionThenOutcomeTamper);
  assert.equal(
    verifyMilestoneForecastRecord(revisionThenOutcomeTamper).reason,
    'TAMPERED_HISTORY'
  );

  const outcomeThenRevision = appendForecastRevision(
    advancedOutcome.record,
    makeRevision(trustedWriter(1100, 4)),
    casFence(advancedOutcome.record)
  );
  assert.equal(outcomeThenRevision.valid, true);
  const outcomeThenRevisionRegression = JSON.parse(JSON.stringify(outcomeThenRevision.record));
  outcomeThenRevisionRegression.outcomeHistory[0].outcome.writer = trustedWriter(1100, 2);
  const resealedOutcomeThenRevision = resealHistory(outcomeThenRevisionRegression);
  assert.equal(
    verifyMilestoneForecastRecord(resealedOutcomeThenRevision).reason,
    'WRITER_PROVENANCE_REGRESSION'
  );
  const outcomeThenRevisionTamper = JSON.parse(
    JSON.stringify(resealedOutcomeThenRevision)
  );
  outcomeThenRevisionTamper.revisions[0].entryDigest = 'f'.repeat(64);
  outcomeThenRevisionTamper.recordDigest = recordDigest(outcomeThenRevisionTamper);
  assert.equal(
    verifyMilestoneForecastRecord(outcomeThenRevisionTamper).reason,
    'TAMPERED_HISTORY'
  );
});

test('verifyMilestoneForecastRecord detects baseline, scope, chain, outcome, and proxy tampering', () => {
  const genesis = createValidRecord();
  const rev1 = appendForecastRevision(genesis, {
    recordedAtMs: BASE_TIME + DAY_MS, headSha: HEAD_B, writer: trustedWriter(1002),
    reasonCode: 'CAPACITY_UPDATE',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + DAY_MS, projectedAcceptanceMs: BASE_TIME + 11 * DAY_MS})
  }, casFence(genesis, {expectedVersion: 0})).record;

  const clone = () => JSON.parse(JSON.stringify(rev1));

  // Proxy/invalid shape
  assert.equal(verifyMilestoneForecastRecord(new Proxy(clone(), {})).reason, 'INVALID_RECORD');
  assert.equal(verifyMilestoneForecastRecord(null).reason, 'INVALID_RECORD');

  // Untrusted writer / invalid original forecast / invalid scope
  const badWriter = clone();
  badWriter.writer.source = 'manual-laptop';
  assert.equal(verifyMilestoneForecastRecord(badWriter).reason, 'UNTRUSTED_WRITER');

  const badOrig = clone();
  badOrig.originalForecast.forecastedAtMs = BASE_TIME + 100;
  assert.equal(verifyMilestoneForecastRecord(badOrig).reason, 'FUTURE_FORECAST_TIMESTAMP');

  const badScopeObj = clone();
  badScopeObj.scope.issueNumbers = [];
  assert.equal(verifyMilestoneForecastRecord(badScopeObj).reason, 'INVALID_SCOPE');

  // Tampered scope digest
  const badScopeDigest = clone();
  badScopeDigest.scopeDigest = '9'.repeat(64);
  assert.equal(verifyMilestoneForecastRecord(badScopeDigest).reason, 'TAMPERED_SCOPE_DIGEST');

  // Tampered baseline (modifying originalForecast within valid confidence band without matching baselineDigest)
  const badBaseline = clone();
  badBaseline.originalForecast.projectedAcceptanceMs = BASE_TIME + 11 * DAY_MS;
  assert.equal(verifyMilestoneForecastRecord(badBaseline).reason, 'TAMPERED_BASELINE');

  // Tampered revision chain entries
  const badRevIndex = clone();
  badRevIndex.revisions[0].revisionIndex = 2;
  assert.equal(verifyMilestoneForecastRecord(badRevIndex).reason, 'TAMPERED_HISTORY');

  const badRevWriter = clone();
  badRevWriter.revisions[0].writer.source = 'chat';
  assert.equal(verifyMilestoneForecastRecord(badRevWriter).reason, 'TAMPERED_HISTORY');

  const badRevForecast = clone();
  badRevForecast.revisions[0].forecast.forecastedAtMs = BASE_TIME + 10 * DAY_MS;
  assert.equal(verifyMilestoneForecastRecord(badRevForecast).reason, 'TAMPERED_HISTORY');

  const badRevScope = clone();
  badRevScope.revisions[0].scope.issueNumbers = [999];
  assert.equal(verifyMilestoneForecastRecord(badRevScope).reason, 'TAMPERED_HISTORY');

  const badRevDigest = clone();
  badRevDigest.revisions[0].entryDigest = '8'.repeat(64);
  assert.equal(verifyMilestoneForecastRecord(badRevDigest).reason, 'TAMPERED_HISTORY');

  // Tampered chainHeadDigest, outcome casVersion, updatedAtMs, recordDigest
  const badChainHead = clone();
  badChainHead.chainHeadDigest = '7'.repeat(64);
  assert.equal(verifyMilestoneForecastRecord(badChainHead).reason, 'TAMPERED_HISTORY');

  const badOutcomeCas = clone();
  badOutcomeCas.recordVersion = 2; // outcome.casVersion is still 0 while revisions.length === 1
  assert.equal(verifyMilestoneForecastRecord(badOutcomeCas).reason, 'TAMPERED_HISTORY');

  const badUpdatedAt = clone();
  badUpdatedAt.updatedAtMs = BASE_TIME + 99 * DAY_MS;
  assert.equal(verifyMilestoneForecastRecord(badUpdatedAt).reason, 'TAMPERED_HISTORY');

  const badRecordDigest = clone();
  badRecordDigest.recordDigest = '6'.repeat(64);
  assert.equal(verifyMilestoneForecastRecord(badRecordDigest).reason, 'TAMPERED_HISTORY');

  const badOutcomeReason = clone();
  badOutcomeReason.outcome.reasonCode = 'bad space!';
  assert.equal(verifyMilestoneForecastRecord(badOutcomeReason).reason, 'INVALID_OUTCOME_STATE');

  const badOutcomeWriter = clone();
  badOutcomeWriter.outcome.writer.actorType = 'unknown';
  assert.equal(verifyMilestoneForecastRecord(badOutcomeWriter).reason, 'UNTRUSTED_WRITER');

  const badClosureTs = clone();
  badClosureTs.outcome.githubIssuesClosedAtMs = BASE_TIME - 1;
  assert.equal(verifyMilestoneForecastRecord(badClosureTs).reason, 'INVALID_OUTCOME_STATE');

  // appendForecastRevision and recordMilestoneOutcome reject tampered records immediately
  assert.equal(appendForecastRevision(badBaseline, {}, casFence(badBaseline, {expectedVersion: 1})).reason, 'TAMPERED_BASELINE');
  assert.equal(recordMilestoneOutcome(badRecordDigest, {}, casFence(badRecordDigest, {expectedVersion: 1})).reason, 'TAMPERED_HISTORY');
});

test('recordMilestoneOutcome distinguishes verified acceptance from issue closure and enforces terminal fencing', () => {
  const genesis = createValidRecord();

  // Issue closure without verified acceptance -> closed_unaccepted
  const closed = recordMilestoneOutcome(genesis, {
    status: 'closed_unaccepted',
    recordedAtMs: BASE_TIME + 9 * DAY_MS,
    writer: trustedWriter(1010),
    githubIssuesClosedAtMs: BASE_TIME + 9 * DAY_MS,
    reasonCode: 'AWAITING_EXACT_HEAD_ACCEPTANCE'
  }, casFence(genesis, {expectedVersion: 0}));
  assert.equal(closed.valid, true);
  assert.equal(closed.status, 'closed_unaccepted');
  assert.equal(closed.hasVerifiedAcceptance, false);
  assert.equal(closed.record.outcome.actualAcceptance, null);
  assert.equal(closed.record.outcome.githubIssuesClosedAtMs, BASE_TIME + 9 * DAY_MS);

  // Reject missing closure timestamp on closed_unaccepted
  assert.equal(recordMilestoneOutcome(genesis, {
    status: 'closed_unaccepted', recordedAtMs: BASE_TIME + DAY_MS, writer: trustedWriter(1011)
  }, casFence(genesis, {expectedVersion: 0})).reason, 'MISSING_ISSUE_CLOSURE_TIMESTAMP');

  // Finding (3): reject all-zero 40-hex commit sentinel for verified acceptance
  assert.equal(recordMilestoneOutcome(closed.record, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 11 * DAY_MS,
    writer: trustedWriter(1012),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 11 * DAY_MS,
      exactHeadSha: ZERO_SHA40,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(closed.record, {expectedVersion: 1})).reason, 'INVALID_OUTCOME_STATE');

  // Finding (2): reject verified acceptance preceding latest forecast revision (e.g. acceptance at +115 after revision at +120)
  const revisedAt120 = appendForecastRevision(genesis, {
    recordedAtMs: BASE_TIME + 120,
    headSha: HEAD_B,
    writer: trustedWriter(1099),
    reasonCode: 'RECALIBRATION',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + 120,
      projectedAcceptanceMs: BASE_TIME + 10 * DAY_MS
    })
  }, casFence(genesis, {expectedVersion: 0})).record;
  assert.equal(recordMilestoneOutcome(revisedAt120, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 125,
    writer: trustedWriter(1100),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 115,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(revisedAt120, {expectedVersion: 1})).reason, 'ACCEPTANCE_PRECEDES_LATEST_FORECAST');

  // Reject unverified acceptance (review or checks missing)
  assert.equal(recordMilestoneOutcome(closed.record, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 11 * DAY_MS,
    writer: trustedWriter(1012),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 11 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: false,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(closed.record, {expectedVersion: 1})).reason, 'UNVERIFIED_ACCEPTANCE');

  // Reject incomplete scope acceptance
  assert.equal(recordMilestoneOutcome(closed.record, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 11 * DAY_MS,
    writer: trustedWriter(1013),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 11 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205]
    }
  }, casFence(closed.record, {expectedVersion: 1})).reason, 'INCOMPLETE_ACCEPTANCE_SCOPE');

  // Reject actualAcceptance attached to non-accepted status
  assert.equal(recordMilestoneOutcome(genesis, {
    status: 'open',
    recordedAtMs: BASE_TIME + DAY_MS,
    writer: trustedWriter(1014),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + DAY_MS,
      exactHeadSha: HEAD_A,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(genesis, {expectedVersion: 0})).reason, 'INVALID_OUTCOME_STATE');

  // Reject malformed actualAcceptance shape
  assert.equal(recordMilestoneOutcome(genesis, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + DAY_MS,
    writer: trustedWriter(1015),
    actualAcceptance: null
  }, casFence(genesis, {expectedVersion: 0})).reason, 'INVALID_OUTCOME_STATE');

  // Valid verified acceptance preserving separate githubIssuesClosedAtMs
  const accepted = recordMilestoneOutcome(closed.record, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 11 * DAY_MS,
    writer: trustedWriter(1016),
    githubIssuesClosedAtMs: BASE_TIME + 9 * DAY_MS,
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 11 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [211, 201, 205]
    }
  }, casFence(closed.record, {expectedVersion: 1}));
  assert.equal(accepted.valid, true);
  assert.equal(accepted.hasVerifiedAcceptance, true);
  assert.equal(accepted.record.outcome.actualAcceptance.acceptedAtMs, BASE_TIME + 11 * DAY_MS);
  assert.equal(accepted.record.outcome.githubIssuesClosedAtMs, BASE_TIME + 9 * DAY_MS);
  assert.deepEqual(accepted.record.outcome.actualAcceptance.verifiedIssueNumbers, [201, 205, 211]);

  // Terminal milestones reject further revisions and outcomes
  assert.equal(appendForecastRevision(accepted.record, {
    recordedAtMs: BASE_TIME + 12 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(1017),
    reasonCode: 'RECALIBRATION', forecast: baseForecast({forecastedAtMs: BASE_TIME + 12 * DAY_MS})
  }, casFence(accepted.record, {expectedVersion: 2})).reason, 'MILESTONE_TERMINAL');

  assert.equal(recordMilestoneOutcome(accepted.record, {
    status: 'cancelled', recordedAtMs: BASE_TIME + 12 * DAY_MS, writer: trustedWriter(1018)
  }, casFence(accepted.record, {expectedVersion: 2})).reason, 'MILESTONE_TERMINAL');

  // Stale CAS, bad outcome input, untrusted writer
  assert.equal(recordMilestoneOutcome(genesis, {
    status: 'overdue', recordedAtMs: BASE_TIME + DAY_MS, writer: trustedWriter(1019)
  }, casFence(genesis, {expectedVersion: 5})).reason, 'STALE_WRITE_CONFLICT');
  assert.equal(recordMilestoneOutcome(genesis, {
    status: 'invalid', recordedAtMs: BASE_TIME + DAY_MS, writer: trustedWriter(1019)
  }, casFence(genesis, {expectedVersion: 0})).reason, 'INVALID_OUTCOME_INPUT');
  assert.equal(recordMilestoneOutcome(genesis, {
    status: 'overdue', recordedAtMs: BASE_TIME + DAY_MS, writer: {...trustedWriter(1019), source: 'chat'}
  }, casFence(genesis, {expectedVersion: 0})).reason, 'UNTRUSTED_WRITER');
});

test('reconcileMilestoneForecastHistory accepts monotonic fast-forward and rejects forks, stale writes, and baseline conflicts', () => {
  const genesis = createValidRecord();
  const rev1 = appendForecastRevision(genesis, {
    recordedAtMs: BASE_TIME + 2 * DAY_MS, headSha: HEAD_B, writer: trustedWriter(2001),
    reasonCode: 'CAPACITY_UPDATE',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + 2 * DAY_MS, projectedAcceptanceMs: BASE_TIME + 11 * DAY_MS})
  }, casFence(genesis, {expectedVersion: 0})).record;
  const rev2 = appendForecastRevision(rev1, {
    recordedAtMs: BASE_TIME + 4 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(2002),
    reasonCode: 'DEPENDENCY_SHIFT',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + 4 * DAY_MS, projectedAcceptanceMs: BASE_TIME + 13 * DAY_MS})
  }, casFence(rev1, {expectedVersion: 1})).record;

  // Identical -> NO_OP_IDENTICAL
  const same = reconcileMilestoneForecastHistory(rev1, rev1);
  assert.equal(same.valid, true);
  assert.equal(same.action, 'NO_OP_IDENTICAL');

  // Fast-forward -> FAST_FORWARD_ACCEPTED
  const ff = reconcileMilestoneForecastHistory(genesis, rev2);
  assert.equal(ff.valid, true);
  assert.equal(ff.action, 'FAST_FORWARD_ACCEPTED');
  assert.equal(ff.appendedRevisionCount, 2);
  assert.equal(ff.reconciledVersion, 2);

  // Stale incoming write -> STALE_WRITE_CONFLICT
  const stale = reconcileMilestoneForecastHistory(rev2, rev1);
  assert.equal(stale.valid, false);
  assert.equal(stale.reason, 'STALE_WRITE_CONFLICT');

  // Conflicting fork at same version -> CONFLICTING_HISTORY_FORK
  const altRev1 = appendForecastRevision(genesis, {
    recordedAtMs: BASE_TIME + 2 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(2003),
    reasonCode: 'RISK_REASSESSMENT',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + 2 * DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 13 * DAY_MS,
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 11 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 16 * DAY_MS,
        statisticalConfidence: false
      }
    })
  }, casFence(genesis, {expectedVersion: 0})).record;
  assert.equal(reconcileMilestoneForecastHistory(rev1, altRev1).reason, 'CONFLICTING_HISTORY_FORK');

  // Conflicting fork at higher version (diverged revision history) -> CONFLICTING_HISTORY_FORK
  const altRev2 = appendForecastRevision(altRev1, {
    recordedAtMs: BASE_TIME + 5 * DAY_MS, headSha: HEAD_C, writer: trustedWriter(2004),
    reasonCode: 'RECALIBRATION',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + 5 * DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 14 * DAY_MS,
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 12 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 18 * DAY_MS,
        statisticalConfidence: false
      }
    })
  }, casFence(altRev1, {expectedVersion: 1})).record;
  assert.equal(reconcileMilestoneForecastHistory(rev1, altRev2).reason, 'CONFLICTING_HISTORY_FORK');

  // Finding (1) regression: divergent outcome histories MUST be rejected!
  // Version-1 closed_unaccepted vs independent version-1 overdue + version-2 revision MUST NOT fast-forward or lose closure.
  const closedAtV1 = recordMilestoneOutcome(genesis, {
    status: 'closed_unaccepted',
    recordedAtMs: BASE_TIME + 2 * DAY_MS,
    writer: trustedWriter(2010),
    githubIssuesClosedAtMs: BASE_TIME + 2 * DAY_MS
  }, casFence(genesis, {expectedVersion: 0})).record;
  const overdueAtV1 = recordMilestoneOutcome(genesis, {
    status: 'overdue',
    recordedAtMs: BASE_TIME + 2 * DAY_MS,
    writer: trustedWriter(2011)
  }, casFence(genesis, {expectedVersion: 0})).record;
  const overdueThenRevAtV2 = appendForecastRevision(overdueAtV1, {
    recordedAtMs: BASE_TIME + 3 * DAY_MS,
    headSha: HEAD_B,
    writer: trustedWriter(2012),
    reasonCode: 'RECALIBRATION',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + 3 * DAY_MS, projectedAcceptanceMs: BASE_TIME + 12 * DAY_MS})
  }, casFence(overdueAtV1, {expectedVersion: 1})).record;
  const divergentOutcomeReconcile = reconcileMilestoneForecastHistory(closedAtV1, overdueThenRevAtV2);
  assert.equal(divergentOutcomeReconcile.valid, false);
  assert.equal(divergentOutcomeReconcile.reason, 'CONFLICTING_HISTORY_FORK');
  assert.equal(divergentOutcomeReconcile.digestAuthenticatesWriter, false);

  // Linear descendant extending closedAtV1 with a revision + acceptance fast-forwards cleanly preserving closure
  const closedThenRev = appendForecastRevision(closedAtV1, {
    recordedAtMs: BASE_TIME + 3 * DAY_MS,
    headSha: HEAD_B,
    writer: trustedWriter(2013),
    reasonCode: 'RECALIBRATION',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + 3 * DAY_MS, projectedAcceptanceMs: BASE_TIME + 12 * DAY_MS})
  }, casFence(closedAtV1, {expectedVersion: 1})).record;
  const closedThenAccepted = recordMilestoneOutcome(closedThenRev, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 4 * DAY_MS,
    writer: trustedWriter(2014),
    githubIssuesClosedAtMs: BASE_TIME + 2 * DAY_MS,
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 4 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(closedThenRev, {expectedVersion: 2})).record;
  const linearOutcomeFf = reconcileMilestoneForecastHistory(closedAtV1, closedThenAccepted);
  assert.equal(linearOutcomeFf.valid, true);
  assert.equal(linearOutcomeFf.action, 'FAST_FORWARD_ACCEPTED');
  assert.equal(linearOutcomeFf.appendedRevisionCount, 1);
  assert.equal(linearOutcomeFf.appendedOutcomeCount, 1);
  assert.equal(linearOutcomeFf.record.outcomeHistory[0].outcome.status, 'closed_unaccepted');
  assert.equal(linearOutcomeFf.record.outcomeHistory[1].outcome.status, 'accepted');

  // Verify tampered outcomeHistory entries and terminal-violation chains fail closed
  const badOutHistory = JSON.parse(JSON.stringify(closedThenAccepted));
  badOutHistory.outcomeHistory[0].entryDigest = '5'.repeat(64);
  assert.equal(verifyMilestoneForecastRecord(badOutHistory).reason, 'TAMPERED_HISTORY');

  const badOutShape = JSON.parse(JSON.stringify(closedThenAccepted));
  badOutShape.outcomeHistory[0].outcomeIndex = 9;
  assert.equal(verifyMilestoneForecastRecord(badOutShape).reason, 'TAMPERED_HISTORY');

  const badOutMismatchedHead = JSON.parse(JSON.stringify(closedThenAccepted));
  badOutMismatchedHead.outcome.reasonCode = 'MUTATED';
  assert.equal(verifyMilestoneForecastRecord(badOutMismatchedHead).reason, 'TAMPERED_HISTORY');

  const badBaselineScope = JSON.parse(JSON.stringify(genesis));
  badBaselineScope.baselineScope.acceptanceCriteriaDigest = CRITERIA_V2;
  assert.equal(verifyMilestoneForecastRecord(badBaselineScope).reason, 'TAMPERED_BASELINE');

  const badGenesisOutcome = JSON.parse(JSON.stringify(genesis));
  badGenesisOutcome.outcome.reasonCode = 'TAMPERED';
  assert.equal(verifyMilestoneForecastRecord(badGenesisOutcome).reason, 'TAMPERED_HISTORY');

  // Baseline conflict (different originalForecast for same repo & milestone) -> BASELINE_CONFLICT
  const diffBaseline = createValidRecord({
    originalForecast: baseForecast({
      projectedAcceptanceMs: BASE_TIME + 13 * DAY_MS,
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 11 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 16 * DAY_MS,
        statisticalConfidence: false
      }
    })
  });
  assert.equal(reconcileMilestoneForecastHistory(genesis, diffBaseline).reason, 'BASELINE_CONFLICT');

  // Identity mismatch -> IDENTITY_MISMATCH
  const otherMilestone = createValidRecord({milestoneId: 999});
  assert.equal(reconcileMilestoneForecastHistory(genesis, otherMilestone).reason, 'IDENTITY_MISMATCH');

  // Tampered base or incoming -> rejected
  assert.equal(reconcileMilestoneForecastHistory(null, genesis).reason, 'INVALID_RECORD');
  assert.equal(reconcileMilestoneForecastHistory(genesis, null).reason, 'INVALID_RECORD');
});

test('evaluateForwardMilestoneForecast enforces insufficient-evidence and uncalibrated guardrails deterministically', () => {
  const validBase = {
    repositoryId: 4201,
    milestoneId: 211,
    asOfMs: BASE_TIME,
    scope: baseScope(),
    remainingIssueCount: 3,
    scopeDeltaIssues: 0,
    blockedDependencies: [{dependencyId: 'M01', expectedUnblockAtMs: BASE_TIME + 2 * DAY_MS}],
    capacity: {verified: true, activeAgents: 2, maxAgents: 2, budgetVerified: true},
    comparableOutcomes: makeComparableOutcomes(MIN_CALIBRATED_OUTCOMES)
  };

  // >= 5 comparable verified outcomes produces deterministic exploratory projection
  // with confidenceBandMs strictly null and explicitly uncalibratedScenarioRangeMs (Finding 6)!
  const exploratory = evaluateForwardMilestoneForecast(validBase);
  assert.equal(exploratory.valid, true);
  assert.equal(exploratory.digestAuthenticatesInputs, false);
  assert.equal(exploratory.status, 'uncalibrated');
  assert.equal(exploratory.calibrationStatus, 'exploratory-uncalibrated');
  assert.equal(exploratory.calibratedAccuracyEstablished, false);
  assert.equal(exploratory.sampleCountEstablishesAccuracy, false);
  assert.equal(exploratory.comparableOutcomeCount, 5);
  assert.equal(exploratory.effectiveStartMs, BASE_TIME + 2 * DAY_MS);
  assert.equal(exploratory.effectiveParallelism, 2);
  assert.equal(exploratory.scopeRiskBps, 0);
  assert.ok(exploratory.projectedAcceptanceMs > exploratory.effectiveStartMs);
  assert.equal(exploratory.confidenceBandMs, null);
  assert.equal(exploratory.uncalibratedScenarioRangeMs.statisticalConfidence, false);
  assert.ok(exploratory.uncalibratedScenarioRangeMs.optimisticScenarioMs <= exploratory.projectedAcceptanceMs);
  assert.ok(exploratory.projectedAcceptanceMs <= exploratory.uncalibratedScenarioRangeMs.pessimisticScenarioMs);

  // Finding (4) regression: altering actualDurationMs or issueCount with IDENTICAL evidenceDigest MUST change basisDigest!
  const alteredDurationOutcomes = makeComparableOutcomes(MIN_CALIBRATED_OUTCOMES).map((item, idx) =>
    idx === 2 ? {...item, actualDurationMs: item.actualDurationMs * 3} : item
  );
  const alteredDuration = evaluateForwardMilestoneForecast({...validBase, comparableOutcomes: alteredDurationOutcomes});
  assert.notEqual(alteredDuration.projectedAcceptanceMs, exploratory.projectedAcceptanceMs);
  assert.notEqual(alteredDuration.basisDigest, exploratory.basisDigest);

  const alteredIssueCountOutcomes = makeComparableOutcomes(MIN_CALIBRATED_OUTCOMES).map((item, idx) =>
    idx === 2 ? {...item, issueCount: item.issueCount + 4} : item
  );
  const alteredIssueCount = evaluateForwardMilestoneForecast({...validBase, comparableOutcomes: alteredIssueCountOutcomes});
  assert.notEqual(alteredIssueCount.basisDigest, exploratory.basisDigest);

  // Positive scopeDeltaIssues widens pessimistic uncalibrated scenario deterministically
  const expanded = evaluateForwardMilestoneForecast({...validBase, scopeDeltaIssues: 2});
  assert.equal(expanded.scopeRiskBps, 1000);
  assert.equal(expanded.confidenceBandMs, null);
  assert.ok(expanded.uncalibratedScenarioRangeMs.pessimisticScenarioMs >
    exploratory.uncalibratedScenarioRangeMs.pessimisticScenarioMs);

  // < 5 comparable verified outcomes -> explicitly uncalibrated with null projection & null scenario range
  const thinSample = evaluateForwardMilestoneForecast({
    ...validBase,
    comparableOutcomes: makeComparableOutcomes(4)
  });
  assert.equal(thinSample.valid, true);
  assert.equal(thinSample.status, 'uncalibrated');
  assert.equal(thinSample.calibrationStatus, 'uncalibrated');
  assert.equal(thinSample.reason, 'INSUFFICIENT_SAMPLE_UNCALIBRATED');
  assert.equal(thinSample.projectedAcceptanceMs, null);
  assert.equal(thinSample.confidenceBandMs, null);
  assert.equal(thinSample.uncalibratedScenarioRangeMs, null);

  // Only closedOnly / unverified / scopeChanged outcomes -> excluded -> 0 usable -> unknown
  const excludedOnly = evaluateForwardMilestoneForecast({
    ...validBase,
    comparableOutcomes: [
      ...makeComparableOutcomes(3, {closedOnly: true}),
      {
        ...makeComparableOutcomes(1)[0],
        milestoneId: 501,
        evidenceDigest: 'a'.repeat(64),
        verifiedAccepted: false
      },
      {
        ...makeComparableOutcomes(1)[0],
        milestoneId: 502,
        evidenceDigest: 'b'.repeat(64),
        scopeChanged: true
      }
    ]
  });
  assert.equal(excludedOnly.valid, true, excludedOnly.reason);
  assert.equal(excludedOnly.status, 'unknown');
  assert.equal(excludedOnly.reason, 'INSUFFICIENT_COMPARABLE_OUTCOMES');
  assert.equal(excludedOnly.excludedUnverifiedCount, 4);
  assert.equal(excludedOnly.excludedScopeChangedCount, 1);
  assert.equal(excludedOnly.projectedAcceptanceMs, null);

  // Unknown dependency unblock, unverified capacity/budget, and 0 remaining issues -> unknown
  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    blockedDependencies: [{dependencyId: 'M01', expectedUnblockAtMs: null}]
  }).reason, 'DEPENDENCY_UNBLOCK_UNKNOWN');

  const staleDependency = evaluateForwardMilestoneForecast({
    ...validBase,
    blockedDependencies: [{dependencyId: 'M01', expectedUnblockAtMs: BASE_TIME - 1}]
  });
  assert.equal(staleDependency.reason, 'DEPENDENCY_UNBLOCK_STALE');
  assert.equal(staleDependency.status, 'unknown');
  assert.equal(staleDependency.projectedAcceptanceMs, null);
  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    blockedDependencies: [{dependencyId: 'M01', expectedUnblockAtMs: BASE_TIME}]
  }).reason, 'EXPLORATORY_FORECAST_UNCALIBRATED');

  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    capacity: {verified: true, activeAgents: 2, maxAgents: 2, budgetVerified: false}
  }).reason, 'CAPACITY_OR_BUDGET_UNVERIFIED');

  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    remainingIssueCount: 0
  }).reason, 'NO_REMAINING_ISSUES_AWAITING_ACCEPTANCE');

  // Fail-closed validation: cross-repo outcomes, duplicates, malformed inputs
  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    comparableOutcomes: makeComparableOutcomes(1, {repositoryId: 9999})
  }).reason, 'CROSS_REPO_EVIDENCE_FORBIDDEN');

  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    comparableOutcomes: [makeComparableOutcomes(1)[0], makeComparableOutcomes(1)[0]]
  }).reason, 'DUPLICATE_COMPARABLE_OUTCOME');

  assert.equal(evaluateForwardMilestoneForecast(null).reason, 'INVALID_FORWARD_FORECAST_INPUT');
  assert.equal(evaluateForwardMilestoneForecast({...validBase, remainingIssueCount: 99}).reason, 'INVALID_SCOPE');
  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    blockedDependencies: [{dependencyId: 'dup', expectedUnblockAtMs: 1}, {dependencyId: 'dup', expectedUnblockAtMs: 2}]
  }).reason, 'INVALID_DEPENDENCY_INPUT');
  assert.equal(evaluateForwardMilestoneForecast({
    ...validBase,
    comparableOutcomes: [{bad: true}]
  }).reason, 'INVALID_COMPARABLE_OUTCOME');
});

test('forecast calibration distinguishes every 0..4 sample boundary from exploratory >=5 evidence', () => {
  const input = {
    repositoryId: 4201,
    milestoneId: 211,
    asOfMs: BASE_TIME,
    scope: baseScope(),
    remainingIssueCount: 3,
    scopeDeltaIssues: 0,
    blockedDependencies: [],
    capacity: {verified: true, activeAgents: 2, maxAgents: 2, budgetVerified: true},
    comparableOutcomes: []
  };

  const zero = evaluateForwardMilestoneForecast(input);
  assert.equal(zero.valid, true);
  assert.equal(zero.status, 'unknown');
  assert.equal(zero.calibrationStatus, 'unknown');
  assert.equal(zero.reason, 'INSUFFICIENT_COMPARABLE_OUTCOMES');
  assert.equal(zero.comparableOutcomeCount, 0);
  assert.equal(zero.projectedAcceptanceMs, null);
  assert.equal(zero.calibratedAccuracyEstablished, false);
  assert.equal(zero.sampleCountEstablishesAccuracy, false);

  for (let count = 1; count < MIN_CALIBRATED_OUTCOMES; count++) {
    const result = evaluateForwardMilestoneForecast({
      ...input,
      comparableOutcomes: makeComparableOutcomes(count)
    });
    assert.equal(result.valid, true, `sample count ${count}`);
    assert.equal(result.status, 'uncalibrated', `sample count ${count}`);
    assert.equal(result.calibrationStatus, 'uncalibrated', `sample count ${count}`);
    assert.equal(result.reason, 'INSUFFICIENT_SAMPLE_UNCALIBRATED', `sample count ${count}`);
    assert.equal(result.comparableOutcomeCount, count, `sample count ${count}`);
    assert.equal(result.projectedAcceptanceMs, null, `sample count ${count}`);
    assert.equal(result.confidenceBandMs, null, `sample count ${count}`);
    assert.equal(result.uncalibratedScenarioRangeMs, null, `sample count ${count}`);
    assert.equal(result.calibratedAccuracyEstablished, false, `sample count ${count}`);
    assert.equal(result.sampleCountEstablishesAccuracy, false, `sample count ${count}`);
  }

  const five = evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: makeComparableOutcomes(MIN_CALIBRATED_OUTCOMES)
  });
  assert.equal(five.valid, true);
  assert.equal(five.status, 'uncalibrated');
  assert.equal(five.calibrationStatus, 'exploratory-uncalibrated');
  assert.equal(five.reason, 'EXPLORATORY_FORECAST_UNCALIBRATED');
  assert.equal(five.comparableOutcomeCount, MIN_CALIBRATED_OUTCOMES);
  assert.equal(five.confidenceBandMs, null);
  assert.equal(five.uncalibratedScenarioRangeMs.statisticalConfidence, false);
  assert.equal(five.calibratedAccuracyEstablished, false);
  assert.equal(five.sampleCountEstablishesAccuracy, false);

  const closureIsNotAcceptance = evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: makeComparableOutcomes(MIN_CALIBRATED_OUTCOMES, {closedOnly: true})
  });
  assert.equal(closureIsNotAcceptance.comparableOutcomeCount, 0);
  assert.equal(closureIsNotAcceptance.excludedUnverifiedCount, 5);
  assert.equal(closureIsNotAcceptance.reason, 'INSUFFICIENT_COMPARABLE_OUTCOMES');

  const unverifiedAcceptance = evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: makeComparableOutcomes(MIN_CALIBRATED_OUTCOMES, {verifiedAccepted: false})
  });
  assert.equal(unverifiedAcceptance.comparableOutcomeCount, 0);
  assert.equal(unverifiedAcceptance.excludedUnverifiedCount, 5);
  assert.equal(unverifiedAcceptance.reason, 'INSUFFICIENT_COMPARABLE_OUTCOMES');
});

test('forecast basis binds comparable evidence provenance and rejects proxy or getter evidence', () => {
  const outcomes = makeComparableOutcomes(MIN_CALIBRATED_OUTCOMES);
  const input = {
    repositoryId: 4201,
    milestoneId: 211,
    asOfMs: BASE_TIME,
    scope: baseScope(),
    remainingIssueCount: 3,
    scopeDeltaIssues: 0,
    blockedDependencies: [],
    capacity: {verified: true, activeAgents: 2, maxAgents: 2, budgetVerified: true},
    comparableOutcomes: outcomes
  };
  const baseline = evaluateForwardMilestoneForecast(input);
  const changedEvidenceDigest = evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: outcomes.map((outcome, index) =>
      index === 0
        ? {...outcome, evidenceDigest: 'f'.repeat(64)}
        : outcome
    )
  });
  assert.equal(baseline.valid, true);
  assert.equal(changedEvidenceDigest.valid, true);
  assert.equal(changedEvidenceDigest.projectedAcceptanceMs, baseline.projectedAcceptanceMs);
  assert.notEqual(changedEvidenceDigest.basisDigest, baseline.basisDigest);
  assert.equal(changedEvidenceDigest.digestAuthenticatesInputs, false);
  assert.deepEqual(
    changedEvidenceDigest.comparableEvidenceDigests,
    ['f'.repeat(64), ...outcomes.slice(1).map(item => item.evidenceDigest)]
  );

  const duplicateEvidence = outcomes.map((outcome, index) =>
    index === outcomes.length - 1
      ? {...outcome, evidenceDigest: outcomes[0].evidenceDigest}
      : outcome
  );
  assert.equal(
    evaluateForwardMilestoneForecast({...input, comparableOutcomes: duplicateEvidence}).reason,
    'DUPLICATE_COMPARABLE_EVIDENCE'
  );

  const reversed = evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: [...outcomes].reverse()
  });
  assert.equal(reversed.basisDigest, baseline.basisDigest);
  assert.deepEqual(reversed.comparableEvidenceDigests, baseline.comparableEvidenceDigests);

  assert.equal(evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: [new Proxy(outcomes[0], {}), ...outcomes.slice(1)]
  }).reason, 'INVALID_COMPARABLE_OUTCOME');
  assert.equal(evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: outcomes.map((outcome, index) => {
      if (index !== 0) return outcome;
      const getterOutcome = {...outcome};
      Object.defineProperty(getterOutcome, 'evidenceDigest', {
        enumerable: true,
        get() {
          throw new Error('evidence getter must not execute');
        }
      });
      return getterOutcome;
    })
  }).reason, 'INVALID_COMPARABLE_OUTCOME');
  assert.equal(evaluateForwardMilestoneForecast({
    ...input,
    comparableOutcomes: outcomes.map((outcome, index) =>
      index === 0 ? {...outcome, evidenceDigest: ZERO_SHA64} : outcome
    )
  }).reason, 'INVALID_COMPARABLE_OUTCOME');
});

test('forward forecast hashes use ordinal ordering independent of locale', () => {
  const input = {
    repositoryId: 4201,
    milestoneId: 211,
    asOfMs: BASE_TIME,
    scope: baseScope(),
    remainingIssueCount: 3,
    scopeDeltaIssues: 0,
    blockedDependencies: ['a', 'A', 'a-', 'a_'].map(dependencyId => ({
      dependencyId,
      expectedUnblockAtMs: BASE_TIME + DAY_MS
    })),
    capacity: {verified: true, activeAgents: 2, maxAgents: 2, budgetVerified: true},
    comparableOutcomes: makeComparableOutcomes(5)
  };
  const expected = evaluateForwardMilestoneForecast(input);
  const originalLocaleCompare = String.prototype.localeCompare;
  try {
    String.prototype.localeCompare = function(other) {
      return originalLocaleCompare.call(other, this);
    };
    const reversedLocale = evaluateForwardMilestoneForecast(input);
    assert.equal(reversedLocale.basisDigest, expected.basisDigest);
    assert.equal(reversedLocale.projectedAcceptanceMs, expected.projectedAcceptanceMs);
  } finally {
    String.prototype.localeCompare = originalLocaleCompare;
  }
  assert.equal(
    evaluateForwardMilestoneForecast({...input, blockedDependencies: [...input.blockedDependencies].reverse()}).basisDigest,
    expected.basisDigest
  );
});

test('forward forecast rejects unsafe timestamps and retains exact integer rounding', () => {
  const input = {
    repositoryId: 4201,
    milestoneId: 211,
    asOfMs: Number.MAX_SAFE_INTEGER - 1,
    scope: baseScope(),
    remainingIssueCount: 1,
    scopeDeltaIssues: 0,
    blockedDependencies: [],
    capacity: {verified: true, activeAgents: 1, maxAgents: 1, budgetVerified: true},
    comparableOutcomes: makeComparableOutcomes(5, {issueCount: 1, actualDurationMs: 1})
      .map((outcome, index) => index === 4 ? {...outcome, actualDurationMs: 2} : outcome)
  };
  const unsafePessimistic = evaluateForwardMilestoneForecast(input);
  assert.equal(unsafePessimistic.valid, false);
  assert.equal(unsafePessimistic.reason, 'FORECAST_TIMESTAMP_OUT_OF_RANGE');
  assert.equal(unsafePessimistic.projectedAcceptanceMs, null);
  assert.equal(unsafePessimistic.uncalibratedScenarioRangeMs, null);
  assert.equal(evaluateForwardMilestoneForecast({...input, asOfMs: Number.MAX_SAFE_INTEGER}).reason,
    'FORECAST_TIMESTAMP_OUT_OF_RANGE');

  const boundary = evaluateForwardMilestoneForecast({...input, asOfMs: Number.MAX_SAFE_INTEGER - 2});
  assert.equal(boundary.valid, true);
  assert.equal(boundary.uncalibratedScenarioRangeMs.pessimisticScenarioMs, Number.MAX_SAFE_INTEGER);

  const exactRounding = evaluateForwardMilestoneForecast({
    ...input,
    asOfMs: 0,
    comparableOutcomes: makeComparableOutcomes(5, {
      issueCount: 3,
      actualDurationMs: Number.MAX_SAFE_INTEGER
    })
  });
  assert.equal(exactRounding.valid, true);
  assert.equal(exactRounding.perIssueMedianMs, 3_002_399_751_580_330);
  assert.equal(exactRounding.projectedAcceptanceMs, 3_002_399_751_580_330);
});

test('measureMilestoneDeliveryDrift reports signed drift separately from target variance across all lifecycle states', () => {
  const genesis = createValidRecord(); // ownerTarget: +12d, originalForecast: +10d

  // Revise forecast to +13d (unchanged scope)
  const revised = appendForecastRevision(genesis, {
    recordedAtMs: BASE_TIME + 3 * DAY_MS,
    headSha: HEAD_B,
    writer: trustedWriter(3001),
    reasonCode: 'CAPACITY_UPDATE',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + 3 * DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 13 * DAY_MS,
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 11 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 16 * DAY_MS,
        statisticalConfidence: false
      }
    })
  }, casFence(genesis, {expectedVersion: 0})).record;

  // Open milestone before deadline -> unmeasured
  const openDrift = measureMilestoneDeliveryDrift(revised, {asOfMs: BASE_TIME + 5 * DAY_MS});
  assert.equal(openDrift.valid, true);
  assert.equal(openDrift.milestoneState, 'open');
  assert.equal(openDrift.outcomeMeasured, false);
  assert.equal(openDrift.originalForecastDriftMs, null);
  assert.equal(openDrift.latestForecastDriftMs, null);
  assert.equal(openDrift.ownerTargetVarianceMs, null);
  assert.equal(openDrift.forecastRevisionShiftMs, 3 * DAY_MS);

  // Open milestone past latestForecast -> overdue with advisory elapsed indicator, drift still null
  const overdueByClock = measureMilestoneDeliveryDrift(revised, {asOfMs: BASE_TIME + 15 * DAY_MS});
  assert.equal(overdueByClock.milestoneState, 'overdue');
  assert.equal(overdueByClock.outcomeMeasured, false);
  assert.equal(overdueByClock.originalForecastDriftMs, null);
  assert.equal(overdueByClock.elapsedPastLatestForecastMs, 2 * DAY_MS);

  // Explicit missingEvidence -> missing-evidence without manufacturing drift
  const missing = measureMilestoneDeliveryDrift(revised, {missingEvidence: true});
  assert.equal(missing.milestoneState, 'missing-evidence');
  assert.equal(missing.originalForecastDriftMs, null);

  // Explicit overdue outcome without asOfMs
  const explicitOverdue = recordMilestoneOutcome(revised, {
    status: 'overdue', recordedAtMs: BASE_TIME + 14 * DAY_MS, writer: trustedWriter(3002)
  }, casFence(revised, {expectedVersion: 1})).record;
  const overdueDrift = measureMilestoneDeliveryDrift(explicitOverdue);
  assert.equal(overdueDrift.milestoneState, 'overdue');
  assert.equal(overdueDrift.elapsedPastLatestForecastMs, null);

  // Cancelled milestone
  const cancelled = recordMilestoneOutcome(revised, {
    status: 'cancelled', recordedAtMs: BASE_TIME + 6 * DAY_MS, writer: trustedWriter(3003)
  }, casFence(revised, {expectedVersion: 1})).record;
  assert.equal(measureMilestoneDeliveryDrift(cancelled).milestoneState, 'cancelled');

  // Closed without verified acceptance -> issue-closed-unaccepted, drift remains null!
  const closedUnaccepted = recordMilestoneOutcome(revised, {
    status: 'closed_unaccepted',
    recordedAtMs: BASE_TIME + 11 * DAY_MS,
    writer: trustedWriter(3004),
    githubIssuesClosedAtMs: BASE_TIME + 11 * DAY_MS
  }, casFence(revised, {expectedVersion: 1})).record;
  const closedDrift = measureMilestoneDeliveryDrift(closedUnaccepted);
  assert.equal(closedDrift.milestoneState, 'issue-closed-unaccepted');
  assert.equal(closedDrift.outcomeMeasured, false);
  assert.equal(closedDrift.githubIssuesClosedAtMs, BASE_TIME + 11 * DAY_MS);
  assert.equal(closedDrift.originalForecastDriftMs, null);
  assert.equal(closedDrift.latestForecastDriftMs, null);
  assert.equal(closedDrift.ownerTargetVarianceMs, null);

  // Accepted at +12d: +2d late vs original (+10d), -1d early vs latest (+13d), 0ms exact on ownerTarget (+12d)
  const accepted = recordMilestoneOutcome(closedUnaccepted, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 12 * DAY_MS,
    writer: trustedWriter(3005),
    githubIssuesClosedAtMs: BASE_TIME + 11 * DAY_MS,
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 12 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(closedUnaccepted, {expectedVersion: 2})).record;
  const drift = measureMilestoneDeliveryDrift(accepted);
  assert.equal(drift.valid, true);
  assert.equal(drift.milestoneState, 'accepted-complete');
  assert.equal(drift.outcomeMeasured, true);
  assert.equal(drift.comparableForCalibration, true);
  assert.equal(drift.forecastAccuracyEstablished, false);
  assert.equal(drift.originalForecastDriftMs, 2 * DAY_MS);
  assert.equal(drift.latestForecastDriftMs, -1 * DAY_MS);
  assert.equal(drift.ownerTargetVarianceMs, 0);
  assert.equal(Object.is(drift.ownerTargetVarianceMs, -0), false);

  // Changed-scope accepted milestone sets comparableForCalibration: false
  const scopeChangedRec = appendForecastRevision(genesis, {
    recordedAtMs: BASE_TIME + DAY_MS, headSha: HEAD_B, writer: trustedWriter(3006),
    reasonCode: 'SCOPE_CHANGE',
    scope: baseScope({issueNumbers: [201, 205, 211, 220], acceptanceCriteriaCount: 7}),
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 15 * DAY_MS,
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 12 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 18 * DAY_MS,
        statisticalConfidence: false
      }
    })
  }, casFence(genesis, {expectedVersion: 0})).record;
  const acceptedChanged = recordMilestoneOutcome(scopeChangedRec, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 15 * DAY_MS,
    writer: trustedWriter(3007),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 15 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211, 220]
    }
  }, casFence(scopeChangedRec, {expectedVersion: 1})).record;
  const changedDrift = measureMilestoneDeliveryDrift(acceptedChanged);
  assert.equal(changedDrift.scopeChanged, true);
  assert.equal(changedDrift.comparableForCalibration, false);

  // Null originalForecast and ownerTarget with accepted outcome stays null (never fabricated 0)
  const nullForecastRec = createValidRecord({
    ownerTargetMs: null,
    originalForecast: baseForecast({
      projectedAcceptanceMs: null,
      confidenceBandMs: null,
      uncalibratedScenarioRangeMs: null,
      calibrationStatus: 'unknown',
      comparableOutcomeCount: 0
    })
  });
  const acceptedNullForecast = recordMilestoneOutcome(nullForecastRec, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 5 * DAY_MS,
    writer: trustedWriter(3008),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 5 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(nullForecastRec, {expectedVersion: 0})).record;
  const nullDrift = measureMilestoneDeliveryDrift(acceptedNullForecast);
  assert.equal(nullDrift.valid, true);
  assert.equal(nullDrift.originalForecastDriftMs, null);
  assert.equal(nullDrift.latestForecastDriftMs, null);
  assert.equal(nullDrift.ownerTargetVarianceMs, null);
  assert.equal(nullDrift.comparableForCalibration, false);

  // Out-of-range drift (> 1 year) fails closed
  const extremeAccepted = recordMilestoneOutcome(genesis, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 400 * DAY_MS,
    writer: trustedWriter(3009),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 400 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(genesis, {expectedVersion: 0})).record;
  assert.equal(measureMilestoneDeliveryDrift(extremeAccepted).reason, 'DRIFT_OUT_OF_RANGE');

  // Invalid record / invalid options fail closed
  assert.equal(measureMilestoneDeliveryDrift(null).reason, 'INVALID_RECORD');
  assert.equal(measureMilestoneDeliveryDrift(genesis, {asOfMs: -1}).reason, 'INVALID_DRIFT_OPTIONS');
});

test('buildConsentedForecastTelemetry enforces privacy/cost boundaries and integrates directly with #205 verifyAndQuarantineConsumerReceipts', () => {
  const genesis = createValidRecord();
  const revised = appendForecastRevision(genesis, {
    recordedAtMs: BASE_TIME + 2 * DAY_MS, headSha: HEAD_B, writer: trustedWriter(4001),
    reasonCode: 'CAPACITY_UPDATE',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + 2 * DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 13 * DAY_MS,
      uncalibratedScenarioRangeMs: {
        optimisticScenarioMs: BASE_TIME + 11 * DAY_MS,
        pessimisticScenarioMs: BASE_TIME + 16 * DAY_MS,
        statisticalConfidence: false
      },
      comparableOutcomeCount: 6
    })
  }, casFence(genesis, {expectedVersion: 0})).record;
  const accepted = recordMilestoneOutcome(revised, {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 12 * DAY_MS,
    writer: trustedWriter(4002),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 12 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(revised, {expectedVersion: 1})).record;

  const observedAtMs = BASE_TIME + 15 * DAY_MS;
  const builtVerified = buildConsentedForecastTelemetry({
    record: accepted,
    consent: makeConsent(),
    consentContext: makeConsentContext(),
    receiptId: 'forecast-rcpt-001',
    evidenceClass: 'verified-autonomous-outcome',
    observedAtMs,
    provenance: {
      runnerEnvironment: 'github-hosted',
      calledWorkflowId: 'reusable-kpi-telemetry',
      pinnedWorkflowSha: WORKFLOW_SHA,
      headCommitSha: HEAD_C,
      exactHeadVerified: true,
      traceparent: TRACEPARENT
    },
    executionReceipt: makeExecutionReceipt({observedMs: observedAtMs}),
    gateSummary: makeGateSummary(),
    requiredCoverage: REQUIRED_COVERAGE
  });

  assert.equal(builtVerified.valid, true);
  assert.equal(builtVerified.liveExport, false);
  assert.equal(builtVerified.transportStatus, 'OFFLINE_SYNTHETIC_ONLY');
  // Missing billingAttribution defaults to unknown/null — NEVER coerced to 0!
  assert.equal(builtVerified.receipt.billingAttribution.aiCredits.aiCreditsUsed, null);
  assert.equal(builtVerified.receipt.billingAttribution.aiCredits.incrementalBilledUsdCents, null);
  assert.equal(builtVerified.receipt.billingAttribution.cloudSandbox.sandboxSeconds, null);
  assert.deepEqual(builtVerified.receipt.forecastDriftSummary, {
    velocitySampleCount: 6,
    milestoneState: 'accepted-complete',
    scopeChanged: false,
    baselineForecastDriftMs: 2 * DAY_MS,
    revisedForecastDriftMs: -1 * DAY_MS,
    ownerTargetDriftMs: 0
  });

  // Synthetic unaccepted milestone receipt (closed_unaccepted -> null drift fields)
  const closedRec = recordMilestoneOutcome(genesis, {
    status: 'closed_unaccepted',
    recordedAtMs: BASE_TIME + 5 * DAY_MS,
    writer: trustedWriter(4003),
    githubIssuesClosedAtMs: BASE_TIME + 5 * DAY_MS
  }, casFence(genesis, {expectedVersion: 0})).record;

  const synthTraceId = 'ffeeddccbbaa00998877665544332211';
  const synthSpanId = '8877665544332211';
  const builtSynthetic = buildConsentedForecastTelemetry({
    record: closedRec,
    consent: makeConsent(),
    consentContext: makeConsentContext(),
    receiptId: 'forecast-rcpt-002',
    evidenceClass: 'synthetic-fixture',
    observedAtMs,
    provenance: {
      runnerEnvironment: 'synthetic',
      calledWorkflowId: 'shadow-tests',
      pinnedWorkflowSha: WORKFLOW_SHA,
      headCommitSha: HEAD_C,
      exactHeadVerified: false,
      traceparent: `00-${synthTraceId}-${synthSpanId}-01`
    },
    executionReceipt: makeExecutionReceipt({
      source: 'synthetic',
      receiptId: 'exec-211-002',
      observedMs: observedAtMs,
      correlation: {traceId: synthTraceId, spanId: synthSpanId}
    }),
    billingAttribution: {
      actionsCompute: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account'},
      artifactStorage: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account-pooled'},
      cloudSandbox: {attributionScope: 'repository', sandboxSeconds: 120},
      aiCredits: {attributionScope: 'repository', aiCreditsUsed: 0, incrementalBilledUsdCents: 0},
      accountHardStopStatus: 'verified-enforced'
    },
    velocitySampleCount: 2
  });
  assert.equal(builtSynthetic.valid, true);
  assert.equal(builtSynthetic.receipt.forecastDriftSummary.milestoneState, 'issue-closed-unaccepted');
  assert.equal(builtSynthetic.receipt.forecastDriftSummary.baselineForecastDriftMs, null);
  assert.equal(builtSynthetic.receipt.forecastDriftSummary.revisedForecastDriftMs, null);
  assert.equal(builtSynthetic.receipt.forecastDriftSummary.ownerTargetDriftMs, null);

  // Directly pass both receipts into #205 verifyAndQuarantineConsumerReceipts!
  const quarantine = verifyAndQuarantineConsumerReceipts({
    nowMs: observedAtMs + 60_000,
    maxAgeMs: 7 * DAY_MS,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [{
      ...makeConsentContext(),
      requiredCoverage: {minLinePct: 95, minBranchPct: 90},
      telemetryLearning: makeConsent()
    }],
    receipts: [builtVerified.receipt, builtSynthetic.receipt]
  });

  assert.equal(quarantine.valid, true);
  assert.equal(quarantine.acceptedVerified.length, 1);
  assert.equal(quarantine.quarantinedSynthetic.length, 1);
  assert.equal(quarantine.quarantinedRejected.length, 0);
  assert.deepEqual(
    quarantine.acceptedVerified[0].forecastDriftSummary,
    builtVerified.receipt.forecastDriftSummary
  );

  const mixedBillingPairs = [
    {
      actionsCompute: {attributionScope: 'repository', billedEntityScope: 'unknown'},
      artifactStorage: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account-pooled'}
    },
    {
      actionsCompute: {attributionScope: 'unverified', billedEntityScope: 'caller-owner-account'},
      artifactStorage: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account-pooled'}
    },
    {
      actionsCompute: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account'},
      artifactStorage: {attributionScope: 'repository', billedEntityScope: 'unknown'}
    },
    {
      actionsCompute: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account'},
      artifactStorage: {attributionScope: 'unverified', billedEntityScope: 'caller-owner-account-pooled'}
    }
  ];
  const mixedReceiptResults = mixedBillingPairs.map((pairs, index) => {
    const billingAttribution = {
      ...builtVerified.receipt.billingAttribution,
      ...pairs
    };
    const producer = buildConsentedForecastTelemetry({
      record: accepted,
      consent: makeConsent(),
      consentContext: makeConsentContext(),
      receiptId: `forecast-mixed-producer-${index}`,
      evidenceClass: 'verified-autonomous-outcome',
      observedAtMs,
      provenance: {
        runnerEnvironment: 'github-hosted',
        calledWorkflowId: 'reusable-kpi-telemetry',
        pinnedWorkflowSha: WORKFLOW_SHA,
        headCommitSha: HEAD_C,
        exactHeadVerified: true,
        traceparent: TRACEPARENT
      },
      executionReceipt: makeExecutionReceipt({observedMs: observedAtMs}),
      billingAttribution,
      gateSummary: makeGateSummary(),
      requiredCoverage: REQUIRED_COVERAGE
    });
    assert.equal(producer.valid, false);
    assert.equal(producer.reason, 'INVALID_BILLING_ATTRIBUTION');
    return {
      ...builtVerified.receipt,
      receiptId: `forecast-mixed-ingester-${index}`,
      billingAttribution
    };
  });
  const mixedPairQuarantine = verifyAndQuarantineConsumerReceipts({
    nowMs: observedAtMs + 60_000,
    maxAgeMs: 7 * DAY_MS,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [{
      ...makeConsentContext(),
      requiredCoverage: REQUIRED_COVERAGE,
      telemetryLearning: makeConsent()
    }],
    receipts: mixedReceiptResults
  });
  assert.equal(mixedPairQuarantine.acceptedVerified.length, 0);
  assert.deepEqual(
    mixedPairQuarantine.quarantinedRejected.map(row => row.quarantineReason),
    mixedBillingPairs.map(() => 'INVALID_BILLING_ATTRIBUTION')
  );
});

test('buildConsentedForecastTelemetry rejects synthetic receipts with a github-hosted runner', () => {
  const observedAtMs = BASE_TIME + DAY_MS;
  const result = buildConsentedForecastTelemetry({
    record: createValidRecord(),
    consent: makeConsent(),
    consentContext: makeConsentContext(),
    receiptId: 'forecast-runner-mismatch',
    evidenceClass: 'synthetic-fixture',
    observedAtMs,
    provenance: {
      runnerEnvironment: 'github-hosted',
      calledWorkflowId: 'shadow-tests',
      pinnedWorkflowSha: WORKFLOW_SHA,
      headCommitSha: HEAD_C,
      exactHeadVerified: false,
      traceparent: TRACEPARENT
    },
    executionReceipt: makeExecutionReceipt({source: 'synthetic', observedMs: observedAtMs})
  });
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'SOURCE_PROVENANCE_MISMATCH');
  assert.equal(result.receipt, null);
});

test('buildConsentedForecastTelemetry rejects privacy violations, unconsented categories, fabricated zero costs, and mismatched provenance', () => {
  const accepted = recordMilestoneOutcome(createValidRecord(), {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 10 * DAY_MS,
    writer: trustedWriter(5001),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 10 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(createValidRecord(), {expectedVersion: 0})).record;
  const observedAtMs = BASE_TIME + 11 * DAY_MS;

  const baseInput = () => ({
    record: accepted,
    consent: makeConsent(),
    consentContext: makeConsentContext(),
    receiptId: 'forecast-rcpt-err',
    evidenceClass: 'verified-autonomous-outcome',
    observedAtMs,
    provenance: {
      runnerEnvironment: 'github-hosted',
      calledWorkflowId: 'reusable-kpi-telemetry',
      pinnedWorkflowSha: WORKFLOW_SHA,
      headCommitSha: HEAD_C,
      exactHeadVerified: true,
      traceparent: TRACEPARENT
    },
    executionReceipt: makeExecutionReceipt({observedMs: observedAtMs})
  });

  // Forbidden privacy key, runtime-constructed secret, proxy input
  assert.equal(buildConsentedForecastTelemetry({...baseInput(), title: 'leaked'}).reason, 'PRIVACY_BOUNDARY_VIOLATION');
  const secretToken = ['sk-', 'proj-', 'A'.repeat(24)].join('');
  assert.equal(buildConsentedForecastTelemetry({...baseInput(), receiptId: secretToken}).reason, 'PRIVACY_BOUNDARY_VIOLATION');
  assert.equal(buildConsentedForecastTelemetry(new Proxy(baseInput(), {})).reason, 'MALFORMED_INPUT');
  assert.equal(buildConsentedForecastTelemetry({receiptId: 'bad'}).reason, 'INVALID_TELEMETRY_INPUT');

  // Consent disabled, revoked, invalid, repo mismatch, missing milestone-eta-drift category, unconsented stage-latency
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), consent: makeConsent({enabled: false})
  }).reason, 'SEPARATE_TELEMETRY_CONSENT_REQUIRED');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), consent: makeConsent({revoked: true})
  }).reason, 'CONSENT_REVOKED');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), consentContext: makeConsentContext({policySource: 'pr-branch'})
  }).reason, 'UNTRUSTED_CONSENT_SOURCE');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), consentContext: makeConsentContext({repositoryId: 9999})
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), consent: makeConsent({allowedCategories: ['stage-latency', 'gate-outcomes']})
  }).reason, 'CATEGORY_NOT_CONSENTED');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), consent: makeConsent({allowedCategories: ['milestone-eta-drift']})
  }).reason, 'CATEGORY_NOT_CONSENTED');

  // Record tamper (non-zero bad digest) and all-zero digest sentinel and timestamp ordering
  const tampered = JSON.parse(JSON.stringify(accepted));
  tampered.recordDigest = 'f'.repeat(64);
  assert.equal(buildConsentedForecastTelemetry({...baseInput(), record: tampered}).reason, 'TAMPERED_HISTORY');
  const zeroDigestRecord = JSON.parse(JSON.stringify(accepted));
  zeroDigestRecord.recordDigest = ZERO_SHA64;
  assert.equal(buildConsentedForecastTelemetry({...baseInput(), record: zeroDigestRecord}).reason, 'INVALID_RECORD');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), observedAtMs: BASE_TIME + 5 * DAY_MS,
    executionReceipt: makeExecutionReceipt({observedMs: BASE_TIME + 5 * DAY_MS})
  }).reason, 'OBSERVED_BEFORE_RECORD_UPDATE');

  // Provenance (including Finding (3) all-zero commit SHA sentinel) and execution receipt mismatches
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), provenance: {...baseInput().provenance, headCommitSha: ZERO_SHA40}
  }).reason, 'INVALID_PROVENANCE');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), provenance: {...baseInput().provenance, pinnedWorkflowSha: ZERO_SHA40}
  }).reason, 'INVALID_PROVENANCE');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), provenance: {...baseInput().provenance, calledWorkflowId: 'unknown-wf'}
  }).reason, 'INVALID_PROVENANCE');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), provenance: {...baseInput().provenance, traceparent: 'invalid-tp'}
  }).reason, 'UNTRUSTED_PROVENANCE');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), executionReceipt: makeExecutionReceipt({observedMs: observedAtMs + 1})
  }).reason, 'INVALID_EXECUTION_RECEIPT');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), provenance: {...baseInput().provenance, exactHeadVerified: false}
  }).reason, 'SOURCE_PROVENANCE_MISMATCH');

  // Fabricated zero cost under unverified/account scope and non-zero incremental spend fail closed
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(),
    billingAttribution: {
      actionsCompute: {attributionScope: 'unverified', billedEntityScope: 'unknown'},
      artifactStorage: {attributionScope: 'unverified', billedEntityScope: 'unknown'},
      cloudSandbox: {attributionScope: 'unverified', sandboxSeconds: 0},
      aiCredits: {attributionScope: 'unverified', aiCreditsUsed: null, incrementalBilledUsdCents: null},
      accountHardStopStatus: 'unknown'
    }
  }).reason, 'UNVERIFIED_ZERO_OR_ATTRIBUTION_FORBIDDEN');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(),
    billingAttribution: {
      actionsCompute: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account'},
      artifactStorage: {attributionScope: 'repository', billedEntityScope: 'caller-owner-account-pooled'},
      cloudSandbox: {attributionScope: 'repository', sandboxSeconds: 0},
      aiCredits: {attributionScope: 'repository', aiCreditsUsed: 10, incrementalBilledUsdCents: 1},
      accountHardStopStatus: 'verified-enforced'
    }
  }).reason, 'INCREMENTAL_SPEND_NONZERO');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(),
    billingAttribution: {
      actionsCompute: {attributionScope: 'bad-scope', billedEntityScope: 'unknown'},
      artifactStorage: {attributionScope: 'unverified', billedEntityScope: 'unknown'},
      cloudSandbox: {attributionScope: 'unverified', sandboxSeconds: null},
      aiCredits: {attributionScope: 'unverified', aiCreditsUsed: null, incrementalBilledUsdCents: null},
      accountHardStopStatus: 'unknown'
    }
  }).reason, 'INVALID_BILLING_ATTRIBUTION');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), billingAttribution: {bad: true}
  }).reason, 'INVALID_BILLING_ATTRIBUTION');

  // Unconsented gateSummary categories (gate-outcomes, coverage-counts, rework-counts)
  const unknownExec = makeExecutionReceipt({
    observedMs: observedAtMs, outcome: 'unknown', reason: 'NONE', durationMs: null, stages: null
  });
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(),
    consent: makeConsent({allowedCategories: ['milestone-eta-drift']}),
    executionReceipt: unknownExec,
    gateSummary: makeGateSummary({coveredLines: null, totalLines: null, coveredBranches: null, totalBranches: null, candidateRounds: null, reworkRounds: null}),
    requiredCoverage: REQUIRED_COVERAGE
  }).reason, 'CATEGORY_NOT_CONSENTED');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(),
    consent: makeConsent({allowedCategories: ['milestone-eta-drift', 'gate-outcomes']}),
    executionReceipt: unknownExec,
    gateSummary: makeGateSummary({candidateRounds: null, reworkRounds: null}),
    requiredCoverage: REQUIRED_COVERAGE
  }).reason, 'CATEGORY_NOT_CONSENTED');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(),
    consent: makeConsent({allowedCategories: ['milestone-eta-drift', 'gate-outcomes', 'coverage-counts']}),
    executionReceipt: unknownExec,
    gateSummary: makeGateSummary(),
    requiredCoverage: REQUIRED_COVERAGE
  }).reason, 'CATEGORY_NOT_CONSENTED');

  // Invalid gateSummary, driftOptions, velocitySampleCount
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), gateSummary: makeGateSummary({headCommitSha: HEAD_A}),
    requiredCoverage: REQUIRED_COVERAGE
  }).reason, 'INVALID_GATE_SUMMARY');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), driftOptions: {asOfMs: -5}
  }).reason, 'INVALID_DRIFT_OPTIONS');
  assert.equal(buildConsentedForecastTelemetry({
    ...baseInput(), velocitySampleCount: -1
  }).reason, 'INVALID_TELEMETRY_INPUT');

  // Getter on top-level telemetry input fails closed without executing
  const withGetter = baseInput();
  Object.defineProperty(withGetter, 'extra', {enumerable: true, get: () => 'boom'});
  assert.equal(buildConsentedForecastTelemetry(withGetter).reason, 'MALFORMED_INPUT');
});

test('telemetry validates complete gate summaries and the declared consumer coverage policy', () => {
  const observedAtMs = BASE_TIME + 15 * DAY_MS;
  const unknownExec = makeExecutionReceipt({
    observedMs: observedAtMs, outcome: 'unknown', reason: 'NONE', durationMs: null, stages: null
  });
  const emptyGate = makeGateSummary({
    coveredLines: null, totalLines: null, coveredBranches: null, totalBranches: null,
    requiredChecksPassed: null, exactHeadApprovedReview: null, securityClear: null,
    gateBypasses: null, candidateRounds: null, reworkRounds: null
  });
  const driftOnly = makeTelemetryInput({
    consent: makeConsent({allowedCategories: ['milestone-eta-drift']}),
    executionReceipt: unknownExec,
    requiredCoverage: REQUIRED_COVERAGE,
    gateSummary: emptyGate
  });
  assert.equal(buildConsentedForecastTelemetry(driftOnly).valid, true);

  for (const gateSummary of [
    {...emptyGate, coveredBranches: 1, totalBranches: 2},
    {...emptyGate, reworkRounds: 42}
  ]) {
    const result = buildConsentedForecastTelemetry({...driftOnly, gateSummary});
    assert.equal(result.reason, 'INVALID_GATE_SUMMARY');
    assert.equal(result.receipt, null);
  }

  const malformedSummaries = [
    {coveredLines: null},
    {totalLines: 0},
    {coveredLines: 1001},
    {coveredBranches: -1},
    {totalBranches: 0},
    {coveredBranches: 501},
    {minLinePct: 94},
    {minLinePct: 101},
    {minBranchPct: 89},
    {minBranchPct: 101},
    {requiredChecksPassed: 'unknown'},
    {exactHeadApprovedReview: 'yes'},
    {securityClear: 1},
    {gateBypasses: -1},
    {candidateRounds: 0},
    {candidateRounds: null},
    {reworkRounds: -1},
    {candidateRounds: 1, reworkRounds: 1}
  ];
  for (const overrides of malformedSummaries) {
    const result = buildConsentedForecastTelemetry(makeTelemetryInput({
      requiredCoverage: REQUIRED_COVERAGE,
      gateSummary: makeGateSummary(overrides)
    }));
    assert.equal(result.reason, 'INVALID_GATE_SUMMARY', JSON.stringify(overrides));
    assert.equal(result.receipt, null);
  }
  assert.equal(buildConsentedForecastTelemetry(makeTelemetryInput({
    requiredCoverage: REQUIRED_COVERAGE,
    gateSummary: makeGateSummary({gateBypasses: 1})
  })).reason, 'GATE_BYPASS_DETECTED');

  assert.equal(buildConsentedForecastTelemetry(makeTelemetryInput({
    gateSummary: makeGateSummary()
  })).reason, 'INVALID_CONSUMER_COVERAGE_POLICY');
  for (const requiredCoverage of [
    null,
    {},
    {minLinePct: 94, minBranchPct: 90},
    {minLinePct: 101, minBranchPct: 90},
    {minLinePct: 95, minBranchPct: 89},
    {minLinePct: 95, minBranchPct: 101}
  ]) {
    assert.equal(buildConsentedForecastTelemetry(makeTelemetryInput({
      requiredCoverage, gateSummary: makeGateSummary()
    })).reason, 'INVALID_CONSUMER_COVERAGE_POLICY');
  }
  assert.equal(buildConsentedForecastTelemetry(makeTelemetryInput({
    requiredCoverage: null
  })).reason, 'INVALID_CONSUMER_COVERAGE_POLICY');
  for (const requiredCoverage of [
    {minLinePct: 97, minBranchPct: 90},
    {minLinePct: 95, minBranchPct: 92}
  ]) {
    assert.equal(buildConsentedForecastTelemetry(makeTelemetryInput({
      requiredCoverage, gateSummary: makeGateSummary()
    })).reason, 'CONSUMER_COVERAGE_GATE_WEAKENED');
  }

  const factoryInput = makeTelemetryInput({
    record: createValidRecord({repositoryId: SOFTWARE_FACTORY_REPOSITORY_ID}),
    consentContext: makeConsentContext({
      repositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
      repositorySlug: 'Jamula/SoftwareFactory'
    }),
    executionReceipt: makeExecutionReceipt({
      repositoryId: SOFTWARE_FACTORY_REPOSITORY_ID, observedMs: observedAtMs
    }),
    requiredCoverage: {minLinePct: 98, minBranchPct: 95},
    gateSummary: makeGateSummary({minLinePct: 98, minBranchPct: 95})
  });
  assert.equal(buildConsentedForecastTelemetry(factoryInput).valid, true);
  assert.equal(buildConsentedForecastTelemetry({
    ...factoryInput, requiredCoverage: {minLinePct: 97, minBranchPct: 95}
  }).reason, 'INVALID_CONSUMER_COVERAGE_POLICY');
  assert.equal(buildConsentedForecastTelemetry({
    ...factoryInput, gateSummary: makeGateSummary({minLinePct: 97, minBranchPct: 95})
  }).reason, 'INVALID_GATE_SUMMARY');
  assert.equal(buildConsentedForecastTelemetry({
    ...factoryInput, gateSummary: makeGateSummary({minLinePct: 98, minBranchPct: 94})
  }).reason, 'INVALID_GATE_SUMMARY');

  const built = buildConsentedForecastTelemetry(makeTelemetryInput({
    requiredCoverage: REQUIRED_COVERAGE, gateSummary: makeGateSummary()
  }));
  assert.equal(built.valid, true);
  const ingestion = verifyAndQuarantineConsumerReceipts({
    nowMs: observedAtMs,
    maxAgeMs: DAY_MS,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [{
      ...makeConsentContext(),
      requiredCoverage: {minLinePct: 97, minBranchPct: 90},
      telemetryLearning: makeConsent()
    }],
    receipts: [built.receipt]
  });
  assert.equal(ingestion.quarantinedRejected[0].quarantineReason, 'CONSUMER_COVERAGE_GATE_WEAKENED');
  assert.equal(ingestion.acceptedVerified.length, 0);
});

test('accepted milestone telemetry is bound to the acceptance head for every evidence class', () => {
  const accepted = recordMilestoneOutcome(createValidRecord(), {
    status: 'accepted',
    recordedAtMs: BASE_TIME + 12 * DAY_MS,
    writer: trustedWriter(6001),
    actualAcceptance: {
      acceptedAtMs: BASE_TIME + 12 * DAY_MS,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(createValidRecord(), {expectedVersion: 0})).record;
  const verifiedInput = makeTelemetryInput({
    record: accepted, requiredCoverage: REQUIRED_COVERAGE, gateSummary: makeGateSummary()
  });
  assert.equal(buildConsentedForecastTelemetry(verifiedInput).valid, true);
  const mismatch = buildConsentedForecastTelemetry({
    ...verifiedInput,
    provenance: {...verifiedInput.provenance, headCommitSha: HEAD_B},
    gateSummary: makeGateSummary({headCommitSha: HEAD_B})
  });
  assert.equal(mismatch.reason, 'ACCEPTANCE_HEAD_MISMATCH');
  assert.equal(mismatch.receipt, null);

  const syntheticInput = {
    ...verifiedInput,
    evidenceClass: 'synthetic-fixture',
    provenance: {
      ...verifiedInput.provenance, runnerEnvironment: 'synthetic', exactHeadVerified: false
    },
    executionReceipt: makeExecutionReceipt({
      source: 'synthetic', observedMs: verifiedInput.observedAtMs
    })
  };
  assert.equal(buildConsentedForecastTelemetry(syntheticInput).valid, true);
  assert.equal(buildConsentedForecastTelemetry({
    ...syntheticInput,
    provenance: {...syntheticInput.provenance, headCommitSha: HEAD_B},
    gateSummary: makeGateSummary({headCommitSha: HEAD_B})
  }).reason, 'ACCEPTANCE_HEAD_MISMATCH');
});

test('telemetry evaluates drift at observation time and rejects mislabeled overrides', () => {
  const input = makeTelemetryInput();
  for (const driftOptions of [undefined, {}]) {
    const result = buildConsentedForecastTelemetry(
      driftOptions === undefined ? input : {...input, driftOptions}
    );
    assert.equal(result.valid, true);
    assert.equal(result.receipt.forecastDriftSummary.milestoneState, 'overdue');
  }
  assert.equal(buildConsentedForecastTelemetry({
    ...input, driftOptions: {asOfMs: input.observedAtMs}
  }).receipt.forecastDriftSummary.milestoneState, 'overdue');
  for (const asOfMs of [BASE_TIME + DAY_MS, input.observedAtMs + 1]) {
    const result = buildConsentedForecastTelemetry({...input, driftOptions: {asOfMs}});
    assert.equal(result.reason, 'DRIFT_AS_OF_MISMATCH');
    assert.equal(result.receipt, null);
  }
  assert.equal(buildConsentedForecastTelemetry({
    ...input, driftOptions: {missingEvidence: true}
  }).receipt.forecastDriftSummary.milestoneState, 'missing-evidence');
  assert.equal(buildConsentedForecastTelemetry({
    ...input, driftOptions: null
  }).reason, 'INVALID_DRIFT_OPTIONS');
  assert.equal(buildConsentedForecastTelemetry({
    ...input, driftOptions: {missingEvidence: 1}
  }).reason, 'INVALID_DRIFT_OPTIONS');
});

test('persistence proof harness replays hosted-CAS contract without claiming live persistence', () => {
  const baseline = createValidRecord();
  const fastForward = appendForecastRevision(baseline, {
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_B,
    writer: trustedWriter(1002),
    reasonCode: 'DEPENDENCY_SHIFT',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 11 * DAY_MS
    })
  }, {
    expectedVersion: 0,
    expectedChainHeadDigest: baseline.chainHeadDigest,
    expectedRecordDigest: baseline.recordDigest
  }).record;
  const fork = appendForecastRevision(baseline, {
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_C,
    writer: trustedWriter(1003),
    reasonCode: 'RISK_REASSESSMENT',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 13 * DAY_MS
    })
  }, {
    expectedVersion: 0,
    expectedChainHeadDigest: baseline.chainHeadDigest,
    expectedRecordDigest: baseline.recordDigest
  }).record;
  const tampered = {
    ...fastForward,
    chainHeadDigest: 'f'.repeat(64)
  };
  const writerRegression = withRevisionWriterRegression(fork, trustedWriter(1000));
  const otherRepository = createValidRecord({repositoryId: 4202});
  const higherVersionFork = appendForecastRevision(fork, {
    recordedAtMs: BASE_TIME + 2 * DAY_MS,
    headSha: HEAD_D,
    writer: trustedWriter(1004),
    reasonCode: 'RISK_REASSESSMENT',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + 2 * DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 14 * DAY_MS
    })
  }, {
    expectedVersion: 1,
    expectedChainHeadDigest: fork.chainHeadDigest,
    expectedRecordDigest: fork.recordDigest
  }).record;
  const input = {
    repositoryId: 4201,
    milestoneId: 211,
    acceptedSnapshots: [
      {runId: 1001, runAttempt: 1, record: baseline},
      {runId: 1002, runAttempt: 1, record: fastForward}
    ],
    rejectedSnapshots: [
      {record: baseline, expectedReason: 'STALE_WRITE_CONFLICT'},
      {record: fork, expectedReason: 'CONFLICTING_HISTORY_FORK'},
      {record: tampered, expectedReason: 'TAMPERED_HISTORY'},
      {record: writerRegression, expectedReason: 'WRITER_PROVENANCE_REGRESSION'},
      {record: otherRepository, expectedReason: 'IDENTITY_MISMATCH'}
    ]
  };

  const proof = verifyMilestoneForecastPersistenceProof(input);
  assert.equal(proof.valid, true, `expected valid proof, got ${proof.reason}`);
  assert.equal(proof.shadow, true);
  assert.equal(proof.readOnly, true);
  assert.equal(proof.liveMutation, false);
  assert.equal(proof.digestAuthenticatesWriter, false);
  assert.equal(proof.writerProvenanceConsistent, true);
  assert.equal(proof.proofStatus, 'OFFLINE_REPLAY_ONLY');
  assert.equal(proof.hostedPersistenceVerified, false);
  assert.equal(proof.durableWriterAuthenticationVerified, false);
  assert.equal(proof.proof.acceptedRunCount, 2);
  assert.equal(proof.proof.rejectedAttemptCount, 5);
  assert.deepEqual(proof.proof.evidence, {
    staleWriteRejected: true,
    conflictingForkRejected: true,
    tamperedRecordRejected: true,
    writerProvenanceRegressionRejected: true,
    repositoryIsolationRejected: true
  });
  assert.equal(Object.isFrozen(proof.proof), true);
  assert.equal(Object.isFrozen(proof.proof.acceptedSnapshots), true);
  assert.deepEqual(proof.proof.acceptedSnapshots[1].writerProvenance, {
    source: 'trusted-default-branch-workflow',
    workflowRunId: 1002,
    runAttempt: 1,
    actorType: 'github-actions',
    authenticated: false
  });
  assert.equal(Object.isFrozen(proof.proof.evidence), true);
  assert.equal(proof.proof.digestAuthenticatesInputs, false);
  assert.match(proof.proof.proofDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(proof, verifyMilestoneForecastPersistenceProof(input));

  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [...input.acceptedSnapshots].reverse()
  }).reason, 'PERSISTENCE_PROOF_BASELINE_REQUIRED');
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      {...input.acceptedSnapshots[0], runId: 1002},
      input.acceptedSnapshots[1]
    ]
  }).reason, 'SNAPSHOT_WRITER_MISMATCH');
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      {...input.acceptedSnapshots[0], runId: 0},
      input.acceptedSnapshots[1]
    ]
  }).reason, 'INVALID_PERSISTENCE_PROOF_SNAPSHOT');

  const laterBaseline = createValidRecord({writer: trustedWriter(1004, 1)});
  const earlierRevision = appendForecastRevision(laterBaseline, {
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_B,
    writer: trustedWriter(1004, 2),
    reasonCode: 'DEPENDENCY_SHIFT',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 11 * DAY_MS
    })
  }, {
    expectedVersion: 0,
    expectedChainHeadDigest: laterBaseline.chainHeadDigest,
    expectedRecordDigest: laterBaseline.recordDigest
  }).record;
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      {runId: 1004, runAttempt: 1, record: laterBaseline},
      {runId: 1004, runAttempt: 2, record: earlierRevision}
    ]
  }).reason, 'SNAPSHOT_RUN_ORDER_INVALID');

  const divergentBaseline = createValidRecord({
    headSha: HEAD_B,
    writer: trustedWriter(1005)
  });
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      input.acceptedSnapshots[0],
      {runId: 1005, runAttempt: 1, record: divergentBaseline}
    ]
  }).reason, 'PERSISTENCE_PROOF_FAST_FORWARD_REQUIRED');

  const outcome = recordMilestoneOutcome(baseline, {
    status: 'closed_unaccepted',
    recordedAtMs: BASE_TIME + 2 * DAY_MS,
    writer: trustedWriter(1006),
    githubIssuesClosedAtMs: BASE_TIME + 2 * DAY_MS,
    reasonCode: 'AWAITING_EXACT_HEAD_ACCEPTANCE'
  }, casFence(baseline, {expectedVersion: 0})).record;
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      input.acceptedSnapshots[0],
      {runId: 1006, runAttempt: 1, record: outcome}
    ]
  }).valid, true);
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      input.acceptedSnapshots[0],
      {runId: 1007, runAttempt: 1, record: outcome}
    ]
  }).reason, 'SNAPSHOT_WRITER_MISMATCH');

  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    rejectedSnapshots: input.rejectedSnapshots.map(rejection =>
      rejection.record === fork
        ? {...rejection, expectedReason: 'STALE_WRITE_CONFLICT'}
        : rejection)
  }).reason, 'PERSISTENCE_PROOF_REJECTION_MISMATCH');
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    rejectedSnapshots: input.rejectedSnapshots.map(rejection =>
      rejection.record === otherRepository
        ? {...rejection, record: createValidRecord({milestoneId: 212})}
        : rejection)
  }).reason, 'INCOMPLETE_PERSISTENCE_PROOF_EVIDENCE');
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    rejectedSnapshots: input.rejectedSnapshots.map(rejection =>
      rejection.record === fork
        ? {...rejection, record: higherVersionFork}
        : rejection)
  }).reason, 'INCOMPLETE_PERSISTENCE_PROOF_EVIDENCE');
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    rejectedSnapshots: input.rejectedSnapshots.slice(0, 3)
  }).reason, 'INVALID_PERSISTENCE_PROOF_INPUT');
});

test('persistence proof rejects spoofed writer provenance and unsafe snapshot shapes', () => {
  const baseline = createValidRecord({writer: trustedWriter(9101, 2)});
  const revision = appendForecastRevision(baseline, {
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_B,
    writer: trustedWriter(9102, 3),
    reasonCode: 'DEPENDENCY_SHIFT',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 11 * DAY_MS
    })
  }, {
    expectedVersion: 0,
    expectedChainHeadDigest: baseline.chainHeadDigest,
    expectedRecordDigest: baseline.recordDigest
  }).record;
  const fork = appendForecastRevision(baseline, {
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_C,
    writer: trustedWriter(9103),
    reasonCode: 'RISK_REASSESSMENT',
    forecast: baseForecast({forecastedAtMs: BASE_TIME + DAY_MS})
  }, casFence(baseline, {expectedVersion: 0})).record;
  const tampered = {
    ...revision,
    recordDigest: 'f'.repeat(64)
  };
  const writerRegression = withRevisionWriterRegression(fork, trustedWriter(9100));
  const input = {
    repositoryId: 4201,
    milestoneId: 211,
    acceptedSnapshots: [
      {runId: 9101, runAttempt: 2, record: baseline},
      {runId: 9102, runAttempt: 3, record: revision}
    ],
    rejectedSnapshots: [
      {record: baseline, expectedReason: 'STALE_WRITE_CONFLICT'},
      {record: fork, expectedReason: 'CONFLICTING_HISTORY_FORK'},
      {record: tampered, expectedReason: 'TAMPERED_HISTORY'},
      {record: writerRegression, expectedReason: 'WRITER_PROVENANCE_REGRESSION'},
      {
        record: createValidRecord({repositoryId: 4202, writer: trustedWriter(9104)}),
        expectedReason: 'IDENTITY_MISMATCH'
      }
    ]
  };

  const proof = verifyMilestoneForecastPersistenceProof(input);
  assert.equal(proof.valid, true);
  assert.equal(proof.proofStatus, 'OFFLINE_REPLAY_ONLY');
  assert.equal(proof.hostedPersistenceVerified, false);
  assert.equal(proof.durableWriterAuthenticationVerified, false);
  assert.equal(proof.digestAuthenticatesWriter, false);
  assert.equal(proof.writerProvenanceConsistent, true);
  assert.equal(proof.proof.evidence.writerProvenanceRegressionRejected, true);
  assert.equal(proof.proof.acceptedSnapshots[0].recordVersion, 0);
  assert.equal(proof.proof.acceptedSnapshots[1].recordVersion, 1);

  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      {...input.acceptedSnapshots[0], runAttempt: 1},
      input.acceptedSnapshots[1]
    ]
  }).reason, 'SNAPSHOT_WRITER_MISMATCH');
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [
      input.acceptedSnapshots[0],
      {...input.acceptedSnapshots[1], runId: 9101}
    ]
  }).reason, 'SNAPSHOT_WRITER_MISMATCH');

  assert.equal(verifyMilestoneForecastPersistenceProof(new Proxy(input, {})).reason,
    'INVALID_PERSISTENCE_PROOF_INPUT');
  const snapshotWithGetter = {record: baseline, runAttempt: 2};
  Object.defineProperty(snapshotWithGetter, 'runId', {
    enumerable: true,
    get() {
      throw new Error('snapshot getter must not execute');
    }
  });
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    acceptedSnapshots: [snapshotWithGetter, input.acceptedSnapshots[1]]
  }).reason, 'INVALID_PERSISTENCE_PROOF_SNAPSHOT');
  assert.equal(verifyMilestoneForecastPersistenceProof({
    ...input,
    rejectedSnapshots: [
      new Proxy(input.rejectedSnapshots[0], {}),
      ...input.rejectedSnapshots.slice(1)
    ]
  }).reason, 'INVALID_PERSISTENCE_PROOF_REJECTION');
});

test('regressions: genesis baselineHeadSha binding, 256-entry history cap, and 120-outcome telemetry privacy scoping', () => {
  // (1) Different genesis headSha produces distinct baselineDigest and blocks fast-forward reconciliation
  const genesisA = createValidRecord({headSha: HEAD_A});
  const genesisB = createValidRecord({headSha: HEAD_B});
  assert.equal(genesisA.baselineHeadSha, HEAD_A);
  assert.equal(genesisB.baselineHeadSha, HEAD_B);
  assert.notEqual(genesisA.baselineDigest, genesisB.baselineDigest);

  const revFromB = appendForecastRevision(genesisB, {
    recordedAtMs: BASE_TIME + DAY_MS,
    headSha: HEAD_C,
    writer: trustedWriter(6001),
    reasonCode: 'CAPACITY_UPDATE',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + DAY_MS,
      projectedAcceptanceMs: BASE_TIME + 11 * DAY_MS
    })
  }, casFence(genesisB, {expectedVersion: 0})).record;
  assert.equal(revFromB.baselineHeadSha, HEAD_B);
  assert.equal(revFromB.headSha, HEAD_C);
  assert.equal(reconcileMilestoneForecastHistory(genesisA, revFromB).reason, 'BASELINE_CONFLICT');

  const tamperedBaselineHead = JSON.parse(JSON.stringify(genesisA));
  tamperedBaselineHead.baselineHeadSha = HEAD_B;
  assert.equal(verifyMilestoneForecastRecord(tamperedBaselineHead).reason, 'TAMPERED_BASELINE');

  // (2) Outcome and revision histories enforce MAX_HISTORY_ENTRIES (256) fail-closed before appending 257th
  let outcomeRec = createValidRecord();
  for (let i = 0; i < MAX_HISTORY_ENTRIES; i++) {
    const res = recordMilestoneOutcome(outcomeRec, {
      status: i % 2 === 0 ? 'overdue' : 'open',
      recordedAtMs: BASE_TIME + (i + 1) * 1000,
      writer: trustedWriter(7000 + i)
    }, casFence(outcomeRec, {expectedVersion: i}));
    assert.equal(res.valid, true, `outcome ${i + 1} failed: ${res.reason}`);
    outcomeRec = res.record;
  }
  assert.equal(outcomeRec.outcomeHistory.length, MAX_HISTORY_ENTRIES);
  assert.equal(verifyMilestoneForecastRecord(outcomeRec).valid, true);

  // 257th non-terminal (overdue, closed_unaccepted) outcomes fail closed with OUTCOME_HISTORY_LIMIT_REACHED
  const outcome257 = recordMilestoneOutcome(outcomeRec, {
    status: 'overdue',
    recordedAtMs: BASE_TIME + (MAX_HISTORY_ENTRIES + 1) * 1000,
    writer: trustedWriter(7999)
  }, casFence(outcomeRec, {expectedVersion: MAX_HISTORY_ENTRIES}));
  assert.equal(outcome257.valid, false);
  assert.equal(outcome257.reason, 'OUTCOME_HISTORY_LIMIT_REACHED');

  const closed257 = recordMilestoneOutcome(outcomeRec, {
    status: 'closed_unaccepted',
    recordedAtMs: BASE_TIME + (MAX_HISTORY_ENTRIES + 1) * 1000,
    writer: trustedWriter(7997),
    githubIssuesClosedAtMs: BASE_TIME + (MAX_HISTORY_ENTRIES + 1) * 1000
  }, casFence(outcomeRec, {expectedVersion: MAX_HISTORY_ENTRIES}));
  assert.equal(closed257.valid, false);
  assert.equal(closed257.reason, 'OUTCOME_HISTORY_LIMIT_REACHED');

  // Reserved terminal slot 257 permits valid terminal `cancelled` while preserving all 256 prior entries
  const cancelled257 = recordMilestoneOutcome(outcomeRec, {
    status: 'cancelled',
    recordedAtMs: BASE_TIME + (MAX_HISTORY_ENTRIES + 1) * 1000,
    writer: trustedWriter(7998),
    reasonCode: 'OWNER_CANCELLED'
  }, casFence(outcomeRec, {expectedVersion: MAX_HISTORY_ENTRIES}));
  assert.equal(cancelled257.valid, true, `expected 257th cancelled outcome to succeed, got ${cancelled257.reason}`);
  assert.equal(cancelled257.record.outcomeHistory.length, MAX_HISTORY_ENTRIES + 1);
  assert.equal(cancelled257.record.outcomeHistory[MAX_HISTORY_ENTRIES].previousEntryDigest, outcomeRec.chainHeadDigest);
  assert.equal(verifyMilestoneForecastRecord(cancelled257.record).valid, true);
  assert.equal(reconcileMilestoneForecastHistory(outcomeRec, cancelled257.record).action, 'FAST_FORWARD_ACCEPTED');
  assert.equal(measureMilestoneDeliveryDrift(cancelled257.record).milestoneState, 'cancelled');
  assert.equal(recordMilestoneOutcome(cancelled257.record, {
    status: 'overdue',
    recordedAtMs: BASE_TIME + (MAX_HISTORY_ENTRIES + 2) * 1000,
    writer: trustedWriter(7996)
  }, casFence(cancelled257.record, {expectedVersion: MAX_HISTORY_ENTRIES + 1})).reason, 'MILESTONE_TERMINAL');

  // Reserved terminal slot 257 permits valid terminal `accepted` on the same 256-entry ledger,
  // preserving all 256 prior ancestry entries, fast-forwarding cleanly, and measuring drift
  const acceptedAt257Ts = BASE_TIME + 12 * DAY_MS;
  const accepted257 = recordMilestoneOutcome(outcomeRec, {
    status: 'accepted',
    recordedAtMs: acceptedAt257Ts,
    writer: trustedWriter(8000),
    actualAcceptance: {
      acceptedAtMs: acceptedAt257Ts,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(outcomeRec, {expectedVersion: MAX_HISTORY_ENTRIES}));
  assert.equal(accepted257.valid, true, `expected 257th accepted outcome to succeed, got ${accepted257.reason}`);
  assert.equal(accepted257.record.outcomeHistory.length, MAX_HISTORY_ENTRIES + 1);
  assert.equal(accepted257.record.outcomeHistory[MAX_HISTORY_ENTRIES].previousEntryDigest, outcomeRec.chainHeadDigest);
  assert.equal(verifyMilestoneForecastRecord(accepted257.record).valid, true);
  const ff257 = reconcileMilestoneForecastHistory(outcomeRec, accepted257.record);
  assert.equal(ff257.valid, true);
  assert.equal(ff257.action, 'FAST_FORWARD_ACCEPTED');
  assert.equal(ff257.appendedOutcomeCount, 1);
  assert.equal(measureMilestoneDeliveryDrift(accepted257.record).milestoneState, 'accepted-complete');

  // Terminal fencing still blocks any 258th outcome or revision after reserved terminal acceptance
  assert.equal(recordMilestoneOutcome(accepted257.record, {
    status: 'accepted',
    recordedAtMs: acceptedAt257Ts + 1000,
    writer: trustedWriter(8001),
    actualAcceptance: {
      acceptedAtMs: acceptedAt257Ts + 1000,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(accepted257.record, {expectedVersion: MAX_HISTORY_ENTRIES + 1})).reason, 'MILESTONE_TERMINAL');

  // Forged 257th non-accepted entry is rejected fail-closed by verifyMilestoneForecastRecord
  const forged257 = JSON.parse(JSON.stringify(accepted257.record));
  forged257.outcomeHistory[MAX_HISTORY_ENTRIES].outcome.status = 'overdue';
  forged257.outcomeHistory[MAX_HISTORY_ENTRIES].outcome.actualAcceptance = null;
  assert.equal(verifyMilestoneForecastRecord(forged257).reason, 'TAMPERED_HISTORY');

  let revRec = createValidRecord();
  for (let i = 0; i < MAX_HISTORY_ENTRIES; i++) {
    const ts = BASE_TIME + (i + 1) * 1000;
    const res = appendForecastRevision(revRec, {
      recordedAtMs: ts,
      headSha: HEAD_B,
      writer: trustedWriter(8000 + i),
      reasonCode: 'RECALIBRATION',
      forecast: baseForecast({
        forecastedAtMs: ts,
        projectedAcceptanceMs: BASE_TIME + 10 * DAY_MS
      })
    }, casFence(revRec, {expectedVersion: i}));
    assert.equal(res.valid, true, `revision ${i + 1} failed: ${res.reason}`);
    revRec = res.record;
  }
  assert.equal(revRec.revisions.length, MAX_HISTORY_ENTRIES);
  assert.equal(verifyMilestoneForecastRecord(revRec).valid, true);
  const rev257 = appendForecastRevision(revRec, {
    recordedAtMs: BASE_TIME + (MAX_HISTORY_ENTRIES + 1) * 1000,
    headSha: HEAD_B,
    writer: trustedWriter(8999),
    reasonCode: 'RECALIBRATION',
    forecast: baseForecast({
      forecastedAtMs: BASE_TIME + (MAX_HISTORY_ENTRIES + 1) * 1000,
      projectedAcceptanceMs: BASE_TIME + 10 * DAY_MS
    })
  }, casFence(revRec, {expectedVersion: MAX_HISTORY_ENTRIES}));
  assert.equal(rev257.valid, false);
  assert.equal(rev257.reason, 'REVISION_HISTORY_LIMIT_REACHED');

  // (3) Valid record with 120 outcome transitions succeeds in buildConsentedForecastTelemetry & #205 quarantine
  let rec120 = createValidRecord();
  for (let i = 0; i < 119; i++) {
    rec120 = recordMilestoneOutcome(rec120, {
      status: i % 2 === 0 ? 'overdue' : 'open',
      recordedAtMs: BASE_TIME + (i + 1) * 1000,
      writer: trustedWriter(9000 + i)
    }, casFence(rec120, {expectedVersion: i})).record;
  }
  const acceptedAt120 = BASE_TIME + 12 * DAY_MS;
  rec120 = recordMilestoneOutcome(rec120, {
    status: 'accepted',
    recordedAtMs: acceptedAt120,
    writer: trustedWriter(9999),
    actualAcceptance: {
      acceptedAtMs: acceptedAt120,
      exactHeadSha: HEAD_C,
      independentReviewVerified: true,
      requiredChecksPassed: true,
      verifiedIssueNumbers: [201, 205, 211]
    }
  }, casFence(rec120, {expectedVersion: 119})).record;
  assert.equal(rec120.outcomeHistory.length, 120);

  const observedAtMs = acceptedAt120 + DAY_MS;
  const telemetry120 = buildConsentedForecastTelemetry({
    record: rec120,
    consent: makeConsent(),
    consentContext: makeConsentContext(),
    receiptId: 'forecast-rcpt-120',
    evidenceClass: 'verified-autonomous-outcome',
    observedAtMs,
    provenance: {
      runnerEnvironment: 'github-hosted',
      calledWorkflowId: 'reusable-kpi-telemetry',
      pinnedWorkflowSha: WORKFLOW_SHA,
      headCommitSha: HEAD_C,
      exactHeadVerified: true,
      traceparent: TRACEPARENT
    },
    executionReceipt: makeExecutionReceipt({receiptId: 'exec-211-120', observedMs: observedAtMs}),
    gateSummary: makeGateSummary(),
    requiredCoverage: REQUIRED_COVERAGE
  });
  assert.equal(telemetry120.valid, true, `expected valid telemetry, got ${telemetry120.reason}`);
  assert.equal(telemetry120.liveExport, false);

  const quarantine120 = verifyAndQuarantineConsumerReceipts({
    nowMs: observedAtMs + 60_000,
    maxAgeMs: 7 * DAY_MS,
    trustedWorkflowShas: [WORKFLOW_SHA],
    consumers: [{
      ...makeConsentContext(),
      requiredCoverage: {minLinePct: 95, minBranchPct: 90},
      telemetryLearning: makeConsent()
    }],
    receipts: [telemetry120.receipt]
  });
  assert.equal(quarantine120.valid, true);
  assert.equal(quarantine120.acceptedVerified.length, 1);
  assert.equal(quarantine120.quarantinedRejected.length, 0);
});
