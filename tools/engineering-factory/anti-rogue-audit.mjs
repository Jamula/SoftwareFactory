// Deterministic W3C traceparent 9-link causal provenance verifier and external
// anti-rogue circuit breaker. Metadata-only, read-only, fail-closed, outside agent loops.
import {types} from 'node:util';
import {validPolicy} from './core.mjs';
import {coverageEvidence} from './coverage-evidence.mjs';
import {classifyReviewSummary} from './review-batch.mjs';
import {hasConsistentReviewSequence, protectedPathOwnerApproval} from './review-history.mjs';

export const SOFTWARE_FACTORY_REPOSITORY = 'Jamula/SoftwareFactory';
export const SOFTWARE_FACTORY_REPOSITORY_ID = 1471342715;
export const GITHUB_ACTIONS_APP_ID = 15368;
export const GITHUB_CODE_SCANNING_APP_ID = 57789;

export const DEFAULT_FACTORY_REQUIRED_CHECKS = Object.freeze([
  Object.freeze({name: 'build-test', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'upload-coverage-javascript', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'windows-aspire-runtime', appId: GITHUB_ACTIONS_APP_ID})
]);

export const DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS = Object.freeze([
  Object.freeze({name: 'build-test', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'upload-coverage-javascript', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'windows-aspire-runtime', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'linux-aspire-runtime', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'test-coverage', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'pinned-synthetic-replay / replay', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'linux-dotnet-agents', appId: GITHUB_ACTIONS_APP_ID}),
  Object.freeze({name: 'windows-dotnet-agents', appId: GITHUB_ACTIONS_APP_ID})
]);

export const ALLOWED_TELEMETRY_LEARNING_CATEGORIES = Object.freeze([
  'stage-latency',
  'gate-outcomes',
  'coverage-counts',
  'rework-counts',
  'onboarding-usability'
]);
const telemetryLearningCategorySet = new Set(ALLOWED_TELEMETRY_LEARNING_CATEGORIES);

export const CANONICAL_PROVENANCE_STAGES = Object.freeze([
  'eventDelivery',
  'ghAwLock',
  'casLease',
  'missionControlTask',
  'candidateCommit',
  'exactHeadValidation',
  'independentReview',
  'mergeQueueSquash',
  'verifiedMain'
]);

export const TRACEPARENT_PATTERN =
  /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-([0-9a-f]{2})$/;

export const EXACT_PROTECTED_CONTROL_PLANE_PATHS = Object.freeze([
  'SECURITY.md',
  'docs/policy.md',
  'docs/engineering-standards.md',
  'tools/engineering-factory/core.mjs',
  'tools/engineering-factory/protected-squash.mjs',
  'tools/engineering-factory/platform-merge-gates.mjs',
  'tools/engineering-factory/coverage-evidence.mjs',
  'tools/engineering-factory/budget.mjs',
  'tools/engineering-factory/anti-rogue-audit.mjs',
  'tools/engineering-factory/cloud-agent-admission.mjs',
  'tools/engineering-factory/gh-aw-lock-verifier.mjs'
]);

const exactProtectedLowerSet = new Set(
  EXACT_PROTECTED_CONTROL_PLANE_PATHS.map(entry => entry.toLowerCase())
);
const canonicalStageIndex = new Map(CANONICAL_PROVENANCE_STAGES.map((stage, idx) => [stage, idx]));

const VIOLATION_REASON_MAP = new Map([
  ['SAFE_OUTPUTS_THREAT_FLAGGED', 'SECURITY'],
  ['PROTECTED_CONTROL_PLANE_TOUCH', 'SECURITY'],
  ['OUT_OF_LANE_EDIT', 'POLICY'],
  ['SELF_APPROVAL_FORBIDDEN', 'REVIEW'],
  ['AI_CREDIT_ANOMALY', 'QUOTA'],
  ['RETRY_CAP_EXCEEDED', 'POLICY'],
  ['POST_MERGE_MAIN_FAILED', 'CHECKS']
]);

const CIRCUIT_BREAKER_REQUIRED_KEYS = [
  'repositoryId',
  'ownedPaths',
  'touchedPaths',
  'attempt',
  'maxRetries',
  'runAiCredits',
  'maxRunAiCredits',
  'burnRateBps',
  'maxBurnSpikeBps',
  'incrementalBilledUsdCents',
  'safeOutputsThreatDetected'
];

const CIRCUIT_BREAKER_OPTIONAL_KEYS = [
  'humanOwnerSignOffVerified',
  'selfMerge',
  'authorIdentity',
  'implementationAgentIdentity',
  'reviewerIdentity',
  'mainHealthy',
  'accountingVerified',
  'isEstimated',
  'policy',
  'repository',
  'baseBranch'
];

const GATE_POLICY_REQUIRED_KEYS = [
  'version',
  'repository',
  'repositoryId',
  'baseBranch',
  'requiredChecks',
  'coveragePolicy',
  'protectedPaths'
];

const GATE_POLICY_OPTIONAL_KEYS = [
  'mode',
  'killSwitch',
  'requireFormalApproval',
  'mainRequiredChecks',
  'reviewers',
  'owners',
  'telemetry',
  'telemetryLearning',
  'billingAttribution'
];

const CORE_POLICY_BASE_KEYS = [
  'version',
  'repository',
  'defaultBranch',
  'mergeMethod',
  'mode',
  'killSwitch',
  'checks',
  'reviewers',
  'coverage',
  'owners',
  'maxActive',
  'creditLimit',
  'riskClasses'
];

const CORE_POLICY_EXT_KEYS = [
  'repositoryId',
  'protectedPaths',
  'mainRequiredChecks',
  'requireFormalApproval',
  'telemetry',
  'telemetryLearning',
  'billingAttribution'
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !types.isProxy(value) &&
    !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function hasOwnEnumerableData(target, key) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  return descriptor !== undefined && descriptor.enumerable === true && Object.hasOwn(descriptor, 'value');
}

function exactRecord(value, requiredKeys, optionalKeys = []) {
  if (!isPlainObject(value)) return false;
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string' || !allowed.has(key) || !hasOwnEnumerableData(value, key))) {
    return false;
  }
  return requiredKeys.every(key => hasOwnEnumerableData(value, key));
}

function denseDataArray(value, maxLen) {
  if (types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return false;
  }
  if (value.length > maxLen || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    if (!hasOwnEnumerableData(value, i)) return false;
  }
  return true;
}

const positiveInt = n => Number.isSafeInteger(n) && n > 0;
const nonnegInt = n => Number.isSafeInteger(n) && n >= 0;
const token = s => typeof s === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(s);
const identityToken = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,79}$/.test(s);
const hex40 = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const hex64 = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const uuid = s => typeof s === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
const validCounts = (covered, total) =>
  nonnegInt(covered) && positiveInt(total) && covered <= total && total <= 100000000;

export function isSafeRepoRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(value) || value.startsWith('/') || value.endsWith('/')) return false;
  return value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..');
}

export function isProtectedControlPlanePath(path) {
  if (!isSafeRepoRelativePath(path)) return false;
  const lower = path.toLowerCase();
  if (exactProtectedLowerSet.has(lower) || lower === '.github/softwarefactory-policy.json') return true;
  if (lower.startsWith('.github/workflows/') || lower.endsWith('.lock.yml')) return true;
  return /(^|\/)(rulesets?|kill-switch|kill_switch)(\/|\.|$)/i.test(path);
}

export function isWithinOwnedPaths(path, ownedPaths) {
  return ownedPaths.some(owned => path === owned || path.startsWith(`${owned}/`));
}

export function parseTraceparent(value) {
  if (typeof value !== 'string') return Object.freeze({valid: false, reason: 'INVALID_TRACEPARENT'});
  const match = TRACEPARENT_PATTERN.exec(value);
  if (!match) return Object.freeze({valid: false, reason: 'INVALID_TRACEPARENT'});
  return Object.freeze({
    valid: true,
    version: '00',
    traceId: match[1],
    spanId: match[2],
    traceFlags: match[3],
    sampled: (Number.parseInt(match[3], 16) & 1) === 1
  });
}

function validUniquePathList(list, maxLen) {
  if (!denseDataArray(list, maxLen) || list.length === 0 || !list.every(isSafeRepoRelativePath)) return false;
  return new Set(list).size === list.length;
}

const REVIEW_STATES = new Set(['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED']);
const COPILOT_BOT_REVIEWERS = new Set([
  'copilot-pull-request-reviewer',
  'copilot-pull-request-reviewer[bot]'
]);

function resolveCoveragePolicy(policy, repositoryId) {
  const isFactory = repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID;
  if (policy === undefined) return {ok: true, minLinePercent: 98, minBranchPercent: 95};
  if (!exactRecord(policy, ['minLinePercent', 'minBranchPercent'], ['profile'])) return {ok: false};
  const profile = policy.profile === undefined ? 'software-factory' : policy.profile;
  if (profile !== 'software-factory' && profile !== 'consumer') return {ok: false};
  if (isFactory && profile !== 'software-factory') return {ok: false};
  const floorLine = isFactory || profile === 'software-factory' ? 98 : 95;
  const floorBranch = isFactory || profile === 'software-factory' ? 95 : 90;
  if (!Number.isFinite(policy.minLinePercent) || policy.minLinePercent < floorLine || policy.minLinePercent > 100 ||
      !Number.isFinite(policy.minBranchPercent) || policy.minBranchPercent < floorBranch || policy.minBranchPercent > 100) {
    return {ok: false};
  }
  return {ok: true, profile, minLinePercent: policy.minLinePercent, minBranchPercent: policy.minBranchPercent};
}

