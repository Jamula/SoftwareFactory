import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {
  collectPublicOnboardingMetadata as collectPublicOnboardingMetadataImpl,
  evaluateCollectedOnboarding,
  main,
  runCollector,
  runMainWhenInvoked,
  writeReviewArtifacts
} from '../../tools/engineering-coordinator/autonomous-onboarding-collector.mjs';
import {
  ONBOARDING_STACK_PROFILES,
  PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA
} from '../../tools/engineering-factory/consumer-onboarding.mjs';

const collectPublicOnboardingMetadata = input =>
  collectPublicOnboardingMetadataImpl({
    ...input,
    classicProtectionReaderApproved:
      input.classicProtectionReaderApproved ?? true
  });
const HEAD = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const BLOB = 'c'.repeat(40);
const NOW = 1_800_000_000_000;
const REPOSITORY = 'synthetic/public-consumer';
const REPOSITORY_ID = 907_002;
const READY_BODY = `## Entry Criteria
- Complete metadata

## Exit Criteria
- Disabled wiring reviewed

## What Success Looks Like
- Zero unauthorized mutations
`;
const response = (body, {status = 200, next = false} = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: next ? {link: '<next>; rel="next"'} : {}
  });

function collectorRequest({
  truncated = false,
  protectionStatus = 200,
  changedHead = false,
  changedTree = false,
  head = HEAD,
  treeSha = TREE,
  returnedTreeSha = treeSha,
  blobSha = BLOB,
  pullHead = BLOB,
  profileName = 'baseline-95-90'
} = {}) {
  let branchReads = 0;
  const profile = ONBOARDING_STACK_PROFILES[profileName];
  return async url => {
    if (url.endsWith('/synthetic/public-consumer')) {
      return response({
        id: REPOSITORY_ID,
        full_name: REPOSITORY,
        visibility: 'public',
        default_branch: 'main',
        allow_squash_merge: true
      });
    }
    if (url.endsWith('/branches/main')) {
      branchReads += 1;
      return response({
        name: 'main',
        protected: true,
        commit: {
          sha: changedHead && branchReads > 1 ? 'd'.repeat(40) : head,
          commit: {tree: {sha: changedTree && branchReads > 1 ? 'e'.repeat(treeSha.length) : treeSha}}
        }
      });
    }
    if (url.includes('/rules/branches/main?')) {
      return response([
        {
          type: 'pull_request',
          ruleset_id: 7,
          parameters: {
            required_approving_review_count: 1,
            allowed_merge_methods: ['squash']
          }
        },
        {
          type: 'required_status_checks',
          ruleset_id: 7,
          parameters: {
            strict_required_status_checks_policy: true,
            required_status_checks: profile.checks.map(check => ({
              context: check.name,
              integration_id: check.appId
            }))
          }
        },
        {
          type: 'merge_queue',
          ruleset_id: 7,
          parameters: {merge_method: 'SQUASH'}
        }
      ]);
    }
    if (url.endsWith('/rulesets/7')) {
      return response({id: 7, bypass_actors: []});
    }
    if (url.includes('/branches/main/protection')) {
      return protectionStatus === 404
        ? response({message: 'Branch not protected'}, {status: 404})
        : response(
          {required_status_checks: null, required_pull_request_reviews: null},
          {status: protectionStatus}
        );
    }
    if (url.endsWith(`/git/trees/${treeSha}?recursive=1`)) {
      return response({
        sha: returnedTreeSha,
        truncated,
        tree: [
          {path: 'src/app.js', type: 'blob', sha: blobSha},
          {path: '.github/CODEOWNERS', type: 'blob', sha: blobSha}
        ]
      });
    }
    if (url.includes('/milestones?')) {
      return response([{
        number: 1,
        title: 'Ready',
        state: 'open',
        description: READY_BODY,
        open_issues: 2,
        closed_issues: 0
      }]);
    }
    if (url.includes('/issues?')) {
      return response([{
        number: 2,
        title: 'Onboard',
        state: 'open',
        milestone: {number: 1},
        body: READY_BODY
      }, {
        number: 3,
        title: 'PR-backed issue',
        state: 'open',
        milestone: {number: 1},
        pull_request: {url: 'metadata-only'},
        body: ''
      }]);
    }
    if (url.includes('/pulls?')) {
      return response(pullHead === null ? [] : [{
        number: 4,
        title: 'Metadata',
        state: 'open',
        draft: false,
        head: {ref: 'feature', sha: pullHead},
        base: {ref: 'main'}
      }]);
    }
    throw new Error(`unexpected URL ${url}`);
  };
}

