import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  claimWorkQueueLease, createInMemoryWorkQueueRefStore, reconcileWorkQueueRunStates, renewWorkQueueLease
} from '../../tools/engineering-coordinator/work-queue-cas.mjs';
import {
  CHIEF_OF_STAFF_CONTRACT_VERSION,
  CHIEF_OF_STAFF_HOSTED_BLOCKERS,
  EXPLORATORY_FORECAST_MIN_SAMPLES,
  HOSTED_PERSISTENCE_PROOF_SCOPE,
  reconstructChiefOfStaff,
  createChiefOfStaffHandoff,
  createChiefOfStaffRecoveryReceipt,
  evaluateChiefOfStaffHostedPersistenceGate,
  resumeChiefOfStaffSession,
  verifyChiefOfStaffHostedResumeEvidence,
  coordinateChiefOfStaff,
  evaluateChiefOfStaffMilestones
} from '../../tools/engineering-coordinator/chief-of-staff.mjs';

const head = 'a'.repeat(40);
const altHead = 'c'.repeat(40);
const prHeadA = 'd'.repeat(40);
const prHeadB = 'e'.repeat(40);
const digest = 'b'.repeat(64);
const kinds = ['priority', 'milestone', 'ownership', 'dependency', 'blocker',
  'decision', 'evidence', 'approval'];

const assertSyntheticPlanDenial = (t, result, reason) => t.test(`synthetic plan denial: ${reason}`, () => {
  assert.equal(result.accepted, false);
  assert.equal(result.reason, reason);
  assert.deepEqual(result.scheduled, []);
});

const makeReferences = () => kinds.map((kind, index) => ({
  kind, id: index + 1, source: 'issue', sourceId: index + 11, digest
}));

const fixture = () => {
  const references = makeReferences();
  return {
    repositoryId: 7, headSha: head, nowMs: 1000, maxAgeMs: 100,
    handoff: {schemaVersion: 1, repositoryId: 7, headSha: head, createdAtMs: 950, references},
    observations: references.map(item => ({
      ...item, repositoryId: 7, observedAtMs: 960, state: 'current'
    }))
  };
};

const handoffInput = () => ({
  repositoryId: 7,
  repository: 'example-org/sample-repo',
  headSha: head,
  sequence: 4,
  generation: 2,
  createdAtMs: 950,
  maxAgeMs: 100,
  writer: {
    source: 'trusted-default-branch-workflow',
    workflowRunId: 5001,
    runAttempt: 1,
    actorType: 'github-actions'
  },
  references: makeReferences()
});

const resumeFixture = () => {
  const created = createChiefOfStaffHandoff(handoffInput());
  assert.equal(created.accepted, true);
  const serialized = JSON.parse(JSON.stringify(created.handoff));
  return {
    repositoryId: 7,
    repository: 'example-org/sample-repo',
    authorizedRepositoryIds: [7],
    headSha: head,
    nowMs: 1000,
    maxAgeMs: 200,
    minSequence: 4,
    minGeneration: 2,
    handoff: serialized,
    observations: makeReferences().map(item => ({
      ...item, repositoryId: 7, observedAtMs: 960, state: 'current'
    })),
    nonAuthoritativeHints: [
      {source: 'session-summary', kind: 'priority', id: 1, claimsApproval: false, claimsCompletion: false},
      {source: 'copilot-memory', kind: 'blocker', id: 5, claimsApproval: false, claimsCompletion: false}
    ]
  };
};

const hostedResumeFixture = () => {
  const created = createChiefOfStaffHandoff(handoffInput());
  assert.equal(created.accepted, true);
  const handoff = JSON.parse(JSON.stringify(created.handoff));
  const ref = 'refs/heads/work-queue';
  const preWriteOid = '8'.repeat(40);
  const postWriteOid = '9'.repeat(40);
  return {
    schemaVersion: 1,
    repositoryId: 7,
    repository: 'example-org/sample-repo',
    authorizedRepositoryIds: [7],
    defaultBranchRef: 'refs/heads/main',
    headSha: head,
    nowMs: 1000,
    maxAgeMs: 200,
    minSequence: 4,
    minGeneration: 2,
    writeRun: {
      evidenceSource: 'github-actions-run', repositoryId: 7, repository: 'example-org/sample-repo',
      host: 'github-hosted', workflowPath: '.github/workflows/chief-of-staff.yml',
      workflowRunId: 5001, runAttempt: 1, sourceRef: 'refs/heads/main',
      headSha: head, actorType: 'github-actions',
      conclusion: 'success', startedAtMs: 930, completedAtMs: 955
    },
    resumeRun: {
      evidenceSource: 'github-actions-run', repositoryId: 7, repository: 'example-org/sample-repo',
      host: 'github-hosted', workflowPath: '.github/workflows/chief-of-staff.yml',
      workflowRunId: 5002, runAttempt: 1, sourceRef: 'refs/heads/main',
      headSha: head, actorType: 'github-actions',
      conclusion: 'success', startedAtMs: 960, completedAtMs: 990,
      fetchedRecordOid: postWriteOid, fetchedAtMs: 970
    },
    store: {
      evidenceSource: 'github-protected-ref', repositoryId: 7, repository: 'example-org/sample-repo',
      ref, rulesetId: 28054442, protected: true, nonForceCasVerified: true,
      retentionDays: 30, leastPrivilegeVerified: true,
      preWriteOid, postWriteOid
    },
    record: {
      evidenceSource: 'github-ref-object', repositoryId: 7, repository: 'example-org/sample-repo',
      ref, objectId: postWriteOid, committedAtMs: 952, handoff
    },
    observations: makeReferences().map(item => ({
      ...item, repositoryId: 7, observedAtMs: 975, state: 'current'
    })),
    nonAuthoritativeHints: [],
    outcomes: {
      liveDispatchOccurred: false,
      liveMergeOccurred: false,
      credentialsProvisioned: false,
      telemetryExportOccurred: false,
      paidUsageMicros: 0
    }
  };
};

const recoveryReceiptFixture = () => {
  const hostedResumeEvidence = hostedResumeFixture();
  return {
    schemaVersion: 1,
    repositoryId: 7,
    repository: 'example-org/sample-repo',
    hostedResumeEvidence,
    runRecords: [
      {
        workflowRunId: 5001, runAttempt: 1, repositoryId: 7,
        repository: 'example-org/sample-repo', workerId: 'worker-write', workId: 'issue-214',
        idempotencyKey: 'chief-214-recovery', leaseGeneration: 2,
        leaseAcquiredAtMs: 935, leaseExpiresAtMs: 960,
        transition: 'stopped', transitionAtMs: 955, stopRequested: true,
        casUpdate: true, forceUpdate: false
      },
      {
        workflowRunId: 5002, runAttempt: 1, repositoryId: 7,
        repository: 'example-org/sample-repo', workerId: 'worker-resume', workId: 'issue-214',
        idempotencyKey: 'chief-214-recovery', leaseGeneration: 3,
        leaseAcquiredAtMs: 970, leaseExpiresAtMs: 1200,
        transition: 'restarted', transitionAtMs: 970, stopRequested: false,
        casUpdate: true, forceUpdate: false
      }
    ]
  };
};

const hostedPersistenceGateFixture = () => ({
  schemaVersion: 1,
  repositoryId: 7,
  repository: 'example-org/sample-repo',
  authorizedRepositoryIds: [7],
  defaultBranchRef: 'refs/heads/main',
  headSha: head,
  nowMs: 2000,
  maxAgeMs: 1000,
  controlPlane: {
    evidenceSource: 'github-read-only-control-plane',
    repositoryId: 7,
    repository: 'example-org/sample-repo',
    defaultBranchRef: 'refs/heads/main',
    headSha: head,
    observedAtMs: 1900,
    ref: 'refs/heads/work-queue',
    refPresent: true,
    refOid: '8'.repeat(40),
    rulesetId: 42,
    protected: true,
    nonForceCasVerified: true,
    retentionDays: 30,
    writerSource: 'owner-approved-broker',
    writerId: 'broker-214',
    writerRef: 'refs/heads/work-queue',
    writerCapabilities: ['read', 'write-non-force'],
    leastPrivilegeVerified: true,
    githubHostedExecutionVerified: true,
    persistEnabled: false,
    brokerConfigured: true,
    stopVerified: true,
    rollbackVerified: true
  },
  queueState: {
    evidenceSource: 'github-work-queue-state',
    repositoryId: 7,
    repository: 'example-org/sample-repo',
    ref: 'refs/heads/work-queue',
    refOid: '8'.repeat(40),
    observedAtMs: 1900,
    state: {schemaVersion: 1, protocol: 'v3', sequence: 0, nextGeneration: 1, entries: [], recoveryReceipts: []}
  },
  ownerApproval: {
    evidenceSource: 'github-owner-decision',
    repositoryId: 7,
    repository: 'example-org/sample-repo',
    approvalId: 9,
    scope: HOSTED_PERSISTENCE_PROOF_SCOPE,
    headSha: head,
    approved: true,
    revoked: false,
    approver: 'repo-owner',
    actorType: 'human',
    approvedAtMs: 1800,
    requester: 'proof-requester',
    writerId: 'broker-214',
    writerRef: 'refs/heads/work-queue',
    writerCapabilities: ['write-non-force', 'read'],
    authorizedApprovers: ['repo-owner']
  },
  budget: {...validBudget(), observedAtMs: 1900}
});

const queueEntry = (overrides = {}) => ({
  workId: '7:issue:214', targetType: 'issue', repository: 'example-org/sample-repo',
  repositoryId: 7, issueNumber: 214, pullNumber: null, headSha: null, lane: 'coordinator',
  ownedPaths: ['tools/engineering-coordinator/chief-of-staff.mjs'], status: 'leased',
  generation: 1, attempts: 1, maxAttempts: 3, workerId: 'worker-1', runId: 51, runAttempt: 1,
  claimedAtMs: 1800, leaseTtlMs: 100, leaseExpiresAtMs: 1900,
  maxExecutionMs: 1000, executionDeadlineMs: 2800, ...overrides
});

const validBudget = () => ({
  includedOnly: true,
  overageDisabled: true,
  authorityVerified: true,
  hardStopEnforced: true,
  paidUsageMicros: 0,
  remaining: 20,
  reserved: 2,
  active: 1,
  maxActive: 4,
  unitsPerRun: 3,
  observedAtMs: 980
});

const coordinateFixture = () => ({
  repositoryId: 7,
  repository: 'example-org/sample-repo',
  authorizedRepositoryIds: [7, 9],
  headSha: head,
  nowMs: 1000,
  maxAgeMs: 100,
  policy: {
    enabled: true,
    stop: false,
    maxConcurrentItems: 2,
    maxExecutionMs: 60000,
    requireIndependentReview: true,
    allowedApprovers: ['repo-owner', 'lead-reviewer'],
    budget: validBudget()
  },
  deliveries: [
    {deliveryId: 'del-1', repositoryId: 7, kind: 'issue', subjectId: 101, headSha: head, receivedAtMs: 990},
    {deliveryId: 'del-2', repositoryId: 7, kind: 'pull', subjectId: 201, headSha: head, receivedAtMs: 995}
  ],
  seenDeliveries: [
    {deliveryId: 'del-1', repositoryId: 7, kind: 'issue', subjectId: 101, headSha: head}
  ],
  claims: [],
  approvals: [],
  workItems: [
    {
      id: 1, issueNumber: 100, lane: 'core', ownedPaths: ['src/core'], priority: 0,
      state: 'accepted', dependencies: [], requiresOwnerApproval: false,
      reviewState: 'independent-approved', expectedPrHeadSha: head, prHeadSha: head, authorLogin: 'dev-a', expectedGeneration: 0
    },
    {
      id: 2, issueNumber: 101, lane: 'api', ownedPaths: ['src/api'], priority: 1,
      state: 'ready', dependencies: [1], requiresOwnerApproval: false,
      reviewState: 'pending-independent-review', expectedPrHeadSha: prHeadA, prHeadSha: prHeadA, authorLogin: 'dev-a', expectedGeneration: 0
    },
    {
      id: 3, issueNumber: 102, lane: 'ui', ownedPaths: ['src/ui'], priority: 2,
      state: 'ready', dependencies: [], requiresOwnerApproval: false,
      reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 0
    }
  ]
});

const milestoneFixture = () => ({
  repositoryId: 7,
  repository: 'example-org/sample-repo',
  authorizedRepositoryIds: [7],
  headSha: head,
  ownerAgreed: true,
  mutateMilestones: false,
  milestones: [
    {
      milestoneId: 1,
      repositoryId: 7,
      priorityOrder: 1,
      dependsOnMilestones: [],
      valueOutcomePresent: true,
      acceptanceCriteriaCount: 3,
      issueNumbers: [10, 11],
      ownerTargetMs: 10000,
      originalForecastMs: 9000,
      revisedForecastMs: 9500,
      comparableSampleCount: 5,
      closedIssueCount: 2,
      verifiedAcceptedIssueCount: 2,
      verifiedAcceptedMs: 9800
    },
    {
      milestoneId: 2,
      repositoryId: 7,
      priorityOrder: 2,
      dependsOnMilestones: [1],
      valueOutcomePresent: true,
      acceptanceCriteriaCount: 2,
      issueNumbers: [12, 13],
      ownerTargetMs: 20000,
      originalForecastMs: null,
      revisedForecastMs: null,
      comparableSampleCount: 2,
      closedIssueCount: 2,
      verifiedAcceptedIssueCount: 1,
      verifiedAcceptedMs: null
    }
  ],
  crossRepoLearning: {
    enabled: false,
    explicitOwnerConsent: false,
    separateFromDeliveryGo: true,
    singleCommitRevocable: true,
    sanitizedMetadataOnly: true,
    includePrivateData: false,
    transportVerified: false
  }
});

const reason = input => reconstructChiefOfStaff(input).reason;

test('reconstructs references after a synthetic serialized handoff without authorizing actions', () => {
  const input = fixture();
  const restored = JSON.parse(JSON.stringify(input));
  const result = reconstructChiefOfStaff(restored);
  assert.equal(result.reason, 'SYNTHETIC_CONTEXT_ONLY');
  assert.equal(result.accepted, true);
  assert.equal(result.shadow, true);
  assert.equal(result.liveDispatch, false);
  assert.equal(result.liveMerge, false);
  assert.deepEqual(result.references, input.handoff.references);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.references));
  assert.ok(result.references.every(Object.isFrozen));
  restored.handoff.references[0].id = 99;
  assert.equal(result.references[0].id, 1);
});

test('rejects malformed or unsafe context without executing getters or proxy traps', () => {
  let calls = 0;
  const accessor = fixture();
  Object.defineProperty(accessor, 'repositoryId', {enumerable: true, get() { calls++; return 7; }});
  const proxy = new Proxy(fixture(), {get() { calls++; throw Error('trap'); }});
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  for (const bad of [null, [], Object.create(null), accessor, proxy, revoked.proxy,
    {...fixture(), repositoryId: 0}, {...fixture(), headSha: 'bad'},
    {...fixture(), nowMs: -1}, {...fixture(), maxAgeMs: 0},
    {...fixture(), maxAgeMs: 86400001}, {...fixture(), extra: true}]) {
    assert.equal(reason(bad), 'INVALID_CONTEXT');
  }
  assert.equal(calls, 0);
});

test('rejects missing, malformed, stale, future, or cross-repository handoffs', () => {
  const input = fixture();
  const badArray = new Array(1);
  const badDescriptor = fixture();
  Object.defineProperty(badDescriptor.handoff, 'schemaVersion', {get() { throw Error('getter'); }});
  for (const handoff of [null, [], badDescriptor.handoff, {...input.handoff, schemaVersion: 2},
    {...input.handoff, repositoryId: 0}, {...input.handoff, headSha: 'bad'},
    {...input.handoff, createdAtMs: -1}, {...input.handoff, references: []},
    {...input.handoff, references: badArray}, {...input.handoff, references: Array(129).fill({})}]) {
    assert.equal(reason({...input, handoff}), 'INVALID_HANDOFF');
  }
  assert.equal(reason({...input, observations: null}), 'INVALID_HANDOFF');
  assert.equal(reason({...input, handoff: {...input.handoff, repositoryId: 8}}), 'REPOSITORY_MISMATCH');
  for (const change of [{headSha: altHead}, {createdAtMs: 899}, {createdAtMs: 1001}]) {
    assert.equal(reason({...input, handoff: {...input.handoff, ...change}}), 'STALE_HANDOFF');
  }
  assert.equal(reason({...input, handoff: {...input.handoff, createdAtMs: 900}}), 'SYNTHETIC_CONTEXT_ONLY');
});

test('rejects invalid and duplicate handoff references', () => {
  const input = fixture();
  const item = input.handoff.references[0];
  for (const bad of [null, new Proxy(item, {}), {...item, kind: 'unknown'},
    {...item, id: 0}, {...item, source: 'chat'}, {...item, sourceId: 0},
    {...item, digest: 'bad'}, {...item, extra: true}]) {
    assert.equal(reason({...input, handoff: {...input.handoff, references: [bad]}}), 'INVALID_REFERENCE');
  }
  assert.equal(reason({...input, handoff: {...input.handoff, references: [item, item]}}), 'DUPLICATE_REFERENCE');
});

test('fails closed on missing, conflicting, revoked, stale, duplicate and cross-repository observations', () => {
  const input = fixture();
  const item = input.observations[0];
  const replacing = change => ({...input, observations: [{...item, ...change}, ...input.observations.slice(1)]});
  assert.equal(reason({...input, observations: input.observations.slice(1)}), 'EVIDENCE_MISSING');
  assert.equal(reason({...input, observations: [item, item]}), 'DUPLICATE_OBSERVATION');
  assert.equal(reason(replacing({repositoryId: 8})), 'REPOSITORY_MISMATCH');
  assert.equal(reason(replacing({observedAtMs: 899})), 'STALE_OBSERVATION');
  assert.equal(reason(replacing({observedAtMs: 949})), 'STALE_OBSERVATION');
  assert.equal(reason(replacing({observedAtMs: 1001})), 'STALE_OBSERVATION');
  assert.equal(reason(replacing({observedAtMs: 950})), 'SYNTHETIC_CONTEXT_ONLY');
  assert.equal(reason(replacing({state: 'revoked'})), 'EVIDENCE_REVOKED');
  for (const change of [{kind: 'approval', id: 99}, {source: 'pull'},
    {sourceId: 42}, {digest: 'c'.repeat(64)}]) {
    assert.equal(reason(replacing(change)), 'EVIDENCE_CONFLICT');
  }
  for (const change of [{state: 'unknown'}, {repositoryId: 0}, {observedAtMs: -1}, {id: 0}]) {
    assert.equal(reason(replacing(change)), 'INVALID_OBSERVATION');
  }
});

test('creates provenance-bound handoff and resumes cleanly across synthetic cold session restart', () => {
  assert.equal(CHIEF_OF_STAFF_CONTRACT_VERSION, 1);
  assert.equal(EXPLORATORY_FORECAST_MIN_SAMPLES, 5);
  assert.ok(CHIEF_OF_STAFF_HOSTED_BLOCKERS.includes('SUPPORTED_HOSTED_EXECUTION_UNVERIFIED'));

  const created = createChiefOfStaffHandoff(handoffInput());
  assert.equal(created.accepted, true);
  assert.equal(created.reason, 'SYNTHETIC_HANDOFF_CREATED');
  assert.equal(created.digestAuthenticatesWriter, false);
  assert.equal(created.hostedPersistenceVerified, false);
  assert.equal(created.liveDispatch, false);
  assert.equal(created.liveMerge, false);
  assert.match(created.handoff.handoffDigest, /^[a-f0-9]{64}$/);

  const resumed = resumeChiefOfStaffSession(resumeFixture());
  assert.equal(resumed.accepted, true);
  assert.equal(resumed.reason, 'SYNTHETIC_RESUME_VERIFIED');
  assert.equal(resumed.shadow, true);
  assert.equal(resumed.liveDispatch, false);
  assert.equal(resumed.liveMerge, false);
  assert.equal(resumed.credentialsProvisioned, false);
  assert.equal(resumed.externalCallsMade, false);
  assert.equal(resumed.hostedPersistenceVerified, false);
  assert.equal(resumed.sequence, 4);
  assert.equal(resumed.generation, 2);
  assert.equal(resumed.reconstructedByKind.priority.length, 1);
  assert.equal(resumed.reconstructedByKind.approval.length, 1);
  assert.equal(resumed.nonAuthoritativeHintsIgnored.length, 2);
  assert.ok(resumed.nonAuthoritativeHintsIgnored.every(h => h.authoritative === false));
  assert.deepEqual(resumed.ownerDecisionRequests, []);
});

