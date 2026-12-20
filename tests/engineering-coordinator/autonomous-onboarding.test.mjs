import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseDocument} from 'yaml';
import {
  AUTONOMOUS_ONBOARDING_CONTRACT_VERSION,
  AUTONOMOUS_ONBOARDING_STATE_MACHINE,
  GHAW_ONBOARDING_WORKFLOW_CONTRACT,
  REQUIRED_STAGE1_COMPONENTS,
  STAGE1_ISSUE_TEMPLATE_PATH,
  evaluateGhAwPreInferenceAdmission,
  evaluateAutonomousStage0,
  evaluateAutonomousStage2Go,
  planAutonomousStage1Wiring,
  reconcileIssueAudits,
  verifyGhAwOnboardingContract
} from '../../tools/engineering-coordinator/autonomous-onboarding.mjs';
import {
  ONBOARDING_STACK_PROFILES,
  PREVIOUS_REUSABLE_WORKFLOW_PIN_SHA,
  PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA
} from '../../tools/engineering-factory/consumer-onboarding.mjs';
import {
  computeBodySha256,
  computeFrontmatterSha256,
  PINNED_GHAW_ONBOARDING_RELEASE,
  verifyGhAwWorkflowLock
} from '../../tools/engineering-factory/gh-aw-lock-verifier.mjs';

const HEAD = 'a'.repeat(40);
const NOW = 1_800_000_000_000;
const REPOSITORY = 'synthetic/autonomous-consumer';
const REPOSITORY_ID = 907_001;
const READY_BODY = `## Entry Criteria
- Metadata inventory is complete

## Exit Criteria
- Reviewed disabled-at-rest wiring exists

## What Success Looks Like
- Zero unauthorized mutations and zero incremental spend
`;

function stage0Fixture(profileName = 'baseline-95-90', overrides = {}) {
  const profile = ONBOARDING_STACK_PROFILES[profileName];
  const checks = profile.checks.map(item => ({...item}));
  const reviewers = [...profile.reviewers];
  const discoveredRepository = {
    defaultBranch: profile.defaultBranch,
    mergeMethod: profile.mergeMethod,
    checks,
    reviewers,
    owners: profile.owners.map(item => ({...item})),
    coverage: {...profile.coverage},
    maxConcurrency: profile.maxActive,
    existingFiles: []
  };
  const fixture = {
    schemaVersion: AUTONOMOUS_ONBOARDING_CONTRACT_VERSION,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    nowMs: NOW,
    maxAgeMs: 300_000,
    discovery: {
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      headSha: HEAD,
      observedAtMs: NOW - 1_000,
      pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
      stackProfile: profileName,
      mode: 'existing-repository',
      discoveredRepository,
      optInComponents: [
        ...REQUIRED_STAGE1_COMPONENTS,
        'copilot-setup-steps'
      ],
      includeDependabot: true
    },
    evidence: {
      repository: {
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        defaultBranch: profile.defaultBranch,
        headSha: HEAD,
        ownerAuthorized: true,
        inventoryComplete: true,
        observedAtMs: NOW - 1_000
      },
      ruleset: {
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        defaultBranch: profile.defaultBranch,
        inventoryComplete: true,
        requiredChecks: checks.map(item => ({...item})),
        reviewers: [...reviewers],
        formalApprovedReview: true,
        strictUpToDate: true,
        squashMergeQueue: true,
        observedAtMs: NOW - 900
      },
      issues: {
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        inventoryComplete: true,
        milestones: [{
          number: 41,
          title: 'Autonomous onboarding',
          state: 'open',
          description: READY_BODY,
          openIssues: 1,
          closedIssues: 0
        }],
        issues: [{
          number: 42,
          title: 'Wire a disabled consumer',
          state: 'open',
          milestoneNumber: 41,
          body: READY_BODY
        }],
        observedAtMs: NOW - 800
      },
      coverage: {
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        headSha: HEAD,
        expectedComponents: ['consumer-app'],
        coverageReports: [{
          component: 'consumer-app',
          head: HEAD,
          lines: profile.coverage.line,
          lineTotal: 100,
          branches: profile.coverage.branch,
          branchTotal: 100
        }],
        overall: {
          repository: REPOSITORY,
          repositoryId: REPOSITORY_ID,
          headSha: HEAD,
          lines: profile.coverage.line,
          lineTotal: 100,
          branches: profile.coverage.branch,
          branchTotal: 100
        },
        observedAtMs: NOW - 700
      },
      budget: {
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        headSha: HEAD,
        billedAccountScope: 'consumer-repo-owner-account',
        perProductAttribution: {
          actionsComputeAndStorageRepoAttributed: true,
          copilotAndAiCreditsRepoAttributedByPlatform: false
        },
        billingAttribution: {
          actionsCompute: {
            attributionScope: 'repository',
            billedEntityScope: 'caller-owner-account'
          },
          artifactStorage: {
            attributionScope: 'repository',
            billedEntityScope: 'caller-owner-account-pooled'
          },
          cloudSandbox: {
            attributionScope: 'repository',
            sandboxSeconds: 0
          },
          aiCredits: {
            attributionScope: 'repository',
            aiCreditsUsed: 0,
            incrementalBilledUsdCents: 0
          },
          accountHardStopStatus: 'verified-enforced'
        },
        hardStopReceipt: {
          receiptId: 'synthetic-stage0-hard-stop',
          provider: 'github-actions',
          includedOnly: true,
          overageDisabled: true,
          hardStopEnforced: true,
          paidUsageMicros: 0,
          billedAccountScope: 'consumer-repo-owner-account',
          coveredProductScopes: [
            'actions-compute',
            'artifact-storage',
            'cloud-sandbox',
            'ai-credits'
          ],
          observedMs: NOW - 600
        },
        includedOnly: true,
        overageDisabled: true,
        authorityVerified: true,
        hardStopEnforced: true,
        incrementalUsdCents: 0,
        maxAiCredits: 100,
        maxDailyAiCredits: 1_000,
        observedAtMs: NOW - 600
      },
      privacy: {
        repositoryId: REPOSITORY_ID,
        metadataOnly: true,
        privateDataExported: false,
        externalTelemetryEnabled: false,
        untrustedInputIsolated: true,
        observedAtMs: NOW - 500
      }
    }
  };
  for (const [path, value] of Object.entries(overrides)) {
    const pieces = path.split('.');
    let cursor = fixture;
    for (const piece of pieces.slice(0, -1)) cursor = cursor[piece];
    cursor[pieces.at(-1)] = value;
  }
  return fixture;
}

function readyStage0(profile = 'baseline-95-90') {
  return evaluateAutonomousStage0(stage0Fixture(profile));
}

function stage1Input(stage0, extra = {}) {
  return {
    stage0,
    evaluationNowMs: NOW,
    ...extra
  };
}

function readyStage1(profile = 'baseline-95-90') {
  return planAutonomousStage1Wiring(stage1Input(readyStage0(profile)));
}

function stage2Fixture() {
  return {
    stage1: readyStage1(),
    goApproval: {
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      executionRepository: REPOSITORY,
      billedAccountScope: 'consumer-repo-owner-account',
      perProductAttribution: {
        actionsComputeAndStorageRepoAttributed: true,
        copilotAndAiCreditsRepoAttributedByPlatform: false
      },
      targetStage: 'live-autonomous-delivery',
      approvalChannel: 'github-reviewed-pr',
      approvalCommitSha: HEAD,
      stage1ShadowPrMerged: true,
      prioritizedPlanAgreed: true,
      m01AutonomousAccepted: true,
      ownerRepoScopedAuthorization: true,
      zeroDollarOverageHardStopVerified: true,
      killSwitchActive: false
    },
    evidence: {
      synthetic: false,
      durable: true,
      offline: true,
      explicitOwnerAuthorization: true,
      approverType: 'human-owner',
      rulesetHardened: true,
      independentApprovedReview: true,
      squashMergeQueueVerified: true,
      repoScopedCredentialsVerified: true
    }
  };
}

test('Stage 0 deterministically evaluates metadata, readiness, zero spend, and privacy', () => {
  for (const profile of ['baseline-95-90', 'ios-webkit-97-90']) {
    const result = evaluateAutonomousStage0(stage0Fixture(profile));
    assert.equal(result.valid, true, result.reason);
    assert.equal(result.ready, true);
    assert.equal(result.reason, 'AUTONOMOUS_STAGE0_READY');
    assert.equal(result.readOnly, true);
    assert.equal(result.offline, true);
    assert.equal(result.mutatesGitHub, false);
    assert.equal(result.incrementalSpendUsd, 0);
    assert.ok(result.readinessReport.budget.maxAiCredits > 0);
    assert.ok(result.readinessReport.budget.maxDailyAiCredits >=
      result.readinessReport.budget.maxAiCredits);
    assert.equal(result.readinessReport.openIssuesAudited, 1);
    assert.equal(result.readinessReport.openMilestonesAudited, 1);
    assert.deepEqual(result.transition, {
      from: AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage0.stage,
      to: AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage0.nextStage,
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      ownerAuthorizationRequired: true,
      ownerAuthorized: true,
      liveActivation: false
    });
    assert.deepEqual(result.collectionTiming, {
      deadlineMs: 300_000,
      observedEvidenceWindowMs: 1_000,
      evidenceWithinDeadline: true,
      wallClockDurationMs: null,
      accepted: false,
      reason: 'LIVE_HOSTED_COLLECTION_TIMING_REQUIRED'
    });
    assert.equal(result.discoveryPlan.policy.mode, 'disabled');
    assert.equal(result.discoveryPlan.policy.killSwitch, true);
    assert.equal(Object.isFrozen(result.evaluationInput), true);
    assert.equal(Object.isFrozen(result.evaluationInput.discovery.optInComponents), true);
    assert.equal(Object.isFrozen(result.acceptedSnapshot.discoveryPlan.policy.checks[0]), true);
  }
});

test('Stage 0 canonical snapshot preserves completed shared acyclic objects', () => {
  const fixture = stage0Fixture();
  fixture.evidence.ruleset.requiredChecks = fixture.discovery.discoveredRepository.checks;
  const result = evaluateAutonomousStage0(fixture);
  assert.equal(result.valid, true);
  assert.equal(
    result.evaluationInput.evidence.ruleset.requiredChecks,
    result.evaluationInput.discovery.discoveredRepository.checks
  );
});

test('Stage 0 fails closed on cyclic or over-depth snapshot graphs', () => {
  const cyclic = stage0Fixture();
  cyclic.discovery.discoveredRepository.checks[0].cycle =
    cyclic.discovery.discoveredRepository.checks;
  assert.equal(evaluateAutonomousStage0(cyclic).reason, 'AUTONOMOUS_STAGE0_INPUT_INVALID');

  const deep = stage0Fixture();
  let cursor = deep.discovery.discoveredRepository.owners[0];
  for (let index = 0; index < 20; index += 1) {
    cursor.next = {};
    cursor = cursor.next;
  }
  assert.equal(evaluateAutonomousStage0(deep).reason, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
});

test('Stage 0 rejects malformed, proxy, getter, and stale evidence at the boundary', () => {
  assert.equal(evaluateAutonomousStage0(null).reason, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  const proxy = new Proxy({}, {getPrototypeOf() { throw new Error('trap'); }});
  assert.equal(evaluateAutonomousStage0(proxy).reason, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  const getter = {};
  Object.defineProperty(getter, 'schemaVersion', {
    enumerable: true,
    get() { throw new Error('getter'); }
  });
  assert.equal(evaluateAutonomousStage0(getter).reason, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  const cyclic = stage0Fixture();
  cyclic.discovery.cycle = cyclic.discovery;
  assert.equal(evaluateAutonomousStage0(cyclic).reason, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {
      'evidence.budget.observedAtMs': NOW - 300_001
    })).reason,
    'STALE_ONBOARDING_EVIDENCE'
  );
  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {maxAgeMs: 300_001})).reason,
    'AUTONOMOUS_STAGE0_INPUT_INVALID'
  );
  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {
      'evidence.budget.incrementalUsdCents': -1
    })).reason,
    'AUTONOMOUS_STAGE0_INPUT_INVALID'
  );
  const greenfield = stage0Fixture();
  delete greenfield.discovery.mode;
  delete greenfield.discovery.discoveredRepository;
  greenfield.discovery.existingFiles = [];
  assert.equal(evaluateAutonomousStage0(greenfield).reason, 'DISCOVERED_REPOSITORY_REQUIRED');
});

test('Stage 0 rejects content-bearing existing-file inventories at the boundary', () => {
  for (const [path, inventory] of [
    ['discovery.discoveredRepository.existingFiles', [{path: 'README.md', content: 'private'}]],
    ['discovery.existingFiles', [{path: 'README.md', content: 'private'}]]
  ]) {
    const fixture = stage0Fixture();
    if (path === 'discovery.existingFiles') {
      delete fixture.discovery.mode;
      delete fixture.discovery.discoveredRepository;
    }
    fixture.discovery[path.split('.').at(-1)] =
      path === 'discovery.existingFiles' ? inventory : fixture.discovery.discoveredRepository.existingFiles;
    if (path.includes('discoveredRepository')) {
      fixture.discovery.discoveredRepository.existingFiles = inventory;
    }
    assert.equal(evaluateAutonomousStage0(fixture).reason,
      path === 'discovery.existingFiles' ? 'EXISTING_FILES_INVALID' : 'DISCOVERED_REPOSITORY_INVALID',
      path);
  }
});

test('Stage 0 safely denies malformed discovery repository identity without invoking hooks', () => {
  let hookCalls = 0;
  const malformedValues = [
    ['repository', undefined, 'DISCOVERY_REPOSITORY_INVALID'],
    ['repositoryId', undefined, 'DISCOVERY_REPOSITORY_ID_INVALID'],
    ['repository', new Proxy({}, {
      get() {
        hookCalls += 1;
        throw new Error('trap');
      }
    }), 'DISCOVERY_REPOSITORY_INVALID'],
    ['repositoryId', new Proxy({}, {
      get() {
        hookCalls += 1;
        throw new Error('trap');
      }
    }), 'DISCOVERY_REPOSITORY_ID_INVALID']
  ];
  for (const [field, value, reason] of malformedValues) {
    const fixture = stage0Fixture();
    if (value === undefined) delete fixture.discovery[field];
    else fixture.discovery[field] = value;
    assert.equal(evaluateAutonomousStage0(fixture).reason, reason);
  }
  for (const field of ['repository', 'repositoryId']) {
    const fixture = stage0Fixture();
    Object.defineProperty(fixture.discovery, field, {
      enumerable: true,
      get() {
        hookCalls += 1;
        throw new Error('getter');
      }
    });
    assert.equal(evaluateAutonomousStage0(fixture).reason, 'AUTONOMOUS_STAGE0_INPUT_INVALID');
  }
  assert.equal(hookCalls, 0);
});

test('Stage 0 rejects non-primitive policy scalars before coercion or comparison', () => {
  let hookCalls = 0;
  for (const field of ['line', 'branch', 'maxActive']) {
    const fixture = stage0Fixture();
    const value = {
      valueOf() {
        hookCalls += 1;
        throw new Error('coercion');
      }
    };
    if (field === 'maxActive') {
      fixture.discovery.discoveredRepository.maxConcurrency = value;
    } else {
      fixture.discovery.discoveredRepository.coverage[field] = value;
    }
    assert.equal(
      evaluateAutonomousStage0(fixture).reason,
      'AUTONOMOUS_STAGE0_INPUT_INVALID',
      field
    );
  }
  assert.equal(hookCalls, 0);
});

