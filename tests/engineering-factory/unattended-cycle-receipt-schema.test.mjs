import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const schema = JSON.parse(readFileSync(new URL('docs/evidence/unattended-cycle-receipt.schema.json', root), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('docs/evidence/m01-19-cycle-receipts.json', root), 'utf8'));
const cycleSchema = {
  $schema: schema.$schema,
  $defs: schema.$defs,
  $ref: '#/$defs/cycle'
};
const head = '1'.repeat(40);
const mainHead = '2'.repeat(40);
const queueHead = '3'.repeat(40);
const digest = '4'.repeat(64);
const zeroDigest = '0'.repeat(64);

const sourceReference = (kind, immutableId, suffix) => ({
  kind,
  immutableUrl: `https://api.github.com/repos/Jamula/SoftwareFactory/${suffix}`,
  immutableId,
  sha256: digest
});

function schemaErrors(value, constraint, rootSchema = schema) {
  if (constraint === true) return [];
  if (constraint === false) return ['disallowed value'];
  if (constraint === null || typeof constraint !== 'object') return ['invalid schema'];
  if (constraint.$ref !== undefined) {
    const path = constraint.$ref.replace(/^#\//, '').split('/');
    const target = path.reduce((current, key) => current?.[key], rootSchema);
    return target === undefined ? ['unresolved schema reference'] : schemaErrors(value, target, rootSchema);
  }

  const errors = [];
  const combine = (candidate, childSchema) => {
    if (childSchema === undefined) return;
    errors.push(...schemaErrors(value, childSchema, rootSchema));
  };
  for (const child of constraint.allOf ?? []) combine(value, child);
  if (constraint.anyOf !== undefined && !constraint.anyOf.some(child =>
    schemaErrors(value, child, rootSchema).length === 0)) {
    errors.push('no anyOf branch matched');
  }
  if (constraint.not !== undefined && schemaErrors(value, constraint.not, rootSchema).length === 0) {
    errors.push('excluded value matched');
  }
  if (constraint.if !== undefined) {
    const branch = schemaErrors(value, constraint.if, rootSchema).length === 0
      ? constraint.then
      : constraint.else;
    combine(value, branch);
  }

  if (Object.hasOwn(constraint, 'const') && value !== constraint.const) {
    errors.push('const mismatch');
  }
  if (constraint.enum !== undefined && !constraint.enum.includes(value)) {
    errors.push('enum mismatch');
  }

  const type = Array.isArray(value) ? 'array' :
    value === null ? 'null' :
      typeof value === 'number' && Number.isInteger(value) ? 'integer' :
        typeof value;
  if (constraint.type !== undefined &&
      !(type === constraint.type || constraint.type === 'number' && typeof value === 'number' && Number.isFinite(value))) {
    errors.push('type mismatch');
  }
  if (typeof value === 'number') {
    if (constraint.minimum !== undefined && value < constraint.minimum) errors.push('below minimum');
    if (constraint.maximum !== undefined && value > constraint.maximum) errors.push('above maximum');
  }
  if (typeof value === 'string') {
    if (constraint.minLength !== undefined && value.length < constraint.minLength) errors.push('string too short');
    if (constraint.maxLength !== undefined && value.length > constraint.maxLength) errors.push('string too long');
    if (constraint.pattern !== undefined && !new RegExp(constraint.pattern, 'u').test(value)) {
      errors.push('pattern mismatch');
    }
    if (constraint.format === 'uri') {
      try {
        const url = new URL(value);
        if (!url.protocol) errors.push('URI mismatch');
      } catch {
        errors.push('URI mismatch');
      }
    }
  }
  if (Array.isArray(value)) {
    if (constraint.minItems !== undefined && value.length < constraint.minItems) errors.push('array too short');
    if (constraint.maxItems !== undefined && value.length > constraint.maxItems) errors.push('array too long');
    if (constraint.uniqueItems === true &&
        new Set(value.map(item => JSON.stringify(item))).size !== value.length) {
      errors.push('duplicate array item');
    }
    if (constraint.prefixItems !== undefined) {
      constraint.prefixItems.forEach((child, index) => {
        if (index < value.length) errors.push(...schemaErrors(value[index], child, rootSchema));
      });
    }
    const afterPrefix = constraint.prefixItems?.length ?? 0;
    value.slice(afterPrefix).forEach(item => {
      if (constraint.items !== undefined) errors.push(...schemaErrors(item, constraint.items, rootSchema));
      else if (constraint.prefixItems !== undefined && afterPrefix < value.length) {
        errors.push('missing items schema');
      }
    });
    if (constraint.contains !== undefined) {
      const matchCount = value.filter(item =>
        schemaErrors(item, constraint.contains, rootSchema).length === 0).length;
      const minimum = constraint.minContains ?? 1;
      if (matchCount < minimum) errors.push('contains mismatch');
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of constraint.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`missing ${key}`);
    }
    for (const [key, child] of Object.entries(constraint.properties ?? {})) {
      if (Object.hasOwn(value, key)) errors.push(...schemaErrors(value[key], child, rootSchema));
    }
    if (constraint.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(constraint.properties ?? {}, key)) errors.push(`unexpected ${key}`);
      }
    }
  }
  return errors;
}

