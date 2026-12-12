import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  ACTIVE_ISSUE_CLAIM_LABELS,
  AI_CREDIT_USD_CENTS,
  AUTHORIZED_CLAIM_BOT_LOGIN,
  AUTOMATION_ALLOWED_VISIBILITIES,
  BILLING_METERS,
  DEFAULT_MAX_QUOTA_AGE_MS,
  ISSUE_READINESS_REASON_CODES,
  MAX_ALLOWED_QUOTA_AGE_MS,
  MAX_LEASE_TTL_MS,
  PINNED_COPILOT_SDK_VERSION,
  PRIMARY_ISSUE_CLAIM_LABEL,
  REPOSITORY_VISIBILITIES,
  SUPPORTED_HARNESSES,
  SUPPORTED_RUNNERS,
  WORKER_GOAL_MAX,
  WORKER_LADDER,
  aiCreditsToUsdCents,
  auditRepositoryIssueReadiness,
  buildIssueClaimStampPayload,
  evaluateAutonomousCloudAgentAdmission,
  evaluateCloudAgentAdmission,
  evaluateIssueReadiness,
  evaluateUniversalIssueClaim
} from '../../tools/engineering-factory/cloud-agent-admission.mjs';
import {
  claimAutonomousIssueLease,
  createInMemoryWorkQueueRefStore
} from '../../tools/engineering-coordinator/work-queue-cas.mjs';
import {createExecutionReceipt, telemetrySummary} from '../../tools/engineering-factory/telemetry.mjs';

function makeMeters(overrides = {}) {
  const baseMeter = {verified: true, paidOverageEnabled: false, overageHardStopUsdCents: 0};
  return {
    aiCredits: {...baseMeter, ...(overrides.aiCredits ?? {})},
    copilotPremiumRequests: {...baseMeter, ...(overrides.copilotPremiumRequests ?? {})},
    cloudSandboxesAndActions: {...baseMeter, ...(overrides.cloudSandboxesAndActions ?? {})}
  };
}

function makeFixture(overrides = {}) {
  const nowMs = 1_764_200_000_000;
  return {
    stop: false,
    repositoryId: 1471342715,
    approvedRepositoryId: 1471342715,
    repositoryVisibility: 'public',
    personalPatInActionsSecrets: false,
    nowMs,
    model: {
      id: 'gpt-5.4',
      allowlist: ['gpt-5.4', 'claude-sonnet-4.6'],
      verifiedAvailable: true,
      provider: 'github-copilot'
    },
    harness: {
      kind: 'copilot-cloud-agent',
      verified: true,
      agentLogin: 'copilot-swe-agent[bot]'
    },
    billingEntitlement: {
      entitlementVerified: true,
      includedOnly: true,
      incrementalBilledUsdCents: 0,
      hardStopObservedAtMs: nowMs - 5_000,
      meters: makeMeters(),
      accounting: {
        accountingSource: 'verified',
        isEstimated: false,
        observedAtMs: nowMs - 5_000,
        remainingIncludedAiCredits: 2_000,
        remainingIncludedPremiumRequests: 50,
        dailyAiCreditsUsed: 100,
        runAiCreditsRequired: 25,
        premiumRequestsRequired: 2
      },
      ghAwCaps: {
        maxAiCredits: 100,
        maxDailyAiCredits: 500
      }
    },
    runner: {
      kind: 'github-hosted',
      verified: true,
      ephemeral: true,
      isolated: true
    },
    workerPool: {
      requestedWorkers: 4,
      verifiedPriorWorkerTier: 2,
      repoConcurrencyCap: 8,
      verifiedWorkerCeiling: 6,
      remainingIncludedSlots: 10,
      reservations: [
        {
          reservationId: 'res-active-1',
          issue: 101,
          pr: 201,
          lane: 'lane-a',
          paths: ['tools/engineering-coordinator'],
          leaseGeneration: 1,
          expiresAtMs: nowMs + 60_000,
          reservedAiCredits: 25,
          reservedPremiumRequests: 2
        },
        {
          reservationId: 'res-expired-7',
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 2,
          expiresAtMs: nowMs
        }
      ]
    },
    candidate: {
      issue: 7,
      pr: 205,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000
    },
    ...overrides
  };
}

function assertCleanTelemetry(result, expectedOutcome, expectedReason) {
  const summary = telemetrySummary(result);
  assert.notEqual(summary.reason, 'OTHER');
  assert.deepEqual(summary, {outcome: expectedOutcome, reason: expectedReason});
  const receipt = createExecutionReceipt({
    source: 'github-hosted',
    repositoryId: 1471342715,
    receiptId: 'gh-1001-1-dispatch',
    observedMs: 1_764_200_000_000,
    stage: 'dispatch',
    durationMs: 12,
    result
  });
  assert.equal(receipt.valid, true);
  assert.equal(receipt.outcome, expectedOutcome);
  assert.equal(receipt.reason, expectedReason);
}

test('constants and exact integer AI-credit to USD-cent conversion stay frozen and fail-closed', () => {
  assert.equal(AI_CREDIT_USD_CENTS, 1);
  assert.equal(PINNED_COPILOT_SDK_VERSION, '2.0.3');
  assert.equal(DEFAULT_MAX_QUOTA_AGE_MS, 60_000);
  assert.equal(MAX_ALLOWED_QUOTA_AGE_MS, 300_000);
  assert.equal(MAX_LEASE_TTL_MS, 3_600_000);
  assert.equal(WORKER_GOAL_MAX, 12);
  assert.deepEqual(WORKER_LADDER, [1, 2, 4, 8, 10, 12]);
  assert.deepEqual(SUPPORTED_HARNESSES, ['copilot-cloud-agent', 'copilot-cloud-automation', 'copilot-sdk']);
  assert.deepEqual(SUPPORTED_RUNNERS, ['github-hosted', 'cloud-sandbox']);
  assert.deepEqual(REPOSITORY_VISIBILITIES, ['public', 'private', 'internal']);
  assert.deepEqual(AUTOMATION_ALLOWED_VISIBILITIES, ['private', 'internal']);
  assert.deepEqual(BILLING_METERS, ['aiCredits', 'copilotPremiumRequests', 'cloudSandboxesAndActions']);

  assert.equal(aiCreditsToUsdCents(0), 0);
  assert.equal(aiCreditsToUsdCents(1), 1);
  assert.equal(aiCreditsToUsdCents(250), 250);
  for (const bad of [-1, 1.5, NaN, Infinity, null, undefined, '10', 1_000_000_001]) {
    assert.equal(aiCreditsToUsdCents(bad), null);
  }
});

test('admits valid Cloud Agent, Cloud Automation (private/internal), and pinned Copilot SDK v2.0.3 in shadow mode', () => {
  const agentRes = evaluateCloudAgentAdmission(makeFixture());
  assert.deepEqual(agentRes, {
    shadow: true,
    liveDispatch: false,
    admitted: true,
    reason: 'SHADOW_ALLOCATION',
    admissionCode: 'CLOUD_AGENT_SHADOW_ADMITTED',
    repositoryId: 1471342715,
    repositoryVisibility: 'public',
    capabilities: {
      model: 'gpt-5.4',
      harness: 'copilot-cloud-agent',
      sdkVersion: null,
      billingEntitlement: 'verified-included-hard-stop',
      runner: 'github-hosted'
    },
    accounting: {
      aiCreditUsdCents: 1,
      runAiCredits: 25,
      runBudgetUsdCents: 25,
      totalBatchAiCredits: 100,
      totalBatchUsdCents: 100,
      reservedAiCredits: 25,
      reservedPremiumRequests: 2,
      remainingIncludedAiCredits: 2_000,
      remainingIncludedUsdCents: 2_000,
      netRemainingIncludedAiCredits: 1_975,
      netRemainingIncludedUsdCents: 1_975,
      remainingIncludedPremiumRequests: 50,
      netRemainingIncludedPremiumRequests: 48,
      incrementalBilledUsdCents: 0
    },
    workers: {
      requestedWorkers: 4,
      grossWorkerCeiling: 6,
      activeReservations: 1,
      netAvailableWorkers: 5,
      actualWorkerMax: 4,
      workerShortfallFrom12: 8
    },
    actualWorkerMax: 4,
    workerShortfallFrom12: 8
  });
  assert.equal(Object.isFrozen(agentRes), true);
  assert.equal(Object.isFrozen(agentRes.capabilities), true);
  assert.equal(Object.isFrozen(agentRes.accounting), true);
  assert.equal(Object.isFrozen(agentRes.workers), true);
  assertCleanTelemetry(agentRes, 'eligible', 'NONE');

  for (const visibility of ['private', 'internal']) {
    const base = makeFixture({
      repositoryVisibility: visibility,
      harness: {kind: 'copilot-cloud-automation', verified: true},
      runner: {kind: 'cloud-sandbox', verified: true, ephemeral: true, isolated: true},
      workerPool: {
        requestedWorkers: 12,
        verifiedPriorWorkerTier: 10,
        repoConcurrencyCap: 12,
        verifiedWorkerCeiling: 12,
        remainingIncludedSlots: 12,
        reservations: []
      }
    });
    delete base.model.provider;
    delete base.billingEntitlement.hardStopObservedAtMs;
    delete base.candidate.pr;
    const autoRes = evaluateCloudAgentAdmission(base);
    assert.equal(autoRes.admitted, true);
    assert.equal(autoRes.capabilities.harness, 'copilot-cloud-automation');
    assert.equal(autoRes.capabilities.runner, 'cloud-sandbox');
    assert.equal(autoRes.actualWorkerMax, 12);
    assert.equal(autoRes.workerShortfallFrom12, 0);
    assertCleanTelemetry(autoRes, 'eligible', 'NONE');
  }

  for (const sdkVariant of [
    makeFixture({harness: {kind: 'copilot-sdk', verified: true, sdkVersion: '2.0.3'}}),
    makeFixture({sdkVersion: 'v2.0.3', harness: {kind: 'copilot-sdk', verified: true}}),
    makeFixture({sdkVersion: '2.0.3', harness: {kind: 'copilot-sdk', verified: true, sdkVersion: '2.0.3'}})
  ]) {
    const sdkRes = evaluateCloudAgentAdmission(sdkVariant);
    assert.equal(sdkRes.admitted, true);
    assert.equal(sdkRes.capabilities.harness, 'copilot-sdk');
    assert.equal(sdkRes.capabilities.sdkVersion, '2.0.3');
    assertCleanTelemetry(sdkRes, 'eligible', 'NONE');
  }
});

