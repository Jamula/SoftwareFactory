import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parse} from 'yaml';
import {auditOnboardingIssuesAndMilestones} from '../../tools/engineering-factory/consumer-onboarding.mjs';
import {
  ISSUE_INTAKE_LABELS,
  createIssueIntakeGitHubClient,
  evaluateIssueIntake,
  isIssueIntakePullRequest,
  parseIssueIntakeCursor,
  parseIssueIntakeMilestones,
  runIssueIntake,
  selectIssueIntakeArtifact,
  validIssueIntakeRepository
} from '../../tools/engineering-factory/issue-intake.mjs';

const repository = 'example/consumer';
const repositoryId = 123;
const milestone = (number, title, state = 'open') => ({number, title, state});
const milestones = [milestone(2, 'M01 — Autonomous'), milestone(11, 'M02 — Fast')];
const body = '### Entry Criteria\n- A concrete prerequisite.\n### Exit Criteria\n- An exact test passes.\n### What Success Looks Like\n- A measured outcome.';
const issue = (overrides = {}) => ({
  number: 1, title: 'Unclassified issue', state: 'open', body, milestone: null, labels: [],
  repository_url: `https://api.github.com/repos/${repository}`, ...overrides
});
const label = name => ({name});
const expected = (plan, state, reasons = []) => {
  assert.equal(plan.state, state);
  assert.deepEqual(plan.reasons, reasons);
};

test('routes explicit major/minor tokens, preserves assignments and handles ambiguous or missing routes fail-closed', () => {
  assert.deepEqual(evaluateIssueIntake(issue({title: '[M01.02 P1] Work'}), milestones).milestone,
    {action: 'assign', milestone: milestones[0]});
  const specific = [...milestones, milestone(12, 'M01.02: Specific')];
  assert.equal(evaluateIssueIntake(issue({title: '[M01.02 P1] Work'}), specific).milestone.milestone.number, 12);
  assert.equal(evaluateIssueIntake(issue({title: 'M01 work'}), specific).milestone.milestone.number, 2);
  const assigned = milestone(99, 'User assigned');
  assert.deepEqual(evaluateIssueIntake(issue({milestone: assigned}), milestones).milestone,
    {action: 'preserve', milestone: assigned});
  expected(evaluateIssueIntake(issue({milestone: {...assigned, state: 'closed'}}), milestones),
    'needs-clarification', ['MILESTONE_NOT_OPEN']);
  expected(evaluateIssueIntake(issue({title: 'M09 work'}), milestones),
    'needs-clarification', ['MILESTONE_ROUTE_NOT_FOUND']);
  expected(evaluateIssueIntake(issue({title: 'M01 work'}), [...milestones, milestone(20, 'M01: Duplicate')]),
    'needs-clarification', ['AMBIGUOUS_MILESTONE']);
  assert.deepEqual(evaluateIssueIntake(issue({title: 'M01 work'}), [...milestones, milestone(20, 'M01: Duplicate')]).milestone,
    {action: 'none', reason: 'AMBIGUOUS_MILESTONE'});
  assert.deepEqual(evaluateIssueIntake(issue(), [milestones[0]]).milestone,
    {action: 'assign', milestone: milestones[0]});
  assert.deepEqual(evaluateIssueIntake(issue(), []).milestone,
    {action: 'create', milestone: {number: null, title: 'Intake', state: 'open'}});
});

