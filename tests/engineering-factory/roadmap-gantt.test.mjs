// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateRenderedSvg } from '../../scripts/render-doc-diagrams.mjs';
import { renderRoadmapGantt } from '../../scripts/render-roadmap-gantt.mjs';
import { collectRoadmapGantt } from '../../scripts/refresh-roadmap-gantt.mjs';

const fixture = () => ({
  repository: 'Jamula/SoftwareFactory',
  repositoryId: 1471342715,
  asOf: '2026-12-21',
  lanes: [
    { label: 'Foundation', rows: [{ label: 'Shadow proof', issueNumbers: [1, 2], startDay: 3, durationDays: 3, status: 'planned' }] },
    { label: 'Consumers', rows: [{ label: 'Shared contract', issueNumbers: [3], startDay: 8, durationDays: 3, status: 'in-progress' }] }
  ],
  issues: [
    { number: 9, state: 'open', milestoneNumber: null },
    { number: 1, state: 'open', milestoneNumber: 1 },
    { number: 3, state: 'open', milestoneNumber: 3 },
    { number: 2, state: 'closed', milestoneNumber: 1 },
    { number: 4, state: 'open', milestoneNumber: 1 },
    { number: 7, state: 'closed', milestoneNumber: null }
  ]
});

test('renders a mobile SVG with relative-day bars, lanes, and an explicit work status legend', () => {
  const snapshot = fixture();
  const svg = renderRoadmapGantt(snapshot);
  assert.equal(renderRoadmapGantt(snapshot), svg);
  assert.deepEqual(snapshot, fixture());
  assert.equal(validateRenderedSvg(svg, 'roadmap-gantt').valid, true);
  assert.match(svg, />Issue snapshot: 2026-12-21 \(4 open, 2 closed\)<\/text>/);
  assert.match(svg, />Relative days \(planning estimates\)<\/text>[\s\S]*>1<\/text>[\s\S]*>10<\/text>/);
  assert.match(svg, />Blocked<\/text>[\s\S]*>Ready<\/text>[\s\S]*>In progress<\/text>[\s\S]*>Verified<\/text>[\s\S]*>Planned<\/text>/);
  assert.match(svg, />Foundation<\/text>[\s\S]*>Shadow proof<\/text>[\s\S]*>Days 3-5 \| Planned<\/text>/);
  assert.match(svg, /<rect x="108\.00" y="\d+" width="132\.00" height="8"/);
  assert.match(svg, />Consumers<\/text>[\s\S]*>Shared contract<\/text>[\s\S]*>Days 8-10 \| In progress<\/text>/);
  assert.match(svg, /<rect x="328\.00" y="\d+" width="132\.00" height="8"/);
});

test('fits a 29-row roadmap within the mobile SVG guard without dropping rows or issue labels', () => {
  const snapshot = fixture();
  snapshot.issues = Array.from({ length: 58 }, (_, i) => ({
    number: 101 + i, state: i < 22 ? 'open' : 'closed', milestoneNumber: null
  }));
  const rows = Array.from({ length: 29 }, (_, i) => ({
    label: `Deliver scoped roadmap outcome for work item ${i + 1}`,
    issueNumbers: i === 28 ? [] : [101 + i, 129 + i, ...(i < 8 ? [150 + i] : [])],
    startDay: i + 1,
    durationDays: 3,
    status: 'planned'
  }));
  snapshot.lanes = [0, 1, 2, 3, 4].map((i) => ({
    label: `Roadmap lane ${i + 1}`, rows: rows.slice(i * 6, (i + 1) * 6)
  }));

  const svg = renderRoadmapGantt(snapshot);
  const result = validateRenderedSvg(svg, 'roadmap-gantt');
  assert.equal(result.valid, true, result.reason);
  assert.match(svg, />Issue snapshot: 2026-12-21 \(22 open, 36 closed\)<\/text>/);
  assert.equal([...svg.matchAll(/ \| Planned<\/text>/g)].length, rows.length);
  for (const number of new Set(rows.flatMap((row) => row.issueNumbers))) {
    const state = snapshot.issues.find((issue) => issue.number === number).state;
    assert.ok(svg.includes(`#${number} (${state})`), `missing #${number} (${state})`);
  }
});

