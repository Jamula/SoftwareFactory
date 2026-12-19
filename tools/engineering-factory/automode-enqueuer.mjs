// Deterministic, metadata-only, fail-closed Automode Merge Queue gatekeeper evaluator.
import {types} from 'node:util';
import {
  DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS,
  DEFAULT_FACTORY_REQUIRED_CHECKS,
  EXACT_PROTECTED_CONTROL_PLANE_PATHS,
  GITHUB_ACTIONS_APP_ID,
  GITHUB_CODE_SCANNING_APP_ID,
  SOFTWARE_FACTORY_REPOSITORY,
  SOFTWARE_FACTORY_REPOSITORY_ID,
  isProtectedControlPlanePath,
  isProtectedPathForPolicy,
  parseRepositoryGatePolicyJson,
  validateRepositoryGatePolicy
} from './anti-rogue-audit.mjs';
import {coverageEvidence} from './coverage-evidence.mjs';
import {classifyReviewSummary} from './review-batch.mjs';
import {hasConsistentReviewSequence, protectedPathOwnerApproval} from './review-history.mjs';

export const SOFTWARE_FACTORY_REPO = SOFTWARE_FACTORY_REPOSITORY;
export const SOFTWARE_FACTORY_REPO_ID = SOFTWARE_FACTORY_REPOSITORY_ID;
export {GITHUB_ACTIONS_APP_ID, GITHUB_CODE_SCANNING_APP_ID};
export const MAX_ENQUEUE_PER_TICK = 5;

export const PROTECTED_CONTROL_PLANE_PREFIXES = Object.freeze([
  ...new Set([
    '.github/workflows/',
    'config/',
    ...EXACT_PROTECTED_CONTROL_PLANE_PATHS,
    '.github/softwarefactory-policy.json',
    '.github/github-app.yml',
    'CODEOWNERS',
    '.github/CODEOWNERS',
    'docs/CODEOWNERS',
    'package.json',
    'package-lock.json',
    'global.json',
    'apphost.cs',
    'tools/engineering-factory/review-history.mjs',
    'tools/engineering-factory/pull-signals.mjs',
    'tools/engineering-factory/no-python-guard.mjs',
    'tests/engineering-factory/coverage-reporter.mjs',
    'tools/engineering-factory/review-batch.mjs',
    'tools/engineering-factory/automode-enqueuer.mjs',
    'tools/engineering-factory/main-health-audit.mjs',
    'tools/engineering-factory/gh-aw-lock-verifier.mjs',
    'tools/engineering-factory/protected-squash.mjs'
  ])
]);
const PROTECTED_ENTRIES = PROTECTED_CONTROL_PLANE_PREFIXES.map(p => ({
  lower: p.toLowerCase(),
  isPrefix: p.endsWith('/')
}));

const DEFAULT_SOFTWARE_FACTORY_POLICY = Object.freeze({
  version: 1,
  isFactory: true,
  repository: SOFTWARE_FACTORY_REPO,
  repositoryId: SOFTWARE_FACTORY_REPO_ID,
  baseBranch: 'main',
  mode: 'shadow',
  killSwitch: false,
  effectivelyDisabled: false,
  requireFormalApproval: false,
  coveragePolicy: Object.freeze({
    profile: 'software-factory',
    minLinePercent: 98,
    minBranchPercent: 95
  }),
  requiredChecks: DEFAULT_FACTORY_REQUIRED_CHECKS,
  mainRequiredChecks: DEFAULT_FACTORY_MAIN_REQUIRED_CHECKS,
  reviewers: null,
  owners: null,
  protectedPaths: Object.freeze([])
});

const NORMALIZED_POLICY_KEYS = [
  'version', 'isFactory', 'repository', 'repositoryId', 'baseBranch', 'mode', 'killSwitch',
  'effectivelyDisabled', 'requireFormalApproval', 'requireExactHeadReview',
  'protectedPathsRequireHumanApprovalForAllAuthors', 'telemetry', 'telemetryLearning',
  'telemetryLearningConsentStatus', 'billingAttribution', 'coveragePolicy',
  'requiredChecks', 'mainRequiredChecks', 'reviewers', 'owners', 'protectedPaths'
];
const NORMALIZED_DERIVED_KEYS = [
  'isFactory', 'effectivelyDisabled', 'requireExactHeadReview',
  'protectedPathsRequireHumanApprovalForAllAuthors', 'telemetryLearningConsentStatus'
];

