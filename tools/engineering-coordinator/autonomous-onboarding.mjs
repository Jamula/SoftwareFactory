import {types} from 'node:util';
import {
  auditOnboardingIssuesAndMilestones,
  buildReadOnlyOnboardingPlan,
  evaluateConsumerGoApproval,
  VERIFIED_REUSABLE_WORKFLOW_PINS,
  validGitBranchName
} from '../engineering-factory/consumer-onboarding.mjs';
import {budgetDecision, verifyHardStopReceipt} from '../engineering-factory/budget.mjs';
import {MAX_CREDIT_COUNT} from '../engineering-factory/cloud-agent-admission.mjs';
import {coverageEvidence} from '../engineering-factory/coverage-evidence.mjs';
import {auditRepositoryIssueReadiness} from '../engineering-factory/issue-event.mjs';

export const AUTONOMOUS_ONBOARDING_CONTRACT_VERSION = 1;
export const REQUIRED_STAGE1_COMPONENTS = Object.freeze([
  'reusable-automode-enqueue',
  'reusable-kpi-telemetry',
  'reusable-board-pages'
]);
export const STAGE1_ISSUE_TEMPLATE_PATH = '.github/ISSUE_TEMPLATE/factory-task.yml';
export const GHAW_ONBOARDING_WORKFLOW_CONTRACT = Object.freeze({
  version: 2,
  enabled: false,
  preInferenceAdmission: Object.freeze({
    name: 'pre-inference-admission',
    evidenceVariable: 'FACTORY_GHAW_ONBOARDING_ADMISSION_EVIDENCE',
    evaluator: 'evaluateGhAwPreInferenceAdmission',
    runsBeforeAgent: true,
    requiresVerifiedAccounting: true,
    rejectsEstimatedAccounting: true,
    requiresIncludedCapacity: true,
    requiresZeroDollarHardStop: true
  }),
  safeOutputs: Object.freeze({
    staged: true,
    maxAiCredits: 100,
    maxDailyAiCredits: 1_000
  }),
  discoveryJob: Object.freeze({
    name: 'stage-0-discovery',
    maxDurationMs: 300_000,
    permissions: Object.freeze({
      contents: 'read',
      issues: 'read',
      pullRequests: 'read',
      checks: 'read',
      actions: 'read'
    }),
    mutations: false,
    receivesUntrustedInput: true
  }),
  writeJob: Object.freeze({
    name: 'stage-1-reviewable-pr',
    separateFromDiscovery: true,
    enabled: false,
    requiresOwnerApproval: true,
    permissions: Object.freeze({
      contents: 'write',
      pullRequests: 'write'
    }),
    runsAfterThreatScan: true
  }),
  untrustedInput: Object.freeze({
    metadataOnly: true,
    shellExecution: false,
    forwardedToWriteJob: false
  })
});

export const AUTONOMOUS_ONBOARDING_STATE_MACHINE = Object.freeze({
  stage0: Object.freeze({
    stage: 'stage-0-discovery',
    nextStage: 'stage-1-disabled-wiring',
    ownerAuthorizationRequired: true,
    liveActivation: false
  }),
  stage1: Object.freeze({
    stage: 'stage-1-disabled-wiring',
    nextStage: 'stage-2-owner-gated-go',
    ownerAuthorizationRequired: true,
    liveActivation: false
  }),
  stage2: Object.freeze({
    stage: 'stage-2-owner-gated-go',
    nextStage: null,
    ownerAuthorizationRequired: true,
    liveActivation: false
  })
});

const MAX_EVIDENCE_AGE_MS = 300_000;
const MAX_PRE_INFERENCE_ACCOUNTING_AGE_MS = 60_000;
const MAX_STAGE1_CLOCK_SKEW_MS = 60_000;
const MAX_SNAPSHOT_DEPTH = 16;
const MAX_COVERAGE_REPORTS = 250;
const MAX_COMPONENT_COVERAGE_COUNT = 100_000_000;
const MAX_ONBOARDING_RUN_AI_CREDITS = 200;
const MAX_REPOSITORY_COVERAGE_COUNT =
  MAX_COVERAGE_REPORTS * MAX_COMPONENT_COVERAGE_COUNT;
const MAX_GHAW_SOFT_CAP_CREDITS = MAX_CREDIT_COUNT;
const TRUSTED_BILLED_ACCOUNT_SCOPE = 'consumer-repo-owner-account';
const HARD_STOP_PRODUCT_SCOPES = Object.freeze([
  'actions-compute',
  'artifact-storage',
  'cloud-sandbox',
  'ai-credits'
]);
const PROTECTED_PREFIXES = Object.freeze([
  '.github/workflows',
  '.github/softwarefactory-policy.json',
  'tools/engineering-factory',
  'tools/engineering-coordinator'
]);
const allowedComponents = new Set([
  ...REQUIRED_STAGE1_COMPONENTS,
  'copilot-setup-steps'
]);
const KNOWN_BOT_BASE_LOGINS = new Set([
  'copilot-swe-agent',
  'copilot-pull-request-reviewer',
  'anthropic-code-agent',
  'openai-code-agent',
  'chatgpt-codex-connector',
  'github-actions'
]);

const denied = (stage, reason, extra = {}) => Object.freeze({
  valid: false,
  ready: false,
  stage,
  reason,
  readOnly: true,
  offline: true,
  mutatesGitHub: false,
  liveTransitionImplemented: false,
  ...extra
});

const dataObject = (value, maxKeys = 64) => {
  if (value === null || typeof value !== 'object' || types.isProxy(value) ||
      Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length <= maxKeys && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === 'string' && descriptor && descriptor.enumerable &&
      Object.hasOwn(descriptor, 'value');
  });
};

const denseArray = (value, max = 256) => {
  if (types.isProxy(value) || !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype || value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1) return false;
  return Array.from({length: value.length}, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  }).every(Boolean);
};

const INVALID_SNAPSHOT = Symbol('invalid-snapshot');

function canonicalSnapshot(value) {
  const memo = new WeakMap();
  const snapshot = canonicalSnapshotValue(value, new Set(), 0, memo);
  return snapshot === INVALID_SNAPSHOT ? INVALID_SNAPSHOT : snapshot.value;
}

function canonicalSnapshotValue(value, ancestors, depth, memo) {
  if (depth > MAX_SNAPSHOT_DEPTH) return INVALID_SNAPSHOT;
  if (value === null || ['string', 'boolean', 'number', 'undefined'].includes(typeof value)) {
    return typeof value === 'number' && !Number.isFinite(value)
      ? INVALID_SNAPSHOT
      : {value, height: 0};
  }
  if (typeof value !== 'object' || types.isProxy(value)) return INVALID_SNAPSHOT;
  if (ancestors.has(value)) return INVALID_SNAPSHOT;
  const memoized = memo.get(value);
  if (memoized !== undefined) {
    return depth + memoized.height <= MAX_SNAPSHOT_DEPTH ? memoized : INVALID_SNAPSHOT;
  }

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(value);
  let height = 0;
  if (Array.isArray(value)) {
    if (!denseArray(value, 512)) return INVALID_SNAPSHOT;
    const copy = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      const item = canonicalSnapshotValue(descriptor.value, nextAncestors, depth + 1, memo);
      if (item === INVALID_SNAPSHOT) return INVALID_SNAPSHOT;
      copy.push(item.value);
      height = Math.max(height, item.height + 1);
    }
    const frozen = Object.freeze(copy);
    const snapshot = {value: frozen, height};
    memo.set(value, snapshot);
    return snapshot;
  }
  if (!dataObject(value, 512)) return INVALID_SNAPSHOT;
  const copy = {};
  for (const key of Reflect.ownKeys(value).sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    const item = canonicalSnapshotValue(descriptor.value, nextAncestors, depth + 1, memo);
    if (item === INVALID_SNAPSHOT) return INVALID_SNAPSHOT;
    Object.defineProperty(copy, key, {
      value: item.value,
      enumerable: true,
      configurable: false,
      writable: false
    });
    height = Math.max(height, item.height + 1);
  }
  const frozen = Object.freeze(copy);
  const snapshot = {value: frozen, height};
  memo.set(value, snapshot);
  return snapshot;
}

function exactDataEqual(left, right, depth = 0, state = undefined) {
  if (depth > MAX_SNAPSHOT_DEPTH) return false;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return Object.is(left, right);
  }
  if (types.isProxy(left) || types.isProxy(right)) return false;
  state ??= {
    leftToRight: new WeakMap(),
    rightToLeft: new WeakMap(),
    active: new WeakMap(),
    memo: new WeakMap()
  };
  const mappedRight = state.leftToRight.get(left);
  if (mappedRight !== undefined && mappedRight !== right) return false;
  const mappedLeft = state.rightToLeft.get(right);
  if (mappedLeft !== undefined && mappedLeft !== left) return false;
  const rightDepths = state.memo.get(left)?.get(right);
  if (rightDepths?.has(depth)) return rightDepths.get(depth);
  const activeRights = state.active.get(left);
  if (activeRights?.has(right)) return false;
  state.leftToRight.set(left, right);
  state.rightToLeft.set(right, left);
  const active = activeRights ?? new WeakSet();
  active.add(right);
  state.active.set(left, active);
  let equal = false;
  if (Array.isArray(left) || Array.isArray(right)) {
    equal = denseArray(left, 512) && denseArray(right, 512) &&
      left.length === right.length &&
      left.every((item, index) => exactDataEqual(item, right[index], depth + 1, state));
  } else if (dataObject(left, 512) && dataObject(right, 512)) {
    const leftKeys = Reflect.ownKeys(left);
    const rightKeys = Reflect.ownKeys(right);
    equal = leftKeys.length === rightKeys.length &&
      leftKeys.every(key => Object.hasOwn(right, key) &&
        exactDataEqual(left[key], right[key], depth + 1, state));
  }
  active.delete(right);
  const rightMemo = state.memo.get(left) ?? new WeakMap();
  const depths = rightMemo.get(right) ?? new Map();
  depths.set(depth, equal);
  rightMemo.set(right, depths);
  state.memo.set(left, rightMemo);
  return equal;
}

