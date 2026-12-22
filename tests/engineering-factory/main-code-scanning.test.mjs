import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {parse} from 'yaml';
import {
  evaluateShadowPullRequestsForPolicy, isProtectedControlPlanePath, isSafeRepoRelativePath, parseRepositoryGatePolicyJson,
  validateRepositoryGatePolicy
} from '../../tools/engineering-factory/anti-rogue-audit.mjs';
import {collectMainCodeScanning, verifyMainCodeScanning} from '../../tools/engineering-factory/main-code-scanning.mjs';

const head = 'a'.repeat(40), prHead = 'b'.repeat(40);
const producer = 'dynamic/github-code-scanning/codeql';
const languages = ['actions', 'csharp', 'javascript-typescript'];
const root = 'repos/Example/Consumer';
const ref = 'refs/heads/main';
const completed = {status: 'completed', conclusion: 'success'};
const summary = {name: 'CodeQL', appId: 57789};
const nonCodeqlChecks = ['build', 'Test coverage', 'webkit-smoke', 'ios-safari-compat', 'release-readiness', 'validate-policy']
  .map(name => ({name, appId: 15368}));
const legacy = {
  version: 1, repository: 'Example/Consumer', repositoryId: 123, baseBranch: 'main',
  requiredChecks: [...nonCodeqlChecks, summary], coveragePolicy: {profile: 'consumer', minLinePercent: 97, minBranchPercent: 90},
  protectedPaths: []
};
const configured = {...legacy, mainCodeScanning: {workflowId: 456, languages}};
const normalized = validateRepositoryGatePolicy(configured).policy;
const list = `actions/workflows/456/runs?head_sha=${head}&branch=main&per_page=100`;
const jobsPath = 'actions/runs/789/attempts/2/jobs?per_page=100';
const analysisPage = page => `code-scanning/analyses?ref=refs%2Fheads%2Fmain&tool_name=CodeQL&per_page=100&page=${page}`;
const fixture = () => {
  const run = {
    ...completed, id: 789, workflow_id: 456, path: producer, event: 'dynamic', run_attempt: 2, check_suite_id: 987,
    repository: {id: 123}, head_repository: {id: 123}, head_branch: 'main', head_sha: head
  };
  const jobs = [], checks = [], analyses = [];
  for (const [index, language] of languages.entries()) {
    const id = 110 + index, checkId = 210 + index;
    const url = `https://github.com/Example/Consumer/actions/runs/789/job/${id}`;
    const context = {...completed, name: `Analyze (${language})`, head_sha: head};
    jobs.push({
      ...context, id, run_id: 789, run_attempt: 2, html_url: url,
      check_run_url: `https://api.github.com/${root}/check-runs/${checkId}`,
      started_at: '2026-01-01T00:01:00Z', completed_at: '2026-01-01T00:02:00Z'
    });
    checks.push({...context, id: checkId, details_url: url, check_suite: {id: 987}, app: {id: 15368}});
    analyses.push({
      id: 310 + index, tool: {name: 'CodeQL'}, ref, commit_sha: head, analysis_key: `${producer}:analyze`,
      category: `/language:${language}`, created_at: '2026-01-01T00:01:30Z', error: ''
    });
  }
  return {runs: {total_count: 1, workflow_runs: [run]}, inventory: {total_count: 3, jobs}, checks, analyses};
};

function collector(data, overrides = new Map(), readHead = () => head) {
  const paths = [];
  const result = () => collectMainCodeScanning(path => {
    assert.ok(path.startsWith(`${root}/`));
    const relative = path.slice(root.length + 1);
    paths.push(relative);
    if (overrides.has(relative)) return overrides.get(relative)();
    if (relative === list) return data.runs;
    if (relative === jobsPath) return data.inventory;
    if (relative === analysisPage(1)) return data.analyses;
    const check = data.checks.find(item => relative === `check-runs/${item.id}`);
    assert.ok(check, `Unexpected metadata request: ${relative}`);
    return check;
  }, readHead, normalized, head);
  return {result, paths};
}

