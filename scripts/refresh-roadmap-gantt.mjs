#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { types } from 'node:util';
import {
  isDenseDataArray, isPlainDataRecord, SOFTWARE_FACTORY_REPOSITORY, SOFTWARE_FACTORY_REPOSITORY_ID
} from '../tools/engineering-factory/aspire-hosted-receipt.mjs';
import { renderRoadmapGantt } from './render-roadmap-gantt.mjs';

const SNAPSHOT = 'docs/roadmap-gantt.json';
const SVG = 'docs/images/roadmap-gantt.svg';
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const CONNECTIONS = {
  issues: 'number state milestone { number }',
  milestones: 'number state'
};
// Illustrative sequencing, not durations or acceptance inferred from GitHub.
const PLAN = [
  [2, 'M01 - Autonomous SoftwareFactory', 1, 4, 'blocked'],
  [11, 'M02 - Speed and operability', 1, 7, 'planned'],
  [12, 'M03 - Spellbook', 5, 2, 'blocked'],
  [13, 'M04 - FamilyTree', 7, 2, 'blocked'],
  [14, 'M05 - FamilyHub', 9, 2, 'blocked'],
  [15, 'Travel - independent onboarding', 1, 4, 'blocked']
];

const fail = (reason) => { throw new Error(`ROADMAP_GANTT_INVENTORY: ${reason}`); };
const positive = (number) => Number.isSafeInteger(number) && number > 0;
const dataRecord = (value) => value !== null && typeof value === 'object' &&
  !types.isProxy(value) && isPlainDataRecord(value, Object.keys(value));
const readLocal = (path) => existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : null;
const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;

function requestPage(connection, cursor) {
  const query = `query($cursor: String) {
    repository(owner: "Jamula", name: "SoftwareFactory") {
      nameWithOwner databaseId
      ${connection}(first: ${PAGE_SIZE}, after: $cursor) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { ${CONNECTIONS[connection]} }
      }
    }
  }`;
  const args = ['api', '--hostname', 'github.com', 'graphql', '-f', `query=${query}`];
  if (cursor !== null) args.push('-f', `cursor=${cursor}`);
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 256_000,
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }));
}

function collect(connection, readPage) {
  const records = new Map();
  const cursors = new Set();
  let cursor = null;
  let total;
  for (let page = 0; page < MAX_PAGES; page++) {
    let response;
    try { response = readPage(connection, cursor); } catch { fail(`${connection} API request failed`); }
    const data = dataRecord(response) && response.data;
    const repository = dataRecord(data) && data.repository;
    if (!dataRecord(repository) || response.errors || repository.nameWithOwner !== SOFTWARE_FACTORY_REPOSITORY ||
        repository.databaseId !== SOFTWARE_FACTORY_REPOSITORY_ID) fail(`${connection} repository evidence unavailable`);
    const inventoryPage = repository[connection];
    if (!dataRecord(inventoryPage)) fail(`${connection} malformed or changing pagination`);
    const { nodes, totalCount, pageInfo } = inventoryPage;
    if (!isDenseDataArray(nodes, 0, PAGE_SIZE) || !Number.isSafeInteger(totalCount) || totalCount < 0 ||
        !dataRecord(pageInfo) || typeof pageInfo.hasNextPage !== 'boolean' || (total !== undefined && total !== totalCount)) {
      fail(`${connection} malformed or changing pagination`);
    }
    total = totalCount;
    for (const node of nodes) {
      if (!dataRecord(node) || !positive(node.number) || !['OPEN', 'CLOSED'].includes(node.state) || records.has(node.number)) {
        fail(`${connection} malformed or duplicate record`);
      }
      const record = { number: node.number, state: node.state.toLowerCase() };
      if (connection === 'issues') {
        if (node.milestone !== null && (!dataRecord(node.milestone) || !positive(node.milestone.number))) {
          fail('invalid issue milestone');
        }
        record.milestoneNumber = node.milestone?.number ?? null;
      }
      records.set(record.number, record);
    }
    if (!pageInfo.hasNextPage) {
      if (records.size !== total) fail(`${connection} incomplete inventory`);
      return [...records.values()].sort((a, b) => a.number - b.number);
    }
    cursor = pageInfo.endCursor;
    if (typeof cursor !== 'string' || cursor === '' || cursors.has(cursor) || nodes.length === 0 || records.size >= total) {
      fail(`${connection} invalid pagination cursor`);
    }
    cursors.add(cursor);
  }
  fail(`${connection} pagination exceeded ${MAX_PAGES} pages`);
}

export function collectRoadmapGantt(asOf, readPage = requestPage) {
  const readInventory = () => ({
    milestones: collect('milestones', readPage),
    issues: collect('issues', readPage)
  });
  const inventory = readInventory();
  if (serialize(inventory) !== serialize(readInventory())) fail('inventory changed during refresh; retry');
  const states = new Map(inventory.milestones.map(({ number, state }) => [number, state]));
  if (inventory.issues.some(({ milestoneNumber }) => milestoneNumber !== null && !states.has(milestoneNumber))) {
    fail('issue references a missing milestone');
  }
  const lanes = PLAN.filter(([number]) => states.get(number) === 'open')
    .map(([number, label, startDay, durationDays, status]) => ({
      label,
      rows: [{ label: 'Open milestone work', startDay, durationDays, status,
        issueNumbers: inventory.issues.filter((issue) => issue.state === 'open' && issue.milestoneNumber === number)
          .map(({ number: issueNumber }) => issueNumber) }]
    }));
  return { repository: SOFTWARE_FACTORY_REPOSITORY, repositoryId: SOFTWARE_FACTORY_REPOSITORY_ID, asOf,
    lanes, ...inventory };
}

function main(args) {
  const check = args.length === 1 && args[0] === '--check';
  if (args.length && !check) throw new Error('Usage: node scripts/refresh-roadmap-gantt.mjs [--check]');
  const previous = readLocal(SNAPSHOT);
  if (check && previous === null) throw new Error(`ROADMAP_GANTT_MISSING_SNAPSHOT: ${SNAPSHOT}`);
  const current = collectRoadmapGantt(new Date().toISOString().slice(0, 10));
  // An unchanged inventory does not make a dated snapshot stale each UTC midnight.
  if (previous !== null) {
    const { asOf } = JSON.parse(previous);
    const historical = { ...current, asOf };
    if (serialize(historical) === previous) current.asOf = asOf;
  }
  const snapshot = serialize(current);
  const svg = renderRoadmapGantt(current);
  if (check) {
    if (snapshot !== previous || svg !== readLocal(SVG)) {
      throw new Error('ROADMAP_GANTT_STALE: run node scripts/refresh-roadmap-gantt.mjs');
    }
    return;
  }
  writeFileSync(SNAPSHOT, snapshot, 'utf8');
  writeFileSync(SVG, svg, 'utf8');
}

if (import.meta.main) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
