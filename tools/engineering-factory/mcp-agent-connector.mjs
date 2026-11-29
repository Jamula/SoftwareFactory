// Read-only, deterministic MCP server and multi-agent isolation connector (#136, #182, #197).
import { createHash } from 'node:crypto';
import { createServer as createNodeHttpServer } from 'node:http';
import { types } from 'node:util';
import { planLanes } from '../engineering-coordinator/planner.mjs';
import * as consumerOnboardingModule from './consumer-onboarding.mjs';
import { selectScopedGuidanceAndLessons } from './curated-lessons.mjs';
import { fetchFactoryBoardSnapshot, parseRateLimitHeaders } from './factory-board.mjs';
import { startLocalSdk, validateLocalOtlpEnvironment } from './local-otel-sdk.mjs';
import {
  SPECIALIST_ROLES,
  validateKnowledgeMap,
  validateProjectConfig
} from '../engineering-coordinator/project-config.mjs';
import {
  defaultSoftwareFactoryTestInventory,
  softwareFactoryCatalog
} from './contract-routing.mjs';
import { evaluate as evaluateCandidate } from './core.mjs';
import {
  DEFAULT_FACTORY_SCOPE,
  guardedSquashEvidence as evaluateProtectedSquash
} from './protected-squash.mjs';
import { telemetrySummary } from './telemetry.mjs';

export const CONNECTOR_PROTOCOL_VERSION = '1.0.0';
export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_SERVER_NAME = 'softwarefactory-mcp-connector';
export const MAX_MCP_REQUEST_BYTES = 65_536;
export const MAX_MCP_FRAMED_LINES = 100;
export const MCP_HTTP_ENDPOINT_PATH = '/mcp';
export const MCP_HEALTHZ_PATH = '/healthz';
export const DEFAULT_MCP_HTTP_HOST = '127.0.0.1';
export const DEFAULT_MCP_HTTP_PORT = 3847;
export const ALLOWED_MCP_BIND_HOSTS = Object.freeze(['127.0.0.1', '::1']);
export const ALLOWED_MCP_LOOPBACK_HOSTNAMES = Object.freeze(['127.0.0.1', '[::1]', 'localhost']);
export const SUPPORTED_MCP_TRANSPORTS = Object.freeze(['stdio', 'http']);

export const CROSS_MODEL_MODES = Object.freeze([
  'independent-review',
  'specialist-fallback'
]);

export const SUPPORTED_PROVIDER_FAMILIES = Object.freeze([
  'github-copilot',
  'openai-codex',
  'anthropic-claude'
]);

export const PROVIDER_ADAPTERS = Object.freeze({
  'github-copilot': Object.freeze([
    'copilot-cloud-agent',
    'microsoft-agents-ai-ichatclient',
    'microsoft-extensions-ai-ichatclient'
  ]),
  'openai-codex': Object.freeze([
    'openai-codex-action',
    'openai-agents-sdk',
    'microsoft-extensions-ai-ichatclient'
  ]),
  'anthropic-claude': Object.freeze([
    'claude-code-action',
    'claude-agent-sdk',
    'microsoft-extensions-ai-ichatclient'
  ])
});

export const CONNECTOR_ROLES = Object.freeze([
  'worker',
  'independent-reviewer',
  'specialist'
]);

export const FORBIDDEN_CONTROL_PLANE_PATHS = Object.freeze([
  '.github/workflows',
  '.github/rulesets',
  '.github/softwarefactory-policy.json',
  'config/policy',
  'tools/engineering-factory/core.mjs',
  'tools/engineering-factory/protected-squash.mjs',
  'tools/engineering-factory/coverage-evidence.mjs',
  'tools/engineering-factory/platform-merge-gates.mjs',
  'tools/engineering-factory/review-history.mjs',
  'tools/engineering-factory/review-batch.mjs',
  'tools/engineering-factory/budget.mjs',
  'tools/engineering-factory/mcp-agent-connector.mjs'
]);

const MCP_CONNECTOR_TEST_SUITE = 'tests/engineering-factory/mcp-agent-connector.test.mjs';

const READ_ONLY_TOOL_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false
});

const freezeDeep = value => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeDeep);
    Object.freeze(value);
  }
  return value;
};

export const MCP_CONNECTOR_TOOLS = Object.freeze([
  Object.freeze({
    name: 'get_repo_knowledge_map',
    description: 'Return authorized read-only repository lane ownership, coverage floors, and gate invariants.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['repositoryId']),
      properties: Object.freeze({
        repositoryId: Object.freeze({ type: 'integer', minimum: 1 }),
        repository: Object.freeze({ type: 'string', minLength: 3, maxLength: 160 }),
        revision: Object.freeze({ type: 'string', pattern: '^[0-9a-f]{40}$' }),
        nowMs: Object.freeze({ type: 'integer', minimum: 0 }),
        testInventory: Object.freeze({
          type: 'array',
          maxItems: 120,
          items: Object.freeze({ type: 'string', minLength: 1, maxLength: 240 })
        })
      })
    }),
    annotations: READ_ONLY_TOOL_ANNOTATIONS
  }),
  Object.freeze({
    name: 'evaluate_gate_status',
    description: 'Evaluate candidate or protected-squash eligibility in pure read-only external-gate mode.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['mode']),
      properties: Object.freeze({
        mode: Object.freeze({ type: 'string', enum: Object.freeze(['candidate', 'protected-squash']) }),
        policy: Object.freeze({ type: 'object' }),
        snapshot: Object.freeze({ type: 'object' }),
        intent: Object.freeze({ type: 'object' }),
        evidence: Object.freeze({ type: 'object' }),
        scope: Object.freeze({ type: 'object' })
      })
    }),
    annotations: READ_ONLY_TOOL_ANNOTATIONS
  }),
  Object.freeze({
    name: 'get_bounded_work_item_context',
    description: 'Validate W3C traceparent, enforce secret redaction/rejection, and return bounded lane scope.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['repositoryId', 'issueNumber', 'traceparent', 'summary', 'ownedPaths']),
      properties: Object.freeze({
        repositoryId: Object.freeze({ type: 'integer', minimum: 1 }),
        issueNumber: Object.freeze({ type: 'integer', minimum: 1 }),
        pullRequestNumber: Object.freeze({ type: 'integer', minimum: 1 }),
        traceparent: Object.freeze({
          type: 'string',
          pattern: '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$'
        }),
        summary: Object.freeze({ type: 'string', minLength: 1, maxLength: 2000 }),
        notes: Object.freeze({
          type: 'array',
          maxItems: 20,
          items: Object.freeze({ type: 'string', minLength: 1, maxLength: 500 })
        }),
        ownedPaths: Object.freeze({
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: Object.freeze({ type: 'string', minLength: 1, maxLength: 240 })
        }),
        additionalForbiddenPaths: Object.freeze({
          type: 'array',
          maxItems: 32,
          items: Object.freeze({ type: 'string', minLength: 1, maxLength: 240 })
        }),
        maxRepairIterations: Object.freeze({ type: 'integer', minimum: 1, maximum: 5 }),
        secretHandling: Object.freeze({ type: 'string', enum: Object.freeze(['reject', 'strip']) })
      })
    }),
    annotations: READ_ONLY_TOOL_ANNOTATIONS
  }),
  Object.freeze({
    name: 'validate_provider_isolation',
    description: 'Validate multi-agent provider isolation, zero external tracing, and zero unapproved spend.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze([
        'providerFamily',
        'adapter',
        'externalMergeAuthorityOnly',
        'allowDirectMergeOrPolicyWrite',
        'unapprovedSpendUsdCents'
      ]),
      properties: Object.freeze({
        providerFamily: Object.freeze({ type: 'string', enum: SUPPORTED_PROVIDER_FAMILIES }),
        adapter: Object.freeze({ type: 'string', minLength: 1, maxLength: 80 }),
        role: Object.freeze({ type: 'string', enum: CONNECTOR_ROLES }),
        externalMergeAuthorityOnly: Object.freeze({ type: 'boolean', const: true }),
        allowDirectMergeOrPolicyWrite: Object.freeze({ type: 'boolean', const: false }),
        unapprovedSpendUsdCents: Object.freeze({ type: 'integer', const: 0 }),
        includedQuotaVerified: Object.freeze({ type: 'boolean' }),
        oauthEntitlementVerified: Object.freeze({ type: 'boolean' }),
        overageHardStopUsdCents: Object.freeze({ type: 'integer' }),
        ownerAuthorized: Object.freeze({ type: 'boolean' }),
        authorizedSpendCapUsdCents: Object.freeze({ type: 'integer', minimum: 1 }),
        observedSpendUsdCents: Object.freeze({ type: 'integer', minimum: 0 }),
        externalTelemetryDisabled: Object.freeze({ type: 'boolean' }),
        trustedBaseConfigRestored: Object.freeze({ type: 'boolean' }),
        preToolUseOnFailure: Object.freeze({ type: 'string' }),
        env: Object.freeze({ type: 'object' }),
        headSha: Object.freeze({ type: 'string', pattern: '^[0-9a-f]{40}$' }),
        sessionCheckpoint: Object.freeze({
          type: 'object',
          required: Object.freeze(['sessionId', 'sha256', 'headSha', 'serializedState'])
        })
      })
    }),
    annotations: READ_ONLY_TOOL_ANNOTATIONS
  }),
  ...[
    ['plan_disjoint_lanes', 'Plan disjoint authorized lanes without dispatching.', ['repositoryId', 'tasks'], {
      repositoryId: { type: 'integer', minimum: 1 }, tasks: { type: 'array', maxItems: 250, items: { type: 'object' } },
      active: { type: 'array', maxItems: 32, items: { type: 'object' } }, policy: { type: 'object' }
    }],
    ['build_consumer_onboarding_plan', 'Build a read-only consumer onboarding plan and optional success evaluation.', ['repositoryId', 'discovery'], {
      repositoryId: { type: 'integer', minimum: 1 }, discovery: { type: 'object' }, success: { type: 'object' }
    }],
    ['select_scoped_guidance_and_lessons', 'Select authorized, scoped guidance and lessons.', [
      'repositoryId', 'repositorySlug', 'expectedHeadSha', 'nowMs', 'targetComponent',
      'specialistRole', 'changedPaths', 'guidanceEntries', 'curatedLessons'
    ], {
      repositoryId: { type: 'integer', minimum: 1 }, repositorySlug: { type: 'string' },
      expectedHeadSha: { type: 'string' }, nowMs: { type: 'integer', minimum: 0 },
      targetComponent: { type: 'string' }, specialistRole: { type: 'string' },
      changedPaths: { type: 'array', maxItems: 200, items: { type: 'string' } },
      guidanceEntries: { type: 'array', maxItems: 100, items: { type: 'object' } },
      curatedLessons: { type: 'array', maxItems: 200, items: { type: 'object' } }, issueNumber: { type: 'integer', minimum: 1 },
      policy: { type: 'object' }, checkpointEvidence: { type: 'object' }, externalKnowledgeStoreRequired: { type: 'boolean' }
    }],
    ['get_factory_board_snapshot', 'Read an authorized board using an injected read-only transport.', ['repositoryId'], {
      repositoryId: { type: 'integer', minimum: 1 }, repository: { type: 'string', maxLength: 160 }
    }]
  ].map(([name, description, required, properties]) => freezeDeep({
    name, description,
    inputSchema: { type: 'object', additionalProperties: false, required, properties },
    annotations: READ_ONLY_TOOL_ANNOTATIONS
  }))
]);

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COMPACT_SECRET_KEY_PATTERN = new RegExp(
  '(?:authorization|authheader|password|passwd|passphrase|secret|credentials?|' +
  '(?:api|private|access|secret|signing|encryption|client|service)key|' +
  'token)$'
);
const ALLOWED_CONFIG_KEYS = new Set([
  'providerFamily',
  'adapter',
  'role',
  'externalMergeAuthorityOnly',
  'allowDirectMergeOrPolicyWrite',
  'unapprovedSpendUsdCents',
  'includedQuotaVerified',
  'oauthEntitlementVerified',
  'overageHardStopUsdCents',
  'ownerAuthorized',
  'authorizedSpendCapUsdCents',
  'observedSpendUsdCents',
  'externalTelemetryDisabled',
  'trustedBaseConfigRestored',
  'preToolUseOnFailure',
  'env',
  'headSha',
  'sessionCheckpoint'
]);
const ALLOWED_CROSS_MODEL_KEYS = new Set([
  'mode',
  'authorProvider',
  'authorModelFamily',
  'authorIdentity',
  'authorConfig',
  'reviewerProvider',
  'reviewerModelFamily',
  'reviewerIdentity',
  'reviewerConfig',
  'headSha',
  'externalMergeGateAuthoritative',
  'rollbackToCopilotOnly',
  'rollbackReason',
  'verifiedCopilotBudget',
  'killSwitch',
  'stop'
]);
const SOLE_MERGE_EVALUATORS = Object.freeze([
  'tools/engineering-factory/core.mjs',
  'tools/engineering-factory/protected-squash.mjs'
]);
const ENVELOPE_KEYS = new Set(['jsonrpc', 'method', 'id', 'params']);
const ALLOWED_CONTEXT_KEYS = new Set(['authorizedRepositories', 'killSwitch', 'stop', 'nowMs']);
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_PARENT_ID = '0'.repeat(16);
const SECRET_TOKEN_PATTERN =
  /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9_]*|github_pat_[A-Za-z0-9_]*|sk-ant-[A-Za-z0-9_-]*|sk-[A-Za-z0-9_-]*|[Bb][Ee][Aa][Rr][Ee][Rr][ \t]+\S*)/g;

const ownData = (obj, key) => {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  return Boolean(desc && desc.enumerable && Object.hasOwn(desc, 'value'));
};

const isPlainObject = value => {
  if (value === null || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)) {
    return false;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return false;
  }
  const keys = Reflect.ownKeys(value);
  return keys.length <= 128 && keys.every(key =>
    typeof key === 'string' && !FORBIDDEN_OBJECT_KEYS.has(key) && ownData(value, key));
};

const isDenseArray = (value, max = 128) => {
  if (types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return false;
  }
  const len = value.length;
  if (len > max || Reflect.ownKeys(value).length !== len + 1) {
    return false;
  }
  for (let i = 0; i < len; i++) {
    if (!ownData(value, String(i))) {
      return false;
    }
  }
  return true;
};

const isDeepPlainValue = (value, budget = { remaining: 5000 }, depth = 0) => {
  if (--budget.remaining < 0 || depth > 12) {
    return false;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value !== 'object' || types.isProxy(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    return isDenseArray(value, 256) && value.every(item => isDeepPlainValue(item, budget, depth + 1));
  }
  return isPlainObject(value) && Object.keys(value).every(key => isDeepPlainValue(value[key], budget, depth + 1));
};

const hasAllowedKeys = (value, required, optional = []) => {
  if (!isPlainObject(value)) {
    return false;
  }
  const allowed = new Set([...required, ...optional]);
  const keys = Object.keys(value);
  return required.every(key => Object.hasOwn(value, key) && value[key] !== undefined) &&
    keys.every(key => allowed.has(key));
};

const isPositiveInt = value => Number.isSafeInteger(value) && value > 0;
const isNonNegativeInt = value => Number.isSafeInteger(value) && value >= 0;
const isSha40 = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const isSha256 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isSlug = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const isModelFamily = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
const isActorIdentity = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,127}$/.test(value);
const isSessionId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const isSafeText = (value, max) => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const isRepoName = value => typeof value === 'string' && value.length <= 160 &&
  /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) &&
  !value.split('/').some(part => part === '.' || part === '..');
const isBranchName = value => typeof value === 'string' && value.length > 0 && value.length <= 120 &&
  /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
  !value.includes('..') && !value.includes('//') && !value.endsWith('/');
const isRepoPath = value => typeof value === 'string' && value.length > 0 && value.length <= 240 &&
  !value.startsWith('/') && !value.endsWith('/') && !value.includes('\\') && !value.includes(':') &&
  /^[A-Za-z0-9._/-]+$/.test(value) &&
  !value.split('/').some(part => !part || part === '.' || part === '..');
const pathsOverlap = (left, right) =>
  left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
const arePathsDisjoint = paths => paths.every((entry, idx) =>
  paths.slice(idx + 1).every(other => !pathsOverlap(entry, other)));
const isUnique = values => new Set(values).size === values.length;

export function isValidTraceparent(value) {
  if (typeof value !== 'string' || !/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(value)) {
    return false;
  }
  const [, traceId, parentId] = value.split('-');
  return traceId !== ZERO_TRACE_ID && parentId !== ZERO_PARENT_ID;
}

const containsSecretToken = text => {
  SECRET_TOKEN_PATTERN.lastIndex = 0;
  return SECRET_TOKEN_PATTERN.test(text);
};

const stripSecretTokens = text => {
  SECRET_TOKEN_PATTERN.lastIndex = 0;
  let stripped = false;
  const sanitized = text.replace(SECRET_TOKEN_PATTERN, () => {
    stripped = true;
    return '[REDACTED]';
  });
  return { sanitized, stripped };
};

const isForbiddenSecretKeyName = key => {
  if (key === 'progressToken') {
    return false;
  }
  const compact = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  return COMPACT_SECRET_KEY_PATTERN.test(compact);
};