test('Stage 0 rejects repository identity, inventory, and branch evidence mismatches', () => {
  const cases = [
    ['evidence.repository.repository', 'synthetic/other', 'REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.repository.repositoryId', REPOSITORY_ID + 1, 'REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.repository.ownerAuthorized', false, 'ONBOARDING_OWNER_AUTHORIZATION_REQUIRED'],
    ['evidence.repository.inventoryComplete', false, 'DISCOVERY_INVENTORY_INCOMPLETE'],
    ['evidence.ruleset.inventoryComplete', false, 'DISCOVERY_INVENTORY_INCOMPLETE'],
    ['evidence.issues.inventoryComplete', false, 'DISCOVERY_INVENTORY_INCOMPLETE'],
    ['evidence.ruleset.defaultBranch', 'trunk', 'RULESET_BRANCH_MISMATCH']
  ];
  for (const [path, value, reason] of cases) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: value})).reason,
      reason,
      path
    );
  }
});

test('Stage 0 binds ruleset and issue inventory evidence to the same repository', () => {
  for (const [path, value, reason] of [
    ['evidence.ruleset.repository', 'synthetic/other', 'RULESET_REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.ruleset.repositoryId', REPOSITORY_ID + 1, 'RULESET_REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.issues.repository', 'synthetic/other', 'ISSUE_INVENTORY_REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.issues.repositoryId', REPOSITORY_ID + 1, 'ISSUE_INVENTORY_REPOSITORY_EVIDENCE_MISMATCH']
  ]) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: value})).reason,
      reason,
      path
    );
  }
});

test('Stage 0 binds coverage and budget evidence to the verified repository identity', () => {
  for (const [path, value, reason] of [
    ['evidence.coverage.repository', 'synthetic/other', 'COVERAGE_REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.coverage.repositoryId', REPOSITORY_ID + 1, 'COVERAGE_REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.budget.repository', 'synthetic/other', 'BUDGET_REPOSITORY_EVIDENCE_MISMATCH'],
    ['evidence.budget.repositoryId', REPOSITORY_ID + 1, 'BUDGET_REPOSITORY_EVIDENCE_MISMATCH']
  ]) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: value})).reason,
      reason,
      path
    );
  }
});

test('Stage 0 binds discovered default branch to verified repository and ruleset evidence', () => {
  const cases = [
    [
      stage0Fixture('baseline-95-90', {
        'discovery.discoveredRepository.defaultBranch': 'trunk'
      }),
      'discovery branch'
    ],
    [
      stage0Fixture('baseline-95-90', {
        'evidence.repository.defaultBranch': 'trunk',
        'evidence.ruleset.defaultBranch': 'trunk'
      }),
      'verified branch'
    ]
  ];
  for (const [fixture, label] of cases) {
    assert.equal(
      evaluateAutonomousStage0(fixture).reason,
      'DISCOVERY_BRANCH_MISMATCH',
      label
    );
  }
});

test('Stage 0 requires the planned branch and Squash Merge Queue method to agree', () => {
  const branchMismatch = stage0Fixture();
  branchMismatch.discovery.discoveredRepository.defaultBranch = 'release';
  branchMismatch.evidence.repository.defaultBranch = 'release';
  branchMismatch.evidence.ruleset.defaultBranch = 'release';
  const accepted = evaluateAutonomousStage0(branchMismatch);
  assert.equal(accepted.valid, true);
  assert.equal(accepted.discoveryPlan.policy.defaultBranch, 'release');

  const mergeConflict = stage0Fixture();
  mergeConflict.discovery.discoveredRepository.mergeMethod = 'merge';
  assert.equal(
    evaluateAutonomousStage0(mergeConflict).reason,
    'SQUASH_MERGE_QUEUE_METHOD_MISMATCH'
  );
});

test('Stage 0 binds fresh exact-head discovery and zero-overwrite inventory observations', () => {
  const cases = [
    [
      fixture => { delete fixture.discovery.headSha; },
      'DISCOVERY_HEAD_INVALID'
    ],
    [
      fixture => { delete fixture.discovery.observedAtMs; },
      'DISCOVERY_OBSERVED_AT_INVALID'
    ],
    [
      fixture => { fixture.discovery.headSha = 'b'.repeat(40); },
      'DISCOVERY_HEAD_MISMATCH'
    ],
    [
      fixture => { fixture.discovery.observedAtMs = NOW - 300_001; },
      'STALE_ONBOARDING_EVIDENCE'
    ],
    [
      fixture => {
        fixture.discovery.observedAtMs = NOW - 2_000;
        fixture.evidence.repository.observedAtMs = NOW - 1_000;
      },
      'DISCOVERY_INVENTORY_STALE'
    ]
  ];
  for (const [mutate, reason] of cases) {
    const fixture = stage0Fixture();
    mutate(fixture);
    assert.equal(evaluateAutonomousStage0(fixture).reason, reason);
  }
});

test('Stage 0 compares every valid discovered branch length and rejects empty required checks', () => {
  const longBranch = `release/${'a'.repeat(112)}`;
  assert.equal(longBranch.length, 120);
  const mismatchedLongBranch = stage0Fixture();
  mismatchedLongBranch.discovery.discoveredRepository.defaultBranch = longBranch;
  assert.equal(
    evaluateAutonomousStage0(mismatchedLongBranch).reason,
    'DISCOVERY_BRANCH_MISMATCH'
  );

  const verifiedLongBranch = stage0Fixture();
  verifiedLongBranch.discovery.discoveredRepository.defaultBranch = longBranch;
  verifiedLongBranch.evidence.repository.defaultBranch = longBranch;
  verifiedLongBranch.evidence.ruleset.defaultBranch = longBranch;
  assert.equal(
    evaluateAutonomousStage0(verifiedLongBranch).valid,
    true
  );

  const tooLong = stage0Fixture();
  tooLong.discovery.discoveredRepository.defaultBranch = `${longBranch}a`;
  assert.equal(
    evaluateAutonomousStage0(tooLong).reason,
    'DISCOVERED_REPOSITORY_INVALID'
  );

  for (const invalidBranch of [
    'HEAD',
    'release/.hidden',
    'release/trailing.',
    'release/config.lock',
    'release/bad@{name}',
    'release/bad~name',
    'release/bad^name',
    'release/bad:name',
    'release/bad?name',
    'release/bad*name',
    'release/bad[name]',
    'release/bad\\name'
  ]) {
    const invalid = stage0Fixture();
    invalid.discovery.discoveredRepository.defaultBranch = invalidBranch;
    assert.equal(
      evaluateAutonomousStage0(invalid).reason,
      'DISCOVERED_REPOSITORY_INVALID',
      invalidBranch
    );
  }

  const emptyChecks = stage0Fixture();
  emptyChecks.evidence.ruleset.requiredChecks = [];
  assert.equal(
    evaluateAutonomousStage0(emptyChecks).reason,
    'AUTONOMOUS_STAGE0_INPUT_INVALID'
  );
});

test('Stage 0 requires hardened rules, exact-head coverage, and a verified zero-dollar budget', () => {
  for (const path of [
    'evidence.ruleset.formalApprovedReview',
    'evidence.ruleset.strictUpToDate',
    'evidence.ruleset.squashMergeQueue'
  ]) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: false})).reason,
      'RULESET_HARDENING_REQUIRED'
    );
  }
  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {
      'evidence.coverage.headSha': 'b'.repeat(40)
    })).reason,
    'STALE_ONBOARDING_EVIDENCE'
  );
  for (const [path, value] of [
    ['evidence.budget.includedOnly', false],
    ['evidence.budget.overageDisabled', false],
    ['evidence.budget.authorityVerified', false],
    ['evidence.budget.hardStopEnforced', false],
    ['evidence.budget.incrementalUsdCents', 1]
  ]) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: value})).reason,
      'ZERO_DOLLAR_BUDGET_REQUIRED'
    );
  }
});

test('Stage 0 treats bounded positive gh-aw caps as soft caps, not zero-spend proof', () => {
  const fixture = stage0Fixture();
  fixture.evidence.budget.maxAiCredits = 250;
  fixture.evidence.budget.maxDailyAiCredits = 500;
  assert.equal(evaluateAutonomousStage0(fixture).valid, true);

  for (const [maxAiCredits, maxDailyAiCredits] of [
    [0, 100],
    [100, 0],
    [500, 100],
    [1_000_000_001, 1_000_000_001]
  ]) {
    const invalid = stage0Fixture();
    invalid.evidence.budget.maxAiCredits = maxAiCredits;
    invalid.evidence.budget.maxDailyAiCredits = maxDailyAiCredits;
    assert.equal(
      evaluateAutonomousStage0(invalid).reason,
      'AUTONOMOUS_STAGE0_INPUT_INVALID'
    );
  }

  const noHardStop = stage0Fixture();
  noHardStop.evidence.budget.hardStopReceipt.hardStopEnforced = false;
  assert.equal(
    evaluateAutonomousStage0(noHardStop).reason,
    'HARD_STOP_UNVERIFIED'
  );
});

test('Stage 0 requires trusted account attribution and account-level zero-overage proof', () => {
  const cases = [
    ['evidence.budget.billedAccountScope', 'other-account', 'BUDGET_ACCOUNT_EVIDENCE_MISMATCH'],
    [
      'evidence.budget.perProductAttribution.actionsComputeAndStorageRepoAttributed',
      false,
      'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED'
    ],
    [
      'evidence.budget.perProductAttribution.copilotAndAiCreditsRepoAttributedByPlatform',
      true,
      'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED'
    ],
    [
      'evidence.budget.billingAttribution.actionsCompute.attributionScope',
      'unverified',
      'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED'
    ],
    [
      'evidence.budget.billingAttribution.artifactStorage.billedEntityScope',
      'unknown',
      'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED'
    ],
    [
      'evidence.budget.billingAttribution.cloudSandbox.sandboxSeconds',
      null,
      'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED'
    ],
    [
      'evidence.budget.billingAttribution.aiCredits.aiCreditsUsed',
      null,
      'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED'
    ],
    [
      'evidence.budget.billingAttribution.accountHardStopStatus',
      'unknown',
      'BUDGET_ATTRIBUTION_EVIDENCE_UNVERIFIED'
    ],
    [
      'evidence.budget.billingAttribution.aiCredits.incrementalBilledUsdCents',
      1,
      'ZERO_DOLLAR_BUDGET_REQUIRED'
    ],
    ['evidence.budget.hardStopReceipt.paidUsageMicros', 1, 'PAID_USAGE_NONZERO']
  ];
  for (const [path, value, reason] of cases) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: value})).reason,
      reason,
      path
    );
  }
  const includedUsage = stage0Fixture();
  includedUsage.evidence.budget.billingAttribution.cloudSandbox.sandboxSeconds = 120;
  includedUsage.evidence.budget.billingAttribution.aiCredits.aiCreditsUsed = 15;
  assert.equal(evaluateAutonomousStage0(includedUsage).valid, true);
});

test('Stage 0 binds hard-stop receipts to the billed account and all covered products', () => {
  const accountMismatch = stage0Fixture();
  accountMismatch.evidence.budget.hardStopReceipt.billedAccountScope = 'other-account';
  assert.equal(
    evaluateAutonomousStage0(accountMismatch).reason,
    'HARD_STOP_ACCOUNT_SCOPE_MISMATCH'
  );

  const missingScope = stage0Fixture();
  missingScope.evidence.budget.hardStopReceipt.coveredProductScopes.pop();
  assert.equal(
    evaluateAutonomousStage0(missingScope).reason,
    'HARD_STOP_PRODUCT_SCOPE_MISMATCH'
  );

  const malformedScopes = stage0Fixture();
  delete malformedScopes.evidence.budget.hardStopReceipt.coveredProductScopes;
  assert.equal(
    evaluateAutonomousStage0(malformedScopes).reason,
    'AUTONOMOUS_STAGE0_INPUT_INVALID'
  );
});

test('Stage 0 rejects weak privacy boundaries and stale issue audit records', () => {
  for (const [path, value] of [
    ['evidence.privacy.metadataOnly', false],
    ['evidence.privacy.privateDataExported', true],
    ['evidence.privacy.externalTelemetryEnabled', true],
    ['evidence.privacy.untrustedInputIsolated', false]
  ]) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: value})).reason,
      'PRIVACY_ISOLATION_REQUIRED'
    );
  }
  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {
      'evidence.issues.observedAtMs': NOW - 300_001
    })).reason,
    'STALE_ONBOARDING_EVIDENCE'
  );
});

