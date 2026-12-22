import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  EXACT_PROTECTED_CONTROL_PLANE_PATHS,
  parseRepositoryGatePolicyJson
} from '../../tools/engineering-factory/anti-rogue-audit.mjs';
import {
  GITHUB_ACTIONS_APP_ID,
  GITHUB_CODE_SCANNING_APP_ID,
  MAX_ENQUEUE_PER_TICK,
  PROTECTED_CONTROL_PLANE_PREFIXES,
  SOFTWARE_FACTORY_REPO,
  SOFTWARE_FACTORY_REPO_ID,
  evaluateAutomodePullRequests,
  isProtectedAutomodePath,
  resolveAutomodePolicy
} from '../../tools/engineering-factory/automode-enqueuer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const workflowPath = join(here, '..', '..', '.github', 'workflows', 'factory-automode-enqueue.yml');
const checkedInPolicyPath = join(here, '..', '..', '.github', 'softwarefactory-policy.json');

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const OLD_SHA = 'c'.repeat(40);

const CLEAR_COPILOT_BODY = [
  '<!-- ccr-overview-v2 -->',
  '### 🟢 Approval recommended',
  '',
  '**No open issues** 🎉'
].join('\n');

const ACTIONABLE_COPILOT_BODY = [
  '<!-- ccr-overview-v2 -->',
  '### 🟡 Changes recommended',
  '',
  '<details><summary><strong>1 open issue</strong></summary>Fix validation.</details>'
].join('\n');

function makePassingChecks(headSha = HEAD_A, useAnalyzePair = false) {
  const base = [
    {name: 'build-test', status: 'completed', conclusion: 'success', appId: GITHUB_ACTIONS_APP_ID, headSha},
    {
      name: 'upload-coverage-javascript',
      status: 'completed',
      conclusion: 'success',
      appId: GITHUB_ACTIONS_APP_ID,
      headSha
    },
    {
      name: 'windows-aspire-runtime',
      status: 'completed',
      conclusion: 'success',
      appId: GITHUB_ACTIONS_APP_ID,
      headSha
    },
    {
      name: 'copilot-pull-request-reviewer',
      status: 'completed',
      conclusion: 'success',
      appId: GITHUB_ACTIONS_APP_ID,
      headSha
    }
  ];
  if (useAnalyzePair) {
    base.push(
      {
        name: 'Analyze (javascript-typescript)',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        appId: GITHUB_ACTIONS_APP_ID,
        headSha
      },
      {
        name: 'Analyze (actions)',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        appId: GITHUB_ACTIONS_APP_ID,
        headSha
      }
    );
  } else {
    base.push({
      name: 'CodeQL',
      status: 'completed',
      conclusion: 'success',
      appId: GITHUB_CODE_SCANNING_APP_ID,
      headSha
    });
  }
  return base;
}

function makeEligiblePr(overrides = {}) {
  const number = overrides.number ?? 180;
  const headRefOid = overrides.headRefOid ?? HEAD_A;
  const artifactSha = typeof headRefOid === 'string' && /^[0-9a-f]{40}$/.test(headRefOid) ? headRefOid : HEAD_A;
  return {
    id: `PR_kwDOV7Loe88AAAA${String(number).padStart(6, '0')}`,
    number,
    state: 'OPEN',
    isDraft: false,
    baseRefName: 'main',
    headRepositoryId: SOFTWARE_FACTORY_REPO_ID,
    headRefOid,
    mergeQueueEntry: null,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    authorLogin: 'copilot-swe-agent',
    authorIsBot: true,
    changedFilesComplete: true,
    files: ['tools/engineering-factory/curated-lessons.mjs'],
    reviewThreadsComplete: true,
    unresolvedThreadCount: 0,
    reviewsComplete: true,
    reviews: [
      {
        id: 5001,
        reviewerLogin: 'copilot-pull-request-reviewer',
        reviewerIsBot: true,
        state: 'COMMENTED',
        commitOid: artifactSha,
        body: CLEAR_COPILOT_BODY
      }
    ],
    checkRunsComplete: true,
    statusCheckRollupState: 'SUCCESS',
    checkRuns: makePassingChecks(artifactSha),
    ...overrides
  };
}

function makeInput(pullRequests = [makeEligiblePr()], overrides = {}) {
  return {
    repository: SOFTWARE_FACTORY_REPO,
    repositoryId: SOFTWARE_FACTORY_REPO_ID,
    killSwitchActive: false,
    automodeEnabled: true,
    pullRequests,
    ...overrides
  };
}

test('exports frozen protected control-plane prefixes and enforces kill-switch, main health, and repository scope', () => {
  assert.equal(Object.isFrozen(PROTECTED_CONTROL_PLANE_PREFIXES), true);
  for (const exactPath of EXACT_PROTECTED_CONTROL_PLANE_PATHS) {
    assert.equal(PROTECTED_CONTROL_PLANE_PREFIXES.includes(exactPath), true);
  }
  assert.deepEqual(PROTECTED_CONTROL_PLANE_PREFIXES, [
    '.github/workflows/',
    'config/',
    'SECURITY.md',
    'docs/policy.md',
    'docs/engineering-standards.md',
    'tools/engineering-factory/core.mjs',
    'tools/engineering-factory/protected-squash.mjs',
    'tools/engineering-factory/protected-paths.mjs',
    'tools/engineering-factory/platform-merge-gates.mjs',
    'tools/engineering-factory/coverage-evidence.mjs',
    'tools/engineering-factory/budget.mjs',
    'tools/engineering-factory/anti-rogue-audit.mjs',
    'tools/engineering-factory/main-code-scanning.mjs',
    'tools/engineering-factory/cloud-agent-admission.mjs',
    'tools/engineering-factory/gh-aw-lock-verifier.mjs',
    '.github/softwarefactory-policy.json',
    '.github/github-app.yml',
    'CODEOWNERS',
    '.github/CODEOWNERS',
    'docs/CODEOWNERS',
    'package.json',
    'package-lock.json',
    'global.json',
    'apphost.cs',
    'tools/engineering-factory/review-history.mjs',
    'tools/engineering-factory/pull-signals.mjs',
    'tools/engineering-factory/no-python-guard.mjs',
    'tests/engineering-factory/coverage-reporter.mjs',
    'tools/engineering-factory/review-batch.mjs',
    'tools/engineering-factory/automode-enqueuer.mjs',
    'tools/engineering-factory/main-health-audit.mjs'
  ]);
  assert.equal(MAX_ENQUEUE_PER_TICK, 5);

  const killed = evaluateAutomodePullRequests(makeInput([makeEligiblePr()], {killSwitchActive: true}));
  assert.equal(Object.isFrozen(killed), true);
  assert.deepEqual(killed, {
    active: false,
    reason: 'AUTOMODE_DISABLED',
    enqueue: [],
    updateBranch: [],
    decisions: []
  });

  const disabled = evaluateAutomodePullRequests(makeInput([makeEligiblePr()], {automodeEnabled: false}));
  assert.equal(disabled.active, false);
  assert.equal(disabled.reason, 'AUTOMODE_DISABLED');

  const wrongSlug = evaluateAutomodePullRequests(makeInput([makeEligiblePr()], {repository: 'other/repo', mainHealthy: false}));
  assert.equal(wrongSlug.active, false);
  assert.equal(wrongSlug.reason, 'UNTRUSTED_REPOSITORY');

  const wrongId = evaluateAutomodePullRequests(makeInput([makeEligiblePr()], {repositoryId: 999}));
  assert.equal(wrongId.active, false);
  assert.equal(wrongId.reason, 'UNTRUSTED_REPOSITORY');

  const unhealthyMain = evaluateAutomodePullRequests(makeInput([makeEligiblePr()], {mainHealthy: false}));
  assert.deepEqual(unhealthyMain, {
    active: false,
    reason: 'MAIN_UNHEALTHY',
    enqueue: [],
    updateBranch: [],
    decisions: []
  });

  const healthyMainExplicit = evaluateAutomodePullRequests(
    makeInput([makeEligiblePr()], {mainHealthy: true, branchUpdateSupported: true})
  );
  assert.equal(healthyMainExplicit.active, true);
  assert.equal(healthyMainExplicit.enqueue.length, 1);

  const defaultsOmitted = evaluateAutomodePullRequests({
    repository: SOFTWARE_FACTORY_REPO,
    repositoryId: SOFTWARE_FACTORY_REPO_ID,
    pullRequests: [makeEligiblePr()]
  });
  assert.equal(defaultsOmitted.active, true);
  assert.equal(defaultsOmitted.enqueue.length, 1);
});

test('sorts PRs ascending for FIFO fairness, caps maxEnqueuePerTick, and suppresses BEHIND churn while enqueuing', () => {
  const prs = [
    makeEligiblePr({number: 186, mergeStateStatus: 'UNSTABLE', checkRuns: makePassingChecks(HEAD_A, true)}),
    makeEligiblePr({number: 182, mergeStateStatus: 'CLEAN'}),
    makeEligiblePr({number: 181, mergeStateStatus: 'BEHIND', checkRunsComplete: false, statusCheckRollupState: null}),
    makeEligiblePr({number: 184, mergeStateStatus: 'HAS_HOOKS'}),
    makeEligiblePr({number: 183, mergeStateStatus: 'BLOCKED'}),
    makeEligiblePr({number: 187, mergeStateStatus: 'CLEAN'}),
    makeEligiblePr({number: 185, mergeStateStatus: 'CLEAN'})
  ];
  const res = evaluateAutomodePullRequests(makeInput(prs));
  assert.equal(res.active, true);
  assert.equal(res.reason, 'EVALUATED');
  assert.deepEqual(res.enqueue.map(e => e.number), [182, 183, 184, 185, 186]);
  assert.deepEqual(res.updateBranch, []);
  assert.deepEqual(res.decisions, [
    {number: 181, action: 'SKIP', reason: 'BEHIND_DEFERRED'},
    {number: 182, action: 'ENQUEUE', reason: 'ELIGIBLE'},
    {number: 183, action: 'ENQUEUE', reason: 'ELIGIBLE'},
    {number: 184, action: 'ENQUEUE', reason: 'ELIGIBLE'},
    {number: 185, action: 'ENQUEUE', reason: 'ELIGIBLE'},
    {number: 186, action: 'ENQUEUE', reason: 'ELIGIBLE'},
    {number: 187, action: 'SKIP', reason: 'MAX_ENQUEUE_LIMIT_REACHED'}
  ]);

  // Custom maxEnqueuePerTick override
  const customCap = evaluateAutomodePullRequests(
    makeInput([makeEligiblePr({number: 190}), makeEligiblePr({number: 191})], {maxEnqueuePerTick: 1})
  );
  assert.deepEqual(customCap.enqueue.map(e => e.number), [190]);
  assert.equal(customCap.decisions[1].reason, 'MAX_ENQUEUE_LIMIT_REACHED');

  // When enqueue is empty, updates at most 1 lowest-numbered BEHIND branch
  const behindOnly = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        number: 195,
        headRefOid: HEAD_B,
        mergeStateStatus: 'BEHIND',
        reviews: [
          {
            id: 5010,
            reviewerLogin: 'copilot-pull-request-reviewer[bot]',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: HEAD_B,
            body: CLEAR_COPILOT_BODY
          }
        ]
      }),
      makeEligiblePr({
        number: 192,
        headRefOid: HEAD_A,
        mergeStateStatus: 'BEHIND',
        checkRunsComplete: false,
        statusCheckRollupState: 'PENDING',
        checkRuns: []
      })
    ])
  );
  assert.deepEqual(behindOnly.enqueue, []);
  assert.deepEqual(behindOnly.updateBranch, [{number: 192, expectedHeadOid: HEAD_A}]);
  assert.deepEqual(behindOnly.decisions, [
    {number: 192, action: 'UPDATE_BRANCH', reason: 'BEHIND_UPDATE_BRANCH'},
    {number: 195, action: 'SKIP', reason: 'BEHIND_DEFERRED'}
  ]);

  // When branchUpdateSupported is false, BEHIND PRs never emit updateBranch and skip with BRANCH_UPDATE_UNSUPPORTED
  const behindUnsupported = evaluateAutomodePullRequests(
    makeInput(
      [
        makeEligiblePr({
          number: 192,
          headRefOid: HEAD_A,
          mergeStateStatus: 'BEHIND',
          checkRunsComplete: false,
          statusCheckRollupState: 'PENDING',
          checkRuns: []
        }),
        makeEligiblePr({number: 193, mergeStateStatus: 'CLEAN'})
      ],
      {branchUpdateSupported: false}
    )
  );
  assert.deepEqual(behindUnsupported.enqueue.map(e => e.number), [193]);
  assert.deepEqual(behindUnsupported.updateBranch, []);
  assert.deepEqual(behindUnsupported.decisions, [
    {number: 192, action: 'SKIP', reason: 'BRANCH_UPDATE_UNSUPPORTED'},
    {number: 193, action: 'ENQUEUE', reason: 'ELIGIBLE'}
  ]);

  const behindOnlyUnsupported = evaluateAutomodePullRequests(
    makeInput(
      [
        makeEligiblePr({
          number: 196,
          headRefOid: HEAD_A,
          mergeStateStatus: 'BEHIND',
          checkRunsComplete: false,
          statusCheckRollupState: null,
          checkRuns: []
        })
      ],
      {branchUpdateSupported: false}
    )
  );
  assert.deepEqual(behindOnlyUnsupported.enqueue, []);
  assert.deepEqual(behindOnlyUnsupported.updateBranch, []);
  assert.deepEqual(behindOnlyUnsupported.decisions, [
    {number: 196, action: 'SKIP', reason: 'BRANCH_UPDATE_UNSUPPORTED'}
  ]);
});

