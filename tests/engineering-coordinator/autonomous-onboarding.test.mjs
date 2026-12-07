import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTONOMOUS_ONBOARDING_CONTRACT_VERSION,
  GHAW_ONBOARDING_WORKFLOW_CONTRACT,
  REQUIRED_STAGE1_COMPONENTS,
  STAGE1_ISSUE_TEMPLATE_PATH,
  evaluateAutonomousStage0,
  evaluateAutonomousStage2Go,
  planAutonomousStage1Wiring,
  verifyGhAwOnboardingContract
} from '../../tools/engineering-coordinator/autonomous-onboarding.mjs';
import {
  ONBOARDING_STACK_PROFILES,
  PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA
} from '../../tools/engineering-factory/consumer-onboarding.mjs';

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
        headSha: HEAD,
        line: profile.coverage.line,
        branch: profile.coverage.branch,
        observedAtMs: NOW - 700
      },
      budget: {
        headSha: HEAD,
        includedOnly: true,
        overageDisabled: true,
        authorityVerified: true,
        hardStopEnforced: true,
        incrementalUsdCents: 0,
        maxAiCredits: 0,
        maxDailyAiCredits: 0,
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

function readyStage1(profile = 'baseline-95-90') {
  return planAutonomousStage1Wiring({stage0: readyStage0(profile)});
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
    assert.equal(result.valid, true);
    assert.equal(result.ready, true);
    assert.equal(result.reason, 'AUTONOMOUS_STAGE0_READY');
    assert.equal(result.readOnly, true);
    assert.equal(result.offline, true);
    assert.equal(result.mutatesGitHub, false);
    assert.equal(result.incrementalSpendUsd, 0);
    assert.equal(result.readinessReport.openIssuesAudited, 1);
    assert.equal(result.readinessReport.openMilestonesAudited, 1);
    assert.equal(result.discoveryPlan.policy.mode, 'disabled');
    assert.equal(result.discoveryPlan.policy.killSwitch, true);
  }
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
    ['evidence.budget.incrementalUsdCents', 1],
    ['evidence.budget.maxAiCredits', 1],
    ['evidence.budget.maxDailyAiCredits', 1]
  ]) {
    assert.equal(
      evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {[path]: value})).reason,
      'ZERO_DOLLAR_BUDGET_REQUIRED'
    );
  }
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

  const malformedIssue = stage0Fixture();
  delete malformedIssue.evidence.issues.issues[0].body;
  assert.equal(evaluateAutonomousStage0(malformedIssue).reason, 'ISSUE_MILESTONE_AUDIT_INVALID');

  const closedIssue = stage0Fixture();
  closedIssue.evidence.issues.issues[0].state = 'closed';
  assert.equal(evaluateAutonomousStage0(closedIssue).reason, 'CLOSED_ISSUE_EVIDENCE_REJECTED');

  const closedMilestone = stage0Fixture();
  closedMilestone.evidence.issues.milestones[0].state = 'closed';
  assert.equal(evaluateAutonomousStage0(closedMilestone).reason, 'CLOSED_MILESTONE_EVIDENCE_REJECTED');
});

test('Stage 0 preserves discovered coverage, checks, reviewers, and existing-file conflicts', () => {
  assert.equal(
    evaluateAutonomousStage0(stage0Fixture('baseline-95-90', {
      'evidence.coverage.line': 94
    })).reason,
    'COVERAGE_GATE_WEAKENED'
  );
  const weakChecks = stage0Fixture();
  weakChecks.evidence.ruleset.requiredChecks.push({name: 'private-gate', appId: 7788});
  assert.equal(evaluateAutonomousStage0(weakChecks).reason, 'REQUIRED_CHECK_GATE_WEAKENED');
  const weakReviewers = stage0Fixture();
  weakReviewers.evidence.ruleset.reviewers.push('required-owner');
  assert.equal(evaluateAutonomousStage0(weakReviewers).reason, 'REVIEW_GATE_WEAKENED');
  const conflict = stage0Fixture();
  conflict.discovery.discoveredRepository.existingFiles = ['.github/softwarefactory-policy.json'];
  assert.equal(evaluateAutonomousStage0(conflict).reason, 'EXISTING_FILE_CONFLICT');
});

test('Stage 1 creates a disabled-at-rest zero-copy plan with one-commit rollback', () => {
  for (const profile of ['baseline-95-90', 'web-genealogy-95-90']) {
    const result = readyStage1(profile);
    assert.equal(result.valid, true);
    assert.equal(result.reason, 'AUTONOMOUS_STAGE1_DISABLED_PLAN_READY');
    assert.equal(result.copiedEngineFiles, 0);
    assert.equal(result.overwrittenExistingFiles, 0);
    assert.equal(result.incrementalSpendUsd, 0);
    assert.equal(result.policy.mode, 'disabled');
    assert.equal(result.policy.killSwitch, true);
    assert.equal(result.rollbackPlan.commitsToRevert, 1);
    assert.ok(result.plannedFiles.some(file => file.path === STAGE1_ISSUE_TEMPLATE_PATH));
    assert.ok(result.plannedFiles.every(file => !/\.(?:mjs|cs)$/i.test(file.path)));
    assert.deepEqual([...result.selectedComponents], [...REQUIRED_STAGE1_COMPONENTS, 'copilot-setup-steps']);
  }
});