test('Stage 0 reuses both onboarding and issue-readiness audits and rejects gaps', () => {
  const missingCriteria = stage0Fixture();
  missingCriteria.evidence.issues.issues[0].body = '## Entry Criteria\n- only one section';
  const issueGap = evaluateAutonomousStage0(missingCriteria);
  assert.equal(issueGap.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND');
  assert.equal(issueGap.issueMilestoneAudit.valid, true);
  assert.equal(issueGap.repositoryIssueReadiness.valid, true);
  assert.ok(issueGap.repositoryIssueReadiness.results[0].reasons.includes('MISSING_EXIT_CRITERIA'));

  const invalidAudit = stage0Fixture();
  invalidAudit.evidence.issues.issues.push({...invalidAudit.evidence.issues.issues[0]});
  assert.equal(evaluateAutonomousStage0(invalidAudit).reason, 'ISSUE_MILESTONE_AUDIT_INVALID');

  const unsupportedIssueMetadata = stage0Fixture();
  unsupportedIssueMetadata.evidence.issues.issues[0].privateNotes = 'not accepted metadata';
  assert.equal(
    evaluateAutonomousStage0(unsupportedIssueMetadata).reason,
    'ISSUE_MILESTONE_AUDIT_INVALID'
  );

  const malformedIssue = stage0Fixture();
  delete malformedIssue.evidence.issues.issues[0].body;
  assert.equal(
    evaluateAutonomousStage0(malformedIssue).reason,
    'ISSUE_MILESTONE_READINESS_GAPS_FOUND'
  );

  const closedIssue = stage0Fixture();
  closedIssue.evidence.issues.issues[0].state = 'closed';
  delete closedIssue.evidence.issues.issues[0].body;
  delete closedIssue.evidence.issues.issues[0].milestoneNumber;
  closedIssue.evidence.issues.milestones[0].openIssues = 0;
  assert.equal(evaluateAutonomousStage0(closedIssue).valid, true);

  const closedMilestone = stage0Fixture();
  closedMilestone.evidence.issues.milestones[0].state = 'closed';
  assert.equal(
    evaluateAutonomousStage0(closedMilestone).reason,
    'ISSUE_MILESTONE_READINESS_GAPS_FOUND'
  );

  const historicalMilestone = stage0Fixture();
  historicalMilestone.evidence.issues.milestones.push({
    number: 40,
    title: 'Historical onboarding',
    state: 'closed'
  });
  historicalMilestone.evidence.issues.issues.push({
    number: 41,
    title: 'Historical closed task',
    state: 'closed'
  });
  assert.equal(evaluateAutonomousStage0(historicalMilestone).valid, true);

  const linkedPlaceholders = stage0Fixture();
  const linkedPlaceholderBody = `## Entry Criteria
- [TBD](https://example.invalid/entry)

## Exit Criteria
- ![***Pending***](<https://example.invalid/image> "status")

## What Success Looks Like
- [**No _response_**](https://example.invalid/success)
`;
  linkedPlaceholders.evidence.issues.milestones[0].description = linkedPlaceholderBody;
  linkedPlaceholders.evidence.issues.issues[0].body = linkedPlaceholderBody;
  const linkedPlaceholderResult = evaluateAutonomousStage0(linkedPlaceholders);
  assert.equal(linkedPlaceholderResult.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND');
  assert.equal(linkedPlaceholderResult.issueMilestoneAudit.milestoneFindings[0].ready, false);
  assert.equal(linkedPlaceholderResult.repositoryIssueReadiness.results[0].ready, false);

  const linkedCriteria = stage0Fixture();
  const linkedCriteriaBody = `## Entry Criteria
- [**Inventory _complete_**](https://example.invalid/inventory "inventory")

## Exit Criteria
- ![\`Tests\` pass at **98%**](<https://example.invalid/tests> "tests")

## What Success Looks Like
- Coverage evidence remains available at https://example.invalid/evidence
`;
  linkedCriteria.evidence.issues.milestones[0].description = linkedCriteriaBody;
  linkedCriteria.evidence.issues.issues[0].body = linkedCriteriaBody;
  assert.equal(evaluateAutonomousStage0(linkedCriteria).valid, true);
});

test('Stage 0 rejects underreported milestone open-issue counts', () => {
  const fixture = stage0Fixture();
  fixture.evidence.issues.milestones[0].openIssues = 0;
  assert.equal(
    evaluateAutonomousStage0(fixture).reason,
    'MILESTONE_OPEN_ISSUE_COUNT_MISMATCH'
  );
  fixture.evidence.issues.milestones[0].openIssues = 2;
  assert.equal(
    evaluateAutonomousStage0(fixture).reason,
    'MILESTONE_OPEN_ISSUE_COUNT_MISMATCH'
  );
  delete fixture.evidence.issues.milestones[0].openIssues;
  assert.equal(
    evaluateAutonomousStage0(fixture).reason,
    'MILESTONE_OPEN_ISSUE_COUNT_MISMATCH'
  );
});

test('Stage 0 merges and deduplicates disagreement between issue audits', () => {
  const fixture = stage0Fixture();
  fixture.evidence.issues.issues[0].body = `##### Entry Criteria
- The shared audit accepts this heading

## Exit Criteria
- A reviewed disabled plan exists

## What Success Looks Like
- Zero unauthorized mutations
`;
  const result = evaluateAutonomousStage0(fixture);
  assert.equal(result.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND');
  assert.deepEqual(
    result.issueMilestoneAudit.issueFindings[0].reasons,
    ['MISSING_ENTRY_CRITERIA']
  );
  assert.deepEqual(
    result.remediationItems.map(item => item.reasons),
    [['MISSING_ENTRY_CRITERIA']]
  );
});

test('Issue audit reconciliation uses merged asymmetric findings', () => {
  const issue = {number: 42, title: 'Work'};
  const baseAudit = {
    valid: true,
    ready: true,
    reason: 'ISSUE_MILESTONE_AUDIT_READY',
    milestoneFindings: [],
    issueFindings: [{
      number: 42,
      title: 'Work',
      ready: true,
      reasons: []
    }],
    remediationItems: [],
    summary: {
      readyOpenIssues: 1,
      nonCompliantOpenIssues: 0
    }
  };
  const readinessOnlyFailure = reconcileIssueAudits(
    baseAudit,
    {
      ready: false,
      results: [{
        number: 42,
        ready: false,
        reasons: ['MISSING_EXIT_CRITERIA']
      }]
    },
    [issue]
  );
  assert.equal(readinessOnlyFailure.ready, false);
  assert.deepEqual(
    readinessOnlyFailure.issueFindings[0].reasons,
    ['MISSING_EXIT_CRITERIA']
  );

  const auditOnlyFailure = reconcileIssueAudits(
    {
      ...baseAudit,
      ready: false,
      issueFindings: [{
        ...baseAudit.issueFindings[0],
        ready: false,
        reasons: ['MISSING_ENTRY_CRITERIA']
      }],
      remediationItems: []
    },
    {
      ready: true,
      results: [{
        number: 42,
        ready: true,
        reasons: []
      }]
    },
    [issue]
  );
  assert.equal(auditOnlyFailure.ready, false);
  assert.deepEqual(
    auditOnlyFailure.issueFindings[0].reasons,
    ['MISSING_ENTRY_CRITERIA']
  );
});

test('Stage 0 preserves complete milestone audit findings and exact failing IDs', () => {
  const fixture = stage0Fixture();
  fixture.evidence.issues.milestones[0].description = `## Entry Criteria
- TBD.

## Exit Criteria
- reviewed wiring exists

## What Success Looks Like
- zero unauthorized mutations
`;
  fixture.evidence.issues.milestones.push({
    number: 43,
    title: 'Second incomplete milestone',
    state: 'open',
    description: `## Entry Criteria
- inventory complete

## Exit Criteria
- reviewed wiring exists

## What Success Looks Like
- pending...
`,
    openIssues: 0,
    closedIssues: 0
  });
  const result = evaluateAutonomousStage0(fixture);
  assert.equal(result.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND');
  assert.deepEqual(result.failingMilestoneIds, [41, 43]);
  assert.deepEqual(
    result.remediationItems.map(item => [item.targetType, item.number]),
    [['milestone', 41], ['milestone', 43]]
  );
  assert.deepEqual(
    result.issueMilestoneAudit.milestoneFindings.map(finding => [
      finding.number, finding.ready, finding.reasons
    ]),
    [
      [41, false, ['MILESTONE_MISSING_ENTRY_CRITERIA']],
      [43, false, ['MILESTONE_MISSING_SUCCESS_METRICS']]
    ]
  );
});

test('Stage 0 rejects absent or placeholder-only open milestone readiness sections', () => {
  const absent = stage0Fixture();
  absent.evidence.issues.milestones[0].description = null;
  const absentResult = evaluateAutonomousStage0(absent);
  assert.equal(absentResult.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND');
  assert.deepEqual(absentResult.failingMilestoneIds, [41]);

  const placeholder = stage0Fixture();
  placeholder.evidence.issues.milestones[0].description = `## Entry Criteria
- TBD.

## Exit Criteria
- N/A

## What Success Looks Like
- pending...
`;
  assert.equal(
    evaluateAutonomousStage0(placeholder).reason,
    'ISSUE_MILESTONE_READINESS_GAPS_FOUND'
  );
});

test('Stage 0 rejects placeholder-only and markup-only open issue sections', () => {
  for (const placeholder of [
    'TBD.',
    'N/A.',
    'pending...',
    '&nbsp;',
    '<strong></strong>'
  ]) {
    const fixture = stage0Fixture();
    fixture.evidence.issues.issues[0].body = `## Entry Criteria
- Metadata inventory is complete

## Exit Criteria
- ${placeholder}

## What Success Looks Like
- Zero unauthorized mutations
`;
    const result = evaluateAutonomousStage0(fixture);
    assert.equal(result.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND', placeholder);
    assert.ok(
      result.repositoryIssueReadiness.results[0].reasons.includes('MISSING_EXIT_CRITERIA'),
      placeholder
    );
  }
});

test('Stage 0 accepts shared normalized heading, entity, fence, and nesting formats', () => {
  const fixture = stage0Fixture();
  fixture.evidence.issues.milestones[0].description = `<h2>**Entry&nbsp;Criteria:**</h2>
- <strong>Metadata inventory is complete</strong>

### Entry detail
- Nested detail remains in the section

## \`Exit & Acceptance Criteria:\`
- Reviewed wiring exists

#### Nested exit detail
- Still part of the exit section

## <span>What Success Looks Like</span>:
- Zero unauthorized mutations
`;
  fixture.evidence.issues.issues[0].body = `<h2>\`Entry Criteria:\`</h2>
- Metadata inventory is complete

### Nested entry
- Verified inventory

## Exit / Acceptance Criteria:
- Reviewed wiring exists

## **What Success Looks Like / Success Metrics:**
- Zero unauthorized mutations
`;
  const normalizedResult = evaluateAutonomousStage0(fixture);
  assert.equal(normalizedResult.valid, true);
});

test('Stage 0 strips multiline comments without hiding visible section boundaries', () => {
  const completeComments = stage0Fixture();
  completeComments.evidence.issues.milestones[0].description = `## Entry Criteria
- visible entry<!--
## Exit Criteria
- hidden exit
-->## Exit Criteria
- visible exit<!--
## What Success Looks Like
- hidden success
-->## What Success Looks Like
- visible success
`;
  assert.equal(evaluateAutonomousStage0(completeComments).valid, true);

  const hiddenSections = stage0Fixture();
  hiddenSections.evidence.issues.milestones[0].description = `## Entry Criteria
- visible entry
<!--
## Exit Criteria
- hidden exit
## What Success Looks Like
- hidden success
-->
`;
  assert.equal(
    evaluateAutonomousStage0(hiddenSections).reason,
    'ISSUE_MILESTONE_READINESS_GAPS_FOUND'
  );
});

test('Stage 0 strips inline comments and resumes after delimiter-like text', () => {
  const inlineComments = stage0Fixture();
  inlineComments.evidence.issues.milestones[0].description = `## Entry<!-- template --> Criteria
- Metadata <!-- first --><!-- second --> inventory is complete

## Exit<!-- template --> Criteria
- Reviewed <!-- hidden --> wiring exists with --> delimiter text

## What Success<!-- template --> Looks Like
- Zero unauthorized <!-- hidden --> mutations and spend
`;
  assert.equal(evaluateAutonomousStage0(inlineComments).valid, true);
});

test('Stage 0 strips unclosed comments and still requires every visible section', () => {
  const trailingComment = stage0Fixture();
  trailingComment.evidence.issues.milestones[0].description = `${READY_BODY}
<!-- unclosed
## What Success Looks Like
- hidden duplicate success
`;
  assert.equal(evaluateAutonomousStage0(trailingComment).valid, true);

  const hiddenSuccess = stage0Fixture();
  hiddenSuccess.evidence.issues.milestones[0].description = `## Entry Criteria
- visible entry

## Exit Criteria
- visible exit

<!-- unclosed
## What Success Looks Like
- hidden success
`;
  assert.equal(
    evaluateAutonomousStage0(hiddenSuccess).reason,
    'ISSUE_MILESTONE_READINESS_GAPS_FOUND'
  );
});

test('Stage 0 couples hidden markup, inline code, and post-strip fence readiness', () => {
  const inlineCodeReady = stage0Fixture();
  inlineCodeReady.evidence.issues.milestones[0].description = `## Entry Criteria
- Literal \`<script>\` markup is documentation
\`multiline code span
<style>
## Exit Criteria
- fake exit inside the inline span
\`
- Visible entry continuation
## Exit Criteria
- Visible exit
## Success Metrics
- Visible success`;
  inlineCodeReady.evidence.issues.issues[0].body =
    inlineCodeReady.evidence.issues.milestones[0].description;
  assert.equal(evaluateAutonomousStage0(inlineCodeReady).valid, true);

  for (const tag of ['script', 'style', 'template']) {
    const splitOpening = stage0Fixture();
    const body = `<${tag}
 data-kind="template">
## Entry Criteria
- hidden entry
## Exit Criteria
- hidden exit
## Success Metrics
- hidden success
</${tag}>`;
    splitOpening.evidence.issues.milestones[0].description = body;
    splitOpening.evidence.issues.issues[0].body = body;
    const result = evaluateAutonomousStage0(splitOpening);
    assert.equal(result.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND', tag);
    assert.equal(result.repositoryIssueReadiness.results[0].reasons.length, 3, tag);
  }

  const hiddenMarkupFence = stage0Fixture();
  const fencedBody = `## Entry Criteria
- Visible entry
<template>hidden wrapper</template>\`\`\`markdown
## Exit Criteria
- fake exit inside fenced code
## Success Metrics
- fake success inside fenced code
\`\`\`
## Exit Criteria
- visible exit`;
  hiddenMarkupFence.evidence.issues.milestones[0].description = fencedBody;
  hiddenMarkupFence.evidence.issues.issues[0].body = fencedBody;
  const fencedResult = evaluateAutonomousStage0(hiddenMarkupFence);
  assert.equal(fencedResult.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND');
  assert.deepEqual(
    fencedResult.issueMilestoneAudit.milestoneFindings[0].reasons,
    ['MILESTONE_MISSING_SUCCESS_METRICS']
  );
  assert.deepEqual(
    fencedResult.repositoryIssueReadiness.results[0].reasons,
    ['MISSING_SUCCESS_METRICS']
  );
});

test('Stage 0 requires coherent count-based repository coverage evidence', () => {
  const malformed = stage0Fixture();
  malformed.evidence.coverage.coverageReports[0].lines = 95.5;
  assert.equal(
    evaluateAutonomousStage0(malformed).reason,
    'AUTONOMOUS_STAGE0_INPUT_INVALID'
  );

  for (const field of ['lines', 'branches']) {
    const weak = stage0Fixture();
    weak.evidence.coverage.coverageReports[0][field] =
      field === 'lines' ? 94 : 89;
    weak.evidence.coverage.overall[field] =
      field === 'lines' ? 94 : 89;
    const result = evaluateAutonomousStage0(weak);
    assert.equal(result.reason, 'COVERAGE_GATE_WEAKENED', field);
    assert.equal(result.coverageEvidenceReason, 'COMPONENT_BELOW_TARGET', field);
    assert.equal(result.coverageEvidenceDetails.reason, 'COMPONENT_BELOW_TARGET', field);
  }

  const inconsistentOverall = stage0Fixture();
  inconsistentOverall.evidence.coverage.overall.lines -= 1;
  const inconsistentResult = evaluateAutonomousStage0(inconsistentOverall);
  assert.equal(inconsistentResult.reason, 'COVERAGE_GATE_WEAKENED');
  assert.equal(inconsistentResult.coverageEvidenceReason, 'COUNTS_ONLY');
  assert.equal(inconsistentResult.coverageEvidenceDetails.lines, 95);

  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {
      'evidence.coverage.overall.repositoryId': REPOSITORY_ID + 1
    })).reason,
    'COVERAGE_REPOSITORY_EVIDENCE_MISMATCH'
  );
});

test('Stage 0 supports reviewed branchless components without weakening line gates', () => {
  const fixture = stage0Fixture();
  fixture.evidence.ruleset.reviewers.push('branchless-owner');
  fixture.discovery.discoveredRepository.reviewers.push('branchless-owner');
  fixture.evidence.coverage.coverageReports[0].branches = 0;
  fixture.evidence.coverage.coverageReports[0].branchTotal = 0;
  fixture.evidence.coverage.overall.branches = 0;
  fixture.evidence.coverage.overall.branchTotal = 0;
  fixture.evidence.coverage.branchless = [{
    component: 'consumer-app',
    head: HEAD,
    reviewedBy: 'Branchless-Owner',
    reason: 'Component contains no executable branch paths'
  }];
  const result = evaluateAutonomousStage0(fixture);
  assert.equal(result.valid, true, result.reason);
  assert.equal(result.readinessReport.coverage.branch, 100);

  const weakLines = stage0Fixture();
  weakLines.evidence.coverage.coverageReports[0].lines = 94;
  weakLines.evidence.coverage.overall.lines = 94;
  weakLines.evidence.coverage.coverageReports[0].branches = 0;
  weakLines.evidence.coverage.coverageReports[0].branchTotal = 0;
  weakLines.evidence.coverage.overall.branches = 0;
  weakLines.evidence.coverage.overall.branchTotal = 0;
  weakLines.evidence.coverage.branchless = structuredClone(
    fixture.evidence.coverage.branchless
  );
  assert.equal(evaluateAutonomousStage0(weakLines).reason, 'COVERAGE_GATE_WEAKENED');

  for (const invalid of [
    {...fixture.evidence.coverage.branchless[0], reason: 'short'},
    {...fixture.evidence.coverage.branchless[0], head: 'b'.repeat(40)},
    {...fixture.evidence.coverage.branchless[0], reviewedBy: 'outside-reviewer'},
    {...fixture.evidence.coverage.branchless[0], reviewedBy: 'branchless-owner[bot]'}
  ]) {
    const badReview = stage0Fixture();
    badReview.evidence.ruleset.reviewers.push('branchless-owner');
    badReview.evidence.coverage.coverageReports[0].branches = 0;
    badReview.evidence.coverage.coverageReports[0].branchTotal = 0;
    badReview.evidence.coverage.overall.branches = 0;
    badReview.evidence.coverage.overall.branchTotal = 0;
    badReview.evidence.coverage.branchless = [invalid];
    assert.notEqual(evaluateAutonomousStage0(badReview).valid, true);
  }

  for (const bot of [
    'github-actions',
    'copilot-swe-agent',
    'copilot-pull-request-reviewer',
    'anthropic-code-agent',
    'openai-code-agent',
    'chatgpt-codex-connector'
  ]) {
    const badBotReview = stage0Fixture();
    badBotReview.discovery.discoveredRepository.reviewers.push(bot);
    badBotReview.evidence.ruleset.reviewers.push(bot);
    badBotReview.evidence.coverage.coverageReports[0].branches = 0;
    badBotReview.evidence.coverage.coverageReports[0].branchTotal = 0;
    badBotReview.evidence.coverage.overall.branches = 0;
    badBotReview.evidence.coverage.overall.branchTotal = 0;
    badBotReview.evidence.coverage.branchless = [{
      ...fixture.evidence.coverage.branchless[0],
      reviewedBy: bot.toUpperCase()
    }];
    assert.equal(
      evaluateAutonomousStage0(badBotReview).reason,
      'BRANCHLESS_REVIEW_UNVERIFIED',
      bot
    );
  }

  const undefinedBranchless = stage0Fixture();
  undefinedBranchless.evidence.coverage.branchless = undefined;
  assert.equal(
    evaluateAutonomousStage0(undefinedBranchless).reason,
    'AUTONOMOUS_STAGE0_INPUT_INVALID'
  );
  const sparseBranchless = stage0Fixture();
  sparseBranchless.evidence.coverage.branchless = new Array(1);
  assert.equal(
    evaluateAutonomousStage0(sparseBranchless).reason,
    'AUTONOMOUS_STAGE0_INPUT_INVALID'
  );
});

test('Stage 0 preserves discovered coverage, checks, reviewers, and existing-file conflicts', () => {
  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {
      'evidence.coverage.coverageReports.0.lines': 94,
      'evidence.coverage.overall.lines': 94
    })).reason,
    'COVERAGE_GATE_WEAKENED'
  );
  const weakChecks = stage0Fixture();
  weakChecks.evidence.ruleset.requiredChecks.push({name: 'private-gate', appId: 7788});
  assert.equal(evaluateAutonomousStage0(weakChecks).reason, 'REQUIRED_CHECK_GATE_WEAKENED');
  const extraDiscoveredCheck = stage0Fixture();
  extraDiscoveredCheck.discovery.discoveredRepository.checks.push({
    name: 'discovered-only-gate',
    appId: 7799
  });
  assert.equal(
    evaluateAutonomousStage0(extraDiscoveredCheck).reason,
    'REQUIRED_CHECK_GATE_WEAKENED'
  );
  const weakReviewers = stage0Fixture();
  weakReviewers.evidence.ruleset.reviewers.push('required-owner');
  assert.equal(evaluateAutonomousStage0(weakReviewers).reason, 'REVIEW_GATE_WEAKENED');
  const missingRulesetReviewer = stage0Fixture();
  missingRulesetReviewer.evidence.ruleset.reviewers = [];
  assert.equal(
    evaluateAutonomousStage0(missingRulesetReviewer).reason,
    'REVIEW_GATE_WEAKENED'
  );
  const caseNormalizedReviewers = stage0Fixture();
  caseNormalizedReviewers.evidence.ruleset.reviewers =
    caseNormalizedReviewers.discovery.discoveredRepository.reviewers.map(reviewer =>
      reviewer.toUpperCase()
    );
  assert.equal(evaluateAutonomousStage0(caseNormalizedReviewers).valid, true);
  const conflict = stage0Fixture();
  conflict.discovery.discoveredRepository.existingFiles = ['.github/softwarefactory-policy.json'];
  assert.equal(evaluateAutonomousStage0(conflict).reason, 'EXISTING_FILE_CONFLICT');
});

function attachReadyBacklog(fixture) {
  fixture.discovery.backlogDiscovery = {
    inventoryComplete: true,
    enforceIssueMilestoneReadiness: true,
    workQueueLeases: {
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      state: 'absent'
    },
    milestones: fixture.evidence.issues.milestones.map(item => structuredClone(item)),
    issues: fixture.evidence.issues.issues.map(item => ({
      ...structuredClone(item),
      priorityRank: 0,
      assignees: [],
      labels: ['priority:P0'],
      hasOpenLinkedPr: false,
      boundedScope: true,
      touchesProtectedControlPlane: false,
      unacceptedDependencyIssues: []
    })),
    userAgreedPriorityIssueNumbers: [42]
  };
  return fixture.discovery.backlogDiscovery;
}

test('Stage 0 binds backlog discovery to the exact audited inventory and ready priorities', () => {
  const fixture = stage0Fixture();
  attachReadyBacklog(fixture);
  const accepted = evaluateAutonomousStage0(fixture);
  assert.equal(accepted.valid, true, accepted.reason);
  assert.equal(accepted.discoveryPlan.backlogPlan.eligibleIssues[0].number, 42);
  assert.equal(accepted.discoveryPlan.backlogPlan.planApprovalReady, true);

  const mismatch = stage0Fixture();
  const mismatchBacklog = attachReadyBacklog(mismatch);
  mismatchBacklog.issues[0].title = 'Unbound backlog issue';
  assert.equal(
    evaluateAutonomousStage0(mismatch).reason,
    'BACKLOG_DISCOVERY_INVENTORY_MISMATCH'
  );

  const unready = stage0Fixture();
  attachReadyBacklog(unready);
  unready.discovery.backlogDiscovery.issues[0].body = `## Entry Criteria
- inventory is complete

## Exit Criteria
- pending...

## What Success Looks Like
- no unauthorized mutations
`;
  unready.evidence.issues.issues[0].body =
    unready.discovery.backlogDiscovery.issues[0].body;
  const unreadyResult = evaluateAutonomousStage0(unready);
  assert.equal(unreadyResult.reason, 'ISSUE_MILESTONE_READINESS_GAPS_FOUND');
  assert.equal(unreadyResult.repositoryIssueReadiness.ready, false);
});

test('Stage 0 and Stage 1 preserve finite fractional coverage floors without rounding', () => {
  const fixture = stage0Fixture('baseline-95-90', {
    'discovery.discoveredRepository.coverage.line': 95.25,
    'discovery.discoveredRepository.coverage.branch': 90.75,
    'evidence.coverage.coverageReports.0.lines': 95_500,
    'evidence.coverage.coverageReports.0.lineTotal': 100_000,
    'evidence.coverage.coverageReports.0.branches': 91_125,
    'evidence.coverage.coverageReports.0.branchTotal': 100_000,
    'evidence.coverage.overall.lines': 95_500,
    'evidence.coverage.overall.lineTotal': 100_000,
    'evidence.coverage.overall.branches': 91_125,
    'evidence.coverage.overall.branchTotal': 100_000
  });
  const stage0 = evaluateAutonomousStage0(fixture);
  assert.equal(stage0.valid, true);
  assert.equal(stage0.discoveryPlan.policy.coverage.line, 95.25);
  assert.equal(stage0.discoveryPlan.policy.coverage.branch, 90.75);
  assert.equal(stage0.readinessReport.coverage.line, 95.5);
  assert.equal(stage0.readinessReport.coverage.branch, 91.125);
  const stage1 = planAutonomousStage1Wiring(stage1Input(stage0));
  assert.equal(stage1.valid, true);
  assert.equal(stage1.policy.coverage.line, 95.25);
  assert.equal(stage1.policy.coverage.branch, 90.75);
});

test('Stage 1 creates a disabled-at-rest zero-copy plan with one-commit rollback', () => {
  for (const profile of [
    'baseline-95-90',
    'ios-webkit-97-90',
    'web-genealogy-95-90'
  ]) {
    const result = readyStage1(profile);
    assert.equal(result.valid, true);
    assert.equal(result.reason, 'AUTONOMOUS_STAGE1_DISABLED_PLAN_READY');
    assert.equal(result.copiedEngineFiles, 0);
    assert.equal(result.overwrittenExistingFiles, 0);
    assert.equal(result.incrementalSpendUsd, 0);
    assert.equal(result.policy.mode, 'disabled');
    assert.equal(result.policy.killSwitch, true);
    assert.equal(result.repository, REPOSITORY);
    assert.equal(result.repositoryId, REPOSITORY_ID);
    assert.deepEqual(result.transition, {
      from: AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage1.stage,
      to: AUTONOMOUS_ONBOARDING_STATE_MACHINE.stage1.nextStage,
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      ownerAuthorizationRequired: true,
      ownerAuthorized: true,
      liveActivation: false
    });
    assert.equal(
      result.ghAwContract.discoveryJob.maxDurationMs,
      GHAW_ONBOARDING_WORKFLOW_CONTRACT.discoveryJob.maxDurationMs
    );
    assert.equal(result.rollbackPlan.commitsToRevert, 1);
    assert.ok(result.plannedFiles.some(file => file.path === STAGE1_ISSUE_TEMPLATE_PATH));
    assert.ok(result.plannedFiles.every(file => !/\.(?:mjs|cs)$/i.test(file.path)));
    assert.deepEqual([...result.selectedComponents], [...REQUIRED_STAGE1_COMPONENTS, 'copilot-setup-steps']);
  }
});

test('Stage 1 cannot be planned when the privacy-isolation evidence is weak', () => {
  const blocked = evaluateAutonomousStage0(stage0Fixture(
    'web-genealogy-95-90',
    {'evidence.privacy.privateDataExported': true}
  ));
  assert.equal(blocked.valid, false);
  assert.equal(blocked.reason, 'PRIVACY_ISOLATION_REQUIRED');
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(blocked)).reason,
    'STAGE0_REQUIRED'
  );
});

