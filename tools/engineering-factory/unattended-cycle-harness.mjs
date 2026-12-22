import {createHash} from 'node:crypto';
import {types} from 'node:util';

const ZERO_SHA256 = '0'.repeat(64);
const COPILOT_REVIEWERS = new Set([
  'copilot-pull-request-reviewer',
  'copilot-pull-request-reviewer[bot]'
]);

const addUnique = (errors, reason) => {
  if (!errors.includes(reason)) errors.push(reason);
};
const data = (value, keys) =>
  keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
  });
const plain = value => value !== null &&
  typeof value === 'object' &&
  !types.isProxy(value) &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).every(key => data(value, [key]));
const dense = value =>
  Array.isArray(value) &&
  !types.isProxy(value) &&
  Object.getPrototypeOf(value) === Array.prototype &&
  Reflect.ownKeys(value).length === value.length + 1 &&
  Array.from({length: value.length}, (_, index) => index)
    .every(index => data(value, [String(index)]));
const sameSet = (left, right) =>
  Array.isArray(left) &&
  Array.isArray(right) &&
  left.length === right.length &&
  [...left].sort().every((value, index) => value === [...right].sort()[index]);
const sourceId = (receipt, kind, immutableId) => {
  const matches = (receipt.sourceReferences ?? []).filter(source =>
    source?.immutableId === immutableId
  );
  return matches.length === 1 && matches[0]?.kind === kind ? matches[0] : null;
};
const urlHas = (url, expected) =>
  typeof url === 'string' &&
  url.includes(expected);
const receiptId = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200;
const commitSha = value =>
  typeof value === 'string' &&
  /^[a-f0-9]{40}$/.test(value);
const positiveInteger = value =>
  Number.isSafeInteger(value) &&
  value > 0;