test('enforces basic PR identity, same-repository origin, draft, queue, conflict, and changed-file path gates', () => {
  const cases = [
    [{id: 'bad-id'}, 'INVALID_PR_IDENTITY'],
    [{headRefOid: 'not-a-sha'}, 'INVALID_PR_IDENTITY'],
    [{state: 'CLOSED'}, 'NOT_OPEN'],
    [{isDraft: true}, 'DRAFT_PR'],
    [{mergeStateStatus: 'DRAFT'}, 'DRAFT_PR'],
    [{baseRefName: 'develop'}, 'NON_MAIN_BASE'],
    [{headRepositoryId: null}, 'UNTRUSTED_HEAD_REPOSITORY'],
    [{headRepositoryId: 999999}, 'UNTRUSTED_HEAD_REPOSITORY'],
    [{mergeQueueEntry: {id: 'MQE_123'}}, 'ALREADY_IN_MERGE_QUEUE'],
    [{mergeable: 'CONFLICTING'}, 'CONFLICTING'],
    [{mergeStateStatus: 'DIRTY'}, 'CONFLICTING'],
    [{mergeable: 'UNKNOWN'}, 'MERGE_STATE_UNKNOWN'],
    [{mergeStateStatus: 'UNKNOWN'}, 'MERGE_STATE_UNKNOWN'],
    [{changedFilesComplete: false}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: []}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['../config/policy.json']}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['./docs/readme.md']}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['/etc/passwd']}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['docs//readme.md']}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['docs\\readme.md']}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['docs/\u0000bad.md']}, 'CHANGED_FILES_INCOMPLETE'],
    [{files: ['']}, 'CHANGED_FILES_INCOMPLETE']
  ];
  for (const [patch, expectedReason] of cases) {
    const res = evaluateAutomodePullRequests(makeInput([makeEligiblePr(patch)]));
    assert.equal(res.enqueue.length, 0);
    assert.equal(res.decisions[0].reason, expectedReason);
  }
});

test('enforces anti-rogue protected control-plane circuit breaker across all prefixes and bot identities', () => {
  for (const prefix of PROTECTED_CONTROL_PLANE_PREFIXES) {
    const targetFile = prefix.endsWith('/') ? `${prefix}gate.yml` : prefix;
    const blocked = evaluateAutomodePullRequests(makeInput([makeEligiblePr({files: [targetFile]})]));
    assert.equal(blocked.enqueue.length, 0);
    assert.equal(blocked.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');
  }

  for (const extraProtected of [
    'Docs/Engineering-Standards.md',
    'security.md',
    '.github/SoftwareFactory-Policy.json',
    '.GitHub/CODEOWNERS',
    'codeowners',
    'Package.JSON',
    'Package-Lock.json',
    'GLOBAL.JSON',
    'AppHost.CS',
    'src/SoftwareFactory.Agents/SoftwareFactory.Agents.csproj',
    'tests/SoftwareFactory.Agents.Tests/SoftwareFactory.Agents.Tests.CSPROJ',
    'Directory.Build.props',
    'Directory.Packages.PROPS',
    'Directory.Build.targets',
    'src/SoftwareFactory.Agents/Directory.Build.TARGETS',
    'nuget.config',
    'NuGet.Config',
    'src/sub/NUGET.CONFIG',
    'packages.lock.json',
    'tests/SoftwareFactory.Agents.Tests/PACKAGES.LOCK.JSON',
    '.github/aw/dispatcher.lock.yml',
    '.github/aw/dispatcher.LOCK.YML',
    'ops/rulesets/main.json',
    'scripts/kill-switch.mjs'
  ]) {
    const blocked = evaluateAutomodePullRequests(makeInput([makeEligiblePr({files: [extraProtected]})]));
    assert.equal(blocked.enqueue.length, 0);
    assert.equal(blocked.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');
  }

  // Kaizen-only governed paths, partial filename lookalikes, and ordinary .cs implementation/test files remain eligible
  for (const unaffectedFiles of [
    ['tools/engineering-factory/consumer-onboarding.mjs'],
    [
      'src/SoftwareFactory.Agents/MafCli.cs',
      'src/SoftwareFactory.Agents/Workflows/SpecialistWorkflow.cs',
      'tests/SoftwareFactory.Agents.Tests/SpecialistWorkflowAndCliTests.cs',
      'src/custom-nuget.config',
      'src/custom-packages.lock.json'
    ]
  ]) {
    const nonControlPlaneModule = evaluateAutomodePullRequests(
      makeInput([makeEligiblePr({files: unaffectedFiles})])
    );
    assert.equal(nonControlPlaneModule.enqueue.length, 1);
  }

  // Case-folded path & bot login regex even when authorIsBot is false
  for (const botLogin of [
    'copilot-swe-agent',
    'custom-app[bot]',
    'anthropic-code-agent',
    'openai-code-agent',
    'github-actions'
  ]) {
    const blockedBot = evaluateAutomodePullRequests(
      makeInput([
        makeEligiblePr({
          authorLogin: botLogin,
          authorIsBot: false,
          files: ['.GitHub/Workflows/factory-automode-enqueue.yml']
        })
      ])
    );
    assert.equal(blockedBot.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');
  }

  // Blocked when reviewsComplete is false, stale human approval, bot approval, or dismissed/overturned human approval
  assert.equal(
    evaluateAutomodePullRequests(
      makeInput([makeEligiblePr({files: ['config/policy.json'], reviewsComplete: false})])
    ).decisions[0].reason,
    'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
  );

  const staleHumanApproval = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        files: ['config/policy.json'],
        reviews: [
          {
            id: 6001,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: OLD_SHA,
            body: 'Approved earlier commit'
          }
        ]
      })
    ])
  );
  assert.equal(staleHumanApproval.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

  const dismissedHumanApproval = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        files: ['config/policy.json'],
        reviews: [
          {
            id: 6002,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'LGTM'
          },
          {
            id: 6003,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'DISMISSED',
            commitOid: HEAD_A,
            body: ''
          }
        ]
      })
    ])
  );
  assert.equal(dismissedHumanApproval.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

  // Allowed when independent non-bot human explicitly APPROVED exact headRefOid (even with subsequent COMMENTED reply)
  const humanApprovedProtected = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        files: ['.github/workflows/factory-automode-enqueue.yml'],
        reviews: [
          {
            id: 6004,
            reviewerLogin: 'copilot-pull-request-reviewer',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: HEAD_A,
            body: CLEAR_COPILOT_BODY
          },
          {
            id: 6005,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Owner approved workflow change on exact head'
          },
          {
            id: 6006,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'COMMENTED',
            commitOid: HEAD_A,
            body: ''
          }
        ]
      })
    ])
  );
  assert.equal(humanApprovedProtected.enqueue.length, 1);

  // Human-authored (including Cloud Agent / Copilot worktree) PR touching protected path cannot bypass human approval
  for (const protectedFile of [
    'tools/engineering-factory/automode-enqueuer.mjs',
    '.github/workflows/factory-automode-enqueue.yml'
  ]) {
    const humanAuthorCopilotOnly = evaluateAutomodePullRequests(
      makeInput([
        makeEligiblePr({
          authorLogin: 'cyrusjamula',
          authorIsBot: false,
          files: [protectedFile]
        })
      ])
    );
    assert.equal(humanAuthorCopilotOnly.enqueue.length, 0);
    assert.equal(
      humanAuthorCopilotOnly.decisions[0].reason,
      'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
    );
  }

  // Self-approval or stale independent human approval on human-authored protected-path PR fails closed
  const humanAuthorSelfApproved = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        authorLogin: 'cyrusjamula',
        authorIsBot: false,
        files: ['tools/engineering-factory/automode-enqueuer.mjs'],
        reviews: [
          ...makeEligiblePr().reviews,
          {
            id: 6007,
            reviewerLogin: 'CyrusJamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Self approval'
          },
          {
            id: 6008,
            reviewerLogin: 'independent-maintainer',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: OLD_SHA,
            body: 'Approved older head'
          }
        ]
      })
    ])
  );
  assert.equal(humanAuthorSelfApproved.enqueue.length, 0);
  assert.equal(
    humanAuthorSelfApproved.decisions[0].reason,
    'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
  );

  // Human-authored protected-path PR passes only with an independent non-bot human APPROVED on exact headRefOid
  const humanAuthorIndependentHumanApproved = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        authorLogin: 'cyrusjamula',
        authorIsBot: false,
        files: ['tools/engineering-factory/automode-enqueuer.mjs'],
        reviews: [
          ...makeEligiblePr().reviews,
          {
            id: 6009,
            reviewerLogin: 'independent-maintainer',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Independent human approved exact head'
          }
        ]
      })
    ])
  );
  assert.equal(humanAuthorIndependentHumanApproved.enqueue.length, 1);

  // Even with independent human exact-head APPROVED, an actionable exact-head Copilot summary still blocks
  const humanApprovedButActionableCopilot = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        authorLogin: 'cyrusjamula',
        authorIsBot: false,
        files: ['tools/engineering-factory/automode-enqueuer.mjs'],
        reviews: [
          {
            id: 6010,
            reviewerLogin: 'copilot-pull-request-reviewer',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: HEAD_A,
            body: ACTIONABLE_COPILOT_BODY
          },
          {
            id: 6011,
            reviewerLogin: 'independent-maintainer',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Premature approval while summary finding open'
          }
        ]
      })
    ])
  );
  assert.equal(humanApprovedButActionableCopilot.enqueue.length, 0);
  assert.equal(humanApprovedButActionableCopilot.decisions[0].reason, 'COPILOT_SUMMARY_NOT_CLEAR');
});

