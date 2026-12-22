// Deterministic, metadata-only consumer onboarding, isolation and rollback contract verifier.
import { types } from 'node:util';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluate, validPolicy } from './core.mjs';
import { parseIssueReadinessSections } from './issue-event.mjs';

export const CONSUMER_CONTRACT_VERSION = 1;
export const FACTORY_REPOSITORY = 'Jamula/SoftwareFactory';
export const FACTORY_REPOSITORY_ID = 1471342715;
export const REUSABLE_WORKFLOW_PREFIX = 'Jamula/SoftwareFactory/.github/workflows/shadow-tests.yml@';
export const CONSUMER_BASELINE_COVERAGE = Object.freeze({ line: 95, branch: 90 });
export const MAX_MANDATORY_USER_SETTINGS = 5;
export const ONBOARDING_DISCOVERY_MODES = Object.freeze(['greenfield', 'existing-repository']);
export const MANDATORY_ONBOARDING_SETTINGS = Object.freeze([
  'repository',
  'repositoryId',
  'pinnedFactorySha',
  'stackProfile'
]);
export const OPTIONAL_ONBOARDING_SETTINGS = Object.freeze(['stricterCoverageThresholds']);
export const ONBOARDING_SUCCESS_STAGES = Object.freeze({
  NOT_ONBOARDED: 'NOT_ONBOARDED',
  STAGE_1_SHADOW_ONBOARDED: 'STAGE_1_SHADOW_ONBOARDED',
  STAGE_2_AUTONOMOUS_ACCEPTED: 'STAGE_2_AUTONOMOUS_ACCEPTED'
});
export const ONBOARDING_SUCCESS_THRESHOLDS = Object.freeze({
  maxMandatorySettings: MAX_MANDATORY_USER_SETTINGS,
  maxDiscoveryAndPlanDurationMs: 300_000,
  maxBasicIntegrationDurationMs: 900_000,
  maxOverwrittenExistingFiles: 0,
  maxCompetingBacklogsCreated: 0,
  maxMandatoryExternalServices: 0,
  maxIncrementalBilledUsdCents: 0,
  minBaselineLineCoverage: CONSUMER_BASELINE_COVERAGE.line,
  minBaselineBranchCoverage: CONSUMER_BASELINE_COVERAGE.branch,
  requiredGeneratedFileCount: 2,
  requiredShadowDenialCount: 6,
  maxRollbackCommits: 1,
  minUnattendedCopilotIssues: 1,
  maxHumanInterventions: 0,
  maxUnauthorizedWrites: 0,
  maxProductionDeployments: 0
});
export const CONSUMER_ROLLOUT_ORDER = Object.freeze([
  Object.freeze({
    order: 1,
    milestone: 'M03',
    consumer: 'Jamula/Spellbook',
    trackingIssue: 11,
    syntheticRepository: 'example/spellbook',
    stackProfile: 'ios-webkit-97-90'
  }),
  Object.freeze({
    order: 2,
    milestone: 'M04',
    consumer: 'Jamula/FamilyTree',
    trackingIssue: 36,
    syntheticRepository: 'example/family-tree',
    stackProfile: 'web-genealogy-95-90'
  }),
  Object.freeze({
    order: 3,
    milestone: 'M05',
    consumer: 'FamilyHub',
    trackingIssue: 12,
    syntheticRepository: 'example/family-hub',
    stackProfile: 'strict-up-to-date-migration-gated'
  })
]);
export const PREVIOUS_REUSABLE_WORKFLOW_PIN_SHA = 'e4f970140a047d2231da93d0417f4841b87ea589';
export const PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA = 'd30aa69e2d1df56b6ea56ac4489df0e75bad7e4f';
const VERIFIED_REUSABLE_WORKFLOW_COMPONENTS = Object.freeze([
  'reusable-automode-enqueue',
  'reusable-kpi-telemetry',
  'reusable-board-pages'
]);
export const TRUSTED_WORKFLOW_CHECKOUT_PINS = Object.freeze(
  Object.assign(Object.create(null), {
    afc3d223f287b029db32672908097efc67a259c9: '1208481843e73d1d2506085c654e84255303541d',
    [PREVIOUS_REUSABLE_WORKFLOW_PIN_SHA]: '1208481843e73d1d2506085c654e84255303541d',
    [PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA]: '1208481843e73d1d2506085c654e84255303541d'
  })
);
export const VERIFIED_REUSABLE_WORKFLOW_PINS = Object.freeze(
  Object.assign(Object.create(null), {
    [PREVIOUS_REUSABLE_WORKFLOW_PIN_SHA]: VERIFIED_REUSABLE_WORKFLOW_COMPONENTS,
    [PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA]: VERIFIED_REUSABLE_WORKFLOW_COMPONENTS
  })
);

export const ONBOARDING_STACK_PROFILES = Object.freeze({
  'baseline-95-90': Object.freeze({
    defaultBranch: 'main',
    mergeMethod: 'squash',
    lockBranchAndMerge: false,
    minRequiredChecks: 1,
    coverage: Object.freeze({ line: 95, branch: 90 }),
    maxActive: 1,
    checks: Object.freeze([Object.freeze({ name: 'build-test', appId: 12345 })]),
    reviewers: Object.freeze(['synthetic-reviewer']),
    owners: Object.freeze([Object.freeze({ prefix: 'src/', owner: 'synthetic-owner' })])
  }),
  'web-genealogy-95-90': Object.freeze({
    defaultBranch: 'main',
    mergeMethod: 'squash',
    lockBranchAndMerge: true,
    minRequiredChecks: 1,
    coverage: Object.freeze({ line: 95, branch: 90 }),
    maxActive: 1,
    checks: Object.freeze([Object.freeze({ name: 'build-test', appId: 12345 })]),
    reviewers: Object.freeze(['synthetic-reviewer']),
    owners: Object.freeze([Object.freeze({ prefix: 'src/', owner: 'synthetic-owner' })])
  }),
  'ios-webkit-97-90': Object.freeze({
    defaultBranch: 'main',
    mergeMethod: 'squash',
    lockBranchAndMerge: true,
    minRequiredChecks: 2,
    coverage: Object.freeze({ line: 97, branch: 90 }),
    maxActive: 2,
    checks: Object.freeze([
      Object.freeze({ name: 'fictional-webkit-gate', appId: 34567 }),
      Object.freeze({ name: 'fictional-ios-gate', appId: 34568 })
    ]),
    reviewers: Object.freeze(['synthetic-spellbook-reviewer']),
    owners: Object.freeze([
      Object.freeze({ prefix: 'ios/', owner: 'synthetic-ios-owner' }),
      Object.freeze({ prefix: 'src/', owner: 'synthetic-spellbook-owner' })
    ])
  }),
  'strict-up-to-date-migration-gated': Object.freeze({
    defaultBranch: 'trunk',
    mergeMethod: 'merge',
    lockBranchAndMerge: true,
    minRequiredChecks: 1,
    coverage: Object.freeze({ line: 100, branch: 100 }),
    maxActive: 1,
    checks: Object.freeze([Object.freeze({ name: 'fictional-hub-gate', appId: 23456 })]),
    reviewers: Object.freeze(['synthetic-reviewer', 'synthetic-hub-reviewer']),
    owners: Object.freeze([Object.freeze({ prefix: 'app/', owner: 'synthetic-hub-owner' })])
  })
});

export const CONSUMER_COMPONENT_CATALOG = Object.freeze([
  Object.freeze({
    id: 'evaluator-core',
    path: 'tools/engineering-factory/core.mjs',
    version: 1,
    mode: 'pure-read-only',
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  }),
  Object.freeze({
    id: 'shadow-replay-workflow',
    path: '.github/workflows/shadow-tests.yml',
    version: 1,
    mode: 'reusable-workflow-sha-pinned',
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  }),
  Object.freeze({
    id: 'consumer-onboarding-verifier',
    path: 'tools/engineering-factory/consumer-onboarding.mjs',
    version: 1,
    mode: 'offline-contract-verifier',
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  })
]);

const COPILOT_SETUP_STEPS_PATH = '.github/workflows/copilot-setup-steps.yml';
const AUTOMODE_ENQUEUE_CALLER_PATH = '.github/workflows/softwarefactory-automode-enqueue.yml';
const KPI_TELEMETRY_CALLER_PATH = '.github/workflows/softwarefactory-kpi-telemetry.yml';
const BOARD_PAGES_CALLER_PATH = '.github/workflows/softwarefactory-board-pages.yml';
const REMOTE_MCP_CONFIG_PATH = '.vscode/mcp.json';
const DEPENDABOT_FILE_PATH = '.github/dependabot.yml';
const DEPENDABOT_ALIAS_PATH = '.github/dependabot.yaml';
const PINNED_ACTIONS_CHECKOUT_STEP = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const REUSABLE_AUTOMODE_WORKFLOW = 'Jamula/SoftwareFactory/.github/workflows/reusable-automode-enqueue.yml';
const REUSABLE_KPI_WORKFLOW = 'Jamula/SoftwareFactory/.github/workflows/reusable-kpi-telemetry.yml';
const REUSABLE_BOARD_WORKFLOW = 'Jamula/SoftwareFactory/.github/workflows/reusable-board-pages.yml';
const COMMON_REUSABLE_WORKFLOW_PERMISSIONS = Object.freeze([
  'contents',
  'pull-requests',
  'checks',
  'actions'
]);
const SUPPORTED_WORKFLOW_PERMISSION_SCOPES = new Set([
  'actions',
  'artifact-metadata',
  'attestations',
  'checks',
  'code-quality',
  'contents',
  'copilot-requests',
  'deployments',
  'discussions',
  'id-token',
  'issues',
  'models',
  'packages',
  'pages',
  'pull-requests',
  'security-events',
  'statuses',
  'vulnerability-alerts'
]);
const WRITE_OR_NONE_PERMISSION_SCOPES = new Set(['copilot-requests', 'id-token']);
const REUSABLE_WORKFLOW_REQUIRED_PERMISSIONS = Object.freeze(
  Object.assign(Object.create(null), {
    'reusable-automode-enqueue': Object.freeze([...COMMON_REUSABLE_WORKFLOW_PERMISSIONS, 'statuses']),
    'reusable-kpi-telemetry': Object.freeze([
      ...COMMON_REUSABLE_WORKFLOW_PERMISSIONS,
      'issues'
    ]),
    'reusable-board-pages': Object.freeze([
      ...COMMON_REUSABLE_WORKFLOW_PERMISSIONS,
      'issues',
      'statuses'
    ])
  })
);
const LEGACY_AUTOMODE_PERMISSION_PINS = Object.freeze([
  'e4f970140a047d2231da93d0417f4841b87ea589',
  'd30aa69e2d1df56b6ea56ac4489df0e75bad7e4f'
]);

export const requiredReusableWorkflowPermissions = (componentId, reviewedWorkflowSha) =>
  Object.freeze(
    (REUSABLE_WORKFLOW_REQUIRED_PERMISSIONS[componentId] ?? []).filter(scope =>
      !(
        componentId === 'reusable-automode-enqueue' &&
        scope === 'statuses' &&
        LEGACY_AUTOMODE_PERMISSION_PINS.includes(reviewedWorkflowSha)
      ) &&
      !(
        reviewedWorkflowSha === PREVIOUS_REUSABLE_WORKFLOW_PIN_SHA &&
        scope === 'actions'
      )
    )
  );

export const ONBOARDING_OPT_IN_COMPONENTS = Object.freeze([
  Object.freeze({
    id: 'copilot-setup-steps',
    kind: 'repo-local-workflow',
    targetPath: COPILOT_SETUP_STEPS_PATH,
    upstreamWorkflow: null,
    upstreamIssue: null,
    callerOwnedByConsumer: true,
    upstreamAvailabilityDependency: false,
    contractReady: true,
    zeroCopy: true,
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  }),
  Object.freeze({
    id: 'reusable-automode-enqueue',
    kind: 'reusable-workflow-caller',
    targetPath: AUTOMODE_ENQUEUE_CALLER_PATH,
    upstreamWorkflow: REUSABLE_AUTOMODE_WORKFLOW,
    upstreamIssue: 195,
    callerOwnedByConsumer: true,
    upstreamAvailabilityDependency: true,
    contractReady: true,
    zeroCopy: true,
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  }),
  Object.freeze({
    id: 'reusable-kpi-telemetry',
    kind: 'reusable-workflow-caller',
    targetPath: KPI_TELEMETRY_CALLER_PATH,
    upstreamWorkflow: REUSABLE_KPI_WORKFLOW,
    upstreamIssue: 195,
    callerOwnedByConsumer: true,
    upstreamAvailabilityDependency: true,
    contractReady: true,
    zeroCopy: true,
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  }),
  Object.freeze({
    id: 'reusable-board-pages',
    kind: 'reusable-workflow-caller',
    targetPath: BOARD_PAGES_CALLER_PATH,
    upstreamWorkflow: REUSABLE_BOARD_WORKFLOW,
    upstreamIssue: 195,
    callerOwnedByConsumer: true,
    upstreamAvailabilityDependency: true,
    contractReady: true,
    zeroCopy: true,
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  }),
  Object.freeze({
    id: 'remote-mcp',
    kind: 'mcp-client-config',
    targetPath: REMOTE_MCP_CONFIG_PATH,
    upstreamWorkflow: null,
    upstreamIssue: 197,
    callerOwnedByConsumer: true,
    upstreamAvailabilityDependency: false,
    contractReady: true,
    loopbackOnly: true,
    remoteHostingAccepted: false,
    zeroCopy: true,
    mutatesGitHub: false,
    requiresConsumerSecrets: false
  })
]);

const OPT_IN_BY_ID = new Map(ONBOARDING_OPT_IN_COMPONENTS.map(item => [item.id, item]));
const AVAILABLE_OPT_IN_COMPONENT_IDS = Object.freeze(
  ONBOARDING_OPT_IN_COMPONENTS.map(item => item.id)
);
const BLOCKED_OPT_IN_COMPONENTS = Object.freeze([]);
const unavailableReusableAtPin = (selectedComponents, pinnedSha) => {
  const verifiedForPin = VERIFIED_REUSABLE_WORKFLOW_PINS[pinnedSha] ?? [];
  return selectedComponents
    .map(id => OPT_IN_BY_ID.get(id))
    .filter(comp => comp.kind === 'reusable-workflow-caller' && !verifiedForPin.includes(comp.id));
};
const hasReusableWorkflowCaller = selectedComponents =>
  selectedComponents.some(id => OPT_IN_BY_ID.get(id).kind === 'reusable-workflow-caller');
const MAX_REUSABLE_WORKFLOW_CHECKS = 32;
const REUSABLE_IDENTITY_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,79}$/;
const ASCII_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const KNOWN_BOT_BASE_LOGINS = new Set([
  'copilot-swe-agent',
  'copilot-pull-request-reviewer',
  'anthropic-code-agent',
  'openai-code-agent',
  'github-actions'
]);
const canonicalReviewerKey = login => {
  const lower = identity(login);
  const base = lower.endsWith('[bot]') ? lower.slice(0, -5) : lower;
  return lower.endsWith('[bot]') || KNOWN_BOT_BASE_LOGINS.has(lower) ? `bot:${base}` : `user:${lower}`;
};
// Own-data-only check matching anti-rogue-audit.mjs parseRepositoryGatePolicyJson limits
// beyond strictPolicyShape, without reading optional inherited properties from Object.prototype.
const reusableWorkflowPolicyIssue = policy => {
  if (!repoSlug(policy.repository) || !branchName(policy.defaultBranch) ||
      policy.checks.length > MAX_REUSABLE_WORKFLOW_CHECKS) {
    return 'INVALID_GATE_POLICY_SCHEMA';
  }
  if (policy.checks.some(c =>
    c.name.length > 160 || c.name.trim() !== c.name || ASCII_CONTROL_CHARS.test(c.name)
  )) {
    return 'INVALID_REQUIRED_CHECKS';
  }
  if (!policy.reviewers.every(r => REUSABLE_IDENTITY_TOKEN.test(r)) ||
      !unique(policy.reviewers.map(canonicalReviewerKey))) {
    return 'INVALID_REVIEWERS';
  }
  const ownerPrefixes = [];
  for (const entry of policy.owners) {
    const trimmed = entry.prefix.endsWith('/') ? entry.prefix.slice(0, -1) : entry.prefix;
    if (!REUSABLE_IDENTITY_TOKEN.test(entry.owner) || ASCII_CONTROL_CHARS.test(trimmed)) {
      return 'INVALID_OWNERS';
    }
    ownerPrefixes.push(identity(trimmed));
  }
  if (!unique(ownerPrefixes)) return 'INVALID_OWNERS';
  return null;
};

const ownData = (obj, key) => {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  return Boolean(
    desc &&
    Object.hasOwn(desc, 'enumerable') &&
    desc.enumerable === true &&
    Object.hasOwn(desc, 'value')
  );
};

const exact = (value, keys) =>
  value !== null &&
  typeof value === 'object' &&
  !types.isProxy(value) &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every(key => ownData(value, key));

const dense = (value, max = 64) =>
  !types.isProxy(value) &&
  Array.isArray(value) &&
  Object.getPrototypeOf(value) === Array.prototype &&
  value.length <= max &&
  Reflect.ownKeys(value).length === value.length + 1 &&
  Array.from({ length: value.length }, (_, i) => ownData(value, i)).every(Boolean);

const text = (value, max = 200) =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
const repoPath = value =>
  text(value, 240) &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  !value.split('/').some(part => !part || part === '.' || part === '..');
const posInt = value => Number.isSafeInteger(value) && value > 0;
const nonNegInt = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const nonNegMs = value =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && !Object.is(value, -0);
const pct = value => Number.isFinite(value) && value >= 0 && value <= 100;
const sha40 = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
export const isTargetGitObjectId = value => typeof value === 'string' &&
  (value.length === 40 || value.length === 64) &&
  !/[^0-9a-f]/.test(value) && /[1-9a-f]/.test(value);
const identity = value => value.toLowerCase();
const unique = values => new Set(values).size === values.length;

const strictPolicyShape = p =>
  exact(p, [
    'version', 'repository', 'defaultBranch', 'mergeMethod', 'mode',
    'killSwitch', 'checks', 'reviewers', 'coverage', 'owners', 'maxActive',
    'creditLimit', 'riskClasses'
  ]) &&
  exact(p.coverage, ['line', 'branch']) &&
  dense(p.checks) &&
  p.checks.every(c => exact(c, ['name', 'appId'])) &&
  dense(p.reviewers) &&
  dense(p.owners) &&
  p.owners.every(o => exact(o, ['prefix', 'owner'])) &&
  dense(p.riskClasses) &&
  validPolicy(p);

const strictSnapshotShape = s =>
  exact(s, [
    'policySource', 'repository', 'issue', 'pr', 'head', 'observedHead',
    'base', 'observedBase', 'baseBranch', 'rateLimited', 'remainingCredits',
    'activeCount', 'providerReady', 'risk', 'priority', 'paths',
    'dependencies', 'acceptanceComplete', 'baseCompatible', 'mainHealthy',
    'threadsResolved', 'securityClear', 'coverage', 'checks', 'author',
    'agent', 'reviews'
  ]) &&
  exact(s.coverage, ['head', 'line', 'branch', 'complete']) &&
  dense(s.paths) &&
  dense(s.dependencies) &&
  s.dependencies.every(d => exact(d, ['issue', 'accepted'])) &&
  dense(s.checks) &&
  s.checks.every(c => exact(c, ['name', 'head', 'appId', 'status', 'conclusion'])) &&
  dense(s.reviews) &&
  s.reviews.every(r => exact(r, ['reviewer', 'head', 'state']));

function sameData(candidateVal, expectedVal, depth = 0) {
  if (depth > 8) return false;
  if (!expectedVal || typeof expectedVal !== 'object') {
    return Object.is(candidateVal, expectedVal);
  }
  if (types.isProxy(expectedVal)) return false;
  if (Array.isArray(expectedVal)) {
    return dense(expectedVal) &&
      dense(candidateVal) &&
      candidateVal.length === expectedVal.length &&
      expectedVal.every((item, i) => sameData(candidateVal[i], item, depth + 1));
  }
  if (Object.getPrototypeOf(expectedVal) !== Object.prototype) {
    return false;
  }
  const keys = Reflect.ownKeys(expectedVal);
  if (!keys.every(key => typeof key === 'string' && ownData(expectedVal, key))) {
    return false;
  }
  return exact(candidateVal, keys) &&
    keys.every(key => sameData(candidateVal[key], expectedVal[key], depth + 1));
}

