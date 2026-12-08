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

export const ISSUE_READINESS_MAX_BODY_BYTES = 262_144;
export const ISSUE_READINESS_MAX_BATCH_SIZE = 1000;
const ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH = 16;
const ISSUE_READINESS_HIDDEN_TAGS = new Set(['script', 'style', 'template']);
const ISSUE_READINESS_HIDDEN_TAG_OVERFLOW = '*';
export const ISSUE_READINESS_REASON_CODES = Object.freeze([
  'ISSUE_READY',
  'INVALID_ISSUE_READINESS_INPUT',
  'ISSUE_NOT_OPEN',
  'MISSING_MILESTONE',
  'MILESTONE_NOT_OPEN',
  'MISSING_ENTRY_CRITERIA',
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
]);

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
  const expiredBotLease = readOwn(options, 'expiredBotLease');
  const strictMode = enforceUniversalClaim ||
    onboardingConsent !== undefined ||
    readLinkedPullRequests !== undefined ||
    readActiveLeases !== undefined ||
    activeLeases !== undefined ||
    expiredBotLease !== undefined;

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
    if (expiredBotLease !== undefined && resolvedActiveLeases === undefined) {
      return blockedTrigger('ACTIVE_LEASES_REQUIRED');
    }
    if (strictMode) {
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
      const signalCheck = evaluateGitHubIssueSignals(githubIssue);
      if (!signalCheck.ok) return blockedTrigger(signalCheck.reason);
      if (resolvedLinkedPrs !== undefined) return blockedTrigger('ACTIVE_LEASES_REQUIRED');
    }
  }

  return {
    shadow: true, evidenceComplete: false, reconciled: true, reason: 'ISSUE_IDENTITY_MATCHED',
    repositoryId, number, state: current.state, workflowSha, runId: observed.deliveryId,
    observedMs: finishedAt - startedAt
  };
}

const SINGLE_LINE_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const BODY_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const EMPTY_PLACEHOLDER_RE =
  /^(?:no response|n\/a|na|none|tbd|to be determined|todo|pending(?: review)?|placeholder|not provided|not yet defined|coming soon|fill in(?: later)?|add details later|\.{2,}|-+)(?:\s*\([^)]*\))?(?:[.!:;,…-]*)$/iu;
const READINESS_HEADING_MAP = new Map([
  ['entry criteria', 'entryCriteria'],
  ['exit criteria', 'exitCriteria'],
  ['acceptance criteria', 'exitCriteria'],
  ['exit / acceptance criteria', 'exitCriteria'],
  ['exit & acceptance criteria', 'exitCriteria'],
  ['what success looks like', 'successMetrics'],
  ['success metrics', 'successMetrics'],
  ['what success looks like / success metrics', 'successMetrics'],
  ['success criteria', 'successMetrics']
]);
const READINESS_OPTION_KEYS = new Set(['maxBodyBytes']);
const AUDIT_OPTION_KEYS = new Set(['maxBodyBytes', 'maxIssues']);

function isStrictPlainObject(value, maxKeys = 64) {
  if (value === null || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length > maxKeys) return false;
  for (const key of keys) {
    if (typeof key !== 'string') return false;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc === undefined || desc.enumerable !== true || !Object.hasOwn(desc, 'value')) {
      return false;
    }
  }
  return true;
}

function parseReadinessOptions(options, allowedKeys) {
  if (options === undefined) {
    return {ok: true, maxBodyBytes: ISSUE_READINESS_MAX_BODY_BYTES, maxIssues: ISSUE_READINESS_MAX_BATCH_SIZE};
  }
  if (!isStrictPlainObject(options, 8)) return {ok: false};
  for (const key of Reflect.ownKeys(options)) {
    if (!allowedKeys.has(key)) return {ok: false};
  }
  let maxBodyBytes = ISSUE_READINESS_MAX_BODY_BYTES;
  if (Object.hasOwn(options, 'maxBodyBytes')) {
    if (!positive(options.maxBodyBytes) || options.maxBodyBytes > ISSUE_READINESS_MAX_BODY_BYTES) {
      return {ok: false};
    }
    maxBodyBytes = options.maxBodyBytes;
  }
  let maxIssues = ISSUE_READINESS_MAX_BATCH_SIZE;
  if (Object.hasOwn(options, 'maxIssues')) {
    if (!positive(options.maxIssues) || options.maxIssues > ISSUE_READINESS_MAX_BATCH_SIZE) {
      return {ok: false};
    }
    maxIssues = options.maxIssues;
  }
  return {ok: true, maxBodyBytes, maxIssues};
}

