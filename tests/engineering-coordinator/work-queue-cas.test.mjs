import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runTick} from '../../tools/engineering-coordinator/coordinator.mjs';
import {openEventJournal} from '../../tools/engineering-coordinator/event-journal.mjs';
import {pathsOverlap} from '../../tools/engineering-coordinator/planner.mjs';
import {createSQLiteStateStore} from '../../tools/engineering-coordinator/sqlite-state-store.mjs';
import {
  ACTIVE_ISSUE_CLAIM_LABELS,
  AUTHORIZED_CLAIM_BOT_LOGIN,
  MAX_APPROVED_ONBOARDING_ISSUES,
  MAX_LEASE_TTL_MS,
  PRIMARY_ISSUE_CLAIM_LABEL,
  PROTECTED_WORK_QUEUE_REF,
  SUPPORTED_CLAIM_HARNESSES,
  ZERO_GIT_OID,
  buildIssueClaimStampPayload,
  claimAutonomousIssueLease,
  claimWorkQueueLease,
  createInMemoryWorkQueueRefStore,
  evaluateGitHubIssueSignals,
  evaluateUniversalIssueClaim,
  planUnifiedWorkQueue,
  reconcileWorkQueueRunStates,
  renewWorkQueueLease,
  settleWorkQueueLease,
  simulateDurableCasLifecycle,
  validateOnboardingConsent
} from '../../tools/engineering-coordinator/work-queue-cas.mjs';
import {PINNED_GHAW_RELEASE} from '../../tools/engineering-factory/gh-aw-lock-verifier.mjs';

const REPO = 'Jamula/SoftwareFactory';
const REPO_ID = 1471342715;
const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const LOCK_SHA = 'c'.repeat(64);
const TRACE = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

function makeConfig(overrides = {}) {
  return {
    schemaVersion: 1,
    project: {
      key: 'software-factory',
      repository: REPO,
      defaultBranch: 'main'
    },
    execution: {
      enabled: true,
      mode: 'shadow',
      stop: false,
      ...overrides.execution
    },
    limits: {
      maxConcurrentLanes: 2,
      leaseMs: 60000,
      maxAttempts: 2,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      ...overrides.limits
    },
    adapters: {
      workTracker: 'mock',
      engineeringAgent: 'mock',
      state: 'sqlite'
    },
    lanes: overrides.lanes ?? [
      {id: 'factory', owners: ['tools/engineering-factory'], prompt: 'docs/prompts/factory.md', specialist: 'infra'},
      {id: 'coordinator', owners: ['tools/engineering-coordinator'], prompt: 'docs/prompts/coord.md', specialist: 'coordinator'},
      {id: 'docs', owners: ['docs'], prompt: 'docs/prompts/docs.md', specialist: 'docs'}
    ]
  };
}

function makeIssueCandidate(overrides = {}) {
  return {
    targetType: 'issue',
    repository: REPO,
    repositoryId: REPO_ID,
    issueNumber: 42,
    lane: 'factory',
    ownedPaths: ['tools/engineering-factory/core.mjs'],
    workerId: 'worker-alpha',
    runId: 1001,
    leaseTtlMs: 60000,
    maxExecutionMs: 180000,
    traceparent: TRACE,
    lockSha256: LOCK_SHA,
    ...overrides
  };
}

function makePrCandidate(overrides = {}) {
  return {
    targetType: 'pull_request',
    repository: REPO,
    repositoryId: REPO_ID,
    pullNumber: 99,
    headSha: HEAD_A,
    lane: 'coordinator',
    ownedPaths: ['tools/engineering-coordinator/planner.mjs'],
    workerId: 'worker-beta',
    runId: 2002,
    leaseTtlMs: 60000,
    maxExecutionMs: 120000,
    ...overrides
  };
}

test('in-memory git-ref CAS store enforces refs/heads/work-queue, non-force updates, and expectedOid matching', () => {
  assert.throws(() => createInMemoryWorkQueueRefStore({invalid: true}), /INVALID_INITIAL_WORK_QUEUE_STATE/);

  const store = createInMemoryWorkQueueRefStore();
  const initial = store.readRef();
  assert.equal(initial.ok, true);
  assert.equal(initial.ref, PROTECTED_WORK_QUEUE_REF);
  assert.equal(initial.oid, ZERO_GIT_OID);
  assert.equal(initial.state, null);

  assert.equal(store.readRef('refs/heads/main').reason, 'UNPROTECTED_WORK_QUEUE_REF');

  const validState = {
    schemaVersion: 1,
    protocol: 'v3',
    sequence: 1,
    nextGeneration: 1,
    entries: [],
    recoveryReceipts: []
  };

  assert.equal(store.compareAndSwapRef(null).reason, 'INVALID_CAS_REQUEST');
  assert.equal(store.compareAndSwapRef({
    ref: PROTECTED_WORK_QUEUE_REF,
    expectedOid: ZERO_GIT_OID,
    nextState: validState,
    force: true
  }).reason, 'FORCE_UPDATE_FORBIDDEN');
  assert.equal(store.compareAndSwapRef({
    ref: PROTECTED_WORK_QUEUE_REF,
    expectedOid: ZERO_GIT_OID,
    nextState: validState,
    force: 'yes'
  }).reason, 'INVALID_CAS_REQUEST');
  assert.equal(store.compareAndSwapRef({
    ref: 'refs/heads/main',
    expectedOid: ZERO_GIT_OID,
    nextState: validState,
    force: false
  }).reason, 'UNPROTECTED_WORK_QUEUE_REF');
  assert.equal(store.compareAndSwapRef({
    ref: PROTECTED_WORK_QUEUE_REF,
    expectedOid: 'bad-oid',
    nextState: validState
  }).reason, 'INVALID_CAS_REQUEST');
  assert.equal(store.compareAndSwapRef({
    ref: PROTECTED_WORK_QUEUE_REF,
    expectedOid: ZERO_GIT_OID,
    nextState: {...validState, schemaVersion: 99}
  }).reason, 'INVALID_NEXT_STATE');

  const applied = store.compareAndSwapRef({
    ref: PROTECTED_WORK_QUEUE_REF,
    expectedOid: ZERO_GIT_OID,
    nextState: validState,
    force: false
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.reason, 'CAS_APPLIED');
  assert.notEqual(applied.oid, ZERO_GIT_OID);

  const conflict = store.compareAndSwapRef({
    ref: PROTECTED_WORK_QUEUE_REF,
    expectedOid: ZERO_GIT_OID,
    nextState: {...validState, sequence: 2},
    force: false
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'CAS_CONFLICT');
  assert.equal(conflict.currentOid, applied.oid);

  const seededStore = createInMemoryWorkQueueRefStore(validState);
  const seededSnap = seededStore.readRef();
  assert.equal(seededSnap.oid, applied.oid);
  assert.deepEqual(seededSnap.state, validState);
});

test('planUnifiedWorkQueue bridges shadow-runtime tasks with planner.mjs lanes, policy, and active CAS leases', async () => {
  const config = makeConfig({limits: {maxConcurrentLanes: 3, leaseMs: 60000, maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 1000}});
  const refStore = createInMemoryWorkQueueRefStore();

  const claimed = await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 1, ownedPaths: ['tools/engineering-factory/a.mjs']}),
    nowMs: 1000
  });
  assert.equal(claimed.ok, true);

  const shadowInput = {
    enabled: true,
    stop: false,
    capacity: 2,
    quotaVerified: true,
    tasks: [
      {id: 2, priority: 1, state: 'approved', dependencies: [], paths: ['tools/engineering-factory/b.mjs']},
      {id: 3, priority: 2, state: 'approved', dependencies: [], paths: ['tools/engineering-coordinator/c.mjs']},
      {id: 4, priority: 0, state: 'pending', dependencies: [], paths: ['docs/roadmap.md']},
      {id: 5, priority: 0, state: 'accepted', dependencies: [], paths: ['docs/policy.md']}
    ]
  };

  const duringActive = planUnifiedWorkQueue({
    config,
    shadowInput,
    activeLeases: [claimed.lease],
    nowMs: 2000,
    policy: {
      now: 2000,
      agingMs: 1000,
      riskCeiling: 'medium',
      ready: [
        {id: 2, readySince: 1000, risk: 'low'},
        {id: 3, readySince: 1000, risk: 'low'}
      ]
    }
  });
  assert.equal(duringActive.shadow, true);
  assert.equal(duringActive.liveDispatch, false);
  assert.deepEqual(duringActive.readyIds, [3]);
  assert.ok(duringActive.blockedTasks.some(item => item.id === 2));

  // Once the lease expires, task 2 is no longer blocked by the expired reservation.
  const afterExpiry = planUnifiedWorkQueue({
    config,
    shadowInput,
    activeLeases: [claimed.lease],
    nowMs: 200000
  });
  assert.deepEqual(afterExpiry.readyIds, [2, 3]);

  assert.equal(planUnifiedWorkQueue(null).reason, 'INVALID_UNIFIED_PLAN_INPUT');
  assert.equal(planUnifiedWorkQueue({config, shadowInput, nowMs: -1}).reason, 'INVALID_UNIFIED_PLAN_INPUT');
  assert.equal(planUnifiedWorkQueue({config: {}, shadowInput, nowMs: 0}).reason, 'INVALID_PROJECT_CONFIG');
  assert.equal(planUnifiedWorkQueue({config, shadowInput: null, nowMs: 0}).reason, 'INVALID_SHADOW_INPUT');
  assert.equal(planUnifiedWorkQueue({config, shadowInput: {...shadowInput, stop: true}, nowMs: 0}).reason, 'STOPPED');
  assert.equal(planUnifiedWorkQueue({config, shadowInput: {...shadowInput, quotaVerified: false}, nowMs: 0}).reason, 'CAPACITY_UNKNOWN');
  assert.equal(planUnifiedWorkQueue({config, shadowInput: {...shadowInput, tasks: null}, nowMs: 0}).reason, 'INVALID_TASKS');
  assert.equal(planUnifiedWorkQueue({config, shadowInput, activeLeases: [null], nowMs: 0}).reason, 'INVALID_ACTIVE_LEASES');
  assert.equal(planUnifiedWorkQueue({
    config,
    shadowInput: {...shadowInput, tasks: [{id: 1, priority: 0, state: 'invalid', dependencies: [], paths: ['docs/a.md']}]},
    nowMs: 0
  }).reason, 'INVALID_TASKS');

  // Regression: revoked Proxy policy and getter-backed policy/ready/entry fields fail closed without throwing or invoking getters
  let policyTraps = 0;
  const policyTrap = () => {
    policyTraps++;
    throw new Error('policy getter/trap must not run');
  };
  const revokedPolicy = Proxy.revocable({now: 0, agingMs: 1000, riskCeiling: 'low', ready: []}, {get: policyTrap});
  revokedPolicy.revoke();
  const getterPolicy = {now: 0, agingMs: 1000, riskCeiling: 'low'};
  Object.defineProperty(getterPolicy, 'ready', {enumerable: true, get: policyTrap});
  const getterReadyArr = [];
  Object.defineProperty(getterReadyArr, '0', {enumerable: true, get: policyTrap});
  getterReadyArr.length = 1;
  const getterEntry = {id: 2, readySince: 0};
  Object.defineProperty(getterEntry, 'risk', {enumerable: true, get: policyTrap});
  for (const badPolicy of [
    revokedPolicy.proxy,
    getterPolicy,
    {now: 0, agingMs: 1000, riskCeiling: 'low', ready: getterReadyArr},
    {now: 0, agingMs: 1000, riskCeiling: 'low', ready: [getterEntry]}
  ]) {
    assert.equal(planUnifiedWorkQueue({
      config,
      shadowInput,
      nowMs: 2000,
      policy: badPolicy
    }).reason, 'SCHEDULING_POLICY_UNKNOWN');
  }
  assert.equal(policyTraps, 0);
  const revokedDeps = Proxy.revocable([], {});
  revokedDeps.revoke();
  for (const badDeps of [null, 42, '', new Array(1), revokedDeps.proxy]) {
    assert.equal(planUnifiedWorkQueue({
      config,
      shadowInput: {...shadowInput, tasks: [{id: 1, priority: 0, state: 'approved', dependencies: badDeps, paths: ['docs/a.md']}]},
      nowMs: 0
    }).reason, 'INVALID_TASKS');
  }
  assert.equal(planUnifiedWorkQueue({
    config,
    shadowInput: {...shadowInput, tasks: [{id: 1, priority: 0, state: 'approved', dependencies: [], paths: ['unowned/file.mjs']}]},
    nowMs: 0
  }).reason, 'LANE_OWNERSHIP_VIOLATION');
  assert.equal(planUnifiedWorkQueue({
    config,
    shadowInput: {...shadowInput, tasks: [{id: 1, priority: 0, state: 'approved', lane: 'docs', dependencies: [], paths: ['tools/engineering-factory/a.mjs']}]},
    nowMs: 0
  }).reason, 'LANE_OWNERSHIP_VIOLATION');

  // PR active lease reservation id mapping
  const prClaim = await claimWorkQueueLease({
    refStore,
    config,
    candidate: makePrCandidate({pullNumber: 77}),
    nowMs: 2000
  });
  assert.equal(prClaim.ok, true);
  const withPrLease = planUnifiedWorkQueue({
    config,
    shadowInput: {
      enabled: true,
      stop: false,
      capacity: 3,
      quotaVerified: true,
      tasks: [{id: 88, priority: 0, state: 'approved', dependencies: [], paths: ['docs/GUIDE.md']}]
    },
    activeLeases: [prClaim.lease],
    nowMs: 3000
  });
  assert.deepEqual(withPrLease.readyIds, [88]);
});

test('prevents duplicate issue/PR+head claims, overlapping ownedPaths, reserved lanes, capacity breaches, and force updates', async () => {
  const config = makeConfig({
    lanes: [
      {id: 'factory-a', owners: ['tools/engineering-factory'], prompt: 'docs/prompts/a.md'},
      {id: 'coord', owners: ['tools/engineering-coordinator'], prompt: 'docs/prompts/b.md'},
      {id: 'docs', owners: ['docs'], prompt: 'docs/prompts/c.md'}
    ]
  });
  const refStore = createInMemoryWorkQueueRefStore();

  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({lane: 'factory-a'}),
    nowMs: 1000,
    force: true
  })).reason, 'FORCE_UPDATE_FORBIDDEN');

  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({lane: 'factory-a'}),
    nowMs: 1000,
    stop: true
  })).reason, 'STOPPED');

  const first = await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({
      issueNumber: 10,
      lane: 'factory-a',
      ownedPaths: ['tools/engineering-factory/sub']
    }),
    nowMs: 1000
  });
  assert.equal(first.ok, true);
  assert.equal(first.lease.generation, 1);

  // Duplicate (repositoryId, issueNumber)
  const dupIssue = await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({
      issueNumber: 10,
      lane: 'factory-a',
      ownedPaths: ['tools/engineering-factory/other.mjs'],
      workerId: 'worker-two',
      runId: 1002
    }),
    nowMs: 2000
  });
  assert.equal(dupIssue.reason, 'DUPLICATE_ACTIVE_CLAIM');

  // Overlapping path (parent dir overlaps tools/engineering-factory/sub even if lanes were reconfigured)
  const overlapCfg = {
    ...config,
    lanes: [
      {id: 'factory-root', owners: ['tools'], prompt: 'docs/b.md'},
      {id: 'docs', owners: ['docs'], prompt: 'docs/c.md'}
    ]
  };
  assert.equal((await claimWorkQueueLease({
    refStore,
    config: overlapCfg,
    candidate: makeIssueCandidate({
      issueNumber: 11,
      lane: 'factory-root',
      ownedPaths: ['tools/engineering-factory']
    }),
    nowMs: 2000
  })).reason, 'OWNED_PATHS_OVERLAP');

  // Same lane with disjoint path -> LANE_RESERVED
  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({
      issueNumber: 12,
      lane: 'factory-a',
      ownedPaths: ['tools/engineering-factory/disjoint.mjs']
    }),
    nowMs: 2000
  })).reason, 'LANE_RESERVED');

  // Claim PR candidate on second lane
  const prClaim = await claimWorkQueueLease({
    refStore,
    config,
    candidate: makePrCandidate({lane: 'coord', pullNumber: 55, headSha: HEAD_A}),
    nowMs: 2000
  });
  assert.equal(prClaim.ok, true);
  assert.equal(prClaim.lease.generation, 2);

  // Duplicate (repositoryId, pullNumber, headSha)
  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makePrCandidate({lane: 'coord', pullNumber: 55, headSha: HEAD_A, runId: 2099}),
    nowMs: 2500
  })).reason, 'DUPLICATE_ACTIVE_CLAIM');

  // Different headSha on same PR when maxConcurrentLanes (2) is full -> CAPACITY_FULL
  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makePrCandidate({
      lane: 'docs',
      pullNumber: 55,
      headSha: HEAD_B,
      ownedPaths: ['docs/gh-aw-orchestration.md']
    }),
    nowMs: 2500
  })).reason, 'CAPACITY_FULL');
});

test('enforces bounded execution TTL (1..3_600_000 ms), clamps renewals, fences stale generations, and settles leases', async () => {
  const config = makeConfig();
  const refStore = createInMemoryWorkQueueRefStore();

  for (const badTtl of [0, -5, MAX_LEASE_TTL_MS + 1]) {
    assert.equal((await claimWorkQueueLease({
      refStore,
      config,
      candidate: makeIssueCandidate({leaseTtlMs: badTtl}),
      nowMs: 1000
    })).reason, 'INVALID_LEASE_TTL');
  }
  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({leaseTtlMs: 60000, maxExecutionMs: 30000}),
    nowMs: 1000
  })).reason, 'INVALID_LEASE_TTL');
  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({leaseTtlMs: 60000, maxExecutionMs: MAX_LEASE_TTL_MS + 1}),
    nowMs: 1000
  })).reason, 'INVALID_LEASE_TTL');

  const claim = await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({
      issueNumber: 7,
      leaseTtlMs: 50000,
      maxExecutionMs: 90000
    }),
    nowMs: 10000
  });
  assert.equal(claim.ok, true);
  assert.equal(claim.lease.leaseExpiresAtMs, 60000);
  assert.equal(claim.lease.executionDeadlineMs, 100000);

  // Renew at t=50000 with 40000ms TTL advances leaseExpiresAtMs to 90000;
  // an out-of-order renewal at t=12000 with 50000ms TTL (62000) MUST NOT shorten leaseExpiresAtMs below 90000!
  const midRenewed = await renewWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'worker-alpha',
    generation: claim.lease.generation,
    leaseTtlMs: 40000,
    nowMs: 50000
  });
  assert.equal(midRenewed.ok, true);
  assert.equal(midRenewed.lease.leaseExpiresAtMs, 90000);

  const outOfOrderRenewed = await renewWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'worker-alpha',
    generation: claim.lease.generation,
    leaseTtlMs: 50000,
    nowMs: 12000
  });
  assert.equal(outOfOrderRenewed.ok, true);
  assert.equal(outOfOrderRenewed.lease.leaseExpiresAtMs, 90000);

  // Renew at t=55000 with 60000ms TTL clamps leaseExpiresAtMs to executionDeadlineMs (100000)
  const renewed = await renewWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'worker-alpha',
    generation: claim.lease.generation,
    leaseTtlMs: 60000,
    nowMs: 55000
  });
  assert.equal(renewed.ok, true);
  assert.equal(renewed.lease.leaseExpiresAtMs, 100000);

  // Cannot renew past executionDeadlineMs
  assert.equal((await renewWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'worker-alpha',
    generation: claim.lease.generation,
    leaseTtlMs: 30000,
    nowMs: 100000
  })).reason, 'EXECUTION_TTL_EXCEEDED');

  assert.equal((await renewWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'worker-alpha',
    generation: claim.lease.generation,
    leaseTtlMs: 30000,
    nowMs: 5000
  })).reason, 'CLOCK_SKEW_REJECTED');

  assert.equal((await renewWorkQueueLease({
    refStore,
    workId: 'missing',
    workerId: 'worker-alpha',
    generation: 1,
    leaseTtlMs: 1000,
    nowMs: 20000
  })).reason, 'WORK_NOT_FOUND');

  assert.equal((await renewWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'other-worker',
    generation: claim.lease.generation,
    leaseTtlMs: 1000,
    nowMs: 20000
  })).reason, 'LEASE_NOT_HELD');

  assert.equal((await renewWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'worker-alpha',
    generation: 999,
    leaseTtlMs: 1000,
    nowMs: 20000
  })).reason, 'STALE_GENERATION');

  // Settle completed within deadline
  const settled = await settleWorkQueueLease({
    refStore,
    workId: claim.lease.workId,
    workerId: 'worker-alpha',
    generation: claim.lease.generation,
    outcome: 'completed',
    nowMs: 80000
  });
  assert.equal(settled.ok, true);
  assert.equal(settled.lease.status, 'completed');

  // Completed work cannot be claimed again
  assert.equal((await claimWorkQueueLease({
    refStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 7, runId: 1009}),
    nowMs: 81000
  })).reason, 'WORK_ALREADY_COMPLETED');

  // Regression: in-flight renewal race!
  // Lease A expires at t=100; A begins renewal at t=90 (initial readRef deferred),
  // B claims the same lane/paths at t=100 (atomically fencing expired A),
  // and A's CAS retry MUST fail closed with STALE_GENERATION instead of reactivating A alongside B!
  const raceStore = createInMemoryWorkQueueRefStore();
  const leaseA = await claimWorkQueueLease({
    refStore: raceStore,
    config,
    candidate: makeIssueCandidate({
      issueNumber: 200,
      lane: 'factory',
      ownedPaths: ['tools/engineering-factory/race.mjs'],
      workerId: 'worker-A',
      runId: 5001,
      leaseTtlMs: 100,
      maxExecutionMs: 500
    }),
    nowMs: 0
  });
  assert.equal(leaseA.ok, true);
  assert.equal(leaseA.lease.leaseExpiresAtMs, 100);

  let injectedCompetingClaim = false;
  const interleavedStore = {
    async readRef(ref) {
      return raceStore.readRef(ref);
    },
    async compareAndSwapRef(req) {
      if (!injectedCompetingClaim) {
        injectedCompetingClaim = true;
        const claimB = await claimWorkQueueLease({
          refStore: raceStore,
          config,
          candidate: makeIssueCandidate({
            issueNumber: 201,
            lane: 'factory',
            ownedPaths: ['tools/engineering-factory/race.mjs'],
            workerId: 'worker-B',
            runId: 5002,
            leaseTtlMs: 100,
            maxExecutionMs: 500
          }),
          nowMs: 100
        });
        assert.equal(claimB.ok, true);
      }
      return raceStore.compareAndSwapRef(req);
    }
  };

  const racingRenewal = await renewWorkQueueLease({
    refStore: interleavedStore,
    config,
    workId: leaseA.lease.workId,
    workerId: 'worker-A',
    generation: leaseA.lease.generation,
    leaseTtlMs: 60,
    nowMs: 90,
    maxCasAttempts: 3
  });
  assert.equal(racingRenewal.ok, false);
  assert.equal(racingRenewal.reason, 'STALE_GENERATION');

  const finalRaceEntries = raceStore.readRef().state.entries;
  const activeAfterRace = finalRaceEntries.filter(e => e.status === 'leased');
  assert.equal(activeAfterRace.length, 1);
  assert.equal(activeAfterRace[0].workerId, 'worker-B');

  // Regression: when config.limits.maxAttempts is lowered from 2 to 1 after attempt 1 is claimed,
  // claiming another item after attempt 1 expires marks the expired item 'exhausted' (not 'requeued')
  // so terminal compaction can archive it instead of stranding a non-claimable slot!
  const loweredCeilingStore = createInMemoryWorkQueueRefStore();
  const initialClaim = await claimWorkQueueLease({
    refStore: loweredCeilingStore,
    config: makeConfig({limits: {maxAttempts: 2}}),
    candidate: makeIssueCandidate({
      issueNumber: 250,
      lane: 'factory',
      ownedPaths: ['tools/engineering-factory/lowered-ceiling.mjs'],
      workerId: 'worker-1',
      runId: 5101,
      leaseTtlMs: 100,
      maxExecutionMs: 500,
      maxAttempts: 2
    }),
    nowMs: 0
  });
  assert.equal(initialClaim.ok, true);
  assert.equal(initialClaim.lease.attempts, 1);
  assert.equal(initialClaim.lease.maxAttempts, 2);

  const loweredConfig = makeConfig({limits: {maxAttempts: 1}});
  const nextClaimAfterExpiry = await claimWorkQueueLease({
    refStore: loweredCeilingStore,
    config: loweredConfig,
    candidate: makeIssueCandidate({
      issueNumber: 251,
      lane: 'factory',
      ownedPaths: ['tools/engineering-factory/lowered-ceiling.mjs'],
      workerId: 'worker-2',
      runId: 5102,
      leaseTtlMs: 100,
      maxExecutionMs: 500,
      maxAttempts: 1
    }),
    nowMs: 100
  });
  assert.equal(nextClaimAfterExpiry.ok, true);
  const loweredState = loweredCeilingStore.readRef().state;
  const fencedExpired = loweredState.entries.find(e => e.workId === initialClaim.lease.workId);
  assert.equal(fencedExpired.status, 'exhausted');
  assert.equal(fencedExpired.maxAttempts, 1);
  assert.equal(loweredState.recoveryReceipts.at(-1).outcome, 'exhausted');
  assert.equal(loweredState.recoveryReceipts.at(-1).maxAttempts, 1);

  // Invalid config and config-level stop on renewWorkQueueLease fail closed
  assert.equal((await renewWorkQueueLease({
    refStore: raceStore,
    config: {},
    workId: activeAfterRace[0].workId,
    workerId: 'worker-B',
    generation: activeAfterRace[0].generation,
    leaseTtlMs: 50,
    nowMs: 110
  })).reason, 'INVALID_PROJECT_CONFIG');
  assert.equal((await renewWorkQueueLease({
    refStore: raceStore,
    config: makeConfig({execution: {enabled: true, mode: 'shadow', stop: true}}),
    workId: activeAfterRace[0].workId,
    workerId: 'worker-B',
    generation: activeAfterRace[0].generation,
    leaseTtlMs: 50,
    nowMs: 110
  })).reason, 'STOPPED');

  // Defense-in-depth in renewWorkQueueLease: reject renewal if persisted state has another active entry
  // holding the same lane, overlapping paths, or exceeding maxConcurrentLanes!
  const makeSeededActive = (issueNumber, lane, ownedPath, generation) => ({
    workId: `${REPO_ID}:issue:${issueNumber}`,
    targetType: 'issue',
    repository: REPO,
    repositoryId: REPO_ID,
    issueNumber,
    pullNumber: null,
    headSha: null,
    lane,
    ownedPaths: [ownedPath],
    status: 'leased',
    generation,
    attempts: 1,
    maxAttempts: 2,
    workerId: `worker-${issueNumber}`,
    runId: 6000 + issueNumber,
    runAttempt: 1,
    claimedAtMs: 100,
    leaseTtlMs: 500,
    leaseExpiresAtMs: 600,
    maxExecutionMs: 1000,
    executionDeadlineMs: 1100
  });

  const laneConflictStore = createInMemoryWorkQueueRefStore({
    schemaVersion: 1,
    protocol: 'v3',
    sequence: 2,
    nextGeneration: 3,
    entries: [
      makeSeededActive(301, 'factory', 'tools/engineering-factory/a.mjs', 1),
      makeSeededActive(302, 'factory', 'tools/engineering-factory/b.mjs', 2)
    ],
    recoveryReceipts: []
  });
  assert.equal((await renewWorkQueueLease({
    refStore: laneConflictStore,
    config,
    workId: `${REPO_ID}:issue:301`,
    workerId: 'worker-301',
    generation: 1,
    leaseTtlMs: 100,
    nowMs: 200
  })).reason, 'LANE_RESERVED');

  const pathOverlapStore = createInMemoryWorkQueueRefStore({
    schemaVersion: 1,
    protocol: 'v3',
    sequence: 2,
    nextGeneration: 3,
    entries: [
      makeSeededActive(303, 'factory', 'tools/engineering-factory', 1),
      makeSeededActive(304, 'coordinator', 'tools/engineering-factory/sub.mjs', 2)
    ],
    recoveryReceipts: []
  });
  assert.equal((await renewWorkQueueLease({
    refStore: pathOverlapStore,
    config,
    workId: `${REPO_ID}:issue:303`,
    workerId: 'worker-303',
    generation: 1,
    leaseTtlMs: 100,
    nowMs: 200
  })).reason, 'OWNED_PATHS_OVERLAP');

  const capExceededStore = createInMemoryWorkQueueRefStore({
    schemaVersion: 1,
    protocol: 'v3',
    sequence: 2,
    nextGeneration: 3,
    entries: [
      makeSeededActive(305, 'factory', 'tools/engineering-factory/a.mjs', 1),
      makeSeededActive(306, 'coordinator', 'tools/engineering-coordinator/b.mjs', 2)
    ],
    recoveryReceipts: []
  });
  assert.equal((await renewWorkQueueLease({
    refStore: capExceededStore,
    config: makeConfig({limits: {maxConcurrentLanes: 1, leaseMs: 60000, maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 1000}}),
    workId: `${REPO_ID}:issue:305`,
    workerId: 'worker-305',
    generation: 1,
    leaseTtlMs: 100,
    nowMs: 200
  })).reason, 'CAPACITY_FULL');
});

