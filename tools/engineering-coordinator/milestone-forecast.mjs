// SPDX-License-Identifier: Apache-2.0
// Offline, deterministic, metadata-only, read-only, fail-closed milestone forecast
// ledger, forward forecast evaluator, signed delivery drift reporter, and #205-aligned
// repository-consented telemetry receipt builder (#211).
import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {
  SOFTWARE_FACTORY_REPOSITORY_ID,
  parseTraceparent
} from '../engineering-factory/anti-rogue-audit.mjs';
import {
  BILLING_ATTRIBUTION_SCOPES,
  CONSUMER_RECEIPT_EVIDENCE_CLASSES,
  CONSUMER_TELEMETRY_RECEIPT_SCHEMA_VERSION,
  verifyConsumerTelemetryConsent
} from '../engineering-factory/optimistic-improver.mjs';
import {receiptStageRows} from '../engineering-factory/telemetry.mjs';

export const MILESTONE_FORECAST_SCHEMA_VERSION = 1;
export const MIN_CALIBRATED_OUTCOMES = 5;
export const MAX_SIGNED_DRIFT_MS = 31_536_000_000;
export const MAX_HISTORY_ENTRIES = 256;

export const FORECAST_OUTCOME_STATUSES = Object.freeze([
  'open',
  'accepted',
  'closed_unaccepted',
  'cancelled',
  'overdue'
]);

export const FORECAST_REVISION_REASONS = Object.freeze([
  'SCOPE_CHANGE',
  'CAPACITY_UPDATE',
  'DEPENDENCY_SHIFT',
  'NEW_OUTCOME_EVIDENCE',
  'RISK_REASSESSMENT',
  'RECALIBRATION'
]);

export const FORECAST_CALIBRATION_STATUSES = Object.freeze([
  'unknown',
  'uncalibrated',
  'exploratory-uncalibrated'
]);

export const MILESTONE_FORECAST_HOSTED_BLOCKERS = Object.freeze([
  'SUPPORTED_HOSTED_PERSISTENCE_UNVERIFIED',
  'DURABLE_CAS_WRITER_UNVERIFIED',
  'OWNER_APPROVAL_REQUIRED_FOR_MILESTONE_MUTATION',
  'OWNER_CONSENT_REQUIRED_FOR_LIVE_TELEMETRY_205',
  'LIVE_EMPIRICAL_CALIBRATION_PENDING'
]);

const outcomeStatusSet = new Set(FORECAST_OUTCOME_STATUSES);
const isTerminalOutcomeStatus = status => status === 'accepted' || status === 'cancelled';
const revisionReasonSet = new Set(FORECAST_REVISION_REASONS);
const calibrationStatusSet = new Set(FORECAST_CALIBRATION_STATUSES);
const trustedWriterSources = new Set(['trusted-default-branch-workflow']);
const trustedActorTypes = new Set(['github-actions', 'owner-approved-bot']);
const evidenceClassSet = new Set(CONSUMER_RECEIPT_EVIDENCE_CLASSES);
const billingScopeSet = new Set(BILLING_ATTRIBUTION_SCOPES);
const allowedCalledWorkflowIds = new Set([
  'reusable-kpi-telemetry',
  'shadow-tests',
  'reusable-automode-enqueue'
]);

const SECRET_PATTERN = new RegExp(
  'gh[pousr]_[A-Za-z0-9_]{16,}|' +
  'github_pat_[A-Za-z0-9_]{16,}|' +
  'glpat-[A-Za-z0-9_-]{12,}|' +
  'sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|' +
  'xox[baprs]-[A-Za-z0-9-]{10,}|' +
  'AKIA[0-9A-Z]{16}|' +
  'AIza[0-9A-Za-z_-]{20,}|' +
  'eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}|' +
  '-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|' +
  'bearer\\s+[A-Za-z0-9._~+/=-]{8,}',
  'i'
);

const FORBIDDEN_PRIVACY_KEYS = new Set([
  'title',
  'issueTitle',
  'pullTitle',
  'body',
  'issueBody',
  'pullBody',
  'diff',
  'patch',
  'paths',
  'touchedPaths',
  'changedPaths',
  'sourcePath',
  'author',
  'actor',
  'username',
  'reviewer',
  'url',
  'headRefName',
  'prompt',
  'rawPrompt',
  'systemPrompt',
  'guidanceText',
  'messages',
  'token',
  'accessToken',
  'apiKey',
  'secret',
  'password',
  'authorization'
]);

const SCOPE_REQUIRED_KEYS = [
  'issueNumbers',
  'dependencies',
  'acceptanceCriteriaCount',
  'acceptanceCriteriaDigest'
];
const SCOPE_OPTIONAL_KEYS = ['deliverableKeys'];
const WRITER_KEYS = ['source', 'workflowRunId', 'runAttempt', 'actorType'];
const FORECAST_KEYS = [
  'forecastedAtMs',
  'projectedAcceptanceMs',
  'confidenceBandMs',
  'uncalibratedScenarioRangeMs',
  'calibrationStatus',
  'comparableOutcomeCount',
  'assumptions',
  'basisDigest'
];
const SCENARIO_RANGE_KEYS = [
  'optimisticScenarioMs',
  'pessimisticScenarioMs',
  'statisticalConfidence'
];
const CREATE_INPUT_KEYS = [
  'repositoryId',
  'milestoneId',
  'milestoneBucket',
  'headSha',
  'createdAtMs',
  'writer',
  'ownerTargetMs',
  'originalForecast',
  'scope'
];
const RECORD_KEYS = [
  'schemaVersion',
  'repositoryId',
  'milestoneId',
  'milestoneBucket',
  'baselineHeadSha',
  'headSha',
  'createdAtMs',
  'updatedAtMs',
  'recordVersion',
  'scopeVersion',
  'scopeDigest',
  'baselineScopeDigest',
  'baselineScope',
  'scope',
  'writer',
  'ownerTargetMs',
  'originalForecast',
  'revisions',
  'outcomeHistory',
  'outcome',
  'baselineDigest',
  'chainHeadDigest',
  'recordDigest'
];
const REVISION_ENTRY_KEYS = [
  'revisionIndex',
  'casVersion',
  'recordedAtMs',
  'headSha',
  'reasonCode',
  'writer',
  'forecast',
  'scopeVersion',
  'scopeDigest',
  'scopeChanged',
  'scope',
  'previousEntryDigest',
  'entryDigest'
];
const OUTCOME_ENTRY_KEYS = [
  'outcomeIndex',
  'casVersion',
  'recordedAtMs',
  'headSha',
  'outcome',
  'previousEntryDigest',
  'entryDigest'
];
const OUTCOME_RECORD_KEYS = [
  'status',
  'casVersion',
  'updatedAtMs',
  'githubIssuesClosedAtMs',
  'actualAcceptance',
  'reasonCode',
  'writer'
];
const ACTUAL_ACCEPTANCE_KEYS = [
  'acceptedAtMs',
  'exactHeadSha',
  'independentReviewVerified',
  'requiredChecksPassed',
  'verifiedIssueNumbers'
];
const CAS_OPTIONS_REQUIRED_KEYS = [
  'expectedVersion',
  'expectedChainHeadDigest',
  'expectedRecordDigest'
];
const REVISION_INPUT_REQUIRED_KEYS = ['recordedAtMs', 'headSha', 'writer', 'forecast', 'reasonCode'];
const REVISION_INPUT_OPTIONAL_KEYS = ['scope'];
const OUTCOME_INPUT_REQUIRED_KEYS = ['status', 'recordedAtMs', 'writer'];
const OUTCOME_INPUT_OPTIONAL_KEYS = ['githubIssuesClosedAtMs', 'actualAcceptance', 'reasonCode'];
const PERSISTENCE_PROOF_KEYS = [
  'repositoryId',
  'milestoneId',
  'acceptedSnapshots',
  'rejectedSnapshots'
];
const PERSISTENCE_PROOF_SNAPSHOT_KEYS = ['runId', 'runAttempt', 'record'];
const PERSISTENCE_PROOF_REJECTION_KEYS = ['record', 'expectedReason'];
const FORWARD_INPUT_KEYS = [
  'repositoryId',
  'milestoneId',
  'asOfMs',
  'scope',
  'remainingIssueCount',
  'scopeDeltaIssues',
  'blockedDependencies',
  'capacity',
  'comparableOutcomes'
];
const BLOCKED_DEPENDENCY_KEYS = ['dependencyId', 'expectedUnblockAtMs'];
const CAPACITY_KEYS = ['verified', 'activeAgents', 'maxAgents', 'budgetVerified'];
const COMPARABLE_OUTCOME_KEYS = [
  'repositoryId',
  'milestoneId',
  'issueCount',
  'actualDurationMs',
  'verifiedAccepted',
  'closedOnly',
  'scopeChanged',
  'evidenceDigest'
];
const DRIFT_OPTIONS_KEYS = ['asOfMs', 'missingEvidence'];
const TELEMETRY_REQUIRED_KEYS = [
  'record',
  'consent',
  'consentContext',
  'receiptId',
  'evidenceClass',
  'observedAtMs',
  'provenance',
  'executionReceipt'
];
const TELEMETRY_OPTIONAL_KEYS = [
  'billingAttribution',
  'gateSummary',
  'requiredCoverage',
  'driftOptions',
  'velocitySampleCount'
];
const PROVENANCE_INPUT_KEYS = [
  'runnerEnvironment',
  'calledWorkflowId',
  'pinnedWorkflowSha',
  'headCommitSha',
  'exactHeadVerified',
  'traceparent'
];
const GATE_SUMMARY_KEYS = [
  'headCommitSha',
  'coveredLines',
  'totalLines',
  'coveredBranches',
  'totalBranches',
  'minLinePct',
  'minBranchPct',
  'requiredChecksPassed',
  'exactHeadApprovedReview',
  'securityClear',
  'gateBypasses',
  'candidateRounds',
  'reworkRounds'
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !types.isProxy(value) &&
    !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function hasOwnData(target, key) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  return descriptor !== undefined && descriptor.enumerable === true &&
    Object.hasOwn(descriptor, 'value');
}

function exactRecord(value, requiredKeys, optionalKeys = []) {
  if (!isPlainObject(value)) return false;
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string' || !allowed.has(key) || !hasOwnData(value, key))) {
    return false;
  }
  return requiredKeys.every(key => hasOwnData(value, key));
}

function denseArray(value, maxLen = 128) {
  if (types.isProxy(value) || !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > maxLen ||
      Reflect.ownKeys(value).length !== value.length + 1) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    if (!hasOwnData(value, i)) return false;
  }
  return true;
}

const positiveInt = n => Number.isSafeInteger(n) && n > 0;
const nonnegInt = n => Number.isSafeInteger(n) && n >= 0;
const nullableNonnegInt = n => n === null || nonnegInt(n);
const safeSignedInt = n => Number.isSafeInteger(n) && !Object.is(n, -0);
const safeSignedDriftMs = n => safeSignedInt(n) && Math.abs(n) <= MAX_SIGNED_DRIFT_MS;
const hex40 = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s) && !/^0{40}$/.test(s);
const hex64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s) && !/^0{64}$/.test(s);
const tokenId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(s);
const auditToken = s => typeof s === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(s);
const milestoneBucketToken = s =>
  typeof s === 'string' && /^(?:M0[1-5]|[a-z0-9][a-z0-9._-]{0,31})$/.test(s) &&
  !SECRET_PATTERN.test(s);