test('fresh processes reconstruct identical bounded coordinator state from serialized synthetic repository evidence', () => {
  const resume = resumeFixture();
  delete resume.handoff;
  resume.nonAuthoritativeHints = [];
  const coordination = coordinateFixture();
  coordination.workItems[2].requiresOwnerApproval = true;
  const moduleUrl = new URL('../../tools/engineering-coordinator/chief-of-staff.mjs', import.meta.url).href;
  const source = `
    import {readFileSync} from 'node:fs';
    import {
      createChiefOfStaffHandoff, resumeChiefOfStaffSession,
      coordinateChiefOfStaff, evaluateChiefOfStaffMilestones
    } from ${JSON.stringify(moduleUrl)};
    const evidence = JSON.parse(readFileSync(0, 'utf8'));
    if (process.argv[1] === 'write') {
      const created = createChiefOfStaffHandoff(evidence.handoffInput);
      if (!created.accepted) throw new Error(created.reason);
      evidence.resume.handoff = created.handoff;
      delete evidence.handoffInput;
    }
    process.stdout.write(JSON.stringify({
      pid: process.pid,
      evidence,
      state: {
        resume: resumeChiefOfStaffSession(evidence.resume),
        coordination: coordinateChiefOfStaff(evidence.coordination),
        milestones: evaluateChiefOfStaffMilestones(evidence.milestones)
      }
    }));
  `;
  const directory = mkdtempSync(join(tmpdir(), 'chief-of-staff-restart-'));
  const run = (mode, input) => {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, mode], {
      cwd: directory,
      env: process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {},
      input: JSON.stringify(input),
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 1024 * 1024
    });
    assert.ifError(child.error);
    assert.equal(child.signal, null);
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stderr, '');
    return JSON.parse(child.stdout);
  };
  try {
    const written = run('write', {handoffInput: handoffInput(), resume, coordination, milestones: milestoneFixture()});
    const restarted = run('resume', written.evidence);
    assert.notEqual(written.pid, process.pid);
    assert.notEqual(restarted.pid, process.pid);
    assert.notEqual(restarted.pid, written.pid);
    assert.deepEqual(restarted.state, written.state);
    assert.equal(restarted.state.resume.reason, 'SYNTHETIC_RESUME_VERIFIED');
    assert.equal(restarted.state.resume.sequence, 4);
    assert.equal(restarted.state.resume.generation, 2);
    assert.deepEqual(restarted.state.resume.references, makeReferences());
    assert.deepEqual(Object.keys(restarted.state.resume.reconstructedByKind), kinds);
    for (const kind of kinds) {
      assert.deepEqual(restarted.state.resume.reconstructedByKind[kind], makeReferences().filter(ref => ref.kind === kind));
    }
    assert.deepEqual(restarted.state.resume.nonAuthoritativeHintsIgnored, []);
    assert.equal(restarted.state.resume.hostedPersistenceVerified, false);
    assert.deepEqual(restarted.state.coordination.scheduled.map(item => item.issueNumber), [101]);
    assert.deepEqual(restarted.state.coordination.deduplicatedDeliveryIds, ['del-1']);
    assert.deepEqual(restarted.state.coordination.blockedItems, [{id: 3, issueNumber: 102, reason: 'APPROVAL_REQUIRED'}]);
    assert.equal(restarted.state.coordination.ownerDecisionRequests[0].code, 'APPROVAL_REQUIRED');
    assert.deepEqual(restarted.state.milestones.milestones.map(item => item.status),
      ['verified-accepted', 'closed-pending-verification']);
    assert.equal(restarted.state.milestones.ownerDecisionRequests[0].code, 'MILESTONE_CLOSURE_NOT_ACCEPTED');
    for (const result of Object.values(restarted.state)) {
      assert.equal(result.accepted, true);
      assert.equal(result.shadow, true);
      assert.equal(result.liveDispatch, false);
      assert.equal(result.liveMerge, false);
    }
    const missing = structuredClone(written.evidence);
    missing.resume.observations = [];
    const denied = run('resume', missing).state.resume;
    assert.equal(denied.accepted, false);
    assert.equal(denied.reason, 'EVIDENCE_MISSING');
    assert.equal(denied.ownerDecisionRequests[0].code, 'EVIDENCE_MISSING');
    assert.equal(denied.hostedPersistenceVerified, false);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('hosted persistence gate binds exact repository, head, owner approval, and $0 capacity without activating', () => {
  const base = hostedPersistenceGateFixture();
  const result = evaluateChiefOfStaffHostedPersistenceGate(base);
  assert.equal(result.reason, 'HOSTED_PERSISTENCE_GATE_SATISFIED');
  assert.equal(result.ready, true);
  assert.equal(result.accepted, false);
  assert.equal(result.evidenceValidated, true);
  assert.equal(result.hostedPersistenceVerified, false);
  assert.equal(result.independentGitHubAttestationRequired, true);
  assert.equal(result.liveActivation, false);
  assert.equal(result.liveDispatch, false);
  assert.equal(result.liveMerge, false);
  assert.equal(result.credentialsProvisioned, false);
  assert.equal(result.externalCallsMade, false);
  assert.equal(result.requiredHostedRuns, 2);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.ownerDecisionRequests, []);
  assert.equal(result.persistEnabled, undefined);
  assert.equal(base.controlPlane.persistEnabled, false);
});

test('hosted persistence gate reports every current owner action instead of claiming readiness', () => {
  const base = hostedPersistenceGateFixture();
  base.controlPlane = {
    ...base.controlPlane,
    refPresent: false,
    refOid: null,
    rulesetId: 0,
    protected: false,
    nonForceCasVerified: false,
    retentionDays: 0,
    writerSource: 'unconfigured',
    writerId: null,
    writerRef: null,
    writerCapabilities: [],
    leastPrivilegeVerified: false,
    githubHostedExecutionVerified: false,
    persistEnabled: false,
    brokerConfigured: false,
    stopVerified: false,
    rollbackVerified: false
  };
  base.queueState = {...base.queueState, refOid: null};
  base.ownerApproval = {
    ...base.ownerApproval,
    approvalId: 0,
    approved: false,
    approver: null,
    actorType: null,
    approvedAtMs: 0,
    requester: null,
    writerId: null,
    writerRef: null,
    writerCapabilities: [],
    authorizedApprovers: []
  };
  base.budget = {...base.budget, remaining: 1, reserved: 0, unitsPerRun: 1};

  const result = evaluateChiefOfStaffHostedPersistenceGate(base);
  assert.equal(result.reason, 'HOSTED_PERSISTENCE_GATE_BLOCKED');
  assert.equal(result.ready, false);
  assert.deepEqual(result.blockers, [
    'SUPPORTED_HOSTED_EXECUTION_UNVERIFIED',
    'PROTECTED_WORK_QUEUE_REF_MISSING',
    'WORK_QUEUE_REF_PROTECTION_UNVERIFIED',
    'WORK_QUEUE_NON_FORCE_CAS_UNVERIFIED',
    'WORK_QUEUE_RETENTION_UNVERIFIED',
    'DURABLE_CAS_WRITER_UNVERIFIED',
    'PERSISTENCE_ACTIVATION_UNVERIFIED',
    'HOSTED_STOP_ROLLBACK_UNVERIFIED',
    'INSUFFICIENT_INCLUDED_CAPACITY',
    'OWNER_LIVE_ACTIVATION_REQUIRED'
  ]);
  assert.equal(result.ownerDecisionRequests.length, result.blockers.length);
  assert.ok(result.ownerDecisionRequests.every(request =>
    request.repositoryId === base.repositoryId && request.headSha === base.headSha &&
    typeof request.actionRequired === 'string' && request.actionRequired.length > 0));
});

test('hosted persistence gate fails closed on malformed, stale, conflicting, or unsafe evidence', () => {
  const base = hostedPersistenceGateFixture();
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate(null).reason,
    'INVALID_HOSTED_PERSISTENCE_GATE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, authorizedRepositoryIds: [8]
  }).reason, 'UNAUTHORIZED_REPOSITORY');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, controlPlane: {...base.controlPlane, repositoryId: 8}
  }).reason, 'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, controlPlane: {...base.controlPlane, headSha: altHead}
  }).reason, 'HOSTED_CONTROL_PLANE_HEAD_MISMATCH');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, nowMs: 3000
  }).reason, 'STALE_HOSTED_CONTROL_PLANE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, controlPlane: {...base.controlPlane, ref: 'refs/heads/main'}
  }).reason, 'INVALID_HOSTED_CONTROL_PLANE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, defaultBranchRef: 'refs/heads/work-queue',
    controlPlane: {...base.controlPlane, defaultBranchRef: 'refs/heads/work-queue'}
  }).reason, 'HOSTED_WORK_QUEUE_REF_DEFAULT_BRANCH');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, controlPlane: {...base.controlPlane, defaultBranchRef: 'refs/heads/work-queue'}
  }).reason, 'HOSTED_WORK_QUEUE_REF_DEFAULT_BRANCH');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, controlPlane: {...base.controlPlane, refPresent: false}
  }).reason, 'INVALID_HOSTED_CONTROL_PLANE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, ownerApproval: {...base.ownerApproval, approvedAtMs: 2001}
  }).reason, 'FUTURE_HOSTED_OWNER_APPROVAL');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, ownerApproval: {...base.ownerApproval, approvedAtMs: 999}
  }).reason, 'STALE_HOSTED_OWNER_APPROVAL');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, ownerApproval: {...base.ownerApproval, scope: 'live-production-activation'}
  }).reason, 'INVALID_HOSTED_OWNER_APPROVAL');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, budget: {...base.budget, hardStopEnforced: false}
  }).blockers.includes('HOSTED_ZERO_COST_GATE_UNVERIFIED'), true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, ownerApproval: {...base.ownerApproval, revoked: true}
  }).blockers.includes('OWNER_LIVE_ACTIVATION_REQUIRED'), true);
});

test('hosted gate binds writer identity and exact ref-scoped capabilities to approval', () => {
  const base = hostedPersistenceGateFixture();
  const check = (control, approval) => evaluateChiefOfStaffHostedPersistenceGate({
    ...base, controlPlane: {...base.controlPlane, ...control},
    ownerApproval: {...base.ownerApproval, ...approval}
  });
  for (const change of [
    {writerId: 'different-broker'}, {writerRef: 'refs/heads/other'},
    {writerCapabilities: ['read']}, {writerCapabilities: ['read', 'admin']},
    {writerCapabilities: ['read', 'read']}
  ]) {
    assert.equal(check({}, change).reason, change.writerCapabilities?.includes('admin') ||
      change.writerCapabilities?.length === 2 && change.writerCapabilities[0] === change.writerCapabilities[1]
      ? 'INVALID_HOSTED_OWNER_APPROVAL' : 'HOSTED_WRITER_MISMATCH');
  }
  assert.equal(check({writerId: null}, {}).reason, 'HOSTED_WRITER_MISMATCH');
  assert.equal(check({writerRef: 'refs/heads/other'}, {}).reason, 'HOSTED_WRITER_MISMATCH');
  assert.equal(check({writerCapabilities: ['read']}, {}).reason, 'HOSTED_WRITER_MISMATCH');
  assert.equal(check({writerCapabilities: ['read', 'write-non-force']},
    {writerCapabilities: ['write-non-force', 'read']}).ready, true);
});

test('hosted gate validates fresh bound queue evidence and blocks active, terminal, expired and malformed records', () => {
  const base = hostedPersistenceGateFixture();
  const check = (queue, control = {}) => {
    const {entries, ...other} = queue;
    return evaluateChiefOfStaffHostedPersistenceGate({
      ...base, queueState: {...base.queueState, ...other,
        ...(entries === undefined ? {} : {state: {...base.queueState.state, entries,
          sequence: entries.reduce((total, item) => total + (Number.isSafeInteger(item?.attempts) ? item.attempts : 1) +
            (item?.status && item.status !== 'leased' ? 1 : 0), 0),
          nextGeneration: entries.every(item => Number.isSafeInteger(item?.generation))
            ? Math.max(2, ...entries.map(item => item.generation + 1)) : 2}})},
      controlPlane: {...base.controlPlane, ...control}
    });
  };
  assert.equal(check({entries: [queueEntry({leaseExpiresAtMs: 2100})]}).reason, 'HOSTED_PERSISTENCE_GATE_BLOCKED');
  const active = check({entries: [queueEntry({leaseExpiresAtMs: 2100})]});
  assert.equal(active.evidenceValidated, true);
  assert.equal(active.ownerDecisionRequests[0].code, 'ACTIVE_WORK_QUEUE_ENTRY');
  assert.equal(active.ownerDecisionRequests[0].repositoryId, base.repositoryId);
  assert.equal(check({entries: [queueEntry()]}).blockers.includes('EXPIRED_UNRECOVERED_WORK_QUEUE_ENTRY'), true);
  for (const status of ['completed', 'cancelled', 'exhausted'])
    assert.equal(check({entries: [queueEntry(status === 'exhausted'
      ? {status, attempts: 3, generation: 3, priorRuns: [{runId: 49, runAttempt: 1}, {runId: 50, runAttempt: 1}]}
      : {status})]}).blockers.includes('TERMINAL_WORK_QUEUE_ENTRY'), true);
  assert.equal(check({entries: [queueEntry({status: 'requeued'})]}).ready, true);
  assert.equal(check({entries: [queueEntry({status: 'requeued', leaseExpiresAtMs: 1901})]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', attempts: 3})]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: Array.from({length: 129}, (_, index) => queueEntry({
    workId: `7:issue:${214 + index}`, issueNumber: 214 + index, status: 'requeued', generation: index + 1,
    lane: `lane-${index}`, ownedPaths: [`src/${index}`]
  }))}).ready, true);
  assert.equal(check({entries: Array.from({length: 250}, (_, index) => queueEntry({
    workId: `7:issue:${214 + index}`, issueNumber: 214 + index, status: 'requeued', generation: index + 1,
    lane: `lane-${index}`, ownedPaths: [`src/${index}`]
  }))}).ready, true);
  assert.equal(check({entries: Array.from({length: 251}, (_, index) => queueEntry({
    workId: `7:issue:${214 + index}`, issueNumber: 214 + index, status: 'requeued', generation: index + 1,
    lane: `lane-${index}`, ownedPaths: [`src/${index}`]
  }))}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'unknown'})]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({leaseExpiresAtMs: 2100}), {}]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({repositoryId: 8, workId: '8:issue:214'})]}).reason,
    'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(check({entries: [queueEntry({repository: 'another/repo'})]}).reason, 'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(check({entries: [queueEntry({
    claimedAtMs: 1901, leaseExpiresAtMs: 2100, executionDeadlineMs: 2901
  })]}).reason, 'HOSTED_QUEUE_CLOCK_SKEW');
  assert.equal(check({entries: [queueEntry({leaseExpiresAtMs: 1799})]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued'}), queueEntry({status: 'requeued'})]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  for (const field of ['repositoryId', 'repository', 'ref', 'refOid', 'observedAtMs']) {
    const values = {repositoryId: 8, repository: 'another/repo', ref: 'refs/heads/other',
      refOid: '9'.repeat(40), observedAtMs: 999};
    assert.notEqual(check({[field]: values[field]}).ready, true);
  }
  assert.equal(check({observedAtMs: 999}).reason, 'STALE_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry()]}, {refPresent: false, refOid: null}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  const nested = {...base.controlPlane, queueState: base.queueState};
  const {queueState, ...withoutQueue} = base;
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...withoutQueue, controlPlane: nested}).ready, true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, controlPlane: nested}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate(withoutQueue).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, queueState: {...base.queueState, refOid: null}
  }).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const absent = {...base, controlPlane: {...base.controlPlane, refPresent: false, refOid: null},
    queueState: {...base.queueState, refOid: null}};
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate(absent).blockers.includes('PROTECTED_WORK_QUEUE_REF_MISSING'), true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...absent, queueState: {...absent.queueState, state: null}
  }).blockers.includes('PROTECTED_WORK_QUEUE_REF_MISSING'), true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...absent, queueState: {...absent.queueState, state: null, renewalEvidence: []}
  }).blockers.includes('PROTECTED_WORK_QUEUE_REF_MISSING'), true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...absent, queueState: {...absent.queueState, state: null, renewalEvidence: [{}]}
  }).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({state: null}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
});