test('enforces visibility, SDK version pinning, personal PAT prohibition, runner, model, and identity gates', () => {
  const stopped = evaluateCloudAgentAdmission(makeFixture({stop: true}));
  assert.equal(stopped.reason, 'STOPPED');
  assert.equal(stopped.admissionCode, 'STOP_SWITCH_ACTIVE');
  assertCleanTelemetry(stopped, 'blocked', 'POLICY');

  for (const pat of [true, null, 'false', 1]) {
    const patDenied = evaluateCloudAgentAdmission(makeFixture({personalPatInActionsSecrets: pat}));
    assert.equal(patDenied.reason, 'PROVIDER_FORBIDDEN');
    assert.equal(patDenied.admissionCode, 'PERSONAL_PAT_FORBIDDEN');
    assertCleanTelemetry(patDenied, 'blocked', 'SECURITY');
  }

  for (const badId of [
    {repositoryId: 0},
    {approvedRepositoryId: -1},
    {repositoryId: '1471342715'}
  ]) {
    const idDenied = evaluateCloudAgentAdmission(makeFixture(badId));
    assert.equal(idDenied.reason, 'INVALID_IDENTITY');
    assert.equal(idDenied.admissionCode, 'REPOSITORY_IDENTITY_INVALID');
    assertCleanTelemetry(idDenied, 'blocked', 'INVALID_EVIDENCE');
  }

  const scopeMismatch = evaluateCloudAgentAdmission(makeFixture({approvedRepositoryId: 999}));
  assert.equal(scopeMismatch.reason, 'PROVENANCE_MISMATCH');
  assert.equal(scopeMismatch.admissionCode, 'REPOSITORY_SCOPE_MISMATCH');
  assertCleanTelemetry(scopeMismatch, 'blocked', 'SECURITY');

  for (const badEnv of [{repositoryVisibility: 'enterprise'}, {nowMs: -1}, {nowMs: 1.5}]) {
    const res = evaluateCloudAgentAdmission(makeFixture(badEnv));
    assert.equal(res.reason, 'EVIDENCE_UNKNOWN');
    assert.equal(res.admissionCode, 'REPOSITORY_OR_CLOCK_INVALID');
    assertCleanTelemetry(res, 'blocked', 'INVALID_EVIDENCE');
  }

  // Cloud Automations require private or internal repositories
  const publicAuto = evaluateCloudAgentAdmission(makeFixture({
    repositoryVisibility: 'public',
    harness: {kind: 'copilot-cloud-automation', verified: true}
  }));
  assert.equal(publicAuto.admitted, false);
  assert.equal(publicAuto.reason, 'CAPACITY_UNVERIFIED');
  assert.equal(publicAuto.admissionCode, 'AUTOMATIONS_REQUIRE_PRIVATE_REPO');
  assert.equal(publicAuto.detail, 'AUTOMATIONS_REQUIRE_PRIVATE_REPO');
  assertCleanTelemetry(publicAuto, 'blocked', 'QUOTA');

  // Copilot SDK requires exact pinned 2.0.3
  for (const badSdk of [
    makeFixture({harness: {kind: 'copilot-sdk', verified: true}}),
    makeFixture({harness: {kind: 'copilot-sdk', verified: true, sdkVersion: '2.0.2'}}),
    makeFixture({harness: {kind: 'copilot-sdk', verified: true, sdkVersion: '2.0.4'}}),
    makeFixture({harness: {kind: 'copilot-sdk', verified: true, sdkVersion: '^2.0.3'}}),
    makeFixture({harness: {kind: 'copilot-sdk', verified: true, sdkVersion: '2.0.3-beta.1'}}),
    makeFixture({harness: {kind: 'copilot-sdk', verified: true, sdkVersion: 203}}),
    makeFixture({sdkVersion: '2.0.2', harness: {kind: 'copilot-sdk', verified: true, sdkVersion: '2.0.3'}})
  ]) {
    const sdkDenied = evaluateCloudAgentAdmission(badSdk);
    assert.equal(sdkDenied.reason, 'CAPACITY_UNVERIFIED');
    assert.equal(sdkDenied.admissionCode, 'SDK_VERSION_MISMATCH');
    assertCleanTelemetry(sdkDenied, 'blocked', 'QUOTA');
  }

  for (const unexpectedSdk of [
    makeFixture({sdkVersion: '2.0.3'}),
    makeFixture({harness: {kind: 'copilot-cloud-agent', verified: true, sdkVersion: '2.0.3'}})
  ]) {
    const res = evaluateCloudAgentAdmission(unexpectedSdk);
    assert.equal(res.reason, 'EVIDENCE_UNKNOWN');
    assert.equal(res.admissionCode, 'UNEXPECTED_SDK_VERSION');
    assertCleanTelemetry(res, 'blocked', 'INVALID_EVIDENCE');
  }

  for (const badHarness of [
    {harness: null},
    {harness: {kind: 123, verified: true}},
    {harness: {kind: 'copilot-cloud-agent', verified: 'yes'}}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture(badHarness));
    assert.equal(res.reason, 'EVIDENCE_UNKNOWN');
    assert.equal(res.admissionCode, 'HARNESS_CAPABILITY_INVALID');
  }
  const unsupportedHarness = evaluateCloudAgentAdmission(makeFixture({harness: {kind: 'diy-cli-tarball', verified: true}}));
  assert.equal(unsupportedHarness.reason, 'PROVIDER_FORBIDDEN');
  assert.equal(unsupportedHarness.admissionCode, 'UNSUPPORTED_HARNESS');
  assertCleanTelemetry(unsupportedHarness, 'blocked', 'SECURITY');

  const unverifiedHarness = evaluateCloudAgentAdmission(makeFixture({harness: {kind: 'copilot-cloud-agent', verified: false}}));
  assert.equal(unverifiedHarness.reason, 'CAPACITY_UNVERIFIED');
  assert.equal(unverifiedHarness.admissionCode, 'HARNESS_UNVERIFIED');

  for (const badLogin of [
    {kind: 'copilot-cloud-agent', verified: true, agentLogin: 'personal-user'},
    {kind: 'copilot-cloud-automation', verified: true, agentLogin: 'copilot-swe-agent[bot]'}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({repositoryVisibility: 'private', harness: badLogin}));
    assert.equal(res.reason, 'PROVENANCE_MISMATCH');
    assert.equal(res.admissionCode, 'AGENT_IDENTITY_MISMATCH');
  }

  // Runner gates: reject laptop/self-hosted/open-chat operational runners
  for (const badRunnerKind of ['laptop', 'self-hosted', 'open-chat', 'workstation']) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      runner: {kind: badRunnerKind, verified: true, ephemeral: true, isolated: true}
    }));
    assert.equal(res.reason, 'PROVIDER_FORBIDDEN');
    assert.equal(res.admissionCode, 'UNSUPPORTED_OPERATIONAL_RUNNER');
    assertCleanTelemetry(res, 'blocked', 'SECURITY');
  }
  for (const flag of ['verified', 'ephemeral', 'isolated']) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      runner: {kind: 'github-hosted', verified: true, ephemeral: true, isolated: true, [flag]: false}
    }));
    assert.equal(res.reason, 'CAPACITY_UNVERIFIED');
    assert.equal(res.admissionCode, 'RUNNER_ISOLATION_UNVERIFIED');
  }
  for (const badRunner of [
    null,
    {kind: 'github-hosted'},
    {kind: 123, verified: true, ephemeral: true, isolated: true},
    {kind: 'github-hosted', verified: 'yes', ephemeral: true, isolated: true},
    {kind: 'github-hosted', verified: true, ephemeral: 'yes', isolated: true},
    {kind: 'github-hosted', verified: true, ephemeral: true, isolated: 'yes'}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({runner: badRunner}));
    assert.equal(res.reason, 'EVIDENCE_UNKNOWN');
    assert.equal(res.admissionCode, 'RUNNER_CAPABILITY_INVALID');
  }

  // Model gates: allowlist, verifiedAvailable, retired github-models provider
  const retiredModel = evaluateCloudAgentAdmission(makeFixture({
    model: {id: 'gpt-5.4', allowlist: ['gpt-5.4'], verifiedAvailable: true, provider: 'GitHub-Models'}
  }));
  assert.equal(retiredModel.reason, 'PROVIDER_FORBIDDEN');
  assert.equal(retiredModel.admissionCode, 'RETIRED_PROVIDER_FORBIDDEN');
  assertCleanTelemetry(retiredModel, 'blocked', 'SECURITY');

  const unallowlistedModel = evaluateCloudAgentAdmission(makeFixture({
    model: {id: 'unapproved-model', allowlist: ['gpt-5.4'], verifiedAvailable: true}
  }));
  assert.equal(unallowlistedModel.reason, 'POLICY_UNKNOWN');
  assert.equal(unallowlistedModel.admissionCode, 'MODEL_NOT_ALLOWLISTED');
  assertCleanTelemetry(unallowlistedModel, 'blocked', 'POLICY');

  const unavailableModel = evaluateCloudAgentAdmission(makeFixture({
    model: {id: 'gpt-5.4', allowlist: ['gpt-5.4'], verifiedAvailable: false}
  }));
  assert.equal(unavailableModel.reason, 'CAPACITY_UNVERIFIED');
  assert.equal(unavailableModel.admissionCode, 'MODEL_AVAILABILITY_UNVERIFIED');
  assertCleanTelemetry(unavailableModel, 'blocked', 'QUOTA');

  for (const badModel of [
    null,
    {id: '', allowlist: ['gpt-5.4'], verifiedAvailable: true},
    {id: 'gpt-5.4', allowlist: [], verifiedAvailable: true},
    {id: 'gpt-5.4', allowlist: ['gpt-5.4', 'gpt-5.4'], verifiedAvailable: true},
    {id: 'gpt-5.4', allowlist: ['bad model!'], verifiedAvailable: true},
    {id: 'gpt-5.4', allowlist: ['gpt-5.4'], verifiedAvailable: 'true'},
    {id: 'gpt-5.4', allowlist: ['gpt-5.4'], verifiedAvailable: true, provider: 'bad provider!'}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({model: badModel}));
    assert.equal(res.reason, 'EVIDENCE_UNKNOWN');
    assert.equal(res.admissionCode, 'MODEL_CAPABILITY_INVALID');
  }
});