export function stripIssueReadinessHiddenMarkupLine(
  rawLine,
  inComment = false,
  hiddenTags = [],
  pendingHiddenTag = '',
  inlineCodeDelimiter = 0
) {
  let out = '';
  let structural = '';
  let pos = 0;
  let inside = inComment;
  const hidden = hiddenTags.slice();
  let pending = pendingHiddenTag;
  let inline = inlineCodeDelimiter;
  let inlineContinued = inline > 0;
  const overflow = () => ({
    line: '',
    structuralLine: '',
    inComment: false,
    hiddenTags: [ISSUE_READINESS_HIDDEN_TAG_OVERFLOW],
    pendingHiddenTag: '',
    inlineCodeDelimiter: 0
  });
  if (hidden.length > ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH ||
      hidden.some(tag => !ISSUE_READINESS_HIDDEN_TAGS.has(tag)) ||
      !Number.isSafeInteger(inline) || inline < 0 ||
      (pending !== '' && !/^\/?(?:script|style|template)$/i.test(pending))) {
    return overflow();
  }
  pending = pending.toLowerCase();

  const hiddenTagAt = allowClosing => {
    if (rawLine[pos] !== '<') return null;
    let nameStart = pos + 1;
    let closing = false;
    if (rawLine[nameStart] === '/') {
      if (!allowClosing) return null;
      closing = true;
      nameStart += 1;
    }
    const match = /^(script|style|template)\b/i.exec(rawLine.slice(nameStart));
    if (match === null) return null;
    return {closing, name: match[1].toLowerCase()};
  };

  while (pos < rawLine.length) {
    if (pending !== '') {
      const end = rawLine.indexOf('>', pos);
      if (end === -1) {
        return {
          line: out,
          structuralLine: structural,
          inComment: inside,
          hiddenTags: hidden,
          pendingHiddenTag: pending,
          inlineCodeDelimiter: inline
        };
      }
      const closing = pending[0] === '/';
      const name = closing ? pending.slice(1) : pending;
      pos = end + 1;
      pending = '';
      if (closing) {
        if (hidden.at(-1) === name) hidden.pop();
      } else {
        if (hidden.length >= ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH) return overflow();
        hidden.push(name);
      }
      continue;
    }
    if (inside) {
      const end = rawLine.indexOf('-->', pos);
      if (end === -1) {
        return {
          line: out,
          structuralLine: structural,
          inComment: true,
          hiddenTags: hidden,
          pendingHiddenTag: pending,
          inlineCodeDelimiter: inline
        };
      }
      pos = end + 3;
      inside = false;
      continue;
    }
    if (hidden.length > 0) {
      if (rawLine.startsWith('<!--', pos)) {
        pos += 4;
        inside = true;
        continue;
      }
      const tag = hiddenTagAt(true);
      if (tag !== null) {
        const end = rawLine.indexOf('>', pos + tag.name.length + (tag.closing ? 2 : 1));
        if (end === -1) {
          pending = `${tag.closing ? '/' : ''}${tag.name}`;
          pos = rawLine.length;
          continue;
        }
        pos = end + 1;
        if (tag.closing) {
          if (hidden.at(-1) === tag.name) hidden.pop();
        } else {
          if (hidden.length >= ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH) return overflow();
          hidden.push(tag.name);
        }
        continue;
      }
      pos += 1;
      continue;
    }
    if (inline > 0) {
      if (rawLine[pos] === '`') {
        let end = pos;
        while (rawLine[end] === '`') end += 1;
        const run = rawLine.slice(pos, end);
        out += run;
        structural += run;
        pos = end;
        if (run.length === inline) {
          inline = 0;
          inlineContinued = false;
        }
        continue;
      }
      const char = rawLine[pos];
      out += char === '<' ? '&lt;' : char;
      structural += inlineContinued ? ' ' : char;
      pos += 1;
      continue;
    }
    if (rawLine[pos] === '`') {
      let slashCount = 0;
      for (let index = pos - 1; index >= 0 && rawLine[index] === '\\'; index -= 1) {
        slashCount += 1;
      }
      if (slashCount % 2 === 1) {
        out += rawLine[pos];
        structural += rawLine[pos];
        pos += 1;
        continue;
      }
      let end = pos;
      while (rawLine[end] === '`') end += 1;
      inline = end - pos;
      inlineContinued = false;
      const run = rawLine.slice(pos, end);
      out += run;
      structural += run;
      pos = end;
      continue;
    }
    if (rawLine.startsWith('<!--', pos)) {
      pos += 4;
      inside = true;
      continue;
    }
    const tag = hiddenTagAt(false);
    if (tag !== null) {
      const end = rawLine.indexOf('>', pos + tag.name.length + 1);
      if (end === -1) {
        pending = tag.name;
        pos = rawLine.length;
        continue;
      }
      pos = end + 1;
      hidden.push(tag.name);
      continue;
    }
    out += rawLine[pos];
    structural += rawLine[pos];
    pos += 1;
  }
  return {
    line: out,
    structuralLine: structural,
    inComment: inside,
    hiddenTags: hidden,
    pendingHiddenTag: pending,
    inlineCodeDelimiter: inline
  };
}

