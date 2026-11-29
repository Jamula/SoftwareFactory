import {types} from 'node:util';

const kinds = new Set(['priority', 'milestone', 'ownership', 'dependency', 'blocker',
  'decision', 'evidence', 'approval']);
const sources = new Set(['issue', 'pull', 'milestone', 'repository']);
const recordKeys = ['kind', 'id', 'source', 'sourceId', 'digest'];
const observationKeys = [...recordKeys, 'repositoryId', 'observedAtMs', 'state'];
const positive = value => Number.isSafeInteger(value) && value > 0;
const time = value => Number.isSafeInteger(value) && value >= 0;
const sha = (value, length) => typeof value === 'string' &&
  (length === 40 ? /^[a-f0-9]{40}$/ : /^[a-f0-9]{64}$/).test(value);
const shape = (value, keys) => {
  if (value === null || typeof value !== 'object' || types.isProxy(value) ||
      Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const actual = Reflect.ownKeys(value);
  return actual.length === keys.length && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  });
};
const dense = value => {
  if (types.isProxy(value) || !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype || value.length > 128 ||
      Reflect.ownKeys(value).length !== value.length + 1) return false;
  return Array.from({length: value.length}, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  }).every(Boolean);
};
const reference = value => kinds.has(value.kind) && positive(value.id) &&
  sources.has(value.source) && positive(value.sourceId) && sha(value.digest, 64);
const key = value => `${value.kind}:${value.id}`;
const fresh = (at, now, maxAge) => time(at) && at <= now && now - at <= maxAge;
const denied = reason => Object.freeze({shadow: true, accepted: false, reason,
  liveDispatch: false, liveMerge: false});

export function reconstructChiefOfStaff(input) {
  if (!shape(input, ['repositoryId', 'headSha', 'nowMs', 'maxAgeMs', 'handoff', 'observations']) ||
      !positive(input.repositoryId) || !sha(input.headSha, 40) || !time(input.nowMs) ||
      !positive(input.maxAgeMs) || input.maxAgeMs > 86400000)
    return denied('INVALID_CONTEXT');
  const {handoff, observations, repositoryId, headSha, nowMs, maxAgeMs} = input;
  if (!shape(handoff, ['schemaVersion', 'repositoryId', 'headSha', 'createdAtMs', 'references']) ||
      handoff.schemaVersion !== 1 || !positive(handoff.repositoryId) || !sha(handoff.headSha, 40) ||
      !time(handoff.createdAtMs) || !dense(handoff.references) || handoff.references.length === 0 ||
      !dense(observations))
    return denied('INVALID_HANDOFF');
  if (handoff.repositoryId !== repositoryId) return denied('REPOSITORY_MISMATCH');
  if (handoff.headSha !== headSha || !fresh(handoff.createdAtMs, nowMs, maxAgeMs))
    return denied('STALE_HANDOFF');

  const references = new Map();
  for (const item of handoff.references) {
    if (!shape(item, recordKeys) || !reference(item)) return denied('INVALID_REFERENCE');
    if (references.has(key(item))) return denied('DUPLICATE_REFERENCE');
    references.set(key(item), item);
  }
  const seen = new Set();
  for (const item of observations) {
    if (!shape(item, observationKeys) || !reference(item) || !positive(item.repositoryId) ||
        !time(item.observedAtMs) || !['current', 'revoked'].includes(item.state))
      return denied('INVALID_OBSERVATION');
    if (item.repositoryId !== repositoryId) return denied('REPOSITORY_MISMATCH');
    if (!fresh(item.observedAtMs, nowMs, maxAgeMs) || item.observedAtMs < handoff.createdAtMs)
      return denied('STALE_OBSERVATION');
    if (seen.has(key(item))) return denied('DUPLICATE_OBSERVATION');
    seen.add(key(item));
    const prior = references.get(key(item));
    if (!prior || prior.source !== item.source || prior.sourceId !== item.sourceId ||
        prior.digest !== item.digest) return denied('EVIDENCE_CONFLICT');
    if (item.state === 'revoked') return denied('EVIDENCE_REVOKED');
  }
  if (seen.size !== references.size) return denied('EVIDENCE_MISSING');
  const result = Array.from(references.values(), item => Object.freeze({...item}));
  return Object.freeze({shadow: true, accepted: true, reason: 'SYNTHETIC_CONTEXT_ONLY',
    liveDispatch: false, liveMerge: false, references: Object.freeze(result)});
}