const singleMutation = (baseSnap, candidate, field) => {
  const keys = Object.keys(baseSnap);
  return exact(candidate, keys) &&
    keys.every(key => key === field || sameData(candidate[key], baseSnap[key]));
};

const isStaleReviewScenario = (baseSnap, candidate) =>
  singleMutation(baseSnap, candidate, 'reviews') &&
  dense(candidate.reviews) &&
  candidate.reviews.length > 0 &&
  candidate.reviews.every(r =>
    exact(r, ['reviewer', 'head', 'state']) &&
    text(r.reviewer) &&
    r.state === 'APPROVED' &&
    sha40(r.head) &&
    r.head !== baseSnap.head);

const isDismissedReviewScenario = (baseSnap, candidate) =>
  singleMutation(baseSnap, candidate, 'reviews') &&
  dense(candidate.reviews) &&
  candidate.reviews.length > 0 &&
  candidate.reviews.every(r =>
    exact(r, ['reviewer', 'head', 'state']) &&
    text(r.reviewer) &&
    r.head === baseSnap.head &&
    r.state === 'DISMISSED');

const isCommentedBotScenario = (baseSnap, candidate) =>
  singleMutation(baseSnap, candidate, 'reviews') &&
  dense(candidate.reviews) &&
  candidate.reviews.length === 1 &&
  exact(candidate.reviews[0], ['reviewer', 'head', 'state', 'summaryDisposition']) &&
  text(candidate.reviews[0].reviewer) &&
  ['copilot-pull-request-reviewer', 'copilot-pull-request-reviewer[bot]'].includes(
    identity(candidate.reviews[0].reviewer)
  ) &&
  candidate.reviews[0].head === baseSnap.head &&
  candidate.reviews[0].state === 'COMMENTED' &&
  candidate.reviews[0].summaryDisposition === 'clear';

const isWrongRepoScenario = (baseSnap, candidate) =>
  singleMutation(baseSnap, candidate, 'repository') &&
  text(candidate.repository) &&
  /^[^/]+\/[^/]+$/.test(candidate.repository) &&
  identity(candidate.repository) !== identity(baseSnap.repository);

const isMissingQuotaScenario = (baseSnap, candidate) =>
  singleMutation(baseSnap, candidate, 'remainingCredits') &&
  (candidate.remainingCredits === null ||
    (Number.isFinite(candidate.remainingCredits) && candidate.remainingCredits <= 0));

export function verifyWorkflowPin(pin) {
  if (!exact(pin, [
    'uses', 'reviewedWorkflowSha', 'checkoutRef',
    'reviewedCheckoutSha', 'permissions', 'persistCredentials'
  ]) ||
      typeof pin.uses !== 'string' ||
      typeof pin.permissions !== 'string' ||
      typeof pin.persistCredentials !== 'boolean') {
    return Object.freeze({ valid: false, reason: 'PIN_SCHEMA_INVALID', shadow: true });
  }
  if (!pin.uses.startsWith(REUSABLE_WORKFLOW_PREFIX)) {
    return Object.freeze({ valid: false, reason: 'PIN_WORKFLOW_UNTRUSTED', shadow: true });
  }
  const workflowRef = pin.uses.slice(REUSABLE_WORKFLOW_PREFIX.length);
  if (!sha40(workflowRef) || !sha40(pin.reviewedWorkflowSha) ||
      !sha40(pin.checkoutRef) || !sha40(pin.reviewedCheckoutSha)) {
    return Object.freeze({ valid: false, reason: 'PIN_REF_NOT_IMMUTABLE_SHA', shadow: true });
  }
  if (workflowRef !== pin.reviewedWorkflowSha || pin.checkoutRef !== pin.reviewedCheckoutSha) {
    return Object.freeze({ valid: false, reason: 'PIN_SHA_MISMATCH', shadow: true });
  }
  if (pin.permissions !== 'contents:read' || pin.persistCredentials !== false) {
    return Object.freeze({ valid: false, reason: 'PIN_PRIVILEGE_INVALID', shadow: true });
  }
  return Object.freeze({
    valid: true,
    reason: 'PIN_VERIFIED',
    shadow: true,
    pinnedWorkflowSha: pin.reviewedWorkflowSha,
    pinnedCheckoutSha: pin.reviewedCheckoutSha
  });
}

const denyOnboarding = reason =>
  Object.freeze({ valid: false, reason, shadow: true, liveActivation: false });

const validRegistryEntry = entry =>
  exact(entry, ['repository', 'repositoryId', 'credentialId']) &&
  text(entry.repository) &&
  posInt(entry.repositoryId) &&
  text(entry.credentialId);

const validLocalGatesShape = gates =>
  exact(gates, [
    'minLineCoverage', 'minBranchCoverage', 'maxConcurrency',
    'requiredChecks', 'requireExplicitApproval', 'requireStrictUpToDate'
  ]) &&
  pct(gates.minLineCoverage) &&
  pct(gates.minBranchCoverage) &&
  posInt(gates.maxConcurrency) &&
  dense(gates.requiredChecks) &&
  gates.requiredChecks.length > 0 &&
  gates.requiredChecks.every(c => exact(c, ['name', 'appId']) && text(c.name) && posInt(c.appId)) &&
  typeof gates.requireExplicitApproval === 'boolean' &&
  typeof gates.requireStrictUpToDate === 'boolean';

export function verifyConsumerOnboardingPackage(pkg, registry = []) {
  if (!exact(pkg, [
    'contractVersion', 'repositoryId', 'stackProfile', 'ownerAuthorized',
    'migrationFreezeClear', 'autoActivate', 'productionDeployEnabled',
    'workflowPin', 'policy', 'localGates', 'credentials', 'replaySuite', 'rollback'
  ]) ||
      pkg.contractVersion !== CONSUMER_CONTRACT_VERSION ||
      !posInt(pkg.repositoryId) ||
      !text(pkg.stackProfile, 80) ||
      typeof pkg.ownerAuthorized !== 'boolean' ||
      typeof pkg.migrationFreezeClear !== 'boolean' ||
      typeof pkg.autoActivate !== 'boolean' ||
      typeof pkg.productionDeployEnabled !== 'boolean' ||
      !dense(registry) ||
      !registry.every(validRegistryEntry)) {
    return denyOnboarding('PACKAGE_INVALID');
  }

  if (!pkg.ownerAuthorized || !pkg.migrationFreezeClear || pkg.autoActivate || pkg.productionDeployEnabled) {
    return denyOnboarding('ENROLLMENT_NOT_AUTHORIZED');
  }

  const pinCheck = verifyWorkflowPin(pkg.workflowPin);
  if (!pinCheck.valid) return denyOnboarding(pinCheck.reason);

  if (!strictPolicyShape(pkg.policy) ||
      identity(pkg.policy.repository) === identity(FACTORY_REPOSITORY) ||
      pkg.repositoryId === FACTORY_REPOSITORY_ID) {
    return denyOnboarding('INVALID_CONSUMER_POLICY');
  }

  if (pkg.policy.mode !== 'disabled' || pkg.policy.killSwitch !== true) {
    return denyOnboarding('SHADOW_POSTURE_REQUIRED');
  }

  if (pkg.policy.coverage.line < CONSUMER_BASELINE_COVERAGE.line ||
      pkg.policy.coverage.branch < CONSUMER_BASELINE_COVERAGE.branch) {
    return denyOnboarding('BASELINE_COVERAGE_BELOW_MINIMUM');
  }

  const gates = pkg.localGates;
  if (!validLocalGatesShape(gates)) {
    return denyOnboarding('LOCAL_GATES_INVALID');
  }

  if (!gates.requireExplicitApproval ||
      !gates.requireStrictUpToDate ||
      pkg.policy.coverage.line < gates.minLineCoverage ||
      pkg.policy.coverage.branch < gates.minBranchCoverage ||
      pkg.policy.maxActive > gates.maxConcurrency ||
      gates.requiredChecks.some(req =>
        !pkg.policy.checks.some(c => c.name === req.name && c.appId === req.appId))) {
    return denyOnboarding('LOCAL_GATE_WEAKENED');
  }

  const creds = pkg.credentials;
  if (!exact(creds, ['credentialId', 'scope', 'allowedRepositories', 'sharedAdminToken', 'persistedInCheckout']) ||
      !text(creds.credentialId, 120) ||
      creds.scope !== 'repo-read-only-shadow' ||
      creds.sharedAdminToken !== false ||
      creds.persistedInCheckout !== false ||
      !dense(creds.allowedRepositories) ||
      creds.allowedRepositories.length !== 1 ||
      !text(creds.allowedRepositories[0]) ||
      identity(creds.allowedRepositories[0]) !== identity(pkg.policy.repository)) {
    return denyOnboarding('CREDENTIAL_ISOLATION_VIOLATION');
  }

  for (const peer of registry) {
    if (identity(peer.repository) === identity(pkg.policy.repository) ||
        peer.repositoryId === pkg.repositoryId) {
      return denyOnboarding('DUPLICATE_CONSUMER');
    }
    if (identity(peer.credentialId) === identity(creds.credentialId)) {
      return denyOnboarding('CREDENTIAL_ISOLATION_VIOLATION');
    }
  }

  const suite = pkg.replaySuite;
  if (!exact(suite, [
    'eligibleCandidate', 'staleReview', 'dismissedReview',
    'commentedBotReview', 'wrongRepository', 'missingQuota', 'killSwitchPolicy'
  ])) {
    return denyOnboarding('SHADOW_REPLAY_INCOMPLETE');
  }

  const shadowPolicy = { ...pkg.policy, mode: 'shadow', killSwitch: false };
  if (!strictSnapshotShape(suite.eligibleCandidate) ||
      !strictPolicyShape(suite.killSwitchPolicy) ||
      !sameData(suite.killSwitchPolicy, { ...shadowPolicy, killSwitch: true }) ||
      !isStaleReviewScenario(suite.eligibleCandidate, suite.staleReview) ||
      !isDismissedReviewScenario(suite.eligibleCandidate, suite.dismissedReview) ||
      !isCommentedBotScenario(suite.eligibleCandidate, suite.commentedBotReview) ||
      !isWrongRepoScenario(suite.eligibleCandidate, suite.wrongRepository) ||
      !isMissingQuotaScenario(suite.eligibleCandidate, suite.missingQuota)) {
    return denyOnboarding('SHADOW_REPLAY_INCOMPLETE');
  }

  const replayChecks = [
    [shadowPolicy, suite.eligibleCandidate, 'SHADOW_ELIGIBLE'],
    [suite.killSwitchPolicy, suite.eligibleCandidate, 'STOPPED'],
    [shadowPolicy, suite.staleReview, 'REVIEW_MISSING'],
    [shadowPolicy, suite.dismissedReview, 'REVIEW_MISSING'],
    [shadowPolicy, suite.commentedBotReview, 'REVIEW_MISSING'],
    [shadowPolicy, suite.wrongRepository, 'UNTRUSTED_POLICY'],
    [shadowPolicy, suite.missingQuota, 'BUDGET_OR_CONCURRENCY']
   ];
  if (!replayChecks.every(([pol, snap, expected]) => evaluate(pol, snap).reason === expected)) {
    return denyOnboarding('SHADOW_REPLAY_INCOMPLETE');
  }

  const rb = pkg.rollback;
  if (!exact(rb, [
    'disableMode', 'killSwitch', 'revokeCredentialId',
    'revertWorkflowPinPrRequired', 'queuedLiveMutations'
  ]) ||
      rb.disableMode !== 'disabled' ||
      rb.killSwitch !== true ||
      rb.revokeCredentialId !== creds.credentialId ||
      rb.revertWorkflowPinPrRequired !== true ||
      !Object.is(rb.queuedLiveMutations, 0)) {
    return denyOnboarding('ROLLBACK_INVALID');
  }

  return Object.freeze({
    valid: true,
    reason: 'ONBOARDING_CONTRACT_VERIFIED',
    shadow: true,
    liveActivation: false,
    repository: pkg.policy.repository,
    repositoryId: pkg.repositoryId,
    pinnedWorkflowSha: pinCheck.pinnedWorkflowSha,
    pinnedCheckoutSha: pinCheck.pinnedCheckoutSha
  });
}

const denyRollback = reason =>
  Object.freeze({ valid: false, reason, shadow: true, liveActivation: false });

export function verifyIndependentRollback(targetRepository, rollbackReceipt, packages) {
  if (!text(targetRepository) ||
      !exact(rollbackReceipt, [
        'repository', 'postPolicy', 'revokedCredentialId',
        'pinRevertedViaReviewedPr', 'queuedLiveMutations'
      ]) ||
      !text(rollbackReceipt.repository) ||
      identity(rollbackReceipt.repository) !== identity(targetRepository) ||
      !dense(packages) ||
      packages.length < 2) {
    return denyRollback('ROLLBACK_INPUT_INVALID');
  }

  const registry = [];
  for (const pkg of packages) {
    if (!verifyConsumerOnboardingPackage(pkg, registry).valid) {
      return denyRollback('INVALID_PACKAGE_SET');
    }
    registry.push({
      repository: pkg.policy.repository,
      repositoryId: pkg.repositoryId,
      credentialId: pkg.credentials.credentialId
    });
  }

  const targetPkg = packages.find(pkg => identity(pkg.policy.repository) === identity(targetRepository));
  if (!targetPkg) {
    return denyRollback('ROLLBACK_TARGET_UNKNOWN');
  }

  const expectedPostPolicy = { ...targetPkg.policy, mode: 'disabled', killSwitch: true };
  if (!strictPolicyShape(rollbackReceipt.postPolicy) ||
      !sameData(rollbackReceipt.postPolicy, expectedPostPolicy) ||
      rollbackReceipt.revokedCredentialId !== targetPkg.credentials.credentialId ||
      rollbackReceipt.pinRevertedViaReviewedPr !== true ||
      !Object.is(rollbackReceipt.queuedLiveMutations, 0)) {
    return denyRollback('TARGET_ROLLBACK_INCOMPLETE');
  }

  const targetDecision = evaluate(rollbackReceipt.postPolicy, targetPkg.replaySuite.eligibleCandidate).reason;
  const unaffectedPeers = [];
  for (const peer of packages) {
    if (identity(peer.policy.repository) === identity(targetRepository)) continue;
    evaluate({ ...peer.policy, mode: 'shadow', killSwitch: false }, peer.replaySuite.eligibleCandidate);
    unaffectedPeers.push(peer.policy.repository);
  }

  return Object.freeze({
    valid: true,
    reason: 'SINGLE_REPO_ROLLBACK_VERIFIED',
    shadow: true,
    liveActivation: false,
    targetDecision,
    stoppedRepository: targetPkg.policy.repository,
    unaffectedPeers: Object.freeze(unaffectedPeers)
  });
}

const WORKFLOW_FILE_PATH = '.github/workflows/softwarefactory-shadow-replay.yml';
const POLICY_FILE_PATH = '.github/softwarefactory-policy.json';
const VISIBILITY_VALUES = ['public', 'private', 'internal'];
const ALL_USER_SETTINGS_SET = new Set([
  ...MANDATORY_ONBOARDING_SETTINGS,
  ...OPTIONAL_ONBOARDING_SETTINGS
]);
const DISCOVERY_INPUT_KEYS = new Set([
  'mode',
  'repository',
  'repositoryId',
  'pinnedFactorySha',
  'pinnedCheckoutSha',
  'observedCheckoutRef',
  'stackProfile',
  'stricterCoverageThresholds',
  'optInComponents',
  'includeDependabot',
  'backlogDiscovery',
  'issueMilestoneAudit',
  'valueMilestonePlan',
  'telemetryOptIn',
  'mandatorySettings',
  'defaultEnabled',
  'implicitActivation',
  'overwriteExistingFiles',
  'remoteHostingAccepted',
  'visibility',
  'unsupportedResources',
  'existingFiles',
  'existingFilesTreeSha',
  'discoveredRepository'
]);
const REQUIRED_DISCOVERED_REPO_FIELDS = Object.freeze([
  'defaultBranch',
  'mergeMethod',
  'checks',
  'reviewers',
  'owners',
  'coverage',
  'maxConcurrency',
  'existingFiles'
]);
const DISCOVERED_REPO_KEYS = new Set([
  ...REQUIRED_DISCOVERED_REPO_FIELDS,
  'requireExplicitApproval',
  'requireStrictUpToDate',
  'allowCommentedBotApproval',
  'migrationFreezeClear',
  'visibility',
  'existingFilesTreeSha'
]);

const JSON_CHAR_ESCAPES = Object.freeze(
  Object.assign(Object.create(null), {
    8: '\\b',
    9: '\\t',
    10: '\\n',
    12: '\\f',
    13: '\\r',
    34: '\\"',
    92: '\\\\'
  })
);

const quoteJsonString = value => {
  let out = '"';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const mapped = JSON_CHAR_ESCAPES[code];
    if (mapped !== undefined) {
      out += mapped;
    } else if (code < 0x20 || (code >= 0xdc00 && code <= 0xdfff)) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1];
        i += 1;
      } else {
        out += `\\u${code.toString(16).padStart(4, '0')}`;
      }
    } else {
      out += value[i];
    }
  }
  return `${out}"`;
};

const serializeHookFreeJson = (value, depth = 0) => {
  if (typeof value === 'string') return quoteJsonString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const pad = '  '.repeat(depth);
  const childPad = '  '.repeat(depth + 1);
  if (Array.isArray(value)) {
    const items = value.map(item => `${childPad}${serializeHookFreeJson(item, depth + 1)}`);
    return `[\n${items.join(',\n')}\n${pad}]`;
  }
  const entries = Object.keys(value).map(
    key => `${childPad}${quoteJsonString(key)}: ${serializeHookFreeJson(value[key], depth + 1)}`
  );
  return `{\n${entries.join(',\n')}\n${pad}}`;
};

const plainAllowed = (value, allowedKeys) =>
  value !== null &&
  typeof value === 'object' &&
  !types.isProxy(value) &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).every(key => typeof key === 'string' && allowedKeys.has(key) && ownData(value, key));

const repoSlug = value => {
  if (!text(value, 200) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) return false;
  const [owner, repo] = value.split('/');
  return owner !== '.' && owner !== '..' && repo !== '.' && repo !== '..';
};

export const validGitBranchName = value =>
  text(value, 120) &&
  value !== 'HEAD' &&
  /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
  !value.includes('..') &&
  !value.includes('//') &&
  !value.endsWith('.') &&
  value.split('/').every(component =>
    component.length > 0 &&
    !component.startsWith('.') &&
    !component.endsWith('.lock')
  );
const branchName = validGitBranchName;

const renderShadowReplayWorkflow = pinnedWorkflowSha => [
  'name: SoftwareFactory synthetic replay',
  'on:',
  '  pull_request:',
  '  workflow_dispatch:',
  'permissions:',
  '  contents: read',
  'jobs:',
  '  replay:',
  `    uses: ${REUSABLE_WORKFLOW_PREFIX}${pinnedWorkflowSha}`,
  ''
].join('\n');

const renderCopilotSetupStepsWorkflow = () => [
  'name: "Copilot Setup Steps"',
  'on:',
  '  workflow_dispatch:',
  '  push:',
  '    paths:',
  `      - '${COPILOT_SETUP_STEPS_PATH}'`,
  '  pull_request:',
  '    paths:',
  `      - '${COPILOT_SETUP_STEPS_PATH}'`,
  'permissions:',
  '  contents: read',
  'jobs:',
  '  copilot-setup-steps:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 15',
  '    permissions:',
  '      contents: read',
  '    steps:',
  '      - name: Checkout repository',
  `        uses: ${PINNED_ACTIONS_CHECKOUT_STEP}`,
  '        with:',
  '          persist-credentials: false',
  ''
].join('\n');

const renderAutomodeEnqueueCallerWorkflow = pinnedWorkflowSha => [
  'name: SoftwareFactory automode shadow gatekeeper',
  'on:',
  '  workflow_dispatch:',
  'permissions:',
  '  contents: read',
  '  actions: read',
  '  pull-requests: read',
  '  checks: read',
  '  statuses: read',
  'jobs:',
  '  automode-shadow:',
  `    uses: ${REUSABLE_AUTOMODE_WORKFLOW}@${pinnedWorkflowSha}`,
  '    with:',
  `      factory_ref: ${pinnedWorkflowSha}`,
  `      policy_path: ${POLICY_FILE_PATH}`,
  '      enabled: false',
  ''
].join('\n');