function inspectBoundedPlainTree(value, budget = { remaining: 5000 }, depth = 0) {
  if (--budget.remaining < 0 || depth > 12) {
    return { valid: false, hasSecret: false };
  }
  if (value === undefined || value === null || typeof value === 'boolean') {
    return { valid: true, hasSecret: false };
  }
  if (typeof value === 'string') {
    return {
      valid: true,
      hasSecret: value.length <= MAX_MCP_REQUEST_BYTES && containsSecretToken(value)
    };
  }
  if (typeof value === 'number') {
    return { valid: Number.isFinite(value), hasSecret: false };
  }
  if (typeof value !== 'object' || types.isProxy(value)) {
    return { valid: false, hasSecret: false };
  }
  let hasSecret = false;
  if (Array.isArray(value)) {
    if (!isDenseArray(value, 256)) {
      return { valid: false, hasSecret: false };
    }
    for (let i = 0; i < value.length; i++) {
      const child = inspectBoundedPlainTree(value[i], budget, depth + 1);
      if (!child.valid) {
        return { valid: false, hasSecret: false };
      }
      if (child.hasSecret) {
        hasSecret = true;
      }
    }
    return { valid: true, hasSecret };
  }
  if (!isPlainObject(value)) {
    return { valid: false, hasSecret: false };
  }
  for (const key of Object.keys(value)) {
    if (isForbiddenSecretKeyName(key)) {
      hasSecret = true;
    }
    const child = inspectBoundedPlainTree(value[key], budget, depth + 1);
    if (!child.valid) {
      return { valid: false, hasSecret: false };
    }
    if (child.hasSecret) {
      hasSecret = true;
    }
  }
  return { valid: true, hasSecret };
}

const isValidConnectorContext = context =>
  isPlainObject(context) &&
  Object.keys(context).every(key => ALLOWED_CONTEXT_KEYS.has(key)) &&
  (context.killSwitch === undefined || typeof context.killSwitch === 'boolean') &&
  (context.stop === undefined || typeof context.stop === 'boolean') &&
  (context.nowMs === undefined || isNonNegativeInt(context.nowMs)) &&
  isDeepPlainValue(context);

const isValidMcpMeta = meta => {
  if (meta === undefined) {
    return true;
  }
  if (!isPlainObject(meta) || Object.keys(meta).length > 32) {
    return false;
  }
  const tree = inspectBoundedPlainTree(meta);
  if (!tree.valid || tree.hasSecret) {
    return false;
  }
  if (meta.progressToken !== undefined &&
      !Number.isSafeInteger(meta.progressToken) &&
      !(typeof meta.progressToken === 'string' &&
        meta.progressToken.length > 0 &&
        meta.progressToken.length <= 128 &&
        !/[\u0000-\u001f\u007f]/.test(meta.progressToken))) {
    return false;
  }
  return true;
};

const configDenied = reason => Object.freeze({
  shadow: true,
  valid: false,
  liveDispatch: false,
  liveMerge: false,
  externalMergeAuthorityOnly: true,
  allowDirectMergeOrPolicyWrite: false,
  reason
});

function validateConnectorEnv(env) {
  if (!isPlainObject(env)) {
    return 'INVALID_CONNECTOR_ENV';
  }
  for (const key of Object.keys(env)) {
    const val = env[key];
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(key) || typeof val !== 'string' ||
        val.length > 256 || /[\u0000-\u001f\u007f]/.test(val)) {
      return 'INVALID_CONNECTOR_ENV';
    }
  }
  return null;
}

function validateSessionCheckpoint(checkpoint, expectedHeadSha) {
  if (!hasAllowedKeys(checkpoint, ['sessionId', 'sha256', 'headSha'], ['serializedState']) ||
      !isSessionId(checkpoint.sessionId) || !isSha256(checkpoint.sha256) || !isSha40(checkpoint.headSha)) {
    return 'INVALID_SESSION_CHECKPOINT';
  }
  if (expectedHeadSha === undefined || checkpoint.headSha !== expectedHeadSha) {
    return 'SESSION_CHECKPOINT_HEAD_MISMATCH';
  }
  if (checkpoint.serializedState === undefined) {
    return 'CHECKPOINT_STATE_MISSING';
  }
  if (typeof checkpoint.serializedState !== 'string' ||
      Buffer.byteLength(checkpoint.serializedState, 'utf8') > MAX_MCP_REQUEST_BYTES) {
    return 'INVALID_SESSION_CHECKPOINT';
  }
  const computedDigest = createHash('sha256').update(checkpoint.serializedState, 'utf8').digest('hex');
  if (computedDigest !== checkpoint.sha256) {
    return 'SESSION_CHECKPOINT_DIGEST_MISMATCH';
  }
  return null;
}

function validateExternalProviderBudget(config) {
  const hasCapFields = config.authorizedSpendCapUsdCents !== undefined ||
    config.observedSpendUsdCents !== undefined;
  if (hasCapFields) {
    if (!isPositiveInt(config.authorizedSpendCapUsdCents) ||
        !isNonNegativeInt(config.observedSpendUsdCents) ||
        (config.includedQuotaVerified !== undefined && typeof config.includedQuotaVerified !== 'boolean')) {
      return 'INVALID_AUTHORIZED_SPEND_CAP';
    }
    if (config.observedSpendUsdCents >= config.authorizedSpendCapUsdCents) {
      return 'AUTHORIZED_SPEND_CAP_EXHAUSTED';
    }
    return null;
  }
  if (config.includedQuotaVerified !== undefined && config.includedQuotaVerified !== true) {
    return 'INCLUDED_QUOTA_UNVERIFIED';
  }
  if (config.oauthEntitlementVerified === false) {
    return 'OAUTH_ENTITLEMENT_UNVERIFIED';
  }
  if (config.includedQuotaVerified !== true && config.oauthEntitlementVerified !== true) {
    return 'INCLUDED_QUOTA_UNVERIFIED';
  }
  return null;
}

export function validateMultiAgentConnectorConfig(config) {
  if (!isPlainObject(config)) {
    return configDenied('INVALID_CONNECTOR_CONFIG');
  }
  const tree = inspectBoundedPlainTree(config);
  if (!tree.valid) {
    return configDenied('INVALID_CONNECTOR_CONFIG');
  }
  if (tree.hasSecret) {
    return configDenied('SECRET_MATERIAL_REJECTED');
  }
  if (Object.keys(config).some(key => !ALLOWED_CONFIG_KEYS.has(key))) {
    return configDenied('INVALID_CONNECTOR_CONFIG');
  }
  if (!SUPPORTED_PROVIDER_FAMILIES.includes(config.providerFamily)) {
    return configDenied('UNSUPPORTED_PROVIDER_FAMILY');
  }
  if (!PROVIDER_ADAPTERS[config.providerFamily].includes(config.adapter)) {
    return configDenied('UNSUPPORTED_PROVIDER_ADAPTER');
  }
  if (config.externalMergeAuthorityOnly !== true) {
    return configDenied('EXTERNAL_MERGE_AUTHORITY_REQUIRED');
  }
  if (config.allowDirectMergeOrPolicyWrite !== false) {
    return configDenied('DIRECT_MERGE_OR_POLICY_WRITE_FORBIDDEN');
  }
  if (config.unapprovedSpendUsdCents !== 0) {
    return configDenied('UNAPPROVED_SPEND_FORBIDDEN');
  }
  if (config.oauthEntitlementVerified !== undefined && typeof config.oauthEntitlementVerified !== 'boolean') {
    return configDenied('INVALID_OAUTH_ENTITLEMENT');
  }
  const role = config.role === undefined ? 'worker' : config.role;
  if (!CONNECTOR_ROLES.includes(role)) {
    return configDenied('INVALID_CONNECTOR_ROLE');
  }
  if (config.headSha !== undefined && !isSha40(config.headSha)) {
    return configDenied('INVALID_CONNECTOR_CONFIG');
  }

  let sessionCheckpointVerified = false;
  if (config.providerFamily === 'github-copilot') {
    if (config.env !== undefined) {
      const envError = validateConnectorEnv(config.env);
      if (envError !== null) {
        return configDenied(envError);
      }
    }
    if (config.ownerAuthorized !== undefined && config.ownerAuthorized !== true) {
      return configDenied('OWNER_AUTHORIZATION_REQUIRED');
    }
    if (config.trustedBaseConfigRestored !== undefined && config.trustedBaseConfigRestored !== true) {
      return configDenied('UNTRUSTED_PROVIDER_CONFIG');
    }
    if (config.includedQuotaVerified !== true) {
      return configDenied('INCLUDED_QUOTA_UNVERIFIED');
    }
    if (config.oauthEntitlementVerified === false) {
      return configDenied('OAUTH_ENTITLEMENT_UNVERIFIED');
    }
    if (config.overageHardStopUsdCents !== 0) {
      return configDenied('OVERAGE_HARD_STOP_REQUIRED');
    }
    if (config.externalTelemetryDisabled !== undefined && config.externalTelemetryDisabled !== true) {
      return configDenied('EXTERNAL_TELEMETRY_NOT_DISABLED');
    }
    if (config.sessionCheckpoint !== undefined ||
        config.authorizedSpendCapUsdCents !== undefined ||
        config.observedSpendUsdCents !== undefined ||
        config.preToolUseOnFailure !== undefined) {
      return configDenied('INVALID_CONNECTOR_CONFIG');
    }
  } else if (config.providerFamily === 'openai-codex') {
    if (config.ownerAuthorized !== true) {
      return configDenied('OWNER_AUTHORIZATION_REQUIRED');
    }
    if (!isPlainObject(config.env) || config.env.OPENAI_AGENTS_DISABLE_TRACING !== '1') {
      return configDenied('EXTERNAL_TRACING_NOT_DISABLED');
    }
    const envError = validateConnectorEnv(config.env);
    if (envError !== null) {
      return configDenied(envError);
    }
    if (config.externalTelemetryDisabled !== true) {
      return configDenied('EXTERNAL_TELEMETRY_NOT_DISABLED');
    }
    if (config.trustedBaseConfigRestored !== true) {
      return configDenied('UNTRUSTED_PROVIDER_CONFIG');
    }
    if (config.overageHardStopUsdCents !== undefined && config.overageHardStopUsdCents !== 0) {
      return configDenied('OVERAGE_HARD_STOP_REQUIRED');
    }
    const budgetError = validateExternalProviderBudget(config);
    if (budgetError !== null) {
      return configDenied(budgetError);
    }
    if (config.sessionCheckpoint !== undefined || config.preToolUseOnFailure !== undefined) {
      return configDenied('INVALID_CONNECTOR_CONFIG');
    }
  } else {
    if (config.ownerAuthorized !== true) {
      return configDenied('OWNER_AUTHORIZATION_REQUIRED');
    }
    if (config.preToolUseOnFailure !== 'block') {
      return configDenied('PRE_TOOL_HOOK_NOT_FAIL_CLOSED');
    }
    if (config.env !== undefined) {
      const envError = validateConnectorEnv(config.env);
      if (envError !== null) {
        return configDenied(envError);
      }
    }
    if (config.externalTelemetryDisabled !== true) {
      return configDenied('EXTERNAL_TELEMETRY_NOT_DISABLED');
    }
    if (config.trustedBaseConfigRestored !== true) {
      return configDenied('UNTRUSTED_PROVIDER_CONFIG');
    }
    if (config.overageHardStopUsdCents !== undefined && config.overageHardStopUsdCents !== 0) {
      return configDenied('OVERAGE_HARD_STOP_REQUIRED');
    }
    const budgetError = validateExternalProviderBudget(config);
    if (budgetError !== null) {
      return configDenied(budgetError);
    }
    if (config.sessionCheckpoint !== undefined) {
      const checkpointError = validateSessionCheckpoint(config.sessionCheckpoint, config.headSha);
      if (checkpointError !== null) {
        return configDenied(checkpointError);
      }
      sessionCheckpointVerified = true;
    }
  }

  return Object.freeze({
    shadow: true,
    valid: true,
    liveDispatch: false,
    liveMerge: false,
    reason: 'PROVIDER_ISOLATION_VERIFIED',
    protocolVersion: CONNECTOR_PROTOCOL_VERSION,
    providerFamily: config.providerFamily,
    adapter: config.adapter,
    role,
    oauthEntitlementVerified: config.oauthEntitlementVerified === true,
    externalMergeAuthorityOnly: true,
    allowDirectMergeOrPolicyWrite: false,
    unapprovedSpendUsdCents: 0,
    telemetryExportAllowed: false,
    sessionCheckpointVerified
  });
}

function isVerifiedCopilotBudgetConfig(verifiedCopilotBudget) {
  if (!isPlainObject(verifiedCopilotBudget) ||
      (verifiedCopilotBudget.providerFamily !== undefined &&
       verifiedCopilotBudget.providerFamily !== 'github-copilot')) {
    return false;
  }
  const candidate = {
    ...verifiedCopilotBudget,
    providerFamily: 'github-copilot',
    adapter: verifiedCopilotBudget.adapter === undefined
      ? 'copilot-cloud-agent'
      : verifiedCopilotBudget.adapter,
    externalMergeAuthorityOnly: verifiedCopilotBudget.externalMergeAuthorityOnly === undefined
      ? true
      : verifiedCopilotBudget.externalMergeAuthorityOnly,
    allowDirectMergeOrPolicyWrite: verifiedCopilotBudget.allowDirectMergeOrPolicyWrite === undefined
      ? false
      : verifiedCopilotBudget.allowDirectMergeOrPolicyWrite
  };
  return validateMultiAgentConnectorConfig(candidate).valid;
}

export function createCopilotOnlyRollbackState(reason, verifiedCopilotBudget) {
  let normalizedReason = 'ROLLBACK_TO_COPILOT_ONLY';
  if (typeof reason === 'string' && reason.trim().length > 0 &&
      reason.trim().length <= 160 && !/[\u0000-\u001f\u007f]/.test(reason)) {
    normalizedReason = containsSecretToken(reason) ? 'REDACTED_ROLLBACK_REASON' : reason.trim();
  }
  const budgetVerified = isVerifiedCopilotBudgetConfig(verifiedCopilotBudget);

  const fallbackConfig = Object.freeze({
    providerFamily: 'github-copilot',
    adapter: 'copilot-cloud-agent',
    role: 'worker',
    includedQuotaVerified: budgetVerified,
    overageHardStopUsdCents: budgetVerified ? 0 : null,
    unapprovedSpendUsdCents: 0,
    externalMergeAuthorityOnly: true,
    allowDirectMergeOrPolicyWrite: false,
    externalTelemetryDisabled: true
  });
  return Object.freeze({
    shadow: true,
    rollbackActive: true,
    protocolVersion: CONNECTOR_PROTOCOL_VERSION,
    reason: normalizedReason,
    activeProviderFamily: 'github-copilot',
    preserveCopilotExecution: budgetVerified,
    budgetVerified,
    budgetRevalidationRequired: !budgetVerified,
    externalConnectorsEnabled: false,
    disabledProviders: Object.freeze(['openai-codex', 'anthropic-claude']),
    externalMergeAuthorityOnly: true,
    allowDirectMergeOrPolicyWrite: false,
    unapprovedSpendUsdCents: 0,
    fallbackConfig
  });
}

const isValidRpcId = id =>
  id === null ||
  Number.isSafeInteger(id) ||
  (typeof id === 'string' && id.length > 0 && id.length <= 128 &&
    !/[\u0000-\u001f\u007f]/.test(id) && !containsSecretToken(id));

const jsonRpcError = (id, code, message, reason) => Object.freeze({
  jsonrpc: '2.0',
  id,
  error: Object.freeze({
    code,
    message,
    data: Object.freeze({ reason })
  })
});

const jsonRpcResult = (id, result) => Object.freeze({
  jsonrpc: '2.0',
  id,
  result
});

const toolCallOutcome = (payload, isError) => {
  const frozenPayload = Object.freeze(payload);
  return Object.freeze({
    isError,
    content: Object.freeze([
      Object.freeze({
        type: 'text',
        text: JSON.stringify(frozenPayload)
      })
    ]),
    structuredContent: frozenPayload
  });
};

function parseAuthorizedRepositories(authorizedRepositories) {
  if (!isDenseArray(authorizedRepositories, 64) || authorizedRepositories.length === 0) {
    return { ok: false, reason: 'AUTHORIZATION_CONTEXT_INVALID' };
  }
  const byId = new Map();
  const byName = new Set();
  for (const item of authorizedRepositories) {
    if (!hasAllowedKeys(item, ['repositoryId', 'repository'], [
      'defaultBranch',
      'coverage',
      'revision',
      'projectConfig',
      'lanes',
      'trustedFiles'
    ]) || !isPositiveInt(item.repositoryId) || !isRepoName(item.repository)) {
      return { ok: false, reason: 'AUTHORIZATION_CONTEXT_INVALID' };
    }
    const lowerName = item.repository.toLowerCase();
    const isFactoryName = lowerName === 'jamula/softwarefactory';
    const isFactoryId = item.repositoryId === DEFAULT_FACTORY_SCOPE.repositoryId;
    if (isFactoryName !== isFactoryId) {
      return { ok: false, reason: 'REPOSITORY_IDENTITY_MISMATCH' };
    }
    if (byId.has(item.repositoryId) || byName.has(lowerName)) {
      return { ok: false, reason: 'AUTHORIZATION_CONTEXT_INVALID' };
    }
    const defaultBranch = item.defaultBranch === undefined ? 'main' : item.defaultBranch;
    if (!isBranchName(defaultBranch) || (item.revision !== undefined && !isSha40(item.revision))) {
      return { ok: false, reason: 'AUTHORIZATION_CONTEXT_INVALID' };
    }
    if (item.trustedFiles !== undefined &&
        (!isDenseArray(item.trustedFiles, 256) ||
         !item.trustedFiles.every(path => isRepoPath(path) && !path.endsWith('.lock.yml') &&
           !FORBIDDEN_CONTROL_PLANE_PATHS.some(blocked => pathsOverlap(path, blocked))) ||
         !isUnique(item.trustedFiles) || !arePathsDisjoint(item.trustedFiles))) {
      return { ok: false, reason: 'AUTHORIZATION_CONTEXT_INVALID' };
    }
    const minLine = isFactoryId ? 98 : 95;
    const minBranch = isFactoryId ? 95 : 90;
    let coverageThresholds = Object.freeze({ line: minLine, branch: minBranch });
    if (item.coverage !== undefined) {
      if (!hasAllowedKeys(item.coverage, ['line', 'branch']) ||
          typeof item.coverage.line !== 'number' || typeof item.coverage.branch !== 'number' ||
          item.coverage.line > 100 || item.coverage.branch > 100) {
        return { ok: false, reason: 'AUTHORIZATION_CONTEXT_INVALID' };
      }
      if (item.coverage.line < minLine || item.coverage.branch < minBranch) {
        return { ok: false, reason: 'COVERAGE_FLOOR_VIOLATION' };
      }
      coverageThresholds = Object.freeze({
        line: item.coverage.line,
        branch: item.coverage.branch
      });
    }
    byId.set(item.repositoryId, {
      repositoryId: item.repositoryId,
      repository: item.repository,
      defaultBranch,
      coverageThresholds,
      revision: item.revision,
      projectConfig: item.projectConfig,
      lanes: item.lanes,
      trustedFiles: item.trustedFiles
    });
    byName.add(lowerName);
  }
  return { ok: true, byId };
}