test('enforces review threads, blocking/in-progress reviews, Copilot summary classification, and review_on_push:false rules', () => {
  assert.equal(
    evaluateAutomodePullRequests(makeInput([makeEligiblePr({reviewThreadsComplete: false})])).decisions[0].reason,
    'REVIEW_THREADS_INCOMPLETE'
  );
  assert.equal(
    evaluateAutomodePullRequests(makeInput([makeEligiblePr({unresolvedThreadCount: 1})])).decisions[0].reason,
    'UNRESOLVED_REVIEW_THREADS'
  );
  assert.equal(
    evaluateAutomodePullRequests(makeInput([makeEligiblePr({reviewsComplete: false})])).decisions[0].reason,
    'REVIEWS_INCOMPLETE'
  );

  // PENDING review blocks
  assert.equal(
    evaluateAutomodePullRequests(
      makeInput([
        makeEligiblePr({
          reviews: [
            ...makeEligiblePr().reviews,
            {
              id: 7001,
              reviewerLogin: 'reviewer-two',
              reviewerIsBot: false,
              state: 'PENDING',
              commitOid: null,
              body: ''
            }
          ]
        })
      ])
    ).decisions[0].reason,
    'CHANGES_REQUESTED'
  );

  // CHANGES_REQUESTED persists across non-decision COMMENTED replies, and clears only on subsequent APPROVED
  const crWithComment = makeEligiblePr({
    reviews: [
      ...makeEligiblePr().reviews,
      {
        id: 7002,
        reviewerLogin: 'reviewer-two',
        reviewerIsBot: false,
        state: 'CHANGES_REQUESTED',
        commitOid: HEAD_A,
        body: 'Please fix edge case'
      },
      {
        id: 7003,
        reviewerLogin: 'reviewer-two',
        reviewerIsBot: false,
        state: 'COMMENTED',
        commitOid: HEAD_A,
        body: 'Thanks for replying'
      }
    ]
  });
  assert.equal(evaluateAutomodePullRequests(makeInput([crWithComment])).decisions[0].reason, 'CHANGES_REQUESTED');

  crWithComment.reviews.push({
    id: 7004,
    reviewerLogin: 'reviewer-two',
    reviewerIsBot: false,
    state: 'APPROVED',
    commitOid: HEAD_A,
    body: 'Resolved'
  });
  assert.equal(evaluateAutomodePullRequests(makeInput([crWithComment])).enqueue.length, 1);

  // In-progress Copilot review check run names block
  for (const checkName of [
    'copilot-pull-request-reviewer',
    'Running Copilot Code Review',
    'Copilot Code Review'
  ]) {
    const inProg = makeEligiblePr({
      checkRuns: [
        ...makePassingChecks(HEAD_A).filter(c => c.name !== 'copilot-pull-request-reviewer'),
        {name: checkName, status: 'in_progress', conclusion: null, appId: GITHUB_ACTIONS_APP_ID, headSha: HEAD_A}
      ]
    });
    assert.equal(
      evaluateAutomodePullRequests(makeInput([inProg])).decisions[0].reason,
      'COPILOT_REVIEW_IN_PROGRESS'
    );
  }

  // Exact-head Copilot summary classification blocks actionable and uncertain bodies
  for (const badBody of [ACTIONABLE_COPILOT_BODY, 'Plain non-overview comment']) {
    const nonClear = makeEligiblePr({
      reviews: [
        {
          id: 7010,
          reviewerLogin: 'copilot-pull-request-reviewer',
          reviewerIsBot: true,
          state: 'COMMENTED',
          commitOid: HEAD_A,
          body: badBody
        }
      ]
    });
    assert.equal(
      evaluateAutomodePullRequests(makeInput([nonClear])).decisions[0].reason,
      'COPILOT_SUMMARY_NOT_CLEAR'
    );
  }

  // review_on_push: false — actionable or uncertain prior-commit Copilot summary blocks without exact-head human approval
  for (const badBody of [ACTIONABLE_COPILOT_BODY, 'Plain non-overview comment']) {
    const priorCommitUnresolvedSummary = makeEligiblePr({
      headRefOid: HEAD_B,
      checkRuns: makePassingChecks(HEAD_B),
      reviews: [
        {
          id: 7020,
          reviewerLogin: 'copilot-pull-request-reviewer',
          reviewerIsBot: true,
          state: 'COMMENTED',
          commitOid: HEAD_A,
          body: badBody
        }
      ]
    });
    assert.equal(
      evaluateAutomodePullRequests(makeInput([priorCommitUnresolvedSummary])).decisions[0].reason,
      'COPILOT_SUMMARY_NOT_CLEAR'
    );
  }

  // Actionable prior-commit Copilot summary is allowed when an independent human explicitly APPROVED exact headRefOid
  const priorCommitHumanDispositioned = makeEligiblePr({
    headRefOid: HEAD_B,
    checkRuns: makePassingChecks(HEAD_B),
    reviews: [
      {
        id: 7020,
        reviewerLogin: 'copilot-pull-request-reviewer',
        reviewerIsBot: true,
        state: 'COMMENTED',
        commitOid: HEAD_A,
        body: ACTIONABLE_COPILOT_BODY
      },
      {
        id: 7024,
        reviewerLogin: 'cyrusjamula',
        reviewerIsBot: false,
        state: 'APPROVED',
        commitOid: HEAD_B,
        body: 'Verified summary finding fixed on HEAD_B'
      }
    ]
  });
  assert.equal(evaluateAutomodePullRequests(makeInput([priorCommitHumanDispositioned])).enqueue.length, 1);

  // Clear prior-commit or null-commit Copilot review NEVER carries forward to a new headRefOid (including BEHIND)
  for (const staleCommitOid of [HEAD_A, null]) {
    const staleClearCopilot = makeEligiblePr({
      headRefOid: HEAD_B,
      checkRuns: makePassingChecks(HEAD_B),
      reviews: [
        {
          id: 7025,
          reviewerLogin: 'copilot-pull-request-reviewer',
          reviewerIsBot: true,
          state: 'COMMENTED',
          commitOid: OLD_SHA,
          body: ACTIONABLE_COPILOT_BODY
        },
        {
          id: 7026,
          reviewerLogin: 'copilot-pull-request-reviewer[bot]',
          reviewerIsBot: true,
          state: 'COMMENTED',
          commitOid: staleCommitOid,
          body: CLEAR_COPILOT_BODY
        }
      ]
    });
    const staleRes = evaluateAutomodePullRequests(makeInput([staleClearCopilot]));
    assert.equal(staleRes.enqueue.length, 0);
    assert.equal(staleRes.decisions[0].reason, 'INDEPENDENT_REVIEW_REQUIRED');

    const staleBehindRes = evaluateAutomodePullRequests(
      makeInput([{...staleClearCopilot, mergeStateStatus: 'BEHIND'}])
    );
    assert.equal(staleBehindRes.updateBranch.length, 0);
    assert.equal(staleBehindRes.decisions[0].reason, 'INDEPENDENT_REVIEW_REQUIRED');
  }

  // Re-review on exact HEAD_B (COMMENTED or APPROVED with clear summary) satisfies exact-head independent review
  const exactHeadCopilotSupersedesPrior = makeEligiblePr({
    headRefOid: HEAD_B,
    checkRuns: makePassingChecks(HEAD_B),
    reviews: [
      {
        id: 7025,
        reviewerLogin: 'copilot-pull-request-reviewer',
        reviewerIsBot: true,
        state: 'COMMENTED',
        commitOid: HEAD_A,
        body: ACTIONABLE_COPILOT_BODY
      },
      {
        id: 7027,
        reviewerLogin: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        state: 'APPROVED',
        commitOid: HEAD_B,
        body: CLEAR_COPILOT_BODY
      }
    ]
  });
  assert.equal(evaluateAutomodePullRequests(makeInput([exactHeadCopilotSupersedesPrior])).enqueue.length, 1);

  // Dismissed Copilot review after an exact-head clear Copilot review (or lone DISMISSED) invalidates favorable review
  const loneDismissedCopilot = makeEligiblePr({
    reviews: [
      {
        id: 7027,
        reviewerLogin: 'copilot-pull-request-reviewer',
        reviewerIsBot: true,
        state: 'DISMISSED',
        commitOid: HEAD_A,
        body: ''
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([loneDismissedCopilot])).decisions[0].reason,
    'INDEPENDENT_REVIEW_REQUIRED'
  );

  const dismissedCopilotExact = makeEligiblePr({
    reviews: [
      {
        id: 7028,
        reviewerLogin: 'copilot-pull-request-reviewer',
        reviewerIsBot: true,
        state: 'COMMENTED',
        commitOid: HEAD_A,
        body: CLEAR_COPILOT_BODY
      },
      {
        id: 7029,
        reviewerLogin: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        state: 'DISMISSED',
        commitOid: HEAD_A,
        body: ''
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([dismissedCopilotExact])).decisions[0].reason,
    'INDEPENDENT_REVIEW_REQUIRED'
  );

  // Distinct DISMISSED Copilot review does NOT erase an active actionable exact-head Copilot summary even with human APPROVED
  const actionableThenDismissedPlusHumanApproved = makeEligiblePr({
    reviews: [
      {
        id: 7031,
        reviewerLogin: 'copilot-pull-request-reviewer',
        reviewerIsBot: true,
        state: 'COMMENTED',
        commitOid: HEAD_A,
        body: ACTIONABLE_COPILOT_BODY
      },
      {
        id: 7032,
        reviewerLogin: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        state: 'DISMISSED',
        commitOid: HEAD_A,
        body: ''
      },
      {
        id: 7033,
        reviewerLogin: 'cyrusjamula',
        reviewerIsBot: false,
        state: 'APPROVED',
        commitOid: HEAD_A,
        body: 'Human approved while exact-head actionable summary remained open'
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([actionableThenDismissedPlusHumanApproved])).decisions[0].reason,
    'COPILOT_SUMMARY_NOT_CLEAR'
  );

  // Bot login [bot] suffix normalization prevents self-review across GraphQL/REST bot login variants
  const botSelfReviewVariant = makeEligiblePr({
    authorLogin: 'copilot-pull-request-reviewer',
    authorIsBot: true,
    reviews: [
      {
        id: 7030,
        reviewerLogin: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        state: 'COMMENTED',
        commitOid: HEAD_A,
        body: CLEAR_COPILOT_BODY
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([botSelfReviewVariant])).decisions[0].reason,
    'INDEPENDENT_REVIEW_REQUIRED'
  );

  // Prior-commit human-only COMMENTED or stale human APPROVED without Copilot review blocks
  const staleHumanOnly = makeEligiblePr({
    authorLogin: 'cyrusjamula',
    authorIsBot: false,
    reviews: [
      {
        id: 7021,
        reviewerLogin: 'other-human',
        reviewerIsBot: false,
        state: 'APPROVED',
        commitOid: OLD_SHA,
        body: 'Old approval'
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([staleHumanOnly])).decisions[0].reason,
    'INDEPENDENT_REVIEW_REQUIRED'
  );

  // Self-review or spoofed non-bot copilot reviewer login blocks
  const selfOnly = makeEligiblePr({
    authorLogin: 'cyrusjamula',
    authorIsBot: false,
    reviews: [
      {
        id: 7022,
        reviewerLogin: 'CyrusJamula',
        reviewerIsBot: false,
        state: 'APPROVED',
        commitOid: HEAD_A,
        body: 'Self LGTM'
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([selfOnly])).decisions[0].reason,
    'INDEPENDENT_REVIEW_REQUIRED'
  );

  const spoofedCopilotNonBot = makeEligiblePr({
    authorLogin: 'cyrusjamula',
    authorIsBot: false,
    reviews: [
      {
        id: 7023,
        reviewerLogin: 'copilot-pull-request-reviewer',
        reviewerIsBot: false,
        state: 'COMMENTED',
        commitOid: HEAD_A,
        body: CLEAR_COPILOT_BODY
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([spoofedCopilotNonBot])).decisions[0].reason,
    'INDEPENDENT_REVIEW_REQUIRED'
  );
});

test('protected workflow A to B requires a fresh exact-head owner approval in an evolving receipt', () => {
  const policy = JSON.parse(readFileSync(checkedInPolicyPath, 'utf8'));
  const copilotReview = head => ({
    id: head === HEAD_A ? 7101 : 7102,
    reviewerLogin: 'copilot-pull-request-reviewer[bot]',
    reviewerIsBot: true,
    state: 'COMMENTED',
    commitOid: head,
    body: CLEAR_COPILOT_BODY
  });
  const ownerReview = (id, head, reviewer = 'cyrusjamula') => ({
    id,
    reviewerLogin: reviewer,
    reviewerIsBot: false,
    state: 'APPROVED',
    commitOid: head,
    body: 'Exact-head protected workflow owner approval'
  });
  const protectedPr = (head, reviews) => makeEligiblePr({
    headRefOid: head,
    files: ['.github/workflows/factory-automode-enqueue.yml'],
    reviews,
    checkRuns: makePassingChecks(head)
  });
  const evaluate = pr => evaluateAutomodePullRequests(makeInput([pr], {policy}));

  const approvedA = evaluate(protectedPr(HEAD_A, [copilotReview(HEAD_A), ownerReview(7103, HEAD_A)]));
  assert.equal(approvedA.decisions[0].reason, 'ELIGIBLE');
  assert.deepEqual(approvedA.reviewEvidence[0], {
    number: 180,
    headSha: HEAD_A,
    protectedPaths: ['.github/workflows/factory-automode-enqueue.yml'],
    requiredOwners: [{path: '.github/workflows/factory-automode-enqueue.yml', owners: ['cyrusjamula']}],
    reviewBindings: [
      {
        reviewId: 7101,
        reviewer: 'copilot-pull-request-reviewer[bot]',
        reviewerIsBot: true,
        state: 'COMMENTED',
        reviewedHeadSha: HEAD_A,
        independent: true,
        owner: null,
        allowlisted: true
      },
      {
        reviewId: 7103,
        reviewer: 'cyrusjamula',
        reviewerIsBot: false,
        state: 'APPROVED',
        reviewedHeadSha: HEAD_A,
        independent: true,
        owner: 'cyrusjamula',
        allowlisted: true
      }
    ]
  });

  const staleAOnB = evaluate(protectedPr(HEAD_B, [
    copilotReview(HEAD_B),
    ownerReview(7103, HEAD_A)
  ]));
  assert.equal(staleAOnB.enqueue.length, 0);
  assert.equal(staleAOnB.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');
  assert.equal(staleAOnB.reviewEvidence[0].reviewBindings[1].reviewedHeadSha, HEAD_A);

  const nonOwnerOnB = evaluate(protectedPr(HEAD_B, [
    copilotReview(HEAD_B),
    ownerReview(7104, HEAD_B, 'independent-maintainer')
  ]));
  assert.equal(nonOwnerOnB.enqueue.length, 0);
  assert.equal(nonOwnerOnB.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

  const freshOwnerOnB = evaluate(protectedPr(HEAD_B, [
    copilotReview(HEAD_B),
    ownerReview(7103, HEAD_A),
    ownerReview(7104, HEAD_B)
  ]));
  assert.equal(freshOwnerOnB.decisions[0].reason, 'ELIGIBLE');
  assert.equal(freshOwnerOnB.reviewEvidence[0].headSha, HEAD_B);
  assert.equal(freshOwnerOnB.reviewEvidence[0].reviewBindings[1].reviewId, 7104);
  assert.equal(freshOwnerOnB.reviewEvidence[0].reviewBindings[1].owner, 'cyrusjamula');
});

test('rejects mixed, duplicate, and decreasing review sequences before any PR decision', () => {
  const base = makeEligiblePr();
  const clear = base.reviews[0];
  const invalidHistories = [
    [{...clear, id: 7201, sequence: 1},
      {...clear, id: 7202, state: 'APPROVED', reviewerLogin: 'reviewer-two'}],
    [{...clear, id: 7203, sequence: 1},
      {...clear, id: 7204, sequence: 1, state: 'APPROVED', reviewerLogin: 'reviewer-two'}],
    [{...clear, id: 7205, sequence: 2, state: 'CHANGES_REQUESTED'},
      {...clear, id: 7206, sequence: 1, state: 'APPROVED', reviewerLogin: 'reviewer-two'}]
  ];
  for (const reviews of invalidHistories) {
    const result = evaluateAutomodePullRequests(makeInput([makeEligiblePr({reviews})]));
    assert.equal(result.enqueue.length, 0);
    assert.equal(result.decisions[0].reason, 'REVIEWS_INCOMPLETE');
  }
  const conflictingClassification = evaluateAutomodePullRequests(makeInput([makeEligiblePr({
    reviews: [
      {...base.reviews[0], id: 7207, sequence: 1, reviewerLogin: 'independent-human',
        reviewerIsBot: false, state: 'APPROVED'},
      {...base.reviews[0], id: 7208, sequence: 2, reviewerLogin: 'independent-human',
        reviewerIsBot: true, state: 'DISMISSED'}
    ]
  })]));
  assert.equal(conflictingClassification.enqueue.length, 0);
  assert.equal(conflictingClassification.decisions[0].reason, 'REVIEWS_INCOMPLETE');
});

test('enforces exact-head required Actions checks, CodeQL checks, appId trust, and rollup status', () => {
  assert.equal(
    evaluateAutomodePullRequests(makeInput([makeEligiblePr({checkRunsComplete: false})])).decisions[0].reason,
    'CHECK_RUNS_INCOMPLETE'
  );
  assert.equal(
    evaluateAutomodePullRequests(makeInput([makeEligiblePr({statusCheckRollupState: 'PENDING'})])).decisions[0].reason,
    'STATUS_ROLLUP_NOT_SUCCESS'
  );
  assert.equal(
    evaluateAutomodePullRequests(makeInput([makeEligiblePr({statusCheckRollupState: null})])).decisions[0].reason,
    'STATUS_ROLLUP_NOT_SUCCESS'
  );

  // Missing required Actions check or wrong headSha
  for (const missing of ['build-test', 'upload-coverage-javascript', 'windows-aspire-runtime']) {
    const withoutReq = makeEligiblePr({
      checkRuns: makePassingChecks(HEAD_A).map(c => (c.name === missing ? {...c, headSha: OLD_SHA} : c))
    });
    assert.equal(
      evaluateAutomodePullRequests(makeInput([withoutReq])).decisions[0].reason,
      'REQUIRED_CHECKS_INCOMPLETE'
    );
  }

  // Duplicate required check where second run failed or is in_progress must fail closed
  const failedReq = makeEligiblePr({
    checkRuns: [
      ...makePassingChecks(HEAD_A),
      {name: 'build-test', status: 'completed', conclusion: 'failure', appId: GITHUB_ACTIONS_APP_ID, headSha: HEAD_A}
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([failedReq])).decisions[0].reason,
    'REQUIRED_CHECKS_INCOMPLETE'
  );

  const queuedCodeql = makeEligiblePr({
    checkRuns: [
      ...makePassingChecks(HEAD_A),
      {name: 'Analyze (csharp)', status: 'queued', conclusion: null, appId: GITHUB_ACTIONS_APP_ID, headSha: HEAD_A}
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([queuedCodeql])).decisions[0].reason,
    'CODEQL_CHECKS_INCOMPLETE'
  );

  // Missing CodeQL or partial Analyze without Analyze (actions) fails closed
  const partialAnalyzeOnly = makeEligiblePr({
    checkRuns: [
      ...makePassingChecks(HEAD_A).filter(c => c.name !== 'CodeQL'),
      {
        name: 'Analyze (javascript-typescript)',
        status: 'completed',
        conclusion: 'success',
        appId: GITHUB_ACTIONS_APP_ID,
        headSha: HEAD_A
      }
    ]
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([partialAnalyzeOnly])).decisions[0].reason,
    'CODEQL_CHECKS_INCOMPLETE'
  );

  // Untrusted appId on Actions check or CodeQL check fails closed
  const untrustedActions = makeEligiblePr({
    checkRuns: makePassingChecks(HEAD_A).map(c => (c.name === 'build-test' ? {...c, appId: 57789} : c))
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([untrustedActions])).decisions[0].reason,
    'UNTRUSTED_CHECK_APP'
  );

  const untrustedCodeql = makeEligiblePr({
    checkRuns: makePassingChecks(HEAD_A).map(c => (c.name === 'CodeQL' ? {...c, appId: 12345} : c))
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([untrustedCodeql])).decisions[0].reason,
    'UNTRUSTED_CHECK_APP'
  );

  // CodeQL check from GITHUB_ACTIONS_APP_ID (15368) + unrelated optional skipped check passes
  const actionsCodeqlAndSkippedOptional = makeEligiblePr({
    checkRuns: [
      ...makePassingChecks(HEAD_A).map(c => (c.name === 'CodeQL' ? {...c, appId: GITHUB_ACTIONS_APP_ID} : c)),
      {name: 'inventory', status: 'completed', conclusion: 'skipped', appId: GITHUB_ACTIONS_APP_ID, headSha: HEAD_A}
    ]
  });
  assert.equal(evaluateAutomodePullRequests(makeInput([actionsCodeqlAndSkippedOptional])).enqueue.length, 1);
});

test('fails closed on malformed inputs, duplicate PR numbers, proxies, getters, sparse arrays, and prototype pollution', () => {
  const invalidInputs = [
    null,
    undefined,
    [],
    'bad',
    {...makeInput(), extra: true},
    {...makeInput(), [Symbol('s')]: 1},
    {repository: SOFTWARE_FACTORY_REPO, repositoryId: SOFTWARE_FACTORY_REPO_ID},
    makeInput([], {repository: 123}),
    makeInput([], {repositoryId: '1471342715'}),
    makeInput([], {killSwitchActive: 'true'}),
    makeInput([], {automodeEnabled: 1}),
    makeInput([], {maxEnqueuePerTick: 0}),
    makeInput([], {maxEnqueuePerTick: 6}),
    makeInput([], {mainHealthy: 'bad'}),
    makeInput([], {mainHealthy: 1}),
    makeInput([], {branchUpdateSupported: 'bad'}),
    makeInput([], {branchUpdateSupported: null}),
    makeInput('not-array'),
    makeInput([null]),
    makeInput([makeEligiblePr({number: 1}), makeEligiblePr({number: 1})]),
    makeInput([makeEligiblePr({number: 0})]),
    makeInput([makeEligiblePr({id: 123})]),
    makeInput([makeEligiblePr({state: 1})]),
    makeInput([makeEligiblePr({isDraft: 'no'})]),
    makeInput([makeEligiblePr({baseRefName: null})]),
    makeInput([makeEligiblePr({headRepositoryId: -1})]),
    makeInput([makeEligiblePr({headRefOid: 123})]),
    makeInput([makeEligiblePr({mergeQueueEntry: {id: '1', extra: 2}})]),
    makeInput([makeEligiblePr({mergeable: 'INVALID'})]),
    makeInput([makeEligiblePr({mergeStateStatus: 'INVALID'})]),
    makeInput([makeEligiblePr({authorLogin: 123})]),
    makeInput([makeEligiblePr({authorLogin: ' invalid'})]),
    makeInput([makeEligiblePr({authorIsBot: 'yes'})]),
    makeInput([makeEligiblePr({changedFilesComplete: 1})]),
    makeInput([makeEligiblePr({files: 'bad'})]),
    makeInput([makeEligiblePr({reviewThreadsComplete: null})]),
    makeInput([makeEligiblePr({unresolvedThreadCount: -1})]),
    makeInput([makeEligiblePr({reviewsComplete: 0})]),
    makeInput([makeEligiblePr({reviews: 'bad'})]),
    makeInput([makeEligiblePr({checkRunsComplete: null})]),
    makeInput([makeEligiblePr({statusCheckRollupState: 123})]),
    makeInput([makeEligiblePr({checkRuns: 'bad'})]),
    makeInput([makeEligiblePr({reviews: [null]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], id: 0}]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], reviewerLogin: ''}]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], reviewerIsBot: 1}]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], state: 'UNKNOWN'}]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], commitOid: 'short'}]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], body: 123}]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], body: 'a\u0000b'}]})]),
    makeInput([makeEligiblePr({reviews: [{...makeEligiblePr().reviews[0], body: 'x'.repeat(65537)}]})]),
    makeInput([makeEligiblePr({checkRuns: [null]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], name: ''}]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], status: 123}]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], status: 'bad'}]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], conclusion: null}]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], conclusion: 'bad'}]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], status: 'queued', conclusion: 'success'}]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], appId: -1}]})]),
    makeInput([makeEligiblePr({checkRuns: [{...makePassingChecks()[0], headSha: 'bad'}]})])
  ];

  for (const bad of invalidInputs) {
    const res = evaluateAutomodePullRequests(bad);
    assert.equal(res.active, false);
    assert.equal(res.reason, 'INVALID_INPUT');
  }

  let traps = 0;
  const boom = () => {
    traps++;
    throw new Error('trap invoked');
  };
  const handler = {get: boom, has: boom, ownKeys: boom, getOwnPropertyDescriptor: boom, getPrototypeOf: boom};
  assert.equal(evaluateAutomodePullRequests(new Proxy(makeInput(), handler)).reason, 'INVALID_INPUT');

  const withProxyArray = makeInput();
  withProxyArray.pullRequests = new Proxy([], handler);
  assert.equal(evaluateAutomodePullRequests(withProxyArray).reason, 'INVALID_INPUT');

  const sparsePrs = makeInput(new Array(2));
  assert.equal(evaluateAutomodePullRequests(sparsePrs).reason, 'INVALID_INPUT');

  const getterArrayEl = makeInput([makeEligiblePr()]);
  Object.defineProperty(getterArrayEl.pullRequests, 0, {get: boom, enumerable: true});
  assert.equal(evaluateAutomodePullRequests(getterArrayEl).reason, 'INVALID_INPUT');

  const nonEnumKey = makeInput([]);
  Object.defineProperty(nonEnumKey, 'repository', {value: SOFTWARE_FACTORY_REPO, enumerable: false});
  assert.equal(evaluateAutomodePullRequests(nonEnumKey).reason, 'INVALID_INPUT');

  const oversized = makeInput(Array.from({length: 101}, (_, i) => makeEligiblePr({number: i + 1})));
  assert.equal(evaluateAutomodePullRequests(oversized).reason, 'INVALID_INPUT');

  try {
    Object.defineProperty(Object.prototype, 'killSwitchActive', {get: boom, configurable: true});
    assert.equal(
      evaluateAutomodePullRequests({
        repository: SOFTWARE_FACTORY_REPO,
        repositoryId: SOFTWARE_FACTORY_REPO_ID,
        pullRequests: []
      }).reason,
      'INVALID_INPUT'
    );
  } finally {
    delete Object.prototype.killSwitchActive;
  }

  assert.equal(traps, 0);
});