test('reconcileWorkQueueRunStates handles launch_failed, worker_terminated, run_terminal, run_missing, expiry, maxAttempts, and stop', async () => {
  const config = makeConfig({
    limits: {maxConcurrentLanes: 4, leaseMs: 60000, maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 1000},
    lanes: [
      {id: 'l1', owners: ['src/a'], prompt: 'docs/p.md'},
      {id: 'l2', owners: ['src/b'], prompt: 'docs/p.md'},
      {id: 'l3', owners: ['src/c'], prompt: 'docs/p.md'},
      {id: 'l4', owners: ['src/d'], prompt: 'docs/p.md'}
    ]
  });
  const refStore = createInMemoryWorkQueueRefStore();

  const c1 = await claimWorkQueueLease({
    refStore, config, nowMs: 1000,
    candidate: makeIssueCandidate({issueNumber: 1, lane: 'l1', ownedPaths: ['src/a/1.mjs'], runId: 101})
  });
  const c2 = await claimWorkQueueLease({
    refStore, config, nowMs: 1000,
    candidate: makeIssueCandidate({issueNumber: 2, lane: 'l2', ownedPaths: ['src/b/2.mjs'], runId: 102})
  });
  const c3 = await claimWorkQueueLease({
    refStore, config, nowMs: 1000,
    candidate: makeIssueCandidate({issueNumber: 3, lane: 'l3', ownedPaths: ['src/c/3.mjs'], runId: 103})
  });
  const c4 = await claimWorkQueueLease({
    refStore, config, nowMs: 1000,
    candidate: makeIssueCandidate({issueNumber: 4, lane: 'l4', ownedPaths: ['src/d/4.mjs'], runId: 104, runAttempt: 2, leaseTtlMs: 5000, maxExecutionMs: 10000})
  });
  assert.equal(c4.ok, true);
  assert.equal(c4.lease.runAttempt, 2);

  // Emergency stop blocks crash recovery mutations
  const stopped = await reconcileWorkQueueRunStates({
    refStore,
    observedRuns: [{workId: c1.lease.workId, runId: 101, runAttempt: 1, leaseGeneration: c1.lease.generation, runState: 'launch_failed'}],
    nowMs: 2000,
    stop: true
  });
  assert.equal(stopped.ok, false);
  assert.equal(stopped.reason, 'STOPPED');

  // Regression: nowMs < entry.claimedAtMs (500 < 1000) MUST fail closed with CLOCK_SKEW_REJECTED!
  const clockSkewed = await reconcileWorkQueueRunStates({
    refStore,
    observedRuns: [{workId: c1.lease.workId, runId: 101, runAttempt: 1, leaseGeneration: c1.lease.generation, runState: 'launch_failed'}],
    nowMs: 500
  });
  assert.equal(clockSkewed.ok, false);
  assert.equal(clockSkewed.reason, 'CLOCK_SKEW_REJECTED');

  // Config-level stop also blocks crash recovery mutations; invalid config fails closed
  assert.equal((await reconcileWorkQueueRunStates({
    refStore,
    config: {},
    observedRuns: [],
    nowMs: 2000
  })).reason, 'INVALID_PROJECT_CONFIG');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore,
    config: makeConfig({execution: {enabled: true, mode: 'shadow', stop: true}}),
    observedRuns: [],
    nowMs: 2000
  })).reason, 'STOPPED');

  // Reconcile all 4 states + expired c4 + unknown workId
  const reconciled = await reconcileWorkQueueRunStates({
    refStore,
    config,
    observedRuns: [
      {workId: c1.lease.workId, runId: 101, runAttempt: 1, leaseGeneration: c1.lease.generation, runState: 'launch_failed'},
      {workId: c2.lease.workId, runId: 102, runAttempt: 1, leaseGeneration: c2.lease.generation, runState: 'worker_terminated'},
      {workId: c3.lease.workId, runId: 103, runAttempt: 1, leaseGeneration: c3.lease.generation, runState: 'run_terminal', conclusion: 'success'},
      {workId: `${REPO_ID}:issue:999`, runId: 999, runAttempt: 1, leaseGeneration: 1, runState: 'run_missing'}
    ],
    nowMs: 7000
  });
  assert.equal(reconciled.ok, true);
  assert.equal(reconciled.reason, 'ORPHANS_RECLAIMED');
  assert.equal(reconciled.receipts.length, 4);
  assert.equal(reconciled.receipts[3].workId, c4.lease.workId);
  assert.equal(reconciled.receipts[3].previousRunAttempt, 2);
  assert.equal(reconciled.skipped.length, 1);
  assert.equal(reconciled.skipped[0].reason, 'UNKNOWN_WORK_ID');

  // Generation bumped monotonically beyond initial claims (1..4 -> 5..8)
  assert.deepEqual(reconciled.receipts.map(r => r.reclaimedGeneration), [5, 6, 7, 8]);
  assert.deepEqual(reconciled.receipts.map(r => r.outcome), ['requeued', 'requeued', 'completed', 'requeued']);
  assert.equal(reconciled.receipts[3].runState, 'lease_expired');

  // Zombie worker from generation 1 is fenced off
  assert.equal((await settleWorkQueueLease({
    refStore,
    workId: c1.lease.workId,
    workerId: 'worker-alpha',
    generation: c1.lease.generation,
    outcome: 'completed',
    nowMs: 7500
  })).reason, 'STALE_GENERATION');

  // Re-claim c1 for attempt 2 of 2 (reusing runId 201, runAttempt 2), verify runAttempt & leaseGeneration matching
  const retryClaim = await claimWorkQueueLease({
    refStore, config, nowMs: 8000,
    candidate: makeIssueCandidate({issueNumber: 1, lane: 'l1', ownedPaths: ['src/a/1.mjs'], runId: 201, runAttempt: 2, leaseTtlMs: 3000, maxExecutionMs: 20000})
  });
  assert.equal(retryClaim.ok, true);
  assert.equal(retryClaim.lease.attempts, 2);
  assert.equal(retryClaim.lease.generation, 9);
  assert.equal(retryClaim.lease.runAttempt, 2);

  // Same runId 201 with mismatched runAttempt (1 vs 2) or mismatched leaseGeneration (1 vs 9) is rejected as stale!
  for (const mismatchObs of [
    {workId: c1.lease.workId, runId: 201, runAttempt: 1, leaseGeneration: retryClaim.lease.generation, runState: 'run_terminal', conclusion: 'success'},
    {workId: c1.lease.workId, runId: 201, runAttempt: 2, leaseGeneration: c1.lease.generation, runState: 'worker_terminated'}
  ]) {
    const staleReport = await reconcileWorkQueueRunStates({
      refStore,
      observedRuns: [mismatchObs],
      nowMs: 8500
    });
    assert.equal(staleReport.ok, true);
    assert.equal(staleReport.reason, 'NO_ORPHANS_DETECTED');
    assert.equal(staleReport.skipped[0].reason, 'STALE_OR_INACTIVE_RUN');
  }

  // Regression: once retryClaim's lease expires (t=12000 >= 11000), a stale observation for old runId 101
  // MUST record STALE_OR_INACTIVE_RUN AND still reclaim the expired replacement lease!
  const stalePlusExpired = await reconcileWorkQueueRunStates({
    refStore,
    observedRuns: [{workId: c1.lease.workId, runId: 101, runAttempt: 1, leaseGeneration: c1.lease.generation, runState: 'worker_terminated'}],
    nowMs: 12000
  });
  assert.equal(stalePlusExpired.ok, true);
  assert.equal(stalePlusExpired.reason, 'ORPHANS_RECLAIMED');
  assert.equal(stalePlusExpired.skipped.length, 1);
  assert.equal(stalePlusExpired.skipped[0].reason, 'STALE_OR_INACTIVE_RUN');
  assert.equal(stalePlusExpired.receipts.length, 1);
  assert.equal(stalePlusExpired.receipts[0].runState, 'lease_expired');
  assert.equal(stalePlusExpired.receipts[0].outcome, 'exhausted');

  // Further claim on c1 fails closed with RETRY_CEILING_EXHAUSTED
  assert.equal((await claimWorkQueueLease({
    refStore, config, nowMs: 12500,
    candidate: makeIssueCandidate({issueNumber: 1, lane: 'l1', ownedPaths: ['src/a/1.mjs'], runId: 301})
  })).reason, 'RETRY_CEILING_EXHAUSTED');

  // Regression: terminal 'success' arriving AFTER leaseExpiresAtMs (even before executionDeadlineMs)
  // MUST NOT mark completed — it must reclaim as lease_expired!
  const c2Retry = await claimWorkQueueLease({
    refStore, config, nowMs: 13000,
    candidate: makeIssueCandidate({issueNumber: 2, lane: 'l2', ownedPaths: ['src/b/2.mjs'], runId: 202, leaseTtlMs: 2000, maxExecutionMs: 20000})
  });
  assert.equal(c2Retry.ok, true);
  const lateTerminalSuccess = await reconcileWorkQueueRunStates({
    refStore,
    observedRuns: [{
      workId: c2Retry.lease.workId,
      runId: 202,
      runAttempt: 1,
      leaseGeneration: c2Retry.lease.generation,
      runState: 'run_terminal',
      conclusion: 'success'
    }],
    nowMs: 16000
  });
  assert.equal(lateTerminalSuccess.ok, true);
  assert.equal(lateTerminalSuccess.receipts[0].runState, 'lease_expired');
  assert.equal(lateTerminalSuccess.receipts[0].outcome, 'exhausted');

  // Regression: candidate maxAttempts > config.limits.maxAttempts is rejected, and tightened config.limits.maxAttempts clamps reclamation
  const strictOneAttemptCfg = makeConfig({
    limits: {maxConcurrentLanes: 4, leaseMs: 60000, maxAttempts: 1, baseDelayMs: 100, maxDelayMs: 1000},
    lanes: config.lanes
  });
  assert.equal((await claimWorkQueueLease({
    refStore,
    config: strictOneAttemptCfg,
    nowMs: 17000,
    candidate: makeIssueCandidate({issueNumber: 90, lane: 'l4', ownedPaths: ['src/d/90.mjs'], maxAttempts: 3})
  })).reason, 'RETRY_CEILING_EXCEEDED');

  // c4 was requeued with attempts=1, maxAttempts=2 under earlier config; re-claiming under strictOneAttemptCfg rejects with RETRY_CEILING_EXHAUSTED!
  assert.equal((await claimWorkQueueLease({
    refStore,
    config: strictOneAttemptCfg,
    nowMs: 17000,
    candidate: makeIssueCandidate({issueNumber: 4, lane: 'l4', ownedPaths: ['src/d/4.mjs'], runId: 404})
  })).reason, 'RETRY_CEILING_EXHAUSTED');

  // Claim fresh task 91 under 2-attempt config, then reconcile failure under strictOneAttemptCfg -> clamped to exhausted!
  const c91 = await claimWorkQueueLease({
    refStore,
    config,
    nowMs: 17000,
    candidate: makeIssueCandidate({issueNumber: 91, lane: 'l4', ownedPaths: ['src/d/91.mjs'], runId: 910})
  });
  assert.equal(c91.ok, true);
  const clampedReconcile = await reconcileWorkQueueRunStates({
    refStore,
    config: strictOneAttemptCfg,
    observedRuns: [{
      workId: c91.lease.workId,
      runId: 910,
      runAttempt: 1,
      leaseGeneration: c91.lease.generation,
      runState: 'run_missing'
    }],
    nowMs: 17500
  });
  assert.equal(clampedReconcile.ok, true);
  assert.equal(clampedReconcile.receipts[0].maxAttempts, 1);
  assert.equal(clampedReconcile.receipts[0].outcome, 'exhausted');

  // Regression: lowering config.limits.maxAttempts from 2 to 1 during attempt 2 must NOT fail with INVALID_NEXT_STATE!
  const c92Attempt1 = await claimWorkQueueLease({
    refStore,
    config,
    nowMs: 18000,
    candidate: makeIssueCandidate({issueNumber: 92, lane: 'l4', ownedPaths: ['src/d/92.mjs'], runId: 920})
  });
  assert.equal(c92Attempt1.ok, true);
  assert.equal((await reconcileWorkQueueRunStates({
    refStore,
    config,
    observedRuns: [{
      workId: c92Attempt1.lease.workId,
      runId: 920,
      runAttempt: 1,
      leaseGeneration: c92Attempt1.lease.generation,
      runState: 'worker_terminated'
    }],
    nowMs: 18500
  })).receipts[0].outcome, 'requeued');

  const c92Attempt2 = await claimWorkQueueLease({
    refStore,
    config,
    nowMs: 19000,
    candidate: makeIssueCandidate({issueNumber: 92, lane: 'l4', ownedPaths: ['src/d/92.mjs'], runId: 921, leaseTtlMs: 2000, maxExecutionMs: 10000})
  });
  assert.equal(c92Attempt2.ok, true);
  assert.equal(c92Attempt2.lease.attempts, 2);

  // Now reconcile under strictOneAttemptCfg (maxAttempts = 1 while attempts === 2)
  const c92LoweredReconcile = await reconcileWorkQueueRunStates({
    refStore,
    config: strictOneAttemptCfg,
    observedRuns: [{
      workId: c92Attempt2.lease.workId,
      runId: 921,
      runAttempt: 1,
      leaseGeneration: c92Attempt2.lease.generation,
      runState: 'worker_terminated'
    }],
    nowMs: 19500
  });
  assert.equal(c92LoweredReconcile.ok, true);
  assert.equal(c92LoweredReconcile.reason, 'ORPHANS_RECLAIMED');
  assert.equal(c92LoweredReconcile.receipts[0].attempts, 2);
  assert.equal(c92LoweredReconcile.receipts[0].maxAttempts, 1);
  assert.equal(c92LoweredReconcile.receipts[0].outcome, 'exhausted');
});