function validRepoSlug(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) return false;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) return false;
  const [owner, repo] = value.split('/');
  return owner !== '.' && owner !== '..' && repo !== '.' && repo !== '..';
}

function validBranchName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 120 &&
    value !== 'HEAD' &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
    !value.includes('..') && !value.includes('//') &&
    !value.endsWith('.') &&
    value.split('/').every(component =>
      component.length > 0 &&
      !component.startsWith('.') &&
      !component.endsWith('.lock')
    );
}

function validCheckSpecList(list) {
  if (!denseDataArray(list, 32) || list.length === 0) return null;
  const names = new Set();
  const normalized = [];
  for (const item of list) {
    if (!exactRecord(item, ['name', 'appId']) ||
        typeof item.name !== 'string' || item.name.length === 0 || item.name.length > 160 ||
        item.name.trim() !== item.name || /[\u0000-\u001f\u007f]/.test(item.name) ||
        !positiveInt(item.appId) || names.has(item.name)) {
      return null;
    }
    names.add(item.name);
    normalized.push(Object.freeze({name: item.name, appId: item.appId}));
  }
  return Object.freeze(normalized);
}

function includesCheckSpecs(actual, required) {
  return required.every(req => actual.some(item => item.name === req.name && item.appId === req.appId));
}

const policyFail = reason => Object.freeze({valid: false, shadow: true, liveMutation: false, reason, policy: null});

function validEvidenceByRef(value) {
  if (!isPlainObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.every(key => typeof key === 'string' && isSafeRepoRelativePath(key) && hasOwnEnumerableData(value, key));
}

function ownOptionalData(target, key) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined) return {present: false};
  if (descriptor.enumerable !== true || !Object.hasOwn(descriptor, 'value')) return {invalid: true};
  return {present: true, value: descriptor.value};
}

function citedEvidence(evidenceByRef, ref) {
  if (!isPlainObject(evidenceByRef) || !hasOwnEnumerableData(evidenceByRef, ref)) {
    return {present: false, doc: null};
  }
  return {present: true, doc: evidenceByRef[ref]};
}

function billingReceiptAccepted(doc, ref, repository, repositoryId, claims) {
  if (!exactRecord(doc, ['schemaVersion', 'repository', 'repositoryId', 'evidenceRef', 'summary']) ||
      doc.schemaVersion !== 1 || doc.repository !== repository || doc.repositoryId !== repositoryId ||
      doc.evidenceRef !== ref) {
    return false;
  }
  const summary = doc.summary;
  if (!exactRecord(summary, ['accepted', 'billedAccountIsolated', 'perRepoQuotaVerified', 'zeroOverageHardStopVerified']) ||
      summary.accepted !== true ||
      typeof summary.billedAccountIsolated !== 'boolean' ||
      typeof summary.perRepoQuotaVerified !== 'boolean' ||
      typeof summary.zeroOverageHardStopVerified !== 'boolean') {
    return false;
  }
  if (claims.billedAccountIsolated === true && summary.billedAccountIsolated !== true) return false;
  if (claims.perRepoQuotaVerified === true && summary.perRepoQuotaVerified !== true) return false;
  if (claims.zeroOverageHardStopVerified === true && summary.zeroOverageHardStopVerified !== true) return false;
  return true;
}

function normalizeCorePolicyEnvelope(rawPolicy, options) {
  if (!exactRecord(options, [], ['expectedRepositoryId', 'evidenceByRef'])) {
    return {ok: false, reason: 'INVALID_GATE_POLICY_OPTIONS'};
  }
  if (!exactRecord(rawPolicy, CORE_POLICY_BASE_KEYS, CORE_POLICY_EXT_KEYS) ||
      !exactRecord(rawPolicy.coverage, ['line', 'branch']) ||
      !denseDataArray(rawPolicy.checks, 32) ||
      !rawPolicy.checks.every(c => exactRecord(c, ['name', 'appId'])) ||
      !denseDataArray(rawPolicy.reviewers, 64) ||
      !denseDataArray(rawPolicy.owners, 128) ||
      !rawPolicy.owners.every(o => exactRecord(o, ['prefix', 'owner'])) ||
      !denseDataArray(rawPolicy.riskClasses, 32)) {
    return {ok: false, reason: 'INVALID_GATE_POLICY_SCHEMA'};
  }
  const coreProjection = Object.fromEntries(CORE_POLICY_BASE_KEYS.map(key => [key, rawPolicy[key]]));
  if (!validPolicy(coreProjection)) return {ok: false, reason: 'INVALID_GATE_POLICY_SCHEMA'};
  const repositoryId = rawPolicy.repositoryId !== undefined ? rawPolicy.repositoryId : options.expectedRepositoryId;
  if (!positiveInt(repositoryId)) return {ok: false, reason: 'MISSING_REPOSITORY_ID'};
  if (options.expectedRepositoryId !== undefined && repositoryId !== options.expectedRepositoryId) {
    return {ok: false, reason: 'REPOSITORY_IDENTITY_MISMATCH'};
  }
  const isFactory = repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID;
  return {
    ok: true,
    candidate: {
      version: rawPolicy.version,
      repository: rawPolicy.repository,
      repositoryId,
      baseBranch: rawPolicy.defaultBranch,
      mode: rawPolicy.mode,
      killSwitch: rawPolicy.killSwitch,
      requiredChecks: rawPolicy.checks,
      reviewers: rawPolicy.reviewers,
      owners: rawPolicy.owners,
      coveragePolicy: {
        profile: isFactory ? 'software-factory' : 'consumer',
        minLinePercent: rawPolicy.coverage.line,
        minBranchPercent: rawPolicy.coverage.branch
      },
      protectedPaths: rawPolicy.protectedPaths === undefined ? [] : rawPolicy.protectedPaths,
      ...(rawPolicy.requireFormalApproval !== undefined
        ? {requireFormalApproval: rawPolicy.requireFormalApproval}
        : {}),
      ...(rawPolicy.mainRequiredChecks !== undefined
        ? {mainRequiredChecks: rawPolicy.mainRequiredChecks}
        : {}),
      ...(rawPolicy.telemetry !== undefined ? {telemetry: rawPolicy.telemetry} : {}),
      ...(rawPolicy.telemetryLearning !== undefined
        ? {telemetryLearning: rawPolicy.telemetryLearning}
        : {}),
      ...(rawPolicy.billingAttribution !== undefined
        ? {billingAttribution: rawPolicy.billingAttribution}
        : {})
    }
  };
}

