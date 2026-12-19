import {types} from 'node:util';
import {planReviewBatch} from './review-batch.mjs';

// Pure normalization only. A trusted adapter must establish completeness,
// chronological order, and reviewer identity before calling this function.
const sha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const text = (s, max = 100) => typeof s === 'string' && s.length > 0 && s.length <= max;
const validRepo = s => text(s, 140) && /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(s) &&
  !s.split('/').some(part => part === '.' || part === '..');
const data = (v, keys) => v !== null && typeof v === 'object' && !types.isProxy(v) && !Array.isArray(v) &&
  keys.every(k => Object.hasOwn(Object.getOwnPropertyDescriptor(v, k) ?? {}, 'value'));
const dense = a => !types.isProxy(a) && Array.isArray(a) && Object.getPrototypeOf(a) === Array.prototype &&
  Reflect.ownKeys(a).length === a.length + 1 &&
  Object.hasOwn(Object.getOwnPropertyDescriptor(a, 'length') ?? {}, 'value') &&
  Array.from({length:a.length}, (_,i) => Object.hasOwn(Object.getOwnPropertyDescriptor(a, i) ?? {}, 'value')).every(Boolean);
const invalid = () => ({ok:false, reviews:[], reason:'AMBIGUOUS_REVIEW_HISTORY'});
const copilot = r => ['copilot-pull-request-reviewer','copilot-pull-request-reviewer[bot]'].includes(r.toLowerCase());
const knownBot = reviewer =>
  /\[bot\]$/i.test(reviewer) ||
  /^(?:copilot-swe-agent|copilot-pull-request-reviewer|anthropic-code-agent|openai-code-agent|github-actions)$/i.test(reviewer);
const actorKey = (reviewer, isBot = false) => {
  const lower = reviewer.toLowerCase();
  if (lower.endsWith('[bot]')) return `bot:${lower.slice(0, -5)}`;
  return `${isBot || knownBot(reviewer) ? 'bot' : 'user'}:${lower}`;
};

export function hasConsistentReviewSequence(reviews) {
  if (!dense(reviews)) return false;
  let sequenceMode = null;
  let lastSequence = 0;
  const reviewerClassifications = new Map();
  for (const review of reviews) {
    if (!plainReviewEvidence(review)) return false;
    const loginDescriptor = Object.getOwnPropertyDescriptor(review, 'reviewerLogin') ??
      Object.getOwnPropertyDescriptor(review, 'reviewer');
    const botDescriptor = Object.getOwnPropertyDescriptor(review, 'reviewerIsBot');
    if (!loginDescriptor || !Object.hasOwn(loginDescriptor, 'value') ||
        typeof loginDescriptor.value !== 'string' ||
        !botDescriptor || !Object.hasOwn(botDescriptor, 'value') ||
        typeof botDescriptor.value !== 'boolean') return false;
    const reviewer = loginDescriptor.value.toLowerCase();
    const previousClassification = reviewerClassifications.get(reviewer);
    if (previousClassification !== undefined && previousClassification !== botDescriptor.value) return false;
    reviewerClassifications.set(reviewer, botDescriptor.value);
    const sequenceDescriptor = Object.getOwnPropertyDescriptor(review, 'sequence');
    const hasSequence = sequenceDescriptor !== undefined;
    if ((hasSequence && !Object.hasOwn(sequenceDescriptor, 'value')) ||
        (sequenceMode !== null && sequenceMode !== hasSequence) ||
        (hasSequence && (!Number.isSafeInteger(sequenceDescriptor.value) ||
          sequenceDescriptor.value <= lastSequence))) return false;
    sequenceMode = hasSequence;
    if (hasSequence) lastSequence = sequenceDescriptor.value;
  }
  return true;
}

/**
 * Verify that every protected path has exact-head, independent human approval
 * from its configured owner. The returned receipt contains only sanitized
 * review identity metadata and never establishes general review completeness.
 */