function ownerEvidence(collected, profileName = 'baseline-95-90') {
  const profile = ONBOARDING_STACK_PROFILES[profileName];
  return JSON.stringify({
    discovery: {
      reviewers: [...profile.reviewers],
      owners: profile.owners,
      coverage: profile.coverage,
      maxConcurrency: profile.maxActive,
      optInComponents: [
        'reusable-automode-enqueue',
        'reusable-kpi-telemetry',
        'reusable-board-pages'
      ],
      includeDependabot: false
    },
    evidence: {
      coverage: {
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        headSha: collected.metadata.headSha,
        expectedComponents: ['public-consumer'],
        coverageReports: [{
          component: 'public-consumer',
          head: collected.metadata.headSha,
          lines: profile.coverage.line,
          lineTotal: 100,
          branches: profile.coverage.branch,
          branchTotal: 100
        }],
        overall: {
          repository: REPOSITORY,
          repositoryId: REPOSITORY_ID,
          headSha: collected.metadata.headSha,
          lines: profile.coverage.line,
          lineTotal: 100,
          branches: profile.coverage.branch,
          branchTotal: 100
        },
        observedAtMs: NOW - 1_000
      },
      budget: {
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        headSha: collected.metadata.headSha,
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
          cloudSandbox: {attributionScope: 'repository', sandboxSeconds: 0},
          aiCredits: {
            attributionScope: 'repository',
            aiCreditsUsed: 0,
            incrementalBilledUsdCents: 0
          },
          accountHardStopStatus: 'verified-enforced'
        },
        hardStopReceipt: {
          receiptId: 'public-test-receipt',
          provider: 'verified-billing-authority',
          includedOnly: true,
          overageDisabled: true,
          hardStopEnforced: true,
          paidUsageMicros: 0,
          billedAccountScope: 'consumer-repo-owner-account',
          coveredProductScopes: [
            'actions-compute', 'artifact-storage', 'cloud-sandbox', 'ai-credits'
          ],
          observedMs: NOW - 1_000
        },
        includedOnly: true,
        overageDisabled: true,
        authorityVerified: true,
        hardStopEnforced: true,
        incrementalUsdCents: 0,
        maxAiCredits: 100,
        maxDailyAiCredits: 1_000,
        observedAtMs: NOW - 1_000
      },
      privacy: {
        repositoryId: REPOSITORY_ID,
        metadataOnly: true,
        privateDataExported: false,
        externalTelemetryEnabled: false,
        untrustedInputIsolated: true,
        observedAtMs: NOW - 1_000
      },
      classicProtection: {
        verified: true,
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        defaultBranch: 'main',
        state: 'absent',
        protection: null,
        observedAtMs: NOW - 1_000
      }
    }
  });
}

test('collector returns a bounded complete public metadata snapshot', async () => {
  const result = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: collectorRequest(),
    nowMs: NOW
  });
  assert.equal(result.valid, true, result.reason);
  assert.equal(result.metadata.visibility, 'public');
  assert.equal(result.metadata.headSha, HEAD);
  assert.equal(result.metadata.treeSha, TREE);
  assert.equal(result.metadata.issues.length, 1);
  assert.equal(result.metadata.openPullRequests.length, 1);
  assert.equal(result.metadata.protection.requiredChecks.length, 1);
  assert.deepEqual(result.metadata.existingFiles, ['.github/CODEOWNERS']);
  assert.equal(result.metadata.milestones[0].openIssues, 1);
});