const validEnrolledLanes = lanes =>
  isDenseArray(lanes, 32) && lanes.length > 0 &&
  lanes.every(lane => hasAllowedKeys(lane, ['id', 'specialist', 'owners']) &&
    isSlug(lane.id) && SPECIALIST_ROLES.includes(lane.specialist) &&
    isDenseArray(lane.owners, 32) && lane.owners.length > 0 && lane.owners.every(isRepoPath)) &&
  isUnique(lanes.map(lane => lane.id)) && arePathsDisjoint(lanes.flatMap(lane => lane.owners));

const enrolledLanesMatchRoster = (enrolledLanes, rosterLanes) =>
  enrolledLanes.length === rosterLanes.length &&
  enrolledLanes.every(lane => {
    const match = rosterLanes.find(candidate => candidate.id === lane.id);
    return Boolean(match) &&
      (match.specialist === undefined || match.specialist === null ||
       !SPECIALIST_ROLES.includes(match.specialist) || match.specialist === lane.specialist) &&
      lane.owners.length === match.owners.length &&
      lane.owners.every(owner => match.owners.includes(owner));
  });

const factoryCatalogLanes = () => {
  const catalog = softwareFactoryCatalog('0'.repeat(40), [
    ...new Set([...defaultSoftwareFactoryTestInventory(), MCP_CONNECTOR_TEST_SUITE])
  ]);
  const laneMap = new Map();
  for (const comp of catalog.components) {
    if (!laneMap.has(comp.owner)) {
      laneMap.set(comp.owner, { id: comp.owner, specialist: comp.specialty, owners: [] });
    }
    laneMap.get(comp.owner).owners.push(comp.root);
  }
  return [...laneMap.values()];
};

export function validateMcpConnectorEnrollment(authorizedRepositories) {
  const context = { authorizedRepositories };
  if (!isValidConnectorContext(context)) return false;
  const tree = inspectBoundedPlainTree(authorizedRepositories);
  if (!tree.valid || tree.hasSecret) return false;
  const auth = parseAuthorizedRepositories(authorizedRepositories);
  if (!auth.ok) return false;
  return [...auth.byId.values()].every(entry =>
    (entry.lanes === undefined || validEnrolledLanes(entry.lanes)) &&
    (entry.repositoryId !== DEFAULT_FACTORY_SCOPE.repositoryId || entry.lanes === undefined ||
      enrolledLanesMatchRoster(entry.lanes, factoryCatalogLanes())) &&
    (entry.projectConfig === undefined ||
      (validateProjectConfig(entry.projectConfig) &&
       entry.projectConfig.project.repository === entry.repository &&
       entry.projectConfig.project.defaultBranch === entry.defaultBranch &&
       (entry.lanes === undefined || enrolledLanesMatchRoster(entry.lanes, entry.projectConfig.lanes)))));
}

function buildSanitizedKnowledgeMap(entry, revision, nowMs, requestedTestInventory) {
  if (entry.lanes !== undefined && !validEnrolledLanes(entry.lanes)) {
    return { ok: false, reason: 'INVALID_LANE_OWNERSHIP' };
  }
  if (entry.projectConfig !== undefined) {
    if (!validateProjectConfig(entry.projectConfig) ||
        entry.projectConfig.project.repository !== entry.repository ||
        entry.projectConfig.knowledgeMap === undefined) {
      return { ok: false, reason: 'INVALID_PROJECT_CONFIG' };
    }
    if (entry.projectConfig.project.defaultBranch !== entry.defaultBranch) {
      return { ok: false, reason: 'BRANCH_METADATA_CONFLICT' };
    }
    if (entry.lanes !== undefined && !enrolledLanesMatchRoster(entry.lanes, entry.projectConfig.lanes)) {
      return { ok: false, reason: 'LANE_ROSTER_CONFLICT' };
    }
    const check = validateKnowledgeMap(entry.projectConfig.knowledgeMap, {
      repository: entry.repository,
      revision,
      nowMs,
      lanes: entry.projectConfig.lanes
    });
    if (!check.valid) {
      return { ok: false, reason: check.reason };
    }
    const lanes = Object.freeze(entry.projectConfig.lanes.map(lane => Object.freeze({
      id: lane.id,
      specialist: lane.specialist === undefined ? null : lane.specialist,
      owners: Object.freeze([...lane.owners])
    })));
    const components = Object.freeze(entry.projectConfig.knowledgeMap.components.map(comp => Object.freeze({
      id: comp.id,
      lane: comp.lane,
      specialist: comp.specialist,
      owners: Object.freeze([...comp.owners]),
      interfaces: Object.freeze([...comp.interfaces]),
      decisions: Object.freeze([...comp.decisions]),
      tests: Object.freeze([...comp.tests]),
      dependsOn: Object.freeze([...comp.dependsOn])
    })));
    return { ok: true, lanes, components };
  }

  if (entry.repositoryId === DEFAULT_FACTORY_SCOPE.repositoryId) {
    let effectiveInventory;
    if (requestedTestInventory !== undefined) {
      if (!requestedTestInventory.includes(MCP_CONNECTOR_TEST_SUITE)) {
        return { ok: false, reason: 'TEST_INVENTORY_UNALIGNED' };
      }
      effectiveInventory = requestedTestInventory;
    } else {
      effectiveInventory = [...new Set([
        ...defaultSoftwareFactoryTestInventory(),
        MCP_CONNECTOR_TEST_SUITE
      ])];
    }
    const catalog = softwareFactoryCatalog(revision, effectiveInventory);
    if (catalog.state === 'blocked') {
      return { ok: false, reason: catalog.reason };
    }
    const laneMap = new Map();
    for (const comp of catalog.components) {
      if (!laneMap.has(comp.owner)) {
        laneMap.set(comp.owner, { id: comp.owner, specialist: comp.specialty, owners: [] });
      }
      laneMap.get(comp.owner).owners.push(comp.root);
    }
    const lanes = Object.freeze([...laneMap.values()].map(lane => Object.freeze({
      id: lane.id,
      specialist: lane.specialist,
      owners: Object.freeze(lane.owners)
    })));
    if (entry.lanes !== undefined && !enrolledLanesMatchRoster(entry.lanes, lanes)) {
      return { ok: false, reason: 'LANE_ROSTER_CONFLICT' };
    }
    const components = Object.freeze(catalog.components.map(comp => Object.freeze({
      id: comp.component,
      lane: comp.owner,
      specialist: comp.specialty,
      owners: Object.freeze([comp.root]),
      interfaces: Object.freeze([comp.interface]),
      decisions: Object.freeze([comp.decision]),
      tests: Object.freeze([...comp.tests]),
      dependsOn: Object.freeze([...comp.dependsOn])
    })));
    return { ok: true, lanes, components };
  }

  if (entry.lanes === undefined) {
    return { ok: false, reason: 'KNOWLEDGE_MAP_UNAVAILABLE' };
  }
  const lanes = Object.freeze(entry.lanes.map(lane => Object.freeze({
    id: lane.id,
    specialist: lane.specialist,
    owners: Object.freeze([...lane.owners])
  })));
  return { ok: true, lanes, components: Object.freeze([]) };
}

function handleGetRepoKnowledgeMap(args, context) {
  if (!hasAllowedKeys(args, ['repositoryId'], ['repository', 'revision', 'nowMs', 'testInventory']) ||
      !isPositiveInt(args.repositoryId) ||
      (args.repository !== undefined && !isRepoName(args.repository)) ||
      (args.revision !== undefined && !isSha40(args.revision)) ||
      (args.nowMs !== undefined && !isNonNegativeInt(args.nowMs)) ||
      (args.testInventory !== undefined &&
        (!isDenseArray(args.testInventory, 120) ||
         !args.testInventory.every(item => typeof item === 'string')))) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: 'INVALID_KNOWLEDGE_MAP_ARGUMENTS'
    }, true);
  }
  if (args.nowMs !== undefined && context.nowMs !== undefined && args.nowMs !== context.nowMs) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: 'CLOCK_MISMATCH'
    }, true);
  }
  const effectiveNowMs = context.nowMs !== undefined ? context.nowMs : args.nowMs;
  if (effectiveNowMs === undefined) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: 'FRESHNESS_TIMESTAMP_REQUIRED'
    }, true);
  }
  const auth = parseAuthorizedRepositories(context.authorizedRepositories);
  if (!auth.ok) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: auth.reason
    }, true);
  }
  const entry = auth.byId.get(args.repositoryId);
  if (!entry) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: 'UNAUTHORIZED_REPOSITORY'
    }, true);
  }
  if (args.repository !== undefined && args.repository !== entry.repository) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: 'CROSS_REPO_ACCESS_DENIED'
    }, true);
  }
  if (args.revision !== undefined && entry.revision !== undefined && args.revision !== entry.revision) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: 'STALE_KNOWLEDGE_REVISION'
    }, true);
  }
  const revision = args.revision === undefined ? entry.revision : args.revision;
  if (revision === undefined) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: 'REVISION_REQUIRED'
    }, true);
  }
  const mapped = buildSanitizedKnowledgeMap(entry, revision, effectiveNowMs, args.testInventory);
  if (!mapped.ok) {
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      authorized: false,
      reason: mapped.reason
    }, true);
  }
  return toolCallOutcome({
    shadow: true,
    readOnly: true,
    authorized: true,
    reason: 'KNOWLEDGE_MAP_VERIFIED',
    repositoryId: entry.repositoryId,
    repository: entry.repository,
    defaultBranch: entry.defaultBranch,
    revision,
    verifiedAtMs: effectiveNowMs,
    coverageThresholds: entry.coverageThresholds,
    lanes: mapped.lanes,
    components: mapped.components,
    architectureInvariants: Object.freeze({
      externalMergeAuthorityOnly: true,
      allowDirectMergeOrPolicyWrite: false,
      mergeEvaluators: SOLE_MERGE_EVALUATORS,
      mergeQueueRequired: true,
      unapprovedSpendUsdCents: 0,
      protectedControlPlanePaths: FORBIDDEN_CONTROL_PLANE_PATHS
    })
  }, false);
}

function policyMeetsCoverageFloor(policy, minLine, minBranch) {
  return isPlainObject(policy) &&
    hasAllowedKeys(policy.coverage, ['line', 'branch']) &&
    typeof policy.coverage.line === 'number' &&
    typeof policy.coverage.branch === 'number' &&
    policy.coverage.line >= minLine &&
    policy.coverage.branch >= minBranch;
}

function defaultCoverageFloor(repository) {
  const isFactory = typeof repository === 'string' &&
    repository.toLowerCase() === 'jamula/softwarefactory';
  return isFactory
    ? { line: 98, branch: 95 }
    : { line: 95, branch: 90 };
}

function handleEvaluateGateStatus(args, context) {
  const deniedGate = reason => toolCallOutcome({
    shadow: true,
    readOnly: true,
    state: 'blocked',
    eligible: false,
    reason,
    externalMergeAuthorityOnly: true,
    liveMerge: false,
    allowDirectMergeOrPolicyWrite: false
  }, true);

  let authById = null;
  if (context.authorizedRepositories !== undefined) {
    const auth = parseAuthorizedRepositories(context.authorizedRepositories);
    if (!auth.ok) {
      return deniedGate(auth.reason);
    }
    authById = auth.byId;
  }

  if (args.mode === 'candidate') {
    if (!hasAllowedKeys(args, ['mode', 'policy', 'snapshot']) ||
        !isPlainObject(args.policy) || !isPlainObject(args.snapshot)) {
      return deniedGate('INVALID_GATE_EVALUATION_ARGUMENTS');
    }
    let requiredFloor = defaultCoverageFloor(args.policy.repository);
    if (authById !== null) {
      const matched = typeof args.policy.repository === 'string'
        ? [...authById.values()].find(entry => entry.repository === args.policy.repository)
        : undefined;
      if (!matched) {
        return deniedGate('UNAUTHORIZED_REPOSITORY');
      }
      requiredFloor = matched.coverageThresholds;
    }
    if (!policyMeetsCoverageFloor(args.policy, requiredFloor.line, requiredFloor.branch)) {
      return deniedGate('COVERAGE_FLOOR_VIOLATION');
    }
    const decision = evaluateCandidate(args.policy, args.snapshot);
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      evaluator: 'core.evaluate',
      mode: 'candidate',
      state: decision.state,
      eligible: decision.state === 'eligible',
      reason: decision.reason,
      externalMergeAuthorityOnly: true,
      liveMerge: false,
      allowDirectMergeOrPolicyWrite: false
    }, false);
  }

  if (args.mode === 'protected-squash') {
    if (!hasAllowedKeys(args, ['mode', 'intent', 'evidence'], ['scope']) ||
        !isPlainObject(args.intent) || !isPlainObject(args.evidence) ||
        (args.scope !== undefined && !isPlainObject(args.scope))) {
      return deniedGate('INVALID_GATE_EVALUATION_ARGUMENTS');
    }
    const targetScope = args.scope === undefined ? DEFAULT_FACTORY_SCOPE : args.scope;
    let requiredFloor = defaultCoverageFloor(targetScope.repository);
    if (authById !== null) {
      const entry = authById.get(targetScope.repositoryId);
      if (!entry || entry.repository !== targetScope.repository) {
        return deniedGate('UNAUTHORIZED_REPOSITORY');
      }
      requiredFloor = entry.coverageThresholds;
    }
    if (!policyMeetsCoverageFloor(args.evidence.policy, requiredFloor.line, requiredFloor.branch)) {
      return deniedGate('COVERAGE_FLOOR_VIOLATION');
    }
    const decision = evaluateProtectedSquash(args.intent, args.evidence, targetScope);
    const eligible = decision.reason === 'SHADOW_SQUASH_ELIGIBLE';
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      evaluator: 'protected-squash.guardedSquashEvidence',
      mode: 'protected-squash',
      state: eligible ? 'eligible' : 'blocked',
      eligible,
      reason: decision.reason,
      dependentWorkAllowed: Boolean(decision.dependentWorkAllowed),
      externalMergeAuthorityOnly: true,
      liveMerge: false,
      allowDirectMergeOrPolicyWrite: false
    }, false);
  }

  return deniedGate('INVALID_GATE_EVALUATION_ARGUMENTS');
}

function handleGetBoundedWorkItemContext(args, context) {
  const deniedWorkItem = reason => toolCallOutcome({
    shadow: true,
    readOnly: true,
    reason,
    externalMergeAuthorityOnly: true,
    allowDirectMergeOrPolicyWrite: false
  }, true);

  if (!hasAllowedKeys(
    args,
    ['repositoryId', 'issueNumber', 'traceparent', 'summary', 'ownedPaths'],
    ['pullRequestNumber', 'notes', 'additionalForbiddenPaths', 'maxRepairIterations', 'secretHandling']
  ) ||
      !isPositiveInt(args.repositoryId) ||
      !isPositiveInt(args.issueNumber) ||
      (args.pullRequestNumber !== undefined && !isPositiveInt(args.pullRequestNumber)) ||
      !isSafeText(args.summary, 2000) ||
      !isDenseArray(args.ownedPaths, 32) || args.ownedPaths.length === 0 ||
      !args.ownedPaths.every(isRepoPath) || !arePathsDisjoint(args.ownedPaths)) {
    return deniedWorkItem('INVALID_WORK_ITEM_ARGUMENTS');
  }
  if (!isValidTraceparent(args.traceparent)) {
    return deniedWorkItem('INVALID_TRACEPARENT');
  }
  const maxRepairIterations = args.maxRepairIterations === undefined ? 2 : args.maxRepairIterations;
  if (!Number.isSafeInteger(maxRepairIterations) || maxRepairIterations < 1 || maxRepairIterations > 5) {
    return deniedWorkItem('INVALID_MAX_REPAIR_ITERATIONS');
  }
  const secretHandling = args.secretHandling === undefined ? 'reject' : args.secretHandling;
  if (secretHandling !== 'reject' && secretHandling !== 'strip') {
    return deniedWorkItem('INVALID_WORK_ITEM_ARGUMENTS');
  }
  const rawNotes = args.notes === undefined ? [] : args.notes;
  if (!isDenseArray(rawNotes, 20) || !rawNotes.every(note => isSafeText(note, 500))) {
    return deniedWorkItem('INVALID_WORK_ITEM_ARGUMENTS');
  }
  const extraForbidden = args.additionalForbiddenPaths === undefined ? [] : args.additionalForbiddenPaths;
  if (!isDenseArray(extraForbidden, 32) || !extraForbidden.every(isRepoPath)) {
    return deniedWorkItem('INVALID_WORK_ITEM_ARGUMENTS');
  }
  if (args.ownedPaths.some(containsSecretToken) || extraForbidden.some(containsSecretToken)) {
    return deniedWorkItem('SECRET_TOKEN_REJECTED');
  }

  if (context.authorizedRepositories !== undefined) {
    const auth = parseAuthorizedRepositories(context.authorizedRepositories);
    if (!auth.ok) {
      return deniedWorkItem(auth.reason);
    }
    if (!auth.byId.has(args.repositoryId)) {
      return deniedWorkItem('UNAUTHORIZED_REPOSITORY');
    }
  }

  const forbiddenSet = new Set([...FORBIDDEN_CONTROL_PLANE_PATHS, ...extraForbidden]);
  const forbiddenControlPlanePaths = Object.freeze([...forbiddenSet]);
  if (args.ownedPaths.some(owned =>
    owned.endsWith('.lock.yml') ||
    forbiddenControlPlanePaths.some(forbidden => pathsOverlap(owned, forbidden)))) {
    return deniedWorkItem('FORBIDDEN_CONTROL_PLANE_PATH');
  }

  if (secretHandling === 'reject') {
    if (containsSecretToken(args.summary) || rawNotes.some(containsSecretToken)) {
      return deniedWorkItem('SECRET_TOKEN_REJECTED');
    }
    return toolCallOutcome({
      shadow: true,
      readOnly: true,
      reason: 'WORK_ITEM_CONTEXT_BOUNDED',
      repositoryId: args.repositoryId,
      issueNumber: args.issueNumber,
      pullRequestNumber: args.pullRequestNumber === undefined ? null : args.pullRequestNumber,
      traceparent: args.traceparent,
      summary: args.summary.trim(),
      notes: Object.freeze(rawNotes.map(note => note.trim())),
      secretsStripped: false,
      ownedPaths: Object.freeze([...args.ownedPaths]),
      forbiddenControlPlanePaths,
      maxRepairIterations,
      externalMergeAuthorityOnly: true,
      allowDirectMergeOrPolicyWrite: false
    }, false);
  }

  const summaryRedacted = stripSecretTokens(args.summary.trim());
  let secretsStripped = summaryRedacted.stripped;
  const sanitizedNotes = rawNotes.map(note => {
    const redacted = stripSecretTokens(note.trim());
    if (redacted.stripped) {
      secretsStripped = true;
    }
    return redacted.sanitized;
  });

  return toolCallOutcome({
    shadow: true,
    readOnly: true,
    reason: 'WORK_ITEM_CONTEXT_BOUNDED',
    repositoryId: args.repositoryId,
    issueNumber: args.issueNumber,
    pullRequestNumber: args.pullRequestNumber === undefined ? null : args.pullRequestNumber,
    traceparent: args.traceparent,
    summary: summaryRedacted.sanitized,
    notes: Object.freeze(sanitizedNotes),
    secretsStripped,
    ownedPaths: Object.freeze([...args.ownedPaths]),
    forbiddenControlPlanePaths,
    maxRepairIterations,
    externalMergeAuthorityOnly: true,
    allowDirectMergeOrPolicyWrite: false
  }, false);
}