const CODEQL_ANALYZE_CHECKS = new Set(['Analyze (javascript-typescript)', 'Analyze (actions)', 'Analyze (csharp)']);
const CHECK_STATUSES = new Set(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']);
const CHECK_CONCLUSIONS = new Set([
  'success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure'
]);
const REVIEW_STATES = new Set(['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED', 'PENDING']);
const DECISION_REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
const MERGEABLE_STATES = new Set(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']);
const MERGE_STATE_STATUSES = new Set(['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNKNOWN', 'UNSTABLE']);
const PR_ID_RE = /^PR_[A-Za-z0-9_-]{10,64}$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,79}$/;
const BOT_LOGIN_RE =
  /\[bot\]$|^(?:copilot-swe-agent|copilot-pull-request-reviewer|anthropic-code-agent|openai-code-agent|github-actions)$/i;
const KNOWN_BOT_BASE_LOGINS = new Set([
  'copilot-swe-agent',
  'copilot-pull-request-reviewer',
  'anthropic-code-agent',
  'openai-code-agent',
  'github-actions'
]);
const PR_KEYS = [
  'id', 'number', 'state', 'isDraft', 'baseRefName', 'headRepositoryId', 'headRefOid', 'mergeQueueEntry',
  'mergeable', 'mergeStateStatus', 'authorLogin', 'authorIsBot', 'changedFilesComplete', 'files',
  'reviewThreadsComplete', 'unresolvedThreadCount', 'reviewsComplete', 'reviews', 'checkRunsComplete',
  'statusCheckRollupState', 'checkRuns'
];

const isPositiveInt = v => Number.isSafeInteger(v) && v > 0;
const isNonNegInt = v => Number.isSafeInteger(v) && v >= 0;
const isSha40 = v => typeof v === 'string' && SHA40_RE.test(v);
const isLogin = v => typeof v === 'string' && LOGIN_RE.test(v);
const isSafePath = v =>
  typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\u0000-\u001f\u007f\\]/.test(v) &&
  !v.split('/').some(seg => seg === '' || seg === '.' || seg === '..');
const COPILOT_REVIEW_CHECKS = new Set(['copilot-pull-request-reviewer', 'running copilot code review', 'copilot code review']);
const isCopilotReviewCheck = name => COPILOT_REVIEW_CHECKS.has(name.toLowerCase());
const isCopilotReviewer = (login, isBot) =>
  isBot === true && /^copilot-pull-request-reviewer(?:\[bot\])?$/i.test(login);
const normalizeActorLogin = (login, isBot) => {
  const lower = login.toLowerCase();
  if (lower.endsWith('[bot]')) return `bot:${lower.slice(0, -5)}`;
  if (isBot === true || KNOWN_BOT_BASE_LOGINS.has(lower)) return `bot:${lower}`;
  return `user:${lower}`;
};
const isSummaryClear = rev => classifyReviewSummary(rev.id, rev.body).summaryDisposition === 'clear';
const DOTNET_PROTECTED_RE = /(?:^|\/)(?:packages\.lock\.json|nuget\.config)$|\.(?:csproj|props|targets)$/;
const isPlainObject = v =>
  v !== null && typeof v === 'object' && !types.isProxy(v) && Object.getPrototypeOf(v) === Object.prototype;

function hasOwnData(target, key) {
  const d = Object.getOwnPropertyDescriptor(target, key);
  return d !== undefined && d.enumerable === true && Object.hasOwn(d, 'value');
}

function exactPlainObject(v, reqKeys, optKeys) {
  if (!isPlainObject(v)) return false;
  const allowed = new Set([...reqKeys, ...optKeys]);
  for (const k of Reflect.ownKeys(v)) {
    if (typeof k !== 'string' || !allowed.has(k) || !hasOwnData(v, k)) return false;
  }
  for (const r of reqKeys) if (!Object.hasOwn(v, r)) return false;
  for (const o of optKeys) {
    if (!Object.hasOwn(v, o) && Object.getOwnPropertyDescriptor(Object.prototype, o) !== undefined) return false;
  }
  return true;
}