test('Stage 1 rejects mutations, weak rollback, unsupported selection, and issue-template conflicts', () => {
  const stage0 = readyStage0();
  assert.equal(
    planAutonomousStage1Wiring({stage0, proposedMutations: ['.github/workflows/live.yml']}).reason,
    'PROTECTED_PATH_MUTATION_FORBIDDEN'
  );
  assert.equal(
    planAutonomousStage1Wiring({stage0, proposedMutations: ['docs/live.md']}).reason,
    'AUTONOMOUS_STAGE1_MUTATION_FORBIDDEN'
  );
  assert.equal(
    planAutonomousStage1Wiring({stage0, rollbackCommits: 2}).reason,
    'ONE_COMMIT_ROLLBACK_REQUIRED'
  );
  assert.equal(planAutonomousStage1Wiring(null).reason, 'AUTONOMOUS_STAGE1_INPUT_INVALID');
  assert.equal(
    planAutonomousStage1Wiring({stage0: {valid: false}}).reason,
    'STAGE0_REQUIRED'
  );

  const missingSnapshot = {...readyStage0()};
  delete missingSnapshot.discoveryPlan;
  assert.equal(
    planAutonomousStage1Wiring({stage0: missingSnapshot}).reason,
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
    planAutonomousStage1Wiring({stage0: invalidSnapshot}).reason,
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
    planAutonomousStage1Wiring({stage0: copiedEngine}).reason,
    'COPIED_ENGINE_FILE_FORBIDDEN'
  );
  const weakenedSnapshot = {...readyStage0()};
  weakenedSnapshot.discoveryPlan = {
    ...weakenedSnapshot.discoveryPlan,
    policy: {...weakenedSnapshot.discoveryPlan.policy, mode: 'shadow'}
  };
  assert.equal(
    planAutonomousStage1Wiring({stage0: weakenedSnapshot}).reason,
    'LOCAL_GATE_WEAKENED'
  );

  const incomplete = stage0Fixture();
  incomplete.discovery.optInComponents = ['copilot-setup-steps'];
  assert.equal(
    planAutonomousStage1Wiring({stage0: evaluateAutonomousStage0(incomplete)}).reason,
    'STAGE1_COMPONENT_SELECTION_INCOMPLETE'
  );

  const remote = stage0Fixture();
  remote.discovery.optInComponents.push('remote-mcp');
  assert.equal(
    planAutonomousStage1Wiring({stage0: evaluateAutonomousStage0(remote)}).reason,
    'REMOTE_MCP_OUTSIDE_STAGE1_SCOPE'
  );

  const templateConflict = stage0Fixture();
  templateConflict.discovery.discoveredRepository.existingFiles = [STAGE1_ISSUE_TEMPLATE_PATH];
  assert.equal(
    planAutonomousStage1Wiring({stage0: evaluateAutonomousStage0(templateConflict)}).reason,
    'EXISTING_FILE_CONFLICT'
  );
});

test('gh-aw contract is verified only when disabled, staged, separated, capped, and isolated', () => {
  assert.equal(verifyGhAwOnboardingContract(GHAW_ONBOARDING_WORKFLOW_CONTRACT).valid, true);
  const clone = () => JSON.parse(JSON.stringify(GHAW_ONBOARDING_WORKFLOW_CONTRACT));
  const cases = [
    [c => { c.enabled = true; }, 'GHAW_WORKFLOW_MUST_DEFAULT_OFF'],
    [c => { c.safeOutputs.staged = false; }, 'SAFE_OUTPUTS_STAGING_REQUIRED'],
    [c => { c.safeOutputs.maxAiCredits = 1; }, 'ZERO_DOLLAR_AI_CREDIT_CAP_REQUIRED'],
    [c => { c.safeOutputs.maxDailyAiCredits = 1; }, 'ZERO_DOLLAR_AI_CREDIT_CAP_REQUIRED'],
    [c => { c.discoveryJob.permissions.contents = 'write'; }, 'READ_ONLY_DISCOVERY_JOB_REQUIRED'],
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

  const stage1Approval = stage2Fixture();
  stage1Approval.goApproval.targetStage = 'stage-1-shadow-pr';
  assert.equal(
    evaluateAutonomousStage2Go(stage1Approval).reason,
    'LIVE_GO_TRANSITION_UNIMPLEMENTED'
  );
});

test('Stage 2 rejects synthetic, non-durable, proxy, bot, and incomplete governance evidence', () => {
  assert.equal(evaluateAutonomousStage2Go(null).reason, 'AUTONOMOUS_STAGE2_INPUT_INVALID');
  const stage1Missing = stage2Fixture();
  stage1Missing.stage1 = {valid: true};
  assert.equal(evaluateAutonomousStage2Go(stage1Missing).reason, 'STAGE1_DISABLED_PLAN_REQUIRED');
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