test('verifies factory-automode-enqueue.yml privilege separation, SHA pinning, and expression safety', () => {
  const yaml = readFileSync(workflowPath, 'utf8').replace(/\r\n?/g, '\n');
  assert.match(yaml, /^name: Factory automode Merge Queue gatekeeper$/m);
  assert.doesNotMatch(yaml, /pull_request_target/);
  assert.match(yaml, /workflow_run:/);
  assert.match(yaml, /"Factory validation"/);
  assert.match(yaml, /"Windows Aspire runtime"/);
  assert.match(yaml, /"\.NET MAF specialist agents"/);
  assert.match(yaml, /schedule:/);
  assert.match(yaml, /workflow_dispatch:/);
  assert.doesNotMatch(yaml, /^\s+pull_request:\s*$/m);
  assert.doesNotMatch(yaml, /^\s+pull_request_review:\s*$/m);
  assert.equal(yaml.match(/vars\.FACTORY_AUTOMODE_ENABLED == 'true'/g)?.length, 2);
  assert.doesNotMatch(yaml, /FACTORY_AUTOMODE_ENABLED != 'false'/);
  assert.doesNotMatch(yaml, /AUTOMODE_ENABLED \?\? 'true'/);
  assert.equal(yaml.match(/String\(process\.env\.AUTOMODE_ENABLED \?\? ''\) === 'true'/g)?.length, 2);

  const checkoutBlocks = [
    ...yaml.matchAll(/uses: actions\/checkout@([0-9a-f]{40})[\s\S]*?(?=\n {6}- |\n  [a-z]|$)/g)
  ];
  assert.ok(checkoutBlocks.length >= 1);
  for (const [block, sha] of checkoutBlocks) {
    assert.equal(sha, '3d3c42e5aac5ba805825da76410c181273ba90b1');
    assert.match(block, /ref: refs\/heads\/main/);
    assert.match(block, /persist-credentials: false/);
  }
  assert.match(yaml, /actions\/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce/);

  const applyIdx = yaml.indexOf('  apply-queue-actions:');
  assert.ok(applyIdx > 0);
  const applySection = yaml.slice(applyIdx);
  assert.match(applySection, /needs:\s*(?:\[evaluate\]|evaluate)/);
  assert.match(applySection, /execFileSync/);

  // Ensure zero ${{ ... }} template interpolation inside run: blocks
  const runMatches = [...yaml.matchAll(/^ {8}run: \|-?\r?\n((?:(?: {10}.*)?\r?\n)+)/gm)];
  assert.ok(runMatches.length >= 2);
  for (const [, scriptBody] of runMatches) {
    assert.doesNotMatch(scriptBody, /\$\{\{/);
  }

  // Ensure factory-automode-enqueue.yml dogfoods .github/softwarefactory-policy.json instead of hardcoding repo/check constants
  assert.match(yaml, /POLICY_PATH:\s*\.github\/softwarefactory-policy\.json/);
  assert.match(yaml, /parseRepositoryGatePolicyJson/);
  assert.doesNotMatch(yaml, /Jamula\/SoftwareFactory/);
  assert.doesNotMatch(yaml, /1471342715/);
  assert.doesNotMatch(yaml, /REQUIRED_MAIN_ACTIONS_CHECKS/);
  assert.doesNotMatch(yaml, /REQUIRED_PR_ACTIONS_CHECKS/);
  assert.doesNotMatch(yaml, /upload-coverage-javascript/);
  assert.doesNotMatch(yaml, /windows-aspire-runtime/);
});

test('replays factory-automode-enqueue.yml evaluate and apply-queue-actions scripts fail-closed with mocked gh', () => {
  const yaml = readFileSync(workflowPath, 'utf8').replace(/\r\n?/g, '\n');
  const moduleMatches = [...yaml.matchAll(/node --input-type=module <<'EOF'\r?\n([\s\S]*?)\r?\n {10}EOF/g)];
  assert.equal(moduleMatches.length, 2, 'evaluate and apply-queue-actions ESM script blocks present');
  const evaluateScript = moduleMatches[0][1];
  const applyScript = moduleMatches[1][1];

  const mainOid = 'd'.repeat(40);
  const mainCheckNames = [
    'build-test',
    'upload-coverage-javascript',
    'windows-aspire-runtime',
    'linux-aspire-runtime',
    'test-coverage',
    'pinned-synthetic-replay / replay',
    'linux-dotnet-agents',
    'windows-dotnet-agents',
    'CodeQL'
  ];
  const prCheckNames = [
    'build-test',
    'upload-coverage-javascript',
    'windows-aspire-runtime',
    'copilot-pull-request-reviewer',
    'CodeQL'
  ];

  const tempDir = mkdtempSync(join(tmpdir(), 'sf-automode-gh-'));
  try {
    const preloadPath = join(tempDir, 'mock-gh-preload.mjs');
    const preloadHref = pathToFileURL(preloadPath).href;
    writeFileSync(
      preloadPath,
      [
        'import childProcess from "node:child_process";',
        'import fs from "node:fs";',
        'import {syncBuiltinESMExports} from "node:module";',
        'const origExecFileSync = childProcess.execFileSync;',
        'const origReadFileSync = fs.readFileSync;',
        'fs.readFileSync = function mockedReadFileSync(filePath, ...rest) {',
        '  if (filePath === ".github/consumer-policy.json" && process.env.MOCK_CONSUMER_POLICY_JSON) {',
        '    return process.env.MOCK_CONSUMER_POLICY_JSON;',
        '  }',
        '  return origReadFileSync.call(this, filePath, ...rest);',
        '};',
        'childProcess.execFileSync = function mockedExecFileSync(file, args = [], options) {',
        '  if (file === "git" && args[0] === "rev-parse" && args.includes("HEAD")) {',
        '    const state = JSON.parse(origReadFileSync(process.env.MOCK_GH_STATE_FILE, "utf8"));',
        '    return `${state.checkoutSha ?? state.mainOid}\\n`;',
        '  }',
        '  if (file !== "gh") return origExecFileSync.call(this, file, args, options);',
        '  const state = JSON.parse(origReadFileSync(process.env.MOCK_GH_STATE_FILE, "utf8"));',
        '  const repoId = state.repoId ?? 1471342715;',
        '  const baseBranch = state.baseBranch ?? "main";',
        '  fs.appendFileSync(process.env.MOCK_GH_LOG_FILE, JSON.stringify(args) + "\\n");',
        '  const joined = args.join(" ");',
        '  if (joined.includes("enqueuePullRequest")) {',
        '    return JSON.stringify({data: {enqueuePullRequest: {mergeQueueEntry: {id: "MQE_1", position: 1, state: "QUEUED"}}}});',
        '  }',
        '  if (joined.includes("mainRef") && joined.includes("defaultBranchRef")) {',
        '    return JSON.stringify({data: {repository: {',
        '      databaseId: repoId,',
        '      mainRef: {target: {oid: state.mainOid}},',
        '      defaultBranchRef: {',
        '        name: baseBranch,',
        '        refUpdateRule: {allowsDeletions: false, allowsForcePushes: false},',
        '        target: {oid: state.mainOid, statusCheckRollup: {state: "SUCCESS"}}',
        '      },',
        '      rulesets: {nodes: [{enforcement: "ACTIVE", target: "BRANCH"}]}',
        '    }}});',
        '  }',
        '  if (joined.includes("pullRequests(")) {',
        '    return JSON.stringify({data: {repository: {',
        '      databaseId: repoId,',
        '      pullRequests: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: state.openPrNodes}',
        '    }}});',
        '  }',
        '  if (joined.includes("pullRequest(number:")) {',
        '    return JSON.stringify({data: {repository: {',
        '      databaseId: repoId,',
        '      pullRequest: state.candidatePr',
        '    }}});',
        '  }',
        '  if (joined.includes("/pulls/") && joined.includes("/files")) {',
        '    return JSON.stringify(state.files.map(filename => ({filename})));',
        '  }',
        '  if (joined.includes(`/commits/${state.mainOid}/check-runs`)) {',
        '    return JSON.stringify({incomplete_results: false, total_count: state.mainChecks.length, check_runs: state.mainChecks});',
        '  }',
        '  if (joined.includes("/check-runs")) {',
        '    return JSON.stringify({incomplete_results: false, total_count: state.prChecks.length, check_runs: state.prChecks});',
        '  }',
        '  throw new Error("Unexpected gh call: " + joined);',
        '};',
        'syncBuiltinESMExports();'
      ].join('\n'),
      'utf8'
    );

    const buildChecks = (names, sha) =>
      names.map(name => ({
        name,
        head_sha: sha,
        status: 'completed',
        conclusion: 'success',
        app: {id: name === 'CodeQL' ? GITHUB_CODE_SCANNING_APP_ID : GITHUB_ACTIONS_APP_ID},
        details_url: 'https://github.com/Jamula/SoftwareFactory/actions/runs/100/job/200'
      }));

    const buildPrNode = (overrides = {}) => ({
      id: 'PR_kwDOV7Loe88AAAA000180',
      number: 180,
      state: 'OPEN',
      isDraft: false,
      baseRefName: 'main',
      headRefOid: HEAD_A,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      mergeQueueEntry: null,
      author: {__typename: 'User', login: 'cyrusjamula'},
      headRepository: {databaseId: SOFTWARE_FACTORY_REPO_ID},
      commits: {nodes: [{commit: {oid: HEAD_A, statusCheckRollup: {state: 'SUCCESS'}}}]},
      reviewThreads: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: []},
      reviews: {
        pageInfo: {hasNextPage: false, endCursor: null},
        nodes: [
          {
            databaseId: 8001,
            state: 'COMMENTED',
            body: CLEAR_COPILOT_BODY,
            commit: {oid: HEAD_A},
            author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
          }
        ]
      },
      ...overrides
    });

    const stateFile = join(tempDir, 'state.json');
    const logFile = join(tempDir, 'calls.jsonl');
    const ghOutputFile = join(tempDir, 'gh-output.txt');

    const baseEnv = {
      ...process.env,
      GH_TOKEN: 'mock-non-secret-test-value',
      REPO_SLUG: SOFTWARE_FACTORY_REPO,
      REPO_ID: String(SOFTWARE_FACTORY_REPO_ID),
      RUN_ID: '999',
      KILL_SWITCH: 'false',
      AUTOMODE_ENABLED: 'true',
      BRANCH_UPDATE_SUPPORTED: 'false',
      MOCK_GH_STATE_FILE: stateFile,
      MOCK_GH_LOG_FILE: logFile
    };

    function runApplyReplay(candidateOverrides, files, expectedHead = HEAD_A) {
      writeFileSync(logFile, '', 'utf8');
      writeFileSync(
        stateFile,
        JSON.stringify({
          mainOid,
          mainChecks: buildChecks(mainCheckNames, mainOid),
          prChecks: buildChecks(prCheckNames, expectedHead),
          candidatePr: buildPrNode(candidateOverrides),
          files
        }),
        'utf8'
      );
      const stdout = execFileSync(process.execPath, ['--import', preloadHref, '--input-type=module', '-e', applyScript], {
        cwd: join(here, '..', '..'),
        encoding: 'utf8',
        env: {
          ...baseEnv,
          POLICY_PATH: '.github/softwarefactory-policy.json',
          ACTIONS_JSON: JSON.stringify({
            enqueue: [
              {
                number: 180,
                pullRequestId: 'PR_kwDOV7Loe88AAAA000180',
                expectedHeadOid: expectedHead
              }
            ],
            updateBranch: []
          })
        }
      });
      const calls = readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line));
      const enqueueCalls = calls.filter(args => args.join(' ').includes('enqueuePullRequest'));
      return {stdout: stdout.trim(), enqueueCalls};
    }

    // 1. Write job rejects prior-commit clear Copilot review (no carry-forward)
    const staleReplay = runApplyReplay(
      {
        author: {__typename: 'Bot', login: 'copilot-swe-agent'},
        reviews: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              databaseId: 8002,
              state: 'COMMENTED',
              body: CLEAR_COPILOT_BODY,
              commit: {oid: OLD_SHA},
              author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
            },
            {
              databaseId: 8014,
              state: 'APPROVED',
              body: 'Stale owner approval must not carry forward',
              commit: {oid: OLD_SHA},
              author: {__typename: 'User', login: 'cyrusjamula'}
            }
          ]
        }
      },
      ['tools/engineering-factory/curated-lessons.mjs']
    );
    assert.equal(staleReplay.enqueueCalls.length, 0);
    assert.deepEqual(JSON.parse(staleReplay.stdout), {
      action: 'SKIP',
      number: 180,
      reason: 'INDEPENDENT_REVIEW_REQUIRED'
    });

    // 2. Write job accepts exact-head Copilot review for an unprotected path despite a later dismissed owner review
    const dismissedReplay = runApplyReplay(
      {
        author: {__typename: 'Bot', login: 'copilot-swe-agent'},
        reviews: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              databaseId: 8003,
              state: 'COMMENTED',
              body: CLEAR_COPILOT_BODY,
              commit: {oid: HEAD_A},
              author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
            },
            {
              databaseId: 8015,
              state: 'APPROVED',
              body: 'Owner approval later dismissed',
              commit: {oid: HEAD_A},
              author: {__typename: 'User', login: 'cyrusjamula'}
            },
            {
              databaseId: 8004,
              state: 'DISMISSED',
              body: '',
              commit: {oid: HEAD_A},
              author: {__typename: 'User', login: 'cyrusjamula'}
            }
          ]
        }
      },
      ['tools/engineering-factory/curated-lessons.mjs']
    );
    assert.equal(dismissedReplay.enqueueCalls.length, 1);
    assert.equal(dismissedReplay.stdout, '');

    const actionableThenDismissedReplay = runApplyReplay(
      {
        reviews: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              databaseId: 8007,
              state: 'COMMENTED',
              body: ACTIONABLE_COPILOT_BODY,
              commit: {oid: HEAD_A},
              author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
            },
            {
              databaseId: 8008,
              state: 'DISMISSED',
              body: '',
              commit: {oid: HEAD_A},
              author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
            },
            {
              databaseId: 8009,
              state: 'APPROVED',
              body: 'Human approved while actionable summary remained open',
              commit: {oid: HEAD_A},
              author: {__typename: 'User', login: 'independent-maintainer'}
            }
          ]
        }
      },
      ['tools/engineering-factory/curated-lessons.mjs']
    );
    assert.equal(actionableThenDismissedReplay.enqueueCalls.length, 0);
    assert.deepEqual(JSON.parse(actionableThenDismissedReplay.stdout), {
      action: 'SKIP',
      number: 180,
      reason: 'COPILOT_SUMMARY_NOT_CLEAR'
    });

    const malformedApprovalReplay = runApplyReplay(
      {
        reviews: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              databaseId: 8012,
              state: ['APPROVED'],
              body: null,
              commit: {oid: HEAD_A},
              author: {__typename: 'User', login: 'independent-maintainer'}
            }
          ]
        }
      },
      ['tools/engineering-factory/curated-lessons.mjs']
    );
    assert.equal(malformedApprovalReplay.enqueueCalls.length, 0);
    assert.deepEqual(JSON.parse(malformedApprovalReplay.stdout), {
      action: 'SKIP',
      number: 180,
      reason: 'REVIEWS_INCOMPLETE'
    });

    // 3. Write job rejects human-authored (Cloud Agent / worktree) PR touching protected paths without independent human APPROVED
    for (const protectedFile of [
      '.github/workflows/factory-automode-enqueue.yml',
      '.github/softwarefactory-policy.json',
      '.github/github-app.yml',
      'CODEOWNERS',
      '.github/CODEOWNERS',
      'docs/CODEOWNERS',
      'package.json',
      'package-lock.json',
      'global.json',
      'GLOBAL.JSON',
      'apphost.cs',
      'AppHost.CS',
      'src/SoftwareFactory.Agents/SoftwareFactory.Agents.csproj',
      'tests/SoftwareFactory.Agents.Tests/SoftwareFactory.Agents.Tests.CSPROJ',
      'Directory.Build.props',
      'src/Directory.Packages.PROPS',
      'Directory.Build.targets',
      'tests/Directory.Build.TARGETS',
      'NuGet.Config',
      'src/sub/NUGET.CONFIG',
      'packages.lock.json',
      'src/SoftwareFactory.Agents/PACKAGES.LOCK.JSON',
      'tools/engineering-factory/review-history.mjs',
      'tools/engineering-factory/pull-signals.mjs',
      'tools/engineering-factory/no-python-guard.mjs',
      'tests/engineering-factory/coverage-reporter.mjs'
    ]) {
      const humanProtectedReplay = runApplyReplay(
        {author: {__typename: 'User', login: 'cyrusjamula'}},
        [protectedFile]
      );
      assert.equal(humanProtectedReplay.enqueueCalls.length, 0);
      assert.deepEqual(JSON.parse(humanProtectedReplay.stdout), {
        action: 'SKIP',
        number: 180,
        reason: 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
      });
    }

    // 3b. Ordinary .cs files are not protected-path blocks once an allowlisted human approves the exact head
    const ordinaryCsReplay = runApplyReplay(
      {
        author: {__typename: 'Bot', login: 'copilot-swe-agent'},
        reviews: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              databaseId: 8001,
              state: 'COMMENTED',
              body: CLEAR_COPILOT_BODY,
              commit: {oid: HEAD_A},
              author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
            },
            {
              databaseId: 8013,
              state: 'APPROVED',
              body: 'Independent owner approval on exact head',
              commit: {oid: HEAD_A},
              author: {__typename: 'User', login: 'cyrusjamula'}
            }
          ]
        }
      },
      [
        'src/SoftwareFactory.Agents/MafCli.cs',
        'tests/SoftwareFactory.Agents.Tests/SpecialistWorkflowAndCliTests.cs'
      ]
    );
    assert.equal(ordinaryCsReplay.enqueueCalls.length, 1);

    // 4. Write job rejects unauthorized reviewer on protected path and admits only allowlisted owner exact-head APPROVED
    const unauthorizedProtectedReplay = runApplyReplay(
      {
        author: {__typename: 'User', login: 'cyrusjamula'},
        reviews: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              databaseId: 8005,
              state: 'COMMENTED',
              body: CLEAR_COPILOT_BODY,
              commit: {oid: HEAD_A},
              author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
            },
            {
              databaseId: 8006,
              state: 'APPROVED',
              body: 'Unlisted reviewer approval',
              commit: {oid: HEAD_A},
              author: {__typename: 'User', login: 'independent-maintainer'}
            }
          ]
        }
      },
      ['.github/workflows/factory-automode-enqueue.yml']
    );
    assert.equal(unauthorizedProtectedReplay.enqueueCalls.length, 0);
    assert.deepEqual(JSON.parse(unauthorizedProtectedReplay.stdout), {
      action: 'SKIP',
      number: 180,
      reason: 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL'
    });

    const approvedProtectedReplay = runApplyReplay(
      {
        author: {__typename: 'Bot', login: 'copilot-swe-agent'},
        reviews: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              databaseId: 8005,
              state: 'COMMENTED',
              body: CLEAR_COPILOT_BODY,
              commit: {oid: HEAD_A},
              author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
            },
            {
              databaseId: 8006,
              state: 'APPROVED',
              body: 'Independent owner review on exact head',
              commit: {oid: HEAD_A},
              author: {__typename: 'User', login: 'cyrusjamula'}
            }
          ]
        }
      },
      ['.github/workflows/factory-automode-enqueue.yml']
    );
    assert.equal(approvedProtectedReplay.enqueueCalls.length, 1);

    // 4a. The apply job independently enforces the same protected A -> B owner-reapproval sequence.
    const protectedEvolution = head => ({
      headRefOid: head,
      commits: {nodes: [{commit: {oid: head, statusCheckRollup: {state: 'SUCCESS'}}}]}
    });
    const replayClear = head => ({
      databaseId: head === HEAD_A ? 8101 : 8102,
      state: 'COMMENTED',
      body: CLEAR_COPILOT_BODY,
      commit: {oid: head},
      author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer[bot]'}
    });
    const replayOwner = (id, head, login = 'cyrusjamula') => ({
      databaseId: id,
      state: 'APPROVED',
      body: 'Protected owner approval',
      commit: {oid: head},
      author: {__typename: 'User', login}
    });
    const replayA = runApplyReplay({
      ...protectedEvolution(HEAD_A),
      author: {__typename: 'Bot', login: 'copilot-swe-agent'},
      reviews: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: [
        replayClear(HEAD_A), replayOwner(8103, HEAD_A)
      ]}
    }, ['.github/workflows/factory-automode-enqueue.yml']);
    assert.equal(replayA.enqueueCalls.length, 1);

    const staleAOnB = runApplyReplay({
      ...protectedEvolution(HEAD_B),
      author: {__typename: 'Bot', login: 'copilot-swe-agent'},
      reviews: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: [
        replayClear(HEAD_B), replayOwner(8103, HEAD_A)
      ]}
    }, ['.github/workflows/factory-automode-enqueue.yml'], HEAD_B);
    assert.equal(staleAOnB.enqueueCalls.length, 0);
    assert.equal(JSON.parse(staleAOnB.stdout).reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

    const nonOwnerOnB = runApplyReplay({
      ...protectedEvolution(HEAD_B),
      author: {__typename: 'Bot', login: 'copilot-swe-agent'},
      reviews: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: [
        replayClear(HEAD_B), replayOwner(8104, HEAD_B, 'independent-maintainer')
      ]}
    }, ['.github/workflows/factory-automode-enqueue.yml'], HEAD_B);
    assert.equal(nonOwnerOnB.enqueueCalls.length, 0);
    assert.equal(JSON.parse(nonOwnerOnB.stdout).reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

    const freshB = runApplyReplay({
      ...protectedEvolution(HEAD_B),
      author: {__typename: 'Bot', login: 'copilot-swe-agent'},
      reviews: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: [
        replayClear(HEAD_B), replayOwner(8103, HEAD_A), replayOwner(8104, HEAD_B)
      ]}
    }, ['.github/workflows/factory-automode-enqueue.yml'], HEAD_B);
    assert.equal(freshB.enqueueCalls.length, 1);

    // 4b. Write job fails closed on missing/malformed isDraft or omitted mergeQueueEntry (never normalizes to eligible)
    const missingDraftPr = buildPrNode();
    delete missingDraftPr.isDraft;
    for (const badCandidate of [
      missingDraftPr,
      buildPrNode({isDraft: null}),
      buildPrNode({isDraft: 0}),
      (() => {
        const p = buildPrNode();
        delete p.mergeQueueEntry;
        return p;
      })()
    ]) {
      writeFileSync(logFile, '', 'utf8');
      writeFileSync(
        stateFile,
        JSON.stringify({
          mainOid,
          mainChecks: buildChecks(mainCheckNames, mainOid),
          prChecks: buildChecks(prCheckNames, HEAD_A),
          candidatePr: badCandidate,
          files: ['tools/engineering-factory/curated-lessons.mjs']
        }),
        'utf8'
      );
      const out = execFileSync(process.execPath, ['--import', preloadHref, '--input-type=module', '-e', applyScript], {
        cwd: join(here, '..', '..'),
        encoding: 'utf8',
        env: {
          ...baseEnv,
          POLICY_PATH: '.github/softwarefactory-policy.json',
          ACTIONS_JSON: JSON.stringify({
            enqueue: [{number: 180, pullRequestId: 'PR_kwDOV7Loe88AAAA000180', expectedHeadOid: HEAD_A}],
            updateBranch: []
          })
        }
      }).trim();
      const calls = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
      assert.equal(calls.filter(args => args.join(' ').includes('enqueuePullRequest')).length, 0);
      assert.deepEqual(JSON.parse(out), {action: 'SKIP', number: 180, reason: 'INVALID_INPUT'});
    }

    // 5. Evaluate job fails closed per-PR on stale review, human-authored protected path, and unverifiable review metadata
    writeFileSync(logFile, '', 'utf8');
    writeFileSync(ghOutputFile, '', 'utf8');
    writeFileSync(
      stateFile,
      JSON.stringify({
        mainOid,
        mainChecks: buildChecks(mainCheckNames, mainOid),
        prChecks: buildChecks(prCheckNames, HEAD_A),
        openPrNodes: [
          buildPrNode({
            number: 181,
            id: 'PR_kwDOV7Loe88AAAA000181',
            author: {__typename: 'Bot', login: 'copilot-swe-agent'},
            reviews: {
              pageInfo: {hasNextPage: false, endCursor: null},
              nodes: [
                {
                  databaseId: 8010,
                  state: 'COMMENTED',
                  body: CLEAR_COPILOT_BODY,
                  commit: {oid: OLD_SHA},
                  author: {__typename: 'Bot', login: 'copilot-pull-request-reviewer'}
                },
                {
                  databaseId: 8016,
                  state: 'APPROVED',
                  body: 'Stale owner approval must not carry forward',
                  commit: {oid: OLD_SHA},
                  author: {__typename: 'User', login: 'cyrusjamula'}
                }
              ]
            }
          }),
          buildPrNode({
            number: 182,
            id: 'PR_kwDOV7Loe88AAAA000182',
            reviews: {
              pageInfo: {hasNextPage: false, endCursor: null},
              nodes: [
                {
                  databaseId: 8011,
                  state: ['APPROVED'],
                  body: null,
                  commit: {oid: HEAD_A},
                  author: {__typename: 'User', login: 'independent-maintainer'}
                }
              ]
            }
          }),
          buildPrNode({
            number: 183,
            id: 'PR_kwDOV7Loe88AAAA000183',
            author: null
          }),
          (() => {
            const p = buildPrNode({number: 184, id: 'PR_kwDOV7Loe88AAAA000184'});
            delete p.isDraft;
            return p;
          })(),
          (() => {
            const p = buildPrNode({number: 185, id: 'PR_kwDOV7Loe88AAAA000185'});
            delete p.mergeQueueEntry;
            return p;
          })()
        ],
        files: ['tools/engineering-factory/curated-lessons.mjs']
      }),
      'utf8'
    );
    const evalStdout = execFileSync(
      process.execPath,
      ['--import', preloadHref, '--input-type=module', '-e', evaluateScript],
      {
        cwd: join(here, '..', '..'),
        encoding: 'utf8',
        env: {...baseEnv, GITHUB_OUTPUT: ghOutputFile}
      }
    );
    const evalSummary = JSON.parse(evalStdout.trim());
    assert.equal(evalSummary.active, true);
    assert.equal(evalSummary.repository, SOFTWARE_FACTORY_REPO);
    assert.equal(evalSummary.baseBranch, 'main');
    assert.equal(evalSummary.enqueueCount, 0);
    assert.deepEqual(evalSummary.decisions, [
      {number: 181, action: 'SKIP', reason: 'INDEPENDENT_REVIEW_REQUIRED'},
      {number: 182, action: 'SKIP', reason: 'REVIEWS_INCOMPLETE'},
      {number: 183, action: 'SKIP', reason: 'INVALID_PR_IDENTITY'},
      {number: 184, action: 'SKIP', reason: 'DRAFT_PR'},
      {number: 185, action: 'SKIP', reason: 'ALREADY_IN_MERGE_QUEUE'}
    ]);
    assert.match(readFileSync(ghOutputFile, 'utf8'), /^has_actions=false\n/);

    // 6. Both evaluate and apply-queue-actions fail closed when runtime repo scope does not match .github/softwarefactory-policy.json
    assert.throws(
      () => execFileSync(
        process.execPath,
        ['--import', preloadHref, '--input-type=module', '-e', evaluateScript],
        {
          cwd: join(here, '..', '..'),
          encoding: 'utf8',
          stdio: 'pipe',
          env: {...baseEnv, REPO_SLUG: 'EvilFork/SoftwareFactory', REPO_ID: '999999', GITHUB_OUTPUT: ghOutputFile}
        }
      ),
      /INVALID_GATE_POLICY:REPOSITORY_IDENTITY_MISMATCH/
    );
    assert.throws(
      () => execFileSync(
        process.execPath,
        ['--import', preloadHref, '--input-type=module', '-e', applyScript],
        {
          cwd: join(here, '..', '..'),
          encoding: 'utf8',
          stdio: 'pipe',
          env: {
            ...baseEnv,
            REPO_SLUG: 'EvilFork/SoftwareFactory',
            REPO_ID: '999999',
            ACTIONS_JSON: JSON.stringify({
              enqueue: [{number: 180, pullRequestId: 'PR_kwDOV7Loe88AAAA000180', expectedHeadOid: HEAD_A}],
              updateBranch: []
            })
          }
        }
      ),
      /Automode apply-queue-actions blocked by invalid policy: REPOSITORY_IDENTITY_MISMATCH/
    );

    // 7. Consumer C# repository with Analyze (csharp) + Analyze (actions) passes base-health in both evaluate and apply-queue-actions
    const csharpConsumerPolicy = JSON.stringify({
      version: 1,
      repository: 'Jamula/CSharpConsumer',
      repositoryId: 246813579,
      defaultBranch: 'main',
      mergeMethod: 'squash',
      mode: 'shadow',
      killSwitch: false,
      requireFormalApproval: true,
      coverage: {line: 96, branch: 90},
      checks: [{name: 'dotnet-build', appId: GITHUB_ACTIONS_APP_ID}],
      mainRequiredChecks: [{name: 'dotnet-build', appId: GITHUB_ACTIONS_APP_ID}],
      reviewers: ['csharp-owner'],
      owners: [{prefix: 'src/', owner: 'csharp-owner'}],
      protectedPaths: ['.github/workflows'],
      maxActive: 2,
      creditLimit: 100,
      riskClasses: ['low', 'high']
    });
    const csharpChecks = sha => buildChecks(['dotnet-build', 'Analyze (csharp)', 'Analyze (actions)'], sha);
    const csharpPr = buildPrNode({
      number: 205,
      id: 'PR_kwDOV7Loe88AAAA000205',
      headRepository: {databaseId: 246813579},
      author: {__typename: 'Bot', login: 'copilot-swe-agent'},
      reviews: {
        pageInfo: {hasNextPage: false, endCursor: null},
        nodes: [
          {
            databaseId: 8050,
            state: 'APPROVED',
            body: 'Owner approved exact head',
            commit: {oid: HEAD_A},
            author: {__typename: 'User', login: 'csharp-owner'}
          }
        ]
      }
    });
    writeFileSync(logFile, '', 'utf8');
    writeFileSync(ghOutputFile, '', 'utf8');
    writeFileSync(
      stateFile,
      JSON.stringify({
        repoId: 246813579,
        baseBranch: 'main',
        mainOid,
        mainChecks: csharpChecks(mainOid),
        prChecks: csharpChecks(HEAD_A),
        openPrNodes: [csharpPr],
        candidatePr: csharpPr,
        files: ['src/Service.cs']
      }),
      'utf8'
    );
    const csharpEnv = {
      ...baseEnv,
      REPO_SLUG: 'Jamula/CSharpConsumer',
      REPO_ID: '246813579',
      POLICY_PATH: '.github/consumer-policy.json',
      MOCK_CONSUMER_POLICY_JSON: csharpConsumerPolicy,
      GITHUB_OUTPUT: ghOutputFile
    };
    const csharpEvalOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', preloadHref, '--input-type=module', '-e', evaluateScript],
        {cwd: join(here, '..', '..'), encoding: 'utf8', env: csharpEnv}
      ).trim()
    );
    assert.equal(csharpEvalOut.mainHealthy, true);
    assert.equal(csharpEvalOut.enqueueCount, 1);

    writeFileSync(logFile, '', 'utf8');
    execFileSync(
      process.execPath,
      ['--import', preloadHref, '--input-type=module', '-e', applyScript],
      {
        cwd: join(here, '..', '..'),
        encoding: 'utf8',
        env: {
          ...csharpEnv,
          ACTIONS_JSON: JSON.stringify({
            enqueue: [{number: 205, pullRequestId: 'PR_kwDOV7Loe88AAAA000205', expectedHeadOid: HEAD_A}],
            updateBranch: []
          })
        }
      }
    );
    const csharpApplyCalls = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line));
    assert.equal(
      csharpApplyCalls.filter(args => args.join(' ').includes('enqueuePullRequest')).length,
      1
    );

    // 8. Policy checkout drift (live main advanced past checkout SHA) fails closed in both evaluate and apply-queue-actions
    const driftedMainOid = 'e'.repeat(40);
    writeFileSync(logFile, '', 'utf8');
    writeFileSync(ghOutputFile, '', 'utf8');
    writeFileSync(
      stateFile,
      JSON.stringify({
        checkoutSha: mainOid,
        mainOid: driftedMainOid,
        mainChecks: buildChecks(mainCheckNames, driftedMainOid),
        prChecks: buildChecks(prCheckNames, HEAD_A),
        openPrNodes: [buildPrNode()],
        candidatePr: buildPrNode(),
        files: ['tools/engineering-factory/curated-lessons.mjs']
      }),
      'utf8'
    );
    const driftEvalOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', preloadHref, '--input-type=module', '-e', evaluateScript],
        {cwd: join(here, '..', '..'), encoding: 'utf8', env: {...baseEnv, GITHUB_OUTPUT: ghOutputFile}}
      ).trim()
    );
    assert.equal(driftEvalOut.mainHealthy, false);
    assert.equal(driftEvalOut.enqueueCount, 0);
    assert.match(readFileSync(ghOutputFile, 'utf8'), /^has_actions=false\n/);

    writeFileSync(logFile, '', 'utf8');
    assert.throws(
      () => execFileSync(
        process.execPath,
        ['--import', preloadHref, '--input-type=module', '-e', applyScript],
        {
          cwd: join(here, '..', '..'),
          encoding: 'utf8',
          stdio: 'pipe',
          env: {
            ...baseEnv,
            ACTIONS_JSON: JSON.stringify({
              enqueue: [{number: 180, pullRequestId: 'PR_kwDOV7Loe88AAAA000180', expectedHeadOid: HEAD_A}],
              updateBranch: []
            })
          }
        }
      ),
      /Main health failed: POLICY_CHECKOUT_DRIFT/
    );
    const driftCalls = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.equal(driftCalls.filter(args => args.join(' ').includes('enqueuePullRequest')).length, 0);
  } finally {
    rmSync(tempDir, {recursive: true, force: true});
  }
});