test('native Code Scanning binds the latest exact-main attempt and complete language evidence', () => {
  const data = fixture();
  const current = data.analyses.splice(0);
  const older = Array.from({length: 100}, (_, index) => ({...current[0], id: 500 + index, commit_sha: prHead}));
  data.analyses = older;
  const {result, paths} = collector(data, new Map([[analysisPage(2), () => current]]));
  const evidence = result();
  assert.equal(verifyMainCodeScanning(evidence, normalized, head), true);
  const reads = [jobsPath, 'check-runs/210', 'check-runs/211', 'check-runs/212', analysisPage(1), analysisPage(2)];
  assert.deepEqual(paths, [list, ...reads, ...reads, list]);
  assert.deepEqual(JSON.parse(evidence).analyses.map(item => item.id), [310, 311, 312]);
});

test('native evidence rejects wrong producers, stale and non-successful metadata, and ambiguous or malformed joins', () => {
  const cases = [
    ['ambiguous runs', d => d.runs.total_count = 2],
    ['truncated run inventory', d => d.runs.workflow_runs = []],
    ['incomplete run inventory', d => d.runs.incomplete_results = true],
    ['missing run identity', d => d.runs.workflow_runs[0].id = null],
    ['missing attempt identity', d => d.runs.workflow_runs[0].run_attempt = 0],
    ['missing suite', d => d.runs.workflow_runs[0].check_suite_id = null],
    ['same names from Code Quality', d => d.runs.workflow_runs[0].path = 'dynamic/github-code-quality/codeql'],
    ['wrong workflow ID', d => d.runs.workflow_runs[0].workflow_id = 444],
    ['non-dynamic run', d => d.runs.workflow_runs[0].event = 'push'],
    ['wrong run repository', d => d.runs.workflow_runs[0].repository = {id: 124}],
    ['fork run', d => d.runs.workflow_runs[0].head_repository = {id: 124}],
    ['wrong run branch', d => d.runs.workflow_runs[0].head_branch = 'other'],
    ['stale run', d => d.runs.workflow_runs[0].head_sha = prHead],
    ['failed latest run', d => d.runs.workflow_runs[0].conclusion = 'failure'],
    ['missing language job', d => d.inventory.jobs.pop()],
    ['invalid job inventory', d => d.inventory.jobs = null],
    ['incomplete job inventory', d => d.inventory.incomplete_results = true],
    ['truncated job count', d => d.inventory.total_count = 2],
    ['ambiguous language job', d => d.inventory.jobs[1].name = d.inventory.jobs[0].name],
    ['duplicate job ID', d => {
      d.inventory.jobs[1].id = d.inventory.jobs[0].id;
      d.inventory.jobs[1].html_url = d.checks[1].details_url = d.inventory.jobs[0].html_url;
    }],
    ['invalid check URL', d => d.inventory.jobs[0].check_run_url = d.inventory.jobs[0].html_url],
    ['missing check URL', d => delete d.inventory.jobs[0].check_run_url],
    ['wrong returned check ID', d => d.checks[0].id = 999],
    ['wrong check suite', d => d.checks[0].check_suite = {id: 888}],
    ['wrong check app', d => d.checks[0].app = {id: 57789}],
    ['wrong job run', d => d.inventory.jobs[0].run_id = 888],
    ['previous attempt job', d => d.inventory.jobs[0].run_attempt = 1],
    ['stale job', d => d.inventory.jobs[0].head_sha = prHead],
    ['failed job', d => d.inventory.jobs[0].conclusion = 'failure'],
    ['wrong job URL', d => d.inventory.jobs[0].html_url += '/stale'],
    ['wrong check name', d => d.checks[0].name = 'CodeQL'],
    ['stale check', d => d.checks[0].head_sha = prHead],
    ['skipped check', d => d.checks[0].conclusion = 'skipped'],
    ['wrong check details', d => d.checks[0].details_url += '/stale'],
    ['malformed analysis list', d => d.analyses = {}],
    ['wrong analysis ref', d => d.analyses[0].ref = 'refs/pull/1/merge'],
    ['malformed analysis SHA', d => d.analyses[0].commit_sha = 'main'],
    ['stale analysis SHA', d => d.analyses[0].commit_sha = prHead],
    ['unrelated analysis key', d => d.analyses[0].analysis_key = 'github-code-quality:analyze'],
    ['empty analysis key', d => d.analyses[0].analysis_key = ''],
    ['invalid analysis key', d => delete d.analyses[0].analysis_key],
    ['wrong analysis tool', d => d.analyses[0].tool = {name: 'Other'}],
    ['missing analysis language', d => d.analyses.pop()],
    ['duplicate analysis category', d => d.analyses[1].category = d.analyses[0].category],
    ['duplicate analysis ID', d => d.analyses[1].id = d.analyses[0].id],
    ['invalid analysis ID', d => d.analyses[0].id = null],
    ['analysis error', d => d.analyses[0].error = 'processing failed'],
    ['analysis from earlier attempt', d => d.analyses[0].created_at = '2026-01-01T00:00:59Z'],
    ['analysis at start boundary', d => d.analyses[0].created_at = '2026-01-01T00:01:00Z'],
    ['analysis at end boundary', d => d.analyses[0].created_at = '2026-01-01T00:02:00Z'],
    ['analysis after job', d => d.analyses[0].created_at = '2026-01-01T00:02:01Z'],
    ['noncanonical timestamp', d => d.analyses[0].created_at = '2026-02-31T00:01:30Z'],
    ['unparseable timestamp', d => d.analyses[0].created_at = '2026-14-01T00:01:30Z'],
    ['missing timestamp', d => delete d.inventory.jobs[0].started_at],
    ['malformed timestamp', d => d.inventory.jobs[0].completed_at = 'now']
  ];
  for (const [label, change] of cases) {
    const data = fixture();
    const pathOverrides = new Map();
    change(data);
    if (label === 'wrong returned check ID') pathOverrides.set('check-runs/210', () => data.checks[0]);
    assert.equal(collector(data, pathOverrides).result(), null, label);
  }
});