const { buildReadOnlyOnboardingPlan, evaluateConsumerOnboardingSuccess } = consumerOnboardingModule;

export function bindOnboardingSuccessToPlan(
  rawSuccess,
  plan,
  supportsDiscoveryPlan = Object.hasOwn(consumerOnboardingModule, 'ONBOARDING_LIFECYCLE_PHASES')
) {
  return supportsDiscoveryPlan && isPlainObject(rawSuccess) && isPlainObject(plan) && plan.valid === true
    ? { ...rawSuccess, discoveryPlan: plan }
    : rawSuccess;
}

export function hasOnboardingPlanSuccessMismatch(plan, discovery, rawSuccess) {
  if (!isPlainObject(plan) || plan.valid !== true || !isPlainObject(rawSuccess)) {
    return false;
  }
  const planSelected = isPlainObject(plan.optInSelection) &&
    isDenseArray(plan.optInSelection.selectedComponents, 16)
    ? plan.optInSelection.selectedComponents
    : isPlainObject(discovery) && isDenseArray(discovery.optInComponents, 16)
      ? discovery.optInComponents
      : [];
  const planDependabot = isPlainObject(plan.optInSelection) &&
    typeof plan.optInSelection.includeDependabot === 'boolean'
    ? plan.optInSelection.includeDependabot
    : isPlainObject(discovery) && discovery.includeDependabot === true;
  const successSelected = isDenseArray(rawSuccess.optInComponents, 16)
    ? rawSuccess.optInComponents
    : [];
  const successDependabot = rawSuccess.includeDependabot === true;
  const generatedCount = isPlainObject(rawSuccess.usability)
    ? rawSuccess.usability.generatedFileCount
    : undefined;
  return (
    (Array.isArray(plan.plannedFiles) &&
      typeof generatedCount === 'number' &&
      generatedCount !== plan.plannedFiles.length) ||
    planDependabot !== successDependabot ||
    planSelected.length !== successSelected.length ||
    planSelected.some((item, idx) => item !== successSelected[idx])
  );
}

const wrapperDenied = reason => toolCallOutcome({ shadow: true, readOnly: true, reason }, true);

function inspectAdditionalArguments(name, args) {
  const tree = inspectBoundedPlainTree(args);
  if (!tree.valid || !tree.hasSecret || name !== 'build_consumer_onboarding_plan' ||
      !isPlainObject(args.success)) return tree;
  const copy = structuredClone(args);
  const packages = [copy.success.onboardingPackage];
  if (isDenseArray(copy.success.rollbackProof?.cohortPackages, 256)) {
    packages.push(...copy.success.rollbackProof.cohortPackages);
  }
  for (const pkg of packages) {
    if (!isPlainObject(pkg) || !Object.hasOwn(pkg, 'credentials')) continue;
    if (Object.hasOwn(pkg, 'credentialMetadata')) return tree;
    const metadata = pkg.credentials;
    if (!hasAllowedKeys(metadata, [
      'credentialId', 'scope', 'allowedRepositories', 'sharedAdminToken', 'persistedInCheckout'
    ]) || metadata.sharedAdminToken !== false || metadata.persistedInCheckout !== false) return tree;
    if (!isPlainObject(pkg.workflowPin) || pkg.workflowPin.persistCredentials !== false) return tree;
    delete pkg.credentials;
    delete pkg.workflowPin.persistCredentials;
    pkg.credentialMetadata = {
      credentialId: metadata.credentialId, scope: metadata.scope,
      allowedRepositories: metadata.allowedRepositories
    };
  }
  return inspectBoundedPlainTree(copy);
}

function handleAdditionalTool(name, args, context) {
  const tree = inspectAdditionalArguments(name, args);
  if (!tree.valid || tree.hasSecret) return wrapperDenied('INVALID_OR_SECRET_ARGUMENTS');
  const auth = parseAuthorizedRepositories(context.authorizedRepositories);
  if (!auth.ok) return wrapperDenied(auth.reason);
  const entry = auth.byId.get(args.repositoryId);
  if (!entry) return wrapperDenied('UNAUTHORIZED_REPOSITORY');
  let result;
  if (name === 'plan_disjoint_lanes') {
    if (!hasAllowedKeys(args, ['repositoryId', 'tasks'], ['active', 'policy'])) return wrapperDenied('INVALID_PLAN_ARGUMENTS');
    if (entry.lanes !== undefined && !validEnrolledLanes(entry.lanes)) return wrapperDenied('INVALID_LANE_OWNERSHIP');
    let config = entry.projectConfig;
    if (config === undefined) {
      if (entry.repositoryId === DEFAULT_FACTORY_SCOPE.repositoryId) {
        const map = buildSanitizedKnowledgeMap(entry, '0'.repeat(40), 0);
        if (!map.ok) return wrapperDenied(map.reason);
        config = {
          schemaVersion: 1,
          project: { key: 'softwarefactory', repository: entry.repository, defaultBranch: entry.defaultBranch },
          execution: { enabled: false, mode: 'shadow', stop: false },
          limits: { maxConcurrentLanes: 1, leaseMs: 1000, maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
          adapters: { workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite' },
          lanes: map.lanes.map(lane => ({ id: lane.id, owners: [...lane.owners], prompt: 'docs/engineering-standards.md' }))
        };
      } else if (entry.lanes !== undefined) {
        config = {
          schemaVersion: 1,
          project: { key: 'enrolled-consumer', repository: entry.repository, defaultBranch: entry.defaultBranch },
          execution: { enabled: false, mode: 'shadow', stop: false },
          limits: { maxConcurrentLanes: Math.min(8, entry.lanes.length), leaseMs: 1000, maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
          adapters: { workTracker: 'mock', engineeringAgent: 'mock', state: 'sqlite' },
          lanes: entry.lanes.map(lane => ({ id: lane.id, specialist: lane.specialist, owners: [...lane.owners], prompt: 'docs/engineering-standards.md' }))
        };
      }
    }
    if (!validateProjectConfig(config) || config.project.repository !== entry.repository ||
        config.project.defaultBranch !== entry.defaultBranch) return wrapperDenied('INVALID_PROJECT_CONFIG');
    if (entry.lanes !== undefined && !enrolledLanesMatchRoster(entry.lanes, config.lanes)) {
      return wrapperDenied('LANE_ROSTER_CONFLICT');
    }
    if (args.policy !== undefined &&
        (!isPlainObject(args.policy) ||
         (args.policy.repository !== undefined && args.policy.repository !== entry.repository) ||
         (args.policy.defaultBranch !== undefined && args.policy.defaultBranch !== entry.defaultBranch) ||
         (args.policy.coverage !== undefined &&
          !policyMeetsCoverageFloor(args.policy, entry.coverageThresholds.line, entry.coverageThresholds.branch)))) {
      return wrapperDenied('INVALID_PLAN_POLICY');
    }
    const inventories = [args.tasks, args.active ?? []];
    if (inventories.some(items => !isDenseArray(items, 250) || items.some(item =>
      !isPlainObject(item) || !isDenseArray(item.paths, 256) || item.paths.length === 0 ||
      item.paths.some(path => typeof path !== 'string' || path.endsWith('.lock.yml') ||
        FORBIDDEN_CONTROL_PLANE_PATHS.some(blocked => pathsOverlap(path, blocked)))))) {
      return wrapperDenied('INVALID_OR_PROTECTED_PATH');
    }
    if (inventories.some(items => items.some(item => item.paths.some(path =>
      entry.trustedFiles === undefined || !entry.trustedFiles.includes(path))))) {
      return wrapperDenied('TRUSTED_FILE_INVENTORY_REQUIRED');
    }
    if (inventories.some(items => items.some(item => {
      if (typeof item.lane !== 'string') return true;
      const matchedLane = config.lanes.find(lane => lane.id === item.lane);
      return !matchedLane || item.paths.some(path =>
        !matchedLane.owners.some(owner => pathsOverlap(path, owner)));
    }))) {
      return wrapperDenied('UNENROLLED_LANE_WORK');
    }
    result = planLanes(config, args.tasks, args.active, args.policy);
    return toolCallOutcome(result, !['SHADOW_PLAN', 'NO_READY_WORK'].includes(result.reason));
  }
  if (name === 'build_consumer_onboarding_plan') {
    if (!hasAllowedKeys(args, ['repositoryId', 'discovery'], ['success']) ||
        !isPlainObject(args.discovery) || args.discovery.repositoryId !== entry.repositoryId ||
        args.discovery.repository !== entry.repository ||
        (args.success !== undefined &&
          (!isPlainObject(args.success) || Object.hasOwn(args.success, 'discoveryPlan')))) {
      return wrapperDenied('INVALID_ONBOARDING_ARGUMENTS');
    }
    const coverage = args.discovery.stricterCoverageThresholds;
    if (coverage !== undefined && (!hasAllowedKeys(coverage, ['line', 'branch']) ||
        coverage.line < entry.coverageThresholds.line || coverage.branch < entry.coverageThresholds.branch)) {
      return wrapperDenied('COVERAGE_FLOOR_VIOLATION');
    }
    const plan = buildReadOnlyOnboardingPlan(args.discovery);
    if (plan.valid && plan.policy.defaultBranch !== entry.defaultBranch) {
      return wrapperDenied('DEFAULT_BRANCH_MISMATCH');
    }
    if (plan.valid && (plan.localGates.minLineCoverage < entry.coverageThresholds.line ||
        plan.localGates.minBranchCoverage < entry.coverageThresholds.branch)) {
      return wrapperDenied('LOCAL_GATE_BELOW_ENROLLMENT');
    }
    const baseSuccess = args.success === undefined ? undefined : evaluateConsumerOnboardingSuccess(args.success);
    if (baseSuccess?.valid || baseSuccess?.shadowOnboarded === true) {
      const pkg = args.success.onboardingPackage;
      if (!plan.valid || pkg.repositoryId !== entry.repositoryId ||
          pkg.policy.repository !== entry.repository || pkg.policy.defaultBranch !== entry.defaultBranch ||
          pkg.stackProfile !== plan.stackProfile || pkg.policy.mergeMethod !== plan.policy.mergeMethod ||
          pkg.workflowPin.reviewedWorkflowSha !== plan.workflowPin.reviewedWorkflowSha ||
          pkg.workflowPin.reviewedCheckoutSha !== plan.workflowPin.reviewedCheckoutSha ||
          pkg.policy.creditLimit > plan.policy.creditLimit ||
          pkg.policy.riskClasses.some(risk => !plan.policy.riskClasses.includes(risk)) ||
          pkg.policy.reviewers.some(reviewer => !plan.policy.reviewers.some(
            authorized => authorized.toLowerCase() === reviewer.toLowerCase())) ||
          pkg.policy.owners.length !== plan.policy.owners.length ||
          pkg.policy.owners.some(owner => !plan.policy.owners.some(
            expected => expected.prefix === owner.prefix && expected.owner === owner.owner)) ||
          pkg.policy.coverage.line < Math.max(entry.coverageThresholds.line, plan.policy.coverage.line) ||
          pkg.policy.coverage.branch < Math.max(entry.coverageThresholds.branch, plan.policy.coverage.branch) ||
          pkg.localGates.minLineCoverage < Math.max(entry.coverageThresholds.line, plan.localGates.minLineCoverage) ||
          pkg.localGates.minBranchCoverage < Math.max(entry.coverageThresholds.branch, plan.localGates.minBranchCoverage) ||
          pkg.policy.maxActive > plan.policy.maxActive ||
          pkg.localGates.maxConcurrency > plan.localGates.maxConcurrency ||
          plan.localGates.requiredChecks.some(check => !pkg.localGates.requiredChecks.some(
            candidate => candidate.name === check.name && candidate.appId === check.appId))) {
        return wrapperDenied('ONBOARDING_IDENTITY_OR_GATE_MISMATCH');
      }
    }
    let success = baseSuccess;
    if (baseSuccess?.valid || baseSuccess?.shadowOnboarded === true) {
      const boundInput = bindOnboardingSuccessToPlan(args.success, plan);
      if (boundInput !== args.success) {
        success = evaluateConsumerOnboardingSuccess(boundInput);
      }
      if (hasOnboardingPlanSuccessMismatch(plan, args.discovery, args.success) ||
          success?.reason === 'PLAN_SUCCESS_SELECTION_MISMATCH') {
        const failedSuccess = success?.reason === 'PLAN_SUCCESS_SELECTION_MISMATCH'
          ? success
          : Object.freeze({
            ...success,
            valid: false,
            accepted: false,
            shadowOnboarded: false,
            reason: 'PLAN_SUCCESS_SELECTION_MISMATCH'
          });
        return toolCallOutcome(Object.freeze({
          shadow: true,
          readOnly: true,
          reason: 'PLAN_SUCCESS_SELECTION_MISMATCH',
          plan,
          success: failedSuccess
        }), true);
      }
    }
    result = success === undefined ? { plan } : { plan, success };
    return toolCallOutcome(result, !plan.valid || (success !== undefined && !success.valid));
  }
  if (name === 'select_scoped_guidance_and_lessons') {
    if (args.repositorySlug !== entry.repository) return wrapperDenied('CROSS_REPO_ACCESS_DENIED');
    if ((entry.revision !== undefined && args.expectedHeadSha !== entry.revision) ||
        (context.nowMs !== undefined && args.nowMs !== context.nowMs)) return wrapperDenied('STALE_CONTEXT');
    if (args.policy !== undefined && !isPlainObject(args.policy)) return wrapperDenied('INVALID_SELECTION_INPUT');
    const policy = { ...args.policy };
    if ((policy.minLineCoveragePct !== undefined && policy.minLineCoveragePct < entry.coverageThresholds.line) ||
        (policy.minBranchCoveragePct !== undefined && policy.minBranchCoveragePct < entry.coverageThresholds.branch)) {
      return wrapperDenied('COVERAGE_FLOOR_VIOLATION');
    }
    policy.minLineCoveragePct ??= entry.coverageThresholds.line;
    policy.minBranchCoveragePct ??= entry.coverageThresholds.branch;
    result = selectScopedGuidanceAndLessons({ ...args, policy });
    return toolCallOutcome(result, !result.valid);
  }
  if (!hasAllowedKeys(args, ['repositoryId'], ['repository']) ||
      (args.repository !== undefined && args.repository !== entry.repository)) {
    return wrapperDenied('INVALID_BOARD_ARGUMENTS');
  }
  return wrapperDenied('BOARD_TRANSPORT_REQUIRED');
}

export function handleMcpConnectorRequest(rawOrObject, context = {}) {
  let envelope;
  if (typeof rawOrObject === 'string') {
    const byteLength = Buffer.byteLength(rawOrObject, 'utf8');
    if (byteLength === 0) {
      return jsonRpcError(null, -32700, 'PARSE_ERROR', 'EMPTY_PAYLOAD');
    }
    if (byteLength > MAX_MCP_REQUEST_BYTES) {
      return jsonRpcError(null, -32600, 'INVALID_REQUEST', 'PAYLOAD_TOO_LARGE');
    }
    try {
      envelope = JSON.parse(rawOrObject);
    } catch {
      return jsonRpcError(null, -32700, 'PARSE_ERROR', 'MALFORMED_JSON');
    }
    if (!isPlainObject(envelope) || !isDeepPlainValue(envelope)) {
      return jsonRpcError(null, -32600, 'INVALID_REQUEST', 'INVALID_ENVELOPE');
    }
  } else {
    if (!isPlainObject(rawOrObject)) {
      return jsonRpcError(null, -32600, 'INVALID_REQUEST', 'INVALID_ENVELOPE');
    }
    const normalizedEnvelope = Object.hasOwn(rawOrObject, 'id') && rawOrObject.id === undefined
      ? Object.fromEntries(Object.entries(rawOrObject).filter(([key]) => key !== 'id'))
      : rawOrObject;
    if (!isDeepPlainValue(normalizedEnvelope)) {
      return jsonRpcError(null, -32600, 'INVALID_REQUEST', 'INVALID_ENVELOPE');
    }
    if (Buffer.byteLength(JSON.stringify(normalizedEnvelope), 'utf8') > MAX_MCP_REQUEST_BYTES) {
      return jsonRpcError(null, -32600, 'INVALID_REQUEST', 'PAYLOAD_TOO_LARGE');
    }
    envelope = normalizedEnvelope;
  }

  const hasId = Object.hasOwn(envelope, 'id');
  if (hasId && !isValidRpcId(envelope.id)) {
    return jsonRpcError(null, -32600, 'INVALID_REQUEST', 'INVALID_ID');
  }
  const responseId = hasId ? envelope.id : null;

  if (Object.keys(envelope).some(key => !ENVELOPE_KEYS.has(key)) ||
      envelope.jsonrpc !== '2.0' ||
      typeof envelope.method !== 'string' ||
      envelope.method.length === 0 ||
      envelope.method.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(envelope.method)) {
    return jsonRpcError(responseId, -32600, 'INVALID_REQUEST', 'INVALID_JSONRPC_ENVELOPE');
  }

  if (!hasId) {
    return null;
  }

  if (envelope.params !== undefined && !isPlainObject(envelope.params)) {
    return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'PARAMS_MUST_BE_OBJECT');
  }
  if (envelope.params !== undefined && !isValidMcpMeta(envelope.params._meta)) {
    return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'INVALID_MCP_META');
  }

  if (!isValidConnectorContext(context)) {
    return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'INVALID_CONNECTOR_CONTEXT');
  }

  if (envelope.method === 'initialize') {
    if (envelope.params !== undefined &&
        (!hasAllowedKeys(envelope.params, [], ['_meta', 'protocolVersion', 'capabilities', 'clientInfo']) ||
         (envelope.params.protocolVersion !== undefined &&
          (typeof envelope.params.protocolVersion !== 'string' ||
           envelope.params.protocolVersion.length === 0 ||
           envelope.params.protocolVersion.length > 32)))) {
      return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'INVALID_INITIALIZE_PARAMS');
    }
    return jsonRpcResult(responseId, Object.freeze({
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: Object.freeze({
        tools: Object.freeze({ listChanged: false })
      }),
      serverInfo: Object.freeze({
        name: MCP_SERVER_NAME,
        version: CONNECTOR_PROTOCOL_VERSION
      })
    }));
  }

  if (envelope.method === 'ping') {
    if (envelope.params !== undefined && !hasAllowedKeys(envelope.params, [], ['_meta'])) {
      return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'INVALID_PING_PARAMS');
    }
    return jsonRpcResult(responseId, Object.freeze({}));
  }

  if (envelope.method === 'tools/list') {
    if (envelope.params !== undefined &&
        (!hasAllowedKeys(envelope.params, [], ['_meta', 'cursor']) ||
         (envelope.params.cursor !== undefined &&
          (typeof envelope.params.cursor !== 'string' || envelope.params.cursor.length > 256)))) {
      return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'INVALID_TOOLS_LIST_PARAMS');
    }
    return jsonRpcResult(responseId, Object.freeze({
      tools: MCP_CONNECTOR_TOOLS
    }));
  }

  if (envelope.method === 'tools/call') {
    if (context.killSwitch === true || context.stop === true) {
      return jsonRpcResult(responseId, toolCallOutcome({
        shadow: true,
        readOnly: true,
        reason: 'CONNECTOR_STOPPED',
        externalMergeAuthorityOnly: true,
        liveMerge: false,
        allowDirectMergeOrPolicyWrite: false
      }, true));
    }
    if (!hasAllowedKeys(envelope.params, ['name'], ['arguments', '_meta']) ||
        typeof envelope.params.name !== 'string' ||
        (envelope.params.arguments !== undefined && !isPlainObject(envelope.params.arguments))) {
      return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'INVALID_TOOL_CALL_PARAMS');
    }
    const toolArgs = envelope.params.arguments === undefined ? {} : envelope.params.arguments;
    if (envelope.params.name === 'get_repo_knowledge_map') {
      return jsonRpcResult(responseId, handleGetRepoKnowledgeMap(toolArgs, context));
    }
    if (envelope.params.name === 'evaluate_gate_status') {
      return jsonRpcResult(responseId, handleEvaluateGateStatus(toolArgs, context));
    }
    if (envelope.params.name === 'get_bounded_work_item_context') {
      return jsonRpcResult(responseId, handleGetBoundedWorkItemContext(toolArgs, context));
    }
    if (envelope.params.name === 'validate_provider_isolation') {
      const outcome = validateMultiAgentConnectorConfig(toolArgs);
      return jsonRpcResult(responseId, toolCallOutcome(outcome, !outcome.valid));
    }
    if (['plan_disjoint_lanes', 'build_consumer_onboarding_plan',
      'select_scoped_guidance_and_lessons', 'get_factory_board_snapshot'].includes(envelope.params.name)) {
      return jsonRpcResult(responseId, handleAdditionalTool(envelope.params.name, toolArgs, context));
    }
    return jsonRpcError(responseId, -32602, 'INVALID_PARAMS', 'UNKNOWN_TOOL');
  }

  return jsonRpcError(responseId, -32601, 'METHOD_NOT_FOUND', 'UNSUPPORTED_READ_ONLY_METHOD');
}