const exact = (value, required, optional = []) => {
  if (!dataObject(value, required.length + optional.length)) return false;
  const allowed = new Set([...required, ...optional]);
  return required.every(key => Object.hasOwn(value, key)) &&
    Reflect.ownKeys(value).every(key => allowed.has(key));
};

const repoSlug = value => typeof value === 'string' && value.length <= 200 &&
  !value.includes('..') && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);
const token = (value, max = 120) => typeof value === 'string' &&
  value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const branchName = validGitBranchName;
const positive = value => Number.isSafeInteger(value) && value > 0;
const time = value => Number.isSafeInteger(value) && value >= 0;
const sha40 = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const percent = value => typeof value === 'number' &&
  Number.isFinite(value) && value >= 0 && value <= 100;
const nonNegative = value => Number.isSafeInteger(value) && value >= 0;
const repoPath = value => token(value, 240) && !value.startsWith('/') &&
  !value.includes('\\') && !value.includes(':') &&
  !value.split('/').some(part => part.length === 0 || part === '.' || part === '..');
const identity = value => value.toLowerCase();
const isBotLogin = value => {
  const lower = identity(value);
  return lower.endsWith('[bot]') || KNOWN_BOT_BASE_LOGINS.has(lower);
};
const reviewerSetsMatch = (left, right) => {
  const leftSet = new Set(left.map(identity));
  const rightSet = new Set(right.map(identity));
  return leftSet.size === rightSet.size && [...leftSet].every(value => rightSet.has(value));
};
const checkListsMatch = (left, right) => {
  if (left.length !== right.length) return false;
  const leftSet = new Set(left.map(item => `${item.appId}\0${item.name}`));
  const rightSet = new Set(right.map(item => `${item.appId}\0${item.name}`));
  return leftSet.size === left.length && rightSet.size === right.length &&
    [...leftSet].every(item => rightSet.has(item));
};
const isFresh = (observedAtMs, nowMs, maxAgeMs) =>
  time(observedAtMs) && observedAtMs <= nowMs && nowMs - observedAtMs <= maxAgeMs;
const stageTransition = (definition, repository, repositoryId) => Object.freeze({
  from: definition.stage,
  to: definition.nextStage,
  repository,
  repositoryId,
  ownerAuthorizationRequired: definition.ownerAuthorizationRequired,
  ownerAuthorized: true,
  liveActivation: definition.liveActivation
});
const validStageTransition = (value, definition, repository, repositoryId) =>
  exact(value, [
    'from', 'to', 'repository', 'repositoryId',
    'ownerAuthorizationRequired', 'ownerAuthorized', 'liveActivation'
  ]) &&
  repoSlug(value.repository) &&
  positive(value.repositoryId) &&
  repoSlug(repository) &&
  positive(repositoryId) &&
  value.from === definition.stage &&
  value.to === definition.nextStage &&
  value.repository === repository &&
  value.repositoryId === repositoryId &&
  value.ownerAuthorizationRequired === true &&
  value.ownerAuthorized === true &&
  value.liveActivation === false;
const onboardingObservedWindowMs = (stage0) => {
  const evidence = stage0.evidence;
  const observedAt = [
    stage0.discovery.observedAtMs,
    evidence.repository.observedAtMs,
    evidence.ruleset.observedAtMs,
    evidence.issues.observedAtMs,
    evidence.coverage.observedAtMs,
    evidence.budget.observedAtMs,
    evidence.budget.hardStopReceipt.observedMs,
    evidence.privacy.observedAtMs
  ];
  return stage0.nowMs - Math.min(...observedAt);
};
const isProtectedPath = path => PROTECTED_PREFIXES.some(prefix =>
  identity(path) === prefix || identity(path).startsWith(`${prefix}/`));
const pathInventory = value => denseArray(value, 256) &&
  value.every(entry => repoPath(entry)) &&
  new Set(value.map(identity)).size === value.length;
const pathsCollide = (left, right) => {
  const normalizedLeft = identity(left);
  const normalizedRight = identity(right);
  return normalizedLeft === normalizedRight ||
    normalizedLeft.startsWith(`${normalizedRight}/`) ||
    normalizedRight.startsWith(`${normalizedLeft}/`);
};
const ISSUE_TEMPLATE_CONTENT = `name: Factory task
description: Bounded, evidence-ready SoftwareFactory task
title: "[P?] "
labels: []
body:
  - type: textarea
    id: entry-criteria
    attributes:
      label: Entry Criteria
    validations:
      required: true
  - type: textarea
    id: exit-criteria
    attributes:
      label: Exit Criteria
    validations:
      required: true
  - type: textarea
    id: success
    attributes:
      label: What Success Looks Like
    validations:
      required: true
`;

function validCheckList(value) {
  return denseArray(value, 32) && value.every(item =>
    exact(item, ['name', 'appId']) && token(item.name, 160) && positive(item.appId));
}

function validPerProductAttribution(value) {
  return exact(value, [
    'actionsComputeAndStorageRepoAttributed',
    'copilotAndAiCreditsRepoAttributedByPlatform'
  ]) &&
    typeof value.actionsComputeAndStorageRepoAttributed === 'boolean' &&
    typeof value.copilotAndAiCreditsRepoAttributedByPlatform === 'boolean';
}

function validBillingAttribution(value) {
  return exact(value, [
    'actionsCompute', 'artifactStorage', 'cloudSandbox', 'aiCredits',
    'accountHardStopStatus'
  ]) &&
    exact(value.actionsCompute, ['attributionScope', 'billedEntityScope']) &&
    token(value.actionsCompute.attributionScope, 32) &&
    token(value.actionsCompute.billedEntityScope, 64) &&
    exact(value.artifactStorage, ['attributionScope', 'billedEntityScope']) &&
    token(value.artifactStorage.attributionScope, 32) &&
    token(value.artifactStorage.billedEntityScope, 64) &&
    exact(value.cloudSandbox, ['attributionScope', 'sandboxSeconds']) &&
    token(value.cloudSandbox.attributionScope, 32) &&
    (value.cloudSandbox.sandboxSeconds === null || nonNegative(value.cloudSandbox.sandboxSeconds)) &&
    exact(value.aiCredits, [
      'attributionScope', 'aiCreditsUsed', 'incrementalBilledUsdCents'
    ]) &&
    token(value.aiCredits.attributionScope, 32) &&
    (value.aiCredits.aiCreditsUsed === null || nonNegative(value.aiCredits.aiCreditsUsed)) &&
    (value.aiCredits.incrementalBilledUsdCents === null ||
      nonNegative(value.aiCredits.incrementalBilledUsdCents)) &&
    token(value.accountHardStopStatus, 32);
}

function validHardStopReceipt(value) {
  return exact(value, [
    'receiptId', 'provider', 'includedOnly', 'overageDisabled',
    'hardStopEnforced', 'paidUsageMicros', 'billedAccountScope',
    'coveredProductScopes', 'observedMs'
  ]) &&
    token(value.receiptId, 120) &&
    token(value.provider, 64) &&
    ['includedOnly', 'overageDisabled', 'hardStopEnforced']
      .every(key => typeof value[key] === 'boolean') &&
    nonNegative(value.paidUsageMicros) &&
    token(value.billedAccountScope, 64) &&
    denseArray(value.coveredProductScopes, 8) &&
    value.coveredProductScopes.length > 0 &&
    value.coveredProductScopes.every(scope => token(scope, 64)) &&
    new Set(value.coveredProductScopes).size === value.coveredProductScopes.length &&
    time(value.observedMs);
}

function hardStopReceiptBindingFailure(budget) {
  const receipt = budget.hardStopReceipt;
  if (receipt.billedAccountScope !== budget.billedAccountScope) {
    return 'HARD_STOP_ACCOUNT_SCOPE_MISMATCH';
  }
  if (receipt.coveredProductScopes.length !== HARD_STOP_PRODUCT_SCOPES.length ||
      !HARD_STOP_PRODUCT_SCOPES.every(scope =>
        receipt.coveredProductScopes.includes(scope))) {
    return 'HARD_STOP_PRODUCT_SCOPE_MISMATCH';
  }
  return null;
}

function validCoverageReport(value) {
  return exact(value, [
    'component', 'head', 'lines', 'lineTotal', 'branches', 'branchTotal'
  ]) &&
    token(value.component, 80) &&
    sha40(value.head) &&
    nonNegative(value.lines) && positive(value.lineTotal) &&
    value.lines <= value.lineTotal && value.lineTotal <= MAX_COMPONENT_COVERAGE_COUNT &&
    nonNegative(value.branches) && nonNegative(value.branchTotal) &&
    value.branches <= value.branchTotal &&
    value.branchTotal <= MAX_COMPONENT_COVERAGE_COUNT;
}

function validOverallCoverage(value) {
  return exact(value, [
    'repository', 'repositoryId', 'headSha', 'lines',
    'lineTotal', 'branches', 'branchTotal'
  ]) &&
    repoSlug(value.repository) && positive(value.repositoryId) &&
    sha40(value.headSha) &&
    nonNegative(value.lines) && positive(value.lineTotal) &&
    value.lines <= value.lineTotal && value.lineTotal <= MAX_REPOSITORY_COVERAGE_COUNT &&
    nonNegative(value.branches) && nonNegative(value.branchTotal) &&
    value.branches <= value.branchTotal &&
    value.branchTotal <= MAX_REPOSITORY_COVERAGE_COUNT;
}

function validCoverageEvidence(value) {
  return exact(value, [
    'repository', 'repositoryId', 'headSha', 'expectedComponents',
    'coverageReports', 'overall', 'observedAtMs'
  ], ['branchless']) &&
    repoSlug(value.repository) && positive(value.repositoryId) && sha40(value.headSha) &&
    denseArray(value.expectedComponents, MAX_COVERAGE_REPORTS) &&
    value.expectedComponents.length > 0 &&
    value.expectedComponents.every(component => token(component, 80)) &&
    new Set(value.expectedComponents).size === value.expectedComponents.length &&
    denseArray(value.coverageReports, MAX_COVERAGE_REPORTS) &&
    value.coverageReports.every(validCoverageReport) &&
    validOverallCoverage(value.overall) &&
    (!Object.hasOwn(value, 'branchless') ||
      denseArray(value.branchless, MAX_COVERAGE_REPORTS)) &&
    time(value.observedAtMs);
}

