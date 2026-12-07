import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  CHIEF_OF_STAFF_CONTRACT_VERSION,
  CHIEF_OF_STAFF_HOSTED_BLOCKERS,
  EXPLORATORY_FORECAST_MIN_SAMPLES,
  reconstructChiefOfStaff,
  createChiefOfStaffHandoff,
  resumeChiefOfStaffSession,
  coordinateChiefOfStaff,
  evaluateChiefOfStaffMilestones
} from '../../tools/engineering-coordinator/chief-of-staff.mjs';
import {
  claimWorkQueueLease,
  createInMemoryWorkQueueRefStore
} from '../../tools/engineering-coordinator/work-queue-cas.mjs';

const head = 'a'.repeat(40);
const altHead = 'c'.repeat(40);
const prHeadA = 'd'.repeat(40);
const prHeadB = 'e'.repeat(40);
const queueHead = 'f'.repeat(40);
const digest = 'b'.repeat(64);
const kinds = ['priority', 'milestone', 'ownership', 'dependency', 'blocker',
  'decision', 'evidence', 'approval'];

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

const issueClaimObservation = (number, issuePatch = {}, observationPatch = {}) => ({
  repositoryId: 7,
  observedAtMs: 990,
  complete: true,
  issue: {number, state: 'open', assignees: [], labels: [], openLinkedPullRequests: [], ...issuePatch},
  ...observationPatch
});

const issueLease = (issueNumber, patch = {}) => ({
  workId: `${patch.repositoryId ?? 7}:issue:${issueNumber}`,
  targetType: 'issue',
  repository: 'example-org/sample-repo',
  repositoryId: 7,
  issueNumber,
  pullNumber: null,
  headSha: null,
  lane: 'api',
  ownedPaths: ['src/api'],
  status: 'leased',
  generation: 2,
  attempts: 1,
  maxAttempts: 2,
  workerId: 'worker-1',
  runId: 5001,
  runAttempt: 1,
  claimedAtMs: 0,
  leaseTtlMs: 2000,
  leaseExpiresAtMs: 1200,
  maxExecutionMs: 2000,
  executionDeadlineMs: 2000,
  ...patch
});

const pullLease = (pullNumber, patch = {}) => ({
  ...issueLease(101),
  workId: `7:pr:${pullNumber}:${head}`,
  targetType: 'pull_request',
  issueNumber: null,
  pullNumber,
  headSha: head,
  ...patch
});

const queueState = (entries = [], patch = {}) => ({
  schemaVersion: 1,
  protocol: 'v3',
  sequence: 1,
  nextGeneration: 10,
  entries,
  recoveryReceipts: [],
  ...patch
});

const claimSnapshot = (base, entries, patch = {}) => ({
  ...base.claimInventory,
  state: queueState(entries, patch)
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
  claimInventory: {
    repositoryId: 7, ref: 'refs/heads/work-queue', refOid: queueHead, observedAtMs: 990, complete: true,
    state: queueState()
  },
  issueClaimObservations: [101, 102, 105, 304, 305].map(number => issueClaimObservation(number)),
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
});

test('coordinateChiefOfStaff plans bounded non-overlapping work with deduplicated deliveries', () => {
  const result = coordinateChiefOfStaff(coordinateFixture());
  assert.equal(result.accepted, true);
  assert.equal(result.reason, 'SHADOW_COORDINATION_PLAN');
  assert.equal(result.shadow, true);
  assert.equal(result.liveDispatch, false);
  assert.equal(result.liveMerge, false);
  assert.equal(result.workQueueRefOid, queueHead);
  assert.equal(result.workQueueNextGeneration, 10);
  assert.equal(result.availableCapacity, 2);
  assert.deepEqual(result.scheduled.map(item => item.issueNumber), [101, 102]);
  assert.deepEqual(result.scheduled.map(item => item.issueClaimObservedAtMs), [990, 990]);
  assert.deepEqual(result.scheduled.map(item => item.minimumNextGeneration), [10, 10]);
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
    ...base, policy: {...base.policy, requireIndependentReview: false}
  }).reason, 'INVALID_POLICY');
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