test('Stage 1 preserves accepted stricter AI-credit caps in the workflow contract', () => {
  const source = stage0Fixture();
  source.evidence.budget.maxAiCredits = 50;
  source.evidence.budget.maxDailyAiCredits = 250;
  const result = planAutonomousStage1Wiring(
    stage1Input(evaluateAutonomousStage0(source))
  );
  assert.equal(result.valid, true, result.reason);
  assert.equal(result.ghAwContract.safeOutputs.maxAiCredits, 50);
  assert.equal(result.ghAwContract.safeOutputs.maxDailyAiCredits, 250);
});

test('Stage 1 requires caller time and rechecks evidence freshness at that time', () => {
  const stage0 = readyStage0();
  assert.equal(
    planAutonomousStage1Wiring({stage0}).reason,
    'AUTONOMOUS_STAGE1_INPUT_INVALID'
  );
  assert.equal(
    planAutonomousStage1Wiring({...stage1Input(stage0), evaluationNowMs: NOW - 1}).reason,
    'AUTONOMOUS_STAGE1_EVALUATION_TIME_INVALID'
  );
  assert.equal(
    planAutonomousStage1Wiring({
      ...stage1Input(stage0),
      evaluationNowMs: NOW + 60_001
    }).reason,
    'AUTONOMOUS_STAGE1_EVALUATION_TIME_INVALID'
  );

  const staleEvidenceSource = stage0Fixture('baseline-95-90', {
    'evidence.privacy.observedAtMs': NOW - 300_000
  });
  const staleEvidenceStage0 = evaluateAutonomousStage0(staleEvidenceSource);
  assert.equal(staleEvidenceStage0.valid, true);
  assert.equal(
    planAutonomousStage1Wiring({
      ...stage1Input(staleEvidenceStage0),
      evaluationNowMs: NOW + 1
    }).reason,
    'STALE_ONBOARDING_EVIDENCE'
  );

  const staleReceiptSource = stage0Fixture('baseline-95-90', {
    'evidence.budget.hardStopReceipt.observedMs': NOW - 60_000
  });
  const staleReceiptStage0 = evaluateAutonomousStage0(staleReceiptSource);
  assert.equal(staleReceiptStage0.valid, true);
  assert.equal(
    planAutonomousStage1Wiring({
      ...stage1Input(staleReceiptStage0),
      evaluationNowMs: NOW + 1
    }).reason,
    'STALE_HARD_STOP_RECEIPT'
  );

  const shortMaxAgeFixture = stage0Fixture('baseline-95-90', {
    maxAgeMs: 1_000,
    'discovery.observedAtMs': NOW - 100,
    'evidence.repository.observedAtMs': NOW - 100,
    'evidence.ruleset.observedAtMs': NOW - 100,
    'evidence.issues.observedAtMs': NOW - 100,
    'evidence.coverage.observedAtMs': NOW - 100,
    'evidence.budget.observedAtMs': NOW - 100,
    'evidence.privacy.observedAtMs': NOW - 100,
    'evidence.budget.hardStopReceipt.observedMs': NOW - 1_001
  });
  assert.equal(
    evaluateAutonomousStage0(shortMaxAgeFixture).reason,
    'STALE_HARD_STOP_RECEIPT'
  );
  const stage1ShortMaxAge = evaluateAutonomousStage0(stage0Fixture(
    'baseline-95-90',
    {
      maxAgeMs: 1_000,
      'discovery.observedAtMs': NOW - 100,
      'evidence.repository.observedAtMs': NOW - 100,
      'evidence.ruleset.observedAtMs': NOW - 100,
      'evidence.issues.observedAtMs': NOW - 100,
      'evidence.coverage.observedAtMs': NOW - 100,
      'evidence.budget.observedAtMs': NOW - 100,
      'evidence.privacy.observedAtMs': NOW - 100,
      'evidence.budget.hardStopReceipt.observedMs': NOW - 999
    }
  ));
  assert.equal(stage1ShortMaxAge.valid, true);
  assert.equal(
    planAutonomousStage1Wiring({
      ...stage1Input(stage1ShortMaxAge),
      evaluationNowMs: NOW + 2
    }).reason,
    'STALE_HARD_STOP_RECEIPT'
  );
});

test('Stage 1 reuses a deep accepted Stage 0 snapshot after source input mutation', () => {
  const source = stage0Fixture();
  const stage0 = evaluateAutonomousStage0(source);
  source.discovery.optInComponents.push('remote-mcp');
  source.discovery.discoveredRepository.checks[0].appId += 1;
  source.evidence.ruleset.requiredChecks[0].appId += 1;
  source.evidence.issues.issues[0].title = 'mutated after acceptance';

  assert.equal(stage0.valid, true);
  assert.equal(stage0.evaluationInput.discovery.optInComponents.includes('remote-mcp'), false);
  assert.notEqual(
    stage0.evaluationInput.discovery.discoveredRepository.checks[0].appId,
    source.discovery.discoveredRepository.checks[0].appId
  );
  const result = planAutonomousStage1Wiring(stage1Input(stage0));
  assert.equal(result.valid, true);
  assert.equal(result.reason, 'AUTONOMOUS_STAGE1_DISABLED_PLAN_READY');
});