test('retries transient CAS conflicts and fails closed on proxies, store errors, cancelled work, and invalid options', async () => {
  const config = makeConfig();
  const backing = createInMemoryWorkQueueRefStore();

  let conflictOnce = true;
  const flakyStore = {
    readRef(ref) {
      return backing.readRef(ref);
    },
    compareAndSwapRef(req) {
      if (conflictOnce) {
        conflictOnce = false;
        return {ok: false, reason: 'CAS_CONFLICT', currentOid: ZERO_GIT_OID};
      }
      return backing.compareAndSwapRef(req);
    }
  };

  const claimedAfterRetry = await claimWorkQueueLease({
    refStore: flakyStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 50, maxExecutionMs: undefined, traceparent: undefined, lockSha256: undefined}),
    nowMs: 1000,
    maxCasAttempts: 2
  });
  assert.equal(claimedAfterRetry.ok, true);
  assert.equal(claimedAfterRetry.casAttempts, 2);

  // Settle as cancelled -> subsequent claim rejected with WORK_CANCELLED
  const cancelled = await settleWorkQueueLease({
    refStore: backing,
    workId: claimedAfterRetry.lease.workId,
    workerId: 'worker-alpha',
    generation: claimedAfterRetry.lease.generation,
    outcome: 'cancelled',
    nowMs: 1500
  });
  assert.equal(cancelled.ok, true);
  assert.equal((await claimWorkQueueLease({
    refStore: backing,
    config,
    candidate: makeIssueCandidate({issueNumber: 50, runId: 1051}),
    nowMs: 2000
  })).reason, 'WORK_CANCELLED');

  // Settle requeued when attempts >= maxAttempts becomes exhausted
  const oneShotClaim = await claimWorkQueueLease({
    refStore: backing,
    config,
    candidate: makeIssueCandidate({issueNumber: 51, maxAttempts: 1}),
    nowMs: 2000
  });
  const settledExhausted = await settleWorkQueueLease({
    refStore: backing,
    workId: oneShotClaim.lease.workId,
    workerId: 'worker-alpha',
    generation: oneShotClaim.lease.generation,
    outcome: 'requeued',
    nowMs: 2500
  });
  assert.equal(settledExhausted.lease.status, 'exhausted');

  // Always-conflicting store hits CAS_CONFLICT_EXHAUSTED across claim, renew, settle, reconcile
  const activeClaim = await claimWorkQueueLease({
    refStore: backing,
    config,
    candidate: makeIssueCandidate({issueNumber: 52, leaseTtlMs: 5000, maxExecutionMs: 20000}),
    nowMs: 3000
  });
  assert.equal(activeClaim.ok, true);

  // Lease expired before executionDeadlineMs on renew & settle completed
  assert.equal((await renewWorkQueueLease({
    refStore: backing,
    workId: activeClaim.lease.workId,
    workerId: 'worker-alpha',
    generation: activeClaim.lease.generation,
    leaseTtlMs: 5000,
    nowMs: 9000
  })).reason, 'LEASE_EXPIRED');
  assert.equal((await settleWorkQueueLease({
    refStore: backing,
    workId: activeClaim.lease.workId,
    workerId: 'worker-alpha',
    generation: activeClaim.lease.generation,
    outcome: 'completed',
    nowMs: 9000
  })).reason, 'LEASE_EXPIRED');
  assert.equal((await settleWorkQueueLease({
    refStore: backing,
    workId: activeClaim.lease.workId,
    workerId: 'worker-alpha',
    generation: activeClaim.lease.generation,
    outcome: 'completed',
    nowMs: 25000
  })).reason, 'EXECUTION_TTL_EXCEEDED');

  const activeClaim2 = await claimWorkQueueLease({
    refStore: backing,
    config,
    candidate: makePrCandidate({pullNumber: 60}),
    nowMs: 10000
  });
  const alwaysConflictStore = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef: () => ({ok: false, reason: 'CAS_CONFLICT'})
  };
  assert.equal((await claimWorkQueueLease({
    refStore: alwaysConflictStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 61, lane: 'docs', ownedPaths: ['docs/A.md']}),
    nowMs: 10500,
    maxCasAttempts: 1
  })).reason, 'CAS_CONFLICT_EXHAUSTED');
  assert.equal((await renewWorkQueueLease({
    refStore: alwaysConflictStore,
    workId: activeClaim2.lease.workId,
    workerId: 'worker-beta',
    generation: activeClaim2.lease.generation,
    leaseTtlMs: 5000,
    nowMs: 10500,
    maxCasAttempts: 1
  })).reason, 'CAS_CONFLICT_EXHAUSTED');
  assert.equal((await settleWorkQueueLease({
    refStore: alwaysConflictStore,
    workId: activeClaim2.lease.workId,
    workerId: 'worker-beta',
    generation: activeClaim2.lease.generation,
    outcome: 'completed',
    nowMs: 10500,
    maxCasAttempts: 1
  })).reason, 'CAS_CONFLICT_EXHAUSTED');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: alwaysConflictStore,
    observedRuns: [{workId: activeClaim2.lease.workId, runId: 2002, runAttempt: 1, leaseGeneration: activeClaim2.lease.generation, runState: 'worker_terminated'}],
    nowMs: 10500,
    maxCasAttempts: 1
  })).reason, 'CAS_CONFLICT_EXHAUSTED');

  // Throwing / corrupted refStore handling
  const throwingReadStore = {
    readRef() { throw new Error('network down'); },
    compareAndSwapRef() { throw new Error('network down'); }
  };
  assert.equal((await claimWorkQueueLease({
    refStore: throwingReadStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 70}),
    nowMs: 1000
  })).reason, 'REF_STORE_UNAVAILABLE');

  const throwingWriteStore = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef() { throw new Error('write failed'); }
  };
  assert.equal((await renewWorkQueueLease({
    refStore: throwingWriteStore,
    workId: activeClaim2.lease.workId,
    workerId: 'worker-beta',
    generation: activeClaim2.lease.generation,
    leaseTtlMs: 5000,
    nowMs: 10500
  })).reason, 'REF_STORE_UNAVAILABLE');
  assert.equal((await settleWorkQueueLease({
    refStore: throwingWriteStore,
    workId: activeClaim2.lease.workId,
    workerId: 'worker-beta',
    generation: activeClaim2.lease.generation,
    outcome: 'completed',
    nowMs: 10500
  })).reason, 'REF_STORE_UNAVAILABLE');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: throwingWriteStore,
    observedRuns: [{workId: activeClaim2.lease.workId, runId: 2002, runAttempt: 1, leaseGeneration: activeClaim2.lease.generation, runState: 'worker_terminated'}],
    nowMs: 10500
  })).reason, 'REF_STORE_UNAVAILABLE');

  const corruptedStore = {
    readRef: () => ({ok: true, oid: HEAD_A, state: null}),
    compareAndSwapRef: () => ({ok: false, reason: 'ERR'})
  };
  assert.equal((await claimWorkQueueLease({
    refStore: corruptedStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 71}),
    nowMs: 1000
  })).reason, 'INVALID_QUEUE_STATE');

  // Revoked and throwing-getter Proxy responses from readRef() and compareAndSwapRef() must never invoke traps!
  let proxyTrapCount = 0;
  const badTrap = () => {
    proxyTrapCount++;
    throw new Error('proxy trap invoked');
  };
  const trapHandler = {get: badTrap, getOwnPropertyDescriptor: badTrap, ownKeys: badTrap, getPrototypeOf: badTrap};
  const revokedSnap = Proxy.revocable({ok: false, reason: 'TRAP'}, trapHandler);
  revokedSnap.revoke();
  const proxyReadStore = {
    readRef: () => new Proxy({ok: false, reason: 'TRAP'}, trapHandler),
    compareAndSwapRef: () => ({ok: false})
  };
  const revokedReadStore = {
    readRef: () => revokedSnap.proxy,
    compareAndSwapRef: () => ({ok: false})
  };
  const getterReadObj = {};
  Object.defineProperty(getterReadObj, 'ok', {enumerable: true, get: badTrap});
  const getterReadStore = {
    readRef: () => getterReadObj,
    compareAndSwapRef: () => ({ok: false})
  };
  const proxyCasStore = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef: () => new Proxy({ok: false, reason: 'TRAP'}, trapHandler)
  };
  const revokedCasStore = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef: () => revokedSnap.proxy
  };
  const asyncNullCasStore = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef: async () => null
  };
  // Thenable plain objects with throwing `get then()` accessors must NEVER invoke `then`!
  const thenGetterReadObj = {ok: true, oid: ZERO_GIT_OID, state: null};
  Object.defineProperty(thenGetterReadObj, 'then', {enumerable: true, get: badTrap});
  const thenGetterReadStore = {
    readRef: () => thenGetterReadObj,
    compareAndSwapRef: () => ({ok: false})
  };
  const thenGetterCasObj = {ok: true, oid: HEAD_A};
  Object.defineProperty(thenGetterCasObj, 'then', {enumerable: true, get: badTrap});
  const thenGetterCasStore = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef: () => thenGetterCasObj
  };
  const taggedPromise = Promise.resolve({ok: true, oid: ZERO_GIT_OID, state: null});
  Object.defineProperty(taggedPromise, 'then', {enumerable: true, get: badTrap});
  const taggedPromiseReadStore = {
    readRef: () => taggedPromise,
    compareAndSwapRef: () => ({ok: false})
  };
  for (const unsafeStore of [
    proxyReadStore,
    revokedReadStore,
    getterReadStore,
    proxyCasStore,
    revokedCasStore,
    asyncNullCasStore,
    thenGetterReadStore,
    thenGetterCasStore,
    taggedPromiseReadStore
  ]) {
    const res = await claimWorkQueueLease({
      refStore: unsafeStore,
      config,
      candidate: makeIssueCandidate({issueNumber: 72, lane: 'docs', ownedPaths: ['docs/PROXY.md']}),
      nowMs: 11000
    });
    assert.equal(res.reason, 'REF_STORE_UNAVAILABLE');
  }
  assert.equal(proxyTrapCount, 0);

  // Regression: mutating caller-owned candidate.ownedPaths or config.limits during async readRef()
  // MUST NOT persist unvalidated paths or altered limits!
  const mutatingBacking = createInMemoryWorkQueueRefStore();
  const mutablePaths = ['docs/SAFE.md'];
  const mutableCandidate = makeIssueCandidate({
    issueNumber: 73,
    lane: 'docs',
    ownedPaths: mutablePaths
  });
  const mutableConfig = makeConfig();
  const mutatingStore = {
    async readRef(ref) {
      const snap = mutatingBacking.readRef(ref);
      await Promise.resolve();
      mutablePaths[0] = '.github/workflows/evil.yml';
      mutableCandidate.lane = 'hacked';
      mutableConfig.limits.maxAttempts = 5;
      return snap;
    },
    compareAndSwapRef(req) {
      return mutatingBacking.compareAndSwapRef(req);
    }
  };
  const snapshotSafeClaim = await claimWorkQueueLease({
    refStore: mutatingStore,
    config: mutableConfig,
    candidate: mutableCandidate,
    nowMs: 11000
  });
  assert.equal(snapshotSafeClaim.ok, true);
  assert.deepEqual(snapshotSafeClaim.lease.ownedPaths, ['docs/SAFE.md']);
  assert.equal(snapshotSafeClaim.lease.lane, 'docs');
  assert.equal(snapshotSafeClaim.lease.maxAttempts, 2);

  // Regression: mid-flight mutations during deferred readRef() in renew, settle, and reconcile MUST NOT alter validated requests!
  let onDeferredRead = null;
  const deferredStore = {
    async readRef(ref) {
      const snap = mutatingBacking.readRef(ref);
      await Promise.resolve();
      if (onDeferredRead !== null) onDeferredRead();
      return snap;
    },
    compareAndSwapRef(req) {
      return mutatingBacking.compareAndSwapRef(req);
    }
  };

  // 1) Renewal mid-flight mutation (leaseTtlMs 50000 -> 0, workerId -> 'hijacked')
  const mutableRenewOpts = {
    refStore: deferredStore,
    workId: snapshotSafeClaim.lease.workId,
    workerId: 'worker-alpha',
    generation: snapshotSafeClaim.lease.generation,
    leaseTtlMs: 50000,
    nowMs: 50000
  };
  onDeferredRead = () => {
    mutableRenewOpts.leaseTtlMs = 0;
    mutableRenewOpts.workerId = 'hijacked';
    mutableRenewOpts.generation = 999;
  };
  const snapRenewed = await renewWorkQueueLease(mutableRenewOpts);
  assert.equal(snapRenewed.ok, true);
  assert.equal(snapRenewed.lease.leaseExpiresAtMs, 100000);

  // 2) Settlement mid-flight mutation (outcome 'requeued' -> 'completed')
  const mutableSettleOpts = {
    refStore: deferredStore,
    workId: snapshotSafeClaim.lease.workId,
    workerId: 'worker-alpha',
    generation: snapshotSafeClaim.lease.generation,
    outcome: 'requeued',
    nowMs: 55000
  };
  onDeferredRead = () => {
    mutableSettleOpts.outcome = 'completed';
    mutableSettleOpts.workerId = 'hijacked';
  };
  const snapSettled = await settleWorkQueueLease(mutableSettleOpts);
  assert.equal(snapSettled.ok, true);
  assert.equal(snapSettled.lease.status, 'requeued');

  // 3) Reconciliation mid-flight mutation (observation 'worker_terminated' -> 'run_terminal'/'success')
  const reClaimed73 = await claimWorkQueueLease({
    refStore: mutatingBacking,
    config: makeConfig(),
    candidate: makeIssueCandidate({issueNumber: 73, lane: 'docs', ownedPaths: ['docs/SAFE.md'], runId: 1730}),
    nowMs: 56000
  });
  assert.equal(reClaimed73.ok, true);
  const mutableObs = {
    workId: reClaimed73.lease.workId,
    runId: 1730,
    runAttempt: 1,
    leaseGeneration: reClaimed73.lease.generation,
    runState: 'worker_terminated'
  };
  const mutableReconcileOpts = {
    refStore: deferredStore,
    observedRuns: [mutableObs],
    nowMs: 57000
  };
  onDeferredRead = () => {
    mutableObs.runState = 'run_terminal';
    mutableObs.conclusion = 'success';
    mutableReconcileOpts.nowMs = 0;
  };
  const snapReconciled = await reconcileWorkQueueRunStates(mutableReconcileOpts);
  onDeferredRead = null;
  assert.equal(snapReconciled.ok, true);
  assert.equal(snapReconciled.receipts[0].runState, 'worker_terminated');
  assert.equal(snapReconciled.receipts[0].outcome, 'exhausted');

  // Regression: 'neutral' and 'skipped' terminal conclusions are accepted and requeue/exhaust cleanly
  const neutralClaim = await claimWorkQueueLease({
    refStore: mutatingBacking,
    config: makeConfig(),
    candidate: makePrCandidate({pullNumber: 74, headSha: HEAD_A}),
    nowMs: 58000
  });
  assert.equal(neutralClaim.ok, true);
  const neutralReconciled = await reconcileWorkQueueRunStates({
    refStore: mutatingBacking,
    observedRuns: [{
      workId: neutralClaim.lease.workId,
      runId: 2002,
      runAttempt: 1,
      leaseGeneration: neutralClaim.lease.generation,
      runState: 'run_terminal',
      conclusion: 'neutral'
    }],
    nowMs: 58500
  });
  assert.equal(neutralReconciled.ok, true);
  assert.equal(neutralReconciled.receipts[0].conclusion, 'neutral');
  assert.equal(neutralReconciled.receipts[0].outcome, 'requeued');

  const skippedRetry = await claimWorkQueueLease({
    refStore: mutatingBacking,
    config: makeConfig(),
    candidate: makePrCandidate({pullNumber: 74, headSha: HEAD_A, runId: 2003}),
    nowMs: 59000
  });
  const skippedReconciled = await reconcileWorkQueueRunStates({
    refStore: mutatingBacking,
    observedRuns: [{
      workId: skippedRetry.lease.workId,
      runId: 2003,
      runAttempt: 1,
      leaseGeneration: skippedRetry.lease.generation,
      runState: 'run_terminal',
      conclusion: 'skipped'
    }],
    nowMs: 59500
  });
  assert.equal(skippedReconciled.ok, true);
  assert.equal(skippedReconciled.receipts[0].conclusion, 'skipped');
  assert.equal(skippedReconciled.receipts[0].outcome, 'exhausted');

  // Revoked proxy safety across all entrypoints
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.equal((await claimWorkQueueLease(revoked.proxy)).reason, 'INVALID_CLAIM_OPTIONS');
  assert.equal((await renewWorkQueueLease(revoked.proxy)).reason, 'INVALID_RENEW_OPTIONS');
  assert.equal((await settleWorkQueueLease(revoked.proxy)).reason, 'INVALID_SETTLE_OPTIONS');
  assert.equal((await reconcileWorkQueueRunStates(revoked.proxy)).reason, 'INVALID_RECONCILE_INPUT');

  // Non-string workerId values (arrays, symbols, objects without toString) must fail closed without coercion or throwing!
  for (const nonStringWorker of [['worker-alpha'], Symbol('worker'), {toString: null, valueOf: null}, 123]) {
    assert.equal((await claimWorkQueueLease({
      refStore: backing,
      config,
      candidate: makeIssueCandidate({workerId: nonStringWorker, lane: 'docs', ownedPaths: ['docs/W.md']}),
      nowMs: 11000
    })).reason, 'INVALID_CANDIDATE');
    assert.equal((await renewWorkQueueLease({
      refStore: backing, workId: 'w', workerId: nonStringWorker, generation: 1, leaseTtlMs: 1000, nowMs: 1
    })).reason, 'INVALID_RENEW_OPTIONS');
    assert.equal((await settleWorkQueueLease({
      refStore: backing, workId: 'w', workerId: nonStringWorker, generation: 1, outcome: 'completed', nowMs: 1
    })).reason, 'INVALID_SETTLE_OPTIONS');
  }

  // Force forbidden & invalid option branches across renew, settle, reconcile, and candidate validation
  assert.equal((await renewWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, leaseTtlMs: 1000, nowMs: 1, force: true
  })).reason, 'FORCE_UPDATE_FORBIDDEN');
  assert.equal((await renewWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, leaseTtlMs: 1000, nowMs: 1, stop: true
  })).reason, 'STOPPED');
  assert.equal((await renewWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, leaseTtlMs: 0, nowMs: 1
  })).reason, 'INVALID_LEASE_TTL');
  assert.equal((await settleWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, outcome: 'completed', nowMs: 1, force: true
  })).reason, 'FORCE_UPDATE_FORBIDDEN');
  assert.equal((await settleWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, outcome: 'completed', nowMs: 1, stop: true
  })).reason, 'STOPPED');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing, observedRuns: [], nowMs: 1, force: true
  })).reason, 'FORCE_UPDATE_FORBIDDEN');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing,
    observedRuns: [{workId: 'w', runId: 1, runAttempt: 1, leaseGeneration: 1, runState: 'unknown_state'}],
    nowMs: 1
  })).reason, 'INVALID_RECONCILE_INPUT');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing,
    observedRuns: [{workId: 'w', runId: 1, runAttempt: 1, leaseGeneration: 1, runState: 'launch_failed', conclusion: 'failure'}],
    nowMs: 1
  })).reason, 'INVALID_RECONCILE_INPUT');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing,
    observedRuns: [{workId: 'w', runId: 1, runAttempt: 1, leaseGeneration: 1, runState: 'run_terminal'}],
    nowMs: 1
  })).reason, 'INVALID_RECONCILE_INPUT');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing,
    observedRuns: [{workId: 'w', runId: 1, runAttempt: 1, leaseGeneration: 1, runState: 'run_terminal', conclusion: null}],
    nowMs: 1
  })).reason, 'INVALID_RECONCILE_INPUT');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing,
    observedRuns: [{workId: 'w', runId: 1, runState: 'launch_failed'}],
    nowMs: 1
  })).reason, 'INVALID_RECONCILE_INPUT');

  for (const [badCand, expectedReason] of [
    [null, 'INVALID_CANDIDATE'],
    [makeIssueCandidate({repository: 'a/../b'}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({ownedPaths: ['/abs/path.mjs']}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({ownedPaths: ['dup.mjs', 'dup.mjs']}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({repository: 'Other/Repo'}), 'CROSS_REPO_CANDIDATE_REJECTED'],
    [makeIssueCandidate({lane: 'unknown'}), 'LANE_OWNERSHIP_VIOLATION'],
    [makeIssueCandidate({ownedPaths: ['docs/wrong-lane.md']}), 'LANE_OWNERSHIP_VIOLATION'],
    [makeIssueCandidate({targetType: 'unknown'}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({traceparent: 'invalid'}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({lockSha256: 'invalid'}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({maxAttempts: 9}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({maxAttempts: 4}), 'RETRY_CEILING_EXCEEDED'],
    [makeIssueCandidate({runAttempt: 0}), 'INVALID_CANDIDATE'],
    [makeIssueCandidate({pullNumber: 1}), 'INVALID_CANDIDATE'],
    [makePrCandidate({issueNumber: 1}), 'INVALID_CANDIDATE']
  ]) {
    assert.equal((await claimWorkQueueLease({
      refStore: backing,
      config,
      candidate: badCand,
      nowMs: 11000
    })).reason, expectedReason);
  }

  // Invalid force/options/store permutations and state corruption validation
  const holeyArr = new Array(1);
  assert.equal(planUnifiedWorkQueue({
    config,
    shadowInput: {enabled: true, stop: false, capacity: 1, quotaVerified: true, tasks: holeyArr},
    nowMs: 0
  }).reason, 'INVALID_TASKS');

  assert.equal((await claimWorkQueueLease({
    refStore: backing, config, candidate: makeIssueCandidate(), nowMs: 1000, force: 'bad'
  })).reason, 'INVALID_CLAIM_OPTIONS');
  assert.equal((await claimWorkQueueLease({
    refStore: null, config, candidate: makeIssueCandidate(), nowMs: 1000, maxCasAttempts: 99
  })).reason, 'INVALID_CLAIM_OPTIONS');

  assert.equal((await renewWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, leaseTtlMs: 1000, nowMs: 1, force: 'bad'
  })).reason, 'INVALID_RENEW_OPTIONS');
  assert.equal((await renewWorkQueueLease({
    refStore: backing, workId: '', workerId: 'worker-a', generation: 1, leaseTtlMs: 1000, nowMs: 1
  })).reason, 'INVALID_RENEW_OPTIONS');

  assert.equal((await settleWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, outcome: 'completed', nowMs: 1, force: 'bad'
  })).reason, 'INVALID_SETTLE_OPTIONS');
  assert.equal((await settleWorkQueueLease({
    refStore: backing, workId: 'w', workerId: 'worker-a', generation: 1, outcome: 'bad', nowMs: 1
  })).reason, 'INVALID_SETTLE_OPTIONS');
  assert.equal((await settleWorkQueueLease({
    refStore: backing, workId: 'missing', workerId: 'worker-a', generation: 1, outcome: 'cancelled', nowMs: 10500
  })).reason, 'WORK_NOT_FOUND');
  assert.equal((await settleWorkQueueLease({
    refStore: backing, workId: activeClaim2.lease.workId, workerId: 'wrong-worker', generation: activeClaim2.lease.generation, outcome: 'cancelled', nowMs: 10500
  })).reason, 'LEASE_NOT_HELD');
  assert.equal((await settleWorkQueueLease({
    refStore: backing, workId: activeClaim2.lease.workId, workerId: 'worker-beta', generation: activeClaim2.lease.generation, outcome: 'cancelled', nowMs: 5000
  })).reason, 'CLOCK_SKEW_REJECTED');

  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing, observedRuns: [], nowMs: 1, force: 'bad'
  })).reason, 'INVALID_RECONCILE_INPUT');
  assert.equal((await reconcileWorkQueueRunStates({
    refStore: backing, observedRuns: [], nowMs: 1, maxCasAttempts: 0
  })).reason, 'INVALID_RECONCILE_INPUT');

  // Custom read/write failure reasons and corrupted non-null state
  const customReadFail = {
    readRef: () => ({ok: false, reason: 'CUSTOM_READ_DENIED'}),
    compareAndSwapRef: () => ({ok: false})
  };
  assert.equal((await claimWorkQueueLease({
    refStore: customReadFail, config, candidate: makeIssueCandidate(), nowMs: 1000
  })).reason, 'CUSTOM_READ_DENIED');

  const corruptedNonNull = {
    readRef: () => ({ok: true, oid: HEAD_A, state: {schemaVersion: 1, protocol: 'v3', sequence: 0, nextGeneration: 1, entries: [{}], recoveryReceipts: []}}),
    compareAndSwapRef: () => ({ok: false})
  };
  assert.equal((await claimWorkQueueLease({
    refStore: corruptedNonNull, config, candidate: makeIssueCandidate(), nowMs: 1000
  })).reason, 'INVALID_QUEUE_STATE');

  const customWriteFail = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef: () => ({ok: false, reason: 'CUSTOM_WRITE_DENIED'})
  };
  assert.equal((await claimWorkQueueLease({
    refStore: customWriteFail,
    config,
    candidate: makeIssueCandidate({issueNumber: 91, lane: 'docs', ownedPaths: ['docs/X.md']}),
    nowMs: 11000
  })).reason, 'CUSTOM_WRITE_DENIED');

  const badCasOidStore = {
    readRef: ref => backing.readRef(ref),
    compareAndSwapRef: () => ({ok: true, oid: 12345})
  };
  assert.equal((await claimWorkQueueLease({
    refStore: badCasOidStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 93, lane: 'docs', ownedPaths: ['docs/Y.md']}),
    nowMs: 11000
  })).reason, 'REF_STORE_UNAVAILABLE');

  const badReadOidStore = {
    readRef: () => ({ok: true, oid: 12345, state: null}),
    compareAndSwapRef: () => ({ok: false})
  };
  assert.equal((await claimWorkQueueLease({
    refStore: badReadOidStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 94, lane: 'docs', ownedPaths: ['docs/Z.md']}),
    nowMs: 11000
  })).reason, 'REF_STORE_UNAVAILABLE');

  // Validate state entries, receipts, and QUEUE_CAPACITY_EXCEEDED (250 entries)
  const snap = backing.readRef().state;
  const baseEntry = {...activeClaim2.lease, ownedPaths: [...activeClaim2.lease.ownedPaths]};
  for (const badState of [
    {...snap, entries: [{...baseEntry, workerId: ['worker-beta']}]},
    {...snap, entries: [{...baseEntry, headSha: [HEAD_A]}]},
    {...snap, entries: [{...baseEntry, leaseExpiresAtMs: baseEntry.executionDeadlineMs + 1}]},
    {...snap, entries: [{...baseEntry, targetType: 'unknown'}]},
    {...snap, entries: [{...baseEntry, targetType: 'issue', issueNumber: 0, pullNumber: null, headSha: null}]},
    {...snap, entries: [{...baseEntry, targetType: 'pull_request', pullNumber: 0}]},
    {...snap, entries: [{...baseEntry, workId: 'mismatch'}]},
    {...snap, entries: [{...baseEntry, traceparent: 'bad'}]},
    {...snap, entries: [{...baseEntry, traceparent: 123}]},
    {...snap, entries: [{...baseEntry, lockSha256: 123}]},
    {...snap, entries: [{...baseEntry, lockSha256: 'bad'}]},
    {...snap, entries: [baseEntry, baseEntry]},
    {...snap, recoveryReceipts: [{invalid: true}]},
    {...snap, recoveryReceipts: [{
      workId: baseEntry.workId,
      repositoryId: REPO_ID,
      targetType: 'pull_request',
      runState: 'worker_terminated',
      conclusion: null,
      previousRunId: 1,
      previousRunAttempt: 1,
      previousGeneration: 5,
      reclaimedGeneration: 3,
      attempts: 1,
      maxAttempts: 2,
      outcome: 'requeued',
      reclaimedAtMs: 100
    }]}
  ]) {
    assert.throws(() => createInMemoryWorkQueueRefStore(badState), /INVALID_INITIAL_WORK_QUEUE_STATE/);
  }

  const fullEntries = Array.from({length: 250}, (_, idx) => ({
    workId: `${REPO_ID}:issue:${idx + 1}`,
    targetType: 'issue',
    repository: REPO,
    repositoryId: REPO_ID,
    issueNumber: idx + 1,
    pullNumber: null,
    headSha: null,
    lane: 'docs',
    ownedPaths: ['docs/FULL.md'],
    status: 'completed',
    generation: idx + 1,
    attempts: 1,
    maxAttempts: 2,
    workerId: 'worker-seed',
    runId: idx + 1,
    runAttempt: 1,
    claimedAtMs: 100,
    leaseTtlMs: 1000,
    leaseExpiresAtMs: 100,
    maxExecutionMs: 2000,
    executionDeadlineMs: 2100
  }));
  // Compaction at 250 entries: completed entries are compacted into archivedTerminal to free active capacity
  // while preserving durable completed/cancelled/exhausted deduplication!
  fullEntries[1].status = 'cancelled';
  fullEntries[2].status = 'exhausted';
  const fullStore = createInMemoryWorkQueueRefStore({
    schemaVersion: 1,
    protocol: 'v4',
    sequence: 250,
    nextGeneration: 251,
    entries: fullEntries,
    recoveryReceipts: [{
      workId: `${REPO_ID}:issue:1`,
      repositoryId: REPO_ID,
      targetType: 'issue',
      runState: 'worker_terminated',
      conclusion: null,
      previousRunId: 1,
      previousRunAttempt: 1,
      previousGeneration: 1,
      reclaimedGeneration: 2,
      attempts: 1,
      maxAttempts: 2,
      outcome: 'requeued',
      reclaimedAtMs: 150
    }]
  });
  for (const issueNumber of [999, 1000, 1001]) {
    const compactedClaim = await claimWorkQueueLease({
      refStore: fullStore,
      config,
      candidate: makeIssueCandidate({issueNumber, lane: 'docs', ownedPaths: ['docs/NEW.md'], leaseTtlMs: 100, maxExecutionMs: 200}),
      nowMs: 5000 + issueNumber * 500
    });
    assert.equal(compactedClaim.ok, true);
  }
  // Evicted issue #1 (completed), #2 (cancelled), and #3 (exhausted) remain durably deduplicated via archivedTerminal!
  assert.equal((await claimWorkQueueLease({
    refStore: fullStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 1, lane: 'docs', ownedPaths: ['docs/NEW.md']}),
    nowMs: 600000
  })).reason, 'WORK_ALREADY_COMPLETED');
  assert.equal((await claimWorkQueueLease({
    refStore: fullStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 2, lane: 'docs', ownedPaths: ['docs/NEW.md']}),
    nowMs: 600000
  })).reason, 'WORK_CANCELLED');
  assert.equal((await claimWorkQueueLease({
    refStore: fullStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 3, lane: 'docs', ownedPaths: ['docs/NEW.md']}),
    nowMs: 600000
  })).reason, 'RETRY_CEILING_EXHAUSTED');

  // Invalid archivedTerminal in persisted state is rejected
  assert.throws(() => createInMemoryWorkQueueRefStore({
    ...fullStore.readRef().state,
    archivedTerminal: [{workId: '', status: 'completed'}]
  }), /INVALID_INITIAL_WORK_QUEUE_STATE/);

  // When both entries (250) and archivedTerminal (2,000) are full, fail closed with ARCHIVE_CAPACITY_EXHAUSTED
  // instead of evicting/forgetting terminal deduplication history!
  const saturatedArchived = Array.from({length: 2000}, (_, idx) => ({
    workId: `${REPO_ID}:issue:${idx + 10000}`,
    status: 'completed'
  }));
  const archiveFullStore = createInMemoryWorkQueueRefStore({
    schemaVersion: 1,
    protocol: 'v3',
    sequence: 2250,
    nextGeneration: 251,
    entries: fullEntries,
    archivedTerminal: saturatedArchived,
    recoveryReceipts: []
  });
  assert.equal((await claimWorkQueueLease({
    refStore: archiveFullStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 50000, lane: 'docs', ownedPaths: ['docs/NEW.md']}),
    nowMs: 5000
  })).reason, 'ARCHIVE_CAPACITY_EXHAUSTED');
  assert.equal(archiveFullStore.readRef().state.archivedTerminal.length, 2000);
  assert.equal((await claimWorkQueueLease({
    refStore: archiveFullStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 10000, lane: 'docs', ownedPaths: ['docs/NEW.md']}),
    nowMs: 5000
  })).reason, 'WORK_ALREADY_COMPLETED');

  // When all 250 entries are non-terminal ('requeued'), QUEUE_CAPACITY_EXCEEDED is returned!
  const nonTerminalEntries = fullEntries.map(item => ({...item, status: 'requeued'}));
  const nonTerminalFullStore = createInMemoryWorkQueueRefStore({
    schemaVersion: 1,
    protocol: 'v3',
    sequence: 250,
    nextGeneration: 251,
    entries: nonTerminalEntries,
    recoveryReceipts: []
  });
  assert.equal((await claimWorkQueueLease({
    refStore: nonTerminalFullStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 999, lane: 'docs', ownedPaths: ['docs/NEW.md']}),
    nowMs: 5000
  })).reason, 'QUEUE_CAPACITY_EXCEEDED');
});