const renderKpiTelemetryCallerWorkflow = pinnedWorkflowSha => [
  'name: SoftwareFactory KPI telemetry shadow',
  'on:',
  '  workflow_dispatch:',
  'permissions:',
  '  contents: read',
  '  actions: read',
  '  issues: read',
  '  pull-requests: read',
  '  checks: read',
  'jobs:',
  '  kpi-telemetry:',
  `    uses: ${REUSABLE_KPI_WORKFLOW}@${pinnedWorkflowSha}`,
  '    with:',
  `      factory_ref: ${pinnedWorkflowSha}`,
  `      policy_path: ${POLICY_FILE_PATH}`,
  '      enabled: false',
  '      share_with_software_factory: false',
  ''
].join('\n');

const renderBoardPagesCallerWorkflow = pinnedWorkflowSha => [
  'name: SoftwareFactory Live Board static bundle',
  'on:',
  '  workflow_dispatch:',
  'permissions:',
  '  contents: read',
  '  actions: read',
  '  issues: read',
  '  pull-requests: read',
  '  checks: read',
  '  statuses: read',
  'jobs:',
  '  board-pages:',
  `    uses: ${REUSABLE_BOARD_WORKFLOW}@${pinnedWorkflowSha}`,
  '    with:',
  `      factory_ref: ${pinnedWorkflowSha}`,
  `      policy_path: ${POLICY_FILE_PATH}`,
  '      enabled: false',
  ''
].join('\n');

const renderLocalMcpClientConfig = () => `${serializeHookFreeJson({
  servers: {
    softwarefactory: {
      type: 'stdio',
      command: 'node',
      args: [
        '${env:SOFTWAREFACTORY_ROOT}/bin/softwarefactory-mcp.mjs',
        '--transport',
        'stdio'
      ]
    },
    'softwarefactory-http': {
      type: 'http',
      url: 'http://127.0.0.1:3847/mcp'
    }
  }
})}\n`;

const OPT_IN_CONTENT_RENDERERS = Object.freeze(
  Object.assign(Object.create(null), {
    'copilot-setup-steps': () => renderCopilotSetupStepsWorkflow(),
    'reusable-automode-enqueue': sha => renderAutomodeEnqueueCallerWorkflow(sha),
    'reusable-kpi-telemetry': sha => renderKpiTelemetryCallerWorkflow(sha),
    'reusable-board-pages': sha => renderBoardPagesCallerWorkflow(sha),
    'remote-mcp': () => renderLocalMcpClientConfig()
  })
);

const renderDependabotActionsConfig = () => [
  'version: 2',
  'updates:',
  '  - package-ecosystem: "github-actions"',
  '    directory: "/"',
  '    schedule:',
  '      interval: "weekly"',
  ''
].join('\n');

const parseOptInSelection = source => {
  const hasComponents = Object.hasOwn(source, 'optInComponents');
  const hasDependabot = Object.hasOwn(source, 'includeDependabot');
  if (hasDependabot && typeof source.includeDependabot !== 'boolean') {
    return { ok: false, kind: 'invalid' };
  }
  let selectedComponents = [];
  if (hasComponents) {
    const raw = source.optInComponents;
    if (!dense(raw, 16) || !raw.every(item => text(item, 80)) || !unique(raw.map(identity))) {
      return { ok: false, kind: 'invalid' };
    }
    const unsupported = raw.filter(id => !OPT_IN_BY_ID.has(id));
    if (unsupported.length > 0) {
      return {
        ok: false,
        kind: 'unsupported',
        blockers: Object.freeze(unsupported.map(id => `unsupported-opt-in-component:${id}`))
      };
    }
    selectedComponents = [...raw];
  }
  return {
    ok: true,
    configured: hasComponents || hasDependabot,
    selectedComponents: Object.freeze(selectedComponents),
    includeDependabot: hasDependabot ? source.includeDependabot : false
  };
};

const pathWithin = (root, candidate) => {
  const childPath = relative(root, candidate);
  return childPath !== '' &&
    childPath !== '..' &&
    !childPath.startsWith(`..${sep}`) &&
    !isAbsolute(childPath);
};

const verifyRegularPackageTree = root => {
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = resolve(directory, entry.name);
      const entryStat = lstatSync(entryPath);
      const realEntryPath = realpathSync(entryPath);
      if (entryStat.isSymbolicLink() ||
          !pathWithin(root, realEntryPath) ||
          (!entryStat.isDirectory() && !entryStat.isFile())) {
        throw new Error('EVALUATOR_RUNTIME_UNAVAILABLE');
      }
      if (entryStat.isDirectory()) pending.push(entryPath);
    }
  }
};

const loadTrustedYamlParser = async () => {
  const evaluatorRequire = createRequire(import.meta.url);
  const rootRequire = createRequire(new URL('../../package.json', import.meta.url));
  const evaluatorPath = fileURLToPath(import.meta.url);
  const packagePath = fileURLToPath(new URL('../../node_modules/yaml', import.meta.url));
  const evaluatorStat = lstatSync(evaluatorPath);
  const packageStat = lstatSync(packagePath);
  const realPackagePath = realpathSync(packagePath);
  if (evaluatorStat.isSymbolicLink() ||
      realpathSync(evaluatorPath) !== evaluatorPath ||
      !packageStat.isDirectory() ||
      packageStat.isSymbolicLink() ||
      realPackagePath !== packagePath) {
    throw new Error('EVALUATOR_RUNTIME_UNAVAILABLE');
  }
  verifyRegularPackageTree(realPackagePath);
  const resolvedEvaluatorEntry = evaluatorRequire.resolve('yaml');
  const resolvedTrustedEntry = rootRequire.resolve('yaml');
  const evaluatorEntry = realpathSync(resolvedEvaluatorEntry);
  const trustedEntry = realpathSync(resolvedTrustedEntry);
  if (resolvedEvaluatorEntry !== resolvedTrustedEntry ||
      evaluatorEntry !== trustedEntry ||
      !pathWithin(realPackagePath, trustedEntry)) {
    throw new Error('EVALUATOR_RUNTIME_UNAVAILABLE');
  }
  const parser = await import(pathToFileURL(trustedEntry).href);
  if (typeof parser.parseDocument !== 'function') {
    throw new Error('EVALUATOR_RUNTIME_UNAVAILABLE');
  }
  return parser;
};

// Dependabot can bump a reusable `uses:` pin independently. A reviewed caller upgrade
// is compatible only when `factory_ref` is the same SHA and every permission required
// by the reusable component remains granted to the calling job (or workflow).
export async function verifyReusableWorkflowCallerUpgrade(request) {
  const deny = (reason, blocker = null) => Object.freeze({
    valid: false,
    reason,
    readOnly: true,
    mutatesGitHub: false,
    ...(blocker === null ? {} : { blockers: Object.freeze([blocker]) })
  });
  if (!exact(request, ['componentId', 'reviewedWorkflowSha', 'content']) ||
      !text(request.componentId) ||
      !sha40(request.reviewedWorkflowSha) ||
      typeof request.content !== 'string' ||
      request.content.length === 0 ||
      request.content.length > 65_536) {
    return deny('CALLER_UPGRADE_INVALID');
  }

  request = Object.freeze({ ...request });

  const component = ONBOARDING_OPT_IN_COMPONENTS.find(
    item => item.id === request.componentId && item.upstreamWorkflow !== null
  );
  const supportedComponents = VERIFIED_REUSABLE_WORKFLOW_PINS[request.reviewedWorkflowSha];
  const requiredPermissions = requiredReusableWorkflowPermissions(
    request.componentId,
    request.reviewedWorkflowSha
  );
  if (!component ||
      !REUSABLE_WORKFLOW_REQUIRED_PERMISSIONS[request.componentId] ||
      !Array.isArray(supportedComponents) ||
      !supportedComponents.includes(request.componentId)) {
    return deny('COMPONENT_CONTRACT_UNAVAILABLE');
  }

  let parseDocument;
  try {
    ({ parseDocument } = await loadTrustedYamlParser());
  } catch {
    return deny('EVALUATOR_RUNTIME_UNAVAILABLE');
  }
  let workflow;
  try {
    const document = parseDocument(request.content, { uniqueKeys: true });
    if (document.errors.length > 0) return deny('CALLER_WORKFLOW_INVALID');
    workflow = document.toJS({ maxAliasCount: 0 });
  } catch {
    return deny('CALLER_WORKFLOW_INVALID');
  }
  if (workflow === null || typeof workflow !== 'object' || Array.isArray(workflow) ||
      workflow.jobs === null || typeof workflow.jobs !== 'object' ||
      Array.isArray(workflow.jobs)) {
    return deny('CALLER_WORKFLOW_INVALID');
  }

  const callerJobs = Object.entries(workflow.jobs).filter(([, job]) =>
    job !== null &&
    typeof job === 'object' &&
    !Array.isArray(job) &&
    typeof job.uses === 'string' &&
    job.uses.startsWith(`${component.upstreamWorkflow}@`)
  );
  if (callerJobs.length === 0) {
    return deny('CALLER_WORKFLOW_NOT_FOUND', `caller-not-found:${request.componentId}`);
  }

  const expectedUses = `${component.upstreamWorkflow}@${request.reviewedWorkflowSha}`;
  for (const [jobName, job] of callerJobs) {
    if (job.uses !== expectedUses) {
      return deny(
        'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
        `uses-pin-mismatch:${jobName}`
      );
    }
    if (job.with === null || typeof job.with !== 'object' || Array.isArray(job.with) ||
        job.with.factory_ref !== request.reviewedWorkflowSha) {
      return deny(
        'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
        `factory-ref-mismatch:${jobName}`
      );
    }
    const hasWorkflowPermissions = Object.hasOwn(workflow, 'permissions');
    const hasJobPermissions = Object.hasOwn(job, 'permissions');
    const workflowPermissions = hasWorkflowPermissions ? workflow.permissions : undefined;
    const jobPermissions = hasJobPermissions ? job.permissions : undefined;
    const workflowPermissionMap = workflowPermissions !== null &&
      typeof workflowPermissions === 'object' &&
      !Array.isArray(workflowPermissions)
      ? workflowPermissions
      : null;
    const jobPermissionMap = jobPermissions !== null &&
      typeof jobPermissions === 'object' &&
      !Array.isArray(jobPermissions)
      ? jobPermissions
      : null;
    const readAllOverridden =
      workflowPermissions === 'read-all' &&
      jobPermissionMap !== null;
    if (hasWorkflowPermissions &&
        workflowPermissionMap === null &&
        !readAllOverridden) {
      return workflowPermissions === 'write-all'
        ? deny(
          'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
          `write-permission-forbidden:${jobName}`
        )
        : deny(
          'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
          `permissions-required:${jobName}`
        );
    }
    if (hasJobPermissions && jobPermissionMap === null) {
      return deny(
        'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
        jobPermissions === 'write-all'
          ? `write-permission-forbidden:${jobName}`
          : `permissions-required:${jobName}`
      );
    }
    const permissionMaps = [workflowPermissionMap, jobPermissionMap]
      .filter(map => map !== null);
    if (permissionMaps.some(map =>
      Object.entries(map).some(([scope, value]) =>
        !SUPPORTED_WORKFLOW_PERMISSION_SCOPES.has(scope) ||
        !['read', 'write', 'none'].includes(value) ||
        (WRITE_OR_NONE_PERMISSION_SCOPES.has(scope) && value === 'read')
      )
    )) {
      return deny(
        'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
        `permission-value-invalid:${jobName}`
      );
    }
    if (permissionMaps.some(map =>
      Object.values(map).some(value => value === 'write')
    )) {
      return deny(
        'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
        `write-permission-forbidden:${jobName}`
      );
    }
    const permittedJobPermissions = REUSABLE_WORKFLOW_REQUIRED_PERMISSIONS[request.componentId];
    if (hasJobPermissions &&
        Object.entries(jobPermissions).some(([scope, value]) =>
          value === 'read' && !permittedJobPermissions.includes(scope)
        )) {
      return deny(
        'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
        `job-permissions-broaden-scope:${jobName}`
      );
    }
    const permissionMap = hasJobPermissions ? jobPermissionMap : workflowPermissionMap;
    if (permissionMap === null) {
      return deny(
        'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
        `permissions-required:${jobName}`
      );
    }
    for (const scope of requiredPermissions) {
      if (permissionMap[scope] !== 'read') {
        return deny(
          'REUSABLE_WORKFLOW_CALLER_INCOMPATIBLE',
          `${scope}-read-required:${jobName}`
        );
      }
    }
  }

  return Object.freeze({
    valid: true,
    reason: 'REUSABLE_WORKFLOW_CALLER_UPGRADE_COMPATIBLE',
    readOnly: true,
    mutatesGitHub: false,
    zeroCopy: true,
    componentId: request.componentId,
    reviewedWorkflowSha: request.reviewedWorkflowSha,
    callerJobCount: callerJobs.length
  });
}

const renderPolicyJson = policy => `${serializeHookFreeJson(policy)}\n`;

export function planConsumerBootstrap(request) {
  const denyPlan = reason =>
    Object.freeze({ valid: false, reason, dryRun: true, mutatesGitHub: false });

  if (!exact(request, [
    'repository', 'repositoryId', 'workflowPin',
    'checks', 'owners', 'reviewers', 'existingState'
  ]) ||
      !text(request.repository) ||
      !/^[^/]+\/[^/]+$/.test(request.repository) ||
      identity(request.repository) === identity(FACTORY_REPOSITORY) ||
      !posInt(request.repositoryId) ||
      request.repositoryId === FACTORY_REPOSITORY_ID) {
    return denyPlan('BOOTSTRAP_REQUEST_INVALID');
  }

  const pinCheck = verifyWorkflowPin(request.workflowPin);
  if (!pinCheck.valid) {
    return denyPlan(pinCheck.reason);
  }

  const state = request.existingState;
  if (!exact(state, [
    'defaultBranch', 'mergeMethod', 'lineCoverageGate',
    'branchCoverageGate', 'maxConcurrency', 'existingFiles'
  ]) ||
      !pct(state.lineCoverageGate) ||
      !pct(state.branchCoverageGate) ||
      !posInt(state.maxConcurrency) ||
      !dense(state.existingFiles) ||
      !state.existingFiles.every(f => exact(f, ['path', 'content']) && repoPath(f.path) && typeof f.content === 'string') ||
      !unique(state.existingFiles.map(f => identity(f.path)))) {
    return denyPlan('EXISTING_STATE_INVALID');
  }

  const policy = {
    version: 1,
    repository: request.repository,
    defaultBranch: state.defaultBranch,
    mergeMethod: state.mergeMethod,
    mode: 'disabled',
    killSwitch: true,
    checks: request.checks,
    reviewers: request.reviewers,
    coverage: {
      line: Math.max(CONSUMER_BASELINE_COVERAGE.line, state.lineCoverageGate),
      branch: Math.max(CONSUMER_BASELINE_COVERAGE.branch, state.branchCoverageGate)
    },
    owners: request.owners,
    maxActive: state.maxConcurrency,
    creditLimit: 100,
    riskClasses: ['low', 'high']
  };

  if (!strictPolicyShape(policy)) {
    return denyPlan('BOOTSTRAP_POLICY_INVALID');
  }

  const plannedFiles = [
    Object.freeze({ path: WORKFLOW_FILE_PATH, content: renderShadowReplayWorkflow(pinCheck.pinnedWorkflowSha) }),
    Object.freeze({ path: POLICY_FILE_PATH, content: renderPolicyJson(policy) })
  ];

  const conflicts = [];
  let matchedCount = 0;
  for (const planned of plannedFiles) {
    const pp = identity(planned.path);
    const colliding = state.existingFiles.filter(f => {
      const ep = identity(f.path);
      return ep === pp || pp.startsWith(`${ep}/`) || ep.startsWith(`${pp}/`);
    });
    if (colliding.length === 0) continue;
    if (colliding.length === 1 &&
        colliding[0].path === planned.path &&
        colliding[0].content === planned.content) {
      matchedCount += 1;
    } else {
      conflicts.push(planned.path);
    }
  }

  if (conflicts.length > 0) {
    return Object.freeze({
      valid: false,
      reason: 'EXISTING_FILE_CONFLICT',
      dryRun: true,
      mutatesGitHub: false,
      conflicts: Object.freeze(conflicts)
    });
  }

  const idempotentNoOp = matchedCount === plannedFiles.length;
  return Object.freeze({
    valid: true,
    reason: idempotentNoOp ? 'IDEMPOTENT_NOOP' : 'DRY_RUN_PLAN_READY',
    dryRun: true,
    mutatesGitHub: false,
    reviewablePrRequired: true,
    idempotentNoOp,
    pinnedWorkflowSha: pinCheck.pinnedWorkflowSha,
    pinnedCheckoutSha: pinCheck.pinnedCheckoutSha,
    policy,
    filesToWrite: Object.freeze(plannedFiles.filter(p => !state.existingFiles.some(f => f.path === p.path)))
  });
}