test('coordinateChiefOfStaff requires complete, fresh repository-scoped claim inventories', () => {
  const base = coordinateFixture();
  for (const inventory of [
    null,
    {...base.claimInventory, complete: false},
    {...base.claimInventory, ref: 'refs/heads/main'},
    {...base.claimInventory, refOid: '0'.repeat(40)},
    {...base.claimInventory, state: null},
    {...base.claimInventory, state: {}}
  ]) {
    assert.equal(coordinateChiefOfStaff({...base, claimInventory: inventory}).reason,
      'CLAIM_INVENTORY_UNVERIFIED');
  }
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: {...base.claimInventory, repositoryId: 8}
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: {...base.claimInventory, observedAtMs: 899}
  }).reason, 'STALE_CLAIM_INVENTORY');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: {...base.claimInventory, observedAtMs: 1001}
  }).reason, 'STALE_CLAIM_INVENTORY');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [], {nextGeneration: Number.MAX_SAFE_INTEGER})
  }).reason, 'CLAIM_GENERATION_EXHAUSTED');

  const queue = createInMemoryWorkQueueRefStore(base.claimInventory.state).readRef();
  const fromQueue = coordinateChiefOfStaff({
    ...base, claimInventory: {...base.claimInventory, refOid: queue.oid, state: queue.state}
  });
  assert.equal(fromQueue.accepted, true);
  assert.equal(fromQueue.workQueueRefOid, queue.oid);
  assert.equal(fromQueue.workQueueNextGeneration, queue.state.nextGeneration);

  const boundary = {
    ...base,
    nowMs: 120000,
    maxAgeMs: 120000,
    policy: {...base.policy, budget: {...base.policy.budget, observedAtMs: 120000}},
    claimInventory: {...base.claimInventory, observedAtMs: 60000},
    issueClaimObservations: base.issueClaimObservations.map(item => ({...item, observedAtMs: 60000}))
  };
  assert.deepEqual(coordinateChiefOfStaff(boundary).scheduled.map(item => item.issueNumber), [101, 102]);
  assert.equal(coordinateChiefOfStaff({
    ...boundary, claimInventory: {...boundary.claimInventory, observedAtMs: 59999}
  }).reason, 'STALE_CLAIM_INVENTORY');
  assert.equal(coordinateChiefOfStaff({
    ...boundary, issueClaimObservations: [issueClaimObservation(101, {}, {observedAtMs: 59999})]
  }).reason, 'STALE_ISSUE_CLAIM_EVIDENCE');
});

test('coordinateChiefOfStaff blocks native claims without delaying independent eligible work', () => {
  const base = coordinateFixture();
  for (const [issuePatch, expected] of [
    [{assignees: ['developer']}, 'ISSUE_ALREADY_ASSIGNED'],
    [{labels: ['In-Progress']}, 'ISSUE_CLAIM_LABEL_ACTIVE'],
    [{openLinkedPullRequests: [{number: 201, isDraft: true}]}, 'ACTIVE_LINKED_PR_EXISTS'],
    [{openLinkedPullRequests: [{number: 202, isDraft: false}]}, 'ACTIVE_LINKED_PR_EXISTS'],
    [{state: 'closed'}, 'ISSUE_NOT_OPEN']
  ]) {
    const result = coordinateChiefOfStaff({
      ...base,
      issueClaimObservations: [issueClaimObservation(101, issuePatch), issueClaimObservation(102)]
    });
    assert.deepEqual(result.scheduled.map(item => item.issueNumber), [102]);
    assert.deepEqual(result.blockedItems, [{id: 2, issueNumber: 101, reason: expected}]);
    assert.deepEqual(result.ownerDecisionRequests, []);
  }
  const missing = coordinateChiefOfStaff({
    ...base, issueClaimObservations: [issueClaimObservation(102)]
  });
  assert.deepEqual(missing.scheduled.map(item => item.issueNumber), [102]);
  assert.deepEqual(missing.blockedItems, [
    {id: 2, issueNumber: 101, reason: 'ISSUE_CLAIM_EVIDENCE_MISSING'}
  ]);
});