const serializeMcpStdioFrame = response =>
  JSON.stringify(response)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

const serializeMcpContentLengthFrame = response => {
  const body = serializeMcpStdioFrame(response);
  return `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`;
};

const STDIO_HEADER_PREFIXES = Object.freeze(['content-length:', 'content-type:']);
const MAX_STDIO_HEADER_PREFIX_LEN = 15;
const CRLF_CRLF = Buffer.from('\r\n\r\n');
const MAX_STDIO_HEADER_BYTES = 256;
const BOARD_QUEUES_BY_MAP = new WeakMap();
const BOARD_RATE_LIMITS_BY_TRANSPORT = new WeakMap();

function resolveBoardRateLimitsMap(explicitMap, transport, validTransport) {
  if (explicitMap !== undefined) return explicitMap;
  if (!validTransport) return new Map();
  let cached = BOARD_RATE_LIMITS_BY_TRANSPORT.get(transport);
  if (cached === undefined) {
    cached = new Map();
    BOARD_RATE_LIMITS_BY_TRANSPORT.set(transport, cached);
  }
  return cached;
}

const matchesPrefixIgnoreCase = (buf, prefix) => {
  const limit = Math.min(buf.length, prefix.length);
  for (let i = 0; i < limit; i++) {
    const code = buf[i] >= 65 && buf[i] <= 90 ? buf[i] + 32 : buf[i];
    if (code !== prefix.charCodeAt(i)) return false;
  }
  return true;
};

const matchesStdioHeaderPrefix = buf =>
  STDIO_HEADER_PREFIXES.some(prefix => matchesPrefixIgnoreCase(buf, prefix));

const hasCompleteStdioHeaderPrefix = buf =>
  STDIO_HEADER_PREFIXES.some(prefix => buf.length >= prefix.length && matchesPrefixIgnoreCase(buf, prefix));

function parseStdioHeaderLength(headerBuf) {
  const lines = headerBuf.toString('latin1').split('\r\n');
  let length = null;
  for (const line of lines) {
    const match = /^([A-Za-z0-9-]+):[ \t]*([\x20-\x7e]+)$/.exec(line);
    if (!match) return { ok: false, code: -32700, message: 'PARSE_ERROR', reason: 'MALFORMED_JSON' };
    const name = match[1].toLowerCase();
    if (name === 'content-length') {
      if (length !== null || !/^\d+$/.test(match[2])) {
        return { ok: false, code: -32700, message: 'PARSE_ERROR', reason: 'MALFORMED_JSON' };
      }
      length = Number(match[2]);
    } else if (name !== 'content-type') {
      return { ok: false, code: -32700, message: 'PARSE_ERROR', reason: 'MALFORMED_JSON' };
    }
  }
  if (!Number.isSafeInteger(length)) {
    return { ok: false, code: -32700, message: 'PARSE_ERROR', reason: 'MALFORMED_JSON' };
  }
  if (length > MAX_MCP_REQUEST_BYTES) {
    return { ok: false, code: -32600, message: 'INVALID_REQUEST', reason: 'PAYLOAD_TOO_LARGE' };
  }
  return { ok: true, length };
}

function extractContextAndBoardTransport(context, defaultAuthorized = false) {
  let transport;
  let requestContext = context;
  if (isPlainObject(context) && Object.hasOwn(context, 'boardTransport')) {
    transport = context.boardTransport;
    requestContext = Object.fromEntries(Object.entries(context).filter(([key]) => key !== 'boardTransport'));
  }
  if (defaultAuthorized && isPlainObject(requestContext) && requestContext.authorizedRepositories === undefined) {
    requestContext = {
      ...requestContext,
      authorizedRepositories: [{
        repositoryId: DEFAULT_FACTORY_SCOPE.repositoryId,
        repository: DEFAULT_FACTORY_SCOPE.repository
      }]
    };
  }
  const validTransport = isPlainObject(transport) &&
    hasAllowedKeys(transport, ['request']) && typeof transport.request === 'function';
  return { requestContext, transport, validTransport };
}

async function evaluateMcpTextFrame(text, {
  requestContext,
  transport,
  validTransport,
  boardRateLimits,
  raceWithDisconnect = promise => promise,
  getDisconnectError = () => null
}) {
  let response = handleMcpConnectorRequest(text, requestContext);
  if (validTransport && response?.result?.structuredContent?.reason === 'BOARD_TRANSPORT_REQUIRED') {
    const envelope = JSON.parse(text);
    const entry = parseAuthorizedRepositories(requestContext.authorizedRepositories)
      .byId.get(envelope.params.arguments.repositoryId);
    let rateLimitState = boardRateLimits.get(entry.repositoryId);
    if (!isPlainObject(rateLimitState)) {
      rateLimitState = {};
      boardRateLimits.set(entry.repositoryId, rateLimitState);
    }
    let repoQueues = BOARD_QUEUES_BY_MAP.get(boardRateLimits);
    if (repoQueues === undefined) {
      repoQueues = new Map();
      BOARD_QUEUES_BY_MAP.set(boardRateLimits, repoQueues);
    }
    const priorRead = repoQueues.get(entry.repositoryId) ?? Promise.resolve();
    const runSerializedRead = async () => {
      const preDisconnect = getDisconnectError();
      if (preDisconnect !== null) throw preDisconnect;
      const callState = {
        blockedUntilMs: Number.isFinite(rateLimitState.blockedUntilMs) ? rateLimitState.blockedUntilMs : 0,
        nextPollAtMs: Number.isFinite(rateLimitState.nextPollAtMs) ? rateLimitState.nextPollAtMs : 0
      };
      const mergeCallState = () => {
        if (Number.isFinite(callState.blockedUntilMs)) {
          rateLimitState.blockedUntilMs = Math.max(rateLimitState.blockedUntilMs ?? 0, callState.blockedUntilMs);
        }
        if (Number.isFinite(callState.nextPollAtMs)) {
          rateLimitState.nextPollAtMs = Math.max(rateLimitState.nextPollAtMs ?? 0, callState.nextPollAtMs);
        }
      };
      const controller = new AbortController();
      let timer;
      let active = true;
      try {
        const boardPromise = fetchFactoryBoardSnapshot({
          repo: entry.repository,
          rateLimitState: callState,
          execGh: async () => { throw new Error('DISABLED'); },
          request: async (url, options) => {
            if (!active) throw new Error('BOARD_READ_EXPIRED');
            const signal = AbortSignal.any([options?.signal, controller.signal].filter(Boolean));
            const res = await transport.request(url, { ...options, signal });
            const nowMs = Date.now();
            const rl = parseRateLimitHeaders(res?.headers, nowMs);
            const isRateLimited = res?.status === 429 ||
              (res?.status === 403 && (rl.remaining === 0 || rl.retryAfterMs !== null)) ||
              rl.remaining === 0;
            if (isRateLimited || rl.retryAfterMs !== null) {
              const deadline = Math.max(rl.retryAfterMs ?? 0, rl.resetAtMs ?? 0) || (nowMs + 60_000);
              callState.blockedUntilMs = Math.max(callState.blockedUntilMs, deadline);
              callState.nextPollAtMs = Math.max(callState.nextPollAtMs, deadline);
              mergeCallState();
            }
            return res;
          }
        }).finally(mergeCallState);
        const snapshot = await raceWithDisconnect(Promise.race([
          boardPromise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('BOARD_READ_TIMEOUT')), 5000);
          })
        ]));
        const inspected = inspectBoundedPlainTree(snapshot);
        return snapshot.ok !== true
          ? jsonRpcResult(envelope.id, wrapperDenied('BOARD_READ_FAILED'))
          : inspected.valid && !inspected.hasSecret &&
            Buffer.byteLength(JSON.stringify(snapshot)) <= MAX_MCP_REQUEST_BYTES
            ? jsonRpcResult(envelope.id, toolCallOutcome(snapshot, false))
            : jsonRpcResult(envelope.id, wrapperDenied('BOARD_RESULT_UNSAFE'));
      } catch {
        const disconnectError = getDisconnectError();
        if (disconnectError !== null) throw disconnectError;
        return jsonRpcResult(envelope.id, wrapperDenied('BOARD_READ_FAILED'));
      } finally {
        mergeCallState();
        active = false;
        controller.abort();
        clearTimeout(timer);
      }
    };
    const currentRead = priorRead.then(runSerializedRead, runSerializedRead);
    repoQueues.set(entry.repositoryId, currentRead.then(() => {}, () => {}));
    response = await raceWithDisconnect(currentRead);
  }
  return response;
}

const framedBatchDenied = reason => Object.freeze({
  shadow: true,
  valid: false,
  readOnly: true,
  protocolVersion: CONNECTOR_PROTOCOL_VERSION,
  mcpProtocolVersion: MCP_PROTOCOL_VERSION,
  reason,
  lineCount: 0,
  notificationCount: 0,
  errorCount: 0,
  responses: Object.freeze([]),
  framedOutput: ''
});

function extractFramedLines(lines) {
  if (typeof lines === 'string') {
    if (lines.length === 0) {
      return { ok: false, reason: 'EMPTY_FRAMED_BATCH' };
    }
    const extracted = [];
    let cursor = 0;
    while (cursor < lines.length) {
      if (extracted.length >= MAX_MCP_FRAMED_LINES) {
        return { ok: false, reason: 'FRAMED_BATCH_LIMIT_EXCEEDED' };
      }
      const nl = lines.indexOf('\n', cursor);
      const rawEnd = nl === -1 ? lines.length : nl;
      const lineEnd = nl !== -1 && nl > cursor && lines.charCodeAt(nl - 1) === 13
        ? nl - 1
        : rawEnd;
      const currentFrame = lines.slice(cursor, lineEnd);
      if (currentFrame.includes('\r')) {
        return { ok: false, reason: 'EMBEDDED_NEWLINE_IN_FRAME' };
      }
      extracted.push(currentFrame.length > MAX_MCP_REQUEST_BYTES
        ? 'x'.repeat(MAX_MCP_REQUEST_BYTES + 1)
        : currentFrame);
      if (nl === -1) {
        break;
      }
      cursor = nl + 1;
    }
    return { ok: true, frameLines: extracted };
  }
  if (types.isProxy(lines) || !Array.isArray(lines) ||
      Object.getPrototypeOf(lines) !== Array.prototype ||
      Reflect.ownKeys(lines).length !== lines.length + 1) {
    return { ok: false, reason: 'INVALID_FRAMED_BATCH' };
  }
  if (lines.length === 0) {
    return { ok: false, reason: 'EMPTY_FRAMED_BATCH' };
  }
  if (lines.length > MAX_MCP_FRAMED_LINES) {
    return { ok: false, reason: 'FRAMED_BATCH_LIMIT_EXCEEDED' };
  }
  for (let i = 0; i < lines.length; i++) {
    if (!ownData(lines, String(i)) || typeof lines[i] !== 'string') {
      return { ok: false, reason: 'INVALID_FRAMED_BATCH' };
    }
    if (lines[i].includes('\n') || lines[i].includes('\r')) {
      return { ok: false, reason: 'EMBEDDED_NEWLINE_IN_FRAME' };
    }
  }
  return { ok: true, frameLines: lines };
}

export function processMcpFramedMessages(lines, context = {}) {
  if (!isValidConnectorContext(context)) {
    return framedBatchDenied('INVALID_CONNECTOR_CONTEXT');
  }
  const extracted = extractFramedLines(lines);
  if (!extracted.ok) {
    return framedBatchDenied(extracted.reason);
  }
  const responses = [];
  let notificationCount = 0;
  let errorCount = 0;
  for (const line of extracted.frameLines) {
    const response = line.length > MAX_MCP_REQUEST_BYTES ||
      Buffer.byteLength(line, 'utf8') > MAX_MCP_REQUEST_BYTES
      ? jsonRpcError(null, -32600, 'INVALID_REQUEST', 'PAYLOAD_TOO_LARGE')
      : handleMcpConnectorRequest(line, context);
    if (response === null) {
      notificationCount += 1;
      continue;
    }
    if (response.error !== undefined) {
      errorCount += 1;
    }
    responses.push(serializeMcpStdioFrame(response));
  }
  return Object.freeze({
    shadow: true,
    valid: true,
    readOnly: true,
    protocolVersion: CONNECTOR_PROTOCOL_VERSION,
    mcpProtocolVersion: MCP_PROTOCOL_VERSION,
    reason: 'MCP_FRAMED_BATCH_PROCESSED',
    lineCount: extracted.frameLines.length,
    notificationCount,
    errorCount,
    responses: Object.freeze(responses),
    framedOutput: responses.length === 0 ? '' : `${responses.join('\n')}\n`
  });
}

