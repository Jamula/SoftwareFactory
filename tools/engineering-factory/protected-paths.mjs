import {types} from 'node:util';

export const EXACT_PROTECTED_CONTROL_PLANE_PATHS = Object.freeze([
  'SECURITY.md',
  'docs/policy.md',
  'docs/engineering-standards.md',
  'tools/engineering-factory/core.mjs',
  'tools/engineering-factory/protected-squash.mjs',
  'tools/engineering-factory/protected-paths.mjs',
  'tools/engineering-factory/platform-merge-gates.mjs',
  'tools/engineering-factory/coverage-evidence.mjs',
  'tools/engineering-factory/budget.mjs',
  'tools/engineering-factory/anti-rogue-audit.mjs',
  'tools/engineering-factory/main-code-scanning.mjs',
  'tools/engineering-factory/cloud-agent-admission.mjs',
  'tools/engineering-factory/gh-aw-lock-verifier.mjs'
]);

export const PROTECTED_CONTROL_PLANE_PREFIXES = Object.freeze([
  ...new Set([
    '.github/workflows/',
    'config/',
    ...EXACT_PROTECTED_CONTROL_PLANE_PATHS,
    '.github/softwarefactory-policy.json',
    '.github/github-app.yml',
    'CODEOWNERS',
    '.github/CODEOWNERS',
    'docs/CODEOWNERS',
    'package.json',
    'package-lock.json',
    'global.json',
    'apphost.cs',
    'tools/engineering-factory/review-history.mjs',
    'tools/engineering-factory/pull-signals.mjs',
    'tools/engineering-factory/no-python-guard.mjs',
    'tests/engineering-factory/coverage-reporter.mjs',
    'tools/engineering-factory/review-batch.mjs',
    'tools/engineering-factory/automode-enqueuer.mjs',
    'tools/engineering-factory/main-health-audit.mjs',
    'tools/engineering-factory/gh-aw-lock-verifier.mjs',
    'tools/engineering-factory/protected-squash.mjs'
  ])
]);

const exactProtectedLowerSet = new Set(
  EXACT_PROTECTED_CONTROL_PLANE_PATHS.map(entry => entry.toLowerCase())
);
const protectedEntries = PROTECTED_CONTROL_PLANE_PREFIXES.map(path => ({
  lower: path.toLowerCase(),
  isPrefix: path.endsWith('/')
}));
const dotnetProtected = /(?:^|\/)(?:packages\.lock\.json|nuget\.config)$|\.(?:csproj|props|targets)$/;
const denseDataArray = (value, maxLen) => !types.isProxy(value) && Array.isArray(value) &&
  Object.getPrototypeOf(value) === Array.prototype && value.length <= maxLen &&
  Reflect.ownKeys(value).length === value.length + 1 &&
  Array.from({length: value.length}, (_, index) =>
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, index) ?? {}, 'value')).every(Boolean);
const plainPolicy = value => value !== null && typeof value === 'object' && !types.isProxy(value) &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

export function isSafeRepoRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(value) || value.startsWith('/') || value.endsWith('/')) return false;
  return value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..');
}

export function isProtectedControlPlanePath(path) {
  if (!isSafeRepoRelativePath(path)) return false;
  const lower = path.toLowerCase();
  if (exactProtectedLowerSet.has(lower) || lower === '.github/softwarefactory-policy.json') return true;
  if (lower.startsWith('.github/workflows/') || lower.endsWith('.lock.yml')) return true;
  return /(^|\/)(rulesets?|kill-switch|kill_switch)(\/|\.|$)/i.test(path);
}

export function isProtectedPathForPolicy(path, policy = null) {
  if (!isSafeRepoRelativePath(path)) return false;
  const lower = path.toLowerCase();
  if (isProtectedControlPlanePath(path) || dotnetProtected.test(lower) ||
      protectedEntries.some(entry =>
        entry.isPrefix ? lower.startsWith(entry.lower) : lower === entry.lower)) return true;
  if (!plainPolicy(policy)) return false;
  const pathsDescriptor = Object.getOwnPropertyDescriptor(policy, 'protectedPaths');
  if (!pathsDescriptor || !Object.hasOwn(pathsDescriptor, 'value') ||
      !denseDataArray(pathsDescriptor.value, 128)) return false;
  return pathsDescriptor.value.some(entry => {
    if (!isSafeRepoRelativePath(entry)) return false;
    const entryLower = entry.toLowerCase();
    return lower === entryLower || lower.startsWith(`${entryLower}/`);
  });
}

export const isProtectedAutomodePath = isProtectedPathForPolicy;
