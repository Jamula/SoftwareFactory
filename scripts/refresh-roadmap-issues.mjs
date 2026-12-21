// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'Jamula/SoftwareFactory';
const REPOSITORY_ID = 1471342715;
const PATH = new URL('../docs/roadmap-gantt.json', import.meta.url);
const QUERY = `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner databaseId
    issues(states: [OPEN, CLOSED], first: 100, after: $endCursor) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes { number state milestone { number } }
    }
  }
}`;

export function collectRoadmapIssues(pages) {
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('Empty GitHub issue inventory');
  const issues = new Map();
  const cursors = new Set();
  let total;
  for (const [index, page] of pages.entries()) {
    const repository = page?.data?.repository;
    if (page?.errors?.length || repository?.nameWithOwner !== REPOSITORY ||
        repository.databaseId !== REPOSITORY_ID) throw new Error('Unverified GitHub repository identity');
    const { totalCount, nodes, pageInfo } = repository.issues ?? {};
    total ??= totalCount;
    if (!Number.isSafeInteger(totalCount) || totalCount < 0 || totalCount !== total ||
        !Array.isArray(nodes) || pageInfo?.hasNextPage !== (index < pages.length - 1)) {
      throw new Error('Incomplete GitHub issue inventory');
    }
    if (pageInfo.hasNextPage) {
      const { endCursor } = pageInfo;
      if (typeof endCursor !== 'string' || endCursor.length === 0 || cursors.has(endCursor)) {
        throw new Error('Invalid GitHub issue pagination cursor');
      }
      cursors.add(endCursor);
    }
    for (const node of nodes) {
      const { number, state, milestone } = node ?? {};
      if (!Number.isSafeInteger(number) || number < 1 || issues.has(number) ||
          !['OPEN', 'CLOSED'].includes(state) || (milestone !== null &&
          (!Number.isSafeInteger(milestone?.number) || milestone.number < 1))) {
        throw new Error('Malformed or duplicate GitHub issue metadata');
      }
      issues.set(number, { number, state: state.toLowerCase(), milestoneNumber: milestone?.number ?? null });
    }
  }
  if (issues.size !== total) throw new Error('Incomplete GitHub issue inventory');
  return [...issues.values()].sort((a, b) => a.number - b.number);
}

function main(args) {
  const check = args.length === 1 && args[0] === '--check';
  if (args.length > 0 && !check) throw new Error('Usage: refresh-roadmap-issues.mjs [--check]');
  const input = JSON.parse(readFileSync(PATH, 'utf8'));
  if (input.repository !== REPOSITORY || input.repositoryId !== REPOSITORY_ID || !Array.isArray(input.issues)) {
    throw new Error('Roadmap does not match the SoftwareFactory issue inventory');
  }
  const pages = JSON.parse(execFileSync('gh', [
    'api', 'graphql', '--hostname', 'github.com', '--paginate', '--slurp',
    '-f', `query=${QUERY}`, '-f', 'owner=Jamula', '-f', 'name=SoftwareFactory'
  ], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }));
  const issues = collectRoadmapIssues(pages);
  if (JSON.stringify(issues) === JSON.stringify(input.issues)) {
    console.log(`Roadmap issue inventory is current (${issues.length} issues).`);
    return;
  }
  if (check) throw new Error('Roadmap issue inventory changed; refresh it and regenerate the Gantt.');
  input.issues = issues;
  input.asOf = new Date().toISOString().slice(0, 10);
  writeFileSync(PATH, `${JSON.stringify(input, null, 2)}\n`, 'utf8');
  console.log(`Refreshed ${issues.length} GitHub issues; regenerate the Gantt before review.`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
