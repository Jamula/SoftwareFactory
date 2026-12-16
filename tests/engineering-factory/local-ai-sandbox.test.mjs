import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {evaluateSyntheticWorkerControl as evaluate} from '../../.devcontainer/synthetic-worker-control.mjs';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const dev = JSON.parse(read('.devcontainer/devcontainer.json'));
const compose = parse(read('.devcontainer/compose.oci.yaml'));
const config = parse(read('.continue/config.yaml'));
const contract = JSON.parse(read('.devcontainer/worker-contract.json'));
const dockerfile = read('.devcontainer/Dockerfile');
const launcher = read('.devcontainer/local-ai.sh');

test('Dev Containers and Codespaces have no privileged or forwarded API surface', () => {
  assert.deepEqual(Object.keys(dev).sort(), [
    'name', 'build', 'remoteUser', 'containerUser', 'updateRemoteUserUID',
    'privileged', 'capAdd', 'runArgs', 'forwardPorts', 'portsAttributes',
    'otherPortsAttributes', 'containerEnv', 'mounts', 'customizations',
    'hostRequirements', 'shutdownAction'
  ].sort());
  assert.equal(dev.remoteUser, 'vscode');
  assert.equal(dev.containerUser, 'vscode');
  assert.equal(dev.privileged, false);
  assert.deepEqual(dev.capAdd, []);
  assert.deepEqual(dev.runArgs, ['--cap-drop=ALL', '--security-opt=no-new-privileges']);
  assert.deepEqual(dev.forwardPorts, []);
  assert.equal(dev.portsAttributes['11434'].onAutoForward, 'ignore');
  assert.deepEqual(dev.otherPortsAttributes, {onAutoForward: 'ignore'});
  assert.deepEqual(dev.mounts, [
    'source=softwarefactory-local-ai-models,target=/home/vscode/.ollama,type=volume'
  ]);
  assert.deepEqual(dev.build, {dockerfile: 'Dockerfile', context: '.'});
  assert.equal(dev.shutdownAction, 'stopContainer');
  const settings = dev.customizations.vscode.settings;
  assert.equal(settings['remote.autoForwardPorts'], false);
  assert.equal(settings['remote.restoreForwardedPorts'], false);
  assert.equal(settings['continue.telemetryEnabled'], false);
  assert.equal(settings['telemetry.telemetryLevel'], 'off');
  assert.deepEqual(settings['github.copilot.enable'], {'*': false});
  assert.deepEqual(dev.customizations.vscode.extensions, ['Continue.continue']);
});

test('all startup paths bind numeric loopback and disable cloud inference', () => {
  const env = {
    OLLAMA_HOST: '127.0.0.1:11434',
    OLLAMA_MODELS: '/home/vscode/.ollama/models',
    OLLAMA_NO_CLOUD: '1',
    OLLAMA_CONTEXT_LENGTH: '4096',
    OLLAMA_NUM_PARALLEL: '1',
    OLLAMA_MAX_LOADED_MODELS: '1',
    OLLAMA_KEEP_ALIVE: '2m'
  };
  assert.deepEqual(dev.containerEnv, env);
  assert.deepEqual(compose.services.sandbox.environment, env);
  for (const [key, value] of Object.entries(env)) {
    assert.ok(launcher.includes(`export ${key}=${value}`), key);
    assert.ok(dockerfile.includes(`${key}=${value}`), key);
  }
  assert.match(launcher, /set -eu/);
  assert.match(launcher, /serve\) exec ollama serve ;;/);
  assert.match(launcher, /pull\) exec ollama pull qwen2\.5-coder:1\.5b ;;/);
  assert.match(launcher, /chat\) exec ollama run qwen2\.5-coder:1\.5b ;;/);
  assert.match(launcher, /--noproxy '\*' http:\/\/127\.0\.0\.1:11434\/api\/tags/);
  assert.match(launcher, /exit 2/);
  assert.doesNotMatch(launcher, /eval|sudo|signin|0\.0\.0\.0|\$\{[A-Z_]+:-/);
});