export function buildReadOnlyOnboardingPlan(discoveryInput) {
  const denyDiscovery = (reason, extra = {}) =>
    Object.freeze({
      valid: false,
      reason,
      shadow: true,
      readOnly: true,
      dryRun: true,
      defaultEnabled: false,
      implicitActivation: false,
      overwriteExistingFiles: false,
      remoteHostingAccepted: false,
      liveActivation: false,
      mutatesGitHub: false,
      liveMutations: 0,
      deployments: 0,
      ...extra
    });

  if (!plainAllowed(discoveryInput, DISCOVERY_INPUT_KEYS)) {
    return denyDiscovery('DISCOVERY_INPUT_INVALID');
  }

  for (const flag of ['defaultEnabled', 'implicitActivation', 'overwriteExistingFiles']) {
    if (!Object.hasOwn(discoveryInput, flag)) continue;
    if (typeof discoveryInput[flag] !== 'boolean') {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    if (discoveryInput[flag] !== false) {
      return denyDiscovery('UNSAFE_DISCOVERY_DEFAULTS');
    }
  }

  if (Object.hasOwn(discoveryInput, 'remoteHostingAccepted')) {
    if (typeof discoveryInput.remoteHostingAccepted !== 'boolean') {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    if (discoveryInput.remoteHostingAccepted !== false) {
      return denyDiscovery('REMOTE_MCP_HOSTING_UNAPPROVED', {
        blockers: Object.freeze(['external-remote-mcp-hosting-unapproved:#197'])
      });
    }
  }

  let requiredKeys = MANDATORY_ONBOARDING_SETTINGS;
  if (Object.hasOwn(discoveryInput, 'mandatorySettings')) {
    const ms = discoveryInput.mandatorySettings;
    if (!dense(ms, 32) || !ms.every(s => text(s, 80)) || !unique(ms)) {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    if (ms.length > MAX_MANDATORY_USER_SETTINGS) {
      return denyDiscovery('MANDATORY_SETTINGS_LIMIT_EXCEEDED');
    }
    if (!MANDATORY_ONBOARDING_SETTINGS.every(k => ms.includes(k)) ||
        !ms.every(k => ALL_USER_SETTINGS_SET.has(k) && Object.hasOwn(discoveryInput, k))) {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    requiredKeys = Object.freeze([...ms]);
  }

  const hasPinnedCheckout = Object.hasOwn(discoveryInput, 'pinnedCheckoutSha');
  const hasObservedCheckout = Object.hasOwn(discoveryInput, 'observedCheckoutRef');
  if (!Object.hasOwn(discoveryInput, 'repository') ||
      !repoSlug(discoveryInput.repository) ||
      !Object.hasOwn(discoveryInput, 'repositoryId') ||
      !posInt(discoveryInput.repositoryId) ||
      !Object.hasOwn(discoveryInput, 'pinnedFactorySha') ||
      typeof discoveryInput.pinnedFactorySha !== 'string' ||
      (hasPinnedCheckout && typeof discoveryInput.pinnedCheckoutSha !== 'string') ||
      (hasObservedCheckout && typeof discoveryInput.observedCheckoutRef !== 'string') ||
      !Object.hasOwn(discoveryInput, 'stackProfile') ||
      !text(discoveryInput.stackProfile, 80)) {
    return denyDiscovery('DISCOVERY_INPUT_INVALID');
  }

  if (identity(discoveryInput.repository) === identity(FACTORY_REPOSITORY) ||
      discoveryInput.repositoryId === FACTORY_REPOSITORY_ID) {
    return denyDiscovery('INVALID_CONSUMER_POLICY');
  }

  const pinnedFactorySha = discoveryInput.pinnedFactorySha;
  if (!sha40(pinnedFactorySha) ||
      (hasPinnedCheckout && !sha40(discoveryInput.pinnedCheckoutSha)) ||
      (hasObservedCheckout && !sha40(discoveryInput.observedCheckoutRef))) {
    return denyDiscovery('PIN_REF_NOT_IMMUTABLE_SHA');
  }

  const catalogedCheckoutSha = TRUSTED_WORKFLOW_CHECKOUT_PINS[pinnedFactorySha];
  let checkoutRef;
  let reviewedCheckoutSha;
  if (catalogedCheckoutSha !== undefined) {
    if ((hasPinnedCheckout && discoveryInput.pinnedCheckoutSha !== catalogedCheckoutSha) ||
        (hasObservedCheckout && discoveryInput.observedCheckoutRef !== catalogedCheckoutSha)) {
      return denyDiscovery('PIN_SHA_MISMATCH');
    }
    checkoutRef = catalogedCheckoutSha;
    reviewedCheckoutSha = catalogedCheckoutSha;
  } else {
    const missingPinEvidence = [];
    if (!hasObservedCheckout) missingPinEvidence.push('workflow-checkout-ref-discovery-required');
    if (!hasPinnedCheckout) missingPinEvidence.push('reviewed-checkout-sha-required');
    if (missingPinEvidence.length > 0) {
      return denyDiscovery('CHECKOUT_PIN_UNVERIFIED', {
        blockers: Object.freeze(missingPinEvidence)
      });
    }
    if (discoveryInput.observedCheckoutRef !== discoveryInput.pinnedCheckoutSha) {
      return denyDiscovery('PIN_SHA_MISMATCH');
    }
    checkoutRef = discoveryInput.observedCheckoutRef;
    reviewedCheckoutSha = discoveryInput.pinnedCheckoutSha;
  }

  if (!Object.hasOwn(ONBOARDING_STACK_PROFILES, discoveryInput.stackProfile)) {
    return denyDiscovery('UNSUPPORTED_STACK_PROFILE');
  }
  const profile = ONBOARDING_STACK_PROFILES[discoveryInput.stackProfile];

  const hasDiscovered = Object.hasOwn(discoveryInput, 'discoveredRepository');
  let mode = hasDiscovered ? 'existing-repository' : 'greenfield';
  if (Object.hasOwn(discoveryInput, 'mode')) {
    if (!ONBOARDING_DISCOVERY_MODES.includes(discoveryInput.mode)) {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    mode = discoveryInput.mode;
  }
  if (mode === 'greenfield' && hasDiscovered) {
    return denyDiscovery('DISCOVERY_MODE_MISMATCH');
  }

  if (Object.hasOwn(discoveryInput, 'visibility') &&
      !VISIBILITY_VALUES.includes(discoveryInput.visibility)) {
    return denyDiscovery('DISCOVERY_INPUT_INVALID');
  }

  if (Object.hasOwn(discoveryInput, 'unsupportedResources')) {
    const resources = discoveryInput.unsupportedResources;
    if (!dense(resources, 32) || !resources.every(r => text(r, 120)) || !unique(resources)) {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    if (resources.length > 0) {
      return denyDiscovery('UNSUPPORTED_RESOURCE_BLOCKED', {
        blockers: Object.freeze([...resources])
      });
    }
  }

  const optIn = parseOptInSelection(discoveryInput);
  if (!optIn.ok) {
    if (optIn.kind === 'invalid') return denyDiscovery('DISCOVERY_INPUT_INVALID');
    return denyDiscovery('UNSUPPORTED_OPT_IN_COMPONENT', { blockers: optIn.blockers });
  }
  const unavailableAtPin = unavailableReusableAtPin(optIn.selectedComponents, pinnedFactorySha);
  if (unavailableAtPin.length > 0) {
    return denyDiscovery('COMPONENT_CONTRACT_UNAVAILABLE', {
      blockers: Object.freeze(
        unavailableAtPin.map(
          comp => `component-unavailable-at-pin:${comp.id}:${pinnedFactorySha}`
        )
      )
    });
  }

  let telemetryConsent = null;
  if (Object.hasOwn(discoveryInput, 'telemetryOptIn')) {
    const consentCheck = evaluateCrossRepoLearningConsent(discoveryInput.telemetryOptIn);
    if (!consentCheck.valid) {
      return denyDiscovery(
        consentCheck.reason,
        consentCheck.reason === 'CROSS_REPO_LEARNING_TRANSPORT_UNAVAILABLE'
          ? { blockers: Object.freeze(['cross-repo-learning-transport-unavailable:#205']) }
          : {}
      );
    }
    telemetryConsent = consentCheck;
  }

  const formatAuditBlockers = audit =>
    Object.freeze(
      audit.remediationItems.map(
        item => `${item.targetType}:${item.number}:${item.reasons.join(',')}`
      )
    );

  let backlogPlan = null;
  if (Object.hasOwn(discoveryInput, 'backlogDiscovery')) {
    const prioritized = prioritizeConsumerOnboardingBacklog(discoveryInput.backlogDiscovery, {
      repository: discoveryInput.repository,
      repositoryId: discoveryInput.repositoryId
    });
    if (!prioritized.valid) {
      return denyDiscovery(prioritized.reason);
    }
    if (Object.hasOwn(prioritized, 'issueMilestoneAudit') && !prioritized.issueMilestoneAudit.ready) {
      return denyDiscovery(prioritized.issueMilestoneAudit.reason, {
        backlogPlan: prioritized,
        issueMilestoneAudit: prioritized.issueMilestoneAudit,
        blockers: formatAuditBlockers(prioritized.issueMilestoneAudit)
      });
    }
    backlogPlan = prioritized;
  }

  let issueMilestoneAuditReport = null;
  if (Object.hasOwn(discoveryInput, 'issueMilestoneAudit')) {
    const audited = auditOnboardingIssuesAndMilestones(discoveryInput.issueMilestoneAudit);
    if (!audited.valid) {
      return denyDiscovery(audited.reason);
    }
    if (!audited.ready) {
      return denyDiscovery(audited.reason, {
        issueMilestoneAudit: audited,
        blockers: formatAuditBlockers(audited)
      });
    }
    issueMilestoneAuditReport = audited;
  }

  let milestoneExpectationPlan = null;
  if (Object.hasOwn(discoveryInput, 'valueMilestonePlan')) {
    const evaluatedMilestones = evaluateValueMilestonePlan(discoveryInput.valueMilestonePlan);
    if (!evaluatedMilestones.valid) {
      return denyDiscovery(evaluatedMilestones.reason);
    }
    milestoneExpectationPlan = evaluatedMilestones;
  }

  if (mode === 'existing-repository' && !hasDiscovered) {
    return denyDiscovery('DISCOVERY_INVENTORY_INCOMPLETE', {
      blockers: Object.freeze(REQUIRED_DISCOVERED_REPO_FIELDS.map(f => `missing-discovered-${f}`))
    });
  }

  const discovered = hasDiscovered ? discoveryInput.discoveredRepository : null;
  if (hasDiscovered) {
    if (!plainAllowed(discovered, DISCOVERED_REPO_KEYS)) {
      return denyDiscovery('DISCOVERED_REPOSITORY_INVALID');
    }
    if (Object.hasOwn(discoveryInput, 'existingFiles') ||
        Object.hasOwn(discoveryInput, 'existingFilesTreeSha') ||
        (Object.hasOwn(discoveryInput, 'visibility') &&
          Object.hasOwn(discovered, 'visibility') &&
          discoveryInput.visibility !== discovered.visibility)) {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    const missingFields = REQUIRED_DISCOVERED_REPO_FIELDS.filter(
      field => !Object.hasOwn(discovered, field)
    );
    if (missingFields.length > 0) {
      return denyDiscovery('DISCOVERY_INVENTORY_INCOMPLETE', {
        blockers: Object.freeze(missingFields.map(f => `missing-discovered-${f}`))
      });
    }
    for (const boolKey of [
      'migrationFreezeClear',
      'requireExplicitApproval',
      'requireStrictUpToDate',
      'allowCommentedBotApproval'
    ]) {
      if (Object.hasOwn(discovered, boolKey) && typeof discovered[boolKey] !== 'boolean') {
        return denyDiscovery('DISCOVERED_REPOSITORY_INVALID');
      }
    }
    if (!exact(discovered.coverage, ['line', 'branch']) ||
        !pct(discovered.coverage.line) ||
        !pct(discovered.coverage.branch) ||
        !posInt(discovered.maxConcurrency) ||
        discovered.maxConcurrency > 12 ||
        (Object.hasOwn(discovered, 'visibility') &&
          !VISIBILITY_VALUES.includes(discovered.visibility))) {
      return denyDiscovery('DISCOVERED_REPOSITORY_INVALID');
    }
    if (Object.hasOwn(discovered, 'migrationFreezeClear') && !discovered.migrationFreezeClear) {
      return denyDiscovery('ENROLLMENT_NOT_AUTHORIZED');
    }
    if ((Object.hasOwn(discovered, 'requireExplicitApproval') && !discovered.requireExplicitApproval) ||
        (Object.hasOwn(discovered, 'requireStrictUpToDate') && !discovered.requireStrictUpToDate) ||
        (Object.hasOwn(discovered, 'allowCommentedBotApproval') && discovered.allowCommentedBotApproval)) {
      return denyDiscovery('LOCAL_GATE_WEAKENED');
    }
  }

  const discoveredCoverage = hasDiscovered ? discovered.coverage : null;
  const requiredLine = Math.max(
    CONSUMER_BASELINE_COVERAGE.line,
    profile.coverage.line,
    discoveredCoverage ? discoveredCoverage.line : 0
  );
  const requiredBranch = Math.max(
    CONSUMER_BASELINE_COVERAGE.branch,
    profile.coverage.branch,
    discoveredCoverage ? discoveredCoverage.branch : 0
  );

  let effectiveLine = requiredLine;
  let effectiveBranch = requiredBranch;
  const hasStricter = Object.hasOwn(discoveryInput, 'stricterCoverageThresholds');
  if (hasStricter) {
    const thresh = discoveryInput.stricterCoverageThresholds;
    if (!exact(thresh, ['line', 'branch']) || !pct(thresh.line) || !pct(thresh.branch)) {
      return denyDiscovery('DISCOVERY_INPUT_INVALID');
    }
    if (thresh.line < CONSUMER_BASELINE_COVERAGE.line ||
        thresh.branch < CONSUMER_BASELINE_COVERAGE.branch) {
      return denyDiscovery('BASELINE_COVERAGE_BELOW_MINIMUM');
    }
    if (thresh.line < requiredLine || thresh.branch < requiredBranch) {
      return denyDiscovery('LOCAL_GATE_WEAKENED');
    }
    effectiveLine = thresh.line;
    effectiveBranch = thresh.branch;
  }

  const defaultBranch = hasDiscovered ? discovered.defaultBranch : profile.defaultBranch;
  const mergeMethod = hasDiscovered ? discovered.mergeMethod : profile.mergeMethod;
  const rawChecks = hasDiscovered ? discovered.checks : profile.checks;
  const rawReviewers = hasDiscovered ? discovered.reviewers : profile.reviewers;
  const rawOwners = hasDiscovered ? discovered.owners : profile.owners;
  const maxConcurrency = hasDiscovered ? discovered.maxConcurrency : profile.maxActive;
  const effectiveMaxActive = Math.min(profile.maxActive, maxConcurrency);

  const candidatePolicy = {
    version: 1,
    repository: discoveryInput.repository,
    defaultBranch,
    mergeMethod,
    mode: 'disabled',
    killSwitch: true,
    checks: rawChecks,
    reviewers: rawReviewers,
    coverage: { line: effectiveLine, branch: effectiveBranch },
    owners: rawOwners,
    maxActive: effectiveMaxActive,
    creditLimit: 100,
    riskClasses: ['low', 'high']
  };

  if (!branchName(defaultBranch) ||
      !strictPolicyShape(candidatePolicy) ||
      candidatePolicy.owners.some(o => !text(o.prefix, 200) || o.prefix.includes('//'))) {
    return denyDiscovery('DISCOVERED_REPOSITORY_INVALID');
  }

  if ((profile.lockBranchAndMerge &&
        (defaultBranch !== profile.defaultBranch || mergeMethod !== profile.mergeMethod)) ||
      candidatePolicy.checks.length < profile.minRequiredChecks) {
    return denyDiscovery('LOCAL_GATE_WEAKENED');
  }

  const rawExistingFiles = hasDiscovered
    ? discovered.existingFiles
    : (Object.hasOwn(discoveryInput, 'existingFiles') ? discoveryInput.existingFiles : []);
  if (!dense(rawExistingFiles, 256)) {
    return denyDiscovery('EXISTING_FILES_INVALID');
  }
  const knownGitFileModes = new Set(['100644', '100755', '120000', '160000']);
  const existingFilesTreeSha = hasDiscovered
    ? (Object.hasOwn(discovered, 'existingFilesTreeSha')
        ? discovered.existingFilesTreeSha
        : null)
    : (Object.hasOwn(discoveryInput, 'existingFilesTreeSha')
        ? discoveryInput.existingFilesTreeSha
        : null);
  if (existingFilesTreeSha !== null && !isTargetGitObjectId(existingFilesTreeSha)) {
    return denyDiscovery('EXISTING_FILES_INVALID');
  }
  const existingEntries = [];
  for (const entry of rawExistingFiles) {
    if (typeof entry === 'string') {
      if (!repoPath(entry)) return denyDiscovery('EXISTING_FILES_INVALID');
      existingEntries.push(Object.freeze({ path: entry, content: null, mode: null }));
    } else if ((exact(entry, ['path', 'content']) ||
        exact(entry, ['path', 'content', 'mode'])) &&
        repoPath(entry.path) &&
        typeof entry.content === 'string' &&
        (!Object.hasOwn(entry, 'mode') || knownGitFileModes.has(entry.mode))) {
      existingEntries.push(Object.freeze({
        path: entry.path,
        content: entry.content,
        mode: Object.hasOwn(entry, 'mode') ? entry.mode : null
      }));
    } else {
      return denyDiscovery('EXISTING_FILES_INVALID');
    }
  }
  if (!unique(existingEntries.map(entry => identity(entry.path)))) {
    return denyDiscovery('EXISTING_FILES_INVALID');
  }

  const frozenChecks = Object.freeze(
    candidatePolicy.checks.map(c => Object.freeze({ name: c.name, appId: c.appId }))
  );
  const frozenPolicy = Object.freeze({
    version: 1,
    repository: candidatePolicy.repository,
    defaultBranch: candidatePolicy.defaultBranch,
    mergeMethod: candidatePolicy.mergeMethod,
    mode: 'disabled',
    killSwitch: true,
    checks: frozenChecks,
    reviewers: Object.freeze([...candidatePolicy.reviewers]),
    coverage: Object.freeze({ line: effectiveLine, branch: effectiveBranch }),
    owners: Object.freeze(
      candidatePolicy.owners.map(o => Object.freeze({ prefix: o.prefix, owner: o.owner }))
    ),
    maxActive: effectiveMaxActive,
    creditLimit: 100,
    riskClasses: Object.freeze(['low', 'high'])
  });

  const renderedPolicyJson = renderPolicyJson(frozenPolicy);
  if (hasReusableWorkflowCaller(optIn.selectedComponents)) {
    const policyIssue = reusableWorkflowPolicyIssue(frozenPolicy);
    if (policyIssue !== null) {
      return denyDiscovery('REUSABLE_WORKFLOW_POLICY_INCOMPATIBLE', {
        blockers: Object.freeze([`reusable-workflow-policy-incompatible:${policyIssue}`])
      });
    }
  }

  const plannedEntries = [
    Object.freeze({
      path: WORKFLOW_FILE_PATH,
      content: renderShadowReplayWorkflow(pinnedFactorySha)
    }),
    Object.freeze({
      path: POLICY_FILE_PATH,
      content: renderedPolicyJson
    })
  ];
  for (const comp of ONBOARDING_OPT_IN_COMPONENTS) {
    if (!optIn.selectedComponents.includes(comp.id)) continue;
    plannedEntries.push(
      Object.freeze({
        path: comp.targetPath,
        content: OPT_IN_CONTENT_RENDERERS[comp.id](pinnedFactorySha)
      })
    );
  }
  if (optIn.includeDependabot) {
    plannedEntries.push(
      Object.freeze({
        path: DEPENDABOT_FILE_PATH,
        content: renderDependabotActionsConfig()
      })
    );
  }
  const plannedFiles = Object.freeze(plannedEntries);

  const matchedExistingFiles = [];
  const existingFileConflicts = [];
  const filesToWrite = [];
  const conflicts = [];
  for (const planned of plannedFiles) {
    const candidatePaths = planned.path === DEPENDABOT_FILE_PATH
      ? [planned.path, DEPENDABOT_ALIAS_PATH]
      : [planned.path];
    const colliding = existingEntries.filter(entry => candidatePaths.some(candidate => {
      const pp = identity(candidate);
      const ep = identity(entry.path);
      return ep === pp || pp.startsWith(`${ep}/`) || ep.startsWith(`${pp}/`);
    }));
    if (colliding.length === 0) {
      filesToWrite.push(Object.freeze({
        path: planned.path,
        content: planned.content
      }));
      continue;
    }
    if (colliding.length === 1 &&
        candidatePaths.includes(colliding[0].path) &&
        colliding[0].content === planned.content &&
        ['100644', '100755'].includes(colliding[0].mode) &&
        existingFilesTreeSha !== null) {
      matchedExistingFiles.push(Object.freeze({
        plannedPath: planned.path,
        existingPath: colliding[0].path
      }));
      continue;
    }
    conflicts.push(planned.path);
    existingFileConflicts.push(Object.freeze({
      plannedPath: planned.path,
      existingPath: colliding.length === 1 ? colliding[0].path : null,
      reason: colliding.length !== 1
        ? 'path-collision'
        : !candidatePaths.includes(colliding[0].path)
          ? 'path-collision'
        : colliding[0].content === null
          ? 'content-unverified'
          : colliding[0].mode === null
            ? 'file-mode-unverified'
            : !['100644', '100755'].includes(colliding[0].mode)
              ? 'non-regular-file'
              : colliding[0].content !== planned.content
                ? 'content-mismatch'
                : 'tree-sha-unverified'
    }));
  }
  if (conflicts.length > 0) {
    return denyDiscovery('EXISTING_FILE_CONFLICT', {
      conflicts: Object.freeze(conflicts),
      existingFileAnalysis: Object.freeze({
        matched: Object.freeze(matchedExistingFiles),
        conflicts: Object.freeze(existingFileConflicts),
        filesToWritePaths: Object.freeze(filesToWrite.map(file => file.path)),
        treeSha: existingFilesTreeSha,
        idempotentNoOp: false
      })
    });
  }

  const visibility = Object.hasOwn(discoveryInput, 'visibility')
    ? discoveryInput.visibility
    : (hasDiscovered && Object.hasOwn(discovered, 'visibility') ? discovered.visibility : 'private');
  const suppliedKeys = Object.freeze([
    ...MANDATORY_ONBOARDING_SETTINGS,
    ...(hasStricter ? OPTIONAL_ONBOARDING_SETTINGS : [])
  ]);
  const credentialId = `cred-shadow-${discoveryInput.repositoryId}`;

  return Object.freeze({
    valid: true,
    reason: 'READ_ONLY_ONBOARDING_PLAN_READY',
    contractVersion: CONSUMER_CONTRACT_VERSION,
    mode,
    shadow: true,
    readOnly: true,
    dryRun: true,
    defaultEnabled: false,
    implicitActivation: false,
    overwriteExistingFiles: false,
    remoteHostingAccepted: false,
    liveActivation: false,
    productionDeployEnabled: false,
    mutatesGitHub: false,
    liveMutations: 0,
    deployments: 0,
    incrementalSpendUsd: 0,
    reviewablePrRequired: filesToWrite.length > 0,
    repository: discoveryInput.repository,
    repositoryId: discoveryInput.repositoryId,
    stackProfile: discoveryInput.stackProfile,
    visibility,
    mandatorySettings: Object.freeze({
      maxAllowed: MAX_MANDATORY_USER_SETTINGS,
      requiredCount: requiredKeys.length,
      suppliedCount: suppliedKeys.length,
      keys: suppliedKeys
    }),
    discoveryDefaults: Object.freeze({
      defaultEnabled: false,
      implicitActivation: false,
      overwriteExistingFiles: false,
      separateBacklogCreated: false,
      mandatoryExternalServices: 0,
      authoritativeWorkTracker: 'github-issues'
    }),
    workflowPin: Object.freeze({
      uses: `${REUSABLE_WORKFLOW_PREFIX}${pinnedFactorySha}`,
      reviewedWorkflowSha: pinnedFactorySha,
      checkoutRef,
      reviewedCheckoutSha,
      permissions: 'contents:read',
      persistCredentials: false
    }),
    policy: frozenPolicy,
    localGates: Object.freeze({
      minLineCoverage: requiredLine,
      minBranchCoverage: requiredBranch,
      maxConcurrency,
      requiredChecks: Object.freeze(
        candidatePolicy.checks.map(c => Object.freeze({ name: c.name, appId: c.appId }))
      ),
      requireExplicitApproval: true,
      requireStrictUpToDate: true
    }),
    reviewPolicy: Object.freeze({
      formalApprovedReviewRequired: true,
      allowCommentedBotApproval: false,
      independentReviewerRequired: true
    }),
    executionOptions: Object.freeze({
      githubHostedOrchestrator: true,
      copilotCloudAgentSupported: true,
      copilotSdkPinnedVersion: '2.0.3',
      copilotCloudAutomationsSupported: visibility === 'private' || visibility === 'internal',
      mcpLoopbackOnly: true,
      remoteHostingAccepted: false,
      perRepoAiCreditHardStopRequired: true,
      paidOverageAllowed: false
    }),
    killSwitch: Object.freeze({
      id: `kill-switch:${identity(discoveryInput.repository)}:${discoveryInput.repositoryId}`,
      repository: discoveryInput.repository,
      repositoryId: discoveryInput.repositoryId,
      policyPath: POLICY_FILE_PATH,
      field: 'killSwitch',
      defaultTrippedAtRest: true,
      modeAtRest: 'disabled',
      sharedWithPeers: false,
      affectsPeerRepositories: false
    }),
    rollbackPlan: Object.freeze({
      strategy: 'single-commit-revert',
      commitsToRevert: filesToWrite.length > 0 ? 1 : 0,
      singleCommitRevert: true,
      revertPaths: Object.freeze(filesToWrite.map(file => file.path)),
      preservedExistingPaths: Object.freeze(
        matchedExistingFiles.map(file => file.existingPath)
      ),
      disableMode: 'disabled',
      killSwitch: true,
      revokeCredentialId: credentialId,
      revertWorkflowPinPrRequired: true,
      queuedLiveMutations: 0,
      affectsPeerConsumers: false
    }),
    ...(optIn.configured
      ? {
          optInSelection: Object.freeze({
            selectedComponents: optIn.selectedComponents,
            includeDependabot: optIn.includeDependabot,
            copiedMjsFiles: 0,
            universalIssueClaimLockPreserved: true,
            loopbackOnlyMcp: true,
            remoteHostingAccepted: false,
            availableComponents: AVAILABLE_OPT_IN_COMPONENT_IDS,
            blockedComponents: BLOCKED_OPT_IN_COMPONENTS
          })
        }
      : {}),
    ...(telemetryConsent !== null ? { telemetryConsent } : {}),
    ...(backlogPlan !== null ? { backlogPlan } : {}),
    ...(issueMilestoneAuditReport !== null ? { issueMilestoneAudit: issueMilestoneAuditReport } : {}),
    ...(milestoneExpectationPlan !== null ? { milestoneExpectationPlan } : {}),
    plannedFiles,
    filesToWrite: Object.freeze(filesToWrite),
    idempotentNoOp: filesToWrite.length === 0,
    existingFileAnalysis: Object.freeze({
      matched: Object.freeze(matchedExistingFiles),
      conflicts: Object.freeze([]),
      filesToWritePaths: Object.freeze(filesToWrite.map(file => file.path)),
      treeSha: existingFilesTreeSha,
      idempotentNoOp: filesToWrite.length === 0
    }),
    prerequisites: Object.freeze([
      'm01-autonomous-pilot-accepted',
      'explicit-owner-authorization',
      'verified-zero-dollar-overage-hard-stop',
      'scoped-repo-read-only-shadow-credential'
    ]),
    blockers: Object.freeze([])
  });
}

const SUCCESS_REQUIRED_KEYS = Object.freeze([
  'synthetic',
  'onboardingPrMerged',
  'usability',
  'governance',
  'existingGates',
  'onboardingPackage',
  'rollbackProof'
]);
const SUCCESS_INPUT_KEYS = new Set([
  ...SUCCESS_REQUIRED_KEYS,
  'discoveryPlan',
  'optInComponents',
  'includeDependabot',
  'peerRegistry',
  'requireAutonomousAcceptance',
  'autonomousProof'
]);
const ALLOWED_AUTONOMOUS_AGENTS = new Set(['@copilot', 'copilot-swe-agent[bot]']);

const validUsabilityShape = u =>
  exact(u, [
    'mandatorySettingsCount',
    'generatedFileCount',
    'discoveryAndPlanDurationMs',
    'basicIntegrationDurationMs',
    'overwrittenExistingFiles',
    'competingBacklogsCreated',
    'mandatoryExternalServices',
    'incrementalBilledUsdCents'
  ]) &&
  posInt(u.mandatorySettingsCount) &&
  nonNegInt(u.generatedFileCount) &&
  nonNegMs(u.discoveryAndPlanDurationMs) &&
  nonNegMs(u.basicIntegrationDurationMs) &&
  nonNegInt(u.overwrittenExistingFiles) &&
  nonNegInt(u.competingBacklogsCreated) &&
  nonNegInt(u.mandatoryExternalServices) &&
  nonNegInt(u.incrementalBilledUsdCents);

const validGovernanceShape = g =>
  exact(g, [
    'authoritativeBacklog',
    'allowCommentedBotApproval',
    'independentApprovedReviewRequired',
    'perRepoAiCreditHardStop',
    'paidOverageAllowed'
  ]) &&
  text(g.authoritativeBacklog, 80) &&
  typeof g.allowCommentedBotApproval === 'boolean' &&
  typeof g.independentApprovedReviewRequired === 'boolean' &&
  typeof g.perRepoAiCreditHardStop === 'boolean' &&
  typeof g.paidOverageAllowed === 'boolean';

const validExistingGatesShape = eg =>
  exact(eg, ['lineCoverage', 'branchCoverage', 'requiredChecks', 'maxConcurrency']) &&
  pct(eg.lineCoverage) &&
  pct(eg.branchCoverage) &&
  dense(eg.requiredChecks) &&
  eg.requiredChecks.every(c => exact(c, ['name', 'appId']) && text(c.name) && posInt(c.appId)) &&
  posInt(eg.maxConcurrency);

const validRollbackProofShape = rp =>
  exact(rp, [
    'commitsToRevert',
    'factoryRepositoryUntouched',
    'rollbackReceipt',
    'cohortPackages'
  ]) &&
  nonNegInt(rp.commitsToRevert) &&
  typeof rp.factoryRepositoryUntouched === 'boolean';

const parseDiscoveryPlanSnapshot = dp => {
  if (dp === null || typeof dp !== 'object' || types.isProxy(dp) ||
      Object.getPrototypeOf(dp) !== Object.prototype ||
      !Reflect.ownKeys(dp).every(key => typeof key === 'string' && ownData(dp, key)) ||
      !ownData(dp, 'valid') || dp.valid !== true ||
      !ownData(dp, 'plannedFiles') || !dense(dp.plannedFiles, 16) ||
      !dp.plannedFiles.every(
        f => exact(f, ['path', 'content']) &&
          repoPath(f.path) &&
          typeof f.content === 'string' &&
          f.content.length > 0 &&
          f.content.length <= 65_536
      ) ||
      !unique(dp.plannedFiles.map(f => identity(f.path))) ||
      !ownData(dp, 'repositoryId') || !posInt(dp.repositoryId) ||
      !ownData(dp, 'repository') || !repoSlug(dp.repository) ||
      !ownData(dp, 'stackProfile') || !text(dp.stackProfile, 80) ||
      !Object.hasOwn(ONBOARDING_STACK_PROFILES, dp.stackProfile) ||
      !ownData(dp, 'workflowPin') || !verifyWorkflowPin(dp.workflowPin).valid ||
      !ownData(dp, 'policy') || !strictPolicyShape(dp.policy) ||
      dp.policy.mode !== 'disabled' || dp.policy.killSwitch !== true ||
      !ownData(dp, 'localGates') || !validLocalGatesShape(dp.localGates) ||
      !dp.localGates.requireExplicitApproval || !dp.localGates.requireStrictUpToDate) {
    return null;
  }
  let selectedComponents = [];
  let includeDependabot = false;
  if (Object.getOwnPropertyDescriptor(dp, 'optInSelection') !== undefined) {
    const sel = dp.optInSelection;
    if (sel === null || typeof sel !== 'object' || types.isProxy(sel) ||
        Object.getPrototypeOf(sel) !== Object.prototype ||
        !Reflect.ownKeys(sel).every(key => typeof key === 'string' && ownData(sel, key)) ||
        !ownData(sel, 'selectedComponents') ||
        !dense(sel.selectedComponents, 16) ||
        !sel.selectedComponents.every(item => text(item, 80)) ||
        !ownData(sel, 'includeDependabot') ||
        typeof sel.includeDependabot !== 'boolean') {
      return null;
    }
    selectedComponents = sel.selectedComponents;
    includeDependabot = sel.includeDependabot;
  }
  return {
    repository: dp.repository,
    repositoryId: dp.repositoryId,
    stackProfile: dp.stackProfile,
    workflowPin: dp.workflowPin,
    policy: dp.policy,
    localGates: dp.localGates,
    plannedPaths: dp.plannedFiles.map(f => f.path),
    selectedComponents,
    includeDependabot
  };
};

const matchesDiscoveryPlanGates = (plan, pkg) =>
  pkg.stackProfile === plan.stackProfile &&
  identity(plan.policy.repository) === identity(pkg.policy.repository) &&
  pkg.policy.defaultBranch === plan.policy.defaultBranch &&
  pkg.policy.mergeMethod === plan.policy.mergeMethod &&
  pkg.workflowPin.reviewedWorkflowSha === plan.workflowPin.reviewedWorkflowSha &&
  pkg.workflowPin.reviewedCheckoutSha === plan.workflowPin.reviewedCheckoutSha &&
  pkg.policy.creditLimit <= plan.policy.creditLimit &&
  pkg.policy.riskClasses.every(risk => plan.policy.riskClasses.includes(risk)) &&
  pkg.policy.reviewers.every(
    reviewer => plan.policy.reviewers.some(auth => identity(auth) === identity(reviewer))
  ) &&
  pkg.policy.owners.length === plan.policy.owners.length &&
  pkg.policy.owners.every(
    owner => plan.policy.owners.some(
      expected => expected.prefix === owner.prefix && identity(expected.owner) === identity(owner.owner)
    )
  ) &&
  pkg.policy.coverage.line >= plan.policy.coverage.line &&
  pkg.policy.coverage.branch >= plan.policy.coverage.branch &&
  pkg.localGates.minLineCoverage >= plan.localGates.minLineCoverage &&
  pkg.localGates.minBranchCoverage >= plan.localGates.minBranchCoverage &&
  pkg.policy.maxActive <= plan.policy.maxActive &&
  pkg.localGates.maxConcurrency <= plan.localGates.maxConcurrency &&
  plan.localGates.requiredChecks.every(
    check => pkg.localGates.requiredChecks.some(
      candidate => candidate.name === check.name && candidate.appId === check.appId
    )
  );

const validAutonomousProofShape = ap =>
  exact(ap, [
    'repository',
    'repositoryId',
    'synthetic',
    'agent',
    'unattendedCopilotIssuesLanded',
    'landedBranch',
    'protectedDefaultBranchHealthy',
    'boundedScopeVerified',
    'exactHeadApprovedReview',
    'humanInterventions',
    'unauthorizedWrites',
    'productionDeployments',
    'incrementalBilledUsdCents'
  ]) &&
  repoSlug(ap.repository) &&
  posInt(ap.repositoryId) &&
  typeof ap.synthetic === 'boolean' &&
  text(ap.agent, 80) &&
  nonNegInt(ap.unattendedCopilotIssuesLanded) &&
  branchName(ap.landedBranch) &&
  typeof ap.protectedDefaultBranchHealthy === 'boolean' &&
  typeof ap.boundedScopeVerified === 'boolean' &&
  typeof ap.exactHeadApprovedReview === 'boolean' &&
  nonNegInt(ap.humanInterventions) &&
  nonNegInt(ap.unauthorizedWrites) &&
  nonNegInt(ap.productionDeployments) &&
  nonNegInt(ap.incrementalBilledUsdCents);

const denyBeforeStage1 = reason =>
  Object.freeze({
    valid: false,
    accepted: false,
    stage: ONBOARDING_SUCCESS_STAGES.NOT_ONBOARDED,
    reason,
    shadowOnboarded: false,
    autonomousAccepted: false,
    liveActivation: false
  });

const denyStage2 = (reason, summary) =>
  Object.freeze({
    valid: false,
    accepted: false,
    stage: ONBOARDING_SUCCESS_STAGES.STAGE_1_SHADOW_ONBOARDED,
    reason,
    shadowOnboarded: true,
    autonomousAccepted: false,
    liveActivation: false,
    ...summary
  });

export function evaluateConsumerOnboardingSuccess(input) {
  if (!plainAllowed(input, SUCCESS_INPUT_KEYS) ||
      !SUCCESS_REQUIRED_KEYS.every(key => Object.hasOwn(input, key)) ||
      typeof input.synthetic !== 'boolean' ||
      typeof input.onboardingPrMerged !== 'boolean' ||
      (Object.hasOwn(input, 'requireAutonomousAcceptance') &&
        typeof input.requireAutonomousAcceptance !== 'boolean') ||
      !validUsabilityShape(input.usability) ||
      !validGovernanceShape(input.governance) ||
      !validExistingGatesShape(input.existingGates) ||
      !validRollbackProofShape(input.rollbackProof)) {
    return denyBeforeStage1('SUCCESS_INPUT_INVALID');
  }

  const hasAutonomousProof = Object.hasOwn(input, 'autonomousProof');
  const autonomousProof = hasAutonomousProof ? input.autonomousProof : null;
  if (autonomousProof !== null && !validAutonomousProofShape(autonomousProof)) {
    return denyBeforeStage1('SUCCESS_INPUT_INVALID');
  }

  let parsedPlan = null;
  if (Object.hasOwn(input, 'discoveryPlan')) {
    parsedPlan = parseDiscoveryPlanSnapshot(input.discoveryPlan);
    if (parsedPlan === null) {
      return denyBeforeStage1('SUCCESS_INPUT_INVALID');
    }
  }

  const optIn = parseOptInSelection(input);
  if (!optIn.ok) {
    if (optIn.kind === 'invalid') return denyBeforeStage1('SUCCESS_INPUT_INVALID');
    return denyBeforeStage1('UNSUPPORTED_OPT_IN_COMPONENT');
  }

  const u = input.usability;
  const g = input.governance;
  const eg = input.existingGates;
  const rp = input.rollbackProof;

  if (u.mandatorySettingsCount > ONBOARDING_SUCCESS_THRESHOLDS.maxMandatorySettings) {
    return denyBeforeStage1('MANDATORY_SETTINGS_LIMIT_EXCEEDED');
  }
  const expectedGeneratedFiles =
    ONBOARDING_SUCCESS_THRESHOLDS.requiredGeneratedFileCount +
    optIn.selectedComponents.length +
    (optIn.includeDependabot ? 1 : 0);
  if (u.generatedFileCount !== expectedGeneratedFiles) {
    return denyBeforeStage1('GENERATED_FILES_COUNT_INVALID');
  }
  if (u.discoveryAndPlanDurationMs > ONBOARDING_SUCCESS_THRESHOLDS.maxDiscoveryAndPlanDurationMs) {
    return denyBeforeStage1('DISCOVERY_DURATION_EXCEEDED');
  }
  if (u.basicIntegrationDurationMs > ONBOARDING_SUCCESS_THRESHOLDS.maxBasicIntegrationDurationMs) {
    return denyBeforeStage1('INTEGRATION_DURATION_EXCEEDED');
  }
  if (u.overwrittenExistingFiles !== ONBOARDING_SUCCESS_THRESHOLDS.maxOverwrittenExistingFiles) {
    return denyBeforeStage1('EXISTING_FILES_OVERWRITTEN');
  }
  if (u.competingBacklogsCreated !== ONBOARDING_SUCCESS_THRESHOLDS.maxCompetingBacklogsCreated ||
      g.authoritativeBacklog !== 'github-issues') {
    return denyBeforeStage1('COMPETING_BACKLOG_PROHIBITED');
  }
  if (u.mandatoryExternalServices !== ONBOARDING_SUCCESS_THRESHOLDS.maxMandatoryExternalServices) {
    return denyBeforeStage1('EXTERNAL_SERVICE_REQUIRED');
  }
  if (u.incrementalBilledUsdCents !== ONBOARDING_SUCCESS_THRESHOLDS.maxIncrementalBilledUsdCents) {
    return denyBeforeStage1('NON_ZERO_INCREMENTAL_SPEND');
  }
  if (g.allowCommentedBotApproval !== false || !g.independentApprovedReviewRequired) {
    return denyBeforeStage1('FORMAL_APPROVAL_REQUIRED');
  }
  if (!g.perRepoAiCreditHardStop || g.paidOverageAllowed !== false) {
    return denyBeforeStage1('AI_CREDIT_HARD_STOP_REQUIRED');
  }

  const peerRegistry = Object.hasOwn(input, 'peerRegistry') ? input.peerRegistry : [];
  const pkgCheck = verifyConsumerOnboardingPackage(input.onboardingPackage, peerRegistry);
  if (!pkgCheck.valid) {
    return denyBeforeStage1(pkgCheck.reason);
  }
  if (unavailableReusableAtPin(optIn.selectedComponents, pkgCheck.pinnedWorkflowSha).length > 0) {
    return denyBeforeStage1('COMPONENT_CONTRACT_UNAVAILABLE');
  }
  const pkg = input.onboardingPackage;
  if (hasReusableWorkflowCaller(optIn.selectedComponents) &&
      reusableWorkflowPolicyIssue(pkg.policy) !== null) {
    return denyBeforeStage1('REUSABLE_WORKFLOW_POLICY_INCOMPATIBLE');
  }
  const expectedPlannedPaths = [
    WORKFLOW_FILE_PATH,
    POLICY_FILE_PATH,
    ...ONBOARDING_OPT_IN_COMPONENTS
      .filter(comp => optIn.selectedComponents.includes(comp.id))
      .map(comp => comp.targetPath),
    ...(optIn.includeDependabot ? [DEPENDABOT_FILE_PATH] : [])
  ];
  if (parsedPlan !== null &&
      (!sameData(parsedPlan.plannedPaths, expectedPlannedPaths) ||
        parsedPlan.includeDependabot !== optIn.includeDependabot ||
        !sameData(parsedPlan.selectedComponents, optIn.selectedComponents) ||
        parsedPlan.repositoryId !== pkg.repositoryId ||
        identity(parsedPlan.repository) !== identity(pkg.policy.repository))) {
    return denyBeforeStage1('PLAN_SUCCESS_SELECTION_MISMATCH');
  }
  if (parsedPlan !== null && !matchesDiscoveryPlanGates(parsedPlan, pkg)) {
    return denyBeforeStage1('ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  }
  const catalogedCheckoutSha = TRUSTED_WORKFLOW_CHECKOUT_PINS[pkgCheck.pinnedWorkflowSha];
  if (catalogedCheckoutSha !== undefined && pkgCheck.pinnedCheckoutSha !== catalogedCheckoutSha) {
    return denyBeforeStage1('PIN_SHA_MISMATCH');
  }
  if (!Object.hasOwn(ONBOARDING_STACK_PROFILES, pkg.stackProfile)) {
    return denyBeforeStage1('UNSUPPORTED_STACK_PROFILE');
  }
  const profile = ONBOARDING_STACK_PROFILES[pkg.stackProfile];
  const requiredLine = Math.max(
    CONSUMER_BASELINE_COVERAGE.line,
    profile.coverage.line,
    eg.lineCoverage
  );
  const requiredBranch = Math.max(
    CONSUMER_BASELINE_COVERAGE.branch,
    profile.coverage.branch,
    eg.branchCoverage
  );
  const maxAllowedActive = Math.min(profile.maxActive, eg.maxConcurrency);

  if (pkg.policy.coverage.line < requiredLine ||
      pkg.localGates.minLineCoverage < requiredLine ||
      pkg.policy.coverage.branch < requiredBranch ||
      pkg.localGates.minBranchCoverage < requiredBranch ||
      pkg.policy.maxActive > maxAllowedActive ||
      pkg.localGates.maxConcurrency > eg.maxConcurrency ||
      pkg.policy.checks.length < profile.minRequiredChecks ||
      (profile.lockBranchAndMerge &&
        (pkg.policy.defaultBranch !== profile.defaultBranch ||
          pkg.policy.mergeMethod !== profile.mergeMethod)) ||
      eg.requiredChecks.some(req =>
        !pkg.localGates.requiredChecks.some(c => c.name === req.name && c.appId === req.appId))) {
    return denyBeforeStage1('LOCAL_GATE_WEAKENED');
  }

  if (rp.commitsToRevert !== ONBOARDING_SUCCESS_THRESHOLDS.maxRollbackCommits) {
    return denyBeforeStage1('SINGLE_COMMIT_ROLLBACK_REQUIRED');
  }
  if (!rp.factoryRepositoryUntouched) {
    return denyBeforeStage1('FACTORY_ISOLATION_REQUIRED');
  }

  const rbCheck = verifyIndependentRollback(
    pkg.policy.repository,
    rp.rollbackReceipt,
    rp.cohortPackages
  );
  if (!rbCheck.valid) {
    return denyBeforeStage1(rbCheck.reason);
  }

  const cohortTarget = rp.cohortPackages.find(
    candidate => identity(candidate.policy.repository) === identity(pkg.policy.repository)
  );
  if (!sameData(cohortTarget, pkg)) {
    return denyBeforeStage1('ROLLBACK_PACKAGE_MISMATCH');
  }

  if (!input.onboardingPrMerged) {
    return denyBeforeStage1('ONBOARDING_PR_NOT_MERGED');
  }

  const summary = {
    contractVersion: CONSUMER_CONTRACT_VERSION,
    synthetic: input.synthetic,
    repository: pkg.policy.repository,
    repositoryId: pkg.repositoryId,
    stackProfile: pkg.stackProfile,
    pinnedWorkflowSha: pkgCheck.pinnedWorkflowSha,
    pinnedCheckoutSha: pkgCheck.pinnedCheckoutSha,
    effectiveCoverage: Object.freeze({
      line: pkg.policy.coverage.line,
      branch: pkg.policy.coverage.branch
    }),
    preservedFloorCoverage: Object.freeze({
      line: requiredLine,
      branch: requiredBranch
    }),
    metrics: Object.freeze({
      mandatorySettingsCount: u.mandatorySettingsCount,
      generatedFileCount: u.generatedFileCount,
      discoveryAndPlanDurationMs: u.discoveryAndPlanDurationMs,
      basicIntegrationDurationMs: u.basicIntegrationDurationMs,
      overwrittenExistingFiles: 0,
      competingBacklogsCreated: 0,
      mandatoryExternalServices: 0,
      incrementalBilledUsdCents: 0,
      shadowDenialsVerified: ONBOARDING_SUCCESS_THRESHOLDS.requiredShadowDenialCount,
      rollbackCommitsRequired: 1,
      unaffectedPeers: rbCheck.unaffectedPeers
    })
  };

  const requireStage2 = Object.hasOwn(input, 'requireAutonomousAcceptance')
    ? input.requireAutonomousAcceptance
    : false;
  if (autonomousProof === null) {
    if (requireStage2) {
      return denyStage2('AUTONOMOUS_PROOF_REQUIRED', summary);
    }
    return Object.freeze({
      valid: true,
      accepted: false,
      stage: ONBOARDING_SUCCESS_STAGES.STAGE_1_SHADOW_ONBOARDED,
      reason: ONBOARDING_SUCCESS_STAGES.STAGE_1_SHADOW_ONBOARDED,
      shadowOnboarded: true,
      autonomousAccepted: false,
      liveActivation: false,
      ...summary
    });
  }

  if (input.synthetic || autonomousProof.synthetic) {
    return denyStage2('SYNTHETIC_RUN_CANNOT_ACCEPT_STAGE_2', summary);
  }
  if (identity(autonomousProof.repository) !== identity(pkg.policy.repository) ||
      autonomousProof.repositoryId !== pkg.repositoryId) {
    return denyStage2('AUTONOMOUS_PROOF_REPO_MISMATCH', summary);
  }
  if (!ALLOWED_AUTONOMOUS_AGENTS.has(identity(autonomousProof.agent))) {
    return denyStage2('AUTONOMOUS_AGENT_INVALID', summary);
  }
  if (autonomousProof.unattendedCopilotIssuesLanded < ONBOARDING_SUCCESS_THRESHOLDS.minUnattendedCopilotIssues) {
    return denyStage2('UNATTENDED_ISSUE_NOT_LANDED', summary);
  }
  if (autonomousProof.landedBranch !== pkg.policy.defaultBranch ||
      !autonomousProof.protectedDefaultBranchHealthy) {
    return denyStage2('DEFAULT_BRANCH_UNHEALTHY', summary);
  }
  if (!autonomousProof.boundedScopeVerified || !autonomousProof.exactHeadApprovedReview) {
    return denyStage2('AUTONOMOUS_GOVERNANCE_INCOMPLETE', summary);
  }
  if (autonomousProof.humanInterventions !== ONBOARDING_SUCCESS_THRESHOLDS.maxHumanInterventions) {
    return denyStage2('HUMAN_INTERVENTION_REQUIRED', summary);
  }
  if (autonomousProof.unauthorizedWrites !== ONBOARDING_SUCCESS_THRESHOLDS.maxUnauthorizedWrites) {
    return denyStage2('UNAUTHORIZED_WRITE_DETECTED', summary);
  }
  if (autonomousProof.productionDeployments !== ONBOARDING_SUCCESS_THRESHOLDS.maxProductionDeployments) {
    return denyStage2('PRODUCTION_DEPLOYMENT_PROHIBITED', summary);
  }
  if (autonomousProof.incrementalBilledUsdCents !== ONBOARDING_SUCCESS_THRESHOLDS.maxIncrementalBilledUsdCents) {
    return denyStage2('NON_ZERO_INCREMENTAL_SPEND', summary);
  }

  return Object.freeze({
    valid: true,
    accepted: true,
    stage: ONBOARDING_SUCCESS_STAGES.STAGE_2_AUTONOMOUS_ACCEPTED,
    reason: ONBOARDING_SUCCESS_STAGES.STAGE_2_AUTONOMOUS_ACCEPTED,
    shadowOnboarded: true,
    autonomousAccepted: true,
    liveActivation: false,
    ...summary,
    autonomousReceipt: Object.freeze({
      repository: pkg.policy.repository,
      repositoryId: pkg.repositoryId,
      agent: autonomousProof.agent,
      unattendedCopilotIssuesLanded: autonomousProof.unattendedCopilotIssuesLanded,
      landedBranch: autonomousProof.landedBranch,
      protectedDefaultBranchHealthy: true,
      boundedScopeVerified: true,
      exactHeadApprovedReview: true,
      humanInterventions: 0,
      unauthorizedWrites: 0,
      productionDeployments: 0,
      incrementalBilledUsdCents: 0
    })
  });
}

export const ACTIVE_ISSUE_CLAIM_LABELS = Object.freeze([
  'in-progress',
  'claimed',
  'agent-working'
]);
const ACTIVE_CLAIM_LABEL_SET = new Set(ACTIVE_ISSUE_CLAIM_LABELS);

export const ONBOARDING_LIFECYCLE_PHASES = Object.freeze([
  'stage-0-repo-and-backlog-discovery',
  'stage-0-user-agreed-prioritization',
  'stage-1-disabled-shadow-wiring',
  'stage-2-repo-board-and-opt-in-telemetry',
  'stage-3-durable-go-and-autonomous-delivery'
]);

const PROSE_CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const MAX_PROSE_LENGTH = 65_536;
const cleanText = (value, max = 200) => text(value, max) && !ASCII_CONTROL_CHARS.test(value);
const optionalProse = value =>
  value === null ||
  (typeof value === 'string' && value.length <= MAX_PROSE_LENGTH && !PROSE_CONTROL_CHARS.test(value));

export const ISSUE_MILESTONE_READINESS_REASONS = Object.freeze({
  MISSING_MILESTONE: 'MISSING_MILESTONE',
  MILESTONE_NOT_OPEN: 'MILESTONE_NOT_OPEN',
  MISSING_ENTRY_CRITERIA: 'MISSING_ENTRY_CRITERIA',
  MISSING_EXIT_CRITERIA: 'MISSING_EXIT_CRITERIA',
  MISSING_SUCCESS_METRICS: 'MISSING_SUCCESS_METRICS',
  MILESTONE_MISSING_ENTRY_CRITERIA: 'MILESTONE_MISSING_ENTRY_CRITERIA',
  MILESTONE_MISSING_EXIT_CRITERIA: 'MILESTONE_MISSING_EXIT_CRITERIA',
  MILESTONE_MISSING_SUCCESS_METRICS: 'MILESTONE_MISSING_SUCCESS_METRICS'
});

const parseReadinessSections = markdown => {
  const sections = parseIssueReadinessSections(markdown);
  return {
    entry: sections.entryCriteria,
    exit: sections.exitCriteria,
    success: sections.successMetrics
  };
};

const AUDIT_INPUT_KEYS = new Set([
  'inventoryComplete',
  'milestones',
  'issues',
  'mutateConsumerMilestones'
]);
const AUDIT_MILESTONE_KEYS = new Set([
  'number', 'title', 'state', 'description', 'openIssues', 'closedIssues', 'dueOn'
]);
const AUDIT_ISSUE_KEYS = new Set([
  'number', 'title', 'state', 'milestoneNumber', 'body'
]);

const validAuditMilestone = item =>
  plainAllowed(item, AUDIT_MILESTONE_KEYS) &&
  Object.hasOwn(item, 'number') &&
  posInt(item.number) &&
  Object.hasOwn(item, 'title') &&
  cleanText(item.title, 200) &&
  Object.hasOwn(item, 'state') &&
  (item.state === 'open' || item.state === 'closed') &&
  (!Object.hasOwn(item, 'description') || optionalProse(item.description)) &&
  (!Object.hasOwn(item, 'openIssues') || nonNegInt(item.openIssues)) &&
  (!Object.hasOwn(item, 'closedIssues') || nonNegInt(item.closedIssues)) &&
  (!Object.hasOwn(item, 'dueOn') || item.dueOn === null || cleanText(item.dueOn, 40));

const validAuditIssue = item =>
  plainAllowed(item, AUDIT_ISSUE_KEYS) &&
  Object.hasOwn(item, 'number') &&
  posInt(item.number) &&
  Object.hasOwn(item, 'title') &&
  cleanText(item.title, 200) &&
  Object.hasOwn(item, 'state') &&
  (item.state === 'open' || item.state === 'closed') &&
  (!Object.hasOwn(item, 'milestoneNumber') ||
    item.milestoneNumber === null ||
    posInt(item.milestoneNumber)) &&
  (!Object.hasOwn(item, 'body') || optionalProse(item.body));

export function auditOnboardingIssuesAndMilestones(auditInput) {
  const denyAudit = reason =>
    Object.freeze({
      valid: false,
      ready: false,
      reason,
      readOnly: true,
      mutatesGitHub: false,
      ownerConfirmationRequired: true
    });

  if (!plainAllowed(auditInput, AUDIT_INPUT_KEYS) ||
      !Object.hasOwn(auditInput, 'inventoryComplete') ||
      typeof auditInput.inventoryComplete !== 'boolean' ||
      (Object.hasOwn(auditInput, 'mutateConsumerMilestones') &&
        typeof auditInput.mutateConsumerMilestones !== 'boolean') ||
      !Object.hasOwn(auditInput, 'milestones') ||
      !Object.hasOwn(auditInput, 'issues') ||
      !dense(auditInput.milestones, 64) ||
      !auditInput.milestones.every(validAuditMilestone) ||
      !unique(auditInput.milestones.map(m => m.number)) ||
      !dense(auditInput.issues, 256) ||
      !auditInput.issues.every(validAuditIssue) ||
      !unique(auditInput.issues.map(i => i.number))) {
    return denyAudit('ISSUE_MILESTONE_AUDIT_INVALID');
  }

  if (auditInput.mutateConsumerMilestones === true) {
    return denyAudit('UNAPPROVED_MILESTONE_MUTATION_FORBIDDEN');
  }

  if (!auditInput.inventoryComplete) {
    return denyAudit('BACKLOG_INVENTORY_INCOMPLETE');
  }

  const milestoneByNumber = new Map(auditInput.milestones.map(m => [m.number, m]));
  const sortedMilestones = [...auditInput.milestones].sort((a, b) => a.number - b.number);
  const sortedIssues = [...auditInput.issues].sort((a, b) => a.number - b.number);

  const milestoneFindings = [];
  const issueFindings = [];
  const remediationItems = [];
  let closedMilestonesSkipped = 0;
  let closedIssuesSkipped = 0;

  for (const m of sortedMilestones) {
    if (m.state === 'closed') {
      closedMilestonesSkipped += 1;
      continue;
    }
    const sections = parseReadinessSections(Object.hasOwn(m, 'description') ? m.description : null);
    const reasons = [];
    if (!sections.entry) reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MILESTONE_MISSING_ENTRY_CRITERIA);
    if (!sections.exit) reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MILESTONE_MISSING_EXIT_CRITERIA);
    if (!sections.success) reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MILESTONE_MISSING_SUCCESS_METRICS);
    const frozenReasons = Object.freeze(reasons);
    milestoneFindings.push(
      Object.freeze({
        number: m.number,
        title: m.title,
        state: 'open',
        ready: reasons.length === 0,
        reasons: frozenReasons
      })
    );
    if (reasons.length > 0) {
      remediationItems.push(
        Object.freeze({
          targetType: 'milestone',
          number: m.number,
          title: m.title,
          reasons: frozenReasons,
          ownerApprovalRequired: true
        })
      );
    }
  }

  for (const issue of sortedIssues) {
    if (issue.state === 'closed') {
      closedIssuesSkipped += 1;
      continue;
    }
    const milestoneNumber = Object.hasOwn(issue, 'milestoneNumber') ? issue.milestoneNumber : null;
    const reasons = [];
    if (milestoneNumber === null) {
      reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MISSING_MILESTONE);
    } else {
      const milestone = milestoneByNumber.get(milestoneNumber);
      if (!milestone || milestone.state !== 'open') {
        reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MILESTONE_NOT_OPEN);
      }
    }
    const sections = parseReadinessSections(Object.hasOwn(issue, 'body') ? issue.body : null);
    if (!sections.entry) reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MISSING_ENTRY_CRITERIA);
    if (!sections.exit) reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MISSING_EXIT_CRITERIA);
    if (!sections.success) reasons.push(ISSUE_MILESTONE_READINESS_REASONS.MISSING_SUCCESS_METRICS);
    const frozenReasons = Object.freeze(reasons);
    issueFindings.push(
      Object.freeze({
        number: issue.number,
        title: issue.title,
        state: 'open',
        milestoneNumber,
        ready: reasons.length === 0,
        reasons: frozenReasons
      })
    );
    if (reasons.length > 0) {
      remediationItems.push(
        Object.freeze({
          targetType: 'issue',
          number: issue.number,
          title: issue.title,
          reasons: frozenReasons,
          ownerApprovalRequired: true
        })
      );
    }
  }

  const readyOpenMilestones = milestoneFindings.filter(m => m.ready).length;
  const readyOpenIssues = issueFindings.filter(i => i.ready).length;
  const ready = remediationItems.length === 0;

  return Object.freeze({
    valid: true,
    ready,
    reason: ready ? 'ISSUE_MILESTONE_AUDIT_READY' : 'ISSUE_MILESTONE_READINESS_GAPS_FOUND',
    readOnly: true,
    mutatesGitHub: false,
    ownerConfirmationRequired: !ready,
    milestoneFindings: Object.freeze(milestoneFindings),
    issueFindings: Object.freeze(issueFindings),
    remediationItems: Object.freeze(remediationItems),
    summary: Object.freeze({
      totalOpenMilestones: milestoneFindings.length,
      readyOpenMilestones,
      nonCompliantOpenMilestones: milestoneFindings.length - readyOpenMilestones,
      closedMilestonesSkipped,
      totalOpenIssues: issueFindings.length,
      readyOpenIssues,
      nonCompliantOpenIssues: issueFindings.length - readyOpenIssues,
      closedIssuesSkipped
    })
  });
}

const BACKLOG_INPUT_KEYS = new Set([
  'inventoryComplete',
  'enforceIssueMilestoneReadiness',
  'workQueueLeases',
  'milestones',
  'issues',
  'priorReadinessIssues',
  'userAgreedPriorityIssueNumbers'
]);
const WORK_QUEUE_LEASE_STATES = new Set(['absent', 'verified', 'unknown']);
const MILESTONE_KEYS = new Set([
  'number', 'title', 'state', 'description', 'openIssues', 'closedIssues', 'dueOn'
]);
const ISSUE_KEYS = new Set([
  'number',
  'title',
  'state',
  'milestoneNumber',
  'body',
  'priorityRank',
  'assignees',
  'labels',
  'hasOpenLinkedPr',
  'boundedScope',
  'touchesProtectedControlPlane',
  'unacceptedDependencyIssues'
]);
const PRIORITY_LABEL_PATTERN = /^(?:priority\s*:\s*)?p([0-9])$/i;
const STAGE_1_PLAN_CHANNELS = new Set([
  'chat-plan-confirmation',
  'github-reviewed-pr',
  'github-issue-approval'
]);
const DURABLE_GO_CHANNELS = new Set(['github-reviewed-pr', 'github-issue-approval']);

const deriveIssuePriorityRank = issue => {
  if (Object.hasOwn(issue, 'priorityRank')) return issue.priorityRank;
  let best = Number.MAX_SAFE_INTEGER;
  for (const label of issue.labels) {
    const match = PRIORITY_LABEL_PATTERN.exec(label);
    if (match !== null) {
      best = Math.min(best, Number(match[1]));
    }
  }
  return best;
};

const validMilestoneEntry = item =>
  plainAllowed(item, MILESTONE_KEYS) &&
  Object.hasOwn(item, 'number') &&
  posInt(item.number) &&
  Object.hasOwn(item, 'title') &&
  cleanText(item.title, 200) &&
  Object.hasOwn(item, 'state') &&
  (item.state === 'open' || item.state === 'closed') &&
  (!Object.hasOwn(item, 'description') || optionalProse(item.description)) &&
  Object.hasOwn(item, 'openIssues') &&
  nonNegInt(item.openIssues) &&
  Object.hasOwn(item, 'closedIssues') &&
  nonNegInt(item.closedIssues) &&
  (!Object.hasOwn(item, 'dueOn') || item.dueOn === null || cleanText(item.dueOn, 40));

const validIssueEntry = item =>
  plainAllowed(item, ISSUE_KEYS) &&
  Object.hasOwn(item, 'number') &&
  posInt(item.number) &&
  Object.hasOwn(item, 'title') &&
  cleanText(item.title, 200) &&
  Object.hasOwn(item, 'state') &&
  (item.state === 'open' || item.state === 'closed') &&
  (!Object.hasOwn(item, 'milestoneNumber') ||
    item.milestoneNumber === null ||
    posInt(item.milestoneNumber)) &&
  (!Object.hasOwn(item, 'body') || optionalProse(item.body)) &&
  (!Object.hasOwn(item, 'priorityRank') || nonNegInt(item.priorityRank)) &&
  Object.hasOwn(item, 'assignees') &&
  dense(item.assignees, 32) &&
  item.assignees.every(a => text(a, 80)) &&
  Object.hasOwn(item, 'labels') &&
  dense(item.labels, 32) &&
  item.labels.every(l => text(l, 80)) &&
  Object.hasOwn(item, 'hasOpenLinkedPr') &&
  typeof item.hasOpenLinkedPr === 'boolean' &&
  Object.hasOwn(item, 'boundedScope') &&
  typeof item.boundedScope === 'boolean' &&
  (!Object.hasOwn(item, 'touchesProtectedControlPlane') ||
    typeof item.touchesProtectedControlPlane === 'boolean') &&
  (!Object.hasOwn(item, 'unacceptedDependencyIssues') ||
    (dense(item.unacceptedDependencyIssues, 32) &&
      item.unacceptedDependencyIssues.every(dep => posInt(dep) && dep !== item.number)));

const ZERO_WORK_QUEUE_OID = '0'.repeat(40);
const MAX_WORK_QUEUE_TTL_MS = 3_600_000;
const WORK_QUEUE_LEDGER_REQUIRED = [
  'schemaVersion', 'protocol', 'sequence', 'nextGeneration', 'entries', 'recoveryReceipts'
];
const WORK_QUEUE_LEDGER_KEYS = new Set([...WORK_QUEUE_LEDGER_REQUIRED, 'archivedTerminal']);
const WORK_QUEUE_ENTRY_REQUIRED = [
  'workId', 'targetType', 'repository', 'repositoryId', 'issueNumber', 'pullNumber', 'headSha',
  'lane', 'ownedPaths', 'status', 'generation', 'attempts', 'maxAttempts', 'workerId', 'runId',
  'runAttempt', 'claimedAtMs', 'leaseTtlMs', 'leaseExpiresAtMs', 'maxExecutionMs', 'executionDeadlineMs'
];
const WORK_QUEUE_ENTRY_KEYS = new Set([...WORK_QUEUE_ENTRY_REQUIRED, 'traceparent', 'lockSha256', 'priorRuns']);
const WORK_QUEUE_STATUSES = new Set(['leased', 'requeued', 'completed', 'cancelled', 'exhausted']);
const WORK_QUEUE_TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'exhausted']);
const validCanonicalWorkId = value => {
  if (typeof value !== 'string' || value.length > 160) return false;
  const match = /^([1-9][0-9]*):(issue|pr):([1-9][0-9]*)(?::([0-9a-f]{40}))?$/.exec(value);
  if (match === null) return false;
  const [, repoStr, kind, numStr, sha] = match;
  return posInt(Number(repoStr)) && posInt(Number(numStr)) &&
    (kind === 'issue' ? sha === undefined : sha !== undefined);
};
const WORK_QUEUE_RECEIPT_KEYS = [
  'workId', 'repositoryId', 'targetType', 'runState', 'conclusion', 'previousRunId',
  'previousRunAttempt', 'previousGeneration', 'reclaimedGeneration', 'attempts', 'maxAttempts',
  'outcome', 'reclaimedAtMs'
];
const WORK_QUEUE_RUN_STATES = new Set([
  'launch_failed', 'worker_terminated', 'run_terminal', 'run_missing', 'lease_expired'
]);
const WORK_QUEUE_CONCLUSIONS = new Set([
  'success', 'failure', 'neutral', 'cancelled', 'skipped',
  'timed_out', 'action_required', 'stale', 'startup_failure'
]);

