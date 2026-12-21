#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  isDenseDataArray, isPlainDataRecord, SOFTWARE_FACTORY_REPOSITORY, SOFTWARE_FACTORY_REPOSITORY_ID
} from '../tools/engineering-factory/aspire-hosted-receipt.mjs';
import { escapeXml } from './render-doc-diagrams.mjs';

const STATUSES = new Map([
  ['blocked', ['Blocked', '#b42318']],
  ['ready', ['Ready', '#175cd3']],
  ['in-progress', ['In progress', '#a15c07']],
  ['verified', ['Verified', '#087443']],
  ['planned', ['Planned', '#475467']]
]);
const WIDTH = 480;
const LEFT = 20;
const PLOT_WIDTH = WIDTH - 2 * LEFT;

const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const array = (value) => isDenseDataArray(value, 0, Infinity);
const label = (value) => typeof value === 'string' && value.trim() !== '' &&
  !/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value);

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function requireInput(condition, reason) {
  if (!condition) throw new Error(`ROADMAP_GANTT_INVALID_INPUT: ${reason}`);
}

function validateSnapshot(snapshot) {
  const fields = ['repository', 'repositoryId', 'asOf', 'lanes', 'issues'];
  const hasMilestones = isPlainDataRecord(snapshot, [...fields, 'milestones']);
  requireInput(hasMilestones || isPlainDataRecord(snapshot, fields), 'snapshot fields');
  requireInput(snapshot.repository === SOFTWARE_FACTORY_REPOSITORY &&
    snapshot.repositoryId === SOFTWARE_FACTORY_REPOSITORY_ID, 'repository identity');
  requireInput(validDate(snapshot.asOf), 'snapshot date');
  requireInput(array(snapshot.lanes) && array(snapshot.issues), 'lanes and issues must be arrays');

  const states = new Map();
  const milestones = new Set();
  if (hasMilestones) {
    requireInput(array(snapshot.milestones), 'milestones must be an array');
    for (const milestone of snapshot.milestones) {
      requireInput(isPlainDataRecord(milestone, ['number', 'state']) &&
        positiveInteger(milestone.number) && ['open', 'closed'].includes(milestone.state) &&
        !milestones.has(milestone.number), 'milestone metadata');
      milestones.add(milestone.number);
    }
  }
  for (const issue of snapshot.issues) {
    requireInput(isPlainDataRecord(issue, ['number', 'state', 'milestoneNumber']) &&
      positiveInteger(issue.number) && (issue.state === 'open' || issue.state === 'closed') &&
      (issue.milestoneNumber === null || positiveInteger(issue.milestoneNumber)), 'issue metadata');
    requireInput(!hasMilestones || issue.milestoneNumber === null || milestones.has(issue.milestoneNumber),
      'issue references a missing milestone');
    requireInput(!states.has(issue.number), `duplicate issue #${issue.number}`);
    states.set(issue.number, issue.state);
  }

  const scheduled = new Set();
  let lastDay = 1;
  for (const lane of snapshot.lanes) {
    requireInput(isPlainDataRecord(lane, ['label', 'rows']) && label(lane.label) && array(lane.rows), 'lane');
    for (const row of lane.rows) {
      requireInput(isPlainDataRecord(row, ['label', 'issueNumbers', 'startDay', 'durationDays', 'status']) &&
        label(row.label) && array(row.issueNumbers) && STATUSES.has(row.status), 'row');
      requireInput(positiveInteger(row.startDay) && positiveInteger(row.durationDays) &&
        positiveInteger(row.startDay - 1 + row.durationDays), 'row day range');
      for (const number of row.issueNumbers) {
        requireInput(states.has(number), 'row references an issue missing from the snapshot');
        scheduled.add(number);
      }
      lastDay = Math.max(lastDay, row.startDay - 1 + row.durationDays);
    }
  }
  return { states, scheduled, lastDay };
}