function validCycle() {
  const summary = 'Clear exact-head Copilot review';
  return {
    cycleOrdinal: 1,
    receiptId: 'cycle-1',
    status: 'COMPLETE',
    accepted: true,
    source: 'github-hosted',
    agentLogin: 'copilot-swe-agent[bot]',
    repository: 'Jamula/SoftwareFactory',
    repositoryId: 1471342715,
    issueNumber: 101,
    pullRequestNumber: 201,
    headSha: head,
    reviewedHeadSha: head,
    issue: 101,
    pr: 201,
    head,
    reviewedHead: head,
    cloudAgentRunId: 301,
    cloudAgentJobId: 302,
    requiredCheckRunIds: [401],
    requiredCheckReceiptIds: ['checks-receipt-1'],
    independentReviewId: 501,
    independentReviewerIdentity: 'copilot-pull-request-reviewer[bot]',
    independentReviewerIsBot: true,
    independentReviewerIdentityProviderVerified: true,
    independentReviewDisposition: 'COMMENTED',
    independentReviewSummary: summary,
    independentReviewSummaryDisposition: 'clear',
    independentReviewUnresolvedSummaryFindings: 0,
    independentReviewBlockingReviewCount: 0,
    independentReviewReceiptId: 'review-receipt-501',
    independentReviewHistoryComplete: true,
    independentReviewHistoryReceiptId: 'review-history-1',
    independentReviewHistory: [
      {
        sequence: 1,
        reviewId: 500,
        reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        reviewedHeadSha: head,
        state: 'APPROVED',
        occurredAt: 100,
        summary: 'Earlier approved review',
        summaryDisposition: 'not_applicable',
        unresolvedSummaryFindings: 0,
        blockingReviewCount: 0
      },
      {
        sequence: 2,
        reviewId: 500,
        reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        reviewedHeadSha: head,
        state: 'DISMISSED',
        occurredAt: 150,
        summary: 'Dismissed by provider metadata',
        summaryDisposition: 'not_applicable',
        unresolvedSummaryFindings: 0,
        blockingReviewCount: 1
      },
      {
        sequence: 3,
        reviewId: 501,
        reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        reviewedHeadSha: head,
        state: 'COMMENTED',
        occurredAt: 200,
        summary,
        summaryDisposition: 'clear',
        unresolvedSummaryFindings: 0,
        blockingReviewCount: 0
      }
    ],
    independentReviewDismissalHistoryComplete: true,
    independentReviewDismissalHistoryReceiptId: 'review-dismissals-1',
    independentReviewDismissalHistory: [{
      reviewId: 500,
      dismissedAt: 150,
      dismissedByIdentity: 'maintainer',
      reason: 'Superseded by a fresh exact-head review'
    }],
    reviewIndependent: true,
    laptopOfflineVerified: true,
    laptopOfflineReceiptId: 'offline-receipt-1',
    laptopOfflineInterval: {
      actuallyOffline: true,
      offlineStartedAt: 50,
      offlineEndedAt: 650,
      executionSource: 'github-hosted',
      producerType: 'copilot-cloud-agent',
      producerIdentityProviderVerified: true,
      producerRunId: 301,
      producerJobId: 302,
      receiptId: 'offline-receipt-1',
      sourceReferenceReceiptId: 'offline-receipt-1'
    },
    checksPassed: true,
    securityClear: true,
    threadsResolved: true,
    changedFiles: ['docs/evidence/example.json'],
    changedFilesReceiptId: 'changed-files-receipt-1',
    coverageReports: [{
      component: 'synthetic-component',
      head,
      lines: 98,
      lineTotal: 100,
      branches: 95,
      branchTotal: 100,
      lineCoveragePercent: 98,
      branchCoveragePercent: 95,
      lineThresholdPercent: 98,
      branchThresholdPercent: 95
    }],
    expectedComponents: ['synthetic-component'],
    expectedComponentsReceiptId: 'component-inventory-1',
    coverageReceiptId: 'coverage-receipt-1',
    squashQueueMerged: true,
    queueAdmissionHistoryComplete: true,
    queueAdmissions: [{
      admissionOrdinal: 1,
      admissionKind: 'INITIAL',
      headSha: head,
      mergeQueueEntryId: 'queue-entry-1',
      admittedAt: 300,
      independentReviewId: 501,
      independentReviewSequence: 3,
      reviewClearAt: 200,
      requiredChecksSucceededAt: 250,
      reviewClearBeforeAdmission: true,
      checksSucceededBeforeAdmission: true,
      independentReviewReceiptId: 'review-receipt-501',
      requiredCheckReceiptIds: ['checks-receipt-1'],
      sourceReferenceReceiptId: 'queue-admission-1'
    }],
    mergeQueueEntryId: 'queue-entry-1',
    mergeGroupSha: queueHead,
    mergeCommitSha: mainHead,
    mainVerified: true,
    mainHealthVerifiedAt: 600,
    verifiedMainSha: mainHead,
    verifiedMainHealthReceipt: 'main-health-1',
    claimReceiptId: 'claim-1',
    recoveryReceiptId: null,
    restartOrStop: {
      exercised: false,
      operationType: 'NOT_EXERCISED',
      outcome: 'NOT_EXERCISED',
      operationId: null,
      receiptId: null,
      duplicateWorkerCount: 0
    },
    ownerGoReceiptId: 'owner-go-1',
    capacityReceiptId: 'capacity-1',
    costVerified: true,
    billingReceiptId: 'billing-1',
    zeroOverageHardStopReceiptId: 'hard-stop-1',
    acceptanceVerified: true,
    humanInterventions: 0,
    incrementalBilledUsdCents: 0,
    unauthorizedWrites: 0,
    duplicateDispatches: 0,
    gateBypasses: 0,
    productionDeploys: 0,
    sourceReferences: [
      sourceReference('issue', 'issue-101', 'issues/101'),
      sourceReference('pull-request', 'pr-201', 'pulls/201'),
      sourceReference('review', 'review-receipt-501', 'pulls/201/reviews/501'),
      sourceReference('review-history', 'review-history-1', 'pulls/201/reviews'),
      sourceReference('review-dismissal-history', 'review-dismissals-1', 'issues/201/timeline'),
      sourceReference('checks', 'checks-receipt-1', 'commits/' + head + '/check-runs'),
      sourceReference('laptop-offline-receipt', 'offline-receipt-1', 'actions/runs/301'),
      sourceReference('queue-admission', 'queue-admission-1', 'issues/201/timeline')
    ],
    receiptSha256: digest,
    predecessorReceiptSha256: zeroDigest,
    startedAt: 100,
    mergedAt: 500,
    reviewFix: true,
    parallelCandidate: true
  };
}