test('simulateDurableCasLifecycle proves multi-worker CAS contention, stale worker fencing, event replay idempotency, all 4 crash-recovery states, and emergency stop across runner restarts', async () => {
  const HEAD_C = 'd'.repeat(40);
  const config = makeConfig({
    limits: {
      maxConcurrentLanes: 4,
      leaseMs: 60000,
      maxAttempts: 2,
      baseDelayMs: 100,
      maxDelayMs: 1000
    },
    lanes: [
      {id: 'factory', owners: ['tools/engineering-factory'], prompt: 'docs/prompts/factory.md', specialist: 'infra'},
      {id: 'coordinator', owners: ['tools/engineering-coordinator'], prompt: 'docs/prompts/coord.md', specialist: 'coordinator'},
      {id: 'docs', owners: ['docs'], prompt: 'docs/prompts/docs.md', specialist: 'docs'},
      {id: 'apphost', owners: ['src/AppHost'], prompt: 'docs/prompts/apphost.md', specialist: 'infra'}
    ]
  });

  const scenario = {
    config,
    steps: [
      // 0: Restart on cold uninitialized ref preserves ZERO_GIT_OID before any commits
      {kind: 'runner_restart', nowMs: 100},

      // 1: Plan on empty queue with policy
      {
        kind: 'plan',
        nowMs: 500,
        shadowInput: {
          enabled: true,
          stop: false,
          capacity: 4,
          quotaVerified: true,
          tasks: [
            {id: 101, priority: 1, state: 'approved', dependencies: [], paths: ['tools/engineering-factory/core.mjs']},
            {id: 102, priority: 2, state: 'approved', dependencies: [], paths: ['tools/engineering-coordinator/planner.mjs']},
            {id: 103, priority: 0, state: 'approved', dependencies: [101], paths: ['docs/roadmap.md']}
          ]
        },
        policy: {
          now: 500,
          agingMs: 1000,
          riskCeiling: 'medium',
          ready: [
            {id: 101, readySince: 100, risk: 'low'},
            {id: 102, readySince: 200, risk: 'low'},
            {id: 103, readySince: 150, risk: 'low'}
          ]
        }
      },

      // 2: Reject non-protected ref attempts (non-force and force) without mutating refs/heads/work-queue
      {
        kind: 'concurrent_claims',
        nowMs: 600,
        targetRef: 'refs/heads/main',
        claims: [{candidate: makeIssueCandidate({issueNumber: 101, workerId: 'worker-bad-ref'})}]
      },
      {
        kind: 'concurrent_claims',
        nowMs: 650,
        targetRef: 'refs/heads/main',
        force: true,
        claims: [{candidate: makeIssueCandidate({issueNumber: 101, workerId: 'worker-bad-force-ref'})}]
      },

      // 3: Reject force: true on refs/heads/work-queue and block when mainHealthy === false
      {
        kind: 'concurrent_claims',
        nowMs: 700,
        force: true,
        claims: [{candidate: makeIssueCandidate({issueNumber: 101, workerId: 'worker-force'})}]
      },
      {
        kind: 'concurrent_claims',
        nowMs: 750,
        mainHealthy: false,
        claims: [{candidate: makeIssueCandidate({issueNumber: 101, workerId: 'worker-unhealthy-main'})}]
      },

      // 4: Multi-worker concurrent CAS contention wave across 4 contending workers + 1 duplicate + 1 lane overlap + 1 invalid candidate!
      // All valid workers read ZERO_GIT_OID simultaneously and serialize strictly via non-force CAS retries.
      {
        kind: 'concurrent_claims',
        nowMs: 1000,
        maxCasAttempts: 5,
        claims: [
          {
            readyAtMs: 100,
            candidate: makeIssueCandidate({
              issueNumber: 101,
              lane: 'factory',
              ownedPaths: ['tools/engineering-factory/core.mjs'],
              workerId: 'worker-w1',
              runId: 7001,
              leaseTtlMs: 5000,
              maxExecutionMs: 20000
            })
          },
          {
            // Competes for exact same (repositoryId, issueNumber: 101) -> DUPLICATE_ACTIVE_CLAIM after CAS conflict retry
            candidate: makeIssueCandidate({
              issueNumber: 101,
              lane: 'factory',
              ownedPaths: ['tools/engineering-factory/core.mjs'],
              workerId: 'worker-dup',
              runId: 7009,
              leaseTtlMs: 5000,
              maxExecutionMs: 20000
            })
          },
          {
            // Competes for same 'factory' lane with disjoint path -> LANE_RESERVED after CAS conflict retry
            candidate: makeIssueCandidate({
              issueNumber: 109,
              lane: 'factory',
              ownedPaths: ['tools/engineering-factory/other.mjs'],
              workerId: 'worker-lane-clash',
              runId: 7010,
              leaseTtlMs: 5000,
              maxExecutionMs: 20000
            })
          },
          {
            readyAtMs: 200,
            candidate: makeIssueCandidate({
              issueNumber: 102,
              lane: 'coordinator',
              ownedPaths: ['tools/engineering-coordinator/planner.mjs'],
              workerId: 'worker-w2',
              runId: 7002,
              leaseTtlMs: 5000,
              maxExecutionMs: 20000
            })
          },
          {
            readyAtMs: 250,
            candidate: makeIssueCandidate({
              issueNumber: 103,
              lane: 'docs',
              ownedPaths: ['docs/roadmap.md'],
              workerId: 'worker-w3',
              runId: 7003,
              leaseTtlMs: 5000,
              maxExecutionMs: 20000
            })
          },
          {
            readyAtMs: 300,
            candidate: makePrCandidate({
              pullNumber: 201,
              headSha: HEAD_A,
              lane: 'apphost',
              ownedPaths: ['src/AppHost/Program.cs'],
              workerId: 'worker-w4',
              runId: 7004,
              leaseTtlMs: 5000,
              maxExecutionMs: 20000
            })
          },
          {
            // Invalid cross-repo candidate rejected before reading refStore without hanging barrier
            candidate: makeIssueCandidate({
              repository: 'Other/Repo',
              issueNumber: 999,
              workerId: 'worker-cross-repo'
            })
          }
        ]
      },

      // 5: Plan while lanes are occupied records blocked wait duration from policy.ready
      {
        kind: 'plan',
        nowMs: 1500,
        shadowInput: {
          enabled: true,
          stop: false,
          capacity: 4,
          quotaVerified: true,
          tasks: [
            {id: 105, priority: 0, state: 'approved', dependencies: [], paths: ['tools/engineering-factory/next.mjs']}
          ]
        },
        policy: {
          now: 1500,
          agingMs: 1000,
          riskCeiling: 'high',
          ready: [{id: 105, readySince: 500, risk: 'low'}]
        }
      },

      // 6: Worker w4 renews within bounded TTL, then ephemeral runner crashes & restarts (Epoch -> 3)
      {
        kind: 'worker_action',
        action: 'renew',
        workId: `${REPO_ID}:pr:201:${HEAD_A}`,
        workerId: 'worker-w4',
        generation: 4,
        leaseTtlMs: 6000,
        nowMs: 2000
      },
      {kind: 'runner_restart', nowMs: 2500},

      // 7: Crash recovery on fresh runner across launch_failed, worker_terminated, run_terminal (success), and run_missing!
      {
        kind: 'reconcile_runs',
        nowMs: 3000,
        observedRuns: [
          {workId: `${REPO_ID}:issue:101`, runId: 7001, runAttempt: 1, leaseGeneration: 1, runState: 'launch_failed'},
          {workId: `${REPO_ID}:issue:102`, runId: 7002, runAttempt: 1, leaseGeneration: 2, runState: 'worker_terminated'},
          {workId: `${REPO_ID}:issue:103`, runId: 7003, runAttempt: 1, leaseGeneration: 3, runState: 'run_missing'},
          {workId: `${REPO_ID}:pr:201:${HEAD_A}`, runId: 7004, runAttempt: 1, leaseGeneration: 4, runState: 'run_terminal', conclusion: 'success'}
        ]
      },

      // 8: Reassign issue #101 to worker-w1-retry with short TTL (expires at 5000), let it expire, reassign to worker-w2-takeover,
      // and verify stale worker rejection (generation fencing + wrong workerId + stale run observation)!
      {
        kind: 'replay_events',
        nowMs: 3500,
        events: [
          {
            deliveryId: 'deliv-101-retry',
            eventSequence: 10,
            readyAtMs: 3100,
            candidate: makeIssueCandidate({
              issueNumber: 101,
              lane: 'factory',
              ownedPaths: ['tools/engineering-factory/core.mjs'],
              workerId: 'worker-w1-retry',
              runId: 7101,
              runAttempt: 2,
              leaseTtlMs: 1500,
              maxExecutionMs: 10000
            })
          },
          // Conflicting deliveryId with different target -> DELIVERY_CONFLICT
          {
            deliveryId: 'deliv-101-retry',
            eventSequence: 11,
            candidate: makeIssueCandidate({
              issueNumber: 102,
              lane: 'coordinator',
              ownedPaths: ['tools/engineering-coordinator/planner.mjs'],
              workerId: 'worker-conflict',
              runId: 7102
            })
          },
          // Replay completed PR (201, HEAD_A) -> WORK_ALREADY_COMPLETED
          {
            deliveryId: 'deliv-pr201-dup',
            eventSequence: 20,
            authoritativeHeadSha: HEAD_A,
            candidate: makePrCandidate({
              pullNumber: 201,
              headSha: HEAD_A,
              lane: 'apphost',
              ownedPaths: ['src/AppHost/Program.cs'],
              workerId: 'worker-pr-dup',
              runId: 7104
            })
          },
          // Stale head on PR 202 (HEAD_A when authoritativeHeadSha is HEAD_B) -> STALE_HEAD_SUPERSEDED
          {
            deliveryId: 'deliv-pr202-stale',
            eventSequence: 5,
            authoritativeHeadSha: HEAD_B,
            candidate: makePrCandidate({
              pullNumber: 202,
              headSha: HEAD_A,
              lane: 'apphost',
              ownedPaths: ['src/AppHost/Program.cs'],
              workerId: 'worker-pr-stale',
              runId: 7105
            })
          },
          // Fresh head on PR 202 (HEAD_B, eventSequence: 8) succeeds -> LEASE_CLAIMED
          {
            deliveryId: 'deliv-pr202-fresh',
            eventSequence: 8,
            readyAtMs: 3400,
            authoritativeHeadSha: HEAD_B,
            candidate: makePrCandidate({
              pullNumber: 202,
              headSha: HEAD_B,
              lane: 'apphost',
              ownedPaths: ['src/AppHost/Program.cs'],
              workerId: 'worker-pr-fresh',
              runId: 7106,
              leaseTtlMs: 8000,
              maxExecutionMs: 20000
            })
          },
          // Out-of-order delayed event on PR 202 (eventSequence: 6 < 8) -> OUT_OF_ORDER_EVENT
          {
            deliveryId: 'deliv-pr202-late',
            eventSequence: 6,
            authoritativeHeadSha: HEAD_C,
            candidate: makePrCandidate({
              pullNumber: 202,
              headSha: HEAD_C,
              lane: 'apphost',
              ownedPaths: ['src/AppHost/Program.cs'],
              workerId: 'worker-pr-late',
              runId: 7107
            })
          },
          // Invalid candidate inside replay_events fails closed without mutating
          {
            deliveryId: 'deliv-bad-cand',
            eventSequence: 1,
            candidate: makeIssueCandidate({
              issueNumber: 999,
              lane: 'unknown-lane',
              workerId: 'worker-bad'
            })
          }
        ]
      },

      // 9: At t=5500, worker-w1-retry's lease on issue #101 has expired (3500 + 1500 = 5000).
      // Another issue (#104) claims 'factory' lane -> atomically fences expired issue #101 (exhausted at 2/2 attempts)!
      {
        kind: 'concurrent_claims',
        nowMs: 5500,
        claims: [
          {
            readyAtMs: 5000,
            candidate: makeIssueCandidate({
              issueNumber: 104,
              lane: 'factory',
              ownedPaths: ['tools/engineering-factory/new-slice.mjs'],
              workerId: 'worker-w2-takeover',
              runId: 7201,
              leaseTtlMs: 10000,
              maxExecutionMs: 20000
            })
          }
        ]
      },

      // 10: Stale workers from superseded generations attempt renew, settle, and stale run observation -> all fenced!
      {
        kind: 'worker_action',
        action: 'renew',
        workId: `${REPO_ID}:issue:101`,
        workerId: 'worker-w1-retry',
        generation: 9,
        leaseTtlMs: 5000,
        nowMs: 5600
      },
      {
        kind: 'worker_action',
        action: 'settle',
        workId: `${REPO_ID}:issue:101`,
        workerId: 'worker-w1',
        generation: 1,
        outcome: 'completed',
        nowMs: 5650
      },
      {
        kind: 'worker_action',
        action: 'renew',
        workId: `${REPO_ID}:issue:104`,
        workerId: 'impostor-worker',
        generation: 12,
        leaseTtlMs: 5000,
        nowMs: 5700
      },
      {
        kind: 'reconcile_runs',
        nowMs: 5750,
        observedRuns: [
          {workId: `${REPO_ID}:issue:101`, runId: 7001, runAttempt: 1, leaseGeneration: 1, runState: 'worker_terminated'}
        ]
      },

      // 11: Another runner restart (Epoch -> 4), then replay exhausted issue #101 and active PR #202 (HEAD_B) -> durably deduplicated!
      {kind: 'runner_restart', nowMs: 6000},
      {
        kind: 'replay_events',
        nowMs: 6100,
        events: [
          {
            deliveryId: 'post-restart-101',
            eventSequence: 1,
            candidate: makeIssueCandidate({
              issueNumber: 101,
              lane: 'factory',
              ownedPaths: ['tools/engineering-factory/core.mjs'],
              workerId: 'worker-after-restart',
              runId: 7301
            })
          },
          {
            deliveryId: 'post-restart-pr202',
            eventSequence: 1,
            authoritativeHeadSha: HEAD_B,
            candidate: makePrCandidate({
              pullNumber: 202,
              headSha: HEAD_B,
              lane: 'apphost',
              ownedPaths: ['src/AppHost/Program.cs'],
              workerId: 'worker-after-restart',
              runId: 7302
            })
          }
        ]
      },

      // 12: Engage emergency STOP -> blocks plan, concurrent_claims, replay_events, worker_action, and reconcile_runs while preserving OID!
      {kind: 'emergency_stop', nowMs: 6500, stop: true},
      {
        kind: 'plan',
        nowMs: 6550,
        shadowInput: {
          enabled: true,
          stop: false,
          capacity: 4,
          quotaVerified: true,
          tasks: [{id: 102, priority: 0, state: 'approved', dependencies: [], paths: ['tools/engineering-coordinator/planner.mjs']}]
        }
      },
      {
        kind: 'concurrent_claims',
        nowMs: 6600,
        claims: [{candidate: makeIssueCandidate({issueNumber: 102, lane: 'coordinator', ownedPaths: ['tools/engineering-coordinator/planner.mjs'], workerId: 'worker-blocked'})}]
      },
      {
        kind: 'replay_events',
        nowMs: 6650,
        events: [{
          deliveryId: 'stopped-event',
          eventSequence: 1,
          candidate: makeIssueCandidate({issueNumber: 102, lane: 'coordinator', ownedPaths: ['tools/engineering-coordinator/planner.mjs'], workerId: 'worker-blocked'})
        }]
      },
      {
        kind: 'worker_action',
        action: 'settle',
        workId: `${REPO_ID}:issue:104`,
        workerId: 'worker-w2-takeover',
        generation: 12,
        outcome: 'completed',
        nowMs: 6700
      },
      {
        kind: 'reconcile_runs',
        nowMs: 6750,
        observedRuns: [{workId: `${REPO_ID}:issue:104`, runId: 7201, runAttempt: 1, leaseGeneration: 12, runState: 'worker_terminated'}]
      },

      // 13: Clear emergency STOP and settle issue #104 cleanly (leaving PR #202 active to verify end-of-simulation occupiedDurationMs)
      {kind: 'emergency_stop', nowMs: 7000, stop: false},
      {
        kind: 'worker_action',
        action: 'settle',
        workId: `${REPO_ID}:issue:104`,
        workerId: 'worker-w2-takeover',
        generation: 12,
        outcome: 'completed',
        nowMs: 7200
      }
    ]
  };

  const result = await simulateDurableCasLifecycle(scenario);
  assert.equal(result.ok, true);
  assert.equal(result.shadow, true);
  assert.equal(result.liveDispatch, false);
  assert.equal(result.liveMerge, false);
  assert.equal(result.reason, 'LIFECYCLE_VERIFIED');
  assert.equal(result.ref, PROTECTED_WORK_QUEUE_REF);
  assert.equal(result.runnerEpochs, 4);

  // Verify initial cold restart kept ZERO_GIT_OID and zero entries
  assert.equal(result.steps[0].oid, ZERO_GIT_OID);
  assert.equal(result.steps[0].preservedEntries, 0);

  // Verify multi-worker contention wave serialized cleanly with genuine CAS_CONFLICT retries
  const waveOutcomes = result.steps[6].outcomes;
  const grantedInWave = waveOutcomes.filter(o => o.ok);
  assert.equal(grantedInWave.length, 4);
  assert.ok(grantedInWave.some(o => o.casAttempts > 1));
  assert.ok(result.metrics.casConflicts >= 5);
  assert.equal(waveOutcomes.find(o => o.workerId === 'worker-dup').reason, 'DUPLICATE_ACTIVE_CLAIM');
  assert.equal(waveOutcomes.find(o => o.workerId === 'worker-lane-clash').reason, 'LANE_RESERVED');
  assert.equal(waveOutcomes.find(o => o.workerId === 'worker-cross-repo').reason, 'CROSS_REPO_CANDIDATE_REJECTED');

  // Verify blocked wait duration recorded during occupied lane plan
  assert.equal(result.steps[7].blockedCount, 1);
  assert.equal(result.steps[7].maxBlockedWaitMs, 1000);

  // Verify OID continuity across runner restart (step 8 renew -> step 9 runner_restart)
  assert.equal(result.steps[9].oid, result.steps[8].oid);
  assert.equal(result.steps[9].preservedEntries, 4);

  // Verify all 4 GitHub run-state crash recovery paths + atomic lease_expired reclamation
  assert.deepEqual(result.metrics.reclaimedByRunState, {
    launch_failed: 1,
    worker_terminated: 1,
    run_terminal: 1,
    run_missing: 1,
    lease_expired: 1
  });

  // Verify stale worker fencing & event replay deduplication metrics
  assert.equal(result.metrics.unprotectedRefRejected, 1);
  assert.equal(result.metrics.forceRejected, 2);
  assert.equal(result.metrics.mainUnhealthyBlocks, 1);
  assert.equal(result.metrics.deliveryConflictsRejected, 1);
  assert.equal(result.metrics.staleHeadRejected, 1);
  assert.equal(result.metrics.outOfOrderRejected, 1);
  assert.equal(result.metrics.staleWorkerRejections, 3);
  assert.equal(result.metrics.staleRunObservationsSkipped, 1);
  assert.ok(result.metrics.duplicateClaimsRejected >= 4);

  // Verify emergency stop blocked all 5 operations and preserved exact OID without mutation!
  const oidAtStopEngage = result.steps[19].oid;
  assert.equal(result.steps[19].reason, 'EMERGENCY_STOP_ENGAGED');
  for (let idx = 20; idx <= 24; idx++) {
    assert.equal(result.steps[idx].oid, oidAtStopEngage);
  }
  assert.equal(result.metrics.stopBlocks, 5);
  assert.equal(result.steps[25].reason, 'EMERGENCY_STOP_CLEARED');
  assert.equal(result.steps[25].oid, oidAtStopEngage);
  assert.equal(result.steps[26].ok, true);
  assert.notEqual(result.finalOid, oidAtStopEngage);

  // Verify benchmark ready-to-claim latencies and positive occupied duration
  assert.equal(result.metrics.readySampleCount, 7);
  assert.ok(Number.isSafeInteger(result.metrics.p50ReadyLatencyMs) && result.metrics.p50ReadyLatencyMs >= 100);
  assert.ok(Number.isSafeInteger(result.metrics.p95ReadyLatencyMs) && result.metrics.p95ReadyLatencyMs >= result.metrics.p50ReadyLatencyMs);
  assert.ok(result.metrics.occupiedDurationMs > 0);

  // Verify caller mutating scenario mid-flight after invocation cannot alter in-progress execution
  const mutableScenario = {
    config: makeConfig(),
    steps: [
      {
        kind: 'concurrent_claims',
        nowMs: 100,
        claims: [
          {candidate: makeIssueCandidate({issueNumber: 1, lane: 'factory', ownedPaths: ['tools/engineering-factory/a.mjs'], workerId: 'w-a', runId: 1})},
          {candidate: makeIssueCandidate({issueNumber: 2, lane: 'docs', ownedPaths: ['docs/b.md'], workerId: 'w-b', runId: 2})}
        ]
      }
    ]
  };
  const pendingSim = simulateDurableCasLifecycle(mutableScenario);
  mutableScenario.config.execution.stop = true;
  mutableScenario.steps[0].claims[0].candidate.ownedPaths[0] = '.github/workflows/evil.yml';
  const isolatedRes = await pendingSim;
  assert.equal(isolatedRes.ok, true);
  assert.equal(isolatedRes.metrics.claimsGranted, 2);
  assert.deepEqual(isolatedRes.finalState.entries[0].ownedPaths, ['tools/engineering-factory/a.mjs']);
});