test('coordinateChiefOfStaff reserves native and uncertain ownership before prioritizing other issues', () => {
  const base = coordinateFixture();
  const higherPriority = {
    ...base.workItems[2], lane: 'api', ownedPaths: ['src/api/other'], priority: 0
  };
  for (const [observations, expected] of [
    [[issueClaimObservation(101, {assignees: ['developer']}), issueClaimObservation(102)],
      'ISSUE_ALREADY_ASSIGNED'],
    [[issueClaimObservation(102)], 'ISSUE_CLAIM_EVIDENCE_MISSING']
  ]) {
    const result = coordinateChiefOfStaff({
      ...base, workItems: [base.workItems[0], base.workItems[1], higherPriority],
      issueClaimObservations: observations
    });
    assert.deepEqual(result.scheduled, []);
    assert.equal(result.blockedItems.find(item => item.issueNumber === 102).reason, 'LANE_OCCUPIED');
    assert.equal(result.blockedItems.find(item => item.issueNumber === 101).reason, expected);
  }
  const overlapping = coordinateChiefOfStaff({
    ...base,
    workItems: [
      base.workItems[0], base.workItems[1],
      {...higherPriority, lane: 'ui', ownedPaths: ['src/api/nested']}
    ],
    issueClaimObservations: [
      issueClaimObservation(101, {labels: ['claimed']}), issueClaimObservation(102)
    ]
  });
  assert.deepEqual(overlapping.scheduled, []);
  assert.equal(overlapping.blockedItems.find(item => item.issueNumber === 102).reason, 'OWNERSHIP_OVERLAP');
});

test('coordinateChiefOfStaff rejects unverified, conflicting, stale, and unsafe issue observations', () => {
  const base = coordinateFixture();
  const snapshot = issueClaimObservation(101);
  assert.equal(coordinateChiefOfStaff({
    ...base, issueClaimObservations: [{...snapshot, complete: false}]
  }).reason, 'ISSUE_CLAIM_EVIDENCE_UNVERIFIED');
  assert.equal(coordinateChiefOfStaff({
    ...base, issueClaimObservations: [{...snapshot, repositoryId: 8}]
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base, issueClaimObservations: [{...snapshot, observedAtMs: 1001}]
  }).reason, 'STALE_ISSUE_CLAIM_EVIDENCE');
  assert.equal(coordinateChiefOfStaff({
    ...base, issueClaimObservations: [{...snapshot, observedAtMs: 989}]
  }).reason, 'STALE_ISSUE_CLAIM_EVIDENCE');
  assert.equal(coordinateChiefOfStaff({
    ...base, issueClaimObservations: [snapshot, snapshot]
  }).reason, 'DUPLICATE_ISSUE_CLAIM_EVIDENCE');
  let getterCalled = false;
  const unsafeIssue = {...snapshot.issue};
  Object.defineProperty(unsafeIssue, 'assignees', {
    enumerable: true, get() { getterCalled = true; return []; }
  });
  assert.equal(coordinateChiefOfStaff({
    ...base, issueClaimObservations: [{...snapshot, issue: unsafeIssue}]
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');
  assert.equal(getterCalled, false);
});

test('coordinateChiefOfStaff includes active PR leases and archived terminal issues', () => {
  const base = coordinateFixture();
  const pr = pullLease(201, {lane: 'ui', ownedPaths: ['src/ui']});
  const queue = createInMemoryWorkQueueRefStore(queueState([pr])).readRef();
  const active = coordinateChiefOfStaff({
    ...base, claimInventory: {...base.claimInventory, refOid: queue.oid, state: queue.state}
  });
  assert.equal(active.availableCapacity, 1);
  assert.deepEqual(active.scheduled.map(item => item.issueNumber), [101]);
  assert.deepEqual(active.blockedItems, [{id: 3, issueNumber: 102, reason: 'LANE_OCCUPIED'}]);

  const overlap = coordinateChiefOfStaff({
    ...base,
    claimInventory: claimSnapshot(base, [pullLease(201, {
      lane: 'review', ownedPaths: ['src/api/nested']
    })])
  });
  assert.deepEqual(overlap.scheduled.map(item => item.issueNumber), [102]);
  assert.deepEqual(overlap.blockedItems, [{id: 2, issueNumber: 101, reason: 'OWNERSHIP_OVERLAP'}]);

  const expired = coordinateChiefOfStaff({
    ...base,
    claimInventory: claimSnapshot(base, [pullLease(201, {
      lane: 'ui', ownedPaths: ['src/ui'], leaseExpiresAtMs: 900
    })])
  });
  assert.deepEqual(expired.scheduled.map(item => item.issueNumber), [101, 102]);
  assert.deepEqual(expired.expiredClaims, [{
    workId: `7:pr:201:${head}`, targetType: 'pull_request', issueNumber: null, pullNumber: 201,
    lane: 'ui', expiredGeneration: 2, minimumNextGeneration: 10
  }]);

  const archive = [
    {workId: '7:issue:101', status: 'exhausted'},
    {workId: `7:pr:201:${head}`, status: 'completed'}
  ];
  const archived = coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [], {archivedTerminal: archive})
  });
  assert.deepEqual(archived.scheduled.map(item => item.issueNumber), [102]);
  assert.deepEqual(archived.blockedItems, [{id: 2, issueNumber: 101, reason: 'WORK_TERMINAL'}]);
});

