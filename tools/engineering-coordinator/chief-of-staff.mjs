import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {PROTECTED_CONTROL_PLANE_PREFIXES} from '../engineering-factory/automode-enqueuer.mjs';
import {evaluateGitHubIssueSignals, snapshotWorkQueueState} from './work-queue-cas.mjs';

export const CHIEF_OF_STAFF_CONTRACT_VERSION = 1;
export const EXPLORATORY_FORECAST_MIN_SAMPLES = 5;
export const CHIEF_OF_STAFF_HOSTED_BLOCKERS = Object.freeze([
  'SUPPORTED_HOSTED_EXECUTION_UNVERIFIED',
  'DURABLE_CAS_WRITER_UNVERIFIED',
  'OWNER_LIVE_ACTIVATION_REQUIRED',
  'FORECAST_HISTORY_PENDING_211',
  'CROSS_REPO_LEARNING_PENDING_205'
]);

const MAX_AGE_MS = 86400000;
const MAX_EXECUTION_MS = 10800000;
const MAX_CLAIM_EVIDENCE_AGE_MS = 60000;
const MAX_ISSUE_CLAIM_OBSERVATIONS = 250 + 128;
const kinds = new Set(['priority', 'milestone', 'ownership', 'dependency', 'blocker',
  'decision', 'evidence', 'approval']);
const sources = new Set(['issue', 'pull', 'milestone', 'repository']);
const trustedWriterSources = new Set(['trusted-default-branch-workflow']);
const trustedActorTypes = new Set(['github-actions', 'owner-approved-bot']);
const hintSources = new Set(['session-summary', 'copilot-memory']);
const deliveryKinds = new Set(['issue', 'pull', 'review', 'check', 'main', 'manual']);
const terminalClaimStatuses = new Set(['completed', 'cancelled', 'exhausted']);
const workStates = new Set(['ready', 'active', 'blocked', 'accepted', 'closed-unverified']);
const reviewStates = new Set([
  'independent-approved', 'pending-independent-review', 'not-applicable', 'self-reviewed', 'bypassed'
]);
const approvalStates = new Set(['approved', 'pending', 'revoked']);
const approvalActions = new Set(['coordinate-work', 'milestone-plan', 'protected-path']);
const recordKeys = ['kind', 'id', 'source', 'sourceId', 'digest'];
const observationKeys = [...recordKeys, 'repositoryId', 'observedAtMs', 'state'];
const writerKeys = ['source', 'workflowRunId', 'runAttempt', 'actorType'];
const durableHandoffKeys = [
  'schemaVersion', 'repositoryId', 'repository', 'headSha', 'sequence',
  'generation', 'createdAtMs', 'maxAgeMs', 'writer', 'references', 'handoffDigest'
];
const hintKeys = ['source', 'kind', 'id', 'claimsApproval', 'claimsCompletion'];
const budgetKeys = [
  'includedOnly', 'overageDisabled', 'authorityVerified', 'hardStopEnforced',
  'paidUsageMicros', 'remaining', 'reserved', 'active', 'maxActive', 'unitsPerRun', 'observedAtMs'
];
const policyKeys = [
  'enabled', 'stop', 'maxConcurrentItems', 'maxExecutionMs',
  'requireIndependentReview', 'allowedApprovers', 'budget'
];
const policyWithProtectedKeys = [...policyKeys, 'protectedPaths'];
const deliveryKeys = ['deliveryId', 'repositoryId', 'kind', 'subjectId', 'headSha', 'receivedAtMs'];
const seenDeliveryKeys = ['deliveryId', 'repositoryId', 'kind', 'subjectId', 'headSha'];
const claimInventoryKeys = ['repositoryId', 'ref', 'refOid', 'observedAtMs', 'complete', 'state'];
const issueClaimObservationKeys = ['repositoryId', 'observedAtMs', 'complete', 'issue'];
const approvalKeys = [
  'approvalId', 'repositoryId', 'action', 'subjectId', 'headSha',
  'approver', 'actorType', 'authorLogin', 'state', 'approvedAtMs'
];
const workItemKeys = [
  'id', 'issueNumber', 'lane', 'ownedPaths', 'priority', 'state', 'dependencies',
  'requiresOwnerApproval', 'reviewState', 'expectedPrHeadSha', 'prHeadSha', 'authorLogin', 'expectedGeneration'
];
const milestoneKeys = [
  'milestoneId', 'repositoryId', 'priorityOrder', 'dependsOnMilestones',
  'valueOutcomePresent', 'acceptanceCriteriaCount', 'issueNumbers',
  'ownerTargetMs', 'originalForecastMs', 'revisedForecastMs',
  'comparableSampleCount', 'closedIssueCount', 'verifiedAcceptedIssueCount', 'verifiedAcceptedMs'
];
const learningConsentKeys = [
  'enabled', 'explicitOwnerConsent', 'separateFromDeliveryGo', 'singleCommitRevocable',
  'sanitizedMetadataOnly', 'includePrivateData', 'transportVerified'
];

const positive = value => Number.isSafeInteger(value) && value > 0;
const time = value => Number.isSafeInteger(value) && value >= 0;
const nullableTime = value => value === null || time(value);
const sha = (value, length) => typeof value === 'string' &&
  (length === 40 ? /^[a-f0-9]{40}$/ : /^[a-f0-9]{64}$/).test(value);
const token = (value, max = 80) => typeof value === 'string' && value.length > 0 &&
  value.length <= max && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
const login = value => typeof value === 'string' && !value.includes('..') &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}(?:\[bot\])?$/.test(value);
const laneId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const repoName = value => typeof value === 'string' && value.length <= 200 &&
  !value.includes('..') && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);
const validPath = value => typeof value === 'string' && value.length > 0 && value.length <= 200 &&
  !value.startsWith('/') && !value.includes('\\') && !value.includes(':') &&
  /^[A-Za-z0-9._/-]+$/.test(value) &&
  !value.split('/').some(part => part.length === 0 || part === '.' || part === '..');
const normalizeProtectedPath = value => value.replace(/\/+$/, '').toLowerCase();
const PROTECTED_CONTROL_PLANE_ENTRIES = Object.freeze(
  PROTECTED_CONTROL_PLANE_PREFIXES.map(normalizeProtectedPath)
);
const overlaps = (left, right) => left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
const isProtectedPath = (path, repoProtectedPaths) => {
  const lower = normalizeProtectedPath(path);
  return PROTECTED_CONTROL_PLANE_ENTRIES.some(entry => overlaps(lower, entry)) ||
    repoProtectedPaths.some(entry => overlaps(lower, entry));
};
const shape = (value, keys) => {
  if (value === null || typeof value !== 'object' || types.isProxy(value) ||
      Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const actual = Reflect.ownKeys(value);
  return actual.length === keys.length && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  });
};
const dense = (value, max = 128) => {
  if (types.isProxy(value) || !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype || value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1) return false;
  return Array.from({length: value.length}, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  }).every(Boolean);
};
const pathSet = value => dense(value, 64) && value.length > 0 &&
  value.every(validPath) && new Set(value).size === value.length;