test('Continue is a closed local-only model configuration, without hidden remote providers', () => {
  assert.deepEqual(Object.keys(config).sort(), [
    'name', 'version', 'schema', 'models', 'context', 'docs', 'mcpServers', 'data'
  ].sort());
  assert.equal(config.schema, 'v1');
  assert.equal(config.models.length, 1);
  assert.deepEqual(config.models[0], {
    name: 'Local CPU coder',
    provider: 'ollama',
    model: 'qwen2.5-coder:1.5b',
    apiBase: 'http://127.0.0.1:11434',
    requestOptions: {noProxy: ['127.0.0.1']},
    roles: ['chat', 'edit', 'apply', 'autocomplete'],
    capabilities: [],
    defaultCompletionOptions: {contextLength: 4096, maxTokens: 1024, temperature: 0},
    autocompleteOptions: {maxPromptTokens: 1024, debounceDelay: 500, onlyMyCode: true}
  });
  assert.deepEqual(config.context, [{provider: 'file'}, {provider: 'diff'}]);
  assert.deepEqual(config.docs, []);
  assert.deepEqual(config.mcpServers, []);
  assert.deepEqual(config.data, []);
});

test('OCI shell has bounded resources and named storage, not host mounts or a live daemon', () => {
  assert.deepEqual(Object.keys(compose).sort(), ['services', 'volumes']);
  assert.deepEqual(Object.keys(compose.services), ['sandbox']);
  assert.deepEqual(compose.services.sandbox, {
    build: {context: '.', dockerfile: 'Dockerfile'},
    user: '1001:1001',
    privileged: false,
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    network_mode: 'bridge',
    ports: [],
    restart: 'no',
    cpus: 2,
    mem_limit: '6g',
    pids_limit: 256,
    environment: dev.containerEnv,
    volumes: ['models:/home/vscode/.ollama', 'workspace:/workspaces'],
    command: ['sleep', 'infinity']
  });
  assert.deepEqual(compose.volumes, {models: {}, workspace: {}});
});

test('image retains pinned repository SDKs and never runs a root development session', () => {
  const sdk = JSON.parse(read('global.json')).sdk.version;
  assert.ok(dockerfile.includes(`FROM mcr.microsoft.com/dotnet/sdk:${sdk}\n`));
  assert.match(dockerfile, /FROM ollama\/ollama:0\.17\.6 AS ollama/);
  assert.match(dockerfile, /node-v26\.13\.1-linux-/);
  assert.match(dockerfile, /sha256sum --check CHECKSUM/);
  assert.match(dockerfile, /USER vscode\nWORKDIR \/workspaces\nCMD \["sleep", "infinity"\]/);
  assert.doesNotMatch(dockerfile, /\b(?:EXPOSE|VOLUME|ADD)\b|docker\.sock|sudo|ollama pull|curl.*\|\s*(?:sh|bash)/);
});