test('coordinateChiefOfStaff reserves uncertain claim lanes without inventing active ownership', () => {
  const base = coordinateFixture();
  const expired = issueLease(103, {lane: 'ui', ownedPaths: ['src/ui'], leaseExpiresAtMs: 900});
  const uncertain = {
    ...base, claimInventory: claimSnapshot(base, [expired])
  };
  const held = coordinateChiefOfStaff(uncertain);
  assert.equal(held.availableCapacity, 1);
  assert.deepEqual(held.scheduled.map(item => item.issueNumber), [101]);
  assert.deepEqual(held.blockedItems, [{id: 3, issueNumber: 102, reason: 'LANE_OCCUPIED'}]);

  const active = {
    ...base.workItems[2], id: 4, issueNumber: 103, state: 'active', expectedGeneration: 2
  };
  assert.equal(coordinateChiefOfStaff({
    ...uncertain, workItems: [...base.workItems, active]
  }).reason, 'ACTIVE_WORK_MISSING_CLAIM');
  assert.equal(coordinateChiefOfStaff({
    ...uncertain,
    issueClaimObservations: [
      ...base.issueClaimObservations, issueClaimObservation(103, {assignees: ['developer']})
    ],
    workItems: [...base.workItems, active]
  }).reason, 'ACTIVE_WORK_MISSING_CLAIM');

  const cleared = coordinateChiefOfStaff({
    ...uncertain,
    issueClaimObservations: [...base.issueClaimObservations, issueClaimObservation(103, {state: 'closed'})]
  });
  assert.deepEqual(cleared.scheduled.map(item => item.issueNumber), [101, 102]);

  const closedAssigned = coordinateChiefOfStaff({
    ...uncertain,
    issueClaimObservations: [
      ...base.issueClaimObservations, issueClaimObservation(103, {state: 'closed', assignees: ['developer']})
    ]
  });
  assert.deepEqual(closedAssigned.scheduled.map(item => item.issueNumber), [101]);
  assert.deepEqual(closedAssigned.blockedItems, [{id: 3, issueNumber: 102, reason: 'LANE_OCCUPIED'}]);
});