test('uses an open Intake fallback, never reopens a closed Intake, and reports substantive readiness reasons', () => {
  const intake = milestone(20, 'Intake');
  expected(evaluateIssueIntake(issue(), [...milestones, intake]), 'ready');
  assert.equal(evaluateIssueIntake(issue(), [...milestones, intake]).milestone.milestone.number, 20);
  expected(evaluateIssueIntake(issue(), [...milestones, {...intake, state: 'closed'}]),
    'needs-clarification', ['INTAKE_MILESTONE_CLOSED']);
  expected(evaluateIssueIntake(issue({body: '### Entry Criteria\n- TBD\n### Exit Criteria\n- [ ]\n### What Success Looks Like\n- _No response_'}), [...milestones, intake]),
    'needs-clarification', ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS']);
  const plan = evaluateIssueIntake(issue({labels: [label('READY-TO-START'), label('human'), label('needs-clarity')]}), [...milestones, intake]);
  expected(plan, 'needs-clarification', ['TRIAGE_NEEDS_CLARITY']);
  assert.deepEqual(plan.labelActions, {add: ['needs-clarification'], remove: ['READY-TO-START']});
  expected(evaluateIssueIntake(issue({labels: ['needs-clarity']}), [...milestones, intake]),
    'needs-clarification', ['TRIAGE_NEEDS_CLARITY']);
  assert.deepEqual(evaluateIssueIntake(issue({labels: [label('needs-clarification'), label('ready-to-start')]}), [...milestones, intake]).labelActions,
    {add: [], remove: ['needs-clarification']});
  assert.deepEqual(evaluateIssueIntake(issue({state: 'closed', labels: [label('ready-to-start'), label('needs-clarity')]}), []).labelActions,
    {add: [], remove: ['ready-to-start']});
});

test('three-level tokens select exact, minor and major routes without generic fallback and reject malformed explicit tokens', () => {
  const major = milestone(2, 'M01 — Autonomous');
  const minor = milestone(12, 'M01.02 — Specific');
  const exact = milestone(13, 'M01.02.01 — Exact');
  const intake = milestone(20, 'Intake');
  const title = '[M01.02.01 P0] Work';
  assert.equal(evaluateIssueIntake(issue({title}), [major, minor, exact, intake]).milestone.milestone.number, 13);
  assert.equal(evaluateIssueIntake(issue({title}), [major, minor, intake]).milestone.milestone.number, 12);
  assert.equal(evaluateIssueIntake(issue({title}), [major, intake]).milestone.milestone.number, 2);
  expected(evaluateIssueIntake(issue({title}), [intake]), 'needs-clarification', ['MILESTONE_ROUTE_NOT_FOUND']);
  expected(evaluateIssueIntake(issue({title}), [milestone(21, 'M01.02.01 duplicate'), exact]), 'needs-clarification', ['AMBIGUOUS_MILESTONE']);
  for (const malformed of ['M01.02.01.02 work', 'M01.02.x work', 'M01.2 work', 'M1 work', 'M01.02.001 work']) {
    expected(evaluateIssueIntake(issue({title: malformed}), [intake]), 'needs-clarification', ['INVALID_ISSUE_MILESTONE_TOKEN']);
  }
  assert.equal(evaluateIssueIntake(issue({title: 'M01.02.01x work'}), [intake]).milestone.reason, 'INVALID_ISSUE_MILESTONE_TOKEN');
});

test('invalid issue readiness bodies stay write-free, are recorded, and do not block backlog progress', async () => {
  const invalidBody = `${body}\u202e`;
  for (const state of ['open', 'closed']) {
    const invalid = issue({state, body: invalidBody});
    assert.deepEqual(evaluateIssueIntake(invalid, milestones), {number: 1, state: 'invalid', reason: 'INVALID_ISSUE_READINESS_INPUT'});
    const fixture = fakeApi({items: [invalid, issue({number: 2, title: 'M01 explicit'})]});
    const skipped = await runIssueIntake({repository, repositoryId, backlog: true, batchSize: 1, api: fixture.api});
    assert.deepEqual(skipped.results, [{number: 1, state: 'invalid', reason: 'INVALID_ISSUE_READINESS_INPUT'}]);
    assert.equal(skipped.nextCursor, 'cursor-1');
    assert.equal(skipped.hasNextPage, true);
    assert.deepEqual(fixture.writes, []);
    const single = fakeApi({items: [invalid]});
    await assert.rejects(runIssueIntake({repository, repositoryId, backlog: false, issueNumber: 1, api: single.api}), /INVALID_ISSUE_READINESS_INPUT/);
    assert.deepEqual(single.writes, []);
  }
  const fresh = fakeApi({items: [issue({title: 'M01 explicit'}), issue({number: 2}), issue({number: 3, title: 'M02 explicit'})]});
  const get = fresh.api.get;
  fresh.api.get = async path => {
    const result = await get(path);
    if (path.endsWith('/issues/2')) result.body = invalidBody;
    return result;
  };
  const mixed = await runIssueIntake({repository, repositoryId, backlog: true, batchSize: 2, api: fresh.api});
  assert.equal(mixed.hasNextPage, true);
  assert.equal(mixed.nextCursor, 'cursor-2');
  assert.equal(mixed.results[0].number, 1);
  assert.equal(mixed.results[0].state, 'ready');
  assert.deepEqual(mixed.results[1], {number: 2, state: 'invalid', reason: 'INVALID_ISSUE_READINESS_INPUT'});
  assert.equal(fresh.writes.some(item => item.path.includes('/issues/2')), false);
  assert.equal(fresh.writes.some(item => item.method === 'patch' && item.path.endsWith('/issues/1')), true);
  const rest = await runIssueIntake({repository, repositoryId, backlog: true, batchSize: 2, backlogCursor: mixed.nextCursor, api: fresh.api});
  assert.equal(rest.hasNextPage, false);
  assert.equal(rest.nextCursor, null);
  assert.equal(rest.results[0].number, 3);
  assert.equal(fresh.writes.some(item => item.path.includes('/issues/2')), false);
  const late = fakeApi({items: [issue({title: 'M01 explicit'}), issue({number: 2, title: 'M02 explicit'})]});
  const lateGet = late.api.get;
  let lateReads = 0;
  late.api.get = async path => {
    const result = await lateGet(path);
    if (path.endsWith('/issues/1') && ++lateReads === 3) result.body = invalidBody;
    return result;
  };
  const lateResult = await runIssueIntake({repository, repositoryId, backlog: true, api: late.api});
  assert.deepEqual(lateResult.results[0], {number: 1, state: 'invalid', reason: 'INVALID_ISSUE_READINESS_INPUT'});
  assert.equal(lateResult.results[1].number, 2);
  assert.equal(late.writes.some(item => item.path.includes('/issues/1')), false);
  const failed = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const failedGet = failed.api.get;
  let failedReads = 0;
  failed.api.get = async path => {
    if (path.endsWith('/issues/1') && ++failedReads === 1) throw Object.assign(new Error('boom'), {status: 500});
    return failedGet(path);
  };
  await assert.rejects(runIssueIntake({repository, repositoryId, backlog: true, api: failed.api}), /boom/);
  assert.deepEqual(failed.writes, []);
});

test('validates repository-scoped cursor artifacts and selects only trusted default-branch workflow runs', async () => {
  const cursor = {schemaVersion: 1, repository, repositoryId, cursor: 'opaque-1'};
  assert.equal(parseIssueIntakeCursor(cursor, repository, repositoryId), 'opaque-1');
  assert.equal(parseIssueIntakeCursor({...cursor, cursor: null}, repository, repositoryId), null);
  let calls = 0;
  const getter = Object.defineProperty({...cursor}, 'cursor', {enumerable: true, get() { calls++; return 'bad'; }});
  const proxy = new Proxy({}, {getPrototypeOf() { calls++; throw Error('trap'); }});
  for (const value of [getter, proxy, null, [], {...cursor, extra: true}, {...cursor, schemaVersion: 2}, {...cursor, repository: 'other/repo'},
    {...cursor, repositoryId: 124}, {...cursor, cursor: ''}, {...cursor, cursor: 'bad\ncursor'}, {...cursor, cursor: 'x'.repeat(4097)}]) {
    assert.equal(parseIssueIntakeCursor(value, repository, repositoryId), undefined);
  }
  assert.equal(parseIssueIntakeCursor(cursor, 'bad', repositoryId), undefined);
  assert.equal(parseIssueIntakeCursor(cursor, repository, 0), undefined);
  assert.equal(calls, 0);
  const artifact = (id, created, changes = {}) => ({id, name: 'softwarefactory-issue-intake-cursor', expired: false,
    created_at: created, workflow_run: {id, repository_id: repositoryId, head_repository_id: repositoryId}, ...changes});
  const earlier = artifact(10, '2026-12-19T00:00:00Z');
  const latest = artifact(11, '2026-12-20T00:00:00Z');
  const tie = artifact(12, '2026-12-20T00:00:00Z');
  const current = {id: 100, workflow_id: 90, path: '.github/workflows/issue-intake.yml', repository: {id: repositoryId, full_name: repository}};
  const trusted = (id = 11, overrides = {}) => ({...current, id, event: 'schedule', status: 'completed', conclusion: 'success',
    head_branch: 'main', head_sha: 'a'.repeat(40), head_repository: {id: repositoryId, full_name: repository}, ...overrides});
  const api = (artifacts, runs = {}) => ({
    list: async () => artifacts,
    get: async path => {
      const id = Number(path.split('/').at(-1));
      if (id === 100) return current;
      if (runs[id] instanceof Error) throw runs[id];
      return runs[id] ?? trusted(id);
    }
  });
  assert.equal(await selectIssueIntakeArtifact(api([earlier, latest, tie]), repository, repositoryId, 100, 'main'), 12);
  assert.equal(await selectIssueIntakeArtifact(api([artifact(2, 'bad'), artifact(3, '2026-12-20T00:00:00Z', {expired: true}),
    artifact(4, '2026-12-20T00:00:00Z', {name: 'different'}), artifact(5, '2026-12-20T00:00:00Z', {workflow_run: {repository_id: 999}}),
    artifact(6, '2026-12-20T00:00:00Z', {workflow_run: {repository_id: repositoryId, head_repository_id: 999}}),
    artifact(7, '2026-12-20T00:00:00Z', {workflow_run: null}), null]), repository, repositoryId, 100, 'main'), null);
  for (const value of [{}, {artifacts: {}}]) {
    await assert.rejects(selectIssueIntakeArtifact({get: api([]).get, list: async () => value.artifacts}, repository, repositoryId, 100, 'main'), /INVALID_ISSUE_INTAKE_ARTIFACTS/);
  }
  assert.equal(await selectIssueIntakeArtifact(api([artifact(0, '2026-12-20T00:00:00Z')]), repository, repositoryId, 100, 'main'), null);
  await assert.rejects(selectIssueIntakeArtifact(api([]), repository, 0, 100, 'main'), /INVALID_ISSUE_INTAKE_ARTIFACT_SCOPE/);
  for (const overrides of [{workflow_id: 91}, {path: 'other'}, {head_branch: 'pr'}, {event: 'pull_request'}, {status: 'in_progress'},
    {conclusion: 'failure'}, {head_sha: 'bad'}, {head_repository: {id: 999}}, {repository: {id: 999}}]) {
    assert.equal(await selectIssueIntakeArtifact(api([latest, earlier], {11: trusted(11, overrides)}), repository, repositoryId, 100, 'main'), 10);
  }
  assert.equal(await selectIssueIntakeArtifact(api([latest, earlier], {11: Object.assign(Error('gone'), {status: 404})}), repository, repositoryId, 100, 'main'), 10);
  await assert.rejects(selectIssueIntakeArtifact(api([latest], {11: Object.assign(Error('denied'), {status: 403})}), repository, repositoryId, 100, 'main'), /denied/);
  await assert.rejects(selectIssueIntakeArtifact({get: async () => null, list: api([]).list}, repository, repositoryId, 100, 'main'), /INVALID_ISSUE_INTAKE_WORKFLOW/);
  assert.equal(await selectIssueIntakeArtifact(api([latest], {11: trusted(11, {event: 'workflow_dispatch'})}), repository, repositoryId, 100, 'main'), 11);
});

test('rejects malformed and getter/proxy inventories, milestones, labels and issue metadata without executing them', () => {
  assert.equal(validIssueIntakeRepository('example/consumer'), true);
  for (const value of ['', 'example/../consumer', 'example/.', 'a', 'a/b\n', 'https://example/a']) assert.equal(validIssueIntakeRepository(value), false);
  assert.equal(parseIssueIntakeMilestones([milestones[0], {...milestones[0], number: 99}]), null);
  assert.equal(parseIssueIntakeMilestones([milestones[0], {...milestones[0], title: 'Other'}]), null);
  assert.equal(parseIssueIntakeMilestones([milestone(1, 'bad', 'unknown')]), null);
  assert.equal(parseIssueIntakeMilestones(new Array(1)), null);
  let calls = 0;
  const getter = {};
  Object.defineProperty(getter, 'number', {enumerable: true, get() { calls++; return 1; }});
  const proxy = new Proxy({}, {getPrototypeOf() { calls++; throw Error('trap'); }});
  for (const value of [getter, proxy, null, [], 'bad']) assert.equal(evaluateIssueIntake(value, []).reason, 'INVALID_ISSUE_INTAKE_INPUT');
  assert.equal(evaluateIssueIntake(issue(), proxy).reason, 'INVALID_MILESTONE_INVENTORY');
  assert.equal(evaluateIssueIntake(issue({labels: [label('duplicate'), label('DUPLICATE')]}), []).reason, 'INVALID_ISSUE_INTAKE_INPUT');
  assert.equal(evaluateIssueIntake(issue({labels: [label('')]}), []).reason, 'INVALID_ISSUE_INTAKE_INPUT');
  assert.equal(evaluateIssueIntake(issue({milestone: {number: 1, title: 'bad'}}), []).reason, 'INVALID_ISSUE_INTAKE_INPUT');
  assert.equal(evaluateIssueIntake(issue({body: undefined}), []).reason, 'INVALID_ISSUE_INTAKE_INPUT');
  assert.equal(evaluateIssueIntake(issue({pull_request: {}}), []).reason, 'INVALID_ISSUE_INTAKE_INPUT');
  const withoutMilestone = issue();
  delete withoutMilestone.milestone;
  const withoutLabels = issue();
  delete withoutLabels.labels;
  const withoutBody = issue();
  delete withoutBody.body;
  for (const value of [withoutMilestone, withoutLabels, withoutBody, issue({state: 'unknown'}), issue({title: 'bad\nline'}), issue({labels: null})]) {
    assert.equal(evaluateIssueIntake(value, []).reason, 'INVALID_ISSUE_INTAKE_INPUT');
  }
  assert.equal(isIssueIntakePullRequest(issue({pull_request: {}})), true);
  assert.equal(isIssueIntakePullRequest(issue()), false);
  assert.equal(calls, 0);
});

function fakeApi({items = [], inventory = milestones, labels = [], repo = {id: repositoryId, full_name: repository}} = {}) {
  const writes = [];
  const reads = [];
  const store = {items: structuredClone(items), inventory: structuredClone(inventory), labels: structuredClone(labels)};
  const api = {
    async get(path) {
      reads.push(path);
      if (path === `repos/${repository}`) return repo;
      if (path.includes('/issues/')) return structuredClone(store.items.find(item => item.number === Number(path.split('/').at(-1))));
      if (path.includes('/labels/')) return store.labels.find(item => item.name === path.split('/').at(-1));
      throw Error(path);
    },
    async list(path) {
      reads.push(path);
      if (path.includes('/milestones')) return structuredClone(store.inventory);
      if (path.includes('/issues')) return structuredClone(store.items);
      if (path.includes('/labels')) return structuredClone(store.labels);
      throw Error(path);
    },
    async page(repository, cursor, size) {
      const items = await this.list(`repos/${repository}/issues?state=open&per_page=100`);
      if (!Array.isArray(items)) return {items, endCursor: null, hasNextPage: false};
      const start = cursor === null ? 0 : Number(cursor.slice('cursor-'.length));
      if (cursor !== null && (!cursor.startsWith('cursor-') || !Number.isSafeInteger(start) || start < 0)) throw Error('invalid fake cursor');
      const selected = items.slice(start, start + size);
      const hasNextPage = start + selected.length < items.length;
      return {items: selected, endCursor: selected.length ? `cursor-${start + selected.length}` : null, hasNextPage};
    },
    async post(path, input) {
      writes.push({method: 'post', path, input});
      if (path.endsWith('/milestones')) {
        const result = {number: 50, title: input.title, state: 'open'};
        store.inventory.push(result);
        return result;
      }
      if (path === `repos/${repository}/labels`) {
        const result = {name: input.name};
        store.labels.push(result);
        return result;
      }
      const number = Number(path.split('/')[4]);
      const target = store.items.find(item => item.number === number);
      target.labels.push(...input.labels.map(label));
      return target;
    },
    async patch(path, input) {
      writes.push({method: 'patch', path, input});
      const target = store.items.find(item => item.number === Number(path.split('/').at(-1)));
      target.milestone = store.inventory.find(item => item.number === input.milestone);
      return target;
    },
    async delete(path) {
      writes.push({method: 'delete', path});
      const number = Number(path.split('/')[4]);
      const target = store.items.find(item => item.number === number);
      target.labels = target.labels.filter(item => item.name !== decodeURIComponent(path.split('/').at(-1)));
      return null;
    }
  };
  return {api, writes, reads, store};
}

test('runner creates Intake and both labels lazily, applies only readiness labels, and is idempotent', async () => {
  const fixture = fakeApi({items: [issue(), issue({number: 2, title: 'M01 explicit', labels: [label('needs-clarification'), label('human')]})]});
  const options = {repository, repositoryId, backlog: true, api: fixture.api};
  const first = await runIssueIntake(options);
  assert.equal(first.issueCount, 2);
  assert.deepEqual(first.results.map(item => item.state), ['ready', 'ready']);
  assert.deepEqual(first.results.map(item => item.milestone.number), [50, 2]);
  assert.deepEqual(fixture.writes.map(item => item.method), ['post', 'post', 'patch', 'post', 'patch', 'post', 'delete']);
  assert.deepEqual(fixture.writes[0], {method: 'post', path: `repos/${repository}/labels`, input: {name: 'ready-to-start', color: '0e8a16', description: 'Open milestone and substantive issue criteria; not execution authorization.'}});
  const creation = fixture.writes.find(item => item.path.endsWith('/milestones'));
  assert.deepEqual(auditOnboardingIssuesAndMilestones({inventoryComplete: true, milestones: [{number: 50, title: 'Intake', state: 'open', description: creation.input.description}], issues: []}).summary,
    {totalOpenMilestones: 1, readyOpenMilestones: 1, nonCompliantOpenMilestones: 0, closedMilestonesSkipped: 0, totalOpenIssues: 0, readyOpenIssues: 0, nonCompliantOpenIssues: 0, closedIssuesSkipped: 0});
  for (const heading of ['Entry Criteria', 'Exit Criteria', 'What Success Looks Like']) assert.ok(creation.input.description.includes(`### ${heading}\n- `));
  assert.equal(fixture.store.items[1].labels.some(item => item.name === 'human'), true);
  assert.deepEqual(fixture.writes.filter(item => item.method === 'patch').map(item => item.input), [{milestone: 50}, {milestone: 2}]);
  fixture.writes.length = 0;
  const second = await runIssueIntake(options);
  assert.equal(second.issueCount, 2);
  assert.deepEqual(fixture.writes, []);
  assert.equal(JSON.stringify(second).includes(body), false);
});

test('runner handles single issues, closed issues, pull requests and rechecks milestone races before writes', async () => {
  const fixture = fakeApi({items: [issue({number: 4, title: 'M01 explicit', body: null, labels: [label('ready-to-start'), label('needs-clarity')]}), issue({number: 5, state: 'closed', labels: [label('needs-clarification')]})]});
  const options = {repository, repositoryId, issueNumber: 4, backlog: false, api: fixture.api};
  const single = await runIssueIntake(options);
  assert.deepEqual(single.results[0].reasons, ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS', 'TRIAGE_NEEDS_CLARITY']);
  assert.deepEqual(fixture.writes.filter(item => item.method === 'delete').map(item => item.path), [`repos/${repository}/issues/4/labels/ready-to-start`]);
  assert.ok(fixture.writes.some(item => item.method === 'post' && item.input.labels?.[0] === 'needs-clarification'));
  const closed = await runIssueIntake({...options, issueNumber: 5});
  assert.equal(closed.results[0].state, 'closed');
  assert.ok(fixture.writes.some(item => item.method === 'delete' && item.path.endsWith('/5/labels/needs-clarification')));
  const pr = fakeApi({items: [issue({number: 6, pull_request: {}})]});
  assert.equal((await runIssueIntake({...options, issueNumber: undefined, backlog: true, api: pr.api})).issueCount, 0);
  await assert.rejects(runIssueIntake({...options, issueNumber: 6, api: pr.api}), /NOT_AN_ISSUE/);
  const raced = fakeApi({items: [issue({number: 7, title: 'M01 explicit'})]});
  const original = raced.api.get;
  let reads = 0;
  raced.api.get = async path => {
    const result = await original(path);
    if (path.endsWith('/issues/7') && ++reads === 2) {
      raced.store.items[0].milestone = milestone(99, 'Human assignment');
      result.milestone = raced.store.items[0].milestone;
    }
    return result;
  };
  const race = await runIssueIntake({...options, issueNumber: 7, api: raced.api});
  assert.deepEqual(race.results[0].milestone, {action: 'preserve', number: 99});
  assert.equal(raced.writes.some(item => item.method === 'patch'), false);
});

test('backlog refreshes existing milestones and re-evaluates readiness labels from the latest issue', async () => {
  const assigned = milestone(99, 'Human assignment');
  const fixture = fakeApi({items: [
    issue({number: 1, milestone: assigned, labels: [label('ready-to-start'), label('human')]}),
    issue({number: 2, milestone: assigned, labels: [label('needs-clarification')]}),
    issue({number: 3, milestone: assigned, labels: []}),
    issue({number: 4, milestone: assigned, labels: [label('needs-clarification'), label('human')]})
  ], labels: [label('ready-to-start'), label('needs-clarification')]});
  const list = fixture.api.list;
  let changed = false;
  fixture.api.list = async path => {
    const result = await list(path);
    if (path.includes('/issues') && !changed) {
      changed = true;
      fixture.store.items[0].body = null;
      fixture.store.items[1].labels = [label('ready-to-start')];
      fixture.store.items[2].labels = [label('needs-clarity')];
      fixture.store.items[3].labels = [label('needs-clarity'), label('needs-clarification'), label('human')];
    }
    return result;
  };
  const options = {repository, repositoryId, backlog: true, api: fixture.api};
  const result = await runIssueIntake(options);
  assert.deepEqual(result.results.map(item => [item.number, item.state, item.reasons, item.milestone]), [
    [1, 'needs-clarification', ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS'], {action: 'preserve', number: 99}],
    [2, 'ready', [], {action: 'preserve', number: 99}],
    [3, 'needs-clarification', ['TRIAGE_NEEDS_CLARITY'], {action: 'preserve', number: 99}],
    [4, 'needs-clarification', ['TRIAGE_NEEDS_CLARITY'], {action: 'preserve', number: 99}]
  ]);
  assert.deepEqual(fixture.writes, [
    {method: 'post', path: `repos/${repository}/issues/1/labels`, input: {labels: ['needs-clarification']}},
    {method: 'delete', path: `repos/${repository}/issues/1/labels/ready-to-start`},
    {method: 'post', path: `repos/${repository}/issues/3/labels`, input: {labels: ['needs-clarification']}}
  ]);
  assert.deepEqual(fixture.store.items[0].labels, [label('human'), label('needs-clarification')]);
  assert.deepEqual(fixture.store.items[1].labels, [label('ready-to-start')]);
  assert.deepEqual(fixture.store.items[3].labels, [label('needs-clarity'), label('needs-clarification'), label('human')]);
  assert.equal(fixture.reads.filter(path => path.includes('/issues/')).length, 8);
  fixture.writes.length = 0;
  const rerun = await runIssueIntake(options);
  assert.deepEqual(rerun, result);
  assert.deepEqual(fixture.writes, []);
});

test('runner rejects invalid, stale and pull-request refreshes before writes, including already-milestoned issues', async () => {
  const assigned = milestone(99, 'Human assignment');
  const options = {repository, repositoryId, backlog: true};
  const invalidRefresh = fakeApi({items: [issue({number: 1, milestone: assigned}), issue({number: 2, title: 'M01 explicit'})]});
  const invalidGet = invalidRefresh.api.get;
  invalidRefresh.api.get = async path => {
    const value = await invalidGet(path);
    if (path.endsWith('/issues/1')) delete value.labels;
    return value;
  };
  const skipped = await runIssueIntake({...options, api: invalidRefresh.api});
  assert.deepEqual(skipped.results[0], {number: 1, state: 'invalid', reason: 'INVALID_ISSUE_INTAKE_INPUT'});
  assert.equal(skipped.results[1].number, 2);
  assert.equal(invalidRefresh.writes.some(item => item.path.includes('/issues/1')), false);
  for (const [change, reason] of [
    [value => { value.repository_url = 'https://api.github.com/repos/other/repo'; }, /ISSUE_REPOSITORY_MISMATCH/],
    [value => { value.pull_request = {}; }, /NOT_AN_ISSUE/]
  ]) {
    const fixture = fakeApi({items: [issue({number: 1, milestone: assigned})]});
    const get = fixture.api.get;
    fixture.api.get = async path => {
      const value = await get(path);
      if (path.endsWith('/issues/1')) change(value);
      return value;
    };
    await assert.rejects(runIssueIntake({...options, api: fixture.api}), reason);
    assert.deepEqual(fixture.writes, []);
  }
  for (const [initial, changed] of [
    [issue({title: 'M01 explicit'}), 'M02 changed'],
    [issue(), 'M01 changed'],
    [issue({title: 'M01 explicit'}), 'Unclassified issue']
  ]) {
    const fixture = fakeApi({items: [initial]});
    const get = fixture.api.get;
    fixture.api.get = async path => {
      const value = await get(path);
      if (path.endsWith('/issues/1')) value.title = changed;
      return value;
    };
    await assert.rejects(runIssueIntake({...options, api: fixture.api}), /STALE_ISSUE_MILESTONE/);
    assert.deepEqual(fixture.writes, []);
  }
});

test('runner rejects invalid, mismatched, duplicate and stale evidence before unsafe writes', async () => {
  const fixture = fakeApi({items: [issue()]});
  const options = {repository, repositoryId, backlog: true, api: fixture.api};
  for (const change of [{repository: 'example/../consumer'}, {repositoryId: 0}, {backlog: false}, {issueNumber: 0}, {issueNumber: 1}]) {
    await assert.rejects(runIssueIntake({...options, ...change}), /INVALID_ISSUE_INTAKE_REQUEST/);
  }
  await assert.rejects(runIssueIntake({...options, repositoryId: 999}), /REPOSITORY_IDENTITY_MISMATCH/);
  const wrong = fakeApi({items: [issue({repository_url: 'https://api.github.com/repos/other/repo'})]});
  await assert.rejects(runIssueIntake({...options, api: wrong.api}), /ISSUE_REPOSITORY_MISMATCH/);
  const duplicate = fakeApi({items: [issue(), issue()]});
  await assert.rejects(runIssueIntake({...options, api: duplicate.api}), /DUPLICATE_ISSUE/);
  const invalid = fakeApi({items: [issue({body: undefined}), issue({number: 2, title: 'M01 explicit'})]});
  const skippedInvalid = await runIssueIntake({...options, api: invalid.api});
  assert.deepEqual(skippedInvalid.results[0], {number: 1, state: 'invalid', reason: 'INVALID_ISSUE_INTAKE_INPUT'});
  assert.equal(skippedInvalid.results[1].number, 2);
  assert.equal(skippedInvalid.hasNextPage, false);
  assert.equal(skippedInvalid.nextCursor, null);
  assert.equal(invalid.writes.some(item => item.path.includes('/issues/1')), false);
  const inventory = fakeApi({items: [issue()], inventory: [milestones[0], {...milestones[0], title: 'Duplicate'}]});
  await assert.rejects(runIssueIntake({...options, api: inventory.api}), /INVALID_MILESTONE_INVENTORY/);
  const badLabels = fakeApi({items: [issue()], labels: [label('same'), label('SAME')]});
  await assert.rejects(runIssueIntake({...options, api: badLabels.api}), /INVALID_LABEL_INVENTORY/);
  for (const labels of [[null], [label('')]]) {
    const malformed = fakeApi({items: [issue()], labels});
    await assert.rejects(runIssueIntake({...options, api: malformed.api}), /INVALID_LABEL_INVENTORY/);
    assert.deepEqual(malformed.writes, []);
  }
  const nonArrayLabels = fakeApi({items: [issue()]});
  const listLabels = nonArrayLabels.api.list;
  nonArrayLabels.api.list = async path => path.includes('/labels') ? {} : listLabels(path);
  await assert.rejects(runIssueIntake({...options, api: nonArrayLabels.api}), /INVALID_LABEL_INVENTORY/);
  const badList = fakeApi({items: [issue()]});
  const listIssues = badList.api.list;
  badList.api.list = async path => path.includes('/issues') ? {} : listIssues(path);
  await assert.rejects(runIssueIntake({...options, api: badList.api}), /INVALID_ISSUE_INVENTORY/);
  const wrongFresh = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const freshGet = wrongFresh.api.get;
  wrongFresh.api.get = async path => {
    const result = await freshGet(path);
    if (path.endsWith('/issues/1')) result.repository_url = 'https://api.github.com/repos/other/repo';
    return result;
  };
  await assert.rejects(runIssueIntake({...options, api: wrongFresh.api}), /ISSUE_REPOSITORY_MISMATCH/);
  const invalidFresh = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const invalidGet = invalidFresh.api.get;
  invalidFresh.api.get = async path => {
    const result = await invalidGet(path);
    if (path.endsWith('/issues/1')) delete result.labels;
    return result;
  };
  const skippedFresh = await runIssueIntake({...options, api: invalidFresh.api});
  assert.deepEqual(skippedFresh.results, [{number: 1, state: 'invalid', reason: 'INVALID_ISSUE_INTAKE_INPUT'}]);
  assert.equal(invalidFresh.writes.some(item => item.path.includes('/issues/1')), false);
  assert.deepEqual(fixture.writes, []);
  const stale = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const get = stale.api.get;
  let reads = 0;
  stale.api.get = async path => {
    const result = await get(path);
    if (path.endsWith('/issues/1') && ++reads === 1) result.title = 'M02 changed';
    return result;
  };
  await assert.rejects(runIssueIntake({...options, api: stale.api}), /STALE_ISSUE_MILESTONE/);
  assert.equal(stale.writes.some(item => item.method === 'patch'), false);
});

test('runner recovers only label/milestone creation races and idempotent removals', async () => {
  const fixture = fakeApi({items: [issue({title: 'M01 explicit', labels: [label('needs-clarification')]})]});
  fixture.api.post = async (path, input) => {
    if (path.endsWith('/labels') && input.name) {
      fixture.store.labels.push({name: 'READY-TO-START'});
      throw Object.assign(new Error('conflict'), {status: 422});
    }
    return fixture.api.originalPost(path, input);
  };
  fixture.api.originalPost = fakeApi().api.post;
  await assert.rejects(runIssueIntake({repository, repositoryId, backlog: true, api: fixture.api}), /LABEL_CREATION_CONFLICT/);
  const recoveredLabel = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const recoveredPost = recoveredLabel.api.post;
  recoveredLabel.api.post = async (path, input) => {
    if (path === `repos/${repository}/labels`) {
      recoveredLabel.store.labels.push({name: 'READY-TO-START'});
      throw Object.assign(new Error('conflict'), {status: 422});
    }
    return recoveredPost(path, input);
  };
  recoveredLabel.api.get = async path => path.endsWith('/labels/ready-to-start') ? {name: 'ready-to-start'} :
    fakeApi({items: recoveredLabel.store.items, inventory: recoveredLabel.store.inventory}).api.get(path);
  assert.equal((await runIssueIntake({repository, repositoryId, backlog: true, api: recoveredLabel.api})).results[0].state, 'ready');
  const badLabel = fakeApi({items: [issue({title: 'M01 explicit'})]});
  badLabel.api.post = async () => ({name: 'wrong'});
  await assert.rejects(runIssueIntake({repository, repositoryId, backlog: true, api: badLabel.api}), /GITHUB_INVALID_RESPONSE/);
  const race = fakeApi({items: [issue()]});
  const originalPost = race.api.post;
  race.api.post = async (path, input) => {
    if (path.endsWith('/milestones')) {
      race.store.inventory.push(milestone(50, 'Intake'));
      throw Object.assign(new Error('conflict'), {status: 422});
    }
    return originalPost(path, input);
  };
  assert.equal((await runIssueIntake({repository, repositoryId, backlog: true, api: race.api})).results[0].milestone.number, 50);
  const badMilestone = fakeApi({items: [issue()]});
  badMilestone.api.post = async (path, input) => path.endsWith('/milestones') ? {number: 50, title: 'Wrong', state: 'open'} : {name: input.name};
  await assert.rejects(runIssueIntake({repository, repositoryId, backlog: true, api: badMilestone.api}), /GITHUB_INVALID_RESPONSE/);
  for (const [current, reason] of [[milestone(50, 'Intake', 'closed'), /INTAKE_MILESTONE_CLOSED/], [null, /MILESTONE_CREATION_CONFLICT/]]) {
    const conflict = fakeApi({items: [issue()]});
    const post = conflict.api.post;
    conflict.api.post = async (path, input) => {
      if (path.endsWith('/milestones')) {
        if (current) conflict.store.inventory.push(current);
        throw Object.assign(new Error('conflict'), {status: 422});
      }
      return post(path, input);
    };
    await assert.rejects(runIssueIntake({repository, repositoryId, backlog: true, api: conflict.api}), reason);
  }
  const newLabel = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const originalGet = newLabel.api.get;
  let getCount = 0;
  newLabel.api.get = async path => {
    const result = await originalGet(path);
    if (path.endsWith('/issues/1') && ++getCount === 1) {
      newLabel.store.items[0].body = null;
      result.body = null;
    }
    return result;
  };
  const changed = await runIssueIntake({repository, repositoryId, backlog: true, api: newLabel.api});
  assert.equal(changed.results[0].label, 'needs-clarification');
  assert.ok(newLabel.writes.some(item => item.method === 'post' && item.input.name === 'needs-clarification'));
  const removal = fakeApi({items: [issue({state: 'closed', labels: [label('ready-to-start')]})]});
  removal.api.delete = () => { throw Object.assign(new Error('gone'), {status: 404}); };
  assert.equal((await runIssueIntake({repository, repositoryId, backlog: true, api: removal.api})).results[0].state, 'closed');
  removal.api.delete = () => { throw Object.assign(new Error('denied'), {status: 403}); };
  await assert.rejects(runIssueIntake({repository, repositoryId, backlog: true, api: removal.api}), /denied/);
});

test('backlog pagination is bounded, resumable, and rejects malformed page and cursor evidence', async () => {
  const fixture = fakeApi({items: [issue({title: 'M01 explicit'}), issue({number: 2, title: 'M01 explicit'}), issue({number: 3, title: 'M01 explicit'})]});
  const options = {repository, repositoryId, backlog: true, api: fixture.api, batchSize: 1};
  const first = await runIssueIntake(options);
  assert.deepEqual([first.issueCount, first.nextCursor, first.hasNextPage], [1, 'cursor-1', true]);
  const second = await runIssueIntake({...options, backlogCursor: first.nextCursor});
  assert.deepEqual([second.issueCount, second.nextCursor, second.hasNextPage], [1, 'cursor-2', true]);
  const third = await runIssueIntake({...options, backlogCursor: second.nextCursor});
  assert.deepEqual([third.issueCount, third.nextCursor, third.hasNextPage], [1, null, false]);
  assert.deepEqual(fixture.writes.filter(item => item.method === 'patch').map(item => item.path), [
    `repos/${repository}/issues/1`, `repos/${repository}/issues/2`, `repos/${repository}/issues/3`]);
  for (const change of [{batchSize: 0}, {batchSize: 51}, {batchSize: 1.5}, {backlogCursor: ''}, {backlogCursor: null}, {backlog: false, issueNumber: 1, backlogCursor: 'cursor-1'}]) {
    await assert.rejects(runIssueIntake({...options, ...change}), /INVALID_ISSUE_INTAKE_REQUEST/);
  }
  const noPage = fakeApi({items: [issue()]});
  delete noPage.api.page;
  await assert.rejects(runIssueIntake({...options, api: noPage.api}), /INVALID_ISSUE_INTAKE_REQUEST/);
  for (const invalid of [null, {items: {}, hasNextPage: false, endCursor: null}, {items: [issue(), issue()], hasNextPage: false, endCursor: null},
    {items: [issue()], hasNextPage: true, endCursor: null}, {items: [], hasNextPage: true, endCursor: 'bad'},
    {items: [issue()], hasNextPage: false, endCursor: 1}, {items: [issue()], hasNextPage: 'false', endCursor: null}]) {
    const malformed = fakeApi();
    malformed.api.page = async () => invalid;
    await assert.rejects(runIssueIntake({...options, api: malformed.api}), /INVALID_ISSUE_INVENTORY/);
  }
  const same = fakeApi();
  same.api.page = async () => ({items: [issue()], endCursor: 'cursor-1', hasNextPage: false});
  await assert.rejects(runIssueIntake({...options, backlogCursor: 'cursor-1', api: same.api}), /INVALID_ISSUE_INVENTORY/);
});

test('runner refreshes milestone evidence for unassigned issues and preserves human assignments after shared writes', async () => {
  const options = {repository, repositoryId, backlog: true};
  for (const inventory of [[{...milestones[0], state: 'closed'}, milestones[1]],
    [milestones[1]], [milestones[0], milestone(20, 'M01: Duplicate')]]) {
    const fixture = fakeApi({items: [issue({title: 'M01 explicit'})]});
    const get = fixture.api.get;
    fixture.api.get = async path => {
      const result = await get(path);
      if (path.endsWith('/issues/1')) fixture.store.inventory = inventory;
      return result;
    };
    await assert.rejects(runIssueIntake({...options, api: fixture.api}), /STALE_ISSUE_MILESTONE/);
    assert.deepEqual(fixture.writes, []);
  }
  const fixture = fakeApi({items: [issue({title: 'M01 explicit'}), issue({number: 2, title: 'M01 explicit'})]});
  const post = fixture.api.post;
  const get = fixture.api.get;
  fixture.api.post = async (path, input) => {
    const result = await post(path, input);
    if (path === `repos/${repository}/labels`) fixture.store.items[0].milestone = milestone(99, 'Human assignment');
    return result;
  };
  fixture.api.get = async path => {
    const result = await get(path);
    if (path.endsWith('/issues/2')) fixture.store.inventory = [{...milestones[0], title: 'M01: Updated'}, milestones[1]];
    return result;
  };
  const result = await runIssueIntake({...options, api: fixture.api});
  assert.deepEqual(result.results.map(item => item.milestone), [{action: 'preserve', number: 99}, {action: 'assign', number: 2}]);
  assert.equal(fixture.writes.some(item => item.method === 'patch' && item.path.endsWith('/1')), false);
  assert.ok(fixture.reads.filter(path => path.includes('/milestones')).length >= 3);
  const closed = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const getClosed = closed.api.get;
  closed.api.get = async path => {
    const result = await getClosed(path);
    if (path.endsWith('/issues/1')) result.state = 'closed';
    return result;
  };
  assert.equal((await runIssueIntake({...options, api: closed.api})).results[0].state, 'closed');
});

test('final fresh plans can create a newly needed Intake or readiness label after shared creation', async () => {
  const options = {repository, repositoryId, backlog: true};
  const fixture = fakeApi({items: [issue({title: 'M09 explicit'})]});
  const post = fixture.api.post;
  fixture.api.post = async (path, input) => {
    const result = await post(path, input);
    if (path === `repos/${repository}/labels`) fixture.store.items[0].title = 'Unclassified issue';
    return result;
  };
  const result = await runIssueIntake({...options, api: fixture.api});
  assert.deepEqual(result.results[0].milestone, {action: 'assign', number: 50});
  assert.ok(fixture.writes.some(item => item.path.endsWith('/milestones')));
  const label = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const labelPost = label.api.post;
  label.api.post = async (path, input) => {
    const result = await labelPost(path, input);
    if (path === `repos/${repository}/labels`) label.store.items[0].body = null;
    return result;
  };
  const changed = await runIssueIntake({...options, api: label.api});
  assert.equal(changed.results[0].label, 'needs-clarification');
  assert.deepEqual(label.writes.filter(item => item.path === `repos/${repository}/labels`).map(item => item.input.name), ['ready-to-start', 'needs-clarification']);
});

test('re-reads the issue after a newly needed label is created before applying milestone writes', async () => {
  const fixture = fakeApi({items: [issue({title: 'M01 explicit'})]});
  const post = fixture.api.post;
  fixture.api.post = async (path, input) => {
    const result = await post(path, input);
    if (path === `repos/${repository}/labels` && input.name === 'ready-to-start') {
      fixture.store.items[0].body = null;
    }
    if (path === `repos/${repository}/labels` && input.name === 'needs-clarification') {
      fixture.store.items[0].milestone = milestone(99, 'Maintainer assignment');
    }
    return result;
  };
  const result = await runIssueIntake({repository, repositoryId, backlog: true, api: fixture.api});
  assert.deepEqual(result.results[0].milestone, {action: 'preserve', number: 99});
  assert.equal(result.results[0].label, 'needs-clarification');
  assert.equal(fixture.writes.some(item => item.method === 'patch'), false);
});

test('backlog rate limits preserve the current cursor and completed results, and generic 403 remains a failure', async () => {
  const options = {repository, repositoryId, backlog: true, backlogCursor: 'cursor-1', batchSize: 1};
  const fail = (status, message) => Object.assign(new Error(message), {status});
  for (const error of [fail(429, 'too many'), fail(403, 'API rate limit exceeded'), fail(403, 'secondary rate limit'), fail(403, 'abuse detection')]) {
    const fixture = fakeApi();
    fixture.api.page = async () => { throw error; };
    assert.deepEqual(await runIssueIntake({...options, api: fixture.api}), {repository, repositoryId, issueCount: 0, results: [],
      nextCursor: 'cursor-1', hasNextPage: true, rateLimited: true});
  }
  const fixture = fakeApi({items: [issue({title: 'M01 explicit'}), issue({number: 2, title: 'M01 explicit'}), issue({number: 3, title: 'M01 explicit'})]});
  const patch = fixture.api.patch;
  fixture.api.patch = async (path, input) => {
    if (path.endsWith('/issues/2')) throw fail(429, 'rate');
    return patch(path, input);
  };
  const partial = await runIssueIntake({...options, backlogCursor: undefined, batchSize: 3, api: fixture.api});
  assert.deepEqual([partial.issueCount, partial.nextCursor, partial.hasNextPage, partial.rateLimited], [1, null, false, true]);
  assert.deepEqual(partial.results.map(item => item.number), [1]);
  fixture.api.patch = patch;
  const retry = await runIssueIntake({...options, backlogCursor: undefined, batchSize: 3, api: fixture.api});
  assert.deepEqual([retry.issueCount, retry.nextCursor, retry.hasNextPage], [3, null, false]);
  assert.equal(retry.rateLimited, undefined);
  const denied = fakeApi();
  denied.api.page = async () => { throw fail(403, 'Resource not accessible by integration'); };
  await assert.rejects(runIssueIntake({...options, api: denied.api}), /Resource not accessible/);
  const single = fakeApi({items: [issue({title: 'M01 explicit'})]});
  single.api.patch = async () => { throw fail(429, 'rate'); };
  await assert.rejects(runIssueIntake({repository, repositoryId, backlog: false, issueNumber: 1, api: single.api}), /rate/);
});

test('GraphQL adapter normalizes bounded issues and rejects label pagination and malformed evidence', () => {
  const graphNode = (number = 1) => ({number, title: 'M01 explicit', state: 'OPEN', body,
    milestone: {number: 2, title: 'M01', state: 'OPEN'}, labels: {nodes: [{name: 'human'}], pageInfo: {hasNextPage: false}}});
  const graph = (nodes = [graphNode()], endCursor = 'next', hasNextPage = true) => ({
    data: {repository: {issues: {nodes, pageInfo: {endCursor, hasNextPage}}}}
  });
  const calls = [];
  const adapter = value => createIssueIntakeGitHubClient((command, args) => {
    calls.push({command, args});
    return JSON.stringify(value);
  });
  assert.deepEqual(adapter(graph()).page(repository, null, 25), {items: [{...issue({title: 'M01 explicit', milestone: milestone(2, 'M01'), labels: [label('human')]})}],
    endCursor: 'next', hasNextPage: true});
  assert.ok(calls[0].args.some(arg => arg.includes('states:[OPEN]')));
  assert.ok(calls[0].args.some(arg => arg.includes('orderBy:{field:CREATED_AT,direction:ASC}')));
  assert.ok(calls[0].args.includes('size=25'));
  assert.equal(calls[0].args.some(arg => arg.startsWith('cursor=')), false);
  assert.deepEqual(adapter(graph([], null, false)).page(repository, 'old', 25), {items: [], endCursor: null, hasNextPage: false});
  assert.ok(calls[1].args.includes('cursor=old'));
  assert.throws(() => adapter(graph([graphNode()], 'same', true)).page(repository, 'same', 25), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => adapter(graph([graphNode()], 'next', true)).page(repository, null, 0), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => adapter(graph([], 'bad', false)).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => adapter(graph([graphNode()], null, false)).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => adapter(graph([], 'next', true)).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => adapter(graph([graphNode()], 'next', false)).page(repository, 'next', 25), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => adapter(graph([graphNode()], 'next', 'true')).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  const truncated = graphNode();
  truncated.labels.pageInfo.hasNextPage = true;
  assert.throws(() => adapter(graph([truncated])).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  for (const change of [node => { node.labels = null; }, node => { node.labels.nodes = [null]; }, node => { node.labels.nodes = Array.from({length: 101}, () => label('x')); },
    node => { delete node.milestone; }, node => { node.milestone = {number: 2, title: 'M01', state: 'UNKNOWN'}; },
    node => { node.milestone = {number: 0, title: 'M01', state: 'OPEN'}; }, node => { delete node.body; }, node => { node.state = 'UNKNOWN'; }]) {
    const node = graphNode();
    change(node);
    assert.throws(() => adapter(graph([node])).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  }
  for (const value of [null, {}, {data: {repository: null}}, {errors: [{type: 'FORBIDDEN'}]}, {errors: []}]) {
    assert.throws(() => adapter(value).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  }
  assert.throws(() => adapter({errors: [{type: 'RATE_LIMITED'}]}).page(repository, null, 25), /GITHUB_RATE_LIMITED/);
  assert.throws(() => adapter({errors: [{message: 'secondary rate limit'}]}).page(repository, null, 25), /GITHUB_RATE_LIMITED/);
  for (const stdout of [JSON.stringify({errors: [{type: 'RATE_LIMITED'}]}), Buffer.from(JSON.stringify({errors: [{message: 'secondary rate limit'}]}))]) {
    const thrown = Object.assign(new Error('gh: graphql failed'), {status: 1, stdout, stderr: 'GraphQL: API rate limit exceeded'});
    assert.throws(() => createIssueIntakeGitHubClient(() => { throw thrown; }).page(repository, null, 25), /GITHUB_RATE_LIMITED/);
  }
  const bad = Object.assign(new Error('gh: graphql failed'), {status: 1, stdout: 'not JSON', stderr: 'gh failed'});
  assert.throws(() => createIssueIntakeGitHubClient(() => { throw bad; }).page(repository, null, 25), /GITHUB_API_FAILURE/);
  const forbidden = Object.assign(new Error('gh: graphql failed'), {status: 1, stdout: '{"errors":[{"type":"FORBIDDEN"}]}'});
  assert.throws(() => createIssueIntakeGitHubClient(() => { throw forbidden; }).page(repository, null, 25), /GITHUB_INVALID_RESPONSE/);
  const noMilestone = graphNode();
  noMilestone.milestone = null;
  assert.equal(adapter(graph([noMilestone])).page(repository, null, 25).items[0].milestone, null);
});

test('GitHub adapter safely passes JSON and paginates, with sanitized failures', () => {
  const calls = [];
  const client = createIssueIntakeGitHubClient((command, args, options) => {
    calls.push({command, args, options});
    if (args.includes('--paginate')) return '[[{"number":1}],[]]';
    if (args.includes('--method')) return '';
    return '{"ok":true}';
  });
  assert.deepEqual(client.list('repos/example/consumer/issues'), [{number: 1}]);
  const artifactClient = createIssueIntakeGitHubClient(() => '[{"artifacts":[{"id":1}]},{"artifacts":[{"id":2}]}]');
  assert.deepEqual(artifactClient.list('repos/example/consumer/actions/artifacts?name=cursor'), [{id: 1}, {id: 2}]);
  assert.throws(() => createIssueIntakeGitHubClient(() => '[{"artifacts":null}]').list('repos/example/consumer/actions/artifacts?name=cursor'), /GITHUB_INVALID_RESPONSE/);
  assert.deepEqual(client.get('repos/example/consumer'), {ok: true});
  assert.equal(client.patch('repos/example/consumer/issues/1', {milestone: 2}), null);
  assert.equal(calls[2].options.input, '{"milestone":2}');
  assert.equal(calls.every(call => call.command === 'gh' && call.options.maxBuffer === 64 * 1024 * 1024), true);
  assert.throws(() => createIssueIntakeGitHubClient(() => 'invalid').get('x'), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => createIssueIntakeGitHubClient(() => '[]').list('x'), /GITHUB_INVALID_RESPONSE/);
  assert.throws(() => createIssueIntakeGitHubClient(() => { throw {stderr: 'gh: Forbidden (HTTP 403)'}; }).get('x'), /GITHUB_PERMISSION_DENIED/);
  assert.throws(() => createIssueIntakeGitHubClient(() => { throw {stderr: 'gh: Rate (HTTP 429)'}; }).get('x'), /GITHUB_RATE_LIMITED/);
  assert.throws(() => createIssueIntakeGitHubClient(() => { throw {stderr: 'gh: API rate limit exceeded (HTTP 403)'}; }).get('x'), /GITHUB_RATE_LIMITED/);
  assert.throws(() => createIssueIntakeGitHubClient(() => { throw {stderr: 'gh: x-ratelimit-remaining: 0 (HTTP 403)'}; }).get('x'), /GITHUB_RATE_LIMITED/);
  assert.throws(() => createIssueIntakeGitHubClient(() => { throw Error('network'); }).get('x'), /GITHUB_API_FAILURE/);
});

test('factory and consumer workflow callers share bounded triggers and safe permissions with the shared immutable workflow', async () => {
  const sources = await Promise.all(['issue-intake.yml', 'reusable-issue-intake.yml'].map(file =>
    readFile(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8')));
  const template = await readFile(new URL('../../docs/consumer-issue-intake.yml', import.meta.url), 'utf8');
  const caller = parse(sources[0]);
  const reusable = parse(sources[1]);
  const consumer = parse(template);
  assert.deepEqual(caller.on.issues.types, ['opened', 'edited', 'reopened', 'closed', 'milestoned', 'demilestoned', 'labeled', 'unlabeled']);
  assert.deepEqual(caller.on.issues, consumer.on.issues);
  assert.equal(caller.concurrency.queue, 'max');
  assert.equal(consumer.concurrency.queue, 'max');
  assert.equal(caller.jobs.intake.uses, './.github/workflows/reusable-issue-intake.yml');
  assert.equal(consumer.jobs.intake.uses, 'Jamula/SoftwareFactory/.github/workflows/reusable-issue-intake.yml@REPLACE_WITH_REVIEWED_FULL_SHA');
  assert.equal(consumer.jobs.intake.with.factory_ref, 'REPLACE_WITH_REVIEWED_FULL_SHA');
  assert.deepEqual(caller.jobs.intake.permissions, {contents: 'read', issues: 'write', actions: 'read'});
  assert.deepEqual(consumer.jobs.intake.permissions, caller.jobs.intake.permissions);
  assert.deepEqual(reusable.jobs.intake.permissions, caller.jobs.intake.permissions);
  assert.equal(reusable.on.workflow_call.inputs.enabled.default, false);
  assert.equal(caller.jobs.intake.with.enabled, true);
  assert.equal(consumer.jobs.intake.with.enabled, true);
  assert.equal(sources[1].includes('test "$WORKFLOW_SHA" = "$FACTORY_REF"'), true);
  assert.equal(sources[1].includes('test "$(git rev-parse HEAD)" = "$FACTORY_REF"'), true);
  assert.equal(sources[1].includes('persist-credentials: false'), true);
  assert.equal(sources[1].includes('github.event.issue.body'), false);
  assert.deepEqual(Object.values(ISSUE_INTAKE_LABELS), ['needs-clarification', 'ready-to-start']);
});