function validEvidence(stage0) {
  const evidence = stage0.evidence;
  if (!exact(evidence, [
    'repository', 'ruleset', 'issues', 'coverage', 'budget', 'privacy'
  ]) ||
      !exact(evidence.repository, [
        'repository', 'repositoryId', 'defaultBranch', 'headSha',
        'ownerAuthorized', 'inventoryComplete', 'observedAtMs'
      ]) ||
      !repoSlug(evidence.repository.repository) ||
      !positive(evidence.repository.repositoryId) ||
      !branchName(evidence.repository.defaultBranch) ||
      !sha40(evidence.repository.headSha) ||
      typeof evidence.repository.ownerAuthorized !== 'boolean' ||
      typeof evidence.repository.inventoryComplete !== 'boolean' ||
      !time(evidence.repository.observedAtMs) ||
      !exact(evidence.ruleset, [
        'repository', 'repositoryId', 'defaultBranch', 'inventoryComplete', 'requiredChecks', 'reviewers',
        'formalApprovedReview', 'strictUpToDate', 'squashMergeQueue', 'observedAtMs'
      ]) ||
      !repoSlug(evidence.ruleset.repository) ||
      !positive(evidence.ruleset.repositoryId) ||
      !branchName(evidence.ruleset.defaultBranch) ||
      typeof evidence.ruleset.inventoryComplete !== 'boolean' ||
      !validCheckList(evidence.ruleset.requiredChecks) ||
      evidence.ruleset.requiredChecks.length === 0 ||
      !denseArray(evidence.ruleset.reviewers, 32) ||
      !evidence.ruleset.reviewers.every(item => token(item, 80)) ||
      typeof evidence.ruleset.formalApprovedReview !== 'boolean' ||
      typeof evidence.ruleset.strictUpToDate !== 'boolean' ||
      typeof evidence.ruleset.squashMergeQueue !== 'boolean' ||
      !time(evidence.ruleset.observedAtMs) ||
      !exact(evidence.issues, [
        'repository', 'repositoryId', 'inventoryComplete',
        'milestones', 'issues', 'observedAtMs'
      ]) ||
      !repoSlug(evidence.issues.repository) ||
      !positive(evidence.issues.repositoryId) ||
      typeof evidence.issues.inventoryComplete !== 'boolean' ||
      !denseArray(evidence.issues.milestones, 64) ||
      !denseArray(evidence.issues.issues, 256) ||
      !time(evidence.issues.observedAtMs) ||
      !validCoverageEvidence(evidence.coverage) ||
      !exact(evidence.budget, [
        'repository', 'repositoryId', 'headSha', 'billedAccountScope',
        'perProductAttribution', 'billingAttribution', 'hardStopReceipt',
        'includedOnly', 'overageDisabled', 'authorityVerified',
        'hardStopEnforced', 'incrementalUsdCents', 'maxAiCredits',
        'maxDailyAiCredits', 'observedAtMs'
      ]) ||
      !repoSlug(evidence.budget.repository) ||
      !positive(evidence.budget.repositoryId) ||
      !sha40(evidence.budget.headSha) ||
      !token(evidence.budget.billedAccountScope, 64) ||
      !validPerProductAttribution(evidence.budget.perProductAttribution) ||
      !validBillingAttribution(evidence.budget.billingAttribution) ||
      !validHardStopReceipt(evidence.budget.hardStopReceipt) ||
      !['includedOnly', 'overageDisabled', 'authorityVerified', 'hardStopEnforced']
        .every(key => typeof evidence.budget[key] === 'boolean') ||
      !Number.isSafeInteger(evidence.budget.incrementalUsdCents) ||
      evidence.budget.incrementalUsdCents < 0 ||
      !Number.isSafeInteger(evidence.budget.maxAiCredits) ||
      evidence.budget.maxAiCredits <= 0 ||
      evidence.budget.maxAiCredits > MAX_GHAW_SOFT_CAP_CREDITS ||
      !Number.isSafeInteger(evidence.budget.maxDailyAiCredits) ||
      evidence.budget.maxDailyAiCredits <= 0 ||
      evidence.budget.maxDailyAiCredits > MAX_GHAW_SOFT_CAP_CREDITS ||
      evidence.budget.maxDailyAiCredits < evidence.budget.maxAiCredits ||
      !time(evidence.budget.observedAtMs) ||
      !exact(evidence.privacy, [
        'repositoryId', 'metadataOnly', 'privateDataExported',
        'externalTelemetryEnabled', 'untrustedInputIsolated', 'observedAtMs'
      ]) ||
      !positive(evidence.privacy.repositoryId) ||
      !['metadataOnly', 'privateDataExported', 'externalTelemetryEnabled', 'untrustedInputIsolated']
        .every(key => typeof evidence.privacy[key] === 'boolean') ||
      !time(evidence.privacy.observedAtMs)) {
    return false;
  }
  return true;
}

function firstEvidenceFailure(stage0) {
  const {repository: repo, ruleset, issues, coverage, budget, privacy} = stage0.evidence;
  for (const record of [
    stage0.discovery, repo, ruleset, issues, coverage, budget, privacy
  ]) {
    if (!isFresh(record.observedAtMs, stage0.nowMs, stage0.maxAgeMs)) return 'STALE_ONBOARDING_EVIDENCE';
  }
  if (identity(repo.repository) !== identity(stage0.repository) ||
      repo.repositoryId !== stage0.repositoryId ||
      privacy.repositoryId !== stage0.repositoryId ||
      identity(stage0.discovery.repository) !== identity(stage0.repository) ||
      stage0.discovery.repositoryId !== stage0.repositoryId) return 'REPOSITORY_EVIDENCE_MISMATCH';
  if (identity(ruleset.repository) !== identity(stage0.repository) ||
      ruleset.repositoryId !== stage0.repositoryId) {
    return 'RULESET_REPOSITORY_EVIDENCE_MISMATCH';
  }
  if (identity(issues.repository) !== identity(stage0.repository) ||
      issues.repositoryId !== stage0.repositoryId) {
    return 'ISSUE_INVENTORY_REPOSITORY_EVIDENCE_MISMATCH';
  }
  if (identity(coverage.repository) !== identity(stage0.repository) ||
      coverage.repositoryId !== stage0.repositoryId ||
      identity(coverage.overall.repository) !== identity(stage0.repository) ||
      coverage.overall.repositoryId !== stage0.repositoryId) {
    return 'COVERAGE_REPOSITORY_EVIDENCE_MISMATCH';
  }
  if (identity(budget.repository) !== identity(stage0.repository) ||
      budget.repositoryId !== stage0.repositoryId) {
    return 'BUDGET_REPOSITORY_EVIDENCE_MISMATCH';
  }
  if (!repo.ownerAuthorized) return 'ONBOARDING_OWNER_AUTHORIZATION_REQUIRED';
  if (!repo.inventoryComplete || !ruleset.inventoryComplete || !issues.inventoryComplete) {
    return 'DISCOVERY_INVENTORY_INCOMPLETE';
  }
  if (stage0.discovery.headSha !== repo.headSha) return 'DISCOVERY_HEAD_MISMATCH';
  if (stage0.discovery.observedAtMs < repo.observedAtMs) {
    return 'DISCOVERY_INVENTORY_STALE';
  }
  if (repo.defaultBranch !== ruleset.defaultBranch) return 'RULESET_BRANCH_MISMATCH';
  const discovered = stage0.discovery.discoveredRepository;
  if (dataObject(discovered) &&
      (discovered.defaultBranch !== repo.defaultBranch ||
       discovered.defaultBranch !== ruleset.defaultBranch)) {
    return 'DISCOVERY_BRANCH_MISMATCH';
  }
  if (!ruleset.formalApprovedReview || !ruleset.strictUpToDate || !ruleset.squashMergeQueue) {
    return 'RULESET_HARDENING_REQUIRED';
  }
  if (dataObject(stage0.discovery.discoveredRepository) &&
      ruleset.squashMergeQueue &&
      stage0.discovery.discoveredRepository.mergeMethod !== 'squash') {
    return 'SQUASH_MERGE_QUEUE_METHOD_MISMATCH';
  }
  for (const sha of [coverage.headSha, budget.headSha]) {
    if (sha !== repo.headSha) return 'STALE_ONBOARDING_EVIDENCE';
  }
  if (coverage.overall.headSha !== repo.headSha) return 'STALE_ONBOARDING_EVIDENCE';
  if (budget.billedAccountScope !== TRUSTED_BILLED_ACCOUNT_SCOPE) {
    return 'BUDGET_ACCOUNT_EVIDENCE_MISMATCH';
  }
  if (!budget.perProductAttribution.actionsComputeAndStorageRepoAttributed ||
      budget.perProductAttribution.copilotAndAiCreditsRepoAttributedByPlatform) {
    return 'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED';
  }
  const accounting = budget.billingAttribution;
  if (accounting.actionsCompute.attributionScope !== 'repository' ||
      accounting.actionsCompute.billedEntityScope !== 'caller-owner-account' ||
      accounting.artifactStorage.attributionScope !== 'repository' ||
      accounting.artifactStorage.billedEntityScope !== 'caller-owner-account-pooled' ||
      accounting.cloudSandbox.attributionScope !== 'repository' ||
      accounting.cloudSandbox.sandboxSeconds === null ||
      accounting.aiCredits.attributionScope !== 'repository' ||
      accounting.aiCredits.aiCreditsUsed === null ||
      accounting.aiCredits.incrementalBilledUsdCents === null ||
      accounting.accountHardStopStatus !== 'verified-enforced') {
    return 'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED';
  }
  if (!budget.includedOnly || !budget.overageDisabled || !budget.authorityVerified ||
      !budget.hardStopEnforced || budget.incrementalUsdCents !== 0 ||
      accounting.aiCredits.incrementalBilledUsdCents !== 0) {
    return 'ZERO_DOLLAR_BUDGET_REQUIRED';
  }
  if (!isFresh(budget.hardStopReceipt.observedMs, stage0.nowMs, stage0.maxAgeMs)) {
    return 'STALE_HARD_STOP_RECEIPT';
  }
  const receiptBindingFailure = hardStopReceiptBindingFailure(budget);
  if (receiptBindingFailure !== null) return receiptBindingFailure;
  const hardStop = verifyHardStopReceipt(budget.hardStopReceipt, stage0.nowMs);
  if (!hardStop.valid) return hardStop.reason;
  if (!privacy.metadataOnly || privacy.privateDataExported ||
      privacy.externalTelemetryEnabled || !privacy.untrustedInputIsolated) {
    return 'PRIVACY_ISOLATION_REQUIRED';
  }
  return null;
}