test('hosted gate validates complete queue generation, protocol, recovery receipts and archived repository isolation', () => {
  const base = hostedPersistenceGateFixture();
  const state = base.queueState.state;
  const receipt = {
    workId: '7:issue:214', repositoryId: 7, targetType: 'issue', runState: 'lease_expired',
    conclusion: null, previousRunId: 51, previousRunAttempt: 1, previousGeneration: 1,
    reclaimedGeneration: 2, attempts: 1, maxAttempts: 3, outcome: 'requeued', reclaimedAtMs: 1900
  };
  const historyEntry = queueEntry({status: 'requeued', generation: 3, attempts: 2,
    claimedAtMs: 1900, executionDeadlineMs: 2900, priorRuns: [{runId: 50, runAttempt: 1}]});
  const check = changes => {
    const receipts = changes.recoveryReceipts;
    const entry = changes.entries === undefined && Array.isArray(receipts) && receipts.length === 1 &&
      receipts[0]?.outcome === 'requeued' && receipts[0].workId === '7:issue:214'
      ? [queueEntry({status: 'requeued', generation: 2, claimedAtMs: 1700, leaseExpiresAtMs: 1800,
        executionDeadlineMs: 2700})] : undefined;
    const entries = changes.entries ?? entry ?? [];
    const minimum = entries.reduce((total, item) => total + (Number.isSafeInteger(item?.attempts) ? item.attempts : 1) +
      (item?.status && item.status !== 'leased' ? 1 : 0), 0) +
      (changes.archivedTerminal?.length ?? 0) * 2;
    return evaluateChiefOfStaffHostedPersistenceGate({
      ...base, queueState: {...base.queueState, state: {...state,
        ...(entry ? {entries: entry} : {}),
        sequence: Math.max(state.sequence, Array.isArray(receipts) ? 10 : 0,
          minimum), ...changes}}
    });
  };
  for (const changes of [{schemaVersion: 2}, {protocol: 'v5'}, {sequence: -1}, {nextGeneration: 0},
    {entries: [queueEntry()], nextGeneration: 1}, {recoveryReceipts: [{}]}, {archivedTerminal: [{}]}]) {
    assert.equal(check(changes).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  }
  assert.equal(check({sequence: Number.MAX_SAFE_INTEGER, nextGeneration: 2}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({protocol: 'v4'}).ready, true);
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [receipt]}).ready, true);
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, runState: 'run_terminal'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, runState: 'run_terminal', conclusion: 'failure'}]}).ready, true);
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, conclusion: 'success'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, outcome: 'completed'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, runState: 'run_terminal', conclusion: 'success'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, runState: 'run_terminal',
    conclusion: 'success', outcome: 'completed'}]}).blockers.includes('TERMINAL_WORK_QUEUE_ENTRY'), true);
  assert.equal(check({nextGeneration: 5, recoveryReceipts: [{...receipt, runState: 'run_terminal',
    conclusion: 'success', outcome: 'completed', attempts: 3, previousGeneration: 3, reclaimedGeneration: 4,
    maxAttempts: 2}]}).blockers.includes('TERMINAL_WORK_QUEUE_ENTRY'), true);
  assert.equal(check({sequence: 0, nextGeneration: 2, entries: [queueEntry()]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 1, nextGeneration: 2, entries: [queueEntry({status: 'requeued'})]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 3, nextGeneration: 3, entries: [
    queueEntry({status: 'requeued', generation: 1}),
    queueEntry({status: 'requeued', generation: 2, workId: '7:issue:215', issueNumber: 215})
  ]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 2, nextGeneration: 3, entries: [
    queueEntry({status: 'requeued', generation: 1}),
    queueEntry({status: 'leased', generation: 2, workId: '7:issue:215', issueNumber: 215, leaseExpiresAtMs: 2100})
  ]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 0, nextGeneration: 2}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 1, nextGeneration: 1}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 1, nextGeneration: 3, entries: [
    queueEntry({generation: 1}), queueEntry({workId: '7:issue:215', issueNumber: 215, generation: 2})
  ]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 1, nextGeneration: 3, entries: [queueEntry({generation: 1})],
    archivedTerminal: [{workId: '7:issue:215', status: 'completed'}]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, attempts: 3}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 5, recoveryReceipts: [{...receipt, attempts: 3, previousGeneration: 3,
    reclaimedGeneration: 4, outcome: 'exhausted'}]}).blockers.includes('TERMINAL_WORK_QUEUE_ENTRY'), true);
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, attempts: 2, outcome: 'exhausted'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, attempts: 2, previousGeneration: 1}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', attempts: 2, generation: 1,
    priorRuns: [{runId: 50, runAttempt: 1}]})], nextGeneration: 3}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 2, recoveryReceipts: [receipt]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, repositoryId: 8}]}).reason,
    'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, workId: '8:issue:214'}]}).reason,
    'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, reclaimedAtMs: 1901}]}).reason,
    'HOSTED_QUEUE_CLOCK_SKEW');
  assert.equal(check({sequence: 2, archivedTerminal: [{workId: '7:issue:214', status: 'completed'}]}).blockers
    .includes('TERMINAL_WORK_QUEUE_ENTRY'), true);
  assert.equal(check({sequence: 2, archivedTerminal: [{workId: '8:issue:214', status: 'completed'}]}).reason,
    'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(check({entries: [queueEntry({status: 'requeued'})],
    archivedTerminal: [{workId: '7:issue:214', status: 'completed'}], sequence: 4, nextGeneration: 2}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 2, leaseTtlMs: 50})],
    nextGeneration: 3, recoveryReceipts: [{...receipt, reclaimedAtMs: 1850}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 2, claimedAtMs: 1700,
    leaseExpiresAtMs: 1800, executionDeadlineMs: 2700})],
    nextGeneration: 3, recoveryReceipts: [receipt]}).ready, true);
  assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 2, leaseExpiresAtMs: 1800})],
    nextGeneration: 3, recoveryReceipts: [{...receipt, reclaimedAtMs: 1899}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 2, leaseExpiresAtMs: 1800})],
    nextGeneration: 3, recoveryReceipts: [{...receipt, outcome: 'completed'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  for (const changes of [{targetType: 'pull_request'}, {previousRunId: 52},
    {previousRunAttempt: 2}, {attempts: 2}, {maxAttempts: 4}]) {
    assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 2, leaseExpiresAtMs: 1800})],
      nextGeneration: 3, recoveryReceipts: [{...receipt, ...changes}]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  }
  assert.equal(check({entries: [queueEntry({status: 'requeued', attempts: 2})]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', attempts: 2, generation: 2,
    priorRuns: [{runId: 50, runAttempt: 1}]})], nextGeneration: 3}).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check({entries: [queueEntry({status: 'requeued', attempts: 3, generation: 3,
    priorRuns: [{runId: 50, runAttempt: 1}]})], nextGeneration: 4}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 2})],
    nextGeneration: 3, recoveryReceipts: [{...receipt, reclaimedAtMs: Symbol('bad')}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 2, leaseExpiresAtMs: 1800})],
    nextGeneration: 3, recoveryReceipts: [receipt, receipt]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 5, recoveryReceipts: [
    receipt, {...receipt, previousRunId: 52, previousGeneration: 1, reclaimedGeneration: 3}
  ]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 5, recoveryReceipts: [
    {...receipt, reclaimedAtMs: 1850}, {...receipt, previousRunId: 52, previousGeneration: 3, reclaimedGeneration: 4, attempts: 2}
  ], entries: [queueEntry({status: 'requeued', generation: 4, attempts: 2,
    priorRuns: [{runId: 51, runAttempt: 1}], runId: 52, claimedAtMs: 1850, leaseTtlMs: 50,
    executionDeadlineMs: 2850})]}).ready, true);
  assert.equal(check({nextGeneration: 6, recoveryReceipts: [
    {...receipt, reclaimedAtMs: 1850}, {...receipt, previousRunId: 52, previousGeneration: 3,
      reclaimedGeneration: 4, attempts: 2, reclaimedAtMs: 1800}
  ], entries: [queueEntry({status: 'requeued', generation: 5, attempts: 3, claimedAtMs: 1900,
    executionDeadlineMs: 2900, priorRuns: [{runId: 51, runAttempt: 1}, {runId: 52, runAttempt: 1}]})]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 7, recoveryReceipts: [
    {...receipt, previousGeneration: 2, reclaimedGeneration: 3, attempts: 2},
    {...receipt, previousRunId: 52, previousGeneration: 4, reclaimedGeneration: 5, attempts: 1}
  ], entries: [queueEntry({status: 'requeued', generation: 6, attempts: 3,
    priorRuns: [{runId: 51, runAttempt: 1}, {runId: 52, runAttempt: 1}]})]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [{...historyEntry, claimedAtMs: 1800, executionDeadlineMs: 2800}],
    nextGeneration: 4, recoveryReceipts: [
    {...receipt, previousRunId: 50, reclaimedGeneration: 2, reclaimedAtMs: 1850}
  ]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 5, recoveryReceipts: [
    {...receipt, reclaimedGeneration: 3},
    {...receipt, workId: '7:issue:215', previousRunId: 52, previousGeneration: 2, reclaimedGeneration: 3}
  ], entries: [queueEntry({status: 'requeued', generation: 3}),
    queueEntry({status: 'requeued', generation: 4, workId: '7:issue:215', issueNumber: 215,
      attempts: 2, claimedAtMs: 1900, executionDeadlineMs: 2900,
      priorRuns: [{runId: 52, runAttempt: 1}]})]}).reason, 'HOSTED_QUEUE_GENERATION_CONFLICT');
  assert.equal(check({nextGeneration: 5, recoveryReceipts: [
    receipt, {...receipt, workId: '7:issue:215', previousRunId: 52, previousGeneration: 3,
      reclaimedGeneration: 4, runState: 'launch_failed'}
  ], entries: [queueEntry({status: 'requeued', generation: 2}),
    queueEntry({status: 'requeued', generation: 4, workId: '7:issue:215', issueNumber: 215, runId: 52,
      claimedAtMs: 1900, leaseExpiresAtMs: 1900, executionDeadlineMs: 2900})]}).ready, true);
  assert.equal(check({nextGeneration: 5, recoveryReceipts: [
    receipt, {...receipt, workId: '7:issue:215', previousRunId: 52, reclaimedGeneration: 3}
  ], entries: [queueEntry({status: 'requeued', generation: 2}),
    queueEntry({status: 'requeued', generation: 3, workId: '7:issue:215', issueNumber: 215, runId: 52,
      lane: 'other', ownedPaths: ['src/other']})]}).reason,
    'HOSTED_QUEUE_GENERATION_CONFLICT');
  assert.equal(check({entries: [queueEntry({status: 'requeued', generation: 1})],
    nextGeneration: 3, recoveryReceipts: [receipt]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [historyEntry], nextGeneration: 4, recoveryReceipts: [
    {...receipt, previousRunId: 52, reclaimedGeneration: 2}
  ]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [historyEntry], nextGeneration: 4, recoveryReceipts: [
    {...receipt, previousRunId: 50, reclaimedGeneration: 2}
  ]}).ready, true);
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, targetType: 'pull_request'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, workId: '7:unknown:214'}]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({sequence: 0, nextGeneration: 3, recoveryReceipts: [receipt]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'completed', generation: 2})], nextGeneration: 3,
    recoveryReceipts: [{...receipt, runState: 'run_terminal', conclusion: 'success', outcome: 'completed',
      maxAttempts: 4}]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'completed', generation: 4, attempts: 3,
    priorRuns: [{runId: 49, runAttempt: 1}, {runId: 50, runAttempt: 1}]})], nextGeneration: 5,
    recoveryReceipts: [{...receipt, runState: 'run_terminal', conclusion: 'success', outcome: 'completed',
      attempts: 3, previousGeneration: 3, reclaimedGeneration: 4, maxAttempts: 2}]}).blockers
    .includes('TERMINAL_WORK_QUEUE_ENTRY'), true);
  assert.equal(check({entries: [queueEntry({status: 'exhausted', generation: 4, attempts: 3,
    priorRuns: [{runId: 49, runAttempt: 1}, {runId: 50, runAttempt: 1}]})], nextGeneration: 5,
    recoveryReceipts: [{...receipt, outcome: 'exhausted', attempts: 3, previousGeneration: 3,
      reclaimedGeneration: 4, maxAttempts: 4}]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({status: 'exhausted', generation: 3, attempts: 2,
    priorRuns: [{runId: 50, runAttempt: 1}]})], nextGeneration: 4}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  let coerced = 0;
  const badLimit = {get valueOf() { coerced++; return () => 4; }};
  for (const maxAttempts of [Symbol('bad'), badLimit]) {
    assert.equal(check({entries: [queueEntry({status: 'exhausted', generation: 4, attempts: 3,
      priorRuns: [{runId: 49, runAttempt: 1}, {runId: 50, runAttempt: 1}]})],
      nextGeneration: 5, recoveryReceipts: [{...receipt, outcome: 'exhausted', attempts: 3,
        previousGeneration: 3, reclaimedGeneration: 4, maxAttempts}]}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  }
  assert.equal(coerced, 0);
  assert.equal(check({nextGeneration: 3, recoveryReceipts: [{...receipt, targetType: 'pull_request',
    workId: `7:pr:214:${head}`}], entries: [queueEntry({status: 'requeued', generation: 2,
    targetType: 'pull_request', workId: `7:pr:214:${head}`, issueNumber: null, pullNumber: 214, headSha: head})]}).ready, true);
  assert.equal(check({nextGeneration: 3, entries: [], recoveryReceipts: [receipt]}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check({entries: [queueEntry({workId: '7:issue:214'}), queueEntry({workId: '7:issue:215', issueNumber: 215})],
    nextGeneration: 3}).reason, 'HOSTED_QUEUE_GENERATION_CONFLICT');
  assert.equal(check({entries: [queueEntry({workId: '7:issue:215', issueNumber: 215, generation: 2})],
    nextGeneration: 3, recoveryReceipts: [receipt]}).reason, 'HOSTED_QUEUE_GENERATION_CONFLICT');
});

test('hosted queue sequence covers validated claims and only receipt-backed atomic recoveries', () => {
  const base = hostedPersistenceGateFixture();
  const work = (index, overrides = {}) => queueEntry({
    workId: `7:issue:${214 + index}`, issueNumber: 214 + index, lane: `lane-${index}`,
    ownedPaths: [`src/${index}`], ...overrides
  });
  const receipt = (index, previousGeneration, reclaimedGeneration, changes = {}) => ({
    workId: `7:issue:${214 + index}`, repositoryId: 7, targetType: 'issue', runState: 'lease_expired',
    conclusion: null, previousRunId: 51, previousRunAttempt: 1, previousGeneration, reclaimedGeneration,
    attempts: 1, maxAttempts: 3, outcome: 'requeued', reclaimedAtMs: 1900, ...changes
  });
  const check = (sequence, entries, recoveryReceipts = [], archivedTerminal = []) =>
    evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState, state: {
      ...base.queueState.state, sequence, nextGeneration: Math.max(1, ...entries.map(entry => entry.generation + 1),
        ...recoveryReceipts.map(item => item.reclaimedGeneration + 1)), entries, recoveryReceipts,
      ...(archivedTerminal.length ? {archivedTerminal} : {})
    }}});
  const retry = work(0, {status: 'requeued', attempts: 2, generation: 2, priorRuns: [{runId: 50, runAttempt: 1}]});
  assert.equal(check(2, [retry]).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(3, [retry]).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(3, [work(0, {status: 'requeued'}), work(1, {status: 'requeued', generation: 2})]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(4, [work(0, {status: 'requeued'}), work(1, {status: 'requeued', generation: 2})]).ready, true);
  assert.equal(check(4, [work(0, {status: 'requeued', ownedPaths: ['src/a']}),
    work(1, {status: 'requeued', generation: 2, ownedPaths: ['src/a/file.mjs']})]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  const disjoint = Array.from({length: 250}, (_, index) => work(index, {
    status: 'requeued', generation: index + 1, claimedAtMs: index * 2, leaseTtlMs: 1,
    leaseExpiresAtMs: index * 2 + 1, maxExecutionMs: 1000, executionDeadlineMs: index * 2 + 1000,
    ownedPaths: Array.from({length: 64}, (_, path) => `src/${index}/${path}`)
  }));
  assert.equal(check(500, disjoint).ready, true);
  assert.equal(check(4, [queueEntry({status: 'requeued'}), queueEntry({status: 'requeued', generation: 2,
    workId: '7:issue:215', issueNumber: 215})]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [work(0, {status: 'requeued', generation: 2, claimedAtMs: 1800,
    leaseExpiresAtMs: 1800, executionDeadlineMs: 2800})], [receipt(0, 1, 2)]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState, state: {
    ...base.queueState.state, sequence: 3, nextGeneration: 3,
    entries: [work(0, {status: 'requeued', generation: 2, claimedAtMs: 1700,
      leaseExpiresAtMs: 1800, executionDeadlineMs: 2700})], recoveryReceipts: [receipt(0, 1, 2)]
  }, renewalEvidence: [{workId: '7:issue:214', generation: 1, sequence: 2, renewedAtMs: 1800}]}}).reason,
  'INVALID_HOSTED_QUEUE_EVIDENCE');
  const current = work(0, {status: 'requeued', generation: 2, claimedAtMs: 1700,
    leaseExpiresAtMs: 1800, executionDeadlineMs: 2700});
  const leased = work(1, {status: 'leased', generation: 3, claimedAtMs: 1900,
    leaseExpiresAtMs: 2100, executionDeadlineMs: 2900});
  assert.equal(check(2, [current, leased]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(1, [current, leased], [receipt(0, 1, 2)]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.deepEqual(check(2, [current, leased], [receipt(0, 1, 2)]).blockers, ['ACTIVE_WORK_QUEUE_ENTRY']);
  assert.equal(check(2, [current, leased], [receipt(0, 1, 2, {reclaimedAtMs: 1899})]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(2, [current, leased], [receipt(0, 1, 2, {runState: 'run_terminal', conclusion: 'failure'})]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  const batchedEntries = [work(0, {status: 'requeued', generation: 3, claimedAtMs: 1700,
    leaseExpiresAtMs: 1800, executionDeadlineMs: 2700}),
    work(1, {status: 'requeued', generation: 4, claimedAtMs: 1700,
      leaseExpiresAtMs: 1800, executionDeadlineMs: 2700})];
  const batchedReceipts = [receipt(0, 1, 3), receipt(1, 2, 4)];
  assert.equal(check(2, batchedEntries, batchedReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(3, batchedEntries, batchedReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(3, batchedEntries, [batchedReceipts[0], {...batchedReceipts[1], reclaimedAtMs: 1899}]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [batchedEntries[0], {...batchedEntries[1], generation: 5}],
    [batchedReceipts[0], {...batchedReceipts[1], reclaimedGeneration: 5}]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const history = work(0, {status: 'requeued', generation: 3, attempts: 2, claimedAtMs: 1900,
    executionDeadlineMs: 2900, priorRuns: [{runId: 50, runAttempt: 1}]});
  const prior = receipt(0, 1, 2, {previousRunId: 50});
  assert.equal(check(3, [history], [prior]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(4, [history], [prior]).ready, true);
  const laterRetry = work(1, {status: 'requeued', generation: 5, attempts: 2, runId: 53,
    claimedAtMs: 1900, leaseExpiresAtMs: 1900, executionDeadlineMs: 2900,
    priorRuns: [{runId: 52, runAttempt: 1}]});
  const earlierRecovery = receipt(1, 3, 4, {previousRunId: 52, reclaimedAtMs: 1850});
  assert.equal(check(5, [current, laterRetry], [receipt(0, 1, 2), earlierRecovery]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(6, [current, laterRetry], [receipt(0, 1, 2), earlierRecovery]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(5, [current, laterRetry], [receipt(0, 1, 2), {...earlierRecovery, reclaimedAtMs: 1900}]).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(3, [work(0, {status: 'requeued', generation: 2, claimedAtMs: 1900,
    leaseExpiresAtMs: 1900, executionDeadlineMs: 2900})], [receipt(0, 1, 2, {reclaimedAtMs: 1850})]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  const ordinaryJump = work(1, {status: 'requeued', generation: 43, attempts: 2, runId: 53, claimedAtMs: 1900,
    leaseExpiresAtMs: 1900, executionDeadlineMs: 2900, priorRuns: [{runId: 52, runAttempt: 1}],
    predecessorOwnership: {generation: 40, harness: null, agentLogin: null, expiresAtMs: 1800,
      nonTerminal: true, reclaimedBotClaim: false}});
  const ordinaryReceipts = [receipt(0, 1, 2),
    receipt(1, 42, 43, {previousRunId: 53, attempts: 2, runState: 'launch_failed'})];
  assert.equal(check(4, [current, ordinaryJump], ordinaryReceipts).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(5, [current, ordinaryJump], ordinaryReceipts).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(2, [work(0, {generation: 1, claimedAtMs: 1900, leaseExpiresAtMs: 2000,
    executionDeadlineMs: 2900}), work(1, {generation: 2, claimedAtMs: 1800, leaseExpiresAtMs: 1900,
    executionDeadlineMs: 2800})]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [work(0, {status: 'requeued', generation: 3, claimedAtMs: 1900,
    leaseExpiresAtMs: 1900, executionDeadlineMs: 2900}),
    work(1, {status: 'requeued', generation: 4, claimedAtMs: 1800, leaseExpiresAtMs: 1800,
      executionDeadlineMs: 2800})], [receipt(0, 1, 3), receipt(1, 2, 4)]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [work(0, {status: 'requeued', generation: 2})]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState, state: {
    ...base.queueState.state, sequence: 3, nextGeneration: 3, entries: [work(0, {status: 'requeued', generation: 1})]
  }}}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState, state: {
    ...base.queueState.state, sequence: 1, nextGeneration: 1000000, entries: [work(0)]
  }}}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(2, [work(0, {status: 'requeued', generation: 1, leaseTtlMs: 50})]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [work(0, {status: 'requeued', generation: 1, leaseTtlMs: 50})]).ready, true);
  const predecessor = (generation, changes = {}) => ({
    generation, harness: null, agentLogin: null, expiresAtMs: 1800, nonTerminal: true,
    reclaimedBotClaim: false, ...changes
  });
  const bot = {harness: 'copilot-cloud-agent', agentLogin: 'copilot-swe-agent[bot]', reclaimedBotClaim: true};
  let coerced = 0;
  const badGeneration = {get valueOf() { coerced++; return () => 2; }};
  assert.equal(check(4, [work(1, {status: 'requeued', generation: 3, harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]', predecessorOwnership: predecessor(2, bot)})],
  [receipt(1, badGeneration, 3)]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(coerced, 0);
  const renewedQueue = {...base.queueState.state, sequence: 5, nextGeneration: 5,
    entries: [work(0, {status: 'requeued', generation: 3}), work(1, {status: 'requeued', generation: 4})],
    recoveryReceipts: [receipt(0, 1, 3), receipt(1, 2, 4, {reclaimedAtMs: 1901})]};
  const renewalQueue = sequence => evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState,
    observedAtMs: 1901, state: renewedQueue, renewalEvidence: [{workId: '7:issue:215', generation: 2, sequence, renewedAtMs: 1850}]}});
  assert.equal(renewalQueue(2).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(renewalQueue(3).ready, true);
  const orderedRenewal = {...renewedQueue, entries: [
    work(0, {status: 'requeued', generation: 3, claimedAtMs: 1700, leaseExpiresAtMs: 1900, executionDeadlineMs: 2700}),
    work(1, {status: 'requeued', generation: 4, claimedAtMs: 1850, leaseExpiresAtMs: 1950, executionDeadlineMs: 2850})
  ], recoveryReceipts: renewedQueue.recoveryReceipts.map((value, index) => ({...value, reclaimedAtMs: index ? 1950 : 1949}))};
  const orderedResult = evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState,
    observedAtMs: 1950, state: orderedRenewal,
    renewalEvidence: [{workId: '7:issue:214', generation: 1, sequence: 2, renewedAtMs: 1800}]}});
  assert.equal(orderedResult.ready, true, JSON.stringify(orderedResult));
  const recoveryOrder = (sequence, renewalTime = 2000) => evaluateChiefOfStaffHostedPersistenceGate({...base,
    queueState: {...base.queueState, observedAtMs: 2000, state: {...base.queueState.state, sequence: 4,
      nextGeneration: 4, entries: [
        work(0, {status: 'requeued', generation: 2, claimedAtMs: 1700, leaseExpiresAtMs: 1800, executionDeadlineMs: 2700}),
        work(1, {generation: 3, claimedAtMs: 1900, leaseExpiresAtMs: 2100, executionDeadlineMs: 2900})
      ], recoveryReceipts: [receipt(0, 1, 2, {runState: 'launch_failed', reclaimedAtMs: 1800})]},
      renewalEvidence: [{workId: '7:issue:215', generation: 3, sequence, renewedAtMs: renewalTime}]}});
  assert.equal(recoveryOrder(3).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(recoveryOrder(4).blockers.includes('ACTIVE_WORK_QUEUE_ENTRY'), true);
  assert.equal(recoveryOrder(3, 1800).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const historicalRenewal = evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState,
    observedAtMs: 2000, state: {...base.queueState.state, sequence: 4, nextGeneration: 5, entries: [
      work(0, {status: 'requeued', generation: 4, attempts: 2, claimedAtMs: 2000, leaseExpiresAtMs: 2000,
        executionDeadlineMs: 3000, priorRuns: [{runId: 51, runAttempt: 1}]}),
      work(1, {generation: 3, claimedAtMs: 1700, leaseExpiresAtMs: 2100, executionDeadlineMs: 2700})
    ], recoveryReceipts: [receipt(0, 1, 2, {runState: 'launch_failed', reclaimedAtMs: 1800})]},
    renewalEvidence: [{workId: '7:issue:215', generation: 3, sequence: 3, renewedAtMs: 1850}]}});
  assert.equal(historicalRenewal.reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const grouped = evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState,
    observedAtMs: 2000, state: {...base.queueState.state, sequence: 5, nextGeneration: 6, entries: [
      work(0, {status: 'requeued', generation: 3, claimedAtMs: 1700, leaseExpiresAtMs: 1800, executionDeadlineMs: 2700}),
      work(2, {status: 'requeued', generation: 4, claimedAtMs: 1700, leaseExpiresAtMs: 1800, executionDeadlineMs: 2700}),
      work(1, {generation: 5, claimedAtMs: 1850, leaseExpiresAtMs: 2100, executionDeadlineMs: 2850})
    ], recoveryReceipts: [receipt(0, 1, 3, {runState: 'launch_failed', reclaimedAtMs: 1800}),
      receipt(2, 2, 4, {runState: 'launch_failed', reclaimedAtMs: 1800})]},
    renewalEvidence: [{workId: '7:issue:215', generation: 5, sequence: 5, renewedAtMs: 1900}]}});
  assert.equal(grouped.blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState, state: {
    ...base.queueState.state, sequence: 4, nextGeneration: 2, entries: [work(0, {leaseExpiresAtMs: 2100})]
  }, renewalEvidence: [{workId: '7:issue:214', generation: 1, sequence: 2, renewedAtMs: 1850},
    {workId: '7:issue:214', generation: 1, sequence: 3, renewedAtMs: 1800}]}}).reason,
  'INVALID_HOSTED_QUEUE_EVIDENCE');
  const ambiguousOrder = evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState,
    observedAtMs: 2000, state: {...base.queueState.state, sequence: 5, nextGeneration: 3, entries: [
      work(0, {generation: 1, claimedAtMs: 1700, leaseExpiresAtMs: 2100, executionDeadlineMs: 2700}),
      work(1, {generation: 2, claimedAtMs: 1900, leaseExpiresAtMs: 2100, executionDeadlineMs: 2900})
    ]}, renewalEvidence: [{workId: '7:issue:214', generation: 1, sequence: 4, renewedAtMs: 1800}]}});
  assert.equal(ambiguousOrder.blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  const fenceQueue = {...base.queueState,
    observedAtMs: 1400, state: {...base.queueState.state, sequence: 6, nextGeneration: 6, entries: [
      work(0, {status: 'requeued', generation: 2, claimedAtMs: 1000, leaseExpiresAtMs: 1100, executionDeadlineMs: 2000}),
      work(1, {status: 'requeued', generation: 5, claimedAtMs: 1100, leaseExpiresAtMs: 1200, executionDeadlineMs: 2100}),
      work(2, {status: 'requeued', generation: 4, claimedAtMs: 1200, leaseExpiresAtMs: 1300, executionDeadlineMs: 2200})
    ], recoveryReceipts: [
      receipt(0, 1, 2, {runState: 'lease_expired', reclaimedAtMs: 1100}),
      receipt(1, 3, 5, {runState: 'launch_failed', reclaimedAtMs: 1250})
    ]}};
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: fenceQueue}).ready, true);
  const claimFencing = evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...fenceQueue,
    renewalEvidence: [{workId: '7:issue:216', generation: 4, sequence: 5, renewedAtMs: 1300}]}});
  assert.equal(claimFencing.ready, true, JSON.stringify(claimFencing));
  const externalOne = work(1, {status: 'requeued', generation: 3, harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]', predecessorOwnership: predecessor(1, bot)});
  const externalOneReceipt = receipt(1, 2, 3, {runState: 'launch_failed'});
  assert.equal(check(3, [work(0, {leaseExpiresAtMs: 2100}), externalOne], [externalOneReceipt]).blockers
    .includes('ACTIVE_WORK_QUEUE_ENTRY'), true);
  assert.equal(check(3, [externalOne], [externalOneReceipt]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const externalEntry = work(1, {status: 'requeued', generation: 42, claimedAtMs: 1100,
    leaseExpiresAtMs: 1100, executionDeadlineMs: 2100, harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]', predecessorOwnership: predecessor(40, {...bot, expiresAtMs: 1100})});
  const externalReceipt = receipt(1, 41, 42, {runState: 'launch_failed', reclaimedAtMs: 1150});
  assert.equal(check(3, [externalEntry], [externalReceipt]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const aRecovery = receipt(0, 1, 2, {runState: 'launch_failed', reclaimedAtMs: 1800});
  const bRecovery = receipt(1, 41, 42, {runState: 'launch_failed', reclaimedAtMs: 1900});
  const a = work(0, {status: 'requeued', generation: 2, claimedAtMs: 1700,
    leaseExpiresAtMs: 1800, executionDeadlineMs: 2700});
  const b = {...externalEntry, claimedAtMs: 1900, leaseExpiresAtMs: 1900, executionDeadlineMs: 2900};
  const c = work(2, {generation: 3, claimedAtMs: 1850, leaseExpiresAtMs: 2100, executionDeadlineMs: 2850});
  assert.equal(check(5, [a, b, c], [aRecovery, bRecovery]).blockers.includes('ACTIVE_WORK_QUEUE_ENTRY'), true);
  assert.equal(check(5, [a, b], [aRecovery, bRecovery]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const human = {...externalEntry, generation: 43, attempts: 2, runId: 53, claimedAtMs: 1900,
    leaseExpiresAtMs: 1900, executionDeadlineMs: 2900, agentLogin: 'human-owner',
    priorRuns: [{runId: 52, runAttempt: 1}], predecessorOwnership: predecessor(40,
      {harness: 'copilot-cloud-agent', agentLogin: 'human-owner', reclaimedBotClaim: false})};
  assert.equal(check(3, [human], [receipt(1, 42, 43, {previousRunId: 53, attempts: 2,
    runState: 'launch_failed'})]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const retryBot = work(0, {status: 'requeued', generation: 5, attempts: 2, runId: 53, claimedAtMs: 1900,
    leaseExpiresAtMs: 1900, executionDeadlineMs: 2900, harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]', priorRuns: [{runId: 52, runAttempt: 1}],
    predecessorOwnership: predecessor(1, {...bot, expiresAtMs: 1800})});
  const intervening = work(1, {status: 'requeued', generation: 3, claimedAtMs: 1800,
    leaseExpiresAtMs: 1800, executionDeadlineMs: 2800});
  assert.equal(check(5, [retryBot, intervening], [
    receipt(1, 2, 3, {runState: 'launch_failed'}),
    receipt(0, 4, 5, {previousRunId: 53, attempts: 2, runState: 'launch_failed'})
  ]).ready, true);
  assert.equal(check(3, [work(0, {status: 'requeued', generation: 2,
    predecessorOwnership: predecessor(1)})]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(4, [work(0, {status: 'requeued', generation: 2}),
    work(1, {status: 'requeued', generation: 3, harness: 'copilot-cloud-agent',
      agentLogin: 'copilot-swe-agent[bot]', predecessorOwnership: predecessor(2,
        {harness: 'copilot-cloud-agent', agentLogin: 'copilot-swe-agent[bot]', reclaimedBotClaim: true})})]).reason,
    'HOSTED_PERSISTENCE_GATE_SATISFIED');
  const predecessorRetry = work(1, {status: 'requeued', generation: 3, attempts: 2,
    claimedAtMs: 1900, leaseExpiresAtMs: 1900, executionDeadlineMs: 2900,
    priorRuns: [{runId: 50, runAttempt: 1}], predecessorOwnership: predecessor(2)});
  assert.equal(check(3, [predecessorRetry]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const renewal = (sequence, renewedAtMs) => ({workId: predecessorRetry.workId, generation: 3, sequence, renewedAtMs});
  const renewalGate = evidence => evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState,
    state: {...base.queueState.state, sequence: 4, nextGeneration: 4, entries: [predecessorRetry]}, renewalEvidence: [evidence]}});
  assert.equal(renewalGate(renewal(2, 1900)).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(renewalGate(renewal(3, 1901)).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [{...predecessorRetry, predecessorOwnership: predecessor(2, {nonTerminal: false})}]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [{...predecessorRetry, predecessorOwnership: predecessor(2, {expiresAtMs: 1901})}]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  const predecessorReceipt = receipt(1, 1, 2, {previousRunId: 50});
  assert.equal(check(4, [predecessorRetry], [predecessorReceipt]).ready, true);
  assert.equal(check(4, [{...predecessorRetry, predecessorOwnership: predecessor(1)}],
    [predecessorReceipt]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(4, [{...predecessorRetry, predecessorOwnership: predecessor(2, {expiresAtMs: 1900})}],
    [{...predecessorReceipt, reclaimedAtMs: 1899}]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(4, [predecessorRetry], [{...predecessorReceipt, runState: 'run_terminal',
    conclusion: 'failure', outcome: 'exhausted', attempts: 1, maxAttempts: 1}]).reason,
  'INVALID_HOSTED_QUEUE_EVIDENCE');
  const recoveredRetry = {...predecessorRetry, generation: 4, runId: 53,
    predecessorOwnership: predecessor(2)};
  const recoveredReceipt = receipt(1, 3, 4, {previousRunId: 53, attempts: 2, runState: 'launch_failed'});
  assert.equal(check(4, [recoveredRetry], [predecessorReceipt, recoveredReceipt]).ready, true);
  assert.equal(check(4, [{...recoveredRetry, predecessorOwnership: predecessor(3)}], [recoveredReceipt]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(4, [{...recoveredRetry, attempts: 3,
    priorRuns: [{runId: 50, runAttempt: 1}, {runId: 52, runAttempt: 1}],
    predecessorOwnership: predecessor(1)}]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const colliding = {...predecessorRetry, predecessorOwnership: predecessor(1)};
  assert.equal(check(5, [work(0, {status: 'requeued'}), colliding]).reason, 'HOSTED_QUEUE_GENERATION_CONFLICT');
  assert.equal(check(5, [colliding, work(0, {status: 'requeued'})]).reason, 'HOSTED_QUEUE_GENERATION_CONFLICT');
  assert.equal(check(5, [colliding], [receipt(0, 1, 2)]).reason, 'HOSTED_QUEUE_GENERATION_CONFLICT');
  assert.equal(check(6, [predecessorRetry, work(0, {status: 'requeued', generation: 4, attempts: 2,
    priorRuns: [{runId: 50, runAttempt: 1}], predecessorOwnership: predecessor(2)})]).reason,
  'HOSTED_QUEUE_GENERATION_CONFLICT');
  const ceilingReceipt = receipt(1, 1, 2, {previousRunId: 50, maxAttempts: 2});
  const ceilingRetry = work(1, {status: 'requeued', generation: 3, attempts: 2, runId: 53,
    claimedAtMs: 1900, leaseExpiresAtMs: 1900, executionDeadlineMs: 2900,
    priorRuns: [{runId: 50, runAttempt: 1}]});
  assert.equal(check(5, [ceilingRetry], [ceilingReceipt]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.deepEqual(check(5, [{...ceilingRetry, status: 'exhausted', maxAttempts: 2}], [ceilingReceipt]).blockers,
    ['TERMINAL_WORK_QUEUE_ENTRY']);
  assert.equal(check(5, [ceilingRetry], [ceilingReceipt, receipt(1, 3, 4,
    {previousRunId: 53, attempts: 2, maxAttempts: 3})]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const terminal = {workId: '7:issue:214', status: 'completed'};
  assert.equal(check(2, [leased], [], [terminal]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.deepEqual(check(3, [leased], [], [terminal]).blockers, ['ACTIVE_WORK_QUEUE_ENTRY', 'TERMINAL_WORK_QUEUE_ENTRY']);
  const terminalReceipt = receipt(0, 1, 2, {runState: 'run_terminal', conclusion: 'success', outcome: 'completed'});
  assert.equal(check(1, [], [terminalReceipt]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.deepEqual(check(2, [], [terminalReceipt]).blockers, ['TERMINAL_WORK_QUEUE_ENTRY']);
  assert.deepEqual(check(2, [], [terminalReceipt], [terminal]).blockers, ['TERMINAL_WORK_QUEUE_ENTRY']);
  assert.equal(check(2, [leased], [terminalReceipt], [terminal]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(3, [], [{...terminalReceipt, outcome: 'exhausted', attempts: 3, maxAttempts: 3,
    previousGeneration: 3, reclaimedGeneration: 4, conclusion: 'failure'}], [terminal]).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState, state: {
    ...base.queueState.state, sequence: 4, nextGeneration: 3, entries: [
      work(0, {status: 'requeued', generation: 1}),
      work(1, {generation: 2, claimedAtMs: 1800, leaseExpiresAtMs: 2100})
    ]}, renewalEvidence: [{workId: '7:issue:215', generation: 2, sequence: 3, renewedAtMs: 1900}]}}).reason,
    'INVALID_HOSTED_QUEUE_EVIDENCE');
  const largeEntries = Array.from({length: 250}, (_, index) =>
    work(index, {status: 'requeued', generation: index + 1}));
  assert.equal(check(251, largeEntries).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(499, largeEntries).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(check(500, largeEntries).ready, true);
  const largeReceipts = Array.from({length: 250}, (_, index) => receipt(index, index + 1, index + 251));
  const recoveredEntries = largeEntries.map((entry, index) => ({...entry, generation: index + 251,
    claimedAtMs: 1700, leaseExpiresAtMs: 1800, executionDeadlineMs: 2700}));
  assert.equal(check(250, recoveredEntries, largeReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(251, recoveredEntries, largeReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(251, recoveredEntries, largeReceipts.slice(0, 249)).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const partial = check(252, recoveredEntries, largeReceipts.slice(0, 249));
  assert.equal(partial.reason, 'INVALID_HOSTED_QUEUE_EVIDENCE', JSON.stringify(partial));
  const timedEntries = Array.from({length: 250}, (_, index) => work(index, {status: 'requeued',
    generation: index + 251, claimedAtMs: 1000, leaseTtlMs: 1000, leaseExpiresAtMs: 1100 + index,
    maxExecutionMs: 10000, executionDeadlineMs: 11000}));
  const timedReceipts = Array.from({length: 249}, (_, index) => receipt(index + 1, index + 2, index + 252,
    {runState: 'launch_failed', reclaimedAtMs: 1101 + index}));
  timedEntries[249] = {...timedEntries[249], generation: 502, attempts: 2, runId: 52, claimedAtMs: 1500,
    leaseExpiresAtMs: 1600, executionDeadlineMs: 11500, priorRuns: [{runId: 51, runAttempt: 1}]};
  timedReceipts.push(receipt(249, 501, 502, {runState: 'launch_failed', previousRunId: 52,
    attempts: 2, reclaimedAtMs: 1600}));
  assert.equal(check(501, timedEntries, timedReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(502, timedEntries, timedReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  const capped = Array.from({length: 248}, (_, index) => receipt(1000 + index, 6 + index * 2, 7 + index * 2,
    {runState: 'run_terminal', conclusion: 'success', outcome: 'completed', reclaimedAtMs: 1900}));
  const cappedRetry = work(1, {status: 'requeued', generation: 5, attempts: 2, runId: 53, claimedAtMs: 1900,
    leaseExpiresAtMs: 1900, executionDeadlineMs: 2900, priorRuns: [{runId: 52, runAttempt: 1}]});
  const cappedReceipts = [receipt(0, 1, 2), receipt(1, 4, 5,
    {previousRunId: 53, attempts: 2, runState: 'launch_failed'}), ...capped];
  assert.equal(check(499, [current, cappedRetry], cappedReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(check(1000, [current, cappedRetry], cappedReceipts).reason, 'HOSTED_PERSISTENCE_GATE_BLOCKED');
  const cappedResult = check(500, [current, cappedRetry], cappedReceipts);
  assert.deepEqual(cappedResult.blockers, ['TERMINAL_WORK_QUEUE_ENTRY', 'HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'],
    JSON.stringify(cappedResult));
  const uncertainReceipts = [cappedReceipts[1], ...capped, receipt(1248, 502, 503,
    {runState: 'run_terminal', conclusion: 'success', outcome: 'completed', reclaimedAtMs: 1900})];
  assert.equal(check(502, [current, cappedRetry], uncertainReceipts).blockers
    .includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
});

test('hosted queue preserves producer claim-time fencing after claimant recovery and retry', async () => {
  const base = hostedPersistenceGateFixture();
  let refStore = createInMemoryWorkQueueRefStore();
  const config = {
    schemaVersion: 1, project: {key: 'sample', repository: base.repository, defaultBranch: 'main'},
    execution: {enabled: true, mode: 'shadow', stop: false},
    limits: {maxConcurrentLanes: 3, leaseMs: 1000, maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 10},
    adapters: {workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite'},
    lanes: [{id: 'first', owners: ['src/a'], prompt: 'docs/a.md'},
      {id: 'second', owners: ['src/b'], prompt: 'docs/b.md'},
      {id: 'third', owners: ['src/c'], prompt: 'docs/c.md'}]
  };
  const candidate = (index, runId) => ({
    targetType: 'issue', repository: base.repository, repositoryId: base.repositoryId, issueNumber: 214 + index,
    lane: ['first', 'second', 'third'][index], ownedPaths: [`src/${['a', 'b', 'c'][index]}/file.mjs`],
    workerId: 'worker-1', runId, leaseTtlMs: 100, maxExecutionMs: 1000
  });
  const claim = async (index, runId, nowMs) =>
    claimWorkQueueLease({refStore, config, candidate: candidate(index, runId), nowMs});
  const recover = async (entry, nowMs) => reconcileWorkQueueRunStates({refStore, nowMs, observedRuns: [{
    workId: entry.workId, runId: entry.runId, runAttempt: entry.runAttempt,
    leaseGeneration: entry.generation, runState: 'launch_failed'
  }]});
  const gate = (sequence = undefined) => {
    const snapshot = refStore.readRef();
    return evaluateChiefOfStaffHostedPersistenceGate({...base,
      controlPlane: {...base.controlPlane, refOid: snapshot.oid},
      queueState: {...base.queueState, refOid: snapshot.oid, observedAtMs: 2000,
        state: sequence === undefined ? snapshot.state : {...snapshot.state, sequence}}});
  };
  assert.equal((await claim(0, 51, 1000)).ok, true);
  const second = await claim(1, 52, 1100);
  assert.equal(second.ok, true);
  assert.equal(second.lease.generation, 3);
  assert.equal(refStore.readRef().state.sequence, 2);
  assert.equal((await recover(second.lease, 1150)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 3);
  assert.equal(gate().ready, true);
  assert.equal(gate(2).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const retried = await claim(1, 53, 1950);
  assert.equal(retried.ok, true);
  assert.equal(retried.lease.attempts, 2);
  assert.equal(refStore.readRef().state.sequence, 4);
  assert.deepEqual(gate().blockers, ['ACTIVE_WORK_QUEUE_ENTRY', 'HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED']);
  assert.equal(gate(3).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal((await recover(retried.lease, 1960)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 5);
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(4).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);

  refStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claim(0, 51, 1000)).ok, true);
  const first = await claim(1, 52, 1100);
  assert.equal(first.ok, true);
  assert.equal(first.lease.generation, 3);
  const receiptFreeRetry = await claim(1, 53, 1300);
  assert.equal(receiptFreeRetry.ok, true);
  assert.equal(receiptFreeRetry.lease.generation, 4);
  assert.equal(refStore.readRef().state.recoveryReceipts.length, 1);
  assert.equal((await recover(receiptFreeRetry.lease, 1350)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 4);
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(3).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);

  refStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claim(0, 51, 1000)).ok, true);
  assert.equal((await claim(1, 52, 1100)).ok, true);
  assert.equal((await claim(1, 53, 1300)).ok, true);
  const retryLease = refStore.readRef().state.entries.find(entry => entry.issueNumber === 215);
  assert.equal((await recover(retryLease, 1350)).ok, true);
  const thirdClaim = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 54), nowMs: 1950,
    githubIssue: {number: 215, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}});
  assert.equal(thirdClaim.ok, true);
  assert.equal(thirdClaim.lease.attempts, 3);
  assert.equal(thirdClaim.lease.predecessorOwnership.generation, 5);
  assert.equal(refStore.readRef().state.sequence, 5);
  assert.deepEqual(gate().blockers, ['ACTIVE_WORK_QUEUE_ENTRY', 'HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED']);
  assert.equal(gate(4).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);

  refStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claim(0, 51, 1000)).ok, true);
  assert.equal((await claim(1, 52, 1100)).ok, true);
  const ordinaryRetry = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 53), nowMs: 1300,
    githubIssue: {number: 215, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}});
  assert.equal(ordinaryRetry.ok, true);
  assert.equal(ordinaryRetry.lease.predecessorOwnership.harness, null);
  assert.equal(ordinaryRetry.lease.predecessorOwnership.agentLogin, null);
  assert.equal(ordinaryRetry.lease.predecessorOwnership.generation, 3);
  assert.equal((await recover(ordinaryRetry.lease, 1350)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 4);
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(3).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);

  refStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claim(0, 51, 1000)).ok, true);
  assert.equal((await claim(1, 52, 1100)).ok, true);
  assert.equal((await claim(2, 54, 1150)).ok, true);
  const interleavedRetry = await claim(1, 53, 1300);
  assert.equal(interleavedRetry.ok, true);
  assert.equal(interleavedRetry.lease.generation, 6);
  assert.equal((await recover(interleavedRetry.lease, 1350)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 5);
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(4).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);

  refStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claim(0, 51, 1000)).ok, true);
  const external = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 52), nowMs: 1100,
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 215, state: 'open', assignees: ['copilot-swe-agent[bot]'],
      labels: ['in-progress'], openLinkedPullRequests: []},
    expiredBotLease: {repositoryId: base.repositoryId, issueNumber: 215, generation: 40,
      harness: 'copilot-cloud-agent', agentLogin: 'copilot-swe-agent[bot]', expiresAtMs: 1100}});
  assert.equal(external.ok, true);
  assert.equal(external.lease.generation, 41);
  assert.equal(external.lease.predecessorOwnership.reclaimedBotClaim, true);
  assert.equal((await recover(external.lease, 1150)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 3);
  assert.equal(gate().ready, true);
  assert.equal(gate(2).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const snapshot = refStore.readRef();
  const unapproved = {...snapshot.state, entries: snapshot.state.entries.map(entry => entry.issueNumber === 215
    ? {...entry, predecessorOwnership: {...entry.predecessorOwnership, reclaimedBotClaim: false}} : entry)};
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base,
    controlPlane: {...base.controlPlane, refOid: snapshot.oid},
    queueState: {...base.queueState, refOid: snapshot.oid, state: unapproved}}).reason,
  'INVALID_HOSTED_QUEUE_EVIDENCE');

  refStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claim(0, 51, 1000)).ok, true);
  const externalRetry = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 52), nowMs: 1100,
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 215, state: 'open', assignees: ['copilot-swe-agent[bot]'],
      labels: ['in-progress'], openLinkedPullRequests: []},
    expiredBotLease: {repositoryId: base.repositoryId, issueNumber: 215, generation: 40,
      harness: 'copilot-cloud-agent', agentLogin: 'copilot-swe-agent[bot]', expiresAtMs: 1100}});
  assert.equal(externalRetry.ok, true);
  const retriedExternal = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 53), nowMs: 1300,
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 215, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}});
  assert.equal(retriedExternal.ok, true);
  assert.equal(retriedExternal.lease.predecessorOwnership.generation, 41);
  assert.equal(retriedExternal.lease.predecessorOwnership.reclaimedBotClaim, false);
  assert.equal((await recover(retriedExternal.lease, 1350)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 4);
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(3).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);

  refStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claim(0, 51, 1000)).ok, true);
  const externalTrace = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 52), nowMs: 1100,
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 215, state: 'open', assignees: ['copilot-swe-agent[bot]'],
      labels: ['in-progress'], openLinkedPullRequests: []},
    expiredBotLease: {repositoryId: base.repositoryId, issueNumber: 215, generation: 40,
      harness: 'copilot-cloud-agent', agentLogin: 'copilot-swe-agent[bot]', expiresAtMs: 1100}});
  assert.equal(externalTrace.ok, true);
  assert.equal((await recover(externalTrace.lease, 1150)).ok, true);
  const externalNext = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 53), nowMs: 1300,
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 215, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}});
  assert.equal(externalNext.ok, true);
  assert.equal((await recover(externalNext.lease, 1350)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 5);
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(4).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);

  refStore = createInMemoryWorkQueueRefStore();
  const renewed = await claimWorkQueueLease({refStore, config, candidate: candidate(1, 52), nowMs: 1100,
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 215, state: 'open', assignees: ['copilot-swe-agent[bot]'],
      labels: ['in-progress'], openLinkedPullRequests: []},
    expiredBotLease: {repositoryId: base.repositoryId, issueNumber: 215, generation: 40,
      harness: 'copilot-cloud-agent', agentLogin: 'copilot-swe-agent[bot]', expiresAtMs: 1100}});
  assert.equal(renewed.ok, true);
  assert.equal((await renewWorkQueueLease({refStore, workId: renewed.lease.workId, workerId: renewed.lease.workerId,
    generation: renewed.lease.generation, leaseTtlMs: 50, nowMs: 1150})).ok, true);
  assert.equal((await renewWorkQueueLease({refStore, workId: renewed.lease.workId, workerId: renewed.lease.workerId,
    generation: renewed.lease.generation, leaseTtlMs: 50, nowMs: 1160})).ok, true);
  assert.equal((await recover(renewed.lease, 1250)).ok, true);
  assert.equal(refStore.readRef().state.sequence, 4);
  assert.equal(gate().reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  const renewalSnapshot = refStore.readRef();
  const renewalEvidence = [{workId: renewed.lease.workId, generation: 41, sequence: 2, renewedAtMs: 1150},
    {workId: renewed.lease.workId, generation: 41, sequence: 3, renewedAtMs: 1160}];
  const gateRenewals = evidence => evaluateChiefOfStaffHostedPersistenceGate({...base,
    controlPlane: {...base.controlPlane, refOid: renewalSnapshot.oid},
    queueState: {...base.queueState, refOid: renewalSnapshot.oid, observedAtMs: 2000,
      state: renewalSnapshot.state, renewalEvidence: evidence}});
  assert.equal(gateRenewals(renewalEvidence).ready, true);
  assert.equal(gateRenewals([renewalEvidence[0], renewalEvidence[0]]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(gateRenewals([{...renewalEvidence[0], generation: 42}]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(gateRenewals([{...renewalEvidence[0], sequence: 1}]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(gateRenewals([{...renewalEvidence[0], sequence: 4}]).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base,
    controlPlane: {...base.controlPlane, refOid: renewalSnapshot.oid},
    queueState: {...base.queueState, refOid: renewalSnapshot.oid, observedAtMs: 2000,
      state: {...renewalSnapshot.state, sequence: 3}, renewalEvidence}}).reason, 'INVALID_HOSTED_QUEUE_EVIDENCE');
});

test('hosted queue accounts for a retained receipt boundary after producer recovery eviction', async () => {
  const base = hostedPersistenceGateFixture();
  const entries = Array.from({length: 250}, (_, index) => queueEntry({
    workId: `7:issue:${214 + index}`, issueNumber: 214 + index, generation: index + 1,
    lane: `lane-${index}`, ownedPaths: [`src/${index}`],
    claimedAtMs: 1000, leaseTtlMs: 10000, leaseExpiresAtMs: 11000, maxExecutionMs: 20000, executionDeadlineMs: 21000
  }));
  const refStore = createInMemoryWorkQueueRefStore({
    ...base.queueState.state, sequence: 250, nextGeneration: 251, entries
  });
  for (let index = 0; index < 250; index += 2) {
    const result = await reconcileWorkQueueRunStates({refStore, nowMs: 1100 + index / 2,
      observedRuns: entries.slice(index, index + 2).map(entry => ({
        workId: entry.workId, runId: entry.runId, runAttempt: entry.runAttempt,
        leaseGeneration: entry.generation, runState: 'launch_failed'
      }))});
    assert.equal(result.ok, true);
  }
  assert.equal(refStore.readRef().state.sequence, 375);
  assert.equal(refStore.readRef().state.recoveryReceipts.length, 250);
  const retryEntry = refStore.readRef().state.entries.at(-1);
  const retry = await claimWorkQueueLease({refStore, nowMs: 1400,
    config: {schemaVersion: 1, project: {key: 'sample', repository: base.repository, defaultBranch: 'main'},
      execution: {enabled: true, mode: 'shadow', stop: false},
      limits: {maxConcurrentLanes: 2, leaseMs: 1000, maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 10},
      adapters: {workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite'},
      lanes: [{id: 'coordinator', owners: ['tools/engineering-coordinator'], prompt: 'docs/coord.md'}]},
    candidate: {targetType: 'issue', repository: base.repository, repositoryId: base.repositoryId,
      issueNumber: retryEntry.issueNumber, lane: 'coordinator', ownedPaths: ['tools/engineering-coordinator/chief-of-staff.mjs'],
      workerId: 'worker-1', runId: 52, leaseTtlMs: 1000, maxExecutionMs: 2000}});
  assert.equal(retry.ok, true);
  const recovery = await reconcileWorkQueueRunStates({refStore, nowMs: 1500, observedRuns: [{
    workId: retry.lease.workId, runId: retry.lease.runId, runAttempt: retry.lease.runAttempt,
    leaseGeneration: retry.lease.generation, runState: 'launch_failed'
  }]});
  assert.equal(recovery.ok, true);
  const snapshot = refStore.readRef();
  assert.equal(snapshot.state.sequence, 377);
  assert.equal(snapshot.state.recoveryReceipts.length, 250);
  assert.equal(snapshot.state.recoveryReceipts[0].reclaimedGeneration, 252);
  assert.equal(snapshot.state.entries[0].generation, 251);
  const gate = (sequence = snapshot.state.sequence) => evaluateChiefOfStaffHostedPersistenceGate({...base,
    controlPlane: {...base.controlPlane, refOid: snapshot.oid},
    queueState: {...base.queueState, refOid: snapshot.oid, state: {...snapshot.state, sequence}}});
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(376).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
});

test('hosted queue preserves multiple evicted members of one producer recovery batch', async () => {
  const base = hostedPersistenceGateFixture();
  const entries = Array.from({length: 250}, (_, index) => queueEntry({
    workId: `7:issue:${214 + index}`, issueNumber: 214 + index, generation: index + 1,
    lane: `lane-${index}`, ownedPaths: [`src/${index}`],
    claimedAtMs: 1000, leaseTtlMs: 100, leaseExpiresAtMs: 1100, maxExecutionMs: 10000, executionDeadlineMs: 11000
  }));
  const refStore = createInMemoryWorkQueueRefStore({
    ...base.queueState.state, sequence: 250, nextGeneration: 251, entries
  });
  const bulk = await reconcileWorkQueueRunStates({refStore, nowMs: 1200, observedRuns: []});
  assert.equal(bulk.ok, true);
  assert.equal(refStore.readRef().state.sequence, 251);
  const config = {schemaVersion: 1, project: {key: 'sample', repository: base.repository, defaultBranch: 'main'},
    execution: {enabled: true, mode: 'shadow', stop: false},
    limits: {maxConcurrentLanes: 2, leaseMs: 1000, maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 10},
    adapters: {workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite'},
    lanes: [{id: 'coordinator', owners: ['tools/engineering-coordinator'], prompt: 'docs/coord.md'}]};
  for (const [index, runId, nowMs] of [[249, 52, 1300], [248, 53, 1400]]) {
    const retry = await claimWorkQueueLease({refStore, config, nowMs, candidate: {
      targetType: 'issue', repository: base.repository, repositoryId: base.repositoryId, issueNumber: 214 + index,
      lane: 'coordinator', ownedPaths: ['tools/engineering-coordinator/chief-of-staff.mjs'],
      workerId: 'worker-1', runId, leaseTtlMs: 1000, maxExecutionMs: 2000}});
    assert.equal(retry.ok, true);
    assert.equal((await reconcileWorkQueueRunStates({refStore, nowMs: nowMs + 50, observedRuns: [{
      workId: retry.lease.workId, runId: retry.lease.runId, runAttempt: retry.lease.runAttempt,
      leaseGeneration: retry.lease.generation, runState: 'launch_failed'
    }]})).ok, true);
  }
  const snapshot = refStore.readRef();
  assert.equal(snapshot.state.sequence, 255);
  assert.equal(snapshot.state.recoveryReceipts.length, 250);
  assert.equal(snapshot.state.recoveryReceipts[0].reclaimedGeneration, 253);
  const gate = (sequence = snapshot.state.sequence) => evaluateChiefOfStaffHostedPersistenceGate({...base,
    controlPlane: {...base.controlPlane, refOid: snapshot.oid},
    queueState: {...base.queueState, refOid: snapshot.oid, state: {...snapshot.state, sequence}}});
  assert.equal(gate().blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.equal(gate(254).blockers.includes('HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED'), true);
  assert.match(readFileSync(new URL('../../docs/chief-of-staff.md', import.meta.url), 'utf8'),
    /`synthetic-two-run-reconstruction-recovery`/);
});

test('hosted gate requires independent human repository approver and preserves explicit budget and slot failures', () => {
  const base = hostedPersistenceGateFixture();
  const approval = changes => evaluateChiefOfStaffHostedPersistenceGate({
    ...base, ownerApproval: {...base.ownerApproval, ...changes}
  });

  test('valid queue blockers accumulate with owner actions only after approval and budget validation', () => {
    const base = hostedPersistenceGateFixture();
    base.queueState.state = {...base.queueState.state, sequence: 1, nextGeneration: 2,
      entries: [queueEntry({leaseExpiresAtMs: 2100})]};
    const result = evaluateChiefOfStaffHostedPersistenceGate({...base,
      ownerApproval: {...base.ownerApproval, approved: false},
      budget: {...base.budget, hardStopEnforced: false}});
    assert.equal(result.reason, 'HOSTED_PERSISTENCE_GATE_BLOCKED');
    assert.deepEqual(result.blockers, ['ACTIVE_WORK_QUEUE_ENTRY', 'HOSTED_ZERO_COST_GATE_UNVERIFIED',
      'OWNER_LIVE_ACTIVATION_REQUIRED']);
    assert.equal(result.ownerDecisionRequests.length, 3);
    assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base,
      ownerApproval: {...base.ownerApproval, approver: 'unauthorized'}}).reason, 'UNAUTHORIZED_APPROVER');
    assert.equal(evaluateChiefOfStaffHostedPersistenceGate({...base, budget: null}).reason, 'INVALID_BUDGET');
    const mixed = evaluateChiefOfStaffHostedPersistenceGate({...base, queueState: {...base.queueState,
      state: {...base.queueState.state, sequence: 3, nextGeneration: 3, entries: [
        queueEntry({leaseExpiresAtMs: 2100}),
        queueEntry({workId: '7:issue:215', issueNumber: 215, generation: 2, status: 'completed',
          lane: 'other', ownedPaths: ['src/other']})
      ]}}});
    assert.deepEqual(mixed.blockers, ['ACTIVE_WORK_QUEUE_ENTRY', 'TERMINAL_WORK_QUEUE_ENTRY']);
    assert.equal(mixed.ownerDecisionRequests.length, 2);
  });
  assert.equal(approval({authorizedApprovers: []}).reason, 'INVALID_HOSTED_OWNER_APPROVAL');
  assert.equal(approval({authorizedApprovers: ['somebody-else']}).reason, 'UNAUTHORIZED_APPROVER');
  assert.equal(approval({approver: 'proof-requester', authorizedApprovers: ['proof-requester']}).reason,
    'SELF_APPROVAL_FORBIDDEN');
  assert.equal(approval({approver: 'repo-owner[bot]', authorizedApprovers: ['repo-owner']}).reason,
    'BOT_APPROVER_FORBIDDEN');
  assert.equal(approval({approver: 'github-actions'}).reason, 'BOT_APPROVER_FORBIDDEN');
  assert.equal(approval({approver: 'github-actions', authorizedApprovers: ['github-actions']}).reason,
    'INVALID_HOSTED_OWNER_APPROVAL');
  assert.equal(approval({requester: 'github-actions'}).ready, true);
  assert.equal(approval({requester: null}).reason, 'INVALID_HOSTED_OWNER_APPROVAL');
  assert.equal(approval({repositoryId: 8}).reason, 'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(approval({repository: 'another/repo'}).reason, 'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(approval({headSha: altHead}).reason, 'HOSTED_OWNER_APPROVAL_HEAD_MISMATCH');
  assert.equal(approval({approver: 'REPO-OWNER'}).ready, true);
  const {authorizedApprovers, ...withoutApprovers} = base.ownerApproval;
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, ownerApproval: withoutApprovers, authorizedApprovers
  }).ready, true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, authorizedApprovers
  }).reason, 'INVALID_HOSTED_OWNER_APPROVAL');
  for (const budget of [null, {}, {...base.budget, remaining: -1}, {...base.budget, maxActive: 0},
    {...base.budget, active: 5}, {...base.budget, reserved: 21}, {...base.budget, unitsPerRun: 0},
    {...base.budget, hardStopEnforced: 'true'}]) {
    const result = evaluateChiefOfStaffHostedPersistenceGate({...base, budget});
    assert.equal(result.reason, 'INVALID_BUDGET');
    assert.equal(result.evidenceValidated, undefined);
  }
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, budget: {...base.budget, observedAtMs: 999}
  }).reason, 'STALE_BUDGET');
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, budget: {...base.budget, active: 0, maxActive: 1, remaining: 8, reserved: 2, unitsPerRun: 3}
  }).ready, true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, budget: {...base.budget, active: 1, maxActive: 1}
  }).blockers.includes('HOSTED_EXECUTION_CAPACITY_UNAVAILABLE'), true);
  assert.equal(evaluateChiefOfStaffHostedPersistenceGate({
    ...base, budget: {...base.budget, remaining: 7, reserved: 2, unitsPerRun: 3}
  }).blockers.includes('INSUFFICIENT_INCLUDED_CAPACITY'), true);
});