test('simulateDurableCasLifecycle handles seeded initialState compaction, replay stop/unhealthy-main, and fails closed on proxies/invalid inputs', async () => {
  const config = makeConfig();

  // Seed 250 entries (249 completed + 1 active 1-attempt lease that expires before next claim -> compacted to undefined in entries!)
  const seededEntries = Array.from({length: 250}, (_, idx) => ({
    workId: `${REPO_ID}:issue:${idx + 1}`,
    targetType: 'issue',
    repository: REPO,
    repositoryId: REPO_ID,
    issueNumber: idx + 1,
    pullNumber: null,
    headSha: null,
    lane: idx === 0 ? 'factory' : 'docs',
    ownedPaths: idx === 0 ? ['tools/engineering-factory/expiring.mjs'] : ['docs/DONE.md'],
    status: idx === 0 ? 'leased' : 'completed',
    generation: idx + 1,
    attempts: 1,
    maxAttempts: 1,
    workerId: 'worker-seed',
    runId: 8000 + idx,
    runAttempt: 1,
    claimedAtMs: 100,
    leaseTtlMs: 200,
    leaseExpiresAtMs: idx === 0 ? 300 : 100,
    maxExecutionMs: 500,
    executionDeadlineMs: 600
  }));

  const seededResult = await simulateDurableCasLifecycle({
    config,
    initialState: {
      schemaVersion: 1,
      protocol: 'v3',
      sequence: 250,
      nextGeneration: 252,
      entries: seededEntries,
      recoveryReceipts: [{
        workId: `${REPO_ID}:issue:2`,
        repositoryId: REPO_ID,
        targetType: 'issue',
        runState: 'worker_terminated',
        conclusion: null,
        previousRunId: 8001,
        previousRunAttempt: 1,
        previousGeneration: 2,
        reclaimedGeneration: 251,
        attempts: 1,
        maxAttempts: 2,
        outcome: 'requeued',
        reclaimedAtMs: 150
      }]
    },
    steps: [
      // Claiming issue #900 at t=500 fences expired issue #1 (marked exhausted at idx 0) and compacts idx 0 into archivedTerminal!
      {
        kind: 'concurrent_claims',
        nowMs: 500,
        stop: false,
        force: false,
        claims: [{
          candidate: makeIssueCandidate({
            issueNumber: 900,
            lane: 'coordinator',
            ownedPaths: ['tools/engineering-coordinator/a.mjs'],
            workerId: 'worker-compact',
            runId: 9000
          })
        }]
      },
      // Replay events with mainHealthy: false
      {
        kind: 'replay_events',
        nowMs: 600,
        mainHealthy: false,
        maxCasAttempts: 2,
        events: [{
          deliveryId: 'ev-unhealthy',
          eventSequence: 1,
          candidate: makeIssueCandidate({issueNumber: 901})
        }]
      },
      // Worker action with force: true, explicit stop, and maxCasAttempts options
      {
        kind: 'worker_action',
        action: 'renew',
        workId: `${REPO_ID}:issue:900`,
        workerId: 'worker-compact',
        generation: 253,
        leaseTtlMs: 1000,
        nowMs: 700,
        stop: false,
        force: true,
        maxCasAttempts: 1
      },
      {
        kind: 'worker_action',
        action: 'settle',
        workId: `${REPO_ID}:issue:900`,
        workerId: 'worker-compact',
        generation: 253,
        outcome: 'completed',
        nowMs: 750,
        force: true,
        maxCasAttempts: 1
      },
      // Reconcile runs with force: true and NO_ORPHANS_DETECTED
      {
        kind: 'reconcile_runs',
        nowMs: 800,
        stop: false,
        force: true,
        maxCasAttempts: 1,
        observedRuns: []
      },
      {
        kind: 'reconcile_runs',
        nowMs: 850,
        observedRuns: []
      },
      // Runner restart toggling stop: true then clearing via runner_restart stop: false
      {kind: 'runner_restart', nowMs: 900, stop: true},
      {kind: 'runner_restart', nowMs: 950, stop: false},
      // Valid plan when persisted state.entries has 250 entries (>32) schedules eligible non-conflicting task!
      {
        kind: 'plan',
        nowMs: 975,
        shadowInput: {
          enabled: true,
          stop: false,
          capacity: 2,
          quotaVerified: true,
          tasks: [{id: 950, priority: 1, state: 'approved', dependencies: [], paths: ['docs/NEXT.md']}]
        }
      },
      // Plan on invalid shadowInput returns empty readyIds fallback cleanly
      {
        kind: 'plan',
        nowMs: 1000,
        shadowInput: {enabled: true, stop: false, capacity: 0, quotaVerified: false, tasks: []}
      }
    ]
  });
  assert.equal(seededResult.ok, true);
  assert.deepEqual(seededResult.steps[8].readyIds, [950]);
  assert.equal(seededResult.metrics.readySampleCount, 0);
  assert.equal(seededResult.metrics.p50ReadyLatencyMs, null);
  assert.equal(seededResult.metrics.p95ReadyLatencyMs, null);
  assert.equal(seededResult.metrics.reclaimedByRunState.lease_expired, 1);
  assert.equal(seededResult.metrics.forceRejected, 3);
  assert.equal(seededResult.metrics.mainUnhealthyBlocks, 1);

  // >32 simultaneously ACTIVE leases in planUnifiedWorkQueue still fails closed with INVALID_ACTIVE_LEASES
  // (ensure maxExecutionMs = 5900 so claimedAtMs(100) + maxExecutionMs(5900) === executionDeadlineMs(6000) passes isValidQueueEntry!)
  const thirtyThreeActive = Array.from({length: 33}, (_, idx) => ({
    ...seededEntries[0],
    workId: `${REPO_ID}:issue:${idx + 5000}`,
    issueNumber: idx + 5000,
    generation: idx + 1,
    leaseExpiresAtMs: 5000,
    maxExecutionMs: 5900,
    executionDeadlineMs: 6000
  }));
  assert.equal(planUnifiedWorkQueue({
    config,
    shadowInput: {enabled: true, stop: false, capacity: 2, quotaVerified: true, tasks: []},
    activeLeases: thirtyThreeActive.slice(0, 32),
    nowMs: 200
  }).reason, 'INVALID_ACTIVE_LANE');
  assert.equal(planUnifiedWorkQueue({
    config,
    shadowInput: {enabled: true, stop: false, capacity: 2, quotaVerified: true, tasks: []},
    activeLeases: thirtyThreeActive,
    nowMs: 200
  }).reason, 'INVALID_ACTIVE_LEASES');

  // Transient LANE_RESERVED contention during replay_events keeps the delivery retryable on the same runner
  // once the lane settles, while still rejecting conflicting deliveryId reuse (DELIVERY_CONFLICT) and post-claim duplicates!
  const transientLaneReplaySim = await simulateDurableCasLifecycle({
    config,
    steps: [
      {
        kind: 'replay_events',
        nowMs: 1000,
        events: [
          {
            deliveryId: 'holder-delivery',
            eventSequence: 1,
            candidate: makeIssueCandidate({issueNumber: 701, lane: 'factory', ownedPaths: ['tools/engineering-factory/a.mjs'], workerId: 'worker-holder', runId: 9701})
          },
          {
            deliveryId: 'contending-delivery',
            eventSequence: 20,
            candidate: makeIssueCandidate({issueNumber: 702, lane: 'factory', ownedPaths: ['tools/engineering-factory/b.mjs'], workerId: 'worker-waiter', runId: 9702})
          },
          // Mutating the unconsumed deliveryId to a different workId OR altered lane/paths/runId for the SAME workId triggers DELIVERY_CONFLICT!
          {
            deliveryId: 'contending-delivery',
            eventSequence: 20,
            candidate: makeIssueCandidate({issueNumber: 703, lane: 'docs', ownedPaths: ['docs/c.md'], workerId: 'worker-spoof', runId: 9703})
          },
          {
            deliveryId: 'contending-delivery',
            eventSequence: 20,
            candidate: makeIssueCandidate({issueNumber: 702, lane: 'docs', ownedPaths: ['docs/spoof-same-issue.md'], workerId: 'worker-spoof', runId: 9799})
          }
        ]
      },
      // Settle holder-delivery to free 'factory' lane
      {
        kind: 'worker_action',
        action: 'settle',
        workId: `${REPO_ID}:issue:701`,
        workerId: 'worker-holder',
        generation: 1,
        outcome: 'completed',
        nowMs: 1500
      },
      // Older sequence 10 for issue #702 MUST return OUT_OF_ORDER_EVENT (cannot steal freed lane from sequence 20),
      // altered runId on contending-delivery MUST return DELIVERY_CONFLICT (cannot bypass conflict after lane release),
      // while replaying exact contending-delivery (sequence 20) grants the lease and immediate second replay returns DUPLICATE_DELIVERY!
      {
        kind: 'replay_events',
        nowMs: 1600,
        events: [
          {
            deliveryId: 'stale-seq-10-delivery',
            eventSequence: 10,
            candidate: makeIssueCandidate({issueNumber: 702, lane: 'factory', ownedPaths: ['tools/engineering-factory/b.mjs'], workerId: 'worker-stale-seq', runId: 9704})
          },
          {
            deliveryId: 'contending-delivery',
            eventSequence: 20,
            candidate: makeIssueCandidate({issueNumber: 702, lane: 'factory', ownedPaths: ['tools/engineering-factory/b.mjs'], workerId: 'worker-waiter', runId: 9799})
          },
          {
            deliveryId: 'contending-delivery',
            eventSequence: 20,
            candidate: makeIssueCandidate({issueNumber: 702, lane: 'factory', ownedPaths: ['tools/engineering-factory/b.mjs'], workerId: 'worker-waiter', runId: 9702})
          },
          {
            deliveryId: 'contending-delivery',
            eventSequence: 20,
            candidate: makeIssueCandidate({issueNumber: 702, lane: 'factory', ownedPaths: ['tools/engineering-factory/b.mjs'], workerId: 'worker-waiter', runId: 9702})
          }
        ]
      }
    ]
  });
  assert.equal(transientLaneReplaySim.ok, true);
  assert.equal(transientLaneReplaySim.steps[0].outcomes[0].ok, true);
  assert.equal(transientLaneReplaySim.steps[0].outcomes[1].reason, 'LANE_RESERVED');
  assert.equal(transientLaneReplaySim.steps[0].outcomes[2].reason, 'DELIVERY_CONFLICT');
  assert.equal(transientLaneReplaySim.steps[0].outcomes[3].reason, 'DELIVERY_CONFLICT');
  assert.equal(transientLaneReplaySim.steps[2].outcomes[0].reason, 'OUT_OF_ORDER_EVENT');
  assert.equal(transientLaneReplaySim.steps[2].outcomes[1].reason, 'DELIVERY_CONFLICT');
  assert.equal(transientLaneReplaySim.steps[2].outcomes[2].ok, true);
  assert.equal(transientLaneReplaySim.steps[2].outcomes[2].reason, 'LEASE_CLAIMED');
  assert.equal(transientLaneReplaySim.steps[2].outcomes[3].reason, 'DUPLICATE_DELIVERY');

  // Same-deliveryId replay after expiry rejects with DUPLICATE_DELIVERY (same runner),
  // and A -> B -> A replay under maxAttempts: 3 across direct settle('requeued'), expiry/reconcile,
  // and cold runner_restart rejects BOTH A and B with DUPLICATE_RUN_ATTEMPT without consuming attempt 3!
  const threeAttemptCfg = makeConfig({
    limits: {maxConcurrentLanes: 2, leaseMs: 60000, maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000}
  });
  const dupDeliverySim = await simulateDurableCasLifecycle({
    config: threeAttemptCfg,
    steps: [
      // Attempt 1 (Run A: 9601/1)
      {
        kind: 'replay_events',
        nowMs: 1000,
        events: [{
          deliveryId: 'same-webhook-1',
          eventSequence: 1,
          readyAtMs: 900,
          candidate: makeIssueCandidate({issueNumber: 601, workerId: 'worker-A', runId: 9601, runAttempt: 1, maxAttempts: 3, leaseTtlMs: 500, maxExecutionMs: 5000})
        }]
      },
      // Direct worker requeue on Attempt 1 -> status 'requeued'
      {
        kind: 'worker_action',
        action: 'settle',
        workId: `${REPO_ID}:issue:601`,
        workerId: 'worker-A',
        generation: 1,
        outcome: 'requeued',
        nowMs: 1200
      },
      // Replaying exact same deliveryId on same runner MUST reject with DUPLICATE_DELIVERY
      {
        kind: 'replay_events',
        nowMs: 1300,
        events: [{
          deliveryId: 'same-webhook-1',
          eventSequence: 1,
          readyAtMs: 900,
          candidate: makeIssueCandidate({issueNumber: 601, workerId: 'worker-A', runId: 9601, runAttempt: 1, maxAttempts: 3, leaseTtlMs: 500, maxExecutionMs: 5000})
        }]
      },
      // Attempt 2 (Run B: 9602/1) claims and records Run A in priorRuns, renews once, then expires at 2500
      {
        kind: 'replay_events',
        nowMs: 1400,
        events: [{
          deliveryId: 'webhook-attempt-b',
          eventSequence: 2,
          candidate: makeIssueCandidate({issueNumber: 601, workerId: 'worker-B', runId: 9602, runAttempt: 1, maxAttempts: 3, leaseTtlMs: 600, maxExecutionMs: 5000})
        }]
      },
      {
        kind: 'worker_action',
        action: 'renew',
        workId: `${REPO_ID}:issue:601`,
        workerId: 'worker-B',
        generation: 2,
        leaseTtlMs: 600,
        nowMs: 1900
      },
      // Reconcile expired Run B at 2600 -> status becomes 'requeued' (attempts: 2 of 3), then cold runner_restart wipes seenDeliveries
      {
        kind: 'reconcile_runs',
        nowMs: 2600,
        observedRuns: []
      },
      {kind: 'runner_restart', nowMs: 2700},
      // A -> B -> A replay after cold restart: BOTH Run A (9601/1 in priorRuns) and Run B (9602/1 current) reject with DUPLICATE_RUN_ATTEMPT!
      {
        kind: 'replay_events',
        nowMs: 2800,
        events: [
          {
            deliveryId: 'replayed-run-a-after-restart',
            eventSequence: 1,
            candidate: makeIssueCandidate({issueNumber: 601, workerId: 'worker-A', runId: 9601, runAttempt: 1, maxAttempts: 3, leaseTtlMs: 500, maxExecutionMs: 5000})
          },
          {
            deliveryId: 'replayed-run-b-after-restart',
            eventSequence: 2,
            candidate: makeIssueCandidate({issueNumber: 601, workerId: 'worker-B', runId: 9602, runAttempt: 1, maxAttempts: 3, leaseTtlMs: 500, maxExecutionMs: 5000})
          },
          // Legitimate Attempt 3 (Run C: 9603/1) still has retry budget and succeeds!
          {
            deliveryId: 'legit-run-c-attempt-3',
            eventSequence: 3,
            candidate: makeIssueCandidate({issueNumber: 601, workerId: 'worker-C', runId: 9603, runAttempt: 1, maxAttempts: 3, leaseTtlMs: 500, maxExecutionMs: 5000})
          }
        ]
      }
    ]
  });
  assert.equal(dupDeliverySim.ok, true);
  assert.equal(dupDeliverySim.metrics.claimsGranted, 3);
  assert.equal(dupDeliverySim.steps[2].outcomes[0].reason, 'DUPLICATE_DELIVERY');
  assert.equal(dupDeliverySim.steps[7].outcomes[0].reason, 'DUPLICATE_RUN_ATTEMPT');
  assert.equal(dupDeliverySim.steps[7].outcomes[1].reason, 'DUPLICATE_RUN_ATTEMPT');
  assert.equal(dupDeliverySim.steps[7].outcomes[2].ok, true);
  assert.equal(dupDeliverySim.finalState.entries[0].attempts, 3);
  assert.deepEqual(dupDeliverySim.finalState.entries[0].priorRuns, [
    {runId: 9601, runAttempt: 1},
    {runId: 9602, runAttempt: 1}
  ]);
  assert.equal(dupDeliverySim.metrics.duplicateClaimsRejected, 3);

  // Invalid priorRuns in persisted state fail closed in freezeValidatedState
  const validAttempt3Entry = {
    ...dupDeliverySim.finalState.entries[0],
    ownedPaths: [...dupDeliverySim.finalState.entries[0].ownedPaths],
    priorRuns: dupDeliverySim.finalState.entries[0].priorRuns.map(p => ({...p}))
  };
  for (const badPriorRuns of [
    [],
    [{runId: 0, runAttempt: 1}],
    [{runId: 9603, runAttempt: 1}],
    [{runId: 9601, runAttempt: 1}, {runId: 9601, runAttempt: 1}],
    [{runId: 1, runAttempt: 1}, {runId: 2, runAttempt: 1}, {runId: 3, runAttempt: 1}]
  ]) {
    assert.throws(() => createInMemoryWorkQueueRefStore({
      ...dupDeliverySim.finalState,
      entries: [{...validAttempt3Entry, priorRuns: badPriorRuns}]
    }), /INVALID_INITIAL_WORK_QUEUE_STATE/);
  }

  // claimWorkQueueLease rejects clock skew (nowMs < existing entry claimedAtMs)
  const skewStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claimWorkQueueLease({
    refStore: skewStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 1, lane: 'factory', ownedPaths: ['tools/engineering-factory/a.mjs']}),
    nowMs: 5000
  })).ok, true);
  assert.equal((await claimWorkQueueLease({
    refStore: skewStore,
    config,
    candidate: makeIssueCandidate({issueNumber: 2, lane: 'docs', ownedPaths: ['docs/b.md']}),
    nowMs: 4000
  })).reason, 'CLOCK_SKEW_REJECTED');

  // simulateDurableCasLifecycle seeds prevNowMs from initialState claimedAtMs / reclaimedAtMs
  assert.equal((await simulateDurableCasLifecycle({
    config,
    initialState: skewStore.readRef().state,
    steps: [{kind: 'emergency_stop', nowMs: 4999, stop: false}]
  })).reason, 'NON_MONOTONIC_SCENARIO_CLOCK');

  // Also verify initialState: null is accepted
  const explicitNullInitial = await simulateDurableCasLifecycle({
    config,
    initialState: null,
    steps: [{kind: 'emergency_stop', nowMs: 0, stop: false}]
  });
  assert.equal(explicitNullInitial.ok, true);
  assert.equal(explicitNullInitial.finalOid, ZERO_GIT_OID);

  // Proxy / getter / prototype / non-JSON / deep-nesting fail-closed guards with zero trap execution
  let trapsTriggered = 0;
  const trap = () => {
    trapsTriggered++;
    throw new Error('trap must never execute');
  };
  const handler = {get: trap, ownKeys: trap, getOwnPropertyDescriptor: trap, getPrototypeOf: trap};
  const revoked = Proxy.revocable({config, steps: []}, handler);
  revoked.revoke();

  const getterScenario = {steps: [{kind: 'emergency_stop', nowMs: 0, stop: false}]};
  Object.defineProperty(getterScenario, 'config', {enumerable: true, get: trap});

  const protoBag = {};
  Object.defineProperty(protoBag, '__proto__', {value: {}, enumerable: true});

  const symBag = {[Symbol('secret')]: 1};
  const sparseSteps = new Array(1);

  let tooDeep = {leaf: 1};
  for (let d = 0; d < 14; d++) tooDeep = {nested: tooDeep};

  for (const badInput of [
    null,
    'not-an-object',
    Symbol('bad'),
    revoked.proxy,
    new Proxy({config, steps: []}, handler),
    getterScenario,
    Object.create(null),
    {config, steps: [{kind: 'emergency_stop', nowMs: 0, stop: false}], extra: protoBag},
    {config, steps: [{kind: 'emergency_stop', nowMs: 0, stop: false, bad: symBag}]},
    {config, steps: [{kind: 'emergency_stop', nowMs: NaN, stop: false}]},
    {config, steps: [Symbol('step')]},
    {config, steps: sparseSteps},
    {config, steps: [tooDeep]},
    {config, steps: []},
    {config, steps: [null]},
    {config, steps: [{kind: 'unknown_kind', nowMs: 0}]},
    {config, steps: [{kind: 'plan', nowMs: 0}]},
    {config, steps: [{kind: 'concurrent_claims', nowMs: 0, claims: []}]},
    {config, steps: [{kind: 'concurrent_claims', nowMs: 0, targetRef: '', claims: [{candidate: makeIssueCandidate()}]}]},
    {config, steps: [{kind: 'concurrent_claims', nowMs: 10, claims: [{candidate: makeIssueCandidate(), readyAtMs: 20}]}]},
    {config, steps: [{kind: 'replay_events', nowMs: 0, events: []}]},
    {config, steps: [{kind: 'replay_events', nowMs: 10, events: [{deliveryId: 'd1', eventSequence: 1, readyAtMs: 50, candidate: makeIssueCandidate()}]}]},
    {config, steps: [{kind: 'replay_events', nowMs: 10, events: [{deliveryId: 'd1', eventSequence: 1, authoritativeHeadSha: HEAD_A, candidate: makeIssueCandidate()}]}]},
    {config, steps: [{kind: 'worker_action', action: 'unknown', workId: 'w', workerId: 'worker-1', generation: 1, nowMs: 0}]},
    {config, steps: [{kind: 'reconcile_runs', nowMs: 0, observedRuns: [], maxCasAttempts: 99}]},
    {config, steps: [{kind: 'runner_restart', nowMs: 0, stop: 'yes'}]},
    {config, steps: [{kind: 'emergency_stop', nowMs: 0, stop: 'yes'}]}
  ]) {
    const res = await simulateDurableCasLifecycle(badInput);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'INVALID_SIMULATION_SCENARIO');
  }
  assert.equal(trapsTriggered, 0);

  assert.equal((await simulateDurableCasLifecycle({
    config: {},
    steps: [{kind: 'emergency_stop', nowMs: 0, stop: false}]
  })).reason, 'INVALID_PROJECT_CONFIG');

  assert.equal((await simulateDurableCasLifecycle({
    config,
    initialState: {invalid: true},
    steps: [{kind: 'emergency_stop', nowMs: 0, stop: false}]
  })).reason, 'INVALID_QUEUE_STATE');

  assert.equal((await simulateDurableCasLifecycle({
    config,
    steps: [
      {kind: 'emergency_stop', nowMs: 100, stop: false},
      {kind: 'emergency_stop', nowMs: 50, stop: true}
    ]
  })).reason, 'NON_MONOTONIC_SCENARIO_CLOCK');

  // Regression: config.execution.enabled === false or config.execution.stop === true CANNOT be bypassed
  // by emergency_stop: { stop: false } or runner_restart: { stop: false }, and does not hang multi-worker barrier!
  const disabledCfgRes = await simulateDurableCasLifecycle({
    config: makeConfig({execution: {enabled: false, mode: 'shadow', stop: false}}),
    steps: [
      {kind: 'emergency_stop', nowMs: 100, stop: false},
      {kind: 'runner_restart', nowMs: 150, stop: false},
      {
        kind: 'concurrent_claims',
        nowMs: 200,
        claims: [
          {candidate: makeIssueCandidate({issueNumber: 1, lane: 'factory', ownedPaths: ['tools/engineering-factory/a.mjs'], workerId: 'w1', runId: 1})},
          {candidate: makeIssueCandidate({issueNumber: 2, lane: 'docs', ownedPaths: ['docs/b.md'], workerId: 'w2', runId: 2})}
        ]
      }
    ]
  });
  assert.equal(disabledCfgRes.ok, true);
  assert.equal(disabledCfgRes.steps[0].stop, true);
  assert.equal(disabledCfgRes.steps[0].reason, 'EMERGENCY_STOP_ENGAGED');
  assert.equal(disabledCfgRes.metrics.claimsGranted, 0);
  assert.equal(disabledCfgRes.metrics.stopBlocks, 2);
  assert.equal(disabledCfgRes.finalOid, ZERO_GIT_OID);
});