function schemaValid(valueSchema, value) {
  return schemaErrors(value, valueSchema, valueSchema === schema ? schema : valueSchema).length === 0;
}

function receiptInvariantErrors(receipt) {
  const errors = [];
  const sources = new Map(receipt.sourceReferences.map(reference => [reference.immutableId, reference]));
  const matchesSource = (receiptId, kind) =>
    sources.get(receiptId)?.kind === kind;
  const reviewBySequence = new Map(receipt.independentReviewHistory.map(entry => [entry.sequence, entry]));
  const addOnce = error => {
    if (!errors.includes(error)) errors.push(error);
  };
  const isCopilot = identity =>
    ['copilot-pull-request-reviewer', 'copilot-pull-request-reviewer[bot]']
      .includes(identity.toLowerCase());
  const latestByReviewerAt = cutoff => {
    const decisions = new Map();
    const summaries = new Map();
    for (const entry of receipt.independentReviewHistory) {
      if (entry.occurredAt > cutoff) continue;
      const reviewer = entry.reviewerIdentity.toLowerCase();
      if (entry.state === 'COMMENTED') {
        if (isCopilot(reviewer)) summaries.set(reviewer, entry);
        continue;
      }
      decisions.set(reviewer, entry);
    }
    return {decisions, summaries};
  };
  const reviewClearAt = (admission, cited) => {
    const {decisions, summaries} = latestByReviewerAt(admission.admittedAt);
    for (const decision of decisions.values()) {
      if (['CHANGES_REQUESTED', 'PENDING'].includes(decision.state)) return false;
    }
    for (const summary of summaries.values()) {
      if (summary.reviewedHeadSha !== admission.headSha ||
          summary.summaryDisposition !== 'clear' ||
          summary.unresolvedSummaryFindings !== 0 ||
          summary.blockingReviewCount !== 0) return false;
    }
    if (cited.reviewedHeadSha !== admission.headSha ||
        cited.unresolvedSummaryFindings !== 0 ||
        cited.blockingReviewCount !== 0) return false;
    if (cited.state === 'APPROVED') {
      const decision = decisions.get(cited.reviewerIdentity.toLowerCase());
      if (decision !== cited) return false;
    } else if (cited.state === 'COMMENTED') {
      if (!isCopilot(cited.reviewerIdentity) || !cited.reviewerIsBot ||
          cited.summaryDisposition !== 'clear' ||
          summaries.get(cited.reviewerIdentity.toLowerCase()) !== cited) return false;
    } else {
      return false;
    }
    return true;
  };

  let previousSequence = 0;
  let previousOccurredAt = 0;
  for (const [index, entry] of receipt.independentReviewHistory.entries()) {
    if (entry.sequence !== index + 1 || entry.sequence <= previousSequence) {
      addOnce('review sequence is not complete and ordered');
    }
    if (entry.occurredAt < previousOccurredAt) {
      addOnce('review timestamps do not follow sequence order');
    }
    previousSequence = entry.sequence;
    previousOccurredAt = entry.occurredAt;
  }

  if (!matchesSource(receipt.laptopOfflineReceiptId, 'laptop-offline-receipt')) {
    errors.push('laptop offline receipt source reference mismatch');
  }
  if (receipt.laptopOfflineInterval.receiptId !== receipt.laptopOfflineReceiptId ||
      receipt.laptopOfflineInterval.sourceReferenceReceiptId !== receipt.laptopOfflineReceiptId ||
  receipt.laptopOfflineInterval.executionSource !== 'github-hosted' ||
  receipt.laptopOfflineInterval.producerIdentityProviderVerified !== true ||
  receipt.laptopOfflineInterval.producerRunId !== receipt.cloudAgentRunId ||
  receipt.laptopOfflineInterval.producerJobId !== receipt.cloudAgentJobId ||
      receipt.laptopOfflineInterval.offlineStartedAt > receipt.startedAt ||
  receipt.laptopOfflineInterval.offlineEndedAt < receipt.mainHealthVerifiedAt ||
  receipt.mainHealthVerifiedAt < receipt.mergedAt) {
    addOnce('laptop offline hosted provenance does not cover the complete cycle');
  }
  if (!matchesSource(receipt.independentReviewHistoryReceiptId, 'review-history') ||
      !matchesSource(receipt.independentReviewDismissalHistoryReceiptId, 'review-dismissal-history')) {
    errors.push('review history source reference mismatch');
  }

  const dismissedHistoryEntries = receipt.independentReviewHistory.filter(
    entry => entry.state === 'DISMISSED'
  );
  for (const entry of dismissedHistoryEntries) {
    const dismissalMatches = receipt.independentReviewDismissalHistory.filter(item =>
      item.reviewId === entry.reviewId && item.dismissedAt === entry.occurredAt);
    if (dismissalMatches.length !== 1) addOnce('dismissal history mismatch');
  }
  for (const dismissal of receipt.independentReviewDismissalHistory) {
    const entryMatches = dismissedHistoryEntries.filter(entry =>
      entry.reviewId === dismissal.reviewId && entry.occurredAt === dismissal.dismissedAt);
    if (entryMatches.length !== 1) {
      addOnce('dismissal history mismatch');
    }
  }

  receipt.queueAdmissions.forEach((admission, index) => {
    const cited = reviewBySequence.get(admission.independentReviewSequence);
    if (admission.admissionOrdinal !== index + 1 ||
        admission.admissionKind !== (index === 0 ? 'INITIAL' : 'REENTRY') ||
        admission.headSha !== receipt.headSha ||
        admission.reviewClearAt >= admission.admittedAt ||
        admission.requiredChecksSucceededAt >= admission.admittedAt ||
        admission.admittedAt > receipt.mergedAt ||
        cited === undefined ||
        cited.reviewId !== admission.independentReviewId ||
        admission.reviewClearAt < cited.occurredAt ||
        !reviewClearAt(admission, cited) ||
        !matchesSource(admission.independentReviewReceiptId, 'review') ||
        admission.requiredCheckReceiptIds.some(receiptId => !matchesSource(receiptId, 'checks')) ||
        !matchesSource(admission.sourceReferenceReceiptId, 'queue-admission')) {
      addOnce('queue admission lacks preceding clear exact-head evidence');
    }
  });
  if (receipt.queueAdmissions.at(-1)?.mergeQueueEntryId !== receipt.mergeQueueEntryId) {
    errors.push('final merge queue entry mismatch');
  }
  const finalAdmission = receipt.queueAdmissions.at(-1);
  const finalReview = reviewBySequence.get(finalAdmission?.independentReviewSequence);
  if (finalAdmission === undefined || finalReview === undefined ||
      finalAdmission.independentReviewId !== receipt.independentReviewId ||
      finalAdmission.independentReviewReceiptId !== receipt.independentReviewReceiptId ||
      finalAdmission.independentReviewSequence !== receipt.independentReviewHistory
        .find(entry => entry.reviewId === receipt.independentReviewId)?.sequence ||
      finalReview.reviewerIdentity !== receipt.independentReviewerIdentity ||
      finalReview.reviewerIsBot !== receipt.independentReviewerIsBot ||
      finalReview.reviewedHeadSha !== receipt.reviewedHeadSha ||
      finalReview.state !== receipt.independentReviewDisposition ||
      finalReview.summary !== receipt.independentReviewSummary ||
      finalReview.summaryDisposition !== receipt.independentReviewSummaryDisposition ||
      finalReview.unresolvedSummaryFindings !== receipt.independentReviewUnresolvedSummaryFindings ||
      finalReview.blockingReviewCount !== receipt.independentReviewBlockingReviewCount) {
    errors.push('cited review is not the effective current-head review');
  }
  return errors;
}