test('enforces non-estimated AI-credit accounting, $0 hard-stop meters across all 3 meters, and gh-aw caps', () => {
  const base = makeFixture();
  const validBilling = base.billingEntitlement;
  const validAccounting = validBilling.accounting;

  // Missing, stale, negative, non-integer, or estimated accounting -> BUDGET_UNKNOWN / ACCOUNTING_ESTIMATED_OR_MISSING
  for (const badBilling of [
    null,
    undefined,
    {...validBilling, maxQuotaAgeMs: 0},
    {...validBilling, maxQuotaAgeMs: MAX_ALLOWED_QUOTA_AGE_MS + 1},
    {...validBilling, accounting: null},
    {...validBilling, accounting: {...validAccounting, accountingSource: 'gh-aw-fallback'}},
    {...validBilling, accounting: {...validAccounting, isEstimated: true}},
    {...validBilling, accounting: {...validAccounting, observedAtMs: base.nowMs + 1}},
    {...validBilling, accounting: {...validAccounting, observedAtMs: base.nowMs - DEFAULT_MAX_QUOTA_AGE_MS - 1}},
    {...validBilling, maxQuotaAgeMs: 10_000, accounting: {...validAccounting, observedAtMs: base.nowMs - 10_001}},
    {...validBilling, accounting: {...validAccounting, remainingIncludedAiCredits: -1}},
    {...validBilling, accounting: {...validAccounting, remainingIncludedAiCredits: 12.5}},
    {...validBilling, accounting: {...validAccounting, remainingIncludedPremiumRequests: -1}},
    {...validBilling, accounting: {...validAccounting, dailyAiCreditsUsed: -1}},
    {...validBilling, accounting: {...validAccounting, runAiCreditsRequired: 0}},
    {...validBilling, accounting: {...validAccounting, runAiCreditsRequired: 1_000_000_001}},
    {...validBilling, accounting: {...validAccounting, premiumRequestsRequired: -1}},
    {...validBilling, accounting: {...validAccounting, netOfReservationsVerified: 'true'}},
    {...validBilling, accounting: {...validAccounting, dailyUsageIncludesReservations: 'true'}}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({billingEntitlement: badBilling}));
    assert.equal(res.reason, 'BUDGET_UNKNOWN');
    assert.equal(res.admissionCode, 'ACCOUNTING_ESTIMATED_OR_MISSING');
    assertCleanTelemetry(res, 'blocked', 'QUOTA');
  }

  // Custom valid maxQuotaAgeMs admits fresh accounting within window
  const customAgeOk = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {
      ...validBilling,
      maxQuotaAgeMs: 120_000,
      hardStopObservedAtMs: base.nowMs - 90_000,
      accounting: {...validAccounting, observedAtMs: base.nowMs - 90_000}
    }
  }));
  assert.equal(customAgeOk.admitted, true);

  const malformedBilling = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, unknownField: 1}
  }));
  assert.equal(malformedBilling.reason, 'EVIDENCE_UNKNOWN');
  assert.equal(malformedBilling.admissionCode, 'BILLING_CAPABILITY_INVALID');

  for (const flag of ['entitlementVerified', 'includedOnly']) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      billingEntitlement: {...validBilling, [flag]: false}
    }));
    assert.equal(res.reason, 'BUDGET_UNKNOWN');
    assert.equal(res.admissionCode, 'BILLING_ENTITLEMENT_UNVERIFIED');
  }

  for (const badHardStopTs of [-1, base.nowMs + 1, base.nowMs - DEFAULT_MAX_QUOTA_AGE_MS - 1]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      billingEntitlement: {...validBilling, hardStopObservedAtMs: badHardStopTs}
    }));
    assert.equal(res.reason, 'STALE_QUOTA');
    assert.equal(res.admissionCode, 'STALE_HARD_STOP_RECEIPT');
    assertCleanTelemetry(res, 'blocked', 'STALE');
  }

  for (const spend of [1, -1, null, 0.5]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      billingEntitlement: {...validBilling, incrementalBilledUsdCents: spend}
    }));
    assert.equal(res.reason, 'BUDGET_UNKNOWN');
    assert.equal(res.admissionCode, 'INCREMENTAL_SPEND_NONZERO');
  }

  // Every one of the 3 meters must be verified, paidOverageEnabled === false, and overageHardStopUsdCents === 0
  for (const meterName of BILLING_METERS) {
    const overageEnabled = evaluateCloudAgentAdmission(makeFixture({
      billingEntitlement: {...validBilling, meters: makeMeters({[meterName]: {paidOverageEnabled: true}})}
    }));
    assert.equal(overageEnabled.reason, 'BUDGET_UNKNOWN');
    assert.equal(overageEnabled.admissionCode, 'PAID_OVERAGE_NOT_HARD_STOPPED');

    const nonZeroHardStop = evaluateCloudAgentAdmission(makeFixture({
      billingEntitlement: {...validBilling, meters: makeMeters({[meterName]: {overageHardStopUsdCents: 100}})}
    }));
    assert.equal(nonZeroHardStop.reason, 'BUDGET_UNKNOWN');
    assert.equal(nonZeroHardStop.admissionCode, 'PAID_OVERAGE_NOT_HARD_STOPPED');

    for (const unverifiedPatch of [
      {verified: false},
      {paidOverageEnabled: 'false'},
      {overageHardStopUsdCents: '0'}
    ]) {
      const unverified = evaluateCloudAgentAdmission(makeFixture({
        billingEntitlement: {...validBilling, meters: makeMeters({[meterName]: unverifiedPatch})}
      }));
      assert.equal(unverified.reason, 'BUDGET_UNKNOWN');
      assert.equal(unverified.admissionCode, 'HARD_STOP_UNVERIFIED');
    }
  }
  const missingMeter = {...makeMeters()};
  delete missingMeter.cloudSandboxesAndActions;
  const missingMeterRes = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, meters: missingMeter}
  }));
  assert.equal(missingMeterRes.reason, 'BUDGET_UNKNOWN');
  assert.equal(missingMeterRes.admissionCode, 'HARD_STOP_UNVERIFIED');

  // Supplemental gh-aw soft caps + remaining included AI credits / premium requests (single-run and batch)
  for (const badCaps of [
    null,
    {maxAiCredits: 0, maxDailyAiCredits: 100},
    {maxAiCredits: 1_000_000_001, maxDailyAiCredits: 1_000_000_001},
    {maxAiCredits: 100, maxDailyAiCredits: 0},
    {maxAiCredits: 100, maxDailyAiCredits: 1_000_000_001},
    {maxAiCredits: 200, maxDailyAiCredits: 100}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      billingEntitlement: {...validBilling, ghAwCaps: badCaps}
    }));
    assert.equal(res.reason, 'INVALID_POLICY');
    assert.equal(res.admissionCode, 'GH_AW_SOFT_CAPS_INVALID');
    assertCleanTelemetry(res, 'blocked', 'POLICY');
  }

  const runCapExceeded = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, accounting: {...validAccounting, runAiCreditsRequired: 101}}
  }));
  assert.equal(runCapExceeded.reason, 'BUDGET_OR_CONCURRENCY');
  assert.equal(runCapExceeded.admissionCode, 'GH_AW_MAX_AI_CREDITS_EXCEEDED');
  assertCleanTelemetry(runCapExceeded, 'blocked', 'QUOTA');

  const singleDailyExceeded = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, accounting: {...validAccounting, dailyAiCreditsUsed: 490, runAiCreditsRequired: 20}}
  }));
  assert.equal(singleDailyExceeded.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(singleDailyExceeded.admissionCode, 'GH_AW_DAILY_AI_CREDITS_EXCEEDED');

  const batchDailyExceeded = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, accounting: {...validAccounting, dailyAiCreditsUsed: 450, runAiCreditsRequired: 20}}
  }));
  assert.equal(batchDailyExceeded.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(batchDailyExceeded.admissionCode, 'GH_AW_DAILY_AI_CREDITS_EXCEEDED');
  assert.equal(batchDailyExceeded.actualWorkerMax, 4);

  const singleCreditsExhausted = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, accounting: {...validAccounting, remainingIncludedAiCredits: 10, runAiCreditsRequired: 25}}
  }));
  assert.equal(singleCreditsExhausted.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(singleCreditsExhausted.admissionCode, 'INCLUDED_AI_CREDITS_EXHAUSTED');

  const batchCreditsExhausted = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, accounting: {...validAccounting, remainingIncludedAiCredits: 60, runAiCreditsRequired: 25}}
  }));
  assert.equal(batchCreditsExhausted.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(batchCreditsExhausted.admissionCode, 'INCLUDED_AI_CREDITS_EXHAUSTED');

  const singlePremiumExhausted = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, accounting: {...validAccounting, remainingIncludedPremiumRequests: 1, premiumRequestsRequired: 2}}
  }));
  assert.equal(singlePremiumExhausted.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(singlePremiumExhausted.admissionCode, 'INCLUDED_PREMIUM_REQUESTS_EXHAUSTED');

  const batchPremiumExhausted = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {...validBilling, accounting: {...validAccounting, remainingIncludedPremiumRequests: 5, premiumRequestsRequired: 2}}
  }));
  assert.equal(batchPremiumExhausted.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(batchPremiumExhausted.admissionCode, 'INCLUDED_PREMIUM_REQUESTS_EXHAUSTED');

  // Active reservations deduct committed AI credits, daily allowance, and premium requests before admission
  const active60Reservation = {
    ...base.workerPool.reservations[0],
    reservedAiCredits: 60,
    reservedPremiumRequests: 1
  };
  const activeDeductDenied = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {
      ...validBilling,
      accounting: {
        ...validAccounting,
        remainingIncludedAiCredits: 100,
        remainingIncludedPremiumRequests: 10,
        dailyAiCreditsUsed: 0,
        runAiCreditsRequired: 60,
        premiumRequestsRequired: 1
      }
    },
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 1,
      verifiedPriorWorkerTier: 0,
      reservations: [active60Reservation]
    }
  }));
  assert.equal(activeDeductDenied.admitted, false);
  assert.equal(activeDeductDenied.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(activeDeductDenied.admissionCode, 'INCLUDED_AI_CREDITS_EXHAUSTED');
  assertCleanTelemetry(activeDeductDenied, 'blocked', 'QUOTA');

  const activeDailyDenied = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {
      ...validBilling,
      accounting: {
        ...validAccounting,
        remainingIncludedAiCredits: 500,
        dailyAiCreditsUsed: 410,
        runAiCreditsRequired: 40,
        premiumRequestsRequired: 1
      }
    },
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 1,
      verifiedPriorWorkerTier: 0,
      reservations: [active60Reservation]
    }
  }));
  assert.equal(activeDailyDenied.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(activeDailyDenied.admissionCode, 'GH_AW_DAILY_AI_CREDITS_EXCEEDED');

  const activePremDenied = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {
      ...validBilling,
      accounting: {
        ...validAccounting,
        remainingIncludedAiCredits: 500,
        remainingIncludedPremiumRequests: 3,
        runAiCreditsRequired: 10,
        premiumRequestsRequired: 2
      }
    },
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 1,
      verifiedPriorWorkerTier: 0,
      reservations: [{...active60Reservation, reservedPremiumRequests: 2}]
    }
  }));
  assert.equal(activePremDenied.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(activePremDenied.admissionCode, 'INCLUDED_PREMIUM_REQUESTS_EXHAUSTED');

  // Explicit netOfReservationsVerified: true accepts pre-deducted balances without double-subtracting,
  // while still adding active commitments to dailyAiCreditsUsed unless dailyUsageIncludesReservations: true
  const preDeductedDailyBlocked = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {
      ...validBilling,
      accounting: {
        ...validAccounting,
        netOfReservationsVerified: true,
        remainingIncludedAiCredits: 60,
        remainingIncludedPremiumRequests: 2,
        dailyAiCreditsUsed: 410,
        runAiCreditsRequired: 40,
        premiumRequestsRequired: 1
      }
    },
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 1,
      verifiedPriorWorkerTier: 0,
      reservations: [active60Reservation]
    }
  }));
  assert.equal(preDeductedDailyBlocked.admitted, false);
  assert.equal(preDeductedDailyBlocked.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(preDeductedDailyBlocked.admissionCode, 'GH_AW_DAILY_AI_CREDITS_EXCEEDED');
  assertCleanTelemetry(preDeductedDailyBlocked, 'blocked', 'QUOTA');

  const bothPreDeductedOk = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {
      ...validBilling,
      accounting: {
        ...validAccounting,
        netOfReservationsVerified: true,
        dailyUsageIncludesReservations: true,
        remainingIncludedAiCredits: 60,
        remainingIncludedPremiumRequests: 2,
        dailyAiCreditsUsed: 450,
        runAiCreditsRequired: 40,
        premiumRequestsRequired: 2
      }
    },
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 1,
      verifiedPriorWorkerTier: 0,
      reservations: [{
        reservationId: 'res-net-both',
        issue: 101,
        lane: 'lane-a',
        paths: ['tools/engineering-coordinator'],
        leaseGeneration: 1,
        expiresAtMs: base.nowMs + 60_000
      }]
    }
  }));
  assert.equal(bothPreDeductedOk.admitted, true);
  assert.equal(bothPreDeductedOk.accounting.reservedAiCredits, 0);

  const preDeductedOk = evaluateCloudAgentAdmission(makeFixture({
    billingEntitlement: {
      ...validBilling,
      accounting: {
        ...validAccounting,
        netOfReservationsVerified: true,
        remainingIncludedAiCredits: 60,
        remainingIncludedPremiumRequests: 2,
        runAiCreditsRequired: 60,
        premiumRequestsRequired: 2
      }
    },
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 1,
      verifiedPriorWorkerTier: 0,
      reservations: [{
        reservationId: 'res-net-1',
        issue: 101,
        lane: 'lane-a',
        paths: ['tools/engineering-coordinator'],
        leaseGeneration: 1,
        expiresAtMs: base.nowMs + 60_000,
        reservedAiCredits: 60
      }]
    }
  }));
  assert.equal(preDeductedOk.admitted, true);
  assert.equal(preDeductedOk.accounting.reservedAiCredits, 0);

  // Missing, negative, non-integer, or overflowing active commitments fail closed with RESERVATION_COMMITMENTS_UNKNOWN
  const noCommitmentRes = {...base.workerPool.reservations[0]};
  delete noCommitmentRes.reservedAiCredits;
  const noReqRes = {...base.workerPool.reservations[0]};
  delete noReqRes.reservedPremiumRequests;
  for (const [acctOverride, badReservations] of [
    [{}, [noCommitmentRes]],
    [{}, [noReqRes]],
    [{netOfReservationsVerified: true}, [noCommitmentRes]],
    [{}, [{...base.workerPool.reservations[0], reservedAiCredits: -1}]],
    [{}, [{...base.workerPool.reservations[0], reservedPremiumRequests: 1.5}]],
    [{netOfReservationsVerified: true}, [{...base.workerPool.reservations[0], reservedAiCredits: -1}]],
    [{netOfReservationsVerified: true}, [{...base.workerPool.reservations[0], reservedPremiumRequests: -1}]],
    [{netOfReservationsVerified: true}, [
      {...base.workerPool.reservations[0], reservedAiCredits: Number.MAX_SAFE_INTEGER},
      {
        reservationId: 'res-active-2',
        issue: 102,
        pr: 202,
        lane: 'lane-b',
        paths: ['docs'],
        leaseGeneration: 1,
        expiresAtMs: base.nowMs + 60_000,
        reservedAiCredits: Number.MAX_SAFE_INTEGER
      }
    ]],
    [{}, [
      {...base.workerPool.reservations[0], reservedAiCredits: Number.MAX_SAFE_INTEGER, reservedPremiumRequests: 1},
      {
        reservationId: 'res-active-2',
        issue: 102,
        pr: 202,
        lane: 'lane-b',
        paths: ['docs'],
        leaseGeneration: 1,
        expiresAtMs: base.nowMs + 60_000,
        reservedAiCredits: Number.MAX_SAFE_INTEGER,
        reservedPremiumRequests: 1
      }
    ]],
    [{}, [
      {...base.workerPool.reservations[0], reservedAiCredits: 1, reservedPremiumRequests: Number.MAX_SAFE_INTEGER},
      {
        reservationId: 'res-active-2',
        issue: 102,
        pr: 202,
        lane: 'lane-b',
        paths: ['docs'],
        leaseGeneration: 1,
        expiresAtMs: base.nowMs + 60_000,
        reservedAiCredits: 1,
        reservedPremiumRequests: Number.MAX_SAFE_INTEGER
      }
    ]]
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      billingEntitlement: {...validBilling, accounting: {...validAccounting, ...acctOverride}},
      workerPool: {...base.workerPool, reservations: badReservations}
    }));
    assert.equal(res.reason, 'BUDGET_UNKNOWN');
    assert.equal(res.admissionCode, 'RESERVATION_COMMITMENTS_UNKNOWN');
    assertCleanTelemetry(res, 'blocked', 'QUOTA');
  }

  // Expired reservation with malformed commitment values fails closed as invalid reservation
  for (const badExpired of [
    {...base.workerPool.reservations[1], reservedAiCredits: -1},
    {...base.workerPool.reservations[1], reservedPremiumRequests: -1}
  ]) {
    const badExpiredCommitment = evaluateCloudAgentAdmission(makeFixture({
      workerPool: {...base.workerPool, reservations: [badExpired]}
    }));
    assert.equal(badExpiredCommitment.reason, 'WORK_RESERVATION_UNKNOWN');
    assert.equal(badExpiredCommitment.admissionCode, 'WORKER_POOL_OR_RESERVATIONS_INVALID');
  }
});

