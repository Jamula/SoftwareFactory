import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import {
  defaultSoftwareFactoryTestInventory
} from '../../tools/engineering-factory/contract-routing.mjs';
import { buildReadOnlyOnboardingPlan, evaluateConsumerOnboardingSuccess } from '../../tools/engineering-factory/consumer-onboarding.mjs';
import {
  ALLOWED_MCP_BIND_HOSTS,
  ALLOWED_MCP_LOOPBACK_HOSTNAMES,
  CONNECTOR_PROTOCOL_VERSION,
  CONNECTOR_ROLES,
  CROSS_MODEL_MODES,
  DEFAULT_MCP_HTTP_HOST,
  DEFAULT_MCP_HTTP_PORT,
  FORBIDDEN_CONTROL_PLANE_PATHS,
  MAX_MCP_FRAMED_LINES,
  MAX_MCP_REQUEST_BYTES,
  MCP_CONNECTOR_TOOLS,
  MCP_HEALTHZ_PATH,
  MCP_HTTP_ENDPOINT_PATH,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  PROVIDER_ADAPTERS,
  SUPPORTED_MCP_TRANSPORTS,
  SUPPORTED_PROVIDER_FAMILIES,
  bindOnboardingSuccessToPlan,
  createCopilotOnlyRollbackState,
  createMcpHttpServer,
  evaluateCrossModelReviewEligibility,
  handleMcpConnectorRequest,
  handleMcpFetchRequest,
  hasOnboardingPlanSuccessMismatch,
  isValidTraceparent,
  processMcpFramedMessages,
  runMcpCli,
  runMcpStdioCli,
  startMcpStdioServer,
  validateMcpConnectorEnrollment,
  validateMultiAgentConnectorConfig
} from '../../tools/engineering-factory/mcp-agent-connector.mjs';

const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const OTHER_SHA = 'c'.repeat(40);
const VALID_TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
const FACTORY_REPO_ID = 1471342715;
const CONSUMER_REPO_ID = 22001100;
const NOW_MS = 1_795_740_000_000;
const HYPHEN = '-';
const GHP = ['gh', 'p_'].join('');
const GHO = ['gh', 'o_'].join('');
const GHU = ['gh', 'u_'].join('');
const GHS = ['gh', 's_'].join('');
const GHR = ['gh', 'r_'].join('');
const GHPAT = ['github', '_pat_'].join('');
const SK = ['s', 'k-'].join('');
const SK_ANT = `${SK}ant-`;

const mcpCall = (name, args, context = authorizedContext()) => handleMcpConnectorRequest({
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args }
}, context).result;

test('new read-only tools enforce enrollment, trusted lanes, identities and stricter coverage', () => {
  const task = { id: 1, lane: 'api', state: 'approved', priority: 1, dependencies: [], paths: ['src/api/x.mjs'] };
  const plan = mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [task] });
  assert.equal(plan.isError, false);
  assert.equal(plan.structuredContent.reason, 'SHADOW_PLAN');
  assert.equal(plan.structuredContent.scheduled.length, 1);
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, dependencies: [1] }] }).structuredContent.reason, 'DEPENDENCY_CYCLE');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, paths: ['.github/workflows/x.yml'] }] }).structuredContent.reason, 'INVALID_OR_PROTECTED_PATH');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, paths: ['src/api/build.lock.yml'] }] }).structuredContent.reason, 'INVALID_OR_PROTECTED_PATH');
  for (const path of ['src/api', 'src/api/build.v1']) {
    assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, paths: [path] }] }).structuredContent.reason, 'TRUSTED_FILE_INVENTORY_REQUIRED');
  }
  const noInventory = authorizedContext();
  delete noInventory.authorizedRepositories[1].trustedFiles;
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [task] }, noInventory).structuredContent.reason, 'TRUSTED_FILE_INVENTORY_REQUIRED');
  assert.equal(mcpCall('plan_disjoint_lanes', {
    repositoryId: CONSUMER_REPO_ID, tasks: [task], trustedFiles: ['src/api/x.mjs']
  }, noInventory).structuredContent.reason, 'INVALID_PLAN_ARGUMENTS');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [],
    active: [{ id: 2, lane: 'api', paths: ['src/api/build.v1'] }]
  }).structuredContent.reason, 'TRUSTED_FILE_INVENTORY_REQUIRED');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [], active: [{ id: 2, lane: 'api', paths: ['src/api/build.lock.yml'] }] }).structuredContent.reason, 'INVALID_OR_PROTECTED_PATH');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, paths: [] }] }).structuredContent.reason, 'INVALID_OR_PROTECTED_PATH');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, lane: 'unenrolled' }] }).structuredContent.reason, 'UNENROLLED_LANE_WORK');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, lane: 123 }] }).structuredContent.reason, 'UNENROLLED_LANE_WORK');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [{ ...task, lane: 'docs' }] }).structuredContent.reason, 'UNENROLLED_LANE_WORK');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [task], policy: { repository: 'Other/Repo' } }).structuredContent.reason, 'INVALID_PLAN_POLICY');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [task], policy: { defaultBranch: 'trunk' } }).structuredContent.reason, 'INVALID_PLAN_POLICY');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [task], policy: { coverage: { line: 95, branch: 90 } } }).structuredContent.reason, 'INVALID_PLAN_POLICY');
  const laneOnlyPlanCtx = {
    authorizedRepositories: [{
      repositoryId: CONSUMER_REPO_ID,
      repository: 'Synthetic/Spellbook',
      lanes: [{ id: 'api', specialist: 'api', owners: ['src/api'] }],
      trustedFiles: ['src/api/x.mjs', 'docs/guide.md']
    }]
  };
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [task] }, laneOnlyPlanCtx).structuredContent.reason, 'SHADOW_PLAN');
  const nineLaneCtx = {
    authorizedRepositories: [{
      repositoryId: CONSUMER_REPO_ID,
      repository: 'Synthetic/Spellbook',
      lanes: Array.from({ length: 9 }, (_, idx) => ({
        id: `lane-${idx + 1}`,
        specialist: 'api',
        owners: [`src/l${idx + 1}`]
      })),
      trustedFiles: ['src/l9/item.mjs']
    }]
  };
  assert.equal(validateMcpConnectorEnrollment(nineLaneCtx.authorizedRepositories), true);
  assert.equal(mcpCall('plan_disjoint_lanes', {
    repositoryId: CONSUMER_REPO_ID,
    tasks: [{ id: 1, lane: 'lane-9', state: 'approved', priority: 1, dependencies: [], paths: ['src/l9/item.mjs'] }]
  }, nineLaneCtx).structuredContent.reason, 'SHADOW_PLAN');
  assert.equal(mcpCall('plan_disjoint_lanes', {
    repositoryId: CONSUMER_REPO_ID,
    tasks: [{ ...task, lane: 'docs', paths: ['docs/guide.md'] }]
  }, laneOnlyPlanCtx).structuredContent.reason, 'UNENROLLED_LANE_WORK');
  const conflictingRosterCtx = authorizedContext();
  conflictingRosterCtx.authorizedRepositories[1].lanes = [{ id: 'api', specialist: 'api', owners: ['src/api'] }];
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [task] }, conflictingRosterCtx).structuredContent.reason, 'LANE_ROSTER_CONFLICT');
  assert.equal(mcpCall('get_repo_knowledge_map', { repositoryId: CONSUMER_REPO_ID, revision: HEAD_SHA, nowMs: NOW_MS }, conflictingRosterCtx).structuredContent.reason, 'LANE_ROSTER_CONFLICT');
  const factoryConflictCtx = authorizedContext();
  factoryConflictCtx.authorizedRepositories[0].lanes = [{ id: 'api', specialist: 'api', owners: ['src/api'] }];
  assert.equal(mcpCall('get_repo_knowledge_map', { repositoryId: FACTORY_REPO_ID, revision: HEAD_SHA, nowMs: NOW_MS }, factoryConflictCtx).structuredContent.reason, 'LANE_ROSTER_CONFLICT');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: FACTORY_REPO_ID, tasks: [] }, factoryConflictCtx).structuredContent.reason, 'LANE_ROSTER_CONFLICT');
  const badEnrolledLanesCtx = {
    authorizedRepositories: [{ repositoryId: CONSUMER_REPO_ID, repository: 'Synthetic/Spellbook', lanes: [] }]
  };
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [] }, badEnrolledLanesCtx).structuredContent.reason, 'INVALID_LANE_OWNERSHIP');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: FACTORY_REPO_ID, tasks: [] }).structuredContent.reason, 'NO_READY_WORK');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: 1, tasks: [] }).structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [] }, {}).structuredContent.reason, 'AUTHORIZATION_CONTEXT_INVALID');
  assert.equal(mcpCall('plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID }, authorizedContext()).structuredContent.reason, 'INVALID_PLAN_ARGUMENTS');
  const discovery = {
    repository: 'Synthetic/Spellbook', repositoryId: CONSUMER_REPO_ID,
    pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9',
    stackProfile: 'baseline-95-90'
  };
  const onboarding = mcpCall('build_consumer_onboarding_plan', { repositoryId: CONSUMER_REPO_ID, discovery });
  assert.equal(onboarding.isError, true);
  assert.equal(onboarding.structuredContent.reason, 'LOCAL_GATE_BELOW_ENROLLMENT');
  const factoryOnly = { authorizedRepositories: [{ repositoryId: FACTORY_REPO_ID, repository: 'Jamula/SoftwareFactory' }] };
  assert.equal(mcpCall('build_consumer_onboarding_plan', { repositoryId: CONSUMER_REPO_ID, discovery }, factoryOnly).structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');
  assert.equal(mcpCall('build_consumer_onboarding_plan', {
    repositoryId: CONSUMER_REPO_ID, discovery, authorizedRepositories: authorizedContext().authorizedRepositories
  }, factoryOnly).structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');
  const strictProfile = mcpCall('build_consumer_onboarding_plan', {
    repositoryId: CONSUMER_REPO_ID, discovery: { ...discovery, stackProfile: 'strict-up-to-date-migration-gated' }
  });
  assert.equal(strictProfile.structuredContent.reason, 'DEFAULT_BRANCH_MISMATCH');
  const existing = mcpCall('build_consumer_onboarding_plan', {
    repositoryId: CONSUMER_REPO_ID,
    discovery: { ...discovery, discoveredRepository: {
      defaultBranch: 'main', mergeMethod: 'squash', checks: [{ name: 'build-test', appId: 12345 }],
      reviewers: ['synthetic-reviewer'], owners: [{ prefix: 'src/', owner: 'synthetic-owner' }],
      coverage: { line: 99, branch: 93 }, maxConcurrency: 1, existingFiles: []
    } }
  });
  assert.equal(existing.isError, false);
  assert.deepEqual(existing.structuredContent.plan.policy.coverage, { line: 99, branch: 93 });
  assert.equal(existing.structuredContent.plan.localGates.minBranchCoverage, 93);
  const missingEvidence = structuredClone(discovery);
  missingEvidence.stricterCoverageThresholds = { line: 98, branch: 95 };
  assert.equal(mcpCall('build_consumer_onboarding_plan', { repositoryId: CONSUMER_REPO_ID, discovery: missingEvidence }).structuredContent.reason, 'LOCAL_GATE_BELOW_ENROLLMENT');
  assert.equal(mcpCall('build_consumer_onboarding_plan', { repositoryId: CONSUMER_REPO_ID, discovery: { ...discovery, repository: 'Other/Repo' } }).structuredContent.reason, 'INVALID_ONBOARDING_ARGUMENTS');
  assert.equal(mcpCall('build_consumer_onboarding_plan', { repositoryId: CONSUMER_REPO_ID, discovery: { ...discovery, stricterCoverageThresholds: { line: 95, branch: 90 } } }).structuredContent.reason, 'COVERAGE_FLOOR_VIOLATION');
  assert.equal(mcpCall('build_consumer_onboarding_plan', { repositoryId: CONSUMER_REPO_ID, discovery, success: {} }).isError, true);
  const selection = {
    repositoryId: CONSUMER_REPO_ID, repositorySlug: 'Synthetic/Spellbook', expectedHeadSha: HEAD_SHA,
    nowMs: NOW_MS, targetComponent: 'api', specialistRole: 'api',
    changedPaths: ['src/api/x.mjs'], guidanceEntries: [], curatedLessons: []
  };
  const selected = mcpCall('select_scoped_guidance_and_lessons', selection);
  assert.equal(selected.isError, false);
  assert.deepEqual(selected.structuredContent.effectiveGates, { minLineCoveragePct: 97, minBranchCoveragePct: 92 });
  assert.equal(mcpCall('select_scoped_guidance_and_lessons', { ...selection, repositorySlug: 'Other/Repo' }).structuredContent.reason, 'CROSS_REPO_ACCESS_DENIED');
  assert.equal(mcpCall('select_scoped_guidance_and_lessons', { ...selection, expectedHeadSha: OTHER_SHA }).structuredContent.reason, 'STALE_CONTEXT');
  assert.equal(mcpCall('select_scoped_guidance_and_lessons', { ...selection, policy: { minLineCoveragePct: 95 } }).structuredContent.reason, 'COVERAGE_FLOOR_VIOLATION');
  assert.equal(mcpCall('select_scoped_guidance_and_lessons', { ...selection, policy: [] }).structuredContent.reason, 'INVALID_SELECTION_INPUT');
  assert.equal(mcpCall('select_scoped_guidance_and_lessons', { ...selection, guidanceEntries: [{ text: `${GHP}fake` }] }).structuredContent.reason, 'INVALID_OR_SECRET_ARGUMENTS');
  assert.equal(mcpCall('get_factory_board_snapshot', { repositoryId: FACTORY_REPO_ID }).structuredContent.reason, 'BOARD_TRANSPORT_REQUIRED');
  assert.equal(mcpCall('get_factory_board_snapshot', { repositoryId: FACTORY_REPO_ID, repository: 'Other/Repo' }).structuredContent.reason, 'INVALID_BOARD_ARGUMENTS');
});

test('all advertised array schemas declare item types and tool schemas are deeply frozen', () => {
  const visit = schema => {
    assert.equal(Object.isFrozen(schema), true);
    if (schema.type === 'array') {
      assert.ok(schema.items, 'array items are required by MCP clients');
      visit(schema.items);
    }
    if (schema.properties) {
      assert.equal(Object.isFrozen(schema.properties), true);
      Object.values(schema.properties).forEach(visit);
    }
    if (schema.required) assert.equal(Object.isFrozen(schema.required), true);
  };
  for (const tool of MCP_CONNECTOR_TOOLS) {
    assert.equal(Object.isFrozen(tool), true);
    visit(tool.inputSchema);
  }
});

function syntheticOnboardingPackage(repository, repositoryId, localLine = 98, localBranch = 95, stackProfile = 'baseline-95-90', policyOverrides = {}) {
  const plan = buildReadOnlyOnboardingPlan({
    repository, repositoryId, pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9',
    stackProfile, stricterCoverageThresholds: stackProfile === 'baseline-95-90'
      ? { line: 98, branch: 95 } : { line: 100, branch: 100 }
  });
  assert.equal(plan.valid, true);
  const policy = { ...structuredClone(plan.policy), ...policyOverrides };
  const candidate = {
    policySource: 'trusted-default-branch', repository, issue: 10, pr: 20,
    head: HEAD_SHA, observedHead: HEAD_SHA, base: BASE_SHA, observedBase: BASE_SHA,
    baseBranch: policy.defaultBranch, rateLimited: false, remainingCredits: 25, activeCount: 0,
    providerReady: true, risk: 'low', priority: 1, paths: [`${policy.owners[0].prefix}index.ts`],
    dependencies: [], acceptanceComplete: true, baseCompatible: true, mainHealthy: true,
    threadsResolved: true, securityClear: true,
    coverage: { head: HEAD_SHA, ...policy.coverage, complete: true },
    checks: policy.checks.map(check => ({ ...check, head: HEAD_SHA, status: 'completed', conclusion: 'success' })),
    author: 'synthetic-author', agent: 'synthetic-agent',
    reviews: [{ reviewer: policy.reviewers[0], head: HEAD_SHA, state: 'APPROVED' }]
  };
  const credentialId = plan.rollbackPlan.revokeCredentialId;
  return {
    contractVersion: plan.contractVersion, repositoryId, stackProfile: plan.stackProfile,
    ownerAuthorized: true, migrationFreezeClear: true, autoActivate: false, productionDeployEnabled: false,
    workflowPin: structuredClone(plan.workflowPin), policy,
    localGates: { ...structuredClone(plan.localGates), minLineCoverage: localLine, minBranchCoverage: localBranch },
    credentials: {
      credentialId, scope: 'repo-read-only-shadow', allowedRepositories: [repository],
      sharedAdminToken: false, persistedInCheckout: false
    },
    replaySuite: {
      eligibleCandidate: candidate,
      staleReview: { ...candidate, reviews: [{ reviewer: policy.reviewers[0], head: BASE_SHA, state: 'APPROVED' }] },
      dismissedReview: { ...candidate, reviews: [{ reviewer: policy.reviewers[0], head: HEAD_SHA, state: 'DISMISSED' }] },
      commentedBotReview: { ...candidate, reviews: [{ reviewer: 'copilot-pull-request-reviewer[bot]', head: HEAD_SHA, state: 'COMMENTED', summaryDisposition: 'clear' }] },
      wrongRepository: { ...candidate, repository: 'Synthetic/Foreign' },
      missingQuota: { ...candidate, remainingCredits: 0 },
      killSwitchPolicy: { ...policy, mode: 'shadow', killSwitch: true }
    },
    rollback: {
      disableMode: 'disabled', killSwitch: true, revokeCredentialId: credentialId,
      revertWorkflowPinPrRequired: true, queuedLiveMutations: 0
    }
  };
}

function syntheticSuccess(pkg, peer) {
  return {
    synthetic: true, onboardingPrMerged: true,
    usability: {
      mandatorySettingsCount: 4, generatedFileCount: 2, discoveryAndPlanDurationMs: 15,
      basicIntegrationDurationMs: 300000, overwrittenExistingFiles: 0, competingBacklogsCreated: 0,
      mandatoryExternalServices: 0, incrementalBilledUsdCents: 0
    },
    governance: {
      authoritativeBacklog: 'github-issues', allowCommentedBotApproval: false,
      independentApprovedReviewRequired: true, perRepoAiCreditHardStop: true, paidOverageAllowed: false
    },
    existingGates: {
      lineCoverage: 95, branchCoverage: 90, requiredChecks: pkg.localGates.requiredChecks, maxConcurrency: 1
    },
    onboardingPackage: pkg,
    peerRegistry: [{ repository: peer.policy.repository, repositoryId: peer.repositoryId, credentialId: peer.credentials.credentialId }],
    rollbackProof: {
      commitsToRevert: 1, factoryRepositoryUntouched: true,
      rollbackReceipt: {
        repository: pkg.policy.repository, postPolicy: structuredClone(pkg.policy),
        revokedCredentialId: pkg.credentials.credentialId, pinRevertedViaReviewedPr: true, queuedLiveMutations: 0
      },
      cohortPackages: [structuredClone(pkg), structuredClone(peer)]
    }
  };
}

test('onboarding success preserves enrolled local gates and accepts only safe credential metadata', () => {
  const peer = syntheticOnboardingPackage('Synthetic/Peer', CONSUMER_REPO_ID + 1);
  const weak = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 96, 91);
  const success = syntheticSuccess(weak, peer);
  assert.equal(evaluateConsumerOnboardingSuccess(success).valid, true);
  const discovery = {
    repository: weak.policy.repository, repositoryId: CONSUMER_REPO_ID,
    pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9', stackProfile: 'baseline-95-90',
    discoveredRepository: {
      defaultBranch: 'main', mergeMethod: 'squash', checks: [{ name: 'build-test', appId: 12345 }],
      reviewers: ['synthetic-reviewer'], owners: [{ prefix: 'src/', owner: 'synthetic-owner' }],
      coverage: { line: 97, branch: 92 }, maxConcurrency: 1, existingFiles: []
    }
  };
  const args = { repositoryId: CONSUMER_REPO_ID, discovery, success };
  assert.equal(mcpCall('build_consumer_onboarding_plan', args).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  for (const [line, branch] of [[96, 92], [97, 91]]) {
    const weakGate = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, line, branch);
    assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: syntheticSuccess(weakGate, peer) }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
    const partial = { ...syntheticSuccess(weakGate, peer), requireAutonomousAcceptance: true };
    assert.equal(evaluateConsumerOnboardingSuccess(partial).shadowOnboarded, true);
    assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: partial }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  }
  const good = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 97, 92);
  const accepted = mcpCall('build_consumer_onboarding_plan', { ...args, success: syntheticSuccess(good, peer) });
  assert.equal(accepted.isError, false);
  assert.equal(accepted.structuredContent.success.valid, true);
  assert.equal(accepted.structuredContent.success.accepted, false);
  const validPartial = mcpCall('build_consumer_onboarding_plan', { ...args, success: {
    ...syntheticSuccess(good, peer), requireAutonomousAcceptance: true
  } });
  assert.equal(validPartial.isError, true);
  assert.equal(validPartial.structuredContent.success.shadowOnboarded, true);
  assert.equal(validPartial.structuredContent.success.reason, 'AUTONOMOUS_PROOF_REQUIRED');
  for (const changed of [
    { coverage: { line: 99, branch: 92 } },
    { coverage: { line: 97, branch: 93 } },
    { checks: [{ name: 'build-test', appId: 12345 }, { name: 'additional-gate', appId: 555 }] }
  ]) {
    const stricter = { ...discovery, discoveredRepository: { ...discovery.discoveredRepository, ...changed } };
    for (const proof of [syntheticSuccess(good, peer), { ...syntheticSuccess(good, peer), requireAutonomousAcceptance: true }]) {
      assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, discovery: stricter, success: proof }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
    }
  }
  const loose = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 97, 92);
  loose.localGates.maxConcurrency = 2;
  const looseSuccess = syntheticSuccess(loose, peer);
  looseSuccess.existingGates.maxConcurrency = 2;
  assert.equal(evaluateConsumerOnboardingSuccess(looseSuccess).valid, true);
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: looseSuccess }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  const invalidPlan = { ...discovery, pinnedFactorySha: HEAD_SHA };
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, discovery: invalidPlan, success: syntheticSuccess(good, peer) }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  const wrongBranch = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 100, 100, 'strict-up-to-date-migration-gated');
  const branchSuccess = syntheticSuccess(wrongBranch, peer);
  assert.equal(evaluateConsumerOnboardingSuccess(branchSuccess).valid, true);
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: branchSuccess }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  const other = syntheticOnboardingPackage('Synthetic/Other', CONSUMER_REPO_ID + 2, 97, 92);
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: {
    ...syntheticSuccess(other, peer), requireAutonomousAcceptance: true
  } }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  for (const policyOverrides of [
    { reviewers: ['synthetic-unapproved-reviewer'] },
    { reviewers: ['synthetic-reviewer', 'synthetic-unapproved-reviewer'] },
    { owners: [{ prefix: 'src/', owner: 'synthetic-unapproved-owner' }] },
    { owners: [{ prefix: 'src/', owner: 'synthetic-owner' }, { prefix: 'other/', owner: 'synthetic-other-owner' }] },
    { mergeMethod: 'merge' },
    { creditLimit: 101 },
    { riskClasses: ['low', 'high', 'extra-risk'] }
  ]) {
    const changed = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 97, 92, 'baseline-95-90', policyOverrides);
    for (const proof of [syntheticSuccess(changed, peer), { ...syntheticSuccess(changed, peer), requireAutonomousAcceptance: true }]) {
      const evaluated = evaluateConsumerOnboardingSuccess(proof);
      assert.equal(evaluated.valid || evaluated.shadowOnboarded, true);
      assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: proof }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
    }
  }
  const caseOnly = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 97, 92, 'baseline-95-90', { reviewers: ['SYNTHETIC-REVIEWER'] });
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: syntheticSuccess(caseOnly, peer) }).isError, false);
  const alternateProfile = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 97, 92, 'web-genealogy-95-90');
  assert.equal(evaluateConsumerOnboardingSuccess(syntheticSuccess(alternateProfile, peer)).valid, true);
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: syntheticSuccess(alternateProfile, peer) }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  const alternatePin = { ...discovery, pinnedFactorySha: HEAD_SHA, pinnedCheckoutSha: BASE_SHA, observedCheckoutRef: BASE_SHA };
  assert.equal(buildReadOnlyOnboardingPlan(alternatePin).valid, true);
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, discovery: alternatePin, success: syntheticSuccess(good, peer) }).structuredContent.reason, 'ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
  const bad = syntheticSuccess(good, peer);
  bad.onboardingPackage.credentials.sharedAdminToken = true;
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: bad }).structuredContent.reason, 'INVALID_OR_SECRET_ARGUMENTS');
  const secret = syntheticSuccess(good, peer);
  secret.onboardingPackage.credentials.credentialId = `${GHP}fake`;
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: secret }).structuredContent.reason, 'INVALID_OR_SECRET_ARGUMENTS');
  const collision = syntheticSuccess(good, peer);
  collision.onboardingPackage.credentialMetadata = { value: `${GHP}fake` };
  assert.equal(mcpCall('build_consumer_onboarding_plan', { ...args, success: collision }).structuredContent.reason, 'INVALID_OR_SECRET_ARGUMENTS');
});