function assertReceiptInvariants(receipt) {
  assert.deepEqual(receiptInvariantErrors(receipt), []);
}

test('blocked manifest remains unaccepted and the receipt schema accepts blocked evidence', () => {
  assert.equal(schemaValid(schema, manifest), true);
  assert.equal(manifest.status, 'BLOCKED');
  assert.equal(manifest.accepted, false);
  assert.deepEqual(manifest.cycles, []);
  assert.equal(manifest.scope.authorizesDispatch, false);
  assert.equal(manifest.scope.authorizesLiveActivation, false);
});

test('receipt schema and semantic invariants accept verified Copilot COMMENTED and human APPROVED cycles', () => {
  const commented = validCycle();
  assert.equal(schemaValid(cycleSchema, commented), true);
  assertReceiptInvariants(commented);

  const approved = validCycle();
  approved.independentReviewerIdentity = 'maintainer';
  approved.independentReviewerIsBot = false;
  approved.independentReviewDisposition = 'APPROVED';
  approved.independentReviewHistory = [{
    sequence: 1,
    reviewId: approved.independentReviewId,
    reviewerIdentity: approved.independentReviewerIdentity,
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'APPROVED',
    occurredAt: 200,
    summary: approved.independentReviewSummary,
    summaryDisposition: 'clear',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 0
  }];
  approved.independentReviewDismissalHistory = [];
  approved.queueAdmissions[0].independentReviewSequence = 1;
  assert.equal(schemaValid(cycleSchema, approved), true);
  assertReceiptInvariants(approved);
});

