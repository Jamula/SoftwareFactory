import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {PROTECTED_CONTROL_PLANE_PREFIXES} from '../engineering-factory/automode-enqueuer.mjs';
import {isValidWorkQueueLeaseEntry} from './work-queue-cas.mjs';

export const CHIEF_OF_STAFF_CONTRACT_VERSION = 1;
export const EXPLORATORY_FORECAST_MIN_SAMPLES = 5;
export const HOSTED_PERSISTENCE_PROOF_SCOPE = 'synthetic-two-run-reconstruction-recovery';
export const CHIEF_OF_STAFF_HOSTED_BLOCKERS = Object.freeze([
  'SUPPORTED_HOSTED_EXECUTION_UNVERIFIED',
  'DURABLE_CAS_WRITER_UNVERIFIED',
  'OWNER_LIVE_ACTIVATION_REQUIRED',
  'FORECAST_HISTORY_PENDING_211',
  'CROSS_REPO_LEARNING_PENDING_205'
]);

const MAX_AGE_MS = 86400000;
const MAX_EXECUTION_MS = 10800000;
const kinds = new Set(['priority', 'milestone', 'ownership', 'dependency', 'blocker',
  'decision', 'evidence', 'approval']);
const sources = new Set(['issue', 'pull', 'milestone', 'repository']);
const trustedWriterSources = new Set(['trusted-default-branch-workflow']);
const trustedActorTypes = new Set(['github-actions', 'owner-approved-bot']);
const hintSources = new Set(['session-summary', 'copilot-memory']);
const deliveryKinds = new Set(['issue', 'pull', 'review', 'check', 'main', 'manual']);
const claimStatuses = new Set(['leased', 'requeued', 'completed', 'cancelled', 'exhausted']);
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
const claimKeys = [
  'workId', 'repositoryId', 'issueNumber', 'lane', 'ownedPaths', 'workerId',
  'generation', 'leaseExpiresAtMs', 'status', 'githubAssigned', 'hasClaimLabel', 'activeLinkedPr'
];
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
const hostedRunKeys = [
  'evidenceSource', 'repositoryId', 'repository', 'host', 'workflowPath',
  'workflowRunId', 'runAttempt', 'sourceRef', 'headSha', 'actorType', 'conclusion',
  'startedAtMs', 'completedAtMs'
];
const hostedResumeRunKeys = [
  ...hostedRunKeys, 'fetchedRecordOid', 'fetchedAtMs'
];
const hostedStoreKeys = [
  'evidenceSource', 'repositoryId', 'repository', 'ref', 'rulesetId',
  'protected', 'nonForceCasVerified', 'retentionDays', 'leastPrivilegeVerified',
  'preWriteOid', 'postWriteOid'
];
const hostedRecordKeys = [
  'evidenceSource', 'repositoryId', 'repository', 'ref', 'objectId',
  'committedAtMs', 'handoff'
];
const hostedOutcomeKeys = [
  'liveDispatchOccurred', 'liveMergeOccurred', 'credentialsProvisioned',
  'telemetryExportOccurred', 'paidUsageMicros'
];
const hostedControlPlaneKeys = [
  'evidenceSource', 'repositoryId', 'repository', 'defaultBranchRef', 'headSha',
  'observedAtMs', 'ref', 'refPresent', 'refOid', 'rulesetId', 'protected',
  'nonForceCasVerified', 'retentionDays', 'writerSource', 'writerId', 'writerRef',
  'writerCapabilities', 'leastPrivilegeVerified',
  'githubHostedExecutionVerified', 'persistEnabled', 'brokerConfigured',
  'stopVerified', 'rollbackVerified'
];
const hostedOwnerApprovalKeys = [
  'evidenceSource', 'repositoryId', 'repository', 'approvalId', 'scope',
  'headSha', 'approved', 'revoked', 'approver', 'actorType', 'approvedAtMs',
  'requester', 'writerId', 'writerRef', 'writerCapabilities'
];
const hostedPersistenceGateKeys = [
  'schemaVersion', 'repositoryId', 'repository', 'authorizedRepositoryIds',
  'defaultBranchRef', 'headSha', 'nowMs', 'maxAgeMs', 'controlPlane',
  'ownerApproval', 'budget'
];
const hostedQueueKeys = [
  'evidenceSource', 'repositoryId', 'repository', 'ref', 'refOid', 'observedAtMs', 'state'
];
const hostedQueueStateKeys = ['schemaVersion', 'protocol', 'sequence', 'nextGeneration', 'entries', 'recoveryReceipts'];
const hostedQueueReceiptKeys = [
  'workId', 'repositoryId', 'targetType', 'runState', 'conclusion', 'previousRunId', 'previousRunAttempt',
  'previousGeneration', 'reclaimedGeneration', 'attempts', 'maxAttempts', 'outcome', 'reclaimedAtMs'
];
const hostedQueueRunStates = new Set(['launch_failed', 'worker_terminated', 'run_terminal', 'run_missing', 'lease_expired']);
const hostedQueueConclusions = new Set([
  'success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure'
]);
const hostedQueueDecisions = new Map([
  ['ACTIVE_WORK_QUEUE_ENTRY', 'Owner must stop or settle the active work-queue lease before hosted proof entry'],
  ['EXPIRED_UNRECOVERED_WORK_QUEUE_ENTRY', 'Owner must reconcile the expired work-queue lease before hosted proof entry'],
  ['TERMINAL_WORK_QUEUE_ENTRY', 'Owner must resolve terminal work-queue evidence before hosted proof entry'],
  ['HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED', 'Owner must obtain a separately reviewed producer/evaluator transition contract before hosted proof entry']
]);
const hostedProofKeys = [
  'schemaVersion', 'repositoryId', 'repository', 'authorizedRepositoryIds',
  'defaultBranchRef', 'headSha', 'nowMs', 'maxAgeMs', 'minSequence', 'minGeneration',
  'writeRun', 'resumeRun', 'store', 'record', 'observations', 'nonAuthoritativeHints', 'outcomes'
];
const recoveryRunKeys = [
  'workflowRunId', 'runAttempt', 'repositoryId', 'repository', 'workerId', 'workId',
  'idempotencyKey', 'leaseGeneration', 'leaseAcquiredAtMs', 'leaseExpiresAtMs',
  'transition', 'transitionAtMs', 'stopRequested', 'casUpdate', 'forceUpdate'
];

const positive = value => Number.isSafeInteger(value) && value > 0;
const time = value => Number.isSafeInteger(value) && value >= 0;
const nullableTime = value => value === null || time(value);
const sha = (value, length) => typeof value === 'string' &&
  (length === 40 ? /^[a-f0-9]{40}$/ : /^[a-f0-9]{64}$/).test(value);
const objectId = value => sha(value, 40) && value !== '0'.repeat(40);
const token = (value, max = 80) => typeof value === 'string' && value.length > 0 &&
  value.length <= max && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
const login = value => typeof value === 'string' && !value.includes('..') &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}(?:\[bot\])?$/.test(value);
const botLogin = value => /\[bot\]$|^(?:github-actions|copilot-swe-agent|copilot-pull-request-reviewer|anthropic-code-agent|openai-code-agent|chatgpt-codex-connector)$/i.test(value);
const writerId = value => token(value) || login(value);
const laneId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const repoName = value => typeof value === 'string' && value.length <= 200 &&
  !value.includes('..') && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);
const validPath = value => typeof value === 'string' && value.length > 0 && value.length <= 200 &&
  !value.startsWith('/') && !value.includes('\\') && !value.includes(':') &&
  /^[A-Za-z0-9._/-]+$/.test(value) &&
  !value.split('/').some(part => part.length === 0 || part === '.' || part === '..');
const validWorkflowPath = value => {
  const prefix = '.github/workflows/';
  if (typeof value !== 'string' || value.length > 200 || !value.startsWith(prefix))
    return false;
  const filename = value.slice(prefix.length);
  return filename.length > 0 && !/[\/\\\p{Cc}]/u.test(filename) &&
    /\.(?:yml|yaml)$/.test(filename);
};
const gitRef = value => {
  if (typeof value !== 'string' || value.length > 200 ||
      !/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) || value.includes('..'))
    return false;
  return value.slice('refs/heads/'.length).split('/').every(part =>
    part.length > 0 && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')
  );
};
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
const optionalShape = (value, keys, optional = []) => {
  if (value === null || typeof value !== 'object' || types.isProxy(value) ||
      Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Reflect.ownKeys(value).every(key => typeof key === 'string' &&
    (keys.includes(key) || optional.includes(key))) && keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
    }) && optional.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return !descriptor || (descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
    });
};
const optionalValue = (value, key) => Object.getOwnPropertyDescriptor(value, key)?.value;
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
const withinUpperTimeBound = (at, bound) => bound % 1000 === 0
  ? Math.floor(at / 1000) <= bound / 1000
  : at <= bound;
const denied = reason => Object.freeze({shadow: true, accepted: false, reason,
  liveDispatch: false, liveMerge: false});