test('operator enrollment is structurally validated without weakening repository boundaries', () => {
  const entries = authorizedContext().authorizedRepositories;
  assert.equal(validateMcpConnectorEnrollment(entries), true);
  assert.equal(validateMcpConnectorEnrollment(null), false);
  assert.equal(validateMcpConnectorEnrollment([]), false);
  assert.equal(validateMcpConnectorEnrollment([{ repositoryId: FACTORY_REPO_ID, repository: 'Synthetic/Other' }]), false);
  assert.equal(validateMcpConnectorEnrollment([{ ...entries[1], coverage: { line: 94, branch: 90 } }]), false);
  assert.equal(validateMcpConnectorEnrollment([{ ...entries[1], projectConfig: {} }]), false);
  assert.equal(validateMcpConnectorEnrollment([{
    repositoryId: CONSUMER_REPO_ID,
    repository: 'Synthetic/Spellbook',
    lanes: [{ id: 'api', specialist: 'api', owners: ['src/api'] }]
  }]), true);
  assert.equal(validateMcpConnectorEnrollment([{ ...entries[1], lanes: [{ id: 'api', specialist: 'api', owners: ['src/api'] }] }]), false);
  assert.equal(validateMcpConnectorEnrollment([{
    repositoryId: FACTORY_REPO_ID,
    repository: 'Jamula/SoftwareFactory',
    lanes: [{ id: 'api', specialist: 'api', owners: ['src/api'] }]
  }]), false);
  assert.equal(validateMcpConnectorEnrollment([{ ...entries[1], lanes: [] }]), false);
  for (const trustedFiles of [['src/api/work.lock.yml'], ['src/api', 'src/api/nested.mjs'], ['src/api/x.mjs', 'src/api/x.mjs'], [null], ['.github/workflows/test.yml']]) {
    assert.equal(validateMcpConnectorEnrollment([{ ...entries[1], trustedFiles }]), false);
  }
  assert.equal(validateMcpConnectorEnrollment([{ ...entries[1], projectConfig: { ...entries[1].projectConfig, project: { ...entries[1].projectConfig.project, repository: 'Synthetic/Other' } } }]), false);
  assert.equal(validateMcpConnectorEnrollment([{ ...entries[1], revision: `${GHP}fake` }]), false);
});

test('CLI accepts only trusted bounded enrollment and rejects malformed configuration without leaking input', () => {
  const variable = 'SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES';
  const invoke = (value, requests) => {
    const env = { ...process.env };
    delete env[variable];
    if (value !== undefined) env[variable] = value;
    return spawnSync(process.execPath, ['bin/softwarefactory-mcp.mjs'], {
      env, encoding: 'utf8', input: requests.map(request => JSON.stringify(request)).join('\n') + '\n'
    });
  };
  const discovery = {
    repository: 'Synthetic/Spellbook', repositoryId: CONSUMER_REPO_ID,
    pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9', stackProfile: 'strict-up-to-date-migration-gated'
  };
  const call = {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'build_consumer_onboarding_plan', arguments: { repositoryId: CONSUMER_REPO_ID, discovery } }
  };
  const defaults = invoke(undefined, [call]);
  assert.equal(defaults.status, 0);
  assert.equal(defaults.stderr, '');
  assert.equal(JSON.parse(defaults.stdout).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');
  const entries = [{ repositoryId: CONSUMER_REPO_ID, repository: 'Synthetic/Spellbook', defaultBranch: 'trunk', coverage: { line: 97, branch: 92 } }];
  const enrolled = invoke(JSON.stringify(entries), [call]);
  assert.equal(enrolled.status, 0);
  assert.equal(enrolled.stderr, '');
  assert.deepEqual(JSON.parse(enrolled.stdout).result.structuredContent.plan.policy.coverage, { line: 100, branch: 100 });
  const injected = structuredClone(call);
  injected.params.arguments.authorizedRepositories = entries;
  assert.equal(JSON.parse(invoke(undefined, [injected]).stdout).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');
  const confidential = `${GHP}fake`;
  for (const raw of [
    '', `{${confidential}`, 'null', '[]',
    JSON.stringify([{ repositoryId: FACTORY_REPO_ID, repository: 'Synthetic/Other' }]),
    JSON.stringify([entries[0], entries[0]]),
    JSON.stringify([{ ...entries[0], projectConfig: {} }]),
    JSON.stringify([{ ...entries[0], lanes: [] }]),
    JSON.stringify([{ ...entries[0], credential: confidential }]),
    'x'.repeat(MAX_MCP_REQUEST_BYTES + 1)
  ]) {
    const rejected = invoke(raw, [call]);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.equal(rejected.stderr, 'Invalid MCP repository enrollment.\n');
    assert.equal(rejected.stderr.includes(confidential), false);
  }
});

test('stdio frames are ordered, bounded, UTF-8 checked, and use only an injected board transport', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', chunk => { text += chunk.toString(); });
  let calls = 0;
  const request = async (url, options) => {
    calls++;
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/Jamula\/SoftwareFactory\//);
    assert.equal(options.headers.authorization, undefined);
    return new Response('[]');
  };
  const server = startMcpStdioServer({ input, output, context: { ...authorizedContext(), boardTransport: { request } } });
  const frame = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
  const board = id => frame(id, 'tools/call', { name: 'get_factory_board_snapshot', arguments: { repositoryId: FACTORY_REPO_ID } });
  input.write(`${frame(1, 'initialize')}\n${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  input.write(`${frame(`${GHP}fake`, 'ping')}\n`);
  input.write(Buffer.from([0xff, 10]));
  input.write(`${'x'.repeat(MAX_MCP_REQUEST_BYTES + 5)}\n`);
  input.write(`${board(2)}\n${frame(3, 'ping')}\r\n`);
  input.end('{bad');
  await server;
  const frames = text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(frames.map(x => x.id), [1, null, null, null, 2, 3, null]);
  assert.equal(frames[1].error.data.reason, 'INVALID_ID');
  assert.equal(frames[2].error.code, -32700);
  assert.equal(frames[3].error.data.reason, 'PAYLOAD_TOO_LARGE');
  assert.equal(frames[4].result.structuredContent.source, 'github-rest');
  assert.equal(frames[6].error.code, -32700);
  assert.ok(calls > 0);
  assert.equal(text.includes('DISABLED'), false);
  assert.equal(text.includes(`${GHP}fake`), false);
});

test('stdio tools/call exercises all eight read-only tools over PassThrough', async () => {
  const { policy, snapshot } = buildProtectedSquashFixtures();
  const discovery = {
    repository: 'Synthetic/Spellbook', repositoryId: CONSUMER_REPO_ID,
    pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9', stackProfile: 'baseline-95-90',
    discoveredRepository: {
      defaultBranch: 'main', mergeMethod: 'squash', checks: [{ name: 'build-test', appId: 12345 }],
      reviewers: ['synthetic-reviewer'], owners: [{ prefix: 'src/', owner: 'synthetic-owner' }],
      coverage: { line: 97, branch: 92 }, maxConcurrency: 1, existingFiles: []
    }
  };
  const calls = [
    ['get_repo_knowledge_map', { repositoryId: CONSUMER_REPO_ID, revision: HEAD_SHA, nowMs: NOW_MS }, 'KNOWLEDGE_MAP_VERIFIED'],
    ['evaluate_gate_status', { mode: 'candidate', policy, snapshot }, 'SHADOW_ELIGIBLE'],
    ['get_bounded_work_item_context', {
      repositoryId: CONSUMER_REPO_ID, issueNumber: 1, traceparent: VALID_TRACEPARENT,
      summary: 'Synthetic work item', ownedPaths: ['src/api/x.mjs']
    }, 'WORK_ITEM_CONTEXT_BOUNDED'],
    ['validate_provider_isolation', copilotConfig(), 'PROVIDER_ISOLATION_VERIFIED'],
    ['plan_disjoint_lanes', { repositoryId: CONSUMER_REPO_ID, tasks: [
      { id: 1, lane: 'api', state: 'approved', priority: 1, dependencies: [], paths: ['src/api/x.mjs'] }
    ] }, 'SHADOW_PLAN'],
    ['build_consumer_onboarding_plan', { repositoryId: CONSUMER_REPO_ID, discovery }, 'READ_ONLY_ONBOARDING_PLAN_READY'],
    ['select_scoped_guidance_and_lessons', {
      repositoryId: CONSUMER_REPO_ID, repositorySlug: 'Synthetic/Spellbook', expectedHeadSha: HEAD_SHA,
      nowMs: NOW_MS, targetComponent: 'api', specialistRole: 'api',
      changedPaths: ['src/api/x.mjs'], guidanceEntries: [], curatedLessons: []
    }, 'SCOPED_KNOWLEDGE_SELECTED'],
    ['get_factory_board_snapshot', { repositoryId: FACTORY_REPO_ID }, 'github-rest']
  ];
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', chunk => { text += chunk; });
  const server = startMcpStdioServer({ input, output, context: {
    ...authorizedContext(), boardTransport: { request: async () => new Response('[]') }
  } });
  input.end(calls.map(([name, args], id) => JSON.stringify({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args }
  })).join('\n') + '\n');
  await server;
  const frames = text.trim().split('\n').map(JSON.parse);
  assert.equal(frames.length, calls.length);
  for (let id = 0; id < calls.length; id++) {
    const payload = frames[id].result.structuredContent;
    assert.equal(frames[id].id, id);
    assert.equal(frames[id].result.isError, false, calls[id][0]);
    assert.equal(payload.plan?.reason ?? payload.reason ?? payload.source, calls[id][2], calls[id][0]);
  }
});

test('stdio denies unauthorized boards before calling injected transport and hides transport or unsafe errors', async () => {
  let calls = 0;
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', chunk => { text += chunk; });
  const server = startMcpStdioServer({ input, output, context: {
    ...authorizedContext(),
    boardTransport: { request: async () => { calls++; throw new Error(`${GHP}private`); } }
  } });
  const board = repositoryId => JSON.stringify({ jsonrpc: '2.0', id: repositoryId, method: 'tools/call', params: { name: 'get_factory_board_snapshot', arguments: { repositoryId } } });
  input.end(`${board(999)}\n${board(FACTORY_REPO_ID)}\n`);
  await server;
  const frames = text.trim().split('\n').map(JSON.parse);
  assert.equal(frames[0].result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');
  assert.equal(frames[1].result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.ok(calls > 0);
  assert.equal(text.includes('private'), false);

  const nonOkIn = new PassThrough();
  const nonOkOut = new PassThrough();
  let nonOkText = '';
  nonOkOut.on('data', chunk => { nonOkText += chunk; });
  const nonOkServer = startMcpStdioServer({ input: nonOkIn, output: nonOkOut, context: {
    ...authorizedContext(),
    boardTransport: { request: async () => new Response('upstream failure', { status: 502 }) }
  } });
  nonOkIn.end(`${board(FACTORY_REPO_ID)}\n`);
  await nonOkServer;
  assert.equal(JSON.parse(nonOkText.trim()).result.structuredContent.reason, 'BOARD_READ_FAILED');

  const unsafeIn = new PassThrough();
  const unsafeOut = new PassThrough();
  let unsafeText = '';
  unsafeOut.on('data', chunk => { unsafeText += chunk; });
  const unsafeServer = startMcpStdioServer({ input: unsafeIn, output: unsafeOut, context: {
    ...authorizedContext(),
    boardTransport: {
      request: async url => url.includes('/issues?')
        ? new Response(JSON.stringify([{ number: 1, title: `Leak ${GHP}boardCanary999`, state: 'open', labels: [] }]))
        : new Response('[]')
    }
  } });
  unsafeIn.end(`${board(FACTORY_REPO_ID)}\n`);
  await unsafeServer;
  assert.equal(JSON.parse(unsafeText.trim()).result.structuredContent.reason, 'BOARD_RESULT_UNSAFE');
  assert.equal(unsafeText.includes('boardCanary999'), false);

  let rateLimitedCalls = 0;
  const rlIn = new PassThrough();
  const rlOut = new PassThrough();
  let rlText = '';
  rlOut.on('data', chunk => { rlText += chunk; });
  const rlServer = startMcpStdioServer({ input: rlIn, output: rlOut, context: {
    ...authorizedContext(),
    boardTransport: {
      request: async () => {
        rateLimitedCalls++;
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '60' } });
      }
    }
  } });
  rlIn.end(`${board(FACTORY_REPO_ID)}\n${board(FACTORY_REPO_ID)}\n`);
  await rlServer;
  const rlFrames = rlText.trim().split('\n').map(JSON.parse);
  assert.equal(rlFrames.length, 2);
  assert.equal(rlFrames[0].result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.equal(rlFrames[1].result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.equal(rateLimitedCalls, 1);
});

test('stdio times out noncooperative board reads and resumes ordered requests without further provider calls', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  let resolveRequest;
  let calls = 0;
  output.on('data', chunk => { text += chunk; });
  const server = startMcpStdioServer({ input, output, context: {
    ...authorizedContext(),
    boardTransport: { request: () => { calls++; return new Promise(resolve => { resolveRequest = resolve; }); } }
  } });
  input.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    name: 'get_factory_board_snapshot', arguments: { repositoryId: FACTORY_REPO_ID }
  } })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
  await server;
  const frames = text.trim().split('\n').map(JSON.parse);
  assert.deepEqual(frames.map(frame => frame.id), [1, 2]);
  assert.equal(frames[0].result.structuredContent.reason, 'BOARD_READ_FAILED');
  resolveRequest(new Response('[]'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);

  let abortedOnDisconnect = false;
  const discIn = new PassThrough();
  const discOut = new PassThrough();
  const discServer = startMcpStdioServer({ input: discIn, output: discOut, context: {
    ...authorizedContext(),
    boardTransport: {
      request: (_url, options) => new Promise(() => {
        options.signal.addEventListener('abort', () => { abortedOnDisconnect = true; }, { once: true });
        setImmediate(() => discOut.destroy());
      })
    }
  } });
  discIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    name: 'get_factory_board_snapshot', arguments: { repositoryId: FACTORY_REPO_ID }
  } })}\n`);
  await assert.rejects(discServer, /OUTPUT_CLOSED/);
  assert.equal(abortedOnDisconnect, true);
  discIn.end();
});

test('stdio honors output backpressure and rejects closed output', async () => {
  const input = new PassThrough();
  const chunks = [];
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, encoding, callback) { chunks.push(chunk.toString()); setImmediate(callback); }
  });
  const server = startMcpStdioServer({ input, output });
  input.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
  await server;
  assert.deepEqual(chunks.map(chunk => JSON.parse(chunk).id), [1, 2]);
  const closed = new PassThrough();
  closed.destroy();
  const next = new PassThrough();
  const failing = startMcpStdioServer({ input: next, output: closed });
  next.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await assert.rejects(failing, /OUTPUT_CLOSED/);

  const errOut = new Writable({
    write(_chunk, _encoding, callback) { setImmediate(() => callback(new Error('PIPE_BROKEN'))); }
  });
  const errIn = new PassThrough();
  const errServer = startMcpStdioServer({ input: errIn, output: errOut });
  errIn.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await assert.rejects(errServer, /PIPE_BROKEN/);

  const microtaskErrOut = new Writable({
    write(_chunk, _encoding, callback) { Promise.resolve().then(() => callback(new Error('MICROTASK_PIPE_BROKEN'))); }
  });
  const microtaskErrIn = new PassThrough();
  const microtaskErrServer = startMcpStdioServer({ input: microtaskErrIn, output: microtaskErrOut });
  microtaskErrIn.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await assert.rejects(microtaskErrServer, /MICROTASK_PIPE_BROKEN/);

  const midStreamOut = new PassThrough();
  const midStreamIn = new PassThrough();
  const midStreamServer = startMcpStdioServer({ input: midStreamIn, output: midStreamOut });
  setImmediate(() => midStreamOut.destroy(new Error('MID_STREAM_OUTPUT_ERROR')));
  await assert.rejects(midStreamServer, /MID_STREAM_OUTPUT_ERROR/);
  midStreamIn.end();

  const brokenIn = new PassThrough();
  const brokenInOut = new PassThrough();
  const brokenInServer = startMcpStdioServer({ input: brokenIn, output: brokenInOut });
  setImmediate(() => brokenIn.destroy(new Error('INPUT_BROKEN')));
  await assert.rejects(brokenInServer, /INPUT_BROKEN/);

  const dualFailIn = new PassThrough();
  const dualFailOut = new Writable({
    write(_chunk, _encoding, callback) {
      setImmediate(() => dualFailIn.destroy(new Error('INPUT_FAILED_DURING_WRITE')));
      setTimeout(() => callback(new Error('DELAYED_OUTPUT_FAILED')), 20);
    }
  });
  const dualFailServer = startMcpStdioServer({ input: dualFailIn, output: dualFailOut });
  dualFailIn.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await assert.rejects(dualFailServer, /INPUT_FAILED_DURING_WRITE/);
  await new Promise(resolve => setTimeout(resolve, 40));

  const alreadyClosedIn = new PassThrough();
  const closedPromise = new Promise(resolve => alreadyClosedIn.once('close', resolve));
  alreadyClosedIn.destroy();
  await closedPromise;
  assert.equal(alreadyClosedIn.readableEnded, false);
  const alreadyClosedOut = new PassThrough();
  let alreadyClosedText = '';
  alreadyClosedOut.on('data', chunk => { alreadyClosedText += chunk; });
  await startMcpStdioServer({ input: alreadyClosedIn, output: alreadyClosedOut });
  assert.equal(alreadyClosedText, '');

  const alreadyErroredIn = new PassThrough();
  alreadyErroredIn.on('error', () => {});
  const erroredClosePromise = new Promise(resolve => alreadyErroredIn.once('close', resolve));
  alreadyErroredIn.destroy(new Error('PRE_DESTROYED_INPUT'));
  await erroredClosePromise;
  await assert.rejects(
    startMcpStdioServer({ input: alreadyErroredIn, output: new PassThrough() }),
    /PRE_DESTROYED_INPUT/
  );

  let cliErr = '';
  const captureErr = () => {
    cliErr = '';
    return new Writable({ write(chunk, _enc, cb) { cliErr += chunk.toString(); cb(); } });
  };
  assert.equal(await runMcpStdioCli({ input: new PassThrough(), output: new PassThrough(), stderr: captureErr(), env: null }), 1);
  assert.equal(cliErr, 'Invalid MCP repository enrollment.\n');
  assert.equal(await runMcpStdioCli({
    input: new PassThrough(), output: new PassThrough(), stderr: captureErr(),
    env: { SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES: 123 }
  }), 1);
  assert.equal(cliErr, 'Invalid MCP repository enrollment.\n');
  assert.equal(await runMcpStdioCli({
    input: new PassThrough(), output: closed, stderr: captureErr(), env: {}
  }), 1);
  assert.equal(cliErr, 'MCP server stopped.\n');
});

test('bin/softwarefactory-mcp.mjs subprocess serves newline-delimited JSON-RPC 2.0 cleanly across lifecycle and tools', async () => {
  const { policy, snapshot } = buildProtectedSquashFixtures();
  const child = spawn(process.execPath, ['bin/softwarefactory-mcp.mjs'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES: JSON.stringify(authorizedContext().authorizedRepositories) }
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL_VERSION } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'ping' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: FACTORY_REPO_ID, nowMs: NOW_MS } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'evaluate_gate_status', arguments: { mode: 'candidate', policy, snapshot } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_bounded_work_item_context', arguments: { repositoryId: FACTORY_REPO_ID, issueNumber: 182, traceparent: VALID_TRACEPARENT, summary: 'Verify CLI stdio server', ownedPaths: ['docs/mcp-multi-agent-connector.md'] } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'validate_provider_isolation', arguments: copilotConfig() } },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'plan_disjoint_lanes', arguments: { repositoryId: CONSUMER_REPO_ID, tasks: [{ id: 1, lane: 'api', state: 'approved', priority: 1, dependencies: [], paths: ['src/api/x.mjs'] }] } } },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'build_consumer_onboarding_plan', arguments: { repositoryId: CONSUMER_REPO_ID, discovery: { repository: 'Synthetic/Spellbook', repositoryId: CONSUMER_REPO_ID, pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9', stackProfile: 'baseline-95-90', discoveredRepository: { defaultBranch: 'main', mergeMethod: 'squash', checks: [{ name: 'build-test', appId: 12345 }], reviewers: ['synthetic-reviewer'], owners: [{ prefix: 'src/', owner: 'synthetic-owner' }], coverage: { line: 97, branch: 92 }, maxConcurrency: 1, existingFiles: [] } } } } },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'select_scoped_guidance_and_lessons', arguments: { repositoryId: CONSUMER_REPO_ID, repositorySlug: 'Synthetic/Spellbook', expectedHeadSha: HEAD_SHA, nowMs: NOW_MS, targetComponent: 'api', specialistRole: 'api', changedPaths: ['src/api/x.mjs'], guidanceEntries: [], curatedLessons: [] } } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'get_factory_board_snapshot', arguments: { repositoryId: FACTORY_REPO_ID } } }
  ];
  child.stdin.end(`${requests.map(req => JSON.stringify(req)).join('\n')}\n`);
  assert.equal(await exited, 0);
  assert.equal(stderr, '');
  const lines = stdout.trimEnd().split('\n');
  assert.equal(lines.length, 11);
  const parsed = lines.map(line => JSON.parse(line));
  assert.deepEqual(parsed.map(frame => frame.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(parsed[2].result.tools.length, 8);
  for (const okIdx of [3, 4, 5, 6, 7, 8, 9]) {
    assert.equal(parsed[okIdx].result.isError, false);
  }
  assert.equal(parsed[10].result.isError, true);
  assert.equal(parsed[10].result.structuredContent.reason, 'BOARD_TRANSPORT_REQUIRED');
});