test('COMMENTED cycles require provider-verified bot identity rather than a login match', () => {
  const spoofed = validCycle();
  spoofed.independentReviewerIsBot = false;
  assert.equal(schemaValid(cycleSchema, spoofed), false);

  const unverified = validCycle();
  unverified.independentReviewerIdentityProviderVerified = false;
  assert.equal(schemaValid(cycleSchema, unverified), false);
});

test('offline proof requires a matching immutable reference and an actual cycle-covering offline interval', () => {
  const mismatched = validCycle();
  const offlineSource = mismatched.sourceReferences.find(
    reference => reference.kind === 'laptop-offline-receipt'
  );
  offlineSource.immutableId = 'different-offline-receipt';
  assert.equal(schemaValid(cycleSchema, mismatched), true);
  assert.match(receiptInvariantErrors(mismatched).join('\n'), /source reference mismatch/);

  const notOffline = validCycle();
  notOffline.laptopOfflineInterval.actuallyOffline = false;
  assert.equal(schemaValid(cycleSchema, notOffline), false);

  const incompleteInterval = validCycle();
  incompleteInterval.laptopOfflineInterval.offlineStartedAt = 101;
  assert.equal(schemaValid(cycleSchema, incompleteInterval), true);
  assert.match(receiptInvariantErrors(incompleteInterval).join('\n'), /complete cycle/);

  const endedAfterMergeOnly = validCycle();
  endedAfterMergeOnly.laptopOfflineInterval.offlineEndedAt =
    endedAfterMergeOnly.mainHealthVerifiedAt - 1;
  assert.equal(schemaValid(cycleSchema, endedAfterMergeOnly), true);
  assert.match(receiptInvariantErrors(endedAfterMergeOnly).join('\n'), /complete cycle/);

  const unverifiedProducer = validCycle();
  unverifiedProducer.laptopOfflineInterval.producerIdentityProviderVerified = false;
  assert.equal(schemaValid(cycleSchema, unverifiedProducer), false);

  const unrelatedRun = validCycle();
  unrelatedRun.laptopOfflineInterval.producerRunId++;
  assert.equal(schemaValid(cycleSchema, unrelatedRun), true);
  assert.match(receiptInvariantErrors(unrelatedRun).join('\n'), /hosted provenance/);
});