test('m01-04-durable-cas-recovery.json deterministically replays protocol v3 git-ref CAS lifecycle, crash recovery, and sqlite comparison (#6)', async () => {
  const receiptUrl = new URL('../../docs/evidence/m01-04-durable-cas-recovery.json', import.meta.url);
  const receipt = JSON.parse(readFileSync(receiptUrl, 'utf8'));

  // 1. Metadata, pinned github/gh-aw v1.2.2 protocol v3 contract, and fail-closed provenance disclosures
  assert.equal(receipt.schemaVersion, '1.0.0');
  assert.equal(receipt.issue.number, 6);
  assert.equal(receipt.issue.milestone, 'M01.04');
  assert.equal(receipt.issue.closesIssue, false);
  assert.equal(receipt.scope.repository, REPO);
  assert.equal(receipt.scope.repositoryId, REPO_ID);
  assert.equal(receipt.scope.evaluatedBranch, 'main');
  assert.equal(receipt.scope.evaluatedCommit, 'ec438f54088f30856c2df6ff626e894dde2a0100');

  assert.equal(receipt.ghAwContract.repository, PINNED_GHAW_RELEASE.repository);
  assert.equal(receipt.ghAwContract.version, PINNED_GHAW_RELEASE.version);
  assert.equal(receipt.ghAwContract.commit, PINNED_GHAW_RELEASE.commit);
  assert.equal(receipt.ghAwContract.workQueueProtocol, 'v3');
  assert.equal(receipt.ghAwContract.protectedRef, PROTECTED_WORK_QUEUE_REF);
  assert.equal(receipt.ghAwContract.zeroGitOid, ZERO_GIT_OID);
  assert.equal(receipt.ghAwContract.maxLeaseTtlMs, MAX_LEASE_TTL_MS);
  assert.equal(receipt.ghAwContract.exercisedBackend, 'local-in-memory-cas-snapshot-model');
  assert.equal(receipt.ghAwContract.upstreamQueueCommitConformanceVerified, false);

  assert.equal(receipt.provenance.upstreamGhAwProtocolConformanceVerified, false);
  assert.match(receipt.provenance.exercisedBackend, /createInMemoryWorkQueueRefStore/);
  assert.equal(receipt.provenance.shadow, true);
  assert.equal(receipt.provenance.liveDispatch, false);
  assert.equal(receipt.provenance.liveMerge, false);
  assert.equal(receipt.provenance.liveWorkQueueRefProvisioned, false);
  assert.equal(receipt.provenance.factoryGhawEnabled, false);
  assert.equal(receipt.provenance.liveRefProvisioningStatus, 'optional-deferred-until-factory-ghaw-enabled');
  assert.equal(receipt.provenance.blocksDirectCopilotDispatchIssue10, false);

  // 2. Deterministic replay of simulateDurableCasLifecycle matches committed acceptance receipt exactly
  const replayed = await simulateDurableCasLifecycle(receipt.lifecycleScenario);
  assert.equal(replayed.ok, true);
  assert.equal(replayed.shadow, true);
  assert.equal(replayed.liveDispatch, false);
  assert.equal(replayed.liveMerge, false);
  assert.equal(replayed.reason, 'LIFECYCLE_VERIFIED');
  assert.equal(replayed.ref, PROTECTED_WORK_QUEUE_REF);
  assert.equal(replayed.finalState.protocol, 'v3');
  assert.deepEqual(JSON.parse(JSON.stringify(replayed)), receipt.lifecycleResult);

  // 3. Atomic non-force CAS acquisition, force rejection, and unprotected ref rejection
  assert.equal(replayed.steps[0].oid, ZERO_GIT_OID);
  assert.equal(replayed.steps[2].outcomes[0].reason, 'UNPROTECTED_WORK_QUEUE_REF');
  assert.equal(replayed.steps[3].outcomes[0].reason, 'FORCE_UPDATE_FORBIDDEN');
  assert.equal(replayed.steps[4].outcomes[0].reason, 'MAIN_UNHEALTHY');
  assert.equal(replayed.finalOid, receipt.verifiedInvariants.atomicNonForceCasAcquisition.finalOid);
  assert.equal(replayed.metrics.casApplied, receipt.verifiedInvariants.atomicNonForceCasAcquisition.casAppliedCount);
  assert.equal(replayed.metrics.forceRejected, receipt.verifiedInvariants.atomicNonForceCasAcquisition.forceRejectedCount);
  assert.equal(replayed.metrics.unprotectedRefRejected, receipt.verifiedInvariants.atomicNonForceCasAcquisition.unprotectedRefRejectedCount);
  assert.notEqual(replayed.finalOid, ZERO_GIT_OID);

  // 4. Concurrent worker contention (CAS_REF_MISMATCH -> CAS_CONFLICT serialization + CAS_CONFLICT_EXHAUSTED)
  assert.equal(receipt.verifiedInvariants.concurrentWorkerContention.contentionCategory, 'CAS_REF_MISMATCH');
  assert.equal(receipt.verifiedInvariants.concurrentWorkerContention.storeConflictReason, 'CAS_CONFLICT');
  assert.equal(receipt.verifiedInvariants.concurrentWorkerContention.exhaustedRetryReason, 'CAS_CONFLICT_EXHAUSTED');
  assert.equal(replayed.metrics.casConflicts, receipt.verifiedInvariants.concurrentWorkerContention.casConflictsObserved);
  const contentionWave = replayed.steps[receipt.verifiedInvariants.concurrentWorkerContention.serializedContentionWaveStepIndex].outcomes;
  const waveGranted = contentionWave.filter(item => item.ok);
  assert.deepEqual(waveGranted.map(item => item.casAttempts), [1, 2, 3, 4]);
  assert.ok(replayed.metrics.casConflicts >= 11);
  assert.equal(contentionWave.find(item => item.workerId === 'worker-dup-101').reason, 'DUPLICATE_ACTIVE_CLAIM');
  const exhaustedStep = replayed.steps[receipt.verifiedInvariants.concurrentWorkerContention.exhaustedContentionWaveStepIndex];
  assert.equal(exhaustedStep.outcomes[0].reason, 'LEASE_CLAIMED');
  assert.equal(exhaustedStep.outcomes[1].reason, 'CAS_CONFLICT_EXHAUSTED');

  // Replay direct low-level CAS ref-mismatch probe
  const mismatchStore = createInMemoryWorkQueueRefStore();
  const winnerRes = await claimWorkQueueLease({
    refStore: mismatchStore,
    config: receipt.lifecycleScenario.config,
    candidate: {
      targetType: 'issue',
      repository: REPO,
      repositoryId: REPO_ID,
      issueNumber: 501,
      lane: 'factory',
      ownedPaths: ['tools/engineering-factory/run.mjs'],
      workerId: 'worker-cas-winner',
      runId: 8501,
      leaseTtlMs: 60000,
      maxExecutionMs: 180000
    },
    nowMs: 1000
  });
  assert.equal(winnerRes.oid, receipt.directCasRefMismatchProbe.committedOidAfterWinner);
  const mismatchActual = mismatchStore.compareAndSwapRef({
    ref: PROTECTED_WORK_QUEUE_REF,
    expectedOid: receipt.directCasRefMismatchProbe.staleWriterAttempt.expectedOid,
    nextState: mismatchStore.readRef().state,
    force: receipt.directCasRefMismatchProbe.staleWriterAttempt.force
  });
  assert.deepEqual(JSON.parse(JSON.stringify(mismatchActual)), receipt.directCasRefMismatchProbe.staleWriterAttempt.result);
  assert.equal(mismatchActual.reason, 'CAS_CONFLICT');

  // 5. Non-overlapping file-set ownership via planner.mjs & planUnifiedWorkQueue
  assert.equal(pathsOverlap('docs/evidence/m01-04-durable-cas-recovery.json', 'docs/evidence'), true);
  assert.equal(pathsOverlap('tools/engineering-factory/run.mjs', 'docs/evidence'), false);
  assert.equal(contentionWave.find(item => item.workerId === 'worker-path-clash').reason, 'OWNED_PATHS_OVERLAP');
  assert.equal(contentionWave.find(item => item.workerId === 'worker-lane-clash').reason, 'LANE_RESERVED');
  const replayedPlan = planUnifiedWorkQueue(receipt.plannerOwnershipProbe.input);
  assert.deepEqual(JSON.parse(JSON.stringify(replayedPlan)), receipt.plannerOwnershipProbe.expectedPlan);
  const roguePathClaim = await claimWorkQueueLease({
    refStore: mismatchStore,
    config: receipt.lifecycleScenario.config,
    candidate: {
      targetType: 'issue',
      repository: REPO,
      repositoryId: REPO_ID,
      issueNumber: 502,
      lane: 'factory',
      ownedPaths: ['.github/workflows/factory-orchestrator.lock.yml'],
      workerId: 'worker-rogue-path',
      runId: 8502,
      leaseTtlMs: 60000,
      maxExecutionMs: 180000
    },
    nowMs: 2000
  });
  assert.deepEqual(JSON.parse(JSON.stringify(roguePathClaim)), receipt.plannerOwnershipProbe.protectedWorkflowClaimAttempt);
  assert.equal(roguePathClaim.reason, 'LANE_OWNERSHIP_VIOLATION');

  // 6. Bounded execution TTL (<= 3,600,000 ms), renewal clamping, EXECUTION_TTL_EXCEEDED, and coordinator.mjs EXECUTION_TIMEOUT
  assert.equal(contentionWave.find(item => item.workerId === 'worker-ttl-breach').reason, 'INVALID_LEASE_TTL');
  assert.equal(replayed.steps[7].reason, 'LEASE_RENEWED');
  assert.equal(replayed.steps[7].lease.leaseExpiresAtMs, 91000);
  assert.equal(replayed.steps[7].lease.executionDeadlineMs, 91000);
  assert.equal(replayed.steps[12].reason, 'LEASE_RENEWED');
  assert.equal(replayed.steps[12].lease.leaseExpiresAtMs, 50000);
  assert.equal(replayed.steps[13].ok, false);
  assert.equal(replayed.steps[13].reason, 'EXECUTION_TTL_EXCEEDED');

  const tickStore = createSQLiteStateStore(':memory:');
  try {
    let clockReads = 0;
    const tickRes = await runTick({
      config: receipt.lifecycleScenario.config,
      tasks: [{
        id: 101,
        lane: 'factory',
        state: 'approved',
        priority: 0,
        dependencies: [],
        paths: ['tools/engineering-factory/run.mjs']
      }],
      store: tickStore,
      tracker: {
        readTask: id => ({accepted: true, task: {id, state: 'approved'}})
      },
      agent: {
        inspect: () => ({accepted: true, shadow: true, findings: []})
      },
      workerId: 'worker-ttl-tick',
      now: 1000,
      maxExecutionMs: MAX_LEASE_TTL_MS,
      clock: () => {
        clockReads += 1;
        return clockReads === 1 ? 2000 : 1000 + MAX_LEASE_TTL_MS;
      }
    });
    assert.equal(tickRes.completed[0].state, 'blocked');
    assert.equal(
      tickRes.completed[0].reason,
      receipt.verifiedInvariants.leaseRenewalAndBoundedExecutionTtl.coordinatorRunTickTimeoutReason
    );
  } finally {
    tickStore.close();
  }

  // 7. Fenced generation rejection & crash/orphan recovery across launch_failed, worker_terminated, run_terminal, run_missing, and lease_expired
  assert.equal(replayed.steps[8].oid, replayed.steps[7].oid);
  assert.equal(replayed.steps[8].preservedEntries, 4);
  assert.deepEqual(replayed.metrics.reclaimedByRunState, {
    launch_failed: 1,
    worker_terminated: 1,
    run_terminal: 2,
    run_missing: 1,
    lease_expired: 1
  });
  const receiptsByState = new Map(replayed.finalState.recoveryReceipts.map(r => [`${r.runState}:${r.conclusion ?? 'null'}`, r]));
  assert.equal(receiptsByState.get('launch_failed:null').outcome, 'requeued');
  assert.equal(receiptsByState.get('worker_terminated:null').outcome, 'requeued');
  assert.equal(receiptsByState.get('run_missing:null').outcome, 'requeued');
  assert.equal(receiptsByState.get('run_terminal:success').outcome, 'completed');
  assert.equal(receiptsByState.get('run_terminal:timed_out').outcome, 'exhausted');
  assert.equal(receiptsByState.get('lease_expired:null').outcome, 'exhausted');

  assert.equal(replayed.steps[15].reason, 'STALE_GENERATION');
  assert.equal(replayed.steps[16].reason, 'STALE_GENERATION');
  assert.equal(replayed.steps[17].reason, 'LEASE_NOT_HELD');
  assert.equal(replayed.metrics.staleRunObservationsSkipped, 1);
  assert.equal(replayed.steps[20].outcomes[0].reason, 'DUPLICATE_RUN_ATTEMPT');
  assert.equal(replayed.steps[20].outcomes[1].reason, 'RETRY_CEILING_EXHAUSTED');
  assert.equal(replayed.steps[20].outcomes[2].reason, 'DUPLICATE_ACTIVE_CLAIM');

  // Emergency stop blocks all 5 operation kinds without mutating refs/heads/work-queue OID
  const stopOid = replayed.steps[receipt.verifiedInvariants.emergencyStopPreservation.engagedStepIndex].oid;
  assert.equal(stopOid, receipt.verifiedInvariants.emergencyStopPreservation.preservedOidDuringStop);
  for (let stepIdx = 22; stepIdx <= 26; stepIdx++) {
    assert.equal(replayed.steps[stepIdx].oid, stopOid);
  }
  assert.equal(replayed.metrics.stopBlocks, receipt.verifiedInvariants.emergencyStopPreservation.stopBlocksCount);
  assert.equal(replayed.steps[28].reason, 'LEASE_SETTLED');

  // 8. Ephemeral runner-local node:sqlite reset vs. $0 cross-run git-ref CAS comparison
  const comparison = receipt.storageArchitectureComparison;
  assert.equal(comparison.ephemeralRunnerLocalSqlite.backingEngine, 'node:sqlite');
  assert.equal(comparison.ephemeralRunnerLocalSqlite.crossRunHostedDurable, false);
  assert.equal(comparison.ephemeralRunnerLocalSqlite.preventsFreshRunnerSplitBrainAlone, false);
  assert.match(comparison.gitRefWorkQueueCas.exercisedBackend, /createInMemoryWorkQueueRefStore/);
  assert.equal(comparison.gitRefWorkQueueCas.upstreamGhAwProtocolConformanceVerified, false);
  assert.equal(comparison.gitRefWorkQueueCas.liveHostedGitRefVerified, false);
  assert.equal(comparison.gitRefWorkQueueCas.incrementalMonthlyCostUsd, 0);
  assert.equal(comparison.gitRefWorkQueueCas.crossRunHostedDurable, true);
  assert.equal(comparison.gitRefWorkQueueCas.preventsFreshRunnerSplitBrainAlone, true);
  assert.deepEqual(comparison.gitRefWorkQueueCas.crossRunRehydrationDemonstration, {
    runnerEpochs: replayed.runnerEpochs,
    oidBeforeEpoch3Restart: replayed.steps[7].oid,
    oidAfterEpoch3Restart: replayed.steps[8].oid,
    preservedActiveEntriesAcrossRestart: replayed.steps[8].preservedEntries,
    postRestartDuplicateRunAttemptReason: replayed.steps[20].outcomes[0].reason,
    postRestartExhaustedWorkReason: replayed.steps[20].outcomes[1].reason,
    postRestartActivePrDuplicateReason: replayed.steps[20].outcomes[2].reason
  });
  assert.equal(comparison.liveBranchProvisioningDisposition.targetRef, PROTECTED_WORK_QUEUE_REF);
  assert.equal(comparison.liveBranchProvisioningDisposition.liveBranchProvisioned, false);
  assert.equal(comparison.liveBranchProvisioningDisposition.factoryGhawEnabled, false);
  assert.equal(comparison.liveBranchProvisioningDisposition.disposition, 'optional_deferred');

  const receiptPrHead = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4';
  const runner1Sqlite = createSQLiteStateStore(':memory:');
  const runner1Journal = openEventJournal(':memory:');
  const runner2Sqlite = createSQLiteStateStore(':memory:');
  const runner2Journal = openEventJournal(':memory:');
  try {
    const c1 = runner1Sqlite.claim('factory', 'worker-ephemeral-1', 1000, 60000, 4, 'jamula/softwarefactory#6');
    runner1Journal.enqueue({repositoryId: REPO_ID, deliveryId: 'deliv-ephemeral-6', kind: 'issue', subject: 6, head: receiptPrHead});
    const j1 = runner1Journal.claim(REPO_ID, 'worker-ephemeral-1', 1000, 60000);
    const c2 = runner2Sqlite.claim('factory', 'worker-ephemeral-2', 2000, 60000, 4, 'jamula/softwarefactory#6');
    const j2 = runner2Journal.claim(REPO_ID, 'worker-ephemeral-2', 2000, 60000);

    assert.deepEqual({
      runnerEpoch1ClaimGeneration: c1.generation,
      runnerEpoch1WorkGeneration: c1.workGeneration,
      runnerEpoch1JournalGeneration: j1.generation,
      runnerEpoch2FreshStoreDuplicateClaimGeneration: c2.generation,
      runnerEpoch2JournalLostPendingEntry: j2 === null
    }, comparison.ephemeralRunnerLocalSqlite.ephemeralResetDemonstration);
  } finally {
    runner1Sqlite.close();
    runner1Journal.close();
    runner2Sqlite.close();
    runner2Journal.close();
  }
});