function isDenseArray(v, maxLen) {
  if (types.isProxy(v) || !Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype) return false;
  if (v.length > maxLen || Reflect.ownKeys(v).length !== v.length + 1) return false;
  for (let i = 0; i < v.length; i++) if (!hasOwnData(v, i)) return false;
  return true;
}

export function isProtectedAutomodePath(filePath, policy = null) {
  if (!isSafePath(filePath)) return false;
  const lower = filePath.toLowerCase();
  return isProtectedControlPlanePath(filePath) || isProtectedControlPlanePath(lower) ||
    DOTNET_PROTECTED_RE.test(lower) ||
    PROTECTED_ENTRIES.some(e => (e.isPrefix ? lower.startsWith(e.lower) : lower === e.lower)) ||
    (policy !== null && isProtectedPathForPolicy(filePath, policy));
}

function matchingOwnersForPath(filePath, owners) {
  const lower = filePath.toLowerCase();
  return owners.filter(entry => {
    const p = entry.prefix.toLowerCase();
    return lower === p || lower.startsWith(`${p}/`);
  });
}

export function resolveAutomodePolicy(rawPolicy, expectedRepositoryId) {
  if (!isPositiveInt(expectedRepositoryId)) {
    return Object.freeze({valid: false, reason: 'REPOSITORY_IDENTITY_MISMATCH', policy: null});
  }
  if (typeof rawPolicy === 'string') {
    const parsed = parseRepositoryGatePolicyJson(rawPolicy, {expectedRepositoryId});
    return parsed.valid
      ? Object.freeze({valid: true, reason: parsed.reason, policy: parsed.policy})
      : Object.freeze({valid: false, reason: parsed.reason, policy: null});
  }
  let candidate = rawPolicy;
  if (isPlainObject(rawPolicy) && NORMALIZED_DERIVED_KEYS.some(k => hasOwnData(rawPolicy, k))) {
    if (!exactPlainObject(rawPolicy, NORMALIZED_POLICY_KEYS, []) ||
        rawPolicy.requireExactHeadReview !== true ||
        rawPolicy.protectedPathsRequireHumanApprovalForAllAuthors !== true ||
        rawPolicy.isFactory !== (rawPolicy.repositoryId === SOFTWARE_FACTORY_REPO_ID) ||
        rawPolicy.effectivelyDisabled !== (rawPolicy.mode === 'disabled' || rawPolicy.killSwitch === true)) {
      return Object.freeze({valid: false, reason: 'INVALID_GATE_POLICY_SCHEMA', policy: null});
    }
    const expectedConsent = isPlainObject(rawPolicy.telemetryLearning) &&
      hasOwnData(rawPolicy.telemetryLearning, 'enabled') && rawPolicy.telemetryLearning.enabled === true
      ? 'CONSENT_EXPLICIT_OPT_IN'
      : 'CONSENT_DEFAULT_OFF';
    if (rawPolicy.telemetryLearningConsentStatus !== expectedConsent) {
      return Object.freeze({valid: false, reason: 'INVALID_GATE_POLICY_SCHEMA', policy: null});
    }
    candidate = {
      version: rawPolicy.version,
      repository: rawPolicy.repository,
      repositoryId: rawPolicy.repositoryId,
      baseBranch: rawPolicy.baseBranch,
      mode: rawPolicy.mode,
      killSwitch: rawPolicy.killSwitch,
      requireFormalApproval: rawPolicy.requireFormalApproval,
      telemetry: rawPolicy.telemetry,
      telemetryLearning: rawPolicy.telemetryLearning,
      billingAttribution: rawPolicy.billingAttribution,
      coveragePolicy: rawPolicy.coveragePolicy,
      requiredChecks: rawPolicy.requiredChecks,
      mainRequiredChecks: rawPolicy.mainRequiredChecks,
      protectedPaths: rawPolicy.protectedPaths,
      ...(rawPolicy.reviewers !== null ? {reviewers: rawPolicy.reviewers} : {}),
      ...(rawPolicy.owners !== null ? {owners: rawPolicy.owners} : {})
    };
  }
  const validated = validateRepositoryGatePolicy(candidate, {expectedRepositoryId});
  return validated.valid
    ? Object.freeze({valid: true, reason: validated.reason, policy: validated.policy})
    : Object.freeze({valid: false, reason: validated.reason, policy: null});
}