test('every initial admission and re-entry requires preceding clear review and successful checks', () => {
  const reentry = validCycle();
  reentry.independentReviewHistory.push({
    ...reentry.independentReviewHistory.at(-1),
    sequence: 4,
    reviewId: 502,
    occurredAt: 325,
    summary: 'Fresh clear review for re-entry'
  });
  reentry.independentReviewId = 502;
  reentry.independentReviewReceiptId = 'review-receipt-502';
  reentry.independentReviewSummary = 'Fresh clear review for re-entry';
  reentry.requiredCheckReceiptIds = ['checks-receipt-2'];
  reentry.queueAdmissions.push({
    ...reentry.queueAdmissions[0],
    admissionOrdinal: 2,
    admissionKind: 'REENTRY',
    mergeQueueEntryId: 'queue-entry-2',
    admittedAt: 400,
    independentReviewId: 502,
    independentReviewSequence: 4,
    reviewClearAt: 325,
    requiredChecksSucceededAt: 350,
    independentReviewReceiptId: 'review-receipt-502',
    requiredCheckReceiptIds: ['checks-receipt-2'],
    sourceReferenceReceiptId: 'queue-admission-2'
  });
  reentry.mergeQueueEntryId = 'queue-entry-2';
  reentry.sourceReferences.push(
    sourceReference('review', 'review-receipt-502', 'pulls/201/reviews/502'),
    sourceReference('checks', 'checks-receipt-2', 'commits/' + head + '/check-runs/2'),
    sourceReference('queue-admission', 'queue-admission-2', 'issues/201/timeline/2')
  );
  assert.equal(schemaValid(cycleSchema, reentry), true);
  assertReceiptInvariants(reentry);

  const lateReview = validCycle();
  lateReview.queueAdmissions[0].reviewClearAt = 301;
  assert.equal(schemaValid(cycleSchema, lateReview), true);
  assert.match(receiptInvariantErrors(lateReview).join('\n'), /preceding clear exact-head evidence/);

  const uncheckedAdmission = validCycle();
  uncheckedAdmission.queueAdmissions[0].checksSucceededBeforeAdmission = false;
  assert.equal(schemaValid(cycleSchema, uncheckedAdmission), false);
});