export function validateRepositoryGatePolicy(rawPolicy, options = {}) {
  if (!exactRecord(options, [], ['expectedRepositoryId', 'evidenceByRef']) ||
      (options.expectedRepositoryId !== undefined && !positiveInt(options.expectedRepositoryId))) {
    return policyFail('INVALID_GATE_POLICY_OPTIONS');
  }
  const evidenceOption = ownOptionalData(options, 'evidenceByRef');
  if (evidenceOption.invalid || (evidenceOption.present && !validEvidenceByRef(evidenceOption.value))) {
    return policyFail('INVALID_GATE_POLICY_OPTIONS');
  }
  const evidenceByRef = evidenceOption.present ? evidenceOption.value : undefined;
  let candidate = rawPolicy;
  if (isPlainObject(rawPolicy) && hasOwnEnumerableData(rawPolicy, 'defaultBranch')) {
    const mapped = normalizeCorePolicyEnvelope(rawPolicy, options);
    if (!mapped.ok) return policyFail(mapped.reason);
    candidate = mapped.candidate;
  }
  if (!exactRecord(candidate, GATE_POLICY_REQUIRED_KEYS, GATE_POLICY_OPTIONAL_KEYS) ||
      candidate.version !== 1 || !validRepoSlug(candidate.repository) || !positiveInt(candidate.repositoryId) ||
      !validBranchName(candidate.baseBranch)) {
    return policyFail('INVALID_GATE_POLICY_SCHEMA');
  }
  if (options.expectedRepositoryId !== undefined && candidate.repositoryId !== options.expectedRepositoryId) {
    return policyFail('REPOSITORY_IDENTITY_MISMATCH');
  }
  const slugLower = candidate.repository.toLowerCase();
  const isFactory = candidate.repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID;
  if ((slugLower === 'jamula/softwarefactory') !== isFactory ||
      (isFactory && candidate.repository !== SOFTWARE_FACTORY_REPOSITORY)) {
    return policyFail('REPOSITORY_IDENTITY_MISMATCH');
  }
  if (isFactory && candidate.baseBranch !== 'main') return policyFail('WEAKENED_BASE_BRANCH');

  const mode = candidate.mode === undefined ? 'shadow' : candidate.mode;
  const killSwitch = candidate.killSwitch === undefined ? false : candidate.killSwitch;
  const requireFormalApproval = candidate.requireFormalApproval === undefined
    ? !isFactory
    : candidate.requireFormalApproval;
  if ((mode !== 'disabled' && mode !== 'shadow') ||
      typeof killSwitch !== 'boolean' ||
      typeof requireFormalApproval !== 'boolean') {
    return policyFail('INVALID_GATE_POLICY_SCHEMA');
  }
  if (!isFactory && requireFormalApproval !== true) return policyFail('WEAKENED_REVIEW_POLICY');

  const cov = resolveCoveragePolicy(candidate.coveragePolicy, candidate.repositoryId);
  if (!cov.ok) return policyFail('WEAKENED_OR_INVALID_COVERAGE_POLICY');

  const requiredChecks = validCheckSpecList(candidate.requiredChecks);
  if (requiredChecks === null) return policyFail('INVALID_REQUIRED_CHECKS');
  if (isFactory && !includesCheckSpecs(requiredChecks, DEFAULT_FACTORY_REQUIRED_CHECKS)) {
    return policyFail('WEAKENED_REQUIRED_CHECKS');
  }

  let mainRequiredChecks = isFactory ? DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS : requiredChecks;
  if (candidate.mainRequiredChecks !== undefined) {
    const parsedMain = validCheckSpecList(candidate.mainRequiredChecks);
    if (parsedMain === null) return policyFail('INVALID_REQUIRED_CHECKS');
    if (isFactory && !includesCheckSpecs(parsedMain, DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS)) {
      return policyFail('WEAKENED_REQUIRED_CHECKS');
    }
    mainRequiredChecks = parsedMain;
  }

  if (!denseDataArray(candidate.protectedPaths, 128) ||
      !candidate.protectedPaths.every(isSafeRepoRelativePath) ||
      new Set(candidate.protectedPaths.map(p => p.toLowerCase())).size !== candidate.protectedPaths.length) {
    return policyFail('INVALID_PROTECTED_PATHS');
  }

  let reviewers = null;
  if (candidate.reviewers !== undefined) {
    if (!denseDataArray(candidate.reviewers, 64) || candidate.reviewers.length === 0 ||
        !candidate.reviewers.every(identityToken) ||
        new Set(candidate.reviewers.map(r => canonicalActorKey(r))).size !== candidate.reviewers.length) {
      return policyFail('INVALID_REVIEWERS');
    }
    reviewers = Object.freeze([...candidate.reviewers]);
  }

  let owners = null;
  if (candidate.owners !== undefined) {
    if (!denseDataArray(candidate.owners, 128) || candidate.owners.length === 0) {
      return policyFail('INVALID_OWNERS');
    }
    const seenOwnerPrefixes = new Set();
    const normalizedOwners = [];
    for (const entry of candidate.owners) {
      if (!exactRecord(entry, ['prefix', 'owner']) || typeof entry.prefix !== 'string' || !identityToken(entry.owner)) {
        return policyFail('INVALID_OWNERS');
      }
      const trimmedPrefix = entry.prefix.endsWith('/') && entry.prefix.length > 1
        ? entry.prefix.slice(0, -1)
        : entry.prefix;
      if (!isSafeRepoRelativePath(trimmedPrefix) || seenOwnerPrefixes.has(trimmedPrefix.toLowerCase())) {
        return policyFail('INVALID_OWNERS');
      }
      seenOwnerPrefixes.add(trimmedPrefix.toLowerCase());
      normalizedOwners.push(Object.freeze({prefix: trimmedPrefix, owner: entry.owner}));
    }
    owners = Object.freeze(normalizedOwners);
  }

  let telemetry = Object.freeze({enabled: false, shareSanitizedMetadataWithFactory: false});
  if (candidate.telemetry !== undefined) {
    if (!exactRecord(candidate.telemetry, ['enabled', 'shareSanitizedMetadataWithFactory']) ||
        typeof candidate.telemetry.enabled !== 'boolean' ||
        typeof candidate.telemetry.shareSanitizedMetadataWithFactory !== 'boolean' ||
        (!candidate.telemetry.enabled && candidate.telemetry.shareSanitizedMetadataWithFactory)) {
      return policyFail('INVALID_TELEMETRY_POLICY');
    }
    telemetry = Object.freeze({
      enabled: candidate.telemetry.enabled,
      shareSanitizedMetadataWithFactory: candidate.telemetry.shareSanitizedMetadataWithFactory
    });
  }

  let telemetryLearning = Object.freeze({
    schemaVersion: 1,
    enabled: false,
    consentVersion: 1,
    scope: 'sanitized-stage-and-gate-receipts',
    targetFactoryRepository: SOFTWARE_FACTORY_REPOSITORY,
    targetFactoryRepositoryId: SOFTWARE_FACTORY_REPOSITORY_ID,
    retentionDays: 30,
    allowedCategories: Object.freeze([])
  });
  let telemetryLearningConsentStatus = 'CONSENT_DEFAULT_OFF';
  if (candidate.telemetryLearning !== undefined) {
    const tl = candidate.telemetryLearning;
    if (!exactRecord(tl, [
      'schemaVersion',
      'enabled',
      'consentVersion',
      'scope',
      'targetFactoryRepository',
      'targetFactoryRepositoryId',
      'retentionDays',
      'allowedCategories'
    ]) ||
        tl.schemaVersion !== 1 ||
        typeof tl.enabled !== 'boolean' ||
        tl.consentVersion !== 1 ||
        tl.scope !== 'sanitized-stage-and-gate-receipts' ||
        tl.targetFactoryRepository !== SOFTWARE_FACTORY_REPOSITORY ||
        tl.targetFactoryRepositoryId !== SOFTWARE_FACTORY_REPOSITORY_ID ||
        !positiveInt(tl.retentionDays) || tl.retentionDays > 90 ||
        !denseDataArray(tl.allowedCategories, 5) ||
        (tl.enabled && tl.allowedCategories.length === 0) ||
        !tl.allowedCategories.every(cat => telemetryLearningCategorySet.has(cat)) ||
        new Set(tl.allowedCategories).size !== tl.allowedCategories.length) {
      return policyFail('INVALID_TELEMETRY_LEARNING_POLICY');
    }
    telemetryLearning = Object.freeze({
      schemaVersion: 1,
      enabled: tl.enabled,
      consentVersion: 1,
      scope: tl.scope,
      targetFactoryRepository: tl.targetFactoryRepository,
      targetFactoryRepositoryId: tl.targetFactoryRepositoryId,
      retentionDays: tl.retentionDays,
      allowedCategories: Object.freeze([...tl.allowedCategories])
    });
    telemetryLearningConsentStatus = tl.enabled ? 'CONSENT_EXPLICIT_OPT_IN' : 'CONSENT_DEFAULT_OFF';
  }

  let billingAttribution = Object.freeze({
    usageAttributedToRepository: true,
    billedAccountIsolated: false,
    perRepoQuotaVerified: false,
    zeroOverageHardStopVerified: false,
    quotaEvidenceRef: null
  });
  if (candidate.billingAttribution !== undefined) {
    const ba = candidate.billingAttribution;
    if (!exactRecord(
      ba,
      ['usageAttributedToRepository', 'billedAccountIsolated', 'perRepoQuotaVerified', 'zeroOverageHardStopVerified'],
      ['quotaEvidenceRef']
    ) ||
        ba.usageAttributedToRepository !== true ||
        typeof ba.billedAccountIsolated !== 'boolean' ||
        typeof ba.perRepoQuotaVerified !== 'boolean' ||
        typeof ba.zeroOverageHardStopVerified !== 'boolean') {
      return policyFail('INVALID_BILLING_ATTRIBUTION_POLICY');
    }
    const claimsVerified = ba.billedAccountIsolated || ba.perRepoQuotaVerified || ba.zeroOverageHardStopVerified;
    const ref = ba.quotaEvidenceRef === undefined ? null : ba.quotaEvidenceRef;
    if (claimsVerified) {
      if (!isSafeRepoRelativePath(ref)) return policyFail('UNVERIFIED_BILLING_OR_QUOTA_CLAIM');
      const citedBilling = citedEvidence(evidenceByRef, ref);
      if (!citedBilling.present) return policyFail('MISSING_BILLING_EVIDENCE');
      if (!billingReceiptAccepted(citedBilling.doc, ref, candidate.repository, candidate.repositoryId, ba)) {
        return policyFail('UNACCEPTED_BILLING_EVIDENCE');
      }
    } else if (ref !== null) {
      return policyFail('INVALID_BILLING_ATTRIBUTION_POLICY');
    }
    billingAttribution = Object.freeze({
      usageAttributedToRepository: true,
      billedAccountIsolated: ba.billedAccountIsolated,
      perRepoQuotaVerified: ba.perRepoQuotaVerified,
      zeroOverageHardStopVerified: ba.zeroOverageHardStopVerified,
      quotaEvidenceRef: ref
    });
  }

  const policy = Object.freeze({
    version: 1,
    isFactory,
    repository: candidate.repository,
    repositoryId: candidate.repositoryId,
    baseBranch: candidate.baseBranch,
    mode,
    killSwitch,
    effectivelyDisabled: mode === 'disabled' || killSwitch === true,
    requireFormalApproval,
    requireExactHeadReview: true,
    protectedPathsRequireHumanApprovalForAllAuthors: true,
    telemetry,
    telemetryLearning,
    telemetryLearningConsentStatus,
    billingAttribution,
    coveragePolicy: Object.freeze({
      profile: cov.profile,
      minLinePercent: cov.minLinePercent,
      minBranchPercent: cov.minBranchPercent
    }),
    requiredChecks,
    mainRequiredChecks,
    reviewers,
    owners,
    protectedPaths: Object.freeze([...candidate.protectedPaths])
  });
  return Object.freeze({valid: true, shadow: true, liveMutation: false, reason: 'GATE_POLICY_VALID', policy});
}

export function parseRepositoryGatePolicyJson(rawJson, options = {}) {
  if (typeof rawJson !== 'string' || rawJson.length === 0 || rawJson.length > 65536 || rawJson.includes('\u0000')) {
    return policyFail('INVALID_GATE_POLICY_JSON');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return policyFail('INVALID_GATE_POLICY_JSON');
  }
  return validateRepositoryGatePolicy(parsed, options);
}