test('Stage 1 remains compatible with pre-transition version 1 Stage 0 artifacts', () => {
  const legacy = JSON.parse(JSON.stringify(readyStage0()));
  delete legacy.transition;
  delete legacy.collectionTiming;
  const result = planAutonomousStage1Wiring(stage1Input(legacy));
  assert.equal(result.valid, true);
  assert.equal(result.reason, 'AUTONOMOUS_STAGE1_DISABLED_PLAN_READY');
  assert.equal(result.transition.ownerAuthorized, true);
});

test('Stage 1 rejects replay tampering against the accepted Stage 0 snapshot', () => {
  const cases = [
    [
      plan => {
        plan.policy.creditLimit = 99;
      },
      'STAGE0_POLICY_SNAPSHOT_TAMPERED'
    ],
    [
      plan => {
        plan.plannedFiles[0].content += '# tampered';
      },
      'STAGE0_FILE_PLAN_SNAPSHOT_TAMPERED'
    ],
    [
      plan => {
        plan.optInSelection.selectedComponents.reverse();
      },
      'STAGE0_COMPONENT_SELECTION_SNAPSHOT_TAMPERED'
    ],
    [
      plan => {
        plan.localGates.requiredChecks[0].appId += 1;
      },
      'STAGE0_CHECKS_SNAPSHOT_TAMPERED'
    ],
    [
      plan => {
        plan.rollbackPlan.commitsToRevert = 2;
      },
      'STAGE0_ROLLBACK_SNAPSHOT_TAMPERED'
    ]
  ];
  for (const [mutate, reason] of cases) {
    const stage0 = JSON.parse(JSON.stringify(readyStage0()));
    mutate(stage0.discoveryPlan);
    mutate(stage0.acceptedSnapshot.discoveryPlan);
    assert.equal(planAutonomousStage1Wiring(stage1Input(stage0)).reason, reason);
  }

  const missingAccepted = JSON.parse(JSON.stringify(readyStage0()));
  delete missingAccepted.acceptedSnapshot;
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(missingAccepted)).reason,
    'STAGE0_ACCEPTED_SNAPSHOT_TAMPERED'
  );

  const tamperedReport = JSON.parse(JSON.stringify(readyStage0()));
  tamperedReport.readinessReport.openIssuesAudited += 1;
  tamperedReport.acceptedSnapshot.readinessReport.openIssuesAudited += 1;
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(tamperedReport)).reason,
    'STAGE0_ACCEPTED_SNAPSHOT_TAMPERED'
  );

  const missingLocalGates = JSON.parse(JSON.stringify(readyStage0()));
  delete missingLocalGates.discoveryPlan.localGates;
  delete missingLocalGates.acceptedSnapshot.discoveryPlan.localGates;
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(missingLocalGates)).reason,
    'STAGE0_ACCEPTED_SNAPSHOT_TAMPERED'
  );

  const invalidLocalGates = JSON.parse(JSON.stringify(readyStage0()));
  invalidLocalGates.discoveryPlan.localGates.minLineCoverage = 0;
  invalidLocalGates.acceptedSnapshot.discoveryPlan.localGates.minLineCoverage = 0;
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(invalidLocalGates)).reason,
    'STAGE0_ACCEPTED_SNAPSHOT_TAMPERED'
  );

  const tamperedTransition = JSON.parse(JSON.stringify(readyStage0()));
  tamperedTransition.transition.repositoryId += 1;
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(tamperedTransition)).reason,
    'STAGE0_TRANSITION_EVIDENCE_INVALID'
  );

  const mismatchedTransition = JSON.parse(JSON.stringify(readyStage0()));
  mismatchedTransition.transition.to = 'stage-2-owner-gated-go';
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(mismatchedTransition)).reason,
    'STAGE0_TRANSITION_EVIDENCE_INVALID'
  );

  const normalizedIdentityMismatch = JSON.parse(JSON.stringify(readyStage0()));
  normalizedIdentityMismatch.transition.repository = REPOSITORY.toUpperCase();
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(normalizedIdentityMismatch)).reason,
    'STAGE0_TRANSITION_EVIDENCE_INVALID'
  );

  const consentTamper = JSON.parse(JSON.stringify(readyStage0()));
  consentTamper.transition.ownerAuthorized = false;
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(consentTamper)).reason,
    'STAGE0_TRANSITION_EVIDENCE_INVALID'
  );
});

test('Stage 1 rejects non-primitive policy scalars without invoking proxy or getter hooks', () => {
  const setScalar = (policy, field, value) => {
    if (field === 'maxActive') policy.maxActive = value;
    else policy.coverage[field] = value;
  };
  for (const field of ['line', 'branch', 'maxActive']) {
    const stage0 = JSON.parse(JSON.stringify(readyStage0()));
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    setScalar(stage0.discoveryPlan.policy, field, revoked.proxy);
    assert.equal(
      planAutonomousStage1Wiring(stage1Input(stage0)).reason,
      'STAGE0_SNAPSHOT_INVALID',
      field
    );
  }

  let hookCalls = 0;
  for (const field of ['line', 'branch', 'maxActive']) {
    const stage0 = JSON.parse(JSON.stringify(readyStage0()));
    const target = field === 'maxActive'
      ? stage0.discoveryPlan.policy
      : stage0.discoveryPlan.policy.coverage;
    Object.defineProperty(target, field, {
      enumerable: true,
      get() {
        hookCalls += 1;
        throw new Error('getter');
      }
    });
    assert.equal(
      planAutonomousStage1Wiring(stage1Input(stage0)).reason,
      'STAGE0_SNAPSHOT_INVALID',
      field
    );
  }
  assert.equal(hookCalls, 0);
});

test('Stage 1 rejects mutations, weak rollback, unsupported selection, and issue-template conflicts', () => {
  const stage0 = readyStage0();
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(stage0, {
      proposedMutations: ['.github/workflows/live.yml']
    })).reason,
    'PROTECTED_PATH_MUTATION_FORBIDDEN'
  );
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(stage0, {
      proposedMutations: ['docs/live.md']
    })).reason,
    'AUTONOMOUS_STAGE1_MUTATION_FORBIDDEN'
  );
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(stage0, {rollbackCommits: 2})).reason,
    'ONE_COMMIT_ROLLBACK_REQUIRED'
  );
  assert.equal(planAutonomousStage1Wiring(null).reason, 'AUTONOMOUS_STAGE1_INPUT_INVALID');
  assert.equal(
    planAutonomousStage1Wiring(stage1Input({valid: false})).reason,
    'STAGE0_REQUIRED'
  );

  const missingSnapshot = {...readyStage0()};
  delete missingSnapshot.discoveryPlan;
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(missingSnapshot)).reason,
    'STAGE0_SNAPSHOT_INVALID'
  );
  const invalidSnapshot = {...readyStage0()};
  invalidSnapshot.discoveryPlan = {
    ...invalidSnapshot.discoveryPlan,
    policy: {
      ...invalidSnapshot.discoveryPlan.policy,
      checks: [{name: 'build-test', appId: 'not-an-app-id'}]
    }
  };
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(invalidSnapshot)).reason,
    'STAGE0_SNAPSHOT_INVALID'
  );
  const copiedEngine = {...readyStage0()};
  copiedEngine.discoveryPlan = {
    ...copiedEngine.discoveryPlan,
    plannedFiles: [
      ...copiedEngine.discoveryPlan.plannedFiles,
      {path: 'tools/copied-engine.mjs', content: 'not executable here'}
    ]
  };
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(copiedEngine)).reason,
    'COPIED_ENGINE_FILE_FORBIDDEN'
  );
  const weakenedSnapshot = {...readyStage0()};
  weakenedSnapshot.discoveryPlan = {
    ...weakenedSnapshot.discoveryPlan,
    policy: {...weakenedSnapshot.discoveryPlan.policy, mode: 'shadow'}
  };
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(weakenedSnapshot)).reason,
    'LOCAL_GATE_WEAKENED'
  );

  const incomplete = stage0Fixture();
  incomplete.discovery.optInComponents = ['copilot-setup-steps'];
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(evaluateAutonomousStage0(incomplete))).reason,
    'STAGE1_COMPONENT_SELECTION_INCOMPLETE'
  );

  const remote = stage0Fixture();
  remote.discovery.optInComponents.push('remote-mcp');
  assert.equal(
    planAutonomousStage1Wiring(stage1Input(evaluateAutonomousStage0(remote))).reason,
    'REMOTE_MCP_OUTSIDE_STAGE1_SCOPE'
  );

  for (const existingPath of [
    STAGE1_ISSUE_TEMPLATE_PATH,
    '.github/ISSUE_TEMPLATE',
    `${STAGE1_ISSUE_TEMPLATE_PATH}/child`,
    STAGE1_ISSUE_TEMPLATE_PATH.replace(/\.yml$/, '.yaml'),
    '.GITHUB/ISSUE_TEMPLATE/FACTORY-TASK.YAML/child'
  ]) {
    const templateConflict = stage0Fixture();
    templateConflict.discovery.discoveredRepository.existingFiles = [existingPath];
    assert.equal(
      planAutonomousStage1Wiring(
        stage1Input(evaluateAutonomousStage0(templateConflict))
      ).reason,
      'EXISTING_FILE_CONFLICT',
      existingPath
    );
  }
});