test('stdio subprocess emits only JSON responses and handles notifications', async () => {
  const moduleUrl = new URL('../../tools/engineering-factory/mcp-agent-connector.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { startMcpStdioServer } from ${JSON.stringify(moduleUrl)}; await startMcpStdioServer();`],
  { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
  assert.equal(await exited, 0);
  assert.equal(stderr, '');
  const frames = stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(frames.map(frame => frame.id), [1, 2]);
  assert.equal(frames[1].result.tools.length, 8);
});

const copilotConfig = (overrides = {}) => ({
  providerFamily: 'github-copilot',
  adapter: 'copilot-cloud-agent',
  includedQuotaVerified: true,
  overageHardStopUsdCents: 0,
  unapprovedSpendUsdCents: 0,
  externalMergeAuthorityOnly: true,
  allowDirectMergeOrPolicyWrite: false,
  ...overrides
});

const codexConfig = (overrides = {}) => ({
  providerFamily: 'openai-codex',
  adapter: 'openai-codex-action',
  role: 'specialist',
  ownerAuthorized: true,
  includedQuotaVerified: true,
  unapprovedSpendUsdCents: 0,
  env: { OPENAI_AGENTS_DISABLE_TRACING: '1' },
  externalTelemetryDisabled: true,
  trustedBaseConfigRestored: true,
  externalMergeAuthorityOnly: true,
  allowDirectMergeOrPolicyWrite: false,
  ...overrides
});

const claudeConfig = (overrides = {}) => ({
  providerFamily: 'anthropic-claude',
  adapter: 'claude-code-action',
  role: 'independent-reviewer',
  ownerAuthorized: true,
  includedQuotaVerified: true,
  unapprovedSpendUsdCents: 0,
  preToolUseOnFailure: 'block',
  externalTelemetryDisabled: true,
  trustedBaseConfigRestored: true,
  externalMergeAuthorityOnly: true,
  allowDirectMergeOrPolicyWrite: false,
  ...overrides
});

const consumerProjectConfig = () => ({
  schemaVersion: 1,
  project: { key: 'spellbook', repository: 'Synthetic/Spellbook', defaultBranch: 'main' },
  execution: { enabled: false, mode: 'shadow', stop: true },
  limits: { maxConcurrentLanes: 2, leaseMs: 5000, maxAttempts: 3, baseDelayMs: 50, maxDelayMs: 1000 },
  adapters: { workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite' },
  lanes: [
    { id: 'api', specialist: 'api', owners: ['src/api'], prompt: 'agents/engineering-coordinator.md' },
    { id: 'docs', owners: ['docs'], prompt: 'agents/engineering-coordinator.md' }
  ],
  knowledgeMap: {
    repository: 'Synthetic/Spellbook',
    revision: HEAD_SHA,
    source: 'trusted-default-branch',
    generatedAtMs: NOW_MS - 1000,
    maxAgeMs: 60_000,
    components: [
      {
        id: 'api-service',
        lane: 'api',
        specialist: 'api',
        owners: ['src/api'],
        interfaces: ['src/api/contracts.mjs'],
        decisions: ['docs/architecture.md'],
        tests: ['tests/api.test.mjs'],
        dependsOn: []
      }
    ]
  }
});

const authorizedContext = () => ({
  authorizedRepositories: [
    {
      repositoryId: FACTORY_REPO_ID,
      repository: 'Jamula/SoftwareFactory',
      defaultBranch: 'main',
      revision: HEAD_SHA
    },
    {
      repositoryId: CONSUMER_REPO_ID,
      repository: 'Synthetic/Spellbook',
      defaultBranch: 'main',
      coverage: { line: 97, branch: 92 },
      revision: HEAD_SHA,
      projectConfig: consumerProjectConfig(),
      trustedFiles: ['src/api/x.mjs']
    }
  ]
});

function buildProtectedSquashFixtures() {
  const scope = { repository: 'Jamula/SoftwareFactory', repositoryId: FACTORY_REPO_ID, branch: 'main' };
  const reviewer = 'copilot-pull-request-reviewer[bot]';
  const checks = ['build-test', 'upload-coverage-javascript', 'windows-aspire-runtime', 'CodeQL']
    .map((name, index) => ({ name, appId: index + 1 }));
  const policy = {
    version: 1,
    repository: scope.repository,
    defaultBranch: 'main',
    mergeMethod: 'squash',
    mode: 'shadow',
    killSwitch: false,
    checks,
    reviewers: [reviewer],
    coverage: { line: 98, branch: 95 },
    owners: [{ prefix: 'src', owner: 'synthetic-owner' }],
    maxActive: 1,
    creditLimit: 5,
    riskClasses: ['low']
  };
  const snapshot = {
    repository: scope.repository,
    policySource: 'trusted-default-branch',
    pr: 12,
    issue: 1,
    head: HEAD_SHA,
    base: BASE_SHA,
    observedHead: HEAD_SHA,
    observedBase: BASE_SHA,
    baseBranch: 'main',
    rateLimited: false,
    remainingCredits: 1,
    activeCount: 0,
    providerReady: true,
    risk: 'low',
    priority: 1,
    paths: ['src/component.mjs'],
    dependencies: [],
    acceptanceComplete: true,
    baseCompatible: true,
    mainHealthy: true,
    threadsResolved: true,
    securityClear: true,
    coverage: { head: HEAD_SHA, line: 98, branch: 95, complete: true },
    author: 'author',
    agent: 'agent',
    checks: checks.map(check => ({ ...check, head: HEAD_SHA, status: 'completed', conclusion: 'success' })),
    reviews: [{ reviewer, head: HEAD_SHA, state: 'COMMENTED', summaryDisposition: 'clear' }]
  };
  const intent = { ...scope, number: 12, expectedHead: HEAD_SHA, expectedBase: BASE_SHA };
  const squashSnapshot = { ...snapshot };
  delete squashSnapshot.reviews;
  delete squashSnapshot.threadsResolved;
  delete squashSnapshot.securityClear;
  delete squashSnapshot.coverage;
  const evidence = {
    ...scope,
    number: 12,
    head: HEAD_SHA,
    base: BASE_SHA,
    open: true,
    draft: false,
    stop: false,
    scopeVerified: true,
    nativeQueue: false,
    protection: {
      ...scope,
      base: BASE_SHA,
      verified: true,
      protected: true,
      bypass: false,
      method: 'squash',
      upToDate: true,
      review: true,
      threads: true,
      security: true,
      requiredChecks: checks
    },
    policy,
    snapshot: squashSnapshot,
    reviewHistory: [{ sequence: 1, reviewer, head: HEAD_SHA, state: 'COMMENTED', summaryDisposition: 'clear' }],
    coverageReports: [{ component: 'component', head: HEAD_SHA, lines: 98, lineTotal: 100, branches: 95, branchTotal: 100 }],
    expectedComponents: ['component'],
    threads: { head: HEAD_SHA, resolved: true },
    security: { head: HEAD_SHA, clear: true },
    platformReview: { head: HEAD_SHA, complete: true, independent: true, summaryDisposition: 'clear', findings: [] }
  };
  return { scope, policy, snapshot, intent, evidence };
}

test('constants freeze supported protocol versions, providers, roles, and read-only tools', () => {
  assert.equal(CONNECTOR_PROTOCOL_VERSION, '1.0.0');
  assert.equal(MCP_PROTOCOL_VERSION, '2025-06-18');
  assert.equal(MCP_SERVER_NAME, 'softwarefactory-mcp-connector');
  assert.equal(MAX_MCP_REQUEST_BYTES, 65_536);
  assert.deepEqual(SUPPORTED_PROVIDER_FAMILIES, ['github-copilot', 'openai-codex', 'anthropic-claude']);
  assert.deepEqual(CONNECTOR_ROLES, ['worker', 'independent-reviewer', 'specialist']);
  assert.equal(Object.isFrozen(PROVIDER_ADAPTERS), true);
  assert.equal(Object.isFrozen(FORBIDDEN_CONTROL_PLANE_PATHS), true);
  assert.equal(MCP_CONNECTOR_TOOLS.length, 8);
  for (const tool of MCP_CONNECTOR_TOOLS) {
    assert.deepEqual(tool.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false
    });
  }
});

test('validateMultiAgentConnectorConfig verifies Copilot, Codex, and Claude isolation contracts', () => {
  for (const adapter of PROVIDER_ADAPTERS['github-copilot']) {
    const res = validateMultiAgentConnectorConfig(copilotConfig({ adapter, externalTelemetryDisabled: true }));
    assert.equal(res.valid, true);
    assert.equal(res.reason, 'PROVIDER_ISOLATION_VERIFIED');
    assert.equal(res.providerFamily, 'github-copilot');
    assert.equal(res.adapter, adapter);
    assert.equal(res.role, 'worker');
    assert.equal(res.externalMergeAuthorityOnly, true);
    assert.equal(res.allowDirectMergeOrPolicyWrite, false);
    assert.equal(res.unapprovedSpendUsdCents, 0);
    assert.equal(res.telemetryExportAllowed, false);
    assert.equal(res.sessionCheckpointVerified, false);
  }

  for (const adapter of PROVIDER_ADAPTERS['openai-codex']) {
    const res = validateMultiAgentConnectorConfig(codexConfig({ adapter }));
    assert.equal(res.valid, true);
    assert.equal(res.providerFamily, 'openai-codex');
    assert.equal(res.adapter, adapter);
    assert.equal(res.role, 'specialist');
  }

  const cappedCodex = codexConfig({
    authorizedSpendCapUsdCents: 500,
    observedSpendUsdCents: 120
  });
  delete cappedCodex.includedQuotaVerified;
  assert.equal(validateMultiAgentConnectorConfig(cappedCodex).valid, true);

  const serializedState = JSON.stringify({ turn: 2, summary: 'bounded checkpoint state' });
  const digest = createHash('sha256').update(serializedState, 'utf8').digest('hex');
  for (const adapter of PROVIDER_ADAPTERS['anthropic-claude']) {
    const res = validateMultiAgentConnectorConfig(claudeConfig({
      adapter,
      headSha: HEAD_SHA,
      sessionCheckpoint: {
        sessionId: 'claude-session:01',
        sha256: digest,
        headSha: HEAD_SHA,
        serializedState
      }
    }));
    assert.equal(res.valid, true);
    assert.equal(res.providerFamily, 'anthropic-claude');
    assert.equal(res.sessionCheckpointVerified, true);
  }

  const cappedClaude = claudeConfig({
    includedQuotaVerified: false,
    authorizedSpendCapUsdCents: 400,
    observedSpendUsdCents: 0
  });
  assert.equal(validateMultiAgentConnectorConfig(cappedClaude).valid, true);
  assert.equal(validateMultiAgentConnectorConfig(cappedClaude).sessionCheckpointVerified, false);
});

test('validateMultiAgentConnectorConfig fails closed on proxy, prototype, budget, tracing, and hook violations', () => {
  const proxyTrap = {
    get() { throw new Error('proxy get trap must never run'); },
    ownKeys() { throw new Error('proxy ownKeys trap must never run'); },
    getPrototypeOf() { throw new Error('proxy getPrototypeOf trap must never run'); }
  };
  const getterObj = copilotConfig();
  Object.defineProperty(getterObj, 'includedQuotaVerified', {
    enumerable: true,
    get() { throw new Error('accessor must not run'); }
  });
  const symbolObj = copilotConfig();
  Object.defineProperty(symbolObj, Symbol('extra'), { value: 1 });

  for (const invalid of [
    null,
    undefined,
    'config',
    [],
    new Proxy({}, proxyTrap),
    new Proxy([], proxyTrap),
    Object.create(null),
    getterObj,
    symbolObj,
    copilotConfig({ unknownField: true }),
    copilotConfig({ headSha: 'not-a-sha' }),
    copilotConfig({ sessionCheckpoint: {} }),
    copilotConfig({ authorizedSpendCapUsdCents: 100, observedSpendUsdCents: 0 }),
    codexConfig({ sessionCheckpoint: {} })
  ]) {
    assert.equal(validateMultiAgentConnectorConfig(invalid).reason, 'INVALID_CONNECTOR_CONFIG');
  }

  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ providerFamily: 'other-vendor' })).reason,
    'UNSUPPORTED_PROVIDER_FAMILY');
  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ adapter: 'claude-agent-sdk' })).reason,
    'UNSUPPORTED_PROVIDER_ADAPTER');
  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ externalMergeAuthorityOnly: false })).reason,
    'EXTERNAL_MERGE_AUTHORITY_REQUIRED');
  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ allowDirectMergeOrPolicyWrite: true })).reason,
    'DIRECT_MERGE_OR_POLICY_WRITE_FORBIDDEN');
  for (const spend of [1, -1, '0', null]) {
    assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ unapprovedSpendUsdCents: spend })).reason,
      'UNAPPROVED_SPEND_FORBIDDEN');
  }
  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ role: 'admin' })).reason,
    'INVALID_CONNECTOR_ROLE');

  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ includedQuotaVerified: false })).reason,
    'INCLUDED_QUOTA_UNVERIFIED');
  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ overageHardStopUsdCents: 100 })).reason,
    'OVERAGE_HARD_STOP_REQUIRED');
  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ externalTelemetryDisabled: false })).reason,
    'EXTERNAL_TELEMETRY_NOT_DISABLED');

  assert.equal(validateMultiAgentConnectorConfig(codexConfig({ ownerAuthorized: false })).reason,
    'OWNER_AUTHORIZATION_REQUIRED');
  for (const badEnv of [undefined, null, [], {}, { OPENAI_AGENTS_DISABLE_TRACING: '0' }, { OPENAI_AGENTS_DISABLE_TRACING: 1 }]) {
    assert.equal(validateMultiAgentConnectorConfig(codexConfig({ env: badEnv })).reason,
      'EXTERNAL_TRACING_NOT_DISABLED');
  }
  assert.equal(validateMultiAgentConnectorConfig(codexConfig({ externalTelemetryDisabled: false })).reason,
    'EXTERNAL_TELEMETRY_NOT_DISABLED');
  assert.equal(validateMultiAgentConnectorConfig(codexConfig({ trustedBaseConfigRestored: false })).reason,
    'UNTRUSTED_PROVIDER_CONFIG');
  assert.equal(validateMultiAgentConnectorConfig(codexConfig({ includedQuotaVerified: false })).reason,
    'INCLUDED_QUOTA_UNVERIFIED');
  const codexMissingQuota = codexConfig();
  delete codexMissingQuota.includedQuotaVerified;
  assert.equal(validateMultiAgentConnectorConfig(codexMissingQuota).reason, 'INCLUDED_QUOTA_UNVERIFIED');
  for (const invalidCap of [
    { authorizedSpendCapUsdCents: 500 },
    { observedSpendUsdCents: 10 },
    { authorizedSpendCapUsdCents: 0, observedSpendUsdCents: 0 },
    { authorizedSpendCapUsdCents: 500, observedSpendUsdCents: -1 },
    { authorizedSpendCapUsdCents: 500, observedSpendUsdCents: 10, includedQuotaVerified: 'yes' }
  ]) {
    assert.equal(validateMultiAgentConnectorConfig(codexConfig(invalidCap)).reason,
      'INVALID_AUTHORIZED_SPEND_CAP');
  }
  for (const exhaustedCap of [
    { authorizedSpendCapUsdCents: 500, observedSpendUsdCents: 500 },
    { authorizedSpendCapUsdCents: 500, observedSpendUsdCents: 600 }
  ]) {
    assert.equal(validateMultiAgentConnectorConfig(codexConfig(exhaustedCap)).reason,
      'AUTHORIZED_SPEND_CAP_EXHAUSTED');
  }
  assert.equal(validateMultiAgentConnectorConfig(copilotConfig({ env: [] })).reason,
    'INVALID_CONNECTOR_ENV');
  assert.equal(validateMultiAgentConnectorConfig(codexConfig({
    env: { OPENAI_AGENTS_DISABLE_TRACING: '1', lowercase_bad: 'x' }
  })).reason, 'INVALID_CONNECTOR_ENV');
  assert.equal(validateMultiAgentConnectorConfig(codexConfig({
    env: { OPENAI_AGENTS_DISABLE_TRACING: '1', BAD_CTRL: 'line\nbreak' }
  })).reason, 'INVALID_CONNECTOR_ENV');
  assert.equal(validateMultiAgentConnectorConfig(codexConfig({
    env: { OPENAI_AGENTS_DISABLE_TRACING: '1', LEAKED_KEY: `${SK}live-secret12345` }
  })).reason, 'SECRET_MATERIAL_REJECTED');

  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({ ownerAuthorized: false })).reason,
    'OWNER_AUTHORIZATION_REQUIRED');
  for (const hookMode of [undefined, 'ignore', 'warn', true]) {
    assert.equal(validateMultiAgentConnectorConfig(claudeConfig({ preToolUseOnFailure: hookMode })).reason,
      'PRE_TOOL_HOOK_NOT_FAIL_CLOSED');
  }
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({ externalTelemetryDisabled: false })).reason,
    'EXTERNAL_TELEMETRY_NOT_DISABLED');
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({ trustedBaseConfigRestored: false })).reason,
    'UNTRUSTED_PROVIDER_CONFIG');
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({ includedQuotaVerified: false })).reason,
    'INCLUDED_QUOTA_UNVERIFIED');
  const claudeMissingQuota = claudeConfig();
  delete claudeMissingQuota.includedQuotaVerified;
  assert.equal(validateMultiAgentConnectorConfig(claudeMissingQuota).reason, 'INCLUDED_QUOTA_UNVERIFIED');
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({
    authorizedSpendCapUsdCents: 200,
    observedSpendUsdCents: 200
  })).reason, 'AUTHORIZED_SPEND_CAP_EXHAUSTED');

  const validHash = 'd'.repeat(64);
  for (const badCheckpoint of [
    null,
    { sessionId: '', sha256: validHash, headSha: HEAD_SHA, serializedState: '{}' },
    { sessionId: 'sess-1', sha256: 'short', headSha: HEAD_SHA, serializedState: '{}' },
    { sessionId: 'sess-1', sha256: validHash, headSha: 'bad', serializedState: '{}' },
    { sessionId: 'sess-1', sha256: validHash, headSha: HEAD_SHA, serializedState: 123 },
    { sessionId: 'sess-1', sha256: validHash, headSha: HEAD_SHA, serializedState: 'x'.repeat(MAX_MCP_REQUEST_BYTES + 1) }
  ]) {
    assert.equal(validateMultiAgentConnectorConfig(claudeConfig({
      headSha: HEAD_SHA,
      sessionCheckpoint: badCheckpoint
    })).reason, 'INVALID_SESSION_CHECKPOINT');
  }
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({
    headSha: HEAD_SHA,
    sessionCheckpoint: { sessionId: 'sess-1', sha256: validHash, headSha: HEAD_SHA }
  })).reason, 'CHECKPOINT_STATE_MISSING');
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({
    sessionCheckpoint: { sessionId: 'sess-1', sha256: validHash, headSha: HEAD_SHA, serializedState: '{}' }
  })).reason, 'SESSION_CHECKPOINT_HEAD_MISMATCH');
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({
    headSha: BASE_SHA,
    sessionCheckpoint: { sessionId: 'sess-1', sha256: validHash, headSha: HEAD_SHA, serializedState: '{}' }
  })).reason, 'SESSION_CHECKPOINT_HEAD_MISMATCH');
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({
    headSha: HEAD_SHA,
    sessionCheckpoint: {
      sessionId: 'sess-1',
      sha256: validHash,
      headSha: HEAD_SHA,
      serializedState: `token ${SK_ANT}api03-secret`
    }
  })).reason, 'SECRET_MATERIAL_REJECTED');
  assert.equal(validateMultiAgentConnectorConfig(claudeConfig({
    headSha: HEAD_SHA,
    sessionCheckpoint: {
      sessionId: 'sess-1',
      sha256: validHash,
      headSha: HEAD_SHA,
      serializedState: '{"clean":true}'
    }
  })).reason, 'SESSION_CHECKPOINT_DIGEST_MISMATCH');
});

test('createCopilotOnlyRollbackState preserves verified Copilot budget evidence and fails closed when unverified', () => {
  const unverifiedRollback = createCopilotOnlyRollbackState('  EXTERNAL_PROVIDER_QUOTA_EXHAUSTED  ');
  assert.equal(Object.isFrozen(unverifiedRollback), true);
  assert.equal(Object.isFrozen(unverifiedRollback.fallbackConfig), true);
  assert.equal(unverifiedRollback.rollbackActive, true);
  assert.equal(unverifiedRollback.reason, 'EXTERNAL_PROVIDER_QUOTA_EXHAUSTED');
  assert.equal(unverifiedRollback.activeProviderFamily, 'github-copilot');
  assert.equal(unverifiedRollback.budgetVerified, false);
  assert.equal(unverifiedRollback.budgetRevalidationRequired, true);
  assert.equal(unverifiedRollback.preserveCopilotExecution, false);
  assert.equal(unverifiedRollback.externalConnectorsEnabled, false);
  assert.equal(unverifiedRollback.fallbackConfig.includedQuotaVerified, false);
  assert.equal(unverifiedRollback.fallbackConfig.overageHardStopUsdCents, null);
  assert.deepEqual(unverifiedRollback.disabledProviders, ['openai-codex', 'anthropic-claude']);
  assert.equal(validateMultiAgentConnectorConfig(unverifiedRollback.fallbackConfig).valid, false);
  assert.equal(validateMultiAgentConnectorConfig(unverifiedRollback.fallbackConfig).reason, 'INCLUDED_QUOTA_UNVERIFIED');

  for (const unverifiedBudget of [
    null,
    { providerFamily: 'openai-codex', includedQuotaVerified: true, overageHardStopUsdCents: 0, unapprovedSpendUsdCents: 0 },
    { includedQuotaVerified: true, overageHardStopUsdCents: 100, unapprovedSpendUsdCents: 0 },
    { includedQuotaVerified: true, overageHardStopUsdCents: 0, unapprovedSpendUsdCents: 1 },
    { includedQuotaVerified: true, overageHardStopUsdCents: 0, unapprovedSpendUsdCents: 0, extra: 1 }
  ]) {
    const rb = createCopilotOnlyRollbackState('QUOTA_STOP', unverifiedBudget);
    assert.equal(rb.budgetRevalidationRequired, true);
    assert.equal(validateMultiAgentConnectorConfig(rb.fallbackConfig).valid, false);
  }

  const verifiedRollback = createCopilotOnlyRollbackState('CODEX_DISABLED', copilotConfig());
  assert.equal(verifiedRollback.budgetVerified, true);
  assert.equal(verifiedRollback.budgetRevalidationRequired, false);
  assert.equal(verifiedRollback.preserveCopilotExecution, true);
  assert.equal(verifiedRollback.fallbackConfig.includedQuotaVerified, true);
  assert.equal(verifiedRollback.fallbackConfig.overageHardStopUsdCents, 0);
  assert.equal(validateMultiAgentConnectorConfig(verifiedRollback.fallbackConfig).valid, true);

  for (const fallbackInput of [undefined, '', '   ', 'bad\nreason', 'x'.repeat(161)]) {
    assert.equal(createCopilotOnlyRollbackState(fallbackInput).reason, 'ROLLBACK_TO_COPILOT_ONLY');
  }
  const redacted = createCopilotOnlyRollbackState(`provider failed with ${GHP}secretToken999`);
  assert.equal(redacted.reason, 'REDACTED_ROLLBACK_REASON');
  assert.equal(JSON.stringify(redacted).includes(`${GHP}secretToken999`), false);
});

test('handleMcpConnectorRequest enforces byte bounds, JSON-RPC 2.0 envelopes, notifications, and lifecycle methods', () => {
  assert.equal(handleMcpConnectorRequest('').error.code, -32700);
  assert.equal(handleMcpConnectorRequest('{bad json').error.code, -32700);
  assert.equal(handleMcpConnectorRequest('[]').error.code, -32600);
  assert.equal(handleMcpConnectorRequest('{"__proto__":{"x":1}}').error.code, -32600);

  const multiByteOversize = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'ping',
    params: { pad: '€'.repeat(25_000) }
  });
  assert.ok(multiByteOversize.length < MAX_MCP_REQUEST_BYTES);
  assert.ok(Buffer.byteLength(multiByteOversize, 'utf8') > MAX_MCP_REQUEST_BYTES);
  assert.equal(handleMcpConnectorRequest(multiByteOversize).error.code, -32600);
  assert.equal(handleMcpConnectorRequest(multiByteOversize).error.data.reason, 'PAYLOAD_TOO_LARGE');

  const oversizeObj = {
    jsonrpc: '2.0',
    id: 1,
    method: 'ping',
    params: { pad: 'a'.repeat(MAX_MCP_REQUEST_BYTES) }
  };
  assert.equal(handleMcpConnectorRequest(oversizeObj).error.data.reason, 'PAYLOAD_TOO_LARGE');

  let deep = { leaf: true };
  for (let i = 0; i < 14; i++) deep = { nested: deep };
  assert.equal(handleMcpConnectorRequest(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: deep })).error.code, -32600);

  const wide = Array.from({ length: 255 }, (_, idx) => ({ a: idx, b: idx, c: idx }));
  const hugeBudget = {
    jsonrpc: '2.0',
    id: 1,
    method: 'ping',
    params: Object.fromEntries(Array.from({ length: 10 }, (_, idx) => [`k${idx}`, wide]))
  };
  assert.equal(handleMcpConnectorRequest(hugeBudget).error.code, -32600);
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 1, method: 'ping', params: { badNum: Number.NaN } }).error.code, -32600);
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 1, method: 'ping', params: { fn: () => {} } }).error.code, -32600);
  const sparse = new Array(2);
  sparse[0] = 'only-first';
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 1, method: 'ping', params: { sparse } }).error.code, -32600);
  const holeWithExtra = Object.assign(new Array(1), { extra: 1 });
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 1, method: 'ping', params: { holeWithExtra } }).error.code, -32600);
  assert.equal(handleMcpConnectorRequest(null).error.code, -32600);

  for (const badId of [1.5, true, '', 'id\n1', {}]) {
    const err = handleMcpConnectorRequest({ jsonrpc: '2.0', id: badId, method: 'ping' });
    assert.equal(err.error.code, -32600);
    assert.equal(err.id, null);
  }

  for (const badEnvelope of [
    { jsonrpc: '1.0', id: 'req-1', method: 'ping' },
    { jsonrpc: '2.0', id: 'req-1', method: '' },
    { jsonrpc: '2.0', id: 'req-1', method: 'ping', extra: 1 }
  ]) {
    const err = handleMcpConnectorRequest(badEnvelope);
    assert.equal(err.error.code, -32600);
    assert.equal(err.id, 'req-1');
  }

  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: undefined,
    method: 'notifications/cancelled',
    params: { _meta: { progressToken: 'tok-notify', count: 1 } }
  }), null);
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', method: 'notifications/initialized', params: [] }), null);
  assert.equal(handleMcpConnectorRequest('{"jsonrpc":"2.0","method":"notifications/initialized","params":[]}'), null);
  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
    params: { _meta: 'invalid' }
  }), null);

  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 2, method: 'ping', params: [] }).error.code, -32602);
  for (const invalidCtx of [
    null,
    { unexpected: true },
    { stop: 'true' },
    { stop: 1 },
    { stop: {} },
    { killSwitch: 'true' },
    { killSwitch: 1 },
    { killSwitch: {} },
    { nowMs: -1 },
    { nowMs: '1000' }
  ]) {
    const ctxErr = handleMcpConnectorRequest({ jsonrpc: '2.0', id: 2, method: 'ping' }, invalidCtx);
    assert.equal(ctxErr.error.code, -32602);
    assert.equal(ctxErr.error.data.reason, 'INVALID_CONNECTOR_CONTEXT');
  }

  const initRaw = JSON.stringify({
    jsonrpc: '2.0',
    id: 'init-1',
    method: 'initialize',
    params: {
      _meta: { progressToken: 'tok-1', traceFlag: true },
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'dotnet-maf', version: '1.28.0' }
    }
  });
  const initRes = handleMcpConnectorRequest(initRaw);
  assert.deepEqual(initRes, {
    jsonrpc: '2.0',
    id: 'init-1',
    result: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: MCP_SERVER_NAME, version: CONNECTOR_PROTOCOL_VERSION }
    }
  });
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: null, method: 'initialize' }).id, null);
  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 3,
    method: 'initialize',
    params: { protocolVersion: '' }
  }).error.code, -32602);

  assert.deepEqual(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 4,
    method: 'ping',
    params: { _meta: { progressToken: 'tok-1' } }
  }), {
    jsonrpc: '2.0',
    id: 4,
    result: {}
  });
  assert.deepEqual(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 40,
    method: 'ping',
    params: { _meta: { progressToken: 42 } }
  }), {
    jsonrpc: '2.0',
    id: 40,
    result: {}
  });
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 4, method: 'ping', params: { a: 1 } }).error.code, -32602);

  const listRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/list',
    params: { _meta: { progressToken: 'tok-1' }, cursor: 'page-1' }
  });
  assert.equal(listRes.result.tools.length, 8);
  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/list',
    params: { bad: 1 }
  }).error.code, -32602);
  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/list',
    params: { cursor: 123 }
  }).error.code, -32602);

  for (const badMeta of [
    [],
    { progressToken: '' },
    { progressToken: 1.5 },
    { nestedArr: [`${GHO}secretInMetaArray`] },
    { nestedObj: { token: `${GHU}secretInMetaObj` } },
    { claudeCodeOauthToken: 'opaque-meta-val' },
    { CLAUDE_CODE_OAUTH_TOKEN: 'opaque-meta-env-val' },
    { GH_TOKEN: 'opaque-meta-gh-val' },
    { GH_ENTERPRISE_TOKEN: 'opaque-meta-ghe-val' },
    { GITHUB_ENTERPRISE_TOKEN: 'opaque-meta-ghent-val' },
    { APIKey: 'opaque-meta-acronym-key' },
    { APIKEY: 'opaque-meta-compact-key' },
    { authorization: 'opaque-auth-header-placeholder' },
    { access_token: 'opaque-snake-access' },
    { api_key: 'opaque-snake-key' }
  ]) {
    const metaErr = handleMcpConnectorRequest({
      jsonrpc: '2.0',
      id: 'meta-bad',
      method: 'ping',
      params: { _meta: badMeta }
    });
    assert.equal(metaErr.error.code, -32602);
    assert.equal(metaErr.error.data.reason, 'INVALID_MCP_META');
  }

  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 6, method: 'resources/write' }).error.code, -32601);
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 123 } }).error.code, -32602);
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'ping', arguments: [] } }).error.code, -32602);
  assert.equal(handleMcpConnectorRequest({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'delete_branch' } }).error.data.reason, 'UNKNOWN_TOOL');

  const stopped = handleMcpConnectorRequest(
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'get_repo_knowledge_map' } },
    { killSwitch: true }
  );
  assert.equal(stopped.result.isError, true);
  assert.equal(stopped.result.structuredContent.reason, 'CONNECTOR_STOPPED');

  const stoppedByStopFlag = handleMcpConnectorRequest(
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'get_repo_knowledge_map' } },
    { stop: true, killSwitch: false }
  );
  assert.equal(stoppedByStopFlag.result.isError, true);
  assert.equal(stoppedByStopFlag.result.structuredContent.reason, 'CONNECTOR_STOPPED');
});