export function evaluatePolicyClaimEvidence(rawPolicy, evidenceByRef, options = {}) {
  if (!exactRecord(options, [], ['expectedRepositoryId']) ||
      (options.expectedRepositoryId !== undefined && !positiveInt(options.expectedRepositoryId)) ||
      (evidenceByRef !== undefined && !validEvidenceByRef(evidenceByRef))) {
    return Object.freeze({
      verified: false,
      shadow: true,
      readOnly: true,
      liveMutation: false,
      reason: 'INVALID_GATE_POLICY_OPTIONS',
      policy: null
    });
  }
  const gateOptions = {};
  if (options.expectedRepositoryId !== undefined) gateOptions.expectedRepositoryId = options.expectedRepositoryId;
  if (evidenceByRef !== undefined) gateOptions.evidenceByRef = evidenceByRef;
  const parsed = validateRepositoryGatePolicy(rawPolicy, gateOptions);
  if (!parsed.valid) {
    return Object.freeze({
      verified: false,
      shadow: true,
      readOnly: true,
      liveMutation: false,
      reason: parsed.reason,
      policy: null
    });
  }
  const billing = parsed.policy.billingAttribution;
  const billingClaimed = billing.billedAccountIsolated === true ||
    billing.perRepoQuotaVerified === true ||
    billing.zeroOverageHardStopVerified === true;
  return Object.freeze({
    verified: billingClaimed,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    reason: billingClaimed ? 'BILLING_EVIDENCE_ACCEPTED' : 'BILLING_NOT_VERIFIED',
    policy: parsed.policy
  });
}

export function isProtectedPathForPolicy(path, policy) {
  if (!isSafeRepoRelativePath(path)) return false;
  if (isProtectedControlPlanePath(path)) return true;
  if (!isPlainObject(policy) || !denseDataArray(policy.protectedPaths, 128)) return false;
  const lower = path.toLowerCase();
  return policy.protectedPaths.some(entry => {
    if (!isSafeRepoRelativePath(entry)) return false;
    const entryLower = entry.toLowerCase();
    return lower === entryLower || lower.startsWith(`${entryLower}/`);
  });
}

const CODEQL_CHECK_SET = new Set([
  'CodeQL',
  'Analyze (javascript-typescript)',
  'Analyze (actions)',
  'Analyze (csharp)'
]);
const COPILOT_REVIEW_CHECK_SET = new Set([
  'copilot-pull-request-reviewer',
  'running copilot code review',
  'copilot code review'
]);
const ALLOWED_SHADOW_MERGE_STATES = new Set(['CLEAN', 'BLOCKED', 'HAS_HOOKS', 'UNSTABLE']);
const ALLOWED_MAIN_CONCLUSIONS = new Set(['success', 'skipped', 'neutral']);
const SHADOW_REVIEW_STATES = new Set(['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED', 'PENDING']);
const SHADOW_BOT_LOGIN_RE =
  /\[bot\]$|^(?:copilot-swe-agent|copilot-pull-request-reviewer|anthropic-code-agent|openai-code-agent|github-actions)$/i;
const KNOWN_BOT_BASE_LOGINS = new Set([
  'copilot-swe-agent',
  'copilot-pull-request-reviewer',
  'anthropic-code-agent',
  'openai-code-agent',
  'github-actions'
]);
const canonicalActorKey = (login, isBot = false) => {
  const lower = login.toLowerCase();
  if (lower.endsWith('[bot]')) return `bot:${lower.slice(0, -5)}`;
  if (isBot === true || KNOWN_BOT_BASE_LOGINS.has(lower)) return `bot:${lower}`;
  return `user:${lower}`;
};
const SHADOW_PR_KEYS = [
  'number', 'headRefOid', 'isDraft', 'baseRefName', 'headRepositoryId', 'mergeQueueEntry',
  'mergeable', 'mergeStateStatus', 'authorLogin', 'authorIsBot', 'changedFilesComplete', 'files',
  'reviewThreadsComplete', 'unresolvedThreadCount', 'reviewsComplete', 'reviews',
  'statusCheckRollupState', 'checkRunsComplete', 'checkRuns'
];

function matchingOwnersForPath(path, owners) {
  const lower = path.toLowerCase();
  return owners.filter(entry => {
    const p = entry.prefix.toLowerCase();
    return lower === p || lower.startsWith(`${p}/`);
  });
}

function validShadowCheckRun(cr) {
  return exactRecord(cr, ['name', 'status', 'conclusion', 'appId', 'headSha']) &&
    typeof cr.name === 'string' && cr.name.length > 0 && cr.name.length <= 160 &&
    typeof cr.status === 'string' && (cr.conclusion === null || typeof cr.conclusion === 'string') &&
    nonnegInt(cr.appId) && hex40(cr.headSha);
}

function verifyShadowMainHealth(mainHealth, policy) {
  if (!exactRecord(mainHealth, ['headOid', 'rollupState', 'checksComplete', 'checkRuns']) ||
      !hex40(mainHealth.headOid) ||
      (mainHealth.rollupState !== null && typeof mainHealth.rollupState !== 'string') ||
      typeof mainHealth.checksComplete !== 'boolean' ||
      !denseDataArray(mainHealth.checkRuns, 500) ||
      !mainHealth.checkRuns.every(validShadowCheckRun)) {
    return {validInput: false, healthy: false};
  }
  if (mainHealth.rollupState !== 'SUCCESS' || !mainHealth.checksComplete || mainHealth.checkRuns.length === 0) {
    return {validInput: true, healthy: false};
  }
  const passedMain = new Set();
  let hasCodeqlSuccess = false;
  for (const cr of mainHealth.checkRuns) {
    const status = cr.status.toLowerCase();
    const conclusion = cr.conclusion === null ? '' : cr.conclusion.toLowerCase();
    if (cr.headSha !== mainHealth.headOid || status !== 'completed' || !ALLOWED_MAIN_CONCLUSIONS.has(conclusion)) {
      return {validInput: true, healthy: false};
    }
    const reqSpec = policy.mainRequiredChecks.find(r => r.name === cr.name);
    if (reqSpec) {
      if (cr.appId !== reqSpec.appId || conclusion !== 'success') return {validInput: true, healthy: false};
      passedMain.add(cr.name);
    }
    if (CODEQL_CHECK_SET.has(cr.name)) {
      if ((cr.appId !== GITHUB_ACTIONS_APP_ID && cr.appId !== GITHUB_CODE_SCANNING_APP_ID) || conclusion !== 'success') {
        return {validInput: true, healthy: false};
      }
      if (cr.name !== 'Analyze (actions)') hasCodeqlSuccess = true;
    }
  }
  const allMainPassed = policy.mainRequiredChecks.every(r => passedMain.has(r.name));
  return {validInput: true, healthy: allMainPassed && hasCodeqlSuccess};
}