export function protectedPathOwnerApproval(input) {
  const closed = (reason, partial = {}) => ({
    ok: false,
    reason,
    receipt: {
      headSha: partial.head ?? null,
      protectedPaths: partial.protectedPaths ?? [],
      requiredOwners: partial.requiredOwners ?? [],
      reviewBindings: partial.reviewBindings ?? []
    }
  });
  if (!isPlainProtectedInput(input)) return closed('AMBIGUOUS_REVIEW_HISTORY');
  const {head, protectedPaths, reviews, author, agent = null, owners = null, reviewers = null} = input;
  if (protectedPaths.length === 0) {
    return {
      ok: true,
      reason: 'NO_PROTECTED_PATHS',
      receipt: {headSha: head, protectedPaths: [], requiredOwners: [], reviewBindings: []}
    };
  }
  const authorKey = actorKey(author);
  const agentKey = typeof agent === 'string' ? actorKey(agent) : null;
  const allowlist = reviewers === null ? null : new Set(reviewers.map(r => actorKey(r)));
  const latest = new Map();
  const exactComments = [];
  const reviewIds = new Set();
  const reviewerClassifications = new Map();
  if (!hasConsistentReviewSequence(reviews)) {
    return closed('AMBIGUOUS_REVIEW_HISTORY', {head, protectedPaths});
  }
  for (const review of reviews) {
    if (!plainReviewEvidence(review)) return closed('AMBIGUOUS_REVIEW_HISTORY', {head, protectedPaths});
    const reviewId = review.id;
    const reviewerLogin = review.reviewerLogin ?? review.reviewer;
    const reviewerIsBot = review.reviewerIsBot;
    const commitOid = review.commitOid !== undefined ? review.commitOid : review.head;
    if (
        !Number.isSafeInteger(reviewId) || reviewId <= 0 || reviewIds.has(reviewId) ||
        typeof reviewerLogin !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,79}$/.test(reviewerLogin) ||
        typeof reviewerIsBot !== 'boolean' ||
        !['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED', 'PENDING'].includes(review.state) ||
        (commitOid !== null && !sha(commitOid))) {
      return closed('AMBIGUOUS_REVIEW_HISTORY', {head, protectedPaths});
    }
    reviewIds.add(reviewId);
    const reviewerKey = reviewerLogin.toLowerCase();
    const previousClassification = reviewerClassifications.get(reviewerKey);
    if (previousClassification !== undefined && previousClassification !== reviewerIsBot) {
      return closed('AMBIGUOUS_REVIEW_HISTORY', {head, protectedPaths});
    }
    reviewerClassifications.set(reviewerKey, reviewerIsBot);
    if (review.state === 'COMMENTED') {
      if (commitOid === head) exactComments.push({id: reviewId, reviewerLogin, reviewerIsBot, state: review.state, commitOid});
      continue;
    }
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    const key = actorKey(reviewerLogin, reviewerIsBot);
    latest.set(key, {id: reviewId, reviewerLogin, reviewerIsBot, state: review.state, commitOid});
  }

  const binding = review => ({
    reviewId: review.id,
    reviewer: review.reviewerLogin,
    reviewerIsBot: review.reviewerIsBot === true || knownBot(review.reviewerLogin),
    state: review.state,
    reviewedHeadSha: review.commitOid,
    independent: actorKey(review.reviewerLogin, review.reviewerIsBot) !== authorKey &&
      actorKey(review.reviewerLogin, review.reviewerIsBot) !== agentKey,
    owner: null,
    allowlisted: allowlist === null || allowlist.has(actorKey(review.reviewerLogin, review.reviewerIsBot))
  });
  const reviewBindings = [...exactComments.map(binding), ...[...latest.values()].map(binding)];
  const eligible = reviewBindings.filter(binding =>
    binding.state === 'APPROVED' &&
    binding.reviewedHeadSha === head &&
    binding.independent &&
    !binding.reviewerIsBot &&
    binding.allowlisted);
  const requiredOwners = [];
  let allOwnersApproved = true;
  for (const path of protectedPaths) {
    const matches = owners === null
      ? []
      : owners.filter(owner => {
        const prefix = owner.prefix.toLowerCase().replace(/\/+$/, '');
        return path.toLowerCase() === prefix || path.toLowerCase().startsWith(`${prefix}/`);
      });
    const ownerNames = owners === null ? [] : [...new Set(matches.map(match => match.owner.toLowerCase()))];
    requiredOwners.push({path, owners: ownerNames});
    const ownerBindings = eligible.filter(binding =>
      owners === null || ownerNames.includes(binding.reviewer.toLowerCase()));
    if (ownerBindings.length === 0) {
      allOwnersApproved = false;
      continue;
    }
    for (const binding of ownerBindings) {
      binding.owner = binding.reviewer;
    }
  }
  if (!allOwnersApproved) {
    return {
      ok: false,
      reason: 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL',
      receipt: {headSha: head, protectedPaths: [...protectedPaths], requiredOwners, reviewBindings}
    };
  }
  return {
    ok: true,
    reason: 'PROTECTED_OWNER_APPROVAL_VERIFIED',
    receipt: {headSha: head, protectedPaths: [...protectedPaths], requiredOwners, reviewBindings}
  };
}