test('tools/call get_repo_knowledge_map enforces authorizedRepositories, explicit freshness timestamps, and consumer thresholds', () => {
  const ctx = { ...authorizedContext(), nowMs: NOW_MS };

  const sfRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-sf',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: { repositoryId: FACTORY_REPO_ID, repository: 'Jamula/SoftwareFactory', nowMs: NOW_MS }
    }
  }, authorizedContext());
  assert.equal(sfRes.result.isError, false);
  const sfMap = sfRes.result.structuredContent;
  assert.deepEqual(JSON.parse(sfRes.result.content[0].text), sfMap);
  assert.equal(sfMap.authorized, true);
  assert.equal(sfMap.verifiedAtMs, NOW_MS);
  assert.deepEqual(sfMap.coverageThresholds, { line: 98, branch: 95 });
  assert.equal(sfMap.architectureInvariants.externalMergeAuthorityOnly, true);
  assert.equal(sfMap.architectureInvariants.allowDirectMergeOrPolicyWrite, false);
  assert.ok(sfMap.lanes.some(lane => lane.id === 'factory-lane'));
  const sfFactoryComp = sfMap.components.find(comp => comp.id === 'engineering-factory');
  assert.ok(sfFactoryComp);
  assert.ok(sfFactoryComp.tests.includes('tests/engineering-factory/mcp-agent-connector.test.mjs'));

  const explicitInventory = [
    ...new Set([
      ...defaultSoftwareFactoryTestInventory(),
      'tests/engineering-factory/mcp-agent-connector.test.mjs'
    ])
  ];
  const sfExplicitInvRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-sf-inv-ok',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        nowMs: NOW_MS,
        testInventory: explicitInventory
      }
    }
  }, authorizedContext());
  assert.equal(sfExplicitInvRes.result.isError, false);

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-sf-inv-missing-connector',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        nowMs: NOW_MS,
        testInventory: defaultSoftwareFactoryTestInventory()
      }
    }
  }, authorizedContext()).result.structuredContent.reason, 'TEST_INVENTORY_UNALIGNED');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-sf-inv-missing-baseline',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        nowMs: NOW_MS,
        testInventory: ['tests/engineering-factory/mcp-agent-connector.test.mjs']
      }
    }
  }, authorizedContext()).result.structuredContent.reason, 'TEST_INVENTORY_UNALIGNED');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-sf-inv-bad-type',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        nowMs: NOW_MS,
        testInventory: [123]
      }
    }
  }, authorizedContext()).result.structuredContent.reason, 'INVALID_KNOWLEDGE_MAP_ARGUMENTS');

  const consumerRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-consumer',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: { repositoryId: CONSUMER_REPO_ID, revision: HEAD_SHA, nowMs: NOW_MS }
    }
  }, ctx);
  assert.equal(consumerRes.result.isError, false);
  assert.deepEqual(consumerRes.result.structuredContent.coverageThresholds, { line: 97, branch: 92 });
  assert.equal(consumerRes.result.structuredContent.lanes.length, 2);
  assert.equal(consumerRes.result.structuredContent.lanes[1].specialist, null);

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-missing-now',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: { repositoryId: CONSUMER_REPO_ID, revision: HEAD_SHA }
    }
  }, authorizedContext()).result.structuredContent.reason, 'FRESHNESS_TIMESTAMP_REQUIRED');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-mismatch-now',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: { repositoryId: CONSUMER_REPO_ID, revision: HEAD_SHA, nowMs: NOW_MS + 5 }
    }
  }, ctx).result.structuredContent.reason, 'CLOCK_MISMATCH');

  const laneOnlyCtx = {
    nowMs: NOW_MS,
    authorizedRepositories: [
      {
        repositoryId: 33001100,
        repository: 'Synthetic/FamilyTree',
        revision: HEAD_SHA,
        lanes: [{ id: 'backend', specialist: 'api', owners: ['src/backend'] }]
      }
    ]
  };
  const laneOnlyRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-lanes',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: 33001100 } }
  }, laneOnlyCtx);
  assert.equal(laneOnlyRes.result.isError, false);
  assert.deepEqual(laneOnlyRes.result.structuredContent.coverageThresholds, { line: 95, branch: 90 });

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-unauth',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: 999999 } }
  }, ctx).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-cross',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: { repositoryId: FACTORY_REPO_ID, repository: 'Synthetic/Spellbook' }
    }
  }, ctx).result.structuredContent.reason, 'CROSS_REPO_ACCESS_DENIED');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-stale-rev',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: { repositoryId: FACTORY_REPO_ID, revision: OTHER_SHA }
    }
  }, ctx).result.structuredContent.reason, 'STALE_KNOWLEDGE_REVISION');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-no-rev',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: FACTORY_REPO_ID, nowMs: NOW_MS } }
  }, {
    authorizedRepositories: [{ repositoryId: FACTORY_REPO_ID, repository: 'Jamula/SoftwareFactory' }]
  }).result.structuredContent.reason, 'REVISION_REQUIRED');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-bad-args',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: -1 } }
  }, ctx).result.structuredContent.reason, 'INVALID_KNOWLEDGE_MAP_ARGUMENTS');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-no-ctx',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: FACTORY_REPO_ID, nowMs: NOW_MS } }
  }, {}).result.structuredContent.reason, 'AUTHORIZATION_CONTEXT_INVALID');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-spoof-id',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: FACTORY_REPO_ID, nowMs: NOW_MS } }
  }, {
    authorizedRepositories: [{ repositoryId: FACTORY_REPO_ID, repository: 'Spoof/Repo', revision: HEAD_SHA }]
  }).result.structuredContent.reason, 'REPOSITORY_IDENTITY_MISMATCH');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-floor',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: FACTORY_REPO_ID, nowMs: NOW_MS } }
  }, {
    authorizedRepositories: [{
      repositoryId: FACTORY_REPO_ID,
      repository: 'Jamula/SoftwareFactory',
      coverage: { line: 95, branch: 95 },
      revision: HEAD_SHA
    }]
  }).result.structuredContent.reason, 'COVERAGE_FLOOR_VIOLATION');

  for (const badAuthList of [
    [{ repositoryId: 0, repository: 'Synthetic/Bad' }],
    [
      { repositoryId: 10, repository: 'Synthetic/One', revision: HEAD_SHA },
      { repositoryId: 10, repository: 'Synthetic/Two', revision: HEAD_SHA }
    ],
    [{ repositoryId: 10, repository: 'Synthetic/One', defaultBranch: 'bad..branch' }],
    [{ repositoryId: 10, repository: 'Synthetic/One', coverage: { line: 101, branch: 90 } }]
  ]) {
    assert.equal(handleMcpConnectorRequest({
      jsonrpc: '2.0',
      id: 'km-auth-bad',
      method: 'tools/call',
      params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: 10, nowMs: NOW_MS } }
    }, { authorizedRepositories: badAuthList }).result.structuredContent.reason, 'AUTHORIZATION_CONTEXT_INVALID');
  }

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-bad-pc',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: 10, revision: HEAD_SHA, nowMs: NOW_MS } }
  }, {
    authorizedRepositories: [{ repositoryId: 10, repository: 'Synthetic/One', projectConfig: {} }]
  }).result.structuredContent.reason, 'INVALID_PROJECT_CONFIG');

  const trunkConfig = consumerProjectConfig();
  trunkConfig.project.defaultBranch = 'trunk';
  for (const conflictingEnrollment of [
    { repositoryId: CONSUMER_REPO_ID, repository: 'Synthetic/Spellbook', revision: HEAD_SHA, projectConfig: trunkConfig },
    {
      repositoryId: CONSUMER_REPO_ID,
      repository: 'Synthetic/Spellbook',
      defaultBranch: 'main',
      revision: HEAD_SHA,
      projectConfig: trunkConfig
    }
  ]) {
    assert.equal(handleMcpConnectorRequest({
      jsonrpc: '2.0',
      id: 'km-branch-conflict',
      method: 'tools/call',
      params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: CONSUMER_REPO_ID, nowMs: NOW_MS } }
    }, { authorizedRepositories: [conflictingEnrollment] }).result.structuredContent.reason, 'BRANCH_METADATA_CONFLICT');
  }

  const alignedTrunkRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-branch-trunk-ok',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: CONSUMER_REPO_ID, nowMs: NOW_MS } }
  }, {
    authorizedRepositories: [{
      repositoryId: CONSUMER_REPO_ID,
      repository: 'Synthetic/Spellbook',
      defaultBranch: 'trunk',
      revision: HEAD_SHA,
      projectConfig: trunkConfig
    }]
  });
  assert.equal(alignedTrunkRes.result.isError, false);
  assert.equal(alignedTrunkRes.result.structuredContent.defaultBranch, 'trunk');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-expired-pc',
    method: 'tools/call',
    params: {
      name: 'get_repo_knowledge_map',
      arguments: { repositoryId: CONSUMER_REPO_ID, revision: HEAD_SHA, nowMs: NOW_MS + 900_000 }
    }
  }, authorizedContext()).result.structuredContent.reason, 'STALE_KNOWLEDGE_MAP');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-unavail',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: 10, revision: HEAD_SHA, nowMs: NOW_MS } }
  }, {
    authorizedRepositories: [{ repositoryId: 10, repository: 'Synthetic/One' }]
  }).result.structuredContent.reason, 'KNOWLEDGE_MAP_UNAVAILABLE');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'km-bad-lanes',
    method: 'tools/call',
    params: { name: 'get_repo_knowledge_map', arguments: { repositoryId: 10, revision: HEAD_SHA, nowMs: NOW_MS } }
  }, {
    authorizedRepositories: [{
      repositoryId: 10,
      repository: 'Synthetic/One',
      lanes: [
        { id: 'lane-a', specialist: 'api', owners: ['src'] },
        { id: 'lane-b', specialist: 'ui', owners: ['src/nested'] }
      ]
    }]
  }).result.structuredContent.reason, 'INVALID_LANE_OWNERSHIP');
});

test('tools/call evaluate_gate_status delegates read-only to core.mjs and protected-squash.mjs', () => {
  const { scope, policy, snapshot, intent, evidence } = buildProtectedSquashFixtures();
  const ctx = authorizedContext();

  const candidateOk = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-cand-ok',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: { mode: 'candidate', policy, snapshot }
    }
  }, ctx);
  assert.equal(candidateOk.result.isError, false);
  assert.deepEqual(candidateOk.result.structuredContent, {
    shadow: true,
    readOnly: true,
    evaluator: 'core.evaluate',
    mode: 'candidate',
    state: 'eligible',
    eligible: true,
    reason: 'SHADOW_ELIGIBLE',
    externalMergeAuthorityOnly: true,
    liveMerge: false,
    allowDirectMergeOrPolicyWrite: false
  });

  const candidateBlocked = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-cand-block',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: { mode: 'candidate', policy, snapshot: { ...snapshot, threadsResolved: false } }
    }
  });
  assert.equal(candidateBlocked.result.isError, false);
  assert.equal(candidateBlocked.result.structuredContent.eligible, false);
  assert.equal(candidateBlocked.result.structuredContent.reason, 'THREADS_OR_SECURITY_UNKNOWN');
  assert.equal(candidateBlocked.result.structuredContent.externalMergeAuthorityOnly, true);
  assert.equal(candidateBlocked.result.structuredContent.liveMerge, false);

  const squashOk = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-squash-ok',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: { mode: 'protected-squash', intent, evidence }
    }
  }, ctx);
  assert.equal(squashOk.result.isError, false);
  assert.equal(squashOk.result.structuredContent.eligible, true);
  assert.equal(squashOk.result.structuredContent.reason, 'SHADOW_SQUASH_ELIGIBLE');
  assert.equal(squashOk.result.structuredContent.externalMergeAuthorityOnly, true);
  assert.equal(squashOk.result.structuredContent.liveMerge, false);

  const squashBlocked = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-squash-block',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: { mode: 'protected-squash', intent, evidence: { ...evidence, draft: true }, scope }
    }
  }, ctx);
  assert.equal(squashBlocked.result.isError, false);
  assert.equal(squashBlocked.result.structuredContent.eligible, false);
  assert.equal(squashBlocked.result.structuredContent.reason, 'STOPPED_OR_UNAUTHORIZED');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-unauth-cand',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: { mode: 'candidate', policy: { ...policy, repository: 'Unauthorized/Repo' }, snapshot }
    }
  }, ctx).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-unauth-cand-type',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: { mode: 'candidate', policy: { ...policy, repository: 123 }, snapshot }
    }
  }, ctx).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');

  const spellbookReviewer = 'independent-human-reviewer';
  const spellbookPolicy97 = {
    ...policy,
    repository: 'Synthetic/Spellbook',
    reviewers: [spellbookReviewer],
    coverage: { line: 97, branch: 92 }
  };
  const spellbookSnapshot97 = {
    ...snapshot,
    repository: 'Synthetic/Spellbook',
    coverage: { head: HEAD_SHA, line: 97, branch: 92, complete: true },
    reviews: [{ reviewer: spellbookReviewer, head: HEAD_SHA, state: 'APPROVED' }]
  };
  const spellbookCandidateOk = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-spellbook-cand-ok',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: { mode: 'candidate', policy: spellbookPolicy97, snapshot: spellbookSnapshot97 }
    }
  }, ctx);
  assert.equal(spellbookCandidateOk.result.isError, false);
  assert.equal(spellbookCandidateOk.result.structuredContent.eligible, true);

  const spellbookWeakCand = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-spellbook-cand-weak',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: {
        mode: 'candidate',
        policy: { ...spellbookPolicy97, coverage: { line: 95, branch: 90 } },
        snapshot: {
          ...spellbookSnapshot97,
          coverage: { head: HEAD_SHA, line: 95, branch: 90, complete: true }
        }
      }
    }
  }, ctx);
  assert.equal(spellbookWeakCand.result.isError, true);
  assert.equal(spellbookWeakCand.result.structuredContent.eligible, false);
  assert.equal(spellbookWeakCand.result.structuredContent.reason, 'COVERAGE_FLOOR_VIOLATION');

  const spellbookScope = {
    repository: 'Synthetic/Spellbook',
    repositoryId: CONSUMER_REPO_ID,
    branch: 'main',
    requiredChecks: policy.checks.map(c => c.name)
  };
  const spellbookIntent = {
    repository: 'Synthetic/Spellbook',
    repositoryId: CONSUMER_REPO_ID,
    branch: 'main',
    number: 12,
    expectedHead: HEAD_SHA,
    expectedBase: BASE_SHA
  };
  const spellbookSquashSnapshot = { ...spellbookSnapshot97 };
  delete spellbookSquashSnapshot.reviews;
  delete spellbookSquashSnapshot.threadsResolved;
  delete spellbookSquashSnapshot.securityClear;
  delete spellbookSquashSnapshot.coverage;
  const spellbookEvidence97 = {
    ...evidence,
    repository: 'Synthetic/Spellbook',
    repositoryId: CONSUMER_REPO_ID,
    protection: {
      ...evidence.protection,
      repository: 'Synthetic/Spellbook',
      repositoryId: CONSUMER_REPO_ID
    },
    policy: spellbookPolicy97,
    snapshot: spellbookSquashSnapshot,
    reviewHistory: [{ sequence: 1, reviewer: spellbookReviewer, head: HEAD_SHA, state: 'APPROVED' }],
    coverageReports: [{ component: 'component', head: HEAD_SHA, lines: 97, lineTotal: 100, branches: 92, branchTotal: 100 }]
  };
  const spellbookSquashOk = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-spellbook-squash-ok',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: {
        mode: 'protected-squash',
        intent: spellbookIntent,
        evidence: spellbookEvidence97,
        scope: spellbookScope
      }
    }
  }, ctx);
  assert.equal(spellbookSquashOk.result.isError, false);
  assert.equal(spellbookSquashOk.result.structuredContent.eligible, true);

  const spellbookWeakSquash = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-spellbook-squash-weak',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: {
        mode: 'protected-squash',
        intent: spellbookIntent,
        evidence: {
          ...spellbookEvidence97,
          policy: { ...spellbookPolicy97, coverage: { line: 95, branch: 90 } },
          coverageReports: [{ component: 'component', head: HEAD_SHA, lines: 95, lineTotal: 100, branches: 90, branchTotal: 100 }]
        },
        scope: spellbookScope
      }
    }
  }, ctx);
  assert.equal(spellbookWeakSquash.result.isError, true);
  assert.equal(spellbookWeakSquash.result.structuredContent.eligible, false);
  assert.equal(spellbookWeakSquash.result.structuredContent.reason, 'COVERAGE_FLOOR_VIOLATION');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-default-floor-violation',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: {
        mode: 'candidate',
        policy: { ...spellbookPolicy97, coverage: { line: 94, branch: 90 } },
        snapshot: spellbookSnapshot97
      }
    }
  }).result.structuredContent.reason, 'COVERAGE_FLOOR_VIOLATION');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-squash-missing-policy',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: {
        mode: 'protected-squash',
        intent,
        evidence: { ...evidence, policy: null }
      }
    }
  }).result.structuredContent.reason, 'COVERAGE_FLOOR_VIOLATION');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-unauth-squash',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: {
        mode: 'protected-squash',
        intent,
        evidence,
        scope: { repository: 'Unauthorized/Repo', repositoryId: 999, branch: 'main' }
      }
    }
  }, ctx).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'gate-bad-ctx',
    method: 'tools/call',
    params: { name: 'evaluate_gate_status', arguments: { mode: 'candidate', policy, snapshot } }
  }, { authorizedRepositories: [] }).result.structuredContent.reason, 'AUTHORIZATION_CONTEXT_INVALID');

  for (const badGateArgs of [
    { mode: 'live-merge' },
    { mode: 'candidate', policy: {} },
    { mode: 'protected-squash', intent: {} }
  ]) {
    const denied = handleMcpConnectorRequest({
      jsonrpc: '2.0',
      id: 'gate-bad',
      method: 'tools/call',
      params: { name: 'evaluate_gate_status', arguments: badGateArgs }
    });
    assert.equal(denied.result.isError, true);
    assert.equal(denied.result.structuredContent.reason, 'INVALID_GATE_EVALUATION_ARGUMENTS');
    assert.equal(denied.result.structuredContent.externalMergeAuthorityOnly, true);
    assert.equal(denied.result.structuredContent.liveMerge, false);
  }
});