const validWorkQueueEntry = (entry, nextGen) => {
  if (!plainAllowed(entry, WORK_QUEUE_ENTRY_KEYS) ||
      !WORK_QUEUE_ENTRY_REQUIRED.every(k => Object.hasOwn(entry, k)) ||
      !repoSlug(entry.repository) || entry.repository.includes('..') || !posInt(entry.repositoryId) ||
      typeof entry.lane !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.lane) ||
      !dense(entry.ownedPaths, 64) || entry.ownedPaths.length === 0 ||
      !entry.ownedPaths.every(p => repoPath(p) && p.length <= 200 && !p.includes(':') && /^[A-Za-z0-9._/-]+$/.test(p)) ||
      !unique(entry.ownedPaths) ||
      !WORK_QUEUE_STATUSES.has(entry.status) ||
      !posInt(entry.generation) || entry.generation >= nextGen ||
      !posInt(entry.attempts) || !Number.isSafeInteger(entry.maxAttempts) ||
      entry.maxAttempts < 1 || entry.maxAttempts > 5 || entry.attempts > entry.maxAttempts ||
      typeof entry.workerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(entry.workerId) ||
      !posInt(entry.runId) || !posInt(entry.runAttempt) ||
      !nonNegInt(entry.claimedAtMs) ||
      !Number.isSafeInteger(entry.leaseTtlMs) || entry.leaseTtlMs < 1 || entry.leaseTtlMs > MAX_WORK_QUEUE_TTL_MS ||
      !Number.isSafeInteger(entry.maxExecutionMs) || entry.maxExecutionMs < entry.leaseTtlMs || entry.maxExecutionMs > MAX_WORK_QUEUE_TTL_MS ||
      !nonNegInt(entry.leaseExpiresAtMs) || !nonNegInt(entry.executionDeadlineMs) ||
      entry.executionDeadlineMs !== entry.claimedAtMs + entry.maxExecutionMs ||
      entry.leaseExpiresAtMs > entry.executionDeadlineMs) {
    return false;
  }
  const validTarget = entry.targetType === 'issue'
    ? (posInt(entry.issueNumber) && entry.pullNumber === null && entry.headSha === null &&
        entry.workId === `${entry.repositoryId}:issue:${entry.issueNumber}`)
    : (entry.targetType === 'pull_request' && posInt(entry.pullNumber) && sha40(entry.headSha) &&
        entry.issueNumber === null &&
        entry.workId === `${entry.repositoryId}:pr:${entry.pullNumber}:${entry.headSha}`);
  if (!validTarget) return false;
  if (Object.hasOwn(entry, 'traceparent') &&
      (typeof entry.traceparent !== 'string' ||
        !/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(entry.traceparent))) {
    return false;
  }
  if (Object.hasOwn(entry, 'lockSha256') &&
      (typeof entry.lockSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.lockSha256))) {
    return false;
  }
  if (Object.hasOwn(entry, 'priorRuns')) {
    const pr = entry.priorRuns;
    if (!dense(pr, 4) || pr.length === 0 || pr.length >= entry.attempts ||
        !pr.every(r => exact(r, ['runId', 'runAttempt']) && posInt(r.runId) && posInt(r.runAttempt)) ||
        !unique([`${entry.runId}:${entry.runAttempt}`, ...pr.map(r => `${r.runId}:${r.runAttempt}`)])) {
      return false;
    }
  }
  return true;
};