test('supports caller repository policy parameterization from .github/softwarefactory-policy.json and enforces fail-closed defaults', () => {
  const checkedInRawJson = readFileSync(checkedInPolicyPath, 'utf8');
  const checkedInRawPolicy = JSON.parse(checkedInRawJson);
  const parsedCheckedIn = parseRepositoryGatePolicyJson(checkedInRawJson, {
    expectedRepositoryId: SOFTWARE_FACTORY_REPO_ID
  });
  assert.equal(parsedCheckedIn.valid, true);

  // Jamula/SoftwareFactory checked-in policy works in raw object, JSON string, and pre-validated normalized forms
  const formallyApprovedPr = makeEligiblePr({
    reviews: [
      ...makeEligiblePr().reviews,
      {
        id: 5091,
        reviewerLogin: 'cyrusjamula',
        reviewerIsBot: false,
        state: 'APPROVED',
        commitOid: HEAD_A,
        body: 'Independent owner approval on exact head'
      }
    ]
  });
  for (const policyInput of [checkedInRawPolicy, checkedInRawJson, parsedCheckedIn.policy]) {
    const sfRes = evaluateAutomodePullRequests(makeInput([formallyApprovedPr], {policy: policyInput}));
    assert.equal(sfRes.active, true);
    assert.equal(sfRes.enqueue.length, 1);
    assert.equal(sfRes.decisions[0].reason, 'ELIGIBLE');
  }

  const rootControlPlaneFiles = [
    'CODEOWNERS',
    'SECURITY.md',
    'apphost.cs',
    'global.json',
    'package-lock.json',
    'package.json'
  ];
  const intentionallyUnmappedRootFiles = [
    '.gitattributes',
    '.gitignore',
    'AGENTS.md',
    'CONTRIBUTING.md',
    'LICENSE',
    'NOTICE',
    'README.md',
    'VERSION',
    'apphost.run.json',
    'aspire.config.json'
  ];
  const trackedRootFiles = execFileSync('git', ['ls-files', '-z'], {
    cwd: join(here, '..', '..'),
    encoding: 'utf8'
  }).split('\0').filter(file => file && !file.includes('/')).sort();
  const classifiedRootFiles = [
    ...rootControlPlaneFiles.filter(file => trackedRootFiles.includes(file)),
    ...intentionallyUnmappedRootFiles
  ].sort();
  assert.deepEqual(trackedRootFiles, classifiedRootFiles);
  assert.deepEqual(
    checkedInRawPolicy.owners
      .filter(entry => !entry.prefix.endsWith('/'))
      .map(entry => ({prefix: entry.prefix, owner: entry.owner})),
    rootControlPlaneFiles.map(prefix => ({prefix, owner: 'cyrusjamula'}))
  );
  for (const file of rootControlPlaneFiles) {
    const rootPolicyRes = evaluateAutomodePullRequests(makeInput([
      makeEligiblePr({
        files: [file],
        reviews: [
          {
            id: 5090,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Root control-plane owner approval'
          }
        ]
      })
    ], {policy: checkedInRawPolicy}));
    assert.equal(rootPolicyRes.enqueue.length, 1, file);
    assert.equal(rootPolicyRes.decisions[0].reason, 'ELIGIBLE', file);
  }
  for (const file of [...intentionallyUnmappedRootFiles, 'package.json.backup']) {
    const unmappedRootRes = evaluateAutomodePullRequests(makeInput([
      makeEligiblePr({
        files: [file],
        reviews: [
          {
            id: 5090,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Unmapped root file remains blocked'
          }
        ]
      })
    ], {policy: checkedInRawPolicy}));
    assert.equal(unmappedRootRes.enqueue.length, 0, file);
    assert.equal(unmappedRootRes.decisions[0].reason, 'PATH_OWNERSHIP_UNKNOWN', file);
  }

  // Consumer repository policy (custom repository, repositoryId, baseBranch, requiredChecks, coveragePolicy, protectedPaths)
  const CONSUMER_REPO = 'Jamula/Spellbook';
  const CONSUMER_REPO_ID = 987654321;
  const CUSTOM_CI_APP_ID = 24680;
  const consumerPolicy = {
    version: 1,
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    defaultBranch: 'trunk',
    mergeMethod: 'squash',
    mode: 'shadow',
    killSwitch: false,
    requireFormalApproval: true,
    coverage: {line: 97, branch: 90},
    checks: [
      {name: 'ios-webkit-ci', appId: GITHUB_ACTIONS_APP_ID},
      {name: 'custom-lint', appId: CUSTOM_CI_APP_ID}
    ],
    reviewers: ['spellbook-owner', 'ios-owner'],
    owners: [
      {prefix: 'src/', owner: 'spellbook-owner'},
      {prefix: 'ios/', owner: 'ios-owner'},
      {prefix: 'db/', owner: 'spellbook-owner'}
    ],
    protectedPaths: ['ios', 'db/migrations'],
    maxActive: 2,
    creditLimit: 100,
    riskClasses: ['low', 'high']
  };

  const makeConsumerChecks = (headSha = HEAD_A) => [
    {name: 'ios-webkit-ci', status: 'completed', conclusion: 'success', appId: GITHUB_ACTIONS_APP_ID, headSha},
    {name: 'custom-lint', status: 'completed', conclusion: 'success', appId: CUSTOM_CI_APP_ID, headSha},
    {name: 'Analyze (csharp)', status: 'completed', conclusion: 'success', appId: GITHUB_ACTIONS_APP_ID, headSha},
    {name: 'Analyze (actions)', status: 'completed', conclusion: 'success', appId: GITHUB_ACTIONS_APP_ID, headSha}
  ];

  const makeConsumerPr = (overrides = {}) => makeEligiblePr({
    baseRefName: 'trunk',
    headRepositoryId: CONSUMER_REPO_ID,
    files: ['src/app.ts'],
    reviews: [
      {
        id: 9001,
        reviewerLogin: 'spellbook-owner',
        reviewerIsBot: false,
        state: 'APPROVED',
        commitOid: HEAD_A,
        body: 'Exact-head owner approval'
      }
    ],
    checkRuns: makeConsumerChecks(HEAD_A),
    ...overrides
  });

  // Eligible consumer PR with exact-head human APPROVED, custom baseBranch, custom checks + appId, and Analyze (csharp) + (actions)
  const consumerOk = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr()]
  });
  assert.equal(consumerOk.active, true);
  assert.equal(consumerOk.enqueue.length, 1);

  // Consumer PR targeting non-policy base branch fails closed with NON_TARGET_BASE
  const wrongBase = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({baseRefName: 'main'})]
  });
  assert.equal(wrongBase.enqueue.length, 0);
  assert.equal(wrongBase.decisions[0].reason, 'NON_TARGET_BASE');

  // Consumer PR with wrong headRepositoryId (even SoftwareFactory's ID) fails closed
  const wrongHeadRepo = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({headRepositoryId: SOFTWARE_FACTORY_REPO_ID})]
  });
  assert.equal(wrongHeadRepo.decisions[0].reason, 'UNTRUSTED_HEAD_REPOSITORY');

  // Consumer PR missing custom check or running with wrong appId fails closed
  const wrongCheckApp = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        checkRuns: makeConsumerChecks(HEAD_A).map(c =>
          c.name === 'custom-lint' ? {...c, appId: GITHUB_ACTIONS_APP_ID} : c
        )
      })
    ]
  });
  assert.equal(wrongCheckApp.decisions[0].reason, 'UNTRUSTED_CHECK_APP');

  const missingCheck = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        checkRuns: makeConsumerChecks(HEAD_A).filter(c => c.name !== 'custom-lint')
      })
    ]
  });
  assert.equal(missingCheck.decisions[0].reason, 'REQUIRED_CHECKS_INCOMPLETE');

  // Consumer requireFormalApproval rejects Copilot-only clear review and actionable prior Copilot summary
  const copilotOnlyConsumer = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        reviews: [
          {
            id: 9002,
            reviewerLogin: 'copilot-pull-request-reviewer[bot]',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: HEAD_A,
            body: CLEAR_COPILOT_BODY
          }
        ]
      })
    ]
  });
  assert.equal(copilotOnlyConsumer.decisions[0].reason, 'FORMAL_HUMAN_APPROVAL_REQUIRED');

  const actionablePriorCopilotConsumer = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        reviews: [
          {
            id: 9003,
            reviewerLogin: 'copilot-pull-request-reviewer[bot]',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: OLD_SHA,
            body: ACTIONABLE_COPILOT_BODY
          }
        ]
      })
    ]
  });
  assert.equal(actionablePriorCopilotConsumer.decisions[0].reason, 'COPILOT_SUMMARY_NOT_CLEAR');

  // Consumer additive protectedPaths trigger PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL without weakening core paths
  const resolvedConsumer = resolveAutomodePolicy(consumerPolicy, CONSUMER_REPO_ID);
  assert.equal(resolvedConsumer.valid, true);
  assert.equal(isProtectedAutomodePath('ios/AppDelegate.swift', resolvedConsumer.policy), true);
  assert.equal(isProtectedAutomodePath('db/migrations/001.sql', resolvedConsumer.policy), true);
  assert.equal(isProtectedAutomodePath('.github/workflows/ci.yml', resolvedConsumer.policy), true);
  assert.equal(isProtectedAutomodePath('src/app.ts', resolvedConsumer.policy), false);
  assert.equal(isProtectedAutomodePath('../escape.txt', resolvedConsumer.policy), false);

  const protectedAdditiveBlocked = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        files: ['ios/AppDelegate.swift'],
        reviews: [
          {
            id: 9004,
            reviewerLogin: 'copilot-pull-request-reviewer[bot]',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: HEAD_A,
            body: CLEAR_COPILOT_BODY
          }
        ]
      })
    ]
  });
  assert.equal(protectedAdditiveBlocked.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

  // Policy reviewers allowlist and owners mappings are enforced for human, Copilot fallback, and protected paths
  const unlistedReviewerBlocked = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        reviews: [
          {
            id: 9010,
            reviewerLogin: 'unlisted-user',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Not on policy allowlist'
          }
        ]
      })
    ]
  });
  assert.equal(unlistedReviewerBlocked.decisions[0].reason, 'FORMAL_HUMAN_APPROVAL_REQUIRED');

  const nonOwnerProtectedBlocked = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        files: ['ios/AppDelegate.swift'],
        reviews: [
          {
            id: 9011,
            reviewerLogin: 'spellbook-owner',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Allowlisted reviewer, but does not own ios/'
          }
        ]
      })
    ]
  });
  assert.equal(nonOwnerProtectedBlocked.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

  const matchingOwnerProtectedAllowed = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        files: ['ios/AppDelegate.swift'],
        reviews: [
          {
            id: 9012,
            reviewerLogin: 'ios-owner',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Matching ios/ owner approval'
          }
        ]
      })
    ]
  });
  assert.equal(matchingOwnerProtectedAllowed.enqueue.length, 1);

  const unmappedPathBlocked = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({files: ['unowned/notes.md']})]
  });
  assert.equal(unmappedPathBlocked.decisions[0].reason, 'PATH_OWNERSHIP_UNKNOWN');

  // SoftwareFactory policy with Copilot excluded from reviewers rejects Copilot-only fallback while still blocking actionable summaries
  const sfNoCopilotReviewer = {
    ...checkedInRawPolicy,
    reviewers: ['cyrusjamula'],
    requireFormalApproval: false
  };
  const copilotExcludedRes = evaluateAutomodePullRequests(
    makeInput([makeEligiblePr()], {policy: sfNoCopilotReviewer})
  );
  assert.equal(copilotExcludedRes.decisions[0].reason, 'INDEPENDENT_REVIEW_REQUIRED');

  const copilotExcludedActionable = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        reviews: [
          {
            id: 9013,
            reviewerLogin: 'copilot-pull-request-reviewer',
            reviewerIsBot: true,
            state: 'COMMENTED',
            commitOid: HEAD_A,
            body: ACTIONABLE_COPILOT_BODY
          },
          {
            id: 9014,
            reviewerLogin: 'cyrusjamula',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Approved while actionable Copilot summary open'
          }
        ]
      })
    ], {policy: sfNoCopilotReviewer})
  );
  assert.equal(copilotExcludedActionable.decisions[0].reason, 'COPILOT_SUMMARY_NOT_CLEAR');

  // Checked-in SoftwareFactory policy rejects unlisted-user on protected path
  const sfUnlistedProtected = evaluateAutomodePullRequests(
    makeInput([
      makeEligiblePr({
        files: ['.github/workflows/ci.yml'],
        reviews: [
          {
            id: 9015,
            reviewerLogin: 'unlisted-user',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Unauthorized approval'
          }
        ]
      })
    ], {policy: checkedInRawPolicy})
  );
  assert.equal(sfUnlistedProtected.decisions[0].reason, 'PROTECTED_CONTROL_PLANE_REQUIRES_HUMAN_APPROVAL');

  // Namespaced actor keys avoid human/bot collision when sharing a base login name
  const humanVsBotSameBase = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [
      makeConsumerPr({
        authorLogin: 'release-reviewer',
        authorIsBot: false,
        reviews: [
          {
            id: 9005,
            reviewerLogin: 'release-reviewer[bot]',
            reviewerIsBot: true,
            state: 'CHANGES_REQUESTED',
            commitOid: HEAD_A,
            body: 'Bot check requested changes'
          },
          {
            id: 9006,
            reviewerLogin: 'spellbook-owner',
            reviewerIsBot: false,
            state: 'APPROVED',
            commitOid: HEAD_A,
            body: 'Approved'
          }
        ]
      })
    ]
  });
  assert.equal(humanVsBotSameBase.decisions[0].reason, 'CHANGES_REQUESTED');

  // coveragePolicy enforcement via coverageByPr (passes at 97/90, fails below threshold, fails stale/missing/bot branchless)
  const covOk = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({number: 180})],
    coverageByPr: [
      {
        prNumber: 180,
        headSha: HEAD_A,
        expectedComponents: ['spellbook.core'],
        coverageReports: [{component: 'spellbook.core', head: HEAD_A, lines: 97, lineTotal: 100, branches: 90, branchTotal: 100}]
      }
    ]
  });
  assert.equal(covOk.enqueue.length, 1);

  const covBelow = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({number: 180})],
    coverageByPr: [
      {
        prNumber: 180,
        headSha: HEAD_A,
        expectedComponents: ['spellbook.core'],
        coverageReports: [{component: 'spellbook.core', head: HEAD_A, lines: 96, lineTotal: 100, branches: 95, branchTotal: 100}]
      }
    ]
  });
  assert.equal(covBelow.decisions[0].reason, 'COVERAGE_BELOW_THRESHOLD');

  const covMissingOrStale = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({number: 180}), makeConsumerPr({number: 181})],
    coverageByPr: [
      {
        prNumber: 180,
        headSha: OLD_SHA,
        expectedComponents: ['spellbook.core'],
        coverageReports: [{component: 'spellbook.core', head: OLD_SHA, lines: 100, lineTotal: 100, branches: 100, branchTotal: 100}]
      }
    ]
  });
  assert.deepEqual(
    covMissingOrStale.decisions.map(d => d.reason),
    ['COVERAGE_EVIDENCE_UNVERIFIED', 'COVERAGE_EVIDENCE_UNVERIFIED']
  );

  const covInvalidReport = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({number: 180})],
    coverageByPr: [
      {
        prNumber: 180,
        headSha: HEAD_A,
        expectedComponents: ['spellbook.core'],
        coverageReports: []
      }
    ]
  });
  assert.equal(covInvalidReport.decisions[0].reason, 'COVERAGE_EVIDENCE_UNVERIFIED');

  // Branchless exemption requires exact-head non-bot human approval by reviewedBy
  const covBranchlessOk = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({number: 180})],
    coverageByPr: [
      {
        prNumber: 180,
        headSha: HEAD_A,
        expectedComponents: ['spellbook.types'],
        coverageReports: [{component: 'spellbook.types', head: HEAD_A, lines: 10, lineTotal: 10, branches: 0, branchTotal: 0}],
        branchless: [{component: 'spellbook.types', head: HEAD_A, reviewedBy: 'spellbook-owner', reason: 'Pure constant schema exports'}]
      }
    ]
  });
  assert.equal(covBranchlessOk.enqueue.length, 1);

  const covBranchlessUnapproved = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: consumerPolicy,
    pullRequests: [makeConsumerPr({number: 180})],
    coverageByPr: [
      {
        prNumber: 180,
        headSha: HEAD_A,
        expectedComponents: ['spellbook.types'],
        coverageReports: [{component: 'spellbook.types', head: HEAD_A, lines: 10, lineTotal: 10, branches: 0, branchTotal: 0}],
        branchless: [{component: 'spellbook.types', head: HEAD_A, reviewedBy: 'unapproved-human', reason: 'Pure constant schema exports'}]
      }
    ]
  });
  assert.equal(covBranchlessUnapproved.decisions[0].reason, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');

  // Compact policy without reviewers/owners also round-trips through normalized policy form
  const compactConsumer = {
    version: 1,
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    baseBranch: 'main',
    requiredChecks: [{name: 'ci', appId: GITHUB_ACTIONS_APP_ID}],
    coveragePolicy: {profile: 'consumer', minLinePercent: 95, minBranchPercent: 90},
    protectedPaths: ['infra'],
    telemetryLearning: {
      schemaVersion: 1,
      enabled: true,
      consentVersion: 1,
      scope: 'sanitized-stage-and-gate-receipts',
      targetFactoryRepository: SOFTWARE_FACTORY_REPO,
      targetFactoryRepositoryId: SOFTWARE_FACTORY_REPO_ID,
      retentionDays: 30,
      allowedCategories: ['stage-latency']
    }
  };
  const resolvedCompact = resolveAutomodePolicy(compactConsumer, CONSUMER_REPO_ID);
  assert.equal(resolvedCompact.valid, true);
  const reResolvedCompact = resolveAutomodePolicy(resolvedCompact.policy, CONSUMER_REPO_ID);
  assert.equal(reResolvedCompact.valid, true);
  assert.equal(reResolvedCompact.policy.telemetryLearningConsentStatus, 'CONSENT_EXPLICIT_OPT_IN');

  // Compact policy without reviewers rejects non-empty branchless exemptions
  const compactBranchlessBlocked = evaluateAutomodePullRequests({
    repository: CONSUMER_REPO,
    repositoryId: CONSUMER_REPO_ID,
    policy: compactConsumer,
    pullRequests: [
      makeConsumerPr({
        number: 180,
        baseRefName: 'main',
        checkRuns: [
          {name: 'ci', status: 'completed', conclusion: 'success', appId: GITHUB_ACTIONS_APP_ID, headSha: HEAD_A},
          {name: 'CodeQL', status: 'completed', conclusion: 'success', appId: GITHUB_CODE_SCANNING_APP_ID, headSha: HEAD_A}
        ]
      })
    ],
    coverageByPr: [
      {
        prNumber: 180,
        headSha: HEAD_A,
        expectedComponents: ['spellbook.types'],
        coverageReports: [{component: 'spellbook.types', head: HEAD_A, lines: 10, lineTotal: 10, branches: 0, branchTotal: 0}],
        branchless: [{component: 'spellbook.types', head: HEAD_A, reviewedBy: 'spellbook-owner', reason: 'Pure constant schema exports'}]
      }
    ]
  });
  assert.equal(compactBranchlessBlocked.decisions[0].reason, 'BRANCHLESS_REVIEWER_UNAUTHORIZED');
});

