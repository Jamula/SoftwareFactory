// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { collectRoadmapIssues } from '../../scripts/refresh-roadmap-issues.mjs';
import { validateRenderedSvg } from '../../scripts/render-doc-diagrams.mjs';
import { renderRoadmapGantt } from '../../scripts/render-roadmap-gantt.mjs';

function page(nodes, { more = false, cursor = null, total = nodes.length } = {}) {
  return { data: { repository: {
    nameWithOwner: 'Jamula/SoftwareFactory',
    databaseId: 1471342715,
    issues: { nodes, totalCount: total, pageInfo: { hasNextPage: more, endCursor: cursor } }
  } } };
}

test('refreshes issue additions and closures from the complete repository inventory', () => {
  const open = { number: 10, state: 'OPEN', milestone: { number: 2 } };
  assert.deepEqual(collectRoadmapIssues([page([open])]), [
    { number: 10, state: 'open', milestoneNumber: 2 }
  ]);
  const added = { number: 12, state: 'OPEN', milestone: null };
  const closed = { ...open, state: 'CLOSED' };
  assert.deepEqual(collectRoadmapIssues([
    page([added], { more: true, cursor: 'next', total: 2 }),
    page([closed], { total: 2 })
  ]), [
    { number: 10, state: 'closed', milestoneNumber: 2 },
    { number: 12, state: 'open', milestoneNumber: null }
  ]);
});

test('refuses partial, duplicated, or cross-repository issue metadata', () => {
  const item = { number: 10, state: 'OPEN', milestone: null };
  assert.throws(() => collectRoadmapIssues([
    page([item], { more: true, cursor: 'next', total: 2 })
  ]), /Incomplete GitHub issue inventory/);
  assert.throws(() => collectRoadmapIssues([
    page([item], { more: true, cursor: 'next', total: 2 }),
    page([item], { total: 2 })
  ]), /duplicate GitHub issue metadata/);
  const other = page([item]);
  other.data.repository.databaseId += 1;
  assert.throws(() => collectRoadmapIssues([other]), /Unverified GitHub repository identity/);
});

test('keeps the README Gantt synchronized with the tracked issue snapshot', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const input = JSON.parse(read('docs/roadmap-gantt.json'));
  const svg = read('docs/images/roadmap-gantt.svg').replaceAll('\r\n', '\n');
  assert.match(read('README.md'), /!\[[^\]]+\]\(docs\/images\/roadmap-gantt\.svg\)/);
  assert.equal(validateRenderedSvg(svg, 'roadmap-gantt').valid, true);
  assert.equal(svg, renderRoadmapGantt(input));
});