test('coordinateChiefOfStaff rejects malformed or cross-repository queue records', () => {
  const base = coordinateFixture();
  let getterCalled = false;
  const unsafeState = queueState();
  Object.defineProperty(unsafeState, 'entries', {
    enumerable: true, get() { getterCalled = true; return []; }
  });
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: {...base.claimInventory, state: unsafeState}
  }).reason, 'CLAIM_INVENTORY_UNVERIFIED');
  assert.equal(getterCalled, false);
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [issueLease(103, {repository: 'other/repo'})])
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [issueLease(103, {
      claimedAtMs: 995, leaseTtlMs: 1000, leaseExpiresAtMs: 1500,
      maxExecutionMs: 1000, executionDeadlineMs: 1995
    })])
  }).reason, 'INVALID_CLAIM_INVENTORY');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [issueLease(103, {
      claimedAtMs: 500, leaseExpiresAtMs: 499, executionDeadlineMs: 2500
    })])
  }).reason, 'INVALID_CLAIM_INVENTORY');
  for (const [workId, expected] of [
    ['8:issue:101', 'REPOSITORY_MISMATCH'],
    ['7:issue:001', 'INVALID_CLAIM_INVENTORY'],
    ['7:pr:201:not-a-sha', 'INVALID_CLAIM_INVENTORY']
  ]) {
    assert.equal(coordinateChiefOfStaff({
      ...base, claimInventory: claimSnapshot(base, [], {archivedTerminal: [{workId, status: 'completed'}]})
    }).reason, expected);
  }
  const receipt = {
    workId: '7:issue:103', repositoryId: 7, targetType: 'issue', runState: 'lease_expired',
    conclusion: null, previousRunId: 5001, previousRunAttempt: 1, previousGeneration: 1,
    reclaimedGeneration: 2, attempts: 1, maxAttempts: 2, outcome: 'requeued', reclaimedAtMs: 900
  };
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [], {recoveryReceipts: [receipt]})
  }).accepted, true);
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [], {
      recoveryReceipts: [{...receipt, repositoryId: 8, workId: '8:issue:103'}]
    })
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [], {
      recoveryReceipts: [{...receipt, workId: `7:pr:201:${head}`}]
    })
  }).reason, 'INVALID_CLAIM_INVENTORY');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [], {
      recoveryReceipts: [{...receipt, reclaimedAtMs: 991}]
    })
  }).reason, 'INVALID_CLAIM_INVENTORY');
});