test('tools/call get_bounded_work_item_context validates W3C traceparent, secrets, and control-plane paths', () => {
  assert.equal(isValidTraceparent(VALID_TRACEPARENT), true);
  for (const badTrace of [
    null,
    '01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    `00-${'0'.repeat(32)}-00f067aa0ba902b7-01`,
    `00-4bf92f3577b34da6a3ce929d0e0e4736-${'0'.repeat(16)}-01`,
    '00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01'
  ]) {
    assert.equal(isValidTraceparent(badTrace), false);
  }

  const ctx = authorizedContext();
  const validRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'wi-1',
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        issueNumber: 136,
        pullRequestNumber: 200,
        traceparent: VALID_TRACEPARENT,
        summary: `Implement task${HYPHEN}1 and risk${HYPHEN}class MCP multi-agent connector`,
        notes: [`Preserve deterministic disk${HYPHEN}cache and external merge gates`],
        ownedPaths: [
          'src/features/connector-client.mjs',
          'tests/engineering-factory/mcp-agent-connector.test.mjs',
          'docs/mcp-multi-agent-connector.md'
        ],
        additionalForbiddenPaths: ['apphost.cs']
      }
    }
  }, ctx);
  assert.equal(validRes.result.isError, false);
  const workItem = validRes.result.structuredContent;
  assert.equal(workItem.maxRepairIterations, 2);
  assert.equal(workItem.secretsStripped, false);
  assert.ok(workItem.forbiddenControlPlanePaths.includes('tools/engineering-factory/core.mjs'));
  assert.ok(workItem.forbiddenControlPlanePaths.includes('.github/softwarefactory-policy.json'));
  assert.ok(workItem.forbiddenControlPlanePaths.includes('tools/engineering-factory/review-history.mjs'));
  assert.ok(workItem.forbiddenControlPlanePaths.includes('tools/engineering-factory/review-batch.mjs'));
  assert.ok(workItem.forbiddenControlPlanePaths.includes('apphost.cs'));

  for (const secretSample of [
    `token ${GHP}abc123XYZ`,
    `oauth ${GHO}abc123XYZ`,
    `user token ${GHU}abc123XYZ`,
    `server token ${GHS}abc123XYZ`,
    `refresh token ${GHR}abc123XYZ`,
    `fine grained ${GHPAT}11AABBCC`,
    `openai key ${SK}proj-998877`,
    `anthropic key ${SK_ANT}api03-998877`,
    'header Bearer eyJhbGciOiJIUzI1NiJ9',
    'header BEARER upperCaseBearerSecret',
    'header bEaReR mixedCaseBearerSecret'
  ]) {
    const rejected = handleMcpConnectorRequest({
      jsonrpc: '2.0',
      id: 'wi-sec-reject',
      method: 'tools/call',
      params: {
        name: 'get_bounded_work_item_context',
        arguments: {
          repositoryId: FACTORY_REPO_ID,
          issueNumber: 136,
          traceparent: VALID_TRACEPARENT,
          summary: `Context with ${secretSample}`,
          ownedPaths: ['docs/mcp-multi-agent-connector.md']
        }
      }
    });
    assert.equal(rejected.result.isError, true);
    assert.equal(rejected.result.structuredContent.reason, 'SECRET_TOKEN_REJECTED');
    assert.equal(JSON.stringify(rejected).includes(secretSample.split(' ').at(-1)), false);
  }

  const strippedRes = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'wi-sec-strip',
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        issueNumber: 136,
        traceparent: VALID_TRACEPARENT,
        summary: `Summary with BEARER topSecretHeader and ${GHO}oauthSecret1 and GHP_NON_PREFIX`,
        notes: [
          `Auth header bEaReR secretJwtValue and ${GHU}userSecret2 and ${GHR}refreshSecret3 and key ${SK_ANT}999`,
          'No secret in second note'
        ],
        ownedPaths: ['docs/mcp-multi-agent-connector.md'],
        maxRepairIterations: 3,
        secretHandling: 'strip'
      }
    }
  });
  assert.equal(strippedRes.result.isError, false);
  assert.equal(strippedRes.result.structuredContent.secretsStripped, true);
  assert.equal(strippedRes.result.structuredContent.summary, 'Summary with [REDACTED] and [REDACTED] and GHP_NON_PREFIX');
  assert.equal(
    strippedRes.result.structuredContent.notes[0],
    'Auth header [REDACTED] and [REDACTED] and [REDACTED] and key [REDACTED]'
  );
  for (const leaked of ['secretJwtValue', 'topSecretHeader', 'oauthSecret1', 'userSecret2', 'refreshSecret3']) {
    assert.equal(JSON.stringify(strippedRes).includes(leaked), false);
  }

  for (const secretHandling of ['reject', 'strip']) {
    for (const secretPathArgs of [
      {
        ownedPaths: [`docs/${GHP}SyntheticConnectorCanary1234567890`],
        secretHandling
      },
      {
        ownedPaths: ['docs/mcp-multi-agent-connector.md'],
        additionalForbiddenPaths: [`config/${SK_ANT}SyntheticCanary987654321`],
        secretHandling
      }
    ]) {
      const secretPathRes = handleMcpConnectorRequest({
        jsonrpc: '2.0',
        id: `wi-sec-path-${secretHandling}`,
        method: 'tools/call',
        params: {
          name: 'get_bounded_work_item_context',
          arguments: {
            repositoryId: FACTORY_REPO_ID,
            issueNumber: 136,
            traceparent: VALID_TRACEPARENT,
            summary: 'Clean summary',
            ...secretPathArgs
          }
        }
      });
      assert.equal(secretPathRes.result.isError, true);
      assert.equal(secretPathRes.result.structuredContent.reason, 'SECRET_TOKEN_REJECTED');
      assert.equal(JSON.stringify(secretPathRes).includes('SyntheticConnectorCanary1234567890'), false);
      assert.equal(JSON.stringify(secretPathRes).includes('SyntheticCanary987654321'), false);
    }
  }

  for (const forbiddenOwned of [
    ['.github/workflows/ci.yml'],
    ['.github/agentic.lock.yml'],
    ['.github/softwarefactory-policy.json'],
    ['tools/engineering-factory/core.mjs'],
    ['tools/engineering-factory/review-history.mjs'],
    ['tools/engineering-factory/review-batch.mjs'],
    ['tools/engineering-factory/budget.mjs'],
    ['tools/engineering-factory/mcp-agent-connector.mjs'],
    ['tools/engineering-factory']
  ]) {
    assert.equal(handleMcpConnectorRequest({
      jsonrpc: '2.0',
      id: 'wi-forbid',
      method: 'tools/call',
      params: {
        name: 'get_bounded_work_item_context',
        arguments: {
          repositoryId: FACTORY_REPO_ID,
          issueNumber: 136,
          traceparent: VALID_TRACEPARENT,
          summary: 'Attempt protected edit',
          ownedPaths: forbiddenOwned
        }
      }
    }).result.structuredContent.reason, 'FORBIDDEN_CONTROL_PLANE_PATH');
  }

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'wi-bad-trace',
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        issueNumber: 136,
        traceparent: 'bad',
        summary: 'Valid summary',
        ownedPaths: ['docs/mcp-multi-agent-connector.md']
      }
    }
  }).result.structuredContent.reason, 'INVALID_TRACEPARENT');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'wi-bad-iter',
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        issueNumber: 136,
        traceparent: VALID_TRACEPARENT,
        summary: 'Valid summary',
        ownedPaths: ['docs/mcp-multi-agent-connector.md'],
        maxRepairIterations: 6
      }
    }
  }).result.structuredContent.reason, 'INVALID_MAX_REPAIR_ITERATIONS');

  for (const invalidArgs of [
    {
      repositoryId: FACTORY_REPO_ID,
      issueNumber: 136,
      traceparent: VALID_TRACEPARENT,
      summary: 'Valid summary',
      ownedPaths: ['../escape.mjs']
    },
    {
      repositoryId: FACTORY_REPO_ID,
      issueNumber: 136,
      traceparent: VALID_TRACEPARENT,
      summary: 'Valid summary',
      ownedPaths: ['docs/mcp-multi-agent-connector.md'],
      secretHandling: 'allow'
    },
    {
      repositoryId: FACTORY_REPO_ID,
      issueNumber: 136,
      traceparent: VALID_TRACEPARENT,
      summary: 'Valid summary',
      ownedPaths: ['docs/mcp-multi-agent-connector.md'],
      notes: ['']
    },
    {
      repositoryId: FACTORY_REPO_ID,
      issueNumber: 136,
      traceparent: VALID_TRACEPARENT,
      summary: 'Valid summary',
      ownedPaths: ['docs/mcp-multi-agent-connector.md'],
      additionalForbiddenPaths: ['/abs/path']
    }
  ]) {
    assert.equal(handleMcpConnectorRequest({
      jsonrpc: '2.0',
      id: 'wi-invalid',
      method: 'tools/call',
      params: { name: 'get_bounded_work_item_context', arguments: invalidArgs }
    }).result.structuredContent.reason, 'INVALID_WORK_ITEM_ARGUMENTS');
  }

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'wi-unauth',
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: 999999,
        issueNumber: 136,
        traceparent: VALID_TRACEPARENT,
        summary: 'Valid summary',
        ownedPaths: ['docs/mcp-multi-agent-connector.md']
      }
    }
  }, ctx).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');

  assert.equal(handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'wi-bad-auth-ctx',
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        issueNumber: 136,
        traceparent: VALID_TRACEPARENT,
        summary: 'Valid summary',
        ownedPaths: ['docs/mcp-multi-agent-connector.md']
      }
    }
  }, { authorizedRepositories: [] }).result.structuredContent.reason, 'AUTHORIZATION_CONTEXT_INVALID');
});

test('tools/call validate_provider_isolation validates IChatClient, Codex, and Claude adapters via MCP', () => {
  const ichatOk = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'iso-ichat',
    method: 'tools/call',
    params: {
      name: 'validate_provider_isolation',
      arguments: copilotConfig({ adapter: 'microsoft-extensions-ai-ichatclient' })
    }
  });
  assert.equal(ichatOk.result.isError, false);
  assert.equal(ichatOk.result.structuredContent.valid, true);

  const codexFail = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'iso-codex-fail',
    method: 'tools/call',
    params: {
      name: 'validate_provider_isolation',
      arguments: codexConfig({ adapter: 'openai-agents-sdk', env: { OPENAI_AGENTS_DISABLE_TRACING: '0' } })
    }
  });
  assert.equal(codexFail.result.isError, true);
  assert.equal(codexFail.result.structuredContent.reason, 'EXTERNAL_TRACING_NOT_DISABLED');

  const claudeFail = handleMcpConnectorRequest({
    jsonrpc: '2.0',
    id: 'iso-claude-fail',
    method: 'tools/call',
    params: {
      name: 'validate_provider_isolation',
      arguments: claudeConfig({ adapter: 'claude-agent-sdk', preToolUseOnFailure: 'ignore' })
    }
  });
  assert.equal(claudeFail.result.isError, true);
  assert.equal(claudeFail.result.structuredContent.reason, 'PRE_TOOL_HOOK_NOT_FAIL_CLOSED');
});

test('subscription entitlement metadata and credential-bearing env/config keys fail closed without raw tokens', () => {
  assert.equal(MAX_MCP_FRAMED_LINES, 100);
  assert.deepEqual(CROSS_MODEL_MODES, ['independent-review', 'specialist-fallback']);

  const { includedQuotaVerified: _dropClaudeQuota, ...claudePlanCfg } =
    claudeConfig({ oauthEntitlementVerified: true });
  const claudePlanRes = validateMultiAgentConnectorConfig(claudePlanCfg);
  assert.equal(claudePlanRes.valid, true);
  assert.equal(claudePlanRes.oauthEntitlementVerified, true);

  const { includedQuotaVerified: _dropCodexQuota, ...codexPlanCfg } =
    codexConfig({ oauthEntitlementVerified: true });
  const codexPlanRes = validateMultiAgentConnectorConfig(codexPlanCfg);
  assert.equal(codexPlanRes.valid, true);
  assert.equal(codexPlanRes.oauthEntitlementVerified, true);

  const copilotPlanAligned = validateMultiAgentConnectorConfig(
    copilotConfig({ oauthEntitlementVerified: true, env: { COPILOT_TRACE_MODE: 'local' } })
  );
  assert.equal(copilotPlanAligned.valid, true);
  assert.equal(copilotPlanAligned.oauthEntitlementVerified, true);
  assert.equal(
    validateMultiAgentConnectorConfig(copilotConfig({ oauthEntitlementVerified: false })).reason,
    'OAUTH_ENTITLEMENT_UNVERIFIED'
  );

  const { includedQuotaVerified: _dropClaudeUnverified, ...claudeUnverifiedPlan } =
    claudeConfig({ oauthEntitlementVerified: false });
  const { includedQuotaVerified: _dropCodexUnverified, ...codexUnverifiedPlan } =
    codexConfig({ oauthEntitlementVerified: false });
  for (const unverifiedPlanCfg of [
    claudeUnverifiedPlan,
    claudeConfig({ includedQuotaVerified: true, oauthEntitlementVerified: false }),
    codexUnverifiedPlan
  ]) {
    assert.equal(validateMultiAgentConnectorConfig(unverifiedPlanCfg).reason, 'OAUTH_ENTITLEMENT_UNVERIFIED');
  }

  assert.equal(
    validateMultiAgentConnectorConfig(claudeConfig({
      includedQuotaVerified: false,
      oauthEntitlementVerified: true
    })).reason,
    'INCLUDED_QUOTA_UNVERIFIED'
  );
  assert.equal(
    validateMultiAgentConnectorConfig(claudeConfig({
      includedQuotaVerified: 'yes',
      oauthEntitlementVerified: true
    })).reason,
    'INCLUDED_QUOTA_UNVERIFIED'
  );

  for (const invalidEntitlementFlag of ['true', 1, {}, 'opaque-non-prefix-string']) {
    assert.equal(
      validateMultiAgentConnectorConfig(claudeConfig({ oauthEntitlementVerified: invalidEntitlementFlag })).reason,
      'INVALID_OAUTH_ENTITLEMENT'
    );
  }

  const proxyTrap = {
    get() { throw new Error('proxy trap must never run'); },
    ownKeys() { throw new Error('proxy trap must never run'); }
  };
  const arrWithGetter = [];
  Object.defineProperty(arrWithGetter, '0', {
    enumerable: true,
    get() { throw new Error('array getter must never execute'); }
  });
  const cyclicConfig = copilotConfig();
  cyclicConfig.env = cyclicConfig;
  let sharedDag = { leaf: 1 };
  for (let i = 0; i < 20; i++) {
    sharedDag = { left: sharedDag, right: sharedDag };
  }
  for (const structuralTrap of [
    claudeConfig({ overageHardStopUsdCents: new Proxy({}, proxyTrap) }),
    claudeConfig({ overageHardStopUsdCents: arrWithGetter }),
    claudeConfig({ overageHardStopUsdCents: [Object.create(null)] }),
    claudeConfig({ overageHardStopUsdCents: Object.create(null) }),
    claudeConfig({ overageHardStopUsdCents: Number.NaN }),
    claudeConfig({ overageHardStopUsdCents: () => {} }),
    cyclicConfig,
    claudeConfig({ overageHardStopUsdCents: sharedDag })
  ]) {
    assert.equal(validateMultiAgentConnectorConfig(structuralTrap).reason, 'INVALID_CONNECTOR_CONFIG');
  }
  assert.equal(
    validateMultiAgentConnectorConfig(copilotConfig({ preToolUseOnFailure: 'block' })).reason,
    'INVALID_CONNECTOR_CONFIG'
  );
  assert.equal(
    validateMultiAgentConnectorConfig(codexConfig({ preToolUseOnFailure: 'block' })).reason,
    'INVALID_CONNECTOR_CONFIG'
  );
  assert.equal(
    validateMultiAgentConnectorConfig(copilotConfig({ ownerAuthorized: false })).reason,
    'OWNER_AUTHORIZATION_REQUIRED'
  );
  assert.equal(
    validateMultiAgentConnectorConfig(copilotConfig({ trustedBaseConfigRestored: false })).reason,
    'UNTRUSTED_PROVIDER_CONFIG'
  );
  assert.equal(
    validateMultiAgentConnectorConfig(codexConfig({ overageHardStopUsdCents: 500 })).reason,
    'OVERAGE_HARD_STOP_REQUIRED'
  );
  assert.equal(
    validateMultiAgentConnectorConfig(claudeConfig({ overageHardStopUsdCents: 500 })).reason,
    'OVERAGE_HARD_STOP_REQUIRED'
  );
  assert.equal(
    validateMultiAgentConnectorConfig(claudeConfig({ env: { lowercase_bad: '1' } })).reason,
    'INVALID_CONNECTOR_ENV'
  );

  for (const rejectedCfg of [
    claudeConfig({ oauthEntitlementVerified: `${SK_ANT}canary-1` }),
    claudeConfig({ overageHardStopUsdCents: `${SK_ANT}canary-2` }),
    claudeConfig({ overageHardStopUsdCents: [`${GHP}ArrayCanary`] }),
    claudeConfig({ overageHardStopUsdCents: { nested: `${GHP}ObjCanary` } }),
    codexConfig({ preToolUseOnFailure: `${SK}CrossFieldCodexCanary` }),
    copilotConfig({ preToolUseOnFailure: `${GHP}CrossFieldCopilotCanary` }),
    claudeConfig({ claudeCodeOauthToken: 'opaque-val-1' }),
    claudeConfig({ access_token: 'opaque-val-2' }),
    claudeConfig({ api_key: 'opaque-val-3' }),
    claudeConfig({ authorization: 'opaque-auth-header-placeholder' }),
    codexConfig({ openaiApiKey: 'opaque-val-4' }),
    copilotConfig({ githubToken: 'opaque-val-5' }),
    claudeConfig({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'opaque-val-6' } }),
    claudeConfig({ env: { AUTHORIZATION: 'opaque-auth-header-placeholder' } }),
    claudeConfig({ preToolUseOnFailure: 'warn', env: { CLAUDE_CODE_OAUTH_TOKEN: `${SK_ANT}canary-3` } }),
    claudeConfig({ env: { ANTHROPIC_API_KEY: 'opaque-val-7' } }),
    codexConfig({ env: { OPENAI_AGENTS_DISABLE_TRACING: '1', OPENAI_API_KEY: 'opaque-val-8' } }),
    copilotConfig({ env: { GITHUB_TOKEN: 'opaque-val-9' } }),
    copilotConfig({ env: { GH_TOKEN: 'opaque-val-10' } }),
    copilotConfig({ env: { GH_ENTERPRISE_TOKEN: 'opaque-val-11' } }),
    copilotConfig({ env: { GITHUB_ENTERPRISE_TOKEN: 'opaque-val-12' } }),
    copilotConfig({ env: { APIKEY: 'opaque-val-13' } }),
    claudeConfig({ APIKey: 'opaque-val-14' }),
    claudeConfig({ CLIENTSECRET: 'opaque-val-15' })
  ]) {
    const res = validateMultiAgentConnectorConfig(rejectedCfg);
    assert.equal(res.valid, false);
    assert.equal(res.reason, 'SECRET_MATERIAL_REJECTED');
    assert.equal(JSON.stringify(res).includes('canary'), false);
    assert.equal(JSON.stringify(res).includes('Canary'), false);
    assert.equal(JSON.stringify(res).includes('opaque-'), false);
  }

  for (const badRollbackBudget of [
    copilotConfig({ oauthEntitlementVerified: false }),
    copilotConfig({ externalTelemetryDisabled: false }),
    copilotConfig({ externalMergeAuthorityOnly: false }),
    copilotConfig({ allowDirectMergeOrPolicyWrite: true }),
    copilotConfig({ adapter: 'claude-code-action' }),
    copilotConfig({ authorizedSpendCapUsdCents: 100, observedSpendUsdCents: 999 }),
    copilotConfig({ sessionCheckpoint: new Proxy({}, proxyTrap) }),
    copilotConfig({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'opaque-token' } })
  ]) {
    const rb = createCopilotOnlyRollbackState('ENTITLEMENT_CHECK', badRollbackBudget);
    assert.equal(rb.budgetVerified, false);
    assert.equal(rb.budgetRevalidationRequired, true);
  }
  const cleanEnvBudget = createCopilotOnlyRollbackState(
    'CLEAN_BUDGET',
    copilotConfig({ oauthEntitlementVerified: true, externalTelemetryDisabled: true, env: { SAFE_FLAG: '1' } })
  );
  assert.equal(cleanEnvBudget.budgetVerified, true);
});

test('processMcpFramedMessages processes bounded stdio JSON-RPC batches, omits notifications, and guarantees newline-free frames', () => {
  const ctx = { ...authorizedContext(), nowMs: NOW_MS };
  const batchLines = [
    JSON.stringify({
      jsonrpc: '2.0',
      id: 'f-init',
      method: 'initialize',
      params: { protocolVersion: MCP_PROTOCOL_VERSION }
    }),
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized'
    }),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 'f-wi',
      method: 'tools/call',
      params: {
        name: 'get_bounded_work_item_context',
        arguments: {
          repositoryId: FACTORY_REPO_ID,
          issueNumber: 136,
          traceparent: VALID_TRACEPARENT,
          summary: 'Line separator \u2028 and paragraph separator \u2029 must stay single-line',
          ownedPaths: ['docs/mcp-multi-agent-connector.md']
        }
      }
    }),
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { _meta: { progressToken: 'tok-cancel' } }
    }),
    '{malformed-json-frame'
  ];

  const arrayRes = processMcpFramedMessages(batchLines, ctx);
  assert.equal(Object.isFrozen(arrayRes), true);
  assert.equal(Object.isFrozen(arrayRes.responses), true);
  assert.equal(arrayRes.valid, true);
  assert.equal(arrayRes.readOnly, true);
  assert.equal(arrayRes.reason, 'MCP_FRAMED_BATCH_PROCESSED');
  assert.equal(arrayRes.lineCount, 5);
  assert.equal(arrayRes.notificationCount, 2);
  assert.equal(arrayRes.errorCount, 1);
  assert.equal(arrayRes.responses.length, 3);
  for (const frame of arrayRes.responses) {
    assert.equal(/[\r\n\u2028\u2029]/.test(frame), false);
    assert.equal(typeof JSON.parse(frame), 'object');
  }
  assert.equal(arrayRes.responses[1].includes('\\u2028'), true);
  assert.equal(arrayRes.responses[1].includes('\\u2029'), true);
  const parsedWorkItem = JSON.parse(arrayRes.responses[1]);
  assert.equal(
    parsedWorkItem.result.structuredContent.summary,
    'Line separator \u2028 and paragraph separator \u2029 must stay single-line'
  );
  assert.equal(JSON.parse(arrayRes.responses[2]).error.code, -32700);
  assert.equal(arrayRes.framedOutput, `${arrayRes.responses.join('\n')}\n`);

  const crlfStream = `${batchLines.join('\r\n')}\r\n`;
  const streamRes = processMcpFramedMessages(crlfStream, ctx);
  assert.deepEqual(streamRes, arrayRes);

  const noTrailingNewlineRes = processMcpFramedMessages(batchLines.slice(0, 2).join('\n'));
  assert.equal(noTrailingNewlineRes.valid, true);
  assert.equal(noTrailingNewlineRes.lineCount, 2);
  assert.equal(noTrailingNewlineRes.notificationCount, 1);
  assert.equal(noTrailingNewlineRes.responses.length, 1);

  const notificationsOnly = processMcpFramedMessages([
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled' })
  ]);
  assert.equal(notificationsOnly.valid, true);
  assert.equal(notificationsOnly.lineCount, 2);
  assert.equal(notificationsOnly.notificationCount, 2);
  assert.deepEqual(notificationsOnly.responses, []);
  assert.equal(notificationsOnly.framedOutput, '');

  const pingLine = idx => JSON.stringify({ jsonrpc: '2.0', id: idx, method: 'ping' });
  const exactMaxLines = Array.from({ length: MAX_MCP_FRAMED_LINES }, (_, idx) => pingLine(idx + 1));
  const maxArrayRes = processMcpFramedMessages(exactMaxLines);
  assert.equal(maxArrayRes.valid, true);
  assert.equal(maxArrayRes.lineCount, 100);
  assert.equal(maxArrayRes.responses.length, 100);

  const maxStringRes = processMcpFramedMessages(`${exactMaxLines.join('\n')}\n`);
  assert.equal(maxStringRes.valid, true);
  assert.equal(maxStringRes.lineCount, 100);

  const overMaxLines = Array.from({ length: MAX_MCP_FRAMED_LINES + 1 }, (_, idx) => pingLine(idx + 1));
  assert.equal(processMcpFramedMessages(overMaxLines).valid, false);
  assert.equal(processMcpFramedMessages(overMaxLines).reason, 'FRAMED_BATCH_LIMIT_EXCEEDED');
  assert.equal(processMcpFramedMessages(overMaxLines.join('\n')).reason, 'FRAMED_BATCH_LIMIT_EXCEEDED');
  assert.equal(processMcpFramedMessages(`${exactMaxLines.join('\n')}\n\n`).reason, 'FRAMED_BATCH_LIMIT_EXCEEDED');

  const asciiOversizeLine = JSON.stringify({
    jsonrpc: '2.0',
    id: 'big-ascii',
    method: 'ping',
    params: { pad: 'x'.repeat(MAX_MCP_REQUEST_BYTES) }
  });
  const multiByteOversizeLine = JSON.stringify({
    jsonrpc: '2.0',
    id: 'big-utf8',
    method: 'ping',
    params: { pad: '€'.repeat(25_000) }
  });
  assert.ok(multiByteOversizeLine.length < MAX_MCP_REQUEST_BYTES);
  assert.ok(Buffer.byteLength(multiByteOversizeLine, 'utf8') > MAX_MCP_REQUEST_BYTES);

  const mixedOversize = processMcpFramedMessages([
    pingLine(1),
    asciiOversizeLine,
    multiByteOversizeLine,
    pingLine(2)
  ]);
  assert.equal(mixedOversize.valid, true);
  assert.equal(mixedOversize.errorCount, 2);
  assert.equal(mixedOversize.responses.length, 4);
  assert.equal(JSON.parse(mixedOversize.responses[0]).id, 1);
  assert.equal(JSON.parse(mixedOversize.responses[1]).error.data.reason, 'PAYLOAD_TOO_LARGE');
  assert.equal(JSON.parse(mixedOversize.responses[2]).error.data.reason, 'PAYLOAD_TOO_LARGE');
  assert.equal(JSON.parse(mixedOversize.responses[3]).id, 2);

  const rawOversizeStream = processMcpFramedMessages(`${pingLine(1)}\n${asciiOversizeLine}\n`);
  assert.equal(rawOversizeStream.valid, true);
  assert.equal(rawOversizeStream.errorCount, 1);
  assert.equal(JSON.parse(rawOversizeStream.responses[1]).error.data.reason, 'PAYLOAD_TOO_LARGE');

  const proxyTrap = {
    get() { throw new Error('proxy trap must not execute'); },
    ownKeys() { throw new Error('proxy trap must not execute'); }
  };
  const getterArr = [pingLine(1)];
  Object.defineProperty(getterArr, '0', {
    enumerable: true,
    get() { throw new Error('array getter must not execute'); }
  });
  const sparseArr = new Array(2);
  sparseArr[0] = pingLine(1);
  const protoArr = Object.setPrototypeOf([pingLine(1)], Object.prototype);

  for (const invalidBatch of [
    null,
    undefined,
    123,
    {},
    new Proxy([], proxyTrap),
    getterArr,
    sparseArr,
    protoArr,
    [123]
  ]) {
    const bad = processMcpFramedMessages(invalidBatch);
    assert.equal(bad.valid, false);
    assert.equal(bad.reason, 'INVALID_FRAMED_BATCH');
    assert.deepEqual(bad.responses, []);
    assert.equal(bad.framedOutput, '');
  }

  assert.equal(processMcpFramedMessages([]).reason, 'EMPTY_FRAMED_BATCH');
  assert.equal(processMcpFramedMessages('').reason, 'EMPTY_FRAMED_BATCH');

  for (const embeddedNewlineInput of [
    [`${pingLine(1)}\n${pingLine(2)}`],
    [`${pingLine(1)}\r`],
    `${pingLine(1)}\r${pingLine(2)}`,
    `${pingLine(1)}\r`
  ]) {
    const embeddedErr = processMcpFramedMessages(embeddedNewlineInput);
    assert.equal(embeddedErr.valid, false);
    assert.equal(embeddedErr.reason, 'EMBEDDED_NEWLINE_IN_FRAME');
  }

  const badCtxRes = processMcpFramedMessages([pingLine(1)], { stop: 'yes' });
  assert.equal(badCtxRes.valid, false);
  assert.equal(badCtxRes.reason, 'INVALID_CONNECTOR_CONTEXT');
});