// Transport is injected separately from JSON-only authorization context; defaults never reach gh or fetch.
export async function startMcpStdioServer({ input = process.stdin, output = process.stdout, env = process.env, context = {} } = {}) {
  void env;
  const { requestContext, transport, validTransport } = extractContextAndBoardTransport(context, false);
  let streamFailure = input.errored ?? output.errored ??
    (output.destroyed || !output.writable ? new Error('OUTPUT_CLOSED') : null);
  const failureWaiters = new Set();
  const failStream = error => {
    streamFailure ??= error;
    for (const rejectWaiter of failureWaiters) rejectWaiter(streamFailure);
    failureWaiters.clear();
  };
  const untilSettledOrFailed = promise => {
    if (streamFailure !== null) return Promise.reject(streamFailure);
    let rejectWaiter;
    const race = new Promise((resolve, reject) => {
      rejectWaiter = reject;
      failureWaiters.add(rejectWaiter);
      promise.then(resolve, reject);
    });
    return race.finally(() => { failureWaiters.delete(rejectWaiter); });
  };
  const onError = error => failStream(error);
  const onClose = () => failStream(new Error('OUTPUT_CLOSED'));
  output.on('error', onError);
  output.on('close', onClose);
  let pending = Buffer.alloc(0);
  let oversized = false;
  let framingMode = null;
  let expectedBodyBytes = 0;
  let activeWrite = Promise.resolve();
  const boardRateLimits = new Map();
  const writeFrame = async (response, contentLengthFramed = false) => {
    if (response === null) return;
    const wire = contentLengthFramed
      ? serializeMcpContentLengthFrame(response)
      : `${serializeMcpStdioFrame(response)}\n`;
    let onDrain;
    try {
      let drainDone = Promise.resolve();
      const writeDone = new Promise((resolve, reject) => {
        if (!output.write(wire, 'utf8', error => {
          if (error) reject(error);
          else resolve();
        })) {
          drainDone = new Promise(resolveDrain => {
            onDrain = resolveDrain;
            output.once('drain', onDrain);
          });
        }
      });
      activeWrite = writeDone.then(
        () => {},
        () => new Promise(resolve => process.nextTick(resolve))
      );
      await untilSettledOrFailed(Promise.all([writeDone, drainDone]));
    } finally {
      if (onDrain !== undefined) output.off('drain', onDrain);
    }
  };
  const evaluateDecodedBytes = async (rawBytes, contentLengthFramed) => {
    if (rawBytes.length === 0 && contentLengthFramed) {
      await writeFrame(jsonRpcError(null, -32700, 'PARSE_ERROR', 'EMPTY_PAYLOAD'), true);
      return;
    }
    let response;
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
    } catch {
      response = jsonRpcError(null, -32700, 'PARSE_ERROR', 'MALFORMED_JSON');
    }
    if (text !== undefined) {
      response = await evaluateMcpTextFrame(text, {
        requestContext,
        transport,
        validTransport,
        boardRateLimits,
        raceWithDisconnect: untilSettledOrFailed,
        getDisconnectError: () => streamFailure
      });
    }
    await writeFrame(response, contentLengthFramed);
  };
  const handleNewlineFrame = async () => {
    if (oversized) {
      pending = Buffer.alloc(0);
      oversized = false;
      await writeFrame(jsonRpcError(null, -32600, 'INVALID_REQUEST', 'PAYLOAD_TOO_LARGE'), false);
      return;
    }
    const bytes = pending.length && pending[pending.length - 1] === 13 ? pending.subarray(0, -1) : pending;
    pending = Buffer.alloc(0);
    await evaluateDecodedBytes(bytes, false);
  };
  const chunks = [];
  let inputEnded = input.readableEnded === true || input.destroyed === true;
  let notifyPump;
  const wakePump = () => {
    const fn = notifyPump;
    notifyPump = undefined;
    fn?.();
  };
  const onData = chunk => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    input.pause();
    wakePump();
  };
  const onInputEnd = () => {
    inputEnded = true;
    wakePump();
  };
  const onInputError = error => failStream(error);
  const onInputClose = () => {
    inputEnded = true;
    wakePump();
  };
  input.on('data', onData);
  input.on('end', onInputEnd);
  input.on('error', onInputError);
  input.on('close', onInputClose);
  try {
    let corruptHeaderStream = false;
    while (!corruptHeaderStream) {
      if (chunks.length === 0 && !inputEnded) {
        const waitNext = new Promise(resolve => { notifyPump = resolve; });
        input.resume();
        if (chunks.length === 0 && !inputEnded) {
          await untilSettledOrFailed(waitNext);
        } else {
          notifyPump = undefined;
        }
        continue;
      }
      if (streamFailure !== null) throw streamFailure;
      if (chunks.length === 0) break;
      const bytes = chunks.shift();
      let start = 0;
      while (start < bytes.length && !corruptHeaderStream) {
        if (framingMode === null) {
          const needPrefix = MAX_STDIO_HEADER_PREFIX_LEN - pending.length;
          const probe = needPrefix > 0
            ? Buffer.concat([pending, bytes.subarray(start, Math.min(bytes.length, start + needPrefix))])
            : pending;
          if (matchesStdioHeaderPrefix(probe)) {
            start += probe.length - pending.length;
            pending = probe;
            if (hasCompleteStdioHeaderPrefix(pending)) {
              framingMode = 'header';
            }
            continue;
          }
          framingMode = 'newline';
        }
        if (framingMode === 'header') {
          const nl = bytes.indexOf(10, start);
          const room = MAX_STDIO_HEADER_BYTES + 4 - pending.length;
          const rawEnd = nl < 0 ? bytes.length : nl + 1;
          const take = Math.min(rawEnd - start, room);
          if (take > 0) {
            pending = Buffer.concat([pending, bytes.subarray(start, start + take)]);
            start += take;
          }
          const delim = pending.indexOf(CRLF_CRLF);
          if (delim < 0) {
            if (pending.length >= MAX_STDIO_HEADER_BYTES + 4) {
              await writeFrame(jsonRpcError(null, -32700, 'PARSE_ERROR', 'MALFORMED_JSON'), true);
              pending = Buffer.alloc(0);
              framingMode = null;
              corruptHeaderStream = true;
            }
            continue;
          }
          const parsedHeader = parseStdioHeaderLength(pending.subarray(0, delim));
          pending = pending.subarray(delim + 4);
          if (!parsedHeader.ok) {
            await writeFrame(jsonRpcError(null, parsedHeader.code, parsedHeader.message, parsedHeader.reason), true);
            pending = Buffer.alloc(0);
            framingMode = null;
            corruptHeaderStream = true;
            continue;
          }
          if (parsedHeader.length === 0) {
            framingMode = null;
            await evaluateDecodedBytes(Buffer.alloc(0), true);
            continue;
          }
          expectedBodyBytes = parsedHeader.length;
          framingMode = 'body';
          continue;
        }
        if (framingMode === 'body') {
          const needed = expectedBodyBytes - pending.length;
          if (needed > 0) {
            const take = Math.min(needed, bytes.length - start);
            pending = Buffer.concat([pending, bytes.subarray(start, start + take)]);
            start += take;
          }
          if (pending.length < expectedBodyBytes) continue;
          const bodyBytes = pending;
          pending = Buffer.alloc(0);
          framingMode = null;
          expectedBodyBytes = 0;
          await evaluateDecodedBytes(bodyBytes, true);
          continue;
        }
        const newline = bytes.indexOf(10, start);
        const end = newline < 0 ? bytes.length : newline;
        const part = bytes.subarray(start, end);
        if (!oversized) {
          if (pending.length + part.length > MAX_MCP_REQUEST_BYTES + 1) {
            oversized = true;
            pending = Buffer.alloc(0);
          } else {
            pending = Buffer.concat([pending, part]);
          }
        }
        if (newline < 0) break;
        if (pending.length > MAX_MCP_REQUEST_BYTES &&
            pending[pending.length - 1] !== 13) oversized = true;
        framingMode = null;
        await handleNewlineFrame();
        start = newline + 1;
      }
    }
    if (!corruptHeaderStream && (framingMode === 'header' || framingMode === 'body')) {
      pending = Buffer.alloc(0);
      framingMode = null;
      await writeFrame(jsonRpcError(null, -32700, 'PARSE_ERROR', 'MALFORMED_JSON'), true);
    } else if (!corruptHeaderStream && (pending.length || oversized)) {
      if (pending.length > MAX_MCP_REQUEST_BYTES) oversized = true;
      framingMode = null;
      await handleNewlineFrame();
    }
  } finally {
    input.off('data', onData);
    input.off('end', onInputEnd);
    input.off('error', onInputError);
    input.off('close', onInputClose);
    input.pause();
    activeWrite.finally(() => {
      output.off('error', onError);
      output.off('close', onClose);
    });
  }
}

function parseCliEnrollment(env) {
  if (env === null || typeof env !== 'object' || types.isProxy(env)) {
    return { ok: false };
  }
  const rawEnrollment = env.SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES;
  let authorizedRepositories = [{
    repositoryId: DEFAULT_FACTORY_SCOPE.repositoryId,
    repository: DEFAULT_FACTORY_SCOPE.repository
  }];
  if (rawEnrollment !== undefined) {
    if (typeof rawEnrollment !== 'string' ||
        Buffer.byteLength(rawEnrollment, 'utf8') > MAX_MCP_REQUEST_BYTES) {
      return { ok: false };
    }
    try {
      authorizedRepositories = JSON.parse(rawEnrollment);
      if (!validateMcpConnectorEnrollment(authorizedRepositories)) {
        return { ok: false };
      }
    } catch {
      return { ok: false };
    }
  }
  return { ok: true, authorizedRepositories };
}

export async function runMcpStdioCli({
  input = process.stdin,
  output = process.stdout,
  stderr = process.stderr,
  env = process.env
} = {}) {
  const enrollment = parseCliEnrollment(env);
  if (!enrollment.ok) {
    stderr.write('Invalid MCP repository enrollment.\n');
    return 1;
  }
  try {
    await startMcpStdioServer({ input, output, env, context: { authorizedRepositories: enrollment.authorizedRepositories } });
    return 0;
  } catch {
    stderr.write('MCP server stopped.\n');
    return 1;
  }
}

const ALLOWED_HTTP_OPTIONS_KEYS = new Set([
  'context',
  'allowedHosts',
  'allowedOrigins',
  'observe',
  'boardRateLimits'
]);
const ALLOWED_HTTP_SERVER_KEYS = new Set([
  'host',
  'port',
  'context',
  'allowedHosts',
  'allowedOrigins',
  'observe',
  'env',
  'startOtelSdk',
  'headersTimeoutMs',
  'requestTimeoutMs'
]);
const SINGLE_VALUE_SECURITY_HEADERS = Object.freeze([
  'host',
  'origin',
  'authorization',
  'proxy-authorization',
  'content-type',
  'content-length',
  'mcp-protocol-version',
  'mcp-session-id',
  'sec-fetch-site'
]);
const BASE_MCP_HTTP_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'mcp-protocol-version': MCP_PROTOCOL_VERSION
});
const OTEL_TRIGGER_ENV = /^OTEL_(?:EXPORTER_OTLP_.+|(?:TRACES|METRICS|LOGS)_EXPORTER)$/i;

function parseLoopbackHostAuthority(raw) {
  if (typeof raw !== 'string') return null;
  const match = /^(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i.exec(raw);
  if (!match) return null;
  const port = match[2] === undefined ? null : Number(match[2]);
  if (port !== null && port > 65535) return null;
  const hostname = match[1].toLowerCase();
  return { hostname, port, authority: port === null ? hostname : `${hostname}:${port}` };
}

function parseLoopbackOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const match = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i.exec(raw);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const hostname = match[2].toLowerCase();
  const port = match[3] === undefined ? null : Number(match[3]);
  if (port !== null && port > 65535) return null;
  const defaultPort = (scheme === 'http' && port === 80) || (scheme === 'https' && port === 443);
  return `${scheme}://${hostname}${port === null || defaultPort ? '' : `:${port}`}`;
}

function normalizeLoopbackBindHost(rawHost) {
  if (rawHost === '127.0.0.1') return '127.0.0.1';
  if (rawHost === '::1' || rawHost === '[::1]') return '::1';
  return null;
}

function canonicalLoopbackAuthority(parsed, protocol) {
  const defaultPort = protocol === 'https:' ? 443 : 80;
  const effectivePort = parsed.port ?? defaultPort;
  return effectivePort === defaultPort
    ? parsed.hostname
    : `${parsed.hostname}:${effectivePort}`;
}

function parseLoopbackAllowlists(allowedHosts, allowedOrigins) {
  let hostsList = null;
  if (allowedHosts !== undefined) {
    if (!isDenseArray(allowedHosts, 32) || allowedHosts.length === 0) return null;
    hostsList = [];
    for (const item of allowedHosts) {
      const parsed = parseLoopbackHostAuthority(item);
      if (!parsed) return null;
      hostsList.push(parsed);
    }
  }
  let originsSet = null;
  if (allowedOrigins !== undefined) {
    if (!isDenseArray(allowedOrigins, 32) || allowedOrigins.length === 0) return null;
    originsSet = new Set();
    for (const item of allowedOrigins) {
      const parsed = parseLoopbackOrigin(item);
      if (!parsed) return null;
      originsSet.add(parsed);
    }
  }
  return { hostsList, originsSet };
}

function splitUnquotedHeader(text, delimiter) {
  const parts = [];
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '\\') {
        if (i + 1 >= text.length) return null;
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (inQuotes) return null;
  parts.push(text.slice(start));
  return parts;
}

const HTTP_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function decodeHttpParamValue(rawVal) {
  if (rawVal.length === 0) return null;
  if (!rawVal.startsWith('"')) {
    return HTTP_TOKEN_RE.test(rawVal) ? rawVal : null;
  }
  if (rawVal.length < 2 || !rawVal.endsWith('"')) return null;
  let out = '';
  for (let i = 1; i < rawVal.length - 1; i++) {
    const ch = rawVal[i];
    const code = rawVal.charCodeAt(i);
    if (code !== 9 && (code < 0x20 || code === 0x7f)) return null;
    if (ch === '\\') {
      if (i + 1 >= rawVal.length - 1) return null;
      const nextCode = rawVal.charCodeAt(++i);
      if (nextCode !== 9 && (nextCode < 0x20 || nextCode === 0x7f)) return null;
      out += rawVal[i];
    } else if (ch === '"') {
      return null;
    } else {
      out += ch;
    }
  }
  return out;
}

function isValidMediaRange(media) {
  const slash = media.indexOf('/');
  if (slash <= 0 || slash !== media.lastIndexOf('/') || slash === media.length - 1) return false;
  const type = media.slice(0, slash);
  const subtype = media.slice(slash + 1);
  if (type === '*') return subtype === '*';
  return HTTP_TOKEN_RE.test(type) && (subtype === '*' || HTTP_TOKEN_RE.test(subtype));
}

function acceptsJsonResponse(acceptHeader) {
  if (acceptHeader === null || acceptHeader === undefined || acceptHeader.trim() === '') return true;
  const clauses = splitUnquotedHeader(acceptHeader, ',');
  if (!clauses) return false;
  let bestSpecificity = 0;
  let bestQ = 1;
  for (const rawClause of clauses) {
    const part = rawClause.trim();
    if (part === '') continue;
    const segments = splitUnquotedHeader(part, ';');
    if (!segments) return false;
    const media = segments[0].trim().toLowerCase();
    if (!isValidMediaRange(media)) return false;
    const baseRank = media === 'application/json'
      ? 30
      : media === 'application/*'
        ? 20
        : media === '*/*'
          ? 10
          : 0;
    let q = 1;
    let seenQ = false;
    let hasCharsetUtf8 = false;
    let mediaParamsMatch = true;
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i].trim();
      if (seg === '') continue;
      const eqIdx = seg.indexOf('=');
      if (eqIdx <= 0) return false;
      const rawName = seg.slice(0, eqIdx);
      const rawVal = seg.slice(eqIdx + 1);
      if (!HTTP_TOKEN_RE.test(rawName)) return false;
      const k = rawName.toLowerCase();
      const decodedVal = decodeHttpParamValue(rawVal);
      if (decodedVal === null) return false;
      if (k === 'q') {
        if (seenQ || rawVal.startsWith('"') || !/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(decodedVal)) {
          return false;
        }
        q = Number(decodedVal);
        seenQ = true;
      } else if (k === 'charset' && !hasCharsetUtf8 && decodedVal.toLowerCase() === 'utf-8') {
        hasCharsetUtf8 = true;
      } else {
        mediaParamsMatch = false;
      }
    }
    if (baseRank === 0 || !mediaParamsMatch) continue;
    const specificity = baseRank + (hasCharsetUtf8 ? 1 : 0);
    if (specificity > bestSpecificity) {
      bestSpecificity = specificity;
      bestQ = q;
    } else if (specificity === bestSpecificity) {
      bestQ = Math.min(bestQ, q);
    }
  }
  return bestSpecificity > 0 && bestQ > 0;
}