export function unattendedCycleInvariantErrors(receipt) {
  if (!plain(receipt) ||
      !dense(receipt.sourceReferences) ||
      !receipt.sourceReferences.every(plain) ||
      !dense(receipt.independentReviewHistory) ||
      !receipt.independentReviewHistory.every(entry =>
        plain(entry) &&
        typeof entry.reviewerIdentity === 'string' &&
        Number.isSafeInteger(entry.occurredAt)
      ) ||
      !dense(receipt.independentReviewDismissalHistory) ||
      !receipt.independentReviewDismissalHistory.every(plain) ||
      !dense(receipt.queueAdmissions) ||
      !receipt.queueAdmissions.every(plain) ||
      !plain(receipt.laptopOfflineInterval) ||
      !plain(receipt.restartOrStop)) {
    return ['receipt evidence is malformed'];
  }

  const errors = [];
  const reviewBySequence = new Map(
    receipt.independentReviewHistory.map(entry => [entry.sequence, entry])
  );
  const resolveReview = receiptId =>
    sourceId(receipt, 'review', receiptId);
  const resolveChecks = receiptId =>
    sourceId(receipt, 'checks', receiptId);
  const isCopilot = identity =>
    typeof identity === 'string' &&
    COPILOT_REVIEWERS.has(identity.toLowerCase());

  const effectiveReviewAt = (headSha, cutoff) => {
    const decisions = new Map();
    const summaries = new Map();
    for (const entry of receipt.independentReviewHistory) {
      if (entry.occurredAt > cutoff) continue;
      const reviewer = entry.reviewerIdentity.toLowerCase();
      const currentDecision = decisions.get(reviewer);
      if (entry.state === 'DISMISSED') {
        if (currentDecision?.reviewId === entry.reviewId) decisions.delete(reviewer);
        if (summaries.get(reviewer)?.reviewId === entry.reviewId) summaries.delete(reviewer);
        continue;
      }
      if (entry.state === 'PENDING') {
        decisions.set(reviewer, entry);
        continue;
      }
      if (currentDecision?.state === 'PENDING' &&
          currentDecision.reviewId === entry.reviewId) {
        decisions.delete(reviewer);
      }
      if (entry.state === 'APPROVED') {
        summaries.set(reviewer, entry);
        if (entry.reviewedHeadSha === headSha) decisions.set(reviewer, entry);
      } else if (entry.state === 'COMMENTED') {
        if (isCopilot(reviewer) && entry.reviewerIsBot === true) {
          summaries.set(reviewer, entry);
        }
      } else {
        decisions.set(reviewer, entry);
      }
    }
    return {decisions, summaries};
  };

  const reviewClearAt = (headSha, cutoff, cited) => {
    const {decisions, summaries} = effectiveReviewAt(headSha, cutoff);
    if ([...decisions.values()].some(entry =>
      ['CHANGES_REQUESTED', 'PENDING'].includes(entry.state)
    )) return false;
    if ([...summaries.values()].some(entry =>
      entry.reviewedHeadSha !== headSha ||
      entry.summaryDisposition !== 'clear' ||
      entry.unresolvedSummaryFindings !== 0 ||
      entry.blockingReviewCount !== 0
    )) return false;
    if (cited.reviewedHeadSha !== headSha ||
        cited.summaryDisposition !== 'clear' ||
        cited.unresolvedSummaryFindings !== 0 ||
        cited.blockingReviewCount !== 0) return false;
    if (cited.state === 'APPROVED') {
      return decisions.get(cited.reviewerIdentity.toLowerCase()) === cited;
    }
    if (cited.state === 'COMMENTED') {
      return isCopilot(cited.reviewerIdentity) &&
        cited.reviewerIsBot === true &&
        summaries.get(cited.reviewerIdentity.toLowerCase()) === cited;
    }
    return false;
  };

  const reviewSourceMatches = (receiptId, cited) => {
    const source = resolveReview(receiptId);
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
    if (!dense(admission.requiredCheckRunIds) ||
        !dense(admission.requiredCheckReceiptIds)) return false;
    const actualRuns = [];
    for (const receiptId of admission.requiredCheckReceiptIds) {
      const source = resolveChecks(receiptId);
      if (source === null ||
          source.headSha !== admission.headSha ||
          !dense(source.checkRuns) ||
          !source.checkRuns.every(plain) ||
          source.checkRuns.length === 0) return false;
      for (const run of source.checkRuns) {
        if (run.headSha !== admission.headSha ||
            run.status !== 'completed' ||
            run.conclusion !== 'success') return false;
        actualRuns.push(run);
      }
    }
    const expectedRunIds = [...admission.requiredCheckRunIds].sort((left, right) => left - right);
    const actualRunIds = actualRuns.map(run => run.checkRunId).sort((left, right) => left - right);
    return JSON.stringify(actualRunIds) === JSON.stringify(expectedRunIds) &&
      Math.max(...actualRuns.map(run => run.completedAt)) === admission.requiredChecksSucceededAt;
  };

  let previousOccurredAt = -1;
  const originals = new Map();
  for (const [index, entry] of receipt.independentReviewHistory.entries()) {
    if (entry.sequence !== index + 1 ||
        entry.occurredAt < previousOccurredAt) {
      addUnique(errors, 'review sequence and timestamps are not causally ordered');
    }
    if (entry.state === 'DISMISSED') {
      const target = originals.get(entry.reviewId)?.at(-1);
      if (target === undefined ||
          target.reviewerIdentity !== entry.reviewerIdentity ||
          target.reviewedHeadSha !== entry.reviewedHeadSha) {
        addUnique(errors, 'dismissal target is absent from preceding review history');
      }
    } else {
      const ids = originals.get(entry.reviewId) ?? [];
      ids.push(entry);
      originals.set(entry.reviewId, ids);
    }
    previousOccurredAt = entry.occurredAt;
  }

  const dismissalEvents = receipt.independentReviewHistory.filter(
    entry => entry.state === 'DISMISSED'
  );
  for (const dismissal of receipt.independentReviewDismissalHistory) {
    const matches = dismissalEvents.filter(entry =>
      entry.reviewId === dismissal.reviewId &&
      entry.occurredAt === dismissal.dismissedAt
    );
    if (matches.length !== 1 || !originals.has(dismissal.reviewId)) {
      addUnique(errors, 'dismissal history does not match the pinned review history');
    }
  }
  for (const event of dismissalEvents) {
    const matches = receipt.independentReviewDismissalHistory.filter(dismissal =>
      dismissal.reviewId === event.reviewId &&
      dismissal.dismissedAt === event.occurredAt
    );
    if (matches.length !== 1) {
      addUnique(errors, 'dismissal history does not match the pinned review history');
    }
  }

  const offlineSource = sourceId(
    receipt,
    'laptop-offline-receipt',
    receipt.laptopOfflineReceiptId
  );
  const offline = receipt.laptopOfflineInterval;
  if (offlineSource === null ||
      offline.receiptId !== receipt.laptopOfflineReceiptId ||
      offline.sourceReferenceReceiptId !== receipt.laptopOfflineReceiptId ||
      !urlHas(offlineSource.immutableUrl, `/actions/runs/${receipt.cloudAgentRunId}`) ||
      offline.producerRunId !== receipt.cloudAgentRunId ||
      offline.producerJobId !== receipt.cloudAgentJobId ||
      offline.executionSource !== 'github-hosted' ||
      offline.producerIdentityProviderVerified !== true ||
      offline.offlineStartedAt > receipt.startedAt ||
      receipt.startedAt >= receipt.mergedAt ||
      receipt.mainHealthVerifiedAt < receipt.mergedAt ||
      offline.offlineEndedAt < receipt.mainHealthVerifiedAt) {
    addUnique(errors, 'hosted offline receipt does not cover the complete cycle');
  }
  if (sourceId(
    receipt,
    'review-history',
    receipt.independentReviewHistoryReceiptId
  ) === null ||
      sourceId(
        receipt,
        'review-dismissal-history',
        receipt.independentReviewDismissalHistoryReceiptId
      ) === null) {
    addUnique(errors, 'review history source reference mismatch');
  }

  const queueEntryIds = new Set();
  let previousAdmittedAt = -1;
  receipt.queueAdmissions.forEach((admission, index) => {
    const cited = reviewBySequence.get(admission.independentReviewSequence);
    const queueSource = sourceId(
      receipt,
      'queue-admission',
      admission.sourceReferenceReceiptId
    );
    const historyAtAdmission = effectiveReviewAt(
      admission.headSha,
      admission.admittedAt
    );
    const reviewSubmittedAtAdmission = receipt.independentReviewHistory.some(entry =>
      entry.occurredAt === admission.admittedAt
    );
    if (admission.admissionOrdinal !== index + 1 ||
        admission.admissionKind !== (index === 0 ? 'INITIAL' : 'REENTRY') ||
        admission.admittedAt <= previousAdmittedAt ||
        queueEntryIds.has(admission.mergeQueueEntryId) ||
        admission.admittedAt < offline.offlineStartedAt ||
        reviewSubmittedAtAdmission ||
        admission.reviewClearAt >= admission.admittedAt ||
        admission.requiredChecksSucceededAt >= admission.admittedAt ||
        admission.admittedAt > receipt.mergedAt ||
        cited === undefined ||
        cited.reviewId !== admission.independentReviewId ||
        admission.reviewClearAt < cited.occurredAt ||
        historyAtAdmission.summaries.size === 0 ||
        !reviewClearAt(admission.headSha, admission.admittedAt, cited) ||
        !reviewSourceMatches(admission.independentReviewReceiptId, cited) ||
        !checkReceiptsMatch(admission) ||
        queueSource === null ||
        !urlHas(queueSource.immutableUrl, `/issues/${receipt.pullRequestNumber}/timeline`)) {
      addUnique(errors, 'queue admission lacks preceding clear exact-head evidence');
    }
    previousAdmittedAt = admission.admittedAt;
    queueEntryIds.add(admission.mergeQueueEntryId);
  });

  const finalAdmission = receipt.queueAdmissions.at(-1);
  const finalReview = reviewBySequence.get(finalAdmission?.independentReviewSequence);
  if (finalAdmission === undefined ||
      finalReview === undefined ||
      finalAdmission.mergeQueueEntryId !== receipt.mergeQueueEntryId ||
      finalAdmission.headSha !== receipt.headSha ||
      finalAdmission.independentReviewId !== receipt.independentReviewId ||
      finalAdmission.independentReviewReceiptId !== receipt.independentReviewReceiptId ||
      finalReview.reviewerIdentity !== receipt.independentReviewerIdentity ||
      finalReview.reviewerIsBot !== receipt.independentReviewerIsBot ||
      finalReview.reviewedHeadSha !== receipt.reviewedHeadSha ||
      finalReview.state !== receipt.independentReviewDisposition ||
      finalReview.summary !== receipt.independentReviewSummary ||
      finalReview.summaryDisposition !== receipt.independentReviewSummaryDisposition ||
      finalReview.unresolvedSummaryFindings !==
        receipt.independentReviewUnresolvedSummaryFindings ||
      finalReview.blockingReviewCount !==
        receipt.independentReviewBlockingReviewCount ||
      !sameSet(finalAdmission.requiredCheckReceiptIds, receipt.requiredCheckReceiptIds) ||
      !sameSet(finalAdmission.requiredCheckRunIds, receipt.requiredCheckRunIds) ||
      !reviewClearAt(receipt.headSha, receipt.mergedAt, finalReview)) {
    addUnique(errors, 'cited review is not the effective current-head review');
  }
  return errors;
}