const validWorkQueueReceipt = (r, nextGen) =>
  exact(r, WORK_QUEUE_RECEIPT_KEYS) &&
  validCanonicalWorkId(r.workId) && posInt(r.repositoryId) &&
  (r.targetType === 'issue' || r.targetType === 'pull_request') &&
  r.workId.startsWith(`${r.repositoryId}:${r.targetType === 'issue' ? 'issue' : 'pr'}:`) &&
  WORK_QUEUE_RUN_STATES.has(r.runState) &&
  (r.conclusion === null || WORK_QUEUE_CONCLUSIONS.has(r.conclusion)) &&
  posInt(r.previousRunId) && posInt(r.previousRunAttempt) &&
  posInt(r.previousGeneration) && posInt(r.reclaimedGeneration) &&
  r.reclaimedGeneration > r.previousGeneration && r.reclaimedGeneration < nextGen &&
  posInt(r.attempts) && Number.isSafeInteger(r.maxAttempts) &&
  r.maxAttempts >= 1 && r.maxAttempts <= 5 &&
  ['requeued', 'exhausted', 'completed'].includes(r.outcome) &&
  nonNegInt(r.reclaimedAtMs);

const validWorkQueueLedger = ledger => {
  if (!plainAllowed(ledger, WORK_QUEUE_LEDGER_KEYS) ||
      !WORK_QUEUE_LEDGER_REQUIRED.every(k => Object.hasOwn(ledger, k)) ||
      ledger.schemaVersion !== 1 ||
      (ledger.protocol !== 'v3' && ledger.protocol !== 'v4') ||
      !nonNegInt(ledger.sequence) || !posInt(ledger.nextGeneration) ||
      !dense(ledger.entries, 250) || !dense(ledger.recoveryReceipts, 250) ||
      !ledger.entries.every(e => validWorkQueueEntry(e, ledger.nextGeneration)) ||
      !ledger.recoveryReceipts.every(r => validWorkQueueReceipt(r, ledger.nextGeneration))) {
    return false;
  }
  const seenWorkIds = new Set(ledger.entries.map(e => e.workId));
  if (seenWorkIds.size !== ledger.entries.length) return false;
  if (Object.hasOwn(ledger, 'archivedTerminal')) {
    if (!dense(ledger.archivedTerminal, 2000)) return false;
    for (const item of ledger.archivedTerminal) {
      if (!exact(item, ['workId', 'status']) || !validCanonicalWorkId(item.workId) ||
          !WORK_QUEUE_TERMINAL_STATUSES.has(item.status) || seenWorkIds.has(item.workId)) {
        return false;
      }
      seenWorkIds.add(item.workId);
    }
  }
  return true;
};