function createSignalDisconnectHooks(signal) {
  if (!signal) {
    return { raceWithDisconnect: promise => promise, getDisconnectError: () => null };
  }
  const getDisconnectError = () => (signal.aborted ? new Error('CLIENT_DISCONNECTED') : null);
  const raceWithDisconnect = promise => {
    if (signal.aborted) return Promise.reject(new Error('CLIENT_DISCONNECTED'));
    let onAbort;
    const race = new Promise((resolve, reject) => {
      onAbort = () => reject(new Error('CLIENT_DISCONNECTED'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(resolve, reject);
    });
    return race.finally(() => signal.removeEventListener('abort', onAbort));
  };
  return { raceWithDisconnect, getDisconnectError };
}

function isJsonContentType(contentTypeHeader) {
  if (typeof contentTypeHeader !== 'string' || contentTypeHeader.trim() === '') return false;
  const parts = contentTypeHeader.split(';').map(s => s.trim());
  if (parts[0].toLowerCase() !== 'application/json') return false;
  for (let i = 1; i < parts.length; i++) {
    if (!/^charset="?utf-8"?$/i.test(parts[i])) return false;
  }
  return true;
}

const httpJsonResponse = (status, payload, extraHeaders = {}) => ({
  status,
  headers: {
    ...BASE_MCP_HTTP_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    ...extraHeaders
  },
  body: serializeMcpStdioFrame(payload),
  telemetry: status === 403
    ? { outcome: 'blocked', reason: 'SECURITY' }
    : status >= 400
      ? { outcome: 'blocked', reason: 'INVALID_EVIDENCE' }
      : telemetrySummary(payload?.result?.structuredContent ?? { reason: 'REQUEST_SIMULATED' })
});

const httpTransportError = (status, error, reason, extraHeaders = {}) =>
  httpJsonResponse(status, { shadow: true, readOnly: true, error, reason }, extraHeaders);

async function processMcpHttpExchange({
  method,
  rawUrl,
  getHeader,
  hasDuplicateHeader = () => false,
  readBodyBytes,
  signal,
  options
}) {
  if (!isPlainObject(options) || Object.keys(options).some(key => !ALLOWED_HTTP_OPTIONS_KEYS.has(key)) ||
      (options.observe !== undefined && typeof options.observe !== 'function') ||
      (options.boardRateLimits !== undefined && !(options.boardRateLimits instanceof Map))) {
    return httpTransportError(500, 'INVALID_SERVER_OPTIONS', 'INVALID_HTTP_SERVER_CONFIG');
  }
  const allowlists = parseLoopbackAllowlists(options.allowedHosts, options.allowedOrigins);
  if (!allowlists) {
    return httpTransportError(403, 'FORBIDDEN', 'NON_LOOPBACK_CONFIGURATION_FORBIDDEN');
  }
  const rawContext = options.context === undefined ? {} : options.context;
  const { requestContext, transport, validTransport } = extractContextAndBoardTransport(rawContext, true);
  if (!isValidConnectorContext(requestContext) ||
      !parseAuthorizedRepositories(requestContext.authorizedRepositories).ok) {
    return httpTransportError(500, 'INVALID_CONNECTOR_CONTEXT', 'INVALID_CONNECTOR_CONTEXT');
  }

  const execute = async () => {
    if (hasDuplicateHeader()) {
      return httpTransportError(400, 'BAD_REQUEST', 'DUPLICATE_SECURITY_HEADER');
    }
    if (getHeader('authorization') !== null || getHeader('proxy-authorization') !== null) {
      return httpTransportError(403, 'FORBIDDEN', 'CREDENTIAL_HEADER_FORBIDDEN');
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return httpTransportError(400, 'BAD_REQUEST', 'INVALID_REQUEST_URL');
    }
    if ((parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
        parsedUrl.username !== '' || parsedUrl.password !== '' || parsedUrl.hash !== '') {
      return httpTransportError(403, 'FORBIDDEN', 'NON_LOOPBACK_HOST_FORBIDDEN');
    }
    const urlAuthority = parseLoopbackHostAuthority(parsedUrl.host);
    if (!urlAuthority) {
      return httpTransportError(403, 'FORBIDDEN', 'NON_LOOPBACK_HOST_FORBIDDEN');
    }
    const canonicalUrlAuthority = canonicalLoopbackAuthority(urlAuthority, parsedUrl.protocol);
    if (allowlists.hostsList !== null &&
        !allowlists.hostsList.some(
          allowed => canonicalLoopbackAuthority(allowed, parsedUrl.protocol) === canonicalUrlAuthority
        )) {
      return httpTransportError(403, 'FORBIDDEN', 'NON_LOOPBACK_HOST_FORBIDDEN');
    }
    const hostHeader = getHeader('host');
    if (hostHeader !== null) {
      const headerAuthority = parseLoopbackHostAuthority(hostHeader.trim());
      if (!headerAuthority ||
          canonicalLoopbackAuthority(headerAuthority, parsedUrl.protocol) !== canonicalUrlAuthority) {
        return httpTransportError(403, 'FORBIDDEN', 'NON_LOOPBACK_HOST_FORBIDDEN');
      }
    }
    const secFetchSite = getHeader('sec-fetch-site');
    if (secFetchSite !== null && secFetchSite.trim().toLowerCase() === 'cross-site') {
      return httpTransportError(403, 'FORBIDDEN', 'CROSS_SITE_REQUEST_FORBIDDEN');
    }
    const originHeader = getHeader('origin');
    if (originHeader !== null) {
      const parsedOrigin = parseLoopbackOrigin(originHeader.trim());
      if (!parsedOrigin || (allowlists.originsSet !== null && !allowlists.originsSet.has(parsedOrigin))) {
        return httpTransportError(403, 'FORBIDDEN', 'FORBIDDEN_ORIGIN');
      }
    }
    const protocolVersionHeader = getHeader('mcp-protocol-version');
    if (protocolVersionHeader !== null && protocolVersionHeader.trim() !== MCP_PROTOCOL_VERSION) {
      return httpTransportError(400, 'BAD_REQUEST', 'UNSUPPORTED_MCP_PROTOCOL_VERSION');
    }
    if (parsedUrl.search !== '') {
      return httpTransportError(400, 'BAD_REQUEST', 'QUERY_PARAMETERS_FORBIDDEN');
    }

    if (parsedUrl.pathname === MCP_HEALTHZ_PATH) {
      if (method !== 'GET') {
        return httpTransportError(405, 'METHOD_NOT_ALLOWED', 'METHOD_NOT_ALLOWED', { allow: 'GET' });
      }
      return {
        status: 200,
        headers: { ...BASE_MCP_HTTP_HEADERS, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          status: 'ok',
          shadow: true,
          readOnly: true,
          transport: 'streamable-http',
          serverName: MCP_SERVER_NAME,
          version: CONNECTOR_PROTOCOL_VERSION,
          mcpProtocolVersion: MCP_PROTOCOL_VERSION,
          loopbackOnly: true,
          remoteHostingAccepted: false,
          externalMergeAuthorityOnly: true,
          allowDirectMergeOrPolicyWrite: false
        }),
        telemetry: { outcome: 'eligible', reason: 'NONE' }
      };
    }

    if (parsedUrl.pathname !== MCP_HTTP_ENDPOINT_PATH) {
      return httpTransportError(404, 'NOT_FOUND', 'UNKNOWN_MCP_ENDPOINT');
    }
    if (getHeader('mcp-session-id') !== null) {
      return httpTransportError(404, 'NOT_FOUND', 'SESSION_NOT_FOUND');
    }
    if (method !== 'POST') {
      return httpTransportError(405, 'METHOD_NOT_ALLOWED', 'METHOD_NOT_ALLOWED', { allow: 'POST' });
    }
    if (!acceptsJsonResponse(getHeader('accept'))) {
      return httpTransportError(406, 'NOT_ACCEPTABLE', 'NOT_ACCEPTABLE');
    }
    if (!isJsonContentType(getHeader('content-type'))) {
      return httpTransportError(415, 'UNSUPPORTED_MEDIA_TYPE', 'UNSUPPORTED_CONTENT_TYPE');
    }
    const contentLengthHeader = getHeader('content-length');
    if (contentLengthHeader !== null) {
      const trimmedCl = contentLengthHeader.trim();
      if (!/^\d+$/.test(trimmedCl)) {
        return httpTransportError(400, 'BAD_REQUEST', 'INVALID_CONTENT_LENGTH');
      }
      if (Number(trimmedCl) > MAX_MCP_REQUEST_BYTES) {
        return httpJsonResponse(
          413,
          jsonRpcError(null, -32600, 'INVALID_REQUEST', 'PAYLOAD_TOO_LARGE'),
          { connection: 'close' }
        );
      }
    }
    const bodyResult = await readBodyBytes();
    if (!bodyResult.ok) {
      return bodyResult.reason === 'PAYLOAD_TOO_LARGE'
        ? httpJsonResponse(
          413,
          jsonRpcError(null, -32600, 'INVALID_REQUEST', 'PAYLOAD_TOO_LARGE'),
          { connection: 'close' }
        )
        : httpJsonResponse(400, jsonRpcError(null, -32700, 'PARSE_ERROR', 'MALFORMED_JSON'));
    }
    if (bodyResult.bytes.length === 0) {
      return httpJsonResponse(400, jsonRpcError(null, -32700, 'PARSE_ERROR', 'EMPTY_PAYLOAD'));
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bodyResult.bytes);
    } catch {
      return httpJsonResponse(400, jsonRpcError(null, -32700, 'PARSE_ERROR', 'MALFORMED_JSON'));
    }
    const disconnectHooks = createSignalDisconnectHooks(signal);
    let rpcResponse;
    try {
      rpcResponse = await evaluateMcpTextFrame(text, {
        requestContext,
        transport,
        validTransport,
        boardRateLimits: resolveBoardRateLimitsMap(options.boardRateLimits, transport, validTransport),
        ...disconnectHooks
      });
    } catch {
      return httpJsonResponse(400, jsonRpcError(null, -32600, 'INVALID_REQUEST', 'REQUEST_ABORTED'));
    }
    if (rpcResponse === null) {
      return {
        status: 202,
        headers: { ...BASE_MCP_HTTP_HEADERS },
        body: null,
        telemetry: { outcome: 'eligible', reason: 'NONE' }
      };
    }
    if (rpcResponse.error?.code === -32700 || rpcResponse.error?.code === -32600) {
      const status = rpcResponse.error.data?.reason === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      return httpJsonResponse(
        status,
        rpcResponse,
        status === 413 ? { connection: 'close' } : {}
      );
    }
    return httpJsonResponse(200, rpcResponse);
  };

  let pendingExec;
  const runOnce = () => (pendingExec ??= execute());
  if (options.observe === undefined) {
    return runOnce();
  }
  try {
    await options.observe('evaluate', async () => (await runOnce()).telemetry);
  } catch {
    // Telemetry observer errors must not discard HTTP responses or evaluate a request twice.
  }
  return runOnce();
}

export async function handleMcpFetchRequest(request, options = {}) {
  if (!(request instanceof Request)) {
    const invalid = httpTransportError(400, 'BAD_REQUEST', 'INVALID_FETCH_REQUEST');
    return new Response(invalid.body, { status: invalid.status, headers: invalid.headers });
  }
  const readBodyBytes = async () => {
    if (request.body === null) return { ok: true, bytes: new Uint8Array(0) };
    let reader;
    try {
      reader = request.body.getReader();
    } catch {
      return { ok: false, reason: 'MALFORMED_BODY_STREAM' };
    }
    const parts = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_MCP_REQUEST_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: 'PAYLOAD_TOO_LARGE' };
        }
        parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      return { ok: true, bytes: Buffer.concat(parts, total) };
    } catch {
      return { ok: false, reason: 'MALFORMED_BODY_STREAM' };
    }
  };
  const out = await processMcpHttpExchange({
    method: request.method.toUpperCase(),
    rawUrl: request.url,
    getHeader: name => request.headers.get(name),
    readBodyBytes,
    signal: request.signal,
    options
  });
  return new Response(out.body, { status: out.status, headers: out.headers });
}

function resolveOptionalLoopbackOtlpConfig(env) {
  if (env === undefined) return { enabled: false, config: null };
  if (env === null || typeof env !== 'object' || types.isProxy(env)) {
    throw new Error('LOCAL_OTLP_CONFIGURATION_REQUIRED');
  }
  const hasOtelEnv = Object.entries(env).some(
    ([key, val]) => val !== undefined && OTEL_TRIGGER_ENV.test(key)
  );
  if (!hasOtelEnv) return { enabled: false, config: null };
  const config = {
    endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    protocol: env.OTEL_EXPORTER_OTLP_PROTOCOL,
    headers: env.OTEL_EXPORTER_OTLP_HEADERS
  };
  if (!validateLocalOtlpEnvironment(config, env)) {
    throw new Error('LOCAL_OTLP_CONFIGURATION_REQUIRED');
  }
  return { enabled: true, config };
}

export function createMcpHttpServer(options = {}) {
  if (!isPlainObject(options) || Object.keys(options).some(key => !ALLOWED_HTTP_SERVER_KEYS.has(key))) {
    throw new Error('INVALID_HTTP_SERVER_CONFIG');
  }
  const rawHost = options.host === undefined ? DEFAULT_MCP_HTTP_HOST : options.host;
  const bindHost = normalizeLoopbackBindHost(rawHost);
  if (bindHost === null) {
    throw new Error('NON_LOOPBACK_BIND_FORBIDDEN');
  }
  const port = options.port === undefined ? DEFAULT_MCP_HTTP_PORT : options.port;
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('INVALID_HTTP_PORT');
  }
  const headersTimeoutMs = options.headersTimeoutMs === undefined ? 5000 : options.headersTimeoutMs;
  const requestTimeoutMs = options.requestTimeoutMs === undefined ? 10000 : options.requestTimeoutMs;
  if (!isPositiveInt(headersTimeoutMs) || headersTimeoutMs > 60_000 ||
      !isPositiveInt(requestTimeoutMs) || requestTimeoutMs > 60_000 ||
      (options.observe !== undefined && typeof options.observe !== 'function') ||
      (options.startOtelSdk !== undefined && typeof options.startOtelSdk !== 'function')) {
    throw new Error('INVALID_HTTP_SERVER_CONFIG');
  }
  if (!parseLoopbackAllowlists(options.allowedHosts, options.allowedOrigins)) {
    throw new Error('NON_LOOPBACK_BIND_FORBIDDEN');
  }
  const rawContext = options.context === undefined ? {} : options.context;
  const { requestContext } = extractContextAndBoardTransport(rawContext, true);
  if (!isValidConnectorContext(requestContext) ||
      !parseAuthorizedRepositories(requestContext.authorizedRepositories).ok) {
    throw new Error('INVALID_CONNECTOR_CONTEXT');
  }
  const otlpSetup = resolveOptionalLoopbackOtlpConfig(options.env);
  const startOtel = options.startOtelSdk === undefined ? startLocalSdk : options.startOtelSdk;
  const boardRateLimits = new Map();
  let otelSdk = null;
  let boundOrigin = null;
  const sockets = new Set();

  const server = createNodeHttpServer(async (req, res) => {
    const distinct = req.headersDistinct ?? {};
    const hasDuplicateHeader = () => SINGLE_VALUE_SECURITY_HEADERS.some(
      name => Array.isArray(distinct[name]) && distinct[name].length > 1
    );
    const getHeader = name => {
      const values = distinct[name];
      if (Array.isArray(values)) return values.length > 0 ? values[0] : null;
      const single = req.headers[name];
      return typeof single === 'string' ? single : null;
    };
    const hostHeader = getHeader('host');
    const parsedHost = hostHeader === null ? null : parseLoopbackHostAuthority(hostHeader.trim());
    const rawTarget = typeof req.url === 'string' && req.url.startsWith('/') ? req.url : null;
    const rawUrl = parsedHost !== null && rawTarget !== null
      ? `http://${parsedHost.authority}${rawTarget}`
      : 'http://invalid.non-loopback/';
    let oversizedStream = false;
    const readBodyBytes = () => new Promise(resolve => {
      const parts = [];
      let total = 0;
      let done = false;
      const finish = outcome => {
        if (done) return;
        done = true;
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('error', onErr);
        resolve(outcome);
      };
      const onData = chunk => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_MCP_REQUEST_BYTES) {
          oversizedStream = true;
          req.pause();
          finish({ ok: false, reason: 'PAYLOAD_TOO_LARGE' });
          return;
        }
        parts.push(buf);
      };
      const onEnd = () => finish({ ok: true, bytes: Buffer.concat(parts, total) });
      const onErr = () => finish({ ok: false, reason: 'MALFORMED_BODY_STREAM' });
      req.on('data', onData);
      req.on('end', onEnd);
      req.on('error', onErr);
    });

    const reqAbort = new AbortController();
    const onDisconnect = () => {
      if (!res.writableEnded) reqAbort.abort();
    };
    req.once('aborted', onDisconnect);
    res.once('close', onDisconnect);
    const effectiveObserve = options.observe ?? (otelSdk ? otelSdk.observe : undefined);
    const exchangeOptions = {
      context: rawContext,
      boardRateLimits,
      ...(options.allowedHosts !== undefined ? { allowedHosts: options.allowedHosts } : {}),
      ...(options.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : {}),
      ...(effectiveObserve !== undefined ? { observe: effectiveObserve } : {})
    };
    let out;
    try {
      out = await processMcpHttpExchange({
        method: (req.method ?? '').toUpperCase(),
        rawUrl,
        getHeader,
        hasDuplicateHeader,
        readBodyBytes,
        signal: reqAbort.signal,
        options: exchangeOptions
      });
    } finally {
      req.off('aborted', onDisconnect);
      res.off('close', onDisconnect);
    }
    if (!res.headersSent && !res.destroyed && !res.writableEnded) {
      res.writeHead(out.status, out.headers);
      res.end(out.body ?? '', () => {
        if (oversizedStream) req.destroy();
      });
    }
  });

  server.headersTimeout = headersTimeoutMs;
  server.requestTimeout = requestTimeoutMs;
  server.keepAliveTimeout = 2000;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  const start = async () => {
    if (otlpSetup.enabled && otelSdk === null) {
      otelSdk = await (startOtel === startLocalSdk
        ? startLocalSdk(otlpSetup.config, undefined, options.env)
        : startOtel(otlpSetup.config, options.env));
      if (!otelSdk) throw new Error('LOCAL_OTLP_CONFIGURATION_REQUIRED');
    }
    try {
      await new Promise((resolve, reject) => {
        const onListenError = error => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onListenError);
          resolve();
        };
        server.once('error', onListenError);
        server.once('listening', onListening);
        server.listen(port, bindHost);
      });
    } catch (error) {
      if (otelSdk) {
        await otelSdk.shutdown().catch(() => {});
        otelSdk = null;
      }
      throw error;
    }
    const addr = server.address();
    const urlHost = bindHost === '::1' ? '[::1]' : bindHost;
    boundOrigin = `http://${urlHost}:${addr.port}`;
    return Object.freeze({
      host: bindHost,
      port: addr.port,
      origin: boundOrigin,
      mcpUrl: `${boundOrigin}${MCP_HTTP_ENDPOINT_PATH}`,
      healthzUrl: `${boundOrigin}${MCP_HEALTHZ_PATH}`,
      loopbackOnly: true,
      remoteHostingAccepted: false
    });
  };

  const stop = async () => {
    if (server.listening) {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    }
    boundOrigin = null;
    if (otelSdk) {
      const activeSdk = otelSdk;
      otelSdk = null;
      await activeSdk.shutdown();
    }
  };

  return Object.freeze({
    server,
    host: bindHost,
    start,
    stop,
    getOrigin: () => boundOrigin,
    getMcpUrl: () => (boundOrigin === null ? null : `${boundOrigin}${MCP_HTTP_ENDPOINT_PATH}`)
  });
}