test('evaluateCrossModelReviewEligibility enforces cross-model independence, provider isolation, OAuth metadata, merge authority, and rollback', () => {
  const checkpointState = JSON.stringify({ reviewerTurn: 1, verdict: 'commented-clear' });
  const checkpointSha256 = createHash('sha256').update(checkpointState, 'utf8').digest('hex');

  const claudeSessionReviewer = claudeConfig({
    adapter: 'claude-agent-sdk',
    role: 'independent-reviewer',
    includedQuotaVerified: undefined,
    oauthEntitlementVerified: true,
    headSha: HEAD_SHA,
    sessionCheckpoint: {
      sessionId: 'claude-review-session-01',
      sha256: checkpointSha256,
      headSha: HEAD_SHA,
      serializedState: checkpointState
    }
  });
  delete claudeSessionReviewer.includedQuotaVerified;

  const crossProviderReview = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'GPT-5.4',
    authorIdentity: 'copilot-swe-agent[bot]',
    authorConfig: copilotConfig({ headSha: HEAD_SHA }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'Claude-Opus-4.6',
    reviewerIdentity: 'claude-reviewer[bot]',
    reviewerConfig: claudeSessionReviewer,
    headSha: HEAD_SHA,
    externalMergeGateAuthoritative: true
  });
  assert.equal(Object.isFrozen(crossProviderReview), true);
  assert.equal(crossProviderReview.valid, true);
  assert.equal(crossProviderReview.eligible, true);
  assert.equal(crossProviderReview.mode, 'independent-review');
  assert.equal(crossProviderReview.reason, 'CROSS_MODEL_REVIEW_ELIGIBLE');
  assert.equal(crossProviderReview.crossProvider, true);
  assert.equal(crossProviderReview.crossModelFamily, true);
  assert.equal(crossProviderReview.authorModelFamily, 'gpt-5.4');
  assert.equal(crossProviderReview.reviewerModelFamily, 'claude-opus-4.6');
  assert.equal(crossProviderReview.headSha, HEAD_SHA);
  assert.equal(crossProviderReview.rollbackActive, false);
  assert.equal(crossProviderReview.externalMergeGateAuthoritative, true);
  assert.equal(crossProviderReview.externalMergeAuthorityOnly, true);
  assert.deepEqual(crossProviderReview.soleMergeEvaluators, [
    'tools/engineering-factory/core.mjs',
    'tools/engineering-factory/protected-squash.mjs'
  ]);
  assert.equal(crossProviderReview.allowDirectMergeOrPolicyWrite, false);
  assert.equal(crossProviderReview.syntheticApprovalAllowed, false);
  assert.equal(crossProviderReview.liveDispatch, false);
  assert.equal(crossProviderReview.liveMerge, false);
  assert.equal(crossProviderReview.unapprovedSpendUsdCents, 0);
  assert.equal(crossProviderReview.reviewerValidation.oauthEntitlementVerified, true);
  assert.equal(crossProviderReview.reviewerValidation.sessionCheckpointVerified, true);
  assert.equal(crossProviderReview.rollbackState.budgetVerified, true);
  assert.equal(crossProviderReview.rollbackState.preserveCopilotExecution, true);

  const sameProviderCrossModel = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig({ headSha: HEAD_SHA }),
    reviewerProvider: 'github-copilot',
    reviewerModelFamily: 'claude-sonnet-4.5',
    reviewerConfig: copilotConfig({ role: 'independent-reviewer', headSha: HEAD_SHA }),
    headSha: HEAD_SHA,
    externalMergeGateAuthoritative: true
  });
  assert.equal(sameProviderCrossModel.eligible, true);
  assert.equal(sameProviderCrossModel.crossProvider, false);
  assert.equal(sameProviderCrossModel.crossModelFamily, true);
  assert.equal(sameProviderCrossModel.headSha, HEAD_SHA);

  const crossProviderSameModel = evaluateCrossModelReviewEligibility({
    authorProvider: 'openai-codex',
    authorModelFamily: 'gpt-5.4',
    authorConfig: codexConfig({ role: 'worker', headSha: HEAD_SHA }),
    reviewerProvider: 'github-copilot',
    reviewerModelFamily: 'gpt-5.4',
    reviewerConfig: copilotConfig({ role: 'independent-reviewer', headSha: HEAD_SHA }),
    headSha: HEAD_SHA,
    externalMergeGateAuthoritative: true
  });
  assert.equal(crossProviderSameModel.eligible, true);
  assert.equal(crossProviderSameModel.crossProvider, true);
  assert.equal(crossProviderSameModel.crossModelFamily, false);
  assert.equal(crossProviderSameModel.rollbackState.budgetVerified, true);

  for (const missingHeadCase of [
    {
      authorConfig: copilotConfig(),
      reviewerConfig: copilotConfig({ role: 'independent-reviewer' })
    },
    {
      headSha: HEAD_SHA,
      authorConfig: copilotConfig(),
      reviewerConfig: copilotConfig({ role: 'independent-reviewer' })
    },
    {
      headSha: HEAD_SHA,
      authorConfig: copilotConfig({ headSha: HEAD_SHA }),
      reviewerConfig: copilotConfig({ role: 'independent-reviewer' })
    }
  ]) {
    const missingHeadRes = evaluateCrossModelReviewEligibility({
      authorProvider: 'github-copilot',
      authorModelFamily: 'gpt-5.4',
      reviewerProvider: 'github-copilot',
      reviewerModelFamily: 'claude-sonnet-4.5',
      externalMergeGateAuthoritative: true,
      ...missingHeadCase
    });
    assert.equal(missingHeadRes.eligible, false);
    assert.equal(missingHeadRes.reason, 'CANDIDATE_HEAD_SHA_REQUIRED');
  }

  const specialistFallback = evaluateCrossModelReviewEligibility({
    mode: 'specialist-fallback',
    authorProvider: 'openai-codex',
    authorModelFamily: 'codex-1',
    authorConfig: codexConfig({ role: 'worker', oauthEntitlementVerified: true, headSha: HEAD_SHA }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-sonnet-4.5',
    reviewerConfig: claudeConfig({
      role: 'specialist',
      includedQuotaVerified: false,
      authorizedSpendCapUsdCents: 300,
      observedSpendUsdCents: 50,
      headSha: HEAD_SHA
    }),
    headSha: HEAD_SHA,
    verifiedCopilotBudget: copilotConfig(),
    externalMergeGateAuthoritative: true
  });
  assert.equal(specialistFallback.eligible, true);
  assert.equal(specialistFallback.mode, 'specialist-fallback');
  assert.equal(specialistFallback.reason, 'SPECIALIST_FALLBACK_ELIGIBLE');
  assert.equal(specialistFallback.headSha, HEAD_SHA);
  assert.equal(specialistFallback.rollbackState.budgetVerified, true);

  const externalOnlyNoCopilotBudget = evaluateCrossModelReviewEligibility({
    mode: 'specialist-fallback',
    authorProvider: 'openai-codex',
    authorModelFamily: 'codex-1',
    authorConfig: codexConfig({ role: 'worker' }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-sonnet-4.5',
    reviewerConfig: claudeConfig({ role: 'specialist' }),
    externalMergeGateAuthoritative: true
  });
  assert.equal(externalOnlyNoCopilotBudget.eligible, true);
  assert.equal(externalOnlyNoCopilotBudget.rollbackState.budgetVerified, false);
  assert.equal(externalOnlyNoCopilotBudget.rollbackState.budgetRevalidationRequired, true);

  const selfModelRejected = evaluateCrossModelReviewEligibility({
    authorProvider: 'openai-codex',
    authorModelFamily: 'gpt-5.4',
    authorConfig: codexConfig({ role: 'worker' }),
    reviewerProvider: 'openai-codex',
    reviewerModelFamily: 'GPT-5.4',
    reviewerConfig: codexConfig({ role: 'independent-reviewer' }),
    externalMergeGateAuthoritative: true
  });
  assert.equal(selfModelRejected.eligible, false);
  assert.equal(selfModelRejected.rollbackActive, true);
  assert.equal(selfModelRejected.reason, 'SELF_MODEL_REVIEW_FORBIDDEN');

  const selfIdentityRejected = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorIdentity: 'Copilot-Bot[bot]',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerIdentity: 'copilot-bot[bot]',
    reviewerConfig: claudeConfig(),
    externalMergeGateAuthoritative: true
  });
  assert.equal(selfIdentityRejected.eligible, false);
  assert.equal(selfIdentityRejected.reason, 'SELF_IDENTITY_REVIEW_FORBIDDEN');

  const codexTracingFailed = evaluateCrossModelReviewEligibility({
    authorProvider: 'openai-codex',
    authorModelFamily: 'codex-1',
    authorConfig: codexConfig({ role: 'worker', env: { OPENAI_AGENTS_DISABLE_TRACING: '0' } }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    externalMergeGateAuthoritative: true
  });
  assert.equal(codexTracingFailed.eligible, false);
  assert.equal(codexTracingFailed.failedSide, 'author');
  assert.equal(codexTracingFailed.reason, 'EXTERNAL_TRACING_NOT_DISABLED');

  const claudeHookFailed = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig({ preToolUseOnFailure: 'warn' }),
    externalMergeGateAuthoritative: true
  });
  assert.equal(claudeHookFailed.eligible, false);
  assert.equal(claudeHookFailed.failedSide, 'reviewer');
  assert.equal(claudeHookFailed.reason, 'PRE_TOOL_HOOK_NOT_FAIL_CLOSED');
  assert.equal(claudeHookFailed.rollbackState.preserveCopilotExecution, true);

  const copilotAuthorFailedIgnoreSuppliedBudget = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig({ includedQuotaVerified: false }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    verifiedCopilotBudget: copilotConfig(),
    externalMergeGateAuthoritative: true
  });
  assert.equal(copilotAuthorFailedIgnoreSuppliedBudget.reason, 'INCLUDED_QUOTA_UNVERIFIED');
  assert.equal(copilotAuthorFailedIgnoreSuppliedBudget.rollbackState.budgetVerified, false);

  const copilotAuthorMissingFamilyIgnoreBudget = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: { includedQuotaVerified: false },
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    verifiedCopilotBudget: copilotConfig(),
    externalMergeGateAuthoritative: true
  });
  assert.equal(copilotAuthorMissingFamilyIgnoreBudget.rollbackState.budgetVerified, false);

  const copilotReviewerFailedIgnoreSuppliedBudget = evaluateCrossModelReviewEligibility({
    authorProvider: 'openai-codex',
    authorModelFamily: 'codex-1',
    authorConfig: codexConfig({ role: 'worker' }),
    reviewerProvider: 'github-copilot',
    reviewerModelFamily: 'claude-sonnet-4.5',
    reviewerConfig: copilotConfig({ role: 'independent-reviewer', overageHardStopUsdCents: 100 }),
    verifiedCopilotBudget: copilotConfig(),
    externalMergeGateAuthoritative: true
  });
  assert.equal(copilotReviewerFailedIgnoreSuppliedBudget.reason, 'OVERAGE_HARD_STOP_REQUIRED');
  assert.equal(copilotReviewerFailedIgnoreSuppliedBudget.rollbackState.budgetVerified, false);

  const invalidSuppliedBudget = evaluateCrossModelReviewEligibility({
    authorProvider: 'openai-codex',
    authorModelFamily: 'codex-1',
    authorConfig: codexConfig({ role: 'worker' }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    verifiedCopilotBudget: { includedQuotaVerified: false, overageHardStopUsdCents: 0, unapprovedSpendUsdCents: 0 },
    externalMergeGateAuthoritative: true
  });
  assert.equal(invalidSuppliedBudget.eligible, false);
  assert.equal(invalidSuppliedBudget.reason, 'INVALID_VERIFIED_COPILOT_BUDGET');

  const rejectedInactiveReason = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    rollbackReason: `${GHP}InactiveReasonCanary999`,
    externalMergeGateAuthoritative: true
  });
  assert.equal(rejectedInactiveReason.eligible, false);
  assert.equal(rejectedInactiveReason.reason, 'SECRET_MATERIAL_REJECTED');
  assert.equal(JSON.stringify(rejectedInactiveReason).includes('InactiveReasonCanary999'), false);

  const controlCharInactiveRollbackReason = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    rollbackReason: 'bad\u0000char',
    externalMergeGateAuthoritative: true
  });
  assert.equal(controlCharInactiveRollbackReason.eligible, false);
  assert.equal(controlCharInactiveRollbackReason.reason, 'INVALID_CROSS_MODEL_INPUT');

  for (const [rejectedInput, expectedSide] of [
    [{
      authorProvider: 'github-copilot',
      authorModelFamily: 'gpt-5.4',
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      authorization: 'opaque-auth-header-placeholder',
      externalMergeGateAuthoritative: true
    }, null],
    [{
      authorProvider: 'github-copilot',
      authorModelFamily: `${SK_ANT}canary-model`,
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      externalMergeGateAuthoritative: true
    }, null],
    [{
      authorProvider: 'github-copilot',
      authorModelFamily: 'gpt-5.4',
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      verifiedCopilotBudget: { ...copilotConfig(), env: { GITHUB_TOKEN: 'opaque-gh-budget-token' } },
      externalMergeGateAuthoritative: true
    }, null],
    [{
      authorProvider: 'github-copilot',
      authorModelFamily: 'gpt-5.4',
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      verifiedCopilotBudget: { ...copilotConfig(), nestedList: [{ apiKey: 'opaque-budget-secret' }] },
      externalMergeGateAuthoritative: true
    }, null],
    [{
      authorProvider: 'openai-codex',
      authorModelFamily: 'codex-1',
      authorConfig: codexConfig({
        role: 'worker',
        env: { OPENAI_AGENTS_DISABLE_TRACING: '1', OPENAI_API_KEY: 'opaque-author-key' }
      }),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      externalMergeGateAuthoritative: true
    }, 'author'],
    [{
      authorProvider: 'github-copilot',
      authorModelFamily: 'gpt-5.4',
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'opaque-reviewer-oauth' } }),
      externalMergeGateAuthoritative: true
    }, 'reviewer']
  ]) {
    const secDenied = evaluateCrossModelReviewEligibility(rejectedInput);
    assert.equal(secDenied.eligible, false);
    assert.equal(secDenied.reason, 'SECRET_MATERIAL_REJECTED');
    assert.equal(secDenied.failedSide, expectedSide);
    assert.equal(JSON.stringify(secDenied).includes('canary'), false);
    assert.equal(JSON.stringify(secDenied).includes('opaque-'), false);
  }

  for (const badMergeAuth of [undefined, false, 'true', 1]) {
    const mergeDenied = evaluateCrossModelReviewEligibility({
      authorProvider: 'github-copilot',
      authorModelFamily: 'gpt-5.4',
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      externalMergeGateAuthoritative: badMergeAuth
    });
    assert.equal(mergeDenied.eligible, false);
    assert.equal(mergeDenied.reason, 'EXTERNAL_MERGE_AUTHORITY_REQUIRED');
    assert.equal(mergeDenied.externalMergeGateAuthoritative, true);
  }

  const manualRollback = evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    externalMergeGateAuthoritative: true,
    rollbackToCopilotOnly: true,
    rollbackReason: 'VENDOR_QUOTA_REVOKED'
  });
  assert.equal(manualRollback.eligible, false);
  assert.equal(manualRollback.rollbackActive, true);
  assert.equal(manualRollback.reason, 'VENDOR_QUOTA_REVOKED');
  assert.equal(manualRollback.rollbackState.preserveCopilotExecution, true);

  const redactedRollback = evaluateCrossModelReviewEligibility({
    externalMergeGateAuthoritative: true,
    rollbackToCopilotOnly: true,
    rollbackReason: `revoked token ${GHP}SecretRollbackCanary777`
  });
  assert.equal(redactedRollback.reason, 'REDACTED_ROLLBACK_REASON');
  assert.equal(JSON.stringify(redactedRollback).includes('SecretRollbackCanary777'), false);

  for (const stopSignal of [
    { killSwitch: true },
    { stop: true, rollbackReason: 'OPERATOR_EMERGENCY_STOP' }
  ]) {
    const stopped = evaluateCrossModelReviewEligibility({
      externalMergeGateAuthoritative: true,
      verifiedCopilotBudget: copilotConfig(),
      ...stopSignal
    });
    assert.equal(stopped.eligible, false);
    assert.equal(stopped.reason, 'CONNECTOR_STOPPED');
    assert.equal(stopped.rollbackActive, true);
  }

  assert.equal(evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'openai-codex',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    externalMergeGateAuthoritative: true
  }).reason, 'PROVIDER_CONFIG_MISMATCH');

  assert.equal(evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig({ role: 'independent-reviewer' }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    externalMergeGateAuthoritative: true
  }).reason, 'INVALID_AUTHOR_ROLE');

  assert.equal(evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig({ role: 'worker' }),
    externalMergeGateAuthoritative: true
  }).reason, 'INVALID_REVIEWER_ROLE');

  assert.equal(evaluateCrossModelReviewEligibility({
    mode: 'specialist-fallback',
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig({ role: 'independent-reviewer' }),
    externalMergeGateAuthoritative: true
  }).reason, 'INVALID_REVIEWER_ROLE');

  assert.equal(evaluateCrossModelReviewEligibility({
    authorProvider: 'github-copilot',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig({ headSha: HEAD_SHA }),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig({ headSha: BASE_SHA }),
    externalMergeGateAuthoritative: true
  }).reason, 'CROSS_MODEL_HEAD_MISMATCH');

  assert.equal(evaluateCrossModelReviewEligibility({
    mode: 'auto-merge',
    externalMergeGateAuthoritative: true
  }).reason, 'INVALID_CROSS_MODEL_MODE');

  assert.equal(evaluateCrossModelReviewEligibility({
    authorProvider: 'unknown-vendor',
    authorModelFamily: 'gpt-5.4',
    authorConfig: copilotConfig(),
    reviewerProvider: 'anthropic-claude',
    reviewerModelFamily: 'claude-opus-4.6',
    reviewerConfig: claudeConfig(),
    externalMergeGateAuthoritative: true
  }).reason, 'UNSUPPORTED_PROVIDER_FAMILY');

  for (const badModel of ['', '  gpt-5  ', 'gpt/5']) {
    assert.equal(evaluateCrossModelReviewEligibility({
      authorProvider: 'github-copilot',
      authorModelFamily: badModel,
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      externalMergeGateAuthoritative: true
    }).reason, 'INVALID_MODEL_FAMILY');
  }

  for (const badActor of ['', 'bad actor', 'actor/slash']) {
    assert.equal(evaluateCrossModelReviewEligibility({
      authorProvider: 'github-copilot',
      authorModelFamily: 'gpt-5.4',
      authorIdentity: badActor,
      authorConfig: copilotConfig(),
      reviewerProvider: 'anthropic-claude',
      reviewerModelFamily: 'claude-opus-4.6',
      reviewerConfig: claudeConfig(),
      externalMergeGateAuthoritative: true
    }).reason, 'INVALID_ACTOR_IDENTITY');
  }

  const proxyTrap = {
    get() { throw new Error('proxy trap must not execute'); },
    ownKeys() { throw new Error('proxy trap must not execute'); }
  };
  for (const malformedInput of [
    null,
    undefined,
    [],
    new Proxy({}, proxyTrap),
    { badNum: Number.NaN },
    { unknownTopKey: true },
    { killSwitch: 'true' },
    { stop: 1 },
    { rollbackToCopilotOnly: 'yes' },
    { rollbackReason: 123 },
    { verifiedCopilotBudget: 'not-object' },
    { headSha: 'not-40-hex' }
  ]) {
    const res = evaluateCrossModelReviewEligibility(malformedInput);
    assert.equal(res.eligible, false);
    assert.equal(res.reason, 'INVALID_CROSS_MODEL_INPUT');
  }
});

const wrapContentLength = objOrStr => {
  const text = typeof objOrStr === 'string' ? objOrStr : JSON.stringify(objOrStr);
  return `Content-Length: ${Buffer.byteLength(text, 'utf8')}\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n${text}`;
};

const parseContentLengthResponses = raw => {
  const buf = Buffer.from(raw, 'utf8');
  const out = [];
  let idx = 0;
  while (idx < buf.length) {
    const delim = buf.indexOf('\r\n\r\n', idx);
    assert.ok(delim > idx, 'expected Content-Length header delimiter');
    const header = buf.subarray(idx, delim).toString('latin1');
    const m = /^Content-Length: (\d+)$/.exec(header);
    assert.ok(m, `unexpected response header: ${header}`);
    const len = Number(m[1]);
    const start = delim + 4;
    const jsonText = buf.subarray(start, start + len).toString('utf8');
    out.push(JSON.parse(jsonText));
    idx = start + len;
  }
  return out;
};

test('startMcpStdioServer supports Content-Length header framing, chunk splits, and fails closed on corrupt headers', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', c => chunks.push(c));
  const server = startMcpStdioServer({ input, output, context: authorizedContext() });

  const initFrame = wrapContentLength({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL_VERSION } });
  const notifyFrame = wrapContentLength({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const utf8Summary = 'Résumé naïve café — multi-byte UTF-8 length check';
  const workItemFrame = wrapContentLength({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: FACTORY_REPO_ID,
        issueNumber: 197,
        traceparent: VALID_TRACEPARENT,
        summary: utf8Summary,
        ownedPaths: ['docs/mcp-multi-agent-connector.md']
      }
    }
  });
  const emptyLenFrame = 'content-length: 0\r\n\r\n';
  const combined = Buffer.from(`${initFrame}${notifyFrame}${workItemFrame}${emptyLenFrame}`, 'utf8');
  input.write(combined.subarray(0, 7));
  input.write(combined.subarray(7, 25));
  input.write(combined.subarray(25, 110));
  input.end(combined.subarray(110));
  await server;

  const responses = parseContentLengthResponses(Buffer.concat(chunks).toString('utf8'));
  assert.deepEqual(responses.map(r => r.id), [1, 2, null]);
  assert.equal(responses[0].result.protocolVersion, MCP_PROTOCOL_VERSION);
  assert.equal(responses[1].result.isError, false);
  assert.equal(responses[1].result.structuredContent.summary, utf8Summary);
  assert.equal(responses[2].error.code, -32700);
  assert.equal(responses[2].error.data.reason, 'EMPTY_PAYLOAD');

  for (const [badWire, expectedCode, expectedReason, expectContentLength] of [
    [`Content-Length: ${MAX_MCP_REQUEST_BYTES + 1}\r\n\r\n{}`, -32600, 'PAYLOAD_TOO_LARGE', true],
    ['Content-Length: 10\r\nContent-Length: 10\r\n\r\n{}', -32700, 'MALFORMED_JSON', true],
    ['Content-Length: 10\r\nX-Unknown: 1\r\n\r\n{}', -32700, 'MALFORMED_JSON', true],
    ['Content-Length: abc\r\n\r\n{}', -32700, 'MALFORMED_JSON', true],
    ['Content-Length: 2\r\nbad-header-line\r\n\r\n{}', -32700, 'MALFORMED_JSON', true],
    [`Content-Length: 2\r\nContent-Type: ${'a'.repeat(300)}`, -32700, 'MALFORMED_JSON', true],
    ['Content-Length: 10\r\n', -32700, 'MALFORMED_JSON', true],
    ['Content-Length: 20\r\n\r\n{"short":1}', -32700, 'MALFORMED_JSON', true],
    ['Content-', -32700, 'MALFORMED_JSON', false]
  ]) {
    const errIn = new PassThrough();
    const errOut = new PassThrough();
    let raw = '';
    errOut.on('data', d => { raw += d.toString('utf8'); });
    const p = startMcpStdioServer({ input: errIn, output: errOut, context: authorizedContext() });
    errIn.end(badWire);
    await p;
    const parsed = expectContentLength ? parseContentLengthResponses(raw)[0] : JSON.parse(raw.trim());
    assert.equal(parsed.error.code, expectedCode);
    assert.equal(parsed.error.data.reason, expectedReason);
  }
});