test('native evidence fails closed on denied reads, bounded pagination, and revalidation drift', () => {
  const denied = new Map([[analysisPage(1), () => { throw new Error('403'); }]]);
  assert.throws(collector(fixture(), denied).result, {message: 'MAIN_CODE_SCANNING_READ_FAILED'});
  const data = fixture();
  const page = Array.from({length: 100}, (_, index) => ({...data.analyses[0], id: 500 + index, commit_sha: prHead}));
  const capped = new Map(Array.from({length: 5}, (_, index) =>
    [analysisPage(index + 1), () => page.map(item => ({...item, id: item.id + 100 * index}))]));
  assert.equal(collector(data, capped).result(), null);
  const oversized = new Map([[analysisPage(1), () => [...page, page[0]]]]);
  assert.equal(collector(data, oversized).result(), null);
  assert.throws(collector(data, new Map(), () => prHead).result, {message: 'MAIN_CODE_SCANNING_REVALIDATION_DRIFT'});
  let snapshots = 0;
  const drift = new Map([[list, () => {
    if (++snapshots === 1) return data.runs;
    return {...data.runs, workflow_runs: [{...data.runs.workflow_runs[0], run_attempt: 3}]};
  }]]);
  assert.throws(collector(data, drift).result, {message: 'MAIN_CODE_SCANNING_REVALIDATION_DRIFT'});
  let analysisReads = 0;
  const changedAnalyses = new Map([[analysisPage(1), () => ++analysisReads === 1
    ? data.analyses : data.analyses.map(row => ({...row, id: row.id + 100}))]]);
  assert.throws(collector(data, changedAnalyses).result, {message: 'MAIN_CODE_SCANNING_REVALIDATION_DRIFT'});
});

test('opt-in policy preserves the PR CodeQL producer and never removes explicit main requirements', () => {
  assert.equal(isProtectedControlPlanePath('tools/engineering-factory/main-code-scanning.mjs'), true);
  assert.deepEqual(normalized.requiredChecks, legacy.requiredChecks);
  assert.deepEqual(normalized.mainRequiredChecks, nonCodeqlChecks);
  const explicit = validateRepositoryGatePolicy({...configured, mainRequiredChecks: legacy.requiredChecks});
  assert.deepEqual(explicit.policy.mainRequiredChecks, legacy.requiredChecks);
  const tracked = JSON.parse(readFileSync(new URL('../../.github/softwarefactory-policy.json', import.meta.url)));
  const factory = {...tracked, checks: [...tracked.checks, summary], mainCodeScanning: configured.mainCodeScanning};
  assert.deepEqual(validateRepositoryGatePolicy(factory).policy.mainCodeScanning, configured.mainCodeScanning);
  let getterReads = 0;
  const getter = {workflowId: 456, get languages() { getterReads++; return languages; }};
  for (const mainCodeScanning of [
    undefined, null, getter, {...configured.mainCodeScanning, workflowId: 0},
    {workflowId: 456, languages: new Array(1)}, {workflowId: 456, languages: []},
    {workflowId: 456, languages: ['actions', 'actions']}, {workflowId: 456, languages: [null]},
    {workflowId: 456, languages: ['bad category']}
  ]) {
    assert.equal(validateRepositoryGatePolicy({...legacy, mainCodeScanning}).reason, 'INVALID_MAIN_CODE_SCANNING_POLICY');
  }
  assert.equal(getterReads, 0);
  assert.equal(validateRepositoryGatePolicy({...configured, requiredChecks: [...nonCodeqlChecks, {...summary, appId: 15368}]}).reason,
    'INVALID_MAIN_CODE_SCANNING_POLICY');
});