const canonicalize = value => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!plain(value)) return value;
  return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonicalize(value[key])])
  );
};

export function unattendedCycleReceiptSha256(receipt) {
  if (!plain(receipt)) return null;
  const {receiptSha256: ignored, ...body} = receipt;
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(body)))
    .digest('hex');
}

function admissionAttestationReady(attestation) {
  if (!plain(attestation) ||
      !dense(attestation.candidates) ||
      !attestation.candidates.every(plain) ||
      !plain(attestation.issue204) ||
      !plain(attestation.issue214) ||
      !plain(attestation.issue279) ||
      !plain(attestation.issue295) ||
      !plain(attestation.mainAndRulesetHealth) ||
      !plain(attestation.killSwitchAndRollback) ||
      !plain(attestation.ownerGo) ||
      !plain(attestation.repositoryCapacity) ||
      !plain(attestation.payerAndInstallation) ||
      !plain(attestation.zeroOverageHardStops)) return false;
  const issueProofs = [
    [attestation.issue204, 204],
    [attestation.issue214, 214],
    [attestation.issue279, 279],
    [attestation.issue295, 295]
  ];
  const candidateIssues = attestation.candidates.map(candidate => candidate.issueNumber);
  const laneReceiptIds = attestation.candidates.map(candidate => candidate.laneReceiptId);
  return attestation.candidates.length === 3 &&
    new Set(candidateIssues).size === 3 &&
    new Set(laneReceiptIds).size === 3 &&
    attestation.candidates.every(candidate =>
      positiveInteger(candidate.issueNumber) &&
      typeof candidate.name === 'string' &&
      candidate.name.trim().length > 0 &&
      candidate.disjoint === true &&
      receiptId(candidate.laneReceiptId)
    ) &&
    issueProofs.every(([proof, issueNumber]) =>
      proof.issueNumber === issueNumber &&
      proof.accepted === true &&
      receiptId(proof.receiptId)
    ) &&
    attestation.mainAndRulesetHealth.healthy === true &&
    commitSha(attestation.mainAndRulesetHealth.mainSha) &&
    attestation.mainAndRulesetHealth.rulesetId === 28054442 &&
    receiptId(attestation.mainAndRulesetHealth.receiptId) &&
    attestation.killSwitchAndRollback.killSwitchReady === true &&
    attestation.killSwitchAndRollback.rollbackReady === true &&
    receiptId(attestation.killSwitchAndRollback.killSwitchReceiptId) &&
    receiptId(attestation.killSwitchAndRollback.rollbackReceiptId) &&
    attestation.ownerGo.decision === 'GO' &&
    typeof attestation.ownerGo.ownerIdentity === 'string' &&
    attestation.ownerGo.ownerIdentity.trim().length > 0 &&
    receiptId(attestation.ownerGo.receiptId) &&
    attestation.repositoryCapacity.repository === 'Jamula/SoftwareFactory' &&
    attestation.repositoryCapacity.repositoryId === 1471342715 &&
    positiveInteger(attestation.repositoryCapacity.cloudAgentIncludedCapacity) &&
    positiveInteger(attestation.repositoryCapacity.sandboxIncludedCapacity) &&
    receiptId(attestation.repositoryCapacity.receiptId) &&
    typeof attestation.payerAndInstallation.payerIdentity === 'string' &&
    attestation.payerAndInstallation.payerIdentity.trim().length > 0 &&
    positiveInteger(attestation.payerAndInstallation.payerAccountId) &&
    positiveInteger(attestation.payerAndInstallation.installationId) &&
    typeof attestation.payerAndInstallation.installationIdentity === 'string' &&
    attestation.payerAndInstallation.installationIdentity.trim().length > 0 &&
    receiptId(attestation.payerAndInstallation.receiptId) &&
    attestation.zeroOverageHardStops.enabled === true &&
    attestation.zeroOverageHardStops.maximumIncrementalBilledUsdCents === 0 &&
    attestation.zeroOverageHardStops.maximumOverageUsdCents === 0 &&
    receiptId(attestation.zeroOverageHardStops.receiptId);
}