function plainOwnData(value, keys) {
  return value !== null && typeof value === 'object' && !types.isProxy(value) &&
    !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype &&
    keys.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
}

function plainReviewEvidence(value) {
  if (value === null || typeof value !== 'object' || types.isProxy(value) ||
      Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const allowed = new Set([
    'id', 'sequence', 'reviewerLogin', 'reviewer', 'reviewerIsBot',
    'state', 'commitOid', 'head', 'body', 'summaryDisposition', 'summaryFindings'
  ]);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !allowed.has(key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'))) return false;
  const identityFields = ['reviewerLogin', 'reviewer'].filter(key =>
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
  const headFields = ['commitOid', 'head'].filter(key =>
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
  return identityFields.length === 1 && headFields.length === 1 &&
    ['id', 'state'].every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
}

function isPlainProtectedInput(input) {
  if (!plainContainer(input) || !plainOwnData(input, ['head', 'protectedPaths', 'reviews', 'author']) ||
      !sha(input.head) ||
      !dense(input.protectedPaths) || input.protectedPaths.some(path => typeof path !== 'string' || path.length === 0) ||
      !dense(input.reviews) || !text(input.author)) return false;
  if (input.agent !== undefined && input.agent !== null && !text(input.agent)) return false;
  if (input.reviewers !== undefined && input.reviewers !== null &&
      (!dense(input.reviewers) || input.reviewers.some(reviewer => !text(reviewer)))) return false;
  if (input.owners !== undefined && input.owners !== null &&
      (!dense(input.owners) || input.owners.some(owner =>
        !plainContainer(owner) || !plainOwnData(owner, ['prefix', 'owner']) ||
        !text(owner.prefix, 512) || !text(owner.owner)))) return false;
  return true;
}

const plainContainer = value => value !== null && typeof value === 'object' &&
  !types.isProxy(value) && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).every(key => typeof key === 'string' &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));

export function normalizeReviewHistory(head, history, repository) {
  const factory = typeof repository === 'string' && repository.toLowerCase() === 'jamula/softwarefactory';
  if (!sha(head) || !dense(history)) return invalid();
  const byReviewer = new Map();
  let lastSequence = 0;
  for (const entry of history) {
    if (!data(entry, ['sequence', 'reviewer', 'head', 'state']) ||
        !Number.isSafeInteger(entry.sequence) || entry.sequence <= lastSequence ||
        typeof entry.reviewer !== 'string' || (!/^[a-z0-9][a-z0-9-]*$/i.test(entry.reviewer) && !(factory && copilot(entry.reviewer))) ||
        !sha(entry.head) ||
        !['APPROVED','CHANGES_REQUESTED','COMMENTED','DISMISSED'].includes(entry.state)) return invalid();
    lastSequence = entry.sequence;
    const reviewer = entry.reviewer.toLowerCase();
    // Only a factory-scoped, trusted Copilot review comment is a candidate.
    // Preserve blocking reviews; a comment cannot overturn them.
    if (entry.state === 'COMMENTED') {
      if (!factory || !copilot(reviewer)) continue;
      const previous = byReviewer.get(reviewer);
      if (previous && ['CHANGES_REQUESTED','DISMISSED'].includes(previous.state)) continue;
      const hasDisposition = Object.hasOwn(Object.getOwnPropertyDescriptor(entry, 'summaryDisposition') ?? {}, 'value');
      const rawDisposition = hasDisposition ? entry.summaryDisposition : undefined;
      if (previous?.state === 'APPROVED' && (entry.head !== head || rawDisposition === 'clear')) continue;
      if (entry.head !== head) {
        if (previous?.state !== 'COMMENTED' || previous.summaryDisposition === 'clear') byReviewer.delete(reviewer);
        continue;
      }
      // Only an explicitly normalized favorable summary qualifies; missing or
      // contradictory summary evidence cannot become approval.
      const summaryDisposition = ['clear','actionable','uncertain'].includes(rawDisposition) ? rawDisposition : 'uncertain';
      byReviewer.set(reviewer,{reviewer,head:entry.head,state:'COMMENTED',summaryDisposition});
      continue;
    }
    // A stale approval cannot supersede an outstanding objection or qualify.
    if (entry.state === 'APPROVED' && entry.head !== head) {
      const previous = byReviewer.get(reviewer);
      if (previous?.state === 'APPROVED' || (previous?.state === 'COMMENTED' && previous.summaryDisposition === 'clear')) byReviewer.delete(reviewer);
      continue;
    }
    byReviewer.set(reviewer,{reviewer,head:entry.head,state:entry.state});
  }
  return {ok:true,reviews:[...byReviewer.values()],reason:'NORMALIZED_ONLY'};
}

const unverifiedCandidateReview = (reason = 'REVIEW_UNVERIFIED') =>
  ({ok: false, reason, reviewHistory: [], normalizedReviews: [], platformReview: null, batch: null, independentFavorable: false});

function optionalOwnData(target, key) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined) return {present: false, valid: !(key in target), value: undefined};
  if (!Object.hasOwn(descriptor, 'value')) return {present: true, valid: false, value: undefined};
  return {present: true, valid: true, value: descriptor.value};
}

