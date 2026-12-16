const MODEL = '@cf/huggingface/distilbert-sst-2-int8';
const FIXTURES = Object.freeze({
  positive: 'The sunshine makes this a lovely day.',
  negative: 'The rainy day was quite disappointing.'
});
const encoder = new TextEncoder();
const reply = (status, reason, extra = {}) => Response.json({reason, ...extra}, {
  status, headers: {'cache-control': 'no-store', 'x-content-type-options': 'nosniff'}
});
const integer = (value, max) => typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) <= max;
const validRepo = value => typeof value === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) && value.length <= 150;
const validSecret = value => typeof value === 'string' && /^[\x21-\x7e]{32,128}$/.test(value);

async function authenticated(request, secret) {
  const authorization = request.headers.get('authorization') || '';
  if (!authorization.startsWith('Bearer ') || !validSecret(authorization.slice(7))) return false;
  const keys = await Promise.all([secret, authorization.slice(7)].map(value =>
    crypto.subtle.importKey('raw', encoder.encode(value), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify'])));
  const message = encoder.encode('softwarefactory-sandbox-auth-v1');
  const signature = await crypto.subtle.sign('HMAC', keys[1], message);
  return crypto.subtle.verify('HMAC', keys[0], signature, message);
}

function freshEvidence(env, now) {
  const verifiedAt = Date.parse(env.USAGE_VERIFIED_AT);
  return env.FREE_PLAN_VERIFIED_DATE === new Date(now).toISOString().slice(0, 10) &&
    Number.isFinite(verifiedAt) && verifiedAt <= now && now - verifiedAt <= 300000;
}

async function readBody(request) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  const deadline = Date.now() + 3000;
  let timer;
  try {
    while (true) {
      const item = await Promise.race([
        reader.read(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), Math.max(0, deadline - Date.now())); })
      ]);
      clearTimeout(timer);
      if (item.done) break;
      size += item.value.byteLength;
      if (size > 128) return null;
      chunks.push(item.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => {});
  }
}

export class DailyQuota {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS quota (day TEXT PRIMARY KEY, used INTEGER NOT NULL, reserved_tokens INTEGER NOT NULL)');
  }
  async fetch(request) {
    const {day, limit, tokenLimit} = await request.json();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(tokenLimit) || tokenLimit < 512 || tokenLimit > 51200)
      return reply(503, 'QUOTA_INVALID');
    const rows = this.sql.exec(
      'INSERT INTO quota (day, used, reserved_tokens) VALUES (?, 1, 512) ON CONFLICT(day) DO UPDATE SET used = used + 1, reserved_tokens = reserved_tokens + 512 WHERE used < ? AND reserved_tokens + 512 <= ? RETURNING used',
      day, limit, tokenLimit
    ).toArray();
    return rows.length === 1 ? reply(200, 'RESERVED') : reply(429, 'DAILY_LIMIT');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health' && !url.search)
      return reply(200, 'HEALTHY', {liveEnabled: env.LIVE_ENABLED === 'true'});
    if (request.method !== 'POST' || url.pathname !== '/task' || url.search)
      return reply(404, 'NOT_FOUND');
    if (env.LIVE_ENABLED !== 'true') return reply(503, 'DISABLED');
    if (!validRepo(env.REPOSITORY) || !integer(env.REPOSITORY_ID, 999999999999999) || !validSecret(env.REQUEST_SECRET))
      return reply(503, 'CONFIG_INVALID');
    if (request.headers.get('x-repository') !== env.REPOSITORY || request.headers.get('x-repository-id') !== env.REPOSITORY_ID)
      return reply(403, 'REPOSITORY_MISMATCH');
    if (!await authenticated(request, env.REQUEST_SECRET)) return reply(401, 'UNAUTHORIZED');
    const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
    if (!freshEvidence(env, now) ||
        !integer(env.NEURONS_REMAINING, 10000) || !integer(env.MAX_CALLS_PER_DAY, 100) ||
        !integer(env.MAX_RESERVED_INPUT_TOKENS_PER_DAY, 51200) || Number(env.MAX_RESERVED_INPUT_TOKENS_PER_DAY) < 512 ||
        !env.QUOTA || !env.AI || typeof env.AI.run !== 'function')
      return reply(503, 'BUDGET_UNAVAILABLE');
    if (request.headers.get('content-type') !== 'application/json') return reply(415, 'CONTENT_TYPE');
    const body = await readBody(request);
    const fixture = typeof body === 'string' && /^\s*\{\s*"fixture"\s*:\s*"(positive|negative)"\s*\}\s*$/.exec(body);
    if (!fixture) return reply(400, 'INVALID_BODY');
    let reservation, quotaTimer;
    try {
      const stub = env.QUOTA.get(env.QUOTA.idFromName('daily'));
      reservation = await Promise.race([
        stub.fetch('https://quota.internal/', {
          method: 'POST', body: JSON.stringify({day, limit: Number(env.MAX_CALLS_PER_DAY),
            tokenLimit: Number(env.MAX_RESERVED_INPUT_TOKENS_PER_DAY)})
        }),
        new Promise((_, reject) => { quotaTimer = setTimeout(() => reject(Error('timeout')), 3000); })
      ]);
    } catch {
      return reply(503, 'QUOTA_UNAVAILABLE');
    } finally {
      clearTimeout(quotaTimer);
    }
    if (reservation.status === 429) return reply(429, 'DAILY_LIMIT');
    if (reservation.status !== 200) return reply(503, 'QUOTA_UNAVAILABLE');
    if (!freshEvidence(env, Date.now())) return reply(503, 'BUDGET_UNAVAILABLE');
    let timer;
    try {
      const result = await Promise.race([
        env.AI.run(MODEL, {text: FIXTURES[fixture[1]]}),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), 5000); })
      ]);
      if (!Array.isArray(result) || result.length !== 2 ||
          !result.every(item => item && ['POSITIVE', 'NEGATIVE'].includes(item.label) &&
            typeof item.score === 'number' && Number.isFinite(item.score) && item.score >= 0 && item.score <= 1) ||
          result[0].label === result[1].label)
        return reply(503, 'MODEL_RESPONSE_INVALID');
      const label = result[0].score >= result[1].score ? result[0].label : result[1].label;
      return reply(200, 'OK', {label});
    } catch {
      return reply(503, 'MODEL_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
  }
};