test('createChiefOfStaffHandoff fails closed on malformed inputs, untrusted writers, and bad references', () => {
  const base = handoffInput();
  for (const bad of [
    null,
    {...base, repositoryId: 0},
    {...base, repository: '../bad'},
    {...base, headSha: 'short'},
    {...base, sequence: 0},
    {...base, generation: 0},
    {...base, createdAtMs: -1},
    {...base, maxAgeMs: 86400001}
  ]) {
    assert.equal(createChiefOfStaffHandoff(bad).reason, 'INVALID_HANDOFF_INPUT');
  }
  assert.equal(createChiefOfStaffHandoff({...base, writer: null}).reason, 'INVALID_WRITER');
  assert.equal(createChiefOfStaffHandoff({
    ...base, writer: {...base.writer, workflowRunId: 0}
  }).reason, 'INVALID_WRITER');
  for (const writer of [
    {...base.writer, source: 'copilot-memory'},
    {...base.writer, source: 'session-summary'},
    {...base.writer, source: 'pull-request-workflow'},
    {...base.writer, actorType: 'interactive-chat'}
  ]) {
    assert.equal(createChiefOfStaffHandoff({...base, writer}).reason, 'UNTRUSTED_HANDOFF_WRITER');
  }
  assert.equal(createChiefOfStaffHandoff({...base, references: []}).reason, 'INVALID_HANDOFF');
  assert.equal(createChiefOfStaffHandoff({...base, references: [base.references[0], base.references[0]]}).reason,
    'DUPLICATE_REFERENCE');
});