const safeAssumption = s =>
  typeof s === 'string' && s.length > 0 && s.length <= 160 &&
  !/[\u0000-\u001f\u007f]/.test(s) && !SECRET_PATTERN.test(s);
const normalizeZero = n => (n === 0 ? 0 : n);

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function sha256Json(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map(item => deepFreeze(item)));
  }
  const clone = {};
  for (const key of Object.keys(value)) {
    clone[key] = deepFreeze(value[key]);
  }
  return Object.freeze(clone);
}

function inspectPrivacyTree(value, depth = 0, budget = {remaining: 2048}) {
  if (types.isProxy(value)) return 'MALFORMED_INPUT';
  budget.remaining -= 1;
  if (budget.remaining < 0 || depth > 10) return 'MALFORMED_INPUT';
  if (value === null || typeof value === 'boolean') return 'OK';
  if (typeof value === 'number') return Number.isFinite(value) ? 'OK' : 'MALFORMED_INPUT';
  if (typeof value === 'string') {
    return value.length <= 512 && !SECRET_PATTERN.test(value)
      ? 'OK'
      : 'PRIVACY_BOUNDARY_VIOLATION';
  }
  if (typeof value !== 'object') return 'MALFORMED_INPUT';
  if (Array.isArray(value)) {
    if (!denseArray(value, 500)) return 'MALFORMED_INPUT';
    for (const item of value) {
      const check = inspectPrivacyTree(item, depth + 1, budget);
      if (check !== 'OK') return check;
    }
    return 'OK';
  }
  if (!isPlainObject(value)) return 'MALFORMED_INPUT';
  const keys = Reflect.ownKeys(value);
  if (keys.length > 64) return 'MALFORMED_INPUT';
  for (const key of keys) {
    if (typeof key !== 'string' || !hasOwnData(value, key)) return 'MALFORMED_INPUT';
    if (FORBIDDEN_PRIVACY_KEYS.has(key)) return 'PRIVACY_BOUNDARY_VIOLATION';
    const check = inspectPrivacyTree(value[key], depth + 1, budget);
    if (check !== 'OK') return check;
  }
  return 'OK';
}

function validateWriter(writer) {
  if (!exactRecord(writer, WRITER_KEYS) ||
      typeof writer.source !== 'string' ||
      !positiveInt(writer.workflowRunId) ||
      !positiveInt(writer.runAttempt) ||
      typeof writer.actorType !== 'string') {
    return {ok: false, reason: 'INVALID_WRITER'};
  }
  if (!trustedWriterSources.has(writer.source) || !trustedActorTypes.has(writer.actorType)) {
    return {ok: false, reason: 'UNTRUSTED_WRITER'};
  }
  return {ok: true, writer: deepFreeze(writer)};
}

function writerProvenanceAdvances(previousWriter, nextWriter) {
  return nextWriter.workflowRunId > previousWriter.workflowRunId ||
    (nextWriter.workflowRunId === previousWriter.workflowRunId &&
      nextWriter.runAttempt > previousWriter.runAttempt);
}

function latestTransitionWriter(record) {
  if (record.recordVersion === 0) return record.writer;
  for (const revision of record.revisions) {
    if (revision.casVersion === record.recordVersion) return revision.writer;
  }
  for (const entry of record.outcomeHistory) {
    if (entry.casVersion === record.recordVersion) return entry.outcome.writer;
  }
  return null;
}

function validateForecastSnapshot(snapshot, maxTimestampMs) {
  if (!exactRecord(snapshot, FORECAST_KEYS) ||
      !nonnegInt(snapshot.forecastedAtMs) ||
      !nullableNonnegInt(snapshot.projectedAcceptanceMs) ||
      !calibrationStatusSet.has(snapshot.calibrationStatus) ||
      !nonnegInt(snapshot.comparableOutcomeCount) ||
      !denseArray(snapshot.assumptions, 32) ||
      !snapshot.assumptions.every(safeAssumption) ||
      new Set(snapshot.assumptions).size !== snapshot.assumptions.length ||
      !hex64(snapshot.basisDigest)) {
    return {ok: false, reason: 'INVALID_FORECAST'};
  }
  if (snapshot.forecastedAtMs > maxTimestampMs) {
    return {ok: false, reason: 'FUTURE_FORECAST_TIMESTAMP'};
  }
  if (snapshot.confidenceBandMs !== null) {
    return {ok: false, reason: 'UNSUPPORTED_CONFIDENCE_BAND'};
  }
  if (snapshot.projectedAcceptanceMs === null) {
    if (snapshot.uncalibratedScenarioRangeMs !== null ||
        snapshot.calibrationStatus === 'exploratory-uncalibrated') {
      return {ok: false, reason: 'INVALID_FORECAST'};
    }
  } else {
    if (snapshot.comparableOutcomeCount < MIN_CALIBRATED_OUTCOMES &&
        snapshot.calibrationStatus === 'exploratory-uncalibrated') {
      return {ok: false, reason: 'UNGROUNDED_CALIBRATION_STATUS'};
    }
    if (snapshot.uncalibratedScenarioRangeMs !== null) {
      const range = snapshot.uncalibratedScenarioRangeMs;
      if (!exactRecord(range, SCENARIO_RANGE_KEYS) ||
          !nonnegInt(range.optimisticScenarioMs) ||
          !nonnegInt(range.pessimisticScenarioMs) ||
          range.statisticalConfidence !== false ||
          range.optimisticScenarioMs > snapshot.projectedAcceptanceMs ||
          snapshot.projectedAcceptanceMs > range.pessimisticScenarioMs) {
        return {ok: false, reason: 'INVALID_SCENARIO_RANGE'};
      }
    }
  }
  return {ok: true, forecast: deepFreeze(snapshot)};
}

function sameNumberSet(left, right) {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return set.size === right.length && right.every(item => set.has(item));
}

function validateOutcomeState(outcome, scopeIssueNumbers, createdAtMs, minAcceptedAtMs = createdAtMs) {
  if (!exactRecord(outcome, OUTCOME_RECORD_KEYS) ||
      !outcomeStatusSet.has(outcome.status) ||
      !nonnegInt(outcome.casVersion) ||
      !nonnegInt(outcome.updatedAtMs) ||
      outcome.updatedAtMs < createdAtMs ||
      !nullableNonnegInt(outcome.githubIssuesClosedAtMs) ||
      (outcome.reasonCode !== null && !tokenId(outcome.reasonCode))) {
    return {ok: false, reason: 'INVALID_OUTCOME_STATE'};
  }
  const writerCheck = validateWriter(outcome.writer);
  if (!writerCheck.ok) return {ok: false, reason: writerCheck.reason};

  if (outcome.githubIssuesClosedAtMs !== null &&
      (outcome.githubIssuesClosedAtMs < createdAtMs ||
        outcome.githubIssuesClosedAtMs > outcome.updatedAtMs)) {
    return {ok: false, reason: 'INVALID_OUTCOME_STATE'};
  }

  if (outcome.status === 'accepted') {
    const acc = outcome.actualAcceptance;
    if (!exactRecord(acc, ACTUAL_ACCEPTANCE_KEYS) ||
        !nonnegInt(acc.acceptedAtMs) ||
        acc.acceptedAtMs < createdAtMs ||
        acc.acceptedAtMs > outcome.updatedAtMs ||
        !hex40(acc.exactHeadSha) ||
        typeof acc.independentReviewVerified !== 'boolean' ||
        typeof acc.requiredChecksPassed !== 'boolean' ||
        !denseArray(acc.verifiedIssueNumbers, 128) ||
        !acc.verifiedIssueNumbers.every(positiveInt) ||
        new Set(acc.verifiedIssueNumbers).size !== acc.verifiedIssueNumbers.length) {
      return {ok: false, reason: 'INVALID_OUTCOME_STATE'};
    }
    if (acc.acceptedAtMs < minAcceptedAtMs) {
      return {ok: false, reason: 'ACCEPTANCE_PRECEDES_LATEST_FORECAST'};
    }
    if (acc.independentReviewVerified !== true || acc.requiredChecksPassed !== true) {
      return {ok: false, reason: 'UNVERIFIED_ACCEPTANCE'};
    }
    if (!sameNumberSet(acc.verifiedIssueNumbers, scopeIssueNumbers)) {
      return {ok: false, reason: 'INCOMPLETE_ACCEPTANCE_SCOPE'};
    }
    return {ok: true};
  }

  if (outcome.actualAcceptance !== null) {
    return {ok: false, reason: 'INVALID_OUTCOME_STATE'};
  }
  if (outcome.status === 'closed_unaccepted' && outcome.githubIssuesClosedAtMs === null) {
    return {ok: false, reason: 'MISSING_ISSUE_CLOSURE_TIMESTAMP'};
  }
  return {ok: true};
}

function computeBaselineDigest(record) {
  return sha256Json({
    schemaVersion: record.schemaVersion,
    repositoryId: record.repositoryId,
    milestoneId: record.milestoneId,
    milestoneBucket: record.milestoneBucket,
    baselineHeadSha: record.baselineHeadSha,
    createdAtMs: record.createdAtMs,
    ownerTargetMs: record.ownerTargetMs,
    originalForecast: record.originalForecast,
    baselineScopeDigest: record.baselineScopeDigest,
    baselineScope: record.baselineScope,
    writer: record.writer
  });
}