test('enforces 1->12 worker ladder, fenced reservation deduplication, CAS generation fencing, and shortfall reporting', () => {
  const base = makeFixture();
  const {nowMs} = base;

  // Step through every valid ladder tier 1 -> 2 -> 4 -> 8 -> 10 -> 12
  for (let i = 0; i < WORKER_LADDER.length; i++) {
    const tier = WORKER_LADDER[i];
    const prior = i === 0 ? 0 : WORKER_LADDER[i - 1];
    for (const verifiedPriorWorkerTier of [prior, tier]) {
      const res = evaluateCloudAgentAdmission(makeFixture({
        workerPool: {
          requestedWorkers: tier,
          verifiedPriorWorkerTier,
          repoConcurrencyCap: tier,
          verifiedWorkerCeiling: tier,
          remainingIncludedSlots: tier,
          reservations: []
        }
      }));
      assert.equal(res.admitted, true);
      assert.equal(res.actualWorkerMax, tier);
      assert.equal(res.workerShortfallFrom12, Math.max(0, 12 - tier));
    }
  }

  for (const invalidTier of [0, 3, 5, 6, 7, 9, 11, 16]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      workerPool: {...base.workerPool, requestedWorkers: invalidTier}
    }));
    assert.equal(res.reason, 'POLICY_UNKNOWN');
    assert.equal(res.admissionCode, 'WORKER_LADDER_INVALID_TIER');
  }

  const skippedStep = evaluateCloudAgentAdmission(makeFixture({
    workerPool: {...base.workerPool, requestedWorkers: 4, verifiedPriorWorkerTier: 1}
  }));
  assert.equal(skippedStep.reason, 'POLICY_UNKNOWN');
  assert.equal(skippedStep.admissionCode, 'WORKER_LADDER_STEP_SKIPPED');

  const slotsExhausted = evaluateCloudAgentAdmission(makeFixture({
    workerPool: {...base.workerPool, remainingIncludedSlots: 1}
  }));
  assert.equal(slotsExhausted.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(slotsExhausted.admissionCode, 'WORKER_SLOTS_EXHAUSTED');
  assert.equal(slotsExhausted.actualWorkerMax, 0);
  assert.equal(slotsExhausted.workerShortfallFrom12, 12);

  const exceedsCeiling = evaluateCloudAgentAdmission(makeFixture({
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 8,
      verifiedPriorWorkerTier: 4,
      repoConcurrencyCap: 6,
      verifiedWorkerCeiling: 6,
      remainingIncludedSlots: 12,
      reservations: []
    }
  }));
  assert.equal(exceedsCeiling.reason, 'CAPACITY_UNVERIFIED');
  assert.equal(exceedsCeiling.admissionCode, 'WORKER_LADDER_EXCEEDS_VERIFIED_CEILING');
  assert.equal(exceedsCeiling.actualWorkerMax, 4);
  assert.equal(exceedsCeiling.workerShortfallFrom12, 8);

  const exceedsNetLadder = evaluateCloudAgentAdmission(makeFixture({
    workerPool: {
      ...base.workerPool,
      requestedWorkers: 4,
      verifiedPriorWorkerTier: 2,
      repoConcurrencyCap: 8,
      verifiedWorkerCeiling: 8,
      remainingIncludedSlots: 3,
      reservations: []
    }
  }));
  assert.equal(exceedsNetLadder.reason, 'CAPACITY_EXHAUSTED');
  assert.equal(exceedsNetLadder.admissionCode, 'WORKER_LADDER_CAPACITY_EXCEEDED');
  assert.equal(exceedsNetLadder.actualWorkerMax, 2);
  assert.equal(exceedsNetLadder.workerShortfallFrom12, 10);

  // Stale CAS leaseGeneration <= expired reservation's generation fails closed
  const staleFence = evaluateCloudAgentAdmission(makeFixture({
    candidate: {...base.candidate, leaseGeneration: 2}
  }));
  assert.equal(staleFence.reason, 'STALE_CHECKPOINT');
  assert.equal(staleFence.admissionCode, 'STALE_FENCED_GENERATION');
  assertCleanTelemetry(staleFence, 'blocked', 'LEASE');

  // Duplicate issue, PR, lane, overlapping paths, and internal active reservation conflicts -> LANE_OR_PATH_RESERVED
  for (const [candidatePatch, expectedCode] of [
    [{issue: 101}, 'DUPLICATE_ISSUE_RESERVATION'],
    [{pr: 201}, 'DUPLICATE_PR_RESERVATION'],
    [{lane: 'lane-a'}, 'DUPLICATE_LANE_RESERVATION'],
    [{paths: ['tools/engineering-coordinator/planner.mjs']}, 'OVERLAPPING_PATH_RESERVATION'],
    [{paths: ['tools']}, 'OVERLAPPING_PATH_RESERVATION']
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      candidate: {...base.candidate, ...candidatePatch}
    }));
    assert.equal(res.reason, 'LANE_OR_PATH_RESERVED');
    assert.equal(res.admissionCode, expectedCode);
    assert.equal(res.actualWorkerMax, 4);
    assert.equal(res.workerShortfallFrom12, 8);
    assertCleanTelemetry(res, 'blocked', 'LEASE');
  }

  for (const conflictingSecond of [
    {reservationId: 'res-2', issue: 101, lane: 'lane-b', paths: ['docs'], leaseGeneration: 1, expiresAtMs: nowMs + 10_000},
    {reservationId: 'res-2', issue: 102, pr: 201, lane: 'lane-b', paths: ['docs'], leaseGeneration: 1, expiresAtMs: nowMs + 10_000},
    {reservationId: 'res-2', issue: 102, lane: 'lane-a', paths: ['docs'], leaseGeneration: 1, expiresAtMs: nowMs + 10_000},
    {reservationId: 'res-2', issue: 102, lane: 'lane-b', paths: ['tools/engineering-coordinator/retry.mjs'], leaseGeneration: 1, expiresAtMs: nowMs + 10_000}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      workerPool: {
        ...base.workerPool,
        reservations: [base.workerPool.reservations[0], conflictingSecond]
      }
    }));
    assert.equal(res.reason, 'LANE_OR_PATH_RESERVED');
    assert.equal(res.admissionCode, 'ACTIVE_RESERVATION_CONFLICT');
  }

  // Candidate lease TTL & malformed candidate/pool/reservation validation
  for (const badLeaseMs of [nowMs, nowMs - 1, nowMs + MAX_LEASE_TTL_MS + 1]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      candidate: {...base.candidate, leaseExpiresAtMs: badLeaseMs}
    }));
    assert.equal(res.reason, 'LEASE_OR_CLOCK_UNKNOWN');
    assert.equal(res.admissionCode, 'CANDIDATE_LEASE_EXPIRED_OR_UNBOUNDED');
    assertCleanTelemetry(res, 'blocked', 'LEASE');
  }

  for (const badCandidate of [
    null,
    {...base.candidate, issue: 0},
    {...base.candidate, pr: 0},
    {...base.candidate, lane: 'BAD LANE'},
    {...base.candidate, paths: []},
    {...base.candidate, paths: ['../escape']},
    {...base.candidate, paths: ['/abs/path']},
    {...base.candidate, paths: ['a\\b']},
    {...base.candidate, paths: ['a//b']},
    {...base.candidate, paths: ['src/a', 'src/a']},
    {...base.candidate, leaseGeneration: 0},
    {...base.candidate, leaseExpiresAtMs: 0}
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({candidate: badCandidate}));
    assert.equal(res.reason, 'INVALID_CANDIDATE');
    assert.equal(res.admissionCode, 'CANDIDATE_INVALID');
    assertCleanTelemetry(res, 'blocked', 'INVALID_EVIDENCE');
  }

  for (const badPool of [
    null,
    {...base.workerPool, requestedWorkers: 1.5},
    {...base.workerPool, verifiedPriorWorkerTier: -1},
    {...base.workerPool, repoConcurrencyCap: 0},
    {...base.workerPool, repoConcurrencyCap: 1001},
    {...base.workerPool, verifiedWorkerCeiling: 0},
    {...base.workerPool, verifiedWorkerCeiling: 1001},
    {...base.workerPool, remainingIncludedSlots: -1},
    {...base.workerPool, remainingIncludedSlots: 1001},
    {...base.workerPool, reservations: 'not-array'},
    {
      ...base.workerPool,
      reservations: [
        base.workerPool.reservations[0],
        {...base.workerPool.reservations[0], issue: 105, lane: 'other', paths: ['docs']}
      ]
    },
    {
      ...base.workerPool,
      reservations: [{...base.workerPool.reservations[0], reservationId: 'bad id!'}]
    },
    {
      ...base.workerPool,
      reservations: [{...base.workerPool.reservations[0], expiresAtMs: -1}]
    }
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({workerPool: badPool}));
    assert.equal(res.reason, 'WORK_RESERVATION_UNKNOWN');
    assert.equal(res.admissionCode, 'WORKER_POOL_OR_RESERVATIONS_INVALID');
    assertCleanTelemetry(res, 'blocked', 'LEASE');
  }
});

test('rejects proxies (including revoked proxies), getters, non-enumerable properties, and custom prototypes without executing user code', () => {
  let trapCalls = 0;
  const poison = () => {
    trapCalls++;
    throw new Error('unexpected trap or getter execution');
  };

  const revokedObj = Proxy.revocable(makeFixture(), {get: poison, getPrototypeOf: poison});
  revokedObj.revoke();
  const revokedArr = Proxy.revocable(['gpt-5.4'], {get: poison, getPrototypeOf: poison});
  revokedArr.revoke();

  const getterTop = makeFixture();
  Object.defineProperty(getterTop, 'stop', {enumerable: true, get: poison});

  const nonEnumTop = makeFixture();
  Object.defineProperty(nonEnumTop, 'stop', {enumerable: false, value: false});

  const symbolTop = {...makeFixture(), [Symbol('secret')]: 1};
  const oversizedKeys = Object.fromEntries(Array.from({length: 65}, (_, i) => [`k${i}`, i]));

  const sparseAllowlist = new Array(2);
  sparseAllowlist[0] = 'gpt-5.4';

  const nonEnumArrayItem = ['gpt-5.4'];
  Object.defineProperty(nonEnumArrayItem, 0, {enumerable: false, value: 'gpt-5.4'});

  const extraPropArray = ['gpt-5.4'];
  extraPropArray.extra = 'bad';

  for (const badTop of [
    null,
    undefined,
    [],
    'string',
    Object.create(makeFixture()),
    new Proxy(makeFixture(), {get: poison, getOwnPropertyDescriptor: poison, ownKeys: poison}),
    revokedObj.proxy,
    getterTop,
    nonEnumTop,
    symbolTop,
    oversizedKeys,
    {...makeFixture(), stop: 'false'}
  ]) {
    const res = evaluateCloudAgentAdmission(badTop);
    assert.equal(res.admitted, false);
    assert.equal(res.reason, 'EVIDENCE_UNKNOWN');
    assert.equal(res.admissionCode, 'ADMISSION_INPUT_INVALID');
  }

  for (const badAllowlist of [
    revokedArr.proxy,
    new Proxy(['gpt-5.4'], {get: poison, ownKeys: poison}),
    Object.setPrototypeOf(['gpt-5.4'], Object.create(Array.prototype)),
    sparseAllowlist,
    nonEnumArrayItem,
    extraPropArray,
    Array.from({length: 65}, (_, i) => `model-${i}`)
  ]) {
    const res = evaluateCloudAgentAdmission(makeFixture({
      model: {id: 'gpt-5.4', allowlist: badAllowlist, verifiedAvailable: true}
    }));
    assert.equal(res.admitted, false);
    assert.equal(res.reason, 'EVIDENCE_UNKNOWN');
  }

  assert.equal(trapCalls, 0);
});

