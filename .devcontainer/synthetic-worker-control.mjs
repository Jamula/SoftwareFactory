import {types} from 'node:util';

const record = (value, keys) => value !== null && typeof value === 'object' &&
  !types.isProxy(value) && Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.enumerable === true &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const list = value => !types.isProxy(value) && Array.isArray(value) &&
  Object.getPrototypeOf(value) === Array.prototype && value.length <= 100 &&
  Reflect.ownKeys(value).length === value.length + 1 &&
  Array.from({length: value.length}, (_, i) =>
    Object.getOwnPropertyDescriptor(value, String(i))?.enumerable === true &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, String(i)), 'value')).every(Boolean);
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value > 0;
const lease = value => record(value, ['repositoryId', 'owner', 'workId', 'generation', 'expiresAt']) &&
  id(value.repositoryId) && id(value.owner) && id(value.workId) &&
  integer(value.generation) && integer(value.expiresAt);
const sameLease = (a, b) => a.repositoryId === b.repositoryId && a.owner === b.owner &&
  a.workId === b.workId && a.generation === b.generation && a.expiresAt === b.expiresAt;
const deny = reason => ({ok: false, reason, state: null});
const copyState = state => ({...state, activeLease: state.activeLease && {...state.activeLease},
  lastStoppedLease: state.lastStoppedLease && {...state.lastStoppedLease}});

// Caller-supplied synthetic snapshots are not an authorization or durable lease source.
export function evaluateSyntheticWorkerControl(input) {
  if (!record(input, ['enabled', 'allowlist', 'identity', 'state', 'action', 'leases', 'now']) ||
      typeof input.enabled !== 'boolean' || !list(input.allowlist) ||
      !input.allowlist.every(id) || new Set(input.allowlist).size !== input.allowlist.length ||
      !record(input.identity, ['repositoryId', 'owner']) || !id(input.identity.repositoryId) ||
      !id(input.identity.owner) || !integer(input.now) ||
      !['stop', 'admit', 'shutdown'].includes(input.action) || !list(input.leases)) return deny('MALFORMED_INPUT');
  if (!input.enabled) return deny('DISABLED');
  const {repositoryId, owner} = input.identity;
  if (!input.allowlist.includes(repositoryId)) return deny('REPOSITORY_NOT_ALLOWED');
  const state = input.state;
  if (!record(state, ['repositoryId', 'stopped', 'lastGeneration', 'activeLease', 'lastStoppedLease']) ||
      state.repositoryId !== repositoryId || typeof state.stopped !== 'boolean' ||
      !Number.isSafeInteger(state.lastGeneration) || state.lastGeneration < 0 ||
      (state.activeLease !== null && !lease(state.activeLease)) ||
      (state.lastStoppedLease !== null && !lease(state.lastStoppedLease)) ||
      (state.activeLease !== null && (state.activeLease.repositoryId !== repositoryId ||
        state.activeLease.generation !== state.lastGeneration)) ||
      (state.lastStoppedLease !== null && (state.lastStoppedLease.repositoryId !== repositoryId ||
        !state.stopped ||
        state.lastStoppedLease.generation > state.lastGeneration ||
        (state.activeLease === null && state.lastStoppedLease.generation !== state.lastGeneration))) ||
      (state.activeLease !== null && state.lastStoppedLease !== null &&
        state.activeLease.generation <= state.lastStoppedLease.generation)) return deny('INVALID_STATE');
  if (input.action === 'stop') {
    if (input.leases.length !== 0) return deny('INVALID_LEASE_EVIDENCE');
    return {ok: true, reason: 'STOP_REQUESTED', state: {...copyState(state), stopped: true}};
  }
  if (input.leases.length !== 1 || !lease(input.leases[0])) return deny('INVALID_LEASE_EVIDENCE');
  const candidate = input.leases[0];
  if (candidate.repositoryId !== repositoryId || candidate.owner !== owner ||
      candidate.expiresAt <= input.now) return deny('LEASE_FENCE_REJECTED');
  if (input.action === 'admit') {
    if (state.stopped) return deny('REPOSITORY_STOPPED');
    if (state.activeLease !== null || candidate.generation <= state.lastGeneration) return deny('LEASE_FENCE_REJECTED');
    return {ok: true, reason: 'ADMITTED', state: {...copyState(state), lastGeneration: candidate.generation, activeLease: {...candidate}}};
  }
  if (!state.stopped) return deny('STOP_NOT_REQUESTED');
  if (state.activeLease !== null && sameLease(state.activeLease, candidate)) {
    return {ok: true, reason: 'STOPPED', state: {...copyState(state), activeLease: null, lastStoppedLease: {...candidate}}};
  }
  if (state.activeLease === null && state.lastStoppedLease !== null && sameLease(state.lastStoppedLease, candidate)) {
    return {ok: true, reason: 'STOPPED', state: copyState(state)};
  }
  return deny('LEASE_FENCE_REJECTED');
}