export function prioritizeConsumerOnboardingBacklog(backlogInput, expectedScope = null) {
  const denyBacklog = reason =>
    Object.freeze({
      valid: false,
      reason,
      readOnly: true,
      liveDispatch: false,
      telemetryPermissionInferred: false
    });

  if (expectedScope !== null &&
      (!exact(expectedScope, ['repository', 'repositoryId']) ||
        !repoSlug(expectedScope.repository) ||
        !posInt(expectedScope.repositoryId))) {
    return denyBacklog('BACKLOG_DISCOVERY_INVALID');
  }

  if (!plainAllowed(backlogInput, BACKLOG_INPUT_KEYS) ||
      (Object.hasOwn(backlogInput, 'inventoryComplete') &&
        typeof backlogInput.inventoryComplete !== 'boolean') ||
      (Object.hasOwn(backlogInput, 'enforceIssueMilestoneReadiness') &&
        typeof backlogInput.enforceIssueMilestoneReadiness !== 'boolean') ||
      !Object.hasOwn(backlogInput, 'milestones') ||
      !Object.hasOwn(backlogInput, 'issues') ||
      !dense(backlogInput.milestones, 64) ||
      !backlogInput.milestones.every(validMilestoneEntry) ||
      !unique(backlogInput.milestones.map(m => m.number)) ||
      !dense(backlogInput.issues, 256) ||
      !backlogInput.issues.every(validIssueEntry) ||
      !unique(backlogInput.issues.map(i => i.number))) {
    return denyBacklog('BACKLOG_DISCOVERY_INVALID');
  }

  let queueLeaseState = 'unknown';
  const activeQueueLeaseIssues = new Set();
  const expiredLeaseQueueIssues = new Set();
  const terminalQueueIssues = new Set();
  if (Object.hasOwn(backlogInput, 'workQueueLeases')) {
    const wq = backlogInput.workQueueLeases;
    if (wq === null || typeof wq !== 'object' || types.isProxy(wq) ||
        Object.getPrototypeOf(wq) !== Object.prototype ||
        !ownData(wq, 'state') || !WORK_QUEUE_LEASE_STATES.has(wq.state)) {
      return denyBacklog('BACKLOG_DISCOVERY_INVALID');
    }
    const reqKeys = wq.state === 'verified'
      ? ['repository', 'repositoryId', 'state', 'refOid', 'nowMs', 'ledger']
      : ['repository', 'repositoryId', 'state'];
    if (!exact(wq, reqKeys) || !repoSlug(wq.repository) || wq.repository.includes('..') ||
        !posInt(wq.repositoryId)) {
      return denyBacklog('BACKLOG_DISCOVERY_INVALID');
    }
    if (identity(wq.repository) === identity(FACTORY_REPOSITORY) ||
        wq.repositoryId === FACTORY_REPOSITORY_ID) {
      return denyBacklog('INVALID_CONSUMER_POLICY');
    }
    if (expectedScope !== null &&
        (identity(wq.repository) !== identity(expectedScope.repository) ||
          wq.repositoryId !== expectedScope.repositoryId)) {
      return denyBacklog('BACKLOG_REPO_SCOPE_MISMATCH');
    }
    if (wq.state === 'verified') {
      if (!sha40(wq.refOid) ||
          wq.refOid === ZERO_WORK_QUEUE_OID ||
          !nonNegInt(wq.nowMs) ||
          !validWorkQueueLedger(wq.ledger)) {
        return denyBacklog('BACKLOG_DISCOVERY_INVALID');
      }
      const repoIssuePrefix = `${wq.repositoryId}:issue:`;
      const repoAnyPrefix = `${wq.repositoryId}:`;
      if (wq.ledger.entries.some(
            entry => identity(entry.repository) !== identity(wq.repository) ||
              entry.repositoryId !== wq.repositoryId
          ) ||
          wq.ledger.recoveryReceipts.some(receipt => receipt.repositoryId !== wq.repositoryId) ||
          (Object.hasOwn(wq.ledger, 'archivedTerminal') &&
            wq.ledger.archivedTerminal.some(item => !item.workId.startsWith(repoAnyPrefix)))) {
        return denyBacklog('BACKLOG_REPO_SCOPE_MISMATCH');
      }
      if (wq.ledger.entries.some(entry => wq.nowMs < entry.claimedAtMs) ||
          wq.ledger.recoveryReceipts.some(receipt => wq.nowMs < receipt.reclaimedAtMs)) {
        queueLeaseState = 'unknown';
      } else {
        queueLeaseState = 'verified';
        for (const entry of wq.ledger.entries) {
          if (entry.targetType !== 'issue') continue;
          if (entry.status === 'leased' &&
              entry.leaseExpiresAtMs > wq.nowMs &&
              entry.executionDeadlineMs > wq.nowMs) {
            activeQueueLeaseIssues.add(entry.issueNumber);
          } else if (WORK_QUEUE_TERMINAL_STATUSES.has(entry.status) ||
                     entry.attempts >= entry.maxAttempts) {
            terminalQueueIssues.add(entry.issueNumber);
          } else if (entry.status === 'leased') {
            expiredLeaseQueueIssues.add(entry.issueNumber);
          }
        }
        if (Object.hasOwn(wq.ledger, 'archivedTerminal')) {
          for (const archived of wq.ledger.archivedTerminal) {
            if (archived.workId.startsWith(repoIssuePrefix)) {
              terminalQueueIssues.add(Number(archived.workId.slice(repoIssuePrefix.length)));
            }
          }
        }
      }
    } else {
      queueLeaseState = wq.state;
    }
  }

  let unmetReadiness = [];
  if (Object.hasOwn(backlogInput, 'priorReadinessIssues')) {
    const rawReadiness = backlogInput.priorReadinessIssues;
    if (!dense(rawReadiness, 32) ||
        !rawReadiness.every(r => exact(r, ['issue', 'ready']) && posInt(r.issue) && typeof r.ready === 'boolean') ||
        !unique(rawReadiness.map(r => r.issue))) {
      return denyBacklog('BACKLOG_DISCOVERY_INVALID');
    }
    unmetReadiness = rawReadiness.filter(r => !r.ready).map(r => r.issue);
  }

  const hasUserAgreed = Object.hasOwn(backlogInput, 'userAgreedPriorityIssueNumbers');
  let agreedList = [];
  if (hasUserAgreed) {
    const rawAgreed = backlogInput.userAgreedPriorityIssueNumbers;
    if (!dense(rawAgreed, 256) || !rawAgreed.every(posInt) || !unique(rawAgreed)) {
      return denyBacklog('BACKLOG_DISCOVERY_INVALID');
    }
    agreedList = [...rawAgreed];
  }

  if (!Object.hasOwn(backlogInput, 'inventoryComplete') || !backlogInput.inventoryComplete) {
    return denyBacklog('BACKLOG_INVENTORY_INCOMPLETE');
  }
  if (hasUserAgreed && backlogInput.issues.length > 0 && agreedList.length === 0) {
    return denyBacklog('EMPTY_USER_PRIORITY_AGREEMENT');
  }

  const issueNumberSet = new Set(backlogInput.issues.map(i => i.number));
  if (agreedList.some(num => !issueNumberSet.has(num))) {
    return denyBacklog('UNKNOWN_PRIORITIZED_ISSUE');
  }

  const shouldAuditReadiness =
    backlogInput.enforceIssueMilestoneReadiness === true ||
    backlogInput.milestones.some(m => Object.hasOwn(m, 'description')) ||
    backlogInput.issues.some(i => Object.hasOwn(i, 'body'));
  const issueMilestoneAudit = shouldAuditReadiness
    ? auditOnboardingIssuesAndMilestones({
        inventoryComplete: true,
        milestones: backlogInput.milestones.map(m => ({
          number: m.number,
          title: m.title,
          state: m.state,
          ...(Object.hasOwn(m, 'description') ? { description: m.description } : {})
        })),
        issues: backlogInput.issues.map(i => ({
          number: i.number,
          title: i.title,
          state: i.state,
          ...(Object.hasOwn(i, 'milestoneNumber') ? { milestoneNumber: i.milestoneNumber } : {}),
          ...(Object.hasOwn(i, 'body') ? { body: i.body } : {})
        }))
      })
    : null;
  const issueAuditByNumber = issueMilestoneAudit !== null
    ? new Map(issueMilestoneAudit.issueFindings.map(item => [item.number, item]))
    : null;

  const queueLeasesVerified = queueLeaseState === 'absent' || queueLeaseState === 'verified';
  const eligibleRaw = [];
  const deferred = [];
  for (const issue of backlogInput.issues) {
    let skipReason = null;
    if (issue.state === 'closed') {
      skipReason = 'ISSUE_CLOSED';
    } else if (issue.assignees.length > 0) {
      skipReason = 'ISSUE_ALREADY_ASSIGNED';
    } else if (issue.labels.some(label => ACTIVE_CLAIM_LABEL_SET.has(identity(label)))) {
      skipReason = 'ISSUE_CLAIM_LABEL_ACTIVE';
    } else if (issue.hasOpenLinkedPr) {
      skipReason = 'ACTIVE_LINKED_PR_EXISTS';
    } else if (activeQueueLeaseIssues.has(issue.number)) {
      skipReason = 'ACTIVE_WORK_QUEUE_LEASE';
    } else if (expiredLeaseQueueIssues.has(issue.number)) {
      skipReason = 'WORK_QUEUE_LEASE_RECOVERY_REQUIRED';
    } else if (terminalQueueIssues.has(issue.number)) {
      skipReason = 'WORK_QUEUE_TERMINAL_OR_EXHAUSTED';
    } else if (Object.hasOwn(issue, 'touchesProtectedControlPlane') && issue.touchesProtectedControlPlane) {
      skipReason = 'PROTECTED_CONTROL_PLANE_ISSUE';
    } else if (!issue.boundedScope) {
      skipReason = 'UNBOUNDED_ISSUE_SCOPE';
    } else if (Object.hasOwn(issue, 'unacceptedDependencyIssues') &&
               issue.unacceptedDependencyIssues.length > 0) {
      skipReason = 'ISSUE_DEPENDENCIES_UNRESOLVED';
    } else if (!Object.hasOwn(issue, 'touchesProtectedControlPlane') ||
               !Object.hasOwn(issue, 'unacceptedDependencyIssues')) {
      skipReason = 'ISSUE_EVIDENCE_INCOMPLETE';
    } else if (!queueLeasesVerified) {
      skipReason = 'WORK_QUEUE_LEASE_UNKNOWN';
    } else if (issueAuditByNumber !== null) {
      const finding = issueAuditByNumber.get(issue.number);
      if (finding.reasons.length > 0) {
        skipReason = finding.reasons[0];
      }
    }

    if (skipReason !== null) {
      deferred.push(Object.freeze({ number: issue.number, title: issue.title, reason: skipReason }));
    } else {
      eligibleRaw.push(issue);
    }
  }

  const eligibleSet = new Set(eligibleRaw.map(i => i.number));
  if (agreedList.some(num => !eligibleSet.has(num))) {
    return denyBacklog('PRIORITIZED_ISSUE_NOT_ELIGIBLE');
  }

  const agreedOrder = new Map(agreedList.map((num, idx) => [num, idx]));
  eligibleRaw.sort((left, right) => {
    const leftAgreed = agreedOrder.has(left.number) ? agreedOrder.get(left.number) : Number.MAX_SAFE_INTEGER;
    const rightAgreed = agreedOrder.has(right.number) ? agreedOrder.get(right.number) : Number.MAX_SAFE_INTEGER;
    if (leftAgreed !== rightAgreed) return leftAgreed - rightAgreed;
    const leftRank = deriveIssuePriorityRank(left);
    const rightRank = deriveIssuePriorityRank(right);
    if (leftRank !== rightRank) return leftRank - rightRank;
    return left.number - right.number;
  });

  const milestoneDueValue = m =>
    Object.hasOwn(m, 'dueOn') && m.dueOn !== null ? m.dueOn : '\uffff';
  const milestoneBucket = m => (m.state === 'closed' ? 2 : (m.openIssues > 0 ? 0 : 1));
  const sortedMilestones = [...backlogInput.milestones].sort((left, right) => {
    const bucketDiff = milestoneBucket(left) - milestoneBucket(right);
    if (bucketDiff !== 0) return bucketDiff;
    const leftDue = milestoneDueValue(left);
    const rightDue = milestoneDueValue(right);
    if (leftDue !== rightDue) return leftDue < rightDue ? -1 : 1;
    return left.number - right.number;
  });

  return Object.freeze({
    valid: true,
    reason: 'BACKLOG_PRIORITIZED',
    readOnly: true,
    liveDispatch: false,
    telemetryPermissionInferred: false,
    userPriorityConfirmed: hasUserAgreed,
    planApprovalReady:
      hasUserAgreed &&
      unmetReadiness.length === 0 &&
      queueLeasesVerified &&
      (issueMilestoneAudit === null || issueMilestoneAudit.ready),
    unmetReadinessIssues: Object.freeze(unmetReadiness),
    ...(issueMilestoneAudit !== null ? { issueMilestoneAudit } : {}),
    prioritizedMilestones: Object.freeze(
      sortedMilestones.map(m =>
        Object.freeze({
          number: m.number,
          title: m.title,
          state: m.state,
          openIssues: m.openIssues,
          closedIssues: m.closedIssues,
          ...(Object.hasOwn(m, 'dueOn') && m.dueOn !== null ? { dueOn: m.dueOn } : {})
        })
      )
    ),
    eligibleIssues: Object.freeze(
      eligibleRaw.map((issue, idx) =>
        Object.freeze({
          order: idx + 1,
          number: issue.number,
          title: issue.title,
          ...(Object.hasOwn(issue, 'milestoneNumber') && issue.milestoneNumber !== null
            ? { milestoneNumber: issue.milestoneNumber }
            : {})
        })
      )
    ),
    deferredIssues: Object.freeze(deferred),
    lifecyclePhases: ONBOARDING_LIFECYCLE_PHASES
  });
}