function computeRevisionEntryDigest(entry) {
  return sha256Json({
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
}

function computeOutcomeEntryDigest(entry) {
  return sha256Json({
    outcomeIndex: entry.outcomeIndex,
    casVersion: entry.casVersion,
    recordedAtMs: entry.recordedAtMs,
    headSha: entry.headSha,
    outcome: entry.outcome,
    previousEntryDigest: entry.previousEntryDigest
  });
}

function computeRecordDigest(record) {
  return sha256Json({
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
}

function latestForecastActivityMs(record) {
  let latest = Math.max(record.createdAtMs, record.originalForecast.forecastedAtMs);
  for (const rev of record.revisions) {
    latest = Math.max(latest, rev.recordedAtMs, rev.forecast.forecastedAtMs);
  }
  return latest;
}

function orderedTransitionDigests(record) {
  const ordered = [];
  let revIdx = 0;
  let outIdx = 0;
  for (let cas = 1; cas <= record.recordVersion; cas++) {
    if (revIdx < record.revisions.length && record.revisions[revIdx].casVersion === cas) {
      ordered.push({kind: 'revision', casVersion: cas, entryDigest: record.revisions[revIdx].entryDigest});
      revIdx += 1;
    } else {
      ordered.push({kind: 'outcome', casVersion: cas, entryDigest: record.outcomeHistory[outIdx].entryDigest});
      outIdx += 1;
    }
  }
  return ordered;
}

function validateCasOptions(options, record) {
  if (!exactRecord(options, CAS_OPTIONS_REQUIRED_KEYS) ||
      !nonnegInt(options.expectedVersion) ||
      !hex64(options.expectedChainHeadDigest) ||
      !hex64(options.expectedRecordDigest)) {
    return {ok: false, reason: 'INVALID_CAS_OPTIONS'};
  }
  if (options.expectedVersion !== record.recordVersion) {
    return {ok: false, reason: 'STALE_WRITE_CONFLICT'};
  }
  if (options.expectedChainHeadDigest !== record.chainHeadDigest) {
    return {ok: false, reason: 'REVISION_CONFLICT'};
  }
  if (options.expectedRecordDigest !== record.recordDigest) {
    return {ok: false, reason: 'REVISION_CONFLICT'};
  }
  return {ok: true};
}

export function computeScopeDigest(scope) {
  if (!exactRecord(scope, SCOPE_REQUIRED_KEYS, SCOPE_OPTIONAL_KEYS) ||
      !denseArray(scope.issueNumbers, 128) ||
      scope.issueNumbers.length === 0 ||
      !scope.issueNumbers.every(positiveInt) ||
      new Set(scope.issueNumbers).size !== scope.issueNumbers.length ||
      !denseArray(scope.dependencies, 64) ||
      !scope.dependencies.every(tokenId) ||
      new Set(scope.dependencies).size !== scope.dependencies.length ||
      !positiveInt(scope.acceptanceCriteriaCount) ||
      !hex64(scope.acceptanceCriteriaDigest)) {
    return Object.freeze({
      valid: false,
      digestAuthenticatesInputs: false,
      reason: 'INVALID_SCOPE',
      scopeDigest: null,
      normalizedScope: null
    });
  }
  const hasDeliverables = hasOwnData(scope, 'deliverableKeys');
  if (hasDeliverables &&
      (!denseArray(scope.deliverableKeys, 64) ||
        !scope.deliverableKeys.every(tokenId) ||
        new Set(scope.deliverableKeys).size !== scope.deliverableKeys.length)) {
    return Object.freeze({
      valid: false,
      digestAuthenticatesInputs: false,
      reason: 'INVALID_SCOPE',
      scopeDigest: null,
      normalizedScope: null
    });
  }
  const normalizedScope = Object.freeze({
    issueNumbers: Object.freeze([...scope.issueNumbers].sort((a, b) => a - b)),
    dependencies: Object.freeze([...scope.dependencies].sort()),
    acceptanceCriteriaCount: scope.acceptanceCriteriaCount,
    acceptanceCriteriaDigest: scope.acceptanceCriteriaDigest,
    deliverableKeys: Object.freeze(hasDeliverables ? [...scope.deliverableKeys].sort() : [])
  });
  return Object.freeze({
    valid: true,
    digestAuthenticatesInputs: false,
    reason: 'SCOPE_DIGEST_COMPUTED',
    scopeDigest: sha256Json(normalizedScope),
    normalizedScope
  });
}

function invalidRecordResult(reason) {
  return Object.freeze({
    valid: false,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    reason,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    record: null
  });
}

export function createMilestoneForecastRecord(input) {
  if (!exactRecord(input, CREATE_INPUT_KEYS) ||
      !positiveInt(input.repositoryId) ||
      !positiveInt(input.milestoneId) ||
      !milestoneBucketToken(input.milestoneBucket) ||
      !hex40(input.headSha) ||
      !nonnegInt(input.createdAtMs) ||
      !nullableNonnegInt(input.ownerTargetMs)) {
    return invalidRecordResult('INVALID_FORECAST_RECORD_INPUT');
  }
  const writerCheck = validateWriter(input.writer);
  if (!writerCheck.ok) return invalidRecordResult(writerCheck.reason);

  const forecastCheck = validateForecastSnapshot(input.originalForecast, input.createdAtMs);
  if (!forecastCheck.ok) return invalidRecordResult(forecastCheck.reason);

  const scopeCheck = computeScopeDigest(input.scope);
  if (!scopeCheck.valid) return invalidRecordResult(scopeCheck.reason);

  const outcome = deepFreeze({
    status: 'open',
    casVersion: 0,
    updatedAtMs: input.createdAtMs,
    githubIssuesClosedAtMs: null,
    actualAcceptance: null,
    reasonCode: null,
    writer: writerCheck.writer
  });

  const base = {
    schemaVersion: MILESTONE_FORECAST_SCHEMA_VERSION,
    repositoryId: input.repositoryId,
    milestoneId: input.milestoneId,
    milestoneBucket: input.milestoneBucket,
    baselineHeadSha: input.headSha,
    headSha: input.headSha,
    createdAtMs: input.createdAtMs,
    updatedAtMs: input.createdAtMs,
    recordVersion: 0,
    scopeVersion: 1,
    scopeDigest: scopeCheck.scopeDigest,
    baselineScopeDigest: scopeCheck.scopeDigest,
    baselineScope: scopeCheck.normalizedScope,
    scope: scopeCheck.normalizedScope,
    writer: writerCheck.writer,
    ownerTargetMs: input.ownerTargetMs,
    originalForecast: forecastCheck.forecast,
    revisions: Object.freeze([]),
    outcomeHistory: Object.freeze([]),
    outcome
  };

  const baselineDigest = computeBaselineDigest(base);
  const withChain = {...base, baselineDigest, chainHeadDigest: baselineDigest};
  const record = Object.freeze({...withChain, recordDigest: computeRecordDigest(withChain)});

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    reason: 'FORECAST_RECORD_CREATED',
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    record
  });
}

function invalidVerifyResult(reason) {
  return Object.freeze({
    valid: false,
    shadow: true,
    readOnly: true,
    digestAuthenticatesWriter: false,
    reason,
    revisionCount: 0,
    outcomeTransitionCount: 0,
    recordVersion: null,
    scopeVersion: null,
    scopeChangedSinceBaseline: null,
    writerProvenanceConsistent: false,
    hasVerifiedAcceptance: false,
    baselineDigest: null,
    chainHeadDigest: null,
    recordDigest: null
  });
}

export function verifyMilestoneForecastRecord(record) {
  if (!exactRecord(record, RECORD_KEYS) ||
      record.schemaVersion !== MILESTONE_FORECAST_SCHEMA_VERSION ||
      !positiveInt(record.repositoryId) ||
      !positiveInt(record.milestoneId) ||
      !milestoneBucketToken(record.milestoneBucket) ||
      !hex40(record.baselineHeadSha) ||
      !hex40(record.headSha) ||
      !nonnegInt(record.createdAtMs) ||
      !nonnegInt(record.updatedAtMs) ||
      record.updatedAtMs < record.createdAtMs ||
      !nonnegInt(record.recordVersion) ||
      !positiveInt(record.scopeVersion) ||
      !hex64(record.scopeDigest) ||
      !hex64(record.baselineScopeDigest) ||
      !nullableNonnegInt(record.ownerTargetMs) ||
      !denseArray(record.revisions, MAX_HISTORY_ENTRIES) ||
      !denseArray(record.outcomeHistory, MAX_HISTORY_ENTRIES + 1) ||
      !hex64(record.baselineDigest) ||
      !hex64(record.chainHeadDigest) ||
      !hex64(record.recordDigest)) {
    return invalidVerifyResult('INVALID_RECORD');
  }

  const writerCheck = validateWriter(record.writer);
  if (!writerCheck.ok) return invalidVerifyResult(writerCheck.reason);

  const originalCheck = validateForecastSnapshot(record.originalForecast, record.createdAtMs);
  if (!originalCheck.ok) return invalidVerifyResult(originalCheck.reason);

  const baselineScopeCheck = computeScopeDigest(record.baselineScope);
  if (!baselineScopeCheck.valid || baselineScopeCheck.scopeDigest !== record.baselineScopeDigest) {
    return invalidVerifyResult('TAMPERED_BASELINE');
  }

  const scopeCheck = computeScopeDigest(record.scope);
  if (!scopeCheck.valid) return invalidVerifyResult(scopeCheck.reason);
  if (scopeCheck.scopeDigest !== record.scopeDigest) {
    return invalidVerifyResult('TAMPERED_SCOPE_DIGEST');
  }

  const expectedBaselineDigest = computeBaselineDigest(record);
  if (record.baselineDigest !== expectedBaselineDigest) {
    return invalidVerifyResult('TAMPERED_BASELINE');
  }

  if (record.revisions.length + record.outcomeHistory.length !== record.recordVersion) {
    return invalidVerifyResult('TAMPERED_HISTORY');
  }

  let prevDigest = record.baselineDigest;
  let prevTimestamp = record.createdAtMs;
  let prevScopeDigest = record.baselineScopeDigest;
  let prevScopeVersion = 1;
  let activeHeadSha = record.baselineHeadSha;
  let activeWriter = record.writer;
  let activeScopeIssues = baselineScopeCheck.normalizedScope.issueNumbers;
  let forecastActivityMs = Math.max(record.createdAtMs, record.originalForecast.forecastedAtMs);
  let terminalReached = false;
  let writerProvenanceConsistent = true;
  let revIdx = 0;
  let outIdx = 0;

  for (let cas = 1; cas <= record.recordVersion; cas++) {
    if (terminalReached) return invalidVerifyResult('TAMPERED_HISTORY');
    const nextRev = revIdx < record.revisions.length ? record.revisions[revIdx] : null;
    const nextOut = outIdx < record.outcomeHistory.length ? record.outcomeHistory[outIdx] : null;
    const isRev = nextRev !== null && isPlainObject(nextRev) && hasOwnData(nextRev, 'casVersion') &&
      nextRev.casVersion === cas;
    const isOut = nextOut !== null && isPlainObject(nextOut) && hasOwnData(nextOut, 'casVersion') &&
      nextOut.casVersion === cas;
    if (isRev === isOut) return invalidVerifyResult('TAMPERED_HISTORY');

    if (isRev) {
      const entry = nextRev;
      if (!exactRecord(entry, REVISION_ENTRY_KEYS) ||
          entry.revisionIndex !== revIdx + 1 ||
          !nonnegInt(entry.recordedAtMs) ||
          entry.recordedAtMs < prevTimestamp ||
          !hex40(entry.headSha) ||
          !revisionReasonSet.has(entry.reasonCode) ||
          !positiveInt(entry.scopeVersion) ||
          !hex64(entry.scopeDigest) ||
          typeof entry.scopeChanged !== 'boolean' ||
          !hex64(entry.previousEntryDigest) ||
          !hex64(entry.entryDigest)) {
        return invalidVerifyResult('TAMPERED_HISTORY');
      }
      const revWriter = validateWriter(entry.writer);
      if (!revWriter.ok) return invalidVerifyResult('TAMPERED_HISTORY');
      const revForecast = validateForecastSnapshot(entry.forecast, entry.recordedAtMs);
      if (!revForecast.ok) return invalidVerifyResult('TAMPERED_HISTORY');
      const revScope = computeScopeDigest(entry.scope);
      if (!revScope.valid || revScope.scopeDigest !== entry.scopeDigest) {
        return invalidVerifyResult('TAMPERED_HISTORY');
      }
      const expectedChanged = entry.scopeDigest !== prevScopeDigest;
      const expectedScopeVersion = expectedChanged ? prevScopeVersion + 1 : prevScopeVersion;
      if (entry.scopeChanged !== expectedChanged ||
          entry.scopeVersion !== expectedScopeVersion ||
          entry.previousEntryDigest !== prevDigest ||
          computeRevisionEntryDigest(entry) !== entry.entryDigest) {
        return invalidVerifyResult('TAMPERED_HISTORY');
      }
      if (!writerProvenanceAdvances(activeWriter, revWriter.writer)) {
        writerProvenanceConsistent = false;
      }
      prevDigest = entry.entryDigest;
      prevTimestamp = entry.recordedAtMs;
      prevScopeDigest = entry.scopeDigest;
      prevScopeVersion = entry.scopeVersion;
      activeHeadSha = entry.headSha;
      activeWriter = revWriter.writer;
      activeScopeIssues = revScope.normalizedScope.issueNumbers;
      forecastActivityMs = Math.max(forecastActivityMs, entry.recordedAtMs, entry.forecast.forecastedAtMs);
      revIdx += 1;
    } else {
      const entry = nextOut;
      if (!exactRecord(entry, OUTCOME_ENTRY_KEYS) ||
          entry.outcomeIndex !== outIdx + 1 ||
          !nonnegInt(entry.recordedAtMs) ||
          entry.recordedAtMs < prevTimestamp ||
          !hex40(entry.headSha) ||
          !hex64(entry.previousEntryDigest) ||
          !hex64(entry.entryDigest)) {
        return invalidVerifyResult('TAMPERED_HISTORY');
      }
      const outCheck = validateOutcomeState(
        entry.outcome,
        activeScopeIssues,
        record.createdAtMs,
        forecastActivityMs
      );
      if (!outCheck.ok) return invalidVerifyResult(outCheck.reason);
      const expectedOutcomeHeadSha = entry.outcome.actualAcceptance
        ? entry.outcome.actualAcceptance.exactHeadSha
        : activeHeadSha;
      if (entry.outcome.casVersion !== cas ||
          entry.outcome.updatedAtMs !== entry.recordedAtMs ||
          (entry.outcomeIndex > MAX_HISTORY_ENTRIES && !isTerminalOutcomeStatus(entry.outcome.status)) ||
          entry.headSha !== expectedOutcomeHeadSha ||
          entry.previousEntryDigest !== prevDigest ||
          computeOutcomeEntryDigest(entry) !== entry.entryDigest) {
        return invalidVerifyResult('TAMPERED_HISTORY');
      }
      if (!writerProvenanceAdvances(activeWriter, entry.outcome.writer)) {
        writerProvenanceConsistent = false;
      }
      prevDigest = entry.entryDigest;
      prevTimestamp = entry.recordedAtMs;
      activeHeadSha = entry.headSha;
      activeWriter = entry.outcome.writer;
      if (isTerminalOutcomeStatus(entry.outcome.status)) {
        terminalReached = true;
      }
      outIdx += 1;
    }
  }

  if (record.chainHeadDigest !== prevDigest ||
      record.scopeDigest !== prevScopeDigest ||
      record.scopeVersion !== prevScopeVersion ||
      record.headSha !== activeHeadSha ||
      record.updatedAtMs !== prevTimestamp) {
    return invalidVerifyResult('TAMPERED_HISTORY');
  }

  const outcomeCheck = validateOutcomeState(
    record.outcome,
    record.scope.issueNumbers,
    record.createdAtMs,
    forecastActivityMs
  );
  if (!outcomeCheck.ok) return invalidVerifyResult(outcomeCheck.reason);

  if (record.outcomeHistory.length === 0) {
    if (record.outcome.casVersion !== 0 ||
        record.outcome.status !== 'open' ||
        record.outcome.updatedAtMs !== record.createdAtMs ||
        record.outcome.githubIssuesClosedAtMs !== null ||
        record.outcome.reasonCode !== null ||
        canonicalJson(record.outcome.writer) !== canonicalJson(record.writer)) {
      return invalidVerifyResult('TAMPERED_HISTORY');
    }
  } else {
    const lastOutcome = record.outcomeHistory[record.outcomeHistory.length - 1].outcome;
    if (canonicalJson(record.outcome) !== canonicalJson(lastOutcome)) {
      return invalidVerifyResult('TAMPERED_HISTORY');
    }
  }

  if (computeRecordDigest(record) !== record.recordDigest) {
    return invalidVerifyResult('TAMPERED_HISTORY');
  }
  if (!writerProvenanceConsistent) {
    return invalidVerifyResult('WRITER_PROVENANCE_REGRESSION');
  }

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    digestAuthenticatesWriter: false,
    reason: 'FORECAST_RECORD_VERIFIED',
    revisionCount: record.revisions.length,
    outcomeTransitionCount: record.outcomeHistory.length,
    recordVersion: record.recordVersion,
    scopeVersion: record.scopeVersion,
    scopeChangedSinceBaseline: record.scopeDigest !== record.baselineScopeDigest || record.scopeVersion > 1,
    writerProvenanceConsistent: true,
    hasVerifiedAcceptance: record.outcome.status === 'accepted',
    baselineDigest: record.baselineDigest,
    chainHeadDigest: record.chainHeadDigest,
    recordDigest: record.recordDigest
  });
}