test('collector binds native 64-hex heads to their exact same-width tree and blob inventory only', async () => {
  const native = {
    head: 'a'.repeat(64), treeSha: 'b'.repeat(64), blobSha: 'c'.repeat(64), pullHead: null
  };
  const collect = overrides => collectPublicOnboardingMetadata({
    repository: REPOSITORY, repositoryId: REPOSITORY_ID, nowMs: NOW,
    request: collectorRequest({...native, ...overrides})
  });
  const collected = await collect();
  assert.equal(collected.reason, 'PUBLIC_METADATA_COLLECTED');
  assert.equal(collected.metadata.headSha, native.head);
  assert.equal(collected.metadata.treeSha, native.treeSha);
  assert.deepEqual(collected.metadata.existingFiles, ['.github/CODEOWNERS']);
  const result = evaluateCollectedOnboarding({
    collected, evidenceJson: ownerEvidence(collected), nowMs: NOW,
    pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
    stackProfile: 'baseline-95-90', ownerAuthorized: true
  });
  assert.equal(result.stage0.reason, 'DISCOVERY_HEAD_INVALID');
  assert.equal(result.stage1, null);

  for (const overrides of [
    {head: HEAD},
    {treeSha: TREE},
    {returnedTreeSha: 'd'.repeat(64)},
    {changedTree: true},
    {blobSha: BLOB},
    {blobSha: '0'.repeat(64)},
    {blobSha: 'c'.repeat(63)},
    {blobSha: 'C'.repeat(64)},
    {blobSha: `${'c'.repeat(63)}\n`},
    {pullHead: native.blobSha}
  ]) {
    assert.deepEqual(await collect(overrides), {
      valid: false, ready: false, reason: 'DISCOVERY_INVENTORY_INCOMPLETE'
    }, JSON.stringify(overrides));
  }
});

test('collector fails closed on incomplete or unstable metadata', async () => {
  for (const overrides of [
    {truncated: true},
    {protectionStatus: 403},
    {changedHead: true}
  ]) {
    const result = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      request: collectorRequest(overrides),
      nowMs: NOW
    });
    assert.equal(result.valid, false);
    assert.equal(result.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');
  }
  const paged = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.includes('/milestones?')
      ? response([], {next: true})
      : collectorRequest()(url),
    nowMs: NOW
  });
  assert.equal(paged.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');

  let milestoneReads = 0;
  const base = collectorRequest();
  const drifting = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => {
      if (!url.includes('/milestones?')) return base(url);
      milestoneReads += 1;
      return response(milestoneReads === 1 ? [{
        number: 1,
        title: 'Ready',
        state: 'open',
        description: READY_BODY,
        open_issues: 2,
        closed_issues: 0
      }] : []);
    },
    nowMs: NOW
  });
  assert.equal(drifting.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');
});

test('trusted evaluator receives collected metadata and complete owner evidence', async () => {
  const collected = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: collectorRequest(),
    nowMs: NOW
  });
  const result = evaluateCollectedOnboarding({
    collected,
    evidenceJson: ownerEvidence(collected),
    pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
    stackProfile: 'baseline-95-90',
    ownerAuthorized: true,
    nowMs: NOW
  });
  assert.equal(result.valid, true, result.stage0.reason);
  assert.equal(result.stage0.reason, 'AUTONOMOUS_STAGE0_READY');
  assert.equal(result.stage1.reason, 'AUTONOMOUS_STAGE1_DISABLED_PLAN_READY');
  assert.ok(result.stage1.plannedFiles.every(file => !/\.(?:mjs|cs)$/i.test(file.path)));
});

test('collector replays baseline, iOS, and privacy-preserving consumer profiles', async () => {
  for (const profileName of [
    'baseline-95-90',
    'ios-webkit-97-90',
    'web-genealogy-95-90'
  ]) {
    const collected = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      request: collectorRequest({profileName}),
      nowMs: NOW
    });
    const result = evaluateCollectedOnboarding({
      collected,
      evidenceJson: ownerEvidence(collected, profileName),
      pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
      stackProfile: profileName,
      ownerAuthorized: true,
      nowMs: NOW
    });
    assert.equal(result.valid, true, `${profileName}: ${result.stage0.reason}`);
    assert.equal(result.stage1.policy.mode, 'disabled');
    assert.equal(result.stage1.policy.killSwitch, true);
    assert.equal(result.stage1.policy.coverage.line,
      ONBOARDING_STACK_PROFILES[profileName].coverage.line);
    assert.equal(result.stage1.policy.coverage.branch,
      ONBOARDING_STACK_PROFILES[profileName].coverage.branch);
    assert.equal(result.stage1.copiedEngineFiles, 0);
    assert.equal(result.stage1.overwrittenExistingFiles, 0);
    assert.equal(result.stage1.rollbackPlan.commitsToRevert, 1);
    assert.equal(result.stage1.liveActivation, false);
  }
});

test('collector requires explicit owner authorization after metadata collection', async () => {
  const collected = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: collectorRequest(),
    nowMs: NOW
  });
  for (const ownerAuthorized of [false, undefined]) {
    const result = evaluateCollectedOnboarding({
      collected,
      evidenceJson: ownerEvidence(collected),
      pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
      stackProfile: 'baseline-95-90',
      ownerAuthorized,
      nowMs: NOW
    });
    assert.equal(result.valid, false);
    assert.equal(result.stage0.reason, 'ONBOARDING_OWNER_AUTHORIZATION_REQUIRED');
    assert.equal(result.stage1, null);
  }
});