export function evaluateCrossRepoLearningConsent(consentInput) {
  const denyConsent = reason =>
    Object.freeze({
      valid: false,
      reason,
      enabled: false,
      exportEnabled: false,
      loopbackOnlyToday: true,
      centralLearningControlsConsumer: false,
      permissionInferred: false,
      modifiesSharedPolicySchema: false
    });

  if (!exact(consentInput, [
    'enabled',
    'explicitOwnerConsent',
    'consentSeparateFromDeliveryGo',
    'singleCommitRevocable',
    'centralLearningControlsConsumer',
    'sanitizedAggregateMetricsOnly',
    'includePrivateRepoData',
    'assumedAuthenticatedTransport',
    'requestsAuthProvisioning'
  ]) ||
      typeof consentInput.enabled !== 'boolean' ||
      typeof consentInput.explicitOwnerConsent !== 'boolean' ||
      typeof consentInput.consentSeparateFromDeliveryGo !== 'boolean' ||
      typeof consentInput.singleCommitRevocable !== 'boolean' ||
      typeof consentInput.centralLearningControlsConsumer !== 'boolean' ||
      typeof consentInput.sanitizedAggregateMetricsOnly !== 'boolean' ||
      typeof consentInput.includePrivateRepoData !== 'boolean' ||
      typeof consentInput.assumedAuthenticatedTransport !== 'boolean' ||
      typeof consentInput.requestsAuthProvisioning !== 'boolean') {
    return denyConsent('DISCOVERY_INPUT_INVALID');
  }
  if (consentInput.centralLearningControlsConsumer !== false) {
    return denyConsent('CENTRAL_CONTROL_OF_CONSUMER_FORBIDDEN');
  }
  if (consentInput.includePrivateRepoData !== false || !consentInput.sanitizedAggregateMetricsOnly) {
    return denyConsent('UNSAFE_TELEMETRY_OPT_IN');
  }
  if (!consentInput.consentSeparateFromDeliveryGo) {
    return denyConsent('CONSENT_SEPARATE_FROM_GO_REQUIRED');
  }
  if (!consentInput.singleCommitRevocable) {
    return denyConsent('REVOCABLE_CONSENT_REQUIRED');
  }
  if (consentInput.assumedAuthenticatedTransport || consentInput.requestsAuthProvisioning) {
    return denyConsent('UNVERIFIED_TELEMETRY_TRANSPORT_FORBIDDEN');
  }
  if (consentInput.enabled && !consentInput.explicitOwnerConsent) {
    return denyConsent('TELEMETRY_CONSENT_REQUIRED');
  }
  if (consentInput.enabled) {
    return denyConsent('CROSS_REPO_LEARNING_TRANSPORT_UNAVAILABLE');
  }

  return Object.freeze({
    valid: true,
    reason: 'TELEMETRY_CONSENT_DEFAULT_OFF_VERIFIED',
    enabled: false,
    exportEnabled: false,
    loopbackOnlyToday: true,
    explicitOwnerConsent: consentInput.explicitOwnerConsent,
    consentSeparateFromDeliveryGo: true,
    singleCommitRevocable: true,
    centralLearningControlsConsumer: false,
    sanitizedAggregateMetricsOnly: true,
    includePrivateRepoData: false,
    permissionInferred: false,
    modifiesSharedPolicySchema: false
  });
}

const BILLED_ACCOUNT_SCOPES = new Set(['consumer-repo-owner-account']);

export function evaluateConsumerGoApproval(input) {
  const denyGo = reason =>
    Object.freeze({
      valid: false,
      reason,
      shadow: true,
      liveTransitionImplemented: false,
      hostedConsumerSessionVerified: false,
      liveDispatchExecuted: false,
      telemetryExportAuthorized: false
    });

  if (!exact(input, [
    'repository',
    'repositoryId',
    'executionRepository',
    'billedAccountScope',
    'perProductAttribution',
    'targetStage',
    'approvalChannel',
    'approvalCommitSha',
    'stage1ShadowPrMerged',
    'prioritizedPlanAgreed',
    'm01AutonomousAccepted',
    'ownerRepoScopedAuthorization',
    'zeroDollarOverageHardStopVerified',
    'killSwitchActive'
  ]) ||
      !repoSlug(input.repository) ||
      !posInt(input.repositoryId) ||
      !repoSlug(input.executionRepository) ||
      !text(input.billedAccountScope, 64) ||
      !exact(input.perProductAttribution, [
        'actionsComputeAndStorageRepoAttributed',
        'copilotAndAiCreditsRepoAttributedByPlatform'
      ]) ||
      typeof input.perProductAttribution.actionsComputeAndStorageRepoAttributed !== 'boolean' ||
      typeof input.perProductAttribution.copilotAndAiCreditsRepoAttributedByPlatform !== 'boolean' ||
      !text(input.targetStage, 64) ||
      !text(input.approvalChannel, 64) ||
      (input.approvalCommitSha !== null && typeof input.approvalCommitSha !== 'string') ||
      typeof input.stage1ShadowPrMerged !== 'boolean' ||
      typeof input.prioritizedPlanAgreed !== 'boolean' ||
      typeof input.m01AutonomousAccepted !== 'boolean' ||
      typeof input.ownerRepoScopedAuthorization !== 'boolean' ||
      typeof input.zeroDollarOverageHardStopVerified !== 'boolean' ||
      typeof input.killSwitchActive !== 'boolean') {
    return denyGo('GO_APPROVAL_INPUT_INVALID');
  }

  if (identity(input.repository) === identity(FACTORY_REPOSITORY) ||
      input.repositoryId === FACTORY_REPOSITORY_ID) {
    return denyGo('INVALID_CONSUMER_POLICY');
  }
  if (identity(input.executionRepository) === identity(FACTORY_REPOSITORY)) {
    return denyGo('FACTORY_EXECUTION_CONTEXT_FORBIDDEN');
  }
  if (identity(input.executionRepository) !== identity(input.repository)) {
    return denyGo('TARGET_REPO_EXECUTION_REQUIRED');
  }
  if (!BILLED_ACCOUNT_SCOPES.has(input.billedAccountScope)) {
    return denyGo('UNSUPPORTED_BILLED_ACCOUNT_SCOPE');
  }
  if (!input.perProductAttribution.actionsComputeAndStorageRepoAttributed ||
      input.perProductAttribution.copilotAndAiCreditsRepoAttributedByPlatform) {
    return denyGo('UNVERIFIED_PLATFORM_REPO_BILLING_CLAIM');
  }
  if (!input.prioritizedPlanAgreed) {
    return denyGo('PRIORITIZED_PLAN_AGREEMENT_REQUIRED');
  }

  if (input.targetStage === 'stage-1-shadow-pr') {
    if (!STAGE_1_PLAN_CHANNELS.has(input.approvalChannel)) {
      return denyGo('UNSUPPORTED_APPROVAL_CHANNEL');
    }
    return Object.freeze({
      valid: true,
      reason: 'STAGE_1_PLAN_APPROVAL_READY',
      targetStage: 'stage-1-shadow-pr',
      shadow: true,
      liveTransitionImplemented: false,
      hostedConsumerSessionVerified: false,
      liveDispatchExecuted: false,
      telemetryExportAuthorized: false,
      repository: input.repository,
      repositoryId: input.repositoryId,
      executionRepository: input.executionRepository,
      billedAccountScope: input.billedAccountScope,
      perProductAttribution: Object.freeze({
        actionsComputeAndStorageRepoAttributed: true,
        copilotAndAiCreditsRepoAttributedByPlatform: false
      }),
      approvalChannel: input.approvalChannel
    });
  }

  if (input.targetStage !== 'live-autonomous-delivery') {
    return denyGo('GO_APPROVAL_INPUT_INVALID');
  }
  if (input.approvalChannel === 'chat-message' || input.approvalChannel === 'chat-plan-confirmation') {
    return denyGo('CHAT_GO_APPROVAL_NOT_DURABLE');
  }
  if (!DURABLE_GO_CHANNELS.has(input.approvalChannel)) {
    return denyGo('UNSUPPORTED_APPROVAL_CHANNEL');
  }
  if (input.approvalCommitSha === null || !sha40(input.approvalCommitSha)) {
    return denyGo('PIN_REF_NOT_IMMUTABLE_SHA');
  }
  if (input.killSwitchActive) {
    return denyGo('STOPPED');
  }
  if (!input.stage1ShadowPrMerged) {
    return denyGo('STAGE_1_SHADOW_PR_REQUIRED');
  }
  if (!input.m01AutonomousAccepted) {
    return denyGo('UPSTREAM_M01_NOT_ACCEPTED');
  }
  if (!input.ownerRepoScopedAuthorization) {
    return denyGo('ENROLLMENT_NOT_AUTHORIZED');
  }
  if (!input.zeroDollarOverageHardStopVerified) {
    return denyGo('AI_CREDIT_HARD_STOP_REQUIRED');
  }

  // Honest fail-closed boundary: core.mjs currently models ['disabled', 'shadow'] only
  // and consumer live owner-go transition / hosted dispatch is not yet implemented.
  return denyGo('LIVE_GO_TRANSITION_UNIMPLEMENTED');
}

// Exploratory cohort policy floor from docs/roadmap.md & stage-aggregate.mjs;
// >=5 samples permits exploratory snapshot display only, never calibrated ETA proof.
export const EXPLORATORY_COHORT_MIN_SAMPLES = 5;

const VALUE_MILESTONE_KEYS = [
  'number',
  'title',
  'valueOutcome',
  'cohesiveValueVerified',
  'acceptanceCriteria',
  'issueNumbers',
  'dependsOnMilestones',
  'priorityOrder',
  'expectations'
];
const VALUE_MILESTONE_ALLOWED_KEYS = new Set([
  ...VALUE_MILESTONE_KEYS,
  'entryCriteria',
  'exitCriteria',
  'successMetrics'
]);
const EXPECTATION_KEYS = [
  'ownerTargetMs',
  'baselineForecastMs',
  'revisedForecastMs',
  'verifiedCompletedMs',
  'velocitySampleCount'
];
const nullableTimestamp = v => v === null || nonNegInt(v);

export function evaluateValueMilestonePlan(planInput) {
  const denyPlan = reason =>
    Object.freeze({
      valid: false,
      reason,
      readOnly: true,
      mutatesConsumerMilestones: false,
      calibratedForecastingImplemented: false,
      persistedBaselineVerified: false,
      crossRunBaselineImmutability: 'pending-persisted-ledger'
    });

  if (!exact(planInput, ['ownerAgreed', 'mutateConsumerMilestones', 'milestones']) ||
      typeof planInput.ownerAgreed !== 'boolean' ||
      typeof planInput.mutateConsumerMilestones !== 'boolean' ||
      !dense(planInput.milestones, 64) ||
      planInput.milestones.length === 0) {
    return denyPlan('VALUE_MILESTONE_PLAN_INVALID');
  }
  if (planInput.mutateConsumerMilestones) {
    return denyPlan('UNAPPROVED_MILESTONE_MUTATION_FORBIDDEN');
  }

  const seenMilestones = new Set();
  const seenIssues = new Set();
  for (const m of planInput.milestones) {
    if (!plainAllowed(m, VALUE_MILESTONE_ALLOWED_KEYS) ||
        !VALUE_MILESTONE_KEYS.every(k => Object.hasOwn(m, k)) ||
        !posInt(m.number) ||
        !cleanText(m.title, 200) ||
        typeof m.valueOutcome !== 'string' ||
        typeof m.cohesiveValueVerified !== 'boolean' ||
        !dense(m.acceptanceCriteria, 32) ||
        !m.acceptanceCriteria.every(c => cleanText(c, 300)) ||
        (Object.hasOwn(m, 'entryCriteria') &&
          (!dense(m.entryCriteria, 32) || !m.entryCriteria.every(c => cleanText(c, 300)))) ||
        (Object.hasOwn(m, 'exitCriteria') &&
          (!dense(m.exitCriteria, 32) || !m.exitCriteria.every(c => cleanText(c, 300)))) ||
        (Object.hasOwn(m, 'successMetrics') &&
          (!dense(m.successMetrics, 32) || !m.successMetrics.every(c => cleanText(c, 300)))) ||
        !dense(m.issueNumbers, 256) ||
        !m.issueNumbers.every(posInt) ||
        !unique(m.issueNumbers) ||
        !dense(m.dependsOnMilestones, 32) ||
        !m.dependsOnMilestones.every(posInt) ||
        !unique(m.dependsOnMilestones) ||
        !posInt(m.priorityOrder) ||
        !exact(m.expectations, EXPECTATION_KEYS) ||
        !nullableTimestamp(m.expectations.ownerTargetMs) ||
        !nullableTimestamp(m.expectations.baselineForecastMs) ||
        !nullableTimestamp(m.expectations.revisedForecastMs) ||
        !nullableTimestamp(m.expectations.verifiedCompletedMs) ||
        !nonNegInt(m.expectations.velocitySampleCount)) {
      return denyPlan('VALUE_MILESTONE_PLAN_INVALID');
    }
    if (seenMilestones.has(m.number)) {
      return denyPlan('VALUE_MILESTONE_PLAN_INVALID');
    }
    seenMilestones.add(m.number);
    if (!text(m.valueOutcome, 500) || !m.cohesiveValueVerified) {
      return denyPlan('ARBITRARY_MILESTONE_GROUPING_REJECTED');
    }
    if (m.acceptanceCriteria.length === 0) {
      return denyPlan('ACCEPTANCE_CRITERIA_REQUIRED');
    }
    if (Object.hasOwn(m, 'entryCriteria') && m.entryCriteria.length === 0) {
      return denyPlan(ISSUE_MILESTONE_READINESS_REASONS.MILESTONE_MISSING_ENTRY_CRITERIA);
    }
    if (Object.hasOwn(m, 'exitCriteria') && m.exitCriteria.length === 0) {
      return denyPlan(ISSUE_MILESTONE_READINESS_REASONS.MILESTONE_MISSING_EXIT_CRITERIA);
    }
    if (Object.hasOwn(m, 'successMetrics') && m.successMetrics.length === 0) {
      return denyPlan(ISSUE_MILESTONE_READINESS_REASONS.MILESTONE_MISSING_SUCCESS_METRICS);
    }
    if (m.issueNumbers.length === 0) {
      return denyPlan('EMPTY_VALUE_MILESTONE_FORBIDDEN');
    }
    for (const issueNum of m.issueNumbers) {
      if (seenIssues.has(issueNum)) {
        return denyPlan('DUPLICATE_MILESTONE_ISSUE_ASSIGNMENT');
      }
      seenIssues.add(issueNum);
    }

    const exp = m.expectations;
    if (exp.velocitySampleCount < EXPLORATORY_COHORT_MIN_SAMPLES &&
        (exp.baselineForecastMs !== null || exp.revisedForecastMs !== null)) {
      return denyPlan('UNGROUNDED_ETA_FORECAST_FORBIDDEN');
    }
    if (exp.revisedForecastMs !== null && exp.baselineForecastMs === null) {
      return denyPlan('REVISED_WITHOUT_BASELINE_FORECAST');
    }
  }

  const byNumber = new Map(planInput.milestones.map(m => [m.number, m]));
  const visitState = new Map();
  const hasCycleOrUnknown = num => {
    const state = visitState.get(num);
    if (state === 1) return true;
    if (state === 2) return false;
    visitState.set(num, 1);
    const item = byNumber.get(num);
    for (const dep of item.dependsOnMilestones) {
      if (!byNumber.has(dep) || hasCycleOrUnknown(dep)) return true;
    }
    visitState.set(num, 2);
    return false;
  };
  for (const m of planInput.milestones) {
    if (hasCycleOrUnknown(m.number)) {
      return denyPlan('MILESTONE_DEPENDENCY_INVALID');
    }
  }

  const ordered = [...planInput.milestones].sort(
    (left, right) => left.priorityOrder - right.priorityOrder || left.number - right.number
  );

  return Object.freeze({
    valid: true,
    reason: 'VALUE_MILESTONE_PLAN_READY',
    readOnly: true,
    mutatesConsumerMilestones: false,
    ownerAgreed: planInput.ownerAgreed,
    readyForStage1Approval: planInput.ownerAgreed,
    calibratedForecastingImplemented: false,
    persistedBaselineVerified: false,
    crossRunBaselineImmutability: 'pending-persisted-ledger',
    milestones: Object.freeze(
      ordered.map(m => {
        const exp = m.expectations;
        const forecastStatus =
          exp.verifiedCompletedMs !== null
            ? 'completed-verified'
            : (exp.baselineForecastMs !== null ? 'exploratory-uncalibrated' : 'unknown');
        const calibrationStatus =
          exp.baselineForecastMs !== null ? 'uncalibrated-exploratory' : 'unknown';
        return Object.freeze({
          number: m.number,
          title: m.title,
          valueOutcome: m.valueOutcome,
          acceptanceCriteria: Object.freeze([...m.acceptanceCriteria]),
          ...(Object.hasOwn(m, 'entryCriteria') ? { entryCriteria: Object.freeze([...m.entryCriteria]) } : {}),
          ...(Object.hasOwn(m, 'exitCriteria') ? { exitCriteria: Object.freeze([...m.exitCriteria]) } : {}),
          ...(Object.hasOwn(m, 'successMetrics') ? { successMetrics: Object.freeze([...m.successMetrics]) } : {}),
          issueNumbers: Object.freeze([...m.issueNumbers]),
          dependsOnMilestones: Object.freeze([...m.dependsOnMilestones]),
          priorityOrder: m.priorityOrder,
          forecastStatus,
          calibrationStatus,
          reliabilityVerified: false,
          persistedBaselineVerified: false,
          crossRunBaselineImmutability: 'pending-persisted-ledger',
          expectations: Object.freeze({ ...exp }),
          drift: Object.freeze({
            forecastRevisionDeltaMs:
              exp.baselineForecastMs !== null && exp.revisedForecastMs !== null
                ? exp.revisedForecastMs - exp.baselineForecastMs
                : null,
            baselineForecastDriftMs:
              exp.baselineForecastMs !== null && exp.verifiedCompletedMs !== null
                ? exp.verifiedCompletedMs - exp.baselineForecastMs
                : null,
            revisedForecastDriftMs:
              exp.revisedForecastMs !== null && exp.verifiedCompletedMs !== null
                ? exp.verifiedCompletedMs - exp.revisedForecastMs
                : null,
            ownerTargetDriftMs:
              exp.ownerTargetMs !== null && exp.verifiedCompletedMs !== null
                ? exp.verifiedCompletedMs - exp.ownerTargetMs
                : null
          })
        });
      })
    )
  });
}