export function appendForecastRevision(record, revision, options) {
  const verified = verifyMilestoneForecastRecord(record);
  if (!verified.valid) return invalidRecordResult(verified.reason);

  const casCheck = validateCasOptions(options, record);
  if (!casCheck.ok) return invalidRecordResult(casCheck.reason);

  if (isTerminalOutcomeStatus(record.outcome.status)) {
    return invalidRecordResult('MILESTONE_TERMINAL');
  }

  if (record.revisions.length >= MAX_HISTORY_ENTRIES) {
    return invalidRecordResult('REVISION_HISTORY_LIMIT_REACHED');
  }

  if (!exactRecord(revision, REVISION_INPUT_REQUIRED_KEYS, REVISION_INPUT_OPTIONAL_KEYS) ||
      !nonnegInt(revision.recordedAtMs) ||
      revision.recordedAtMs < record.updatedAtMs ||
      !hex40(revision.headSha) ||
      !revisionReasonSet.has(revision.reasonCode)) {
    return invalidRecordResult('INVALID_REVISION_INPUT');
  }

  const writerCheck = validateWriter(revision.writer);
  if (!writerCheck.ok) return invalidRecordResult(writerCheck.reason);
  const previousWriter = latestTransitionWriter(record);
  if (previousWriter === null || !writerProvenanceAdvances(previousWriter, writerCheck.writer)) {
    return invalidRecordResult('WRITER_PROVENANCE_REGRESSION');
  }

  const forecastCheck = validateForecastSnapshot(revision.forecast, revision.recordedAtMs);
  if (!forecastCheck.ok) return invalidRecordResult(forecastCheck.reason);

  const nextScopeCheck = hasOwnData(revision, 'scope')
    ? computeScopeDigest(revision.scope)
    : computeScopeDigest(record.scope);
  if (!nextScopeCheck.valid) return invalidRecordResult(nextScopeCheck.reason);

  const scopeChanged = nextScopeCheck.scopeDigest !== record.scopeDigest;
  const nextScopeVersion = scopeChanged ? record.scopeVersion + 1 : record.scopeVersion;
  const nextRecordVersion = record.recordVersion + 1;

  const entryBase = {
    revisionIndex: record.revisions.length + 1,
    casVersion: nextRecordVersion,
    recordedAtMs: revision.recordedAtMs,
    headSha: revision.headSha,
    reasonCode: revision.reasonCode,
    writer: writerCheck.writer,
    forecast: forecastCheck.forecast,
    scopeVersion: nextScopeVersion,
    scopeDigest: nextScopeCheck.scopeDigest,
    scopeChanged,
    scope: nextScopeCheck.normalizedScope,
    previousEntryDigest: record.chainHeadDigest
  };
  const entry = Object.freeze({...entryBase, entryDigest: computeRevisionEntryDigest(entryBase)});
  const nextRevisions = Object.freeze([...record.revisions, entry]);

  const updatedBase = {
    schemaVersion: record.schemaVersion,
    repositoryId: record.repositoryId,
    milestoneId: record.milestoneId,
    milestoneBucket: record.milestoneBucket,
    baselineHeadSha: record.baselineHeadSha,
    headSha: revision.headSha,
    createdAtMs: record.createdAtMs,
    updatedAtMs: revision.recordedAtMs,
    recordVersion: nextRecordVersion,
    scopeVersion: nextScopeVersion,
    scopeDigest: nextScopeCheck.scopeDigest,
    baselineScopeDigest: record.baselineScopeDigest,
    baselineScope: record.baselineScope,
    scope: nextScopeCheck.normalizedScope,
    writer: record.writer,
    ownerTargetMs: record.ownerTargetMs,
    originalForecast: record.originalForecast,
    revisions: nextRevisions,
    outcomeHistory: record.outcomeHistory,
    outcome: record.outcome,
    baselineDigest: record.baselineDigest,
    chainHeadDigest: entry.entryDigest
  };
  const nextRecord = Object.freeze({...updatedBase, recordDigest: computeRecordDigest(updatedBase)});

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    reason: 'FORECAST_REVISION_APPENDED',
    scopeChanged,
    scopeVersion: nextScopeVersion,
    recordVersion: nextRecordVersion,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    record: nextRecord
  });
}

export function recordMilestoneOutcome(record, outcome, options) {
  const verified = verifyMilestoneForecastRecord(record);
  if (!verified.valid) return invalidRecordResult(verified.reason);

  const casCheck = validateCasOptions(options, record);
  if (!casCheck.ok) return invalidRecordResult(casCheck.reason);

  if (isTerminalOutcomeStatus(record.outcome.status)) {
    return invalidRecordResult('MILESTONE_TERMINAL');
  }

  if (!exactRecord(outcome, OUTCOME_INPUT_REQUIRED_KEYS, OUTCOME_INPUT_OPTIONAL_KEYS) ||
      !outcomeStatusSet.has(outcome.status) ||
      !nonnegInt(outcome.recordedAtMs) ||
      outcome.recordedAtMs < record.updatedAtMs) {
    return invalidRecordResult('INVALID_OUTCOME_INPUT');
  }

  if (record.outcomeHistory.length >= MAX_HISTORY_ENTRIES && !isTerminalOutcomeStatus(outcome.status)) {
    return invalidRecordResult('OUTCOME_HISTORY_LIMIT_REACHED');
  }

  const writerCheck = validateWriter(outcome.writer);
  if (!writerCheck.ok) return invalidRecordResult(writerCheck.reason);
  const previousWriter = latestTransitionWriter(record);
  if (previousWriter === null || !writerProvenanceAdvances(previousWriter, writerCheck.writer)) {
    return invalidRecordResult('WRITER_PROVENANCE_REGRESSION');
  }

  const nextRecordVersion = record.recordVersion + 1;
  const normalizedOutcome = {
    status: outcome.status,
    casVersion: nextRecordVersion,
    updatedAtMs: outcome.recordedAtMs,
    githubIssuesClosedAtMs: hasOwnData(outcome, 'githubIssuesClosedAtMs')
      ? outcome.githubIssuesClosedAtMs
      : null,
    actualAcceptance: hasOwnData(outcome, 'actualAcceptance')
      ? outcome.actualAcceptance
      : null,
    reasonCode: hasOwnData(outcome, 'reasonCode') ? outcome.reasonCode : null,
    writer: writerCheck.writer
  };

  const outcomeCheck = validateOutcomeState(
    normalizedOutcome,
    record.scope.issueNumbers,
    record.createdAtMs,
    latestForecastActivityMs(record)
  );
  if (!outcomeCheck.ok) return invalidRecordResult(outcomeCheck.reason);

  const frozenOutcome = deepFreeze({
    ...normalizedOutcome,
    actualAcceptance: normalizedOutcome.actualAcceptance === null
      ? null
      : {
        ...normalizedOutcome.actualAcceptance,
        verifiedIssueNumbers: [...normalizedOutcome.actualAcceptance.verifiedIssueNumbers].sort((a, b) => a - b)
      }
  });

  const nextHeadSha = frozenOutcome.actualAcceptance
    ? frozenOutcome.actualAcceptance.exactHeadSha
    : record.headSha;
  const outcomeEntryBase = {
    outcomeIndex: record.outcomeHistory.length + 1,
    casVersion: nextRecordVersion,
    recordedAtMs: outcome.recordedAtMs,
    headSha: nextHeadSha,
    outcome: frozenOutcome,
    previousEntryDigest: record.chainHeadDigest
  };
  const outcomeEntry = Object.freeze({
    ...outcomeEntryBase,
    entryDigest: computeOutcomeEntryDigest(outcomeEntryBase)
  });
  const nextOutcomeHistory = Object.freeze([...record.outcomeHistory, outcomeEntry]);

  const updatedBase = {
    schemaVersion: record.schemaVersion,
    repositoryId: record.repositoryId,
    milestoneId: record.milestoneId,
    milestoneBucket: record.milestoneBucket,
    baselineHeadSha: record.baselineHeadSha,
    headSha: nextHeadSha,
    createdAtMs: record.createdAtMs,
    updatedAtMs: outcome.recordedAtMs,
    recordVersion: nextRecordVersion,
    scopeVersion: record.scopeVersion,
    scopeDigest: record.scopeDigest,
    baselineScopeDigest: record.baselineScopeDigest,
    baselineScope: record.baselineScope,
    scope: record.scope,
    writer: record.writer,
    ownerTargetMs: record.ownerTargetMs,
    originalForecast: record.originalForecast,
    revisions: record.revisions,
    outcomeHistory: nextOutcomeHistory,
    outcome: frozenOutcome,
    baselineDigest: record.baselineDigest,
    chainHeadDigest: outcomeEntry.entryDigest
  };
  const nextRecord = Object.freeze({...updatedBase, recordDigest: computeRecordDigest(updatedBase)});

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    reason: 'MILESTONE_OUTCOME_RECORDED',
    status: frozenOutcome.status,
    hasVerifiedAcceptance: frozenOutcome.status === 'accepted',
    recordVersion: nextRecordVersion,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    record: nextRecord
  });
}