const optionalPathSet = value => dense(value, 64) && value.every(validPath) &&
  new Set(value.map(normalizeProtectedPath)).size === value.length;
const reference = value => kinds.has(value.kind) && positive(value.id) &&
  sources.has(value.source) && positive(value.sourceId) && sha(value.digest, 64);
const key = value => `${value.kind}:${value.id}`;
const fresh = (at, now, maxAge) => time(at) && at <= now && now - at <= maxAge;
const denied = reason => Object.freeze({shadow: true, accepted: false, reason,
  liveDispatch: false, liveMerge: false});
const decisionRequest = (code, repositoryId, subjectId, headSha, actionRequired) => Object.freeze({
  code, repositoryId, subjectId, headSha, actionRequired
});

function parseQueueWorkId(workId, repositoryId) {
  const parts = workId.split(':');
  if (parts[0] !== String(repositoryId)) return null;
  const number = Number(parts[2]);
  if (!positive(number) || String(number) !== parts[2]) return null;
  if (parts[1] === 'issue' && parts.length === 3) return {targetType: 'issue', number};
  if (parts[1] === 'pr' && parts.length === 4 && sha(parts[3], 40))
    return {targetType: 'pull_request', number};
  return null;
}

function computeHandoffDigest(payload) {
  return createHash('sha256').update(JSON.stringify({
    schemaVersion: payload.schemaVersion,
    repositoryId: payload.repositoryId,
    repository: payload.repository,
    headSha: payload.headSha,
    sequence: payload.sequence,
    generation: payload.generation,
    createdAtMs: payload.createdAtMs,
    maxAgeMs: payload.maxAgeMs,
    writer: {
      source: payload.writer.source,
      workflowRunId: payload.writer.workflowRunId,
      runAttempt: payload.writer.runAttempt,
      actorType: payload.writer.actorType
    },
    references: payload.references.map(item => ({
      kind: item.kind, id: item.id, source: item.source, sourceId: item.sourceId, digest: item.digest
    }))
  }), 'utf8').digest('hex');
}

function validateReferences(list) {
  if (!dense(list) || list.length === 0) return {reason: 'INVALID_HANDOFF'};
  const references = new Map();
  for (const item of list) {
    if (!shape(item, recordKeys) || !reference(item)) return {reason: 'INVALID_REFERENCE'};
    if (references.has(key(item))) return {reason: 'DUPLICATE_REFERENCE'};
    references.set(key(item), item);
  }
  return {references};
}

function validateWriter(writer) {
  if (!shape(writer, writerKeys) || typeof writer.source !== 'string' ||
      !positive(writer.workflowRunId) || !positive(writer.runAttempt) ||
      typeof writer.actorType !== 'string') return 'INVALID_WRITER';
  if (!trustedWriterSources.has(writer.source) || !trustedActorTypes.has(writer.actorType))
    return 'UNTRUSTED_HANDOFF_WRITER';
  return null;
}

function reconcileObservations(references, observations, repositoryId, createdAtMs, nowMs, maxAgeMs) {
  if (!dense(observations)) return {reason: 'INVALID_HANDOFF'};
  const seen = new Set();
  for (const item of observations) {
    if (!shape(item, observationKeys) || !reference(item) || !positive(item.repositoryId) ||
        !time(item.observedAtMs) || !['current', 'revoked'].includes(item.state))
      return {reason: 'INVALID_OBSERVATION'};
    if (item.repositoryId !== repositoryId) return {reason: 'REPOSITORY_MISMATCH'};
    if (!fresh(item.observedAtMs, nowMs, maxAgeMs) || item.observedAtMs < createdAtMs)
      return {reason: 'STALE_OBSERVATION'};
    if (seen.has(key(item))) return {reason: 'DUPLICATE_OBSERVATION'};
    seen.add(key(item));
    const prior = references.get(key(item));
    if (!prior || prior.source !== item.source || prior.sourceId !== item.sourceId ||
        prior.digest !== item.digest) return {reason: 'EVIDENCE_CONFLICT'};
    if (item.state === 'revoked') return {reason: 'EVIDENCE_REVOKED'};
  }
  if (seen.size !== references.size) return {reason: 'EVIDENCE_MISSING'};
  return {
    references: Object.freeze(Array.from(references.values(), item => Object.freeze({...item})))
  };
}

export function reconstructChiefOfStaff(input) {
  if (!shape(input, ['repositoryId', 'headSha', 'nowMs', 'maxAgeMs', 'handoff', 'observations']) ||
      !positive(input.repositoryId) || !sha(input.headSha, 40) || !time(input.nowMs) ||
      !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS)
    return denied('INVALID_CONTEXT');
  const {handoff, observations, repositoryId, headSha, nowMs, maxAgeMs} = input;
  if (!shape(handoff, ['schemaVersion', 'repositoryId', 'headSha', 'createdAtMs', 'references']) ||
      handoff.schemaVersion !== CHIEF_OF_STAFF_CONTRACT_VERSION || !positive(handoff.repositoryId) ||
      !sha(handoff.headSha, 40) || !time(handoff.createdAtMs) || !dense(handoff.references) ||
      handoff.references.length === 0 || !dense(observations))
    return denied('INVALID_HANDOFF');
  if (handoff.repositoryId !== repositoryId) return denied('REPOSITORY_MISMATCH');
  if (handoff.headSha !== headSha || !fresh(handoff.createdAtMs, nowMs, maxAgeMs))
    return denied('STALE_HANDOFF');

  const validated = validateReferences(handoff.references);
  if (validated.reason) return denied(validated.reason);
  const reconciled = reconcileObservations(
    validated.references, observations, repositoryId, handoff.createdAtMs, nowMs, maxAgeMs
  );
  if (reconciled.reason) return denied(reconciled.reason);
  return Object.freeze({shadow: true, accepted: true, reason: 'SYNTHETIC_CONTEXT_ONLY',
    liveDispatch: false, liveMerge: false, references: reconciled.references});
}