test('gh-aw contract is verified only when disabled, staged, separated, capped, and isolated', () => {
  const verified = verifyGhAwOnboardingContract(GHAW_ONBOARDING_WORKFLOW_CONTRACT);
  assert.equal(verified.valid, true);
  assert.ok(verified.maxAiCredits > 0);
  assert.equal(verified.maxDiscoveryDurationMs, 300_000);
  const clone = () => JSON.parse(JSON.stringify(GHAW_ONBOARDING_WORKFLOW_CONTRACT));
  const cases = [
    [c => { c.version = 1; }, 'GHAW_CONTRACT_VERSION_UNSUPPORTED'],
    [c => { c.enabled = true; }, 'GHAW_WORKFLOW_MUST_DEFAULT_OFF'],
    [c => { c.preInferenceAdmission.runsBeforeAgent = false; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.preInferenceAdmission.name = 'other-admission'; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.preInferenceAdmission.evidenceVariable = 'OTHER_VARIABLE'; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.preInferenceAdmission.evaluator = 'otherEvaluator'; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.preInferenceAdmission.requiresVerifiedAccounting = false; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.preInferenceAdmission.rejectsEstimatedAccounting = false; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.preInferenceAdmission.requiresIncludedCapacity = false; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.preInferenceAdmission.requiresZeroDollarHardStop = false; },
      'PRE_INFERENCE_ADMISSION_REQUIRED'],
    [c => { c.safeOutputs.staged = false; }, 'SAFE_OUTPUTS_STAGING_REQUIRED'],
    [c => { c.safeOutputs.maxAiCredits = 0; }, 'GHAW_SOFT_CAPS_INVALID'],
    [c => { c.safeOutputs.maxDailyAiCredits = 0; }, 'GHAW_SOFT_CAPS_INVALID'],
    [c => { c.safeOutputs.maxDailyAiCredits = c.safeOutputs.maxAiCredits - 1; }, 'GHAW_SOFT_CAPS_INVALID'],
    [c => { c.safeOutputs.maxAiCredits = 1_000_000_001; }, 'GHAW_SOFT_CAPS_INVALID'],
    [c => { delete c.discoveryJob.maxDurationMs; }, 'GHAW_CONTRACT_INPUT_INVALID'],
    [c => { c.discoveryJob.maxDurationMs = 0; }, 'GHAW_DISCOVERY_DURATION_INVALID'],
    [c => { c.discoveryJob.maxDurationMs = 300_001; }, 'GHAW_DISCOVERY_DURATION_INVALID'],
    [c => { c.discoveryJob.name = 'other-discovery'; }, 'GHAW_DISCOVERY_JOB_NAME_INVALID'],
    [c => { c.writeJob.name = c.discoveryJob.name; }, 'SAFE_OUTPUT_WRITE_JOB_SEPARATION_REQUIRED'],
    [c => { delete c.discoveryJob.permissions.issues; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { delete c.discoveryJob.permissions.pullRequests; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { delete c.discoveryJob.permissions.checks; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { delete c.discoveryJob.permissions.actions; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.discoveryJob.permissions.contents = 'write'; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.discoveryJob.permissions.contents = 'write'; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.discoveryJob.permissions.pullRequests = 'write'; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.discoveryJob.permissions.checks = 'write'; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.discoveryJob.permissions.actions = 'write'; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.discoveryJob.mutations = true; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.discoveryJob.receivesUntrustedInput = false; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
    [c => { c.writeJob.separateFromDiscovery = false; }, 'SAFE_OUTPUT_WRITE_JOB_SEPARATION_REQUIRED'],
    [c => { c.writeJob.enabled = true; }, 'SAFE_OUTPUT_WRITE_JOB_SEPARATION_REQUIRED'],
    [c => { c.writeJob.requiresOwnerApproval = false; }, 'SAFE_OUTPUT_WRITE_JOB_SEPARATION_REQUIRED'],
    [c => { c.writeJob.runsAfterThreatScan = false; }, 'SAFE_OUTPUT_WRITE_JOB_SEPARATION_REQUIRED'],
    [c => { c.writeJob.permissions.pullRequests = 'read'; }, 'SAFE_OUTPUT_WRITE_JOB_SEPARATION_REQUIRED'],
    [c => { c.untrustedInput.metadataOnly = false; }, 'UNTRUSTED_INPUT_ISOLATION_REQUIRED'],
    [c => { c.untrustedInput.shellExecution = true; }, 'UNTRUSTED_INPUT_ISOLATION_REQUIRED'],
    [c => { c.untrustedInput.forwardedToWriteJob = true; }, 'UNTRUSTED_INPUT_ISOLATION_REQUIRED']
  ];
  for (const [mutate, reason] of cases) {
    const contract = clone();
    mutate(contract);
    assert.equal(verifyGhAwOnboardingContract(contract).reason, reason);
  }
  assert.equal(verifyGhAwOnboardingContract(null).reason, 'GHAW_CONTRACT_INPUT_INVALID');
});

test('pre-inference admission requires verified fresh included capacity and a zero-dollar hard stop', () => {
  const fixture = () => ({
    schemaVersion: 1,
    repository: 'Jamula/SoftwareFactory',
    repositoryId: 1471342715,
    billedAccountScope: 'verified-factory-owner-account',
    authorityVerified: true,
    entitlementVerified: true,
    accounting: {
      source: 'verified',
      isEstimated: false,
      observedAtMs: NOW,
      remainingIncludedAiCredits: 250,
      runAiCreditsRequired: 200,
      reservedIncludedAiCredits: 20,
      activeIncludedAiCredits: 10,
      reservationId: 'factory-onboarding-reservation',
      reservationScope: 'verified-factory-owner-account'
    },
    hardStopReceipt: {
      receiptId: 'verified-onboarding-hard-stop',
      provider: 'verified-billing-authority',
      includedOnly: true,
      overageDisabled: true,
      hardStopEnforced: true,
      paidUsageMicros: 0,
      observedMs: NOW,
      billedAccountScope: 'verified-factory-owner-account',
      productScopes: [
        'actions-compute',
        'artifact-storage',
        'cloud-sandbox',
        'ai-credits'
      ]
    },
    ownerAuthorization: {
      repository: 'owner/consumer',
      repositoryId: 123,
      authorized: true,
      visibility: 'public',
      observedMs: NOW
    }
  });
  const admissionInput = evidence => ({
    schemaVersion: 1,
    repository: 'Jamula/SoftwareFactory',
    repositoryId: 1471342715,
    nowMs: NOW,
    evidenceJson: JSON.stringify(evidence),
    targetRepository: 'owner/consumer',
    targetRepositoryId: 123,
    ownerAuthorized: true,
    repositoryEvidenceJson: JSON.stringify({
      repository: 'owner/consumer',
      repositoryId: 123,
      visibility: 'public',
      defaultBranch: 'main',
      observedMs: NOW
    }),
    pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA
  });

  for (const pinnedFactorySha of [
    PREVIOUS_REUSABLE_WORKFLOW_PIN_SHA,
    PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA
  ]) {
    const admitted = evaluateGhAwPreInferenceAdmission({
      ...admissionInput(fixture()),
      pinnedFactorySha
    });
    assert.equal(admitted.valid, true, admitted.reason);
    assert.equal(admitted.admitted, true);
    assert.equal(admitted.reason, 'GHAW_PRE_INFERENCE_ADMITTED');
  }

  for (const [mutate, reason] of [
    [e => { e.accounting = undefined; }, 'GHAW_PRE_INFERENCE_EVIDENCE_INVALID'],
    [e => { e.accounting.source = 'estimated'; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.accounting.isEstimated = true; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.authorityVerified = false; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.entitlementVerified = false; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.billedAccountScope = ''; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.accounting.observedAtMs = NOW - 300001; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.accounting.observedAtMs = NOW - 60001; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.accounting.remainingIncludedAiCredits = 219; },
      'GHAW_PRE_INFERENCE_CAPACITY_EXHAUSTED'],
    [e => { e.accounting.reservedIncludedAiCredits = 100; },
      'GHAW_PRE_INFERENCE_CAPACITY_EXHAUSTED'],
    [e => { e.accounting.activeIncludedAiCredits = 100; },
      'GHAW_PRE_INFERENCE_CAPACITY_EXHAUSTED'],
    [e => { e.accounting.reservationScope = 'other-account'; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.accounting.runAiCreditsRequired = 199; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.hardStopReceipt.overageDisabled = false; },
      'GHAW_PRE_INFERENCE_OVERAGE_ENABLED'],
    [e => { e.hardStopReceipt.hardStopEnforced = false; },
      'GHAW_PRE_INFERENCE_HARD_STOP_UNVERIFIED'],
    [e => { e.hardStopReceipt.paidUsageMicros = 1; },
      'GHAW_PRE_INFERENCE_PAID_USAGE_NONZERO'],
    [e => { e.hardStopReceipt.observedMs = NOW - 60001; },
      'GHAW_PRE_INFERENCE_STALE_HARD_STOP_RECEIPT'],
    [e => { e.hardStopReceipt.billedAccountScope = 'other-account'; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.hardStopReceipt.productScopes = ['ai-credits']; },
      'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED'],
    [e => { e.repositoryId = 1471342714; },
      'GHAW_PRE_INFERENCE_REPOSITORY_MISMATCH'],
    [e => { e.ownerAuthorization.authorized = false; },
      'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED'],
    [e => { e.ownerAuthorization.visibility = 'private'; },
      'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED'],
    [e => { e.ownerAuthorization.repositoryId = 124; },
      'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED'],
    [e => { e.ownerAuthorization.observedMs = NOW - 300001; },
      'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED']
  ]) {
    const evidence = fixture();
    mutate(evidence);
    const result = evaluateGhAwPreInferenceAdmission(admissionInput(evidence));
    assert.equal(result.valid, false, reason);
    assert.equal(result.admitted, false, reason);
    assert.equal(result.reason, reason);
  }
  assert.equal(
    evaluateGhAwPreInferenceAdmission({
      ...admissionInput(fixture()),
      evidenceJson: ''
    }).reason,
    'GHAW_PRE_INFERENCE_INPUT_INVALID'
  );
  assert.equal(
    evaluateGhAwPreInferenceAdmission({
      ...admissionInput(fixture()),
      ownerAuthorized: false
    }).reason,
    'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED'
  );
  assert.equal(
    evaluateGhAwPreInferenceAdmission({
      ...admissionInput(fixture()),
      evidenceJson: '{'
    }).reason,
    'GHAW_PRE_INFERENCE_EVIDENCE_INVALID'
  );
  assert.equal(
    evaluateGhAwPreInferenceAdmission(null).reason,
    'GHAW_PRE_INFERENCE_INPUT_INVALID'
  );
  assert.equal(
    evaluateGhAwPreInferenceAdmission({
      ...admissionInput(fixture()),
      repositoryEvidenceJson: JSON.stringify({
        repository: 'owner/consumer',
        repositoryId: 123,
        visibility: 'private',
        defaultBranch: 'main',
        observedMs: NOW
      })
    }).reason,
    'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED'
  );
  for (const target of [
    {targetRepository: 'Jamula/SoftwareFactory'},
    {targetRepositoryId: 1471342715}
  ]) {
    const result = evaluateGhAwPreInferenceAdmission({
      ...admissionInput(fixture()),
      ...target
    });
    assert.equal(result.reason, 'GHAW_PRE_INFERENCE_INPUT_INVALID');
    assert.equal(result.admitted, false);
  }
  for (const [repositoryEvidenceJson, reason] of [
    ['', 'GHAW_PRE_INFERENCE_INPUT_INVALID'],
    ['{', 'GHAW_PRE_INFERENCE_REPOSITORY_EVIDENCE_INVALID'],
    ['[]', 'GHAW_PRE_INFERENCE_EVIDENCE_INVALID'],
    [JSON.stringify({
      repository: 'other/consumer',
      repositoryId: 123,
      visibility: 'public',
      defaultBranch: 'main',
      observedMs: NOW
    }), 'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED'],
    [JSON.stringify({
      repository: 'owner/consumer',
      repositoryId: 124,
      visibility: 'public',
      defaultBranch: 'main',
      observedMs: NOW
    }), 'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED'],
    [JSON.stringify({
      repository: 'owner/consumer',
      repositoryId: 123,
      visibility: 'public',
      defaultBranch: 'main',
      observedMs: NOW - 300_001
    }), 'GHAW_PRE_INFERENCE_OWNER_AUTHORIZATION_REQUIRED']
  ]) {
    const result = evaluateGhAwPreInferenceAdmission({
      ...admissionInput(fixture()),
      repositoryEvidenceJson
    });
    assert.equal(result.reason, reason);
    assert.equal(result.admitted, false);
  }
  for (const [field, value] of [
    ['reservedIncludedAiCredits', -1],
    ['reservedIncludedAiCredits', 251],
    ['activeIncludedAiCredits', -1],
    ['activeIncludedAiCredits', 251]
  ]) {
    const evidence = fixture();
    evidence.accounting[field] = value;
    const result = evaluateGhAwPreInferenceAdmission(admissionInput(evidence));
    assert.equal(result.reason, 'GHAW_PRE_INFERENCE_ACCOUNTING_UNVERIFIED');
    assert.equal(result.admitted, false);
  }
  const uncatalogedPin = evaluateGhAwPreInferenceAdmission({
    ...admissionInput(fixture()),
    pinnedFactorySha: '0'.repeat(40)
  });
  assert.equal(uncatalogedPin.valid, false);
  assert.equal(uncatalogedPin.admitted, false);
  assert.equal(
    uncatalogedPin.reason,
    'GHAW_PRE_INFERENCE_FACTORY_PIN_UNVERIFIED'
  );
});

function lockJob(lockYaml, jobId) {
  const marker = `\n  ${jobId}:`;
  const start = lockYaml.indexOf(marker);
  assert.notEqual(start, -1, `missing compiled job ${jobId}`);
  const tail = lockYaml.slice(start + marker.length);
  const nextJob = tail.search(/\n  [a-z0-9_-]+:\n/i);
  return `${marker}${nextJob === -1 ? tail : tail.slice(0, nextJob)}`;
}

function yamlMappingKeys(source, mappingName) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const start = lines.indexOf(`${mappingName}:`);
  assert.notEqual(start, -1, `missing ${mappingName} mapping`);
  const keys = [];
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line.length > 0 && !/^\s/.test(line) && !line.startsWith('#')) break;
    const match = /^  ([a-z0-9_-]+):(?:\s|$)/i.exec(line);
    if (match) keys.push(match[1]);
  }
  return keys;
}

function ghAwManifest(lockYaml) {
  const line = lockYaml.match(/^# gh-aw-manifest: (.+)$/m);
  assert.ok(line, 'missing gh-aw manifest');
  return JSON.parse(line[1]);
}

function assertExecutableOnboardingLock(markdownSource, lockYamlSource) {
  const markdown = markdownSource.replace(/\r\n/g, '\n');
  const lockYaml = lockYamlSource.replace(/\r\n/g, '\n');
  const frontmatterHash = computeFrontmatterSha256(markdownSource);
  const bodyHash = computeBodySha256(markdownSource);

  assert.ok(lockYaml.includes(`"frontmatter_hash":"${frontmatterHash}"`));
  assert.ok(lockYaml.includes(`"body_hash":"${bodyHash}"`));
  assert.ok(lockYaml.includes(
    `"compiler_version":"${PINNED_GHAW_ONBOARDING_RELEASE.version}"`));
  assert.ok(lockYaml.includes(`"sha":"${PINNED_GHAW_ONBOARDING_RELEASE.commit}"`));
  assert.deepEqual(yamlMappingKeys(lockYaml, 'on'), yamlMappingKeys(markdown, 'on'));
  assert.deepEqual(yamlMappingKeys(lockYaml, 'on'), ['workflow_dispatch']);
  assert.deepEqual(
    parseDocument(lockYaml).toJS().on.workflow_dispatch.inputs.aw_context,
    {
      default: '',
      description: 'Agent caller context (Reserved for Agentic Workflows).',
      required: false,
      type: 'string'
    }
  );

  const activationJob = lockJob(lockYaml, 'activation');
  const agentJob = lockJob(lockYaml, 'agent');
  const admissionJob = lockJob(lockYaml, 'pre-inference-admission');
  const discoveryJob = lockJob(lockYaml, 'stage-0-discovery');
  const evaluationJob = lockJob(lockYaml, 'stage-0-evaluate');
  const detectionJob = lockJob(lockYaml, 'detection');
  const conclusionJob = lockJob(lockYaml, 'conclusion');
  const safeOutputsJob = lockJob(lockYaml, 'safe_outputs');
  const onboardingJobs = parseDocument(lockYaml).toJS().jobs;
  for (const job of Object.values(onboardingJobs)) {
    assert.ok(Array.isArray(job.steps) && job.steps.length > 0);
    assert.ok(job.steps.every(step =>
      step !== null && typeof step === 'object' && !Array.isArray(step)));
  }

  for (const guard of [
    "vars.FACTORY_GHAW_ENABLED == 'true'",
    "vars.FACTORY_GHAW_ONBOARDING_ENABLED == 'true'",
    'inputs.owner_authorized == true',
    "github.repository == 'Jamula/SoftwareFactory'",
    "github.repository_id == '1471342715'",
    "github.ref == 'refs/heads/main'",
    'github.ref_protected == true',
    "!endsWith(github.actor, '[bot]')"
  ]) {
    assert.ok(activationJob.includes(guard), guard);
  }
  const agentCondition = parseDocument(lockYaml).toJS().jobs.agent.if
    .trim().replace(/\s+/g, ' ');
  assert.equal(
    agentCondition,
    "(needs.activation.outputs.daily_ai_credits_exceeded != 'true' && " +
      "needs.activation.outputs.daily_ai_credits_guardrail_status != 'quota_blocked') && (false)"
  );
  assert.match(agentJob, /needs:\n      - activation\n      - pre-inference-admission/);
  assert.match(admissionJob, /^    needs: activation$/m);
  assert.match(admissionJob, /^    timeout-minutes: 5$/m);
  assert.match(admissionJob, /evaluateGhAwPreInferenceAdmission/);
  assert.match(admissionJob, /FACTORY_GHAW_ONBOARDING_ADMISSION_EVIDENCE/);
  assert.match(admissionJob, /rev-parse[\s\S]*HEAD/);
  assert.match(discoveryJob, /^    needs: pre-inference-admission$/m);
  assert.match(evaluationJob, /^    needs: stage-0-discovery$/m);
  assert.match(discoveryJob, /autonomous-onboarding-collector\.mjs/);
  const artifactUploadSteps = parseDocument(lockYaml)
    .toJS().jobs['stage-0-discovery'].steps;
  assert.ok(Array.isArray(artifactUploadSteps));
  assert.ok(artifactUploadSteps.every(step => step && typeof step === 'object'));
  const onboardingArtifactUploads = artifactUploadSteps.filter(step =>
    typeof step?.uses === 'string' &&
    step.uses.toLowerCase().startsWith('actions/upload-artifact@'));
  assert.equal(onboardingArtifactUploads.length, 1);
  const [artifactUploadStep] = onboardingArtifactUploads;
  assert.equal(artifactUploadStep.name, 'Upload review-only onboarding results');
  assert.equal(
    artifactUploadStep.if,
    "${{ always() && " +
      "(vars.GH_AW_DEFAULT_ARTIFACT_RETENTION_DAYS == '' || " +
      "vars.GH_AW_DEFAULT_ARTIFACT_RETENTION_DAYS == '1') }}"
  );
  assert.equal(
    artifactUploadStep.with['retention-days'],
    1
  );
  assert.doesNotMatch(
    discoveryJob,
    /^\s*#\s*retention-days:/m
  );
  assert.match(evaluationJob, /planned-files\.json/);
  assert.match(detectionJob,
    /needs:\n      - activation\n      - agent\n    if: always\(\) && needs\.agent\.result != 'skipped'/);
  assert.match(agentJob, /GH_AW_MAX_AI_CREDITS="100"/);
  assert.match(detectionJob, /GH_AW_MAX_AI_CREDITS="100"/);
  assert.match(activationJob, /GH_AW_MAX_DAILY_AI_CREDITS: "1000"/);
  for (const job of [agentJob, detectionJob]) {
    const creditAssignments = job.match(/GH_AW_MAX_AI_CREDITS="(\d+)"/g) ?? [];
    assert.ok(creditAssignments.length > 0);
    assert.ok(creditAssignments.every(value => value ===
      'GH_AW_MAX_AI_CREDITS="100"'));
  }

  for (const job of [agentJob, detectionJob]) {
    assert.match(job, /COPILOT_GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
    assert.doesNotMatch(job, /COPILOT_GITHUB_TOKEN: \$\{\{ secrets\./);
  }
  assert.match(lockYaml, /OTEL_EXPORTER_OTLP_ENDPOINT: http:\/\/127\.0\.0\.1:4318/);
  assert.match(lockYaml, /GH_AW_OTLP_LOGS_ENABLED: "false"/);
  assert.match(markdown,
  /name: autonomous-onboarding-review[\s\S]+retention-days: 1(?:\s*#.*)?(?:\r?\n|$)/);
  assert.doesNotMatch(lockYaml,
    /GH_AW_DEFAULT_OTLP_(?:ENDPOINT|HEADERS): \$\{\{ (?:secrets|vars)\./);
  assert.doesNotMatch(lockYaml,
    /OTEL_EXPORTER_OTLP_HEADERS: \$\{\{ (?:secrets|vars)\./);
  assert.doesNotMatch(lockYaml,
    /TARGET_REPOSITORY: \$\{\{ inputs\.target_repository \}\}/);
  assert.match(admissionJob, /GITHUB_EVENT_PATH/);
  assert.deepEqual(
    [...agentJob.matchAll(/^        # --allow-tool (.+)$/gm)].map(match => match[1]),
    [
      'github(get_commit)',
      'github(issue_read)',
      'github(list_branches)',
      'github(list_issues)',
      'github(list_pull_requests)',
      'github(pull_request_read)',
      'safeoutputs'
    ]
  );
  assert.doesNotMatch(agentJob, /--allow-all|--allow-tool .*(?:edit|execute|write)/i);
  assert.match(agentJob, /ref: "\$\{\{ github\.workflow_sha \}\}"/);
  assert.doesNotMatch(agentJob, /Checkout PR branch|checkout-pr|pull-request: true/);

  const manifest = ghAwManifest(lockYaml);
  const safeOutputTools = manifest.mcp_servers
    .find(server => server.name === 'safeoutputs')?.tools;
  assert.deepEqual(safeOutputTools, [
    'noop',
    'report_incomplete',
    'report_missing_data',
    'report_missing_tool'
  ]);
  for (const forbidden of [
    'create_issue', 'create_pull_request', 'push_to_branch', 'merge_pull_request'
  ]) {
    assert.ok(!safeOutputTools.includes(forbidden), forbidden);
    assert.doesNotMatch(lockYaml, new RegExp(`\\b${forbidden}\\b`));
  }
  assert.match(agentJob, /GH_AW_SAFE_OUTPUTS_STAGED: true/);
  assert.match(safeOutputsJob, /GH_AW_SAFE_OUTPUTS_STAGED: "true"/);
  assert.match(safeOutputsJob,
    /GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG: ".*\\"noop\\":\{\\"max\\":1/);

  assert.doesNotMatch(activationJob, /^\s+issues: write(?:\s+#.*)?$/m);
  assert.doesNotMatch(lockYaml,
    /GH_AW_(?:[A-Z0-9_]+_REPORT_AS_ISSUE|[A-Z0-9_]+_CREATE_ISSUE): "true"/);
  assert.match(activationJob, /GH_AW_BLOCKED_VERSION_REPORT_AS_ISSUE: "false"/);
  assert.match(conclusionJob, /GH_AW_FAILURE_REPORT_AS_ISSUE: "false"/);
  assert.match(conclusionJob, /GH_AW_MISSING_TOOL_CREATE_ISSUE: "false"/);
  assert.match(conclusionJob, /GH_AW_MISSING_DATA_REPORT_AS_FAILURE: "true"/);
  assert.match(conclusionJob, /GH_AW_REPORT_INCOMPLETE_CREATE_ISSUE: "false"/);
  for (const use of lockYaml.matchAll(/^\s*(?:-\s+)?uses:\s+([^\s#]+)/gm)) {
    assert.match(use[1], /@[a-f0-9]{40}$/);
  }
}

test('tracked gh-aw onboarding workflow is pinned, staged, read-only, and default-off', () => {
  const markdownSource = readFileSync(new URL(
    '../../.github/workflows/autonomous-onboarding.md',
    import.meta.url
  ), 'utf8');
  const lockYamlSource = readFileSync(new URL(
    '../../.github/workflows/autonomous-onboarding.lock.yml',
    import.meta.url
  ), 'utf8');
  const frontmatterHash = computeFrontmatterSha256(markdownSource);
  const bodyHash = computeBodySha256(markdownSource);
  const markdown = markdownSource.replace(/\r\n/g, '\n');
  const promptBody = markdown.slice(markdown.indexOf('\n---\n', 4) + 5);

  assert.match(frontmatterHash, /^[a-f0-9]{64}$/);
  assert.match(bodyHash, /^[a-f0-9]{64}$/);
  assert.match(markdown,
    /vars\.FACTORY_GHAW_ENABLED == 'true'[\s\S]+vars\.FACTORY_GHAW_ONBOARDING_ENABLED == 'true'/);
  assert.match(markdown,
    /safe-outputs:\n  staged: true\n  create-issue: false[\s\S]+report-failed-jobs: false[\s\S]+noop:/);
  assert.match(markdown,
    /activation-comments: false[\s\S]+report-failure-as-issue: false/);
  for (const output of ['report-incomplete', 'report-missing-tool',
    'report-missing-data']) {
    assert.match(markdown,
      new RegExp(`${output}:\\n    create-issue: false`));
  }
  assert.match(markdown, /max-ai-credits: 100\nmax-daily-ai-credits: 1000/);
  assert.match(markdown,
    /jobs:[\s\S]+pre-inference-admission:[\s\S]+evaluateGhAwPreInferenceAdmission/);
  assert.match(markdown, /jobs:\n  agent:\n    if: "false"/);
  assert.match(markdown,
    /OTEL_EXPORTER_OTLP_ENDPOINT: "http:\/\/127\.0\.0\.1:4318"/);
  assert.match(markdown, /GH_AW_OTLP_LOGS_ENABLED: "false"/);
  assert.match(markdown, /OTEL_EXPORTER_OTLP_HEADERS: ""/);
  assert.match(markdown,
    /pre-inference-admission:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5/);
  assert.match(markdown,
    /FACTORY_GHAW_ONBOARDING_ADMISSION_EVIDENCE: \$\{\{ secrets\.FACTORY_GHAW_ONBOARDING_ADMISSION_EVIDENCE \}\}/);
  assert.match(markdown,
    /FACTORY_GHAW_ONBOARDING_EVALUATION_EVIDENCE: \$\{\{ secrets\.FACTORY_GHAW_ONBOARDING_EVALUATION_EVIDENCE \}\}/);
  assert.doesNotMatch(markdown,
    /TARGET_REPOSITORY: \$\{\{ inputs\.target_repository \}\}/);
  assert.doesNotMatch(markdown,
    /TARGET_REPOSITORY_ID: \$\{\{ inputs\.target_repository_id \}\}/);
  assert.match(markdown, /process\.env\.GITHUB_EVENT_PATH/);
  assert.match(markdown, /AbortSignal\.timeout\(5000\)/);
  assert.match(markdown, /process\.exit\(1\)/);
  assert.doesNotMatch(promptBody,
    /\$\{\{ inputs\.(?:target_repository|target_repository_id|owner_authorized) \}\}/m);
  assert.match(markdown,
    /inputs\.owner_authorized == true/);
  assert.match(markdown,
    /checkout:\n  ref: "\$\{\{ github\.workflow_sha \}\}"\n  pull-request: false/);
  assert.match(markdown, /copilot-requests: write/);
  assert.match(markdown, /report-failed-jobs: false/);
  assert.match(markdown, /create-issue: false/);
  assert.match(markdown, /max-ai-credits: 100/);
  assert.match(markdown,
    /tools:\n  edit: false\n  bash: \[\]\n  cli-proxy: false/);
  const onSection = markdown.slice(
    markdown.indexOf('\non:'),
    markdown.indexOf('\nconcurrency:')
  );
  assert.deepEqual(
    [...onSection.matchAll(/^  ([a-z_-]+):$/gm)].map(match => match[1]),
    ['workflow_dispatch']
  );
  assert.match(markdown,
    /checkout:\n  ref: "\$\{\{ github\.workflow_sha \}\}"\n  pull-request: false\n  sparse-checkout: \|\n    \.github\n    tools\/engineering-coordinator\n    tools\/engineering-factory/);
  assert.match(markdown, /owner_authorized:[\s\S]*?default: false/);
  const expectedDispatchProfiles = [
    'baseline-95-90',
    'ios-webkit-97-90',
    'web-genealogy-95-90'
  ];
  for (const workflowSource of [markdown, lockYamlSource.replace(/\r\n/g, '\n')]) {
    const stackProfileInput = workflowSource.match(
      /^      stack_profile:\n([\s\S]*?)(?=^      \S)/m
    )?.[1] ?? '';
    assert.deepEqual(
      [...stackProfileInput.matchAll(/^          - ([a-z0-9-]+)$/gm)]
        .map(match => match[1]),
      expectedDispatchProfiles
    );
  }
  for (const permission of [
    'contents', 'issues', 'pull-requests', 'checks', 'actions'
  ]) {
    assert.match(markdown, new RegExp(`^  ${permission}: read$`, 'm'));
  }
  assert.doesNotMatch(markdown,
    /^(?:  )?(?:contents|issues|pull-requests|checks|actions):\s+write(?:\s+#.*)?$/m);
  assert.match(markdown,
    /keep `\.github\/softwarefactory-policy\.json` at `mode: "disabled"` and\s+`killSwitch: true`/);
  assert.match(markdown, /Never apply the patch, open a pull request/);
  assert.match(markdown, /LIVE_GO_TRANSITION_UNIMPLEMENTED/);
  assert.match(markdown,
    /Never interpolate inputs into shell\s+commands/);
  assertExecutableOnboardingLock(markdownSource, lockYamlSource);
  const genericVerdict = verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource
  });
  assert.equal(genericVerdict.valid, true, genericVerdict.reason);
  assert.equal(genericVerdict.reason, 'GHAW_LOCK_VERIFIED');
  assert.equal(genericVerdict.liveDispatch, false);
  assert.equal(genericVerdict.liveMerge, false);
});

test('tracked onboarding lock assertions reject executable tampering', () => {
  const markdownSource = readFileSync(new URL(
    '../../.github/workflows/autonomous-onboarding.md',
    import.meta.url
  ), 'utf8');
  const lockYamlSource = readFileSync(new URL(
    '../../.github/workflows/autonomous-onboarding.lock.yml',
    import.meta.url
  ), 'utf8');
  const normalizedLockYamlSource = lockYamlSource.replace(/\r\n/g, '\n');

  const replacements = [
    ['lock metadata', /^# gh-aw-metadata: .*$/m,
      '# gh-aw-metadata: not-json', 'INVALID_LOCK_METADATA'],
    ['frontmatter hash missing', /,"frontmatter_hash":"[a-f0-9]{64}"/,
      '', 'FRONTMATTER_HASH_MISSING'],
    ['frontmatter hash', /"frontmatter_hash":"[a-f0-9]{64}"/,
      `"frontmatter_hash":"${'0'.repeat(64)}"`, 'FRONTMATTER_HASH_MISMATCH'],
    ['body hash', /"body_hash":"[a-f0-9]{64}"/,
      `"body_hash":"${'0'.repeat(64)}"`, 'BODY_HASH_MISMATCH'],
    ['compiler version', /"compiler_version":"v\d+\.\d+\.\d+"/,
      '"compiler_version":"v0.0.0"', 'PINNED_RELEASE_MISMATCH'],
    ['trigger', /\non:\n  workflow_dispatch:/,
      '\non:\n  push:\n  workflow_dispatch:', 'TRIGGER_PARITY_MISMATCH'],
    ['commented trigger continuation',
      '# Jobs receive only their explicitly declared permissions.',
      '# Jobs receive only their explicitly declared permissions.\n' +
        '  push:\n    branches: [main]',
      'TRIGGER_PARITY_MISMATCH'],
    ['compiler reserved trigger input',
      'Agent caller context (Reserved for Agentic Workflows).',
      'Untrusted caller context.',
      'TRIGGER_PARITY_MISMATCH'],
    ['required job', '\n  stage-0-evaluate:\n',
      '\n  stage-0-evaluate-tampered:\n', 'ONBOARDING_REQUIRED_JOB_MISSING'],
    ['activation permission', '      actions: read # Read workflow runs and artifacts for workflow context.',
      '      actions: read # Read workflow runs and artifacts for workflow context.\n      issues: write',
      'ONBOARDING_ACTIVATION_GUARD_INVALID'],
    ['agent guard', '      (false)\n    runs-on:',
      '      (true)\n    runs-on:', 'ONBOARDING_AGENT_ISOLATION_INVALID'],
    ['admission dependency', '\n      - pre-inference-admission\n',
      '\n', 'ONBOARDING_AGENT_ISOLATION_INVALID'],
    ['admission gate', /\n  pre-inference-admission:\n    name: pre-inference-admission\n    needs: activation/,
      '\n  pre-inference-admission:\n    name: pre-inference-admission\n    needs: agent',
      'ONBOARDING_ADMISSION_GATE_INVALID'],
    ['evaluator DAG', 'autonomous-onboarding-collector.mjs',
      'tampered-onboarding-collector.mjs', 'ONBOARDING_EVALUATOR_DAG_INVALID'],
    ['artifact retention',
      "path: ${{ runner.temp }}/softwarefactory-onboarding-review\n" +
        "          retention-days: 1",
      "path: ${{ runner.temp }}/softwarefactory-onboarding-review\n" +
        "          retention-days: 90",
      'ONBOARDING_ARTIFACT_RETENTION_INVALID'],
    ['commented artifact retention',
      "path: ${{ runner.temp }}/softwarefactory-onboarding-review\n" +
        "          retention-days: 1",
      "path: ${{ runner.temp }}/softwarefactory-onboarding-review\n" +
        "          # retention-days: ${{ vars.GH_AW_DEFAULT_ARTIFACT_RETENTION_DAYS || '1' }}\n" +
        "          retention-days: 90",
      'ONBOARDING_ARTIFACT_RETENTION_INVALID'],
    ['duplicate artifact upload',
      /      - name: Upload review-only onboarding results\n[\s\S]+?          retention-days: 1\n/,
      match => `${match}${match}`,
      'ONBOARDING_ARTIFACT_RETENTION_INVALID'],
    ['missing discovery steps',
      /(\n  stage-0-discovery:[\s\S]*?\n)    steps:\n/,
      '$1    alternate-steps:\n',
      'INVALID_LOCK_YAML'],
    ['malformed required job step',
      /(\n  stage-0-evaluate:[\s\S]*?\n    steps:\n)(      - )/,
      '$1$2null\n      - ',
      'INVALID_LOCK_YAML'],
    ['artifact retention guard',
      "vars.GH_AW_DEFAULT_ARTIFACT_RETENTION_DAYS == '1') }}\n" +
        '        uses: actions/upload-artifact',
      "vars.GH_AW_DEFAULT_ARTIFACT_RETENTION_DAYS != '1') }}\n" +
        '        uses: actions/upload-artifact',
      'ONBOARDING_ARTIFACT_RETENTION_INVALID'],
    ['agent budget', 'GH_AW_MAX_AI_CREDITS="100"',
      'GH_AW_MAX_AI_CREDITS="101"', 'ONBOARDING_RUNTIME_BUDGET_INVALID'],
    ['detection budget', 'GH_AW_MAX_AI_CREDITS="100"',
      'GH_AW_MAX_AI_CREDITS="101"', 'ONBOARDING_RUNTIME_BUDGET_INVALID'],
    ['daily budget', /GH_AW_MAX_DAILY_AI_CREDITS: "1000"/g,
      'GH_AW_MAX_DAILY_AI_CREDITS: "1001"', 'ONBOARDING_RUNTIME_BUDGET_INVALID'],
    ['managed token', 'COPILOT_GITHUB_TOKEN: ${{ github.token }}',
      'COPILOT_GITHUB_TOKEN: ${{ secrets.COPILOT_GITHUB_TOKEN }}',
      'ONBOARDING_MANAGED_IDENTITY_REQUIRED'],
    ['public telemetry', 'OTEL_EXPORTER_OTLP_ENDPOINT: http://127.0.0.1:4318',
      'OTEL_EXPORTER_OTLP_ENDPOINT: https://telemetry.example.invalid',
      'ONBOARDING_PUBLIC_INPUT_ISOLATION_INVALID'],
    ['safe handler', '"tools":["noop","report_incomplete"',
      '"tools":["noop","create_issue","report_incomplete"',
      'ONBOARDING_SAFE_OUTPUTS_INVALID'],
    ['issue reporter', 'GH_AW_FAILURE_REPORT_AS_ISSUE: "false"',
      'GH_AW_FAILURE_REPORT_AS_ISSUE: "true"',
      'ONBOARDING_ISSUE_REPORTING_INVALID'],
    ['unpinned action', /uses: (actions\/checkout)@[a-f0-9]{40}/,
      'uses: $1@v7.0.1', 'UNPINNED_ACTION_REFERENCE']
  ];
  for (const [name, search, replacement, expectedReason] of replacements) {
    const tampered = name === 'detection budget'
      ? `${normalizedLockYamlSource.slice(0, normalizedLockYamlSource.lastIndexOf(search))}` +
        `${replacement}${normalizedLockYamlSource.slice(
          normalizedLockYamlSource.lastIndexOf(search) + search.length
        )}`
      : normalizedLockYamlSource.replace(search, replacement);
    assert.notEqual(
      tampered,
      normalizedLockYamlSource,
      `${name} fixture mutation failed`
    );
    assert.throws(
      () => assertExecutableOnboardingLock(markdownSource, tampered),
      {name: 'AssertionError'},
      `${name} tampering was accepted`
    );
    const productionVerdict = verifyGhAwWorkflowLock({
      markdownSource,
      lockYamlSource: tampered
    });
    assert.equal(productionVerdict.valid, false,
      `${name} tampering passed production lock verification`);
    assert.equal(productionVerdict.reason, expectedReason,
      `${name} tampering reached the wrong production deny path`);
  }

  const skippedAgentTampered = normalizedLockYamlSource.replaceAll(
    "needs.agent.result != 'skipped'",
    "needs.agent.result == 'skipped'"
  );
  assert.notEqual(skippedAgentTampered, normalizedLockYamlSource);
  assert.throws(
    () => assertExecutableOnboardingLock(markdownSource, skippedAgentTampered),
    {name: 'AssertionError'},
    'skipped agent tampering was accepted'
  );
  const skippedAgentVerdict = verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: skippedAgentTampered
  });
  assert.equal(skippedAgentVerdict.valid, false);
  assert.equal(skippedAgentVerdict.reason, 'ONBOARDING_SKIPPED_AGENT_GATE_INVALID');

  for (const [name, search, replacement, reason] of [
    ['activation operator', "vars.FACTORY_GHAW_ENABLED == 'true' &&",
      "vars.FACTORY_GHAW_ENABLED == 'true' ||",
      'ONBOARDING_ACTIVATION_GUARD_INVALID'],
    ['agent trailing false', ") &&\n      (false)",
      ") ||\n      (false)",
      'ONBOARDING_AGENT_ISOLATION_INVALID'],
    ['target id env input',
      'GH_AW_RUNTIME_FEATURES: ${{ vars.GH_AW_RUNTIME_FEATURES }}',
      'ONBOARDING_TARGET_COPY: ${{ github.event.inputs.target_repository_id }}',
      'ONBOARDING_PUBLIC_INPUT_ISOLATION_INVALID'],
    ['unnamed unpinned step',
      '      - name: Configure GH_HOST for enterprise compatibility',
      '      - uses: actions/checkout@main\n      - name: Configure GH_HOST for enterprise compatibility',
      'UNPINNED_ACTION_REFERENCE'],
    ['unknown job',
      '\n  conclusion:',
      '\n  unexpected-write:\n    runs-on: ubuntu-latest\n    permissions: write-all\n    steps:\n      - run: echo no\n  conclusion:',
      'ONBOARDING_REQUIRED_JOB_MISSING'],
    ['top-level write permission',
      'permissions: {}',
      'permissions: write-all',
      'INVALID_LOCK_YAML'],
    ['activation OIDC permission',
      '      id-token: none # Deny access to id-token.',
      '      id-token: write # Request an OIDC token for authenticated services.',
      'ONBOARDING_JOB_PERMISSION_INVALID'],
    ['conclusion OIDC permission',
      /(\n  conclusion:[\s\S]*?\n      id-token:) none( # Deny access to id-token\.)/,
      '$1 write$2',
      'ONBOARDING_JOB_PERMISSION_INVALID'],
    ['persisted checkout credentials',
      'persist-credentials: false',
      'persist-credentials: true',
      'CHECKOUT_CREDENTIALS_PERSISTED'],
    ['gh-aw release pin',
      `uses: github/gh-aw/actions/setup@${PINNED_GHAW_ONBOARDING_RELEASE.commit}`,
      `uses: github/gh-aw/actions/setup@${'0'.repeat(40)}`,
      'PINNED_RELEASE_MISMATCH']
  ]) {
    const tampered = normalizedLockYamlSource.replace(search, replacement);
    assert.notEqual(tampered, normalizedLockYamlSource, `${name} fixture mutation failed`);
    const verdict = verifyGhAwWorkflowLock({markdownSource, lockYamlSource: tampered});
    assert.equal(verdict.valid, false, `${name} tampering passed production verification`);
    assert.equal(verdict.reason, reason, `${name} tampering reached the wrong production deny path`);
  }
});

test('onboarding verifier normalizes compiler-only input for bare workflow_dispatch', () => {
  const markdownSource = readFileSync(new URL(
    '../../.github/workflows/autonomous-onboarding.md',
    import.meta.url
  ), 'utf8').replace(/\r\n/g, '\n');
  const lockYamlSource = readFileSync(new URL(
    '../../.github/workflows/autonomous-onboarding.lock.yml',
    import.meta.url
  ), 'utf8').replace(/\r\n/g, '\n');
  const bareMarkdown = markdownSource.replace(
    /on:\n  workflow_dispatch:\n    inputs:\n[\s\S]*?\nconcurrency:/,
    'on:\n  workflow_dispatch:\nconcurrency:'
  );
  const compilerInput = [
    'on:',
    '  workflow_dispatch:',
    '    inputs:',
    '      aw_context:',
    '        default: ""',
    '        description: "Agent caller context (Reserved for Agentic Workflows)."',
    '        required: false',
    '        type: string',
    '',
    '# Jobs receive only their explicitly declared permissions.'
  ].join('\n');
  const bareLock = lockYamlSource.replace(
    /on:\n  workflow_dispatch:\n    inputs:\n[\s\S]*?\n# Jobs receive only their explicitly declared permissions\./,
    compilerInput
  );
  assert.notEqual(bareMarkdown, markdownSource);
  assert.notEqual(bareLock, lockYamlSource);
  const missingDeclaredInputs = verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: bareLock
  });
  assert.equal(missingDeclaredInputs.valid, false);
  assert.equal(missingDeclaredInputs.reason, 'TRIGGER_PARITY_MISMATCH');
  const rehashedLock = bareLock.replace(
    /"frontmatter_hash":"[a-f0-9]{64}"/,
    `"frontmatter_hash":"${computeFrontmatterSha256(bareMarkdown)}"`
  );
  const valid = verifyGhAwWorkflowLock({
    markdownSource: bareMarkdown,
    lockYamlSource: rehashedLock
  });
  assert.equal(valid.valid, true, valid.reason);

  const unexpectedInputLock = rehashedLock.replace(
    '        type: string\n\n# Jobs receive',
    '        type: string\n      unexpected:\n        type: boolean\n\n# Jobs receive'
  );
  const invalid = verifyGhAwWorkflowLock({
    markdownSource: bareMarkdown,
    lockYamlSource: unexpectedInputLock
  });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.reason, 'TRIGGER_PARITY_MISMATCH');

  const nonMapJobsDocument = parseDocument(lockYamlSource);
  nonMapJobsDocument.set('jobs', []);
  for (const malformedJobsLock of [
    lockYamlSource.replace('\njobs:\n', '\nalternate-jobs:\n'),
    nonMapJobsDocument.toString()
  ]) {
    assert.notEqual(malformedJobsLock, lockYamlSource);
    const malformedJobs = verifyGhAwWorkflowLock({
      markdownSource,
      lockYamlSource: malformedJobsLock
    });
    assert.equal(malformedJobs.valid, false);
    assert.equal(malformedJobs.reason, 'INVALID_LOCK_YAML');
  }
});

test('Stage 2 is explicit-owner-gated, offline, and remains unimplemented for live transition', () => {
  const fixture = stage2Fixture();
  const result = evaluateAutonomousStage2Go(fixture);
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'LIVE_GO_TRANSITION_UNIMPLEMENTED');
  assert.equal(result.liveTransitionImplemented, false);
  assert.equal(result.offline, true);
  assert.equal(result.mutatesGitHub, false);
  assert.equal(result.explicitOwnerGated, true);
  assert.equal(result.consumerGoEvaluation.valid, false);

  const legacyStage1 = JSON.parse(JSON.stringify(result.stage1 ?? readyStage1()));
  delete legacyStage1.transition;
  const legacyResult = evaluateAutonomousStage2Go({
    ...fixture,
    stage1: legacyStage1
  });
  assert.equal(legacyResult.valid, false);
  assert.equal(legacyResult.reason, 'LIVE_GO_TRANSITION_UNIMPLEMENTED');

  const stage1Approval = stage2Fixture();
  stage1Approval.goApproval.targetStage = 'stage-1-shadow-pr';
  assert.equal(
    evaluateAutonomousStage2Go(stage1Approval).reason,
    'STAGE2_LIVE_DELIVERY_TARGET_REQUIRED'
  );
});

test('Stage 2 rejects synthetic, non-durable, proxy, bot, and incomplete governance evidence', () => {
  assert.equal(evaluateAutonomousStage2Go(null).reason, 'AUTONOMOUS_STAGE2_INPUT_INVALID');
  const stage1Missing = stage2Fixture();
  stage1Missing.stage1 = {valid: true};
  assert.equal(evaluateAutonomousStage2Go(stage1Missing).reason, 'STAGE1_DISABLED_PLAN_REQUIRED');
  const stage1TransitionMismatch = JSON.parse(JSON.stringify(stage2Fixture()));
  stage1TransitionMismatch.stage1.transition.ownerAuthorized = false;
  assert.equal(
    evaluateAutonomousStage2Go(stage1TransitionMismatch).reason,
    'STAGE1_DISABLED_PLAN_REQUIRED'
  );
  for (const [path, value, reason] of [
    ['synthetic', true, 'SYNTHETIC_STAGE2_EVIDENCE_FORBIDDEN'],
    ['durable', false, 'DURABLE_OWNER_APPROVAL_REQUIRED'],
    ['offline', false, 'OFFLINE_STAGE2_EVALUATION_REQUIRED'],
    ['explicitOwnerAuthorization', false, 'EXPLICIT_OWNER_AUTHORIZATION_REQUIRED'],
    ['approverType', 'bot-proxy', 'BOT_OR_PROXY_APPROVAL_FORBIDDEN'],
    ['rulesetHardened', false, 'STAGE2_GOVERNANCE_INCOMPLETE'],
    ['independentApprovedReview', false, 'STAGE2_GOVERNANCE_INCOMPLETE'],
    ['squashMergeQueueVerified', false, 'STAGE2_GOVERNANCE_INCOMPLETE'],
    ['repoScopedCredentialsVerified', false, 'STAGE2_GOVERNANCE_INCOMPLETE']
  ]) {
    const fixture = stage2Fixture();
    fixture.evidence[path] = value;
    assert.equal(evaluateAutonomousStage2Go(fixture).reason, reason, path);
  }
  const proxyEvidence = stage2Fixture();
  proxyEvidence.evidence = new Proxy(proxyEvidence.evidence, {get() { throw new Error('trap'); }});
  assert.equal(evaluateAutonomousStage2Go(proxyEvidence).reason, 'AUTONOMOUS_STAGE2_INPUT_INVALID');
});

test('Stage 2 rejects cyclic snapshots and malformed live approval identity evidence', () => {
  const cyclicApproval = stage2Fixture();
  cyclicApproval.goApproval.self = cyclicApproval.goApproval;
  assert.equal(
    evaluateAutonomousStage2Go(cyclicApproval).reason,
    'AUTONOMOUS_STAGE2_INPUT_INVALID'
  );

  for (const [path, value] of [
    ['repository', 'not-a-repository-slug'],
    ['repositoryId', 0],
    ['executionRepository', 'not-a-repository-slug'],
    ['billedAccountScope', ''],
    ['perProductAttribution', null]
  ]) {
    const fixture = stage2Fixture();
    fixture.goApproval[path] = value;
    assert.equal(
      evaluateAutonomousStage2Go(fixture).reason,
      'AUTONOMOUS_STAGE2_INPUT_INVALID',
      path
    );
  }
});

test('Stage 2 reuses consumer go approval and preserves its fail-closed reason codes', () => {
  const cases = [
    [approval => { approval.approvalChannel = 'chat-message'; }, 'CHAT_GO_APPROVAL_NOT_DURABLE'],
    [approval => { approval.stage1ShadowPrMerged = false; }, 'STAGE_1_SHADOW_PR_REQUIRED'],
    [approval => { approval.ownerRepoScopedAuthorization = false; }, 'ENROLLMENT_NOT_AUTHORIZED'],
    [approval => { approval.zeroDollarOverageHardStopVerified = false; }, 'AI_CREDIT_HARD_STOP_REQUIRED'],
    [approval => { approval.killSwitchActive = true; }, 'STOPPED']
  ];
  for (const [mutate, reason] of cases) {
    const fixture = stage2Fixture();
    mutate(fixture.goApproval);
    const result = evaluateAutonomousStage2Go(fixture);
    assert.equal(result.reason, reason);
    assert.equal(result.liveTransitionImplemented, false);
  }
});

test('Stage 2 binds Stage 1 repository and billing identity to the live go approval', () => {
  for (const [mutate, reason] of [
    [fixture => { fixture.goApproval.repository = 'synthetic/other'; }, 'STAGE1_REPOSITORY_EVIDENCE_MISMATCH'],
    [fixture => { fixture.goApproval.repository = REPOSITORY.toUpperCase(); }, 'STAGE1_REPOSITORY_EVIDENCE_MISMATCH'],
    [fixture => { fixture.goApproval.repositoryId += 1; }, 'STAGE1_REPOSITORY_EVIDENCE_MISMATCH'],
    [fixture => { fixture.goApproval.executionRepository = 'synthetic/other'; }, 'STAGE1_REPOSITORY_EVIDENCE_MISMATCH'],
    [fixture => { fixture.goApproval.executionRepository = REPOSITORY.toUpperCase(); }, 'STAGE1_REPOSITORY_EVIDENCE_MISMATCH'],
    [fixture => { fixture.stage1.policy.repository = 'synthetic/other'; }, 'STAGE1_DISABLED_PLAN_REQUIRED'],
    [fixture => { fixture.stage1.policy.repository = REPOSITORY.toUpperCase(); }, 'STAGE1_DISABLED_PLAN_REQUIRED']
  ]) {
    const fixture = stage2Fixture();
    fixture.stage1 = JSON.parse(JSON.stringify(fixture.stage1));
    mutate(fixture);
    assert.equal(
      evaluateAutonomousStage2Go(fixture).reason,
      reason
    );
  }

  for (const mutate of [
    fixture => { fixture.goApproval.billedAccountScope = 'other-account'; },
    fixture => { fixture.goApproval.perProductAttribution.actionsComputeAndStorageRepoAttributed = false; }
  ]) {
    const fixture = stage2Fixture();
    mutate(fixture);
    assert.equal(
      evaluateAutonomousStage2Go(fixture).reason,
      'STAGE1_BUDGET_EVIDENCE_MISMATCH'
    );
  }
});
