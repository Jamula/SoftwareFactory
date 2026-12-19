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

const sourceReference = (kind, immutableId, suffix, evidence = {}) => ({
  kind,
  immutableUrl: `https://api.github.com/repos/Jamula/SoftwareFactory/${suffix}`,
  immutableId,
  sha256: digest,
  ...evidence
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
      requiredCheckRunIds: [401],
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
      sourceReference('review', 'review-receipt-501', 'pulls/201/reviews/501', {
        reviewId: 501,
        reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        reviewedHeadSha: head,
        reviewState: 'COMMENTED',
        occurredAt: 200,
        summary,
        summaryDisposition: 'clear',
        unresolvedSummaryFindings: 0,
        blockingReviewCount: 0
      }),
      sourceReference('review-history', 'review-history-1', 'pulls/201/reviews'),
      sourceReference('review-dismissal-history', 'review-dismissals-1', 'issues/201/timeline'),
      sourceReference('checks', 'checks-receipt-1', 'commits/' + head + '/check-runs', {
        headSha: head,
        checkRuns: [{
          checkRunId: 401,
          headSha: head,
          status: 'completed',
          conclusion: 'success',
          completedAt: 250
        }]
      }),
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

function validReentryCycle() {
  const receipt = validCycle();
  receipt.independentReviewHistory.push({
    ...receipt.independentReviewHistory.at(-1),
    sequence: 4,
    reviewId: 502,
    occurredAt: 325,
    summary: 'Fresh clear review for re-entry'
  });
  receipt.independentReviewId = 502;
  receipt.independentReviewReceiptId = 'review-receipt-502';
  receipt.independentReviewSummary = 'Fresh clear review for re-entry';
  receipt.requiredCheckRunIds = [402];
  receipt.requiredCheckReceiptIds = ['checks-receipt-2'];
  receipt.queueAdmissions.push({
    ...receipt.queueAdmissions[0],
    admissionOrdinal: 2,
    admissionKind: 'REENTRY',
    mergeQueueEntryId: 'queue-entry-2',
    admittedAt: 400,
    independentReviewId: 502,
    independentReviewSequence: 4,
    reviewClearAt: 325,
    requiredChecksSucceededAt: 350,
    independentReviewReceiptId: 'review-receipt-502',
    requiredCheckRunIds: [402],
    requiredCheckReceiptIds: ['checks-receipt-2'],
    sourceReferenceReceiptId: 'queue-admission-2'
  });
  receipt.mergeQueueEntryId = 'queue-entry-2';
  receipt.sourceReferences.push(
    sourceReference('review', 'review-receipt-502', 'pulls/201/reviews/502', {
      reviewId: 502,
      reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
      reviewerIsBot: true,
      reviewedHeadSha: head,
      reviewState: 'COMMENTED',
      occurredAt: 325,
      summary: 'Fresh clear review for re-entry',
      summaryDisposition: 'clear',
      unresolvedSummaryFindings: 0,
      blockingReviewCount: 0
    }),
    sourceReference('checks', 'checks-receipt-2', 'commits/' + head + '/check-runs/2', {
      headSha: head,
      checkRuns: [{
        checkRunId: 402,
        headSha: head,
        status: 'completed',
        conclusion: 'success',
        completedAt: 350
      }]
    }),
    sourceReference('queue-admission', 'queue-admission-2', 'issues/201/timeline/2')
  );
  return receipt;
}

function schemaValid(valueSchema, value) {
  return schemaErrors(value, valueSchema, valueSchema === schema ? schema : valueSchema).length === 0;
}

function receiptInvariantErrors(receipt) {
  const errors = [];
  const sourcesById = new Map();
  for (const source of receipt.sourceReferences) {
    const matches = sourcesById.get(source.immutableId) ?? [];
    matches.push(source);
    sourcesById.set(source.immutableId, matches);
  }
  const reviewBySequence = new Map(receipt.independentReviewHistory.map(entry => [entry.sequence, entry]));
  const addOnce = error => {
    if (!errors.includes(error)) errors.push(error);
  };
  const resolveSource = (receiptId, kind) => {
    const matches = sourcesById.get(receiptId) ?? [];
    if (matches.length !== 1) return null;
    return matches[0].kind === kind ? matches[0] : null;
  };
  const isCopilot = identity =>
    ['copilot-pull-request-reviewer', 'copilot-pull-request-reviewer[bot]']
      .includes(identity.toLowerCase());
  const effectiveReviewAt = (headSha, cutoff) => {
    const decisions = new Map();
    const summaries = new Map();
    for (const entry of receipt.independentReviewHistory) {
      if (entry.occurredAt > cutoff) continue;
      const reviewer = entry.reviewerIdentity.toLowerCase();
      if (entry.state === 'DISMISSED') {
        if (decisions.get(reviewer)?.reviewId === entry.reviewId) decisions.delete(reviewer);
        if (summaries.get(reviewer)?.reviewId === entry.reviewId) summaries.delete(reviewer);
      } else if (entry.state === 'APPROVED') {
        summaries.set(reviewer, entry);
        if (entry.reviewedHeadSha === headSha) decisions.set(reviewer, entry);
      } else if (entry.state === 'COMMENTED') {
        if (isCopilot(reviewer)) summaries.set(reviewer, entry);
      } else {
        decisions.set(reviewer, entry);
      }
    }
    return {decisions, summaries};
  };
  const reviewClearAt = (headSha, cutoff, cited) => {
    const {decisions, summaries} = effectiveReviewAt(headSha, cutoff);
    for (const decision of decisions.values()) {
      if (['CHANGES_REQUESTED', 'PENDING'].includes(decision.state)) return false;
    }
    for (const summary of summaries.values()) {
      if (summary.reviewedHeadSha !== headSha ||
          summary.summaryDisposition !== 'clear' ||
          summary.unresolvedSummaryFindings !== 0 ||
          summary.blockingReviewCount !== 0) return false;
    }
    if (cited.reviewedHeadSha !== headSha ||
        cited.summaryDisposition !== 'clear' ||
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
  const reviewSourceMatches = (receiptId, cited) => {
    const source = resolveSource(receiptId, 'review');
    return source !== null &&
      source.reviewId === cited.reviewId &&
      source.reviewerIdentity === cited.reviewerIdentity &&
      source.reviewerIsBot === cited.reviewerIsBot &&
      source.reviewedHeadSha === cited.reviewedHeadSha &&
      source.reviewState === cited.state &&
      source.occurredAt === cited.occurredAt &&
      source.summary === cited.summary &&
      source.summaryDisposition === cited.summaryDisposition &&
      source.unresolvedSummaryFindings === cited.unresolvedSummaryFindings &&
      source.blockingReviewCount === cited.blockingReviewCount;
  };
  const checkReceiptsMatch = admission => {
    const expectedRunIds = [...admission.requiredCheckRunIds].sort((left, right) => left - right);
    const actualRuns = [];
    for (const receiptId of admission.requiredCheckReceiptIds) {
      const source = resolveSource(receiptId, 'checks');
      if (source === null || source.headSha !== admission.headSha) return false;
      for (const run of source.checkRuns) {
        if (run.headSha !== admission.headSha ||
            run.status !== 'completed' ||
            run.conclusion !== 'success') return false;
        actualRuns.push(run);
      }
    }
    const actualRunIds = actualRuns.map(run => run.checkRunId).sort((left, right) => left - right);
    return JSON.stringify(actualRunIds) === JSON.stringify(expectedRunIds) &&
      Math.max(...actualRuns.map(run => run.completedAt)) === admission.requiredChecksSucceededAt;
  };
  const sameSet = (left, right) =>
    left.length === right.length &&
    [...left].sort().every((value, index) => value === [...right].sort()[index]);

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

  if (resolveSource(receipt.laptopOfflineReceiptId, 'laptop-offline-receipt') === null) {
    errors.push('laptop offline receipt source reference mismatch');
  }
  if (receipt.laptopOfflineInterval.receiptId !== receipt.laptopOfflineReceiptId ||
      receipt.laptopOfflineInterval.sourceReferenceReceiptId !== receipt.laptopOfflineReceiptId ||
  receipt.laptopOfflineInterval.executionSource !== 'github-hosted' ||
  receipt.laptopOfflineInterval.producerIdentityProviderVerified !== true ||
  receipt.laptopOfflineInterval.producerRunId !== receipt.cloudAgentRunId ||
  receipt.laptopOfflineInterval.producerJobId !== receipt.cloudAgentJobId ||
      receipt.laptopOfflineInterval.offlineStartedAt > receipt.startedAt ||
  receipt.startedAt >= receipt.mergedAt ||
  receipt.laptopOfflineInterval.offlineEndedAt < receipt.mainHealthVerifiedAt ||
  receipt.mainHealthVerifiedAt < receipt.mergedAt) {
    addOnce('laptop offline hosted provenance does not cover the complete cycle');
  }
  if (resolveSource(receipt.independentReviewHistoryReceiptId, 'review-history') === null ||
  resolveSource(receipt.independentReviewDismissalHistoryReceiptId, 'review-dismissal-history') === null) {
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

  const queueEntryIds = new Set();
  let previousAdmittedAt = -1;
  receipt.queueAdmissions.forEach((admission, index) => {
    const cited = reviewBySequence.get(admission.independentReviewSequence);
    if (admission.admissionOrdinal !== index + 1 ||
        admission.admissionKind !== (index === 0 ? 'INITIAL' : 'REENTRY') ||
        admission.admittedAt < previousAdmittedAt ||
        queueEntryIds.has(admission.mergeQueueEntryId) ||
        admission.reviewClearAt >= admission.admittedAt ||
        admission.requiredChecksSucceededAt >= admission.admittedAt ||
        admission.admittedAt > receipt.mergedAt ||
        cited === undefined ||
        cited.reviewId !== admission.independentReviewId ||
        admission.reviewClearAt < cited.occurredAt ||
        !reviewClearAt(admission.headSha, admission.admittedAt, cited) ||
        !reviewSourceMatches(admission.independentReviewReceiptId, cited) ||
        !checkReceiptsMatch(admission) ||
        resolveSource(admission.sourceReferenceReceiptId, 'queue-admission') === null) {
      addOnce('queue admission lacks preceding clear exact-head evidence');
    }
    previousAdmittedAt = admission.admittedAt;
    queueEntryIds.add(admission.mergeQueueEntryId);
  });
  if (receipt.queueAdmissions.at(-1)?.mergeQueueEntryId !== receipt.mergeQueueEntryId) {
    errors.push('final merge queue entry mismatch');
  }
  const finalAdmission = receipt.queueAdmissions.at(-1);
  const finalReview = reviewBySequence.get(finalAdmission?.independentReviewSequence);
  if (finalAdmission === undefined || finalReview === undefined ||
      finalAdmission.headSha !== receipt.headSha ||
      finalAdmission.independentReviewId !== receipt.independentReviewId ||
      finalAdmission.independentReviewReceiptId !== receipt.independentReviewReceiptId ||
      finalReview.reviewId !== receipt.independentReviewId ||
      !sameSet(finalAdmission.requiredCheckReceiptIds, receipt.requiredCheckReceiptIds) ||
      !sameSet(finalAdmission.requiredCheckRunIds, receipt.requiredCheckRunIds) ||
      finalReview.reviewerIdentity !== receipt.independentReviewerIdentity ||
      finalReview.reviewerIsBot !== receipt.independentReviewerIsBot ||
      finalReview.reviewedHeadSha !== receipt.reviewedHeadSha ||
      finalReview.state !== receipt.independentReviewDisposition ||
      finalReview.summary !== receipt.independentReviewSummary ||
      finalReview.summaryDisposition !== receipt.independentReviewSummaryDisposition ||
      finalReview.unresolvedSummaryFindings !== receipt.independentReviewUnresolvedSummaryFindings ||
      finalReview.blockingReviewCount !== receipt.independentReviewBlockingReviewCount ||
      !reviewClearAt(receipt.headSha, receipt.mergedAt, finalReview)) {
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
  approved.sourceReferences.find(reference => reference.immutableId === approved.independentReviewReceiptId)
    .reviewerIdentity = approved.independentReviewerIdentity;
  approved.sourceReferences.find(reference => reference.immutableId === approved.independentReviewReceiptId)
    .reviewerIsBot = false;
  approved.sourceReferences.find(reference => reference.immutableId === approved.independentReviewReceiptId)
    .reviewState = 'APPROVED';
  approved.sourceReferences.find(reference => reference.immutableId === approved.independentReviewReceiptId)
    .summary = approved.independentReviewSummary;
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

  const startsAfterMerge = validCycle();
  startsAfterMerge.startedAt = 700;
  startsAfterMerge.laptopOfflineInterval.offlineStartedAt = 700;
  assert.equal(schemaValid(cycleSchema, startsAfterMerge), true);
  assert.match(receiptInvariantErrors(startsAfterMerge).join('\n'), /complete cycle/);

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
  const reentry = validReentryCycle();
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

test('summary state follows supported approvals and exact-ID dismissals', () => {
  const dismissedClearComment = validCycle();
  dismissedClearComment.independentReviewHistory.push({
    sequence: 4,
    reviewId: 501,
    reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
    reviewerIsBot: true,
    reviewedHeadSha: head,
    state: 'DISMISSED',
    occurredAt: 250,
    summary: 'Dismissed clear comment',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 1
  });
  dismissedClearComment.independentReviewDismissalHistory.push({
    reviewId: 501,
    dismissedAt: 250,
    dismissedByIdentity: 'maintainer',
    reason: 'Clear comment dismissed before admission'
  });
  assert.match(receiptInvariantErrors(dismissedClearComment).join('\n'),
    /preceding clear exact-head evidence/);

  const uncertainApproval = validCycle();
  uncertainApproval.independentReviewHistory.push({
    sequence: 4,
    reviewId: 503,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'APPROVED',
    occurredAt: 250,
    summary: 'Uncertain approval summary',
    summaryDisposition: 'uncertain',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 0
  });
  assert.match(receiptInvariantErrors(uncertainApproval).join('\n'),
    /preceding clear exact-head evidence/);

  const clearApprovalReplacesSummary = validCycle();
  clearApprovalReplacesSummary.independentReviewHistory.push({
    ...clearApprovalReplacesSummary.independentReviewHistory.at(-1),
    sequence: 4,
    reviewId: 502,
    state: 'COMMENTED',
    occurredAt: 225,
    summary: 'Temporarily actionable summary',
    summaryDisposition: 'actionable',
    unresolvedSummaryFindings: 1
  }, {
    ...clearApprovalReplacesSummary.independentReviewHistory.at(-1),
    sequence: 5,
    reviewId: 503,
    state: 'APPROVED',
    occurredAt: 250,
    summary: 'Fresh clear approval summary',
    summaryDisposition: 'clear'
  });
  clearApprovalReplacesSummary.independentReviewId = 503;
  clearApprovalReplacesSummary.independentReviewDisposition = 'APPROVED';
  clearApprovalReplacesSummary.independentReviewSummary = 'Fresh clear approval summary';
  clearApprovalReplacesSummary.independentReviewReceiptId = 'review-receipt-503';
  clearApprovalReplacesSummary.queueAdmissions[0].independentReviewId = 503;
  clearApprovalReplacesSummary.queueAdmissions[0].independentReviewSequence = 5;
  clearApprovalReplacesSummary.queueAdmissions[0].reviewClearAt = 250;
  clearApprovalReplacesSummary.queueAdmissions[0].independentReviewReceiptId =
    'review-receipt-503';
  clearApprovalReplacesSummary.sourceReferences.push(
    sourceReference('review', 'review-receipt-503', 'pulls/201/reviews/503', {
      reviewId: 503,
      reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
      reviewerIsBot: true,
      reviewedHeadSha: head,
      reviewState: 'APPROVED',
      occurredAt: 250,
      summary: 'Fresh clear approval summary',
      summaryDisposition: 'clear',
      unresolvedSummaryFindings: 0,
      blockingReviewCount: 0
    })
  );
  assertReceiptInvariants(clearApprovalReplacesSummary);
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

  const unrelatedDismissal = validCycle();
  unrelatedDismissal.independentReviewHistory.push({
    sequence: 4,
    reviewId: 504,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'CHANGES_REQUESTED',
    occurredAt: 225,
    summary: 'Outstanding request',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 1
  }, {
    sequence: 5,
    reviewId: 505,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'DISMISSED',
    occurredAt: 250,
    summary: 'Different review dismissed',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 0
  });
  unrelatedDismissal.independentReviewDismissalHistory.push({
    reviewId: 505,
    dismissedAt: 250,
    dismissedByIdentity: 'owner',
    reason: 'Different immutable review ID'
  });
  assert.match(receiptInvariantErrors(unrelatedDismissal).join('\n'),
    /preceding clear exact-head evidence/);

  const staleApproval = validCycle();
  staleApproval.independentReviewHistory.push({
    sequence: 4,
    reviewId: 504,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'CHANGES_REQUESTED',
    occurredAt: 225,
    summary: 'Outstanding request',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 1
  }, {
    sequence: 5,
    reviewId: 505,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: '5'.repeat(40),
    state: 'APPROVED',
    occurredAt: 250,
    summary: 'Stale-head approval',
    summaryDisposition: 'clear',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 0
  });
  assert.match(receiptInvariantErrors(staleApproval).join('\n'),
    /preceding clear exact-head evidence/);
});

test('earlier admissions require clear cited summaries and final reviews resolve by effective ID', () => {
  const unclearEarlierApproval = validReentryCycle();
  const reentryReview = unclearEarlierApproval.independentReviewHistory.pop();
  const initialApproval = {
    ...reentryReview,
    sequence: 4,
    reviewId: 503,
    state: 'APPROVED',
    occurredAt: 225,
    summary: 'Unclear initial approval',
    summaryDisposition: 'uncertain'
  };
  reentryReview.sequence = 5;
  unclearEarlierApproval.independentReviewHistory.push(initialApproval);
  unclearEarlierApproval.independentReviewHistory.push(reentryReview);
  unclearEarlierApproval.queueAdmissions[0].independentReviewId = 503;
  unclearEarlierApproval.queueAdmissions[0].independentReviewSequence = 4;
  unclearEarlierApproval.queueAdmissions[0].independentReviewReceiptId = 'review-receipt-503';
  unclearEarlierApproval.queueAdmissions[0].reviewClearAt = 225;
  unclearEarlierApproval.queueAdmissions[1].independentReviewSequence = 5;
  unclearEarlierApproval.sourceReferences.push(
    sourceReference('review', 'review-receipt-503', 'pulls/201/reviews/503', {
      reviewId: 503,
      reviewerIdentity: 'copilot-pull-request-reviewer[bot]',
      reviewerIsBot: true,
      reviewedHeadSha: head,
      reviewState: 'APPROVED',
      occurredAt: 225,
      summary: 'Unclear initial approval',
      summaryDisposition: 'uncertain',
      unresolvedSummaryFindings: 0,
      blockingReviewCount: 0
    })
  );
  assert.match(receiptInvariantErrors(unclearEarlierApproval).join('\n'),
    /preceding clear exact-head evidence/);

  const sameIdTransition = validCycle();
  sameIdTransition.independentReviewerIdentity = 'maintainer';
  sameIdTransition.independentReviewerIsBot = false;
  sameIdTransition.independentReviewDisposition = 'APPROVED';
  sameIdTransition.independentReviewHistory = [{
    sequence: 1,
    reviewId: sameIdTransition.independentReviewId,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'PENDING',
    occurredAt: 150,
    summary: '',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 1
  }, {
    sequence: 2,
    reviewId: sameIdTransition.independentReviewId,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'APPROVED',
    occurredAt: 200,
    summary: sameIdTransition.independentReviewSummary,
    summaryDisposition: 'clear',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 0
  }];
  sameIdTransition.independentReviewDismissalHistory = [];
  sameIdTransition.queueAdmissions[0].independentReviewSequence = 2;
  const reviewSource = sameIdTransition.sourceReferences.find(
    reference => reference.immutableId === sameIdTransition.independentReviewReceiptId
  );
  Object.assign(reviewSource, {
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewState: 'APPROVED'
  });
  assertReceiptInvariants(sameIdTransition);
});

test('admission history preserves chronology, unique queue entries, and resolved evidence facts', () => {
  const backwardsAdmission = validReentryCycle();
  backwardsAdmission.independentReviewHistory.at(-1).occurredAt = 250;
  backwardsAdmission.independentReviewHistory.at(-1).summary = 'Earlier clear review for re-entry';
  backwardsAdmission.queueAdmissions[1].admittedAt = 275;
  backwardsAdmission.queueAdmissions[1].reviewClearAt = 250;
  backwardsAdmission.queueAdmissions[1].requiredChecksSucceededAt = 260;
  const backwardsReview = backwardsAdmission.sourceReferences.find(
    reference => reference.immutableId === 'review-receipt-502'
  );
  backwardsReview.occurredAt = 250;
  backwardsReview.summary = 'Earlier clear review for re-entry';
  backwardsAdmission.sourceReferences.find(
    reference => reference.immutableId === 'checks-receipt-2'
  ).checkRuns[0].completedAt = 260;
  assert.equal(schemaValid(cycleSchema, backwardsAdmission), true);
  assert.match(receiptInvariantErrors(backwardsAdmission).join('\n'),
    /preceding clear exact-head evidence/);

  const duplicateQueueEntry = validReentryCycle();
  duplicateQueueEntry.queueAdmissions[1].mergeQueueEntryId =
    duplicateQueueEntry.queueAdmissions[0].mergeQueueEntryId;
  assert.match(receiptInvariantErrors(duplicateQueueEntry).join('\n'),
    /preceding clear exact-head evidence/);

  const unresolvedReview = validCycle();
  unresolvedReview.queueAdmissions[0].independentReviewReceiptId = 'missing-review-receipt';
  assert.match(receiptInvariantErrors(unresolvedReview).join('\n'),
    /preceding clear exact-head evidence/);

  const unresolvedChecks = validCycle();
  unresolvedChecks.queueAdmissions[0].requiredCheckReceiptIds = ['missing-check-receipt'];
  assert.match(receiptInvariantErrors(unresolvedChecks).join('\n'),
    /preceding clear exact-head evidence/);

  const mismatchedReview = validReentryCycle();
  mismatchedReview.sourceReferences.find(
    reference => reference.immutableId === 'review-receipt-502'
  ).reviewId = 501;
  assert.match(receiptInvariantErrors(mismatchedReview).join('\n'),
    /preceding clear exact-head evidence/);

  const mismatchedChecks = validReentryCycle();
  const secondCheck = mismatchedChecks.sourceReferences.find(
    reference => reference.immutableId === 'checks-receipt-2'
  );
  secondCheck.headSha = '6'.repeat(40);
  assert.match(receiptInvariantErrors(mismatchedChecks).join('\n'),
    /preceding clear exact-head evidence/);

  const mismatchedCheckRun = validReentryCycle();
  mismatchedCheckRun.sourceReferences.find(
    reference => reference.immutableId === 'checks-receipt-2'
  ).checkRuns[0].checkRunId = 499;
  assert.match(receiptInvariantErrors(mismatchedCheckRun).join('\n'),
    /preceding clear exact-head evidence/);
});

test('admissions support repair heads while final admissions reconcile to the cycle', () => {
  const historicalHeads = validReentryCycle();
  const oldHead = '6'.repeat(40);
  historicalHeads.independentReviewHistory[2].reviewedHeadSha = oldHead;
  historicalHeads.queueAdmissions[0].headSha = oldHead;
  const firstReview = historicalHeads.sourceReferences.find(
    reference => reference.immutableId === 'review-receipt-501'
  );
  firstReview.reviewedHeadSha = oldHead;
  const firstChecks = historicalHeads.sourceReferences.find(
    reference => reference.immutableId === 'checks-receipt-1'
  );
  firstChecks.headSha = oldHead;
  firstChecks.checkRuns[0].headSha = oldHead;
  assert.equal(schemaValid(cycleSchema, historicalHeads), true);
  assertReceiptInvariants(historicalHeads);

  const finalCheckMismatch = validReentryCycle();
  finalCheckMismatch.requiredCheckRunIds = [401];
  finalCheckMismatch.requiredCheckReceiptIds = ['checks-receipt-1'];
  assert.match(receiptInvariantErrors(finalCheckMismatch).join('\n'),
    /effective current-head review/);

  const finalHeadMismatch = validReentryCycle();
  finalHeadMismatch.queueAdmissions[1].headSha = oldHead;
  assert.match(receiptInvariantErrors(finalHeadMismatch).join('\n'),
    /preceding clear exact-head evidence|effective current-head review/);
});

test('final effective review state remains clear through merge', () => {
  const changeRequestedWhileQueued = validCycle();
  changeRequestedWhileQueued.independentReviewHistory.push({
    sequence: 4,
    reviewId: 504,
    reviewerIdentity: 'maintainer',
    reviewerIsBot: false,
    reviewedHeadSha: head,
    state: 'CHANGES_REQUESTED',
    occurredAt: 400,
    summary: 'Request arrived while queued',
    summaryDisposition: 'not_applicable',
    unresolvedSummaryFindings: 0,
    blockingReviewCount: 1
  });
  assert.match(receiptInvariantErrors(changeRequestedWhileQueued).join('\n'),
    /effective current-head review/);

  const actionableWhileQueued = validCycle();
  actionableWhileQueued.independentReviewHistory.push({
    ...actionableWhileQueued.independentReviewHistory.at(-1),
    sequence: 4,
    reviewId: 505,
    occurredAt: 400,
    summary: 'Actionable summary arrived while queued',
    summaryDisposition: 'actionable',
    unresolvedSummaryFindings: 1
  });
  assert.match(receiptInvariantErrors(actionableWhileQueued).join('\n'),
    /effective current-head review/);

  const invalidatedAfterMerge = validCycle();
  invalidatedAfterMerge.independentReviewHistory.push({
    ...invalidatedAfterMerge.independentReviewHistory.at(-1),
    sequence: 4,
    reviewId: 506,
    occurredAt: 550,
    summary: 'Actionable summary after merge',
    summaryDisposition: 'actionable',
    unresolvedSummaryFindings: 1
  });
  assertReceiptInvariants(invalidatedAfterMerge);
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