test('fails closed on invalid, mismatched, weakened, tampered, or disabled caller policies and malformed coverageByPr', () => {
  const checkedInRawPolicy = JSON.parse(readFileSync(checkedInPolicyPath, 'utf8'));
  const parsedCheckedIn = parseRepositoryGatePolicyJson(JSON.stringify(checkedInRawPolicy), {
    expectedRepositoryId: SOFTWARE_FACTORY_REPO_ID
  });

  const compactFactoryPolicy = {
    version: 1,
    repository: SOFTWARE_FACTORY_REPO,
    repositoryId: SOFTWARE_FACTORY_REPO_ID,
    baseBranch: 'main',
    requiredChecks: checkedInRawPolicy.checks,
    coveragePolicy: {profile: 'software-factory', minLinePercent: 98, minBranchPercent: 95},
    protectedPaths: checkedInRawPolicy.protectedPaths
  };
  const compactConsumerPolicy = {
    version: 1,
    repository: 'Jamula/Spellbook',
    repositoryId: 987654321,
    baseBranch: 'main',
    requiredChecks: [{name: 'ci', appId: GITHUB_ACTIONS_APP_ID}],
    coveragePolicy: {profile: 'consumer', minLinePercent: 95, minBranchPercent: 90},
    protectedPaths: ['ios']
  };

  // Invalid / mismatched / weakened policies fail closed even when killSwitchActive is true
  const policyFailures = [
    [makeInput([], {repositoryId: 0, policy: checkedInRawPolicy}), 'REPOSITORY_IDENTITY_MISMATCH'],
    [makeInput([], {repository: 'Other/Repo', policy: checkedInRawPolicy}), 'REPOSITORY_IDENTITY_MISMATCH'],
    [makeInput([], {repositoryId: 999999, policy: checkedInRawPolicy}), 'REPOSITORY_IDENTITY_MISMATCH'],
    [makeInput([], {policy: '{not-json'}), 'INVALID_GATE_POLICY_JSON'],
    [makeInput([], {policy: null}), 'INVALID_GATE_POLICY_SCHEMA'],
    [makeInput([], {policy: {...checkedInRawPolicy, defaultBranch: 'develop'}, killSwitchActive: true}), 'WEAKENED_BASE_BRANCH'],
    [makeInput([], {policy: {...checkedInRawPolicy, coverage: {line: 97, branch: 95}}}), 'INVALID_GATE_POLICY_SCHEMA'],
    [makeInput([], {policy: {...compactFactoryPolicy, coveragePolicy: {profile: 'software-factory', minLinePercent: 97, minBranchPercent: 95}}}), 'WEAKENED_OR_INVALID_COVERAGE_POLICY'],
    [makeInput([], {repository: 'Jamula/Spellbook', repositoryId: 987654321, policy: {...compactConsumerPolicy, requireFormalApproval: false}}), 'WEAKENED_REVIEW_POLICY'],
    [makeInput([], {repository: 'Jamula/Spellbook', repositoryId: 987654321, policy: {...compactConsumerPolicy, coveragePolicy: {profile: 'consumer', minLinePercent: 94, minBranchPercent: 90}}}), 'WEAKENED_OR_INVALID_COVERAGE_POLICY'],
    [makeInput([], {policy: {...checkedInRawPolicy, checks: [{name: 'build-test', appId: GITHUB_ACTIONS_APP_ID}]}}), 'WEAKENED_REQUIRED_CHECKS'],
    [makeInput([], {policy: {...parsedCheckedIn.policy, requireExactHeadReview: false}}), 'INVALID_GATE_POLICY_SCHEMA'],
    [makeInput([], {policy: {...parsedCheckedIn.policy, telemetryLearningConsentStatus: 'CONSENT_EXPLICIT_OPT_IN'}}), 'INVALID_GATE_POLICY_SCHEMA'],
    [makeInput([], {policy: {...parsedCheckedIn.policy, extra: true}}), 'INVALID_GATE_POLICY_SCHEMA']
  ];
  for (const [input, expectedReason] of policyFailures) {
    const res = evaluateAutomodePullRequests(input);
    assert.equal(res.active, false);
    assert.equal(res.reason, expectedReason);
  }

  // Disabled policy (mode: disabled or killSwitch: true) or workflow kill switch returns AUTOMODE_DISABLED
  for (const disabledPolicy of [
    {...checkedInRawPolicy, mode: 'disabled'},
    {...checkedInRawPolicy, killSwitch: true}
  ]) {
    const res = evaluateAutomodePullRequests(makeInput([makeEligiblePr()], {policy: disabledPolicy}));
    assert.equal(res.active, false);
    assert.equal(res.reason, 'AUTOMODE_DISABLED');
  }
  const workflowKilledWithPolicy = evaluateAutomodePullRequests(
    makeInput([makeEligiblePr()], {policy: checkedInRawPolicy, killSwitchActive: true})
  );
  assert.equal(workflowKilledWithPolicy.reason, 'AUTOMODE_DISABLED');

  // Malformed coverageByPr inputs fail closed with INVALID_INPUT
  for (const badCoverage of [
    'not-array',
    [null],
    [{prNumber: 0, headSha: HEAD_A, expectedComponents: [], coverageReports: []}],
    [{prNumber: 180, headSha: 'bad', expectedComponents: [], coverageReports: []}],
    [
      {prNumber: 180, headSha: HEAD_A, expectedComponents: [], coverageReports: []},
      {prNumber: 180, headSha: HEAD_A, expectedComponents: [], coverageReports: []}
    ]
  ]) {
    assert.equal(
      evaluateAutomodePullRequests(makeInput([makeEligiblePr()], {coverageByPr: badCoverage})).reason,
      'INVALID_INPUT'
    );
  }

  // Proxy policy never triggers traps
  let traps = 0;
  const boom = () => {
    traps++;
    throw new Error('trap invoked');
  };
  const proxyPolicy = new Proxy(checkedInRawPolicy, {
    get: boom,
    has: boom,
    ownKeys: boom,
    getOwnPropertyDescriptor: boom,
    getPrototypeOf: boom
  });
  assert.equal(
    evaluateAutomodePullRequests(makeInput([], {policy: proxyPolicy})).reason,
    'INVALID_GATE_POLICY_SCHEMA'
  );
  assert.equal(traps, 0);
});