export function evaluateUnattendedCycleManifest(manifest) {
  if (!plain(manifest) ||
      !dense(manifest.cycles) ||
      !plain(manifest.scope) ||
      manifest.repository !== 'Jamula/SoftwareFactory' ||
      manifest.repositoryId !== 1471342715 ||
      manifest.issueNumber !== 259 ||
      manifest.requiredCycles !== 3 ||
      manifest.scope?.evidenceOnly !== true) {
    return {
      shadow: true,
      liveActivation: false,
      admitted: false,
      accepted: false,
      reason: 'EVIDENCE_UNKNOWN'
    };
  }
  if (manifest.status === 'BLOCKED') {
    return {
      shadow: true,
      liveActivation: false,
      admitted: false,
      accepted: false,
      reason: manifest.cycles.length === 0 &&
        manifest.accepted === false &&
        manifest.scope?.authorizesDispatch === false
        ? 'PRE_FLIGHT_READY_REQUIRED'
        : 'BLOCKED_MANIFEST_INVALID',
      acceptedCycles: 0,
      requiredCycles: 3
    };
  }
  const attestation = manifest.cohortAdmissionAttestation;
  if (!admissionAttestationReady(attestation)) {
    return {
      shadow: true,
      liveActivation: false,
      admitted: false,
      accepted: false,
      reason: 'PRE_FLIGHT_READY_REQUIRED'
    };
  }
  if (manifest.status !== 'PARTIAL' && manifest.status !== 'COMPLETE') {
    return {
      shadow: true,
      liveActivation: false,
      admitted: false,
      accepted: false,
      reason: 'MANIFEST_STATE_UNKNOWN'
    };
  }

  const candidateIssues = new Set(attestation.candidates.map(candidate => candidate.issueNumber));
  let predecessor = ZERO_SHA256;
  for (const [index, cycle] of manifest.cycles.entries()) {
    if (!plain(cycle) ||
        !data(cycle, ['source']) ||
        cycle.source !== 'github-hosted' ||
        cycle.cycleOrdinal !== index + 1 ||
        !candidateIssues.has(cycle.issueNumber) ||
        cycle.predecessorReceiptSha256 !== predecessor ||
        cycle.receiptSha256 !== unattendedCycleReceiptSha256(cycle) ||
        unattendedCycleInvariantErrors(cycle).length !== 0) {
      return {
        shadow: true,
        liveActivation: false,
        admitted: false,
        accepted: false,
        reason: 'CYCLE_RECEIPT_INVALID'
      };
    }
    predecessor = cycle.receiptSha256;
  }
  const complete = manifest.cycles.length === 3;
  const scenarioReady =
    manifest.cycles.filter(cycle => cycle.parallelCandidate === true).length >= 2 &&
    manifest.cycles.some(cycle => cycle.reviewFix === true) &&
    manifest.cycles.some(cycle => cycle.restartOrStop.exercised === true);
  const accepted = complete &&
    scenarioReady &&
    manifest.status === 'COMPLETE' &&
    manifest.accepted === true;
  return {
    shadow: true,
    liveActivation: false,
    admitted: true,
    accepted,
    reason: accepted
      ? 'THREE_CYCLE_RECEIPTS_COMPLETE'
      : manifest.cycles.length === 0
        ? 'PREFLIGHT_READY_NO_CYCLES'
        : !complete
          ? 'LIVE_CYCLES_PENDING'
          : 'SCENARIO_MISSING',
    acceptedCycles: manifest.cycles.length,
    requiredCycles: 3
  };
}