test('reflects issue additions, scheduling, closure, and work status independently', () => {
  const snapshot = fixture();
  const [beforeRows, beforeUnscheduled] = renderRoadmapGantt(snapshot).split('Unscheduled open issues');
  assert.match(beforeRows, />#1 \(open\) #2 \(closed\)<\/text>/);
  assert.match(beforeUnscheduled, />#4 #9<\/text>/);
  assert.doesNotMatch(beforeUnscheduled, /#7\b/);

  snapshot.issues.find(({ number }) => number === 1).state = 'closed';
  assert.match(renderRoadmapGantt(snapshot), />Days 3-5 \| Planned<\/text>[\s\S]*>#1 \(closed\) #2 \(closed\)<\/text>/);

  snapshot.issues.find(({ number }) => number === 9).state = 'closed';
  snapshot.issues.push({ number: 10, state: 'open', milestoneNumber: null });
  const row = snapshot.lanes[0].rows[0];
  row.issueNumbers.push(4);
  row.status = 'blocked';
  const after = renderRoadmapGantt(snapshot);
  const [afterRows, afterUnscheduled] = after.split('Unscheduled open issues');
  assert.match(afterRows, />Issue snapshot: 2026-12-21 \(3 open, 4 closed\)<\/text>/);
  assert.match(afterRows, />Days 3-5 \| Blocked<\/text>/);
  assert.match(afterRows, />#1 \(closed\) #2 \(closed\)<\/text>[\s\S]*>#4 \(open\)<\/text>/);
  assert.match(afterUnscheduled, />#10<\/text>/);
  assert.doesNotMatch(afterUnscheduled, /#(?:4|9)\b/);
  assert.doesNotMatch(after, /Days 3-5 \| Verified/);
  snapshot.issues.reverse();
  assert.equal(renderRoadmapGantt(snapshot), after);
});

test('renders empty issue lists and safely wraps and escapes labels', () => {
  const snapshot = fixture();
  const seedling = '\u{1F331}';
  snapshot.issues = [];
  snapshot.lanes = [{
    label: `Plan & <script> "'`,
    rows: [{ label: seedling.repeat(29), issueNumbers: [], startDay: 1, durationDays: 1, status: 'verified' }]
  }];
  const svg = renderRoadmapGantt(snapshot);
  assert.equal(validateRenderedSvg(svg, 'roadmap-gantt').valid, true);
  assert.match(svg, />Plan &amp; &lt;script&gt; &quot;&apos;<\/text>/);
  assert.doesNotMatch(svg, /<script|#\d+ \((?:open|closed)\)/);
  assert.ok(svg.includes(`>${seedling.repeat(27)}</text>`));
  assert.ok(svg.includes(`>${seedling.repeat(2)}</text>`));
  assert.match(svg, />Day 1 \| Verified<\/text>/);
  assert.match(svg, />Unscheduled open issues<\/text>[\s\S]*>None\.<\/text>/);
  snapshot.lanes = [];
  assert.match(renderRoadmapGantt(snapshot), />No scheduled work\.<\/text>/);
});

test('rejects malformed metadata without evaluating getters or proxies', () => {
  const cases = [
    ['wrong repository', (s) => { s.repository = 'example/other'; }, /repository identity/],
    ['wrong repository ID', (s) => { s.repositoryId++; }, /repository identity/],
    ['invalid day of month', (s) => { s.asOf = '2026-02-30'; }, /snapshot date/],
    ['invalid month', (s) => { s.asOf = '2026-13-01'; }, /snapshot date/],
    ['sparse issue list', (s) => { delete s.issues[0]; }, /lanes and issues must be arrays/],
    ['duplicate issue', (s) => { s.issues.push(s.issues[0]); }, /duplicate issue #9/],
    ['invalid issue number', (s) => { s.issues[0].number = 0; }, /issue metadata/],
    ['invalid issue state', (s) => { s.issues[0].state = 'done'; }, /issue metadata/],
    ['invalid milestone', (s) => { s.issues[0].milestoneNumber = '1'; }, /issue metadata/],
    ['extra issue field', (s) => { s.issues[0].title = 'Not chart metadata'; }, /issue metadata/],
    ['invalid work status', (s) => { s.lanes[0].rows[0].status = 'closed'; }, /row/],
    ['invalid XML label', (s) => { s.lanes[0].label = 'bad\u0000label'; }, /lane/],
    ['unknown issue', (s) => { s.lanes[0].rows[0].issueNumbers.push(100); }, /row references an issue missing from the snapshot/],
    ['invalid start day', (s) => { s.lanes[0].rows[0].startDay = 0; }, /row day range/],
    ['invalid duration', (s) => { s.lanes[0].rows[0].durationDays = 1.5; }, /row day range/],
    ['overflowing day range', (s) => { s.lanes[0].rows[0].startDay = Number.MAX_SAFE_INTEGER; }, /row day range/],
    ['getter', (s) => Object.defineProperty(s.issues[0], 'state', {
      get() { assert.fail('issue getter was invoked'); }
    }), /issue metadata/],
    ['proxy', (s) => { s.lanes[0] = new Proxy(s.lanes[0], {
      getPrototypeOf() { assert.fail('lane proxy was invoked'); }
    }); }, /lane/]
  ];
  for (const [name, change, reason] of cases) {
    const snapshot = fixture();
    change(snapshot);
    assert.throws(() => renderRoadmapGantt(snapshot), {
      message: new RegExp(`^ROADMAP_GANTT_INVALID_INPUT: ${reason.source}`)
    }, name);
  }
});

test('CLI writes the expected SVG and checks missing, current, and stale output without writing', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'softwarefactory-roadmap-gantt-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../../scripts/render-roadmap-gantt.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  const input = join(cwd, 'docs', 'roadmap-gantt.json');
  const output = join(cwd, 'docs', 'images', 'roadmap-gantt.svg');
  const snapshot = fixture();
  mkdirSync(join(cwd, 'docs'));
  writeFileSync(input, JSON.stringify(snapshot));

  const missing = run('--check');
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /ROADMAP_GANTT_MISSING_SVG/);
  assert.equal(existsSync(join(cwd, 'docs', 'images')), false);

  const generated = run();
  assert.equal(generated.status, 0, generated.stderr);
  const rendered = readFileSync(output, 'utf8');
  assert.equal(rendered, renderRoadmapGantt(snapshot));
  const checkout = rendered.replaceAll('\n', '\r\n');
  writeFileSync(output, checkout);
  const current = run('--check');
  assert.equal(current.status, 0, current.stderr);
  assert.equal(readFileSync(output, 'utf8'), checkout);

  snapshot.issues.push({ number: 12, state: 'open', milestoneNumber: null });
  writeFileSync(input, JSON.stringify(snapshot));
  const stale = run('--check');
  assert.equal(stale.status, 1, stale.stderr);
  assert.match(stale.stderr, /ROADMAP_GANTT_STALE_SVG/);
  assert.equal(readFileSync(output, 'utf8'), checkout);

  writeFileSync(input, '{invalid');
  const malformed = run();
  assert.equal(malformed.status, 1, malformed.stderr);
  assert.match(malformed.stderr, /ROADMAP_GANTT_INVALID_JSON/);
  assert.equal(readFileSync(output, 'utf8'), checkout);
});

const page = (connection, nodes, totalCount = nodes.length, endCursor = null) => ({
  data: {
    repository: {
      nameWithOwner: 'Jamula/SoftwareFactory',
      databaseId: 1471342715,
      [connection]: { nodes, totalCount, pageInfo: { hasNextPage: endCursor !== null, endCursor } }
    }
  }
});
const issue = (number, state, milestone) => ({
  number, state, milestone: milestone === null ? null : { number: milestone },
  title: 'Not chart data', body: 'Not chart data'
});
const collect = (read) => collectRoadmapGantt('2026-12-21', read);

function refreshCli(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'softwarefactory-roadmap-refresh-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'docs', 'images'), { recursive: true });
  const snapshot = join(cwd, 'docs', 'roadmap-gantt.json');
  const svg = join(cwd, 'docs', 'images', 'roadmap-gantt.svg');
  const stub = join(cwd, 'offline-gh.mjs');
  const input = join(cwd, 'gh-pages.json');
  const responses = {
    milestones: page('milestones', [{ number: 2, state: 'OPEN' }]),
    issues: page('issues', [issue(1, 'OPEN', 2), issue(3, 'CLOSED', null), issue(9, 'OPEN', null)])
  };
  writeFileSync(stub, `
    import assert from 'node:assert/strict';
    import childProcess from 'node:child_process';
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { resolve } from 'node:path';
    const config = JSON.parse(fs.readFileSync(process.env.ROADMAP_TEST_INPUT, 'utf8'));
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : ['2030-01-02T00:00:00Z'])); }
    };
    childProcess.execFileSync = (command, args) => {
      assert.equal(command, 'gh');
      assert.deepEqual(args.slice(0, 5), ['api', '--hostname', 'github.com', 'graphql', '-f']);
      const connection = args[5].includes('milestones(first:') ? 'milestones' : 'issues';
      if (config.fail === connection) throw new Error('offline API failure');
      return JSON.stringify(config.responses[connection]);
    };
    if (config.noWrite) {
      const write = fs.writeFileSync;
      fs.writeFileSync = (path, ...args) => {
        assert.ok(!['docs/roadmap-gantt.json', 'docs/images/roadmap-gantt.svg']
          .some((artifact) => resolve(artifact) === resolve(path)), 'unexpected artifact write');
        return write(path, ...args);
      };
    }
    syncBuiltinESMExports();
  `);
  const cli = fileURLToPath(new URL('../../scripts/refresh-roadmap-gantt.mjs', import.meta.url));
  const run = (args = [], options = {}) => {
    writeFileSync(input, JSON.stringify({ responses, ...options }));
    return spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, cli, ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, ROADMAP_TEST_INPUT: input }
    });
  };
  const artifacts = () => [snapshot, svg].map((path) => existsSync(path) ? readFileSync(path) : null);
  const seed = (asOf = '2000-01-01') => {
    const data = collectRoadmapGantt(asOf, (connection) => responses[connection]);
    writeFileSync(snapshot, `${JSON.stringify(data, null, 2)}\n`);
    writeFileSync(svg, renderRoadmapGantt(data));
    return data;
  };
  return { snapshot, svg, responses, run, artifacts, seed };
}

test('refresh CLI generates paired metadata artifacts and preserves an unchanged date', (t) => {
  const cli = refreshCli(t);
  const generated = cli.run();
  assert.equal(generated.status, 0, generated.stderr);
  const snapshot = JSON.parse(readFileSync(cli.snapshot, 'utf8'));
  assert.equal(snapshot.asOf, '2030-01-02');
  assert.deepEqual(snapshot.issues, [
    { number: 1, state: 'open', milestoneNumber: 2 },
    { number: 3, state: 'closed', milestoneNumber: null },
    { number: 9, state: 'open', milestoneNumber: null }
  ]);
  assert.equal(readFileSync(cli.svg, 'utf8'), renderRoadmapGantt(snapshot));
  assert.equal(validateRenderedSvg(readFileSync(cli.svg, 'utf8'), 'roadmap-gantt').valid, true);

  cli.seed();
  const historical = cli.artifacts();
  const unchanged = cli.run();
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.deepEqual(cli.artifacts(), historical);
  const current = cli.run(['--check'], { noWrite: true });
  assert.equal(current.status, 0, current.stderr);
  assert.deepEqual(cli.artifacts(), historical);

  cli.responses.issues = page('issues', [issue(1, 'CLOSED', 2)]);
  const changed = cli.run();
  assert.equal(changed.status, 0, changed.stderr);
  const refreshed = JSON.parse(readFileSync(cli.snapshot, 'utf8'));
  assert.equal(refreshed.asOf, '2030-01-02');
  assert.deepEqual(refreshed.issues, [{ number: 1, state: 'closed', milestoneNumber: 2 }]);
  assert.equal(readFileSync(cli.svg, 'utf8'), renderRoadmapGantt(refreshed));
});

test('refresh CLI detects missing and stale artifacts without writing either artifact', (t) => {
  const cli = refreshCli(t);
  const cases = [
    ['missing snapshot', () => rmSync(cli.snapshot), /ROADMAP_GANTT_MISSING_SNAPSHOT/],
    ['missing SVG', () => rmSync(cli.svg), /ROADMAP_GANTT_STALE/],
    ['stale SVG', () => writeFileSync(cli.svg, 'stale SVG\n'), /ROADMAP_GANTT_STALE/],
    ['stale inventory', () => {
      const snapshot = JSON.parse(readFileSync(cli.snapshot, 'utf8'));
      snapshot.issues[0].state = 'closed';
      writeFileSync(cli.snapshot, `${JSON.stringify(snapshot, null, 2)}\n`);
      writeFileSync(cli.svg, renderRoadmapGantt(snapshot));
    }, /ROADMAP_GANTT_STALE/]
  ];
  for (const [name, change, reason] of cases) {
    cli.seed();
    change();
    const before = cli.artifacts();
    const result = cli.run(['--check'], { noWrite: true });
    assert.equal(result.status, 1, `${name}: ${result.stderr}`);
    assert.match(result.stderr, reason, name);
    assert.deepEqual(cli.artifacts(), before, name);
  }
});

test('refresh CLI fails closed on failed collection without creating or changing either artifact', (t) => {
  const cli = refreshCli(t);
  for (const args of [[], ['--check']]) {
    for (const connection of ['milestones', 'issues']) {
      cli.seed();
      const before = cli.artifacts();
      const result = cli.run(args, { fail: connection, noWrite: true });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, new RegExp(`ROADMAP_GANTT_INVENTORY: ${connection} API request failed`));
      assert.deepEqual(cli.artifacts(), before);
    }
  }
  rmSync(cli.snapshot);
  rmSync(cli.svg);
  const missing = cli.run([], { fail: 'issues', noWrite: true });
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /ROADMAP_GANTT_INVENTORY: issues API request failed/);
  assert.deepEqual(cli.artifacts(), [null, null]);
});

test('refresh CLI rejects invalid arguments and malformed snapshots without writing either artifact', (t) => {
  const cli = refreshCli(t);
  cli.seed();
  const before = cli.artifacts();
  const invalid = cli.run(['--unknown'], { noWrite: true });
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /Usage: node scripts\/refresh-roadmap-gantt.mjs \[--check\]/);
  assert.deepEqual(cli.artifacts(), before);

  writeFileSync(cli.snapshot, '{invalid');
  const malformed = cli.artifacts();
  for (const args of [[], ['--check']]) {
    const result = cli.run(args, { noWrite: true });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /JSON/);
    assert.deepEqual(cli.artifacts(), malformed);
  }
});