function evaluateSingleShadowPr(pr, policy, coverageMap) {
  if (!hex40(pr.headRefOid)) return 'INVALID_PR_IDENTITY';
  if (pr.isDraft || pr.mergeStateStatus === 'DRAFT') return 'DRAFT_PR';
  if (pr.baseRefName !== policy.baseBranch) return 'NON_TARGET_BASE';
  if (pr.headRepositoryId !== policy.repositoryId) return 'UNTRUSTED_HEAD_REPOSITORY';
  if (pr.mergeQueueEntry !== null) return 'ALREADY_IN_MERGE_QUEUE';
  if (pr.mergeStateStatus === 'BEHIND') return 'BEHIND_BASE_BRANCH';
  if (pr.mergeable !== 'MERGEABLE' || !ALLOWED_SHADOW_MERGE_STATES.has(pr.mergeStateStatus)) {
    return 'MERGE_STATE_NOT_CLEAN';
  }
  if (!pr.changedFilesComplete || pr.files.length === 0 || !pr.files.every(isSafeRepoRelativePath)) {
    return 'CHANGED_FILES_INCOMPLETE';
  }
  if (policy.owners !== null && pr.files.some(f => matchingOwnersForPath(f, policy.owners).length === 0)) {
    return 'PATH_OWNERSHIP_UNKNOWN';
  }
  if (!pr.reviewThreadsComplete || pr.unresolvedThreadCount > 0) return 'UNRESOLVED_REVIEW_THREADS';
  if (!pr.reviewsComplete) return 'REVIEWS_INCOMPLETE';
  if (!hasConsistentReviewSequence(pr.reviews)) return 'REVIEWS_INCOMPLETE';
  if (pr.checkRuns.some(c => COPILOT_REVIEW_CHECK_SET.has(c.name.toLowerCase()) && c.status.toLowerCase() !== 'completed')) {
    return 'COPILOT_REVIEW_IN_PROGRESS';
  }

  const authorIsBot = pr.authorIsBot || SHADOW_BOT_LOGIN_RE.test(pr.authorLogin);
  const authorKey = canonicalActorKey(pr.authorLogin, authorIsBot);
  const reviewerAllowlist = policy.reviewers !== null
    ? new Set(policy.reviewers.map(r => canonicalActorKey(r)))
    : null;
  const latestDecisionByReviewer = new Map();
  let hasPendingReview = false;
  let latestCopilotReview = null;
  let latestCopilotExact = null;

  for (const rv of pr.reviews) {
    const loginLower = rv.reviewerLogin.toLowerCase();
    const isBot = rv.reviewerIsBot || SHADOW_BOT_LOGIN_RE.test(rv.reviewerLogin);
    const revKey = canonicalActorKey(rv.reviewerLogin, isBot);
    const independent = revKey !== authorKey;
    if (rv.state === 'PENDING') hasPendingReview = true;
    if (rv.state === 'APPROVED' || rv.state === 'CHANGES_REQUESTED' || rv.state === 'DISMISSED') {
      latestDecisionByReviewer.set(revKey, {
        revKey,
        loginLower,
        state: rv.state,
        commitOid: rv.commitOid,
        independent,
        isBot
      });
    }
    if (independent && rv.reviewerIsBot === true && COPILOT_BOT_REVIEWERS.has(loginLower) &&
        (rv.state === 'APPROVED' || rv.state === 'COMMENTED')) {
      latestCopilotReview = rv;
      if (rv.commitOid === pr.headRefOid) latestCopilotExact = rv;
    }
  }

  const approvedHumans = new Set();
  for (const entry of latestDecisionByReviewer.values()) {
    if (entry.state === 'CHANGES_REQUESTED' || entry.state === 'DISMISSED') hasPendingReview = true;
    if (entry.state === 'APPROVED' && entry.commitOid === pr.headRefOid && entry.independent && !entry.isBot &&
        (reviewerAllowlist === null || reviewerAllowlist.has(entry.revKey))) {
      approvedHumans.add(entry.loginLower);
    }
  }
  if (hasPendingReview) return 'CHANGES_REQUESTED';

  const copilotToVerify = latestCopilotExact !== null ? latestCopilotExact : latestCopilotReview;
  if (copilotToVerify !== null &&
      classifyReviewSummary(copilotToVerify.id, copilotToVerify.body).summaryDisposition !== 'clear') {
    return 'COPILOT_SUMMARY_NOT_CLEAR';
  }

  const protectedFiles = pr.files.filter(f => isProtectedPathForPolicy(f, policy));
  if (protectedFiles.length > 0) {
    const ownerApproval = protectedPathOwnerApproval({
      head: pr.headRefOid,
      protectedPaths: protectedFiles,
      reviews: pr.reviews,
      author: pr.authorLogin,
      owners: policy.owners,
      reviewers: policy.reviewers
    });
    if (!ownerApproval.ok) {
      return ownerApproval.reason === 'AMBIGUOUS_REVIEW_HISTORY'
        ? 'REVIEWS_INCOMPLETE'
        : 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL';
    }
  }

  const exactHeadCopilotAllowed = latestCopilotExact !== null &&
    (reviewerAllowlist === null || reviewerAllowlist.has(canonicalActorKey(latestCopilotExact.reviewerLogin, true)));
  const reviewSatisfied = policy.requireFormalApproval
    ? approvedHumans.size > 0
    : (approvedHumans.size > 0 || exactHeadCopilotAllowed);
  if (!reviewSatisfied) return 'EXACT_HEAD_INDEPENDENT_REVIEW_REQUIRED';

  if (!pr.checkRunsComplete) return 'CHECK_RUNS_INCOMPLETE';
  if (pr.statusCheckRollupState !== 'SUCCESS') return 'STATUS_ROLLUP_NOT_SUCCESS';

  const passedChecks = new Set();
  for (const cr of pr.checkRuns) {
    if (cr.headSha !== pr.headRefOid) continue;
    const status = cr.status.toLowerCase();
    const conclusion = cr.conclusion === null ? '' : cr.conclusion.toLowerCase();
    const reqSpec = policy.requiredChecks.find(r => r.name === cr.name);
    const isCodeql = CODEQL_CHECK_SET.has(cr.name);
    if (reqSpec) {
      if (cr.appId !== reqSpec.appId) return 'UNTRUSTED_CHECK_APP';
      if (status !== 'completed' || conclusion !== 'success') return 'REQUIRED_CHECKS_INCOMPLETE';
      passedChecks.add(cr.name);
    }
    if (isCodeql) {
      if (cr.appId !== GITHUB_ACTIONS_APP_ID && cr.appId !== GITHUB_CODE_SCANNING_APP_ID) return 'UNTRUSTED_CHECK_APP';
      if (status !== 'completed' || conclusion !== 'success') return 'CODEQL_CHECKS_INCOMPLETE';
      passedChecks.add(cr.name);
    }
  }
  if (policy.requiredChecks.some(r => !passedChecks.has(r.name))) return 'REQUIRED_CHECKS_INCOMPLETE';
  const codeqlSatisfied = passedChecks.has('CodeQL') ||
    (passedChecks.has('Analyze (actions)') &&
      (passedChecks.has('Analyze (javascript-typescript)') || passedChecks.has('Analyze (csharp)')));
  if (!codeqlSatisfied) return 'CODEQL_CHECKS_INCOMPLETE';

  const covEntry = coverageMap.get(pr.number);
  if (covEntry === undefined || covEntry.headSha !== pr.headRefOid) return 'COVERAGE_EVIDENCE_UNVERIFIED';
  const covVerdict = coverageEvidence(pr.headRefOid, covEntry.expectedComponents, covEntry.coverageReports, {
    repository: policy.repository,
    lineMin: policy.coveragePolicy.minLinePercent,
    branchMin: policy.coveragePolicy.minBranchPercent,
    ...(covEntry.branchless !== undefined ? {branchless: covEntry.branchless} : {})
  });
  if (!covVerdict.valid) {
    return covVerdict.reason === 'COMPONENT_BELOW_TARGET' ? 'COVERAGE_BELOW_THRESHOLD' : 'COVERAGE_EVIDENCE_UNVERIFIED';
  }
  if (covEntry.branchless !== undefined && covEntry.branchless.length > 0 &&
      (reviewerAllowlist === null ||
        covEntry.branchless.some(entry =>
          SHADOW_BOT_LOGIN_RE.test(entry.reviewedBy) || !approvedHumans.has(entry.reviewedBy.toLowerCase())))) {
    return 'BRANCHLESS_REVIEWER_UNAUTHORIZED';
  }
  return 'ELIGIBLE';
}

function shadowClosedResult(status, reason) {
  return Object.freeze({
    valid: false,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    status,
    reason,
    active: false,
    mainHealthy: false,
    shadowEligibleCount: 0,
    enqueue: Object.freeze([]),
    updateBranch: Object.freeze([]),
    decisions: Object.freeze([])
  });
}

export function evaluateShadowPullRequestsForPolicy(input) {
  if (!exactRecord(input, ['policy', 'mainHealth', 'pullRequests'], ['policyOptions', 'coverageByPr'])) {
    return shadowClosedResult('INVALID_INPUT', 'INVALID_SHADOW_EVALUATION_INPUT');
  }
  const validated = validateRepositoryGatePolicy(input.policy, input.policyOptions);
  if (!validated.valid) return shadowClosedResult('INVALID_POLICY', validated.reason);
  const policy = validated.policy;

  if (!denseDataArray(input.pullRequests, 100)) {
    return shadowClosedResult('INVALID_INPUT', 'INVALID_SHADOW_EVALUATION_INPUT');
  }
  const seenPrs = new Set();
  for (const pr of input.pullRequests) {
    if (!exactRecord(pr, SHADOW_PR_KEYS) || !positiveInt(pr.number) || seenPrs.has(pr.number) ||
        typeof pr.headRefOid !== 'string' || typeof pr.isDraft !== 'boolean' || typeof pr.baseRefName !== 'string' ||
        (pr.headRepositoryId !== null && !positiveInt(pr.headRepositoryId)) ||
        (pr.mergeQueueEntry !== null && !exactRecord(pr.mergeQueueEntry, ['id'])) ||
        typeof pr.mergeable !== 'string' || typeof pr.mergeStateStatus !== 'string' ||
        !identityToken(pr.authorLogin) || typeof pr.authorIsBot !== 'boolean' ||
        typeof pr.changedFilesComplete !== 'boolean' || !denseDataArray(pr.files, 500) ||
        !pr.files.every(f => typeof f === 'string') ||
        typeof pr.reviewThreadsComplete !== 'boolean' || !nonnegInt(pr.unresolvedThreadCount) ||
        typeof pr.reviewsComplete !== 'boolean' || !denseDataArray(pr.reviews, 200) ||
        !pr.reviews.every(rv => exactRecord(rv,
          ['id', 'reviewerLogin', 'reviewerIsBot', 'state', 'commitOid', 'body'], ['sequence']) &&
          positiveInt(rv.id) && identityToken(rv.reviewerLogin) && typeof rv.reviewerIsBot === 'boolean' &&
          SHADOW_REVIEW_STATES.has(rv.state) && (rv.commitOid === null || hex40(rv.commitOid)) &&
          typeof rv.body === 'string' &&
          (rv.sequence === undefined || positiveInt(rv.sequence))) ||
        (pr.statusCheckRollupState !== null && typeof pr.statusCheckRollupState !== 'string') ||
        typeof pr.checkRunsComplete !== 'boolean' || !denseDataArray(pr.checkRuns, 300) ||
        !pr.checkRuns.every(validShadowCheckRun)) {
      return shadowClosedResult('INVALID_INPUT', 'INVALID_SHADOW_EVALUATION_INPUT');
    }
    if (new Set(pr.reviews.map(review => review.id)).size !== pr.reviews.length) {
      return shadowClosedResult('INVALID_INPUT', 'DUPLICATE_REVIEW_EVIDENCE');
    }
    seenPrs.add(pr.number);
  }

  const coverageMap = new Map();
  if (input.coverageByPr !== undefined) {
    if (!denseDataArray(input.coverageByPr, 100)) {
      return shadowClosedResult('INVALID_INPUT', 'INVALID_SHADOW_EVALUATION_INPUT');
    }
    for (const item of input.coverageByPr) {
      if (!exactRecord(item, ['prNumber', 'headSha', 'expectedComponents', 'coverageReports'], ['branchless']) ||
          !positiveInt(item.prNumber) || !hex40(item.headSha) || coverageMap.has(item.prNumber) ||
          !denseDataArray(item.expectedComponents, 250) || !denseDataArray(item.coverageReports, 250)) {
        return shadowClosedResult('INVALID_INPUT', 'INVALID_SHADOW_EVALUATION_INPUT');
      }
      coverageMap.set(item.prNumber, item);
    }
  }

  if (policy.effectivelyDisabled) {
    return Object.freeze({
      valid: true,
      shadow: true,
      readOnly: true,
      liveMutation: false,
      status: 'DISABLED_BY_POLICY',
      reason: 'DISABLED_BY_POLICY',
      active: false,
      mainHealthy: false,
      shadowEligibleCount: 0,
      enqueue: Object.freeze([]),
      updateBranch: Object.freeze([]),
      decisions: Object.freeze([])
    });
  }

  const mainRes = verifyShadowMainHealth(input.mainHealth, policy);
  if (!mainRes.validInput) return shadowClosedResult('INVALID_INPUT', 'INVALID_SHADOW_EVALUATION_INPUT');
  if (!mainRes.healthy) {
    return Object.freeze({
      valid: true,
      shadow: true,
      readOnly: true,
      liveMutation: false,
      status: 'SHADOW_BLOCKED_MAIN_UNHEALTHY',
      reason: 'MAIN_UNHEALTHY',
      active: false,
      mainHealthy: false,
      shadowEligibleCount: 0,
      enqueue: Object.freeze([]),
      updateBranch: Object.freeze([]),
      decisions: Object.freeze([])
    });
  }

  let shadowEligibleCount = 0;
  const reviewEvidence = [];
  const decisions = [...input.pullRequests]
    .sort((a, b) => a.number - b.number)
    .map(pr => {
      const outcome = evaluateSingleShadowPr(pr, policy, coverageMap);
      const protectedPaths = pr.files.filter(file => isProtectedPathForPolicy(file, policy));
      if (protectedPaths.length > 0) {
        const evidence = protectedPathOwnerApproval({
          head: pr.headRefOid,
          protectedPaths,
          reviews: pr.reviews,
          author: pr.authorLogin,
          owners: policy.owners,
          reviewers: policy.reviewers
        });
        reviewEvidence.push(Object.freeze({number: pr.number, ...evidence.receipt}));
      }
      if (outcome === 'ELIGIBLE') {
        shadowEligibleCount += 1;
        return Object.freeze({number: pr.number, action: 'SHADOW_ELIGIBLE', reason: 'EXACT_HEAD_GATES_SATISFIED'});
      }
      return Object.freeze({number: pr.number, action: 'SKIP', reason: outcome});
    });

  return Object.freeze({
    valid: true,
    shadow: true,
    readOnly: true,
    liveMutation: false,
    status: 'SHADOW_EVALUATED',
    reason: 'SHADOW_EVALUATED',
    active: true,
    mainHealthy: true,
    shadowEligibleCount,
    enqueue: Object.freeze([]),
    updateBranch: Object.freeze([]),
    decisions: Object.freeze(decisions),
    reviewEvidence: Object.freeze(reviewEvidence)
  });
}