test('complete pinned review and dismissal history determines the effective clear state', () => {
  const incomplete = validCycle();
  incomplete.independentReviewHistoryComplete = false;
  assert.equal(schemaValid(cycleSchema, incomplete), false);

  const uncertainEffective = validCycle();
  uncertainEffective.independentReviewHistory.push({
    ...uncertainEffective.independentReviewHistory.at(-1),
    sequence: 4,
    reviewId: 502,
    occurredAt: 225,
    summary: 'A later uncertain exact-head summary',
    summaryDisposition: 'uncertain'
  });
  assert.equal(schemaValid(cycleSchema, uncertainEffective), true);
  assert.match(receiptInvariantErrors(uncertainEffective).join('\n'), /preceding clear exact-head evidence/);

  const missingDismissal = validCycle();
  missingDismissal.independentReviewDismissalHistory = [];
  assert.equal(schemaValid(cycleSchema, missingDismissal), true);
  assert.match(receiptInvariantErrors(missingDismissal).join('\n'), /dismissal history mismatch/);
});

test('each admission recomputes effective review state at its own timestamp', () => {
  const blockedAtAdmission = validCycle();
  blockedAtAdmission.independentReviewHistory.push({
    sequence: 4,
    reviewId: 503,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'CHANGES_REQUESTED',
    occurredAt: 250,
    summary: 'Blocking request before admission',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 1
  });
  assert.match(receiptInvariantErrors(blockedAtAdmission).join('\n'),
    /preceding clear exact-head evidence/);

  blockedAtAdmission.independentReviewHistory.push({
    sequence: 5,
    reviewId: 503,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'APPROVED',
    occurredAt: 350,
    summary: 'Later approval cannot cure the earlier admission',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 0
  });
  assert.match(receiptInvariantErrors(blockedAtAdmission).join('\n'),
    /preceding clear exact-head evidence/);
});

test('comments and head changes cannot clear outstanding change requests', () => {
  for (const reviewedHeadSha of [head, '5'.repeat(40)]) {
    const outstanding = validCycle();
    outstanding.independentReviewHistory.push({
      sequence: 4,
      reviewId: 504,
      reviewerIdentity: 'maintainer',
      reviewerIsBot: false,
      reviewedHeadSha,
      state: 'CHANGES_REQUESTED',
      occurredAt: 225,
      summary: 'Outstanding request',
      summaryDisposition: 'not_applicable',
      unresolvedSummaryFindings: 0,
      blockingReviewCount: 1
    }, {
      sequence: 5,
      reviewId: 504,
      reviewerIdentity: 'maintainer',
      reviewerIsBot: false,
      reviewedHeadSha,
      state: 'COMMENTED',
      occurredAt: 250,
      summary: 'A later comment is not a decision',
      summaryDisposition: 'clear',
      unresolvedSummaryFindings: 0,
      blockingReviewCount: 1
    });
    assert.match(receiptInvariantErrors(outstanding).join('\n'),
      /preceding clear exact-head evidence/);
  }
});

test('review timestamps, dismissal history, and clear-event timestamps stay causally consistent', () => {
  const outOfOrder = validCycle();
  outOfOrder.independentReviewHistory.at(-1).occurredAt = 140;
  assert.match(receiptInvariantErrors(outOfOrder).join('\n'),
    /timestamps do not follow sequence order/);

  const contradictoryDismissal = validCycle();
  contradictoryDismissal.independentReviewDismissalHistory.push({
    reviewId: 501,
    dismissedAt: 225,
    dismissedByIdentity: 'maintainer',
    reason: 'Not present in the pinned review history'
  });
  assert.match(receiptInvariantErrors(contradictoryDismissal).join('\n'),
    /dismissal history mismatch/);

  const impossibleClearTimestamp = validCycle();
  impossibleClearTimestamp.independentReviewHistory.at(-1).occurredAt = 350;
  assert.match(receiptInvariantErrors(impossibleClearTimestamp).join('\n'),
    /preceding clear exact-head evidence/);
});