test('refresh enumerates both paginated inventories and reflects open, close, reopen and milestone changes', () => {
  const issues = [issue(10, 'OPEN', null), issue(8, 'CLOSED', 2), issue(4, 'OPEN', 11)];
  const milestones = [{ number: 11, state: 'OPEN' }, { number: 2, state: 'OPEN' }, { number: 14, state: 'CLOSED' }];
  const read = (connection, cursor) => {
    const records = connection === 'milestones' ? milestones : issues;
    assert.ok(cursor === null || cursor === connection);
    return cursor === null
      ? page(connection, records.slice(0, 1), records.length, connection)
      : page(connection, records.slice(1), records.length);
  };
  const initial = collect(read);
  assert.deepEqual(initial.issues, [
    { number: 4, state: 'open', milestoneNumber: 11 },
    { number: 8, state: 'closed', milestoneNumber: 2 },
    { number: 10, state: 'open', milestoneNumber: null }
  ]);
  assert.deepEqual(initial.milestones.map(({ number }) => number), [2, 11, 14]);
  assert.deepEqual(initial.lanes.map(({ rows }) => rows[0].issueNumbers), [[], [4]]);
  assert.match(renderRoadmapGantt(initial).split('Unscheduled open issues')[1], />#10<\/text>/);

  issues[2].milestone = null; // demilestoned
  issues[0].milestone = { number: 2 }; // milestoned
  issues[0].title = 'Edited';
  issues[1].state = 'OPEN'; // reopened
  issues.push(issue(21, 'OPEN', 11)); // opened
  assert.deepEqual(collect(read).lanes.map(({ rows }) => rows[0].issueNumbers), [[8, 10], [21]]);
  issues[0].state = 'CLOSED';
  const refreshed = collect(read);
  assert.deepEqual(refreshed.lanes.map(({ rows }) => rows[0].issueNumbers), [[8], [21]]);
  assert.match(renderRoadmapGantt(refreshed), /\(3 open, 1 closed\)/);
  assert.match(renderRoadmapGantt(refreshed).split('Unscheduled open issues')[1], />#4<\/text>/);
  issues[0].title = 'Edited again';
  assert.deepEqual(collect(read), refreshed);
});

test('refresh rejects partial, inconsistent, cross-repository and unavailable GitHub evidence', () => {
  const milestones = page('milestones', [{ number: 2, state: 'OPEN' }]);
  const valid = page('issues', [issue(1, 'OPEN', 2)]);
  const run = (read) => collect((connection, cursor) => connection === 'milestones' ? milestones : read(cursor));
  assert.throws(() => run(() => {
    const malformed = structuredClone(valid);
    delete malformed.data.repository.issues.nodes;
    return malformed;
  }), /malformed or changing pagination/);
  assert.throws(() => run(() => page('issues', [], 1)), /incomplete inventory/);
  assert.throws(() => run(() => page('issues', [issue(1, 'OPEN', 2), issue(1, 'OPEN', 2)])), /duplicate record/);
  assert.throws(() => run(() => page('issues', [issue(1, 'OPEN', 8)])), /missing milestone/);
  assert.throws(() => run(() => ({ ...valid, errors: [{ message: 'partial' }] })), /repository evidence unavailable/);
  assert.throws(() => run(() => {
    const wrong = structuredClone(valid);
    wrong.data.repository.databaseId++;
    return wrong;
  }), /repository evidence unavailable/);
  assert.throws(() => run(() => { throw new Error('HTTP 503'); }), /API request failed/);
  assert.throws(() => run((cursor) => cursor === null ? page('issues', [issue(1, 'OPEN', 2)], 3, 'next')
    : page('issues', [issue(3, 'OPEN', 2)], 3, 'next')), /invalid pagination cursor/);
  let first = true;
  assert.throws(() => run(() => {
    if (!first) return page('issues', [issue(1, 'CLOSED', 2)]);
    first = false;
    return valid;
  }), /inventory changed/);

  const empty = collect((connection) => page(connection, []));
  assert.deepEqual(empty.issues, []);
  assert.deepEqual(empty.milestones, []);
  assert.match(renderRoadmapGantt(empty), /No scheduled work/);
});

test('refresh enforces the requested page size', () => {
  const issues = Array.from({ length: 101 }, (_, index) => issue(index + 1, 'OPEN', null));
  const run = (nodes) => collect((connection) => page(connection, connection === 'issues' ? nodes : []));
  assert.equal(run(issues.slice(0, 100)).issues.length, 100);
  assert.throws(() => run(issues), { message: 'ROADMAP_GANTT_INVENTORY: issues malformed or changing pagination' });
});

test('refresh rejects non-data evidence without evaluating getters or proxies', () => {
  const unexpected = () => assert.fail('evidence hook was evaluated');
  const proxy = (value) => new Proxy(value, { get: unexpected, ownKeys: unexpected, getPrototypeOf: unexpected });
  const cases = [
    ['response proxy', (response) => proxy(response), 'issues repository evidence unavailable'],
    ['data proxy', (response) => ({ data: proxy(response.data) }), 'issues repository evidence unavailable'],
    ['repository proxy', (response, repository) => ({ data: { repository: proxy(repository) } }),
      'issues repository evidence unavailable'],
    ['page proxy', (response, repository) => { repository.issues = proxy(repository.issues); return response; },
      'issues malformed or changing pagination'],
    ['page-info proxy', (response, _, inventory) => { inventory.pageInfo = proxy(inventory.pageInfo); return response; },
      'issues malformed or changing pagination'],
    ['array proxy', (response, _, inventory) => { inventory.nodes = proxy(inventory.nodes); return response; },
      'issues malformed or changing pagination'],
    ['node getter', (response, _, inventory) => {
      Object.defineProperty(inventory.nodes[0], 'state', { get: unexpected });
      return response;
    }, 'issues malformed or duplicate record'],
    ['milestone getter', (response, _, inventory) => {
      Object.defineProperty(inventory.nodes[0].milestone, 'number', { get: unexpected });
      return response;
    }, 'invalid issue milestone']
  ];
  for (const [name, corrupt, reason] of cases) {
    const response = page('issues', [issue(1, 'OPEN', 2)]);
    const repository = response.data.repository;
    const invalid = corrupt(response, repository, repository.issues);
    const milestones = page('milestones', [{ number: 2, state: 'OPEN' }]);
    const message = `ROADMAP_GANTT_INVENTORY: ${reason}`;
    assert.throws(() => collect((connection) => connection === 'issues' ? invalid : milestones), { message }, name);
  }
});