export function createChiefOfStaffHandoff(input) {
  if (!shape(input, ['repositoryId', 'repository', 'headSha', 'sequence', 'generation',
    'createdAtMs', 'maxAgeMs', 'writer', 'references']) ||
      !positive(input.repositoryId) || !repoName(input.repository) || !sha(input.headSha, 40) ||
      !positive(input.sequence) || !positive(input.generation) || !time(input.createdAtMs) ||
      !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS)
    return denied('INVALID_HANDOFF_INPUT');
  const writerError = validateWriter(input.writer);
  if (writerError) return denied(writerError);
  const validated = validateReferences(input.references);
  if (validated.reason) return denied(validated.reason);
  const frozenRefs = Object.freeze(Array.from(validated.references.values(), item => Object.freeze({...item})));
  const frozenWriter = Object.freeze({...input.writer});
  const base = {
    schemaVersion: CHIEF_OF_STAFF_CONTRACT_VERSION,
    repositoryId: input.repositoryId,
    repository: input.repository,
    headSha: input.headSha,
    sequence: input.sequence,
    generation: input.generation,
    createdAtMs: input.createdAtMs,
    maxAgeMs: input.maxAgeMs,
    writer: frozenWriter,
    references: frozenRefs
  };
  const handoff = Object.freeze({...base, handoffDigest: computeHandoffDigest(base)});
  return Object.freeze({
    shadow: true,
    accepted: true,
    reason: 'SYNTHETIC_HANDOFF_CREATED',
    liveDispatch: false,
    liveMerge: false,
    digestAuthenticatesWriter: false,
    hostedPersistenceVerified: false,
    handoff
  });
}

function validateRepositoryAuth(repositoryId, authorizedRepositoryIds) {
  if (!dense(authorizedRepositoryIds, 64) || authorizedRepositoryIds.length === 0 ||
      !authorizedRepositoryIds.every(positive) ||
      new Set(authorizedRepositoryIds).size !== authorizedRepositoryIds.length)
    return 'INVALID_AUTHORIZATION_SCOPE';
  return authorizedRepositoryIds.includes(repositoryId) ? null : 'UNAUTHORIZED_REPOSITORY';
}

export function resumeChiefOfStaffSession(input) {
  const fail = (reason, requests = []) => Object.freeze({
    shadow: true,
    accepted: false,
    reason,
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    hostedPersistenceVerified: false,
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze(requests)
  });

  if (!shape(input, ['repositoryId', 'repository', 'authorizedRepositoryIds', 'headSha', 'nowMs',
    'maxAgeMs', 'minSequence', 'minGeneration', 'handoff', 'observations', 'nonAuthoritativeHints']) ||
      !positive(input.repositoryId) || !repoName(input.repository) || !sha(input.headSha, 40) ||
      !time(input.nowMs) || !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS ||
      !time(input.minSequence) || !time(input.minGeneration))
    return fail('INVALID_CONTEXT');

  const authError = validateRepositoryAuth(input.repositoryId, input.authorizedRepositoryIds);
  if (authError) return fail(authError);

  const {handoff, observations, nonAuthoritativeHints, repositoryId, repository, headSha, nowMs, maxAgeMs} = input;
  if (!shape(handoff, durableHandoffKeys) ||
      handoff.schemaVersion !== CHIEF_OF_STAFF_CONTRACT_VERSION ||
      !positive(handoff.repositoryId) || !repoName(handoff.repository) ||
      !sha(handoff.headSha, 40) || !positive(handoff.sequence) || !positive(handoff.generation) ||
      !time(handoff.createdAtMs) || !positive(handoff.maxAgeMs) || handoff.maxAgeMs > MAX_AGE_MS ||
      !sha(handoff.handoffDigest, 64) || !dense(nonAuthoritativeHints, 64))
    return fail('INVALID_HANDOFF');

  const writerError = validateWriter(handoff.writer);
  if (writerError) return fail(writerError);
  if (handoff.repositoryId !== repositoryId || handoff.repository !== repository)
    return fail('REPOSITORY_MISMATCH');
  if (handoff.sequence < input.minSequence || handoff.generation < input.minGeneration)
    return fail('STALE_HANDOFF_GENERATION', [
      decisionRequest('STALE_HANDOFF_GENERATION', repositoryId, handoff.sequence, headSha,
        'Re-read latest committed repository handoff before resuming')
    ]);

  const effectiveMaxAge = Math.min(maxAgeMs, handoff.maxAgeMs);
  if (handoff.headSha !== headSha || !fresh(handoff.createdAtMs, nowMs, effectiveMaxAge))
    return fail('STALE_HANDOFF', [
      decisionRequest('STALE_HANDOFF', repositoryId, handoff.sequence, headSha,
        'Rebuild handoff from fresh repository state at current head')
    ]);

  const validated = validateReferences(handoff.references);
  if (validated.reason) return fail(validated.reason);
  if (computeHandoffDigest(handoff) !== handoff.handoffDigest)
    return fail('HANDOFF_INTEGRITY_MISMATCH', [
      decisionRequest('HANDOFF_INTEGRITY_MISMATCH', repositoryId, handoff.sequence, headSha,
        'Discard tampered handoff and reconstruct from authoritative GitHub records')
    ]);

  const ignoredHints = [];
  for (const hint of nonAuthoritativeHints) {
    if (!shape(hint, hintKeys) || !hintSources.has(hint.source) || !kinds.has(hint.kind) ||
        !positive(hint.id) || typeof hint.claimsApproval !== 'boolean' ||
        typeof hint.claimsCompletion !== 'boolean')
      return fail('INVALID_HINT');
    if (hint.claimsApproval || hint.claimsCompletion)
      return fail('UNTRUSTED_HINT_AUTHORITY_FORBIDDEN', [
        decisionRequest('UNTRUSTED_HINT_AUTHORITY_FORBIDDEN', repositoryId, hint.id, headSha,
          'Reject session summary or Copilot Memory claim and verify authoritative GitHub records')
      ]);
    ignoredHints.push(Object.freeze({source: hint.source, kind: hint.kind, id: hint.id, authoritative: false}));
  }

  const reconciled = reconcileObservations(
    validated.references, observations, repositoryId, handoff.createdAtMs, nowMs, effectiveMaxAge
  );
  if (reconciled.reason) {
    return fail(reconciled.reason, [
      decisionRequest(reconciled.reason, repositoryId, handoff.sequence, headSha,
        'Inspect authoritative GitHub issues, PRs, and repository records before continuing')
    ]);
  }

  const byKind = {};
  for (const k of kinds) byKind[k] = [];
  for (const item of reconciled.references) byKind[item.kind].push(item);
  const grouped = Object.freeze(Object.fromEntries(
    Object.entries(byKind).map(([k, list]) => [k, Object.freeze(list)])
  ));

  return Object.freeze({
    shadow: true,
    accepted: true,
    reason: 'SYNTHETIC_RESUME_VERIFIED',
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    digestAuthenticatesWriter: false,
    hostedPersistenceVerified: false,
    repositoryId,
    repository,
    headSha,
    sequence: handoff.sequence,
    generation: handoff.generation,
    references: reconciled.references,
    reconstructedByKind: grouped,
    nonAuthoritativeHintsIgnored: Object.freeze(ignoredHints),
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze([])
  });
}