const decisionRequest = (code, repositoryId, subjectId, headSha, actionRequired) => Object.freeze({
  code, repositoryId, subjectId, headSha, actionRequired
});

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
      !positive(input.repositoryId) || !objectId(input.headSha) || !time(input.nowMs) ||
      !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS)
    return denied('INVALID_CONTEXT');
  const {handoff, observations, repositoryId, headSha, nowMs, maxAgeMs} = input;
  if (!shape(handoff, ['schemaVersion', 'repositoryId', 'headSha', 'createdAtMs', 'references']) ||
      handoff.schemaVersion !== CHIEF_OF_STAFF_CONTRACT_VERSION || !positive(handoff.repositoryId) ||
      !objectId(handoff.headSha) || !time(handoff.createdAtMs) || !dense(handoff.references) ||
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
      !positive(input.repositoryId) || !repoName(input.repository) || !objectId(input.headSha) ||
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
      !positive(input.repositoryId) || !repoName(input.repository) || !objectId(input.headSha) ||
      !time(input.nowMs) || !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS ||
      !time(input.minSequence) || !time(input.minGeneration))
    return fail('INVALID_CONTEXT');

  const authError = validateRepositoryAuth(input.repositoryId, input.authorizedRepositoryIds);
  if (authError) return fail(authError);

  const {handoff, observations, nonAuthoritativeHints, repositoryId, repository, headSha, nowMs, maxAgeMs} = input;
  if (!shape(handoff, durableHandoffKeys) ||
      handoff.schemaVersion !== CHIEF_OF_STAFF_CONTRACT_VERSION ||
      !positive(handoff.repositoryId) || !repoName(handoff.repository) ||
      !objectId(handoff.headSha) || !positive(handoff.sequence) || !positive(handoff.generation) ||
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

function validateHostedRun(run, resume, nowMs, maxAgeMs) {
  const keys = resume ? hostedResumeRunKeys : hostedRunKeys;
  if (!shape(run, keys) || run.evidenceSource !== 'github-actions-run' ||
      !positive(run.repositoryId) || !repoName(run.repository) ||
      run.host !== 'github-hosted' || !validWorkflowPath(run.workflowPath) ||
      !positive(run.workflowRunId) ||
      !positive(run.runAttempt) || !gitRef(run.sourceRef) || !objectId(run.headSha) ||
      !trustedActorTypes.has(run.actorType) || run.conclusion !== 'success' ||
      !time(run.startedAtMs) || !time(run.completedAtMs) ||
      run.startedAtMs > run.completedAtMs ||
      (resume && (!objectId(run.fetchedRecordOid) || !time(run.fetchedAtMs))))
    return 'INVALID_HOSTED_RUN';
  if (!fresh(run.completedAtMs, nowMs, maxAgeMs) ||
      (resume && (!fresh(run.fetchedAtMs, nowMs, maxAgeMs) ||
        run.fetchedAtMs < run.startedAtMs || run.fetchedAtMs > run.completedAtMs)))
    return 'STALE_HOSTED_RUN';
  return null;
}

export function hostedPersistenceDenied(reason) {
  return Object.freeze({
    shadow: true,
    accepted: false,
    ready: false,
    reason,
    liveActivation: false,
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    hostedPersistenceVerified: false,
    independentGitHubAttestationRequired: true,
    ownerDecisionRequests: Object.freeze([])
  });
}

function hostedWriterShape(writer) {
  return (writer.writerId === null || writerId(writer.writerId)) &&
    (writer.writerRef === null || gitRef(writer.writerRef)) &&
    dense(writer.writerCapabilities, 2) &&
    writer.writerCapabilities.every(cap => cap === 'read' || cap === 'write-non-force') &&
    new Set(writer.writerCapabilities).size === writer.writerCapabilities.length;
}

function hostedWriterMatches(control, approval) {
  return control.writerId === approval.writerId && control.writerRef === approval.writerRef &&
    control.writerCapabilities.length === approval.writerCapabilities.length &&
    control.writerCapabilities.every(cap => approval.writerCapabilities.includes(cap));
}

function hostedQueueWorkId(workId, repositoryId) {
  const parts = workId.split(':');
  if (!/^[1-9][0-9]*$/.test(parts[0]) || !positive(Number(parts[0])) ||
      (repositoryId !== undefined && parts[0] !== String(repositoryId)) || !positive(Number(parts[2])) ||
      !/^[1-9][0-9]*$/.test(parts[2])) return null;
  if (parts[1] === 'issue' && parts.length === 3) return 'issue';
  if (parts[1] === 'pr' && parts.length === 4 && sha(parts[3], 40)) return 'pull_request';
  return null;
}

function hostedQueueReceipt(receipt) {
  return shape(receipt, hostedQueueReceiptKeys) && token(receipt.workId, 160) &&
    positive(receipt.repositoryId) && ['issue', 'pull_request'].includes(receipt.targetType) &&
    hostedQueueWorkId(receipt.workId) === receipt.targetType &&
    hostedQueueRunStates.has(receipt.runState) &&
    (receipt.runState === 'run_terminal'
      ? hostedQueueConclusions.has(receipt.conclusion) : receipt.conclusion === null) &&
    positive(receipt.previousRunId) && positive(receipt.previousRunAttempt) &&
    positive(receipt.previousGeneration) && positive(receipt.reclaimedGeneration) &&
    receipt.reclaimedGeneration > receipt.previousGeneration && positive(receipt.attempts) &&
    receipt.previousGeneration >= receipt.attempts && receipt.reclaimedGeneration >= receipt.attempts + 1 &&
    positive(receipt.maxAttempts) && receipt.maxAttempts <= 5 &&
    ['requeued', 'exhausted', 'completed'].includes(receipt.outcome) &&
    ((receipt.outcome === 'completed') ===
      (receipt.runState === 'run_terminal' && receipt.conclusion === 'success')) &&
    (receipt.outcome !== 'requeued' || receipt.attempts < receipt.maxAttempts) &&
    (receipt.outcome !== 'exhausted' || receipt.attempts >= receipt.maxAttempts) && time(receipt.reclaimedAtMs);
}

const authorizedBotPredecessor = value => value !== undefined && value.harness !== null &&
  typeof value.harness === 'string' && value.agentLogin === 'copilot-swe-agent[bot]';

function hostedQueueSequenceMinimum(entries, receipts, archived) {
  let claims = 0;
  let unreceipted = 0;
  const knownWork = new Set();
  const receiptWork = new Map();
  const claimCandidates = [];
  const missingEntries = [];
  const generations = new Set();
  const priorClaims = new Map();
  for (const receipt of receipts) {
    receiptWork.set(receipt.workId, Math.max(receiptWork.get(receipt.workId) ?? 0, receipt.attempts));
    const current = entries.find(entry => entry.workId === receipt.workId &&
      entry.generation === receipt.reclaimedGeneration);
    const botWork = entries.some(entry => entry.workId === receipt.workId && entry.attempts > 1 &&
      (entry.agentLogin === 'copilot-swe-agent[bot]' || authorizedBotPredecessor(entry.predecessorOwnership)));
    claimCandidates.push({workId: receipt.workId, generation: receipt.previousGeneration,
      claimedAtMs: current?.claimedAtMs, recoveredAtMs: receipt.reclaimedAtMs,
      predecessor: current?.predecessorOwnership, attempts: current?.attempts ?? receipt.attempts,
      externalGap: botWork && receipt.attempts === 1});
    generations.add(receipt.previousGeneration);
    generations.add(receipt.reclaimedGeneration);
  }
  for (const entry of entries) {
    claims += entry.attempts;
    knownWork.add(entry.workId);
    generations.add(entry.generation);
    const matching = receipts.find(receipt => receipt.workId === entry.workId &&
      receipt.reclaimedGeneration === entry.generation && receipt.outcome === entry.status);
    const currentClaim = matching?.previousGeneration ?? entry.generation;
    const prior = new Set(receipts.filter(receipt => receipt.workId === entry.workId &&
      receipt.previousGeneration < currentClaim).map(receipt => receipt.previousGeneration));
    if (entry.attempts > 1 && entry.predecessorOwnership?.generation < currentClaim) {
      const predecessor = entry.predecessorOwnership;
      const fence = receipts.find(receipt => receipt.workId === entry.workId &&
        receipt.reclaimedGeneration === predecessor.generation);
      generations.add(predecessor.generation);
      if (fence) {
        if (fence.previousGeneration < currentClaim) prior.add(fence.previousGeneration);
        if (authorizedBotPredecessor(predecessor))
          claimCandidates.push({workId: entry.workId, generation: fence.previousGeneration,
            recoveredAtMs: fence.reclaimedAtMs, externalGap: true});
      } else {
        prior.add(predecessor.generation);
        claimCandidates.push({workId: entry.workId, generation: predecessor.generation,
          recoveredAtMs: entry.claimedAtMs, externalGap: authorizedBotPredecessor(predecessor)});
      }
    }
    priorClaims.set(entry.workId, prior);
    if (!matching) {
      claimCandidates.push({workId: entry.workId, generation: entry.generation, claimedAtMs: entry.claimedAtMs,
        predecessor: entry.predecessorOwnership, attempts: entry.attempts});
      if (entry.status !== 'leased') missingEntries.push(entry);
    }
  }
  for (const item of archived) {
    claims += Math.max(1, receiptWork.get(item.workId) ?? 0);
    knownWork.add(item.workId);
    if (!receipts.some(receipt => receipt.workId === item.workId && receipt.outcome === item.status))
      unreceipted++;
  }
  for (const [workId, attempts] of receiptWork) {
    if (!knownWork.has(workId)) claims += attempts;
  }
  const ordered = [...receipts].sort((a, b) => a.reclaimedGeneration - b.reclaimedGeneration);
  const batches = [];
  for (const receipt of ordered) {
    const last = batches.at(-1);
    if (last && last.at(-1).reclaimedAtMs === receipt.reclaimedAtMs &&
        last.at(-1).reclaimedGeneration + 1 === receipt.reclaimedGeneration) return null;
    else batches.push([receipt]);
  }
  if (ordered.length === 250) {
    const boundary = ordered[0];
    if (missingEntries.some(entry => entry.generation < boundary.reclaimedGeneration &&
        entry.status !== 'cancelled')) return null;
  }
  unreceipted += missingEntries.length;
  // Claim-time expiry fences other work before allocating the new claim generation in the same CAS.
  const claimBatches = new Set();
  for (const candidate of claimCandidates) {
    const batch = batches.find(items => (items.at(-1).reclaimedGeneration + 1 === candidate.generation ||
        (candidate.externalGap === true && items.at(-1).reclaimedGeneration < candidate.generation &&
          ![...generations].some(generation => generation > items.at(-1).reclaimedGeneration &&
            generation < candidate.generation)) ||
        (authorizedBotPredecessor(candidate.predecessor) &&
          candidate.predecessor?.generation !== undefined &&
          (candidate.predecessor.reclaimedBotClaim === true || candidate.attempts > 1) &&
          candidate.predecessor.generation + 1 === candidate.generation &&
          candidate.predecessor.generation >= items.at(-1).reclaimedGeneration)) &&
      (candidate.claimedAtMs === undefined || items.at(-1).reclaimedAtMs === candidate.claimedAtMs) &&
      (candidate.recoveredAtMs === undefined || items.at(-1).reclaimedAtMs <= candidate.recoveredAtMs) &&
      items.every(receipt => receipt.workId !== candidate.workId && receipt.runState === 'lease_expired'));
    if (batch) {
      if (candidate.claimedAtMs === undefined) return null;
      claimBatches.add(batch);
    }
  }
  for (const entry of entries) if (entry.attempts > 1 &&
      (priorClaims.get(entry.workId)?.size ?? 0) < entry.attempts - 1) return null;
  return claims + unreceipted + batches.length - claimBatches.size;
}

function hostedQueueRenewalEvidence(entries) {
  return entries.filter(entry => entry.leaseExpiresAtMs > entry.claimedAtMs + entry.leaseTtlMs).length;
}

function hostedQueueRenewals(queue, entries, receipts, nowMs) {
  const top = Object.hasOwn(queue, 'renewalEvidence');
  const nested = queue.state !== null && Object.hasOwn(queue.state, 'renewalEvidence');
  if (top && nested) return null;
  if (!top && !nested) return {count: hostedQueueRenewalEvidence(entries), ambiguous: false};
  const evidence = top ? queue.renewalEvidence : queue.state.renewalEvidence;
  if (!dense(evidence, 250)) return null;
  const sequences = new Set();
  const counts = new Map();
  let ambiguous = false;
  const claimGenerations = new Map(entries.map(entry => {
    const matching = receipts.find(receipt => receipt.workId === entry.workId &&
      receipt.reclaimedGeneration === entry.generation);
    return [entry.workId, matching?.previousGeneration ?? entry.generation];
  }));
  const claimGeneration = entry => claimGenerations.get(entry.workId);
  for (const item of evidence) {
    if (!shape(item, ['workId', 'generation', 'sequence', 'renewedAtMs']) ||
        !token(item.workId, 160) || !positive(item.generation) || !positive(item.sequence) || item.sequence < 2 ||
        !time(item.renewedAtMs) || item.sequence > queue.state.sequence || item.renewedAtMs > nowMs ||
        item.renewedAtMs > queue.observedAtMs || sequences.has(item.sequence)) return null;
    const entry = entries.find(value => value.workId === item.workId);
    if (!entry) return null;
    const matching = receipts.find(receipt => receipt.workId === item.workId &&
      receipt.reclaimedGeneration === entry.generation);
    const currentClaim = claimGeneration(entry);
    const priorRecoveries = receipts.filter(receipt => receipt.workId === item.workId &&
      receipt.reclaimedGeneration < currentClaim).length;
    const precedingClaimGenerations = new Set();
    for (const value of entries) {
      const generation = claimGeneration(value);
      if (value.claimedAtMs < item.renewedAtMs ||
          (value.claimedAtMs === item.renewedAtMs && generation <= item.generation))
        precedingClaimGenerations.add(generation);
      for (const receipt of receipts) if (receipt.workId === value.workId &&
          receipt.reclaimedGeneration < generation &&
          (receipt.reclaimedAtMs < item.renewedAtMs || receipt.previousGeneration < item.generation))
        precedingClaimGenerations.add(receipt.previousGeneration);
    }
    const precedingClaims = precedingClaimGenerations.size;
    const precedingReceipts = receipts.filter(receipt => receipt.reclaimedAtMs < item.renewedAtMs ||
        (receipt.reclaimedAtMs === item.renewedAtMs && receipt.reclaimedGeneration < item.generation))
      .sort((a, b) => a.reclaimedGeneration - b.reclaimedGeneration);
    const recoveryBatches = [];
    for (const receipt of precedingReceipts) {
      const last = recoveryBatches.at(-1);
      if (last && last.at(-1).reclaimedAtMs === receipt.reclaimedAtMs &&
          last.at(-1).reclaimedGeneration + 1 === receipt.reclaimedGeneration) {
        last.push(receipt);
        ambiguous = true;
      }
      else recoveryBatches.push([receipt]);
    }
    const shared = recoveryBatches.filter(batch => entries.some(value =>
      value.claimedAtMs === batch.at(-1).reclaimedAtMs &&
      (claimGeneration(value) === batch.at(-1).reclaimedGeneration + 1 ||
        (value.predecessorOwnership?.reclaimedBotClaim === true &&
          value.predecessorOwnership.generation >= batch.at(-1).reclaimedGeneration &&
          claimGeneration(value) > value.predecessorOwnership.generation)) &&
      batch.every(receipt => receipt.workId !== value.workId && receipt.runState === 'lease_expired'))).length;
    const precedingRecoveries = recoveryBatches.length - shared;
    const precedingSettlements = entries.filter(value => value.workId !== entry.workId &&
      value.status !== 'leased' && claimGeneration(value) < item.generation &&
      (value.claimedAtMs < item.renewedAtMs || value.claimedAtMs === item.renewedAtMs) &&
      !receipts.some(receipt => receipt.workId === value.workId &&
        receipt.reclaimedGeneration === value.generation)).length;
    const laterReceipts = receipts.filter(receipt => receipt.reclaimedAtMs > item.renewedAtMs)
      .sort((a, b) => a.reclaimedGeneration - b.reclaimedGeneration);
    const laterBatches = [];
    for (const receipt of laterReceipts) {
      const last = laterBatches.at(-1);
      if (last && last.at(-1).reclaimedAtMs === receipt.reclaimedAtMs &&
          last.at(-1).reclaimedGeneration + 1 === receipt.reclaimedGeneration) last.push(receipt);
      else laterBatches.push([receipt]);
    }
    const priorRenewals = evidence.filter(value => value !== item && shape(value, ['workId', 'generation', 'sequence', 'renewedAtMs']) &&
      positive(value.sequence) && value.sequence < item.sequence && time(value.renewedAtMs) &&
      value.renewedAtMs <= item.renewedAtMs).length;
    const globalLower = precedingClaims + precedingRecoveries + precedingSettlements + priorRenewals + 1;
    if (item.generation !== (matching?.previousGeneration ?? entry.generation) ||
        item.renewedAtMs < entry.claimedAtMs ||
        item.renewedAtMs >= entry.executionDeadlineMs ||
        item.sequence <= entry.attempts + priorRecoveries ||
        item.sequence < globalLower ||
        item.renewedAtMs > entry.leaseExpiresAtMs ||
        (entry.status === 'leased' && item.renewedAtMs === entry.leaseExpiresAtMs) ||
        (matching?.runState === 'lease_expired' && item.renewedAtMs === entry.leaseExpiresAtMs) ||
        (entry.status !== 'leased' && item.sequence >= queue.state.sequence) ||
        item.sequence + laterBatches.length > queue.state.sequence ||
        (matching && item.renewedAtMs > matching.reclaimedAtMs)) return null;
    if (item.sequence > globalLower && entries.some(value => value.claimedAtMs > item.renewedAtMs))
      ambiguous = true;
    sequences.add(item.sequence);
    counts.set(item.workId, (counts.get(item.workId) ?? 0) + 1);
  }
  const ordered = [...evidence].sort((a, b) => a.sequence - b.sequence);
  for (let index = 1; index < ordered.length; index++)
    if (ordered[index].renewedAtMs < ordered[index - 1].renewedAtMs) return null;
  return {count: entries.reduce((total, entry) => total + Math.max(counts.get(entry.workId) ?? 0,
    entry.leaseExpiresAtMs > entry.claimedAtMs + entry.leaseTtlMs ? 1 : 0), 0), ambiguous};
}

function hostedQueueState(input, control, queue) {
  if (!optionalShape(queue, hostedQueueKeys, ['renewalEvidence']) || queue.evidenceSource !== 'github-work-queue-state' ||
      !positive(queue.repositoryId) || !repoName(queue.repository) || queue.ref !== control.ref ||
      (control.refPresent ? !objectId(queue.refOid) : queue.refOid !== null) ||
      !time(queue.observedAtMs))
    return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  if (queue.repositoryId !== input.repositoryId || queue.repository !== input.repository)
    return 'HOSTED_REPOSITORY_MISMATCH';
  if (queue.refOid !== control.refOid) return 'HOSTED_QUEUE_REF_MISMATCH';
  if (!fresh(queue.observedAtMs, input.nowMs, input.maxAgeMs))
    return 'STALE_HOSTED_QUEUE_EVIDENCE';
  const state = queue.state;
  if (!control.refPresent && state === null) {
    if (Object.hasOwn(queue, 'renewalEvidence') &&
        (!dense(queue.renewalEvidence, 250) || queue.renewalEvidence.length !== 0))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    return null;
  }
  if (!optionalShape(state, hostedQueueStateKeys, ['archivedTerminal', 'renewalEvidence']) ||
      state.schemaVersion !== 1 || !['v3', 'v4'].includes(state.protocol) ||
      !time(state.sequence) || state.sequence >= Number.MAX_SAFE_INTEGER || !positive(state.nextGeneration) ||
      !dense(state.entries, 250) || !dense(state.recoveryReceipts, 250) ||
      (Object.hasOwn(state, 'archivedTerminal') && !dense(state.archivedTerminal, 2000)) ||
      state.sequence < state.recoveryReceipts.length ||
      (state.sequence === 0 && state.nextGeneration !== 1))
    return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  if (!control.refPresent && (state.sequence !== 0 || state.nextGeneration !== 1 ||
      state.entries.length > 0 || state.recoveryReceipts.length > 0 || (state.archivedTerminal?.length ?? 0) > 0))
    return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  if (state.entries.length === 0 && state.recoveryReceipts.length === 0 &&
      (state.archivedTerminal?.length ?? 0) === 0 && (state.sequence !== 0 || state.nextGeneration !== 1))
    return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  const seen = new Set();
  const generations = new Map();
  const predecessors = new Map();
  const externalPredecessors = new Set();
  const receiptGenerations = new Set();
  const previousGenerations = new Set();
  const receiptRuns = new Set();
  const receiptsByWork = new Map();
  const archivedWork = new Set((state.archivedTerminal ?? []).filter(item =>
    shape(item, ['workId', 'status'])).map(item => item.workId));
  const queueBlockers = new Set();
  for (const entry of state.entries) {
    if (!isValidWorkQueueLeaseEntry(entry) || entry.generation >= state.nextGeneration ||
        entry.generation < entry.attempts)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (entry.attempts === 1 && entry.predecessorOwnership !== undefined &&
        entry.predecessorOwnership.reclaimedBotClaim !== true)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (entry.attempts > 1 &&
        (!Array.isArray(entry.priorRuns) || entry.priorRuns.length !== entry.attempts - 1))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (entry.attempts > 1 && entry.predecessorOwnership !== undefined) {
      const predecessor = entry.predecessorOwnership;
      if (predecessor.nonTerminal !== true || predecessor.expiresAtMs > entry.claimedAtMs ||
          predecessor.generation < entry.attempts - 1)
        return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    }
    if (entry.predecessorOwnership !== undefined) {
      const predecessor = entry.predecessorOwnership;
      const matching = state.recoveryReceipts.find(receipt => shape(receipt, hostedQueueReceiptKeys) &&
        receipt.workId === entry.workId && receipt.reclaimedGeneration === entry.generation);
      if (matching && !hostedQueueReceipt(matching)) return 'INVALID_HOSTED_QUEUE_EVIDENCE';
      const claimGeneration = matching?.previousGeneration ?? entry.generation;
      if (predecessor.reclaimedBotClaim === true &&
          (predecessor.agentLogin !== 'copilot-swe-agent[bot]' ||
            (entry.attempts === 1 && predecessor.generation >= claimGeneration)))
        return 'INVALID_HOSTED_QUEUE_EVIDENCE';
      if (entry.attempts === 1 && predecessor.reclaimedBotClaim === true) {
        externalPredecessors.add(predecessor.generation);
      } else {
        if (predecessors.has(predecessor.generation) && predecessors.get(predecessor.generation) !== entry.workId)
          return 'HOSTED_QUEUE_GENERATION_CONFLICT';
        predecessors.set(predecessor.generation, entry.workId);
      }
    }
    if (entry.repositoryId !== input.repositoryId || entry.repository !== input.repository)
      return 'HOSTED_REPOSITORY_MISMATCH';
    if (seen.has(entry.workId) || entry.leaseExpiresAtMs < entry.claimedAtMs)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (generations.has(entry.generation)) return 'HOSTED_QUEUE_GENERATION_CONFLICT';
    seen.add(entry.workId);
    generations.set(entry.generation, entry.workId);
    if (entry.claimedAtMs > input.nowMs || entry.claimedAtMs > queue.observedAtMs)
      return 'HOSTED_QUEUE_CLOCK_SKEW';
    if (entry.status === 'requeued' &&
        (entry.leaseExpiresAtMs > queue.observedAtMs || entry.attempts >= entry.maxAttempts))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (entry.status === 'exhausted' && entry.attempts !== entry.maxAttempts)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    const ownReceipts = state.recoveryReceipts.filter(receipt =>
      shape(receipt, hostedQueueReceiptKeys) && receipt.workId === entry.workId &&
      positive(receipt.reclaimedGeneration) && positive(receipt.attempts));
    if (ownReceipts.some(receipt => receipt.reclaimedGeneration > entry.generation ||
        receipt.targetType !== entry.targetType ||
        (receipt.reclaimedGeneration < entry.generation &&
          (receipt.attempts >= entry.attempts ||
            (receipt.outcome === 'requeued' && positive(receipt.maxAttempts) && receipt.maxAttempts < entry.maxAttempts) ||
            !entry.priorRuns ||
            entry.priorRuns[receipt.attempts - 1]?.runId !== receipt.previousRunId ||
            entry.priorRuns[receipt.attempts - 1]?.runAttempt !== receipt.previousRunAttempt ||
            !time(receipt.reclaimedAtMs) || receipt.reclaimedAtMs > entry.claimedAtMs))))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (entry.attempts > 1 && entry.predecessorOwnership !== undefined) {
      const predecessor = entry.predecessorOwnership;
      if (ownReceipts.some(receipt => (receipt.reclaimedGeneration > predecessor.generation &&
          receipt.reclaimedGeneration < entry.generation) ||
          (receipt.reclaimedGeneration === predecessor.generation &&
            (receipt.outcome !== 'requeued' || receipt.attempts !== entry.attempts - 1 ||
              !time(receipt.reclaimedAtMs) || predecessor.expiresAtMs > receipt.reclaimedAtMs))))
        return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    }
    const matching = state.recoveryReceipts.filter(receipt =>
      shape(receipt, hostedQueueReceiptKeys) && receipt.workId === entry.workId &&
      receipt.reclaimedGeneration === entry.generation);
    if (entry.attempts > 1 && entry.predecessorOwnership !== undefined &&
        matching.some(receipt => positive(receipt.previousGeneration) &&
          entry.predecessorOwnership.generation >= receipt.previousGeneration))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (matching.length > 1 || matching.some(receipt => receipt.outcome !== entry.status ||
        receipt.targetType !== entry.targetType || receipt.previousRunId !== entry.runId ||
        receipt.previousRunAttempt !== entry.runAttempt || receipt.attempts !== entry.attempts ||
        !positive(receipt.maxAttempts) ||
        (entry.status === 'requeued' && receipt.maxAttempts !== entry.maxAttempts) ||
        (['completed', 'exhausted'].includes(entry.status) &&
          (receipt.maxAttempts > entry.maxAttempts ||
            (receipt.maxAttempts < entry.maxAttempts && entry.attempts !== entry.maxAttempts))) ||
        !time(receipt.reclaimedAtMs) || entry.claimedAtMs > receipt.reclaimedAtMs ||
        entry.leaseExpiresAtMs > receipt.reclaimedAtMs ||
        (receipt.runState === 'lease_expired' &&
          (receipt.reclaimedAtMs < entry.claimedAtMs + entry.leaseTtlMs ||
            entry.leaseExpiresAtMs < Math.min(entry.executionDeadlineMs, entry.claimedAtMs + entry.leaseTtlMs)))))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (entry.status === 'leased' && entry.leaseExpiresAtMs <= input.nowMs)
      queueBlockers.add('EXPIRED_UNRECOVERED_WORK_QUEUE_ENTRY');
    else if (entry.status === 'leased') queueBlockers.add('ACTIVE_WORK_QUEUE_ENTRY');
    else if (terminalClaimStatuses.has(entry.status)) queueBlockers.add('TERMINAL_WORK_QUEUE_ENTRY');
  }
  const ownership = state.entries.map(entry => {
    const pathSet = new Set(entry.ownedPaths);
    const prefixes = new Set();
    for (const path of pathSet) {
      const parts = path.split('/');
      for (let index = 1; index < parts.length; index++) prefixes.add(parts.slice(0, index).join('/'));
    }
    return {entry, paths: entry.ownedPaths, pathSet, prefixes};
  });
  for (let index = 0; index < ownership.length; index++) for (let other = index + 1; other < ownership.length; other++) {
    const left = ownership[index];
    const right = ownership[other];
    if (left.entry.claimedAtMs >= right.entry.leaseExpiresAtMs ||
        right.entry.claimedAtMs >= left.entry.leaseExpiresAtMs) continue;
    const overlap = left.entry.lane === right.entry.lane ||
      left.paths.some(path => right.pathSet.has(path) || right.prefixes.has(path)) ||
      right.paths.some(path => left.prefixes.has(path));
    if (overlap)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  }
  for (const [generation, workId] of predecessors) {
    if (generations.has(generation) && generations.get(generation) !== workId)
      return 'HOSTED_QUEUE_GENERATION_CONFLICT';
    generations.set(generation, workId);
  }
  for (const receipt of state.recoveryReceipts) {
    if (!hostedQueueReceipt(receipt) || receipt.reclaimedGeneration >= state.nextGeneration)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (receipt.repositoryId !== input.repositoryId || !receipt.workId.startsWith(`${input.repositoryId}:`))
      return 'HOSTED_REPOSITORY_MISMATCH';
    const runKey = `${receipt.workId}:${receipt.previousRunId}:${receipt.previousRunAttempt}`;
    if (receiptGenerations.has(receipt.reclaimedGeneration) || receiptRuns.has(runKey) ||
        previousGenerations.has(receipt.previousGeneration) ||
        (generations.has(receipt.reclaimedGeneration) && generations.get(receipt.reclaimedGeneration) !== receipt.workId) ||
        (generations.has(receipt.previousGeneration) && generations.get(receipt.previousGeneration) !== receipt.workId))
      return receiptRuns.has(runKey) ? 'INVALID_HOSTED_QUEUE_EVIDENCE' : 'HOSTED_QUEUE_GENERATION_CONFLICT';
    receiptGenerations.add(receipt.reclaimedGeneration);
    previousGenerations.add(receipt.previousGeneration);
    receiptRuns.add(runKey);
    generations.set(receipt.previousGeneration, receipt.workId);
    generations.set(receipt.reclaimedGeneration, receipt.workId);
    if (!receiptsByWork.has(receipt.workId)) receiptsByWork.set(receipt.workId, []);
    receiptsByWork.get(receipt.workId).push(receipt);
    if (receipt.reclaimedAtMs > input.nowMs || receipt.reclaimedAtMs > queue.observedAtMs)
      return 'HOSTED_QUEUE_CLOCK_SKEW';
    if (receipt.outcome === 'requeued' && !seen.has(receipt.workId) && !archivedWork.has(receipt.workId))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (terminalClaimStatuses.has(receipt.outcome)) queueBlockers.add('TERMINAL_WORK_QUEUE_ENTRY');
  }
  const knownClaims = new Map();
  for (const entry of state.entries) {
    const matching = state.recoveryReceipts.find(receipt => receipt.workId === entry.workId &&
      receipt.reclaimedGeneration === entry.generation);
    const generation = matching?.previousGeneration ?? entry.generation;
    knownClaims.set(generation, entry.claimedAtMs);
  }
  const timeline = new Map(knownClaims);
  for (const receipt of state.recoveryReceipts) {
    if (timeline.has(receipt.reclaimedGeneration) && timeline.get(receipt.reclaimedGeneration) !== receipt.reclaimedAtMs)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    timeline.set(receipt.reclaimedGeneration, receipt.reclaimedAtMs);
  }
  let previousTime = 0;
  for (const [, claimedAtMs] of [...timeline].sort((a, b) => a[0] - b[0])) {
    if (claimedAtMs < previousTime) return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    previousTime = claimedAtMs;
  }
  const knownGenerations = new Set(generations.keys());
  const renewals = hostedQueueRenewals(queue, state.entries, state.recoveryReceipts, input.nowMs);
  if (renewals === null) return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  if (renewals.ambiguous) queueBlockers.add('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED');
  const explicitRenewals = Object.hasOwn(queue, 'renewalEvidence') || Object.hasOwn(state, 'renewalEvidence');
  let minimum;
  const getMinimum = () => {
    if (minimum === undefined) minimum = hostedQueueSequenceMinimum(state.entries, state.recoveryReceipts,
      state.archivedTerminal ?? []);
    return minimum;
  };
  const external = [...externalPredecessors, ...predecessors.keys()].filter(generation => state.entries.some(entry =>
    entry.predecessorOwnership?.generation === generation &&
    authorizedBotPredecessor(entry.predecessorOwnership) &&
    (entry.predecessorOwnership.reclaimedBotClaim === true || state.recoveryReceipts.some(receipt =>
      receipt.workId === entry.workId && receipt.reclaimedGeneration === generation) ||
      (entry.attempts > 1 && entry.agentLogin === 'copilot-swe-agent[bot]' &&
        typeof entry.harness === 'string'))));
  for (const entry of state.entries) {
    if (!authorizedBotPredecessor(entry.predecessorOwnership)) continue;
    const fence = state.recoveryReceipts.find(receipt => receipt.workId === entry.workId &&
      receipt.reclaimedGeneration === entry.predecessorOwnership.generation);
    if (fence) external.push(fence.previousGeneration);
    if (entry.attempts > 1) for (const receipt of state.recoveryReceipts) {
      if (receipt.workId === entry.workId && receipt.attempts === 1) external.push(receipt.previousGeneration);
    }
  }
  const maxKnown = Math.max(0, ...knownGenerations);
  if (state.nextGeneration !== maxKnown + 1 && state.nextGeneration !== 1 &&
      ((state.entries.length > 0 && (state.archivedTerminal?.length ?? 0) === 0) ||
        state.nextGeneration - 1 > state.sequence))
    return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  const orderedKnown = [...knownGenerations].sort((a, b) => a - b);
  let previous = 0;
  let priorBudget = 0;
  for (const entry of state.entries) {
    const matching = state.recoveryReceipts.find(receipt => receipt.workId === entry.workId &&
      receipt.reclaimedGeneration === entry.generation);
    const currentClaim = matching?.previousGeneration ?? entry.generation;
    const known = new Set(state.recoveryReceipts.filter(receipt => receipt.workId === entry.workId &&
      receipt.previousGeneration < currentClaim).map(receipt => receipt.previousGeneration));
    if (entry.predecessorOwnership?.generation < currentClaim &&
        !state.recoveryReceipts.some(receipt => receipt.workId === entry.workId &&
          receipt.reclaimedGeneration === entry.predecessorOwnership.generation))
      known.add(entry.predecessorOwnership.generation);
    priorBudget += Math.max(0, entry.attempts - 1 - known.size);
  }
  for (const [workId, receipts] of receiptsByWork) {
    if (!seen.has(workId)) priorBudget += Math.max(...receipts.map(receipt => receipt.attempts)) - 1;
  }
  if (state.recoveryReceipts.length === 250) {
    const boundary = Math.min(...state.recoveryReceipts.map(receipt => receipt.reclaimedGeneration));
    priorBudget += state.entries.filter(entry => entry.generation < boundary &&
      !state.recoveryReceipts.some(receipt => receipt.workId === entry.workId &&
        receipt.reclaimedGeneration === entry.generation)).length;
  }
  for (const generation of orderedKnown) {
    const gap = generation - previous - 1;
    if (gap > 0 && external.some(value => value > previous && value <= generation) &&
        (state.archivedTerminal?.length ?? 0) === 0 &&
        getMinimum() !== null && state.sequence > getMinimum() + renewals.count)
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (gap > 0 && !external.some(value => value > previous && value <= generation) &&
        (state.archivedTerminal?.length ?? 0) === 0) {
      if (gap > priorBudget) return 'INVALID_HOSTED_QUEUE_EVIDENCE';
      priorBudget -= gap;
    }
    previous = generation;
  }
  for (const receipts of receiptsByWork.values()) {
    receipts.sort((a, b) => a.reclaimedGeneration - b.reclaimedGeneration);
    for (let index = 1; index < receipts.length; index++) {
      if (receipts[index].previousGeneration <= receipts[index - 1].reclaimedGeneration ||
          receipts[index].attempts <= receipts[index - 1].attempts ||
          receipts[index].reclaimedAtMs < receipts[index - 1].reclaimedAtMs ||
          (receipts[index - 1].outcome === 'requeued' && receipts[index].maxAttempts > receipts[index - 1].maxAttempts))
        return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    }
  }
  for (const archived of state.archivedTerminal ?? []) {
    if (!shape(archived, ['workId', 'status']) || !token(archived.workId, 160) ||
        !terminalClaimStatuses.has(archived.status) || seen.has(archived.workId))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (!archived.workId.startsWith(`${input.repositoryId}:`)) return 'HOSTED_REPOSITORY_MISMATCH';
    if (!hostedQueueWorkId(archived.workId, input.repositoryId)) return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    if (state.recoveryReceipts.some(receipt => receipt.workId === archived.workId &&
        terminalClaimStatuses.has(receipt.outcome) && receipt.outcome !== archived.status))
      return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    seen.add(archived.workId);
    queueBlockers.add('TERMINAL_WORK_QUEUE_ENTRY');
  }
  const renewalLowerBound = explicitRenewals ? renewals.count : hostedQueueRenewalEvidence(
    state.entries.filter(entry => entry.status !== 'leased'));
  const minimumSequence = getMinimum();
  if (minimumSequence === null) {
    if (state.sequence < state.entries.reduce((total, entry) => total + entry.attempts, 0) &&
        state.entries.some(entry => entry.status !== 'leased')) return 'INVALID_HOSTED_QUEUE_EVIDENCE';
    queueBlockers.add('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED');
  } else if (state.sequence < minimumSequence + renewalLowerBound) return 'INVALID_HOSTED_QUEUE_EVIDENCE';
  return queueBlockers.size === 0 ? null : (queueBlockers.size === 1 ? [...queueBlockers][0] : [...queueBlockers]);
}

export function evaluateChiefOfStaffHostedPersistenceGate(input) {
  const fail = hostedPersistenceDenied;

  if (!optionalShape(input, hostedPersistenceGateKeys, ['queueState', 'authorizedApprovers']) ||
      input.schemaVersion !== CHIEF_OF_STAFF_CONTRACT_VERSION ||
      !positive(input.repositoryId) || !repoName(input.repository) ||
      !gitRef(input.defaultBranchRef) || !objectId(input.headSha) ||
      !time(input.nowMs) || !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS)
    return fail('INVALID_HOSTED_PERSISTENCE_GATE');

  const authError = validateRepositoryAuth(input.repositoryId, input.authorizedRepositoryIds);
  if (authError) return fail(authError);

  const control = input.controlPlane;
  if (!optionalShape(control, hostedControlPlaneKeys, ['queueState']) ||
      control.evidenceSource !== 'github-read-only-control-plane' ||
      !positive(control.repositoryId) || !repoName(control.repository) ||
      !gitRef(control.defaultBranchRef) || !objectId(control.headSha) ||
      !time(control.observedAtMs) || control.ref !== 'refs/heads/work-queue' ||
      typeof control.refPresent !== 'boolean' ||
      (control.refPresent ? !objectId(control.refOid) : control.refOid !== null) ||
      !time(control.rulesetId) || !time(control.retentionDays) ||
      control.retentionDays > 3650 ||
      typeof control.protected !== 'boolean' ||
      typeof control.nonForceCasVerified !== 'boolean' ||
      !['owner-approved-broker', 'unconfigured'].includes(control.writerSource) ||
      !hostedWriterShape(control) ||
      typeof control.leastPrivilegeVerified !== 'boolean' ||
      typeof control.githubHostedExecutionVerified !== 'boolean' ||
      typeof control.persistEnabled !== 'boolean' ||
      typeof control.brokerConfigured !== 'boolean' ||
      typeof control.stopVerified !== 'boolean' ||
      typeof control.rollbackVerified !== 'boolean')
    return fail('INVALID_HOSTED_CONTROL_PLANE_EVIDENCE');
  if (control.repositoryId !== input.repositoryId || control.repository !== input.repository)
    return fail('HOSTED_REPOSITORY_MISMATCH');
  if (control.ref === input.defaultBranchRef || control.ref === control.defaultBranchRef)
    return fail('HOSTED_WORK_QUEUE_REF_DEFAULT_BRANCH');
  if (control.defaultBranchRef !== input.defaultBranchRef || control.headSha !== input.headSha)
    return fail('HOSTED_CONTROL_PLANE_HEAD_MISMATCH');
  if (!fresh(control.observedAtMs, input.nowMs, input.maxAgeMs))
    return fail('STALE_HOSTED_CONTROL_PLANE');

  const topQueue = Object.hasOwn(input, 'queueState');
  const controlQueue = Object.hasOwn(control, 'queueState');
  if (topQueue && controlQueue) return fail('INVALID_HOSTED_QUEUE_EVIDENCE');
  const queueError = hostedQueueState(input, control, topQueue ? input.queueState : optionalValue(control, 'queueState'));
  const queueBlockers = Array.isArray(queueError) ? queueError : (queueError ? [queueError] : []);
  if (queueBlockers.some(code => !hostedQueueDecisions.has(code))) return fail(queueError);

  const approval = input.ownerApproval;
  if (!optionalShape(approval, hostedOwnerApprovalKeys, ['authorizedApprovers']) ||
      approval.evidenceSource !== 'github-owner-decision' ||
      !time(approval.approvalId) || !positive(approval.repositoryId) ||
      !repoName(approval.repository) || approval.scope !== HOSTED_PERSISTENCE_PROOF_SCOPE ||
      !objectId(approval.headSha) || typeof approval.approved !== 'boolean' ||
      typeof approval.revoked !== 'boolean' ||
      (approval.approver !== null && !login(approval.approver)) ||
      (approval.actorType !== null && approval.actorType !== 'human') ||
      (approval.requester !== null && !login(approval.requester)) ||
      !hostedWriterShape(approval) ||
      !time(approval.approvedAtMs))
    return fail('INVALID_HOSTED_OWNER_APPROVAL');
  if (approval.repositoryId !== input.repositoryId || approval.repository !== input.repository)
    return fail('HOSTED_REPOSITORY_MISMATCH');
  if (approval.headSha !== input.headSha) return fail('HOSTED_OWNER_APPROVAL_HEAD_MISMATCH');
  const topApprovers = Object.hasOwn(input, 'authorizedApprovers');
  const approvalApprovers = Object.hasOwn(approval, 'authorizedApprovers');
  if (topApprovers && approvalApprovers) return fail('INVALID_HOSTED_OWNER_APPROVAL');
  const approvers = topApprovers ? input.authorizedApprovers : optionalValue(approval, 'authorizedApprovers');
  if (approvers !== undefined && (!dense(approvers, 32) || !approvers.every(login) ||
      approvers.some(botLogin) || new Set(approvers.map(item => item.toLowerCase())).size !== approvers.length))
    return fail('INVALID_HOSTED_OWNER_APPROVAL');
  if (approval.approvedAtMs > input.nowMs)
    return fail('FUTURE_HOSTED_OWNER_APPROVAL');
  if (approval.approved &&
      (!positive(approval.approvedAtMs) ||
       !fresh(approval.approvedAtMs, input.nowMs, input.maxAgeMs)))
    return fail('STALE_HOSTED_OWNER_APPROVAL');
  if (approval.approved && !approval.revoked) {
    if (approval.approver === null || approval.actorType !== 'human' || approval.requester === null ||
        approvers === undefined || approvers.length === 0)
      return fail('INVALID_HOSTED_OWNER_APPROVAL');
    if (botLogin(approval.approver)) return fail('BOT_APPROVER_FORBIDDEN');
    if (!approvers.some(item => item.toLowerCase() === approval.approver.toLowerCase()))
      return fail('UNAUTHORIZED_APPROVER');
    if (approval.approver.toLowerCase() === approval.requester.toLowerCase())
      return fail('SELF_APPROVAL_FORBIDDEN');
    if (control.writerSource === 'owner-approved-broker' &&
        (control.writerId === null || control.writerRef !== control.ref ||
          control.writerCapabilities.length !== 2 || approval.writerId === null ||
          !hostedWriterMatches(control, approval)))
      return fail('HOSTED_WRITER_MISMATCH');
  }

  if (!shape(input.budget, budgetKeys) ||
      !['includedOnly', 'overageDisabled', 'authorityVerified', 'hardStopEnforced'].every(key =>
        typeof input.budget[key] === 'boolean') ||
      !time(input.budget.observedAtMs) || !time(input.budget.paidUsageMicros) ||
      !['remaining', 'reserved', 'active', 'maxActive', 'unitsPerRun'].every(key => time(input.budget[key])) ||
      input.budget.unitsPerRun === 0 || input.budget.maxActive === 0 ||
      input.budget.active > input.budget.maxActive || input.budget.reserved > input.budget.remaining)
    return fail('INVALID_BUDGET');
  if (!fresh(input.budget.observedAtMs, input.nowMs, input.maxAgeMs)) return fail('STALE_BUDGET');

  const blockers = [];
  const block = (code, actionRequired) => blockers.push(
    decisionRequest(code, input.repositoryId, 0, input.headSha, actionRequired)
  );
  if (!control.githubHostedExecutionVerified)
    block('SUPPORTED_HOSTED_EXECUTION_UNVERIFIED',
      'Verify a supported fresh GitHub-hosted execution from trusted default-branch code');
  for (const code of queueBlockers) block(code, hostedQueueDecisions.get(code));
  if (!control.refPresent)
    block('PROTECTED_WORK_QUEUE_REF_MISSING',
      'Owner must provision refs/heads/work-queue for this repository');
  if (control.protected !== true || control.rulesetId === 0)
    block('WORK_QUEUE_REF_PROTECTION_UNVERIFIED',
      'Owner must provide an active ruleset protecting refs/heads/work-queue');
  if (!control.nonForceCasVerified)
    block('WORK_QUEUE_NON_FORCE_CAS_UNVERIFIED',
      'Owner must verify the work-queue writer enforces expected-OID non-force CAS');
  if (control.retentionDays === 0)
    block('WORK_QUEUE_RETENTION_UNVERIFIED',
      'Owner must approve and evidence bounded retention for the work-queue ref');
  if (control.writerSource !== 'owner-approved-broker' || !control.leastPrivilegeVerified ||
      control.writerId === null || control.writerRef !== control.ref || control.writerCapabilities.length !== 2)
    block('DURABLE_CAS_WRITER_UNVERIFIED',
      'Owner must provision a separately approved least-privilege ref-scoped writer');
  if (!control.brokerConfigured)
    block('PERSISTENCE_ACTIVATION_UNVERIFIED',
      'Owner must configure the approved broker path; activation requires separate authorization');
  if (!control.stopVerified || !control.rollbackVerified)
    block('HOSTED_STOP_ROLLBACK_UNVERIFIED',
      'Owner must verify visible stop and rollback controls for the bounded proof');

  const budget = evaluateBudget(input.budget, input.nowMs, input.maxAgeMs);
  if (budget.reason) {
    block('HOSTED_ZERO_COST_GATE_UNVERIFIED',
      'Owner must evidence included-only capacity and an enforced provider-level $0 overage hard-stop');
  } else {
    if (Math.floor((input.budget.remaining - input.budget.reserved) / input.budget.unitsPerRun) < 2)
      block('INSUFFICIENT_INCLUDED_CAPACITY',
        'Owner must reserve verified included capacity for both distinct hosted runs');
    if (input.budget.maxActive - input.budget.active < 1)
      block('HOSTED_EXECUTION_CAPACITY_UNAVAILABLE',
        'Owner must reserve one available sequential hosted execution slot');
  }

  if (!approval.approved || approval.revoked || approval.approvalId === 0 ||
      approval.approver === null || approval.actorType !== 'human' || approval.requester === null ||
      approvers === undefined || approvers.length === 0) {
    block('OWNER_LIVE_ACTIVATION_REQUIRED',
      'Owner must approve this exact repository, head, scope, writer, and two-run synthetic proof');
  }

  const ready = blockers.length === 0;
  return Object.freeze({
    shadow: true,
    accepted: false,
    ready,
    reason: ready ? 'HOSTED_PERSISTENCE_GATE_SATISFIED' : 'HOSTED_PERSISTENCE_GATE_BLOCKED',
    liveActivation: false,
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    hostedPersistenceVerified: false,
    independentGitHubAttestationRequired: true,
    evidenceValidated: true,
    proofScope: HOSTED_PERSISTENCE_PROOF_SCOPE,
    repositoryId: input.repositoryId,
    repository: input.repository,
    headSha: input.headSha,
    ref: control.ref,
    requiredHostedRuns: 2,
    blockers: Object.freeze(blockers.map(item => item.code)),
    ownerDecisionRequests: Object.freeze(blockers)
  });
}

export function verifyChiefOfStaffHostedResumeEvidence(input) {
  const fail = (reason, requests = []) => Object.freeze({
    shadow: true,
    accepted: false,
    reason,
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    hostedResumeEvidenceValidated: false,
    hostedPersistenceVerified: false,
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze(requests)
  });

  if (!shape(input, hostedProofKeys) ||
      input.schemaVersion !== CHIEF_OF_STAFF_CONTRACT_VERSION ||
      !positive(input.repositoryId) || !repoName(input.repository) ||
      !gitRef(input.defaultBranchRef) || !objectId(input.headSha) ||
      !time(input.nowMs) || !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS ||
      !time(input.minSequence) || !time(input.minGeneration))
    return fail('INVALID_HOSTED_PROOF_INPUT');

  const authError = validateRepositoryAuth(input.repositoryId, input.authorizedRepositoryIds);
  if (authError) return fail(authError);

  const writeRunError = validateHostedRun(input.writeRun, false, input.nowMs, input.maxAgeMs);
  if (writeRunError) return fail(writeRunError);
  const resumeRunError = validateHostedRun(input.resumeRun, true, input.nowMs, input.maxAgeMs);
  if (resumeRunError) return fail(resumeRunError);

  if (input.writeRun.repositoryId !== input.repositoryId ||
      input.resumeRun.repositoryId !== input.repositoryId ||
      input.writeRun.repository !== input.repository ||
      input.resumeRun.repository !== input.repository)
    return fail('HOSTED_REPOSITORY_MISMATCH');
  if (input.writeRun.sourceRef !== input.defaultBranchRef ||
      input.resumeRun.sourceRef !== input.defaultBranchRef)
    return fail('HOSTED_SOURCE_UNTRUSTED');
  if (input.writeRun.headSha !== input.headSha || input.resumeRun.headSha !== input.headSha)
    return fail('HOSTED_HEAD_MISMATCH');
  if (input.writeRun.workflowRunId === input.resumeRun.workflowRunId ||
      input.writeRun.completedAtMs >= input.resumeRun.startedAtMs)
    return fail('HOSTED_RUN_NOT_DISTINCT');

  if (!shape(input.store, hostedStoreKeys) || input.store.evidenceSource !== 'github-protected-ref' ||
      !positive(input.store.repositoryId) || !repoName(input.store.repository) ||
      !gitRef(input.store.ref) || !positive(input.store.rulesetId) ||
      typeof input.store.protected !== 'boolean' ||
      typeof input.store.nonForceCasVerified !== 'boolean' ||
      !positive(input.store.retentionDays) || input.store.retentionDays > 3650 ||
      typeof input.store.leastPrivilegeVerified !== 'boolean' ||
      !objectId(input.store.preWriteOid) || !objectId(input.store.postWriteOid))
    return fail('INVALID_HOSTED_STORE_EVIDENCE');
  if (input.store.repositoryId !== input.repositoryId || input.store.repository !== input.repository)
    return fail('HOSTED_REPOSITORY_MISMATCH');
  if (input.store.ref === input.defaultBranchRef ||
      input.store.protected !== true || input.store.nonForceCasVerified !== true ||
      input.store.leastPrivilegeVerified !== true)
    return fail('HOSTED_REF_UNVERIFIED');
  if (input.store.preWriteOid === input.store.postWriteOid)
    return fail('HOSTED_CAS_NO_CHANGE');

  if (input.record === null) return fail('HOSTED_RECORD_MISSING');
  if (!shape(input.record, hostedRecordKeys) ||
      input.record.evidenceSource !== 'github-ref-object' ||
      !positive(input.record.repositoryId) || !repoName(input.record.repository) ||
      !gitRef(input.record.ref) || !objectId(input.record.objectId) ||
      !time(input.record.committedAtMs))
    return fail('INVALID_HOSTED_RECORD');
  if (input.record.repositoryId !== input.repositoryId || input.record.repository !== input.repository)
    return fail('HOSTED_REPOSITORY_MISMATCH');
  if (input.record.ref !== input.store.ref || input.record.objectId !== input.store.postWriteOid ||
      input.resumeRun.fetchedRecordOid !== input.record.objectId)
    return fail('HOSTED_RECORD_CONFLICT');
  if (input.record.committedAtMs < input.writeRun.startedAtMs ||
      input.record.committedAtMs > input.writeRun.completedAtMs ||
      input.record.committedAtMs > input.resumeRun.startedAtMs ||
      input.record.committedAtMs > input.resumeRun.fetchedAtMs)
    return fail('HOSTED_RECORD_OUT_OF_ORDER');
  if (!dense(input.observations) ||
      input.observations.some(item =>
        !shape(item, observationKeys) || !time(item.observedAtMs)))
    return fail('INVALID_HOSTED_OBSERVATION');
  if (input.observations.some(item =>
    item.observedAtMs < input.resumeRun.fetchedAtMs ||
    item.observedAtMs > input.resumeRun.completedAtMs))
    return fail('HOSTED_OBSERVATION_OUT_OF_ORDER');

  if (!shape(input.record.handoff, durableHandoffKeys) || !time(input.record.handoff.createdAtMs))
    return fail('INVALID_HOSTED_RECORD');
  if (input.record.handoff.createdAtMs < input.writeRun.startedAtMs ||
      !withinUpperTimeBound(input.record.handoff.createdAtMs, input.writeRun.completedAtMs) ||
      !withinUpperTimeBound(input.record.handoff.createdAtMs, input.record.committedAtMs) ||
      input.record.handoff.createdAtMs >= input.resumeRun.startedAtMs)
    return fail('HOSTED_HANDOFF_OUT_OF_ORDER');
  const writerError = validateWriter(input.record.handoff.writer);
  if (writerError || input.record.handoff.writer.workflowRunId !== input.writeRun.workflowRunId ||
      input.record.handoff.writer.runAttempt !== input.writeRun.runAttempt ||
      input.record.handoff.writer.actorType !== input.writeRun.actorType)
    return fail('HOSTED_SOURCE_UNTRUSTED');

  if (!shape(input.outcomes, hostedOutcomeKeys) ||
      typeof input.outcomes.liveDispatchOccurred !== 'boolean' ||
      typeof input.outcomes.liveMergeOccurred !== 'boolean' ||
      typeof input.outcomes.credentialsProvisioned !== 'boolean' ||
      typeof input.outcomes.telemetryExportOccurred !== 'boolean' ||
      !time(input.outcomes.paidUsageMicros))
    return fail('INVALID_HOSTED_OUTCOMES');
  if (input.outcomes.liveDispatchOccurred || input.outcomes.liveMergeOccurred ||
      input.outcomes.credentialsProvisioned || input.outcomes.telemetryExportOccurred ||
      input.outcomes.paidUsageMicros !== 0)
    return fail('HOSTED_UNSAFE_OUTCOME');

  const resumed = resumeChiefOfStaffSession({
    repositoryId: input.repositoryId,
    repository: input.repository,
    authorizedRepositoryIds: input.authorizedRepositoryIds,
    headSha: input.headSha,
    nowMs: input.nowMs,
    maxAgeMs: input.maxAgeMs,
    minSequence: input.minSequence,
    minGeneration: input.minGeneration,
    handoff: input.record.handoff,
    observations: input.observations,
    nonAuthoritativeHints: input.nonAuthoritativeHints
  });
  if (!resumed.accepted) {
    return fail(resumed.reason, [
      decisionRequest(resumed.reason, input.repositoryId, 0, input.headSha,
        'Reject hosted replay evidence and inspect durable GitHub records before resuming')
    ]);
  }

  return Object.freeze({
    shadow: true,
    accepted: true,
    reason: 'HOSTED_RESUME_EVIDENCE_VALID',
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    hostedResumeEvidenceValidated: true,
    hostedPersistenceVerified: false,
    independentGitHubAttestationRequired: true,
    evidenceAuthority: 'caller-supplied-durable-github-records',
    repositoryId: input.repositoryId,
    repository: input.repository,
    headSha: input.headSha,
    ref: input.store.ref,
    recordObjectId: input.record.objectId,
    writeWorkflowRunId: input.writeRun.workflowRunId,
    resumeWorkflowRunId: input.resumeRun.workflowRunId,
    sequence: resumed.sequence,
    generation: resumed.generation,
    reconstructedReferenceCount: resumed.references.length,
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze([
      decisionRequest('OWNER_LIVE_ACTIVATION_REQUIRED', input.repositoryId, 0, input.headSha,
        'Independent GitHub attestation and separate owner approval remain required before live activation')
    ])
  });
}

export function createChiefOfStaffRecoveryReceipt(input) {
  let inheritedRequests = [];
  const fail = (reason, requests = inheritedRequests) => Object.freeze({
    shadow: true,
    accepted: false,
    syntheticReceiptValidated: false,
    reason,
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    hostedPersistenceVerified: false,
    independentGitHubAttestationRequired: true,
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze(requests)
  });

  if (!shape(input, [
    'schemaVersion', 'repositoryId', 'repository', 'hostedResumeEvidence', 'runRecords'
  ]) ||
      input.schemaVersion !== CHIEF_OF_STAFF_CONTRACT_VERSION ||
      !positive(input.repositoryId) || !repoName(input.repository) ||
      !dense(input.runRecords, 2) || input.runRecords.length !== 2)
    return fail('INVALID_RECOVERY_RECEIPT_INPUT');

  const proofShapeValid = shape(input.hostedResumeEvidence, hostedProofKeys);
  if (proofShapeValid &&
      (input.hostedResumeEvidence.repositoryId !== input.repositoryId ||
        input.hostedResumeEvidence.repository !== input.repository))
    return fail('REPOSITORY_MISMATCH');
  const hosted = verifyChiefOfStaffHostedResumeEvidence(input.hostedResumeEvidence);
  if (!hosted.accepted) {
    return fail(hosted.reason, proofShapeValid ? hosted.ownerDecisionRequests : []);
  }
  if (hosted.repositoryId !== input.repositoryId || hosted.repository !== input.repository)
    return fail('REPOSITORY_MISMATCH');
  inheritedRequests = hosted.ownerDecisionRequests;

  const [stopped, restarted] = input.runRecords;
  for (const run of input.runRecords) {
    if (!shape(run, recoveryRunKeys) || !positive(run.workflowRunId) ||
        !positive(run.runAttempt) || !positive(run.repositoryId) ||
        !repoName(run.repository) || !token(run.workerId) || !token(run.workId, 160) ||
        !token(run.idempotencyKey, 160) || !positive(run.leaseGeneration) ||
        !time(run.leaseAcquiredAtMs) || !time(run.leaseExpiresAtMs) ||
        !['stopped', 'restarted'].includes(run.transition) || !time(run.transitionAtMs) ||
        typeof run.stopRequested !== 'boolean' || typeof run.casUpdate !== 'boolean' ||
        typeof run.forceUpdate !== 'boolean')
      return fail('INVALID_RECOVERY_RUN');
    if (run.repositoryId !== input.repositoryId || run.repository !== input.repository)
      return fail('REPOSITORY_MISMATCH');
    if (run.forceUpdate) return fail('FORCE_UPDATE_FORBIDDEN');
    if (!run.casUpdate) return fail('RECOVERY_CAS_UNVERIFIED');
  }

  const proof = input.hostedResumeEvidence;
  if (stopped.workflowRunId !== proof.writeRun.workflowRunId ||
      stopped.runAttempt !== proof.writeRun.runAttempt ||
      restarted.workflowRunId !== proof.resumeRun.workflowRunId ||
      restarted.runAttempt !== proof.resumeRun.runAttempt)
    return fail('RECOVERY_RUN_IDENTITY_MISMATCH');
  if (stopped.transition !== 'stopped' || restarted.transition !== 'restarted' ||
      stopped.stopRequested !== true || restarted.stopRequested !== false)
    return fail('STOP_RESTART_TRANSITION_INVALID');
  if (stopped.workId !== restarted.workId || stopped.idempotencyKey !== restarted.idempotencyKey)
    return fail('IDEMPOTENCY_CONFLICT');
  if (stopped.workerId === restarted.workerId)
    return fail('DUPLICATE_WORKER');
  if (stopped.leaseGeneration !== hosted.generation)
    return fail('HOSTED_GENERATION_MISMATCH');
  if (restarted.leaseGeneration !== stopped.leaseGeneration + 1)
    return fail('STALE_LEASE_GENERATION');
  if (stopped.leaseAcquiredAtMs < proof.writeRun.startedAtMs ||
      stopped.transitionAtMs < stopped.leaseAcquiredAtMs ||
      stopped.transitionAtMs >= stopped.leaseExpiresAtMs ||
      !withinUpperTimeBound(stopped.transitionAtMs, proof.writeRun.completedAtMs) ||
      stopped.transitionAtMs >= proof.resumeRun.startedAtMs ||
      stopped.leaseExpiresAtMs <= stopped.leaseAcquiredAtMs ||
      restarted.leaseAcquiredAtMs < proof.resumeRun.startedAtMs ||
      restarted.transitionAtMs < restarted.leaseAcquiredAtMs ||
      restarted.transitionAtMs < proof.resumeRun.fetchedAtMs ||
      !withinUpperTimeBound(restarted.transitionAtMs, proof.resumeRun.completedAtMs) ||
      restarted.transitionAtMs > proof.nowMs ||
      restarted.leaseExpiresAtMs <= restarted.leaseAcquiredAtMs)
    return fail('STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  if (!withinUpperTimeBound(stopped.leaseAcquiredAtMs, proof.record.committedAtMs) ||
      proof.record.committedAtMs > stopped.transitionAtMs ||
      proof.record.handoff.createdAtMs < stopped.leaseAcquiredAtMs ||
      proof.record.handoff.createdAtMs > stopped.transitionAtMs)
    return fail('STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  if (stopped.leaseExpiresAtMs > restarted.leaseAcquiredAtMs)
    return fail('RECOVERY_LEASE_STILL_ACTIVE');
  if (restarted.leaseExpiresAtMs <= proof.nowMs)
    return fail('STALE_RECOVERY_LEASE');

  return Object.freeze({
    shadow: true,
    accepted: false,
    syntheticReceiptValidated: true,
    reason: 'SYNTHETIC_RECOVERY_RECEIPT_VALID',
    liveDispatch: false,
    liveMerge: false,
    credentialsProvisioned: false,
    externalCallsMade: false,
    hostedResumeEvidenceValidated: true,
    hostedPersistenceVerified: false,
    independentGitHubAttestationRequired: true,
    evidenceAuthority: 'caller-supplied-synthetic-recovery-metadata',
    repositoryId: input.repositoryId,
    repository: input.repository,
    ref: proof.store.ref,
    recordObjectId: proof.record.objectId,
    workId: stopped.workId,
    idempotencyKey: stopped.idempotencyKey,
    stoppedWorkerId: stopped.workerId,
    recoveredWorkerId: restarted.workerId,
    fencedLeaseGeneration: stopped.leaseGeneration,
    recoveredLeaseGeneration: restarted.leaseGeneration,
    hostedBlockers: CHIEF_OF_STAFF_HOSTED_BLOCKERS,
    ownerDecisionRequests: Object.freeze([
      decisionRequest('OWNER_LIVE_ACTIVATION_REQUIRED', input.repositoryId, 0, proof.headSha,
        'Synthetic recovery evidence cannot authorize or attest live hosted activation')
    ])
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
    'maxAgeMs', 'policy', 'deliveries', 'seenDeliveries', 'claims', 'approvals', 'workItems']) ||
      !positive(input.repositoryId) || !repoName(input.repository) || !objectId(input.headSha) ||
      !time(input.nowMs) || !positive(input.maxAgeMs) || input.maxAgeMs > MAX_AGE_MS ||
      !dense(input.deliveries, 128) || !dense(input.seenDeliveries, 250) ||
      !dense(input.claims, 128) || !dense(input.approvals, 128) || !dense(input.workItems, 128))
    return fail('INVALID_CONTEXT');

  const authError = validateRepositoryAuth(input.repositoryId, input.authorizedRepositoryIds);
  if (authError) return fail(authError);

  const {repositoryId, repository, headSha, nowMs, maxAgeMs, policy} = input;
  const hasProtectedPaths = shape(policy, policyWithProtectedKeys);
  if ((!hasProtectedPaths && !shape(policy, policyKeys)) || typeof policy.enabled !== 'boolean' ||
      typeof policy.stop !== 'boolean' || !positive(policy.maxConcurrentItems) ||
      policy.maxConcurrentItems > 16 || !positive(policy.maxExecutionMs) ||
      policy.maxExecutionMs > MAX_EXECUTION_MS || typeof policy.requireIndependentReview !== 'boolean' ||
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

  const seenDeliveries = new Map();
  for (const prior of input.seenDeliveries) {
    if (!shape(prior, seenDeliveryKeys) || !token(prior.deliveryId) || !positive(prior.repositoryId) ||
        !deliveryKinds.has(prior.kind) || !time(prior.subjectId) || !objectId(prior.headSha))
      return fail('INVALID_DELIVERY');
    if (prior.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    const priorKey = `${prior.repositoryId}:${prior.deliveryId}`;
    if (seenDeliveries.has(priorKey)) return fail('DUPLICATE_SEEN_DELIVERY');
    seenDeliveries.set(priorKey, prior);
  }

  const deduplicatedDeliveryIds = [];
  for (const delivery of input.deliveries) {
    if (!shape(delivery, deliveryKeys) || !token(delivery.deliveryId) || !positive(delivery.repositoryId) ||
        !deliveryKinds.has(delivery.kind) || !time(delivery.subjectId) || !objectId(delivery.headSha) ||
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
  for (const claim of input.claims) {
    if (!shape(claim, claimKeys) || !token(claim.workId) || !positive(claim.repositoryId) ||
        !positive(claim.issueNumber) || !laneId(claim.lane) || !pathSet(claim.ownedPaths) ||
        !token(claim.workerId) || !positive(claim.generation) || !time(claim.leaseExpiresAtMs) ||
        !claimStatuses.has(claim.status) || typeof claim.githubAssigned !== 'boolean' ||
        typeof claim.hasClaimLabel !== 'boolean' || typeof claim.activeLinkedPr !== 'boolean')
      return fail('INVALID_CLAIM');
    if (claim.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    const prevGen = latestGenerationByIssue.get(claim.issueNumber) ?? 0;
    if (claim.generation > prevGen) latestGenerationByIssue.set(claim.issueNumber, claim.generation);
    if (terminalClaimStatuses.has(claim.status)) terminalIssues.add(claim.issueNumber);
    const nativeClaim = claim.githubAssigned || claim.hasClaimLabel || claim.activeLinkedPr;
    const leaseActive = claim.status === 'leased' && claim.leaseExpiresAtMs > nowMs;
    if (claim.status === 'leased' && claim.leaseExpiresAtMs <= nowMs) {
      expiredClaims.push(Object.freeze({
        workId: claim.workId,
        issueNumber: claim.issueNumber,
        lane: claim.lane,
        expiredGeneration: claim.generation,
        nextGeneration: claim.generation + 1
      }));
    }
    if (leaseActive || nativeClaim) {
      if (activeIssueClaims.has(claim.issueNumber)) return fail('DUPLICATE_ACTIVE_ISSUE_CLAIM');
      if (activeLanes.has(claim.lane)) return fail('DUPLICATE_ACTIVE_LANE_CLAIM');
      if (claim.ownedPaths.some(p => activeOwnedPaths.some(existing => overlaps(p, existing))))
        return fail('ACTIVE_OWNERSHIP_OVERLAP');
      activeLanes.add(claim.lane);
      activeOwnedPaths.push(...claim.ownedPaths);
      activeIssueClaims.set(claim.issueNumber, leaseActive ? 'CLAIM_HELD' : 'NATIVE_CLAIM_ACTIVE');
      activeClaimByIssue.set(claim.issueNumber, {lane: claim.lane, ownedPaths: claim.ownedPaths});
    }
  }

  const allowedApprovers = new Set(policy.allowedApprovers.map(user => user.toLowerCase()));
  const seenApproved = new Map();
  const validApprovals = new Map();
  const revokedApprovals = new Set();
  for (const approval of input.approvals) {
    if (!shape(approval, approvalKeys) || !token(approval.approvalId) ||
        !positive(approval.repositoryId) || !approvalActions.has(approval.action) ||
        !positive(approval.subjectId) || !objectId(approval.headSha) || !login(approval.approver) ||
        typeof approval.actorType !== 'string' || !login(approval.authorLogin) ||
        !approvalStates.has(approval.state) || !time(approval.approvedAtMs))
      return fail('INVALID_APPROVAL');
    if (approval.repositoryId !== repositoryId) return fail('REPOSITORY_MISMATCH');
    if (approval.approvedAtMs > nowMs) return fail('FUTURE_APPROVAL_TIMESTAMP');
    if (!fresh(approval.approvedAtMs, nowMs, maxAgeMs)) return fail('STALE_APPROVAL');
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
        (item.expectedPrHeadSha !== null && !objectId(item.expectedPrHeadSha)) ||
        (item.prHeadSha !== null && !objectId(item.prHeadSha)) || !login(item.authorLogin) ||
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
  }

  const acceptedIds = new Set(input.workItems.filter(i => i.state === 'accepted').map(i => i.id));
  const candidates = [...input.workItems]
    .filter(item => item.state === 'ready')
    .sort((left, right) => left.priority - right.priority || left.issueNumber - right.issueNumber);

  const remainingPolicySlots = Math.max(0, policy.maxConcurrentItems - activeIssueClaims.size);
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
      nextGeneration: latestGen + 1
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
      !positive(input.repositoryId) || !repoName(input.repository) || !objectId(input.headSha) ||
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