test('opt-in affects only main CodeQL and cannot bypass build, platform, review, coverage, or stop gates', () => {
  const evidence = collector(fixture()).result();
  const exact = (checks, headSha) => checks.map(check => ({...check, ...completed, headSha}));
  const namedJobs = languages.map(language => ({name: `Analyze (${language})`, appId: 15368}));
  const mainHealth = {
    headOid: head, rollupState: 'SUCCESS', checksComplete: true,
    checkRuns: exact([...nonCodeqlChecks, ...namedJobs], head), codeScanningEvidence: evidence
  };
  const pr = {
    number: 1, headRefOid: prHead, isDraft: false, baseRefName: 'main', headRepositoryId: 123, mergeQueueEntry: null,
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', authorLogin: 'author', authorIsBot: false,
    changedFilesComplete: true, files: ['src/app.mjs'], reviewThreadsComplete: true, unresolvedThreadCount: 0,
    reviewsComplete: true, reviews: [{id: 1, reviewerLogin: 'reviewer', reviewerIsBot: false, state: 'APPROVED', commitOid: prHead, body: ''}],
    statusCheckRollupState: 'SUCCESS', checkRunsComplete: true, checkRuns: exact([...legacy.requiredChecks, ...namedJobs], prHead)
  };
  const coverageByPr = [{
    prNumber: 1, headSha: prHead, expectedComponents: ['app'],
    coverageReports: [{component: 'app', head: prHead, lines: 97, lineTotal: 100, branches: 90, branchTotal: 100}]
  }];
  const evaluate = overrides => evaluateShadowPullRequestsForPolicy({policy: configured, mainHealth, pullRequests: [pr], coverageByPr, ...overrides});
  assert.equal(evaluate().shadowEligibleCount, 1);
  assert.equal(evaluate({policy: legacy}).reason, 'MAIN_UNHEALTHY');
  const withSummary = {...mainHealth, checkRuns: [...mainHealth.checkRuns, ...exact([summary], head)]};
  assert.equal(evaluate({policy: legacy, mainHealth: withSummary}).shadowEligibleCount, 1);
  assert.equal(evaluate({policy: {...configured, mainRequiredChecks: legacy.requiredChecks}}).reason, 'MAIN_UNHEALTHY');
  for (const codeScanningEvidence of [undefined, null, 'null', '{', ' '.repeat(65537), JSON.stringify({run: {id: 1}})]) {
    assert.equal(evaluate({mainHealth: {...withSummary, codeScanningEvidence}}).reason, 'MAIN_CODE_SCANNING_UNVERIFIED');
  }
  for (const check of nonCodeqlChecks) {
    assert.equal(evaluate({mainHealth: {...mainHealth, checkRuns: mainHealth.checkRuns.filter(row => row.name !== check.name)}}).reason,
      'MAIN_UNHEALTHY', check.name);
  }
  assert.equal(evaluate({mainHealth: {...mainHealth, rollupState: 'FAILURE'}}).reason, 'MAIN_UNHEALTHY');
  assert.equal(evaluate({policy: {...configured, killSwitch: true}}).status, 'DISABLED_BY_POLICY');
  for (const [candidate, reason] of [
    [{...pr, reviews: []}, 'EXACT_HEAD_INDEPENDENT_REVIEW_REQUIRED'],
    [{...pr, checkRuns: exact([...nonCodeqlChecks, ...namedJobs], prHead)}, 'REQUIRED_CHECKS_INCOMPLETE'],
    [{...pr, checkRuns: exact([...nonCodeqlChecks, ...namedJobs, {...summary, appId: 15368}], prHead)}, 'UNTRUSTED_CHECK_APP'],
    [{...pr, checkRuns: exact([...nonCodeqlChecks, ...namedJobs, summary], head)}, 'REQUIRED_CHECKS_INCOMPLETE']
  ]) {
    assert.equal(evaluate({pullRequests: [candidate]}).decisions[0].reason, reason);
  }
  assert.equal(evaluate({coverageByPr: []}).decisions[0].reason, 'COVERAGE_EVIDENCE_UNVERIFIED');
});

