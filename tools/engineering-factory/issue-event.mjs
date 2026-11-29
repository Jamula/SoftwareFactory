import {types} from 'node:util';
import {
  eventEnvelope,
  own,
  ownOptional,
  positive,
  readOwn,
  readPublicGitHubJson,
  resolveTrustedScope,
  verifyWorkflowProvenance
} from './event-envelope.mjs';
import {
  ACTIVE_ISSUE_CLAIM_LABELS,
  PRIMARY_ISSUE_CLAIM_LABEL,
  buildIssueClaimStampPayload,
  evaluateGitHubIssueSignals,
  evaluateUniversalIssueClaim,
  validateOnboardingConsent
} from '../engineering-coordinator/work-queue-cas.mjs';

export {
  ACTIVE_ISSUE_CLAIM_LABELS,
  PRIMARY_ISSUE_CLAIM_LABEL,
  buildIssueClaimStampPayload,
  evaluateUniversalIssueClaim
};

const blocked = reason => ({shadow: true, evidenceComplete: false, reason});
const blockedTrigger = reason => ({shadow: true, evidenceComplete: false, reconciled: false, reason});
const issueOptionKeys = [
  'scope',
  'repository',
  'repositoryId',
  'branch',
  'workflowPath',
  'clock',
  'request',
  'readIdentity',
  'readLinkedPullRequests',
  'readActiveLeases',
  'openLinkedPullRequests',
  'activeLeases',
  'candidateLane',
  'candidatePaths',
  'candidateGeneration',
  'harness',
  'expiredBotLease',
  'onboardingConsent',
  'enforceUniversalClaim'
];
const issueOptionKeySet = new Set(issueOptionKeys);
const claimLabelSet = new Set(ACTIVE_ISSUE_CLAIM_LABELS);
const validLogin = value => typeof value === 'string' && !value.includes('..') &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}(?:\[bot\])?$/.test(value);
const validLabelText = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value);

function isDenseDataArray(value, maxLen) {
  if (types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > maxLen || Reflect.ownKeys(value).length !== value.length + 1) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    const desc = Object.getOwnPropertyDescriptor(value, i);
    if (desc === undefined || desc.enumerable !== true || !Object.hasOwn(desc, 'value')) return false;
  }
  return true;
}

function extractAssignees(rawAssignees) {
  if (!isDenseDataArray(rawAssignees, 32)) return null;
  const logins = [];
  const seen = new Set();
  for (const item of rawAssignees) {
    const login = typeof item === 'string'
      ? item
      : (own(item, ['login']) ? readOwn(item, 'login') : null);
    if (!validLogin(login)) return null;
    const lower = login.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      logins.push(login);
    }
  }
  return logins;
}

function extractActiveClaimLabels(rawLabels) {
  if (!isDenseDataArray(rawLabels, 100)) return null;
  const matched = [];
  const seen = new Set();
  for (const item of rawLabels) {
    const labelName = typeof item === 'string'
      ? item
      : (own(item, ['name']) ? readOwn(item, 'name') : null);
    if (!validLabelText(labelName)) return null;
    const normalized = labelName.trim().toLowerCase();
    if (claimLabelSet.has(normalized) && !seen.has(normalized)) {
      seen.add(normalized);
      matched.push(normalized);
    }
  }
  return matched;
}

async function readIssueIdentityCore(number, request, scope, requireExplicitOwnership) {
  const resolved = resolveTrustedScope(scope);
  if (!resolved) return blocked('TRUST_UNKNOWN');
  if (!positive(number)) return blocked('INVALID_ISSUE');
  const res = await readPublicGitHubJson(`${resolved.apiRoot}/issues/${number}`, request);
  if (!res.ok) return blocked(res.reason);
  const issue = res.value;
  if (issue?.number !== number || issue.repository_url !== resolved.apiRoot ||
      Object.hasOwn(issue, 'pull_request') || !['open', 'closed'].includes(issue.state)) {
    return blocked('IDENTITY_UNKNOWN');
  }
  const hasAssignees = Object.hasOwn(issue, 'assignees');
  const hasLabels = Object.hasOwn(issue, 'labels');
  if (requireExplicitOwnership && (!hasAssignees || !hasLabels)) {
    return blocked('IDENTITY_UNKNOWN');
  }
  let assignees = [];
  if (hasAssignees) {
    const parsedAssignees = extractAssignees(readOwn(issue, 'assignees'));
    if (parsedAssignees === null) return blocked('IDENTITY_UNKNOWN');
    assignees = parsedAssignees;
  }
  let claimLabels = [];
  if (hasLabels) {
    const parsedLabels = extractActiveClaimLabels(readOwn(issue, 'labels'));
    if (parsedLabels === null) return blocked('IDENTITY_UNKNOWN');
    claimLabels = parsedLabels;
  }
  const identity = {...blocked('IDENTITY_ONLY'), number, state: issue.state};
  if (requireExplicitOwnership || assignees.length > 0) identity.assignees = Object.freeze(assignees);
  if (requireExplicitOwnership || claimLabels.length > 0) identity.claimLabels = Object.freeze(claimLabels);
  return identity;
}