function issueReadinessInput(issues, milestones) {
  const milestonesByNumber = new Map(milestones.map(item => [item.number, item]));
  return issues.map(issue => ({
    number: issue.number,
    title: issue.title,
    state: issue.state,
    body: Object.hasOwn(issue, 'body') ? issue.body : null,
    milestone: issue.milestoneNumber === undefined || issue.milestoneNumber === null
      ? null
      : (() => {
          const milestone = milestonesByNumber.get(issue.milestoneNumber);
          return milestone === undefined
            ? undefined
            : {number: milestone.number, title: milestone.title, state: milestone.state};
        })()
  }));
}

function auditedMilestoneProjection(item) {
  const projected = {
    number: item.number,
    title: item.title,
    state: item.state
  };
  for (const field of ['description', 'openIssues', 'closedIssues', 'dueOn']) {
    if (Object.hasOwn(item, field)) projected[field] = item[field];
  }
  return projected;
}

function auditedIssueProjection(item) {
  const projected = {
    number: item.number,
    title: item.title,
    state: item.state
  };
  for (const field of ['milestoneNumber', 'body']) {
    if (Object.hasOwn(item, field)) projected[field] = item[field];
  }
  return projected;
}

function milestoneOpenIssueCountFailure(milestones, issues) {
  const listedOpenIssues = new Map();
  for (const issue of issues) {
    if (issue.state !== 'open' || issue.milestoneNumber === undefined ||
        issue.milestoneNumber === null) {
      continue;
    }
    listedOpenIssues.set(
      issue.milestoneNumber,
      (listedOpenIssues.get(issue.milestoneNumber) ?? 0) + 1
    );
  }
  return milestones.some(milestone =>
    milestone.state === 'open' &&
    (!Object.hasOwn(milestone, 'openIssues') ||
      milestone.openIssues !== (listedOpenIssues.get(milestone.number) ?? 0)))
    ? 'MILESTONE_OPEN_ISSUE_COUNT_MISMATCH'
    : null;
}

const ISSUE_REASON_ORDER = new Map([
  ['MISSING_MILESTONE', 0],
  ['MILESTONE_NOT_OPEN', 1],
  ['MISSING_ENTRY_CRITERIA', 2],
  ['MISSING_EXIT_CRITERIA', 3],
  ['MISSING_SUCCESS_METRICS', 4]
]);

function mergedIssueReasons(left, right) {
  return Object.freeze([...new Set([...left, ...right])].sort((a, b) => {
    const leftRank = ISSUE_REASON_ORDER.get(a) ?? Number.MAX_SAFE_INTEGER;
    const rightRank = ISSUE_REASON_ORDER.get(b) ?? Number.MAX_SAFE_INTEGER;
    return leftRank - rightRank || a.localeCompare(b);
  }));
}

export function reconcileIssueAudits(milestoneAudit, readiness, issues) {
  const readinessByNumber = new Map(
    readiness.results.map(result => [result.number, result])
  );
  const mergedIssueFindings = milestoneAudit.issueFindings.map(finding => {
    const canonical = readinessByNumber.get(finding.number);
    if (canonical === undefined) return finding;
    const reasons = mergedIssueReasons(finding.reasons, canonical.reasons);
    return Object.freeze({
      ...finding,
      ready: reasons.length === 0,
      reasons
    });
  });
  const issueByNumber = new Map(issues.map(issue => [issue.number, issue]));
  const nonIssueRemediations = milestoneAudit.remediationItems
    .filter(item => item.targetType !== 'issue');
  const issueRemediations = mergedIssueFindings
    .filter(finding => !finding.ready)
    .map(finding => Object.freeze({
      targetType: 'issue',
      number: finding.number,
      title: issueByNumber.get(finding.number)?.title ?? finding.title,
      reasons: finding.reasons,
      ownerApprovalRequired: true
    }));
  const remediationItems = Object.freeze([
    ...nonIssueRemediations,
    ...issueRemediations
  ]);
  const readyOpenIssues = mergedIssueFindings.filter(finding => finding.ready).length;
  const ready = milestoneAudit.milestoneFindings.every(finding => finding.ready) &&
    mergedIssueFindings.every(finding => finding.ready);
  return Object.freeze({
    ...milestoneAudit,
    ready,
    reason: ready
      ? 'ISSUE_MILESTONE_AUDIT_READY'
      : 'ISSUE_MILESTONE_READINESS_GAPS_FOUND',
    ownerConfirmationRequired: !ready,
    issueFindings: Object.freeze(mergedIssueFindings),
    remediationItems,
    summary: Object.freeze({
      ...milestoneAudit.summary,
      readyOpenIssues,
      nonCompliantOpenIssues: mergedIssueFindings.length - readyOpenIssues
    })
  });
}

function compareAuditedInventory(left, right, project) {
  if (!denseArray(left, 256) || !denseArray(right, 256)) return false;
  const canonical = items => [...items]
    .map(project)
    .sort((a, b) => a.number - b.number);
  return exactDataEqual(canonical(left), canonical(right));
}

function backlogBindingFailure(discovery, audited, plan, milestoneAudit, readiness) {
  if (!Object.hasOwn(discovery, 'backlogDiscovery')) return null;
  const backlog = discovery.backlogDiscovery;
  if (!dataObject(backlog) ||
      !compareAuditedInventory(
        backlog.milestones, audited.milestones, auditedMilestoneProjection
      ) ||
      !compareAuditedInventory(
        backlog.issues, audited.issues, auditedIssueProjection
      )) {
    return 'BACKLOG_DISCOVERY_INVENTORY_MISMATCH';
  }
  const milestoneReady = new Map(
    milestoneAudit.milestoneFindings.map(finding => [finding.number, finding.ready])
  );
  const issueReady = new Map(
    readiness.results.map(finding => [finding.number, finding.ready])
  );
  const prioritized = plan.backlogPlan?.eligibleIssues;
  if (!denseArray(prioritized, 256) ||
      prioritized.some(issue =>
        issueReady.get(issue.number) !== true ||
        (issue.milestoneNumber !== undefined &&
          milestoneReady.get(issue.milestoneNumber) !== true))) {
    return 'PRIORITIZED_ISSUE_NOT_READY';
  }
  return null;
}