test('resumeChiefOfStaffSession fails closed on repo auth, tampering, stale fences, hints, and bad evidence', () => {
  const base = resumeFixture();
  assert.equal(resumeChiefOfStaffSession(null).reason, 'INVALID_CONTEXT');
  assert.equal(resumeChiefOfStaffSession({...base, minSequence: -1}).reason, 'INVALID_CONTEXT');
  assert.equal(resumeChiefOfStaffSession({...base, authorizedRepositoryIds: []}).reason, 'INVALID_AUTHORIZATION_SCOPE');
  assert.equal(resumeChiefOfStaffSession({...base, authorizedRepositoryIds: [7, 7]}).reason,
    'INVALID_AUTHORIZATION_SCOPE');
  // Repository name never grants authorization when numeric repositoryId is not authorized.
  assert.equal(resumeChiefOfStaffSession({
    ...base, repository: 'Jamula/SoftwareFactory', authorizedRepositoryIds: [99]
  }).reason, 'UNAUTHORIZED_REPOSITORY');

  assert.equal(resumeChiefOfStaffSession({...base, handoff: null}).reason, 'INVALID_HANDOFF');
  assert.equal(resumeChiefOfStaffSession({...base, nonAuthoritativeHints: null}).reason, 'INVALID_HANDOFF');
  assert.equal(resumeChiefOfStaffSession({
    ...base, handoff: {...base.handoff, writer: {...base.handoff.writer, source: 'copilot-memory'}}
  }).reason, 'UNTRUSTED_HANDOFF_WRITER');
  assert.equal(resumeChiefOfStaffSession({
    ...base, handoff: {...base.handoff, repositoryId: 8}
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(resumeChiefOfStaffSession({
    ...base, handoff: {...base.handoff, repository: 'other/repo'}
  }).reason, 'REPOSITORY_MISMATCH');

  const staleFence = resumeChiefOfStaffSession({...base, minSequence: 5});
  assert.equal(staleFence.reason, 'STALE_HANDOFF_GENERATION');
  assert.equal(staleFence.ownerDecisionRequests[0].code, 'STALE_HANDOFF_GENERATION');
  assert.equal(resumeChiefOfStaffSession({...base, minGeneration: 3}).reason, 'STALE_HANDOFF_GENERATION');

  const staleHead = resumeChiefOfStaffSession({...base, headSha: altHead});
  assert.equal(staleHead.reason, 'STALE_HANDOFF');
  assert.equal(staleHead.ownerDecisionRequests[0].code, 'STALE_HANDOFF');
  // Effective maxAge clamps to handoff.maxAgeMs (100), so nowMs 1051 is stale even though context maxAgeMs is 200.
  assert.equal(resumeChiefOfStaffSession({...base, nowMs: 1051}).reason, 'STALE_HANDOFF');

  assert.equal(resumeChiefOfStaffSession({
    ...base, handoff: {...base.handoff, references: []}
  }).reason, 'INVALID_HANDOFF');
  const tampered = resumeChiefOfStaffSession({
    ...base, handoff: {...base.handoff, handoffDigest: 'f'.repeat(64)}
  });
  assert.equal(tampered.reason, 'HANDOFF_INTEGRITY_MISMATCH');
  assert.equal(tampered.ownerDecisionRequests[0].code, 'HANDOFF_INTEGRITY_MISMATCH');

  assert.equal(resumeChiefOfStaffSession({
    ...base, nonAuthoritativeHints: [{source: 'unknown', kind: 'priority', id: 1, claimsApproval: false, claimsCompletion: false}]
  }).reason, 'INVALID_HINT');
  const forgedHint = resumeChiefOfStaffSession({
    ...base, nonAuthoritativeHints: [{source: 'copilot-memory', kind: 'approval', id: 8, claimsApproval: true, claimsCompletion: false}]
  });
  assert.equal(forgedHint.reason, 'UNTRUSTED_HINT_AUTHORITY_FORBIDDEN');
  assert.equal(forgedHint.ownerDecisionRequests[0].code, 'UNTRUSTED_HINT_AUTHORITY_FORBIDDEN');
  assert.equal(resumeChiefOfStaffSession({
    ...base, nonAuthoritativeHints: [{source: 'session-summary', kind: 'evidence', id: 7, claimsApproval: false, claimsCompletion: true}]
  }).reason, 'UNTRUSTED_HINT_AUTHORITY_FORBIDDEN');

  // Non-authoritative hints never substitute for missing authoritative observations.
  const missingObs = resumeChiefOfStaffSession({...base, observations: base.observations.slice(1)});
  assert.equal(missingObs.reason, 'EVIDENCE_MISSING');
  assert.equal(missingObs.ownerDecisionRequests[0].code, 'EVIDENCE_MISSING');
  const replacing = change => resumeChiefOfStaffSession({
    ...base,
    observations: [{...base.observations[0], ...change}, ...base.observations.slice(1)]
  });
  assert.equal(replacing({digest: 'c'.repeat(64)}).reason, 'EVIDENCE_CONFLICT');
  assert.equal(replacing({state: 'revoked'}).reason, 'EVIDENCE_REVOKED');
  assert.equal(replacing({repositoryId: 8}).reason, 'REPOSITORY_MISMATCH');
  assert.equal(replacing({observedAtMs: 949}).reason, 'STALE_OBSERVATION');
  assert.equal(resumeChiefOfStaffSession({
    ...base, observations: [base.observations[0], ...base.observations]
  }).reason, 'DUPLICATE_OBSERVATION');
});

test('verifies a caller-supplied two-run hosted resume evidence chain without claiming live proof', () => {
  const result = verifyChiefOfStaffHostedResumeEvidence(hostedResumeFixture());
  assert.equal(result.accepted, true);
  assert.equal(result.reason, 'HOSTED_RESUME_EVIDENCE_VALID');
  assert.equal(result.shadow, true);
  assert.equal(result.liveDispatch, false);
  assert.equal(result.liveMerge, false);
  assert.equal(result.credentialsProvisioned, false);
  assert.equal(result.externalCallsMade, false);
  assert.equal(result.hostedResumeEvidenceValidated, true);
  assert.equal(result.hostedPersistenceVerified, false);
  assert.equal(result.independentGitHubAttestationRequired, true);
  assert.equal(result.evidenceAuthority, 'caller-supplied-durable-github-records');
  assert.equal(result.sequence, 4);
  assert.equal(result.generation, 2);
  assert.equal(result.reconstructedReferenceCount, kinds.length);
  assert.equal(result.ownerDecisionRequests[0].code, 'OWNER_LIVE_ACTIVATION_REQUIRED');
  assert.ok(Object.isFrozen(result));
});

test('hosted resume evidence rejects malformed, stale, conflicting, isolated, and unsafe records', () => {
  const base = hostedResumeFixture();
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(null).reason, 'INVALID_HOSTED_PROOF_INPUT');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, authorizedRepositoryIds: [99]
  }).reason, 'UNAUTHORIZED_REPOSITORY');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, resumeRun: {...base.resumeRun, repositoryId: 8}
  }).reason, 'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, resumeRun: {...base.resumeRun, headSha: altHead}
  }).reason, 'HOSTED_HEAD_MISMATCH');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, resumeRun: {...base.resumeRun, sourceRef: 'refs/heads/feature'}
  }).reason, 'HOSTED_SOURCE_UNTRUSTED');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, headSha: '0'.repeat(40)
  }).reason, 'INVALID_HOSTED_PROOF_INPUT');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, writeRun: {...base.writeRun, headSha: '0'.repeat(40)}
  }).reason, 'INVALID_HOSTED_RUN');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, resumeRun: {...base.resumeRun, headSha: '0'.repeat(40)}
  }).reason, 'INVALID_HOSTED_RUN');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    writeRun: {...base.writeRun, workflowPath: '.github/workflows/nested/chief-of-staff.yml'}
  }).reason, 'INVALID_HOSTED_RUN');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    resumeRun: {...base.resumeRun, workflowPath: '.github/workflows/nested/chief-of-staff.yml'}
  }).reason, 'INVALID_HOSTED_RUN');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    writeRun: {...base.writeRun, workflowPath: '.github/workflows/chief-of-staff.yaml'},
    resumeRun: {...base.resumeRun, workflowPath: '.github/workflows/chief-of-staff.yaml'}
  }).reason, 'HOSTED_RESUME_EVIDENCE_VALID');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    writeRun: {...base.writeRun, workflowPath: '.github/workflows/_chief-of-staff.yml'},
    resumeRun: {...base.resumeRun, workflowPath: '.github/workflows/_chief-of-staff.yml'}
  }).reason, 'HOSTED_RESUME_EVIDENCE_VALID');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    writeRun: {...base.writeRun, workflowPath: '.github/workflows/-chief-of-staff.yml'},
    resumeRun: {...base.resumeRun, workflowPath: '.github/workflows/-chief-of-staff.yml'}
  }).reason, 'HOSTED_RESUME_EVIDENCE_VALID');
  for (const filename of ['build+test.yaml', 'build test.yml']) {
    const workflowPath = `.github/workflows/${filename}`;
    assert.equal(verifyChiefOfStaffHostedResumeEvidence({
      ...base,
      writeRun: {...base.writeRun, workflowPath},
      resumeRun: {...base.resumeRun, workflowPath}
    }).reason, 'HOSTED_RESUME_EVIDENCE_VALID');
  }
  for (const workflowPath of [
    '.github/workflows/build\\test.yml',
    `.github/workflows/control\u0000name.yml`,
    `.github/workflows/control\u0085name.yml`,
    `.github/workflows/control\u009fname.yml`
  ]) {
    assert.equal(verifyChiefOfStaffHostedResumeEvidence({
      ...base,
      writeRun: {...base.writeRun, workflowPath},
      resumeRun: {...base.resumeRun, workflowPath}
    }).reason, 'INVALID_HOSTED_RUN');
  }
  for (const defaultBranchRef of [
    'refs/heads/main//nested',
    'refs/heads/main.',
    'refs/heads/main.lock'
  ]) {
    assert.equal(verifyChiefOfStaffHostedResumeEvidence({...base, defaultBranchRef}).reason,
      'INVALID_HOSTED_PROOF_INPUT');
  }
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, resumeRun: {...base.resumeRun, workflowRunId: base.writeRun.workflowRunId}
  }).reason, 'HOSTED_RUN_NOT_DISTINCT');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, resumeRun: {...base.resumeRun, startedAtMs: base.writeRun.completedAtMs}
  }).reason, 'HOSTED_RUN_NOT_DISTINCT');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, writeRun: {...base.writeRun, completedAtMs: 799, startedAtMs: 750}
  }).reason, 'STALE_HOSTED_RUN');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, store: {...base.store, protected: false}
  }).reason, 'HOSTED_REF_UNVERIFIED');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, store: {...base.store, nonForceCasVerified: false}
  }).reason, 'HOSTED_REF_UNVERIFIED');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, store: {...base.store, preWriteOid: base.store.postWriteOid}
  }).reason, 'HOSTED_CAS_NO_CHANGE');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, resumeRun: {...base.resumeRun, fetchedRecordOid: '0'.repeat(40)}
  }).reason, 'INVALID_HOSTED_RUN');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, store: {...base.store, preWriteOid: '0'.repeat(40)}
  }).reason, 'INVALID_HOSTED_STORE_EVIDENCE');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, store: {...base.store, postWriteOid: '0'.repeat(40)}
  }).reason, 'INVALID_HOSTED_STORE_EVIDENCE');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, record: {...base.record, objectId: '0'.repeat(40)}
  }).reason, 'INVALID_HOSTED_RECORD');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({...base, record: null}).reason,
    'HOSTED_RECORD_MISSING');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, record: {...base.record, objectId: '7'.repeat(40)}
  }).reason, 'HOSTED_RECORD_CONFLICT');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, record: {...base.record, repositoryId: 8}
  }).reason, 'HOSTED_REPOSITORY_MISMATCH');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    record: {...base.record, handoff: {...base.record.handoff, createdAtMs: 1956}}
  }).reason, 'HOSTED_HANDOFF_OUT_OF_ORDER');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    record: {
      ...base.record,
      handoff: {...base.record.handoff, headSha: '0'.repeat(40)}
    }
  }).reason, 'INVALID_HANDOFF');
  const secondBoundary = hostedResumeFixture();
  secondBoundary.nowMs = 1000000;
  secondBoundary.maxAgeMs = 200000;
  secondBoundary.writeRun.startedAtMs = 930000;
  secondBoundary.writeRun.completedAtMs = 955000;
  secondBoundary.resumeRun.startedAtMs = 960000;
  secondBoundary.resumeRun.completedAtMs = 990000;
  secondBoundary.resumeRun.fetchedAtMs = 970000;
  secondBoundary.record.committedAtMs = 955000;
  secondBoundary.record.handoff = createChiefOfStaffHandoff({
    ...handoffInput(),
    createdAtMs: 955200,
    maxAgeMs: 100000
  }).handoff;
  secondBoundary.observations = makeReferences().map(item => ({
    ...item, repositoryId: 7, observedAtMs: 975000, state: 'current'
  }));
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(secondBoundary).reason,
    'HOSTED_RESUME_EVIDENCE_VALID');
  const createdBeforeWriteRun = {
    ...secondBoundary,
    record: {
      ...secondBoundary.record,
      handoff: createChiefOfStaffHandoff({
        ...handoffInput(),
        createdAtMs: 929999,
        maxAgeMs: 100000
      }).handoff
    }
  };
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(createdBeforeWriteRun).reason,
    'HOSTED_HANDOFF_OUT_OF_ORDER');
  const createdAfterMillisecondStart = {
    ...secondBoundary,
    writeRun: {...secondBoundary.writeRun, startedAtMs: 930500},
    record: {
      ...secondBoundary.record,
      handoff: createChiefOfStaffHandoff({
        ...handoffInput(),
        createdAtMs: 930100,
        maxAgeMs: 100000
      }).handoff
    }
  };
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(createdAfterMillisecondStart).reason,
    'HOSTED_HANDOFF_OUT_OF_ORDER');
  const createdAfterCommit = {
    ...secondBoundary,
    record: {
      ...secondBoundary.record,
      committedAtMs: 953000,
      handoff: createChiefOfStaffHandoff({
        ...handoffInput(),
        createdAtMs: 954999,
        maxAgeMs: 100000
      }).handoff
    }
  };
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(createdAfterCommit).reason,
    'HOSTED_HANDOFF_OUT_OF_ORDER');
  const createdAfterMillisecondCommit = {
    ...secondBoundary,
    writeRun: {...secondBoundary.writeRun, completedAtMs: 955500},
    record: {
      ...secondBoundary.record,
      committedAtMs: 955100,
      handoff: createChiefOfStaffHandoff({
        ...handoffInput(),
        createdAtMs: 955200,
        maxAgeMs: 100000
      }).handoff
    }
  };
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(createdAfterMillisecondCommit).reason,
    'HOSTED_HANDOFF_OUT_OF_ORDER');
  const createdAfterMillisecondCompletion = {
    ...secondBoundary,
    writeRun: {...secondBoundary.writeRun, completedAtMs: 955500},
    record: {
      ...secondBoundary.record,
      committedAtMs: 955400,
      handoff: createChiefOfStaffHandoff({
        ...handoffInput(),
        createdAtMs: 955900,
        maxAgeMs: 100000
      }).handoff
    }
  };
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(createdAfterMillisecondCompletion).reason,
    'HOSTED_HANDOFF_OUT_OF_ORDER');
  const createdDuringResume = {
    ...secondBoundary,
    resumeRun: {
      ...secondBoundary.resumeRun,
      startedAtMs: 955500,
      fetchedAtMs: 955600,
      completedAtMs: 990000
    },
    record: {
      ...secondBoundary.record,
      handoff: createChiefOfStaffHandoff({
        ...handoffInput(),
        createdAtMs: 955900,
        maxAgeMs: 100000
      }).handoff
    }
  };
  assert.equal(verifyChiefOfStaffHostedResumeEvidence(createdDuringResume).reason,
    'HOSTED_HANDOFF_OUT_OF_ORDER');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    observations: [{...base.observations[0], observedAtMs: 969}, ...base.observations.slice(1)]
  }).reason, 'HOSTED_OBSERVATION_OUT_OF_ORDER');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    record: {...base.record, handoff: {
      ...base.record.handoff,
      writer: {...base.record.handoff.writer, workflowRunId: 9999}
    }}
  }).reason, 'HOSTED_SOURCE_UNTRUSTED');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, outcomes: {...base.outcomes, liveDispatchOccurred: true}
  }).reason, 'HOSTED_UNSAFE_OUTCOME');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, outcomes: {...base.outcomes, telemetryExportOccurred: true}
  }).reason, 'HOSTED_UNSAFE_OUTCOME');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base, outcomes: {...base.outcomes, paidUsageMicros: 1}
  }).reason, 'HOSTED_UNSAFE_OUTCOME');

  let calls = 0;
  const proxy = new Proxy(base.writeRun, {get() { calls++; throw Error('trap'); }});
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({...base, writeRun: proxy}).reason,
    'INVALID_HOSTED_RUN');
  assert.equal(calls, 0);

  const revoked = verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    observations: [
      {...base.observations[0], state: 'revoked'},
      ...base.observations.slice(1)
    ]
  });
  assert.equal(revoked.reason, 'EVIDENCE_REVOKED');
  assert.equal(revoked.hostedPersistenceVerified, false);
  assert.equal(revoked.ownerDecisionRequests[0].code, 'EVIDENCE_REVOKED');
  assert.equal(verifyChiefOfStaffHostedResumeEvidence({
    ...base,
    observations: [base.observations[0], ...base.observations]
  }).reason, 'DUPLICATE_OBSERVATION');
});