function invalidReconcileResult(reason) {
  return Object.freeze({
    valid: false,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    action: 'REJECTED',
    reason,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    record: null
  });
}

export function reconcileMilestoneForecastHistory(baseRecord, incomingRecord) {
  const baseCheck = verifyMilestoneForecastRecord(baseRecord);
  if (!baseCheck.valid) return invalidReconcileResult(baseCheck.reason);

  const incomingCheck = verifyMilestoneForecastRecord(incomingRecord);
  if (!incomingCheck.valid) return invalidReconcileResult(incomingCheck.reason);

  if (baseRecord.repositoryId !== incomingRecord.repositoryId ||
      baseRecord.milestoneId !== incomingRecord.milestoneId) {
    return invalidReconcileResult('IDENTITY_MISMATCH');
  }
  if (baseRecord.baselineDigest !== incomingRecord.baselineDigest) {
    return invalidReconcileResult('BASELINE_CONFLICT');
  }
  if (baseRecord.recordDigest === incomingRecord.recordDigest) {
    return Object.freeze({
      valid: true,
      shadow: true,
      readOnly: true,
      liveMutation: false,
      digestAuthenticatesWriter: false,
      action: 'NO_OP_IDENTICAL',
      reason: 'HISTORIES_IDENTICAL',
      baseVersion: baseRecord.recordVersion,
      reconciledVersion: baseRecord.recordVersion,
      appendedRevisionCount: 0,
      appendedOutcomeCount: 0,
      hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
      record: baseRecord
    });
  }
  if (incomingRecord.recordVersion < baseRecord.recordVersion) {
    return invalidReconcileResult('STALE_WRITE_CONFLICT');
  }
  if (incomingRecord.recordVersion === baseRecord.recordVersion) {
    return invalidReconcileResult('CONFLICTING_HISTORY_FORK');
  }

  const baseChain = orderedTransitionDigests(baseRecord);
  const incomingChain = orderedTransitionDigests(incomingRecord);
  for (let i = 0; i < baseChain.length; i++) {
    if (incomingChain[i].kind !== baseChain[i].kind ||
        incomingChain[i].entryDigest !== baseChain[i].entryDigest) {
      return invalidReconcileResult('CONFLICTING_HISTORY_FORK');
    }
  }
  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    action: 'FAST_FORWARD_ACCEPTED',
    reason: 'HISTORY_FAST_FORWARD_RECONCILED',
    baseVersion: baseRecord.recordVersion,
    reconciledVersion: incomingRecord.recordVersion,
    appendedRevisionCount: incomingRecord.revisions.length - baseRecord.revisions.length,
    appendedOutcomeCount: incomingRecord.outcomeHistory.length - baseRecord.outcomeHistory.length,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    record: incomingRecord
  });
}

function persistenceSnapshotWriter(record) {
  return latestTransitionWriter(record);
}

function invalidPersistenceProofResult(reason) {
  return Object.freeze({
    valid: false,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    writerProvenanceConsistent: false,
    proofStatus: 'OFFLINE_REPLAY_ONLY',
    hostedPersistenceVerified: false,
    durableWriterAuthenticationVerified: false,
    reason,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    proof: null
  });
}

export function verifyMilestoneForecastPersistenceProof(input) {
  if (!exactRecord(input, PERSISTENCE_PROOF_KEYS) ||
      !positiveInt(input.repositoryId) ||
      !positiveInt(input.milestoneId) ||
      !denseArray(input.acceptedSnapshots, 16) ||
      input.acceptedSnapshots.length < 2 ||
      !denseArray(input.rejectedSnapshots, 16) ||
      input.rejectedSnapshots.length < 5) {
    return invalidPersistenceProofResult('INVALID_PERSISTENCE_PROOF_INPUT');
  }

  const accepted = [];
  let previousSnapshot = null;
  for (const snapshot of input.acceptedSnapshots) {
    if (!exactRecord(snapshot, PERSISTENCE_PROOF_SNAPSHOT_KEYS) ||
        !positiveInt(snapshot.runId) ||
        !positiveInt(snapshot.runAttempt)) {
      return invalidPersistenceProofResult('INVALID_PERSISTENCE_PROOF_SNAPSHOT');
    }
    const verification = verifyMilestoneForecastRecord(snapshot.record);
    if (!verification.valid) return invalidPersistenceProofResult(verification.reason);
    if (snapshot.record.repositoryId !== input.repositoryId ||
        snapshot.record.milestoneId !== input.milestoneId) {
      return invalidPersistenceProofResult('IDENTITY_MISMATCH');
    }
    const writer = persistenceSnapshotWriter(snapshot.record);
    if (writer === null ||
        writer.workflowRunId !== snapshot.runId ||
        writer.runAttempt !== snapshot.runAttempt) {
      return invalidPersistenceProofResult('SNAPSHOT_WRITER_MISMATCH');
    }

    if (previousSnapshot === null) {
      if (snapshot.record.recordVersion !== 0) {
        return invalidPersistenceProofResult('PERSISTENCE_PROOF_BASELINE_REQUIRED');
      }
    } else {
      if (snapshot.runId <= previousSnapshot.runId) {
        return invalidPersistenceProofResult('SNAPSHOT_RUN_ORDER_INVALID');
      }
      const reconciliation = reconcileMilestoneForecastHistory(
        previousSnapshot.record,
        snapshot.record
      );
      if (!reconciliation.valid || reconciliation.action !== 'FAST_FORWARD_ACCEPTED') {
        return invalidPersistenceProofResult('PERSISTENCE_PROOF_FAST_FORWARD_REQUIRED');
      }
    }

    accepted.push(Object.freeze({
      runId: snapshot.runId,
      runAttempt: snapshot.runAttempt,
      recordVersion: snapshot.record.recordVersion,
      baselineDigest: snapshot.record.baselineDigest,
      chainHeadDigest: snapshot.record.chainHeadDigest,
      recordDigest: snapshot.record.recordDigest,
      writerProvenance: Object.freeze({
        source: writer.source,
        workflowRunId: writer.workflowRunId,
        runAttempt: writer.runAttempt,
        actorType: writer.actorType,
        authenticated: false
      })
    }));
    previousSnapshot = snapshot;
  }

  const rejected = [];
  const evidence = {
    staleWriteRejected: false,
    conflictingForkRejected: false,
    tamperedRecordRejected: false,
    writerProvenanceRegressionRejected: false,
    repositoryIsolationRejected: false
  };
  for (const rejection of input.rejectedSnapshots) {
    if (!exactRecord(rejection, PERSISTENCE_PROOF_REJECTION_KEYS) ||
        !tokenId(rejection.expectedReason)) {
      return invalidPersistenceProofResult('INVALID_PERSISTENCE_PROOF_REJECTION');
    }
    const result = reconcileMilestoneForecastHistory(previousSnapshot.record, rejection.record);
    if (result.valid || result.action !== 'REJECTED' ||
        result.reason !== rejection.expectedReason) {
      return invalidPersistenceProofResult('PERSISTENCE_PROOF_REJECTION_MISMATCH');
    }
    if (result.reason === 'STALE_WRITE_CONFLICT') evidence.staleWriteRejected = true;
    if (result.reason === 'CONFLICTING_HISTORY_FORK' &&
        rejection.record.recordVersion === previousSnapshot.record.recordVersion) {
      evidence.conflictingForkRejected = true;
    }
    if (result.reason.startsWith('TAMPERED_')) evidence.tamperedRecordRejected = true;
    if (result.reason === 'WRITER_PROVENANCE_REGRESSION') {
      evidence.writerProvenanceRegressionRejected = true;
    }
    if (result.reason === 'IDENTITY_MISMATCH' &&
        rejection.record.repositoryId !== input.repositoryId) {
      evidence.repositoryIsolationRejected = true;
    }
    rejected.push(Object.freeze({
      expectedReason: rejection.expectedReason,
      reason: result.reason
    }));
  }

  if (!evidence.staleWriteRejected ||
      !evidence.conflictingForkRejected ||
      !evidence.tamperedRecordRejected ||
      !evidence.writerProvenanceRegressionRejected ||
      !evidence.repositoryIsolationRejected) {
    return invalidPersistenceProofResult('INCOMPLETE_PERSISTENCE_PROOF_EVIDENCE');
  }

  const proof = deepFreeze({
    repositoryId: input.repositoryId,
    milestoneId: input.milestoneId,
    acceptedRunCount: accepted.length,
    rejectedAttemptCount: rejected.length,
    acceptedSnapshots: accepted,
    rejectedSnapshots: rejected,
    evidence
  });
  const proofDigest = sha256Json(proof);

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesWriter: false,
    writerProvenanceConsistent: true,
    proofStatus: 'OFFLINE_REPLAY_ONLY',
    hostedPersistenceVerified: false,
    durableWriterAuthenticationVerified: false,
    reason: 'PERSISTENCE_CONTRACT_REPLAY_VERIFIED',
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    proof: deepFreeze({
      ...proof,
      digestAuthenticatesInputs: false,
      proofDigest
    })
  });
}

function nearestRankPercentile(sortedValues, p) {
  return sortedValues[Math.ceil(p * sortedValues.length) - 1];
}

function forwardResult(fields) {
  return Object.freeze({
    shadow: true,
    readOnly: true,
    liveMutation: false,
    digestAuthenticatesInputs: false,
    calibratedAccuracyEstablished: false,
    sampleCountEstablishesAccuracy: false,
    confidenceBandMs: null,
    uncalibratedScenarioRangeMs: null,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    ...fields
  });
}