test('reusable shadow workflow collects only when opted in and rechecks repository, ref, and SHA', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/reusable-automode-enqueue.yml', import.meta.url), 'utf8');
  const source = workflow.slice(workflow.indexOf('const codeScanningEvidence ='), workflow.indexOf('const verdict ='));
  const wire = new Function(
    'collectMainCodeScanning', 'ghJson', 'readRepository', 'policy', 'repoId', 'defaultBranch', 'defaultBranchOid',
    `${source}\nreturn codeScanningEvidence;`
  );
  const data = {databaseId: 123, defaultBranchRef: {name: 'main', target: {oid: head}}};
  let calls = 0;
  const invoke = (policy, observed = data) => wire((api, readHead, loadedPolicy, exactHead) => {
    calls++;
    assert.equal(loadedPolicy, normalized);
    assert.equal(exactHead, head);
    api(`${root}/${analysisPage(1)}`);
    return readHead();
  }, args => assert.deepEqual(args, ['api', `${root}/${analysisPage(1)}`]), () => observed, policy, 123, 'main', head);
  assert.equal(invoke(legacy), null);
  assert.equal(calls, 0);
  assert.equal(invoke(normalized), head);
  assert.equal(invoke(normalized, {...data, databaseId: 124}), null);
  assert.equal(invoke(normalized, {...data, defaultBranchRef: {name: 'other', target: {oid: head}}}), null);
  assert.equal(invoke(normalized, {...data, defaultBranchRef: {name: 'main', target: {oid: prHead}}}), prHead);
});

const workflow = name => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));
const proofWorkflow = workflow('reusable-codeql-shadow-proof');
const proofJob = proofWorkflow.jobs.prove;
const identityStep = proofJob.steps.find(step => step.id === 'attest_factory');
const proofStep = proofJob.steps.find(step => step.id === 'proof');
const factoryPath = 'Jamula/SoftwareFactory/.github/workflows/reusable-codeql-shadow-proof.yml';
const factoryOid = 'c'.repeat(40);
const factoryRef = `${factoryPath}@${factoryOid}`;
const inlineNode = step => step.run.split("<<'EOF'\n")[1].split('\nEOF')[0].replace(/^import .+;\n/gm, '');

test('CodeQL proof is opt-in, manual-only and grants no new legacy permissions', () => {
  assert.deepEqual(Object.keys(proofWorkflow.on), ['workflow_call']);
  const {inputs, outputs} = proofWorkflow.on.workflow_call;
  assert.deepEqual(Object.keys(inputs).sort(), ['enabled', 'factory_ref', 'scan_config_json']);
  assert.equal(inputs.enabled.default, false);
  assert.deepEqual(Object.keys(outputs).sort(), ['head_sha', 'verdict']);
  assert.equal(proofWorkflow.on.workflow_call.secrets, undefined);
  assert.deepEqual(proofWorkflow.permissions, {});
  assert.deepEqual(proofJob.permissions, {actions: 'read', checks: 'read', contents: 'read', 'security-events': 'read'});
  assert.match(proofJob.if, /inputs\.enabled && github\.event_name == 'workflow_dispatch' && github\.ref_protected && vars\.FACTORY_KILL_SWITCH != 'true'/);
  const [setup, identity, checkout] = proofJob.steps;
  assert.equal(identity, identityStep);
  assert.equal(identity.env.GH_TOKEN, '${{ github.token }}');
  assert.match(checkout.with.ref, /^[0-9a-f]{40}$/);
  assert.deepEqual(checkout.with, {
    repository: 'Jamula/SoftwareFactory', ref: proofStep.env.VERIFIER_OID, path: 'softwarefactory', 'persist-credentials': false
  });
  assert.equal(setup.with['node-version'], '26.13.1');
  for (const {uses} of proofJob.steps.filter(step => step.uses)) assert.match(uses, /@[0-9a-f]{40}$/);
  assert.match(proofStep.run.split("<<'EOF'")[0], /git -C softwarefactory rev-parse HEAD.*!= "\$VERIFIER_OID"/);
  assert.equal(proofStep.env.PROOF_TOKEN, '${{ github.token }}');
  const legacyWorkflow = workflow('reusable-automode-enqueue');
  assert.equal(legacyWorkflow.permissions['security-events'], undefined);
  assert.equal(legacyWorkflow.jobs['evaluate-shadow'].permissions['security-events'], undefined);
});