test('enforces official GitHub Copilot Cloud Agent setup schema on .github/workflows/copilot-setup-steps.yml', () => {
  const workflowUrl = new URL('../../.github/workflows/copilot-setup-steps.yml', import.meta.url);
  const raw = readFileSync(workflowUrl, 'utf8');
  const lines = raw.split(/\r?\n/);

  const collectKeysAtIndent = (indent, startIdx = 0, endIdx = lines.length) => {
    const prefix = ' '.repeat(indent);
    const keyRe = new RegExp(`^${prefix}([a-z0-9_-]+):(?:\\s|$)`);
    const deeperOrEqualStopRe = indent > 0 ? new RegExp(`^ {0,${indent - 1}}[a-z0-9_-]+:`) : null;
    const keys = [];
    for (let i = startIdx; i < endIdx; i++) {
      const line = lines[i];
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      if (deeperOrEqualStopRe && deeperOrEqualStopRe.test(line)) break;
      const m = keyRe.exec(line);
      if (m) keys.push({key: m[1], index: i});
    }
    return keys;
  };

  assert.match(raw, /^name:\s*"Copilot Setup Steps"\r?$/m);
  assert.equal(/\b(?:py(?:thon3?)?|pip3?|pytest)\b/i.test(raw), false);
  assert.equal(/secrets\./i.test(raw), false);

  const topKeys = collectKeysAtIndent(0);
  assert.deepEqual(topKeys.map((entry) => entry.key), ['name', 'on', 'permissions', 'jobs']);

  const onIdx = topKeys.find((entry) => entry.key === 'on').index;
  const permsIdx = topKeys.find((entry) => entry.key === 'permissions').index;
  const jobsIdx = topKeys.find((entry) => entry.key === 'jobs').index;

  const onTriggers = collectKeysAtIndent(2, onIdx + 1, permsIdx);
  assert.deepEqual(onTriggers.map((entry) => entry.key), ['workflow_dispatch', 'push', 'pull_request']);

  const onBlock = lines.slice(onIdx + 1, permsIdx).join('\n');
  const pathMatches = [...onBlock.matchAll(/^\s*-\s*'?([^'\r\n]+)'?\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(pathMatches, [
    '.github/workflows/copilot-setup-steps.yml',
    '.github/workflows/copilot-setup-steps.yml'
  ]);

  const topPerms = collectKeysAtIndent(2, permsIdx + 1, jobsIdx);
  assert.deepEqual(topPerms.map((entry) => entry.key), ['contents']);
  assert.match(lines.slice(permsIdx + 1, jobsIdx).join('\n'), /^\s{2}contents:\s*read\s*$/m);

  const jobKeys = collectKeysAtIndent(2, jobsIdx + 1);
  assert.deepEqual(jobKeys.map((entry) => entry.key), ['copilot-setup-steps']);

  const jobHeaderIdx = jobKeys[0].index;
  const jobSettings = collectKeysAtIndent(4, jobHeaderIdx + 1);
  const allowedCopilotSetupJobKeys = new Set([
    'runs-on',
    'timeout-minutes',
    'permissions',
    'steps',
    'services',
    'snapshot'
  ]);
  for (const {key} of jobSettings) {
    assert.equal(allowedCopilotSetupJobKeys.has(key), true, `disallowed copilot-setup-steps job key: ${key}`);
  }
  assert.deepEqual(jobSettings.map((entry) => entry.key), [
    'runs-on',
    'timeout-minutes',
    'permissions',
    'steps'
  ]);

  const stepsIdx = jobSettings.find((entry) => entry.key === 'steps').index;
  const jobMetaBlock = lines.slice(jobHeaderIdx + 1, stepsIdx).join('\n');
  assert.match(jobMetaBlock, /^\s{4}runs-on:\s*ubuntu-latest\s*$/m);
  assert.match(jobMetaBlock, /^\s{4}timeout-minutes:\s*15\s*$/m);
  assert.match(jobMetaBlock, /^\s{4}permissions:\r?\n\s{6}contents:\s*read\s*$/m);

  const usesMatches = [...raw.matchAll(/^\s*uses:\s*(.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(usesMatches, [
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
    'actions/setup-dotnet@0f4a354dd5547a28c70b7853dbd95d5b67886e73 # v6.1.0'
  ]);

  assert.match(raw, /persist-credentials:\s*false/);
  assert.match(raw, /node-version:\s*'26\.13\.1'/);
  assert.match(raw, /package-manager-cache:\s*false/);
  assert.match(raw, /dotnet-version:\s*'10\.0\.404'/);
  assert.match(raw, /cache:\s*false/);
  assert.match(raw, /'DOTNET_CLI_TELEMETRY_OPTOUT=1'/);
  assert.match(raw, />>\s*"\$GITHUB_ENV"/);
  assert.match(raw, /test "\$\{DOTNET_CLI_TELEMETRY_OPTOUT:-\}" = "1"/);
  assert.match(raw, /test "\$\(node --version\)" = "v26\.13\.1"/);
  assert.match(raw, /test "\$\(dotnet --version\)" = "10\.0\.404"/);
  assert.match(raw, /^\s*npm ci --ignore-scripts\s*$/m);
  assert.match(
    raw,
    /^\s*dotnet restore tests\/SoftwareFactory\.Agents\.Tests\/SoftwareFactory\.Agents\.Tests\.csproj --source https:\/\/api\.nuget\.org\/v3\/index\.json\s*$/m
  );
});

test('validates M01.08 live native Cloud Agent acceptance evidence and pilot documentation alignment', () => {
  const evidenceUrl = new URL('../../docs/evidence/m01-08-cloud-agent-acceptance.json', import.meta.url);
  const workflowUrl = new URL('../../.github/workflows/copilot-setup-steps.yml', import.meta.url);
  const pilotDocUrl = new URL('../../docs/github-hosted-copilot-pilot.md', import.meta.url);

  const evidence = JSON.parse(readFileSync(evidenceUrl, 'utf8'));
  const workflowRaw = readFileSync(workflowUrl, 'utf8');
  const pilotDoc = readFileSync(pilotDocUrl, 'utf8');

  assert.equal(evidence.schemaVersion, 1);
  assert.equal(evidence.evidenceId, 'm01-08-cloud-agent-acceptance');
  assert.equal(evidence.milestone, 'M01.08');
  assert.equal(evidence.issue, 10);
  assert.equal(evidence.repository, 'Jamula/SoftwareFactory');
  assert.equal(evidence.repositoryId, 1471342715);
  assert.equal(evidence.repositoryVisibility, 'public');
  assert.equal(evidence.shadow, true);
  assert.equal(evidence.liveActivation, false);
  assert.equal(evidence.m01ExitAccepted, false);

  assert.equal(evidence.billingGuardrails.prerequisiteIssue, 105);
  assert.equal(evidence.billingGuardrails.prerequisiteState, 'CLOSED');
  assert.equal(evidence.billingGuardrails.aiCreditUnitUsdCents, AI_CREDIT_USD_CENTS);
  assert.equal(evidence.billingGuardrails.incrementalBilledUsdCents, 0);
  assert.equal(evidence.billingGuardrails.personalPatInActionsSecrets, false);
  assert.equal(evidence.billingGuardrails.customPilotEnvironmentAbsent, true);
  for (const meter of BILLING_METERS) {
    assert.deepEqual(evidence.billingGuardrails.meters[meter], {
      verified: true,
      overageLimitUsdCents: 0,
      overageAllowed: false
    });
  }

  assert.deepEqual(evidence.cloudAgentIdentity, {
    harness: 'copilot-cloud-agent',
    runner: 'github-hosted',
    nodeId: 'BOT_kgDOC9w8XQ',
    databaseId: 198982749,
    login: 'Copilot',
    botHandle: 'copilot-swe-agent[bot]',
    agentSlug: 'copilot-swe-agent',
    coAuthorTrailer: 'Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>',
    laptopOrChatDependency: false
  });

  assert.equal(evidence.setupWorkflowRemediation.workflowPath, '.github/workflows/copilot-setup-steps.yml');
  assert.equal(evidence.setupWorkflowRemediation.workflowName, 'Copilot Setup Steps');
  assert.equal(evidence.setupWorkflowRemediation.jobName, 'copilot-setup-steps');
  assert.equal(evidence.setupWorkflowRemediation.runsOn, 'ubuntu-latest');
  assert.equal(evidence.setupWorkflowRemediation.timeoutMinutes, 15);
  assert.equal(evidence.setupWorkflowRemediation.persistCredentials, false);
  assert.equal(evidence.setupWorkflowRemediation.nodeVersion, '26.13.1');
  assert.equal(evidence.setupWorkflowRemediation.dotnetVersion, '10.0.404');
  assert.equal(evidence.setupWorkflowRemediation.dotnetTelemetryOptOutPersistedToGithubEnv, true);
  assert.deepEqual(evidence.setupWorkflowRemediation.copilotEnvironmentVariablesRequired, [
    'DOTNET_CLI_TELEMETRY_OPTOUT=1'
  ]);
  assert.equal(workflowRaw.includes(evidence.setupWorkflowRemediation.pinnedActions.checkout), true);
  assert.equal(evidence.setupWorkflowRemediation.pinnedActions.setupNode, 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1');
  assert.equal(workflowRaw.includes(evidence.setupWorkflowRemediation.pinnedActions.setupDotnet), true);
  assert.equal(workflowRaw.includes(evidence.setupWorkflowRemediation.lockedInstallCommand), true);
  assert.equal(workflowRaw.includes(evidence.setupWorkflowRemediation.dotnetRestoreCommand), true);

  const computePeakConcurrentRuns = (runs) => {
    const events = [];
    for (const run of runs) {
      const startMs = Date.parse(run.startedAtUtc);
      const endMs = Date.parse(run.completedAtUtc);
      assert.equal(Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs, true);
      events.push({timeMs: startMs, delta: 1});
      events.push({timeMs: endMs, delta: -1});
    }
    events.sort((a, b) => a.timeMs - b.timeMs || a.delta - b.delta);
    let active = 0;
    let peak = 0;
    for (const event of events) {
      active += event.delta;
      if (active > peak) peak = active;
    }
    return peak;
  };

  const observedPeakWorkers = computePeakConcurrentRuns(evidence.verifiedRuns);
  assert.equal(observedPeakWorkers, 1);
  assert.deepEqual(evidence.workerScalingObservation.ladder, [...WORKER_LADDER]);
  assert.equal(evidence.workerScalingObservation.actualWorkerMax, observedPeakWorkers);
  assert.equal(
    evidence.workerScalingObservation.workerShortfallFrom12,
    Math.max(0, WORKER_GOAL_MAX - observedPeakWorkers)
  );
  assert.equal(evidence.workerScalingObservation.workerShortfallFrom12, 11);

  const admissionReplay = evaluateCloudAgentAdmission(makeFixture({
    repositoryId: evidence.repositoryId,
    approvedRepositoryId: evidence.repositoryId,
    repositoryVisibility: evidence.repositoryVisibility,
    personalPatInActionsSecrets: evidence.billingGuardrails.personalPatInActionsSecrets,
    harness: {
      kind: evidence.cloudAgentIdentity.harness,
      verified: true,
      agentLogin: evidence.cloudAgentIdentity.botHandle
    },
    runner: {
      kind: evidence.cloudAgentIdentity.runner,
      verified: true,
      ephemeral: true,
      isolated: true
    },
    workerPool: {
      requestedWorkers: observedPeakWorkers,
      verifiedPriorWorkerTier: 0,
      repoConcurrencyCap: 1,
      verifiedWorkerCeiling: 1,
      remainingIncludedSlots: 1,
      reservations: []
    }
  }));
  assert.equal(admissionReplay.admitted, true);
  assert.equal(admissionReplay.actualWorkerMax, 1);
  assert.equal(admissionReplay.workerShortfallFrom12, 11);

  assert.equal(evidence.verifiedRuns.length, 2);
  const [run181, run183] = evidence.verifiedRuns;

  assert.equal(run181.issueNumber, 180);
  assert.equal(run181.pullRequestNumber, 181);
  assert.equal(run181.workflowRunId, 46129479064);
  assert.equal(run181.headSha, '5bebc915d285cde66950b18a539a2b0aad899105');
  assert.equal(run181.actorNodeId, 'BOT_kgDOC9w8XQ');
  assert.equal(run181.actorAgent, 'copilot-swe-agent');
  assert.equal(run181.changedFileCount, 0);
  assert.equal(run181.unauthorizedWrites, 0);
  assert.equal(run181.incrementalBilledUsdCents, 0);

  assert.equal(run183.issueNumber, 182);
  assert.equal(run183.pullRequestNumber, 183);
  assert.equal(run183.workflowRunId, 46129821572);
  assert.equal(run183.headSha, '681b943681e58395dc3bafe944a612ccf738afa4');
  assert.equal(run183.actorNodeId, 'BOT_kgDOC9w8XQ');
  assert.equal(run183.actorAgent, 'copilot-swe-agent');
  assert.equal(run183.changedFileCount, 6);
  assert.deepEqual(run183.changedFiles, [
    '.vscode/mcp.json',
    'bin/softwarefactory-mcp.mjs',
    'docs/MCP-MULTI-AGENT-CONNECTOR.md',
    'package.json',
    'tests/engineering-factory/mcp-agent-connector.test.mjs',
    'tools/engineering-factory/mcp-agent-connector.mjs'
  ]);
  assert.equal(run183.unauthorizedWrites, 0);
  assert.equal(run183.incrementalBilledUsdCents, 0);

  for (const expectedDocToken of [
    '.github/workflows/copilot-setup-steps.yml',
    'docs/evidence/m01-08-cloud-agent-acceptance.json',
    'BOT_kgDOC9w8XQ',
    'copilot-swe-agent',
    '#180',
    '#181',
    '46129479064',
    '#182',
    '#183',
    '681b943681e58395dc3bafe944a612ccf738afa4'
  ]) {
    assert.equal(pilotDoc.includes(expectedDocToken), true, `pilot doc missing ${expectedDocToken}`);
  }
});

test('enforces universal GitHub-native claim lock, repo-scoped billing/worker ownership, and pre-go onboarding consent (#194)', () => {
  assert.deepEqual(ACTIVE_ISSUE_CLAIM_LABELS, ['in-progress', 'claimed', 'agent-working']);
  assert.equal(PRIMARY_ISSUE_CLAIM_LABEL, 'in-progress');
  assert.equal(AUTHORIZED_CLAIM_BOT_LOGIN, 'copilot-swe-agent[bot]');
  assert.equal(typeof buildIssueClaimStampPayload, 'function');
  assert.equal(typeof evaluateUniversalIssueClaim, 'function');

  const spellbookRepoId = 3030;
  const nowMs = 1_764_200_000_000;
  const spellbookConsent = {
    repository: 'Jamula/Spellbook',
    repositoryId: spellbookRepoId,
    stage: 'STAGE_2_AUTONOMOUS_ACCEPTED',
    userGoApproved: true,
    approvedBy: 'cyrusjamula',
    approvedAtMs: nowMs - 10_000,
    milestonesReviewed: true,
    sharedWorkflowAvailable: true,
    approvedIssues: [7, 11]
  };
  const validIssueReadiness7 = {
    number: 7,
    repositoryId: spellbookRepoId,
    repository_url: 'https://api.github.com/repos/Jamula/Spellbook',
    state: 'open',
    title: '[M03.02 P0] Onboard Spellbook',
    milestone: {number: 3, title: 'M03 - Consumer 1 Spellbook', state: 'open'},
    body: [
      '## Entry Criteria',
      '- [x] Stage 0 discovery completed.',
      '## Exit Criteria',
      '- [ ] Admission & coverage tests green.',
      '## What Success Looks Like',
      '- 100% of Spellbook autonomous runs enforce $0 spend.'
    ].join('\n')
  };
  const makeSpellbookFixture = (overrides = {}) => {
    const defaultPool = makeFixture().workerPool;
    const scopedPool = {
      ...defaultPool,
      reservations: defaultPool.reservations.map(r => ({...r, repositoryId: spellbookRepoId}))
    };
    const base = makeFixture({
      repository: 'Jamula/Spellbook',
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      repositoryVisibility: 'private',
      onboardingConsent: spellbookConsent,
      workerPool: scopedPool,
      workQueueLeases: [],
      candidate: {
        issue: 7,
        pr: null,
        lane: 'admission',
        paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        leaseGeneration: 3,
        leaseExpiresAtMs: nowMs + 300_000,
        githubIssue: {
          number: 7,
          state: 'open',
          assignees: [],
          labels: ['P0'],
          openLinkedPullRequests: []
        },
        issueReadiness: validIssueReadiness7
      },
      ...overrides
    });
    base.billingEntitlement = {
      ...base.billingEntitlement,
      attributedRepositoryId: spellbookRepoId,
      ...(overrides.billingEntitlement ?? {})
    };
    return base;
  };

  // Strict evaluateAutonomousCloudAgentAdmission requires consent, billing attribution, reservation repositoryId, githubIssue, and workQueueLeases
  assert.equal(evaluateAutonomousCloudAgentAdmission(null).admissionCode, 'ADMISSION_INPUT_INVALID');
  assert.equal(
    evaluateCloudAgentAdmission({...makeFixture(), enforceUniversalClaim: 'yes'}).admissionCode,
    'ADMISSION_INPUT_INVALID'
  );
  assert.equal(
    evaluateAutonomousCloudAgentAdmission(makeFixture()).admissionCode,
    'BILLING_REPO_ATTRIBUTION_MISSING'
  );
  const withBillingAttr = makeFixture({
    billingEntitlement: {...makeFixture().billingEntitlement, attributedRepositoryId: 1471342715}
  });
  assert.equal(
    evaluateAutonomousCloudAgentAdmission(withBillingAttr).admissionCode,
    'PRE_GO_ONBOARDING_CONSENT_REQUIRED'
  );
  const missingResRepo = makeSpellbookFixture({workerPool: makeFixture().workerPool});
  assert.equal(
    evaluateAutonomousCloudAgentAdmission(missingResRepo).admissionCode,
    'RESERVATION_REPO_ATTRIBUTION_MISSING'
  );
  const missingLeases = makeSpellbookFixture();
  delete missingLeases.workQueueLeases;
  assert.equal(
    evaluateAutonomousCloudAgentAdmission(missingLeases).admissionCode,
    'WORK_QUEUE_LEASES_REQUIRED'
  );
  // evaluateCloudAgentAdmission ALSO requires workQueueLeases whenever universal claim inputs (githubIssue / onboardingConsent) are present!
  assert.equal(
    evaluateCloudAgentAdmission(missingLeases).admissionCode,
    'WORK_QUEUE_LEASES_REQUIRED'
  );
  const missingIssueSnap = makeSpellbookFixture({
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000
    }
  });
  assert.equal(
    evaluateAutonomousCloudAgentAdmission(missingIssueSnap).admissionCode,
    'ISSUE_CLAIM_SNAPSHOT_REQUIRED'
  );

  // Independent consumer repo admits via evaluateAutonomousCloudAgentAdmission with complete repo-scoped bundle
  // and rejects active CAS leases that are missing from workerPool.reservations (preventing concurrency/budget bypass)
  const unrepresentedCasLease = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      requestedWorkers: 1,
      verifiedPriorWorkerTier: 0,
      repoConcurrencyCap: 1,
      verifiedWorkerCeiling: 1,
      remainingIncludedSlots: 1,
      reservations: []
    },
    workQueueLeases: [
      {
        workId: '3030:pr:90:a',
        targetType: 'pull_request',
        repositoryId: spellbookRepoId,
        issueNumber: null,
        pullNumber: 90,
        lane: 'docs-lane',
        ownedPaths: ['docs/readme.md'],
        status: 'leased',
        generation: 1,
        leaseExpiresAtMs: nowMs + 60_000,
        executionDeadlineMs: nowMs + 120_000,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]'
      }
    ]
  }));
  assert.equal(unrepresentedCasLease.admitted, false);
  assert.equal(unrepresentedCasLease.admissionCode, 'UNRECONCILED_ACTIVE_WORK_QUEUE_LEASE');
  assertCleanTelemetry(unrepresentedCasLease, 'blocked', 'LEASE');

  const cleanConsumerRes = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        ...makeFixture().workerPool.reservations.map(r => ({...r, repositoryId: spellbookRepoId})),
        {
          reservationId: 'res-active-pr-90',
          repositoryId: spellbookRepoId,
          issue: 90,
          pr: 90,
          lane: 'docs-lane',
          paths: ['docs/readme.md'],
          leaseGeneration: 1,
          expiresAtMs: nowMs + 60_000,
          reservedAiCredits: 25,
          reservedPremiumRequests: 2
        }
      ]
    },
    workQueueLeases: [
      {
        workId: '3030:pr:90:a',
        targetType: 'pull_request',
        repositoryId: spellbookRepoId,
        issueNumber: null,
        pullNumber: 90,
        lane: 'docs-lane',
        ownedPaths: ['docs/readme.md'],
        status: 'leased',
        generation: 1,
        leaseExpiresAtMs: nowMs + 60_000,
        executionDeadlineMs: nowMs + 120_000,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]'
      }
    ]
  }));
  assert.equal(cleanConsumerRes.admitted, true);
  assert.equal(cleanConsumerRes.repositoryId, spellbookRepoId);
  assert.equal(cleanConsumerRes.workers.activeReservations, 2);
  assertCleanTelemetry(cleanConsumerRes, 'eligible', 'NONE');

  // Two active PR CAS leases with distinct workIds cannot share one active pool reservation (strict 1-to-1 consumption)
  const twoPrLeasesOneSlot = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        ...makeFixture().workerPool.reservations.map(r => ({...r, repositoryId: spellbookRepoId})),
        {
          reservationId: 'res-active-pr-90',
          repositoryId: spellbookRepoId,
          issue: 90,
          pr: 90,
          lane: 'docs-lane',
          paths: ['docs/readme.md'],
          leaseGeneration: 1,
          expiresAtMs: nowMs + 60_000,
          reservedAiCredits: 25,
          reservedPremiumRequests: 2
        }
      ]
    },
    workQueueLeases: [
      {
        workId: '3030:pr:90:a',
        targetType: 'pull_request',
        repositoryId: spellbookRepoId,
        issueNumber: null,
        pullNumber: 90,
        lane: 'docs-lane',
        ownedPaths: ['docs/readme.md'],
        status: 'leased',
        generation: 1,
        leaseExpiresAtMs: nowMs + 60_000,
        executionDeadlineMs: nowMs + 120_000,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]'
      },
      {
        workId: '3030:pr:90:b',
        targetType: 'pull_request',
        repositoryId: spellbookRepoId,
        issueNumber: null,
        pullNumber: 90,
        lane: 'docs-lane',
        ownedPaths: ['docs/readme.md'],
        status: 'leased',
        generation: 1,
        leaseExpiresAtMs: nowMs + 60_000,
        executionDeadlineMs: nowMs + 120_000,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]'
      }
    ]
  }));
  assert.equal(twoPrLeasesOneSlot.admissionCode, 'UNRECONCILED_ACTIVE_WORK_QUEUE_LEASE');
  assertCleanTelemetry(twoPrLeasesOneSlot, 'blocked', 'LEASE');

  // Superseded external expiredBotLease (gen 2 cloud-agent vs persisted gen 10 cloud-automation) fails closed as STALE_FENCED_GENERATION
  const supersededExternal = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workQueueLeases: [
      {
        workId: '3030:issue:7',
        targetType: 'issue',
        repositoryId: spellbookRepoId,
        issueNumber: 7,
        pullNumber: null,
        lane: 'admission',
        ownedPaths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        status: 'requeued',
        generation: 10,
        leaseExpiresAtMs: nowMs - 1_000,
        executionDeadlineMs: nowMs + 60_000,
        harness: 'copilot-cloud-automation',
        agentLogin: 'copilot-swe-agent[bot]'
      }
    ],
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 11,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      },
      expiredBotLease: {
        repositoryId: spellbookRepoId,
        issueNumber: 7,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]',
        generation: 2,
        expiresAtMs: nowMs - 5_000
      }
    }
  }));
  assert.equal(supersededExternal.admissionCode, 'STALE_FENCED_GENERATION');
  assertCleanTelemetry(supersededExternal, 'blocked', 'LEASE');

  // Billing attribution to SoftwareFactory (1471342715) from consumer (3030) or invalid ID fails closed
  const wrongBillingRepo = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    billingEntitlement: {attributedRepositoryId: 1471342715}
  }));
  assert.equal(wrongBillingRepo.admitted, false);
  assert.equal(wrongBillingRepo.admissionCode, 'BILLING_REPO_ATTRIBUTION_MISMATCH');
  assertCleanTelemetry(wrongBillingRepo, 'blocked', 'SECURITY');

  const invalidBillingRepo = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    billingEntitlement: {attributedRepositoryId: 0}
  }));
  assert.equal(invalidBillingRepo.admissionCode, 'BILLING_CAPABILITY_INVALID');
  assertCleanTelemetry(invalidBillingRepo, 'blocked', 'INVALID_EVIDENCE');

  // Pre-go / discovery / unavailable shared workflow / unapproved issue / wrong repo consent fail closed
  // Even if @copilot is already assigned on the GitHub issue, pre-go consent blocks admission!
  const preGoAssigned = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    onboardingConsent: {...spellbookConsent, stage: 'DISCOVERY', userGoApproved: false},
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      }
    }
  }));
  assert.equal(preGoAssigned.admitted, false);
  assert.equal(preGoAssigned.admissionCode, 'PRE_GO_ONBOARDING_CONSENT_REQUIRED');
  assertCleanTelemetry(preGoAssigned, 'blocked', 'SECURITY');

  const sharedUnavailable = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    onboardingConsent: {...spellbookConsent, sharedWorkflowAvailable: false}
  }));
  assert.equal(sharedUnavailable.admissionCode, 'SHARED_WORKFLOW_UNAVAILABLE');
  assertCleanTelemetry(sharedUnavailable, 'blocked', 'QUOTA');

  const wrongConsentRepo = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    onboardingConsent: {...spellbookConsent, repositoryId: 1471342715}
  }));
  assert.equal(wrongConsentRepo.admissionCode, 'ONBOARDING_REPO_MISMATCH');
  assertCleanTelemetry(wrongConsentRepo, 'blocked', 'SECURITY');

  const unapprovedIssue = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    onboardingConsent: {...spellbookConsent, approvedIssues: [11]}
  }));
  assert.equal(unapprovedIssue.admissionCode, 'ISSUE_NOT_IN_APPROVED_ONBOARDING_SCOPE');
  assertCleanTelemetry(unapprovedIssue, 'blocked', 'POLICY');

  const malformedConsent = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    onboardingConsent: null,
    candidate: {invalid: true}
  }));
  assert.equal(malformedConsent.admissionCode, 'ONBOARDING_CONSENT_INVALID');
  assertCleanTelemetry(malformedConsent, 'blocked', 'INVALID_EVIDENCE');

  // Cross-repo worker reservation & invalid reservation optional fields fail closed
  const crossRepoReservation = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        {
          ...makeFixture().workerPool.reservations[0],
          repositoryId: 1471342715
        }
      ]
    }
  }));
  assert.equal(crossRepoReservation.admissionCode, 'CROSS_REPO_WORKER_RESERVATION');
  assertCleanTelemetry(crossRepoReservation, 'blocked', 'SECURITY');

  for (const badResField of [
    {repositoryId: 0},
    {harness: 'unknown'},
    {agentLogin: 123}
  ]) {
    const badPool = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
      workerPool: {
        ...makeFixture().workerPool,
        reservations: [{...makeFixture().workerPool.reservations[0], repositoryId: spellbookRepoId, ...badResField}]
      }
    }));
    assert.equal(badPool.admissionCode, 'WORKER_POOL_OR_RESERVATIONS_INVALID');
  }

  // GitHub-native claim lock rejections: ISSUE_ALREADY_ASSIGNED, ISSUE_CLAIM_LABEL_ACTIVE, ACTIVE_LINKED_PR_EXISTS, missing openLinkedPullRequests
  for (const [githubIssue, expectedAdmissionCode, expectedCategory] of [
    [{number: 7, state: 'open', assignees: ['cyrusjamula'], labels: [], openLinkedPullRequests: []}, 'ISSUE_ALREADY_ASSIGNED', 'LEASE'],
    [{number: 7, state: 'open', assignees: [], labels: ['in-progress'], openLinkedPullRequests: []}, 'ISSUE_CLAIM_LABEL_ACTIVE', 'LEASE'],
    [{number: 7, state: 'open', assignees: [], labels: ['claimed'], openLinkedPullRequests: []}, 'ISSUE_CLAIM_LABEL_ACTIVE', 'LEASE'],
    [{number: 7, state: 'open', assignees: [], labels: ['agent-working'], openLinkedPullRequests: []}, 'ISSUE_CLAIM_LABEL_ACTIVE', 'LEASE'],
    [{
      number: 7,
      state: 'open',
      assignees: [],
      labels: [],
      openLinkedPullRequests: [{number: 301, isDraft: true}]
    }, 'ACTIVE_LINKED_PR_EXISTS', 'LEASE'],
    [{number: 7, state: 'closed', assignees: [], labels: [], openLinkedPullRequests: []}, 'ISSUE_NOT_OPEN', 'INVALID_EVIDENCE'],
    [{number: 7, state: 'open', assignees: [], labels: []}, 'INVALID_ISSUE_CLAIM_STATE', 'INVALID_EVIDENCE'],
    [{number: 999, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []}, 'INVALID_ISSUE_CLAIM_STATE', 'INVALID_EVIDENCE']
  ]) {
    const denied = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
      candidate: {
        issue: 7,
        pr: null,
        lane: 'admission',
        paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        leaseGeneration: 3,
        leaseExpiresAtMs: nowMs + 300_000,
        githubIssue
      }
    }));
    assert.equal(denied.admitted, false);
    assert.equal(denied.admissionCode, expectedAdmissionCode);
    assertCleanTelemetry(denied, 'blocked', expectedCategory);
  }

  // expiredBotLease without githubIssue or cross-repo expiredBotLease fails closed
  const orphanExpiredField = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      expiredBotLease: {}
    }
  }));
  assert.equal(orphanExpiredField.admissionCode, 'CANDIDATE_INVALID');

  const crossRepoExpiredBot = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {number: 7, state: 'open', assignees: ['copilot-swe-agent[bot]'], labels: ['in-progress'], openLinkedPullRequests: []},
      expiredBotLease: {
        repositoryId: 1471342715,
        issueNumber: 7,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]',
        generation: 2,
        expiresAtMs: nowMs
      }
    }
  }));
  assert.equal(crossRepoExpiredBot.admissionCode, 'CROSS_REPO_CANDIDATE_REJECTED');
  assertCleanTelemetry(crossRepoExpiredBot, 'blocked', 'SECURITY');

  // Expired pool reservation WITHOUT agentLogin MUST NOT authorize bot-claim reclamation!
  const missingAgentLoginPool = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        {...makeFixture().workerPool.reservations[0], repositoryId: spellbookRepoId},
        {
          reservationId: 'res-expired-no-login-7',
          repositoryId: spellbookRepoId,
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 2,
          expiresAtMs: nowMs,
          harness: 'copilot-cloud-agent'
        }
      ]
    },
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      }
    }
  }));
  assert.equal(missingAgentLoginPool.admissionCode, 'ISSUE_ALREADY_ASSIGNED');

  // Reclaims expired same-harness bot lease via pool reservation (with repositoryId + harness + agentLogin) OR workQueueLeases
  const reclaimedPool = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        {...makeFixture().workerPool.reservations[0], repositoryId: spellbookRepoId},
        {
          reservationId: 'res-expired-bot-7',
          repositoryId: spellbookRepoId,
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 2,
          expiresAtMs: nowMs,
          harness: 'copilot-cloud-agent',
          agentLogin: 'copilot-swe-agent[bot]'
        }
      ]
    },
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      },
      issueReadiness: validIssueReadiness7
    }
  }));
  assert.equal(reclaimedPool.admitted, true);

  // Newer expired pool reservation (gen 2 copilot-sdk) supersedes older expired pool/CAS (gen 1 copilot-cloud-agent),
  // and same-generation harness disagreement between pool and CAS fails closed!
  const poolGen2SupersedesGen1 = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        {...makeFixture().workerPool.reservations[0], repositoryId: spellbookRepoId},
        {
          reservationId: 'res-expired-gen1-7',
          repositoryId: spellbookRepoId,
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 1,
          expiresAtMs: nowMs - 2_000,
          harness: 'copilot-cloud-agent',
          agentLogin: 'copilot-swe-agent[bot]'
        },
        {
          reservationId: 'res-expired-gen2-7',
          repositoryId: spellbookRepoId,
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 2,
          expiresAtMs: nowMs - 1_000,
          harness: 'copilot-sdk',
          agentLogin: 'copilot-swe-agent[bot]'
        }
      ]
    },
    workQueueLeases: [
      {
        workId: '3030:issue:7',
        targetType: 'issue',
        repositoryId: spellbookRepoId,
        issueNumber: 7,
        pullNumber: null,
        lane: 'admission',
        ownedPaths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        status: 'requeued',
        generation: 1,
        leaseExpiresAtMs: nowMs - 2_000,
        executionDeadlineMs: nowMs + 60_000,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]'
      }
    ],
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      }
    }
  }));
  assert.equal(poolGen2SupersedesGen1.admissionCode, 'ISSUE_ALREADY_ASSIGNED');

  const sameGenPoolCasConflict = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        {...makeFixture().workerPool.reservations[0], repositoryId: spellbookRepoId},
        {
          reservationId: 'res-expired-conflict-7',
          repositoryId: spellbookRepoId,
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 2,
          expiresAtMs: nowMs,
          harness: 'copilot-sdk',
          agentLogin: 'copilot-swe-agent[bot]'
        }
      ]
    },
    workQueueLeases: [
      {
        workId: '3030:issue:7',
        targetType: 'issue',
        repositoryId: spellbookRepoId,
        issueNumber: 7,
        pullNumber: null,
        lane: 'admission',
        ownedPaths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        status: 'requeued',
        generation: 2,
        leaseExpiresAtMs: nowMs,
        executionDeadlineMs: nowMs + 60_000,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]'
      }
    ],
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      }
    }
  }));
  assert.equal(sameGenPoolCasConflict.admissionCode, 'ISSUE_ALREADY_ASSIGNED');

  // Incomplete pool record (harness without agentLogin) or human/unattributed CAS record at same generation MUST NOT authorize bot reclamation!
  assert.equal(evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        {...makeFixture().workerPool.reservations[0], repositoryId: spellbookRepoId},
        {
          reservationId: 'res-expired-incomplete-7',
          repositoryId: spellbookRepoId,
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 2,
          expiresAtMs: nowMs,
          harness: 'copilot-cloud-agent'
        }
      ]
    },
    workQueueLeases: [
      {
        workId: '3030:issue:7',
        targetType: 'issue',
        repositoryId: spellbookRepoId,
        issueNumber: 7,
        pullNumber: null,
        lane: 'admission',
        ownedPaths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        status: 'requeued',
        generation: 2,
        leaseExpiresAtMs: nowMs,
        executionDeadlineMs: nowMs + 60_000,
        harness: 'copilot-cloud-agent',
        agentLogin: 'copilot-swe-agent[bot]'
      }
    ],
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      }
    }
  })).admissionCode, 'ISSUE_ALREADY_ASSIGNED');

  assert.equal(evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workerPool: {
      ...makeFixture().workerPool,
      reservations: [
        {...makeFixture().workerPool.reservations[0], repositoryId: spellbookRepoId},
        {
          reservationId: 'res-expired-bot-7',
          repositoryId: spellbookRepoId,
          issue: 7,
          pr: null,
          lane: 'admission',
          paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
          leaseGeneration: 2,
          expiresAtMs: nowMs,
          harness: 'copilot-cloud-agent',
          agentLogin: 'copilot-swe-agent[bot]'
        }
      ]
    },
    workQueueLeases: [
      {
        workId: '3030:issue:7',
        targetType: 'issue',
        repositoryId: spellbookRepoId,
        issueNumber: 7,
        pullNumber: null,
        lane: 'admission',
        ownedPaths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        status: 'requeued',
        generation: 2,
        leaseExpiresAtMs: nowMs,
        executionDeadlineMs: nowMs + 60_000
      }
    ],
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      }
    }
  })).admissionCode, 'ISSUE_ALREADY_ASSIGNED');

  // workQueueLeases: DUPLICATE_ISSUE_CLAIM, PATH_CONFLICT, STALE_FENCED_GENERATION, CROSS_REPO_WORK_QUEUE_LEASE, future requeued / missing harness denial, reclamation, and invalid
  const baseWorkLease = {
    workId: '3030:issue:7',
    targetType: 'issue',
    repositoryId: spellbookRepoId,
    issueNumber: 7,
    pullNumber: null,
    lane: 'other-lane',
    ownedPaths: ['src/other.mjs'],
    status: 'leased',
    generation: 2,
    leaseExpiresAtMs: nowMs + 60_000,
    executionDeadlineMs: nowMs + 120_000,
    harness: 'copilot-cloud-agent',
    agentLogin: 'copilot-swe-agent[bot]'
  };
  assert.equal(evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workQueueLeases: [baseWorkLease]
  })).admissionCode, 'DUPLICATE_ISSUE_CLAIM');

  assert.equal(evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workQueueLeases: [{
      ...baseWorkLease,
      workId: '3030:issue:11',
      issueNumber: 11,
      ownedPaths: ['tools/engineering-factory']
    }]
  })).admissionCode, 'PATH_CONFLICT');

  assert.equal(evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workQueueLeases: [{
      ...baseWorkLease,
      status: 'requeued',
      generation: 3,
      leaseExpiresAtMs: nowMs
    }]
  })).admissionCode, 'STALE_FENCED_GENERATION');

  assert.equal(evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workQueueLeases: [{...baseWorkLease, repositoryId: 1471342715}]
  })).admissionCode, 'CROSS_REPO_WORK_QUEUE_LEASE');

  // Requeued entry with future leaseExpiresAtMs > nowMs or missing harness/agentLogin MUST NOT authorize reclamation
  assert.equal(evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workQueueLeases: [{
      ...baseWorkLease,
      status: 'requeued',
      generation: 2,
      leaseExpiresAtMs: nowMs + 1_000
    }],
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      }
    }
  })).admissionCode, 'ISSUE_ALREADY_ASSIGNED');

  const reclaimedViaWorkQueue = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
    workQueueLeases: [{
      ...baseWorkLease,
      status: 'requeued',
      generation: 2,
      leaseExpiresAtMs: nowMs
    }],
    candidate: {
      issue: 7,
      pr: null,
      lane: 'admission',
      paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
      leaseGeneration: 3,
      leaseExpiresAtMs: nowMs + 300_000,
      githubIssue: {
        number: 7,
        state: 'open',
        assignees: ['copilot-swe-agent[bot]'],
        labels: ['in-progress'],
        openLinkedPullRequests: []
      },
      issueReadiness: validIssueReadiness7
    }
  }));
  assert.equal(reclaimedViaWorkQueue.admitted, true);

  // Terminal / exhausted CAS entries MUST NEVER be re-admitted even when githubIssue appears unclaimed!
  for (const [terminalStatus, expectedAdmissionCode, expectedTelemetryCategory] of [
    ['completed', 'WORK_ALREADY_COMPLETED', 'LEASE'],
    ['cancelled', 'WORK_CANCELLED', 'LEASE'],
    ['exhausted', 'RETRY_CEILING_EXHAUSTED', 'POLICY']
  ]) {
    const terminalDenied = evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({
      workQueueLeases: [{
        ...baseWorkLease,
        status: terminalStatus,
        generation: 2,
        leaseExpiresAtMs: nowMs
      }]
    }));
    assert.equal(terminalDenied.admitted, false);
    assert.equal(terminalDenied.admissionCode, expectedAdmissionCode);
    assertCleanTelemetry(terminalDenied, 'blocked', expectedTelemetryCategory);
  }

  for (const invalidLeases of [
    'not-an-array',
    [{...baseWorkLease, status: 'invalid'}],
    [{...baseWorkLease, leaseExpiresAtMs: nowMs + 200_000, executionDeadlineMs: nowMs + 100_000}],
    [{...baseWorkLease, harness: undefined, agentLogin: 'copilot-swe-agent[bot]'}],
    [{...baseWorkLease, targetType: 'pull_request', issueNumber: 7, pullNumber: 10}],
    [baseWorkLease, baseWorkLease]
  ]) {
    assert.equal(
      evaluateAutonomousCloudAgentAdmission(makeSpellbookFixture({workQueueLeases: invalidLeases})).admissionCode,
      'WORK_QUEUE_LEASES_INVALID'
    );
  }
});