test('handleMcpFetchRequest enforces MCP 2025-06-18 Streamable HTTP, loopback-only host/origin, and repo-scoped isolation', async () => {
  assert.equal(MCP_HTTP_ENDPOINT_PATH, '/mcp');
  assert.equal(MCP_HEALTHZ_PATH, '/healthz');
  assert.equal(DEFAULT_MCP_HTTP_HOST, '127.0.0.1');
  assert.equal(DEFAULT_MCP_HTTP_PORT, 3847);
  assert.deepEqual(ALLOWED_MCP_BIND_HOSTS, ['127.0.0.1', '::1']);
  assert.deepEqual(ALLOWED_MCP_LOOPBACK_HOSTNAMES, ['127.0.0.1', '[::1]', 'localhost']);
  assert.deepEqual(SUPPORTED_MCP_TRANSPORTS, ['stdio', 'http']);

  const nonReq = await handleMcpFetchRequest({});
  assert.equal(nonReq.status, 400);
  assert.equal((await nonReq.json()).reason, 'INVALID_FETCH_REQUEST');

  for (const badOptions of [
    null,
    [],
    { unknownOption: true },
    { observe: 'not-fn' },
    { boardRateLimits: {} }
  ]) {
    const res = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/healthz'), badOptions);
    assert.equal(res.status, 500);
    assert.equal((await res.json()).reason, 'INVALID_HTTP_SERVER_CONFIG');
  }

  for (const nonLoopbackOptions of [
    { allowedHosts: [] },
    { allowedHosts: ['0.0.0.0:3847'] },
    { allowedHosts: ['example.com'] },
    { allowedHosts: ['127.0.0.1:70000'] },
    { allowedOrigins: [] },
    { allowedOrigins: ['https://evil.example'] },
    { allowedOrigins: ['null'] },
    { allowedOrigins: ['http://127.0.0.1:70000'] }
  ]) {
    const res = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/healthz'), nonLoopbackOptions);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).reason, 'NON_LOOPBACK_CONFIGURATION_FORBIDDEN');
  }

  for (const badCtx of [
    { context: null },
    { context: { authorizedRepositories: [] } }
  ]) {
    const res = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/healthz'), badCtx);
    assert.equal(res.status, 500);
    assert.equal((await res.json()).reason, 'INVALID_CONNECTOR_CONTEXT');
  }

  const healthRequest = new Request('http://127.0.0.1:3847/healthz');
  assert.equal(healthRequest.headers.get('host'), null);
  assert.equal(healthRequest.headers.get('origin'), null);
  const healthRes = await handleMcpFetchRequest(healthRequest);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('cache-control'), 'no-store');
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('mcp-protocol-version'), MCP_PROTOCOL_VERSION);
  const healthJson = await healthRes.json();
  assert.deepEqual(healthJson, {
    status: 'ok',
    shadow: true,
    readOnly: true,
    transport: 'streamable-http',
    serverName: MCP_SERVER_NAME,
    version: CONNECTOR_PROTOCOL_VERSION,
    mcpProtocolVersion: MCP_PROTOCOL_VERSION,
    loopbackOnly: true,
    remoteHostingAccepted: false,
    externalMergeAuthorityOnly: true,
    allowDirectMergeOrPolicyWrite: false
  });

  const healthPost = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/healthz', { method: 'POST' }));
  assert.equal(healthPost.status, 405);
  assert.equal(healthPost.headers.get('allow'), 'GET');

  // Default HTTP context enforces Jamula/SoftwareFactory-only enrollment across ALL tools (never trusting repo names)
  const postMcp = (body, headers = {}, options = {}) => handleMcpFetchRequest(
    new Request('http://127.0.0.1:3847/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': MCP_PROTOCOL_VERSION,
        ...headers
      },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    }),
    options
  );

  const initHttp = await postMcp({
    jsonrpc: '2.0',
    id: 'http-init',
    method: 'initialize',
    params: { protocolVersion: MCP_PROTOCOL_VERSION }
  });
  assert.equal(initHttp.status, 200);
  assert.equal(initHttp.headers.get('mcp-protocol-version'), MCP_PROTOCOL_VERSION);
  assert.equal((await initHttp.json()).result.serverInfo.name, MCP_SERVER_NAME);

  const notifyHttp = await postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notifyHttp.status, 202);
  assert.equal(await notifyHttp.text(), '');

  // Verify default HTTP server rejects unenrolled consumer repo across work-item, gate, onboarding, lessons, and board tools
  const { policy, snapshot } = buildProtectedSquashFixtures();
  const unenrolledWorkItem = await postMcp({
    jsonrpc: '2.0',
    id: 'unauth-wi',
    method: 'tools/call',
    params: {
      name: 'get_bounded_work_item_context',
      arguments: {
        repositoryId: CONSUMER_REPO_ID,
        issueNumber: 11,
        traceparent: VALID_TRACEPARENT,
        summary: 'Attempt unenrolled consumer access',
        ownedPaths: ['src/api/x.mjs']
      }
    }
  });
  assert.equal(unenrolledWorkItem.status, 200);
  assert.equal((await unenrolledWorkItem.json()).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');

  const unenrolledGate = await postMcp({
    jsonrpc: '2.0',
    id: 'unauth-gate',
    method: 'tools/call',
    params: {
      name: 'evaluate_gate_status',
      arguments: {
        mode: 'candidate',
        policy: { ...policy, repository: 'Jamula/Spellbook' },
        snapshot: { ...snapshot, repository: 'Jamula/Spellbook' }
      }
    }
  });
  assert.equal((await unenrolledGate.json()).result.structuredContent.reason, 'UNAUTHORIZED_REPOSITORY');

  // With enrolled target repository + injected read-only boardTransport, verify target-repo board & cross-repo rejection
  const observedStages = [];
  let boardTransportCalls = 0;
  const enrolledOpts = {
    context: {
      ...authorizedContext(),
      boardTransport: {
        request: async url => {
          boardTransportCalls += 1;
          assert.match(url, /^https:\/\/api\.github\.com\/repos\/Synthetic\/Spellbook\//);
          return new Response('[]');
        }
      }
    },
    allowedHosts: ['127.0.0.1:3847'],
    allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost', 'https://[::1]'],
    observe: async (stage, work) => {
      const telemetry = await work();
      observedStages.push({ stage, ...telemetry });
      return telemetry;
    }
  };
  const spellbookBoard = await postMcp(
    {
      jsonrpc: '2.0',
      id: 'sb-board',
      method: 'tools/call',
      params: {
        name: 'get_factory_board_snapshot',
        arguments: { repositoryId: CONSUMER_REPO_ID, repository: 'Synthetic/Spellbook' }
      }
    },
    { origin: 'http://localhost:80' },
    enrolledOpts
  );
  assert.equal(spellbookBoard.status, 200);
  const sbBoardBody = await spellbookBoard.json();
  assert.equal(sbBoardBody.result.isError, false);
  assert.equal(sbBoardBody.result.structuredContent.repo, 'Synthetic/Spellbook');
  const boardTransportCallsBeforeSpoof = boardTransportCalls;
  assert.ok(boardTransportCallsBeforeSpoof > 0);

  const crossRepoNameSpoof = await postMcp(
    {
      jsonrpc: '2.0',
      id: 'sb-spoof',
      method: 'tools/call',
      params: {
        name: 'get_factory_board_snapshot',
        arguments: { repositoryId: CONSUMER_REPO_ID, repository: 'Jamula/SoftwareFactory' }
      }
    },
    { origin: 'https://[::1]:443' },
    enrolledOpts
  );
  assert.equal((await crossRepoNameSpoof.json()).result.structuredContent.reason, 'INVALID_BOARD_ARGUMENTS');
  assert.equal(boardTransportCalls, boardTransportCallsBeforeSpoof);

  const stoppedHttp = await postMcp(
    { jsonrpc: '2.0', id: 'stop-1', method: 'tools/call', params: { name: 'get_repo_knowledge_map' } },
    { origin: 'http://127.0.0.1:5173' },
    { ...enrolledOpts, context: { ...authorizedContext(), killSwitch: true } }
  );
  assert.equal(stoppedHttp.status, 200);
  assert.equal((await stoppedHttp.json()).result.structuredContent.reason, 'CONNECTOR_STOPPED');
  assert.ok(observedStages.some(s => s.stage === 'evaluate' && s.outcome === 'blocked' && s.reason === 'POLICY'));
});

test('handleMcpFetchRequest fails closed on DNS rebinding, credentials, unsupported methods/headers, and the 64 KiB boundary', async () => {
  const secretBearer = `Bearer ${GHP}SyntheticHttpCanary987654`;
  for (const [req, expectedStatus, expectedReason] of [
    [new Request('https://evil.example/mcp', { method: 'POST' }), 403, 'NON_LOOPBACK_HOST_FORBIDDEN'],
    [new Request('http://0.0.0.0:3847/mcp', { method: 'POST' }), 403, 'NON_LOOPBACK_HOST_FORBIDDEN'],
    [new Request('http://192.168.1.25:3847/mcp', { method: 'POST' }), 403, 'NON_LOOPBACK_HOST_FORBIDDEN'],
    [new Request('http://127.0.0.1.evil.test/mcp', { method: 'POST' }), 403, 'NON_LOOPBACK_HOST_FORBIDDEN'],
    [new Request('ftp://127.0.0.1/mcp'), 403, 'NON_LOOPBACK_HOST_FORBIDDEN'],
    [new Request('http://127.0.0.1:3847/mcp', { headers: { host: 'evil.example' } }), 403, 'NON_LOOPBACK_HOST_FORBIDDEN'],
    [new Request('http://127.0.0.1:3847/mcp#frag'), 403, 'NON_LOOPBACK_HOST_FORBIDDEN'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { authorization: secretBearer } }), 403, 'CREDENTIAL_HEADER_FORBIDDEN'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { 'proxy-authorization': secretBearer } }), 403, 'CREDENTIAL_HEADER_FORBIDDEN'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }), 403, 'CROSS_SITE_REQUEST_FORBIDDEN'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { origin: 'https://evil.example' } }), 403, 'FORBIDDEN_ORIGIN'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { origin: 'null' } }), 403, 'FORBIDDEN_ORIGIN'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { origin: 'http://127.0.0.1:3847/subpath' } }), 403, 'FORBIDDEN_ORIGIN'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { 'mcp-protocol-version': '2024-11-05' } }), 400, 'UNSUPPORTED_MCP_PROTOCOL_VERSION'],
    [new Request('http://127.0.0.1:3847/mcp?token=1', { method: 'POST' }), 400, 'QUERY_PARAMETERS_FORBIDDEN'],
    [new Request('http://127.0.0.1:3847/other'), 404, 'UNKNOWN_MCP_ENDPOINT'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { 'mcp-session-id': 'sess-123' } }), 404, 'SESSION_NOT_FOUND'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'GET' }), 405, 'METHOD_NOT_ALLOWED'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'DELETE' }), 405, 'METHOD_NOT_ALLOWED'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { accept: 'text/event-stream', 'content-type': 'application/json' }, body: '{}' }), 406, 'NOT_ACCEPTABLE'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { accept: 'application/json;q=0', 'content-type': 'application/json' }, body: '{}' }), 406, 'NOT_ACCEPTABLE'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { accept: 'application/json;q=invalid', 'content-type': 'application/json' }, body: '{}' }), 406, 'NOT_ACCEPTABLE'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }), 415, 'UNSUPPORTED_CONTENT_TYPE'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST', headers: { 'content-type': 'application/json; charset=latin1' }, body: '{}' }), 415, 'UNSUPPORTED_CONTENT_TYPE'],
    [new Request('http://127.0.0.1:3847/mcp', { method: 'POST' }), 415, 'UNSUPPORTED_CONTENT_TYPE']
  ]) {
    const observed = [];
    const res = await handleMcpFetchRequest(req, {
      observe: async (stage, work) => {
        const t = await work();
        observed.push({ stage, ...t });
        return t;
      }
    });
    assert.equal(res.status, expectedStatus);
    const text = await res.text();
    assert.equal(text.includes('SyntheticHttpCanary987654'), false);
    assert.equal(JSON.parse(text).reason, expectedReason);
    if (expectedStatus === 405) assert.equal(res.headers.get('allow'), 'POST');
    assert.equal(observed.length, 1);
  }

  // Wildcard / quality Accept variants succeed
  const wildcardAccept = await handleMcpFetchRequest(new Request('http://[::1]:3847/mcp', {
    method: 'POST',
    headers: {
      accept: 'text/html;q=0.1, application/*;q=0.8',
      'content-type': 'application/json; charset="UTF-8"'
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  }));
  assert.equal(wildcardAccept.status, 200);

  const exactLimitPrefix = JSON.stringify({ jsonrpc: '2.0', id: 'limit-ok', method: 'ping' });
  const exactLimitBody = exactLimitPrefix.padEnd(MAX_MCP_REQUEST_BYTES, ' ');
  assert.equal(Buffer.byteLength(exactLimitBody), MAX_MCP_REQUEST_BYTES);
  const exactLimitPost = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: exactLimitBody
  }));
  assert.equal(exactLimitPost.status, 200);
  assert.equal((await exactLimitPost.json()).id, 'limit-ok');

  const aboveLimitPost = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: `${exactLimitBody} `
  }));
  assert.equal(aboveLimitPost.status, 413);
  assert.equal((await aboveLimitPost.json()).error.data.reason, 'PAYLOAD_TOO_LARGE');

  // Empty body, invalid UTF-8, malformed JSON, array batch, and streaming >64 KiB abort
  const emptyPost = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' }
  }));
  assert.equal(emptyPost.status, 400);
  assert.equal((await emptyPost.json()).error.data.reason, 'EMPTY_PAYLOAD');

  const badUtf8Post = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: new Uint8Array([0xff, 0xfe])
  }));
  assert.equal(badUtf8Post.status, 400);
  assert.equal((await badUtf8Post.json()).error.data.reason, 'MALFORMED_JSON');

  const batchArrayPost = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '[{"jsonrpc":"2.0","id":1,"method":"ping"}]'
  }));
  assert.equal(batchArrayPost.status, 400);
  assert.equal((await batchArrayPost.json()).error.code, -32600);

  let extraChunkPulled = false;
  let streamCancelled = false;
  let chunkIndex = 0;
  const oversizedStream = new ReadableStream({
    pull(controller) {
      chunkIndex += 1;
      if (chunkIndex <= 3) {
        controller.enqueue(new Uint8Array(25_000).fill(97));
      } else {
        extraChunkPulled = true;
        controller.close();
      }
    },
    cancel() {
      streamCancelled = true;
    }
  });
  const stream413 = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: oversizedStream,
    duplex: 'half'
  }));
  assert.equal(stream413.status, 413);
  assert.equal(streamCancelled, true);
  assert.equal(extraChunkPulled, false);
  assert.equal((await stream413.json()).error.data.reason, 'PAYLOAD_TOO_LARGE');

  const brokenStream = new ReadableStream({
    pull() { throw new Error('STREAM_READ_FAILED'); }
  });
  const brokenRes = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: brokenStream,
    duplex: 'half'
  }));
  assert.equal(brokenRes.status, 400);
  assert.equal((await brokenRes.json()).error.data.reason, 'MALFORMED_JSON');
});

test('a separate zero-checkout client completes MCP HTTP flow while remote hosting stays unaccepted', async () => {
  const server = spawn(process.execPath, [
    'bin/softwarefactory-mcp.mjs',
    '--transport', 'http',
    '--host', '127.0.0.1',
    '--port', '0'
  ], {
    cwd: process.cwd(),
    env: {},
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const serverClosed = new Promise(resolve => server.once('close', resolve));
  let stderr = '';
  try {
    const listening = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`MCP HTTP server startup timeout: ${stderr}`)), 10_000);
      server.once('error', reject);
      server.stderr.on('data', chunk => {
        stderr += chunk.toString('utf8');
        let newline = stderr.indexOf('\n');
        while (newline >= 0) {
          const line = stderr.slice(0, newline).trim();
          stderr = stderr.slice(newline + 1);
          newline = stderr.indexOf('\n');
          if (!line) continue;
          const event = JSON.parse(line);
          if (event.event === 'mcp-http-listening') {
            clearTimeout(timeout);
            resolve(event);
            return;
          }
        }
      });
      server.once('close', code => {
        clearTimeout(timeout);
        reject(new Error(`MCP HTTP server exited before listening (${code}): ${stderr}`));
      });
    });

    const clientScript = `
      const [mcpUrl, healthzUrl] = process.argv.slice(1);
      const healthResponse = await fetch(healthzUrl);
      if (healthResponse.status !== 200) throw new Error('health failed');
      const health = await healthResponse.json();
      if (health.loopbackOnly !== true || health.remoteHostingAccepted !== false ||
          health.readOnly !== true || health.allowDirectMergeOrPolicyWrite !== false) {
        throw new Error('unexpected hosting boundary');
      }
      const post = async (id, method, params) => {
        const response = await fetch(mcpUrl, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'mcp-protocol-version': '${MCP_PROTOCOL_VERSION}'
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
        });
        if (response.status !== 200) throw new Error(method + ' returned ' + response.status);
        return response.json();
      };
      const initialize = await post(1, 'initialize', { protocolVersion: '${MCP_PROTOCOL_VERSION}' });
      const tools = await post(2, 'tools/list');
      if (!tools.result.tools.every(tool =>
        tool.annotations?.readOnlyHint === true &&
        tool.annotations?.destructiveHint === false &&
        tool.annotations?.openWorldHint === false
      )) {
        throw new Error('tool surface is not read-only');
      }
      const blockedBoardCall = await post(3, 'tools/call', {
        name: 'get_factory_board_snapshot',
        arguments: { repositoryId: ${FACTORY_REPO_ID}, repository: 'Jamula/SoftwareFactory' }
      });
      if (initialize.result.protocolVersion !== '${MCP_PROTOCOL_VERSION}' ||
          tools.result.tools.length !== 8 ||
          blockedBoardCall.result.structuredContent.reason !== 'BOARD_TRANSPORT_REQUIRED') {
        throw new Error('unexpected MCP response');
      }
      process.stdout.write(JSON.stringify({
        remoteHostingAccepted: health.remoteHostingAccepted,
        toolCount: tools.result.tools.length,
        boardReason: blockedBoardCall.result.structuredContent.reason
      }));
    `;
    const client = spawnSync(process.execPath, [
      '--input-type=module',
      '--eval', clientScript,
      listening.mcpUrl,
      listening.healthzUrl
    ], {
      cwd: tmpdir(),
      env: {},
      encoding: 'utf8',
      timeout: 15_000
    });
    assert.equal(client.status, 0, client.stderr);
    assert.deepEqual(JSON.parse(client.stdout), {
      remoteHostingAccepted: false,
      toolCount: 8,
      boardReason: 'BOARD_TRANSPORT_REQUIRED'
    });
  } finally {
    server.kill('SIGTERM');
    const closed = await Promise.race([
      serverClosed.then(() => true),
      new Promise(resolve => setTimeout(() => resolve(false), 3_000))
    ]);
    if (!closed) {
      server.kill('SIGKILL');
      await serverClosed;
    }
  }
});