export function evaluateForwardMilestoneForecast(input) {
  if (!exactRecord(input, FORWARD_INPUT_KEYS) ||
      !positiveInt(input.repositoryId) ||
      !positiveInt(input.milestoneId) ||
      !nonnegInt(input.asOfMs) ||
      !nonnegInt(input.remainingIssueCount) ||
      !safeSignedInt(input.scopeDeltaIssues) ||
      !denseArray(input.blockedDependencies, 64) ||
      !exactRecord(input.capacity, CAPACITY_KEYS) ||
      typeof input.capacity.verified !== 'boolean' ||
      !nonnegInt(input.capacity.activeAgents) ||
      !positiveInt(input.capacity.maxAgents) ||
      input.capacity.activeAgents > input.capacity.maxAgents ||
      typeof input.capacity.budgetVerified !== 'boolean' ||
      !denseArray(input.comparableOutcomes, 200)) {
    return forwardResult({
      valid: false,
      status: 'unknown',
      calibrationStatus: 'unknown',
      reason: 'INVALID_FORWARD_FORECAST_INPUT',
      projectedAcceptanceMs: null,
      comparableOutcomeCount: 0,
      basisDigest: null
    });
  }

  const scopeCheck = computeScopeDigest(input.scope);
  if (!scopeCheck.valid || input.remainingIssueCount > scopeCheck.normalizedScope.issueNumbers.length) {
    return forwardResult({
      valid: false,
      status: 'unknown',
      calibrationStatus: 'unknown',
      reason: 'INVALID_SCOPE',
      projectedAcceptanceMs: null,
      comparableOutcomeCount: 0,
      basisDigest: null
    });
  }

  const seenDepIds = new Set();
  let maxUnblockAtMs = input.asOfMs;
  let hasUnknownDependencyUnblock = false;
  let hasStaleDependencyUnblock = false;
  for (const dep of input.blockedDependencies) {
    if (!exactRecord(dep, BLOCKED_DEPENDENCY_KEYS) ||
        !tokenId(dep.dependencyId) ||
        !nullableNonnegInt(dep.expectedUnblockAtMs) ||
        seenDepIds.has(dep.dependencyId)) {
      return forwardResult({
        valid: false,
        status: 'unknown',
        calibrationStatus: 'unknown',
        reason: 'INVALID_DEPENDENCY_INPUT',
        projectedAcceptanceMs: null,
        comparableOutcomeCount: 0,
        basisDigest: null
      });
    }
    seenDepIds.add(dep.dependencyId);
    if (dep.expectedUnblockAtMs === null) {
      hasUnknownDependencyUnblock = true;
    } else if (dep.expectedUnblockAtMs < input.asOfMs) {
      hasStaleDependencyUnblock = true;
    } else if (dep.expectedUnblockAtMs > maxUnblockAtMs) {
      maxUnblockAtMs = dep.expectedUnblockAtMs;
    }
  }

  const seenOutcomeMilestones = new Set();
  const seenOutcomeEvidenceDigests = new Set();
  const usableOutcomes = [];
  const excludedOutcomes = [];
  let excludedUnverifiedCount = 0;
  let excludedScopeChangedCount = 0;

  for (const outcome of input.comparableOutcomes) {
    if (!exactRecord(outcome, COMPARABLE_OUTCOME_KEYS) ||
        !positiveInt(outcome.repositoryId) ||
        !positiveInt(outcome.milestoneId) ||
        !positiveInt(outcome.issueCount) ||
        !positiveInt(outcome.actualDurationMs) ||
        typeof outcome.verifiedAccepted !== 'boolean' ||
        typeof outcome.closedOnly !== 'boolean' ||
        typeof outcome.scopeChanged !== 'boolean' ||
        !hex64(outcome.evidenceDigest)) {
      return forwardResult({
        valid: false,
        status: 'unknown',
        calibrationStatus: 'unknown',
        reason: 'INVALID_COMPARABLE_OUTCOME',
        projectedAcceptanceMs: null,
        comparableOutcomeCount: 0,
        basisDigest: null
      });
    }
    if (outcome.repositoryId !== input.repositoryId) {
      return forwardResult({
        valid: false,
        status: 'unknown',
        calibrationStatus: 'unknown',
        reason: 'CROSS_REPO_EVIDENCE_FORBIDDEN',
        projectedAcceptanceMs: null,
        comparableOutcomeCount: 0,
        basisDigest: null
      });
    }
    if (seenOutcomeMilestones.has(outcome.milestoneId)) {
      return forwardResult({
        valid: false,
        status: 'unknown',
        calibrationStatus: 'unknown',
        reason: 'DUPLICATE_COMPARABLE_OUTCOME',
        projectedAcceptanceMs: null,
        comparableOutcomeCount: 0,
        basisDigest: null
      });
    }
    seenOutcomeMilestones.add(outcome.milestoneId);
    if (seenOutcomeEvidenceDigests.has(outcome.evidenceDigest)) {
      return forwardResult({
        valid: false,
        status: 'unknown',
        calibrationStatus: 'unknown',
        reason: 'DUPLICATE_COMPARABLE_EVIDENCE',
        projectedAcceptanceMs: null,
        comparableOutcomeCount: 0,
        basisDigest: null
      });
    }
    seenOutcomeEvidenceDigests.add(outcome.evidenceDigest);

    if (outcome.verifiedAccepted !== true || outcome.closedOnly === true) {
      excludedUnverifiedCount += 1;
      excludedOutcomes.push(outcome);
      continue;
    }
    if (outcome.scopeChanged) {
      excludedScopeChangedCount += 1;
      excludedOutcomes.push(outcome);
      continue;
    }
    usableOutcomes.push(outcome);
  }

  const basisDigest = sha256Json({
    repositoryId: input.repositoryId,
    milestoneId: input.milestoneId,
    asOfMs: input.asOfMs,
    scopeDigest: scopeCheck.scopeDigest,
    remainingIssueCount: input.remainingIssueCount,
    scopeDeltaIssues: input.scopeDeltaIssues,
    blockedDependencies: [...input.blockedDependencies]
      .sort((a, b) => (a.dependencyId > b.dependencyId) - (a.dependencyId < b.dependencyId)),
    capacity: input.capacity,
    usableOutcomes: [...usableOutcomes]
      .sort((a, b) => a.milestoneId - b.milestoneId)
      .map(item => ({
        milestoneId: item.milestoneId,
        issueCount: item.issueCount,
        actualDurationMs: item.actualDurationMs,
        evidenceDigest: item.evidenceDigest
      })),
    excludedOutcomes: [...excludedOutcomes]
      .sort((a, b) => a.milestoneId - b.milestoneId)
      .map(item => ({
        milestoneId: item.milestoneId,
        issueCount: item.issueCount,
        actualDurationMs: item.actualDurationMs,
        verifiedAccepted: item.verifiedAccepted,
        closedOnly: item.closedOnly,
        scopeChanged: item.scopeChanged,
        evidenceDigest: item.evidenceDigest
      }))
  });

  const provenanceCounts = Object.freeze({
    comparableOutcomeCount: usableOutcomes.length,
    excludedUnverifiedCount,
    excludedScopeChangedCount,
    comparableEvidenceDigests: Object.freeze(
      [...usableOutcomes]
        .sort((a, b) => a.milestoneId - b.milestoneId)
        .map(item => item.evidenceDigest)
    ),
    excludedEvidenceDigests: Object.freeze(
      [...excludedOutcomes]
        .sort((a, b) => a.milestoneId - b.milestoneId)
        .map(item => item.evidenceDigest)
    ),
    minimumSamplesForExploratoryProjection: MIN_CALIBRATED_OUTCOMES,
    scopeDigest: scopeCheck.scopeDigest,
    basisDigest
  });

  if (input.remainingIssueCount === 0) {
    return forwardResult({
      valid: true,
      status: 'unknown',
      calibrationStatus: 'unknown',
      reason: 'NO_REMAINING_ISSUES_AWAITING_ACCEPTANCE',
      projectedAcceptanceMs: null,
      ...provenanceCounts
    });
  }

  if (!input.capacity.verified || !input.capacity.budgetVerified || input.capacity.activeAgents === 0) {
    return forwardResult({
      valid: true,
      status: 'unknown',
      calibrationStatus: 'unknown',
      reason: 'CAPACITY_OR_BUDGET_UNVERIFIED',
      projectedAcceptanceMs: null,
      ...provenanceCounts
    });
  }

  if (hasUnknownDependencyUnblock || hasStaleDependencyUnblock) {
    return forwardResult({
      valid: true,
      status: 'unknown',
      calibrationStatus: 'unknown',
      reason: hasStaleDependencyUnblock ? 'DEPENDENCY_UNBLOCK_STALE' : 'DEPENDENCY_UNBLOCK_UNKNOWN',
      projectedAcceptanceMs: null,
      ...provenanceCounts
    });
  }

  if (usableOutcomes.length === 0) {
    return forwardResult({
      valid: true,
      status: 'unknown',
      calibrationStatus: 'unknown',
      reason: 'INSUFFICIENT_COMPARABLE_OUTCOMES',
      projectedAcceptanceMs: null,
      ...provenanceCounts
    });
  }

  if (usableOutcomes.length < MIN_CALIBRATED_OUTCOMES) {
    return forwardResult({
      valid: true,
      status: 'uncalibrated',
      calibrationStatus: 'uncalibrated',
      reason: 'INSUFFICIENT_SAMPLE_UNCALIBRATED',
      projectedAcceptanceMs: null,
      ...provenanceCounts
    });
  }

  const perIssueDurations = usableOutcomes
    .map(item => {
      const count = BigInt(item.issueCount);
      return Number((BigInt(item.actualDurationMs) + count / 2n) / count);
    })
    .sort((a, b) => a - b);

  const p25Ms = nearestRankPercentile(perIssueDurations, 0.25);
  const p50Ms = nearestRankPercentile(perIssueDurations, 0.5);
  const p90Ms = nearestRankPercentile(perIssueDurations, 0.9);
  const effectiveParallelism = Math.min(input.capacity.activeAgents, input.remainingIssueCount);
  const scopeRiskBps = input.scopeDeltaIssues > 0
    ? Math.min(10, input.scopeDeltaIssues) * 500
    : 0;

  const ceilRatio = (numerator, denominator) => (numerator + denominator - 1n) / denominator;
  const remaining = BigInt(input.remainingIssueCount);
  const parallelism = BigInt(effectiveParallelism);
  const optimisticWorkMs = ceilRatio(remaining * BigInt(p25Ms), parallelism);
  const projectedWorkMs = ceilRatio(remaining * BigInt(p50Ms), parallelism);
  const rawPessimisticWorkMs = ceilRatio(remaining * BigInt(p90Ms), parallelism);
  const pessimisticWorkMs = ceilRatio(rawPessimisticWorkMs * BigInt(10000 + scopeRiskBps), 10000n);
  const scenarioTimestamps = [optimisticWorkMs, projectedWorkMs, pessimisticWorkMs]
    .map(workMs => BigInt(maxUnblockAtMs) + workMs);
  if (scenarioTimestamps.some(timestamp => timestamp > BigInt(Number.MAX_SAFE_INTEGER))) {
    return forwardResult({
      valid: false,
      status: 'unknown',
      calibrationStatus: 'unknown',
      reason: 'FORECAST_TIMESTAMP_OUT_OF_RANGE',
      projectedAcceptanceMs: null,
      ...provenanceCounts
    });
  }

  return forwardResult({
    valid: true,
    status: 'uncalibrated',
    calibrationStatus: 'exploratory-uncalibrated',
    reason: 'EXPLORATORY_FORECAST_UNCALIBRATED',
    effectiveStartMs: maxUnblockAtMs,
    effectiveParallelism,
    scopeRiskBps,
    perIssueMedianMs: p50Ms,
    projectedAcceptanceMs: Number(scenarioTimestamps[1]),
    confidenceBandMs: null,
    uncalibratedScenarioRangeMs: Object.freeze({
      optimisticScenarioMs: Number(scenarioTimestamps[0]),
      pessimisticScenarioMs: Number(scenarioTimestamps[2]),
      statisticalConfidence: false
    }),
    ...provenanceCounts
  });
}