function isValidCheckStatus(status, conclusion) {
  if (typeof status !== 'string' || !CHECK_STATUSES.has(status.toLowerCase())) return false;
  return status.toLowerCase() === 'completed'
    ? (typeof conclusion === 'string' && CHECK_CONCLUSIONS.has(conclusion.toLowerCase()))
    : conclusion === null;
}

function validatePrStructure(pr) {
  if (!exactPlainObject(pr, PR_KEYS, []) || !isPositiveInt(pr.number) || typeof pr.id !== 'string' ||
      typeof pr.state !== 'string' || typeof pr.isDraft !== 'boolean' || typeof pr.baseRefName !== 'string' ||
      (pr.headRepositoryId !== null && !isPositiveInt(pr.headRepositoryId)) ||
      typeof pr.headRefOid !== 'string' ||
      (pr.mergeQueueEntry !== null && !exactPlainObject(pr.mergeQueueEntry, ['id'], [])) ||
      !MERGEABLE_STATES.has(pr.mergeable) || !MERGE_STATE_STATUSES.has(pr.mergeStateStatus) ||
      !isLogin(pr.authorLogin) || typeof pr.authorIsBot !== 'boolean' ||
      typeof pr.changedFilesComplete !== 'boolean' || !isDenseArray(pr.files, 500) ||
      typeof pr.reviewThreadsComplete !== 'boolean' || !isNonNegInt(pr.unresolvedThreadCount) ||
      typeof pr.reviewsComplete !== 'boolean' || !isDenseArray(pr.reviews, 200) ||
      typeof pr.checkRunsComplete !== 'boolean' ||
      (pr.statusCheckRollupState !== null && typeof pr.statusCheckRollupState !== 'string') ||
      !isDenseArray(pr.checkRuns, 200)) {
    return false;
  }
  for (const rev of pr.reviews) {
    if (!exactPlainObject(rev, ['id', 'reviewerLogin', 'reviewerIsBot', 'state', 'commitOid', 'body'], ['sequence']) ||
        !isPositiveInt(rev.id) || !isLogin(rev.reviewerLogin) || typeof rev.reviewerIsBot !== 'boolean' ||
        !REVIEW_STATES.has(rev.state) || (rev.commitOid !== null && !isSha40(rev.commitOid)) ||
        typeof rev.body !== 'string' || rev.body.length > 65536 || rev.body.includes('\u0000') ||
        (rev.sequence !== undefined && !isPositiveInt(rev.sequence))) {
      return false;
    }
  }
  for (const cr of pr.checkRuns) {
    if (!exactPlainObject(cr, ['name', 'status', 'conclusion', 'appId', 'headSha'], []) ||
        typeof cr.name !== 'string' || cr.name.length === 0 || cr.name.length > 160 ||
        !isValidCheckStatus(cr.status, cr.conclusion) || !isNonNegInt(cr.appId) || !isSha40(cr.headSha)) {
      return false;
    }
  }
  return true;
}

