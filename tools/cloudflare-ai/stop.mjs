import {link, lstat, open, unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseDocument} from 'yaml';

const keys = (value, expected) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
const fail = reason => { throw new Error(reason); };

async function readRegularFile(path, reason) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (error.code === 'ELOOP') fail(reason);
    let entry;
    try { entry = await lstat(path); } catch (lookupError) {
      if (lookupError.code === 'ENOENT') throw error;
      throw lookupError;
    }
    if (!entry.isFile()) fail(reason);
    throw error;
  }
  try {
    const stat = await file.stat();
    const entry = await lstat(path);
    if (!stat.isFile() || !entry.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino) fail(reason);
    return {text: await file.readFile('utf8'), stat};
  } finally {
    await file.close();
  }
}

async function requireMatchingOutput(path, result) {
  const existing = await readRegularFile(path, 'OUTPUT_CONFLICT');
  if (existing.text !== result) fail('OUTPUT_CONFLICT');
}

export function stoppedConfig(text, target) {
  let config;
  try {
    if (text.startsWith('\uFEFF')) text = text.slice(1);
    config = JSON.parse(text);
    if (parseDocument(text, {uniqueKeys: true}).errors.length) fail('CONFIG_INVALID');
  } catch {
    fail('CONFIG_INVALID');
  }
  if (!keys(target, ['account', 'worker', 'repository', 'id']) ||
      typeof target.account !== 'string' || !/^[a-f0-9]{32}$/.test(target.account) ||
      typeof target.id !== 'string' || !/^[1-9]\d{0,14}$/.test(target.id) ||
      typeof target.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(target.repository) ||
      target.repository.length > 150 || target.worker !== `sf-ai-${target.id}`)
    fail('TARGET_INVALID');
  if (!keys(config, ['name', 'main', 'compatibility_date', 'workers_dev', 'ai', 'durable_objects', 'migrations', 'vars', 'account_id']) ||
      config.name !== target.worker || config.account_id !== target.account ||
      config.main !== './worker.mjs' || typeof config.compatibility_date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date) || config.workers_dev !== true ||
      !keys(config.ai, ['binding']) || config.ai.binding !== 'AI' ||
      !keys(config.durable_objects, ['bindings']) || !Array.isArray(config.durable_objects.bindings) ||
      config.durable_objects.bindings.length !== 1 ||
      !keys(config.durable_objects.bindings[0], ['name', 'class_name']) ||
      config.durable_objects.bindings[0].name !== 'QUOTA' || config.durable_objects.bindings[0].class_name !== 'DailyQuota' ||
      !Array.isArray(config.migrations) || config.migrations.length !== 1 ||
      !keys(config.migrations[0], ['tag', 'new_sqlite_classes']) || config.migrations[0].tag !== 'v1' ||
      !Array.isArray(config.migrations[0].new_sqlite_classes) ||
      config.migrations[0].new_sqlite_classes.length !== 1 || config.migrations[0].new_sqlite_classes[0] !== 'DailyQuota' ||
      !keys(config.vars, ['LIVE_ENABLED', 'REPOSITORY', 'REPOSITORY_ID', 'MAX_CALLS_PER_DAY',
        'MAX_RESERVED_INPUT_TOKENS_PER_DAY', 'FREE_PLAN_VERIFIED_DATE', 'USAGE_VERIFIED_AT', 'NEURONS_REMAINING']) ||
      config.vars.REPOSITORY !== target.repository || config.vars.REPOSITORY_ID !== target.id ||
      !['true', 'false'].includes(config.vars.LIVE_ENABLED) ||
      Object.values(config.vars).some(value => typeof value !== 'string'))
    fail('CONFIG_MISMATCH');
  config.vars.LIVE_ENABLED = 'false';
  return `${JSON.stringify(config, null, 2)}\n`;
}

export async function stopFile(path, target) {
  const {text, stat} = await readRegularFile(path, 'FILE_INVALID');
  const result = stoppedConfig(text, target);
  const output = join(dirname(path), `.local-stopped-${target.id}.json`);
  try {
    await requireMatchingOutput(output, result);
    return output;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = join(dirname(path), `.local-stop-tmp-${randomUUID()}.json`);
  const file = await open(temporary, 'wx', stat.mode);
  try {
    try { await file.writeFile(result, 'utf8'); } finally { await file.close(); }
    try {
      await link(temporary, output);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await requireMatchingOutput(output, result);
    }
  } finally {
    await unlink(temporary);
  }
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, worker, repository, id, account, ...extra] = process.argv.slice(2);
  if (!path || !worker || !repository || !id || !account || extra.length) {
    console.error('USAGE: node stop.mjs <config> <worker> <owner/repo> <repo-id> <account-id>');
    process.exitCode = 1;
  } else {
    try {
      await stopFile(path, {worker, repository, id, account});
      console.log('STOP_CONFIG_WRITTEN: separate stopped config; no deployment was performed');
    } catch (error) {
      console.error(['TARGET_INVALID', 'CONFIG_INVALID', 'CONFIG_MISMATCH', 'FILE_INVALID', 'OUTPUT_CONFLICT'].includes(error.message)
        ? error.message : 'STOP_FILE_ERROR');
      process.exitCode = 1;
    }
  }
}