function wrap(tokens, limit) {
  const lines = [];
  let line = '';
  for (const token of tokens) {
    const chars = [...token];
    for (let i = 0; i < chars.length; i += limit) {
      const part = chars.slice(i, i + limit).join('');
      if (line && [...line].length + 1 + [...part].length > limit) {
        lines.push(line);
        line = '';
      }
      line += line ? ` ${part}` : part;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function renderRoadmapGantt(snapshot) {
  const { states, scheduled, lastDay } = validateSnapshot(snapshot);
  const openIssues = [...states.keys()].filter((number) => states.get(number) === 'open');
  const body = [];
  let y = 36;
  const text = (value, x, size, weight = 400, anchor = 'start') => {
    body.push(`<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${escapeXml(value)}</text>`);
  };
  const lines = (tokens, size = 14, weight = 400) => {
    for (const line of wrap(tokens, Math.floor(PLOT_WIDTH / size))) {
      text(line, LEFT, size, weight);
      y += size + 5;
    }
  };
  const labelLines = (value, size, weight) => lines(value.trim().split(/\s+/u), size, weight);
  const rect = (x, top, width, height, fill) => {
    body.push(`<rect x="${x}" y="${top}" width="${width}" height="${height}" rx="3" fill="${fill}"/>`);
  };
  const xAt = (dayOffset) => LEFT + (dayOffset / lastDay) * PLOT_WIDTH;

  text('SoftwareFactory roadmap', LEFT, 24, 700);
  y += 23;
  text(`Issue snapshot: ${snapshot.asOf} (${openIssues.length} open, ${states.size - openIssues.length} closed)`, LEFT, 14);
  y += 30;
  text('Work status legend', LEFT, 17, 700);
  y += 22;
  let index = 0;
  for (const [name, color] of STATUSES.values()) {
    const x = LEFT + (index % 3) * 145;
    rect(x, y - 11, 12, 12, color);
    text(name, x + 18, 14);
    if (++index === 3) y += 22;
  }
  y += 23;
  text('GitHub issue closure does not verify work.', LEFT, 14);
  y += 31;
  text('Relative days (planning estimates)', LEFT, 16, 700);
  y += 24;
  const ticks = new Set([1, 1 + Math.round((lastDay - 1) / 2), lastDay]);
  for (const day of ticks) {
    const x = xAt(day - 0.5).toFixed(2);
    const anchor = lastDay === 1 ? 'middle' : day === 1 ? 'start' : day === lastDay ? 'end' : 'middle';
    text(day, x, 13, 400, anchor);
    rect(x, y + 5, 1, 7, '#475467');
  }
  rect(LEFT, y + 12, PLOT_WIDTH, 2, '#475467');
  y += 39;

  if (snapshot.lanes.length === 0) {
    text('No scheduled work.', LEFT, 14);
    y += 22;
  }
  for (const lane of snapshot.lanes) {
    const top = y - 19;
    const heading = body.length;
    labelLines(lane.label, 17, 700);
    body.splice(heading, 0, `<rect x="12" y="${top}" width="456" height="${y - top - 9}" rx="3" fill="#e1eaf7"/>`);
    y += 7;
    for (const row of lane.rows) {
      const [status, color] = STATUSES.get(row.status);
      const endDay = row.startDay - 1 + row.durationDays;
      labelLines(row.label, 16, 700);
      text(`${endDay === row.startDay ? `Day ${endDay}` : `Days ${row.startDay}-${endDay}`} | ${status}`, LEFT, 14);
      y += 10;
      rect(LEFT, y, PLOT_WIDTH, 8, '#e1eaf7');
      const startX = Math.min(xAt(row.startDay - 1), LEFT + PLOT_WIDTH - 2);
      const width = Math.max(2, xAt(endDay) - startX);
      rect(startX.toFixed(2), y, width.toFixed(2), 8, color);
      y += 22;
      lines(row.issueNumbers.map((number) => `#${number} (${states.get(number)})`));
      y += 3;
    }
    y += 7;
  }

  const unscheduled = openIssues.filter((number) => !scheduled.has(number));
  unscheduled.sort((a, b) => a - b);
  text('Unscheduled open issues', LEFT, 17, 700);
  y += 22;
  lines(unscheduled.length === 0 ? ['None.'] : unscheduled.map((number) => `#${number}`));

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${y}" viewBox="0 0 ${WIDTH} ${y}" role="img" aria-labelledby="title desc">`,
    '<title id="title">SoftwareFactory roadmap</title>',
    '<desc id="desc">Relative-day work schedule grouped by roadmap lane, with GitHub issue states and unscheduled open issues.</desc>',
    `<rect width="${WIDTH}" height="${y}" rx="12" fill="#f4f7fa"/>`,
    '<g font-family="Arial, sans-serif" fill="#183047">',
    ...body,
    '</g>',
    '</svg>',
    ''
  ].join('\n');
}

function main(args) {
  const check = args.length === 1 && args[0] === '--check';
  if (args.length && !check) throw new Error('Usage: node scripts/render-roadmap-gantt.mjs [--check]');

  const input = readFileSync(join('docs', 'roadmap-gantt.json'));
  let snapshot;
  try {
    snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input));
  } catch {
    throw new Error('ROADMAP_GANTT_INVALID_JSON: docs/roadmap-gantt.json');
  }
  const svg = renderRoadmapGantt(snapshot);
  const output = join('docs', 'images', 'roadmap-gantt.svg');
  if (check) {
    if (!existsSync(output)) throw new Error('ROADMAP_GANTT_MISSING_SVG: docs/images/roadmap-gantt.svg');
    if (readFileSync(output, 'utf8').replaceAll('\r\n', '\n') !== svg) {
      throw new Error('ROADMAP_GANTT_STALE_SVG: run node scripts/render-roadmap-gantt.mjs');
    }
  } else {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, svg, 'utf8');
  }
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
