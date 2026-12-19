import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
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
  const script = [
    '$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    '$schemaJson = $payload.schema | ConvertTo-Json -Compress -Depth 100',
    '$valueJson = $payload.value | ConvertTo-Json -Compress -Depth 100',
    'try { [Console]::Out.Write((Test-Json -Json $valueJson -Schema $schemaJson).ToString().ToLowerInvariant()) }',
    'catch { [Console]::Error.Write($_.Exception.Message); exit 2 }'
  ].join('\n');
  const result = spawnSync('pwsh', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    script
  ], {
    cwd: root,
    encoding: 'utf8',
    input: JSON.stringify({schema: valueSchema, value})
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout === 'true';
}

function receiptInvariantErrors(receipt) {
  const errors = [];
  const sources = new Map(receipt.sourceReferences.map(reference => [reference.immutableId, reference]));
  const matchesSource = (receiptId, kind) =>
    sources.get(receiptId)?.kind === kind;
  const latestByReviewer = new Map();
  const sequenceSet = new Set();
  for (const entry of receipt.independentReviewHistory) {
    if (sequenceSet.has(entry.sequence)) errors.push('duplicate review sequence');
    sequenceSet.add(entry.sequence);
    const previous = latestByReviewer.get(entry.reviewerIdentity.toLowerCase());
    if (previous === undefined || entry.sequence > previous.sequence) {
      latestByReviewer.set(entry.reviewerIdentity.toLowerCase(), entry);
    }
  }

  if (!matchesSource(receipt.laptopOfflineReceiptId, 'laptop-offline-receipt')) {
    errors.push('laptop offline receipt source reference mismatch');
  }
  if (receipt.laptopOfflineInterval.receiptId !== receipt.laptopOfflineReceiptId ||
      receipt.laptopOfflineInterval.sourceReferenceReceiptId !== receipt.laptopOfflineReceiptId ||
      receipt.laptopOfflineInterval.offlineStartedAt > receipt.startedAt ||
      receipt.laptopOfflineInterval.offlineEndedAt < receipt.mergedAt) {
    errors.push('laptop offline interval does not cover cycle');
  }
  if (!matchesSource(receipt.independentReviewHistoryReceiptId, 'review-history') ||
      !matchesSource(receipt.independentReviewDismissalHistoryReceiptId, 'review-dismissal-history')) {
    errors.push('review history source reference mismatch');
  }

  const cited = receipt.independentReviewHistory.find(
    entry => entry.reviewId === receipt.independentReviewId
  );
  const effective = latestByReviewer.get(receipt.independentReviewerIdentity.toLowerCase());
  if (cited === undefined || effective !== cited ||
      cited.reviewerIdentity !== receipt.independentReviewerIdentity ||
      cited.reviewerIsBot !== receipt.independentReviewerIsBot ||
      cited.reviewedHeadSha !== receipt.reviewedHeadSha ||
      cited.state !== receipt.independentReviewDisposition ||
      cited.summary !== receipt.independentReviewSummary ||
      cited.summaryDisposition !== receipt.independentReviewSummaryDisposition ||
      cited.unresolvedSummaryFindings !== receipt.independentReviewUnresolvedSummaryFindings ||
      cited.blockingReviewCount !== receipt.independentReviewBlockingReviewCount) {
    errors.push('cited review is not the effective current-head review');
  }
  for (const entry of latestByReviewer.values()) {
    if (entry.reviewedHeadSha !== receipt.headSha) continue;
    if (['CHANGES_REQUESTED', 'DISMISSED', 'PENDING'].includes(entry.state) ||
        entry.summaryDisposition !== 'clear' && entry.state === 'COMMENTED' ||
        entry.unresolvedSummaryFindings !== 0 || entry.blockingReviewCount !== 0) {
      errors.push('effective review history is not clear');
    }
  }
  for (const entry of receipt.independentReviewHistory.filter(entry => entry.state === 'DISMISSED')) {
    const dismissal = receipt.independentReviewDismissalHistory.find(item => item.reviewId === entry.reviewId);
    if (dismissal === undefined || dismissal.dismissedAt !== entry.occurredAt) {
      errors.push('dismissal history mismatch');
    }
  }

  receipt.queueAdmissions.forEach((admission, index) => {
    if (admission.admissionOrdinal !== index + 1 ||
        admission.admissionKind !== (index === 0 ? 'INITIAL' : 'REENTRY') ||
        admission.headSha !== receipt.headSha ||
        admission.reviewClearAt >= admission.admittedAt ||
        admission.requiredChecksSucceededAt >= admission.admittedAt ||
        admission.admittedAt > receipt.mergedAt ||
        admission.independentReviewReceiptId !== receipt.independentReviewReceiptId ||
        JSON.stringify(admission.requiredCheckReceiptIds) !== JSON.stringify(receipt.requiredCheckReceiptIds) ||
        !matchesSource(admission.sourceReferenceReceiptId, 'queue-admission')) {
      errors.push('queue admission lacks preceding clear exact-head evidence');
    }
  });
  if (receipt.queueAdmissions.at(-1)?.mergeQueueEntryId !== receipt.mergeQueueEntryId) {
    errors.push('final merge queue entry mismatch');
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
  assert.match(receiptInvariantErrors(incompleteInterval).join('\n'), /does not cover cycle/);
});

test('every initial admission and re-entry requires preceding clear review and successful checks', () => {
  const reentry = validCycle();
  reentry.queueAdmissions.push({
    ...reentry.queueAdmissions[0],
    admissionOrdinal: 2,
    admissionKind: 'REENTRY',
    mergeQueueEntryId: 'queue-entry-2',
    admittedAt: 400,
    reviewClearAt: 325,
    requiredChecksSucceededAt: 350,
    sourceReferenceReceiptId: 'queue-admission-2'
  });
  reentry.mergeQueueEntryId = 'queue-entry-2';
  reentry.sourceReferences.push(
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
  assert.match(receiptInvariantErrors(uncertainEffective).join('\n'), /effective current-head review/);

  const missingDismissal = validCycle();
  missingDismissal.independentReviewDismissalHistory = [];
  assert.equal(schemaValid(cycleSchema, missingDismissal), true);
  assert.match(receiptInvariantErrors(missingDismissal).join('\n'), /dismissal history mismatch/);
});