const factoryRun = () => ({
  id: 789, run_attempt: 2, event: 'workflow_dispatch', head_sha: head,
  repository: {id: 123, full_name: 'Example/Consumer'},
  referenced_workflows: [{path: factoryRef, sha: factoryOid}]
});

function attestFactory({env = {}, load = () => JSON.stringify(factoryRun())} = {}) {
  const requests = [], errors = [];
  const process = {env: {
    GITHUB_REPOSITORY: 'Example/Consumer', GITHUB_REPOSITORY_ID: '123', GITHUB_SHA: head,
    GITHUB_RUN_ID: '789', GITHUB_RUN_ATTEMPT: '2', GITHUB_OUTPUT: 'fixture-output',
    FACTORY_REF: factoryOid, JOB_WORKFLOW_REF: factoryRef, JOB_WORKFLOW_SHA: factoryOid, GH_TOKEN: 'fixture-token',
    ...env
  }};
  new Function('execFileSync', 'process', 'console', inlineNode(identityStep))(
    (command, args, options) => {
      requests.push([command, ...args, options.stdio]);
      return load();
    }, process, {error: message => errors.push(message)}
  );
  return {requests, errors, exitCode: process.exitCode};
}

test('CodeQL proof attests the checkout revision from the exact caller run attempt', () => {
  assert.deepEqual(attestFactory(), {
    requests: [['gh', 'api', '--hostname', 'github.com', `${root}/actions/runs/789/attempts/2`, ['ignore', 'pipe', 'pipe']]],
    errors: [], exitCode: undefined
  });
});

test('CodeQL proof refuses checkout when factory provenance cannot be verified', () => {
  const reject = (result, name, expectedReads = 1) => {
    assert.equal(result.requests.length, expectedReads, name);
    assert.deepEqual(result.errors, ['CODEQL_PROOF_FACTORY_REVISION_UNVERIFIED'], name);
    assert.equal(result.exitCode, 1, name);
  };
  for (const [name, env] of [
    ['mutable factory pin', {FACTORY_REF: 'main'}],
    ['different job ref', {JOB_WORKFLOW_REF: `${factoryPath}@refs/heads/main`}],
    ['different job revision', {JOB_WORKFLOW_SHA: prHead}],
    ['missing credentials', {GH_TOKEN: ''}]
  ]) reject(attestFactory({env}), name, 0);
  for (const [name, patch] of [
    ['wrong run', {id: 790}],
    ['wrong run attempt', {run_attempt: 1}],
    ['nonmanual event', {event: 'pull_request'}],
    ['wrong caller repository', {repository: {id: 124, full_name: 'Example/Consumer'}}],
    ['wrong caller head', {head_sha: prHead}],
    ['missing references', {referenced_workflows: undefined}],
    ['different workflow', {referenced_workflows: [{path: `Example/Consumer/.github/workflows/other.yml@${factoryOid}`, sha: factoryOid}]}],
    ['different revision', {referenced_workflows: [{path: factoryRef, sha: prHead}]}],
    ['ambiguous reference', {referenced_workflows: [
      {path: factoryRef, sha: factoryOid}, {path: `${factoryPath}@refs/heads/main`, sha: factoryOid}
    ]}]
  ]) reject(attestFactory({load: () => JSON.stringify({...factoryRun(), ...patch})}), name);
  reject(attestFactory({load: () => { throw new Error('403 non-public response'); }}), 'denied metadata');
  reject(attestFactory({load: () => '{'}), 'malformed metadata');
});

const repositoryFile = (path, value) => ({
  type: 'file', path, encoding: 'base64', content: Buffer.from(JSON.stringify(value)).toString('base64')
});