test('accepts canonical work-queue-cas.mjs refStore.readRef().state.entries directly in evaluateAutonomousCloudAgentAdmission', async () => {
  const spellbookRepoId = 3030;
  const nowMs = 1_764_200_000_000;
  const consent = {
    repository: 'Jamula/Spellbook',
    repositoryId: spellbookRepoId,
    stage: 'STAGE_2_AUTONOMOUS_ACCEPTED',
    userGoApproved: true,
    approvedBy: 'cyrusjamula',
    approvedAtMs: nowMs - 10_000,
    milestonesReviewed: true,
    sharedWorkflowAvailable: true,
    approvedIssues: [7, 11]
  };
  const casStore = createInMemoryWorkQueueRefStore();
  const claimed11 = await claimAutonomousIssueLease({
    refStore: casStore,
    config: {
      schemaVersion: 1,
      project: {key: 'spellbook', repository: 'Jamula/Spellbook', defaultBranch: 'main'},
      execution: {enabled: true, mode: 'shadow', stop: false},
      limits: {maxConcurrentLanes: 2, leaseMs: 60_000, maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 1_000},
      adapters: {workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite'},
      lanes: [
        {id: 'docs-lane', owners: ['docs'], prompt: 'docs/prompts/docs.md', specialist: 'docs'},
        {id: 'admission', owners: ['tools/engineering-factory'], prompt: 'docs/prompts/f.md', specialist: 'infra'}
      ]
    },
    candidate: {
      targetType: 'issue',
      repository: 'Jamula/Spellbook',
      repositoryId: spellbookRepoId,
      issueNumber: 11,
      lane: 'docs-lane',
      ownedPaths: ['docs/readme.md'],
      workerId: 'spellbook-w1',
      runId: 9001,
      leaseTtlMs: 60_000,
      maxExecutionMs: 120_000
    },
    harness: 'copilot-cloud-agent',
    githubIssue: {number: 11, state: 'open', assignees: [], labels: [], openLinkedPullRequests: []},
    onboardingConsent: consent,
    nowMs: nowMs - 5_000
  });
  assert.equal(claimed11.ok, true);

  const canonicalEntries = casStore.readRef().state.entries;
  const defaultPool = makeFixture().workerPool;
  const admitted = evaluateAutonomousCloudAgentAdmission({
    ...makeFixture({
      repository: 'Jamula/Spellbook',
      repositoryId: spellbookRepoId,
      approvedRepositoryId: spellbookRepoId,
      repositoryVisibility: 'private',
      workerPool: {
        ...defaultPool,
        reservations: [
          ...defaultPool.reservations.map(r => ({...r, repositoryId: spellbookRepoId})),
          {
            reservationId: 'res-canonical-11',
            repositoryId: spellbookRepoId,
            issue: 11,
            pr: null,
            lane: 'docs-lane',
            paths: ['docs/readme.md'],
            leaseGeneration: 1,
            expiresAtMs: claimed11.lease.leaseExpiresAtMs,
            reservedAiCredits: 25,
            reservedPremiumRequests: 2
          }
        ]
      },
      candidate: {
        issue: 7,
        pr: null,
        lane: 'admission',
        paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        leaseGeneration: 3,
        leaseExpiresAtMs: nowMs + 300_000,
        githubIssue: {
          number: 7,
          state: 'open',
          assignees: [],
          labels: ['P0'],
          openLinkedPullRequests: []
        },
        issueReadiness: {
          number: 7,
          repositoryId: spellbookRepoId,
          repository_url: 'https://api.github.com/repos/Jamula/Spellbook',
          state: 'open',
          milestone: {number: 3, title: 'M03', state: 'open'},
          body: '## Entry Criteria\n- Ready\n## Exit Criteria\n- Verified\n## What Success Looks Like\n- 100% green'
        }
      }
    }),
    billingEntitlement: {
      ...makeFixture().billingEntitlement,
      attributedRepositoryId: spellbookRepoId
    },
    onboardingConsent: consent,
    workQueueLeases: canonicalEntries
  });
  assert.equal(admitted.admitted, true);
  assert.equal(admitted.repositoryId, spellbookRepoId);
  assert.deepEqual(admitted.issueReadiness, {
    ready: true,
    reason: 'ISSUE_READY',
    milestoneNumber: 3
  });
});

test('enforces deterministic issue readiness gate in autonomous and opt-in cloud agent admission (#227)', () => {
  assert.equal(typeof evaluateIssueReadiness, 'function');
  assert.equal(typeof auditRepositoryIssueReadiness, 'function');
  assert.equal(Array.isArray(ISSUE_READINESS_REASON_CODES), true);

  const nowMs = 1_764_200_000_000;
  const repoId = 1471342715;
  const validReadiness = {
    number: 7,
    repositoryId: repoId,
    repository_url: 'https://api.github.com/repos/Jamula/SoftwareFactory',
    state: 'open',
    title: '[M01.14 P0] Enforce readiness gate',
    milestone: {number: 1, title: 'M01 - Autonomous SoftwareFactory', state: 'open'},
    body: [
      '## Entry Criteria',
      '- [x] Claim lock merged.',
      '## Exit Criteria',
      '- [ ] Readiness verified in admission.',
      '## What Success Looks Like',
      '- 100% of admitted issues have milestone and criteria.'
    ].join('\n')
  };

  const makeAutonomousInput = (overrides = {}) => {
    const base = makeFixture();
    const scopedPool = {
      ...base.workerPool,
      reservations: base.workerPool.reservations.map(r => ({...r, repositoryId: repoId}))
    };
    return {
      ...base,
      repository: 'Jamula/SoftwareFactory',
      billingEntitlement: {...base.billingEntitlement, attributedRepositoryId: repoId},
      onboardingConsent: {
        repository: 'Jamula/SoftwareFactory',
        repositoryId: repoId,
        stage: 'STAGE_2_AUTONOMOUS_ACCEPTED',
        userGoApproved: true,
        approvedBy: 'cyrusjamula',
        approvedAtMs: nowMs - 10_000,
        approvedIssues: [7]
      },
      workerPool: scopedPool,
      workQueueLeases: [],
      candidate: {
        issue: 7,
        pr: null,
        lane: 'admission',
        paths: ['tools/engineering-factory/cloud-agent-admission.mjs'],
        leaseGeneration: 3,
        leaseExpiresAtMs: nowMs + 300_000,
        githubIssue: {
          number: 7,
          state: 'open',
          assignees: [],
          labels: ['P0'],
          openLinkedPullRequests: []
        },
        issueReadiness: validReadiness
      },
      ...overrides
    };
  };

  // Strict autonomous admission succeeds when issueReadiness is valid and exposes frozen metadata only
  const autoOk = evaluateAutonomousCloudAgentAdmission(makeAutonomousInput());
  assert.equal(autoOk.admitted, true);
  assert.deepEqual(autoOk.issueReadiness, {
    ready: true,
    reason: 'ISSUE_READY',
    milestoneNumber: 1
  });
  assert.equal(Object.isFrozen(autoOk.issueReadiness), true);
  assert.equal(JSON.stringify(autoOk).includes('Autonomous SoftwareFactory'), false);
  assertCleanTelemetry(autoOk, 'eligible', 'NONE');

  // Strict autonomous admission rejects omitted issueReadiness and rejects enforceIssueReadiness: false
  const missingSnap = makeAutonomousInput();
  delete missingSnap.candidate.issueReadiness;
  const missingSnapRes = evaluateAutonomousCloudAgentAdmission(missingSnap);
  assert.equal(missingSnapRes.admitted, false);
  assert.equal(missingSnapRes.reason, 'INVALID_CANDIDATE');
  assert.equal(missingSnapRes.admissionCode, 'ISSUE_READINESS_SNAPSHOT_REQUIRED');
  assertCleanTelemetry(missingSnapRes, 'blocked', 'INVALID_EVIDENCE');

  const disabledReadinessRes = evaluateAutonomousCloudAgentAdmission(
    makeAutonomousInput({enforceIssueReadiness: false})
  );
  assert.equal(disabledReadinessRes.reason, 'EVIDENCE_UNKNOWN');
  assert.equal(disabledReadinessRes.admissionCode, 'ADMISSION_INPUT_INVALID');
  assertCleanTelemetry(disabledReadinessRes, 'blocked', 'INVALID_EVIDENCE');

  const nonBooleanFlag = evaluateCloudAgentAdmission(makeFixture({enforceIssueReadiness: 'yes'}));
  assert.equal(nonBooleanFlag.reason, 'EVIDENCE_UNKNOWN');
  assert.equal(nonBooleanFlag.admissionCode, 'ADMISSION_INPUT_INVALID');

  // Opt-in enforceIssueReadiness: true on evaluateCloudAgentAdmission requires candidate.issueReadiness
  const optInMissing = evaluateCloudAgentAdmission(makeFixture({enforceIssueReadiness: true}));
  assert.equal(optInMissing.admitted, false);
  assert.equal(optInMissing.reason, 'INVALID_CANDIDATE');
  assert.equal(optInMissing.admissionCode, 'ISSUE_READINESS_SNAPSHOT_REQUIRED');
  assertCleanTelemetry(optInMissing, 'blocked', 'INVALID_EVIDENCE');

  // Supplying candidate.issueReadiness on evaluateCloudAgentAdmission enforces readiness even without enforceIssueReadiness flag
  const optInOk = evaluateCloudAgentAdmission(makeFixture({
    repository: 'Jamula/SoftwareFactory',
    candidate: {...makeFixture().candidate, issueReadiness: validReadiness}
  }));
  assert.equal(optInOk.admitted, true);
  assert.deepEqual(optInOk.issueReadiness, {
    ready: true,
    reason: 'ISSUE_READY',
    milestoneNumber: 1
  });

  // Policy readiness gaps fail closed with POLICY_UNKNOWN + fine-grained admissionCode and comma-separated detail
  for (const [badReadiness, expectedCode, expectedDetail] of [
    [{...validReadiness, milestone: null}, 'MISSING_MILESTONE', 'MISSING_MILESTONE'],
    [{...validReadiness, milestone: {number: 1, title: 'M00', state: 'closed'}}, 'MILESTONE_NOT_OPEN', 'MILESTONE_NOT_OPEN'],
    [{...validReadiness, body: '## Exit Criteria\n- Ok\n## What Success Looks Like\n- Ok'}, 'MISSING_ENTRY_CRITERIA', 'MISSING_ENTRY_CRITERIA'],
    [{...validReadiness, body: '## Entry Criteria\n- Ok\n## What Success Looks Like\n- Ok'}, 'MISSING_EXIT_CRITERIA', 'MISSING_EXIT_CRITERIA'],
    [{...validReadiness, body: '## Entry Criteria\n- Ok\n## Exit Criteria\n- Ok'}, 'MISSING_SUCCESS_METRICS', 'MISSING_SUCCESS_METRICS'],
    [{...validReadiness, milestone: null, body: ''}, 'MISSING_MILESTONE', 'MISSING_MILESTONE,MISSING_ENTRY_CRITERIA,MISSING_EXIT_CRITERIA,MISSING_SUCCESS_METRICS']
  ]) {
    const res = evaluateAutonomousCloudAgentAdmission(makeAutonomousInput({
      candidate: {...makeAutonomousInput().candidate, issueReadiness: badReadiness}
    }));
    assert.equal(res.admitted, false);
    assert.equal(res.reason, 'POLICY_UNKNOWN');
    assert.equal(res.admissionCode, expectedCode);
    assert.equal(res.detail, expectedDetail);
    assertCleanTelemetry(res, 'blocked', 'POLICY');
  }

  // Closed issue, mismatched number, proxy, getter, and control char fail closed with INVALID_CANDIDATE
  let trapCalls = 0;
  const trap = () => {
    trapCalls++;
    throw new Error('trap must not run');
  };
  const getterReadiness = {...validReadiness};
  Object.defineProperty(getterReadiness, 'body', {enumerable: true, get: trap});

  const closedRes = evaluateAutonomousCloudAgentAdmission(makeAutonomousInput({
    candidate: {...makeAutonomousInput().candidate, issueReadiness: {...validReadiness, state: 'closed'}}
  }));
  assert.equal(closedRes.admitted, false);
  assert.equal(closedRes.reason, 'INVALID_CANDIDATE');
  assert.equal(closedRes.admissionCode, 'ISSUE_NOT_OPEN');
  assertCleanTelemetry(closedRes, 'blocked', 'INVALID_EVIDENCE');

  for (const invalidReadiness of [
    null,
    {...validReadiness, number: 999},
    {...validReadiness, repositoryId: 3030},
    {...validReadiness, repositoryId: undefined},
    {...validReadiness, repository_url: undefined},
    {...validReadiness, repository_url: 'https://api.github.com/repos/Other/Repository'},
    new Proxy(validReadiness, {get: trap, ownKeys: trap}),
    getterReadiness,
    {...validReadiness, body: `${validReadiness.body}\u001b[31m`}
  ]) {
    const res = evaluateAutonomousCloudAgentAdmission(makeAutonomousInput({
      candidate: {...makeAutonomousInput().candidate, issueReadiness: invalidReadiness}
    }));
    assert.equal(res.admitted, false);
    assert.equal(res.reason, 'INVALID_CANDIDATE');
    assert.equal(res.admissionCode, 'INVALID_ISSUE_READINESS_INPUT');
    assertCleanTelemetry(res, 'blocked', 'INVALID_EVIDENCE');
  }
  for (const repository of [undefined, 'Other/Repository', 'invalid', 'Jamula/SoftwareFactory/extra']) {
    const res = evaluateAutonomousCloudAgentAdmission(makeAutonomousInput({repository}));
    assert.equal(res.admissionCode, 'INVALID_ISSUE_READINESS_INPUT');
  }
  assert.equal(trapCalls, 0);
});