test('missing owner evidence blocks and artifacts omit raw issue bodies', async () => {
  const blocked = evaluateCollectedOnboarding({
    collected: {valid: false},
    evidenceJson: '',
    pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
    stackProfile: 'baseline-95-90',
    ownerAuthorized: true,
    nowMs: NOW
  });
  assert.equal(blocked.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');
  const collected = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: collectorRequest(),
    nowMs: NOW
  });
  const ready = evaluateCollectedOnboarding({
    collected,
    evidenceJson: ownerEvidence(collected),
    pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
    stackProfile: 'baseline-95-90',
    ownerAuthorized: true,
    nowMs: NOW
  });
  const directory = `.local/onboarding-collector-test-${process.pid}`;
  try {
    assert.equal(writeReviewArtifacts(ready, directory), true);
    const report = readFileSync(`${directory}/report.json`, 'utf8');
    const files = readFileSync(`${directory}/planned-files.json`, 'utf8');
    assert.doesNotMatch(report, /Complete metadata|Disabled wiring reviewed|Zero unauthorized mutations/);
    assert.doesNotMatch(files, /Complete metadata|Disabled wiring reviewed|Zero unauthorized mutations/);
    assert.match(files, /softwarefactory-policy\.json/);
    const receipt = JSON.parse(report);
    assert.equal(receipt.classification, 'blocked-owner-action-required');
    assert.equal(receipt.gateRegressions, 0);
    assert.equal(receipt.rollbackPlan.commitsToRevert, 1);
    assert.equal(receipt.ownerGoGate.ready, false);
    assert.equal(receipt.ownerGoGate.reason, 'LIVE_GO_TRANSITION_UNIMPLEMENTED');
    assert.equal(receipt.hostingGate.ready, false);
    assert.equal(receipt.hostingGate.reason, 'LIVE_HOSTED_CONSUMER_RECEIPT_REQUIRED');
    const policy = JSON.parse(files).plannedFiles
      .find(file => file.path === '.github/softwarefactory-policy.json');
    assert.match(policy.content, /"mode": "disabled"/);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('collector handles absent classic protection and rejects incomplete endpoints', async () => {
  const unprotected = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: collectorRequest({protectionStatus: 404}),
    nowMs: NOW
  });
  assert.equal(unprotected.valid, true, unprotected.reason);
  assert.equal(unprotected.metadata.protection.formalApprovedReview, true);

  const invalid = [
    async url => url.endsWith('/synthetic/public-consumer')
      ? response({
        id: REPOSITORY_ID,
        full_name: REPOSITORY,
        visibility: 'private',
        default_branch: 'main'
      })
      : collectorRequest()(url),
    async url => url.endsWith('/branches/main')
      ? response({name: 'wrong', protected: true, commit: {sha: HEAD, commit: {tree: {sha: TREE}}}})
      : collectorRequest()(url),
    async url => url.includes('/git/trees/')
      ? response({sha: TREE, truncated: false, tree: null})
      : collectorRequest()(url),
    async url => url.includes('/branches/main/protection')
      ? response({message: 'Not a recognized protection absence'}, {status: 404})
      : collectorRequest()(url),
    async url => url.includes('/rules/branches/main?')
      ? response([null])
      : collectorRequest()(url),
    async url => url.includes('/rules/branches/main?')
      ? response({})
      : collectorRequest()(url),
    async url => url.includes('/milestones?')
      ? response([{
        number: 0,
        state: 'open',
        open_issues: 0,
        closed_issues: 0
      }])
      : collectorRequest()(url),
    async url => url.includes('/issues?')
      ? response([{
        number: 2,
        state: 'closed',
        milestone: {number: 1},
        body: READY_BODY
      }])
      : collectorRequest()(url),
    async url => url.includes('/pulls?')
      ? response([{
        number: 4,
        state: 'open',
        draft: false,
        head: {ref: 'feature', sha: 'not-a-sha'},
        base: {ref: 'main'}
      }])
      : collectorRequest()(url)
  ];
  for (const request of invalid) {
    const result = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      request,
      nowMs: NOW
    });
    assert.equal(result.valid, false);
  }

  const tooMany = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.includes('/issues?')
      ? response(Array.from({length: 257}, (_, index) => ({
        number: index + 1,
        state: 'open',
        milestone: {number: 1},
        body: READY_BODY
      })))
      : collectorRequest()(url),
    nowMs: NOW
  });
  assert.equal(tooMany.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');
});