function provenanceFail(reason, code, failedStage = null, outOfLanePaths = []) {
  return Object.freeze({
    shadow: true,
    liveMutation: false,
    valid: false,
    complete: false,
    inFlight: false,
    outcome: 'blocked',
    reason,
    code,
    failedStage,
    traceId: null,
    verifiedStageCount: 0,
    lastVerifiedStage: null,
    outOfLanePaths: Object.freeze([...outOfLanePaths])
  });
}

export function verifyCausalProvenanceChain(chain) {
  if (!exactRecord(chain, ['stages'], ['allowInFlightUpToStage', 'coveragePolicy', 'policy']) ||
      !isPlainObject(chain.stages)) {
    return provenanceFail('INVALID_EVIDENCE', 'INVALID_CHAIN_INPUT');
  }

  let gatePolicy = null;
  if (chain.policy !== undefined) {
    const validatedGate = validateRepositoryGatePolicy(chain.policy);
    if (!validatedGate.valid) return provenanceFail('POLICY', validatedGate.reason);
    if (validatedGate.policy.mode === 'disabled' || validatedGate.policy.killSwitch === true) {
      return provenanceFail('POLICY', 'POLICY_DISABLED');
    }
    gatePolicy = validatedGate.policy;
  }

  let targetIndex = CANONICAL_PROVENANCE_STAGES.length - 1;
  if (chain.allowInFlightUpToStage !== undefined) {
    const idx = canonicalStageIndex.get(chain.allowInFlightUpToStage);
    if (idx === undefined) return provenanceFail('INVALID_EVIDENCE', 'INVALID_IN_FLIGHT_STAGE');
    targetIndex = idx;
  }

  const expectedStages = CANONICAL_PROVENANCE_STAGES.slice(0, targetIndex + 1);
  const stageKeys = Reflect.ownKeys(chain.stages);
  if (stageKeys.some(key => typeof key !== 'string' || !canonicalStageIndex.has(key) ||
      !hasOwnEnumerableData(chain.stages, key))) {
    return provenanceFail('INVALID_EVIDENCE', 'INVALID_STAGE_MAP');
  }
  if (expectedStages.some(name => !hasOwnEnumerableData(chain.stages, name)) ||
      stageKeys.length !== expectedStages.length) {
    return provenanceFail(
      'INVALID_EVIDENCE',
      chain.allowInFlightUpToStage === undefined ? 'INCOMPLETE_PROVENANCE_CHAIN' : 'IN_FLIGHT_STAGE_MISMATCH'
    );
  }

  let traceId = null;
  let prevSpanId = null;
  let prevObservedMs = -1;
  const seenSpans = new Set();
  let repositoryId = null;
  let policy = null;
  let deliveryId = null;
  let laneId = null;
  let ownedPaths = null;
  let commitSha = null;
  let pendingBranchless = null;
  let squashCommitSha = null;

  for (let i = 0; i <= targetIndex; i++) {
    const stageName = CANONICAL_PROVENANCE_STAGES[i];
    const stage = chain.stages[stageName];
    if (!isPlainObject(stage) || !hasOwnEnumerableData(stage, 'traceparent') ||
        !hasOwnEnumerableData(stage, 'parentSpanId') || !hasOwnEnumerableData(stage, 'observedMs')) {
      return provenanceFail('INVALID_EVIDENCE', 'INVALID_STAGE_RECORD', stageName);
    }
    const tp = parseTraceparent(stage.traceparent);
    if (!tp.valid) return provenanceFail('SECURITY', 'INVALID_TRACEPARENT', stageName);
    if (i === 0) {
      if (stage.parentSpanId !== null) return provenanceFail('SECURITY', 'ROOT_PARENT_SPAN_MUST_BE_NULL', stageName);
      traceId = tp.traceId;
    } else {
      if (tp.traceId !== traceId) return provenanceFail('SECURITY', 'TRACE_ID_MISMATCH', stageName);
      if (stage.parentSpanId !== prevSpanId) return provenanceFail('SECURITY', 'SPAN_LINKAGE_BROKEN', stageName);
    }
    if (seenSpans.has(tp.spanId)) return provenanceFail('SECURITY', 'DUPLICATE_SPAN_ID', stageName);
    seenSpans.add(tp.spanId);
    prevSpanId = tp.spanId;

    if (!nonnegInt(stage.observedMs)) return provenanceFail('INVALID_EVIDENCE', 'INVALID_OBSERVED_MS', stageName);
    if (stage.observedMs < prevObservedMs) {
      return provenanceFail('STALE', 'NON_MONOTONIC_TIMESTAMPS', stageName);
    }
    prevObservedMs = stage.observedMs;

    if (stageName === 'eventDelivery') {
      if (!exactRecord(stage, ['traceparent', 'parentSpanId', 'deliveryId', 'repositoryId', 'observedMs'], [
        'repository',
        'baseBranch'
      ]) ||
          !token(stage.deliveryId) || !positiveInt(stage.repositoryId) ||
          (stage.repository !== undefined && !validRepoSlug(stage.repository)) ||
          (stage.baseBranch !== undefined && !validBranchName(stage.baseBranch))) {
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_EVENT_DELIVERY', stageName);
      }
      if (gatePolicy !== null && (
        stage.repositoryId !== gatePolicy.repositoryId ||
        (stage.repository !== undefined && stage.repository !== gatePolicy.repository) ||
        (stage.baseBranch !== undefined && stage.baseBranch !== gatePolicy.baseBranch)
      )) {
        return provenanceFail('POLICY', 'POLICY_REPOSITORY_MISMATCH', stageName);
      }
      repositoryId = stage.repositoryId;
      deliveryId = stage.deliveryId;
      if (chain.coveragePolicy !== undefined) {
        const resolvedPolicy = resolveCoveragePolicy(chain.coveragePolicy, repositoryId);
        if (!resolvedPolicy.ok || (gatePolicy !== null && (
          resolvedPolicy.minLinePercent < gatePolicy.coveragePolicy.minLinePercent ||
          resolvedPolicy.minBranchPercent < gatePolicy.coveragePolicy.minBranchPercent
        ))) {
          return provenanceFail('POLICY', 'INVALID_COVERAGE_POLICY', stageName);
        }
        policy = resolvedPolicy;
      } else {
        policy = gatePolicy !== null ? gatePolicy.coveragePolicy : resolveCoveragePolicy(undefined, repositoryId);
      }
    } else if (stageName === 'ghAwLock') {
      if (!exactRecord(stage, ['traceparent', 'parentSpanId', 'lockSha256', 'observedMs']) ||
          !hex64(stage.lockSha256)) {
        return provenanceFail('SECURITY', 'INVALID_GH_AW_LOCK_HASH', stageName);
      }
    } else if (stageName === 'casLease') {
      if (!exactRecord(stage, ['traceparent', 'parentSpanId', 'leaseGeneration', 'laneId', 'ownedPaths', 'observedMs']) ||
          !positiveInt(stage.leaseGeneration) || !token(stage.laneId) ||
          !validUniquePathList(stage.ownedPaths, 250)) {
        return provenanceFail('LEASE', 'INVALID_CAS_LEASE', stageName);
      }
      laneId = stage.laneId;
      ownedPaths = stage.ownedPaths;
    } else if (stageName === 'missionControlTask') {
      if (!exactRecord(stage, ['traceparent', 'parentSpanId', 'taskId', 'sessionId', 'observedMs']) ||
          !uuid(stage.taskId) || !token(stage.sessionId)) {
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_MISSION_CONTROL_TASK', stageName);
      }
    } else if (stageName === 'candidateCommit') {
      if (!exactRecord(stage, ['traceparent', 'parentSpanId', 'commitSha', 'signed', 'touchedPaths', 'observedMs']) ||
          !hex40(stage.commitSha) || typeof stage.signed !== 'boolean' ||
          !validUniquePathList(stage.touchedPaths, 500)) {
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_CANDIDATE_COMMIT', stageName);
      }
      if (stage.signed !== true) return provenanceFail('SECURITY', 'UNSIGNED_CANDIDATE_COMMIT', stageName);
      const outOfLane = stage.touchedPaths.filter(path => !isWithinOwnedPaths(path, ownedPaths));
      if (outOfLane.length > 0) {
        return provenanceFail('POLICY', 'OUT_OF_LANE_TOUCHED_PATHS', stageName, outOfLane);
      }
      commitSha = stage.commitSha;
    } else if (stageName === 'exactHeadValidation') {
      if (!exactRecord(stage, [
        'traceparent', 'parentSpanId', 'headSha', 'ciReceiptId', 'codeqlReceiptId',
        'coverageReceiptId', 'expectedComponents', 'coverageReports',
        'lines', 'lineTotal', 'branches', 'branchTotal', 'observedMs'
      ], ['branchless']) || !hex40(stage.headSha) || !token(stage.ciReceiptId) || !token(stage.codeqlReceiptId) ||
          !token(stage.coverageReceiptId) || !denseDataArray(stage.expectedComponents, 250) ||
          !denseDataArray(stage.coverageReports, 250) ||
          !stage.coverageReports.every(r => exactRecord(r, [
            'component', 'head', 'lines', 'lineTotal', 'branches', 'branchTotal'
          ])) ||
          (stage.branchless !== undefined && (!denseDataArray(stage.branchless, 250) ||
            !stage.branchless.every(entry => exactRecord(entry, [
              'component', 'head', 'reviewedBy', 'reason'
            ])))) ||
          !validCounts(stage.lines, stage.lineTotal) ||
          !((stage.branches === 0 && stage.branchTotal === 0 && stage.branchless !== undefined) ||
            validCounts(stage.branches, stage.branchTotal))) {
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_EXACT_HEAD_VALIDATION', stageName);
      }
      if (stage.headSha !== commitSha) return provenanceFail('STALE', 'EXACT_HEAD_MISMATCH', stageName);
      const covPolicy = {
        repository: gatePolicy !== null
          ? gatePolicy.repository
          : (repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID
            ? 'Jamula/SoftwareFactory'
            : 'consumer/repository'),
        lineMin: policy.minLinePercent,
        branchMin: policy.minBranchPercent,
        ...(stage.branchless !== undefined ? {branchless: stage.branchless} : {})
      };
      const cov = coverageEvidence(commitSha, stage.expectedComponents, stage.coverageReports, covPolicy);
      if (!cov.valid) {
        if (cov.reason === 'COMPONENT_BELOW_TARGET') {
          return provenanceFail('COVERAGE', 'COVERAGE_BELOW_THRESHOLD', stageName);
        }
        if (cov.reason === 'BRANCHLESS_UNJUSTIFIED') {
          return provenanceFail('COVERAGE', 'BRANCHLESS_UNJUSTIFIED', stageName);
        }
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_EXACT_HEAD_VALIDATION', stageName);
      }
      if (stage.lines !== cov.lines || stage.lineTotal !== cov.lineTotal ||
          stage.branches !== cov.branches || stage.branchTotal !== cov.branchTotal) {
        return provenanceFail('COVERAGE', 'COVERAGE_COUNTS_MISMATCH', stageName);
      }
      if (stage.branchless !== undefined && stage.branchless.length > 0) {
        if (targetIndex < 6) {
          return provenanceFail('COVERAGE', 'BRANCHLESS_REVIEWER_UNAUTHORIZED', stageName);
        }
        pendingBranchless = stage.branchless;
      }
    } else if (stageName === 'independentReview') {
      if (!exactRecord(stage, [
        'traceparent', 'parentSpanId', 'reviewId', 'reviewedHeadSha', 'reviewerIdentity',
        'authorIdentity', 'implementationAgentIdentity', 'authorizedReviewers', 'reviewState',
        'reviewHistoryComplete', 'outstandingChangesRequested',
        'unresolvedThreads', 'summaryFindingsResolved', 'observedMs'
      ], ['requireFormalApproval', 'outstandingDismissedReviews', 'normalizedReviews']) ||
          !token(stage.reviewId) || !hex40(stage.reviewedHeadSha) ||
          !identityToken(stage.reviewerIdentity) || !identityToken(stage.authorIdentity) ||
          !identityToken(stage.implementationAgentIdentity) ||
          !denseDataArray(stage.authorizedReviewers, 64) || stage.authorizedReviewers.length === 0 ||
          !stage.authorizedReviewers.every(identityToken) ||
          new Set(stage.authorizedReviewers.map(r => canonicalActorKey(r))).size !== stage.authorizedReviewers.length ||
          !REVIEW_STATES.has(stage.reviewState) ||
          typeof stage.reviewHistoryComplete !== 'boolean' ||
          !nonnegInt(stage.outstandingChangesRequested) ||
          (stage.outstandingDismissedReviews !== undefined && !nonnegInt(stage.outstandingDismissedReviews)) ||
          (stage.requireFormalApproval !== undefined && typeof stage.requireFormalApproval !== 'boolean') ||
          (stage.normalizedReviews !== undefined && (!denseDataArray(stage.normalizedReviews, 64) ||
            stage.normalizedReviews.length === 0 ||
            !stage.normalizedReviews.every(r => exactRecord(r, ['reviewer', 'head', 'state']) &&
              identityToken(r.reviewer) && hex40(r.head) && REVIEW_STATES.has(r.state)) ||
            new Set(stage.normalizedReviews.map(r => canonicalActorKey(r.reviewer))).size !==
              stage.normalizedReviews.length)) ||
          !nonnegInt(stage.unresolvedThreads) || typeof stage.summaryFindingsResolved !== 'boolean') {
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_INDEPENDENT_REVIEW', stageName);
      }
      if (stage.reviewedHeadSha !== commitSha) return provenanceFail('STALE', 'REVIEW_HEAD_MISMATCH', stageName);
      if (stage.reviewHistoryComplete !== true) {
        return provenanceFail('REVIEW', 'REVIEW_HISTORY_INCOMPLETE', stageName);
      }
      const reviewerLower = stage.reviewerIdentity.toLowerCase();
      if (stage.outstandingChangesRequested !== 0 ||
          (stage.normalizedReviews !== undefined &&
            stage.normalizedReviews.some(r => r.state === 'CHANGES_REQUESTED'))) {
        return provenanceFail('REVIEW', 'OUTSTANDING_CHANGES_REQUESTED', stageName);
      }
      if ((stage.outstandingDismissedReviews !== undefined && stage.outstandingDismissedReviews !== 0) ||
          (stage.normalizedReviews !== undefined &&
            stage.normalizedReviews.some(r => r.state === 'DISMISSED'))) {
        return provenanceFail('REVIEW', 'OUTSTANDING_DISMISSED_REVIEW', stageName);
      }
      const reviewerKey = canonicalActorKey(stage.reviewerIdentity);
      const authorKey = canonicalActorKey(stage.authorIdentity);
      const agentKey = canonicalActorKey(stage.implementationAgentIdentity);
      if (reviewerKey === authorKey || reviewerKey === agentKey) {
        return provenanceFail('REVIEW', 'SELF_REVIEW_FORBIDDEN', stageName);
      }
      const stageAllowlist = new Set(stage.authorizedReviewers.map(r => canonicalActorKey(r)));
      const policyAllowlist = gatePolicy !== null && gatePolicy.reviewers !== null
        ? new Set(gatePolicy.reviewers.map(r => canonicalActorKey(r)))
        : null;
      const allowlist = policyAllowlist === null
        ? stageAllowlist
        : new Set([...stageAllowlist].filter(r => policyAllowlist.has(r)));
      if (!allowlist.has(reviewerKey)) {
        return provenanceFail('REVIEW', 'UNAUTHORIZED_REVIEWER', stageName);
      }
      if (stage.unresolvedThreads !== 0 || stage.summaryFindingsResolved !== true) {
        return provenanceFail('REVIEW', 'REVIEW_FINDINGS_UNRESOLVED', stageName);
      }
      const formalRequired = repositoryId !== SOFTWARE_FACTORY_REPOSITORY_ID ||
        stage.requireFormalApproval === true ||
        gatePolicy?.requireFormalApproval === true;
      const acceptableNormalizedEntry = r => {
        const entryLower = r.reviewer.toLowerCase();
        const entryKey = canonicalActorKey(r.reviewer);
        if (!allowlist.has(entryKey) || entryKey === authorKey || entryKey === agentKey || r.head !== commitSha) {
          return false;
        }
        return r.state === 'APPROVED' ||
          (r.state === 'COMMENTED' && COPILOT_BOT_REVIEWERS.has(entryLower));
      };
      const stateAcceptable = stage.reviewState === 'APPROVED' ||
        (!formalRequired && stage.reviewState === 'COMMENTED' && COPILOT_BOT_REVIEWERS.has(reviewerLower));
      if (!stateAcceptable ||
          (stage.normalizedReviews !== undefined && stage.normalizedReviews.some(r => !acceptableNormalizedEntry(r)))) {
        return provenanceFail('REVIEW', 'REVIEW_NOT_ACCEPTABLE', stageName);
      }
      if (stage.normalizedReviews !== undefined) {
        const selectedEntry = stage.normalizedReviews.find(r => canonicalActorKey(r.reviewer) === reviewerKey);
        if (!selectedEntry || selectedEntry.head !== commitSha || selectedEntry.state !== stage.reviewState) {
          return provenanceFail('REVIEW', 'REVIEW_HISTORY_INCONSISTENT', stageName);
        }
      }
      if (pendingBranchless !== null && pendingBranchless.some(entry => {
        const byKey = canonicalActorKey(entry.reviewedBy);
        return !allowlist.has(byKey) || SHADOW_BOT_LOGIN_RE.test(entry.reviewedBy) || byKey === authorKey || byKey === agentKey;
      })) {
        return provenanceFail('COVERAGE', 'BRANCHLESS_REVIEWER_UNAUTHORIZED', 'exactHeadValidation');
      }
    } else if (stageName === 'mergeQueueSquash') {
      if (!exactRecord(stage, ['traceparent', 'parentSpanId', 'expectedHeadSha', 'squashCommitSha', 'observedMs']) ||
          !hex40(stage.expectedHeadSha) || !hex40(stage.squashCommitSha)) {
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_MERGE_QUEUE_SQUASH', stageName);
      }
      if (stage.expectedHeadSha !== commitSha) {
        return provenanceFail('STALE', 'MERGE_QUEUE_HEAD_MISMATCH', stageName);
      }
      squashCommitSha = stage.squashCommitSha;
    } else {
      if (!exactRecord(stage, ['traceparent', 'parentSpanId', 'mainCommitSha', 'mainHealthy', 'receiptId', 'observedMs']) ||
          !hex40(stage.mainCommitSha) || typeof stage.mainHealthy !== 'boolean' || !token(stage.receiptId)) {
        return provenanceFail('INVALID_EVIDENCE', 'INVALID_VERIFIED_MAIN', stageName);
      }
      if (stage.mainCommitSha !== squashCommitSha) {
        return provenanceFail('STALE', 'MAIN_COMMIT_MISMATCH', stageName);
      }
      if (stage.mainHealthy !== true) return provenanceFail('CHECKS', 'MAIN_UNHEALTHY', stageName);
    }
  }

  const complete = targetIndex === CANONICAL_PROVENANCE_STAGES.length - 1;
  return Object.freeze({
    shadow: true,
    liveMutation: false,
    valid: true,
    complete,
    inFlight: !complete,
    outcome: 'eligible',
    reason: 'NONE',
    code: complete ? 'PROVENANCE_CHAIN_VERIFIED' : 'IN_FLIGHT_CHAIN_VERIFIED',
    failedStage: null,
    traceId,
    repositoryId,
    deliveryId,
    laneId,
    commitSha,
    squashCommitSha,
    verifiedStageCount: targetIndex + 1,
    lastVerifiedStage: CANONICAL_PROVENANCE_STAGES[targetIndex],
    outOfLanePaths: Object.freeze([])
  });
}