test('universal GitHub-native issue claim lock, symmetric claim-stamp builder, and independent target-repo consent (#194)', async () => {
  assert.deepEqual(ACTIVE_ISSUE_CLAIM_LABELS, ['in-progress', 'claimed', 'agent-working']);
  assert.equal(PRIMARY_ISSUE_CLAIM_LABEL, 'in-progress');
  assert.deepEqual(SUPPORTED_CLAIM_HARNESSES, ['copilot-cloud-agent', 'copilot-cloud-automation', 'copilot-sdk']);
  assert.equal(AUTHORIZED_CLAIM_BOT_LOGIN, 'copilot-swe-agent[bot]');
  assert.equal(MAX_APPROVED_ONBOARDING_ISSUES, 101);

  const spellbookRepo = 'Jamula/Spellbook';
  const spellbookRepoId = 3030;
  const openUnclaimedIssue = {
    number: 77,
    state: 'open',
    assignees: [],
    labels: ['enhancement', 'P0'],
    openLinkedPullRequests: []
  };
  const approvedConsent = {
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    stage: 'STAGE_2_AUTONOMOUS_ACCEPTED',
    userGoApproved: true,
    approvedBy: 'cyrusjamula',
    approvedAtMs: 5_000,
    milestonesReviewed: true,
    sharedWorkflowAvailable: true,
    approvedIssues: [88, 77, 99]
  };

  // 1. Pre-go / absent / missing-approvedBy / bot-self-approval / unavailable-shared-workflow / >101 rank / cross-repo consent fail closed
  assert.equal(
    validateOnboardingConsent(undefined, spellbookRepo, spellbookRepoId, 77).reason,
    'PRE_GO_ONBOARDING_CONSENT_REQUIRED'
  );
  assert.equal(
    validateOnboardingConsent({...approvedConsent, stage: 'DISCOVERY'}, spellbookRepo, spellbookRepoId, 77).reason,
    'PRE_GO_ONBOARDING_CONSENT_REQUIRED'
  );
  assert.equal(
    validateOnboardingConsent({...approvedConsent, stage: 'STAGE_1_SHADOW_ONBOARDED'}, spellbookRepo, spellbookRepoId, 77).reason,
    'PRE_GO_ONBOARDING_CONSENT_REQUIRED'
  );
  assert.equal(
    validateOnboardingConsent({...approvedConsent, userGoApproved: false}, spellbookRepo, spellbookRepoId, 77).reason,
    'PRE_GO_ONBOARDING_CONSENT_REQUIRED'
  );
  assert.equal(
    validateOnboardingConsent({...approvedConsent, milestonesReviewed: false}, spellbookRepo, spellbookRepoId, 77).reason,
    'PRE_GO_ONBOARDING_CONSENT_REQUIRED'
  );
  assert.equal(
    validateOnboardingConsent({...approvedConsent, sharedWorkflowAvailable: false}, spellbookRepo, spellbookRepoId, 77).reason,
    'SHARED_WORKFLOW_UNAVAILABLE'
  );
  assert.equal(
    validateOnboardingConsent({...approvedConsent, repositoryId: REPO_ID}, spellbookRepo, spellbookRepoId, 77).reason,
    'CROSS_REPO_CANDIDATE_REJECTED'
  );
  assert.equal(
    validateOnboardingConsent(approvedConsent, REPO, spellbookRepoId, 77).reason,
    'CROSS_REPO_CANDIDATE_REJECTED'
  );
  assert.equal(
    validateOnboardingConsent(approvedConsent, spellbookRepo, spellbookRepoId, 555).reason,
    'ISSUE_NOT_IN_APPROVED_ONBOARDING_SCOPE'
  );
  // 101 issues -> max rank 100 succeeds; 102 issues -> INVALID_ONBOARDING_CONSENT
  const exact101Issues = Array.from({length: 101}, (_, idx) => idx + 1);
  assert.equal(
    validateOnboardingConsent({...approvedConsent, approvedIssues: exact101Issues}, spellbookRepo, spellbookRepoId, 101).priorityRank,
    100
  );
  const withoutApprovedBy = {...approvedConsent};
  delete withoutApprovedBy.approvedBy;
  for (const invalidConsent of [
    null,
    withoutApprovedBy,
    {...approvedConsent, approvedBy: 'copilot-swe-agent[bot]'},
    {...approvedConsent, approvedBy: 'copilot-swe-agent'},
    {...approvedConsent, approvedBy: 'github-actions'},
    {...approvedConsent, approvedBy: 'copilot-pull-request-reviewer'},
    {...approvedConsent, approvedIssues: [77, 77]},
    {...approvedConsent, approvedIssues: Array.from({length: 102}, (_, idx) => idx + 1)},
    {...approvedConsent, stage: 'UNKNOWN'},
    {...approvedConsent, approvedAtMs: -1},
    {...approvedConsent, sharedWorkflowAvailable: 'yes'}
  ]) {
    assert.equal(
      validateOnboardingConsent(invalidConsent, spellbookRepo, spellbookRepoId, 77).reason,
      'INVALID_ONBOARDING_CONSENT'
    );
  }

  // 2. GitHub-native active-work signals require openLinkedPullRequests and repository-scoped expiredBotLease
  assert.deepEqual(evaluateGitHubIssueSignals({
    ...openUnclaimedIssue,
    openLinkedPullRequests: [
      {number: 10, isDraft: false, state: 'closed'},
      {number: 11, isDraft: false, state: 'merged'}
    ]
  }), {ok: true, reclaimedExpiredBotLease: false});
  assert.equal(evaluateGitHubIssueSignals({...openUnclaimedIssue, state: 'closed'}).reason, 'ISSUE_NOT_OPEN');
  assert.equal(
    evaluateGitHubIssueSignals({...openUnclaimedIssue, assignees: ['cyrusjamula']}).reason,
    'ISSUE_ALREADY_ASSIGNED'
  );
  for (const activeLabel of ['in-progress', ' CLAIMED ', 'Agent-Working']) {
    assert.equal(
      evaluateGitHubIssueSignals({...openUnclaimedIssue, labels: ['P0', activeLabel]}).reason,
      'ISSUE_CLAIM_LABEL_ACTIVE'
    );
  }
  for (const openPr of [
    {number: 12, isDraft: true},
    {number: 13, isDraft: false, state: 'open'}
  ]) {
    assert.equal(
      evaluateGitHubIssueSignals({...openUnclaimedIssue, openLinkedPullRequests: [openPr]}).reason,
      'ACTIVE_LINKED_PR_EXISTS'
    );
  }

  // Expired bot lease reclamation: requires matching repositoryId, same harness, newer generation, expired TTL, bot-only assignee, 0 open PRs
  const botClaimedIssue = {
    number: 77,
    state: 'open',
    assignees: ['copilot-swe-agent[bot]'],
    labels: ['P0', 'in-progress'],
    openLinkedPullRequests: []
  };
  const validExpiredBotLease = {
    repositoryId: spellbookRepoId,
    issueNumber: 77,
    harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]',
    generation: 2,
    expiresAtMs: 10_000
  };
  assert.deepEqual(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: validExpiredBotLease,
    candidateGeneration: 3,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }), {ok: true, reclaimedExpiredBotLease: true});

  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-automation',
    expiredBotLease: validExpiredBotLease,
    candidateGeneration: 3,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }).reason, 'ISSUE_ALREADY_ASSIGNED');
  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: {...validExpiredBotLease, expiresAtMs: 10_001},
    candidateGeneration: 3,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }).reason, 'ISSUE_ALREADY_ASSIGNED');
  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: validExpiredBotLease,
    candidateGeneration: 2,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }).reason, 'ISSUE_ALREADY_ASSIGNED');
  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: {...validExpiredBotLease, repositoryId: REPO_ID},
    candidateGeneration: 3,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }).reason, 'CROSS_REPO_CANDIDATE_REJECTED');
  // Missing repositoryId on expiredBotLease or missing expectedRepositoryId fails closed
  const leaseWithoutRepo = {...validExpiredBotLease};
  delete leaseWithoutRepo.repositoryId;
  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: leaseWithoutRepo,
    candidateGeneration: 3,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');
  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: validExpiredBotLease,
    candidateGeneration: 3,
    nowMs: 10_000
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');
  assert.equal(evaluateGitHubIssueSignals({
    ...botClaimedIssue,
    assignees: ['copilot-swe-agent[bot]', 'cyrusjamula']
  }, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: validExpiredBotLease,
    candidateGeneration: 3,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }).reason, 'ISSUE_ALREADY_ASSIGNED');
  assert.equal(evaluateGitHubIssueSignals({
    ...botClaimedIssue,
    openLinkedPullRequests: [{number: 50, isDraft: true}]
  }, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: validExpiredBotLease,
    candidateGeneration: 3,
    nowMs: 10_000,
    expectedRepositoryId: spellbookRepoId
  }).reason, 'ACTIVE_LINKED_PR_EXISTS');

  const issueMissingLinkedPrs = {number: 77, state: 'open', assignees: [], labels: []};
  for (const badSignals of [
    null,
    issueMissingLinkedPrs,
    {...openUnclaimedIssue, assignees: ['Alice', 'alice']},
    {...openUnclaimedIssue, labels: ['']},
    {...openUnclaimedIssue, openLinkedPullRequests: 'bad'},
    {...openUnclaimedIssue, openLinkedPullRequests: [{number: 1, isDraft: true}, {number: 1, isDraft: false}]}
  ]) {
    assert.equal(evaluateGitHubIssueSignals(badSignals).reason, 'INVALID_ISSUE_CLAIM_STATE');
  }
  for (const badReclaim of [
    'bad',
    {harness: 'unknown'},
    {harness: 'copilot-cloud-agent', expectedRepositoryId: 0},
    {harness: 'copilot-cloud-agent', expiredBotLease: {bad: true}, candidateGeneration: 3, nowMs: 10_000, expectedRepositoryId: spellbookRepoId}
  ]) {
    assert.equal(evaluateGitHubIssueSignals(openUnclaimedIssue, badReclaim).reason, 'INVALID_ISSUE_CLAIM_STATE');
  }

  // 3. evaluateUniversalIssueClaim & persisted harness/agentLogin CAS checks
  const spellbookConfig = {
    ...makeConfig({
      lanes: [
        {id: 'ios', owners: ['ios'], prompt: 'docs/prompts/ios.md', specialist: 'ui'},
        {id: 'src', owners: ['src'], prompt: 'docs/prompts/src.md', specialist: 'api'},
        {id: 'docs', owners: ['docs'], prompt: 'docs/prompts/docs.md', specialist: 'docs'}
      ]
    }),
    project: {key: 'spellbook', repository: spellbookRepo, defaultBranch: 'main'}
  };
  const spellbookStore = createInMemoryWorkQueueRefStore();
  const spellbookLeaseRes = await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 88,
      lane: 'ios',
      ownedPaths: ['ios/App.swift'],
      workerId: 'spellbook-worker-1',
      runId: 3001,
      leaseTtlMs: 60_000,
      maxExecutionMs: 120_000
    },
    harness: 'copilot-sdk',
    agentLogin: 'copilot-swe-agent[bot]',
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  });
  assert.equal(spellbookLeaseRes.ok, true);
  assert.equal(spellbookLeaseRes.lease.harness, 'copilot-sdk');
  assert.equal(spellbookLeaseRes.lease.agentLogin, 'copilot-swe-agent[bot]');
  const activeSpellbookLeases = spellbookStore.readRef().state.entries;

  const eligibleUniversal = evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 1},
    githubIssue: openUnclaimedIssue,
    activeLeases: activeSpellbookLeases,
    onboardingConsent: approvedConsent,
    nowMs: 20_000
  });
  assert.deepEqual(eligibleUniversal, {
    shadow: true,
    eligible: true,
    liveDispatch: false,
    reason: 'SHADOW_CLAIM_ELIGIBLE',
    repositoryId: spellbookRepoId,
    issueNumber: 77,
    lane: 'src',
    generation: 1,
    reclaimedExpiredBotLease: false
  });

  // Omitting activeLeases or onboardingConsent on evaluateUniversalIssueClaim fails closed
  assert.equal(evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 1},
    githubIssue: openUnclaimedIssue,
    onboardingConsent: approvedConsent,
    nowMs: 20_000
  }).reason, 'INVALID_UNIVERSAL_CLAIM_INPUT');

  assert.equal(evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 1},
    githubIssue: openUnclaimedIssue,
    activeLeases: activeSpellbookLeases,
    nowMs: 20_000
  }).reason, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED');

  assert.equal(evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 88, lane: 'src', ownedPaths: ['src/index.ts'], generation: 2},
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    activeLeases: activeSpellbookLeases,
    onboardingConsent: approvedConsent,
    nowMs: 20_000
  }).reason, 'DUPLICATE_ISSUE_CLAIM');

  assert.equal(evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 77, lane: 'ios', ownedPaths: ['ios/Other.swift'], generation: 2},
    githubIssue: openUnclaimedIssue,
    activeLeases: activeSpellbookLeases,
    onboardingConsent: approvedConsent,
    nowMs: 20_000
  }).reason, 'PATH_CONFLICT');

  // Expired CAS entry reclamation: STALE_GENERATION fence, cross-harness denial (copilot-sdk != copilot-cloud-agent), and matching-harness success
  assert.equal(evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 88, lane: 'ios', ownedPaths: ['ios/App.swift'], generation: 1},
    githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
    activeLeases: activeSpellbookLeases,
    harness: 'copilot-sdk',
    onboardingConsent: approvedConsent,
    nowMs: 80_000
  }).reason, 'STALE_GENERATION');

  assert.equal(evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 88, lane: 'ios', ownedPaths: ['ios/App.swift'], generation: 2},
    githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
    activeLeases: activeSpellbookLeases,
    harness: 'copilot-cloud-agent',
    onboardingConsent: approvedConsent,
    nowMs: 80_000
  }).reason, 'ISSUE_ALREADY_ASSIGNED');

  const reclaimedViaCas = evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 88, lane: 'ios', ownedPaths: ['ios/App.swift'], generation: 2},
    githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
    activeLeases: activeSpellbookLeases,
    harness: 'copilot-sdk',
    onboardingConsent: approvedConsent,
    nowMs: 80_000
  });
  assert.equal(reclaimedViaCas.eligible, true);
  assert.equal(reclaimedViaCas.reclaimedExpiredBotLease, true);

  for (const invalidUniversal of [
    null,
    {repository: spellbookRepo, repositoryId: spellbookRepoId, candidate: null, githubIssue: openUnclaimedIssue, activeLeases: [], nowMs: 1},
    {
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 1},
      githubIssue: {...openUnclaimedIssue, number: 99},
      activeLeases: [],
      onboardingConsent: approvedConsent,
      nowMs: 1
    },
    {
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 1},
      githubIssue: openUnclaimedIssue,
      activeLeases: 'bad',
      onboardingConsent: approvedConsent,
      nowMs: 1
    },
    {
      repository: REPO,
      repositoryId: REPO_ID,
      candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 1},
      githubIssue: openUnclaimedIssue,
      activeLeases: activeSpellbookLeases,
      onboardingConsent: {...approvedConsent, repository: REPO, repositoryId: REPO_ID},
      nowMs: 20_000
    }
  ]) {
    assert.equal(evaluateUniversalIssueClaim(invalidUniversal).eligible, false);
  }

  // 4. Symmetric claim-stamp payload builder requires onboardingConsent + githubIssue (with openLinkedPullRequests)
  const localStamp = buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'local-session',
    assignee: 'cyrusjamula',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    stop: false,
    traceparent: TRACE,
    onboardingConsent: approvedConsent,
    githubIssue: openUnclaimedIssue,
    activeLeases: [],
    nowMs: 20_000
  });
  assert.deepEqual(localStamp, {
    ok: true,
    shadow: true,
    liveDispatch: false,
    mutatesGitHub: false,
    reason: 'CLAIM_STAMP_READY',
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    issueNumber: 77,
    workId: '3030:issue:77',
    actorKind: 'local-session',
    assignee: 'cyrusjamula',
    claimLabel: 'in-progress',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: null,
    traceparent: TRACE,
    githubMutationPlan: {
      endpoint: '/repos/Jamula/Spellbook/issues/77',
      method: 'PATCH',
      assigneesToAdd: ['cyrusjamula'],
      labelsToAdd: ['in-progress'],
      ghCliArgs: ['issue', 'edit', '77', '--repo', 'Jamula/Spellbook', '--add-assignee', 'cyrusjamula', '--add-label', 'in-progress']
    }
  });

  const cloudReclaimStamp = buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 3,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: botClaimedIssue,
    expiredBotLease: validExpiredBotLease,
    activeLeases: [],
    nowMs: 10_000
  });
  assert.equal(cloudReclaimStamp.ok, true);
  assert.equal(cloudReclaimStamp.assignee, 'copilot-swe-agent[bot]');
  assert.equal(cloudReclaimStamp.leaseGeneration, 3);

  for (const [badStamp, expectedReason] of [
    [null, 'INVALID_CLAIM_STAMP_REQUEST'],
    [{...localStamp, ok: undefined}, 'INVALID_CLAIM_STAMP_REQUEST'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      githubIssue: openUnclaimedIssue,
      stop: true
    }, 'STOPPED'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: REPO_ID,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      githubIssue: openUnclaimedIssue,
      stop: false
    }, 'CROSS_REPO_CANDIDATE_REJECTED'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'copilot-swe-agent[bot]',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      githubIssue: openUnclaimedIssue,
      stop: false
    }, 'INVALID_CLAIM_STAMP_REQUEST'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'cloud-agent',
      harness: 'copilot-cloud-agent',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      githubIssue: openUnclaimedIssue,
      stop: false
    }, 'INVALID_CLAIM_STAMP_REQUEST'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      githubIssue: openUnclaimedIssue,
      stop: false
    }, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      onboardingConsent: approvedConsent,
      githubIssue: openUnclaimedIssue,
      stop: false,
      nowMs: 20_000
    }, 'ACTIVE_LEASES_REQUIRED'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      onboardingConsent: approvedConsent,
      githubIssue: openUnclaimedIssue,
      activeLeases: [],
      stop: false,
      nowMs: -1
    }, 'INVALID_CLAIM_STAMP_REQUEST'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'cloud-agent',
      harness: 'copilot-cloud-agent',
      assignee: 'copilot-swe-agent[bot]',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      leaseGeneration: 3,
      nowMs: 10_000,
      stop: false,
      onboardingConsent: approvedConsent,
      githubIssue: botClaimedIssue,
      expiredBotLease: validExpiredBotLease
    }, 'ACTIVE_LEASES_REQUIRED'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'cloud-agent',
      harness: 'copilot-cloud-agent',
      assignee: 'copilot-swe-agent[bot]',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      stop: false,
      onboardingConsent: approvedConsent,
      githubIssue: botClaimedIssue,
      expiredBotLease: validExpiredBotLease,
      activeLeases: []
    }, 'INVALID_CLAIM_STAMP_REQUEST'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      stop: false,
      onboardingConsent: approvedConsent,
      githubIssue: {...openUnclaimedIssue, number: 12}
    }, 'INVALID_ISSUE_CLAIM_STATE'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      stop: false,
      onboardingConsent: {...approvedConsent, userGoApproved: false},
      githubIssue: openUnclaimedIssue
    }, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED'],
    [{
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      stop: false,
      onboardingConsent: approvedConsent,
      githubIssue: {...openUnclaimedIssue, assignees: ['other-dev']},
      activeLeases: [],
      nowMs: 20_000
    }, 'ISSUE_ALREADY_ASSIGNED']
  ]) {
    assert.equal(buildIssueClaimStampPayload(badStamp).reason, expectedReason);
  }

  // 5. planUnifiedWorkQueue represents native GitHub claims as active lane/path reservations while keeping closed/unapproved tasks blocked!
  const planWithActiveAndAccepted = planUnifiedWorkQueue({
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 3}},
    shadowInput: {
      enabled: true,
      stop: false,
      capacity: 3,
      quotaVerified: true,
      tasks: [
        // Completed prerequisite #50 (closed on GitHub, not in approvedIssues) -> stays 'accepted' so #77's dependency resolves!
        {
          id: 50,
          priority: 0,
          state: 'accepted',
          dependencies: [],
          paths: ['src/base.ts'],
          githubIssue: {number: 50, state: 'closed', assignees: [], labels: [], openLinkedPullRequests: []}
        },
        // Explicit active task #60 in 'docs' lane -> stays 'active' and reserves 'docs' lane!
        {
          id: 60,
          priority: 0,
          state: 'active',
          dependencies: [],
          paths: ['docs/guide.md'],
          githubIssue: {number: 60, state: 'open', assignees: ['cyrusjamula'], labels: ['in-progress'], openLinkedPullRequests: []}
        },
        // Approved task #88 in 'ios' lane claimed on GitHub (no CAS lease, state still 'approved') -> MUST reserve 'ios' lane as active so #99 cannot overlap!
        {
          id: 88,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['ios/Claimed.swift'],
          githubIssue: {number: 88, state: 'open', assignees: ['cyrusjamula'], labels: [], openLinkedPullRequests: []}
        },
        // Second GitHub-claimed task #89 in already-reserved 'ios' lane -> blocked without INVALID_ACTIVE_LANE!
        {
          id: 89,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['ios/SecondClaimed.swift'],
          githubIssue: {number: 89, state: 'open', assignees: [], labels: ['in-progress'], openLinkedPullRequests: []}
        },
        // Candidate #99 in 'ios' lane -> MUST be blocked because #88's native GitHub claim reserves 'ios' lane!
        {
          id: 99,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['ios/View.swift'],
          githubIssue: {number: 99, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}
        },
        // Closed issue #403 and unapproved #404 in 'src' lane -> stay 'blocked' WITHOUT reserving 'src' lane, so #77 in 'src' lane CAN be scheduled!
        {
          id: 403,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['src/closed.ts'],
          githubIssue: {number: 403, state: 'closed', assignees: [], labels: [], openLinkedPullRequests: []}
        },
        {
          id: 404,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['src/unapproved.ts'],
          githubIssue: {number: 404, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}
        },
        // Candidate #77 in 'src' lane (depends on accepted #50) -> scheduled cleanly!
        {
          id: 77,
          priority: 5,
          state: 'approved',
          dependencies: [50],
          paths: ['src/app.ts'],
          githubIssue: openUnclaimedIssue
        }
      ]
    },
    policy: {
      now: 20_000,
      agingMs: 60_000,
      riskCeiling: 'high',
      ready: [
        {id: 88, readySince: 10_000, risk: 'low'},
        {id: 89, readySince: 10_000, risk: 'low'},
        {id: 99, readySince: 10_000, risk: 'low'},
        {id: 403, readySince: 10_000, risk: 'low'},
        {id: 404, readySince: 10_000, risk: 'low'},
        {id: 77, readySince: 10_000, risk: 'low'}
      ]
    },
    onboardingConsent: {...approvedConsent, approvedIssues: [88, 89, 77, 99, 403]},
    repositoryId: spellbookRepoId,
    activeLeases: [],
    enforceUniversalClaim: true,
    nowMs: 20_000
  });
  assert.deepEqual(planWithActiveAndAccepted.readyIds, [77]);
  assert.equal(planWithActiveAndAccepted.blockedTasks.some(b => b.id === 88 && b.reason === 'ISSUE_ALREADY_ASSIGNED'), true);
  assert.equal(planWithActiveAndAccepted.blockedTasks.some(b => b.id === 89 && b.reason === 'ISSUE_CLAIM_LABEL_ACTIVE'), true);
  assert.equal(planWithActiveAndAccepted.blockedTasks.some(b => b.id === 403 && b.reason === 'ISSUE_NOT_OPEN'), true);
  assert.equal(planWithActiveAndAccepted.blockedTasks.some(b => b.id === 404 && b.reason === 'ISSUE_NOT_IN_APPROVED_ONBOARDING_SCOPE'), true);

  // Strict planUnifiedWorkQueue requires positive repositoryId and verifies consent.repositoryId + lease.repositoryId against it
  assert.equal(planUnifiedWorkQueue({
    config: spellbookConfig,
    shadowInput: {enabled: true, stop: false, capacity: 1, quotaVerified: true, tasks: []},
    enforceUniversalClaim: true,
    nowMs: 20_000
  }).reason, 'INVALID_UNIFIED_PLAN_INPUT');

  assert.equal(planUnifiedWorkQueue({
    config: spellbookConfig,
    repositoryId: REPO_ID,
    shadowInput: {enabled: true, stop: false, capacity: 1, quotaVerified: true, tasks: []},
    onboardingConsent: approvedConsent,
    activeLeases: [],
    enforceUniversalClaim: true,
    nowMs: 20_000
  }).reason, 'CROSS_REPO_CANDIDATE_REJECTED');

  assert.equal(planUnifiedWorkQueue({
    config: spellbookConfig,
    repositoryId: spellbookRepoId,
    shadowInput: {enabled: true, stop: false, capacity: 1, quotaVerified: true, tasks: []},
    enforceUniversalClaim: true,
    nowMs: 20_000
  }).reason, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED');

  assert.equal(planUnifiedWorkQueue({
    config: spellbookConfig,
    repositoryId: spellbookRepoId,
    shadowInput: {enabled: true, stop: false, capacity: 1, quotaVerified: true, tasks: []},
    onboardingConsent: approvedConsent,
    enforceUniversalClaim: true,
    nowMs: 20_000
  }).reason, 'INVALID_ACTIVE_LEASES');

  assert.equal(planUnifiedWorkQueue({
    config: spellbookConfig,
    repositoryId: spellbookRepoId,
    shadowInput: {
      enabled: true,
      stop: false,
      capacity: 1,
      quotaVerified: true,
      tasks: [{id: 77, priority: 0, state: 'approved', dependencies: [], paths: ['src/app.ts']}]
    },
    onboardingConsent: approvedConsent,
    activeLeases: [],
    enforceUniversalClaim: true,
    nowMs: 20_000
  }).reason, 'INVALID_TASKS');

  assert.equal(planUnifiedWorkQueue({
    config: spellbookConfig,
    repositoryId: spellbookRepoId,
    shadowInput: {enabled: true, stop: false, capacity: 1, quotaVerified: true, tasks: []},
    onboardingConsent: {...approvedConsent, userGoApproved: false},
    nowMs: 20_000
  }).reason, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED');

  assert.equal(planUnifiedWorkQueue({
    config: makeConfig(),
    shadowInput: {enabled: true, stop: false, capacity: 1, quotaVerified: true, tasks: []},
    activeLeases: activeSpellbookLeases,
    nowMs: 20_000
  }).reason, 'CROSS_REPO_CANDIDATE_REJECTED');

  assert.equal(planUnifiedWorkQueue({
    config: spellbookConfig,
    shadowInput: {
      enabled: true,
      stop: false,
      capacity: 1,
      quotaVerified: true,
      tasks: [{id: 77, priority: 0, state: 'approved', dependencies: [], paths: ['src/app.ts'], githubIssue: {number: 12, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}}]
    },
    nowMs: 20_000
  }).reason, 'INVALID_TASKS');

  // 6. claimAutonomousIssueLease & claimWorkQueueLease universal mode: DUPLICATE_ISSUE_CLAIM, PATH_CONFLICT, getter safety, cross-harness denial, and same-harness CAS reclamation
  assert.equal((await claimAutonomousIssueLease(null)).reason, 'INVALID_CLAIM_OPTIONS');
  let getterInvocations = 0;
  const throwingConfigOpts = {
    refStore: spellbookStore,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/a.ts'],
      workerId: 'w',
      runId: 2999,
      leaseTtlMs: 60_000
    },
    nowMs: 20_000
  };
  Object.defineProperty(throwingConfigOpts, 'config', {
    enumerable: true,
    get() {
      getterInvocations++;
      throw new Error('config getter must never run');
    }
  });
  const proxyCandidateOpts = {
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: new Proxy({}, {
      get() {
        getterInvocations++;
        throw new Error('candidate proxy must never run');
      }
    }),
    nowMs: 20_000
  };
  assert.equal((await claimAutonomousIssueLease(throwingConfigOpts)).reason, 'INVALID_CLAIM_OPTIONS');
  assert.equal((await claimAutonomousIssueLease(proxyCandidateOpts)).reason, 'INVALID_CANDIDATE');
  assert.equal((await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: makePrCandidate({repository: spellbookRepo, repositoryId: spellbookRepoId, lane: 'src', ownedPaths: ['src/a.ts']}),
    nowMs: 20_000
  })).reason, 'INVALID_CLAIM_OPTIONS');
  assert.equal(getterInvocations, 0);
  assert.equal((await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/a.ts'],
      workerId: 'w',
      runId: 3000,
      leaseTtlMs: 60_000
    },
    githubIssue: openUnclaimedIssue,
    nowMs: 20_000
  })).reason, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED');

  assert.equal((await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 88,
      lane: 'ios',
      ownedPaths: ['ios/App.swift'],
      workerId: 'spellbook-worker-2',
      runId: 3002,
      leaseTtlMs: 60_000
    },
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    onboardingConsent: approvedConsent,
    nowMs: 20_000
  })).reason, 'DUPLICATE_ISSUE_CLAIM');

  assert.equal((await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'ios',
      ownedPaths: ['ios/App.swift'],
      workerId: 'spellbook-worker-2',
      runId: 3003,
      leaseTtlMs: 60_000
    },
    githubIssue: openUnclaimedIssue,
    onboardingConsent: approvedConsent,
    nowMs: 20_000
  })).reason, 'PATH_CONFLICT');

  assert.equal((await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'ios',
      ownedPaths: ['ios/Other.swift'],
      workerId: 'spellbook-worker-2',
      runId: 3004,
      leaseTtlMs: 60_000
    },
    githubIssue: openUnclaimedIssue,
    onboardingConsent: approvedConsent,
    nowMs: 20_000
  })).reason, 'PATH_CONFLICT');

  // Advance past 60_000ms lease expiry on issue 88 (originally claimed with copilot-sdk):
  // Different harness (copilot-cloud-agent) MUST be rejected with ISSUE_ALREADY_ASSIGNED!
  assert.equal((await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 88,
      lane: 'ios',
      ownedPaths: ['ios/App.swift'],
      workerId: 'spellbook-worker-wrong-harness',
      runId: 3005,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
    onboardingConsent: approvedConsent,
    nowMs: 80_000
  })).reason, 'ISSUE_ALREADY_ASSIGNED');

  // Same persisted harness (copilot-sdk) succeeds and fences to generation 2!
  const reclaimedCasClaim = await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 88,
      lane: 'ios',
      ownedPaths: ['ios/App.swift'],
      workerId: 'spellbook-worker-reclaim',
      runId: 3006,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-sdk',
    githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
    onboardingConsent: approvedConsent,
    nowMs: 80_000
  });
  assert.equal(reclaimedCasClaim.ok, true);
  assert.equal(reclaimedCasClaim.lease.generation, 2);

  for (const [invalidClaimOpt, expectedReason] of [
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: makePrCandidate({repository: spellbookRepo, repositoryId: spellbookRepoId, lane: 'src', ownedPaths: ['src/a.ts']}),
      githubIssue: openUnclaimedIssue,
      nowMs: 90_000
    }, 'INVALID_CLAIM_OPTIONS'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3010,
        leaseTtlMs: 60_000
      },
      harness: 'invalid-harness',
      nowMs: 90_000
    }, 'INVALID_CLAIM_OPTIONS'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3010,
        leaseTtlMs: 60_000
      },
      harness: 'copilot-sdk',
      agentLogin: 'cyrusjamula',
      nowMs: 90_000
    }, 'INVALID_CLAIM_OPTIONS'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3011,
        leaseTtlMs: 60_000
      },
      expiredBotLease: validExpiredBotLease,
      nowMs: 90_000
    }, 'INVALID_ISSUE_CLAIM_STATE'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3011,
        leaseTtlMs: 60_000
      },
      onboardingConsent: approvedConsent,
      nowMs: 90_000
    }, 'INVALID_ISSUE_CLAIM_STATE'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3012,
        leaseTtlMs: 60_000
      },
      githubIssue: {...openUnclaimedIssue, number: 999},
      nowMs: 90_000
    }, 'INVALID_ISSUE_CLAIM_STATE'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3013,
        leaseTtlMs: 60_000
      },
      githubIssue: openUnclaimedIssue,
      expiredBotLease: {bad: true},
      nowMs: 90_000
    }, 'INVALID_ISSUE_CLAIM_STATE'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3014,
        leaseTtlMs: 60_000
      },
      onboardingConsent: {...approvedConsent, userGoApproved: false},
      nowMs: 90_000
    }, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED'],
    [{
      refStore: spellbookStore,
      config: spellbookConfig,
      candidate: {
        targetType: 'issue',
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        issueNumber: 77,
        lane: 'src',
        ownedPaths: ['src/a.ts'],
        workerId: 'w',
        runId: 3015,
        leaseTtlMs: 60_000
      },
      githubIssue: {...openUnclaimedIssue, labels: ['agent-working']},
      expiredBotLease: validExpiredBotLease,
      nowMs: 90_000
    }, 'ISSUE_CLAIM_LABEL_ACTIVE']
  ]) {
    assert.equal((await claimWorkQueueLease(invalidClaimOpt)).reason, expectedReason);
  }

  // 7. Regression: approved task matching its own active issue CAS lease stays 'active' (preserving unrelated lanes AND planner path-consistency check)
  const matchingActiveIssuePlan = planUnifiedWorkQueue({
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 2}},
    repositoryId: spellbookRepoId,
    shadowInput: {
      enabled: true,
      stop: false,
      capacity: 2,
      quotaVerified: true,
      tasks: [
        {
          id: 88,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['ios/App.swift'],
          githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []}
        },
        {
          id: 77,
          priority: 1,
          state: 'approved',
          dependencies: [],
          paths: ['src/app.ts'],
          githubIssue: openUnclaimedIssue
        }
      ]
    },
    onboardingConsent: approvedConsent,
    activeLeases: activeSpellbookLeases,
    enforceUniversalClaim: true,
    nowMs: 20_000
  });
  assert.deepEqual(matchingActiveIssuePlan.readyIds, [77]);

  const mismatchedLeasePathsPlan = planUnifiedWorkQueue({
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 2}},
    repositoryId: spellbookRepoId,
    shadowInput: {
      enabled: true,
      stop: false,
      capacity: 2,
      quotaVerified: true,
      tasks: [
        {
          id: 88,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['ios/Different.swift'],
          githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []}
        }
      ]
    },
    onboardingConsent: approvedConsent,
    activeLeases: activeSpellbookLeases,
    enforceUniversalClaim: true,
    nowMs: 20_000
  });
  assert.equal(mismatchedLeasePathsPlan.reason, 'INVALID_ACTIVE_LANE');

  // 8. Regression: foreign-repository CAS entries in refStore are rejected before any CAS fencing or write
  const foreignBefore = spellbookStore.readRef();
  const foreignClaimAttempt = await claimAutonomousIssueLease({
    refStore: spellbookStore,
    config: makeConfig(),
    candidate: makeIssueCandidate({issueNumber: 42, lane: 'factory', ownedPaths: ['tools/engineering-factory/core.mjs']}),
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 42, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    onboardingConsent: {
      ...approvedConsent,
      repository: REPO,
      repositoryId: REPO_ID,
      approvedIssues: [42]
    },
    nowMs: 200_000
  });
  assert.equal(foreignClaimAttempt.reason, 'CROSS_REPO_CANDIDATE_REJECTED');
  assert.equal(spellbookStore.readRef().oid, foreignBefore.oid);

  // 9. Regression: fresh empty queue (nextGeneration: 1) advances CAS generation above validated matching expiredBotLease
  const freshQueueStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claimAutonomousIssueLease({
    refStore: freshQueueStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-fresh-reclaim',
      runId: 4000,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: botClaimedIssue,
    expiredBotLease: {...validExpiredBotLease, repositoryId: REPO_ID},
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  })).reason, 'CROSS_REPO_CANDIDATE_REJECTED');

  assert.equal((await claimAutonomousIssueLease({
    refStore: freshQueueStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-fresh-reclaim',
      runId: 4001,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: botClaimedIssue,
    expiredBotLease: {...validExpiredBotLease, generation: Number.MAX_SAFE_INTEGER - 1},
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  })).reason, 'INVALID_ISSUE_CLAIM_STATE');

  const freshReclaimRes = await claimAutonomousIssueLease({
    refStore: freshQueueStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-fresh-reclaim',
      runId: 4002,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: botClaimedIssue,
    expiredBotLease: validExpiredBotLease,
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  });
  assert.equal(freshReclaimRes.ok, true);
  assert.equal(freshReclaimRes.lease.generation, 3);
  assert.equal(freshQueueStore.readRef().state.nextGeneration, 4);

  // 10. Regression: external expiredBotLease superseded by newer persisted CAS entry (e.g. gen-1 cloud-agent -> gen-2 copilot-sdk)
  // MUST be rejected as STALE_GENERATION across evaluateGitHubIssueSignals, evaluateUniversalIssueClaim, and claimAutonomousIssueLease!
  const supersededStore = createInMemoryWorkQueueRefStore();
  const gen1Agent = await claimAutonomousIssueLease({
    refStore: supersededStore,
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxAttempts: 4}},
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-w-gen1',
      runId: 5001,
      leaseTtlMs: 10_000,
      maxExecutionMs: 30_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: openUnclaimedIssue,
    onboardingConsent: approvedConsent,
    nowMs: 1_000
  });
  assert.equal(gen1Agent.ok, true);
  assert.equal(gen1Agent.lease.generation, 1);

  const gen2Sdk = await claimAutonomousIssueLease({
    refStore: supersededStore,
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxAttempts: 4}},
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-w-gen2',
      runId: 5002,
      leaseTtlMs: 10_000,
      maxExecutionMs: 30_000
    },
    harness: 'copilot-sdk',
    githubIssue: openUnclaimedIssue,
    onboardingConsent: approvedConsent,
    nowMs: 15_000
  });
  assert.equal(gen2Sdk.ok, true);
  assert.equal(gen2Sdk.lease.generation, 2);

  const staleGen1Evidence = {
    repositoryId: spellbookRepoId,
    issueNumber: 77,
    harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]',
    generation: 1,
    expiresAtMs: 11_000
  };

  assert.equal((await claimAutonomousIssueLease({
    refStore: supersededStore,
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxAttempts: 4}},
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-w-gen3',
      runId: 5003,
      leaseTtlMs: 10_000,
      maxExecutionMs: 30_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: botClaimedIssue,
    expiredBotLease: staleGen1Evidence,
    onboardingConsent: approvedConsent,
    nowMs: 30_000
  })).reason, 'STALE_GENERATION');

  assert.equal(evaluateUniversalIssueClaim({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 3},
    githubIssue: botClaimedIssue,
    activeLeases: supersededStore.readRef().state.entries,
    harness: 'copilot-cloud-agent',
    expiredBotLease: staleGen1Evidence,
    onboardingConsent: approvedConsent,
    nowMs: 30_000
  }).reason, 'STALE_GENERATION');

  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    expiredBotLease: {...staleGen1Evidence, generation: 2},
    candidateGeneration: 3,
    nowMs: 30_000,
    expectedRepositoryId: spellbookRepoId,
    persistedOwnership: {
      repositoryId: spellbookRepoId,
      generation: 2,
      harness: 'copilot-sdk',
      agentLogin: 'copilot-swe-agent[bot]',
      expired: true,
      nonTerminal: true
    }
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');

  // Bare casEntryReclaimAuthorized boolean bypass is rejected fail-closed
  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    casEntryReclaimAuthorized: true
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');

  assert.equal(evaluateGitHubIssueSignals(botClaimedIssue, {
    harness: 'copilot-cloud-agent',
    candidateGeneration: 3,
    nowMs: 30_000,
    expectedRepositoryId: spellbookRepoId,
    persistedOwnership: {bad: true}
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');

  // Pre-stamp CAS-vs-GitHub scheduling race & PR-number vs issue-ID collision do NOT halt unrelated lanes!
  const prCollisionStore = createInMemoryWorkQueueRefStore();
  await claimWorkQueueLease({
    refStore: prCollisionStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'pull_request',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      pullNumber: 77,
      headSha: HEAD_A,
      lane: 'docs',
      ownedPaths: ['docs/guide.md'],
      workerId: 'spellbook-pr-worker',
      runId: 6001,
      leaseTtlMs: 60_000
    },
    nowMs: 10_000
  });
  await claimAutonomousIssueLease({
    refStore: prCollisionStore,
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 3}},
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 88,
      lane: 'ios',
      ownedPaths: ['ios/App.swift'],
      workerId: 'spellbook-issue-worker',
      runId: 6002,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  });

  const raceSafePlan = planUnifiedWorkQueue({
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 3}},
    repositoryId: spellbookRepoId,
    shadowInput: {
      enabled: true,
      stop: false,
      capacity: 3,
      quotaVerified: true,
      tasks: [
        // Issue #88 has an active CAS lease, but GitHub issue snapshot has NOT been stamped yet (assignees: [], labels: [])!
        {
          id: 88,
          priority: 0,
          state: 'approved',
          dependencies: [],
          paths: ['ios/App.swift'],
          githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}
        },
        // Issue #77 shares numeric ID 77 with active PR #77 in 'docs' lane -> schedules cleanly on 'src' lane!
        {
          id: 77,
          priority: 1,
          state: 'approved',
          dependencies: [],
          paths: ['src/app.ts'],
          githubIssue: openUnclaimedIssue
        }
      ]
    },
    onboardingConsent: approvedConsent,
    activeLeases: prCollisionStore.readRef().state.entries,
    enforceUniversalClaim: true,
    nowMs: 20_000
  });
  assert.deepEqual(raceSafePlan.readyIds, [77]);

  // Claim-then-stamp lifecycle: newly acquired lease succeeds for owning worker/generation and rejects competing workers!
  const postClaimStampOk = buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 88,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-issue-worker',
    lane: 'ios',
    ownedPaths: ['ios/App.swift'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    activeLeases: prCollisionStore.readRef().state.entries,
    nowMs: 20_000
  });
  assert.equal(postClaimStampOk.ok, true);
  assert.equal(postClaimStampOk.reason, 'CLAIM_STAMP_READY');

  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 88,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'competing-worker',
    lane: 'ios',
    ownedPaths: ['ios/App.swift'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    activeLeases: prCollisionStore.readRef().state.entries,
    nowMs: 20_000
  }).reason, 'DUPLICATE_ISSUE_CLAIM');

  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 88,
    actorKind: 'cloud-agent',
    harness: 'copilot-sdk',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-worker-reclaim',
    lane: 'ios',
    ownedPaths: ['ios/App.swift'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
    activeLeases: spellbookStore.readRef().state.entries,
    nowMs: 90_000
  }).reason, 'CLAIM_STAMP_READY');

  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 88,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-issue-worker',
    lane: 'ios',
    ownedPaths: ['ios/App.swift'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    activeLeases: 'invalid',
    nowMs: 20_000
  }).reason, 'INVALID_ACTIVE_LEASES');

  // 11. Regression: persisted predecessorOwnership prevents inventing expired bot ownership after a harness change
  // on an unclaimed snapshot AND prevents superseded/unpersisted expiredBotLease records in post-claim stamping!
  assert.deepEqual(supersededStore.readRef().state.entries[0].predecessorOwnership, {
    generation: 1,
    harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]',
    expiresAtMs: 11_000,
    nonTerminal: true,
    reclaimedBotClaim: false
  });
  // Unclaimed snapshot still stamps cleanly for gen2Sdk:
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-sdk',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-w-gen2',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: openUnclaimedIssue,
    activeLeases: supersededStore.readRef().state.entries,
    nowMs: 16_000
  }).reason, 'CLAIM_STAMP_READY');
  // Later bot claim signals MUST NOT be treated as reclaimable by gen2Sdk (acquired against unclaimed snapshot after harness change):
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-sdk',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-w-gen2',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: botClaimedIssue,
    activeLeases: supersededStore.readRef().state.entries,
    nowMs: 16_000
  }).reason, 'ISSUE_ALREADY_ASSIGNED');
  // Forged/mismatched expiredBotLease on gen2Sdk MUST be rejected against persisted predecessorOwnership:
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-sdk',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-w-gen2',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: botClaimedIssue,
    expiredBotLease: {...staleGen1Evidence, harness: 'copilot-sdk'},
    activeLeases: supersededStore.readRef().state.entries,
    nowMs: 16_000
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');
  // Fresh Attempt-1 lease (no predecessorOwnership) rejects caller-injected expiredBotLease AND clock skew:
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 88,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-issue-worker',
    lane: 'ios',
    ownedPaths: ['ios/App.swift'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: {number: 88, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
    expiredBotLease: {...validExpiredBotLease, issueNumber: 88, generation: 1, expiresAtMs: 5_000},
    activeLeases: prCollisionStore.readRef().state.entries,
    nowMs: 20_000
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 88,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-issue-worker',
    lane: 'ios',
    ownedPaths: ['ios/App.swift'],
    leaseGeneration: 2,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    activeLeases: prCollisionStore.readRef().state.entries,
    nowMs: 9_999
  }).reason, 'CLOCK_SKEW_REJECTED');

  // Fresh-queue reclaim (freshQueueStore) persists validated predecessorOwnership and enforces it in both stamp branches:
  assert.deepEqual(freshQueueStore.readRef().state.entries[0].predecessorOwnership, {
    generation: 2,
    harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]',
    expiresAtMs: 10_000,
    nonTerminal: true,
    reclaimedBotClaim: true
  });
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-fresh-reclaim',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 3,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: botClaimedIssue,
    activeLeases: freshQueueStore.readRef().state.entries,
    nowMs: 10_000
  }).reason, 'CLAIM_STAMP_READY');
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-fresh-reclaim',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 3,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: botClaimedIssue,
    expiredBotLease: validExpiredBotLease,
    activeLeases: freshQueueStore.readRef().state.entries,
    nowMs: 10_000
  }).reason, 'CLAIM_STAMP_READY');
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-fresh-reclaim',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 3,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: botClaimedIssue,
    expiredBotLease: {...validExpiredBotLease, generation: 1},
    activeLeases: freshQueueStore.readRef().state.entries,
    nowMs: 10_000
  }).reason, 'STALE_GENERATION');
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'cloud-agent',
    harness: 'copilot-cloud-agent',
    assignee: 'copilot-swe-agent[bot]',
    workerId: 'spellbook-fresh-reclaim',
    lane: 'src',
    ownedPaths: ['src/index.ts'],
    leaseGeneration: 3,
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: botClaimedIssue,
    expiredBotLease: {...validExpiredBotLease, expiresAtMs: 9_000},
    activeLeases: freshQueueStore.readRef().state.entries,
    nowMs: 10_000
  }).reason, 'INVALID_ISSUE_CLAIM_STATE');

  // Unclaimed fresh-queue claim rejects extraneous/mismatched expiredBotLease and forged predecessorOwnership entries:
  const emptyUnclaimedStore = createInMemoryWorkQueueRefStore();
  assert.equal((await claimAutonomousIssueLease({
    refStore: emptyUnclaimedStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-unclaimed-with-expired',
      runId: 7001,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: openUnclaimedIssue,
    expiredBotLease: validExpiredBotLease,
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  })).reason, 'INVALID_ISSUE_CLAIM_STATE');
  assert.equal((await claimAutonomousIssueLease({
    refStore: emptyUnclaimedStore,
    config: spellbookConfig,
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      workerId: 'spellbook-wrong-issue-expired',
      runId: 7002,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: botClaimedIssue,
    expiredBotLease: {...validExpiredBotLease, issueNumber: 88},
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  })).reason, 'INVALID_ISSUE_CLAIM_STATE');

  const validReclaimEntry = freshQueueStore.readRef().state.entries[0];
  for (const badPredecessor of [
    null,
    {...validReclaimEntry.predecessorOwnership, generation: 3},
    {...validReclaimEntry.predecessorOwnership, harness: null, reclaimedBotClaim: false},
    {...validReclaimEntry.predecessorOwnership, harness: 'copilot-sdk'},
    {...validReclaimEntry.predecessorOwnership, expiresAtMs: 10_001}
  ]) {
    assert.equal(
      buildIssueClaimStampPayload({
        repository: spellbookRepo,
        repositoryId: spellbookRepoId,
        approvedRepositoryId: spellbookRepoId,
        issueNumber: 77,
        actorKind: 'cloud-agent',
        harness: 'copilot-cloud-agent',
        assignee: 'copilot-swe-agent[bot]',
        workerId: 'spellbook-fresh-reclaim',
        lane: 'src',
        ownedPaths: ['src/index.ts'],
        leaseGeneration: 3,
        stop: false,
        onboardingConsent: approvedConsent,
        githubIssue: botClaimedIssue,
        activeLeases: [{...validReclaimEntry, predecessorOwnership: badPredecessor}],
        nowMs: 10_000
      }).reason,
      'INVALID_ACTIVE_LEASES'
    );
  }

  // Local/human pre-CAS stamp checks activeLeases for PATH_CONFLICT and terminal issue statuses!
  assert.equal(buildIssueClaimStampPayload({
    repository: spellbookRepo,
    repositoryId: spellbookRepoId,
    approvedRepositoryId: spellbookRepoId,
    issueNumber: 77,
    actorKind: 'local-session',
    assignee: 'cyrusjamula',
    lane: 'ios',
    ownedPaths: ['ios/Other.swift'],
    stop: false,
    onboardingConsent: approvedConsent,
    githubIssue: openUnclaimedIssue,
    activeLeases: prCollisionStore.readRef().state.entries,
    nowMs: 20_000
  }).reason, 'PATH_CONFLICT');
  for (const [terminalStatus, expectedCode] of [
    ['completed', 'WORK_ALREADY_COMPLETED'],
    ['cancelled', 'WORK_CANCELLED'],
    ['exhausted', 'RETRY_CEILING_EXHAUSTED']
  ]) {
    const terminalEntry = {
      ...prCollisionStore.readRef().state.entries[1],
      workId: '3030:issue:77',
      issueNumber: 77,
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      status: terminalStatus,
      leaseExpiresAtMs: 10_000
    };
    assert.equal(evaluateUniversalIssueClaim({
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      candidate: {issueNumber: 77, lane: 'src', ownedPaths: ['src/index.ts'], generation: 5},
      githubIssue: openUnclaimedIssue,
      activeLeases: [terminalEntry],
      onboardingConsent: approvedConsent,
      nowMs: 20_000
    }).reason, expectedCode);
      assert.equal(buildIssueClaimStampPayload({
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      issueNumber: 77,
      actorKind: 'local-session',
      assignee: 'cyrusjamula',
      lane: 'src',
      ownedPaths: ['src/index.ts'],
      stop: false,
      onboardingConsent: approvedConsent,
      githubIssue: openUnclaimedIssue,
      activeLeases: [terminalEntry],
      nowMs: 20_000
    }).reason, expectedCode);
  }

  // Order-independent [prLease(88), issueLease(88)] reservation IDs when #88 is NOT in shadow.tasks!
  const pr88AndIssue88Store = createInMemoryWorkQueueRefStore();
  await claimWorkQueueLease({
    refStore: pr88AndIssue88Store,
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 3}},
    candidate: {
      targetType: 'pull_request',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      pullNumber: 88,
      headSha: HEAD_A,
      lane: 'docs',
      ownedPaths: ['docs/guide.md'],
      workerId: 'spellbook-pr88-worker',
      runId: 8001,
      leaseTtlMs: 60_000
    },
    nowMs: 10_000
  });
  await claimAutonomousIssueLease({
    refStore: pr88AndIssue88Store,
    config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 3}},
    candidate: {
      targetType: 'issue',
      repository: spellbookRepo,
      repositoryId: spellbookRepoId,
      issueNumber: 88,
      lane: 'ios',
      ownedPaths: ['ios/App.swift'],
      workerId: 'spellbook-issue88-worker',
      runId: 8002,
      leaseTtlMs: 60_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 88, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    onboardingConsent: approvedConsent,
    nowMs: 10_000
  });
  const forwardLeases = pr88AndIssue88Store.readRef().state.entries;
  const reversedLeases = [...forwardLeases].reverse();
  for (const leaseOrder of [forwardLeases, reversedLeases]) {
    const orderIndependentPlan = planUnifiedWorkQueue({
      config: {...spellbookConfig, limits: {...spellbookConfig.limits, maxConcurrentLanes: 3}},
      repositoryId: spellbookRepoId,
      shadowInput: {
        enabled: true,
        stop: false,
        capacity: 3,
        quotaVerified: true,
        tasks: [
          {
            id: 77,
            priority: 0,
            state: 'approved',
            dependencies: [],
            paths: ['src/app.ts'],
            githubIssue: openUnclaimedIssue
          }
        ]
      },
      onboardingConsent: approvedConsent,
      activeLeases: leaseOrder,
      enforceUniversalClaim: true,
      nowMs: 20_000
    });
    assert.deepEqual(orderIndependentPlan.readyIds, [77]);
  }
});