test('collector requires verified target-scoped classic protection evidence or an approved reader', async () => {
  const base = collectorRequest();
  const evidence = {
    verified: true,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    defaultBranch: 'main',
    state: 'present',
    protection: {
      enforce_admins: {enabled: true},
      required_status_checks: {
        strict: true,
        checks: [{context: 'legacy-check', app_id: 9}]
      },
      required_pull_request_reviews: {
        required_approving_review_count: 1,
        bypass_pull_request_allowances: {users: [], teams: [], apps: []}
      }
    },
    observedAtMs: NOW - 1_000
  };
  const fromEvidence = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    classicProtectionEvidence: evidence,
    classicProtectionReaderApproved: false,
    request: async url => url.includes('/branches/main/protection')
      ? assert.fail('verified evidence must not use the workflow token')
      : base(url),
    nowMs: NOW
  });
  assert.equal(fromEvidence.valid, true, fromEvidence.reason);
  assert.ok(fromEvidence.metadata.protection.requiredChecks
    .some(check => check.name === 'legacy-check'));

  const missingReader = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    classicProtectionReaderApproved: false,
    request: base,
    nowMs: NOW
  });
  assert.equal(missingReader.reason, 'CLASSIC_PROTECTION_EVIDENCE_REQUIRED');

  for (const mutate of [
    item => { item.verified = false; },
    item => { item.repositoryId = REPOSITORY_ID + 1; },
    item => { item.defaultBranch = 'other'; },
    item => { item.observedAtMs = NOW - 300_001; },
    item => { item.state = 'unknown'; }
  ]) {
    const invalid = structuredClone(evidence);
    mutate(invalid);
    const result = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      classicProtectionEvidence: invalid,
      request: base,
      nowMs: NOW
    });
    assert.equal(result.reason, 'CLASSIC_PROTECTION_EVIDENCE_INVALID');
  }
});