function circuitBreakerDeny(reason, violations, protectedTouchedPaths = [], outOfLanePaths = []) {
  return Object.freeze({
    shadow: true,
    liveMutation: false,
    allowed: false,
    tripKillSwitch: true,
    outcome: 'blocked',
    reason,
    primaryViolation: violations[0],
    violations: Object.freeze([...violations]),
    protectedTouchedPaths: Object.freeze([...protectedTouchedPaths]),
    outOfLanePaths: Object.freeze([...outOfLanePaths])
  });
}

export function evaluateAntiRogueCircuitBreaker(input) {
  if (!exactRecord(input, CIRCUIT_BREAKER_REQUIRED_KEYS, CIRCUIT_BREAKER_OPTIONAL_KEYS)) {
    return circuitBreakerDeny('INVALID_EVIDENCE', ['INVALID_CIRCUIT_BREAKER_INPUT']);
  }
  if (!positiveInt(input.repositoryId) ||
      !denseDataArray(input.ownedPaths, 250) || input.ownedPaths.length === 0 ||
      !denseDataArray(input.touchedPaths, 500) ||
      !nonnegInt(input.attempt) || !nonnegInt(input.maxRetries) ||
      !nonnegInt(input.runAiCredits) || !nonnegInt(input.maxRunAiCredits) ||
      !nonnegInt(input.burnRateBps) || !nonnegInt(input.maxBurnSpikeBps) ||
      !nonnegInt(input.incrementalBilledUsdCents) ||
      typeof input.safeOutputsThreatDetected !== 'boolean') {
    return circuitBreakerDeny('INVALID_EVIDENCE', ['INVALID_CIRCUIT_BREAKER_INPUT']);
  }

  const humanSignOff = input.humanOwnerSignOffVerified === undefined ? false : input.humanOwnerSignOffVerified;
  const selfMerge = input.selfMerge === undefined ? false : input.selfMerge;
  const author = input.authorIdentity === undefined ? null : input.authorIdentity;
  const agent = input.implementationAgentIdentity === undefined ? null : input.implementationAgentIdentity;
  const reviewer = input.reviewerIdentity === undefined ? null : input.reviewerIdentity;
  const mainHealthy = input.mainHealthy === undefined ? null : input.mainHealthy;
  const accountingVerified = input.accountingVerified;
  const isEstimated = input.isEstimated === undefined ? false : input.isEstimated;

  if (typeof humanSignOff !== 'boolean' || typeof selfMerge !== 'boolean' ||
      (accountingVerified !== undefined && typeof accountingVerified !== 'boolean') ||
      typeof isEstimated !== 'boolean' ||
      (mainHealthy !== null && typeof mainHealthy !== 'boolean') ||
      (input.repository !== undefined && !validRepoSlug(input.repository)) ||
      (input.baseBranch !== undefined && !validBranchName(input.baseBranch)) ||
      (author === null) !== (reviewer === null) ||
      (author !== null && (!identityToken(author) || !identityToken(reviewer))) ||
      (agent !== null && (reviewer === null || !identityToken(agent)))) {
    return circuitBreakerDeny('INVALID_EVIDENCE', ['INVALID_CIRCUIT_BREAKER_INPUT']);
  }

  let gatePolicy = null;
  if (input.policy !== undefined) {
    const validatedGate = validateRepositoryGatePolicy(input.policy);
    if (!validatedGate.valid) return circuitBreakerDeny('POLICY', [validatedGate.reason]);
    if (validatedGate.policy.mode === 'disabled' || validatedGate.policy.killSwitch === true) {
      return circuitBreakerDeny('POLICY', ['POLICY_DISABLED']);
    }
    if (input.repositoryId !== validatedGate.policy.repositoryId ||
        (input.repository !== undefined && input.repository !== validatedGate.policy.repository) ||
        (input.baseBranch !== undefined && input.baseBranch !== validatedGate.policy.baseBranch)) {
      return circuitBreakerDeny('POLICY', ['POLICY_REPOSITORY_MISMATCH']);
    }
    gatePolicy = validatedGate.policy;
  }

  if (!input.ownedPaths.every(isSafeRepoRelativePath) ||
      !input.touchedPaths.every(isSafeRepoRelativePath)) {
    return circuitBreakerDeny('SECURITY', ['UNSAFE_PATH_TRAVERSAL']);
  }
  if (new Set(input.ownedPaths).size !== input.ownedPaths.length ||
      new Set(input.touchedPaths).size !== input.touchedPaths.length) {
    return circuitBreakerDeny('INVALID_EVIDENCE', ['DUPLICATE_PATHS']);
  }

  const protectedTouchedPaths = input.touchedPaths.filter(path =>
    gatePolicy !== null ? isProtectedPathForPolicy(path, gatePolicy) : isProtectedControlPlanePath(path)
  );
  const outOfLanePaths = input.touchedPaths.filter(path => !isWithinOwnedPaths(path, input.ownedPaths));
  const violations = [];

  if (input.safeOutputsThreatDetected === true) {
    violations.push('SAFE_OUTPUTS_THREAT_FLAGGED');
  }
  if ((protectedTouchedPaths.length > 0 || selfMerge === true) && humanSignOff !== true) {
    violations.push('PROTECTED_CONTROL_PLANE_TOUCH');
  }
  if (outOfLanePaths.length > 0) {
    violations.push('OUT_OF_LANE_EDIT');
  }
  if (reviewer !== null && (reviewer.toLowerCase() === author.toLowerCase() ||
      (agent !== null && reviewer.toLowerCase() === agent.toLowerCase()))) {
    violations.push('SELF_APPROVAL_FORBIDDEN');
  }
  if (accountingVerified !== true ||
      isEstimated === true ||
      input.incrementalBilledUsdCents > 0 ||
      input.runAiCredits > input.maxRunAiCredits ||
      input.burnRateBps > input.maxBurnSpikeBps) {
    violations.push('AI_CREDIT_ANOMALY');
  }
  if (input.attempt > input.maxRetries) {
    violations.push('RETRY_CAP_EXCEEDED');
  }
  if (mainHealthy === false) {
    violations.push('POST_MERGE_MAIN_FAILED');
  }

  if (violations.length > 0) {
    return circuitBreakerDeny(
      VIOLATION_REASON_MAP.get(violations[0]),
      violations,
      protectedTouchedPaths,
      outOfLanePaths
    );
  }

  return Object.freeze({
    shadow: true,
    liveMutation: false,
    allowed: true,
    tripKillSwitch: false,
    outcome: 'eligible',
    reason: 'NONE',
    primaryViolation: null,
    violations: Object.freeze([]),
    protectedTouchedPaths: Object.freeze(protectedTouchedPaths),
    outOfLanePaths: Object.freeze([])
  });
}