function runProof({policy = legacy, env = {}, responses = new Map()} = {}) {
  const data = fixture();
  const branchPath = `${root}/branches/main`;
  const policyPath = `${root}/contents/.github/softwarefactory-policy.json?ref=${head}`;
  const reads = [], outputs = [], errors = [];
  const executable = '/pinned/node';
  const process = {
    execPath: executable,
    env: {
      GITHUB_REPOSITORY: 'Example/Consumer', GITHUB_REPOSITORY_ID: '123', GITHUB_REF: ref, GITHUB_SHA: head,
      CALLER_WORKFLOW_SHA: head, PROOF_TOKEN: 'fixture-token', SCAN_CONFIG: JSON.stringify(configured.mainCodeScanning),
      GITHUB_OUTPUT: 'fixture-output', ...env
    }
  };
  const api = (command, [moduleArg, evalArg, , path], options) => {
    reads.push(path);
    assert.equal(command, executable);
    assert.deepEqual([moduleArg, evalArg], ['--input-type=module', '-e']);
    assert.deepEqual(options.env, {PROOF_TOKEN: 'fixture-token'});
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    assert.ok(path === root || path.startsWith(`${root}/`));
    if (responses.has(path)) return JSON.stringify(responses.get(path)());
    if (path === root) return JSON.stringify({id: 123, full_name: 'Example/Consumer', default_branch: 'main'});
    if (path === branchPath) return JSON.stringify({name: 'main', protected: true, commit: {sha: head}});
    if (path === policyPath) return JSON.stringify(repositoryFile('.github/softwarefactory-policy.json', policy));
    if (path === `${root}/${list}`) return JSON.stringify(data.runs);
    if (path === `${root}/${jobsPath}`) return JSON.stringify(data.inventory);
    if (path === `${root}/${analysisPage(1)}`) return JSON.stringify(data.analyses);
    const check = data.checks.find(item => path === `${root}/check-runs/${item.id}`);
    assert.ok(check, `Unexpected metadata request: ${path}`);
    return JSON.stringify(check);
  };
  new Function('execFileSync', 'appendFileSync', 'isSafeRepoRelativePath', 'parseRepositoryGatePolicyJson',
    'collectMainCodeScanning', 'process', 'console', inlineNode(proofStep))(
    api, (path, output) => {
      assert.equal(path, process.env.GITHUB_OUTPUT);
      outputs.push(output);
    }, isSafeRepoRelativePath, parseRepositoryGatePolicyJson, collectMainCodeScanning, process, {error: message => errors.push(message)}
  );
  return {reads, outputs, errors, exitCode: process.exitCode};
}

test('CodeQL proof emits only a verdict and SHA after re-reading the protected default head', () => {
  for (const args of [{}, {policy: configured, env: {SCAN_CONFIG: ''}}]) {
    const result = runProof(args);
    assert.equal(result.exitCode, undefined);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.outputs, [`verdict=EXACT_DEFAULT_CODEQL_VERIFIED\nhead_sha=${head}\n`]);
    assert.equal(result.reads.filter(path => path === `${root}/${analysisPage(1)}`).length, 2);
    assert.deepEqual(result.reads.slice(-2), [root, `${root}/branches/main`]);
  }
});

test('CodeQL proof-only selection does not require the Automode CodeQL check', () => {
  const policy = {...legacy, requiredChecks: nonCodeqlChecks};
  const result = runProof({policy});
  assert.equal(result.exitCode, undefined);
  assert.deepEqual(result.outputs, [`verdict=EXACT_DEFAULT_CODEQL_VERIFIED\nhead_sha=${head}\n`]);
  const deployedOptIn = runProof({
    policy: {...policy, mainCodeScanning: configured.mainCodeScanning}, env: {SCAN_CONFIG: ''}
  });
  assert.deepEqual(deployedOptIn.errors, ['CODEQL_PROOF_POLICY_REJECTED']);
  assert.deepEqual(deployedOptIn.outputs, []);
});

test('CodeQL proof denies stopped, untrusted or unconfigured requests before reading analyses', () => {
  for (const args of [
    {env: {PROOF_TOKEN: ''}}, {env: {CALLER_WORKFLOW_SHA: prHead}}, {env: {GITHUB_REF: 'refs/pull/1/merge'}},
    {env: {GITHUB_REPOSITORY_ID: '124'}}, {env: {SCAN_CONFIG: ''}},
    {env: {SCAN_CONFIG: JSON.stringify({...configured.mainCodeScanning, analyses: []})}},
    {env: {SCAN_CONFIG: JSON.stringify({workflowId: 0, languages})}},
    {env: {SCAN_CONFIG: JSON.stringify({workflowId: 456, languages: []})}},
    {env: {SCAN_CONFIG: JSON.stringify({workflowId: 456, languages: ['actions', 'actions']})}},
    {env: {SCAN_CONFIG: JSON.stringify({workflowId: 456, languages: ['bad category']})}},
    {policy: configured}, {policy: {...legacy, mode: 'disabled'}}, {policy: {...legacy, killSwitch: true}},
    {responses: new Map([[`${root}/branches/main`, () => ({name: 'main', protected: false, commit: {sha: head}})]])},
    {responses: new Map([[root, () => ({id: 123, full_name: 'Example/Consumer', default_branch: 'trunk'})]])}
  ]) {
    const result = runProof(args);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.outputs, []);
    assert.ok(result.reads.every(path => !path.includes('/code-scanning/')));
  }
});