test('collector rejects malformed rules and response bodies fail closed', async () => {
  for (const rules of [
    [{
      type: 'pull_request',
      ruleset_id: 7,
      parameters: {required_approving_review_count: -1}
    }],
    [{
      type: 'pull_request',
      parameters: {required_approving_review_count: 1, allowed_merge_methods: {}}
    }],
    [{
      type: 'required_status_checks',
      ruleset_id: 7,
      parameters: {required_status_checks: {}}
    }],
    [{
      type: 'required_status_checks',
      ruleset_id: 7,
      parameters: {
        required_status_checks: [{context: 'build-test', integration_id: 0}]
      }
    }],
    [{
      type: 'merge_queue',
      ruleset_id: 7,
      parameters: {merge_method: 'MERGE'}
    }],
    [{
      type: 'required_status_checks',
      ruleset_id: 7,
      parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [
          {context: 'same', integration_id: 1},
          {context: 'same', integration_id: 2}
        ]
      }
    }]
  ]) {
    const result = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      request: async url => url.includes('/rules/branches/main?')
        ? response(rules)
        : collectorRequest()(url),
      nowMs: NOW
    });
    assert.equal(result.valid, false);
  }

  const invalidDetail = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.endsWith('/rulesets/7')
      ? response({})
      : collectorRequest()(url),
    nowMs: NOW
  });
  assert.equal(invalidDetail.valid, false);

  const base = collectorRequest();
  const noQueue = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.includes('/rules/branches/main?')
      ? response([{
        type: 'pull_request',
        ruleset_id: 7,
        parameters: {required_approving_review_count: 1}
      }, {
        type: 'required_status_checks',
        ruleset_id: 7,
        parameters: {
          strict_required_status_checks_policy: false,
          required_status_checks: ONBOARDING_STACK_PROFILES['baseline-95-90']
            .checks.map(check => ({
              context: check.name,
              integration_id: check.appId
            }))
        }
      }])
      : base(url),
    nowMs: NOW
  });
  assert.equal(noQueue.valid, true, noQueue.reason);
  assert.equal(noQueue.metadata.protection.squashMergeQueue, false);
  assert.equal(noQueue.metadata.protection.mergeMethod, 'other');

  const validClassic = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.includes('/branches/main/protection')
      ? response({
        enforce_admins: {enabled: true},
        required_status_checks: {
          strict: true,
          checks: [{context: 'legacy-check', app_id: 9}]
        },
        required_pull_request_reviews: {
          required_approving_review_count: 2,
          bypass_pull_request_allowances: {users: [], teams: [], apps: []}
        }
      })
      : collectorRequest()(url),
    nowMs: NOW
  });
  assert.equal(validClassic.valid, true, validClassic.reason);
  assert.equal(validClassic.metadata.protection.requiredChecks[0].name,
    ONBOARDING_STACK_PROFILES['baseline-95-90'].checks[0].name);
  assert.equal(validClassic.metadata.protection.requiredChecks[1].name,
    'legacy-check');

  for (const classic of [
    [],
    {required_status_checks: {checks: [{context: 'broken', app_id: 0}]}},
    {
      enforce_admins: {enabled: false},
      required_pull_request_reviews: {
        required_approving_review_count: 1,
        bypass_pull_request_allowances: {users: [], teams: [], apps: []}
      }
    },
    {
      enforce_admins: {enabled: true},
      required_pull_request_reviews: {
        required_approving_review_count: 1,
        bypass_pull_request_allowances: {
          users: [{name: 'admin'}],
          teams: [],
          apps: []
        }
      }
    },
    {
      enforce_admins: {enabled: true},
      required_pull_request_reviews: {
        required_approving_review_count: -1,
        bypass_pull_request_allowances: {users: [], teams: [], apps: []}
      }
    }
  ]) {
    const result = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      request: async url => url.includes('/branches/main/protection')
        ? response(classic)
        : collectorRequest()(url),
      nowMs: NOW
    });
    assert.equal(result.valid, false);
  }

  for (const detail of [
    {id: 7, bypass_actors: [{actor_type: 'User'}]},
    {bypass_actors: []}
  ]) {
    const result = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      request: async url => url.endsWith('/rulesets/7')
        ? response(detail)
        : collectorRequest()(url),
      nowMs: NOW
    });
    assert.equal(result.valid, false);
  }

  const malformedResponses = [
    {status: 200, ok: true, headers: new Headers(), body: null},
    new Response('{', {status: 200}),
    new Response('x'.repeat(2 * 1024 * 1024 + 1), {status: 200}),
    {
      status: 200,
      ok: true,
      headers: new Headers(),
      body: {
        getReader() {
          let read = false;
          return {
            async read() {
              if (read) return {done: true};
              read = true;
              return {done: false, value: new Uint8Array(2 * 1024 * 1024 + 1)};
            },
            async cancel() {
              throw new Error('cancel failed');
            }
          };
        }
      }
    }
  ];
  for (const malformed of malformedResponses) {
    const result = await collectPublicOnboardingMetadata({
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      request: async url => url.endsWith('/synthetic/public-consumer')
        ? malformed
        : collectorRequest()(url),
      nowMs: NOW
    });
    assert.equal(result.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');
  }
});

test('collector rejects invalid arguments and malformed owner evidence', async () => {
  for (const input of [
    {repository: '', repositoryId: REPOSITORY_ID, nowMs: NOW},
    {repository: REPOSITORY, repositoryId: 0, nowMs: NOW},
    {repository: REPOSITORY, repositoryId: REPOSITORY_ID, nowMs: 1.5}
  ]) {
    assert.equal((await collectPublicOnboardingMetadata(input)).valid, false);
  }

  const collected = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: collectorRequest(),
    nowMs: NOW
  });
  for (const evidenceJson of [
    '',
    'x'.repeat(16_385),
    '{',
    '[]',
    '{"discovery":null,"evidence":{}}'
  ]) {
    const result = evaluateCollectedOnboarding({
      collected,
      evidenceJson,
      pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
      stackProfile: 'baseline-95-90',
      ownerAuthorized: true,
      nowMs: NOW
    });
    assert.equal(result.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');
  }

  const supplied = JSON.parse(ownerEvidence(collected));
  delete supplied.discovery.optInComponents;
  delete supplied.discovery.includeDependabot;
  supplied.discovery.migrationFreezeClear = true;
  supplied.discovery.requireExplicitApproval = true;
  supplied.discovery.requireStrictUpToDate = true;
  const optional = evaluateCollectedOnboarding({
    collected,
    evidenceJson: JSON.stringify(supplied),
    pinnedFactorySha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
    stackProfile: 'baseline-95-90',
    ownerAuthorized: true,
    nowMs: NOW
  });
  assert.equal(optional.stage0.valid, true, optional.stage0.reason);
});

