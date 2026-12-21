import test from 'node:test';
import assert from 'node:assert/strict';
import {runIssueIntake} from '../../tools/engineering-factory/issue-intake.mjs';

const repository = 'example/consumer';
const repositoryId = 123;
const root = `repos/${repository}`;
const milestone = (number, title, state = 'open') => ({number, title, state});
const routes = [milestone(2, 'M01 — Autonomous'), milestone(11, 'M02 — Fast')];
const body = '### Entry Criteria\n- A concrete prerequisite.\n### Exit Criteria\n- An exact test passes.\n### What Success Looks Like\n- A measured outcome.';
const issue = (overrides = {}) => ({
  number: 1, title: 'M01 explicit', state: 'open', body, milestone: null, labels: [{name: 'ready-to-start'}],
  repository_url: `https://api.github.com/repos/${repository}`, ...overrides
});

function fixture(item = issue(), milestones = routes, duringInventory = () => {}) {
  const state = {item: structuredClone(item), milestones: structuredClone(milestones), reads: [], writes: []};
  let inventoryReads = 0;
  const api = {
    async get(path) {
      if (path === root) return {id: repositoryId, full_name: repository};
      if (path === `${root}/issues/1`) {
        state.reads.push('get:issue');
        return structuredClone(state.item);
      }
      throw Error(path);
    },
    async list(path) {
      if (path.includes('/milestones')) {
        state.reads.push('list:milestones');
        const result = structuredClone(state.milestones);
        duringInventory(++inventoryReads, state);
        return result;
      }
      if (path.includes('/labels')) return [{name: 'ready-to-start'}, {name: 'needs-clarification'}];
      throw Error(path);
    },
    async page() {
      return {items: [structuredClone(state.item)], endCursor: null, hasNextPage: false};
    },
    async post(path, input) {
      state.writes.push({method: 'post', path, input});
      if (path.endsWith('/milestones')) {
        const created = milestone(50, input.title);
        state.milestones.push(created);
        return created;
      }
      return {name: input.name};
    },
    async patch(path, input) {
      state.writes.push({method: 'patch', path, input});
      state.item.milestone = state.milestones.find(item => item.number === input.milestone);
      return state.item;
    },
    async delete(path) {
      state.writes.push({method: 'delete', path});
    }
  };
  return {api, state};
}

const options = (api, backlog = true) => ({
  repository, repositoryId, api, backlog, ...(backlog ? {} : {issueNumber: 1})
});

for (const [name, backlog, refresh] of [
  ['single-issue preflight', false, 2],
  ['single-issue final refresh', false, 3],
  ['backlog preflight', true, 2],
  ['backlog final refresh', true, 3]
]) {
  test(`preserves a maintainer assignment made during ${name} inventory without a milestone PATCH`, async () => {
    const assigned = milestone(99, 'Maintainer assignment');
    const {api, state} = fixture(issue(), routes, (call, store) => {
      if (call === refresh) store.item.milestone = assigned;
    });
    const result = await runIssueIntake(options(api, backlog));
    assert.deepEqual(result.results[0].milestone, {action: 'preserve', number: 99});
    assert.deepEqual(state.writes, []);
    assert.deepEqual(state.item.milestone, assigned);
    const index = state.reads.map((event, index) => event === 'list:milestones' ? index : -1)
      .filter(index => index >= 0)[refresh - 1];
    assert.deepEqual(state.reads.slice(index - 1, index + 2), ['get:issue', 'list:milestones', 'get:issue']);
  });
}

test('preserves a human assignment during an Intake creation refresh and does not create or PATCH Intake', async () => {
  const assigned = milestone(99, 'Maintainer assignment');
  const {api, state} = fixture(issue({title: 'Unclassified issue'}), routes, (call, store) => {
    if (call === 2) store.item.milestone = assigned;
  });
  const result = await runIssueIntake(options(api));
  assert.deepEqual(result.results[0].milestone, {action: 'preserve', number: 99});
  assert.deepEqual(state.writes, []);
});

test('uses the issue state re-read after inventory before planning a milestone PATCH', async () => {
  const {api, state} = fixture(issue(), routes, (call, store) => {
    if (call === 2) store.item.state = 'closed';
  });
  const result = await runIssueIntake(options(api));
  assert.equal(result.results[0].state, 'closed');
  assert.deepEqual(result.results[0].milestone, {action: 'none'});
  assert.deepEqual(state.writes, [{method: 'delete', path: `${root}/issues/1/labels/ready-to-start`}]);
});

test('validates identity, pull-request status and issue data re-read after inventory before writes', async () => {
  for (const [change, reason] of [
    [item => { item.repository_url = 'https://api.github.com/repos/other/repo'; }, /ISSUE_REPOSITORY_MISMATCH/],
    [item => { item.number = 2; }, /ISSUE_REPOSITORY_MISMATCH/],
    [item => { item.pull_request = {}; }, /NOT_AN_ISSUE/],
    [item => { delete item.labels; }, /INVALID_ISSUE_INTAKE_INPUT/],
    [item => { item.body = `${body}\u202e`; }, /INVALID_ISSUE_READINESS_INPUT/]
  ]) {
    const {api, state} = fixture(issue(), routes, (call, store) => {
      if (call === 2) change(store.item);
    });
    await assert.rejects(runIssueIntake(options(api, false)), reason);
    assert.deepEqual(state.writes, []);
    assert.deepEqual(state.reads.slice(-3), ['get:issue', 'list:milestones', 'get:issue']);
  }
});

test('rejects route changes observed after inventory and still preserves a newly assigned closed milestone', async () => {
  for (const change of [
    store => { store.item.title = 'M02 changed'; },
    store => { store.item.title = 'M09 missing'; },
    store => { store.milestones = [milestone(2, 'M01 — Autonomous', 'closed'), routes[1]]; }
  ]) {
    const {api, state} = fixture(issue(), routes, (call, store) => {
      if (call === 2) change(store);
    });
    await assert.rejects(runIssueIntake(options(api)), /STALE_ISSUE_MILESTONE/);
    assert.deepEqual(state.writes, []);
  }
  const assigned = milestone(99, 'Maintainer assignment', 'closed');
  const {api, state} = fixture(issue(), routes, (call, store) => {
    if (call === 2) {
      store.milestones = [milestone(2, 'M01 — Autonomous', 'closed'), routes[1]];
      store.item.milestone = assigned;
    }
  });
  const result = await runIssueIntake(options(api));
  assert.deepEqual(result.results[0].milestone, {action: 'preserve', number: 99});
  assert.deepEqual(result.results[0].reasons, ['MILESTONE_NOT_OPEN']);
  assert.equal(state.writes.some(item => item.method === 'patch'), false);
});

test('rejects a route change between the preliminary and post-inventory snapshots even if the initial route was unresolved', async () => {
  const {api, state} = fixture(issue({title: 'M09 missing'}), routes, (call, store) => {
    if (call === 1) store.item.title = 'M01 explicit';
    if (call === 2) store.item.title = 'M02 changed';
  });
  await assert.rejects(runIssueIntake(options(api)), /STALE_ISSUE_MILESTONE/);
  assert.deepEqual(state.writes, []);
});