test('creates a synthetic stop and restart recovery receipt without claiming hosted acceptance', () => {
  const result = createChiefOfStaffRecoveryReceipt(recoveryReceiptFixture());
  assert.equal(result.accepted, false);
  assert.equal(result.syntheticReceiptValidated, true);
  assert.equal(result.reason, 'SYNTHETIC_RECOVERY_RECEIPT_VALID');
  assert.equal(result.hostedResumeEvidenceValidated, true);
  assert.equal(result.hostedPersistenceVerified, false);
  assert.equal(result.independentGitHubAttestationRequired, true);
  assert.equal(result.evidenceAuthority, 'caller-supplied-synthetic-recovery-metadata');
  assert.equal(result.workId, 'issue-214');
  assert.equal(result.idempotencyKey, 'chief-214-recovery');
  assert.equal(result.fencedLeaseGeneration, 2);
  assert.equal(result.recoveredLeaseGeneration, 3);
  assert.equal(result.ownerDecisionRequests[0].code, 'OWNER_LIVE_ACTIVATION_REQUIRED');
  assert.ok(Object.isFrozen(result));
});

test('recovery receipt reuses hosted proof validation and rejects malformed records', () => {
  const base = recoveryReceiptFixture();
  assert.equal(createChiefOfStaffRecoveryReceipt(null).reason, 'INVALID_RECOVERY_RECEIPT_INPUT');
  assert.equal(createChiefOfStaffRecoveryReceipt({...base, runRecords: []}).reason,
    'INVALID_RECOVERY_RECEIPT_INPUT');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    hostedResumeEvidence: {...base.hostedResumeEvidence, record: null}
  }).reason, 'HOSTED_RECORD_MISSING');
  assert.equal(createChiefOfStaffRecoveryReceipt({...base, repository: 'other/repo'}).reason,
    'REPOSITORY_MISMATCH');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [null, base.runRecords[1]]
  }).reason, 'INVALID_RECOVERY_RUN');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], repositoryId: 8}, base.runRecords[1]]
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], forceUpdate: true}, base.runRecords[1]]
  }).reason, 'FORCE_UPDATE_FORBIDDEN');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], casUpdate: false}, base.runRecords[1]]
  }).reason, 'RECOVERY_CAS_UNVERIFIED');

  const revokedProof = {
    ...base.hostedResumeEvidence,
    observations: [
      {...base.hostedResumeEvidence.observations[0], state: 'revoked'},
      ...base.hostedResumeEvidence.observations.slice(1)
    ]
  };
  const hostedFailure = verifyChiefOfStaffHostedResumeEvidence(revokedProof);
  const receiptFailure = createChiefOfStaffRecoveryReceipt({
    ...base,
    hostedResumeEvidence: revokedProof
  });
  assert.equal(receiptFailure.reason, 'EVIDENCE_REVOKED');
  assert.deepEqual(receiptFailure.ownerDecisionRequests, hostedFailure.ownerDecisionRequests);

  const hostedSuccess = verifyChiefOfStaffHostedResumeEvidence(base.hostedResumeEvidence);
  const receiptSpecificFailure = createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], casUpdate: false}, base.runRecords[1]]
  });
  assert.equal(receiptSpecificFailure.reason, 'RECOVERY_CAS_UNVERIFIED');
  assert.deepEqual(receiptSpecificFailure.ownerDecisionRequests,
    hostedSuccess.ownerDecisionRequests);

  const crossRepositoryFailure = createChiefOfStaffRecoveryReceipt({
    ...base,
    repositoryId: 8,
    runRecords: base.runRecords.map(run => ({...run, repositoryId: 8})),
    hostedResumeEvidence: revokedProof
  });
  assert.equal(crossRepositoryFailure.reason, 'REPOSITORY_MISMATCH');
  assert.deepEqual(crossRepositoryFailure.ownerDecisionRequests, []);
});

test('recovery receipt fences run identity, idempotency, duplicate workers, and generation reuse', () => {
  const base = recoveryReceiptFixture();
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], workflowRunId: 9999}, base.runRecords[1]]
  }).reason, 'RECOVERY_RUN_IDENTITY_MISMATCH');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], runAttempt: 2}]
  }).reason, 'RECOVERY_RUN_IDENTITY_MISMATCH');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], transition: 'stopped'}]
  }).reason, 'STOP_RESTART_TRANSITION_INVALID');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], stopRequested: true}]
  }).reason, 'STOP_RESTART_TRANSITION_INVALID');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], idempotencyKey: 'other'}]
  }).reason, 'IDEMPOTENCY_CONFLICT');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], workerId: base.runRecords[0].workerId}]
  }).reason, 'DUPLICATE_WORKER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [
      {...base.runRecords[0], leaseGeneration: 1},
      {...base.runRecords[1], leaseGeneration: 2}
    ]
  }).reason, 'HOSTED_GENERATION_MISMATCH');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], leaseGeneration: 2}]
  }).reason, 'STALE_LEASE_GENERATION');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], workId: 'other'}]
  }).reason, 'IDEMPOTENCY_CONFLICT');
});

test('recovery receipt rejects out-of-order, active, and stale lease evidence', () => {
  const base = recoveryReceiptFixture();
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], leaseAcquiredAtMs: 929}, base.runRecords[1]]
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], transitionAtMs: 956}, base.runRecords[1]]
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{
      ...base.runRecords[0], transitionAtMs: 950, leaseExpiresAtMs: 950
    }, base.runRecords[1]]
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], leaseExpiresAtMs: 935}, base.runRecords[1]]
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], leaseExpiresAtMs: 971}, base.runRecords[1]]
  }).reason, 'RECOVERY_LEASE_STILL_ACTIVE');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], transitionAtMs: 969}]
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [base.runRecords[0], {...base.runRecords[1], leaseExpiresAtMs: 1000}]
  }).reason, 'STALE_RECOVERY_LEASE');
});

