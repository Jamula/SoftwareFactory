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
const ISSUE_READINESS_HIDDEN_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'li', 'main', 'nav', 'ol',
  'p', 'pre', 'script', 'section', 'style', 'summary', 'table', 'tbody', 'td',
  'template', 'tfoot', 'th', 'thead', 'tr', 'ul'
]);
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
      (pending !== '' && !pending.startsWith('\u0000h:'))) {
    return overflow();
  }
  const pendingParts = value => {
    if (!value.startsWith('\u0000h:')) return null;
    const closing = value[3] === '/';
    const nameStart = closing ? 4 : 3;
    const separator = value.indexOf(':', nameStart);
    if (separator < 0) return null;
    const name = value.slice(nameStart, separator);
    const quote = value.slice(separator + 1);
    if (!/^[a-z][a-z0-9-]*$/i.test(name) || !['', '"', "'"].includes(quote)) return null;
    return {closing, name: name.toLowerCase(), quote};
  };
  const rawTagAt = start => {
    if (rawLine[start] !== '<') return null;
    let nameStart = start + 1;
    let closing = false;
    if (rawLine[nameStart] === '/') {
      closing = true;
      nameStart += 1;
    }
    if (!/[A-Za-z]/.test(rawLine[nameStart] ?? '')) return null;
    let nameEnd = nameStart + 1;
    while (/[A-Za-z0-9-]/.test(rawLine[nameEnd] ?? '')) nameEnd += 1;
    const delimiter = rawLine[nameEnd];
    if (delimiter !== undefined && delimiter !== '>' && delimiter !== '/' &&
        delimiter !== ' ' && delimiter !== '\t' && delimiter !== '\r') return null;
    return {closing, name: rawLine.slice(nameStart, nameEnd).toLowerCase(), nameEnd};
  };
  const findTagEnd = (start, initialQuote = '') => {
    let quote = initialQuote;
    for (let index = start; index < rawLine.length; index += 1) {
      const char = rawLine[index];
      if (quote !== '') {
        if (char === quote && !isMarkdownEscapedAt(rawLine, index)) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        return {end: index, quote: ''};
      }
    }
    return {end: -1, quote};
  };

  while (pos < rawLine.length) {
    if (pending !== '') {
      const parsed = pendingParts(pending);
      if (parsed === null) return overflow();
      const found = findTagEnd(pos, parsed.quote);
      if (found.end < 0) {
        pending = `\u0000h:${parsed.closing ? '/' : ''}${parsed.name}:${found.quote}`;
        return {
          line: out,
          structuralLine: structural,
          inComment: inside,
          hiddenTags: hidden,
          pendingHiddenTag: pending,
          inlineCodeDelimiter: inline
        };
      }
      pos = found.end + 1;
      pending = '';
      if (!ISSUE_READINESS_HIDDEN_TAGS.has(parsed.name)) continue;
      if (parsed.closing) {
        if (hidden.at(-1) === parsed.name) hidden.pop();
      } else {
        if (hidden.length >= ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH) return overflow();
        hidden.push(parsed.name);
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
      const tag = rawTagAt(pos);
      if (tag !== null) {
        const found = findTagEnd(tag.nameEnd);
        if (found.end < 0) {
          pending = `\u0000h:${tag.closing ? '/' : ''}${tag.name}:${found.quote}`;
          pos = rawLine.length;
          continue;
        }
        pos = found.end + 1;
        if (!ISSUE_READINESS_HIDDEN_TAGS.has(tag.name)) continue;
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
        structural += ' '.repeat(run.length);
        pos = end;
        if (run.length === inline) {
          inline = 0;
        }
        continue;
      }
      const char = rawLine[pos];
      out += char === '<' ? '&lt;' : char;
      structural += ' ';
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
      const run = rawLine.slice(pos, end);
      out += run;
      structural += ' '.repeat(run.length);
      pos = end;
      continue;
    }
    if (rawLine.startsWith('<!--', pos)) {
      pos += 4;
      inside = true;
      continue;
    }
    const tag = rawTagAt(pos);
    if (tag !== null) {
      const found = findTagEnd(tag.nameEnd);
      if (found.end < 0) {
        pending = `\u0000h:${tag.closing ? '/' : ''}${tag.name}:${found.quote}`;
        pos = rawLine.length;
        continue;
      }
      const rawTag = rawLine.slice(pos, found.end + 1);
      pos = found.end + 1;
      if (ISSUE_READINESS_HIDDEN_TAGS.has(tag.name)) {
        if (tag.closing) {
          if (hidden.at(-1) === tag.name) hidden.pop();
        } else {
          if (hidden.length >= ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH) return overflow();
          hidden.push(tag.name);
        }
        continue;
      }
      out += rawTag;
      structural += rawTag;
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
    const lower = body.toLowerCase();
    const spaces = new Set(['nbsp', 'ensp', 'emsp', 'thinsp', 'tab', 'newline']);
    const zeroWidth = new Set([
      'lrm', 'rlm', 'zeroWidthSpace', 'zwj', 'zwnj', 'wordjoiner', 'invisibleTimes',
      'invisibleComma', 'negativeMediumSpace', 'negativeThickSpace', 'negativeThinSpace',
      'applyFunction', 'noBreak'
    ].map(name => name.toLowerCase()));
    if (zeroWidth.has(lower)) return '';
    if (spaces.has(lower)) return ' ';
    if (lower === 'colon') return ':';
    if (lower === 'sol') return '/';
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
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

function consumeMarkdownInlineLinkDestination(value, start, budget) {
  const advance = amount => {
    if (budget.remaining < amount) {
      budget.remaining = 0;
      return false;
    }
    budget.remaining -= amount;
    return true;
  };
  if (value[start] !== '(') return -1;
  let pos = start + 1;
  while (value[pos] === ' ' || value[pos] === '\t') {
    if (!advance(1)) return -1;
    pos += 1;
  }
  if (value[pos] === '<') {
    pos += 1;
    let closed = false;
    while (pos < value.length) {
      if (!advance(1)) return -1;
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
      if (!advance(1)) return -1;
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
  while (value[pos] === ' ' || value[pos] === '\t') {
    if (!advance(1)) return -1;
    pos += 1;
  }
  if (value[pos] === ')') return pos;
  if (pos === afterDestination) return -1;
  const opener = value[pos];
  const closer = opener === '(' ? ')' : opener;
  if (opener !== '"' && opener !== "'" && opener !== '(') return -1;
  pos += 1;
  let titleClosed = false;
  while (pos < value.length) {
    if (!advance(1)) return -1;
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
  while (value[pos] === ' ' || value[pos] === '\t') {
    if (!advance(1)) return -1;
    pos += 1;
  }
  return value[pos] === ')' ? pos : -1;
}

function renderMarkdownInlineLabel(value, depth, budget) {
  if (depth > ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH) return '';
  const renderedLinks = normalizeIssueReadinessInlineLinks(value, depth, budget);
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

function normalizeIssueReadinessInlineLinks(
  value,
  depth = 0,
  budget = {remaining: Math.max(64, value.length * 8)}
) {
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
    const linkEnd = consumeMarkdownInlineLinkDestination(value, labelEnd + 1, budget);
    if (linkEnd < 0) {
      pos += 1;
      continue;
    }
    output += value.slice(copiedThrough, startsAt);
    output += renderMarkdownInlineLabel(value.slice(labelOpen + 1, labelEnd), depth + 1, budget);
    copiedThrough = linkEnd + 1;
    pos = copiedThrough;
  }
  return output + value.slice(copiedThrough);
}

const READINESS_BLOCK_HTML_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'section', 'summary', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul'
]);

export function stripReadinessHtmlTags(value) {
  let output = '';
  let pos = 0;
  while (pos < value.length) {
    if (value[pos] !== '<') {
      output += value[pos];
      pos += 1;
      continue;
    }
    let nameStart = pos + 1;
    if (value[nameStart] === '/') nameStart += 1;
    if (!/[A-Za-z]/.test(value[nameStart] ?? '')) {
      output += value[pos];
      pos += 1;
      continue;
    }
    let nameEnd = nameStart + 1;
    while (/[A-Za-z0-9-]/.test(value[nameEnd] ?? '')) nameEnd += 1;
    const delimiter = value[nameEnd];
    if (delimiter !== '>' && delimiter !== '/' &&
        delimiter !== ' ' && delimiter !== '\t' && delimiter !== '\r') {
      output += value.slice(pos, value[nameEnd] === ':' ? nameEnd : pos + 1);
      pos = value[nameEnd] === ':' ? nameEnd : pos + 1;
      continue;
    }
    let quote = '';
    let end = nameEnd;
    for (; end < value.length; end += 1) {
      const char = value[end];
      if (quote !== '') {
        if (char === quote && !isMarkdownEscapedAt(value, end)) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
    }
    if (end >= value.length) {
      output += '<';
      pos += 1;
      continue;
    }
    const name = value.slice(nameStart, nameEnd).toLowerCase();
    if (READINESS_BLOCK_HTML_TAGS.has(name)) output += ' ';
    pos = end + 1;
  }
  return output;
}

const READINESS_PLACEHOLDERS = Object.freeze([
  'no response',
  'n/a',
  'na',
  'none',
  'tbd',
  'to be determined',
  'todo',
  'pending review',
  'pending',
  'placeholder',
  'not provided',
  'not yet defined',
  'coming soon',
  'fill in later',
  'fill in',
  'add details later'
]);

export function isIssueReadinessPlaceholder(value) {
  let start = 0;
  let end = value.length;
  while (start < end && /\s/u.test(value[start])) start += 1;
  while (end > start && /\s/u.test(value[end - 1])) end -= 1;
  if (start === end) return true;
  const text = value.slice(start, end).toLowerCase();
  let markerEnd = 0;
  while (markerEnd < text.length && (text[markerEnd] === '.' || text[markerEnd] === '-')) {
    markerEnd += 1;
  }
  if (markerEnd >= 2 && markerEnd === text.length) return true;
  for (const placeholder of READINESS_PLACEHOLDERS) {
    if (!text.startsWith(placeholder)) continue;
    let pos = placeholder.length;
    if (pos === text.length) return true;
    while (pos < text.length && /\s/u.test(text[pos])) pos += 1;
    if (text[pos] === '(') {
      const close = text.indexOf(')', pos + 1);
      if (close < 0) continue;
      pos = close + 1;
      while (pos < text.length && /\s/u.test(text[pos])) pos += 1;
    }
    while (pos < text.length && '.!,:;…-'.includes(text[pos])) pos += 1;
    while (pos < text.length && /\s/u.test(text[pos])) pos += 1;
    if (pos === text.length) return true;
  }
  return false;
}

export function normalizeIssueReadinessMarkup(value) {
  if (typeof value !== 'string') return '';
  const stripped = stripIssueReadinessHiddenMarkupLine(value);
  return stripReadinessHtmlTags(normalizeIssueReadinessInlineLinks(stripped.line))
    .replace(/&(#x[\da-f]+|#\d+|[a-z][a-z0-9]*);?/gi, decodeReadinessEntity)
    .replace(/[\p{Cf}\uFE00-\uFE0F]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeIssueReadinessHeading(value) {
  let normalized = normalizeIssueReadinessMarkup(value);
  let start = 0;
  let end = normalized.length;
  while (start < end && ('*_~`'.includes(normalized[start]) || /\s/u.test(normalized[start]))) {
    start += 1;
  }
  while (end > start && ('*_~`'.includes(normalized[end - 1]) || /\s/u.test(normalized[end - 1]))) {
    end -= 1;
  }
  while (end > start && normalized[end - 1] === ':') end -= 1;
  while (end > start && /\s/u.test(normalized[end - 1])) end -= 1;
  return normalized.slice(start, end).replace(/\s+/g, ' ').trim();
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
    if (/[\p{L}\p{N}]/u.test(stripped) && !isIssueReadinessPlaceholder(stripped)) {
      return true;
    }
  }
  return false;
}

function readinessIndentWidth(value) {
  let width = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === ' ') width += 1;
    else if (value[index] === '\t') width += 4 - width % 4;
    else break;
    if (width >= 4) break;
  }
  return width;
}

function readinessFence(value, expectedChar = '', expectedLength = 0) {
  let pos = 0;
  let spaces = 0;
  while (pos < value.length && value[pos] === ' ' && spaces < 4) {
    pos += 1;
    spaces += 1;
  }
  if (spaces > 3 || (value[pos] !== '`' && value[pos] !== '~')) return null;
  const char = value[pos];
  let end = pos;
  while (value[end] === char) end += 1;
  const length = end - pos;
  if (length < 3 || (expectedChar !== '' && (char !== expectedChar || length < expectedLength))) {
    return null;
  }
  if (expectedChar !== '') {
    let tail = end;
    while (tail < value.length && (value[tail] === ' ' || value[tail] === '\t')) tail += 1;
    if (tail !== value.length) return null;
  } else if (char === '`' && value.slice(end).includes('`')) {
    return null;
  }
  return {char, length};
}

function parseMarkdownReadinessHeading(value) {
  let pos = 0;
  while (pos < value.length && value[pos] === ' ' && pos < 4) pos += 1;
  if (pos > 3 || value[pos] !== '#') return null;
  let end = pos;
  while (value[end] === '#') end += 1;
  const level = end - pos;
  if (level < 1 || level > 6 || (value[end] !== ' ' && value[end] !== '\t')) return null;
  return {level, text: value.slice(end + 1).trimEnd(), kind: 'markdown'};
}

function parseHtmlReadinessHeading(value) {
  let start = 0;
  while (start < value.length && value[start] === ' ' && start < 4) start += 1;
  if (start > 3 || value[start] !== '<') return null;
  const rest = value.slice(start);
  if (rest[1]?.toLowerCase() !== 'h' || !/[1-6]/.test(rest[2] ?? '')) return null;
  const level = Number(rest[2]);
  const afterLevel = rest[3];
  if (afterLevel !== '>' && afterLevel !== ' ' && afterLevel !== '\t') return null;
  let quote = '';
  let openEnd = -1;
  for (let index = 3; index < rest.length; index += 1) {
    const char = rest[index];
    if (quote !== '') {
      if (char === quote && !isMarkdownEscapedAt(rest, index)) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      openEnd = index;
      break;
    }
  }
  if (openEnd < 0) return null;
  const closeToken = `</h${level}>`;
  const closeLower = rest.toLowerCase();
  let closeStart = closeLower.indexOf(closeToken, openEnd + 1);
  if (closeStart < 0) return null;
  let tail = closeStart + closeToken.length;
  while (tail < rest.length && (rest[tail] === ' ' || rest[tail] === '\t')) tail += 1;
  if (rest[tail] === ':') tail += 1;
  while (tail < rest.length && (rest[tail] === ' ' || rest[tail] === '\t')) tail += 1;
  if (tail !== rest.length) return null;
  return {level, text: rest.slice(openEnd + 1, closeStart), kind: 'html'};
}

function readinessHeading(value) {
  return parseMarkdownReadinessHeading(value) ?? parseHtmlReadinessHeading(value);
}

function readinessHeadingSection(parsedHeading) {
  if (parsedHeading === null ||
      (parsedHeading.kind === 'markdown' && parsedHeading.level > 4)) {
    return null;
  }
  let end = parsedHeading.text.length;
  while (end > 0 && parsedHeading.text[end - 1] === '#') end -= 1;
  while (end > 0 &&
      (parsedHeading.text[end - 1] === ' ' || parsedHeading.text[end - 1] === '\t')) {
    end -= 1;
  }
  while (end > 0 && parsedHeading.text[end - 1] === ':') end -= 1;
  const key = normalizeIssueReadinessHeading(parsedHeading.text.slice(0, end)).toLowerCase();
  return READINESS_HEADING_MAP.get(key) ?? null;
}

function readinessInlineDelimiterLastLines(lines) {
  const lastLines = new Map();
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    for (let index = 0; index < line.length; index += 1) {
      if (line[index] !== '`' || isMarkdownEscapedAt(line, index)) continue;
      let end = index + 1;
      while (line[end] === '`') end += 1;
      lastLines.set(end - index, lineIndex);
      index = end - 1;
    }
  }
  return lastLines;
}

export function updateReadinessRawHtmlBlocks(value, stack) {
  let crossedBoundary = false;
  for (let pos = 0; pos < value.length; pos += 1) {
    if (value[pos] !== '<') continue;
    let nameStart = pos + 1;
    let closing = false;
    if (value[nameStart] === '/') {
      closing = true;
      nameStart += 1;
    }
    if (!/[A-Za-z]/.test(value[nameStart] ?? '')) continue;
    let nameEnd = nameStart + 1;
    while (/[A-Za-z0-9-]/.test(value[nameEnd] ?? '')) nameEnd += 1;
    const delimiter = value[nameEnd];
    if (delimiter !== undefined && delimiter !== '>' && delimiter !== '/' &&
        delimiter !== ' ' && delimiter !== '\t') continue;
    const name = value.slice(nameStart, nameEnd).toLowerCase();
    let quote = '';
    let end = nameEnd;
    for (; end < value.length; end += 1) {
      const char = value[end];
      if (quote !== '') {
        if (char === quote && !isMarkdownEscapedAt(value, end)) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
    }
    if (end >= value.length) break;
    if (READINESS_BLOCK_HTML_TAGS.has(name) &&
        !/^h[1-6]$/u.test(name) && !['br', 'hr'].includes(name)) {
      crossedBoundary = true;
      if (closing) {
        if (stack.at(-1) === name) stack.pop();
      } else if (!value.slice(nameEnd, end).trimEnd().endsWith('/')) {
        if (stack.length >= ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH) {
          stack.length = ISSUE_READINESS_MAX_HIDDEN_TAG_DEPTH + 1;
        } else {
          stack.push(name);
        }
      }
    }
    pos = end;
  }
  return crossedBoundary;
}

export function parseIssueReadinessSections(body) {
  const collected = {entryCriteria: [], exitCriteria: [], successMetrics: []};
  const found = {entryCriteria: false, exitCriteria: false, successMetrics: false};
  if (typeof body !== 'string' || body.length === 0) return found;
  const bodyLines = body.split(/\r?\n/);
  const lastInlineDelimiterLines = readinessInlineDelimiterLastLines(bodyLines);
  let activeSection = null;
  let activeLevel = 0;
  let fenceChar = '';
  let fenceLength = 0;
  let inComment = false;
  let hiddenTags = [];
  let pendingHiddenTag = '';
  let inlineCodeDelimiter = 0;
  const rawHtmlBlocks = [];
  for (let lineIndex = 0; lineIndex < bodyLines.length; lineIndex += 1) {
    const rawLine = bodyLines[lineIndex];
    if (fenceChar !== '') {
      if (readinessFence(rawLine, fenceChar, fenceLength) !== null) {
        fenceChar = '';
        fenceLength = 0;
      }
      continue;
    }

    const cleanMarkup = !inComment && hiddenTags.length === 0 && pendingHiddenTag === '';
    const indent = readinessIndentWidth(rawLine);
    if (indent >= 4) {
      inlineCodeDelimiter = 0;
      continue;
    }
    if (cleanMarkup && inlineCodeDelimiter === 0 &&
        (rawLine.trim().length === 0 || readinessHeading(rawLine) !== null)) {
      inlineCodeDelimiter = 0;
    }
    if (cleanMarkup && inlineCodeDelimiter === 0) {
      const opening = readinessFence(rawLine);
      if (opening !== null) {
        fenceChar = opening.char;
        fenceLength = opening.length;
        continue;
      }
    }

    const inlineAtLineStart = inlineCodeDelimiter;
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
    if (inlineAtLineStart === 0 && inlineCodeDelimiter > 0 &&
        (lastInlineDelimiterLines.get(inlineCodeDelimiter) ?? -1) <= lineIndex) {
      inlineCodeDelimiter = 0;
    }
    if (rawHtmlBlocks.length > 0) {
      updateReadinessRawHtmlBlocks(stripped.structuralLine, rawHtmlBlocks);
      inlineCodeDelimiter = 0;
      continue;
    }
    if (!inComment && hiddenTags.length === 0 && pendingHiddenTag === '') {
      const opening = readinessFence(stripped.structuralLine) ??
        readinessFence(stripped.line);
      if (opening !== null) {
        fenceChar = opening.char;
        fenceLength = opening.length;
        inlineCodeDelimiter = 0;
        continue;
      }
    }
    if (updateReadinessRawHtmlBlocks(stripped.structuralLine, rawHtmlBlocks)) {
      inlineCodeDelimiter = 0;
      continue;
    }
    const visibleMarkup = !inComment && hiddenTags.length === 0 && pendingHiddenTag === '';
    const structuralHeading = visibleMarkup
      ? readinessHeading(stripped.structuralLine)
      : null;
    const visibleHeading = visibleMarkup && inlineAtLineStart === 0 &&
        inlineCodeDelimiter === 0
      ? readinessHeading(stripped.line)
      : null;
    const structuralSection = readinessHeadingSection(structuralHeading);
    const visibleSection = readinessHeadingSection(visibleHeading);
    const parsedHeading = structuralSection !== null
      ? structuralHeading
      : visibleSection !== null
        ? visibleHeading
        : structuralHeading ?? visibleHeading;
    if (parsedHeading !== null) {
      const matched = structuralSection ?? visibleSection;
      if (matched !== null) {
        activeSection = matched;
        activeLevel = parsedHeading.level;
      } else if (activeSection !== null &&
          (parsedHeading.level >= 5 || parsedHeading.level <= activeLevel)) {
        activeSection = null;
        activeLevel = 0;
      }
      inlineCodeDelimiter = 0;
      continue;
    }
    if (activeSection !== null) collected[activeSection].push(stripped.line);
  }
  found.entryCriteria = hasSubstantiveIssueReadinessContent(collected.entryCriteria);
  found.exitCriteria = hasSubstantiveIssueReadinessContent(collected.exitCriteria);
  found.successMetrics = hasSubstantiveIssueReadinessContent(collected.successMetrics);
  return found;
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