function evaluateSinglePr(pr, branchUpdateSupported, effectivePolicy, requiredChecksByName, coverageMap) {
  if (!PR_ID_RE.test(pr.id) || !isSha40(pr.headRefOid)) return {kind: 'SKIP', reason: 'INVALID_PR_IDENTITY'};
  if (pr.state !== 'OPEN') return {kind: 'SKIP', reason: 'NOT_OPEN'};
  if (pr.isDraft || pr.mergeStateStatus === 'DRAFT') return {kind: 'SKIP', reason: 'DRAFT_PR'};
  if (pr.baseRefName !== effectivePolicy.baseBranch) {
    return {kind: 'SKIP', reason: effectivePolicy.baseBranch === 'main' ? 'NON_MAIN_BASE' : 'NON_TARGET_BASE'};
  }
  if (pr.headRepositoryId !== effectivePolicy.repositoryId) return {kind: 'SKIP', reason: 'UNTRUSTED_HEAD_REPOSITORY'};
  if (pr.mergeQueueEntry !== null) return {kind: 'SKIP', reason: 'ALREADY_IN_MERGE_QUEUE'};
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return {kind: 'SKIP', reason: 'CONFLICTING'};
  if (pr.mergeable !== 'MERGEABLE' || pr.mergeStateStatus === 'UNKNOWN') return {kind: 'SKIP', reason: 'MERGE_STATE_UNKNOWN'};
  if (!pr.changedFilesComplete || pr.files.length === 0 || !pr.files.every(isSafePath)) {
    return {kind: 'SKIP', reason: 'CHANGED_FILES_INCOMPLETE'};
  }
  if (!hasConsistentReviewSequence(pr.reviews)) {
    return {kind: 'SKIP', reason: 'REVIEWS_INCOMPLETE'};
  }

  const authorIsBot = pr.authorIsBot || BOT_LOGIN_RE.test(pr.authorLogin);
  const authorKey = normalizeActorLogin(pr.authorLogin, authorIsBot);
  const reviewerAllowlist = effectivePolicy.reviewers !== null
    ? new Set(effectivePolicy.reviewers.map(r => normalizeActorLogin(r, false)))
    : null;
  const protectedFiles = pr.files.filter(f => isProtectedAutomodePath(f, effectivePolicy));
  const latestStateByReviewer = new Map();
  let hasPendingReview = false;
  let latestCopilotReview = null;
  let latestCopilotExact = null;

  if (pr.reviewsComplete) {
    for (const rev of pr.reviews) {
      if (rev.state === 'PENDING') hasPendingReview = true;
      const revIsBot = rev.reviewerIsBot || BOT_LOGIN_RE.test(rev.reviewerLogin);
      const revKey = normalizeActorLogin(rev.reviewerLogin, revIsBot);
      const independent = revKey !== authorKey;
      if (DECISION_REVIEW_STATES.has(rev.state)) {
        latestStateByReviewer.set(revKey, {
          revKey,
          loginLower: rev.reviewerLogin.toLowerCase(),
          state: rev.state,
          commitOid: rev.commitOid,
          independent,
          revIsBot
        });
      }
      if (independent && isCopilotReviewer(rev.reviewerLogin, rev.reviewerIsBot)) {
        if (rev.state === 'APPROVED' || rev.state === 'COMMENTED') {
          latestCopilotReview = rev;
          if (rev.commitOid === pr.headRefOid) latestCopilotExact = rev;
        } else if (latestCopilotExact !== null && isSummaryClear(latestCopilotExact)) {
          latestCopilotExact = null;
        }
      }
    }
  }

  const approvedHumanLogins = new Set();
  let hasChangesRequested = false;
  for (const entry of latestStateByReviewer.values()) {
    if (entry.state === 'CHANGES_REQUESTED') hasChangesRequested = true;
    if (entry.state === 'APPROVED' && entry.commitOid === pr.headRefOid && entry.independent && !entry.revIsBot &&
        (reviewerAllowlist === null || reviewerAllowlist.has(entry.revKey))) {
      approvedHumanLogins.add(entry.loginLower);
    }
  }
  const humanApprovedExactHead = approvedHumanLogins.size > 0;

  if (protectedFiles.length > 0) {
    const ownerApproval = protectedPathOwnerApproval({
      head: pr.headRefOid,
      protectedPaths: protectedFiles,
      reviews: pr.reviews,
      author: pr.authorLogin,
      owners: effectivePolicy.owners,
      reviewers: effectivePolicy.reviewers
    });
    if (!ownerApproval.ok) {
      return {
        kind: 'SKIP',
        reason: ownerApproval.reason === 'AMBIGUOUS_REVIEW_HISTORY'
          ? 'REVIEWS_INCOMPLETE'
          : 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
      };
    }
  }
  if (effectivePolicy.owners !== null &&
      pr.files.some(f => matchingOwnersForPath(f, effectivePolicy.owners).length === 0)) {
    return {kind: 'SKIP', reason: 'PATH_OWNERSHIP_UNKNOWN'};
  }
  if (!pr.reviewThreadsComplete) return {kind: 'SKIP', reason: 'REVIEW_THREADS_INCOMPLETE'};
  if (pr.unresolvedThreadCount > 0) return {kind: 'SKIP', reason: 'UNRESOLVED_REVIEW_THREADS'};
  if (!pr.reviewsComplete) return {kind: 'SKIP', reason: 'REVIEWS_INCOMPLETE'};
  if (hasPendingReview || hasChangesRequested) return {kind: 'SKIP', reason: 'CHANGES_REQUESTED'};
  if (pr.checkRuns.some(c => isCopilotReviewCheck(c.name) && c.status.toLowerCase() !== 'completed')) {
    return {kind: 'SKIP', reason: 'COPILOT_REVIEW_IN_PROGRESS'};
  }
  if (latestCopilotExact !== null && !isSummaryClear(latestCopilotExact)) {
    return {kind: 'SKIP', reason: 'COPILOT_SUMMARY_NOT_CLEAR'};
  }
  const exactHeadCopilotAllowed = latestCopilotExact !== null &&
    (reviewerAllowlist === null || reviewerAllowlist.has(normalizeActorLogin(latestCopilotExact.reviewerLogin, true)));
  if (effectivePolicy.requireFormalApproval) {
    if (!humanApprovedExactHead) {
      return {
        kind: 'SKIP',
        reason: latestCopilotReview !== null && !isSummaryClear(latestCopilotReview)
          ? 'COPILOT_SUMMARY_NOT_CLEAR'
          : 'FORMAL_HUMAN_APPROVAL_REQUIRED'
      };
    }
  } else if (!humanApprovedExactHead && !exactHeadCopilotAllowed) {
    return {
      kind: 'SKIP',
      reason: latestCopilotReview !== null && !isSummaryClear(latestCopilotReview)
        ? 'COPILOT_SUMMARY_NOT_CLEAR'
        : 'INDEPENDENT_REVIEW_REQUIRED'
    };
  }
  if (pr.mergeStateStatus === 'BEHIND') {
    return branchUpdateSupported
      ? {kind: 'BEHIND', number: pr.number, expectedHeadOid: pr.headRefOid}
      : {kind: 'SKIP', reason: 'BRANCH_UPDATE_UNSUPPORTED'};
  }
  if (!pr.checkRunsComplete) return {kind: 'SKIP', reason: 'CHECK_RUNS_INCOMPLETE'};
  if (pr.statusCheckRollupState !== 'SUCCESS') return {kind: 'SKIP', reason: 'STATUS_ROLLUP_NOT_SUCCESS'};

  const passedChecks = new Set();
  for (const cr of pr.checkRuns) {
    if (cr.headSha !== pr.headRefOid) continue;
    const reqSpec = requiredChecksByName.get(cr.name);
    const isCodeql = cr.name === 'CodeQL' || CODEQL_ANALYZE_CHECKS.has(cr.name);
    if (reqSpec === undefined && !isCodeql) continue;
    const status = cr.status.toLowerCase();
    const conclusion = cr.conclusion === null ? '' : cr.conclusion.toLowerCase();
    if (reqSpec !== undefined) {
      if (cr.appId !== reqSpec.appId) return {kind: 'SKIP', reason: 'UNTRUSTED_CHECK_APP'};
      if (status !== 'completed' || conclusion !== 'success') {
        return {kind: 'SKIP', reason: 'REQUIRED_CHECKS_INCOMPLETE'};
      }
      passedChecks.add(cr.name);
    }
    if (isCodeql) {
      if (cr.appId !== GITHUB_ACTIONS_APP_ID && cr.appId !== GITHUB_CODE_SCANNING_APP_ID) {
        return {kind: 'SKIP', reason: 'UNTRUSTED_CHECK_APP'};
      }
      if (status !== 'completed' || conclusion !== 'success') {
        return {kind: 'SKIP', reason: 'CODEQL_CHECKS_INCOMPLETE'};
      }
      passedChecks.add(cr.name);
    }
  }
  if (effectivePolicy.requiredChecks.some(req => !passedChecks.has(req.name))) {
    return {kind: 'SKIP', reason: 'REQUIRED_CHECKS_INCOMPLETE'};
  }
  const codeqlOk = passedChecks.has('CodeQL') || (
    effectivePolicy.isFactory
      ? (passedChecks.has('Analyze (javascript-typescript)') && passedChecks.has('Analyze (actions)'))
      : (passedChecks.has('Analyze (actions)') &&
          (passedChecks.has('Analyze (javascript-typescript)') || passedChecks.has('Analyze (csharp)')))
  );
  if (!codeqlOk) return {kind: 'SKIP', reason: 'CODEQL_CHECKS_INCOMPLETE'};

  if (coverageMap !== null) {
    const covEntry = coverageMap.get(pr.number);
    if (covEntry === undefined || covEntry.headSha !== pr.headRefOid) {
      return {kind: 'SKIP', reason: 'COVERAGE_EVIDENCE_UNVERIFIED'};
    }
    const covVerdict = coverageEvidence(pr.headRefOid, covEntry.expectedComponents, covEntry.coverageReports, {
      repository: effectivePolicy.repository,
      lineMin: effectivePolicy.coveragePolicy.minLinePercent,
      branchMin: effectivePolicy.coveragePolicy.minBranchPercent,
      ...(covEntry.branchless !== undefined ? {branchless: covEntry.branchless} : {})
    });
    if (!covVerdict.valid) {
      return {
        kind: 'SKIP',
        reason: covVerdict.reason === 'COMPONENT_BELOW_TARGET'
          ? 'COVERAGE_BELOW_THRESHOLD'
          : 'COVERAGE_EVIDENCE_UNVERIFIED'
      };
    }
    if (covEntry.branchless !== undefined && covEntry.branchless.length > 0 &&
        (reviewerAllowlist === null ||
          covEntry.branchless.some(entry =>
            BOT_LOGIN_RE.test(entry.reviewedBy) || !approvedHumanLogins.has(entry.reviewedBy.toLowerCase())))) {
      return {kind: 'SKIP', reason: 'BRANCHLESS_REVIEWER_UNAUTHORIZED'};
    }
  }

  return {kind: 'ENQUEUE', number: pr.number, pullRequestId: pr.id, expectedHeadOid: pr.headRefOid};
}