test('recovery receipt accepts GitHub completion-second transitions with explicit time cutoffs', () => {
  const base = recoveryReceiptFixture();
  base.hostedResumeEvidence = {
    ...base.hostedResumeEvidence,
    nowMs: 4000,
    maxAgeMs: 5000,
    writeRun: {
      ...base.hostedResumeEvidence.writeRun,
      startedAtMs: 900,
      completedAtMs: 1000
    },
    resumeRun: {
      ...base.hostedResumeEvidence.resumeRun,
      startedAtMs: 2000,
      completedAtMs: 3000,
      fetchedAtMs: 2050
    },
    record: {
      ...base.hostedResumeEvidence.record,
      committedAtMs: 950,
      handoff: createChiefOfStaffHandoff({
        ...handoffInput(),
        createdAtMs: 925,
        maxAgeMs: 5000
      }).handoff
    },
    observations: makeReferences().map(item => ({
      ...item, repositoryId: 7, observedAtMs: 2100, state: 'current'
    }))
  };
  base.runRecords = [
    {
      ...base.runRecords[0],
      leaseAcquiredAtMs: 920,
      leaseExpiresAtMs: 1900,
      transitionAtMs: 1500
    },
    {
      ...base.runRecords[1],
      leaseAcquiredAtMs: 2000,
      leaseExpiresAtMs: 4500,
      transitionAtMs: 3500
    }
  ];
  assert.equal(createChiefOfStaffRecoveryReceipt(base).reason,
    'SYNTHETIC_RECOVERY_RECEIPT_VALID');

  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    hostedResumeEvidence: {
      ...base.hostedResumeEvidence,
      resumeRun: {...base.hostedResumeEvidence.resumeRun, startedAtMs: 1400}
    }
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    hostedResumeEvidence: {...base.hostedResumeEvidence, nowMs: 3400}
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
});

test('recovery receipt fences the handoff commit to the stopped worker ownership interval', () => {
  const base = recoveryReceiptFixture();
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], leaseAcquiredAtMs: 953}, base.runRecords[1]]
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    runRecords: [{...base.runRecords[0], transitionAtMs: 951}, base.runRecords[1]]
  }).reason, 'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
  assert.equal(createChiefOfStaffRecoveryReceipt({
    ...base,
    hostedResumeEvidence: {
      ...base.hostedResumeEvidence,
      record: {
        ...base.hostedResumeEvidence.record,
        handoff: createChiefOfStaffHandoff({
          ...handoffInput(),
          createdAtMs: 952
        }).handoff
      }
    },
    runRecords: [{
      ...base.runRecords[0], leaseAcquiredAtMs: 952, transitionAtMs: 952
    }, base.runRecords[1]]
  }).reason, 'SYNTHETIC_RECOVERY_RECEIPT_VALID');

  const secondResolution = recoveryReceiptFixture();
  secondResolution.hostedResumeEvidence.nowMs = 2000;
  secondResolution.hostedResumeEvidence.maxAgeMs = 3000;
  secondResolution.hostedResumeEvidence.writeRun.startedAtMs = 900;
  secondResolution.hostedResumeEvidence.writeRun.completedAtMs = 1000;
  secondResolution.hostedResumeEvidence.resumeRun.startedAtMs = 1500;
  secondResolution.hostedResumeEvidence.resumeRun.completedAtMs = 1900;
  secondResolution.hostedResumeEvidence.resumeRun.fetchedAtMs = 1600;
  secondResolution.hostedResumeEvidence.record.committedAtMs = 1000;
  secondResolution.hostedResumeEvidence.record.handoff = createChiefOfStaffHandoff({
    ...handoffInput(),
    createdAtMs: 1025,
    maxAgeMs: 3000
  }).handoff;
  secondResolution.hostedResumeEvidence.observations = makeReferences().map(item => ({
    ...item, repositoryId: 7, observedAtMs: 1700, state: 'current'
  }));
  secondResolution.runRecords[0] = {
    ...secondResolution.runRecords[0],
    leaseAcquiredAtMs: 1020,
    leaseExpiresAtMs: 1400,
    transitionAtMs: 1100
  };
  secondResolution.runRecords[1] = {
    ...secondResolution.runRecords[1],
    leaseAcquiredAtMs: 1500,
    leaseExpiresAtMs: 2500,
    transitionAtMs: 1700
  };
  assert.equal(createChiefOfStaffRecoveryReceipt(secondResolution).reason,
    'SYNTHETIC_RECOVERY_RECEIPT_VALID');

  secondResolution.hostedResumeEvidence.record.handoff = createChiefOfStaffHandoff({
    ...handoffInput(),
    createdAtMs: 1101,
    maxAgeMs: 3000
  }).handoff;
  assert.equal(createChiefOfStaffRecoveryReceipt(secondResolution).reason,
    'STOP_RESTART_TRANSITION_OUT_OF_ORDER');
});

test('coordinateChiefOfStaff plans bounded non-overlapping work with deduplicated deliveries', () => {
  const result = coordinateChiefOfStaff(coordinateFixture());
  assert.equal(result.accepted, true);
  assert.equal(result.reason, 'SHADOW_COORDINATION_PLAN');
  assert.equal(result.shadow, true);
  assert.equal(result.liveDispatch, false);
  assert.equal(result.liveMerge, false);
  assert.equal(result.availableCapacity, 2);
  assert.deepEqual(result.scheduled.map(item => item.issueNumber), [101, 102]);
  assert.deepEqual(result.deduplicatedDeliveryIds, ['del-1']);
  assert.deepEqual(result.blockedItems, []);
  assert.deepEqual(result.ownerDecisionRequests, []);
});

test('coordinateChiefOfStaff enforces repository isolation, policy kill switch, and $0 budget hard-stop', () => {
  const base = coordinateFixture();
  assert.equal(coordinateChiefOfStaff(null).reason, 'INVALID_CONTEXT');
  assert.equal(coordinateChiefOfStaff({
    ...base, repository: 'Jamula/SoftwareFactory', authorizedRepositoryIds: [99]
  }).reason, 'UNAUTHORIZED_REPOSITORY');

  assert.equal(coordinateChiefOfStaff({...base, policy: null}).reason, 'INVALID_POLICY');
  assert.equal(coordinateChiefOfStaff({
    ...base, policy: {...base.policy, allowedApprovers: ['Owner', 'owner']}
  }).reason, 'INVALID_POLICY');
  for (const badProtected of [
    null,
    'src/secret',
    ['/abs/path'],
    ['../escape'],
    ['src/secret/'],
    ['src/secret', 'SRC/SECRET'],
    Array.from({length: 65}, (_, i) => `p/${i}`)
  ]) {
    assert.equal(coordinateChiefOfStaff({
      ...base, policy: {...base.policy, protectedPaths: badProtected}
    }).reason, 'INVALID_POLICY');
  }
  const emptyProtected = coordinateChiefOfStaff({
    ...base, policy: {...base.policy, protectedPaths: []}
  });
  assert.equal(emptyProtected.accepted, true);
  assert.equal(emptyProtected.reason, 'SHADOW_COORDINATION_PLAN');
  const stopped = coordinateChiefOfStaff({...base, policy: {...base.policy, stop: true}});
  assert.equal(stopped.reason, 'STOPPED');
  assert.equal(stopped.ownerDecisionRequests[0].code, 'STOPPED');
  assert.equal(coordinateChiefOfStaff({...base, policy: {...base.policy, enabled: false}}).reason, 'STOPPED');

  const withBudget = patch => coordinateChiefOfStaff({
    ...base, policy: {...base.policy, budget: {...base.policy.budget, ...patch}}
  });
  assert.equal(coordinateChiefOfStaff({...base, policy: {...base.policy, budget: null}}).reason, 'BUDGET_UNKNOWN');
  assert.equal(withBudget({overageDisabled: false}).reason, 'OVERAGE_ENABLED');
  assert.equal(withBudget({includedOnly: false}).reason, 'BUDGET_UNKNOWN');
  assert.equal(withBudget({authorityVerified: false}).reason, 'BUDGET_UNKNOWN');
  assert.equal(withBudget({hardStopEnforced: false}).reason, 'BUDGET_UNKNOWN');
  assert.equal(withBudget({paidUsageMicros: 1}).reason, 'PAID_USAGE_NONZERO');
  assert.equal(withBudget({observedAtMs: 899}).reason, 'STALE_BUDGET');
  assert.equal(withBudget({unitsPerRun: 0}).reason, 'INVALID_BUDGET');
  assert.equal(withBudget({reserved: 21}).reason, 'INVALID_BUDGET');
  // Zero remaining capacity yields SHADOW_NO_ELIGIBLE_WORK and CAPACITY_BOUNDED items.
  const bounded = withBudget({remaining: 2, reserved: 2});
  assert.equal(bounded.accepted, true);
  assert.equal(bounded.reason, 'SHADOW_NO_ELIGIBLE_WORK');
  assert.equal(bounded.availableCapacity, 0);
  assert.ok(bounded.blockedItems.every(item => item.reason === 'CAPACITY_BOUNDED'));
});

test('coordinateChiefOfStaff handles duplicate, conflicting, stale, and cross-repository deliveries', () => {
  const base = coordinateFixture();
  assert.equal(coordinateChiefOfStaff({...base, seenDeliveries: [null]}).reason, 'INVALID_DELIVERY');
  assert.equal(coordinateChiefOfStaff({
    ...base, seenDeliveries: [{...base.seenDeliveries[0], repositoryId: 8}]
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base, seenDeliveries: [base.seenDeliveries[0], base.seenDeliveries[0]]
  }).reason, 'DUPLICATE_SEEN_DELIVERY');

  assert.equal(coordinateChiefOfStaff({...base, deliveries: [null]}).reason, 'INVALID_DELIVERY');
  assert.equal(coordinateChiefOfStaff({
    ...base, deliveries: [{...base.deliveries[0], repositoryId: 8}]
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base, deliveries: [{...base.deliveries[0], receivedAtMs: 899}]
  }).reason, 'STALE_DELIVERY');
  const conflict = coordinateChiefOfStaff({
    ...base, deliveries: [{...base.deliveries[0], headSha: altHead}]
  });
  assert.equal(conflict.reason, 'DELIVERY_CONFLICT');
  assert.equal(conflict.ownerDecisionRequests[0].code, 'DELIVERY_CONFLICT');
});

test('coordinateChiefOfStaff enforces durable claim fencing, native claims, expiry, and non-overlapping ownership', async t => {
  const base = coordinateFixture();
  const makeClaim = patch => ({
    workId: 'w-1', repositoryId: 7, issueNumber: 101, lane: 'api', ownedPaths: ['src/api'],
    workerId: 'worker-1', generation: 2, leaseExpiresAtMs: 1200, status: 'leased',
    githubAssigned: false, hasClaimLabel: false, activeLinkedPr: false, ...patch
  });

  assert.equal(coordinateChiefOfStaff({...base, claims: [null]}).reason, 'INVALID_CLAIM');
  assert.equal(coordinateChiefOfStaff({...base, claims: [makeClaim({repositoryId: 8})]}).reason, 'REPOSITORY_MISMATCH');
  await assertSyntheticPlanDenial(t, coordinateChiefOfStaff({
    ...base, claims: [
      makeClaim({workId: 'w-1', issueNumber: 101, lane: 'a', ownedPaths: ['src/a']}),
      makeClaim({workId: 'w-2', issueNumber: 101, lane: 'b', ownedPaths: ['src/b']})
    ]
  }), 'DUPLICATE_ACTIVE_ISSUE_CLAIM');
  assert.equal(coordinateChiefOfStaff({
    ...base, claims: [makeClaim({workId: 'w-1'}), makeClaim({workId: 'w-2', issueNumber: 103, ownedPaths: ['src/other']})]
  }).reason, 'DUPLICATE_ACTIVE_LANE_CLAIM');
  assert.equal(coordinateChiefOfStaff({
    ...base, claims: [makeClaim({workId: 'w-1', lane: 'a', ownedPaths: ['src/api']}),
      makeClaim({workId: 'w-2', issueNumber: 103, lane: 'b', ownedPaths: ['src/api/sub']})]
  }).reason, 'ACTIVE_OWNERSHIP_OVERLAP');

  // Exercise terminal claim (including cancelled claim that still has an active linked PR),
  // active lease, native claim, expired lease advancing generation, bidirectional generation fence,
  // lane collision, and path overlap in one deterministic tick.
  const scenario = {
    ...base,
    policy: {...base.policy, maxConcurrentItems: 6},
    claims: [
      makeClaim({workId: 'w-term', issueNumber: 103, lane: 'docs', ownedPaths: ['docs'], status: 'completed'}),
      makeClaim({workId: 'w-term-pr', issueNumber: 109, lane: 'cancelled-pr', ownedPaths: ['src/cancelled'], status: 'cancelled', activeLinkedPr: true}),
      makeClaim({workId: 'w-active', issueNumber: 104, lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 1500}),
      makeClaim({workId: 'w-native', issueNumber: 105, lane: 'sec', ownedPaths: ['sec'], status: 'requeued', githubAssigned: true}),
      makeClaim({workId: 'w-exp', issueNumber: 101, lane: 'api', ownedPaths: ['src/api'], generation: 3, leaseExpiresAtMs: 900}),
      makeClaim({workId: 'w-stale', issueNumber: 106, lane: 'data', ownedPaths: ['data'], status: 'requeued', generation: 4}),
      makeClaim({workId: 'w-ahead', issueNumber: 110, lane: 'ahead', ownedPaths: ['src/ahead'], status: 'requeued', generation: 3})
    ],
    workItems: [
      {
        id: 1, issueNumber: 100, lane: 'core', ownedPaths: ['src/core'], priority: 0,
        state: 'closed-unverified', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'independent-approved', expectedPrHeadSha: head, prHeadSha: head, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 2, issueNumber: 101, lane: 'api', ownedPaths: ['src/api'], priority: 1,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 3
      },
      {
        id: 3, issueNumber: 102, lane: 'api', ownedPaths: ['src/api-other'], priority: 2,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 0
      },
      {
        id: 4, issueNumber: 103, lane: 'docs', ownedPaths: ['docs'], priority: 3,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 0
      },
      {
        id: 5, issueNumber: 104, lane: 'infra', ownedPaths: ['infra'], priority: 4,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 2
      },
      {
        id: 6, issueNumber: 105, lane: 'sec', ownedPaths: ['sec'], priority: 5,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 2
      },
      {
        id: 7, issueNumber: 106, lane: 'data', ownedPaths: ['data'], priority: 6,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 2
      },
      {
        id: 8, issueNumber: 107, lane: 'extra', ownedPaths: ['src/api/nested'], priority: 7,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 0
      },
      {
        id: 9, issueNumber: 108, lane: 'dep-lane', ownedPaths: ['dep'], priority: 8,
        state: 'ready', dependencies: [1], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 0
      },
      {
        id: 10, issueNumber: 111, lane: 'overlap-cancelled', ownedPaths: ['src/cancelled/file.mjs'], priority: 9,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 0
      },
      {
        id: 11, issueNumber: 110, lane: 'ahead', ownedPaths: ['src/ahead'], priority: 10,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-b', expectedGeneration: 5
      }
    ]
  };
  const out = coordinateChiefOfStaff(scenario);
  assert.equal(out.accepted, true);
  assert.deepEqual(out.scheduled.map(i => ({issueNumber: i.issueNumber, nextGeneration: i.nextGeneration})),
    [{issueNumber: 101, nextGeneration: 4}]);
  assert.equal(out.expiredClaims.length, 1);
  assert.equal(out.expiredClaims[0].nextGeneration, 4);
  const blockedByIssue = Object.fromEntries(out.blockedItems.map(item => [item.issueNumber, item.reason]));
  assert.equal(blockedByIssue[100], 'CLOSED_NOT_VERIFIED_ACCEPTED');
  assert.equal(blockedByIssue[102], 'LANE_OCCUPIED');
  assert.equal(blockedByIssue[103], 'WORK_TERMINAL');
  assert.equal(blockedByIssue[104], 'CLAIM_HELD');
  assert.equal(blockedByIssue[105], 'NATIVE_CLAIM_ACTIVE');
  assert.equal(blockedByIssue[106], 'STALE_GENERATION_FENCE');
  assert.equal(blockedByIssue[107], 'OWNERSHIP_OVERLAP');
  assert.equal(blockedByIssue[108], 'DEPENDENCY_NOT_ACCEPTED');
  assert.equal(blockedByIssue[111], 'OWNERSHIP_OVERLAP');
  assert.equal(blockedByIssue[110], 'STALE_GENERATION_FENCE');

  // Deduct existing active claims from maxConcurrentItems even when budget allows more.
  const deducted = coordinateChiefOfStaff({
    ...base,
    policy: {...base.policy, maxConcurrentItems: 2},
    claims: [makeClaim({workId: 'w-disjoint', issueNumber: 200, lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 1500})]
  });
  assert.equal(deducted.accepted, true);
  assert.equal(deducted.availableCapacity, 1);
  assert.deepEqual(deducted.scheduled.map(i => i.issueNumber), [101]);
  assert.deepEqual(deducted.blockedItems, [{id: 3, issueNumber: 102, reason: 'CAPACITY_BOUNDED'}]);

  // Active work items must have a matching active claim; missing or mismatched claim fails closed.
  const activeWorkItem = {
    id: 4, issueNumber: 201, lane: 'infra', ownedPaths: ['infra'], priority: 0,
    state: 'active', dependencies: [], requiresOwnerApproval: false,
    reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-c', expectedGeneration: 0
  };
  await assertSyntheticPlanDenial(t, coordinateChiefOfStaff({
    ...base,
    workItems: [...base.workItems, activeWorkItem]
  }), 'ACTIVE_WORK_MISSING_CLAIM');
  await assertSyntheticPlanDenial(t, coordinateChiefOfStaff({
    ...base,
    claims: [makeClaim({workId: 'w-mismatch', issueNumber: 201, lane: 'ops', ownedPaths: ['infra'], leaseExpiresAtMs: 1500})],
    workItems: [...base.workItems, activeWorkItem]
  }), 'ACTIVE_WORK_CLAIM_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base,
    claims: [makeClaim({workId: 'w-mismatch-path', issueNumber: 201, lane: 'infra', ownedPaths: ['infra/other'], leaseExpiresAtMs: 1500})],
    workItems: [...base.workItems, activeWorkItem]
  }).reason, 'ACTIVE_WORK_CLAIM_MISMATCH');
  const activeMatched = coordinateChiefOfStaff({
    ...base,
    policy: {...base.policy, maxConcurrentItems: 2},
    claims: [makeClaim({workId: 'w-match', issueNumber: 201, lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 1500})],
    workItems: [...base.workItems, activeWorkItem]
  });
  assert.equal(activeMatched.accepted, true);
  assert.equal(activeMatched.availableCapacity, 1);
  assert.deepEqual(activeMatched.scheduled.map(i => i.issueNumber), [101]);

  // Active claim path matching compares set membership regardless of array order, while rejecting size mismatches.
  const activeReordered = coordinateChiefOfStaff({
    ...base,
    policy: {...base.policy, maxConcurrentItems: 2},
    claims: [makeClaim({workId: 'w-reorder', issueNumber: 201, lane: 'infra', ownedPaths: ['ops', 'infra'], leaseExpiresAtMs: 1500})],
    workItems: [...base.workItems, {...activeWorkItem, ownedPaths: ['infra', 'ops']}]
  });
  assert.equal(activeReordered.accepted, true);
  assert.equal(activeReordered.availableCapacity, 1);
  assert.equal(coordinateChiefOfStaff({
    ...base,
    claims: [makeClaim({workId: 'w-size', issueNumber: 201, lane: 'infra', ownedPaths: ['infra', 'ops'], leaseExpiresAtMs: 1500})],
    workItems: [...base.workItems, activeWorkItem]
  }).reason, 'ACTIVE_WORK_CLAIM_MISMATCH');
});

