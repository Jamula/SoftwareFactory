import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {readFile, writeFile, mkdtemp, mkdir, rm, rmdir, symlink, unlink, rename, chmod, lstat, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:net';
import {once} from 'node:events';
import worker, {DailyQuota} from '../../tools/cloudflare-ai/worker.mjs';
import {stoppedConfig, stopFile} from '../../tools/cloudflare-ai/stop.mjs';

const secret = letter => letter.repeat(48);
const scores = [{label: 'POSITIVE', score: 0.9}, {label: 'NEGATIVE', score: 0.1}];
function instance(repository = 'Jamula/SoftwareFactory', id = '1001', key = secret('a')) {
  const db = new DatabaseSync(':memory:');
  const sql = {exec: (query, ...values) => ({toArray: () => db.prepare(query).all(...values)})};
  // CREATE must execute immediately, as Cloudflare's sql.exec does.
  const realExec = sql.exec;
  sql.exec = (query, ...values) => {
    if (query.startsWith('CREATE')) { db.exec(query); return {toArray: () => []}; }
    return realExec(query, ...values);
  };
  const quota = new DailyQuota({storage: {sql}});
  const calls = [];
  const env = {
    LIVE_ENABLED: 'true', REPOSITORY: repository, REPOSITORY_ID: id, REQUEST_SECRET: key,
    FREE_PLAN_VERIFIED_DATE: new Date().toISOString().slice(0, 10),
    USAGE_VERIFIED_AT: new Date().toISOString(), NEURONS_REMAINING: '9000', MAX_CALLS_PER_DAY: '2',
    MAX_RESERVED_INPUT_TOKENS_PER_DAY: '1024',
    QUOTA: {idFromName: name => name, get: () => ({fetch: (url, init) => quota.fetch(new Request(url, init))})},
    AI: {run: async (...args) => { calls.push(args); return scores; }}
  };
  return {env, calls, quota, db};
}
function request(env, body = '{"fixture":"positive"}', overrides = {}) {
  return new Request('https://worker.example/task', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.REQUEST_SECRET}`, 'content-type': 'application/json',
      'x-repository': env.REPOSITORY, 'x-repository-id': env.REPOSITORY_ID,
      ...overrides
    }, body
  });
}
async function check(req, env, status, reason) {
  const response = await worker.fetch(req, env);
  assert.equal(response.status, status);
  assert.equal((await response.json()).reason, reason);
}

test('isolated repository configurations and quota-backed calls', async () => {
  const a = instance(), b = instance('Jamula/Spellbook', '2002', secret('b'));
  const configs = await Promise.all(['softwarefactory', 'spellbook'].map(async name =>
    JSON.parse(await readFile(new URL(`../../tools/cloudflare-ai/wrangler.${name}.example.jsonc`, import.meta.url)))));
  assert.notEqual(configs[0].name, configs[1].name);
  assert.equal(configs[0].vars.REPOSITORY, a.env.REPOSITORY);
  assert.equal(configs[1].vars.REPOSITORY, b.env.REPOSITORY);
  assert.ok(configs.every(config => config.vars.LIVE_ENABLED === 'false' && !('REQUEST_SECRET' in config.vars)));
  await check(request(a.env), a.env, 200, 'OK');
  await check(request(a.env), a.env, 200, 'OK');
  await check(request(a.env), a.env, 429, 'DAILY_LIMIT');
  await check(request(b.env), b.env, 200, 'OK');
  await check(request(a.env), b.env, 403, 'REPOSITORY_MISMATCH');
  await check(request(b.env, undefined, {authorization: `Bearer ${a.env.REQUEST_SECRET}`}), b.env, 401, 'UNAUTHORIZED');
  assert.equal(a.calls.length, 2);
  assert.equal(b.calls.length, 1);
  assert.deepEqual(a.calls[0], ['@cf/huggingface/distilbert-sst-2-int8', {text: 'The sunshine makes this a lovely day.'}]);
  assert.equal(a.db.prepare('select used from quota').get().used, 2);
  assert.equal(b.db.prepare('select used from quota').get().used, 1);
  a.db.close(); b.db.close();
});

test('offline stop validates exact target, preserves quota, and leaves the peer running', async () => {
  const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
  config.account_id = 'a'.repeat(32);
  config.vars.LIVE_ENABLED = 'true';
  const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
  const stopped = stoppedConfig(JSON.stringify(config), target);
  assert.equal(stoppedConfig(`\uFEFF${JSON.stringify(config)}`, target), stopped);
  assert.equal(stoppedConfig(stopped, target), stopped);
  const a = instance(), b = instance('Jamula/Spellbook', '2002', secret('b'));
  await check(request(a.env), a.env, 200, 'OK');
  a.env.LIVE_ENABLED = JSON.parse(stopped).vars.LIVE_ENABLED;
  await check(request(a.env), a.env, 503, 'DISABLED');
  await check(request(b.env), b.env, 200, 'OK');
  assert.equal(a.calls.length, 1);
  assert.equal(b.calls.length, 1);
  assert.deepEqual({...a.db.prepare('select used, reserved_tokens from quota').get()}, {used: 1, reserved_tokens: 512});
  a.env.LIVE_ENABLED = 'true';
  await check(request(a.env), a.env, 200, 'OK');
  await check(request(a.env), a.env, 429, 'DAILY_LIMIT');
  a.db.close(); b.db.close();

  for (const change of [
    {worker: 'sf-ai-2002'}, {repository: 'Jamula/Spellbook'}, {repository: ''},
    {repository: 'Jamula/SoftwareFactory,Jamula/Spellbook'}, {id: '2002'}, {account: 'b'.repeat(32)},
    {account: ''}, {account: undefined}, {id: '0'}, {id: 1001}, {repository: 1}, {extra: 'unexpected'}
  ]) assert.throws(() => stoppedConfig(JSON.stringify(config), {...target, ...change}));
  assert.throws(() => stoppedConfig(JSON.stringify(config), null), /TARGET_INVALID/);
  for (const bad of ['', '{', '{"name":"one","name":"two"}', '[]']) {
    assert.throws(() => stoppedConfig(bad, target), /CONFIG_INVALID|CONFIG_MISMATCH/);
  }
  for (const change of [
    {account_id: undefined}, {env: {production: {}}}, {name: 'other'}, {vars: {...config.vars, REPOSITORY: ''}},
    {vars: {...config.vars, REPOSITORY: ['Jamula/SoftwareFactory', 'Jamula/Spellbook']}},
    {compatibility_date: 'bad'}, {compatibility_date: null}, {workers_dev: false},
    {durable_objects: {bindings: []}}, {migrations: []}, {ai: {}},
    {vars: {...config.vars, LIVE_ENABLED: 'yes'}}, {main: './other.mjs'}
  ]) assert.throws(() => stoppedConfig(JSON.stringify({...config, ...change}), target), /CONFIG_MISMATCH/);
  const {MAX_CALLS_PER_DAY, MAX_RESERVED_INPUT_TOKENS_PER_DAY, ...vars} = config.vars;
  assert.throws(() => stoppedConfig(JSON.stringify({...config, vars: {...vars,
    'MAX_CALLS_PER_DAY,MAX_RESERVED_INPUT_TOKENS_PER_DAY': '1'}}), target), /CONFIG_MISMATCH/);
});

test('stop command writes only validated local config and requires explicit target evidence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    config.vars.LIVE_ENABLED = 'true';
    const path = join(dir, 'config.json'), peer = join(dir, 'peer.json');
    const original = JSON.stringify(config);
    await writeFile(path, original);
    await writeFile(peer, original);
    const script = new URL('../../tools/cloudflare-ai/stop.mjs', import.meta.url);
    const args = [fileURLToPath(script), path, config.name, config.vars.REPOSITORY, config.vars.REPOSITORY_ID, config.account_id];
    const missing = spawnSync(process.execPath, args.slice(0, -1), {encoding: 'utf8'});
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /USAGE/);
    const wrong = spawnSync(process.execPath, [...args.slice(0, -1), 'b'.repeat(32)], {encoding: 'utf8'});
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /CONFIG_MISMATCH/);
    const invalidTarget = spawnSync(process.execPath, [...args.slice(0, -1), 'bad'], {encoding: 'utf8'});
    assert.equal(invalidTarget.status, 1);
    assert.match(invalidTarget.stderr, /TARGET_INVALID/);
    const missingFile = spawnSync(process.execPath, [args[0], join(dir, 'missing'), ...args.slice(2)], {encoding: 'utf8'});
    assert.equal(missingFile.status, 1);
    assert.match(missingFile.stderr, /STOP_FILE_ERROR/);
    await writeFile(peer, '{');
    const invalidConfig = spawnSync(process.execPath, [args[0], peer, ...args.slice(2)], {encoding: 'utf8'});
    assert.equal(invalidConfig.status, 1);
    assert.match(invalidConfig.stderr, /CONFIG_INVALID/);
    await writeFile(peer, original);
    assert.equal(await readFile(path, 'utf8'), original);
    const ok = spawnSync(process.execPath, args, {encoding: 'utf8'});
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /no deployment was performed/);
    const output = join(dir, '.local-stopped-1001.json');
    assert.equal(JSON.parse(await readFile(output, 'utf8')).vars.LIVE_ENABLED, 'false');
    assert.equal(await readFile(path, 'utf8'), original);
    assert.equal(await readFile(peer, 'utf8'), original);
    assert.equal(spawnSync(process.execPath, args, {encoding: 'utf8'}).status, 0);
    config.vars.USAGE_VERIFIED_AT = '2026-01-02T00:00:00.000Z';
    await writeFile(path, JSON.stringify(config));
    const changed = spawnSync(process.execPath, args, {encoding: 'utf8'});
    assert.equal(changed.status, 1, changed.stderr);
    assert.match(changed.stderr, /OUTPUT_CONFLICT/);
    await rename(output, join(dir, 'prior-archive.json'));
    const repeated = spawnSync(process.execPath, args, {encoding: 'utf8'});
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.equal(JSON.parse(await readFile(output, 'utf8')).vars.USAGE_VERIFIED_AT, config.vars.USAGE_VERIFIED_AT);
    await writeFile(output, 'conflicting content');
    const conflict = spawnSync(process.execPath, args, {encoding: 'utf8'});
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /OUTPUT_CONFLICT/);
    assert.equal(await readFile(output, 'utf8'), 'conflicting content');
    assert.equal(await readFile(path, 'utf8'), JSON.stringify(config));
    await rename(output, join(dir, 'partial-archive.json'));
    const rerun = spawnSync(process.execPath, args, {encoding: 'utf8'});
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.equal(JSON.parse(await readFile(output, 'utf8')).vars.USAGE_VERIFIED_AT, config.vars.USAGE_VERIFIED_AT);
    assert.equal(await readFile(join(dir, 'partial-archive.json'), 'utf8'), 'conflicting content');
    assert.equal(await readFile(peer, 'utf8'), original);
    await writeFile(path, original);
    await unlink(output);
    await mkdir(output);
    const outputDirectory = spawnSync(process.execPath, args, {encoding: 'utf8'});
    assert.equal(outputDirectory.status, 1);
    assert.match(outputDirectory.stderr, /OUTPUT_CONFLICT/);
    await rmdir(output);
    await assert.rejects(stopFile(dir, {}), /FILE_INVALID/);
    await assert.rejects(stopFile(join(dir, 'missing'), {}), /ENOENT/);
    if (process.platform !== 'win32') {
      const link = join(dir, 'link');
      await symlink(path, link);
      await assert.rejects(stopFile(link, {}), /FILE_INVALID/);
      await symlink(peer, output);
      const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
      await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
      assert.equal(await readFile(peer, 'utf8'), original);
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop rejects FIFOs and symlinks promptly without changing other files', {skip: process.platform === 'win32'}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-fifo-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const path = join(dir, 'config.json'), fifo = join(dir, 'fifo'), link = join(dir, 'link');
    const output = join(dir, '.local-stopped-1001.json');
    const original = JSON.stringify(config);
    await writeFile(path, original);
    const made = spawnSync('mkfifo', [fifo], {encoding: 'utf8'});
    assert.equal(made.status, 0, made.stderr);
    await symlink(fifo, link);
    const script = fileURLToPath(new URL('../../tools/cloudflare-ai/stop.mjs', import.meta.url));
    const run = source => spawnSync(process.execPath,
      [script, source, config.name, config.vars.REPOSITORY, config.vars.REPOSITORY_ID, config.account_id],
      {encoding: 'utf8', timeout: 15000});
    for (const source of [fifo, link]) {
      const result = run(source);
      assert.equal(result.status, 1, result.error?.message);
      assert.match(result.stderr, /FILE_INVALID/);
    }
    await symlink(fifo, output);
    let result = run(path);
    assert.equal(result.status, 1, result.error?.message);
    assert.match(result.stderr, /OUTPUT_CONFLICT/);
    await unlink(output);
    assert.equal(spawnSync('mkfifo', [output], {encoding: 'utf8'}).status, 0);
    result = run(path);
    assert.equal(result.status, 1, result.error?.message);
    assert.match(result.stderr, /OUTPUT_CONFLICT/);
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop rejects Unix sockets as source or existing output', {skip: process.platform === 'win32'}, async t => {
  let dir;
  try {
    dir = await mkdtemp(join('/tmp', 'sf-stop-socket-'));
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EROFS'].includes(error.code)) throw error;
    t.skip(`short socket directory unavailable: ${error.code}`);
    return;
  }
  const server = createServer();
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), output = join(dir, '.local-stopped-1001.json');
    const original = JSON.stringify(config);
    await writeFile(path, original);
    server.listen(output);
    await once(server, 'listening');
    await assert.rejects(stopFile(output, target), /FILE_INVALID/);
    await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop rejects a symlink substituted while opening source or existing output', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-open-race-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), output = join(dir, '.local-stopped-1001.json');
    const original = JSON.stringify(config);
    await writeFile(path, original);
    await writeFile(output, 'prior output');
    const open = fs.promises.open;
    let replaced = path;
    t.mock.method(fs.promises, 'open', async (name, flags, ...args) => {
      if (name === replaced && typeof flags === 'number') throw Object.assign(new Error('link'), {code: 'ELOOP'});
      return open(name, flags, ...args);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(stopFile(path, target), /FILE_INVALID/);
      replaced = output;
      await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.equal(await readFile(path, 'utf8'), original);
    assert.equal(await readFile(output, 'utf8'), 'prior output');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop distinguishes dangling links from missing paths after an ENOENT open', {skip: process.platform === 'win32'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-dangling-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), link = join(dir, 'link'), missing = join(dir, 'missing');
    const output = join(dir, '.local-stopped-1001.json');
    const original = JSON.stringify(config);
    await writeFile(path, original);
    await symlink(missing, link);
    await symlink(missing, output);
    const open = fs.promises.open;
    const absentError = Object.assign(new Error('open failed'), {code: 'ENOENT'});
    t.mock.method(fs.promises, 'open', async (name, flags, ...args) => {
      if ([link, output, missing].includes(name) && typeof flags === 'number') throw absentError;
      return open(name, flags, ...args);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(stopFile(link, target), /FILE_INVALID/);
      await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
      await assert.rejects(stopFile(missing, target), error => error === absentError);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop rejects non-regular source and existing output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-preflight-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json');
    await writeFile(path, JSON.stringify(config));
    await mkdir(join(dir, '.local-stopped-1001.json'));
    await assert.rejects(stopFile(dir, target), /FILE_INVALID/);
    await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop rejects paths replaced after opening without reading the replacement', {skip: process.platform === 'win32'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-replace-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), peer = join(dir, 'peer.json');
    const output = join(dir, '.local-stopped-1001.json'), saved = join(dir, 'saved.json');
    const original = JSON.stringify(config), stopped = stoppedConfig(original, target);
    await writeFile(path, original);
    await writeFile(peer, original);
    await writeFile(output, stopped);
    const open = fs.promises.open;
    let replaced = path;
    t.mock.method(fs.promises, 'open', async (name, flags, ...args) => {
      const file = await open(name, flags, ...args);
      if (name === replaced && typeof flags === 'number') {
        await rename(name, saved);
        await symlink(peer, name);
      }
      return file;
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(stopFile(path, target), /FILE_INVALID/);
      await unlink(path);
      await rename(saved, path);
      replaced = output;
      await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.equal(await readFile(saved, 'utf8'), stopped);
    assert.equal(await readFile(peer, 'utf8'), original);
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop cleans up temporary output when writing or publishing fails', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-write-failure-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), original = JSON.stringify(config);
    await writeFile(path, original);
    const open = fs.promises.open;
    const writeError = Object.assign(new Error('write failed'), {code: 'EIO'});
    t.mock.method(fs.promises, 'open', async (name, flags, ...args) => {
      const file = await open(name, flags, ...args);
      return flags === 'wx' ? {writeFile: async () => { throw writeError; }, close: () => file.close()} : file;
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(stopFile(path, target), error => error === writeError);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.deepEqual(await readdir(dir), ['config.json']);
    const linkError = Object.assign(new Error('hard links unsupported'), {code: 'ENOTSUP'});
    t.mock.method(fs.promises, 'link', async () => { throw linkError; });
    syncBuiltinESMExports();
    try {
      await assert.rejects(stopFile(path, target), error => error === linkError);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.deepEqual(await readdir(dir), ['config.json']);
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop rechecks output created concurrently during publication', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-publish-race-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), output = join(dir, '.local-stopped-1001.json');
    const original = JSON.stringify(config), stopped = stoppedConfig(original, target);
    await writeFile(path, original);
    let competing = stopped;
    t.mock.method(fs.promises, 'link', async () => {
      await writeFile(output, competing);
      throw Object.assign(new Error('already exists'), {code: 'EEXIST'});
    });
    syncBuiltinESMExports();
    try {
      assert.equal(await stopFile(path, target), output);
      assert.equal(await readFile(output, 'utf8'), stopped);
      await unlink(output);
      competing = 'different';
      await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
      assert.equal(await readFile(output, 'utf8'), competing);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.deepEqual((await readdir(dir)).sort(), ['.local-stopped-1001.json', 'config.json']);
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('Windows rejects junctions and file symlinks without following them', {skip: process.platform !== 'win32'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-windows-link-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), link = join(dir, 'link'), output = join(dir, '.local-stopped-1001.json');
    const original = JSON.stringify(config);
    await writeFile(path, original);
    await symlink(dir, link, 'junction');
    await assert.rejects(stopFile(link, target), /FILE_INVALID/);
    await unlink(link);
    await symlink(dir, output, 'junction');
    await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
    await unlink(output);
    await symlink(join(dir, 'absent'), link, 'junction');
    await assert.rejects(stopFile(link, target), /FILE_INVALID/);
    await unlink(link);
    await symlink(join(dir, 'absent'), output, 'junction');
    await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
    await assert.rejects(lstat(join(dir, 'absent')), {code: 'ENOENT'});
    assert.ok((await lstat(output)).isSymbolicLink());
    await unlink(output);
    await t.test('file symlinks', async t => {
      try {
        await symlink(path, link, 'file');
      } catch (error) {
        if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
        t.skip('Windows file symlink privilege unavailable');
        return;
      }
      await assert.rejects(stopFile(link, target), /FILE_INVALID/);
      await unlink(link);
      await symlink(path, output, 'file');
      await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
      await unlink(output);
    });
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

for (const {name, metadataDenied} of [
  {name: 'stop preserves source open permission errors', metadataDenied: false},
  {name: 'stop preserves metadata errors after source open denial', metadataDenied: true}
]) test(name, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sf-stop-permission-'));
  try {
    const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
    config.account_id = 'a'.repeat(32);
    config.vars.LIVE_ENABLED = 'true';
    const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
    const path = join(dir, 'config.json'), original = JSON.stringify(config);
    await writeFile(path, original);
    const open = fs.promises.open, stat = fs.promises.lstat;
    const openError = Object.assign(new Error('source open denied'), {code: 'EACCES'});
    const metadataError = Object.assign(new Error('source metadata denied'), {code: 'EACCES'});
    t.mock.method(fs.promises, 'open', async (name, ...args) => {
      if (name === path) throw openError;
      return open(name, ...args);
    });
    t.mock.method(fs.promises, 'lstat', async (name, ...args) => {
      if (name === path && metadataDenied) throw metadataError;
      return stat(name, ...args);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(stopFile(path, target), error => error === (metadataDenied ? metadataError : openError));
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.deepEqual(await readdir(dir), ['config.json']);
    assert.equal(await readFile(path, 'utf8'), original);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('stop preserves access errors for unreadable source and unwritable output',
  {skip: typeof process.getuid !== 'function' || process.getuid() === 0}, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sf-stop-readonly-'));
    try {
      const config = JSON.parse(await readFile(new URL('../../tools/cloudflare-ai/wrangler.softwarefactory.example.jsonc', import.meta.url)));
      config.account_id = 'a'.repeat(32);
      const path = join(dir, 'config.json'), original = JSON.stringify(config);
      await writeFile(path, original);
      const target = {worker: config.name, repository: config.vars.REPOSITORY, id: config.vars.REPOSITORY_ID, account: config.account_id};
      await chmod(path, 0o000);
      await assert.rejects(stopFile(path, target), {code: 'EACCES'});
      await chmod(path, 0o600);
      const output = await stopFile(path, target), stopped = await readFile(output, 'utf8');
      await chmod(dir, 0o500);
      assert.equal(await stopFile(path, target), output);
      assert.equal(await readFile(output, 'utf8'), stopped);
      await writeFile(path, JSON.stringify({...config, vars: {...config.vars, USAGE_VERIFIED_AT: '2026-01-02T00:00:00.000Z'}}));
      await assert.rejects(stopFile(path, target), /OUTPUT_CONFLICT/);
      assert.equal(await readFile(output, 'utf8'), stopped);
      await chmod(dir, 0o700);
      await unlink(output);
      await writeFile(path, original);
      await chmod(dir, 0o500);
      await assert.rejects(stopFile(path, target), {code: 'EACCES'});
      const script = fileURLToPath(new URL('../../tools/cloudflare-ai/stop.mjs', import.meta.url));
      const result = spawnSync(process.execPath,
        [script, path, config.name, config.vars.REPOSITORY, config.vars.REPOSITORY_ID, config.account_id],
        {encoding: 'utf8', timeout: 15000});
      assert.equal(result.status, 1, result.error?.message);
      assert.match(result.stderr, /STOP_FILE_ERROR/);
      assert.equal(await readFile(path, 'utf8'), original);
      await assert.rejects(lstat(join(dir, '.local-stopped-1001.json')), {code: 'ENOENT'});
    } finally {
      await chmod(dir, 0o700);
      await rm(dir, {recursive: true, force: true});
    }
  });

test('health and routing are read-only and model access is disabled by default', async () => {
  const env = {};
  const response = await worker.fetch(new Request('https://worker.example/health'), env);
  assert.deepEqual(await response.json(), {reason: 'HEALTHY', liveEnabled: false});
  assert.equal(response.headers.get('cache-control'), 'no-store');
  await check(new Request('https://worker.example/task', {method: 'POST'}), env, 503, 'DISABLED');
  await check(new Request('https://worker.example/health?x=1'), env, 404, 'NOT_FOUND');
  await check(new Request('https://worker.example/task'), env, 404, 'NOT_FOUND');
});

test('configuration, identity, authorization and fresh budget evidence are mandatory', async () => {
  const {env, calls, db} = instance();
  for (const [field, values] of Object.entries({
    REPOSITORY: ['', 'not-a-repo'], REPOSITORY_ID: ['', '0', '1.2'], REQUEST_SECRET: ['', 'short']
  })) for (const value of values) {
    await check(request(env), {...env, [field]: value}, 503, 'CONFIG_INVALID');
  }
  await check(request(env, undefined, {'x-repository-id': '999'}), env, 403, 'REPOSITORY_MISMATCH');
  await check(request(env, undefined, {authorization: ''}), env, 401, 'UNAUTHORIZED');
  await check(request(env, undefined, {authorization: 'Bearer short'}), env, 401, 'UNAUTHORIZED');
  for (const [field, values] of Object.entries({
    FREE_PLAN_VERIFIED_DATE: ['', '2000-01-01'],
    USAGE_VERIFIED_AT: ['', '2000-01-01T00:00:00.000Z', '9999-01-01T00:00:00.000Z'],
    NEURONS_REMAINING: ['', '0', '10001'], MAX_CALLS_PER_DAY: ['', '0', '101'],
    MAX_RESERVED_INPUT_TOKENS_PER_DAY: ['', '511', '51201'],
    QUOTA: [null], AI: [null, {}]
  })) for (const value of values) {
    await check(request(env), {...env, [field]: value}, 503, 'BUDGET_UNAVAILABLE');
  }
  assert.equal(calls.length, 0);
  assert.equal(db.prepare('select count(*) as n from quota').get().n, 0);
  db.close();
});

test('only bounded known synthetic fixtures are accepted', async () => {
  const {env, calls, db} = instance();
  await check(request(env, '{}', {'content-type': 'text/plain'}), env, 415, 'CONTENT_TYPE');
  for (const body of ['{}', 'null', '[]', '"positive"', '{', '{"fixture":"unknown"}',
    '{"fixture":"positive","prompt":"private"}', '{"fixture":"positive","fixture":"negative"}', 'x'.repeat(129)]) {
    await check(request(env, body), env, 400, 'INVALID_BODY');
  }
  await check(new Request('https://worker.example/task', {method: 'POST', headers: request(env).headers}),
    env, 400, 'INVALID_BODY');
  await check(request(env, new Uint8Array([0xff])), env, 400, 'INVALID_BODY');
  await check(request(env, '{"fixture":"negative"}'), env, 200, 'OK');
  assert.equal(calls[0][1].text, 'The rainy day was quite disappointing.');
  db.close();
});

test('quota uses an atomic per-day reservation and fails closed', async () => {
  const {quota, env, calls, db} = instance();
  const quotaRequest = (day, limit, tokenLimit = 1024) => new Request('https://quota.internal/', {
    method: 'POST', body: JSON.stringify({day, limit, tokenLimit})
  });
  assert.equal((await quota.fetch(quotaRequest('bad', 1))).status, 503);
  assert.equal((await quota.fetch(quotaRequest('2026-01-01', 0))).status, 503);
  const reservations = await Promise.all(Array.from({length: 8}, () => quota.fetch(quotaRequest('2026-01-01', 2))));
  assert.equal(reservations.filter(result => result.status === 200).length, 2);
  assert.equal(reservations.filter(result => result.status === 429).length, 6);
  assert.equal((await quota.fetch(quotaRequest('2026-01-02', 2))).status, 200);
  assert.equal((await quota.fetch(quotaRequest('2026-01-02', 2, 512))).status, 429);
  assert.equal((await quota.fetch(quotaRequest('2026-01-03', 1, 511))).status, 503);
  await check(request(env), {...env, QUOTA: {idFromName() { throw Error('unavailable'); }}}, 503, 'QUOTA_UNAVAILABLE');
  await check(request(env), {...env, QUOTA: {idFromName: () => 1, get: () => ({fetch: async () => new Response('', {status: 500})})}}, 503, 'QUOTA_UNAVAILABLE');
  assert.equal(calls.length, 0);
  db.close();
});

test('provider failures and malformed output never leak provider data', async () => {
  for (const result of [null, [], [{label: 'POSITIVE', score: 1}, {label: 'POSITIVE', score: 0}],
    [{label: 'other', score: 1}, {label: 'NEGATIVE', score: 0}],
    [{label: 'POSITIVE', score: NaN}, {label: 'NEGATIVE', score: 0}]]) {
    const {env, db} = instance();
    env.AI.run = async () => result;
    await check(request(env), env, 503, 'MODEL_RESPONSE_INVALID');
    db.close();
  }
  const {env, db} = instance();
  env.AI.run = async () => { throw Error('private data'); };
  await check(request(env), env, 503, 'MODEL_UNAVAILABLE');
  db.close();
});

test('budget evidence expiring during reservation blocks inference', async t => {
  const {env, calls, db} = instance();
  const now = Date.now();
  env.USAGE_VERIFIED_AT = new Date(now - 299000).toISOString();
  const clock = t.mock.method(Date, 'now', () => now);
  env.QUOTA = {
    idFromName: () => 1,
    get: () => ({fetch: async () => { clock.mock.mockImplementation(() => now + 2000); return new Response(); }})
  };
  await check(request(env), env, 503, 'BUDGET_UNAVAILABLE');
  assert.equal(calls.length, 0);
  db.close();
});

test('timeouts reject without sending late model calls or refunding reservations', async () => {
  const {env, calls, db} = instance();
  const stuck = new Promise(() => {});
  const slowQuota = {...env, QUOTA: {idFromName: () => 1, get: () => ({fetch: () => stuck})}};
  const rejectedQuota = worker.fetch(request(env), slowQuota);
  assert.equal((await (await rejectedQuota).json()).reason, 'QUOTA_UNAVAILABLE');
  assert.equal(calls.length, 0);

  const slowModel = {...env, AI: {run: () => stuck}};
  const rejectedModel = worker.fetch(request(env), slowModel);
  assert.equal((await (await rejectedModel).json()).reason, 'MODEL_UNAVAILABLE');
  assert.equal(db.prepare('select used from quota').get().used, 1);
  db.close();
});