const closedResult = reason =>
  Object.freeze({active: false, reason, enqueue: Object.freeze([]), updateBranch: Object.freeze([]), decisions: Object.freeze([])});

const INPUT_OPT_KEYS = [
  'killSwitchActive', 'automodeEnabled', 'maxEnqueuePerTick', 'mainHealthy', 'branchUpdateSupported',
  'policy', 'coverageByPr'
];

export function evaluateAutomodePullRequests(input) {
  if (!exactPlainObject(input, ['repository', 'repositoryId', 'pullRequests'], INPUT_OPT_KEYS)) {
    return closedResult('INVALID_INPUT');
  }
  const hasKill = Object.hasOwn(input, 'killSwitchActive');
  const hasEnabled = Object.hasOwn(input, 'automodeEnabled');
  const hasMax = Object.hasOwn(input, 'maxEnqueuePerTick');
  const hasMainHealthy = Object.hasOwn(input, 'mainHealthy');
  const hasBranchUpdate = Object.hasOwn(input, 'branchUpdateSupported');
  const hasPolicy = Object.hasOwn(input, 'policy');
  const hasCoverageByPr = Object.hasOwn(input, 'coverageByPr');
  if (typeof input.repository !== 'string' || !Number.isSafeInteger(input.repositoryId) || !isDenseArray(input.pullRequests, 100) ||
      (hasKill && typeof input.killSwitchActive !== 'boolean') || (hasEnabled && typeof input.automodeEnabled !== 'boolean') ||
      (hasMax && (!isPositiveInt(input.maxEnqueuePerTick) || input.maxEnqueuePerTick > MAX_ENQUEUE_PER_TICK)) ||
      (hasMainHealthy && typeof input.mainHealthy !== 'boolean') ||
      (hasBranchUpdate && typeof input.branchUpdateSupported !== 'boolean')) {
    return closedResult('INVALID_INPUT');
  }

  let effectivePolicy = DEFAULT_SOFTWARE_FACTORY_POLICY;
  if (hasPolicy) {
    const resolved = resolveAutomodePolicy(input.policy, input.repositoryId);
    if (!resolved.valid) return closedResult(resolved.reason);
    if (resolved.policy.repository !== input.repository || resolved.policy.repositoryId !== input.repositoryId) {
      return closedResult('REPOSITORY_IDENTITY_MISMATCH');
    }
    if ((hasKill && input.killSwitchActive === true) ||
        (hasEnabled && input.automodeEnabled === false) ||
        resolved.policy.effectivelyDisabled) {
      return closedResult('AUTOMODE_DISABLED');
    }
    effectivePolicy = resolved.policy;
  } else {
    if ((hasKill && input.killSwitchActive === true) || (hasEnabled && input.automodeEnabled === false)) {
      return closedResult('AUTOMODE_DISABLED');
    }
    if (input.repository !== SOFTWARE_FACTORY_REPO || input.repositoryId !== SOFTWARE_FACTORY_REPO_ID) {
      return closedResult('UNTRUSTED_REPOSITORY');
    }
  }
  if (hasMainHealthy && input.mainHealthy === false) return closedResult('MAIN_UNHEALTHY');

  let coverageMap = null;
  if (hasCoverageByPr) {
    if (!isDenseArray(input.coverageByPr, 100)) return closedResult('INVALID_INPUT');
    coverageMap = new Map();
    for (const item of input.coverageByPr) {
      if (!exactPlainObject(item, ['prNumber', 'headSha', 'expectedComponents', 'coverageReports'], ['branchless']) ||
          !isPositiveInt(item.prNumber) || !isSha40(item.headSha) || coverageMap.has(item.prNumber) ||
          !isDenseArray(item.expectedComponents, 250) || !isDenseArray(item.coverageReports, 250)) {
        return closedResult('INVALID_INPUT');
      }
      coverageMap.set(item.prNumber, item);
    }
  }

  const seenNumbers = new Set();
  for (const pr of input.pullRequests) {
    if (!validatePrStructure(pr) || seenNumbers.has(pr.number) ||
        new Set(pr.reviews.map(review => review.id)).size !== pr.reviews.length) return closedResult('INVALID_INPUT');
    seenNumbers.add(pr.number);
  }

  const maxEnqueue = hasMax ? input.maxEnqueuePerTick : MAX_ENQUEUE_PER_TICK;
  const branchUpdateSupported = hasBranchUpdate ? input.branchUpdateSupported : true;
  const requiredChecksByName = new Map(effectivePolicy.requiredChecks.map(spec => [spec.name, spec]));
  const outcomes = [...input.pullRequests]
    .sort((a, b) => a.number - b.number)
    .map(pr => ({
      number: pr.number,
      res: evaluateSinglePr(pr, branchUpdateSupported, effectivePolicy, requiredChecksByName, coverageMap)
    }));
  const enqueue = [];
  let behindCandidate = null;
  for (const {res} of outcomes) {
    if (res.kind === 'ENQUEUE' && enqueue.length < maxEnqueue) {
      enqueue.push(Object.freeze({number: res.number, pullRequestId: res.pullRequestId, expectedHeadOid: res.expectedHeadOid}));
    } else if (res.kind === 'BEHIND' && behindCandidate === null) {
      behindCandidate = res;
    }
  }

  const updateBranch = enqueue.length === 0 && behindCandidate !== null
    ? [Object.freeze({number: behindCandidate.number, expectedHeadOid: behindCandidate.expectedHeadOid})]
    : [];
  const enqueuedSet = new Set(enqueue.map(e => e.number));
  const updatedNumber = updateBranch.length === 1 ? updateBranch[0].number : null;
  const decisions = outcomes.map(({number, res}) => {
    if (enqueuedSet.has(number)) return Object.freeze({number, action: 'ENQUEUE', reason: 'ELIGIBLE'});
    if (res.kind === 'ENQUEUE') return Object.freeze({number, action: 'SKIP', reason: 'MAX_ENQUEUE_LIMIT_REACHED'});
    if (updatedNumber === number) return Object.freeze({number, action: 'UPDATE_BRANCH', reason: 'BEHIND_UPDATE_BRANCH'});
    if (res.kind === 'BEHIND') return Object.freeze({number, action: 'SKIP', reason: 'BEHIND_DEFERRED'});
    return Object.freeze({number, action: 'SKIP', reason: res.reason});
  });
  const reviewEvidence = outcomes.flatMap(({number}) => {
    const pr = input.pullRequests.find(candidate => candidate.number === number);
    const protectedPaths = pr.files.filter(file => isProtectedAutomodePath(file, effectivePolicy));
    if (protectedPaths.length === 0) return [];
    const evidence = protectedPathOwnerApproval({
      head: pr.headRefOid,
      protectedPaths,
      reviews: pr.reviews,
      author: pr.authorLogin,
      owners: effectivePolicy.owners,
      reviewers: effectivePolicy.reviewers
    });
    return Object.freeze([{number, ...evidence.receipt}]);
  });

  return Object.freeze({
    active: true, reason: 'EVALUATED',
    enqueue: Object.freeze(enqueue), updateBranch: Object.freeze(updateBranch),
    decisions: Object.freeze(decisions), reviewEvidence: Object.freeze(reviewEvidence)
  });
}