test('coordinateChiefOfStaff reports a lower bound rather than predicting CAS generations', async () => {
  const base = coordinateFixture();
  const expired = issueLease(103, {lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 900});
  const refStore = createInMemoryWorkQueueRefStore(queueState([expired]));
  const queue = refStore.readRef();
  const plan = coordinateChiefOfStaff({
    ...base,
    claimInventory: {...base.claimInventory, refOid: queue.oid, state: queue.state},
    issueClaimObservations: [...base.issueClaimObservations, issueClaimObservation(103)]
  });
  assert.deepEqual(plan.scheduled.map(item => item.minimumNextGeneration), [10, 10]);

  const config = {
    schemaVersion: 1,
    project: {key: 'sample', repository: base.repository, defaultBranch: 'main'},
    execution: {enabled: true, mode: 'shadow', stop: false},
    limits: {maxConcurrentLanes: 2, leaseMs: 1000, maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 1000},
    adapters: {workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite'},
    lanes: [
      {id: 'api', owners: ['src/api'], prompt: 'docs/api.md'},
      {id: 'ui', owners: ['src/ui'], prompt: 'docs/ui.md'}
    ]
  };
  const claimed = await claimWorkQueueLease({
    refStore, config, nowMs: 1000,
    githubIssue: issueClaimObservation(101).issue,
    candidate: {
      targetType: 'issue', repository: base.repository, repositoryId: 7, issueNumber: 101,
      lane: 'api', ownedPaths: ['src/api'], workerId: 'worker-new', runId: 9001, leaseTtlMs: 1000
    }
  });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.liveDispatch, false);
  assert.equal(claimed.lease.generation, 11);
  assert.ok(claimed.lease.generation > plan.scheduled[0].minimumNextGeneration);
  assert.notEqual(refStore.readRef().oid, plan.workQueueRefOid);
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

test('coordinateChiefOfStaff enforces durable claim fencing, native claims, expiry, and non-overlapping ownership', () => {
  const base = coordinateFixture();
  const makeClaim = patch => issueLease(patch.issueNumber ?? 101, patch);

  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [null])
  }).reason, 'CLAIM_INVENTORY_UNVERIFIED');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [makeClaim({repositoryId: 8})])
  }).reason, 'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [makeClaim({status: 'requeued'}), makeClaim({status: 'requeued'})])
  }).reason, 'CLAIM_INVENTORY_UNVERIFIED');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [
      makeClaim({}), makeClaim({issueNumber: 103, ownedPaths: ['src/other']})
    ])
  }).reason, 'DUPLICATE_ACTIVE_LANE_CLAIM');
  assert.equal(coordinateChiefOfStaff({
    ...base, claimInventory: claimSnapshot(base, [
      makeClaim({lane: 'a', ownedPaths: ['src/api']}),
      makeClaim({issueNumber: 103, lane: 'b', ownedPaths: ['src/api/sub']})
    ])
  }).reason, 'ACTIVE_OWNERSHIP_OVERLAP');

  // Exercise terminal claim (including cancelled claim that still has an active linked PR),
  // active lease, native claim, expired lease advancing generation, bidirectional generation fence,
  // lane collision, and path overlap in one deterministic tick.
  const scenario = {
    ...base,
    policy: {...base.policy, maxConcurrentItems: 6},
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 103, lane: 'docs', ownedPaths: ['docs'], status: 'completed'}),
      makeClaim({issueNumber: 109, lane: 'cancelled-pr', ownedPaths: ['src/cancelled'], status: 'cancelled'}),
      makeClaim({issueNumber: 104, lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 1500}),
      makeClaim({issueNumber: 105, lane: 'sec', ownedPaths: ['sec'], status: 'requeued'}),
      makeClaim({issueNumber: 101, lane: 'api', ownedPaths: ['src/api'], generation: 3, leaseExpiresAtMs: 900}),
      makeClaim({issueNumber: 106, lane: 'data', ownedPaths: ['data'], status: 'requeued', generation: 4}),
      makeClaim({issueNumber: 110, lane: 'ahead', ownedPaths: ['src/ahead'], status: 'requeued', generation: 3})
    ]),
    issueClaimObservations: [
      ...[100, 101, 102, 103, 104, 106, 107, 108, 110, 111]
        .map(number => issueClaimObservation(number)),
      issueClaimObservation(105, {assignees: ['developer']}),
      issueClaimObservation(109, {openLinkedPullRequests: [{number: 201, isDraft: false}]})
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
  assert.deepEqual(out.scheduled.map(i => ({issueNumber: i.issueNumber, minimumNextGeneration: i.minimumNextGeneration})),
    [{issueNumber: 101, minimumNextGeneration: 10}]);
  assert.equal(out.expiredClaims.length, 1);
  assert.equal(out.expiredClaims[0].minimumNextGeneration, 10);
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
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 200, lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 1500})
    ])
  });
  assert.equal(deducted.accepted, true);
  assert.equal(deducted.availableCapacity, 1);
  assert.deepEqual(deducted.scheduled.map(i => i.issueNumber), [101]);
  assert.deepEqual(deducted.blockedItems, [{id: 3, issueNumber: 102, reason: 'CAPACITY_BOUNDED'}]);

  // Active work items must have a matching active claim; missing or mismatched claim fails closed.
  const activeWorkItem = {
    id: 4, issueNumber: 201, lane: 'infra', ownedPaths: ['infra'], priority: 0,
    state: 'active', dependencies: [], requiresOwnerApproval: false,
    reviewState: 'not-applicable', expectedPrHeadSha: null, prHeadSha: null, authorLogin: 'dev-c', expectedGeneration: 2
  };
  assert.equal(coordinateChiefOfStaff({
    ...base,
    workItems: [...base.workItems, activeWorkItem]
  }).reason, 'ACTIVE_WORK_MISSING_CLAIM');
  assert.equal(coordinateChiefOfStaff({
    ...base,
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 201, lane: 'ops', ownedPaths: ['infra'], leaseExpiresAtMs: 1500})
    ]),
    workItems: [...base.workItems, activeWorkItem]
  }).reason, 'ACTIVE_WORK_CLAIM_MISMATCH');
  assert.equal(coordinateChiefOfStaff({
    ...base,
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 201, lane: 'infra', ownedPaths: ['infra/other'], leaseExpiresAtMs: 1500})
    ]),
    workItems: [...base.workItems, activeWorkItem]
  }).reason, 'ACTIVE_WORK_CLAIM_MISMATCH');
  const activeMatched = coordinateChiefOfStaff({
    ...base,
    policy: {...base.policy, maxConcurrentItems: 2},
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 201, lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 1500})
    ]),
    workItems: [...base.workItems, activeWorkItem]
  });
  assert.equal(activeMatched.accepted, true);
  assert.equal(activeMatched.availableCapacity, 1);
  assert.deepEqual(activeMatched.scheduled.map(i => i.issueNumber), [101]);
  assert.equal(coordinateChiefOfStaff({
    ...base,
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 201, lane: 'infra', ownedPaths: ['infra'], leaseExpiresAtMs: 1500})
    ]),
    workItems: [...base.workItems, {...activeWorkItem, expectedGeneration: 1}]
  }).reason, 'ACTIVE_WORK_STALE_GENERATION');

  // Active claim path matching compares set membership regardless of array order, while rejecting size mismatches.
  const activeReordered = coordinateChiefOfStaff({
    ...base,
    policy: {...base.policy, maxConcurrentItems: 2},
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 201, lane: 'infra', ownedPaths: ['ops', 'infra'], leaseExpiresAtMs: 1500})
    ]),
    workItems: [...base.workItems, {...activeWorkItem, ownedPaths: ['infra', 'ops']}]
  });
  assert.equal(activeReordered.accepted, true);
  assert.equal(activeReordered.availableCapacity, 1);
  assert.equal(coordinateChiefOfStaff({
    ...base,
    claimInventory: claimSnapshot(base, [
      makeClaim({issueNumber: 201, lane: 'infra', ownedPaths: ['infra', 'ops'], leaseExpiresAtMs: 1500})
    ]),
    workItems: [...base.workItems, activeWorkItem]
  }).reason, 'ACTIVE_WORK_CLAIM_MISMATCH');
});