export function buildCandidateReviewEvidence(head, history, options) {
  if (!sha(head) || !dense(history) || history.length > 250 || !data(options, ['reviewers', 'author', 'agent']) ||
      Object.getPrototypeOf(options) !== Object.prototype ||
      !text(options.author) || !text(options.agent) || !dense(options.reviewers) ||
      options.reviewers.length === 0 || options.reviewers.length > 64 || !options.reviewers.every(r => text(r)))
    return unverifiedCandidateReview();
  const repoProp = optionalOwnData(options, 'repository');
  if (!repoProp.valid) return unverifiedCandidateReview();
  const repository = repoProp.present ? repoProp.value : 'Jamula/SoftwareFactory';
  if (!validRepo(repository)) return unverifiedCandidateReview();
  const inlineProp = optionalOwnData(options, 'inlineFindings');
  if (!inlineProp.valid) return unverifiedCandidateReview();
  const inlineFindings = inlineProp.present ? inlineProp.value : [];
  if (!dense(inlineFindings) || inlineFindings.length > 256 ||
      inlineFindings.some(f => !data(f, ['id', 'state', 'source']) || f.source !== 'inline'))
    return unverifiedCandidateReview();

  const isFactory = repository.toLowerCase() === 'jamula/softwarefactory';
  const botLogin = s => typeof s === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*\[bot\]$/i.test(s);
  const approvalInput = [];
  const latestCopilotSummary = new Map();
  let lastObservedSequence = 0;
  const reviewIds = new Set();
  for (const entry of history) {
    if (!data(entry, ['sequence', 'reviewer', 'head', 'state']) ||
        Object.getPrototypeOf(entry) !== Object.prototype ||
        !Number.isSafeInteger(entry.sequence) || entry.sequence <= lastObservedSequence ||
        !sha(entry.head)) return unverifiedCandidateReview();
    const idProp = optionalOwnData(entry, 'id');
    const botProp = optionalOwnData(entry, 'reviewerIsBot');
    if (!idProp.valid || !botProp.valid ||
        (idProp.present && (!isPositiveReviewId(idProp.value) || reviewIds.has(idProp.value))) ||
        (botProp.present && typeof botProp.value !== 'boolean')) {
      return unverifiedCandidateReview();
    }
    if (idProp.present) reviewIds.add(idProp.value);
    if (entry.state === 'PENDING') return unverifiedCandidateReview('REVIEW_PENDING');
    lastObservedSequence = entry.sequence;
    const dispProp = optionalOwnData(entry, 'summaryDisposition');
    const summaryProp = optionalOwnData(entry, 'summaryFindings');
    if (!dispProp.valid || !summaryProp.valid) return unverifiedCandidateReview();
    const item = {sequence: entry.sequence, reviewer: entry.reviewer, head: entry.head, state: entry.state};
    if (dispProp.present && dispProp.value !== undefined) {
      if (!['clear', 'actionable', 'uncertain'].includes(dispProp.value)) return unverifiedCandidateReview();
      item.summaryDisposition = dispProp.value;
    }
    if (idProp.present) item.id = idProp.value;
    if (botProp.present) item.reviewerIsBot = botProp.value;
    const isCopilotEntry = typeof entry.reviewer === 'string' && copilot(entry.reviewer);
    if (isCopilotEntry) {
      const reviewerKey = entry.reviewer.toLowerCase();
      if (entry.state === 'COMMENTED') {
        if (entry.head === head) {
          const summaryFindings = summaryProp.present ? summaryProp.value : [];
          if (!dense(summaryFindings) || summaryFindings.length > 64 ||
              summaryFindings.some(f => !data(f, ['id', 'state', 'source']) || f.source !== 'summary'))
            return unverifiedCandidateReview();
          const disposition = ['clear', 'actionable', 'uncertain'].includes(item.summaryDisposition)
            ? item.summaryDisposition : 'uncertain';
          latestCopilotSummary.set(reviewerKey, {
            disposition,
            findings: summaryFindings.map(f => ({id: f.id, state: f.state, source: f.source}))
          });
        } else if (latestCopilotSummary.get(reviewerKey)?.disposition === 'clear') {
          latestCopilotSummary.delete(reviewerKey);
        }
      } else if (entry.head === head && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(entry.state)) {
        latestCopilotSummary.delete(reviewerKey);
      }
    }
    // Informational [bot] COMMENTED entries (non-Copilot bots, or Copilot on non-factory repos)
    // cannot satisfy approval gates, while Copilot summary findings and inline findings still apply.
    if (entry.state === 'COMMENTED' && botLogin(entry.reviewer) && (!isFactory || !isCopilotEntry)) {
      continue;
    }
    approvalInput.push(item);
  }

  const normalized = normalizeReviewHistory(head, approvalInput, repository);
  if (!normalized.ok) return unverifiedCandidateReview();

  const findings = inlineFindings.map(f => ({id: f.id, state: f.state, source: f.source}));
  let observedSummaryDisposition = null;
  for (const summary of latestCopilotSummary.values()) {
    findings.push(...summary.findings);
    if (summary.disposition === 'actionable') observedSummaryDisposition = 'actionable';
    else if (summary.disposition === 'uncertain' && observedSummaryDisposition !== 'actionable') {
      observedSummaryDisposition = 'uncertain';
    } else if (observedSummaryDisposition === null) {
      observedSummaryDisposition = summary.disposition;
    }
  }
  if (findings.length > 256) return unverifiedCandidateReview();

  const allowlisted = new Set(options.reviewers.map(r => r.toLowerCase()));
  const excluded = new Set([options.author.toLowerCase(), options.agent.toLowerCase()]);
  const hasObjection = normalized.reviews.some(r => r.state === 'CHANGES_REQUESTED' || r.state === 'DISMISSED');
  const nonClearComment = normalized.reviews.some(r => r.state === 'COMMENTED' && r.summaryDisposition !== 'clear') ||
    (observedSummaryDisposition !== null && observedSummaryDisposition !== 'clear');
  const independentCleared = !hasObjection && !nonClearComment && normalized.reviews.some(r =>
    r.head === head && allowlisted.has(r.reviewer) && !excluded.has(r.reviewer) &&
    (r.state === 'APPROVED' || (isFactory && copilot(r.reviewer) && r.state === 'COMMENTED' && r.summaryDisposition === 'clear')));
  const commentReview = normalized.reviews.find(r => r.head === head && r.state === 'COMMENTED');
  let summaryDisposition = 'uncertain';
  if (findings.some(f => f.state === 'actionable') ||
      commentReview?.summaryDisposition === 'actionable' ||
      observedSummaryDisposition === 'actionable') {
    summaryDisposition = 'actionable';
  } else if (observedSummaryDisposition === 'uncertain' || commentReview?.summaryDisposition === 'uncertain') {
    summaryDisposition = 'uncertain';
  } else if (commentReview) {
    summaryDisposition = commentReview.summaryDisposition;
  } else if (independentCleared) {
    summaryDisposition = 'clear';
  }

  const independentPresent = !hasObjection && (independentCleared ||
    normalized.reviews.some(r => r.head === head && r.state === 'APPROVED' &&
      allowlisted.has(r.reviewer) && !excluded.has(r.reviewer)) ||
    (commentReview !== undefined && allowlisted.has(commentReview.reviewer) && !excluded.has(commentReview.reviewer)));
  const platformReview = {head, complete: true, independent: independentPresent, summaryDisposition, findings};
  const batch = planReviewBatch(head, platformReview);
  if (batch.reason === 'FINDINGS_UNKNOWN' || batch.reason === 'CONFLICTING_FINDINGS') return unverifiedCandidateReview();
  return {
    ok: true,
    reason: 'NORMALIZED_ONLY',
    reviewHistory: approvalInput,
    normalizedReviews: normalized.reviews,
    platformReview,
    batch,
    independentFavorable: independentCleared && batch.state === 'no-repair'
  };
}

const isPositiveReviewId = value => Number.isSafeInteger(value) && value > 0;