test('createMcpHttpServer and runMcpCli bind exclusively to loopback, enforce raw HTTP guards, and verify .vscode/mcp.json', async () => {
  for (const [badServerCfg, errPattern] of [
    [null, /INVALID_HTTP_SERVER_CONFIG/],
    [{ unknown: 1 }, /INVALID_HTTP_SERVER_CONFIG/],
    [{ headersTimeoutMs: 0 }, /INVALID_HTTP_SERVER_CONFIG/],
    [{ requestTimeoutMs: 70_000 }, /INVALID_HTTP_SERVER_CONFIG/],
    [{ observe: 123 }, /INVALID_HTTP_SERVER_CONFIG/],
    [{ startOtelSdk: 123 }, /INVALID_HTTP_SERVER_CONFIG/],
    [{ host: '0.0.0.0' }, /NON_LOOPBACK_BIND_FORBIDDEN/],
    [{ host: '::' }, /NON_LOOPBACK_BIND_FORBIDDEN/],
    [{ host: 'localhost' }, /NON_LOOPBACK_BIND_FORBIDDEN/],
    [{ host: '192.168.1.5' }, /NON_LOOPBACK_BIND_FORBIDDEN/],
    [{ allowedHosts: ['evil.example'] }, /NON_LOOPBACK_BIND_FORBIDDEN/],
    [{ allowedOrigins: ['https://evil.example'] }, /NON_LOOPBACK_BIND_FORBIDDEN/],
    [{ port: -1 }, /INVALID_HTTP_PORT/],
    [{ port: 70_000 }, /INVALID_HTTP_PORT/],
    [{ port: '3847' }, /INVALID_HTTP_PORT/],
    [{ context: { authorizedRepositories: [] } }, /INVALID_CONNECTOR_CONTEXT/],
    [{ env: null }, /LOCAL_OTLP_CONFIGURATION_REQUIRED/],
    [{ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://evil.example:4318' } }, /LOCAL_OTLP_CONFIGURATION_REQUIRED/]
  ]) {
    assert.throws(() => createMcpHttpServer(badServerCfg), errPattern);
  }

  let otelStarted = 0;
  let otelObserved = 0;
  let otelShutDown = 0;
  const validOtlpEnv = {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
    OTEL_EXPORTER_OTLP_HEADERS: 'x-otlp-api-key=LoopbackTestKey123'
  };
  const handle = createMcpHttpServer({
    host: '127.0.0.1',
    port: 0,
    context: authorizedContext(),
    env: validOtlpEnv,
    startOtelSdk: async () => {
      otelStarted += 1;
      return {
        observe: async (_stage, work) => {
          otelObserved += 1;
          return work();
        },
        shutdown: async () => { otelShutDown += 1; }
      };
    }
  });
  assert.equal(handle.getOrigin(), null);
  assert.equal(handle.getMcpUrl(), null);

  const info = await handle.start();
  try {
    assert.equal(info.host, '127.0.0.1');
    assert.equal(info.loopbackOnly, true);
    assert.equal(info.remoteHostingAccepted, false);
    assert.equal(handle.getOrigin(), info.origin);
    assert.equal(handle.getMcpUrl(), info.mcpUrl);
    assert.equal(otelStarted, 1);

    // Port collision triggers listen error and shuts down initialized OTLP SDK cleanly
    let collisionShutdown = 0;
    const colliding = createMcpHttpServer({
      host: '127.0.0.1',
      port: info.port,
      env: validOtlpEnv,
      startOtelSdk: async () => ({
        observe: (_s, w) => w(),
        shutdown: async () => { collisionShutdown += 1; }
      })
    });
    await assert.rejects(colliding.start());
    assert.equal(collisionShutdown, 1);

    const nullSdkServer = createMcpHttpServer({
      host: '[::1]',
      port: 0,
      env: validOtlpEnv,
      startOtelSdk: async () => null
    });
    assert.equal(nullSdkServer.host, '::1');
    await assert.rejects(nullSdkServer.start(), /LOCAL_OTLP_CONFIGURATION_REQUIRED/);

    // Live MCP client flow over loopback HTTP
    const hRes = await fetch(info.healthzUrl);
    assert.equal(hRes.status, 200);
    assert.equal((await hRes.json()).remoteHostingAccepted, false);

    const listRes = await fetch(info.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'mcp-protocol-version': MCP_PROTOCOL_VERSION },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list' })
    });
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).result.tools.length, 8);

    // Raw HTTP socket checks: DNS-rebinding Host, duplicate Host header, bad Content-Length, and >64 KiB stream
    const rawHttpExchange = rawWire => new Promise((resolve, reject) => {
      const sock = netConnect(info.port, '127.0.0.1', () => sock.write(rawWire));
      let data = '';
      sock.on('data', d => { data += d.toString('utf8'); });
      sock.on('end', () => resolve(data));
      sock.on('error', reject);
    });

    const rebindRaw = await rawHttpExchange(
      'POST /mcp HTTP/1.1\r\nHost: attacker.invalid\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}'
    );
    assert.match(rebindRaw, /^HTTP\/1\.1 403 /);
    assert.match(rebindRaw, /NON_LOOPBACK_HOST_FORBIDDEN/);

    const missingHostRaw = await rawHttpExchange(
      'GET /healthz HTTP/1.0\r\nConnection: close\r\n\r\n'
    );
    assert.match(missingHostRaw, /^HTTP\/1\.[01] 403 /);
    assert.match(missingHostRaw, /NON_LOOPBACK_HOST_FORBIDDEN/);

    const dupHostRaw = await rawHttpExchange(
      `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${info.port}\r\nHost: 127.0.0.1:${info.port}\r\nConnection: close\r\n\r\n`
    );
    assert.match(dupHostRaw, /^HTTP\/1\.1 400 /);
    assert.match(dupHostRaw, /DUPLICATE_SECURITY_HEADER/);

    const badClHeaderRes = await new Promise((resolve, reject) => {
      const sock = netConnect(info.port, '127.0.0.1', () => {
        sock.write(
          `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${info.port}\r\nContent-Type: application/json\r\nContent-Length: 70000\r\nConnection: close\r\n\r\n`
        );
      });
      let out = '';
      sock.on('data', d => { out += d.toString('utf8'); });
      sock.on('close', () => resolve(out));
      sock.on('error', reject);
    });
    assert.match(badClHeaderRes, /^HTTP\/1\.1 413 /);
    assert.match(badClHeaderRes, /PAYLOAD_TOO_LARGE/);

    const chunkedOversizeRes = await new Promise((resolve, reject) => {
      const req = httpRequest({
        host: '127.0.0.1',
        port: info.port,
        path: '/mcp',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' }
      }, res => {
        let body = '';
        res.on('data', d => { body += d.toString('utf8'); });
        res.on('end', () => resolve({ statusCode: res.statusCode, body }));
      });
      req.on('error', reject);
      req.write('a'.repeat(40_000));
      req.write('b'.repeat(30_000));
      req.end();
    });
    assert.equal(chunkedOversizeRes.statusCode, 413);
    assert.equal(JSON.parse(chunkedOversizeRes.body).error.data.reason, 'PAYLOAD_TOO_LARGE');
    assert.ok(otelObserved >= 4);
  } finally {
    await handle.stop();
  }
  assert.equal(otelShutDown, 1);
  assert.equal(handle.getOrigin(), null);

  // CLI dual-transport execution and fail-closed flag validation
  let stderrLog = '';
  const makeStderr = () => {
    stderrLog = '';
    return new Writable({ write(c, _e, cb) { stderrLog += c.toString(); cb(); } });
  };

  const stdioIn = new PassThrough();
  const stdioOut = new PassThrough();
  let stdioOutText = '';
  stdioOut.on('data', d => { stdioOutText += d.toString(); });
  stdioIn.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  assert.equal(await runMcpCli({
    input: stdioIn, output: stdioOut, stderr: makeStderr(), env: {}, argv: ['--transport', 'stdio']
  }), 0);
  assert.equal(JSON.parse(stdioOutText.trim()).id, 1);

  const ac = new AbortController();
  let cliInfo = null;
  const httpCliPromise = runMcpCli({
    stderr: makeStderr(),
    env: {},
    argv: ['--transport=http', '--host=127.0.0.1', '--port=0'],
    signal: ac.signal,
    onHttpListening: listening => { cliInfo = listening; }
  });
  while (cliInfo === null) await new Promise(r => setTimeout(r, 5));
  const cliHealth = await fetch(cliInfo.healthzUrl);
  assert.equal(cliHealth.status, 200);
  ac.abort();
  assert.equal(await httpCliPromise, 0);
  assert.equal(JSON.parse(stderrLog.trim()).event, 'mcp-http-listening');

  // Pre-aborted signal stops cleanly
  const preAborted = new AbortController();
  preAborted.abort();
  assert.equal(await runMcpCli({
    stderr: makeStderr(), env: {}, argv: ['--transport', 'http', '--host', '127.0.0.1', '--port', '0'], signal: preAborted.signal
  }), 0);

  for (const [badCli, expectedExitMsg] of [
    [{ env: null, argv: [] }, 'Invalid MCP repository enrollment.\n'],
    [{ env: {}, argv: null }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: [123] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--unknown'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'ws'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'http', '--transport=http'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport=http', '--transport', 'http'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'http', '--host', '127.0.0.1', '--host=127.0.0.1'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'http', '--host=127.0.0.1', '--host', '127.0.0.1'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'http', '--port', '0', '--port=0'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'http', '--port=0', '--port', '0'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'stdio', '--port', '3847'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'http', '--host', '0.0.0.0'] }, 'Non-loopback MCP HTTP bind forbidden.\n'],
    [{ env: { SOFTWAREFACTORY_MCP_HTTP_HOST: 'localhost' }, argv: ['--transport', 'http'] }, 'Non-loopback MCP HTTP bind forbidden.\n'],
    [{ env: { SOFTWAREFACTORY_MCP_HTTP_PORT: 'bad' }, argv: ['--transport', 'http'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: {}, argv: ['--transport', 'http', '--port', '70000'] }, 'Invalid MCP CLI arguments.\n'],
    [{ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://evil.example:4318' }, argv: ['--transport', 'http', '--port', '0'] }, 'Invalid local OTLP configuration.\n']
  ]) {
    assert.equal(await runMcpCli({ stderr: makeStderr(), ...badCli }), 1);
    assert.equal(stderrLog, expectedExitMsg);
  }

  // Subprocess SIGTERM shutdown verification on bin/softwarefactory-mcp.mjs --transport http
  if (process.platform !== 'win32') {
    const sub = spawn(process.execPath, ['bin/softwarefactory-mcp.mjs', '--transport', 'http', '--host', '127.0.0.1', '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let subOut = '';
    let subErr = '';
    sub.stdout.on('data', d => { subOut += d.toString(); });
    const listeningEvent = await new Promise((resolve, reject) => {
      sub.once('error', reject);
      sub.stderr.on('data', d => {
        subErr += d.toString();
        const nl = subErr.indexOf('\n');
        if (nl >= 0) resolve(JSON.parse(subErr.slice(0, nl)));
      });
    });
    const subHealth = await fetch(listeningEvent.healthzUrl);
    assert.equal(subHealth.status, 200);
    const subExited = new Promise((resolve, reject) => {
      sub.once('error', reject);
      sub.once('close', resolve);
    });
    sub.kill('SIGTERM');
    assert.equal(await subExited, 0);
    assert.equal(subOut, '');
  }

  // Validate .vscode/mcp.json dual stdio + loopback HTTP entries without secrets
  const vscodeMcp = JSON.parse(readFileSync(new URL('../../.vscode/mcp.json', import.meta.url), 'utf8'));
  assert.deepEqual(vscodeMcp, {
    servers: {
      softwarefactory: {
        type: 'stdio',
        command: 'node',
        args: ['bin/softwarefactory-mcp.mjs', '--transport', 'stdio']
      },
      'softwarefactory-http': {
        type: 'http',
        url: 'http://127.0.0.1:3847/mcp'
      }
    }
  });
});

test('review regressions: Content-Type-first framing, serialized board cooldowns, observer isolation, and default-port canonicalization', async () => {
  // 1. Content-Type before Content-Length across 3-byte chunk splits emits only Content-Length responses
  const reversedPayload = JSON.stringify({ jsonrpc: '2.0', id: 'rev-1', method: 'ping' });
  const reversedWire = Buffer.from(
    `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(reversedPayload, 'utf8')}\r\n\r\n${reversedPayload}`,
    'utf8'
  );
  const revIn = new PassThrough();
  const revOut = new PassThrough();
  const revChunks = [];
  revOut.on('data', d => revChunks.push(d));
  const revServer = startMcpStdioServer({ input: revIn, output: revOut, context: authorizedContext() });
  for (let offset = 0; offset < reversedWire.length; offset += 3) {
    revIn.write(reversedWire.subarray(offset, Math.min(reversedWire.length, offset + 3)));
  }
  revIn.end();
  await revServer;
  const revResponses = parseContentLengthResponses(Buffer.concat(revChunks).toString('utf8'));
  assert.equal(revResponses.length, 1);
  assert.deepEqual(revResponses[0], { jsonrpc: '2.0', id: 'rev-1', result: {} });

  // 2. Concurrent HTTP board reads serialize per repository so a 429 Retry-After cooldown is never overwritten
  let upstreamCalls = 0;
  let releaseFirst429;
  const first429Gate = new Promise(resolve => { releaseFirst429 = resolve; });
  const sharedLimits = new Map();
  const concurrentBoardContext = {
    ...authorizedContext(),
    boardTransport: {
      request: async () => {
        upstreamCalls += 1;
        if (upstreamCalls === 1) {
          await first429Gate;
          return new Response('rate limited', { status: 429, headers: { 'retry-after': '60' } });
        }
        return new Response('[]', { status: 200 });
      }
    }
  };
  const makeBoardFetchReq = id => new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'get_factory_board_snapshot', arguments: { repositoryId: FACTORY_REPO_ID } }
    })
  });
  const call1 = handleMcpFetchRequest(makeBoardFetchReq(1), {
    context: concurrentBoardContext,
    boardRateLimits: sharedLimits
  });
  const call2 = handleMcpFetchRequest(makeBoardFetchReq(2), {
    context: concurrentBoardContext,
    boardRateLimits: sharedLimits
  });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(upstreamCalls, 1);
  releaseFirst429();
  const [res1, res2] = await Promise.all([call1, call2]);
  assert.equal((await res1.json()).result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.equal((await res2.json()).result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.equal(upstreamCalls, 1);
  assert.ok(sharedLimits.get(FACTORY_REPO_ID).blockedUntilMs > Date.now());

  const res3 = await handleMcpFetchRequest(makeBoardFetchReq(3), {
    context: concurrentBoardContext,
    boardRateLimits: sharedLimits
  });
  assert.equal((await res3.json()).result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.equal(upstreamCalls, 1);

  // Repeated Fetch calls with an injected boardTransport and no explicit boardRateLimits still share cooldown state
  let implicitMapCalls = 0;
  const implicitTransport = {
    request: async () => {
      implicitMapCalls += 1;
      return new Response('rate limited', { status: 429, headers: { 'retry-after': '60' } });
    }
  };
  const implicitCtx = { ...authorizedContext(), boardTransport: implicitTransport };
  const imp1 = await handleMcpFetchRequest(makeBoardFetchReq('imp-1'), { context: implicitCtx });
  const imp2 = await handleMcpFetchRequest(makeBoardFetchReq('imp-2'), { context: implicitCtx });
  assert.equal((await imp1.json()).result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.equal((await imp2.json()).result.structuredContent.reason, 'BOARD_READ_FAILED');
  assert.equal(implicitMapCalls, 1);

  // 3. Rejecting or double-invoking observer never drops HTTP responses, duplicates tool execution, or crashes node:http
  let boardEvalCount = 0;
  const countTransportCtx = {
    ...authorizedContext(),
    boardTransport: {
      request: async () => {
        boardEvalCount += 1;
        return new Response('[]');
      }
    }
  };
  const preThrowRes = await handleMcpFetchRequest(makeBoardFetchReq('obs-pre'), {
    context: countTransportCtx,
    observe: () => { throw new Error('OBSERVER_SYNC_PRE_THROW'); }
  });
  assert.equal(preThrowRes.status, 200);
  assert.equal((await preThrowRes.json()).result.isError, false);

  const callsBeforeDup = boardEvalCount;
  const postRejectRes = await handleMcpFetchRequest(makeBoardFetchReq('obs-post'), {
    context: countTransportCtx,
    observe: async (_stage, work) => {
      await work();
      await work();
      throw new Error('OBSERVER_POST_WORK_REJECT');
    }
  });
  assert.equal(postRejectRes.status, 200);
  assert.equal((await postRejectRes.json()).result.isError, false);
  assert.equal(boardEvalCount, callsBeforeDup * 2);

  // Live node:http server survives observer rejection and canonicalizes Host: 127.0.0.1:80
  const resilientServer = createMcpHttpServer({
    host: '127.0.0.1',
    port: 0,
    allowedHosts: ['127.0.0.1:80'],
    observe: async (_stage, work) => {
      await work();
      throw new Error('LIVE_HTTP_OBSERVER_REJECTED');
    }
  });
  const srvInfo = await resilientServer.start();
  try {
    const port80Raw = await new Promise((resolve, reject) => {
      const sock = netConnect(srvInfo.port, '127.0.0.1', () => {
        sock.write('GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:80\r\nConnection: close\r\n\r\n');
      });
      let out = '';
      sock.on('data', d => { out += d.toString('utf8'); });
      sock.on('end', () => resolve(out));
      sock.on('error', reject);
    });
    assert.match(port80Raw, /^HTTP\/1\.1 200 /);
    assert.match(port80Raw, /"status":"ok"/);
  } finally {
    await resilientServer.stop();
  }

  // 4. Fetch default-port canonicalization across HTTP (:80) and HTTPS (:443), rejecting cross-scheme port mismatch
  for (const [url, hostHeader, allowedHosts, expectedStatus] of [
    ['http://127.0.0.1/healthz', '127.0.0.1:80', ['127.0.0.1:80'], 200],
    ['http://127.0.0.1:80/healthz', '127.0.0.1', ['127.0.0.1:80'], 200],
    ['http://127.0.0.1:80/healthz', '127.0.0.1:80', ['127.0.0.1'], 200],
    ['https://127.0.0.1/healthz', '127.0.0.1:443', ['127.0.0.1:443'], 200],
    ['https://127.0.0.1:443/healthz', '127.0.0.1', ['127.0.0.1:443'], 200],
    ['https://[::1]:443/healthz', '[::1]:443', ['[::1]'], 200],
    ['https://127.0.0.1/healthz', '127.0.0.1:80', ['127.0.0.1:80'], 403],
    ['https://127.0.0.1/healthz', '127.0.0.1:443', ['127.0.0.1:80'], 403]
  ]) {
    const res = await handleMcpFetchRequest(
      new Request(url, { headers: { host: hostHeader } }),
      { allowedHosts }
    );
    assert.equal(res.status, expectedStatus, `${url} with Host: ${hostHeader}`);
  }

  // 5. Accept specificity honors explicit JSON q=0 over wildcards and matches response media parameters (charset=utf-8)
  for (const [acceptVal, expectedAcceptStatus] of [
    ['application/json;q=0, */*;q=1', 406],
    ['*/*;q=1, application/json;q=0', 406],
    ['application/*;q=0, */*;q=1', 406],
    ['application/json;q=1, application/json;q=0', 406],
    ['*/*;q=0, application/json;q=0.5', 200],
    ['application/json;profile="other";q=0, application/json;q=1', 200],
    ['application/json;profile="other;version,v2";q=0, application/json;q=1', 200],
    ['application/json;profile="escaped\\"quote;semi";q=0, application/json;q=1', 200],
    ['application/json;charset=utf-8;q=1, application/json;q=0', 200],
    ['application/json;q=0., application/json;charset=utf-8;q=1.', 200],
    ['application/json;q=0, application/json;q=1;charset="UTF-8"', 200],
    ['application/json;', 200],
    ['application/json;;charset=utf-8;q=1', 200],
    [', application/json;q=1', 200],
    ['application/json;charset=utf-8;q=0, application/json;q=1', 406],
    ['application/json;q=0.', 406],
    ['application/json;charset = utf-8', 406],
    ['application/json;profile=bad value, application/json;q=1', 406],
    ['application/json;charset=iso-8859-1;q=1', 406],
    ['application/json;q=1;charset=iso-8859-1', 406],
    ['application/json;q=1;ext=1', 406],
    ['application/json;q=1;q=0.5', 406],
    ['*/json, application/json;q=1', 406],
    ['bad media, application/json;q=1', 406],
    ['application/json;bad key=1', 406],
    ['application/json;malformedparam', 406],
    ['application/json;charset=', 406],
    ['application/json;profile="unclosed, application/json;q=1', 406],
    ['application/json;profile="a"b;q=1', 406],
    ['application/json;profile=bad"quote;q=1', 406],
    ['application/json;q="1"', 406]
  ]) {
    const accRes = await handleMcpFetchRequest(new Request('http://127.0.0.1:3847/mcp', {
      method: 'POST',
      headers: { accept: acceptVal, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    }));
    assert.equal(accRes.status, expectedAcceptStatus, acceptVal);
  }

  // 6. Locked Request body returns 400 MALFORMED_JSON instead of rejecting with TypeError
  const lockedReq = new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  });
  const heldReader = lockedReq.body.getReader();
  try {
    const lockedRes = await handleMcpFetchRequest(lockedReq);
    assert.equal(lockedRes.status, 400);
    assert.equal((await lockedRes.json()).error.data.reason, 'MALFORMED_JSON');
  } finally {
    await heldReader.cancel().catch(() => {});
  }

  // 7. Fetch AbortSignal and Node socket disconnects cancel in-flight board reads and skip queued reads
  let fetchAborted = false;
  let queuedStarted = false;
  let notifyInFlight;
  const inFlightStarted = new Promise(resolve => { notifyInFlight = resolve; });
  const abortableTransport = {
    request: (_url, opts) => new Promise(() => {
      if (!fetchAborted) {
        notifyInFlight();
        opts.signal.addEventListener('abort', () => { fetchAborted = true; }, { once: true });
      } else {
        queuedStarted = true;
      }
    })
  };
  const abortAc1 = new AbortController();
  const abortAc2 = new AbortController();
  const abortCtx = { ...authorizedContext(), boardTransport: abortableTransport };
  const makeAbortBoardReq = (id, signal) => new Request('http://127.0.0.1:3847/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'get_factory_board_snapshot', arguments: { repositoryId: FACTORY_REPO_ID } }
    }),
    signal
  });
  const pending1 = handleMcpFetchRequest(makeAbortBoardReq('ab-1', abortAc1.signal), { context: abortCtx });
  const pending2 = handleMcpFetchRequest(makeAbortBoardReq('ab-2', abortAc2.signal), { context: abortCtx });
  await inFlightStarted;
  abortAc2.abort();
  const resAb2 = await pending2;
  assert.equal(resAb2.status, 400);
  assert.equal((await resAb2.json()).error.data.reason, 'REQUEST_ABORTED');
  abortAc1.abort();
  const resAb1 = await pending1;
  assert.equal(resAb1.status, 400);
  assert.equal(fetchAborted, true);
  assert.equal(queuedStarted, false);

  // Observed 429 and 403 rate-limit cooldowns each survive client disconnect with fresh transport state
  for (const [rlStatus, rlHeaders] of [
    [429, { 'retry-after': '60' }],
    [403, { 'x-ratelimit-remaining': '0' }],
    [403, { 'retry-after': '60' }]
  ]) {
    let cancelCooldownSubCalls = 0;
    const observedStatuses = [];
    let notifyObserved;
    const observedResponse = new Promise(resolve => { notifyObserved = resolve; });
    const cancelCooldownTransport = {
      request: () => {
        cancelCooldownSubCalls++;
        observedStatuses.push(rlStatus);
        queueMicrotask(() => notifyObserved());
        return Promise.resolve(new Response('rate limited', { status: rlStatus, headers: rlHeaders }));
      }
    };
    const cancelCooldownCtx = { ...authorizedContext(), boardTransport: cancelCooldownTransport };
    const cancelCooldownAc = new AbortController();
    const pendingCooldown = handleMcpFetchRequest(
      makeAbortBoardReq(`ab-rl-${rlStatus}-1`, cancelCooldownAc.signal),
      { context: cancelCooldownCtx }
    );
    await observedResponse;
    cancelCooldownAc.abort();
    const resCooldownAborted = await pendingCooldown;
    assert.equal(resCooldownAborted.status, 400);
    assert.deepEqual(observedStatuses, [rlStatus]);
    assert.equal(cancelCooldownSubCalls, 1);
    const resCooldownNext = await handleMcpFetchRequest(makeAbortBoardReq(`ab-rl-${rlStatus}-2`), {
      context: cancelCooldownCtx
    });
    assert.equal(resCooldownNext.status, 200);
    const nextBody = await resCooldownNext.json();
    assert.equal(nextBody.result.isError, true);
    assert.equal(nextBody.result.structuredContent.reason, 'BOARD_READ_FAILED');
    assert.equal(cancelCooldownSubCalls, 1);
  }

  let nodeSocketAborted = false;
  let notifyNodeBoard;
  const nodeBoardStarted = new Promise(resolve => { notifyNodeBoard = resolve; });
  const nodeAbortServer = createMcpHttpServer({
    host: '127.0.0.1',
    port: 0,
    context: {
      ...authorizedContext(),
      boardTransport: {
        request: (_url, opts) => new Promise(() => {
          notifyNodeBoard();
          opts.signal.addEventListener('abort', () => { nodeSocketAborted = true; }, { once: true });
        })
      }
    }
  });
  const nodeAbortInfo = await nodeAbortServer.start();
  try {
    const bodyText = JSON.stringify({
      jsonrpc: '2.0',
      id: 'node-ab',
      method: 'tools/call',
      params: { name: 'get_factory_board_snapshot', arguments: { repositoryId: FACTORY_REPO_ID } }
    });
    const sock = netConnect(nodeAbortInfo.port, '127.0.0.1', () => {
      sock.write(
        `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${nodeAbortInfo.port}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(bodyText)}\r\n\r\n${bodyText}`
      );
    });
    await nodeBoardStarted;
    sock.destroy();
    for (let i = 0; i < 20 && !nodeSocketAborted; i++) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.equal(nodeSocketAborted, true);
  } finally {
    await nodeAbortServer.stop();
  }
});

test('build_consumer_onboarding_plan rejects caller-injected discoveryPlan and binds success scoring to discovery plan selections and file count', () => {
  const peer = syntheticOnboardingPackage('Synthetic/Peer', CONSUMER_REPO_ID + 1);
  const good = syntheticOnboardingPackage('Synthetic/Spellbook', CONSUMER_REPO_ID, 97, 92);
  const validSuccess = syntheticSuccess(good, peer);
  const discovery = {
    repository: 'Synthetic/Spellbook',
    repositoryId: CONSUMER_REPO_ID,
    pinnedFactorySha: 'afc3d223f287b029db32672908097efc67a259c9',
    stackProfile: 'baseline-95-90',
    discoveredRepository: {
      defaultBranch: 'main',
      mergeMethod: 'squash',
      checks: [{ name: 'build-test', appId: 12345 }],
      reviewers: ['synthetic-reviewer'],
      owners: [{ prefix: 'src/', owner: 'synthetic-owner' }],
      coverage: { line: 97, branch: 92 },
      maxConcurrency: 1,
      existingFiles: []
    }
  };

  // Reject non-plain or caller-forged discoveryPlan on args.success
  for (const badSuccessArg of [
    null,
    [],
    'not-an-object',
    { ...validSuccess, discoveryPlan: { valid: true } }
  ]) {
    const forged = mcpCall('build_consumer_onboarding_plan', {
      repositoryId: CONSUMER_REPO_ID,
      discovery,
      success: badSuccessArg
    });
    assert.equal(forged.isError, true);
    assert.equal(forged.structuredContent.reason, 'INVALID_ONBOARDING_ARGUMENTS');
  }

  // Verify bindOnboardingSuccessToPlan attaches discoveryPlan: plan when supported and preserves raw input otherwise
  const samplePlan = buildReadOnlyOnboardingPlan(discovery);
  assert.equal(samplePlan.valid, true);
  const boundEnabled = bindOnboardingSuccessToPlan(validSuccess, samplePlan, true);
  assert.equal(boundEnabled.discoveryPlan, samplePlan);
  assert.equal(bindOnboardingSuccessToPlan(validSuccess, samplePlan, false), validSuccess);
  assert.equal(bindOnboardingSuccessToPlan(validSuccess, { valid: false }, true), validSuccess);
  assert.equal(bindOnboardingSuccessToPlan(null, samplePlan, true), null);

  // Verify hasOnboardingPlanSuccessMismatch across file counts, optInComponents, and includeDependabot
  const fourFilePlan = {
    ...samplePlan,
    plannedFiles: [
      ...samplePlan.plannedFiles,
      { path: '.github/workflows/copilot-setup-steps.yml', content: '' },
      { path: '.github/dependabot.yml', content: '' }
    ],
    optInSelection: {
      selectedComponents: ['copilot-setup-steps'],
      includeDependabot: true
    }
  };
  assert.equal(hasOnboardingPlanSuccessMismatch(null, discovery, validSuccess), false);
  assert.equal(hasOnboardingPlanSuccessMismatch(samplePlan, discovery, validSuccess), false);
  // 4-file plan paired with 2-file success scorecard omitting Copilot setup + Dependabot fails closed
  assert.equal(hasOnboardingPlanSuccessMismatch(fourFilePlan, discovery, validSuccess), true);
  // Matching 4-file scorecard with identical opt-in components and Dependabot selection passes
  const matchingFourFileSuccess = {
    ...validSuccess,
    optInComponents: ['copilot-setup-steps'],
    includeDependabot: true,
    usability: { ...validSuccess.usability, generatedFileCount: 4 }
  };
  assert.equal(hasOnboardingPlanSuccessMismatch(fourFilePlan, discovery, matchingFourFileSuccess), false);
  // Mismatched component ID or Dependabot flag fails closed even when file count matches
  assert.equal(
    hasOnboardingPlanSuccessMismatch(fourFilePlan, discovery, {
      ...matchingFourFileSuccess,
      optInComponents: ['other-component']
    }),
    true
  );
  assert.equal(
    hasOnboardingPlanSuccessMismatch(fourFilePlan, discovery, {
      ...matchingFourFileSuccess,
      includeDependabot: false
    }),
    true
  );
  // Discovery fallback path when plan.optInSelection is absent
  assert.equal(
    hasOnboardingPlanSuccessMismatch(
      { ...samplePlan, plannedFiles: fourFilePlan.plannedFiles },
      { ...discovery, optInComponents: ['copilot-setup-steps'], includeDependabot: true },
      validSuccess
    ),
    true
  );
});



