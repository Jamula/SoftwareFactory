import test from 'node:test';
import assert from 'node:assert/strict';
import {reconstructChiefOfStaff} from '../../tools/engineering-coordinator/chief-of-staff.mjs';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const kinds = ['priority', 'milestone', 'ownership', 'dependency', 'blocker',
  'decision', 'evidence', 'approval'];
const fixture = () => {
  const references = kinds.map((kind, index) => ({
    kind, id: index + 1, source: 'issue', sourceId: index + 11, digest
  }));
  return {
    repositoryId: 7, headSha: head, nowMs: 1000, maxAgeMs: 100,
    handoff: {schemaVersion: 1, repositoryId: 7, headSha: head, createdAtMs: 950, references},
    observations: references.map(item => ({
      ...item, repositoryId: 7, observedAtMs: 960, state: 'current'
    }))
  };
};
const reason = input => reconstructChiefOfStaff(input).reason;

test('reconstructs references after a synthetic serialized handoff without authorizing actions', () => {
  const input = fixture();
  const restored = JSON.parse(JSON.stringify(input));
  const result = reconstructChiefOfStaff(restored);
  assert.equal(result.reason, 'SYNTHETIC_CONTEXT_ONLY');
  assert.equal(result.accepted, true);
  assert.equal(result.shadow, true);
  assert.equal(result.liveDispatch, false);
  assert.equal(result.liveMerge, false);
  assert.deepEqual(result.references, input.handoff.references);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.references));
  assert.ok(result.references.every(Object.isFrozen));
  restored.handoff.references[0].id = 99;
  assert.equal(result.references[0].id, 1);
});

test('rejects malformed or unsafe context without executing getters or proxy traps', () => {
  let calls = 0;
  const accessor = fixture();
  Object.defineProperty(accessor, 'repositoryId', {enumerable: true, get() { calls++; return 7; }});
  const proxy = new Proxy(fixture(), {get() { calls++; throw Error('trap'); }});
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  for (const bad of [null, [], Object.create(null), accessor, proxy, revoked.proxy,
    {...fixture(), repositoryId: 0}, {...fixture(), headSha: 'bad'},
    {...fixture(), nowMs: -1}, {...fixture(), maxAgeMs: 0},
    {...fixture(), maxAgeMs: 86400001}, {...fixture(), extra: true}]) {
    assert.equal(reason(bad), 'INVALID_CONTEXT');
  }
  assert.equal(calls, 0);
});

test('rejects missing, malformed, stale, future, or cross-repository handoffs', () => {
  const input = fixture();
  const badArray = new Array(1);
  const badDescriptor = fixture();
  Object.defineProperty(badDescriptor.handoff, 'schemaVersion', {get() { throw Error('getter'); }});
  for (const handoff of [null, [], badDescriptor.handoff, {...input.handoff, schemaVersion: 2},
    {...input.handoff, repositoryId: 0}, {...input.handoff, headSha: 'bad'},
    {...input.handoff, createdAtMs: -1}, {...input.handoff, references: []},
    {...input.handoff, references: badArray}, {...input.handoff, references: Array(129).fill({})}]) {
    assert.equal(reason({...input, handoff}), 'INVALID_HANDOFF');
  }
  assert.equal(reason({...input, observations: null}), 'INVALID_HANDOFF');
  assert.equal(reason({...input, handoff: {...input.handoff, repositoryId: 8}}), 'REPOSITORY_MISMATCH');
  for (const change of [{headSha: 'c'.repeat(40)}, {createdAtMs: 899}, {createdAtMs: 1001}]) {
    assert.equal(reason({...input, handoff: {...input.handoff, ...change}}), 'STALE_HANDOFF');
  }
  assert.equal(reason({...input, handoff: {...input.handoff, createdAtMs: 900}}), 'SYNTHETIC_CONTEXT_ONLY');
});

test('rejects invalid and duplicate handoff references', () => {
  const input = fixture();
  const item = input.handoff.references[0];
  for (const bad of [null, new Proxy(item, {}), {...item, kind: 'unknown'},
    {...item, id: 0}, {...item, source: 'chat'}, {...item, sourceId: 0},
    {...item, digest: 'bad'}, {...item, extra: true}]) {
    assert.equal(reason({...input, handoff: {...input.handoff, references: [bad]}}), 'INVALID_REFERENCE');
  }
  assert.equal(reason({...input, handoff: {...input.handoff, references: [item, item]}}), 'DUPLICATE_REFERENCE');
});

test('fails closed on missing, conflicting, revoked, stale, duplicate and cross-repository observations', () => {
  const input = fixture();
  const item = input.observations[0];
  const replacing = change => ({...input, observations: [{...item, ...change}, ...input.observations.slice(1)]});
  assert.equal(reason({...input, observations: input.observations.slice(1)}), 'EVIDENCE_MISSING');
  assert.equal(reason({...input, observations: [item, item]}), 'DUPLICATE_OBSERVATION');
  assert.equal(reason(replacing({repositoryId: 8})), 'REPOSITORY_MISMATCH');
  assert.equal(reason(replacing({observedAtMs: 899})), 'STALE_OBSERVATION');
  assert.equal(reason(replacing({observedAtMs: 949})), 'STALE_OBSERVATION');
  assert.equal(reason(replacing({observedAtMs: 1001})), 'STALE_OBSERVATION');
  assert.equal(reason(replacing({observedAtMs: 950})), 'SYNTHETIC_CONTEXT_ONLY');
  assert.equal(reason(replacing({state: 'revoked'})), 'EVIDENCE_REVOKED');
  for (const change of [{kind: 'approval', id: 99}, {source: 'pull'},
    {sourceId: 42}, {digest: 'c'.repeat(64)}]) {
    assert.equal(reason(replacing(change)), 'EVIDENCE_CONFLICT');
  }
  for (const change of [{state: 'unknown'}, {repositoryId: 0}, {observedAtMs: -1}, {id: 0}]) {
    assert.equal(reason(replacing(change)), 'INVALID_OBSERVATION');
  }
});