function invalidDriftResult(reason) {
  return Object.freeze({
    valid: false,
    shadow: true,
    readOnly: true,
    reason,
    milestoneState: 'missing-evidence',
    outcomeMeasured: false,
    forecastAccuracyEstablished: false,
    scopeChanged: null,
    originalForecastMs: null,
    latestForecastMs: null,
    ownerTargetMs: null,
    actualAcceptedAtMs: null,
    githubIssuesClosedAtMs: null,
    originalForecastDriftMs: null,
    latestForecastDriftMs: null,
    ownerTargetVarianceMs: null,
    forecastRevisionShiftMs: null,
    elapsedPastLatestForecastMs: null
  });
}

function validDriftOptions(options) {
  return exactRecord(options, [], DRIFT_OPTIONS_KEYS) &&
    (!hasOwnData(options, 'asOfMs') || nonnegInt(options.asOfMs)) &&
    (!hasOwnData(options, 'missingEvidence') || typeof options.missingEvidence === 'boolean');
}

export function measureMilestoneDeliveryDrift(record, options = {}) {
  const verified = verifyMilestoneForecastRecord(record);
  if (!verified.valid) return invalidDriftResult(verified.reason);

  if (!validDriftOptions(options)) {
    return invalidDriftResult('INVALID_DRIFT_OPTIONS');
  }

  const originalForecastMs = record.originalForecast.projectedAcceptanceMs;
  const latestRevision = record.revisions.length > 0
    ? record.revisions[record.revisions.length - 1]
    : null;
  const latestForecastMs = latestRevision
    ? latestRevision.forecast.projectedAcceptanceMs
    : originalForecastMs;
  const ownerTargetMs = record.ownerTargetMs;
  const scopeChanged = verified.scopeChangedSinceBaseline;
  const asOfMs = hasOwnData(options, 'asOfMs') ? options.asOfMs : null;
  const missingEvidence = hasOwnData(options, 'missingEvidence') && options.missingEvidence === true;

  let milestoneState;
  if (missingEvidence) {
    milestoneState = 'missing-evidence';
  } else if (record.outcome.status === 'accepted') {
    milestoneState = 'accepted-complete';
  } else if (record.outcome.status === 'closed_unaccepted') {
    milestoneState = 'issue-closed-unaccepted';
  } else if (record.outcome.status === 'cancelled') {
    milestoneState = 'cancelled';
  } else if (record.outcome.status === 'overdue') {
    milestoneState = 'overdue';
  } else if (asOfMs !== null &&
      ((latestForecastMs !== null && asOfMs > latestForecastMs) ||
        (ownerTargetMs !== null && asOfMs > ownerTargetMs))) {
    milestoneState = 'overdue';
  } else {
    milestoneState = 'open';
  }

  const forecastRevisionShiftMs = originalForecastMs !== null && latestForecastMs !== null
    ? normalizeZero(latestForecastMs - originalForecastMs)
    : null;

  if (milestoneState !== 'accepted-complete') {
    const elapsedPastLatestForecastMs = milestoneState === 'overdue' &&
      asOfMs !== null && latestForecastMs !== null && asOfMs > latestForecastMs
      ? asOfMs - latestForecastMs
      : null;

    return Object.freeze({
      valid: true,
      shadow: true,
      readOnly: true,
      reason: `DRIFT_UNMEASURED_${milestoneState.toUpperCase().replaceAll('-', '_')}`,
      repositoryId: record.repositoryId,
      milestoneId: record.milestoneId,
      milestoneBucket: record.milestoneBucket,
      milestoneState,
      outcomeMeasured: false,
      comparableForCalibration: false,
      forecastAccuracyEstablished: false,
      scopeChanged,
      scopeVersion: record.scopeVersion,
      revisionCount: record.revisions.length,
      originalForecastMs,
      latestForecastMs,
      ownerTargetMs,
      actualAcceptedAtMs: null,
      githubIssuesClosedAtMs: record.outcome.githubIssuesClosedAtMs,
      originalForecastDriftMs: null,
      latestForecastDriftMs: null,
      ownerTargetVarianceMs: null,
      forecastRevisionShiftMs,
      elapsedPastLatestForecastMs
    });
  }

  const actualAcceptedAtMs = record.outcome.actualAcceptance.acceptedAtMs;
  const originalForecastDriftMs = originalForecastMs !== null
    ? normalizeZero(actualAcceptedAtMs - originalForecastMs)
    : null;
  const latestForecastDriftMs = latestForecastMs !== null
    ? normalizeZero(actualAcceptedAtMs - latestForecastMs)
    : null;
  const ownerTargetVarianceMs = ownerTargetMs !== null
    ? normalizeZero(actualAcceptedAtMs - ownerTargetMs)
    : null;

  for (const val of [originalForecastDriftMs, latestForecastDriftMs, ownerTargetVarianceMs]) {
    if (val !== null && !safeSignedDriftMs(val)) {
      return invalidDriftResult('DRIFT_OUT_OF_RANGE');
    }
  }

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    reason: 'DELIVERY_DRIFT_MEASURED',
    repositoryId: record.repositoryId,
    milestoneId: record.milestoneId,
    milestoneBucket: record.milestoneBucket,
    milestoneState: 'accepted-complete',
    outcomeMeasured: true,
    comparableForCalibration: !scopeChanged &&
      originalForecastDriftMs !== null &&
      latestForecastDriftMs !== null,
    forecastAccuracyEstablished: false,
    scopeChanged,
    scopeVersion: record.scopeVersion,
    revisionCount: record.revisions.length,
    originalForecastMs,
    latestForecastMs,
    ownerTargetMs,
    actualAcceptedAtMs,
    githubIssuesClosedAtMs: record.outcome.githubIssuesClosedAtMs,
    originalForecastDriftMs,
    latestForecastDriftMs,
    ownerTargetVarianceMs,
    forecastRevisionShiftMs,
    elapsedPastLatestForecastMs: null
  });
}

function defaultUnknownBillingAttribution() {
  return deepFreeze({
    actionsCompute: {attributionScope: 'unverified', billedEntityScope: 'unknown'},
    artifactStorage: {attributionScope: 'unverified', billedEntityScope: 'unknown'},
    cloudSandbox: {attributionScope: 'unverified', sandboxSeconds: null},
    aiCredits: {attributionScope: 'unverified', aiCreditsUsed: null, incrementalBilledUsdCents: null},
    accountHardStopStatus: 'unknown'
  });
}

function validateBillingInput(billing) {
  if (billing === undefined || billing === null) {
    return {ok: true, billing: defaultUnknownBillingAttribution()};
  }
  if (!exactRecord(billing, [
    'actionsCompute',
    'artifactStorage',
    'cloudSandbox',
    'aiCredits',
    'accountHardStopStatus'
  ])) {
    return {ok: false, reason: 'INVALID_BILLING_ATTRIBUTION'};
  }
  const {actionsCompute, artifactStorage, cloudSandbox, aiCredits, accountHardStopStatus} = billing;
  if (!exactRecord(actionsCompute, ['attributionScope', 'billedEntityScope']) ||
      (actionsCompute.attributionScope !== 'repository' && actionsCompute.attributionScope !== 'unverified') ||
      (actionsCompute.billedEntityScope !== 'caller-owner-account' && actionsCompute.billedEntityScope !== 'unknown') ||
      (actionsCompute.attributionScope === 'repository') !==
        (actionsCompute.billedEntityScope === 'caller-owner-account') ||
      !exactRecord(artifactStorage, ['attributionScope', 'billedEntityScope']) ||
      (artifactStorage.attributionScope !== 'repository' && artifactStorage.attributionScope !== 'unverified') ||
      (artifactStorage.billedEntityScope !== 'caller-owner-account-pooled' &&
        artifactStorage.billedEntityScope !== 'unknown') ||
      (artifactStorage.attributionScope === 'repository') !==
        (artifactStorage.billedEntityScope === 'caller-owner-account-pooled') ||
      !exactRecord(cloudSandbox, ['attributionScope', 'sandboxSeconds']) ||
      !billingScopeSet.has(cloudSandbox.attributionScope) ||
      !nullableNonnegInt(cloudSandbox.sandboxSeconds) ||
      !exactRecord(aiCredits, ['attributionScope', 'aiCreditsUsed', 'incrementalBilledUsdCents']) ||
      !billingScopeSet.has(aiCredits.attributionScope) ||
      !nullableNonnegInt(aiCredits.aiCreditsUsed) ||
      !nullableNonnegInt(aiCredits.incrementalBilledUsdCents) ||
      (accountHardStopStatus !== 'verified-enforced' && accountHardStopStatus !== 'unknown')) {
    return {ok: false, reason: 'INVALID_BILLING_ATTRIBUTION'};
  }
  if ((cloudSandbox.attributionScope !== 'repository' && cloudSandbox.sandboxSeconds !== null) ||
      (aiCredits.attributionScope !== 'repository' &&
        (aiCredits.aiCreditsUsed !== null || aiCredits.incrementalBilledUsdCents !== null))) {
    return {ok: false, reason: 'UNVERIFIED_ZERO_OR_ATTRIBUTION_FORBIDDEN'};
  }
  if (aiCredits.incrementalBilledUsdCents !== null && aiCredits.incrementalBilledUsdCents > 0) {
    return {ok: false, reason: 'INCREMENTAL_SPEND_NONZERO'};
  }
  return {ok: true, billing: deepFreeze(billing)};
}

function validRequiredCoverage(requiredCoverage, repositoryId) {
  if (!exactRecord(requiredCoverage, ['minLinePct', 'minBranchPct'])) return false;
  const lineFloor = repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID ? 98 : 95;
  const branchFloor = repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID ? 95 : 90;
  return Number.isFinite(requiredCoverage.minLinePct) &&
    requiredCoverage.minLinePct >= lineFloor && requiredCoverage.minLinePct <= 100 &&
    Number.isFinite(requiredCoverage.minBranchPct) &&
    requiredCoverage.minBranchPct >= branchFloor && requiredCoverage.minBranchPct <= 100;
}