function decodeReadinessEntity(match, body) {
  if (body[0] !== '#') {
    const spaces = new Set(['nbsp', 'ensp', 'emsp', 'thinsp', 'tab', 'newline']);
    if (spaces.has(body.toLowerCase())) return ' ';
    if (body.toLowerCase() === 'colon') return ':';
    if (body.toLowerCase() === 'sol') return '/';
    if (body.toLowerCase() === 'amp') return '&';
    if (body.toLowerCase() === 'lt') return '<';
    if (body.toLowerCase() === 'gt') return '>';
    return ' ';
  }
  const radix = body[1]?.toLowerCase() === 'x' ? 16 : 10;
  const digits = body.slice(radix === 16 ? 2 : 1);
  const codePoint = Number.parseInt(digits, radix);
  if (!Number.isSafeInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return ' ';
  const decoded = String.fromCodePoint(codePoint);
  return /[\u0000-\u001f\u007f-\u009f]/u.test(decoded) ? ' ' : decoded;
}

const MARKDOWN_ASCII_PUNCTUATION_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const MARKDOWN_LABEL_FORMATTING_MARKS = new Set(['*', '_', '~', '`']);

function isMarkdownEscapedAt(value, pos) {
  let slashes = 0;
  for (let index = pos - 1; index >= 0 && value[index] === '\\'; index -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function markdownInlineLinkBracketEnds(value) {
  const stack = [];
  const ends = new Map();
  for (let pos = 0; pos < value.length; pos++) {
    const char = value[pos];
    if (char === '\\' && MARKDOWN_ASCII_PUNCTUATION_RE.test(value[pos + 1] ?? '')) {
      pos += 1;
    } else if (char === '[') {
      stack.push(pos);
    } else if (char === ']' && stack.length > 0) {
      ends.set(stack.pop(), pos);
    }
  }
  return ends;
}

function consumeMarkdownInlineLinkDestination(value, start) {
  if (value[start] !== '(') return -1;
  let pos = start + 1;
  while (value[pos] === ' ' || value[pos] === '\t') pos += 1;
  if (value[pos] === '<') {
    pos += 1;
    let closed = false;
    while (pos < value.length) {
      const char = value[pos];
      if (char === '\\' && MARKDOWN_ASCII_PUNCTUATION_RE.test(value[pos + 1] ?? '')) {
        pos += 2;
      } else if (char === '>') {
        pos += 1;
        closed = true;
        break;
      } else if (char === '<' || char === ' ' || char === '\t') {
        return -1;
      } else {
        pos += 1;
      }
    }
    if (!closed) return -1;
  } else {
    let depth = 0;
    while (pos < value.length) {
      const char = value[pos];
      if (char === '\\' && MARKDOWN_ASCII_PUNCTUATION_RE.test(value[pos + 1] ?? '')) {
        pos += 2;
      } else if (char === '(') {
        depth += 1;
        pos += 1;
      } else if (char === ')') {
        if (depth === 0) break;
        depth -= 1;
        pos += 1;
      } else if (char === ' ' || char === '\t') {
        break;
      } else {
        pos += 1;
      }
    }
    if (depth !== 0) return -1;
  }
  const afterDestination = pos;
  while (value[pos] === ' ' || value[pos] === '\t') pos += 1;
  if (value[pos] === ')') return pos;
  if (pos === afterDestination) return -1;
  const opener = value[pos];
  const closer = opener === '(' ? ')' : opener;
  if (opener !== '"' && opener !== "'" && opener !== '(') return -1;
  pos += 1;
  let titleClosed = false;
  while (pos < value.length) {
    const char = value[pos];
    if (char === '\\' && MARKDOWN_ASCII_PUNCTUATION_RE.test(value[pos + 1] ?? '')) {
      pos += 2;
    } else if (char === closer) {
      pos += 1;
      titleClosed = true;
      break;
    } else if (opener === '(' && char === '(') {
      return -1;
    } else {
      pos += 1;
    }
  }
  if (!titleClosed) return -1;
  while (value[pos] === ' ' || value[pos] === '\t') pos += 1;
  return value[pos] === ')' ? pos : -1;
}

function renderMarkdownInlineLabel(value, depth) {
  if (depth > ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH) return '';
  const renderedLinks = normalizeIssueReadinessInlineLinks(value, depth);
  let rendered = '';
  for (let pos = 0; pos < renderedLinks.length; pos++) {
    const char = renderedLinks[pos];
    if (char === '\\' && MARKDOWN_ASCII_PUNCTUATION_RE.test(renderedLinks[pos + 1] ?? '')) {
      rendered += renderedLinks[pos + 1];
      pos += 1;
    } else if (!MARKDOWN_LABEL_FORMATTING_MARKS.has(char)) {
      rendered += char;
    }
  }
  return rendered;
}

function normalizeIssueReadinessInlineLinks(value, depth = 0) {
  const bracketEnds = markdownInlineLinkBracketEnds(value);
  let output = '';
  let copiedThrough = 0;
  let pos = 0;
  while (pos < value.length) {
    if (value[pos] === '\\' && MARKDOWN_ASCII_PUNCTUATION_RE.test(value[pos + 1] ?? '')) {
      pos += 2;
      continue;
    }
    let labelOpen = pos;
    const startsAt = pos;
    if (value[pos] === '!' && value[pos + 1] === '[' && !isMarkdownEscapedAt(value, pos)) {
      labelOpen = pos + 1;
    } else if (value[pos] !== '[' ||
        (pos > 0 && value[pos - 1] === '!' && !isMarkdownEscapedAt(value, pos - 1))) {
      pos += 1;
      continue;
    }
    const labelEnd = bracketEnds.get(labelOpen);
    if (labelEnd === undefined) {
      pos += 1;
      continue;
    }
    const linkEnd = consumeMarkdownInlineLinkDestination(value, labelEnd + 1);
    if (linkEnd < 0) {
      pos += 1;
      continue;
    }
    output += value.slice(copiedThrough, startsAt);
    output += renderMarkdownInlineLabel(value.slice(labelOpen + 1, labelEnd), depth + 1);
    copiedThrough = linkEnd + 1;
    pos = copiedThrough;
  }
  return output + value.slice(copiedThrough);
}

export function normalizeIssueReadinessMarkup(value) {
  if (typeof value !== 'string') return '';
  const stripped = stripIssueReadinessHiddenMarkupLine(value);
  return normalizeIssueReadinessInlineLinks(stripped.line)
    .replace(/<[^<>]*>/g, tag =>
      /^<[a-z][a-z0-9+.-]{1,31}:[^<>\s]*>$/i.test(tag) ||
      /^<[^<>\s@]+@[^<>\s@]+>$/.test(tag) ? tag : ' ')
    .replace(/&(#x[\da-f]+|#\d+|[a-z][a-z0-9]*);?/gi, decodeReadinessEntity)
    .replace(/[\p{Cf}\uFE00-\uFE0F]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeIssueReadinessHeading(value) {
  return normalizeIssueReadinessMarkup(value)
    .replace(/^[*_~`\s]+|[*_~`\s]+$/g, '')
    .replace(/:{1,}\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hasSubstantiveIssueReadinessContent(lines) {
  if (!isDenseDataArray(lines, ISSUE_READINESS_MAX_BODY_BYTES)) {
    return false;
  }
  for (const rawLine of lines) {
    if (typeof rawLine !== 'string') return false;
    const line = normalizeIssueReadinessMarkup(rawLine);
    if (!line || /^#{1,6}\s/.test(line) || /^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    let stripped = line
      .replace(/^(?:>\s*)+/, '')
      .replace(/^(?:[-*+]|\d+[.)])\s*/, '')
      .replace(/^\[[ xX]\]\s*/, '')
      .trim();
    let start = 0;
    let end = stripped.length;
    while (start < end && '*_`~'.includes(stripped[start])) start++;
    while (end > start && '*_`~'.includes(stripped[end - 1])) end--;
    stripped = stripped.slice(start, end).trim();
    if (/[\p{L}\p{N}]/u.test(stripped) && !EMPTY_PLACEHOLDER_RE.test(stripped)) {
      return true;
    }
  }
  return false;
}

function parseIssueReadinessSections(body) {
  const collected = {entryCriteria: [], exitCriteria: [], successMetrics: []};
  let activeSection = null;
  let activeLevel = 0;
  let fenceChar = null;
  let fenceLen = 0;
  let inComment = false;
  let hiddenTags = [];
  let pendingHiddenTag = '';
  let inlineCodeDelimiter = 0;
  for (const rawLine of body.split(/\r?\n/)) {
    if (fenceChar !== null) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen &&
          rawLine.trim().slice(closeMatch[1].length).trim() === '') {
        fenceChar = null;
        fenceLen = 0;
      } else if (activeSection !== null) {
        collected[activeSection].push(rawLine);
      }
      continue;
    }
    if (!inComment && hiddenTags.length === 0 &&
        pendingHiddenTag === '' && inlineCodeDelimiter === 0) {
      const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
      if (openMatch) {
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        continue;
      }
    }
    const stripped = stripIssueReadinessHiddenMarkupLine(
      rawLine,
      inComment,
      hiddenTags,
      pendingHiddenTag,
      inlineCodeDelimiter
    );
    inComment = stripped.inComment;
    hiddenTags = stripped.hiddenTags;
    pendingHiddenTag = stripped.pendingHiddenTag;
    inlineCodeDelimiter = stripped.inlineCodeDelimiter;
    const line = stripped.line;
    const structuralLine = stripped.structuralLine;
    if (!inComment && hiddenTags.length === 0 && pendingHiddenTag === '') {
      const openAfterComment = /^ {0,3}(`{3,}|~{3,})/.exec(structuralLine);
      if (openAfterComment) {
        fenceChar = openAfterComment[1][0];
        fenceLen = openAfterComment[1].length;
        inlineCodeDelimiter = 0;
        continue;
      }
    }
    const markdownHeading = /^ {0,3}(#{1,4})[ \t]+/.exec(structuralLine);
    const htmlHeading = /^ {0,3}<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>\s*:?\s*$/i
      .exec(structuralLine);
    if ((markdownHeading || htmlHeading) && !/[\r\u2028\u2029]/.test(structuralLine)) {
      const level = markdownHeading ? markdownHeading[1].length : Number(htmlHeading[1]);
      let heading = markdownHeading
        ? structuralLine.slice(markdownHeading[0].length).trimEnd()
        : htmlHeading[2];
      let end = heading.length;
      while (end > 0 && heading[end - 1] === '#') end--;
      if (end < heading.length && end > 0 && /[ \t]/.test(heading[end - 1])) {
        heading = heading.slice(0, end).trimEnd();
      }
      end = heading.length;
      while (end > 0 && heading[end - 1] === ':') end--;
      heading = heading.slice(0, end);
      const normalizedHeading = normalizeIssueReadinessHeading(heading).toLowerCase();
      const matchedSection = READINESS_HEADING_MAP.get(normalizedHeading) ?? null;
      if (matchedSection !== null) {
        activeSection = matchedSection;
        activeLevel = level;
      } else if (activeSection !== null && level <= activeLevel) {
        activeSection = null;
        activeLevel = 0;
      }
      continue;
    }
    if (activeSection !== null) {
      collected[activeSection].push(line);
    }
  }
  if (inlineCodeDelimiter !== 0) {
    for (const section of Object.values(collected)) section.length = 0;
  }
  return {
    entryCriteria: hasSubstantiveIssueReadinessContent(collected.entryCriteria),
    exitCriteria: hasSubstantiveIssueReadinessContent(collected.exitCriteria),
    successMetrics: hasSubstantiveIssueReadinessContent(collected.successMetrics)
  };
}

function invalidReadinessResult() {
  return Object.freeze({
    shadow: true,
    mutatesGitHub: false,
    ready: false,
    reason: 'INVALID_ISSUE_READINESS_INPUT',
    reasons: Object.freeze(['INVALID_ISSUE_READINESS_INPUT']),
    number: null,
    milestoneNumber: null,
    checks: Object.freeze({
      milestone: false,
      entryCriteria: false,
      exitCriteria: false,
      successMetrics: false
    })
  });
}

export function evaluateIssueReadiness(issue, options = undefined) {
  const parsedOpts = parseReadinessOptions(options, READINESS_OPTION_KEYS);
  if (!parsedOpts.ok || !isStrictPlainObject(issue, 64)) return invalidReadinessResult();
  if (Object.hasOwn(issue, 'pull_request') || Object.hasOwn(issue, 'milestones')) {
    return invalidReadinessResult();
  }
  if (!positive(issue.number)) return invalidReadinessResult();

  if (!Object.hasOwn(issue, 'state') || typeof issue.state !== 'string') return invalidReadinessResult();
  const issueState = issue.state.toLowerCase();
  if (issueState !== 'open' && issueState !== 'closed') return invalidReadinessResult();
  if (Object.hasOwn(issue, 'title')) {
    if (typeof issue.title !== 'string' || issue.title.trim().length === 0 ||
        issue.title.length > 512 || SINGLE_LINE_CONTROL_RE.test(issue.title)) {
      return invalidReadinessResult();
    }
  }
  if (!Object.hasOwn(issue, 'body') || (issue.body !== null && typeof issue.body !== 'string')) {
    return invalidReadinessResult();
  }
  const bodyText = issue.body ?? '';
  if (Buffer.byteLength(bodyText, 'utf8') > parsedOpts.maxBodyBytes || BODY_CONTROL_RE.test(bodyText)) {
    return invalidReadinessResult();
  }

  let milestoneStatus = 'missing';
  let milestoneNumber = null;
  if (Object.hasOwn(issue, 'milestone') && issue.milestone !== null && issue.milestone !== undefined) {
    if (!isStrictPlainObject(issue.milestone, 64)) return invalidReadinessResult();
    const mTitle = issue.milestone.title;
    const mState = issue.milestone.state;
    if (typeof mTitle !== 'string' || mTitle.trim().length === 0 || mTitle.length > 256 ||
        SINGLE_LINE_CONTROL_RE.test(mTitle) || typeof mState !== 'string') {
      return invalidReadinessResult();
    }
    const loweredMState = mState.toLowerCase();
    if (loweredMState !== 'open' && loweredMState !== 'closed') return invalidReadinessResult();
    if (Object.hasOwn(issue.milestone, 'number')) {
      if (!positive(issue.milestone.number)) return invalidReadinessResult();
      milestoneNumber = issue.milestone.number;
    }
    milestoneStatus = loweredMState;
  }

  if (issueState !== 'open') {
    return Object.freeze({
      shadow: true,
      mutatesGitHub: false,
      ready: false,
      reason: 'ISSUE_NOT_OPEN',
      reasons: Object.freeze(['ISSUE_NOT_OPEN']),
      number: issue.number,
      milestoneNumber,
      checks: Object.freeze({
        milestone: false,
        entryCriteria: false,
        exitCriteria: false,
        successMetrics: false
      })
    });
  }

  const sections = parseIssueReadinessSections(bodyText);
  const reasons = [];
  if (milestoneStatus === 'missing') reasons.push('MISSING_MILESTONE');
  else if (milestoneStatus === 'closed') reasons.push('MILESTONE_NOT_OPEN');
  if (!sections.entryCriteria) reasons.push('MISSING_ENTRY_CRITERIA');
  if (!sections.exitCriteria) reasons.push('MISSING_EXIT_CRITERIA');
  if (!sections.successMetrics) reasons.push('MISSING_SUCCESS_METRICS');

  const ready = reasons.length === 0;
  return Object.freeze({
    shadow: true,
    mutatesGitHub: false,
    ready,
    reason: ready ? 'ISSUE_READY' : reasons[0],
    reasons: Object.freeze(reasons),
    number: issue.number,
    milestoneNumber,
    checks: Object.freeze({
      milestone: milestoneStatus === 'open',
      entryCriteria: sections.entryCriteria,
      exitCriteria: sections.exitCriteria,
      successMetrics: sections.successMetrics
    })
  });
}

function invalidAuditResult() {
  return Object.freeze({
    shadow: true,
    mutatesGitHub: false,
    valid: false,
    ready: false,
    reason: 'INVALID_ISSUE_READINESS_INPUT',
    totalCount: 0,
    readyCount: 0,
    blockedCount: 0,
    results: Object.freeze([]),
    reasonCounts: Object.freeze({})
  });
}

export function auditRepositoryIssueReadiness(issues, options = undefined) {
  const parsedOpts = parseReadinessOptions(options, AUDIT_OPTION_KEYS);
  if (!parsedOpts.ok || !isDenseDataArray(issues, parsedOpts.maxIssues)) {
    return invalidAuditResult();
  }
  const evalOpts = {maxBodyBytes: parsedOpts.maxBodyBytes};
  const results = [];
  const seenNumbers = new Set();
  const counts = new Map();
  let readyCount = 0;

  for (let i = 0; i < issues.length; i++) {
    const res = evaluateIssueReadiness(issues[i], evalOpts);
    if (res.reason === 'INVALID_ISSUE_READINESS_INPUT' || seenNumbers.has(res.number)) {
      return invalidAuditResult();
    }
    seenNumbers.add(res.number);
    results.push(res);
    if (res.ready) {
      readyCount++;
    } else {
      for (const code of res.reasons) {
        counts.set(code, (counts.get(code) ?? 0) + 1);
      }
    }
  }

  const sortedCounts = {};
  for (const key of [...counts.keys()].sort()) {
    sortedCounts[key] = counts.get(key);
  }
  const blockedCount = results.length - readyCount;
  return Object.freeze({
    shadow: true,
    mutatesGitHub: false,
    valid: true,
    ready: blockedCount === 0,
    reason: blockedCount === 0 ? 'ALL_ISSUES_READY' : 'ISSUE_READINESS_GAPS_FOUND',
    totalCount: results.length,
    readyCount,
    blockedCount,
    results: Object.freeze(results),
    reasonCounts: Object.freeze(sortedCounts)
  });
}