export function evaluateAutonomousStage0(input) {
  const stage = 'stage-0-discovery';
  if (!exact(input, [
    'schemaVersion', 'repository', 'repositoryId', 'nowMs', 'maxAgeMs',
    'discovery', 'evidence'
  ]) ||
      input.schemaVersion !== AUTONOMOUS_ONBOARDING_CONTRACT_VERSION ||
      !repoSlug(input.repository) || !positive(input.repositoryId) ||
      !time(input.nowMs) || !positive(input.maxAgeMs) ||
      input.maxAgeMs > MAX_EVIDENCE_AGE_MS) {
    return denied(stage, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  }
  if (!dataObject(input.discovery)) {
    return denied(stage, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  }
  if (!repoSlug(input.discovery.repository)) {
    return denied(stage, 'DISCOVERY_REPOSITORY_INVALID');
  }
  if (!positive(input.discovery.repositoryId)) {
    return denied(stage, 'DISCOVERY_REPOSITORY_ID_INVALID');
  }
  if (!sha40(input.discovery.headSha)) {
    return denied(stage, 'DISCOVERY_HEAD_INVALID');
  }
  if (!time(input.discovery.observedAtMs)) {
    return denied(stage, 'DISCOVERY_OBSERVED_AT_INVALID');
  }
  if (Object.hasOwn(input.discovery, 'existingFiles') &&
      !pathInventory(input.discovery.existingFiles)) {
    return denied(stage, 'EXISTING_FILES_INVALID');
  }
  if (Object.hasOwn(input.discovery, 'discoveredRepository')) {
    const discovered = input.discovery.discoveredRepository;
    if (!dataObject(discovered, 32) ||
        !branchName(discovered.defaultBranch) ||
        !pathInventory(discovered.existingFiles)) {
      return denied(stage, 'DISCOVERED_REPOSITORY_INVALID');
    }
  }
  input = canonicalSnapshot(input);
  if (input === INVALID_SNAPSHOT) {
    return denied(stage, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  }
  if (!validEvidence(input)) return denied(stage, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  const evidenceFailure = firstEvidenceFailure(input);
  if (evidenceFailure !== null) return denied(stage, evidenceFailure);

  const auditInput = input.evidence.issues;
  const parsedMilestoneAudit = auditOnboardingIssuesAndMilestones({
    inventoryComplete: auditInput.inventoryComplete,
    milestones: auditInput.milestones,
    issues: auditInput.issues,
    mutateConsumerMilestones: false
  });
  if (!parsedMilestoneAudit.valid) {
    return denied(stage, parsedMilestoneAudit.reason);
  }
  const countFailure = milestoneOpenIssueCountFailure(
    auditInput.milestones,
    auditInput.issues
  );
  if (countFailure !== null) return denied(stage, countFailure);
  const readiness = auditRepositoryIssueReadiness(
    issueReadinessInput(
      auditInput.issues.filter(issue => issue.state === 'open'),
      auditInput.milestones
    )
  );
  if (!readiness.valid) return denied(stage, readiness.reason);
  const milestoneAudit = reconcileIssueAudits(
    parsedMilestoneAudit,
    readiness,
    auditInput.issues.filter(issue => issue.state === 'open')
  );
  if (!milestoneAudit.ready || !readiness.ready) {
    const failingMilestoneIds = milestoneAudit.milestoneFindings
      .filter(finding => !finding.ready)
      .map(finding => finding.number);
    return denied(stage, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND', {
      issueMilestoneAudit: milestoneAudit,
      repositoryIssueReadiness: readiness,
      failingMilestoneIds: Object.freeze(failingMilestoneIds),
      remediationItems: milestoneAudit.remediationItems
    });
  }

  const planningDiscovery = {...input.discovery};
  delete planningDiscovery.headSha;
  delete planningDiscovery.observedAtMs;
  const plan = buildReadOnlyOnboardingPlan(planningDiscovery);
  if (!plan.valid) return denied(stage, plan.reason, {
    discoveryBlockers: plan.blockers,
    conflicts: plan.conflicts
  });
  if (plan.policy.defaultBranch !== input.evidence.repository.defaultBranch ||
      plan.policy.defaultBranch !== input.evidence.ruleset.defaultBranch) {
    return denied(stage, 'DISCOVERY_BRANCH_MISMATCH');
  }
  if (!dataObject(input.discovery.discoveredRepository)) {
    return denied(stage, 'DISCOVERED_REPOSITORY_REQUIRED');
  }
  const backlogFailure = backlogBindingFailure(
    input.discovery, auditInput, plan, milestoneAudit, readiness
  );
  if (backlogFailure !== null) {
    return denied(stage, backlogFailure, {
      issueMilestoneAudit: milestoneAudit,
      repositoryIssueReadiness: readiness,
      backlogPlan: plan.backlogPlan
    });
  }
  const coverage = input.evidence.coverage;
  const coveragePolicy = {
    repository: input.repository,
    lineMin: plan.policy.coverage.line,
    branchMin: plan.policy.coverage.branch,
    ...(Object.hasOwn(coverage, 'branchless')
      ? {branchless: coverage.branchless}
      : {})
  };
  const coverageResult = coverageEvidence(coverage.headSha, coverage.expectedComponents,
    coverage.coverageReports, coveragePolicy);
  if (!coverageResult.valid ||
      coverageResult.lines !== coverage.overall.lines ||
      coverageResult.lineTotal !== coverage.overall.lineTotal ||
      coverageResult.branches !== coverage.overall.branches ||
      coverageResult.branchTotal !== coverage.overall.branchTotal) {
    const coverageEvidenceDetails = canonicalSnapshot(coverageResult);
    return denied(stage, 'COVERAGE_GATE_WEAKENED', {
      coverageEvidenceReason: coverageResult.reason,
      coverageEvidenceDetails,
      coverageEvidence: canonicalSnapshot({
        reason: coverageResult.reason,
        details: coverageEvidenceDetails
      })
    });
  }
  if (Object.hasOwn(coverage, 'branchless') &&
      coverage.branchless.some(entry => {
        const reviewer = identity(entry.reviewedBy);
        return isBotLogin(reviewer) ||
          !input.evidence.ruleset.reviewers.some(expected =>
            identity(expected) === reviewer);
      })) {
    return denied(stage, 'BRANCHLESS_REVIEW_UNVERIFIED');
  }
  if (!checkListsMatch(input.evidence.ruleset.requiredChecks, plan.policy.checks) ||
      !checkListsMatch(
        input.discovery.discoveredRepository.checks,
        input.evidence.ruleset.requiredChecks
      )) {
    return denied(stage, 'REQUIRED_CHECK_GATE_WEAKENED');
  }
  if (!reviewerSetsMatch(
    input.discovery.discoveredRepository.reviewers,
    input.evidence.ruleset.reviewers
  ) || !reviewerSetsMatch(input.evidence.ruleset.reviewers, plan.policy.reviewers)) {
    return denied(stage, 'REVIEW_GATE_WEAKENED');
  }
  const readinessReport = {
    repository: input.repository,
    repositoryId: input.repositoryId,
    headSha: input.evidence.repository.headSha,
    ready: true,
    openIssuesAudited: milestoneAudit.summary.totalOpenIssues,
    openMilestonesAudited: milestoneAudit.summary.totalOpenMilestones,
    coverage: {
      line: coverageResult.lines * 100 / coverageResult.lineTotal,
      branch: coverageResult.branches === 0 && coverageResult.branchTotal === 0
        ? 100
        : coverageResult.branches * 100 / coverageResult.branchTotal
    },
    budget: {
      incrementalUsdCents: 0,
      maxAiCredits: input.evidence.budget.maxAiCredits,
      maxDailyAiCredits: input.evidence.budget.maxDailyAiCredits,
      billedAccountScope: input.evidence.budget.billedAccountScope
    },
    privacy: 'metadata-only-untrusted-input-isolated'
  };
  const transition = stageTransition(
    AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage0,
    input.repository,
    input.repositoryId
  );
  const acceptedSnapshot = canonicalSnapshot({
    evaluationInput: input,
    discoveryPlan: plan,
    issueMilestoneAudit: milestoneAudit,
    repositoryIssueReadiness: readiness,
    readinessReport
  });
  return Object.freeze({
    valid: true,
    ready: true,
    stage,
    reason: 'AUTONOMOUS_STAGE0_READY',
    readOnly: true,
    offline: true,
    mutatesGitHub: false,
    liveTransitionImplemented: false,
    incrementalSpendUsd: 0,
    acceptedSnapshot,
    discoveryPlan: acceptedSnapshot.discoveryPlan,
    issueMilestoneAudit: acceptedSnapshot.issueMilestoneAudit,
    repositoryIssueReadiness: acceptedSnapshot.repositoryIssueReadiness,
    evaluationInput: acceptedSnapshot.evaluationInput,
    readinessReport: acceptedSnapshot.readinessReport,
    transition,
    collectionTiming: Object.freeze({
      deadlineMs: MAX_EVIDENCE_AGE_MS,
      observedEvidenceWindowMs: onboardingObservedWindowMs(input),
      evidenceWithinDeadline: true,
      wallClockDurationMs: null,
      accepted: false,
      reason: 'LIVE_HOSTED_COLLECTION_TIMING_REQUIRED'
    })
  });
}

function rulesetChecksMissing(existing, planned) {
  return existing.some(required =>
    !planned.some(candidate =>
      candidate.name === required.name && candidate.appId === required.appId));
}

function selectedStage1Components(plan) {
  return plan.optInSelection === undefined ? [] : plan.optInSelection.selectedComponents;
}

function validStage1Input(input) {
  return exact(input, ['stage0', 'evaluationNowMs'], ['proposedMutations', 'rollbackCommits']) &&
    dataObject(input.stage0) &&
    time(input.evaluationNowMs) &&
    (!Object.hasOwn(input, 'proposedMutations') ||
      (denseArray(input.proposedMutations, 64) &&
        input.proposedMutations.every(repoPath))) &&
    (!Object.hasOwn(input, 'rollbackCommits') || positive(input.rollbackCommits));
}

function validLocalGates(value) {
  return dataObject(value) &&
    exact(value, [
      'minLineCoverage', 'minBranchCoverage', 'maxConcurrency',
      'requiredChecks', 'requireExplicitApproval', 'requireStrictUpToDate'
    ]) &&
    percent(value.minLineCoverage) &&
    percent(value.minBranchCoverage) &&
    positive(value.maxConcurrency) &&
    validCheckList(value.requiredChecks) &&
    value.requiredChecks.length > 0 &&
    value.requireExplicitApproval === true &&
    value.requireStrictUpToDate === true;
}

function stage0ReplayMismatchReason(accepted, replayed) {
  const acceptedPlan = accepted.discoveryPlan;
  const replayedPlan = replayed.discoveryPlan;
  if (!dataObject(acceptedPlan) || !dataObject(replayedPlan) ||
      !validLocalGates(acceptedPlan.localGates) ||
      !validLocalGates(replayedPlan.localGates)) {
    return 'STAGE0_ACCEPTED_SNAPSHOT_TAMPERED';
  }
  const acceptedChecks = {
    policyChecks: acceptedPlan.policy.checks,
    requiredChecks: acceptedPlan.localGates.requiredChecks
  };
  const replayedChecks = {
    policyChecks: replayedPlan.policy.checks,
    requiredChecks: replayedPlan.localGates.requiredChecks
  };
  if (!exactDataEqual(acceptedChecks, replayedChecks)) {
    return 'STAGE0_CHECKS_SNAPSHOT_TAMPERED';
  }
  if (!exactDataEqual(acceptedPlan.policy, replayedPlan.policy)) {
    return 'STAGE0_POLICY_SNAPSHOT_TAMPERED';
  }
  if (!exactDataEqual(acceptedPlan.plannedFiles, replayedPlan.plannedFiles)) {
    return 'STAGE0_FILE_PLAN_SNAPSHOT_TAMPERED';
  }
  if (!exactDataEqual(acceptedPlan.optInSelection, replayedPlan.optInSelection)) {
    return 'STAGE0_COMPONENT_SELECTION_SNAPSHOT_TAMPERED';
  }
  if (!exactDataEqual(acceptedPlan.rollbackPlan, replayedPlan.rollbackPlan)) {
    return 'STAGE0_ROLLBACK_SNAPSHOT_TAMPERED';
  }
  if (!exactDataEqual(accepted, replayed)) {
    return 'STAGE0_ACCEPTED_SNAPSHOT_TAMPERED';
  }
  return null;
}

export function planAutonomousStage1Wiring(input) {
  const stage = 'stage-1-disabled-wiring';
  if (!validStage1Input(input)) return denied(stage, 'AUTONOMOUS_STAGE1_INPUT_INVALID');
  const original = input.stage0;
  if (original.valid !== true || original.ready !== true ||
      original.reason !== 'AUTONOMOUS_STAGE0_READY' ||
      !dataObject(original.evaluationInput)) {
    return denied(stage, 'STAGE0_REQUIRED');
  }
  const replay = evaluateAutonomousStage0(original.evaluationInput);
  if (!replay.valid) return denied(stage, replay.reason);
  if (Object.hasOwn(original, 'transition') &&
      !validStageTransition(
        original.transition,
        AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage0,
        original.evaluationInput.repository,
        original.evaluationInput.repositoryId
      )) {
    return denied(stage, 'STAGE0_TRANSITION_EVIDENCE_INVALID');
  }
  if (Object.hasOwn(original, 'transition') &&
      !exactDataEqual(original.transition, replay.transition)) {
    return denied(stage, 'STAGE0_TRANSITION_EVIDENCE_MISMATCH');
  }
  const evaluationNowMs = input.evaluationNowMs;
  const stage0NowMs = replay.evaluationInput.nowMs;
  if (evaluationNowMs < stage0NowMs ||
      evaluationNowMs - stage0NowMs > MAX_STAGE1_CLOCK_SKEW_MS) {
    return denied(stage, 'AUTONOMOUS_STAGE1_EVALUATION_TIME_INVALID');
  }
  const replayEvidence = replay.evaluationInput.evidence;
  for (const record of [
    replay.evaluationInput.discovery, replayEvidence.repository,
    replayEvidence.ruleset, replayEvidence.issues,
    replayEvidence.coverage, replayEvidence.budget, replayEvidence.privacy
  ]) {
    if (!isFresh(record.observedAtMs, evaluationNowMs, replay.evaluationInput.maxAgeMs)) {
      return denied(stage, 'STALE_ONBOARDING_EVIDENCE');
    }
  }
  if (!isFresh(
    replayEvidence.budget.hardStopReceipt.observedMs,
    evaluationNowMs,
    replay.evaluationInput.maxAgeMs
  )) {
    return denied(stage, 'STALE_HARD_STOP_RECEIPT');
  }
  const currentHardStop = verifyHardStopReceipt(
    replayEvidence.budget.hardStopReceipt, evaluationNowMs
  );
  if (!currentHardStop.valid) return denied(stage, currentHardStop.reason);
  const receiptBindingFailure = hardStopReceiptBindingFailure(
    replayEvidence.budget
  );
  if (receiptBindingFailure !== null) {
    return denied(stage, receiptBindingFailure);
  }
  const suppliedPlan = canonicalSnapshot(original.discoveryPlan);
  if (suppliedPlan === INVALID_SNAPSHOT ||
      !dataObject(suppliedPlan) ||
      !dataObject(suppliedPlan.policy) ||
      !dataObject(suppliedPlan.policy.coverage) ||
      !percent(suppliedPlan.policy.coverage.line) ||
      !percent(suppliedPlan.policy.coverage.branch) ||
      !positive(suppliedPlan.policy.maxActive) ||
      !denseArray(suppliedPlan.policy.checks, 32) ||
      !suppliedPlan.policy.checks.every(check =>
        exact(check, ['name', 'appId']) && token(check.name, 160) && positive(check.appId)) ||
      !denseArray(suppliedPlan.plannedFiles, 32) ||
      !suppliedPlan.plannedFiles.every(file =>
        dataObject(file) && token(file.path, 240))) {
    return denied(stage, 'STAGE0_SNAPSHOT_INVALID');
  }
  if (suppliedPlan.plannedFiles.some(file =>
    dataObject(file) && /\.(?:mjs|cs)$/i.test(file.path))) {
    return denied(stage, 'COPIED_ENGINE_FILE_FORBIDDEN');
  }
  const snapshotPolicy = suppliedPlan.policy;
  const discoveredSnapshot = replay.evaluationInput.discovery.discoveredRepository;
  if (snapshotPolicy.defaultBranch !== discoveredSnapshot.defaultBranch ||
      snapshotPolicy.defaultBranch !== replay.evaluationInput.evidence.repository.defaultBranch ||
      snapshotPolicy.defaultBranch !== replay.evaluationInput.evidence.ruleset.defaultBranch) {
    return denied(stage, 'DISCOVERY_BRANCH_MISMATCH');
  }
  if (snapshotPolicy.mode !== 'disabled' || snapshotPolicy.killSwitch !== true ||
      snapshotPolicy.coverage.line < discoveredSnapshot.coverage.line ||
      snapshotPolicy.coverage.branch < discoveredSnapshot.coverage.branch ||
      snapshotPolicy.maxActive > discoveredSnapshot.maxConcurrency ||
      rulesetChecksMissing(discoveredSnapshot.checks, snapshotPolicy.checks)) {
    return denied(stage, 'LOCAL_GATE_WEAKENED');
  }
  const acceptedSnapshot = canonicalSnapshot(original.acceptedSnapshot);
  if (acceptedSnapshot === INVALID_SNAPSHOT ||
      !exact(acceptedSnapshot, [
        'evaluationInput', 'discoveryPlan', 'issueMilestoneAudit',
        'repositoryIssueReadiness', 'readinessReport'
      ]) ||
      !dataObject(acceptedSnapshot.discoveryPlan) ||
      !exactDataEqual(original.evaluationInput, acceptedSnapshot.evaluationInput) ||
      !exactDataEqual(suppliedPlan, acceptedSnapshot.discoveryPlan) ||
      !exactDataEqual(original.issueMilestoneAudit, acceptedSnapshot.issueMilestoneAudit) ||
      !exactDataEqual(original.repositoryIssueReadiness, acceptedSnapshot.repositoryIssueReadiness) ||
      !exactDataEqual(original.readinessReport, acceptedSnapshot.readinessReport)) {
    return denied(stage, 'STAGE0_ACCEPTED_SNAPSHOT_TAMPERED');
  }
  const replayedSnapshot = replay.acceptedSnapshot;
  const replayMismatch = stage0ReplayMismatchReason(acceptedSnapshot, replayedSnapshot);
  if (replayMismatch !== null) return denied(stage, replayMismatch);

  const mutations = Object.hasOwn(input, 'proposedMutations') ? input.proposedMutations : [];
  if (mutations.length > 0) {
    return denied(stage,
      mutations.some(isProtectedPath)
        ? 'PROTECTED_PATH_MUTATION_FORBIDDEN'
        : 'AUTONOMOUS_STAGE1_MUTATION_FORBIDDEN');
  }
  if ((Object.hasOwn(input, 'rollbackCommits') && input.rollbackCommits !== 1) ||
      replay.discoveryPlan.rollbackPlan.commitsToRevert !== 1 ||
      replay.discoveryPlan.rollbackPlan.singleCommitRevert !== true) {
    return denied(stage, 'ONE_COMMIT_ROLLBACK_REQUIRED');
  }
  const selected = selectedStage1Components(replay.discoveryPlan);
  if (REQUIRED_STAGE1_COMPONENTS.some(component => !selected.includes(component)) ||
      selected.some(component =>
        !allowedComponents.has(component) && component !== 'remote-mcp')) {
    return denied(stage, 'STAGE1_COMPONENT_SELECTION_INCOMPLETE');
  }
  if (selected.includes('remote-mcp')) return denied(stage, 'REMOTE_MCP_OUTSIDE_STAGE1_SCOPE');
  const discovery = replay.evaluationInput.discovery;
  const existingPaths = discovery.discoveredRepository.existingFiles;
  const issueTemplatePaths = [
    STAGE1_ISSUE_TEMPLATE_PATH,
    STAGE1_ISSUE_TEMPLATE_PATH.replace(/\.yml$/, '.yaml')
  ];
  if (existingPaths.some(path =>
    issueTemplatePaths.some(candidate => pathsCollide(path, candidate)))) {
    return denied(stage, 'EXISTING_FILE_CONFLICT');
  }

  const plannedFiles = [
    ...replay.discoveryPlan.plannedFiles,
    Object.freeze({path: STAGE1_ISSUE_TEMPLATE_PATH, content: ISSUE_TEMPLATE_CONTENT})
  ];
  const policy = replay.discoveryPlan.policy;
  const budget = replay.evaluationInput.evidence.budget;
  const ghAwContract = canonicalSnapshot({
    ...GHAW_ONBOARDING_WORKFLOW_CONTRACT,
    safeOutputs: {
      ...GHAW_ONBOARDING_WORKFLOW_CONTRACT.safeOutputs,
      maxAiCredits: budget.maxAiCredits,
      maxDailyAiCredits: budget.maxDailyAiCredits
    }
  });
  const transition = stageTransition(
    AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage1,
    replay.discoveryPlan.repository,
    replay.discoveryPlan.repositoryId
  );
  return Object.freeze({
    valid: true,
    ready: true,
    stage,
    reason: 'AUTONOMOUS_STAGE1_DISABLED_PLAN_READY',
    readOnly: true,
    offline: true,
    mutatesGitHub: false,
    liveActivation: false,
    reviewablePrRequired: true,
    copiedEngineFiles: 0,
    overwrittenExistingFiles: 0,
    incrementalSpendUsd: 0,
    repository: replay.discoveryPlan.repository,
    repositoryId: replay.discoveryPlan.repositoryId,
    billedAccountScope: budget.billedAccountScope,
    perProductAttribution: canonicalSnapshot(budget.perProductAttribution),
    billingAttribution: canonicalSnapshot(budget.billingAttribution),
    policy: policy,
    plannedFiles: Object.freeze(plannedFiles),
    rollbackPlan: Object.freeze({
      strategy: 'single-commit-revert',
      commitsToRevert: 1,
      revertPaths: Object.freeze(plannedFiles.map(file => file.path)),
      mode: 'disabled',
      killSwitch: true
    }),
    selectedComponents: Object.freeze([...selected]),
    ghAwContract,
    transition
  });
}

function permissionsMatch(value, expected) {
  return exact(value, Object.keys(expected)) &&
    Object.entries(expected).every(([key, mode]) => value[key] === mode);
}

export function evaluateGhAwPreInferenceAdmission(input) {
  const stage = 'gh-aw-pre-inference-admission';
  const denyAdmission = reason => denied(stage, reason, {admitted: false});
  if (!exact(input, [
    'schemaVersion', 'repository', 'repositoryId', 'nowMs', 'evidenceJson',
    'targetRepository', 'targetRepositoryId', 'ownerAuthorized',
    'repositoryEvidenceJson', 'pinnedFactorySha'
  ]) ||
      input.schemaVersion !== AUTONOMOUS_ONBOARDING_CONTRACT_VERSION ||
      input.repository !== 'Jamula/SoftwareFactory' ||
      input.repositoryId !== 1471342715 || !time(input.nowMs) ||
      !repoSlug(input.targetRepository) || !positive(input.targetRepositoryId) ||
      input.targetRepository === 'Jamula/SoftwareFactory' ||
      input.targetRepositoryId === 1471342715 ||
      typeof input.ownerAuthorized !== 'boolean' ||
      typeof input.evidenceJson !== 'string' ||
      input.evidenceJson.length === 0 || input.evidenceJson.length > 16_384 ||
      typeof input.repositoryEvidenceJson !== 'string' ||
      input.repositoryEvidenceJson.length === 0 ||
      input.repositoryEvidenceJson.length > 16_384 ||
      !sha40(input.pinnedFactorySha)) {
    return denyAdmission('GHAW_PRE_INFERENCE_INPUT_INVALID');
  }

  let parsed;
  try {
    parsed = JSON.parse(input.evidenceJson);
  } catch {
    return denyAdmission('GHAW_PRE_INFERENCE_EVIDENCE_INVALID');
  }
  const evidence = canonicalSnapshot(parsed);
  let repositoryEvidenceParsed;
  try {
    repositoryEvidenceParsed = JSON.parse(input.repositoryEvidenceJson);
  } catch {
    return denyAdmission('GHAW_PRE_INFERENCE_REPOSITORY_EVIDENCE_INVALID');
  }
  const repositoryEvidence = canonicalSnapshot(repositoryEvidenceParsed);
  if (evidence === INVALID_SNAPSHOT || !exact(evidence, [
    'schemaVersion', 'repository', 'repositoryId', 'billedAccountScope',
    'authorityVerified', 'entitlementVerified', 'accounting', 'hardStopReceipt',
    'ownerAuthorization'
  ]) ||
      evidence.schemaVersion !== AUTONOMOUS_ONBOARDING_CONTRACT_VERSION ||
      !exact(evidence.accounting, [
        'source', 'isEstimated', 'observedAtMs',
        'remainingIncludedAiCredits', 'runAiCreditsRequired',
        'reservedIncludedAiCredits', 'activeIncludedAiCredits',
        'reservationId', 'reservationScope'
      ]) ||
      !exact(evidence.hardStopReceipt, [
        'receiptId', 'provider', 'includedOnly', 'overageDisabled',
        'hardStopEnforced', 'paidUsageMicros', 'observedMs',
        'billedAccountScope', 'productScopes'
      ]) ||
      !exact(evidence.ownerAuthorization, [
        'repository', 'repositoryId', 'authorized', 'visibility', 'observedMs'
      ]) || repositoryEvidence === INVALID_SNAPSHOT ||
      !exact(repositoryEvidence, [
        'repository', 'repositoryId', 'visibility', 'defaultBranch', 'observedMs'
      ])) {
    return denyAdmission('GHAW_PRE_INFERENCE_EVIDENCE_INVALID');
  }
  if (evidence.repository !== input.repository ||
      evidence.repositoryId !== input.repositoryId ||
      evidence.repository !== 'Jamula/SoftwareFactory' ||
      evidence.repositoryId !== 1471342715) {
    return denyAdmission('GHAW_PRE_INFERENCE_REPOSITORY_MISMATCH');
  }
  const verifiedComponents =
    VERIFIED_REUSABLE_WORKFLOW_PINS[input.pinnedFactorySha];
  if (!Array.isArray(verifiedComponents) ||
      !REQUIRED_STAGE1_COMPONENTS.every(
        component => verifiedComponents.includes(component)
      )) {
    return denyAdmission('GHAW_PRE_INFERENCE_FACTORY_PIN_UNVERIFIED');
  }
  if (input.ownerAuthorized !== true ||
      evidence.ownerAuthorization.repository !== input.targetRepository ||
      evidence.ownerAuthorization.repositoryId !== input.targetRepositoryId ||
      evidence.ownerAuthorization.authorized !== true ||
      evidence.ownerAuthorization.visibility !== 'public' ||
      repositoryEvidence.repository !== input.targetRepository ||
      repositoryEvidence.repositoryId !== input.targetRepositoryId ||
      repositoryEvidence.visibility !== 'public' ||
      !branchName(repositoryEvidence.defaultBranch) ||
      !isFresh(
        evidence.ownerAuthorization.observedMs,
        input.nowMs,
        MAX_EVIDENCE_AGE_MS
      ) ||
      !isFresh(
        repositoryEvidence.observedMs,
        input.nowMs,
        MAX_EVIDENCE_AGE_MS
      )) {
    return denyAdmission('GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED');
  }
  if (!token(evidence.billedAccountScope, 200) ||
      evidence.authorityVerified !== true ||
      evidence.entitlementVerified !== true ||
      evidence.accounting.source !== 'verified' ||
      evidence.accounting.isEstimated !== false ||
      !isFresh(
        evidence.accounting.observedAtMs,
        input.nowMs,
        MAX_PRE_INFERENCE_ACCOUNTING_AGE_MS
      ) ||
      !positive(evidence.accounting.remainingIncludedAiCredits) ||
      !positive(evidence.accounting.runAiCreditsRequired) ||
      !nonNegative(evidence.accounting.reservedIncludedAiCredits) ||
      !nonNegative(evidence.accounting.activeIncludedAiCredits) ||
      !token(evidence.accounting.reservationId) ||
      evidence.accounting.reservationScope !== evidence.billedAccountScope ||
      evidence.accounting.remainingIncludedAiCredits > MAX_CREDIT_COUNT ||
      evidence.accounting.runAiCreditsRequired > MAX_CREDIT_COUNT ||
      evidence.accounting.runAiCreditsRequired < MAX_ONBOARDING_RUN_AI_CREDITS ||
      evidence.accounting.reservedIncludedAiCredits >
        evidence.accounting.remainingIncludedAiCredits ||
      evidence.accounting.activeIncludedAiCredits >
        evidence.accounting.remainingIncludedAiCredits -
          evidence.accounting.reservedIncludedAiCredits ||
      evidence.hardStopReceipt.billedAccountScope !== evidence.billedAccountScope ||
      !exactDataEqual(
        evidence.hardStopReceipt.productScopes,
        HARD_STOP_PRODUCT_SCOPES
      )) {
    return denyAdmission('GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED');
  }
  const netIncludedAiCredits =
    evidence.accounting.remainingIncludedAiCredits -
    evidence.accounting.reservedIncludedAiCredits -
    evidence.accounting.activeIncludedAiCredits;
  if (evidence.accounting.runAiCreditsRequired > netIncludedAiCredits) {
    return denyAdmission('GHAW_PRE_INFERENCE_CAPACITY_EXHAUSTED');
  }

  const hardStop = verifyHardStopReceipt(evidence.hardStopReceipt, input.nowMs);
  if (!hardStop.valid) {
    return denyAdmission(`GHAW_PRE_INFERENCE_${hardStop.reason}`);
  }
  const budget = budgetDecision({
    stop: false,
    includedOnly: evidence.hardStopReceipt.includedOnly,
    overageDisabled: evidence.hardStopReceipt.overageDisabled,
    authorityVerified: evidence.authorityVerified,
    nowMs: input.nowMs,
    observedMs: evidence.accounting.observedAtMs,
    remaining: evidence.accounting.remainingIncludedAiCredits,
    reserved: evidence.accounting.reservedIncludedAiCredits +
      evidence.accounting.activeIncludedAiCredits,
    active: 0,
    maxActive: 1,
    unitsPerRun: evidence.accounting.runAiCreditsRequired,
    hardStopReceipt: evidence.hardStopReceipt
  });
  if (budget.reason !== 'SHADOW_CAPACITY' || budget.available < 1) {
    return denyAdmission(`GHAW_PRE_INFERENCE_${budget.reason}`);
  }
  return Object.freeze({
    valid: true,
    ready: true,
    admitted: true,
    stage,
    reason: 'GHAW_PRE_INFERENCE_ADMITTED',
    readOnly: true,
    offline: true,
    mutatesGitHub: false,
    liveTransitionImplemented: false,
    billedAccountScope: evidence.billedAccountScope,
    accountingObservedAtMs: evidence.accounting.observedAtMs,
    hardStopReceiptId: evidence.hardStopReceipt.receiptId,
    targetRepository: evidence.ownerAuthorization.repository,
    targetRepositoryId: evidence.ownerAuthorization.repositoryId,
    targetDefaultBranch: repositoryEvidence.defaultBranch,
    pinnedFactorySha: input.pinnedFactorySha,
    remainingIncludedAiCredits: evidence.accounting.remainingIncludedAiCredits,
    runAiCreditsRequired: evidence.accounting.runAiCreditsRequired,
    reservationId: evidence.accounting.reservationId,
    reservationScope: evidence.accounting.reservationScope,
    reservedIncludedAiCredits: evidence.accounting.reservedIncludedAiCredits,
    activeIncludedAiCredits: evidence.accounting.activeIncludedAiCredits
  });
}

export function verifyGhAwOnboardingContract(input) {
  const stage = 'gh-aw-onboarding-contract';
  const expected = GHAW_ONBOARDING_WORKFLOW_CONTRACT;
  if (!dataObject(input)) return denied(stage, 'GHAW_CONTRACT_INPUT_INVALID');
  if (input.version !== expected.version) {
    return denied(stage, 'GHAW_CONTRACT_VERSION_UNSUPPORTED');
  }
  if (!exact(input, [
    'version', 'enabled', 'preInferenceAdmission', 'safeOutputs',
    'discoveryJob', 'writeJob', 'untrustedInput'
  ]) ||
      typeof input.enabled !== 'boolean' ||
      !exact(input.preInferenceAdmission, Object.keys(expected.preInferenceAdmission)) ||
      !['runsBeforeAgent', 'requiresVerifiedAccounting', 'rejectsEstimatedAccounting',
        'requiresIncludedCapacity', 'requiresZeroDollarHardStop']
        .every(key => typeof input.preInferenceAdmission[key] === 'boolean') ||
      !exact(input.safeOutputs, ['staged', 'maxAiCredits', 'maxDailyAiCredits']) ||
      !['staged'].every(key => typeof input.safeOutputs[key] === 'boolean') ||
      !Number.isSafeInteger(input.safeOutputs.maxAiCredits) ||
      !Number.isSafeInteger(input.safeOutputs.maxDailyAiCredits) ||
      !exact(input.discoveryJob, [
        'name', 'maxDurationMs', 'permissions', 'mutations', 'receivesUntrustedInput'
      ]) ||
      !token(input.discoveryJob.name, 100) ||
      !Number.isSafeInteger(input.discoveryJob.maxDurationMs) ||
      typeof input.discoveryJob.mutations !== 'boolean' ||
      typeof input.discoveryJob.receivesUntrustedInput !== 'boolean' ||
      !exact(input.writeJob, [
        'name', 'separateFromDiscovery', 'enabled', 'requiresOwnerApproval',
        'permissions', 'runsAfterThreatScan'
      ]) ||
      !token(input.writeJob.name, 100) ||
      !['separateFromDiscovery', 'enabled', 'requiresOwnerApproval', 'runsAfterThreatScan']
        .every(key => typeof input.writeJob[key] === 'boolean') ||
      !exact(input.untrustedInput, [
        'metadataOnly', 'shellExecution', 'forwardedToWriteJob'
      ]) ||
      !Object.values(input.untrustedInput).every(value => typeof value === 'boolean')) {
    return denied(stage, 'GHAW_CONTRACT_INPUT_INVALID');
  }
  if (input.enabled) return denied(stage, 'GHAW_WORKFLOW_MUST_DEFAULT_OFF');
  if (input.preInferenceAdmission.name !== expected.preInferenceAdmission.name ||
      input.preInferenceAdmission.evidenceVariable !==
        expected.preInferenceAdmission.evidenceVariable ||
      input.preInferenceAdmission.evaluator !== expected.preInferenceAdmission.evaluator ||
      !input.preInferenceAdmission.runsBeforeAgent ||
      !input.preInferenceAdmission.requiresVerifiedAccounting ||
      !input.preInferenceAdmission.rejectsEstimatedAccounting ||
      !input.preInferenceAdmission.requiresIncludedCapacity ||
      !input.preInferenceAdmission.requiresZeroDollarHardStop) {
    return denied(stage, 'PRE_INFERENCE_ADMISSION_REQUIRED');
  }
  if (!input.safeOutputs.staged) return denied(stage, 'SAFE_OUTPUTS_STAGING_REQUIRED');
  if (input.safeOutputs.maxAiCredits <= 0 ||
      input.safeOutputs.maxAiCredits > MAX_GHAW_SOFT_CAP_CREDITS ||
      input.safeOutputs.maxDailyAiCredits <= 0 ||
      input.safeOutputs.maxDailyAiCredits > MAX_GHAW_SOFT_CAP_CREDITS ||
      input.safeOutputs.maxDailyAiCredits < input.safeOutputs.maxAiCredits) {
    return denied(stage, 'GHAW_SOFT_CAPS_INVALID');
  }
  if (!permissionsMatch(input.discoveryJob.permissions, expected.discoveryJob.permissions) ||
      input.discoveryJob.mutations || !input.discoveryJob.receivesUntrustedInput) {
    return denied(stage, 'READ_ONLY_DISCOVERY_JOB_REQUIRED');
  }
  if (input.discoveryJob.maxDurationMs <= 0 ||
      input.discoveryJob.maxDurationMs > MAX_EVIDENCE_AGE_MS) {
    return denied(stage, 'GHAW_DISCOVERY_DURATION_INVALID');
  }
  if (input.discoveryJob.name !== expected.discoveryJob.name) {
    return denied(stage, 'GHAW_DISCOVERY_JOB_NAME_INVALID');
  }
  if (input.writeJob.name !== expected.writeJob.name ||
      input.writeJob.name === input.discoveryJob.name ||
      !input.writeJob.separateFromDiscovery || input.writeJob.enabled ||
      !input.writeJob.requiresOwnerApproval || !input.writeJob.runsAfterThreatScan ||
      !permissionsMatch(input.writeJob.permissions, expected.writeJob.permissions)) {
    return denied(stage, 'SAFE_OUTPUT_WRITE_JOB_SEPARATION_REQUIRED');
  }
  if (!input.untrustedInput.metadataOnly || input.untrustedInput.shellExecution ||
      input.untrustedInput.forwardedToWriteJob) {
    return denied(stage, 'UNTRUSTED_INPUT_ISOLATION_REQUIRED');
  }
  return Object.freeze({
    valid: true,
    ready: true,
    stage,
    reason: 'GHAW_ONBOARDING_CONTRACT_VERIFIED',
    readOnly: true,
    offline: true,
    mutatesGitHub: false,
    defaultEnabled: false,
    staged: true,
    maxAiCredits: input.safeOutputs.maxAiCredits,
    maxDailyAiCredits: input.safeOutputs.maxDailyAiCredits,
    maxDiscoveryDurationMs: input.discoveryJob.maxDurationMs,
    readWriteSeparated: true,
    untrustedInputIsolated: true
  });
}

const validStage2Evidence = evidence =>
  exact(evidence, [
    'synthetic', 'durable', 'offline', 'explicitOwnerAuthorization',
    'approverType', 'rulesetHardened', 'independentApprovedReview',
    'squashMergeQueueVerified', 'repoScopedCredentialsVerified'
  ]) &&
  ['synthetic', 'durable', 'offline', 'explicitOwnerAuthorization',
    'rulesetHardened', 'independentApprovedReview', 'squashMergeQueueVerified',
    'repoScopedCredentialsVerified'].every(key => typeof evidence[key] === 'boolean') &&
  token(evidence.approverType, 80);

export function evaluateAutonomousStage2Go(input) {
  const stage = 'stage-2-owner-gated-go';
  if (!exact(input, ['stage1', 'goApproval', 'evidence']) ||
      !dataObject(input.stage1) || !dataObject(input.goApproval) ||
      !validStage2Evidence(input.evidence)) {
    return denied(stage, 'AUTONOMOUS_STAGE2_INPUT_INVALID');
  }
  input = canonicalSnapshot(input);
  if (input === INVALID_SNAPSHOT) {
    return denied(stage, 'AUTONOMOUS_STAGE2_INPUT_INVALID');
  }
  if (input.stage1.valid !== true || input.stage1.ready !== true ||
      input.stage1.reason !== 'AUTONOMOUS_STAGE1_DISABLED_PLAN_READY' ||
      !repoSlug(input.stage1.repository) || !positive(input.stage1.repositoryId) ||
      !dataObject(input.stage1.policy) ||
      !repoSlug(input.stage1.policy.repository) ||
      input.stage1.policy.repository !== input.stage1.repository ||
      input.stage1.policy?.mode !== 'disabled' ||
      input.stage1.policy?.killSwitch !== true ||
      !token(input.stage1.billedAccountScope, 64) ||
      !validPerProductAttribution(input.stage1.perProductAttribution) ||
      !validBillingAttribution(input.stage1.billingAttribution) ||
      (Object.hasOwn(input.stage1, 'transition') &&
        !validStageTransition(
          input.stage1.transition,
          AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage1,
          input.stage1.repository,
          input.stage1.repositoryId
        ))) {
    return denied(stage, 'STAGE1_DISABLED_PLAN_REQUIRED');
  }
  if (!repoSlug(input.goApproval.repository) ||
      !positive(input.goApproval.repositoryId) ||
      !repoSlug(input.goApproval.executionRepository) ||
      !token(input.goApproval.billedAccountScope, 64) ||
      !validPerProductAttribution(input.goApproval.perProductAttribution)) {
    return denied(stage, 'AUTONOMOUS_STAGE2_INPUT_INVALID');
  }
  if (input.goApproval.repository !== input.stage1.repository ||
      input.goApproval.repositoryId !== input.stage1.repositoryId ||
      input.goApproval.executionRepository !== input.stage1.repository) {
    return denied(stage, 'STAGE1_REPOSITORY_EVIDENCE_MISMATCH');
  }
  if (input.goApproval.billedAccountScope !== input.stage1.billedAccountScope ||
      !exactDataEqual(input.goApproval.perProductAttribution, input.stage1.perProductAttribution)) {
    return denied(stage, 'STAGE1_BUDGET_EVIDENCE_MISMATCH');
  }
  if (input.goApproval.targetStage !== 'live-autonomous-delivery') {
    return denied(stage, 'STAGE2_LIVE_DELIVERY_TARGET_REQUIRED');
  }
  if (input.evidence.synthetic) return denied(stage, 'SYNTHETIC_STAGE2_EVIDENCE_FORBIDDEN');
  if (!input.evidence.durable) return denied(stage, 'DURABLE_OWNER_APPROVAL_REQUIRED');
  if (!input.evidence.offline) return denied(stage, 'OFFLINE_STAGE2_EVALUATION_REQUIRED');
  if (!input.evidence.explicitOwnerAuthorization) {
    return denied(stage, 'EXPLICIT_OWNER_AUTHORIZATION_REQUIRED');
  }
  if (input.evidence.approverType !== 'human-owner') {
    return denied(stage, 'BOT_OR_PROXY_APPROVAL_FORBIDDEN');
  }
  if (!input.evidence.rulesetHardened || !input.evidence.independentApprovedReview ||
      !input.evidence.squashMergeQueueVerified || !input.evidence.repoScopedCredentialsVerified) {
    return denied(stage, 'STAGE2_GOVERNANCE_INCOMPLETE');
  }
  const approval = evaluateConsumerGoApproval(input.goApproval);
  return denied(stage, approval.reason, {
    consumerGoEvaluation: approval,
    explicitOwnerGated: true
  });
}