function evaluateBudget(budget, nowMs, maxAgeMs) {
  if (!shape(budget, budgetKeys)) return {reason: 'BUDGET_UNKNOWN'};
  if (budget.overageDisabled !== true) return {reason: 'OVERAGE_ENABLED'};
  if (budget.includedOnly !== true || budget.authorityVerified !== true || budget.hardStopEnforced !== true)
    return {reason: 'BUDGET_UNKNOWN'};
  if (!Number.isSafeInteger(budget.paidUsageMicros) || budget.paidUsageMicros !== 0)
    return {reason: 'PAID_USAGE_NONZERO'};
  if (!fresh(budget.observedAtMs, nowMs, maxAgeMs)) return {reason: 'STALE_BUDGET'};
  const {remaining, reserved, active, maxActive, unitsPerRun} = budget;
  if (![remaining, reserved, active, maxActive, unitsPerRun].every(time) ||
      unitsPerRun === 0 || maxActive === 0 || active > maxActive || reserved > remaining)
    return {reason: 'INVALID_BUDGET'};
  return {
    available: Math.min(maxActive - active, Math.floor((remaining - reserved) / unitsPerRun))
  };
}

function checkAcyclic(items) {
  const byId = new Map(items.map(item => [item.id, item]));
  if (byId.size !== items.length) return 'DUPLICATE_WORK_ITEM';
  for (const item of items) {
    if (item.dependencies.some(dep => !byId.has(dep))) return 'DEPENDENCY_UNKNOWN';
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = id => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    if (!byId.get(id).dependencies.every(visit)) return false;
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  return items.every(item => visit(item.id)) ? null : 'DEPENDENCY_CYCLE';
}

export function coordinateChiefOfStaff(input) {
  const fail = (reason, requests = []) => Object.freeze({
    shadow: true,
    accepted: false,
    reason,
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    scheduled: Object.freeze([]),
    blockedItems: Object.freeze([]),
    expiredClaims: Object.freeze([]),
    deduplicatedDeliveryIds: Object.freeze([]),
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze(requests)
  });

  if (!shape(input, ['repositoryId', 'repository', 'authorizedRepositoryIds', 'headSha', 'nowMs',
    'maxAgeMs', 'policy', 'deliveries', 'seenDeliveries', 'claimInventory',
    'issueClaimObservations', 'approvals', 'workItems']) ||
      !positive(input.repositoryId) || !repoName(input.repository) || !sha(input.headSha, 40) ||
      !time(input.nowMs) || !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS ||
      !dense(input.deliveries, 128) || !dense(input.seenDeliveries, 250) ||
      !dense(input.issueClaimObservations, MAX_ISSUE_CLAIM_OBSERVATIONS) ||
      !dense(input.approvals, 128) || !dense(input.workItems, 128))
    return fail('INVALID_CONTEXT');

  const authError = validateRepositoryAuth(input.repositoryId, input.authorizedRepositoryIds);
  if (authError) return fail(authError);

  const {repositoryId, repository, headSha, nowMs, maxAgeMs, policy} = input;
  const hasProtectedPaths = shape(policy, policyWithProtectedKeys);
  if ((!hasProtectedPaths && !shape(policy, policyKeys)) || typeof policy.enabled !== 'boolean' ||
      typeof policy.stop !== 'boolean' || !positive(policy.maxConcurrentItems) ||
      policy.maxConcurrentItems > 16 || !positive(policy.maxExecutionMs) ||
      policy.maxExecutionMs > MAX_EXECUTION_MS || policy.requireIndependentReview !== true ||
      !dense(policy.allowedApprovers, 32) || policy.allowedApprovers.length === 0 ||
      !policy.allowedApprovers.every(login) ||
      new Set(policy.allowedApprovers.map(user => user.toLowerCase())).size !== policy.allowedApprovers.length ||
      (hasProtectedPaths && !optionalPathSet(policy.protectedPaths)))
    return fail('INVALID_POLICY');
  const repoProtectedPaths = hasProtectedPaths
    ? policy.protectedPaths.map(normalizeProtectedPath)
    : [];

  if (policy.enabled !== true || policy.stop !== false)
    return fail('STOPPED', [
      decisionRequest('STOPPED', repositoryId, 0, headSha, 'Coordinator is disabled or stopped by policy')
    ]);

  const budgetCheck = evaluateBudget(policy.budget, nowMs, maxAgeMs);
  if (budgetCheck.reason)
    return fail(budgetCheck.reason, [
      decisionRequest(budgetCheck.reason, repositoryId, 0, headSha,
        'Verify included-only $0 overage budget hard-stop before coordinating work')
    ]);

  const {claimInventory} = input;
  if (!shape(claimInventory, claimInventoryKeys) || !positive(claimInventory.repositoryId) ||
      claimInventory.ref !== 'refs/heads/work-queue' || !sha(claimInventory.refOid, 40) ||
      claimInventory.refOid === '0'.repeat(40) || !time(claimInventory.observedAtMs) ||
      claimInventory.complete !== true)
    return fail('CLAIM_INVENTORY_UNVERIFIED');
  if (claimInventory.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
  const claimMaxAge = Math.min(maxAgeMs, MAX_CLAIM_EVIDENCE_AGE_MS);
  if (!fresh(claimInventory.observedAtMs, nowMs, claimMaxAge))
    return fail('STALE_CLAIM_INVENTORY');
  const queueState = snapshotWorkQueueState(claimInventory.state);
  if (queueState === null) return fail('CLAIM_INVENTORY_UNVERIFIED');
  if (queueState.nextGeneration === Number.MAX_SAFE_INTEGER)
    return fail('CLAIM_GENERATION_EXHAUSTED');

  const issueClaimChecks = new Map();
  for (const observation of input.issueClaimObservations) {
    if (!shape(observation, issueClaimObservationKeys) || !positive(observation.repositoryId) ||
        !time(observation.observedAtMs) || observation.complete !== true)
      return fail('ISSUE_CLAIM_EVIDENCE_UNVERIFIED');
    if (observation.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    if (!fresh(observation.observedAtMs, nowMs, claimMaxAge) ||
        observation.observedAtMs < claimInventory.observedAtMs)
      return fail('STALE_ISSUE_CLAIM_EVIDENCE');
    const check = evaluateGitHubIssueSignals(observation.issue);
    if (check.reason === 'INVALID_ISSUE_CLAIM_STATE') return fail(check.reason);
    const issueNumber = observation.issue.number;
    if (issueClaimChecks.has(issueNumber)) return fail('DUPLICATE_ISSUE_CLAIM_EVIDENCE');
    const nativeCheck = observation.issue.state === 'closed'
      ? evaluateGitHubIssueSignals({...observation.issue, state: 'open'})
      : check;
    issueClaimChecks.set(issueNumber, {check, nativeCheck, observedAtMs: observation.observedAtMs});
  }

  const seenDeliveries = new Map();
  for (const prior of input.seenDeliveries) {
    if (!shape(prior, seenDeliveryKeys) || !token(prior.deliveryId) || !positive(prior.repositoryId) ||
        !deliveryKinds.has(prior.kind) || !time(prior.subjectId) || !sha(prior.headSha, 40))
      return fail('INVALID_DELIVERY');
    if (prior.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    const priorKey = `${prior.repositoryId}:${prior.deliveryId}`;
    if (seenDeliveries.has(priorKey)) return fail('DUPLICATE_SEEN_DELIVERY');
    seenDeliveries.set(priorKey, prior);
  }

  const deduplicatedDeliveryIds = [];
  for (const delivery of input.deliveries) {
    if (!shape(delivery, deliveryKeys) || !token(delivery.deliveryId) || !positive(delivery.repositoryId) ||
        !deliveryKinds.has(delivery.kind) || !time(delivery.subjectId) || !sha(delivery.headSha, 40) ||
        !time(delivery.receivedAtMs))
      return fail('INVALID_DELIVERY');
    if (delivery.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    if (!fresh(delivery.receivedAtMs, nowMs, maxAgeMs)) return fail('STALE_DELIVERY');
    const dKey = `${delivery.repositoryId}:${delivery.deliveryId}`;
    const prior = seenDeliveries.get(dKey);
    if (prior) {
      if (prior.kind !== delivery.kind || prior.subjectId !== delivery.subjectId ||
          prior.headSha !== delivery.headSha)
        return fail('DELIVERY_CONFLICT', [
          decisionRequest('DELIVERY_CONFLICT', repositoryId, delivery.subjectId, headSha,
            'Inspect conflicting duplicate webhook delivery payload')
        ]);
      deduplicatedDeliveryIds.push(delivery.deliveryId);
      continue;
    }
    seenDeliveries.set(dKey, delivery);
  }

  const activeLanes = new Set();
  const activeOwnedPaths = [];
  const activeIssueClaims = new Map();
  const activeClaimByIssue = new Map();
  const terminalIssues = new Set();
  const latestGenerationByIssue = new Map();
  const expiredClaims = [];
  let activeReservationCount = 0;
  for (const archived of queueState.archivedTerminal ?? []) {
    if (!archived.workId.startsWith(`${repositoryId}:`)) return fail('REPOSITORY_MISMATCH');
    const parsed = parseQueueWorkId(archived.workId, repositoryId);
    if (!parsed) return fail('INVALID_CLAIM_INVENTORY');
    if (parsed.targetType === 'issue') terminalIssues.add(parsed.number);
  }
  for (const receipt of queueState.recoveryReceipts) {
    if (receipt.repositoryId !== repositoryId ||
        !receipt.workId.startsWith(`${repositoryId}:`)) return fail('REPOSITORY_MISMATCH');
    const parsed = parseQueueWorkId(receipt.workId, repositoryId);
    if (!parsed || parsed.targetType !== receipt.targetType ||
        receipt.reclaimedAtMs > claimInventory.observedAtMs) return fail('INVALID_CLAIM_INVENTORY');
  }
  for (const claim of queueState.entries) {
    if (claim.repositoryId !== repositoryId ||
        claim.repository.toLowerCase() !== repository.toLowerCase()) return fail('REPOSITORY_MISMATCH');
    if (claim.claimedAtMs > claimInventory.observedAtMs ||
        claim.leaseExpiresAtMs < claim.claimedAtMs) return fail('INVALID_CLAIM_INVENTORY');
    const isIssue = claim.targetType === 'issue';
    const observation = isIssue ? issueClaimChecks.get(claim.issueNumber) : undefined;
    if (isIssue) {
      latestGenerationByIssue.set(claim.issueNumber, claim.generation);
      if (terminalClaimStatuses.has(claim.status)) terminalIssues.add(claim.issueNumber);
    }
    const nativeClaim = observation !== undefined && !observation.nativeCheck.ok;
    const missingNativeEvidence = isIssue && observation === undefined;
    const leaseActive = claim.status === 'leased' && claim.leaseExpiresAtMs > nowMs;
    if (claim.status === 'leased' && claim.leaseExpiresAtMs <= nowMs) {
      expiredClaims.push(Object.freeze({
        workId: claim.workId,
        targetType: claim.targetType,
        issueNumber: claim.issueNumber,
        pullNumber: claim.pullNumber,
        lane: claim.lane,
        expiredGeneration: claim.generation,
        minimumNextGeneration: queueState.nextGeneration
      }));
    }
    if (leaseActive || nativeClaim || missingNativeEvidence) {
      if (activeLanes.has(claim.lane)) return fail('DUPLICATE_ACTIVE_LANE_CLAIM');
      if (claim.ownedPaths.some(p => activeOwnedPaths.some(existing => overlaps(p, existing))))
        return fail('ACTIVE_OWNERSHIP_OVERLAP');
      activeLanes.add(claim.lane);
      activeOwnedPaths.push(...claim.ownedPaths);
      activeReservationCount++;
      if (isIssue) {
        activeIssueClaims.set(claim.issueNumber, leaseActive ? 'CLAIM_HELD' :
          missingNativeEvidence ? 'ISSUE_CLAIM_EVIDENCE_MISSING' : 'NATIVE_CLAIM_ACTIVE');
        if (leaseActive)
          activeClaimByIssue.set(claim.issueNumber, {
            lane: claim.lane, ownedPaths: claim.ownedPaths, generation: claim.generation
          });
      }
    }
  }

  const allowedApprovers = new Set(policy.allowedApprovers.map(user => user.toLowerCase()));
  const seenApproved = new Map();
  const validApprovals = new Map();
  const revokedApprovals = new Set();
  for (const approval of input.approvals) {
    if (!shape(approval, approvalKeys) || !token(approval.approvalId) ||
        !positive(approval.repositoryId) || !approvalActions.has(approval.action) ||
        !positive(approval.subjectId) || !sha(approval.headSha, 40) || !login(approval.approver) ||
        typeof approval.actorType !== 'string' || !login(approval.authorLogin) ||
        !approvalStates.has(approval.state) || !time(approval.approvedAtMs))
      return fail('INVALID_APPROVAL');
    if (approval.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    if (approval.approvedAtMs > nowMs) return fail('FUTURE_APPROVAL_TIMESTAMP');
    if (approval.actorType !== 'human') return fail('NON_HUMAN_APPROVAL_FORBIDDEN');
    if (!allowedApprovers.has(approval.approver.toLowerCase())) return fail('UNAUTHORIZED_APPROVER');
    if (approval.approver.toLowerCase() === approval.authorLogin.toLowerCase())
      return fail('SELF_APPROVAL_FORBIDDEN');
    const aKey = `${approval.action}:${approval.subjectId}`;
    if (approval.state === 'revoked') {
      revokedApprovals.add(aKey);
      validApprovals.delete(aKey);
      continue;
    }
    if (approval.state === 'approved') {
      const prior = seenApproved.get(aKey);
      if (prior) {
        if (prior.headSha !== approval.headSha ||
            prior.approver.toLowerCase() !== approval.approver.toLowerCase() ||
            prior.authorLogin.toLowerCase() !== approval.authorLogin.toLowerCase())
          return fail('CONFLICTING_APPROVAL');
      } else {
        seenApproved.set(aKey, approval);
        if (!revokedApprovals.has(aKey)) {
          validApprovals.set(aKey, {
            approvalId: approval.approvalId,
            action: approval.action,
            subjectId: approval.subjectId,
            headSha: approval.headSha,
            approver: approval.approver,
            authorLogin: approval.authorLogin
          });
        }
      }
    }
  }

  const workItemsByIssue = new Map();
  for (const item of input.workItems) {
    if (!shape(item, workItemKeys) || !positive(item.id) || !positive(item.issueNumber) ||
        !laneId(item.lane) || !pathSet(item.ownedPaths) ||
        !Number.isSafeInteger(item.priority) || item.priority < 0 || item.priority > 100 ||
        !workStates.has(item.state) || !dense(item.dependencies, 32) ||
        !item.dependencies.every(positive) || new Set(item.dependencies).size !== item.dependencies.length ||
        typeof item.requiresOwnerApproval !== 'boolean' || !reviewStates.has(item.reviewState) ||
        (item.expectedPrHeadSha !== null && !sha(item.expectedPrHeadSha, 40)) ||
        (item.prHeadSha !== null && !sha(item.prHeadSha, 40)) || !login(item.authorLogin) ||
        !time(item.expectedGeneration))
      return fail('INVALID_WORK_ITEM');
    if (workItemsByIssue.has(item.issueNumber)) return fail('DUPLICATE_WORK_ITEM');
    workItemsByIssue.set(item.issueNumber, item);
    if (item.state === 'accepted') {
      if (item.expectedPrHeadSha !== item.prHeadSha) {
        return fail('STALE_ACCEPTED_HEAD', [
          decisionRequest('STALE_ACCEPTED_HEAD', repositoryId, item.issueNumber,
            item.prHeadSha ?? headSha, 'Re-verify accepted work item on its current exact PR head')
        ]);
      }
      if (item.prHeadSha === null) {
        return fail('MISSING_ACCEPTED_HEAD', [
          decisionRequest('MISSING_ACCEPTED_HEAD', repositoryId, item.issueNumber,
            headSha, 'Provide verified exact PR head SHA for accepted work item')
        ]);
      }
    }
    if (policy.requireIndependentReview) {
      if (item.reviewState === 'self-reviewed' || item.reviewState === 'bypassed')
        return fail('REVIEW_BYPASS_FORBIDDEN');
      if (item.state === 'accepted' && item.reviewState !== 'independent-approved')
        return fail('UNREVIEWED_ACCEPTED_WORK');
    }
  }

  for (const approval of validApprovals.values()) {
    const matchedItem = approval.action === 'milestone-plan' ? null : workItemsByIssue.get(approval.subjectId);
    const expectedHead = matchedItem ? (matchedItem.prHeadSha ?? headSha) : headSha;
    if (approval.headSha !== expectedHead) return fail('STALE_APPROVAL_HEAD');
    if (!matchedItem) continue;
    if (approval.approver.toLowerCase() === matchedItem.authorLogin.toLowerCase())
      return fail('SELF_APPROVAL_FORBIDDEN');
    if (approval.authorLogin.toLowerCase() !== matchedItem.authorLogin.toLowerCase())
      return fail('APPROVAL_AUTHOR_MISMATCH');
  }

  const dagError = checkAcyclic(input.workItems);
  if (dagError) return fail(dagError);

  for (const item of input.workItems) {
    if (item.state !== 'active') continue;
    const claim = activeClaimByIssue.get(item.issueNumber);
    if (!claim) return fail('ACTIVE_WORK_MISSING_CLAIM');
    const claimPaths = new Set(claim.ownedPaths);
    if (claim.lane !== item.lane || claimPaths.size !== item.ownedPaths.length ||
        !item.ownedPaths.every(p => claimPaths.has(p)))
      return fail('ACTIVE_WORK_CLAIM_MISMATCH');
    if (item.expectedGeneration !== claim.generation) return fail('ACTIVE_WORK_STALE_GENERATION');
  }

  for (const item of input.workItems) {
    if (activeIssueClaims.has(item.issueNumber)) continue;
    const observation = issueClaimChecks.get(item.issueNumber);
    if ((!observation && item.state === 'accepted') || (observation && observation.nativeCheck.ok))
      continue;
    activeLanes.add(item.lane);
    activeOwnedPaths.push(...item.ownedPaths);
    activeReservationCount++;
  }

  const acceptedIds = new Set(input.workItems.filter(i => i.state === 'accepted').map(i => i.id));
  const candidates = [...input.workItems]
    .filter(item => item.state === 'ready')
    .sort((left, right) => left.priority - right.priority || left.issueNumber - right.issueNumber);

  const remainingPolicySlots = Math.max(0, policy.maxConcurrentItems - activeReservationCount);
  const capacity = Math.min(remainingPolicySlots, budgetCheck.available);
  const scheduled = [];
  const blockedItems = [];
  const decisionRequests = [];

  for (const item of input.workItems) {
    if (item.state === 'closed-unverified') {
      blockedItems.push(Object.freeze({
        id: item.id, issueNumber: item.issueNumber, reason: 'CLOSED_NOT_VERIFIED_ACCEPTED'
      }));
      decisionRequests.push(decisionRequest('CLOSED_NOT_VERIFIED_ACCEPTED', repositoryId,
        item.issueNumber, headSha, 'Verify exact-head acceptance rather than relying on issue closure'));
    }
  }

  for (const item of candidates) {
    const block = (reason, actionText, targetHead = headSha) => {
      blockedItems.push(Object.freeze({id: item.id, issueNumber: item.issueNumber, reason}));
      if (actionText) {
        decisionRequests.push(decisionRequest(reason, repositoryId, item.issueNumber, targetHead, actionText));
      }
    };

    if (terminalIssues.has(item.issueNumber)) {
      block('WORK_TERMINAL');
      continue;
    }
    const latestGen = latestGenerationByIssue.get(item.issueNumber) ?? 0;
    if (item.expectedGeneration !== latestGen) {
      block('STALE_GENERATION_FENCE', 'Re-read latest claim generation before scheduling');
      continue;
    }
    if (activeIssueClaims.has(item.issueNumber)) {
      block(activeIssueClaims.get(item.issueNumber));
      continue;
    }
    if (!item.dependencies.every(dep => acceptedIds.has(dep))) {
      block('DEPENDENCY_NOT_ACCEPTED');
      continue;
    }
    if (item.expectedPrHeadSha !== item.prHeadSha) {
      block('MOVED_PR_HEAD', 'Re-verify PR checks and review on current exact head', item.prHeadSha ?? headSha);
      continue;
    }
    const requiredActions = [];
    if (item.requiresOwnerApproval) requiredActions.push('coordinate-work');
    if (item.ownedPaths.some(path => isProtectedPath(path, repoProtectedPaths)))
      requiredActions.push('protected-path');
    const revokedAction = ['coordinate-work', 'protected-path'].find(
      action => revokedApprovals.has(`${action}:${item.issueNumber}`)
    );
    if (revokedAction) {
      block('APPROVAL_REVOKED', `Owner approval was revoked for ${revokedAction}`, item.prHeadSha ?? headSha);
      continue;
    }
    const missingAction = requiredActions.find(
      action => !validApprovals.has(`${action}:${item.issueNumber}`)
    );
    if (missingAction) {
      block('APPROVAL_REQUIRED', `Explicit human owner approval required for ${missingAction}`,
        item.prHeadSha ?? headSha);
      continue;
    }
    const issueClaim = issueClaimChecks.get(item.issueNumber);
    if (!issueClaim) {
      block('ISSUE_CLAIM_EVIDENCE_MISSING');
      continue;
    }
    if (!issueClaim.check.ok) {
      block(issueClaim.check.reason);
      continue;
    }
    if (activeLanes.has(item.lane)) {
      block('LANE_OCCUPIED');
      continue;
    }
    if (item.ownedPaths.some(p => activeOwnedPaths.some(existing => overlaps(p, existing)))) {
      block('OWNERSHIP_OVERLAP');
      continue;
    }
    if (scheduled.length >= capacity) {
      block('CAPACITY_BOUNDED');
      continue;
    }
    activeLanes.add(item.lane);
    activeOwnedPaths.push(...item.ownedPaths);
    scheduled.push(Object.freeze({
      id: item.id,
      issueNumber: item.issueNumber,
      lane: item.lane,
      priority: item.priority,
      ownedPaths: Object.freeze([...item.ownedPaths]),
      issueClaimObservedAtMs: issueClaim.observedAtMs,
      minimumNextGeneration: queueState.nextGeneration
    }));
  }

  return Object.freeze({
    shadow: true,
    accepted: true,
    reason: scheduled.length > 0 ? 'SHADOW_COORDINATION_PLAN' : 'SHADOW_NO_ELIGIBLE_WORK',
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    repositoryId,
    repository,
    headSha,
    workQueueRefOid: claimInventory.refOid,
    workQueueNextGeneration: queueState.nextGeneration,
    availableCapacity: capacity,
    scheduled: Object.freeze(scheduled),
    blockedItems: Object.freeze(blockedItems),
    expiredClaims: Object.freeze(expiredClaims),
    deduplicatedDeliveryIds: Object.freeze(deduplicatedDeliveryIds),
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze(decisionRequests)
  });
}

function evaluateLearningConsent(consent, repositoryId, headSha) {
  if (!shape(consent, learningConsentKeys) ||
      typeof consent.enabled !== 'boolean' ||
      typeof consent.explicitOwnerConsent !== 'boolean' ||
      typeof consent.separateFromDeliveryGo !== 'boolean' ||
      typeof consent.singleCommitRevocable !== 'boolean' ||
      typeof consent.sanitizedMetadataOnly !== 'boolean' ||
      typeof consent.includePrivateData !== 'boolean' ||
      typeof consent.transportVerified !== 'boolean')
    return {error: 'INVALID_LEARNING_CONSENT'};
  if (consent.includePrivateData !== false || consent.sanitizedMetadataOnly !== true)
    return {error: 'PRIVATE_DATA_EXPORT_FORBIDDEN'};
  if (consent.separateFromDeliveryGo !== true || consent.singleCommitRevocable !== true)
    return {error: 'INVALID_LEARNING_CONSENT'};
  if (consent.enabled && !consent.explicitOwnerConsent)
    return {error: 'LEARNING_CONSENT_REQUIRED'};
  if (consent.enabled && !consent.transportVerified) {
    return {
      status: 'blocked-pending-205',
      exportEnabled: false,
      request: decisionRequest('CROSS_REPO_LEARNING_PENDING_205', repositoryId, 0, headSha,
        'Keep cross-repository learning disabled until #205 verified transport and owner consent are complete')
    };
  }
  return {
    status: consent.enabled ? 'synthetic-consent-verified-shadow-only' : 'default-off',
    exportEnabled: false,
    request: null
  };
}

export function evaluateChiefOfStaffMilestones(input) {
  const fail = (reason, requests = []) => Object.freeze({
    shadow: true,
    accepted: false,
    reason,
    liveDispatch: false,
    liveMerge: false,
    mutatesMilestones: false,
    crossRepoExportEnabled: false,
    forecastLedgerAuthority: 'issue-211-open',
    calibrationStatus: 'uncalibrated-pending-211',
    milestones: Object.freeze([]),
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze(requests)
  });

  if (!shape(input, ['repositoryId', 'repository', 'authorizedRepositoryIds', 'headSha',
    'ownerAgreed', 'mutateMilestones', 'milestones', 'crossRepoLearning']) ||
      !positive(input.repositoryId) || !repoName(input.repository) || !sha(input.headSha, 40) ||
      typeof input.ownerAgreed !== 'boolean' || typeof input.mutateMilestones !== 'boolean' ||
      !dense(input.milestones, 64) || input.milestones.length === 0)
    return fail('INVALID_MILESTONE_INPUT');

  const authError = validateRepositoryAuth(input.repositoryId, input.authorizedRepositoryIds);
  if (authError) return fail(authError);
  if (input.mutateMilestones) return fail('UNAPPROVED_MILESTONE_MUTATION_FORBIDDEN');

  const {repositoryId, repository, headSha} = input;
  const learning = evaluateLearningConsent(input.crossRepoLearning, repositoryId, headSha);
  if (learning.error) return fail(learning.error);

  const seenMilestones = new Set();
  const seenIssues = new Set();
  for (const m of input.milestones) {
    if (!shape(m, milestoneKeys) || !positive(m.milestoneId) || !positive(m.repositoryId) ||
        !positive(m.priorityOrder) || !dense(m.dependsOnMilestones, 32) ||
        !m.dependsOnMilestones.every(positive) ||
        new Set(m.dependsOnMilestones).size !== m.dependsOnMilestones.length ||
        typeof m.valueOutcomePresent !== 'boolean' || !time(m.acceptanceCriteriaCount) ||
        !dense(m.issueNumbers, 128) || m.issueNumbers.length === 0 ||
        !m.issueNumbers.every(positive) || new Set(m.issueNumbers).size !== m.issueNumbers.length ||
        !nullableTime(m.ownerTargetMs) || !nullableTime(m.originalForecastMs) ||
        !nullableTime(m.revisedForecastMs) || !time(m.comparableSampleCount) ||
        !time(m.closedIssueCount) || !time(m.verifiedAcceptedIssueCount) ||
        !nullableTime(m.verifiedAcceptedMs))
      return fail('INVALID_MILESTONE_RECORD');
    if (m.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    if (seenMilestones.has(m.milestoneId)) return fail('DUPLICATE_MILESTONE');
    seenMilestones.add(m.milestoneId);
    if (!m.valueOutcomePresent || m.acceptanceCriteriaCount === 0)
      return fail('VALUE_OUTCOME_REQUIRED');
    for (const issueNumber of m.issueNumbers) {
      if (seenIssues.has(issueNumber)) return fail('DUPLICATE_MILESTONE_ISSUE');
      seenIssues.add(issueNumber);
    }
    if (m.closedIssueCount > m.issueNumbers.length ||
        m.verifiedAcceptedIssueCount > m.closedIssueCount)
      return fail('INCONSISTENT_ACCEPTANCE_COUNTS');
    if (m.verifiedAcceptedMs !== null && m.verifiedAcceptedIssueCount !== m.issueNumbers.length)
      return fail('UNVERIFIED_MILESTONE_COMPLETION');
    if (m.revisedForecastMs !== null && m.originalForecastMs === null)
      return fail('REVISED_WITHOUT_ORIGINAL_FORECAST');
    if (m.comparableSampleCount < EXPLORATORY_FORECAST_MIN_SAMPLES &&
        (m.originalForecastMs !== null || m.revisedForecastMs !== null))
      return fail('UNGROUNDED_FORECAST');
  }

  const byId = new Map(input.milestones.map(m => [m.milestoneId, m]));
  const visiting = new Set();
  const visited = new Set();
  const visit = id => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    const entry = byId.get(id);
    if (entry.dependsOnMilestones.some(dep => !byId.has(dep) || !visit(dep))) return false;
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  if (!input.milestones.every(m => visit(m.milestoneId))) return fail('INVALID_MILESTONE_DEPENDENCIES');

  const requests = [];
  if (!input.ownerAgreed) {
    requests.push(decisionRequest('MILESTONE_OWNER_AGREEMENT_REQUIRED', repositoryId, 0, headSha,
      'Obtain explicit owner agreement on value milestone ordering and acceptance criteria'));
  }
  if (learning.request) requests.push(learning.request);

  const ordered = [...input.milestones]
    .sort((left, right) => left.priorityOrder - right.priorityOrder || left.milestoneId - right.milestoneId)
    .map(m => {
      const total = m.issueNumbers.length;
      const verifiedComplete = m.verifiedAcceptedIssueCount === total && m.verifiedAcceptedMs !== null;
      const closedPending = m.closedIssueCount === total && !verifiedComplete;
      const status = verifiedComplete ? 'verified-accepted' :
        (closedPending ? 'closed-pending-verification' : 'in-progress');
      if (closedPending) {
        requests.push(decisionRequest('MILESTONE_CLOSURE_NOT_ACCEPTED', repositoryId, m.milestoneId, headSha,
          'Verify exact-head acceptance before marking milestone complete'));
      }
      return Object.freeze({
        milestoneId: m.milestoneId,
        priorityOrder: m.priorityOrder,
        status,
        ownerTargetMs: m.ownerTargetMs,
        originalForecastMs: m.originalForecastMs,
        revisedForecastMs: m.revisedForecastMs,
        verifiedAcceptedMs: m.verifiedAcceptedMs,
        originalForecastDriftMs: verifiedComplete && m.originalForecastMs !== null
          ? m.verifiedAcceptedMs - m.originalForecastMs : null,
        revisedForecastDriftMs: verifiedComplete && m.revisedForecastMs !== null
          ? m.verifiedAcceptedMs - m.revisedForecastMs : null,
        targetVarianceMs: verifiedComplete && m.ownerTargetMs !== null
          ? m.verifiedAcceptedMs - m.ownerTargetMs : null,
        forecastReliability: 'uncalibrated-pending-211'
      });
    });

  return Object.freeze({
    shadow: true,
    accepted: true,
    reason: input.ownerAgreed ? 'SHADOW_MILESTONE_PLAN_VERIFIED' : 'SHADOW_MILESTONE_AWAITING_OWNER',
    liveDispatch: false,
    liveMerge: false,
    mutatesMilestones: false,
    crossRepoExportEnabled: false,
    crossRepoLearningStatus: learning.status,
    repositoryId,
    repository,
    headSha,
    forecastLedgerAuthority: 'issue-211-open',
    calibrationStatus: 'uncalibrated-pending-211',
    milestones: Object.freeze(ordered),
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze(requests)
  });
}