test('coordinateChiefOfStaff enforces human-only exact-head approvals, review boundaries, and DAG integrity', async t => {
  const base = coordinateFixture();
  const makeApproval = patch => ({
    approvalId: 'apr-1', repositoryId: 7, action: 'coordinate-work', subjectId: 101,
    headSha: prHeadA, approver: 'repo-owner', actorType: 'human', authorLogin: 'dev-a',
    state: 'approved', approvedAtMs: 990, ...patch
  });

  assert.equal(coordinateChiefOfStaff({...base, approvals: [null]}).reason, 'INVALID_APPROVAL');
  await assertSyntheticPlanDenial(t, coordinateChiefOfStaff({...base, approvals: [makeApproval({repositoryId: 8})]}),
    'REPOSITORY_MISMATCH');
  await assertSyntheticPlanDenial(t, coordinateChiefOfStaff({...base, approvals: [makeApproval({approvedAtMs: 1001})]}),
    'FUTURE_APPROVAL_TIMESTAMP');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({approvedAtMs: 899})]}).reason,
    'STALE_APPROVAL');
  assert.equal(coordinateChiefOfStaff({
    ...base, approvals: [makeApproval({approvedAtMs: 900})]
  }).accepted, true);
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({actorType: 'agent'})]}).reason,
    'NON_HUMAN_APPROVAL_FORBIDDEN');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({approver: 'stranger'})]}).reason,
    'UNAUTHORIZED_APPROVER');
  await assertSyntheticPlanDenial(t, coordinateChiefOfStaff({...base, approvals: [makeApproval({approver: 'Repo-Owner', authorLogin: 'repo-owner'})]}),
    'SELF_APPROVAL_FORBIDDEN');
  // Forged approval authorLogin and case-only differences cannot bypass self-approval against the work item's authorLogin.
  assert.equal(coordinateChiefOfStaff({
    ...base,
    approvals: [makeApproval({approver: 'Repo-Owner', authorLogin: 'dev-a'})],
    workItems: [{...base.workItems[1], dependencies: [], requiresOwnerApproval: true, authorLogin: 'repo-owner'}]
  }).reason, 'SELF_APPROVAL_FORBIDDEN');
  // Inconsistent authorLogin between approval and matched work item fails closed.
  assert.equal(coordinateChiefOfStaff({
    ...base,
    approvals: [makeApproval({approver: 'lead-reviewer', authorLogin: 'dev-b'})],
    workItems: [{...base.workItems[1], dependencies: [], requiresOwnerApproval: true, authorLogin: 'dev-a'}]
  }).reason, 'APPROVAL_AUTHOR_MISMATCH');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({headSha: altHead})]}).reason,
    'STALE_APPROVAL_HEAD');
  const wrongSubject = coordinateChiefOfStaff({
    ...base,
    approvals: [makeApproval({subjectId: 102, headSha: head})],
    workItems: [{...base.workItems[1], dependencies: [], requiresOwnerApproval: true}]
  });
  assert.equal(wrongSubject.accepted, true);
  assert.deepEqual(wrongSubject.scheduled, []);
  assert.deepEqual(wrongSubject.blockedItems, [
    {id: 2, issueNumber: 101, reason: 'APPROVAL_REQUIRED'}
  ]);

  // Conflicting approved records fail closed regardless of array order (headSha, approver, authorLogin),
  // while matching duplicates are idempotent and revocation still dominates in either order.
  const olderStale = makeApproval({approvalId: 'apr-old', headSha: altHead, approvedAtMs: 950});
  const newerCurrent = makeApproval({approvalId: 'apr-new', headSha: prHeadA, approvedAtMs: 990});
  assert.equal(coordinateChiefOfStaff({...base, approvals: [olderStale, newerCurrent]}).reason,
    'CONFLICTING_APPROVAL');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [newerCurrent, olderStale]}).reason,
    'CONFLICTING_APPROVAL');
  assert.equal(coordinateChiefOfStaff({
    ...base,
    approvals: [
      makeApproval({approvalId: 'apr-a', approver: 'repo-owner'}),
      makeApproval({approvalId: 'apr-b', approver: 'lead-reviewer'})
    ]
  }).reason, 'CONFLICTING_APPROVAL');
  assert.equal(coordinateChiefOfStaff({
    ...base,
    approvals: [
      makeApproval({approvalId: 'apr-a', authorLogin: 'dev-a'}),
      makeApproval({approvalId: 'apr-b', authorLogin: 'dev-b'})
    ]
  }).reason, 'CONFLICTING_APPROVAL');
  assert.equal(coordinateChiefOfStaff({
    ...base,
    approvals: [
      makeApproval({approvalId: 'apr-rev', state: 'revoked'}),
      olderStale,
      newerCurrent
    ]
  }).reason, 'CONFLICTING_APPROVAL');
  const revFirst = coordinateChiefOfStaff({
    ...base,
    approvals: [
      makeApproval({approvalId: 'apr-rev-first', state: 'revoked'}),
      makeApproval({approvalId: 'apr-after-rev', state: 'approved'})
    ],
    workItems: [{...base.workItems[1], dependencies: [], requiresOwnerApproval: true}]
  });
  await t.test('synthetic item denial: APPROVAL_REVOKED', () => {
    assert.equal(revFirst.accepted, true);
    assert.deepEqual(revFirst.scheduled, []);
    assert.deepEqual(revFirst.blockedItems, [{id: 2, issueNumber: 101, reason: 'APPROVAL_REVOKED'}]);
  });
  const duplicateMatching = coordinateChiefOfStaff({
    ...base,
    approvals: [
      makeApproval({approvalId: 'apr-dup-1', approver: 'Repo-Owner', authorLogin: 'Dev-A'}),
      makeApproval({approvalId: 'apr-dup-2', approver: 'repo-owner', authorLogin: 'dev-a'})
    ],
    workItems: [{...base.workItems[1], dependencies: [], requiresOwnerApproval: true}]
  });
  assert.equal(duplicateMatching.accepted, true);
  assert.deepEqual(duplicateMatching.scheduled.map(i => i.issueNumber), [101]);

  // Protected control-plane files (.github/softwarefactory-policy.json), owned parent directories containing
  // protected files (.github, docs), and repository-specific policy.protectedPaths require protected-path approval
  // even when requiresOwnerApproval is false.
  const protectedPathCheck = coordinateChiefOfStaff({
    ...base,
    policy: {
      ...base.policy,
      maxConcurrentItems: 6,
      protectedPaths: ['deploy/prod', 'secrets/keys.json']
    },
    approvals: [
      makeApproval({approvalId: 'apr-pol', action: 'protected-path', subjectId: 304, headSha: head})
    ],
    workItems: [
      {
        id: 10, issueNumber: 301, lane: 'l1', ownedPaths: ['.github/softwarefactory-policy.json'], priority: 1,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 11, issueNumber: 302, lane: 'l2', ownedPaths: ['.github'], priority: 2,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 12, issueNumber: 303, lane: 'l3', ownedPaths: ['deploy/prod/app.yml'], priority: 3,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 13, issueNumber: 304, lane: 'l4', ownedPaths: ['SECRETS'], priority: 4,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 14, issueNumber: 305, lane: 'l5', ownedPaths: ['docs/chief-of-staff.md'], priority: 5,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      }
    ]
  });
  assert.equal(protectedPathCheck.accepted, true);
  assert.deepEqual(protectedPathCheck.scheduled.map(i => i.issueNumber), [304, 305]);
  assert.deepEqual(
    Object.fromEntries(protectedPathCheck.blockedItems.map(i => [i.issueNumber, i.reason])),
    {301: 'APPROVAL_REQUIRED', 302: 'APPROVAL_REQUIRED', 303: 'APPROVAL_REQUIRED'}
  );

  // Two unrelated PRs with distinct unchanged per-PR heads both pass with per-PR-bound approvals;
  // items requiring both coordinate-work and protected-path must satisfy both and honor revocation of either.
  const gated = coordinateChiefOfStaff({
    ...base,
    policy: {...base.policy, maxConcurrentItems: 5},
    approvals: [
      makeApproval({approvalId: 'apr-ms', action: 'milestone-plan', subjectId: 999, headSha: head}),
      makeApproval({approvalId: 'apr-pr1-wf', action: 'protected-path', subjectId: 101, headSha: prHeadA, approver: 'Repo-Owner', authorLogin: 'Dev-A'}),
      makeApproval({approvalId: 'apr-pr1-cw', action: 'coordinate-work', subjectId: 101, headSha: prHeadA, approver: 'lead-reviewer', authorLogin: 'dev-a'}),
      makeApproval({approvalId: 'apr-pr5-cw', action: 'coordinate-work', subjectId: 105, headSha: prHeadB, approver: 'lead-reviewer', authorLogin: 'dev-b'}),
      makeApproval({approvalId: 'apr-rev-wf', action: 'protected-path', subjectId: 102, headSha: head}),
      makeApproval({approvalId: 'apr-rev-1', action: 'coordinate-work', subjectId: 102, headSha: head, state: 'approved'}),
      makeApproval({approvalId: 'apr-rev-2', action: 'coordinate-work', subjectId: 102, headSha: head, state: 'revoked'}),
      makeApproval({approvalId: 'apr-rev-3', action: 'coordinate-work', subjectId: 102, headSha: head, state: 'approved'}),
      makeApproval({approvalId: 'apr-pend', action: 'coordinate-work', subjectId: 103, headSha: head, state: 'pending'}),
      makeApproval({approvalId: 'apr-partial-wf', action: 'protected-path', subjectId: 106, headSha: head})
    ],
    workItems: [
      {
        id: 1, issueNumber: 101, lane: 'wf', ownedPaths: ['.github/workflows/ci.yml'], priority: 1,
        state: 'ready', dependencies: [], requiresOwnerApproval: true,
        reviewState: 'independent-approved', expectedPrHeadSha: prHeadA, prHeadSha: prHeadA, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 2, issueNumber: 102, lane: 'api', ownedPaths: ['.github/workflows/other.yml'], priority: 2,
        state: 'ready', dependencies: [], requiresOwnerApproval: true,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 3, issueNumber: 103, lane: 'ui', ownedPaths: ['src/ui'], priority: 3,
        state: 'ready', dependencies: [], requiresOwnerApproval: true,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 4, issueNumber: 104, lane: 'docs', ownedPaths: ['docs'], priority: 4,
        state: 'ready', dependencies: [], requiresOwnerApproval: false,
        reviewState: 'independent-approved', expectedPrHeadSha: prHeadA, prHeadSha: altHead, authorLogin: 'dev-a', expectedGeneration: 0
      },
      {
        id: 5, issueNumber: 105, lane: 'svc', ownedPaths: ['src/svc'], priority: 5,
        state: 'ready', dependencies: [], requiresOwnerApproval: true,
        reviewState: 'independent-approved', expectedPrHeadSha: prHeadB, prHeadSha: prHeadB, authorLogin: 'dev-b', expectedGeneration: 0
      },
      {
        id: 6, issueNumber: 106, lane: 'partial-wf', ownedPaths: ['.github/workflows/third.yml'], priority: 6,
        state: 'ready', dependencies: [], requiresOwnerApproval: true,
        reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-a', expectedGeneration: 0
      }
    ]
  });
  assert.equal(gated.accepted, true);
  assert.deepEqual(gated.scheduled.map(i => i.issueNumber), [101, 105]);
  const gatedBlocked = Object.fromEntries(gated.blockedItems.map(i => [i.issueNumber, i.reason]));
  assert.equal(gatedBlocked[102], 'APPROVAL_REVOKED');
  assert.equal(gatedBlocked[103], 'APPROVAL_REQUIRED');
  assert.equal(gatedBlocked[104], 'MOVED_PR_HEAD');
  assert.equal(gatedBlocked[106], 'APPROVAL_REQUIRED');
  assert.equal(gated.ownerDecisionRequests.length, 4);

  // Review bypass, unreviewed accepted work, and DAG/work-item errors fail closed.
  assert.equal(coordinateChiefOfStaff({...base, workItems: [null]}).reason, 'INVALID_WORK_ITEM');
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [{...base.workItems[1], expectedPrHeadSha: 'bad'}]
  }).reason, 'INVALID_WORK_ITEM');
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [base.workItems[1], {...base.workItems[2], issueNumber: 101}]
  }).reason, 'DUPLICATE_WORK_ITEM');
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [base.workItems[1], {...base.workItems[2], id: 2}]
  }).reason, 'DUPLICATE_WORK_ITEM');
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [{...base.workItems[0], reviewState: 'pending-independent-review'}]
  }).reason, 'UNREVIEWED_ACCEPTED_WORK');
  // Accepted dependency whose PR head moved since verification fails closed instead of unblocking downstream work.
  const staleAccepted = coordinateChiefOfStaff({
    ...base,
    workItems: [{...base.workItems[0], prHeadSha: altHead}, ...base.workItems.slice(1)]
  });
  await assertSyntheticPlanDenial(t, staleAccepted, 'STALE_ACCEPTED_HEAD');
  assert.equal(staleAccepted.ownerDecisionRequests[0].code, 'STALE_ACCEPTED_HEAD');
  assert.equal(staleAccepted.ownerDecisionRequests[0].headSha, altHead);
  const missingAcceptedPr = coordinateChiefOfStaff({
    ...base,
    workItems: [{...base.workItems[0], prHeadSha: null}, ...base.workItems.slice(1)]
  });
  assert.equal(missingAcceptedPr.reason, 'STALE_ACCEPTED_HEAD');
  assert.equal(missingAcceptedPr.ownerDecisionRequests[0].headSha, head);
  // Accepted dependency with both expectedPrHeadSha and prHeadSha null fails closed without unblocking downstream work.
  const nullAcceptedHead = coordinateChiefOfStaff({
    ...base,
    workItems: [{...base.workItems[0], expectedPrHeadSha: null, prHeadSha: null}, ...base.workItems.slice(1)]
  });
  assert.equal(nullAcceptedHead.accepted, false);
  assert.equal(nullAcceptedHead.reason, 'MISSING_ACCEPTED_HEAD');
  assert.equal(nullAcceptedHead.ownerDecisionRequests[0].code, 'MISSING_ACCEPTED_HEAD');
  assert.equal(nullAcceptedHead.ownerDecisionRequests[0].headSha, head);
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [{...base.workItems[1], reviewState: 'self-reviewed'}]
  }).reason, 'REVIEW_BYPASS_FORBIDDEN');
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [{...base.workItems[1], reviewState: 'bypassed'}]
  }).reason, 'REVIEW_BYPASS_FORBIDDEN');
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [{...base.workItems[1], dependencies: [999]}]
  }).reason, 'DEPENDENCY_UNKNOWN');
  assert.equal(coordinateChiefOfStaff({
    ...base, workItems: [
      {...base.workItems[1], id: 1, issueNumber: 101, dependencies: [2]},
      {...base.workItems[2], id: 2, issueNumber: 102, dependencies: [1]}
    ]
  }).reason, 'DEPENDENCY_CYCLE');
});

test('evaluateChiefOfStaffMilestones separates targets, #211 forecasts, verified acceptance, and #205 consent', () => {
  const result = evaluateChiefOfStaffMilestones(milestoneFixture());
  assert.equal(result.accepted, true);
  assert.equal(result.reason, 'SHADOW_MILESTONE_PLAN_VERIFIED');
  assert.equal(result.mutatesMilestones, false);
  assert.equal(result.crossRepoExportEnabled, false);
  assert.equal(result.crossRepoLearningStatus, 'default-off');
  assert.equal(result.forecastLedgerAuthority, 'issue-211-open');
  assert.equal(result.calibrationStatus, 'uncalibrated-pending-211');
  assert.equal(result.milestones[0].status, 'verified-accepted');
  assert.equal(result.milestones[0].originalForecastDriftMs, 800);
  assert.equal(result.milestones[0].revisedForecastDriftMs, 300);
  assert.equal(result.milestones[0].targetVarianceMs, -200);
  assert.equal(result.milestones[1].status, 'closed-pending-verification');
  assert.equal(result.milestones[1].originalForecastDriftMs, null);
  assert.equal(result.ownerDecisionRequests[0].code, 'MILESTONE_CLOSURE_NOT_ACCEPTED');

  // Pending owner agreement and in-progress milestone.
  const awaiting = evaluateChiefOfStaffMilestones({
    ...milestoneFixture(),
    ownerAgreed: false,
    milestones: [{...milestoneFixture().milestones[1], dependsOnMilestones: [], closedIssueCount: 1}]
  });
  assert.equal(awaiting.accepted, true);
  assert.equal(awaiting.reason, 'SHADOW_MILESTONE_AWAITING_OWNER');
  assert.equal(awaiting.milestones[0].status, 'in-progress');
  assert.equal(awaiting.ownerDecisionRequests[0].code, 'MILESTONE_OWNER_AGREEMENT_REQUIRED');

  // Cross-repo learning #205 boundary checks.
  const withLearning = patch => evaluateChiefOfStaffMilestones({
    ...milestoneFixture(), crossRepoLearning: {...milestoneFixture().crossRepoLearning, ...patch}
  });
  assert.equal(evaluateChiefOfStaffMilestones({...milestoneFixture(), crossRepoLearning: null}).reason,
    'INVALID_LEARNING_CONSENT');
  assert.equal(withLearning({includePrivateData: true}).reason, 'PRIVATE_DATA_EXPORT_FORBIDDEN');
  assert.equal(withLearning({sanitizedMetadataOnly: false}).reason, 'PRIVATE_DATA_EXPORT_FORBIDDEN');
  assert.equal(withLearning({separateFromDeliveryGo: false}).reason, 'INVALID_LEARNING_CONSENT');
  assert.equal(withLearning({singleCommitRevocable: false}).reason, 'INVALID_LEARNING_CONSENT');
  assert.equal(withLearning({enabled: true, explicitOwnerConsent: false}).reason, 'LEARNING_CONSENT_REQUIRED');

  const pending205 = withLearning({enabled: true, explicitOwnerConsent: true, transportVerified: false});
  assert.equal(pending205.accepted, true);
  assert.equal(pending205.crossRepoLearningStatus, 'blocked-pending-205');
  assert.equal(pending205.crossRepoExportEnabled, false);
  assert.ok(pending205.ownerDecisionRequests.some(r => r.code === 'CROSS_REPO_LEARNING_PENDING_205'));

  const syntheticConsent = withLearning({enabled: true, explicitOwnerConsent: true, transportVerified: true});
  assert.equal(syntheticConsent.accepted, true);
  assert.equal(syntheticConsent.crossRepoLearningStatus, 'synthetic-consent-verified-shadow-only');
  assert.equal(syntheticConsent.crossRepoExportEnabled, false);
});

test('evaluateChiefOfStaffMilestones fails closed on mutation, isolation, ungrounded forecasts, and invalid DAGs', () => {
  const base = milestoneFixture();
  assert.equal(evaluateChiefOfStaffMilestones(null).reason, 'INVALID_MILESTONE_INPUT');
  assert.equal(evaluateChiefOfStaffMilestones({...base, authorizedRepositoryIds: [99]}).reason,
    'UNAUTHORIZED_REPOSITORY');
  assert.equal(evaluateChiefOfStaffMilestones({...base, mutateMilestones: true}).reason,
    'UNAPPROVED_MILESTONE_MUTATION_FORBIDDEN');

  const withFirst = patch => evaluateChiefOfStaffMilestones({
    ...base, milestones: [{...base.milestones[0], ...patch}]
  });
  assert.equal(evaluateChiefOfStaffMilestones({...base, milestones: [null]}).reason, 'INVALID_MILESTONE_RECORD');
  assert.equal(withFirst({repositoryId: 8}).reason, 'REPOSITORY_MISMATCH');
  assert.equal(evaluateChiefOfStaffMilestones({
    ...base, milestones: [base.milestones[0], {...base.milestones[0], issueNumbers: [99]}]
  }).reason, 'DUPLICATE_MILESTONE');
  assert.equal(withFirst({valueOutcomePresent: false}).reason, 'VALUE_OUTCOME_REQUIRED');
  assert.equal(withFirst({acceptanceCriteriaCount: 0}).reason, 'VALUE_OUTCOME_REQUIRED');
  assert.equal(evaluateChiefOfStaffMilestones({
    ...base, milestones: [base.milestones[0], {...base.milestones[1], issueNumbers: [10]}]
  }).reason, 'DUPLICATE_MILESTONE_ISSUE');
  assert.equal(withFirst({closedIssueCount: 3}).reason, 'INCONSISTENT_ACCEPTANCE_COUNTS');
  assert.equal(withFirst({closedIssueCount: 1, verifiedAcceptedIssueCount: 2}).reason,
    'INCONSISTENT_ACCEPTANCE_COUNTS');
  assert.equal(withFirst({verifiedAcceptedIssueCount: 1, verifiedAcceptedMs: 9800}).reason,
    'UNVERIFIED_MILESTONE_COMPLETION');
  assert.equal(withFirst({originalForecastMs: null, revisedForecastMs: 9500}).reason,
    'REVISED_WITHOUT_ORIGINAL_FORECAST');
  assert.equal(withFirst({comparableSampleCount: 4}).reason, 'UNGROUNDED_FORECAST');
  assert.equal(withFirst({dependsOnMilestones: [99]}).reason, 'INVALID_MILESTONE_DEPENDENCIES');
  assert.equal(evaluateChiefOfStaffMilestones({
    ...base, milestones: [
      {...base.milestones[0], dependsOnMilestones: [2]},
      {...base.milestones[1], dependsOnMilestones: [1]}
    ]
  }).reason, 'INVALID_MILESTONE_DEPENDENCIES');
});

test('named chief-of-staff role definition documents authoritative reconstruction and non-authorization', () => {
  const roleDoc = readFileSync(new URL('../../agents/chief-of-staff.md', import.meta.url), 'utf8');
  const contractDoc = readFileSync(new URL('../../docs/chief-of-staff.md', import.meta.url), 'utf8');
  assert.match(roleDoc, /chief-of-staff/);
  assert.match(roleDoc, /Reproducible hosted-persistence proof contract/);
  assert.match(roleDoc, /OWNER ACTION REQUIRED — BLOCKED/);
  assert.match(contractDoc, /synthetic serialized handoff or a restart from a local SQLite database is not/i);
  assert.match(contractDoc, /hosted persistence remains unproven/i);
  assert.match(roleDoc, /Copilot Memory/);
  assert.match(roleDoc, /#211/);
  assert.match(roleDoc, /#205/);
  assert.match(roleDoc, /\$0/);
  assert.match(roleDoc, /liveDispatch: false/);
  assert.doesNotMatch(roleDoc, /```mermaid/i);
});