function validateOptionalGateSummary(gateSummary, expectedHeadSha, repositoryId, requiredCoverage) {
  // Mirrors #205's private gate contract; ingestion rechecks the registered policy.
  if (gateSummary === undefined || gateSummary === null) {
    if (requiredCoverage !== undefined && !validRequiredCoverage(requiredCoverage, repositoryId)) {
      return {ok: false, reason: 'INVALID_CONSUMER_COVERAGE_POLICY'};
    }
    return {ok: true, gateSummary: null};
  }
  if (!exactRecord(gateSummary, GATE_SUMMARY_KEYS) ||
      gateSummary.headCommitSha !== expectedHeadSha) {
    return {ok: false, reason: 'INVALID_GATE_SUMMARY'};
  }
  if (!validRequiredCoverage(requiredCoverage, repositoryId)) {
    return {ok: false, reason: 'INVALID_CONSUMER_COVERAGE_POLICY'};
  }
  const lineFloor = repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID ? 98 : 95;
  const branchFloor = repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID ? 95 : 90;
  if (!Number.isFinite(gateSummary.minLinePct) ||
      gateSummary.minLinePct < lineFloor || gateSummary.minLinePct > 100 ||
      !Number.isFinite(gateSummary.minBranchPct) ||
      gateSummary.minBranchPct < branchFloor || gateSummary.minBranchPct > 100) {
    return {ok: false, reason: 'INVALID_GATE_SUMMARY'};
  }
  if (gateSummary.minLinePct < requiredCoverage.minLinePct ||
      gateSummary.minBranchPct < requiredCoverage.minBranchPct) {
    return {ok: false, reason: 'CONSUMER_COVERAGE_GATE_WEAKENED'};
  }
  const coverageValues = [
    gateSummary.coveredLines, gateSummary.totalLines,
    gateSummary.coveredBranches, gateSummary.totalBranches
  ];
  const allNullCoverage = coverageValues.every(value => value === null);
  const allMeasuredCoverage =
    nonnegInt(gateSummary.coveredLines) &&
    positiveInt(gateSummary.totalLines) &&
    gateSummary.coveredLines <= gateSummary.totalLines &&
    nonnegInt(gateSummary.coveredBranches) &&
    positiveInt(gateSummary.totalBranches) &&
    gateSummary.coveredBranches <= gateSummary.totalBranches;
  if (!allNullCoverage && !allMeasuredCoverage) {
    return {ok: false, reason: 'INVALID_GATE_SUMMARY'};
  }
  for (const field of ['requiredChecksPassed', 'exactHeadApprovedReview', 'securityClear']) {
    if (gateSummary[field] !== null && typeof gateSummary[field] !== 'boolean') {
      return {ok: false, reason: 'INVALID_GATE_SUMMARY'};
    }
  }
  if (gateSummary.gateBypasses !== null && !nonnegInt(gateSummary.gateBypasses)) {
    return {ok: false, reason: 'INVALID_GATE_SUMMARY'};
  }
  const reworkNull = gateSummary.candidateRounds === null && gateSummary.reworkRounds === null;
  const reworkValid = positiveInt(gateSummary.candidateRounds) &&
    nonnegInt(gateSummary.reworkRounds) &&
    gateSummary.reworkRounds === gateSummary.candidateRounds - 1;
  if (!reworkNull && !reworkValid) return {ok: false, reason: 'INVALID_GATE_SUMMARY'};
  if (gateSummary.gateBypasses !== null && gateSummary.gateBypasses > 0) {
    return {ok: false, reason: 'GATE_BYPASS_DETECTED'};
  }
  return {ok: true, gateSummary: deepFreeze(gateSummary)};
}

function invalidTelemetryResult(reason) {
  return Object.freeze({
    valid: false,
    shadow: true,
    readOnly: true,
    liveExport: false,
    digestAuthenticatesWriter: false,
    transportStatus: 'OFFLINE_SYNTHETIC_ONLY',
    reason,
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    receipt: null
  });
}

export function buildConsentedForecastTelemetry(input) {
  if (!isPlainObject(input)) return invalidTelemetryResult('MALFORMED_INPUT');
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !hasOwnData(input, key)) {
      return invalidTelemetryResult('MALFORMED_INPUT');
    }
    if (FORBIDDEN_PRIVACY_KEYS.has(key)) {
      return invalidTelemetryResult('PRIVACY_BOUNDARY_VIOLATION');
    }
    if (key === 'record') continue;
    const fieldPrivacy = inspectPrivacyTree(input[key]);
    if (fieldPrivacy !== 'OK') return invalidTelemetryResult(fieldPrivacy);
  }

  if (!exactRecord(input, TELEMETRY_REQUIRED_KEYS, TELEMETRY_OPTIONAL_KEYS) ||
      !auditToken(input.receiptId) ||
      !evidenceClassSet.has(input.evidenceClass) ||
      !nonnegInt(input.observedAtMs)) {
    return invalidTelemetryResult('INVALID_TELEMETRY_INPUT');
  }

  const verifiedRecord = verifyMilestoneForecastRecord(input.record);
  if (!verifiedRecord.valid) return invalidTelemetryResult(verifiedRecord.reason);

  const consentCheck = verifyConsumerTelemetryConsent(input.consent, input.consentContext);
  if (!consentCheck.valid) return invalidTelemetryResult(consentCheck.reason);
  if (!consentCheck.consented) return invalidTelemetryResult(consentCheck.reason);
  if (consentCheck.repositoryId !== input.record.repositoryId) {
    return invalidTelemetryResult('REPOSITORY_MISMATCH');
  }
  if (!consentCheck.allowedCategories.includes('milestone-eta-drift')) {
    return invalidTelemetryResult('CATEGORY_NOT_CONSENTED');
  }
  if (input.observedAtMs < input.record.updatedAtMs) {
    return invalidTelemetryResult('OBSERVED_BEFORE_RECORD_UPDATE');
  }

  const prov = input.provenance;
  if (!exactRecord(prov, PROVENANCE_INPUT_KEYS) ||
      (prov.runnerEnvironment !== 'github-hosted' && prov.runnerEnvironment !== 'synthetic') ||
      !allowedCalledWorkflowIds.has(prov.calledWorkflowId) ||
      !hex40(prov.pinnedWorkflowSha) ||
      !hex40(prov.headCommitSha) ||
      typeof prov.exactHeadVerified !== 'boolean') {
    return invalidTelemetryResult('INVALID_PROVENANCE');
  }
  const tp = parseTraceparent(prov.traceparent);
  if (!tp.valid) return invalidTelemetryResult('UNTRUSTED_PROVENANCE');

  const stageRows = receiptStageRows(input.executionReceipt);
  if (!stageRows.valid ||
      input.executionReceipt.repositoryId !== input.record.repositoryId ||
      input.executionReceipt.observedMs !== input.observedAtMs ||
      input.executionReceipt.correlation.traceId !== tp.traceId ||
      input.executionReceipt.correlation.spanId !== tp.spanId) {
    return invalidTelemetryResult('INVALID_EXECUTION_RECEIPT');
  }
  if ((input.evidenceClass === 'verified-autonomous-outcome' &&
        (prov.runnerEnvironment !== 'github-hosted' ||
          input.executionReceipt.source !== 'github-hosted' ||
          prov.exactHeadVerified !== true)) ||
      (input.evidenceClass === 'synthetic-fixture' &&
        (prov.runnerEnvironment !== 'synthetic' ||
          input.executionReceipt.source !== 'synthetic'))) {
    return invalidTelemetryResult('SOURCE_PROVENANCE_MISMATCH');
  }
  if (input.record.outcome.status === 'accepted' &&
      prov.headCommitSha !== input.record.outcome.actualAcceptance.exactHeadSha) {
    return invalidTelemetryResult('ACCEPTANCE_HEAD_MISMATCH');
  }

  const billingCheck = validateBillingInput(
    hasOwnData(input, 'billingAttribution') ? input.billingAttribution : undefined
  );
  if (!billingCheck.ok) return invalidTelemetryResult(billingCheck.reason);

  const gateCheck = validateOptionalGateSummary(
    hasOwnData(input, 'gateSummary') ? input.gateSummary : undefined,
    prov.headCommitSha,
    input.record.repositoryId,
    hasOwnData(input, 'requiredCoverage') ? input.requiredCoverage : undefined
  );
  if (!gateCheck.ok) return invalidTelemetryResult(gateCheck.reason);

  const allowedCats = new Set(consentCheck.allowedCategories);
  const hasStageLatency = input.executionReceipt.durationMs !== null ||
    Object.values(input.executionReceipt.stages).some(v => v !== null);
  const gs = gateCheck.gateSummary;
  const hasGateOutcomes = input.executionReceipt.outcome !== 'unknown' ||
    input.executionReceipt.reason !== 'NONE' ||
    (gs !== null && (gs.requiredChecksPassed !== null || gs.exactHeadApprovedReview !== null ||
      gs.securityClear !== null || gs.gateBypasses !== null));
  if ((hasStageLatency && !allowedCats.has('stage-latency')) ||
      (hasGateOutcomes && !allowedCats.has('gate-outcomes')) ||
      (gs !== null && gs.coveredLines !== null && !allowedCats.has('coverage-counts')) ||
      (gs !== null && gs.candidateRounds !== null && !allowedCats.has('rework-counts'))) {
    return invalidTelemetryResult('CATEGORY_NOT_CONSENTED');
  }

  const driftOptions = hasOwnData(input, 'driftOptions') ? input.driftOptions : {};
  if (!validDriftOptions(driftOptions)) {
    return invalidTelemetryResult('INVALID_DRIFT_OPTIONS');
  }
  if (hasOwnData(driftOptions, 'asOfMs') && driftOptions.asOfMs !== input.observedAtMs) {
    return invalidTelemetryResult('DRIFT_AS_OF_MISMATCH');
  }
  const drift = measureMilestoneDeliveryDrift(input.record, {asOfMs: input.observedAtMs, ...driftOptions});
  if (!drift.valid) return invalidTelemetryResult(drift.reason);

  const latestForecast = input.record.revisions.length > 0
    ? input.record.revisions[input.record.revisions.length - 1].forecast
    : input.record.originalForecast;
  const velocitySampleCount = hasOwnData(input, 'velocitySampleCount')
    ? input.velocitySampleCount
    : latestForecast.comparableOutcomeCount;
  if (!nonnegInt(velocitySampleCount)) {
    return invalidTelemetryResult('INVALID_TELEMETRY_INPUT');
  }

  const receipt = deepFreeze({
    schemaVersion: CONSUMER_TELEMETRY_RECEIPT_SCHEMA_VERSION,
    receiptId: input.receiptId,
    repositoryId: input.record.repositoryId,
    evidenceClass: input.evidenceClass,
    milestoneBucket: input.record.milestoneBucket,
    observedAtMs: input.observedAtMs,
    consentBinding: {
      consentVersion: 1,
      policyCommitSha: consentCheck.policyCommitSha,
      defaultBranchRef: consentCheck.defaultBranch
    },
    provenance: {
      runnerEnvironment: prov.runnerEnvironment,
      callerRepositoryId: input.record.repositoryId,
      calledWorkflowRepoId: SOFTWARE_FACTORY_REPOSITORY_ID,
      calledWorkflowId: prov.calledWorkflowId,
      pinnedWorkflowSha: prov.pinnedWorkflowSha,
      headCommitSha: prov.headCommitSha,
      exactHeadVerified: prov.exactHeadVerified,
      traceparent: prov.traceparent
    },
    billingAttribution: billingCheck.billing,
    executionReceipt: input.executionReceipt,
    gateSummary: gateCheck.gateSummary,
    forecastDriftSummary: {
      velocitySampleCount,
      milestoneState: drift.milestoneState,
      scopeChanged: drift.scopeChanged,
      baselineForecastDriftMs: drift.originalForecastDriftMs,
      revisedForecastDriftMs: drift.latestForecastDriftMs,
      ownerTargetDriftMs: drift.ownerTargetVarianceMs
    }
  });

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    liveExport: false,
    digestAuthenticatesWriter: false,
    transportStatus: 'OFFLINE_SYNTHETIC_ONLY',
    reason: 'CONSENTED_FORECAST_TELEMETRY_BUILT',
    hostedBlockers: MILESTONE_FORECAST_HOSTED_BLOCKERS,
    receipt
  });
}
