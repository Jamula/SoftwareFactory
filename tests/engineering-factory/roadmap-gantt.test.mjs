// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateRenderedSvg } from '../../scripts/render-doc-diagrams.mjs';
import { renderRoadmapGantt } from '../../scripts/render-roadmap-gantt.mjs';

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