test('worker contract fails closed and cannot be mistaken for an enabled executor', () => {
  assert.deepEqual(contract, {
    schemaVersion: 1,
    mode: 'disabled', liveWrites: false, dispatch: false, merge: false,
    repositoryAllowlist: [],
    syntheticControl: {enabled: false, repositoryStop: true, leaseFencedShutdown: true, authoritative: false},
    maxConcurrentTasks: 1,
    modelEndpoint: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:1.5b',
    cloudFallback: false, maxIncrementalSpendUsd: 0,
    unknownCapacity: 'deny', unknownBudget: 'deny',
    missingCredential: 'deny', missingAuthorization: 'deny',
    identity: {
      kind: 'repository-scoped-github-app-installation',
      maxTokenLifetimeSeconds: 3600, sharedAdminToken: false, injectIntoTaskContainer: false
    },
    lease: {
      authority: 'external-durable-compare-and-swap', requireMonotonicFence: true,
      requireExactHead: true, requireUnexpiredLeaseBeforePublish: true, localDiskIsAuthority: false
    },
    execution: {
      poller: 'read-only-metadata', taskIsolation: 'disposable-rootless-container',
      taskNetwork: 'none', privileged: false, dockerSocket: false,
      credentialMounts: false, liveAdapterIncluded: false
    },
    startup: {
      local: 'explicit-devcontainer-open', codespaces: 'explicit-owner-create',
      oci: 'human-bootstrap-then-authorized-supervisor',
      alwaysOn: 'requires-separately-reviewed-supervisor'
    }
  });

  const initialState = repositoryId => ({
    repositoryId, stopped: false, lastGeneration: 0, activeLease: null, lastStoppedLease: null
  });
  const syntheticLease = (repositoryId = 'repo-a', owner = 'worker-a', generation = 1) =>
    ({repositoryId, owner, workId: 'work-a', generation, expiresAt: 200});
  const request = (overrides = {}) => ({
    enabled: true, allowlist: ['repo-a', 'repo-b'], identity: {repositoryId: 'repo-a', owner: 'worker-a'},
    state: initialState('repo-a'), action: 'admit', leases: [syntheticLease()], now: 100, ...overrides
  });

  test('synthetic admission is default disabled, repository scoped, and blocked by a stop', () => {
    assert.equal(evaluate(request({enabled: false})).reason, 'DISABLED');
    assert.equal(evaluate(request({allowlist: []})).reason, 'REPOSITORY_NOT_ALLOWED');
    assert.equal(evaluate(request({allowlist: ['repo-a', 'repo-a']})).reason, 'MALFORMED_INPUT');
    const stop = evaluate(request({action: 'stop', leases: []}));
    assert.equal(stop.reason, 'STOP_REQUESTED');
    assert.equal(evaluate(request({state: stop.state})).reason, 'REPOSITORY_STOPPED');
  });

  test('stop fences active work by repository, owner, generation and expiry and is idempotent', () => {
    const admissionLease = syntheticLease();
    const active = evaluate(request({leases: [admissionLease]})).state;
    const admissionCopy = evaluate(request({leases: [admissionLease]})).state;
    admissionCopy.activeLease.owner = 'changed';
    assert.equal(admissionLease.owner, 'worker-a');
    assert.equal(evaluate(request({leases: [syntheticLease('repo-b')]})).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(evaluate(request({state: active, leases: [syntheticLease('repo-a', 'worker-a', 2)]})).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(evaluate(request({state: active, action: 'shutdown'})).reason, 'STOP_NOT_REQUESTED');
    const stopped = evaluate(request({state: active, action: 'stop', leases: []})).state;
    const shutdown = overrides => evaluate(request({state: stopped, action: 'shutdown', ...overrides}));
    assert.equal(evaluate(request({identity: {repositoryId: 'repo-a', owner: 'worker-b'}})).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(shutdown({identity: {repositoryId: 'repo-a', owner: 'worker-b'}}).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(shutdown({leases: [{...syntheticLease(), workId: 'work-b'}]}).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(shutdown({leases: [{...syntheticLease(), expiresAt: 201}]}).reason, 'LEASE_FENCE_REJECTED');
    const otherOwner = {identity: {repositoryId: 'repo-a', owner: 'worker-b'}, leases: [syntheticLease('repo-a', 'worker-b')]};
    assert.equal(shutdown(otherOwner).reason, 'LEASE_FENCE_REJECTED');
    for (const bad of [
      [], [syntheticLease(), syntheticLease()], [syntheticLease('repo-b')],
      [syntheticLease('repo-a', 'worker-b')], [syntheticLease('repo-a', 'worker-a', 2)],
      [{...syntheticLease(), expiresAt: 100}], [{}]
    ]) assert.equal(shutdown({leases: bad}).ok, false);
    assert.equal(shutdown({identity: {repositoryId: 'repo-b', owner: 'worker-a'}}).reason, 'INVALID_STATE');
    const shutdownLease = syntheticLease();
    const receipt = shutdown({leases: [shutdownLease]});
    assert.equal(receipt.reason, 'STOPPED');
    assert.equal(receipt.state.activeLease, null);
    const replay = shutdown({state: receipt.state});
    assert.deepEqual(replay, receipt);
    replay.state.lastStoppedLease.owner = 'changed';
    assert.equal(receipt.state.lastStoppedLease.owner, 'worker-a');
    assert.equal(shutdown({state: receipt.state, now: 200}).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(shutdown({state: {...receipt.state, lastGeneration: 2}}).reason, 'INVALID_STATE');
    assert.equal(shutdown({state: receipt.state, ...otherOwner}).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(shutdown({state: receipt.state, leases: [{...syntheticLease(), workId: 'work-b'}]}).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(shutdown({state: receipt.state, leases: [{...syntheticLease(), expiresAt: 201}]}).reason, 'LEASE_FENCE_REJECTED');
    assert.equal(evaluate(request({state: {...receipt.state, stopped: false},
      leases: [syntheticLease('repo-a', 'worker-a', 2)]})).reason, 'INVALID_STATE');
    const laterLease = syntheticLease('repo-a', 'worker-a', 2);
    const mixedState = {...receipt.state, lastGeneration: 2, activeLease: laterLease};
    assert.deepEqual(shutdown({state: mixedState, leases: [laterLease]}),
      {ok: false, reason: 'INVALID_STATE', state: null});
    assert.deepEqual(evaluate(request({state: stopped, action: 'stop', leases: []})).state, stopped);
    const copiedStop = evaluate(request({state: active, action: 'stop', leases: []})).state;
    copiedStop.activeLease.owner = 'changed';
    assert.equal(active.activeLease.owner, 'worker-a');
    receipt.state.lastStoppedLease.owner = 'changed';
    assert.equal(shutdownLease.owner, 'worker-a');
    assert.equal(stopped.activeLease.owner, 'worker-a');
    assert.equal(active.activeLease.owner, 'worker-a');
  });

  test('synthetic peers remain isolated and stale generations cannot be readmitted', () => {
    const peer = request({identity: {repositoryId: 'repo-b', owner: 'worker-b'},
      state: initialState('repo-b'), leases: [syntheticLease('repo-b', 'worker-b')]});
    const peerActive = evaluate(peer);
    const stopA = evaluate(request({action: 'stop', leases: []}));
    assert.equal(stopA.state.stopped, true);
    assert.equal(peerActive.reason, 'ADMITTED');
    assert.equal(peerActive.state.stopped, false);
    assert.equal(evaluate(request({state: {...initialState('repo-a'), lastGeneration: 1}})).reason, 'LEASE_FENCE_REJECTED');
  });

  test('malformed snapshots, proxies, getters and inconsistent leases fail closed', () => {
    const getter = Object.defineProperty({...syntheticLease()}, 'owner',
      {enumerable: true, get() { throw Error('invoked'); }});
    const identityGetter = Object.defineProperty({repositoryId: 'repo-a', owner: 'worker-a'}, 'repositoryId',
      {enumerable: true, get() { throw Error('invoked'); }});
    assert.equal(evaluate(new Proxy(request(), {})).reason, 'MALFORMED_INPUT');
    assert.equal(evaluate(request({identity: new Proxy({repositoryId: 'repo-a', owner: 'worker-a'}, {})})).reason, 'MALFORMED_INPUT');
    assert.equal(evaluate(request({identity: identityGetter})).reason, 'MALFORMED_INPUT');
    assert.equal(evaluate(request({leases: [getter]})).reason, 'INVALID_LEASE_EVIDENCE');
    assert.equal(evaluate(request({leases: [new Proxy(syntheticLease(), {})]})).reason, 'INVALID_LEASE_EVIDENCE');
    for (const bad of [
      request({state: new Proxy(initialState('repo-a'), {})}),
      request({leases: new Proxy([syntheticLease()], {})}),
      request({state: {...initialState('repo-a'), activeLease: syntheticLease('repo-b')}}),
      request({state: {...initialState('repo-a'), lastGeneration: 2, activeLease: syntheticLease()}}),
      request({action: 'shutdown'}), request({action: 'stop', leases: [syntheticLease()]})
    ]) assert.equal(evaluate(bad).ok, false);
  });
});

test('enforces synthetic component coverage gate', () => {
  const env = {...process.env};
  delete env.NODE_V8_COVERAGE;
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    '--test', '--experimental-test-coverage',
    '--test-coverage-include=.devcontainer/synthetic-worker-control.mjs',
    '--test-coverage-lines=98', '--test-coverage-branches=95',
    '--test-name-pattern=worker contract fails',
    fileURLToPath(import.meta.url)
  ], {cwd: fileURLToPath(new URL('../..', import.meta.url)), env, encoding: 'utf8'});
  assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, /synthetic-worker-control\.mjs/);
});

test('documentation and portable skill preserve the disabled capability and hosted identity boundary', () => {
  const doc = read('docs/local-ai-sandbox.md');
  const skill = read('.github/skills/local-ai-sandbox/SKILL.md');
  assert.match(doc, /Codespace has its own GitHub/);
  assert.match(doc, /not a hard boundary/);
  assert.match(doc, /not\s+an authorization file or implemented dispatcher/);
  assert.match(doc, /supervisor, durable lease adapter, credential/);
  assert.match(doc, /provider-level \$0 overage hard stop/);
  assert.match(doc, /docker compose -p sf-local-ai/);
  assert.match(skill, /LIVE_ADAPTER_NOT_IMPLEMENTED/);
  assert.match(skill, /Never provision cloud resources yourself/);
  const ignore = read('.gitignore');
  assert.match(ignore, /^\.ollama\/$/m);
  assert.match(ignore, /^\*\.gguf$/m);
  assert.match(ignore, /^!\.continue\/config\.yaml$/m);
  assert.match(read('docs/local-development.md'), /\(local-ai-sandbox\.md\)/);
});