function parseMcpCliArgs(argv, env) {
  if (!Array.isArray(argv) || argv.some(arg => typeof arg !== 'string')) {
    return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
  }
  let transport = 'stdio';
  let transportSeen = false;
  let hostArg;
  let portArg;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--transport' && i + 1 < argv.length) {
      if (transportSeen) return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
      transport = argv[++i];
      transportSeen = true;
    } else if (arg.startsWith('--transport=')) {
      if (transportSeen) return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
      transport = arg.slice('--transport='.length);
      transportSeen = true;
    } else if (arg === '--host' && i + 1 < argv.length) {
      if (hostArg !== undefined) return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
      hostArg = argv[++i];
    } else if (arg.startsWith('--host=')) {
      if (hostArg !== undefined) return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
      hostArg = arg.slice('--host='.length);
    } else if (arg === '--port' && i + 1 < argv.length) {
      if (portArg !== undefined) return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
      portArg = argv[++i];
    } else if (arg.startsWith('--port=')) {
      if (portArg !== undefined) return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
      portArg = arg.slice('--port='.length);
    } else {
      return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
    }
  }
  if (!SUPPORTED_MCP_TRANSPORTS.includes(transport)) {
    return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
  }
  if (transport === 'stdio') {
    if (hostArg !== undefined || portArg !== undefined) {
      return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
    }
    return { ok: true, transport: 'stdio' };
  }
  const rawHost = hostArg ?? env.SOFTWAREFACTORY_MCP_HTTP_HOST ?? DEFAULT_MCP_HTTP_HOST;
  const bindHost = normalizeLoopbackBindHost(rawHost);
  if (bindHost === null) {
    return { ok: false, message: 'Non-loopback MCP HTTP bind forbidden.\n' };
  }
  const rawPort = portArg ?? env.SOFTWAREFACTORY_MCP_HTTP_PORT;
  let port = DEFAULT_MCP_HTTP_PORT;
  if (rawPort !== undefined) {
    if (typeof rawPort !== 'string' || !/^\d+$/.test(rawPort)) {
      return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
    }
    port = Number(rawPort);
    if (!Number.isSafeInteger(port) || port > 65535) {
      return { ok: false, message: 'Invalid MCP CLI arguments.\n' };
    }
  }
  return { ok: true, transport: 'http', host: bindHost, port };
}

export async function runMcpCli({
  input = process.stdin,
  output = process.stdout,
  stderr = process.stderr,
  env = process.env,
  argv = process.argv.slice(2),
  signal,
  onHttpListening,
  startOtelSdk
} = {}) {
  const enrollment = parseCliEnrollment(env);
  if (!enrollment.ok) {
    stderr.write('Invalid MCP repository enrollment.\n');
    return 1;
  }
  const parsedArgs = parseMcpCliArgs(argv, env);
  if (!parsedArgs.ok) {
    stderr.write(parsedArgs.message);
    return 1;
  }
  if (parsedArgs.transport === 'stdio') {
    return runMcpStdioCli({ input, output, stderr, env });
  }
  let handle;
  try {
    handle = createMcpHttpServer({
      host: parsedArgs.host,
      port: parsedArgs.port,
      context: { authorizedRepositories: enrollment.authorizedRepositories },
      env,
      ...(startOtelSdk !== undefined ? { startOtelSdk } : {})
    });
    const info = await handle.start();
    stderr.write(`${JSON.stringify({
      event: 'mcp-http-listening',
      mcpUrl: info.mcpUrl,
      healthzUrl: info.healthzUrl,
      loopbackOnly: true,
      remoteHostingAccepted: false
    })}\n`);
    onHttpListening?.(info);
    await new Promise(resolve => {
      if (signal) {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener('abort', resolve, { once: true });
        return;
      }
      const onSig = () => {
        process.off('SIGINT', onSig);
        process.off('SIGTERM', onSig);
        resolve();
      };
      process.once('SIGINT', onSig);
      process.once('SIGTERM', onSig);
    });
    await handle.stop();
    return 0;
  } catch (error) {
    if (handle) {
      await handle.stop().catch(() => {});
    }
    const msg = error?.message === 'LOCAL_OTLP_CONFIGURATION_REQUIRED'
      ? 'Invalid local OTLP configuration.\n'
      : 'MCP HTTP server stopped.\n';
    stderr.write(msg);
    return 1;
  }
}

function resolveVerifiedCopilotBudget(input, authorValidation, reviewerValidation) {
  const copilotSideFailed =
    ((input.authorProvider === 'github-copilot' ||
      (isPlainObject(input.authorConfig) &&
       input.authorConfig.providerFamily === 'github-copilot')) &&
     !authorValidation.valid) ||
    ((input.reviewerProvider === 'github-copilot' ||
      (isPlainObject(input.reviewerConfig) &&
       input.reviewerConfig.providerFamily === 'github-copilot')) &&
     !reviewerValidation.valid);
  if (copilotSideFailed) {
    return undefined;
  }
  if (input.verifiedCopilotBudget !== undefined) {
    return input.verifiedCopilotBudget;
  }
  if (authorValidation.valid && authorValidation.providerFamily === 'github-copilot') {
    return input.authorConfig;
  }
  if (reviewerValidation.valid && reviewerValidation.providerFamily === 'github-copilot') {
    return input.reviewerConfig;
  }
  return undefined;
}

const crossModelDenied = (reason, rollbackState, details = {}) => Object.freeze({
  shadow: true,
  valid: false,
  eligible: false,
  liveDispatch: false,
  liveMerge: false,
  protocolVersion: CONNECTOR_PROTOCOL_VERSION,
  mode: details.mode === undefined ? 'independent-review' : details.mode,
  reason,
  failedSide: details.failedSide === undefined ? null : details.failedSide,
  rollbackActive: true,
  externalMergeGateAuthoritative: true,
  externalMergeAuthorityOnly: true,
  soleMergeEvaluators: SOLE_MERGE_EVALUATORS,
  allowDirectMergeOrPolicyWrite: false,
  syntheticApprovalAllowed: false,
  unapprovedSpendUsdCents: 0,
  authorValidation: details.authorValidation === undefined ? null : details.authorValidation,
  reviewerValidation: details.reviewerValidation === undefined ? null : details.reviewerValidation,
  rollbackState
});

export function evaluateCrossModelReviewEligibility(input) {
  if (!isPlainObject(input)) {
    return crossModelDenied(
      'INVALID_CROSS_MODEL_INPUT',
      createCopilotOnlyRollbackState('INVALID_CROSS_MODEL_INPUT')
    );
  }
  const inspectableObj = Object.fromEntries(
    Object.entries(input).filter(([key]) =>
      key !== 'rollbackReason' && key !== 'authorConfig' && key !== 'reviewerConfig')
  );
  const topTree = inspectBoundedPlainTree(inspectableObj);
  if (!topTree.valid) {
    return crossModelDenied(
      'INVALID_CROSS_MODEL_INPUT',
      createCopilotOnlyRollbackState('INVALID_CROSS_MODEL_INPUT')
    );
  }
  const rollbackRequested =
    input.killSwitch === true || input.stop === true || input.rollbackToCopilotOnly === true;
  const hasTopLevelSecret = topTree.hasSecret ||
    (!rollbackRequested &&
     typeof input.rollbackReason === 'string' &&
     input.rollbackReason.length <= MAX_MCP_REQUEST_BYTES &&
     containsSecretToken(input.rollbackReason));
  if (hasTopLevelSecret) {
    return crossModelDenied(
      'SECRET_MATERIAL_REJECTED',
      createCopilotOnlyRollbackState('SECRET_MATERIAL_REJECTED')
    );
  }
  if (Object.keys(input).some(key => !ALLOWED_CROSS_MODEL_KEYS.has(key)) ||
      (input.killSwitch !== undefined && typeof input.killSwitch !== 'boolean') ||
      (input.stop !== undefined && typeof input.stop !== 'boolean') ||
      (input.rollbackToCopilotOnly !== undefined && typeof input.rollbackToCopilotOnly !== 'boolean') ||
      (input.rollbackReason !== undefined && typeof input.rollbackReason !== 'string') ||
      (!rollbackRequested &&
       input.rollbackReason !== undefined &&
       !isSafeText(input.rollbackReason, 160)) ||
      (input.verifiedCopilotBudget !== undefined && !isPlainObject(input.verifiedCopilotBudget)) ||
      (input.headSha !== undefined && !isSha40(input.headSha))) {
    return crossModelDenied(
      'INVALID_CROSS_MODEL_INPUT',
      createCopilotOnlyRollbackState('INVALID_CROSS_MODEL_INPUT')
    );
  }
  const mode = input.mode === undefined ? 'independent-review' : input.mode;
  if (!CROSS_MODEL_MODES.includes(mode)) {
    return crossModelDenied(
      'INVALID_CROSS_MODEL_MODE',
      createCopilotOnlyRollbackState('INVALID_CROSS_MODEL_MODE')
    );
  }

  const authorValidation = validateMultiAgentConnectorConfig(input.authorConfig);
  const reviewerValidation = validateMultiAgentConnectorConfig(input.reviewerConfig);
  const verifiedCopilotSource = resolveVerifiedCopilotBudget(
    input,
    authorValidation,
    reviewerValidation
  );
  if (authorValidation.reason === 'SECRET_MATERIAL_REJECTED') {
    return crossModelDenied(
      'SECRET_MATERIAL_REJECTED',
      createCopilotOnlyRollbackState('SECRET_MATERIAL_REJECTED', verifiedCopilotSource),
      { mode, failedSide: 'author', authorValidation, reviewerValidation }
    );
  }
  if (reviewerValidation.reason === 'SECRET_MATERIAL_REJECTED') {
    return crossModelDenied(
      'SECRET_MATERIAL_REJECTED',
      createCopilotOnlyRollbackState('SECRET_MATERIAL_REJECTED', verifiedCopilotSource),
      { mode, failedSide: 'reviewer', authorValidation, reviewerValidation }
    );
  }

  if (input.externalMergeGateAuthoritative !== true) {
    return crossModelDenied(
      'EXTERNAL_MERGE_AUTHORITY_REQUIRED',
      createCopilotOnlyRollbackState('EXTERNAL_MERGE_AUTHORITY_REQUIRED', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if (input.killSwitch === true || input.stop === true) {
    const rb = createCopilotOnlyRollbackState(
      input.rollbackReason === undefined ? 'CONNECTOR_STOPPED' : input.rollbackReason,
      verifiedCopilotSource
    );
    return crossModelDenied('CONNECTOR_STOPPED', rb, { mode, authorValidation, reviewerValidation });
  }
  if (input.rollbackToCopilotOnly === true) {
    const rb = createCopilotOnlyRollbackState(input.rollbackReason, verifiedCopilotSource);
    return crossModelDenied(rb.reason, rb, { mode, authorValidation, reviewerValidation });
  }
  if (input.verifiedCopilotBudget !== undefined &&
      !isVerifiedCopilotBudgetConfig(input.verifiedCopilotBudget)) {
    return crossModelDenied(
      'INVALID_VERIFIED_COPILOT_BUDGET',
      createCopilotOnlyRollbackState('INVALID_VERIFIED_COPILOT_BUDGET'),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if (!SUPPORTED_PROVIDER_FAMILIES.includes(input.authorProvider) ||
      !SUPPORTED_PROVIDER_FAMILIES.includes(input.reviewerProvider)) {
    return crossModelDenied(
      'UNSUPPORTED_PROVIDER_FAMILY',
      createCopilotOnlyRollbackState('UNSUPPORTED_PROVIDER_FAMILY', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if (!isModelFamily(input.authorModelFamily) || !isModelFamily(input.reviewerModelFamily)) {
    return crossModelDenied(
      'INVALID_MODEL_FAMILY',
      createCopilotOnlyRollbackState('INVALID_MODEL_FAMILY', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if ((input.authorIdentity !== undefined && !isActorIdentity(input.authorIdentity)) ||
      (input.reviewerIdentity !== undefined && !isActorIdentity(input.reviewerIdentity))) {
    return crossModelDenied(
      'INVALID_ACTOR_IDENTITY',
      createCopilotOnlyRollbackState('INVALID_ACTOR_IDENTITY', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if (input.authorIdentity !== undefined &&
      input.reviewerIdentity !== undefined &&
      input.authorIdentity.toLowerCase() === input.reviewerIdentity.toLowerCase()) {
    return crossModelDenied(
      'SELF_IDENTITY_REVIEW_FORBIDDEN',
      createCopilotOnlyRollbackState('SELF_IDENTITY_REVIEW_FORBIDDEN', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if (!authorValidation.valid) {
    return crossModelDenied(
      authorValidation.reason,
      createCopilotOnlyRollbackState(authorValidation.reason, verifiedCopilotSource),
      { mode, failedSide: 'author', authorValidation, reviewerValidation }
    );
  }
  if (!reviewerValidation.valid) {
    return crossModelDenied(
      reviewerValidation.reason,
      createCopilotOnlyRollbackState(reviewerValidation.reason, verifiedCopilotSource),
      { mode, failedSide: 'reviewer', authorValidation, reviewerValidation }
    );
  }
  if (authorValidation.providerFamily !== input.authorProvider ||
      reviewerValidation.providerFamily !== input.reviewerProvider) {
    return crossModelDenied(
      'PROVIDER_CONFIG_MISMATCH',
      createCopilotOnlyRollbackState('PROVIDER_CONFIG_MISMATCH', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }

  const normalizedAuthorModel = input.authorModelFamily.toLowerCase();
  const normalizedReviewerModel = input.reviewerModelFamily.toLowerCase();
  const crossProvider = input.reviewerProvider !== input.authorProvider;
  const crossModelFamily = normalizedReviewerModel !== normalizedAuthorModel;
  if (!crossProvider && !crossModelFamily) {
    return crossModelDenied(
      'SELF_MODEL_REVIEW_FORBIDDEN',
      createCopilotOnlyRollbackState('SELF_MODEL_REVIEW_FORBIDDEN', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if (authorValidation.role === 'independent-reviewer') {
    return crossModelDenied(
      'INVALID_AUTHOR_ROLE',
      createCopilotOnlyRollbackState('INVALID_AUTHOR_ROLE', verifiedCopilotSource),
      { mode, failedSide: 'author', authorValidation, reviewerValidation }
    );
  }
  const expectedTargetRole = mode === 'independent-review' ? 'independent-reviewer' : 'specialist';
  if (reviewerValidation.role !== expectedTargetRole) {
    return crossModelDenied(
      'INVALID_REVIEWER_ROLE',
      createCopilotOnlyRollbackState('INVALID_REVIEWER_ROLE', verifiedCopilotSource),
      { mode, failedSide: 'reviewer', authorValidation, reviewerValidation }
    );
  }

  const allHeads = [input.headSha, input.authorConfig.headSha, input.reviewerConfig.headSha];
  const suppliedHeads = allHeads.filter(sha => sha !== undefined);
  if (new Set(suppliedHeads).size > 1) {
    return crossModelDenied(
      'CROSS_MODEL_HEAD_MISMATCH',
      createCopilotOnlyRollbackState('CROSS_MODEL_HEAD_MISMATCH', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  if (mode === 'independent-review' && allHeads.some(sha => sha === undefined)) {
    return crossModelDenied(
      'CANDIDATE_HEAD_SHA_REQUIRED',
      createCopilotOnlyRollbackState('CANDIDATE_HEAD_SHA_REQUIRED', verifiedCopilotSource),
      { mode, authorValidation, reviewerValidation }
    );
  }
  const effectiveHeadSha = suppliedHeads.length > 0 ? suppliedHeads[0] : null;

  return Object.freeze({
    shadow: true,
    valid: true,
    eligible: true,
    liveDispatch: false,
    liveMerge: false,
    protocolVersion: CONNECTOR_PROTOCOL_VERSION,
    mode,
    reason: mode === 'independent-review'
      ? 'CROSS_MODEL_REVIEW_ELIGIBLE'
      : 'SPECIALIST_FALLBACK_ELIGIBLE',
    failedSide: null,
    rollbackActive: false,
    crossProvider,
    crossModelFamily,
    authorProvider: input.authorProvider,
    authorModelFamily: normalizedAuthorModel,
    reviewerProvider: input.reviewerProvider,
    reviewerModelFamily: normalizedReviewerModel,
    headSha: effectiveHeadSha,
    externalMergeGateAuthoritative: true,
    externalMergeAuthorityOnly: true,
    soleMergeEvaluators: SOLE_MERGE_EVALUATORS,
    allowDirectMergeOrPolicyWrite: false,
    syntheticApprovalAllowed: false,
    unapprovedSpendUsdCents: 0,
    telemetryExportAllowed: false,
    authorValidation,
    reviewerValidation,
    rollbackState: createCopilotOnlyRollbackState('ROLLBACK_READY', verifiedCopilotSource)
  });
}