test('coordinateChiefOfStaff enforces human-only exact-head approvals, review boundaries, and DAG integrity', () => {
  const base = coordinateFixture();
  const makeApproval = patch => ({
    approvalId: 'apr-1', repositoryId: 7, action: 'coordinate-work', subjectId: 101,
    headSha: prHeadA, approver: 'repo-owner', actorType: 'human', authorLogin: 'dev-a',
    state: 'approved', approvedAtMs: 990, ...patch
  });

  assert.equal(coordinateChiefOfStaff({...base, approvals: [null]}).reason, 'INVALID_APPROVAL');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({repositoryId: 8})]}).reason,
    'REPOSITORY_MISMATCH');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({approvedAtMs: 1001})]}).reason,
    'FUTURE_APPROVAL_TIMESTAMP');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({actorType: 'agent'})]}).reason,
    'NON_HUMAN_APPROVAL_FORBIDDEN');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({approver: 'stranger'})]}).reason,
    'UNAUTHORIZED_APPROVER');
  assert.equal(coordinateChiefOfStaff({...base, approvals: [makeApproval({approver: 'Repo-Owner', authorLogin: 'repo-owner'})]}).reason,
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
  assert.equal(revFirst.accepted, true);
  assert.deepEqual(revFirst.blockedItems, [{id: 2, issueNumber: 101, reason: 'APPROVAL_REVOKED'}]);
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
  assert.equal(staleAccepted.accepted, false);
  assert.equal(staleAccepted.reason, 'STALE_ACCEPTED_HEAD');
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
  assert.match(roleDoc, /chief-of-staff/);
  assert.match(roleDoc, /Copilot Memory/);
  assert.match(roleDoc, /#211/);
  assert.match(roleDoc, /#205/);
  assert.match(roleDoc, /\$0/);
  assert.match(roleDoc, /liveDispatch: false/);
  assert.doesNotMatch(roleDoc, /```mermaid/i);
});