test('CodeQL proof fails closed without disclosing denied reads, incomplete evidence or head drift', () => {
  const analysesPath = `${root}/${analysisPage(1)}`;
  const branchPath = `${root}/branches/main`;
  let branchReads = 0;
  for (const [path, response, reason] of [
    [analysesPath, () => { throw new Error('403 non-public response'); }, 'MAIN_CODE_SCANNING_READ_FAILED'],
    [analysesPath, () => [], 'CODEQL_PROOF_EVIDENCE_UNVERIFIED'],
    [branchPath, () => ({name: 'main', protected: true, commit: {sha: ++branchReads === 1 ? head : prHead}}),
      'MAIN_CODE_SCANNING_REVALIDATION_DRIFT']
  ]) {
    const result = runProof({responses: new Map([[path, response]])});
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.outputs, []);
    assert.deepEqual(result.errors, [reason]);
  }
});

const quotaRef = 'docs/evidence/quota evidence.json';
const quotaEndpoint = `${root}/contents/docs/evidence/quota%20evidence.json?ref=${head}`;
const quotaPolicy = {...legacy, billingAttribution: {
  usageAttributedToRepository: true, billedAccountIsolated: false, perRepoQuotaVerified: true,
  zeroOverageHardStopVerified: true, quotaEvidenceRef: quotaRef
}};
const quotaReceipt = {
  schemaVersion: 1, repository: legacy.repository, repositoryId: legacy.repositoryId, evidenceRef: quotaRef,
  summary: {accepted: true, billedAccountIsolated: false, perRepoQuotaVerified: true, zeroOverageHardStopVerified: true}
};

test('CodeQL proof validates cited quota evidence at the exact policy head', () => {
  const responses = new Map([[quotaEndpoint, () => repositoryFile(quotaRef, quotaReceipt)]]);
  for (const args of [
    {policy: quotaPolicy},
    {policy: {...quotaPolicy, mainCodeScanning: configured.mainCodeScanning}, env: {SCAN_CONFIG: ''}}
  ]) {
    const result = runProof({...args, responses});
    assert.equal(result.exitCode, undefined);
    assert.deepEqual(result.outputs, [`verdict=EXACT_DEFAULT_CODEQL_VERIFIED\nhead_sha=${head}\n`]);
    assert.deepEqual(result.reads.filter(path => path.includes('/contents/')), [
      `${root}/contents/.github/softwarefactory-policy.json?ref=${head}`, quotaEndpoint
    ]);
  }
});

test('CodeQL proof rejects missing, invalid or out-of-scope quota evidence before reading analyses', () => {
  const invalidPath = {...quotaPolicy, billingAttribution: {...quotaPolicy.billingAttribution, quotaEvidenceRef: '../quota.json'}};
  for (const [policy, read, reason] of [
    [invalidPath, null, 'CODEQL_PROOF_POLICY_REJECTED'],
    [quotaPolicy, () => { throw new Error('404 non-public response'); }, 'CODEQL_PROOF_API_READ_FAILED'],
    [quotaPolicy, () => repositoryFile('docs/other.json', quotaReceipt), 'CODEQL_PROOF_POLICY_REJECTED'],
    [quotaPolicy, () => repositoryFile(quotaRef, {...quotaReceipt, repositoryId: 124}), 'CODEQL_PROOF_POLICY_REJECTED']
  ]) {
    const result = runProof({policy, responses: read ? new Map([[quotaEndpoint, read]]) : new Map()});
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.errors, [reason]);
    assert.deepEqual(result.outputs, []);
    assert.ok(result.reads.every(path => !path.includes('/code-scanning/')));
    assert.equal(result.reads.filter(path => path.includes('/contents/')).length, read ? 2 : 1);
  }
});