export async function readIssueIdentity(number, request = fetch, scope = {}) {
  return readIssueIdentityCore(number, request, scope, false);
}

export async function readAutonomousIssueIdentity(number, request = fetch, scope = {}) {
  return readIssueIdentityCore(number, request, scope, true);
}

export async function reconcileAutonomousIssueTrigger(env, options = {}) {
  if (options === null || typeof options !== 'object' || types.isProxy(options) ||
      Array.isArray(options) ||
      (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null) ||
      !Reflect.ownKeys(options).every(key => {
        const desc = Object.getOwnPropertyDescriptor(options, key);
        return typeof key === 'string' && issueOptionKeySet.has(key) &&
          desc !== undefined && desc.enumerable === true && Object.hasOwn(desc, 'value');
      })) {
    return blockedTrigger('TRUST_UNKNOWN');
  }
  return reconcileIssueTriggerCore(env, options, true);
}

export async function reconcileIssueTrigger(env, options = {}) {
  return reconcileIssueTriggerCore(env, options, false);
}

async function reconcileIssueTriggerCore(env, options, forceAutonomous) {
  if (!ownOptional(options, issueOptionKeys) || !ownOptional(env, ['GITHUB_EVENT_NAME'])) {
    return blockedTrigger('TRUST_UNKNOWN');
  }
  const rawEnforce = readOwn(options, 'enforceUniversalClaim');
  if ((rawEnforce !== undefined && typeof rawEnforce !== 'boolean') ||
      (forceAutonomous && rawEnforce === false)) {
    return blockedTrigger('TRUST_UNKNOWN');
  }
  const enforceUniversalClaim = forceAutonomous || rawEnforce === true;
  const resolved = resolveTrustedScope(options);
  if (!resolved) return blockedTrigger('TRUST_UNKNOWN');
  const manual = readOwn(env, 'GITHUB_EVENT_NAME') === 'workflow_dispatch';
  const expectedEvent = manual ? 'workflow_dispatch' : 'issues';
  const workflowSha = verifyWorkflowProvenance(env, resolved, expectedEvent, true);
  if (!workflowSha) return blockedTrigger('TRUST_UNKNOWN');

  const numberText = readOwn(env, 'FACTORY_ISSUE_NUMBER');
  if (typeof numberText !== 'string' || !/^[1-9][0-9]{0,15}$/.test(numberText) ||
      !positive(Number(numberText))) return blockedTrigger('INVALID_ISSUE');
  const number = Number(numberText);
  const {repositoryId} = resolved;

  const onboardingConsent = readOwn(options, 'onboardingConsent');
  const openLinkedPullRequests = readOwn(options, 'openLinkedPullRequests');
  const activeLeases = readOwn(options, 'activeLeases');
  const readLinkedPullRequests = readOwn(options, 'readLinkedPullRequests');
  const readActiveLeases = readOwn(options, 'readActiveLeases');
  const strictMode = enforceUniversalClaim ||
    onboardingConsent !== undefined ||
    readLinkedPullRequests !== undefined ||
    readActiveLeases !== undefined;

  if (strictMode) {
    const consentCheck = validateOnboardingConsent(
      onboardingConsent,
      resolved.repository,
      repositoryId,
      number
    );
    if (!consentCheck.ok) return blockedTrigger(consentCheck.reason);
  }

  const clock = readOwn(options, 'clock', Date.now);
  const request = readOwn(options, 'request', fetch);
  const readIdentity = readOwn(options, 'readIdentity');
  const candidateLane = readOwn(options, 'candidateLane');
  const candidatePaths = readOwn(options, 'candidatePaths');
  const candidateGeneration = readOwn(options, 'candidateGeneration');
  const harness = readOwn(options, 'harness');
  const expiredBotLease = readOwn(options, 'expiredBotLease');

  const startedAt = clock();
  const event = {
    repositoryId, workflowSha, kind: manual ? 'manual' : 'issue', head: workflowSha,
    deliveryId: readOwn(env, 'GITHUB_RUN_ID'), receivedMs: startedAt
  };
  const trust = {repositoryId, workflowSha};
  const observed = eventEnvelope(event, trust, startedAt);
  if (!observed.accepted) return blockedTrigger(observed.reason);

  let current;
  let resolvedLinkedPrs = openLinkedPullRequests;
  let resolvedActiveLeases = activeLeases;
  try {
    current = await (readIdentity
      ? readIdentity(number)
      : readIssueIdentityCore(number, request, {
        repository: resolved.repository, repositoryId,
        branch: resolved.branch, workflowPath: resolved.workflowPath
      }, strictMode));
    if (resolvedLinkedPrs === undefined && typeof readLinkedPullRequests === 'function') {
      resolvedLinkedPrs = await readLinkedPullRequests(number);
    }
    if (resolvedActiveLeases === undefined && typeof readActiveLeases === 'function') {
      resolvedActiveLeases = await readActiveLeases();
    }
  } catch {
    return blockedTrigger('READ_FAILED');
  }
  const finishedAt = clock();
  if (!eventEnvelope(event, trust, finishedAt).accepted) return blockedTrigger('STALE_EVENT');
  if (!own(current, ['reason']) || current.reason !== 'IDENTITY_ONLY') {
    return blockedTrigger(own(current, ['reason']) && current.reason === 'RATE_OR_PERMISSION_UNKNOWN'
      ? 'RATE_OR_PERMISSION_UNKNOWN' : 'READ_FAILED');
  }
  if (!own(current, ['number', 'state']) || current.number !== number ||
      !['open', 'closed'].includes(current.state) ||
      !ownOptional(current, ['assignees', 'claimLabels'])) {
    return blockedTrigger('IDENTITY_UNKNOWN');
  }

  const rawAssignees = readOwn(current, 'assignees');
  const rawClaimLabels = readOwn(current, 'claimLabels');
  if (strictMode && current.state === 'open' &&
      (rawAssignees === undefined || rawClaimLabels === undefined)) {
    return blockedTrigger('IDENTITY_UNKNOWN');
  }
  const assignees = rawAssignees === undefined ? [] : extractAssignees(rawAssignees);
  const claimLabels = rawClaimLabels === undefined ? [] : extractActiveClaimLabels(rawClaimLabels);
  if (assignees === null || claimLabels === null ||
      (rawClaimLabels !== undefined && claimLabels.length !== rawClaimLabels.length)) {
    return blockedTrigger('IDENTITY_UNKNOWN');
  }

  const hasClaimInputs = strictMode ||
    assignees.length > 0 ||
    claimLabels.length > 0 ||
    resolvedLinkedPrs !== undefined ||
    resolvedActiveLeases !== undefined ||
    expiredBotLease !== undefined;

  if (current.state === 'open' && hasClaimInputs) {
    if (enforceUniversalClaim) {
      if (resolvedLinkedPrs === undefined) return blockedTrigger('LINKED_PR_INVENTORY_REQUIRED');
      if (resolvedActiveLeases === undefined) return blockedTrigger('ACTIVE_LEASES_REQUIRED');
    }
    const githubIssue = {
      number,
      state: current.state,
      assignees,
      labels: claimLabels,
      openLinkedPullRequests: resolvedLinkedPrs === undefined ? [] : resolvedLinkedPrs
    };
    if (resolvedActiveLeases !== undefined) {
      const claimInput = {
        repository: resolved.repository,
        repositoryId,
        candidate: {
          issueNumber: number,
          lane: candidateLane,
          ownedPaths: candidatePaths,
          generation: candidateGeneration
        },
        githubIssue,
        nowMs: finishedAt,
        activeLeases: resolvedActiveLeases,
        onboardingConsent
      };
      if (harness !== undefined) claimInput.harness = harness;
      if (expiredBotLease !== undefined) claimInput.expiredBotLease = expiredBotLease;
      const claimDecision = evaluateUniversalIssueClaim(claimInput);
      if (!claimDecision.eligible) return blockedTrigger(claimDecision.reason);
    } else {
      let reclaimOpts = null;
      if (expiredBotLease !== undefined || harness !== undefined || candidateGeneration !== undefined) {
        reclaimOpts = {
          nowMs: finishedAt,
          expectedRepositoryId: repositoryId
        };
        if (harness !== undefined) reclaimOpts.harness = harness;
        if (expiredBotLease !== undefined) reclaimOpts.expiredBotLease = expiredBotLease;
        if (candidateGeneration !== undefined) reclaimOpts.candidateGeneration = candidateGeneration;
      }
      const signalCheck = evaluateGitHubIssueSignals(githubIssue, reclaimOpts);
      if (!signalCheck.ok) return blockedTrigger(signalCheck.reason);
    }
  }

  return {
    shadow: true, evidenceComplete: false, reconciled: true, reason: 'ISSUE_IDENTITY_MATCHED',
    repositoryId, number, state: current.state, workflowSha, runId: observed.deliveryId,
    observedMs: finishedAt - startedAt
  };
}