test('collector normalizes unmilestoned issue and milestone-count edge cases', async () => {
  const base = collectorRequest();
  const result = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.includes('/issues?')
      ? response([{
        number: 2,
        title: 'Unmilestoned',
        state: 'open',
        milestone: null,
        body: null
      }])
      : url.includes('/milestones?')
        ? response([{
          number: 1,
          title: 'Ready',
          state: 'open',
          description: READY_BODY,
          open_issues: 0,
          closed_issues: 0
        }])
        : base(url),
    nowMs: NOW
  });
  assert.equal(result.valid, true, result.reason);
  assert.equal(result.metadata.issues[0].body, '');
  assert.equal(result.metadata.issues[0].milestoneNumber, null);

  const mismatch = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.includes('/milestones?')
      ? response([{
        number: 1,
        title: 'Ready',
        state: 'open',
        description: READY_BODY,
        open_issues: 9,
        closed_issues: 0
      }])
      : base(url),
    nowMs: NOW
  });
  assert.equal(mismatch.reason, 'DISCOVERY_INVENTORY_INCOMPLETE');
});

test('review artifacts block invalid stage results without exposing issue bodies', () => {
  const directory = `.local/onboarding-collector-blocked-${process.pid}`;
  try {
    for (const result of [
      {},
      {stage0: {valid: false, reason: 'BLOCKED', remediationItems: ['fix']},
        stage1: {valid: true, plannedFiles: []}},
      {stage0: {valid: true}, stage1: {
        valid: false,
        reason: 'PLAN_BLOCKED',
        plannedFiles: []
      }},
      {stage0: {valid: true}, stage1: {valid: true, plannedFiles: null}}
    ]) {
      assert.equal(writeReviewArtifacts(result, directory), false);
      const report = JSON.parse(readFileSync(`${directory}/report.json`, 'utf8'));
      assert.equal(report.valid, false);
      assert.doesNotMatch(JSON.stringify(report), /Complete metadata|READY_BODY/);
      if (result.stage1?.valid === false) {
        assert.equal(report.reason, 'PLAN_BLOCKED');
      }
    }
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('collector retains all planned-path collision shapes', async () => {
  const base = collectorRequest();
  const result = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: async url => url.includes('/git/trees/')
      ? response({
        sha: TREE,
        truncated: false,
        tree: [
          {path: '.github', type: 'blob', sha: BLOB},
          {path: '.vscode', type: 'commit', sha: HEAD},
          {path: '.GitHub/copilot.yml', type: 'blob', sha: BLOB},
          {path: 'ordinary.txt', type: 'blob', sha: BLOB}
        ]
      })
      : base(url),
    nowMs: NOW
  });
  assert.equal(result.valid, true, result.reason);
  assert.deepEqual(result.metadata.existingFiles, [
    '.github',
    '.vscode',
    '.GitHub/copilot.yml'
  ]);
});

test('CLI collector runner writes deterministic artifacts and output state', async () => {
  const collected = await collectPublicOnboardingMetadata({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    request: collectorRequest(),
    nowMs: NOW
  });
  const directory = `.local/onboarding-runner-${process.pid}`;
  const output = `${directory}/github-output.txt`;
  const baseRequest = collectorRequest();
  let sawAuthorization = false;
  const request = async (url, options) => {
    sawAuthorization ||= options.headers.authorization === 'Bearer synthetic-token';
    assert.equal(options.headers['user-agent'],
      'softwarefactory-onboarding-collector');
    return baseRequest(url);
  };
  try {
    mkdirSync(directory, {recursive: true});
    const eventPath = `${directory}/event.json`;
    writeFileSync(eventPath, JSON.stringify({
      inputs: {
        target_repository: REPOSITORY,
        target_repository_id: String(REPOSITORY_ID),
        pinned_factory_sha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
        stack_profile: 'baseline-95-90',
        owner_authorized: true
      }
    }), 'utf8');
    const ready = await runCollector({
      environment: {
        GITHUB_EVENT_PATH: eventPath,
        FACTORY_GHAW_ONBOARDING_EVALUATION_EVIDENCE: ownerEvidence(collected),
        TARGET_REPOSITORY_READ_TOKEN: 'synthetic-token',
        RUNNER_TEMP: directory,
        GITHUB_OUTPUT: output
      },
      request,
      nowMs: NOW
    });
    assert.equal(ready, true);
    assert.equal(sawAuthorization, true);
    assert.match(readFileSync(output, 'utf8'), /ready=true/);

    for (const ownerAuthorized of ['true', false, 'false', undefined]) {
      const inputs = {
        target_repository: REPOSITORY,
        target_repository_id: String(REPOSITORY_ID),
        pinned_factory_sha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
        stack_profile: 'baseline-95-90'
      };
      if (ownerAuthorized !== undefined) inputs.owner_authorized = ownerAuthorized;
      writeFileSync(eventPath, JSON.stringify({inputs}), 'utf8');
      const expected = ownerAuthorized === 'true';
      const ready = await runCollector({
        environment: {
          GITHUB_EVENT_PATH: eventPath,
          FACTORY_GHAW_ONBOARDING_EVALUATION_EVIDENCE: ownerEvidence(collected),
          ONBOARDING_OWNER_AUTHORIZED: 'true',
          TARGET_REPOSITORY_READ_TOKEN: 'synthetic-token',
          RUNNER_TEMP: directory
        },
        request,
        nowMs: NOW
      });
      assert.equal(ready, expected, String(ownerAuthorized));
      if (!expected) {
        const report = JSON.parse(readFileSync(
          `${directory}/softwarefactory-onboarding-review/report.json`,
          'utf8'
        ));
        assert.equal(report.reason, 'ONBOARDING_OWNER_AUTHORIZATION_REQUIRED');
      }
    }

    writeFileSync(eventPath, JSON.stringify({
      inputs: {
        target_repository: REPOSITORY,
        target_repository_id: String(REPOSITORY_ID),
        pinned_factory_sha: PUBLISHED_REUSABLE_WORKFLOW_PIN_SHA,
        stack_profile: 'baseline-95-90',
        owner_authorized: true
      }
    }), 'utf8');
    for (const targetOverride of [
      {TARGET_REPOSITORY: 'synthetic/other-consumer'},
      {TARGET_REPOSITORY_ID: String(REPOSITORY_ID + 1)}
    ]) {
      const mismatched = await runCollector({
        environment: {
          GITHUB_EVENT_PATH: eventPath,
          FACTORY_GHAW_ONBOARDING_EVALUATION_EVIDENCE: ownerEvidence(collected),
          RUNNER_TEMP: directory,
          ...targetOverride
        },
        request: async () =>
          assert.fail('mismatched dispatch target must not be collected'),
        nowMs: NOW
      });
      assert.equal(mismatched, false);
      const report = JSON.parse(readFileSync(
        `${directory}/softwarefactory-onboarding-review/report.json`,
        'utf8'
      ));
      assert.equal(report.reason, 'DISPATCH_TARGET_MISMATCH');
    }

    writeFileSync(eventPath, '{', 'utf8');
    assert.equal(await runCollector({
      environment: {GITHUB_EVENT_PATH: eventPath},
      request: async () => assert.fail('malformed event metadata must not be collected'),
      nowMs: NOW
    }), false);

    const blocked = await runCollector({
      environment: {
        TARGET_REPOSITORY: REPOSITORY,
        TARGET_REPOSITORY_ID: String(REPOSITORY_ID),
        RUNNER_TEMP: directory
      },
      request: baseRequest,
      nowMs: NOW
    });
    assert.equal(blocked, false);
    assert.equal(await runCollector({
      environment: {
        TARGET_REPOSITORY: REPOSITORY,
        TARGET_REPOSITORY_ID: String(REPOSITORY_ID)
      },
      request: baseRequest
    }), false);
  } finally {
    rmSync(directory, {recursive: true, force: true});
    rmSync('softwarefactory-onboarding-review', {recursive: true, force: true});
  }
});

test('CLI entry point marks failed collection while preserving successful exit state', async () => {
  const processRef = {};
  assert.equal(await main(async () => true, processRef), true);
  assert.equal(Object.hasOwn(processRef, 'exitCode'), false);
  assert.equal(await main(async () => false, processRef), false);
  assert.equal(processRef.exitCode, 1);
  assert.equal(await runMainWhenInvoked({argv: []}), false);
  const syntheticScript = '/synthetic/collector.mjs';
  assert.equal(await runMainWhenInvoked({
    argv: ['node', syntheticScript],
    moduleUrl: pathToFileURL(syntheticScript).href,
    run: async () => true
  }), true);
});
