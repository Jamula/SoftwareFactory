# MCP Server and Multi-Agent Isolation Connector (`M01.10` / `#197`, `M02.06` / `#136`, `#182`)

This document defines SoftwareFactory's versioned, read-only, deterministic **MCP Server and Multi-Agent Connector** (`tools/engineering-factory/mcp-agent-connector.mjs`, `CONNECTOR_PROTOCOL_VERSION = "1.0.0"`, `MCP_PROTOCOL_VERSION = "2025-06-18"`), supporting both **client-hosted `stdio`** and **loopback server-hosted Streamable HTTP (`2025-06-18`)**.

> **Scope and activation status:** Shadow/read-only contract only (`M01.10` [#197](https://github.com/Jamula/SoftwareFactory/issues/197), `M02.06` [#136](https://github.com/Jamula/SoftwareFactory/issues/136)). Merging this module does not enable live external provider credentials, metered API spending, external/remote edge hosting, autonomous merge rights, or external telemetry export. HTTP binds exclusively to numeric loopback (`127.0.0.1` / `::1`); remote edge hosting, credential provisioning, owner `"go"` shadow-to-active promotion, and cross-repo federated telemetry export remain separately gated (`remoteHostingAccepted: false`).

---

## Running the MCP server (`stdio` and loopback `Streamable HTTP`)

### 1. Client-hosted `stdio` (default)

From the repository root, run `node bin/softwarefactory-mcp.mjs` (equivalent to `node bin/softwarefactory-mcp.mjs --transport stdio`) or `npm run --silent mcp`.
The executable is registered as `softwarefactory-mcp` in `package.json`.
`stdio` supports both newline-delimited JSON-RPC `2.0` messages (`<json>\n`) and `Content-Length: <bytes>\r\n\r\n<json>` header-framed JSON-RPC `2.0` messages on `stdin`/`stdout`; `stdout` is strictly reserved for protocol frames and diagnostics route only to `stderr`.
No additional npm runtime dependency is needed.

### 2. Loopback server-hosted Streamable HTTP (`2025-06-18`)

To run the local Streamable HTTP server bound exclusively to numeric loopback (`127.0.0.1` default, or `::1`):

```bash
node bin/softwarefactory-mcp.mjs --transport http --host 127.0.0.1 --port 3847
```

Under **Aspire `17.0.0`** (`apphost.cs`), the explicit-start `softwarefactory-mcp-http` resource (`builder.AddNodeApp("softwarefactory-mcp-http", ".", "./bin/softwarefactory-mcp.mjs").WithArgs("--transport", "http").WithExplicitStart()`) exports sanitized low-cardinality `factory.evaluate` telemetry over authenticated loopback OTLP (`local-otel-sdk.mjs`) when started explicitly without affecting default `synthetic-shadow` smoke runs.

Programmatic exports in `tools/engineering-factory/mcp-agent-connector.mjs`:
- `createMcpHttpServer({ host, port, context, allowedHosts, allowedOrigins, observe, env })`: Node `node:http` server enforcing numeric loopback bind (`127.0.0.1` or `::1`; non-loopback binds throw `NON_LOOPBACK_BIND_FORBIDDEN`), DNS-rebinding `Host`/`Origin` allowlists, `64 KiB` (`413`) streaming payload ceiling, and clean socket + OTLP shutdown.
- `handleMcpFetchRequest(request, options)`: Stateless Web-Standard `Request` → `Response` handler (`POST /mcp`, stateless `405` on `GET /mcp` and `DELETE /mcp`, and read-only `GET /healthz`).

### 3. Client configuration (`.vscode/mcp.json` and Copilot CLI)

`.vscode/mcp.json` registers both client-hosted `stdio` (`softwarefactory`) and loopback Streamable HTTP (`softwarefactory-http`):

```json
{
  "servers": {
    "softwarefactory": {
      "type": "stdio",
      "command": "node",
      "args": ["bin/softwarefactory-mcp.mjs", "--transport", "stdio"]
    },
    "softwarefactory-http": {
      "type": "http",
      "url": "http://127.0.0.1:3847/mcp"
    }
  }
}
```

For Copilot CLI, add entries to `~/.copilot/mcp-config.json`, replacing the
path with the absolute path to this checkout. The HTTP entry requires the
loopback server command above (or the explicit-start Aspire resource) to be
running first:

```json
{
  "mcpServers": {
    "softwarefactory": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/SoftwareFactory/bin/softwarefactory-mcp.mjs", "--transport", "stdio"],
      "tools": ["*"]
    },
    "softwarefactory-http": {
      "type": "http",
      "url": "http://127.0.0.1:3847/mcp",
      "tools": ["*"]
    }
  }
}
```

Other MCP clients, including Copilot App, Copilot Coding Agent, Claude
Code, Codex, and .NET `IChatClient` MCP integrations, can connect over local `stdio` or loopback `http://127.0.0.1:3847/mcp`. External/remote edge hosting for cloud consumers without a local endpoint remains incomplete pending separate owner hosting and auth approval.

### 4. Repository-scoped enrollment & onboarding lifecycle boundaries

Both `stdio` and `http` enroll only `Jamula/SoftwareFactory` (repository ID `1471342715`) by default; repository names alone never authorize access (`UNAUTHORIZED_REPOSITORY`, `CROSS_REPO_ACCESS_DENIED`, `REPOSITORY_IDENTITY_MISMATCH`). To evaluate an enrolled target repository (for example, during repo-scoped onboarding), a trusted local operator sets `SOFTWAREFACTORY_MCP_AUTHORIZED_REPOSITORIES` in the server process environment to a JSON array of authorized repository entries. This replaces the default list, so include the factory entry if it is also needed. Invalid enrollment prevents the server from starting; MCP requests cannot self-enroll repositories, and credentials are rejected in enrollment metadata (`SECRET_MATERIAL_REJECTED`).
For nonempty lane plans, the operator must also supply `trustedFiles` on the enrollment entry: an inventory of exact, trusted repository file paths, not directories or glob patterns.

```json
[
  { "repositoryId": 1471342715, "repository": "Jamula/SoftwareFactory" },
  { "repositoryId": 22001100, "repository": "Synthetic/Consumer", "coverage": { "line": 97, "branch": 92 } }
]
```

Current read-only lifecycle boundaries (intentionally fail-closed):
- **Owner `"go"` promotion remains outside MCP:** `build_consumer_onboarding_plan` produces Stage 0/1 shadow plans (`mode: "disabled"`, `killSwitch: true`, `autoActivate: false`, `allowDirectMergeOrPolicyWrite: false`). No MCP tool activates autonomous dispatch or mutates repository policy; human owner approval on GitHub is required.
- **Per-repo board reads require explicit read-only transport injection:** `get_factory_board_snapshot` (the canonical board/status tool) binds strictly to the enrolled `repositoryId` and defaults to `BOARD_TRANSPORT_REQUIRED` (`0` live network calls in the default CLI).
- **No cross-repo telemetry export over MCP:** `select_scoped_guidance_and_lessons` isolates guidance and lessons per `repositoryId` (`CROSS_REPO_DATA_REJECTED` on cross-repo content), and OTLP export is restricted to authenticated local loopback (`telemetryExportAllowed: false`). Cross-repo sanitized KPI/Kaizen receipt ingestion is tracked separately outside this read-only connector.

### 5. Implemented local proof vs. owner-gated live proof

| Boundary | Implemented local proof | Not implemented or accepted as live proof |
| --- | --- | --- |
| HTTP transport | Numeric loopback bind only; strict `Host` / `Origin` checks, credential-header rejection, `Content-Type` enforcement, read-only `/healthz`, and a `65,536` UTF-8-byte ceiling are covered by offline and live-loopback tests. | Any non-loopback listener, public DNS/edge route, reverse proxy, TLS termination, or remote reachability. `remoteHostingAccepted` remains `false`. |
| Client E2E | The stdio subprocess path and Streamable HTTP initialize / `tools/list` / read-only tool-call flow are tested. The HTTP client subprocess runs from an unrelated temporary working directory without importing or copying this repository; this is topology evidence, not remote-host proof. | A cloud or zero-local-checkout consumer reaching an owner-operated endpoint. No endpoint or client has been selected. |
| Provider reads | Default board access performs no provider calls and returns `BOARD_TRANSPORT_REQUIRED`; an injected synthetic transport is repository-bound, and identity spoofing cannot call it. | Live GitHub or other provider calls, credential provisioning, repository scopes, or a trusted production transport injection. |
| Telemetry | Synthetic traces, metrics, and correlated logs are accepted only through authenticated loopback OTLP. Cross-repo consent is default-off and an enabled request fails closed as `CROSS_REPO_LEARNING_TRANSPORT_UNAVAILABLE`. | A cross-repository telemetry destination, field allowlist, retention policy, authenticated export path, or live receipt claim. |

The Streamable HTTP boundary treats the validated URL authority as the host
for Web-Standard `Request` handlers. A node HTTP request without `Host` is
rejected, while native local clients may omit `Origin`; any supplied `Origin`
or `Host` must match a loopback allowlist, and `Sec-Fetch-Site: cross-site` is
always rejected. The exact request ceiling is also proven: `65,536` bytes are
accepted when the JSON-RPC envelope is valid and `65,537` bytes fail with
`413 PAYLOAD_TOO_LARGE`, including chunked streams.

### 6. Exact host and deployment readiness record

The local proof was last reviewed against `15196c3a8f44df36cba9c297d2d1de848a831eb8`
on current `main`, including the offline client and owner-gate checks merged by
[#273](https://github.com/Jamula/SoftwareFactory/pull/273) at
`a7f2fa1b11012972231a6ccd036a43456e3fb559`. The supported readiness state is
exactly:

- **Local stdio:** supported, including newline and `Content-Length` framing.
- **Local Streamable HTTP:** supported only on `127.0.0.1` or `::1`; the
  zero-checkout client completes initialize, tool discovery, and a blocked
  board read without a provider transport.
- **Remote host:** not accepted or deployed; no operator, endpoint, DNS name,
  TLS/termination trust model, client allowlist, or operational owner is
  approved.
- **Remote authentication:** not accepted or provisioned; no Bearer issuer,
  scopes, storage, distribution, rotation, or revocation is approved. The
  current loopback listener rejects supplied credential headers.
- **Remote client E2E:** deferred; no owner-selected cloud/consumer client,
  repository enrollment, endpoint, or bounded test window exists.
- **Live provider and telemetry:** deferred; no live provider call or
  cross-repository export is authorized, and the default CLI performs neither.

This record proves local behavior only. It must not be cited as a remote
hosting receipt, deployment receipt, authentication receipt, provider receipt,
or telemetry-export receipt.

### Local verification command

Re-run the zero-copy local client proof and focused security boundaries without network access:

```bash
node --test tests/engineering-factory/mcp-agent-connector.test.mjs
```

No test in this package authorizes a live endpoint. Record each of the following owner decisions before any corresponding live proof:

1. **Remote hosting:** approve the hosting operator/provider, exact endpoint and DNS ownership, bind/TLS/termination and reverse-proxy trust model, strict `Host` / mandatory-`Origin` allowlists, allowed client classes and repository IDs, a `$0` spend ceiling, and the operational owner. Keep `remoteHostingAccepted: false` until the approval names the deployed boundary.
2. **Authentication:** approve Bearer as the remote scheme or select an alternative; name the credential issuer, repository-specific scopes, distribution/rotation/revocation process, and secret-storage owner. Credential material is never stored in this repository or inferred from repository names.
3. **Remote client E2E:** approve the specific client/consumer, enrolled repository identity, endpoint, bounded test window, expected read-only calls, and failure cases. Only then may a separately secured remote endpoint replace the current loopback configuration for that test.
4. **Provider access:** separately approve live read-only board/provider calls, permitted APIs, credential scopes, accountable operator, target repositories, and the `$0` hard stop. The default CLI remains transport-free unless and until that exact injection is implemented and reviewed.
5. **Cross-repo telemetry:** obtain separate per-repository owner consent naming only sanitized aggregate fields, destination, retention, access, revocation, transport security, and the consuming owner. This consent is distinct from delivery `"go"` and does not activate when only the local loopback OTLP tests pass.

---

## Architectural Boundaries

1. **External deterministic merge authority (`externalMergeAuthorityOnly: true`):**
   - No AI model, MCP tool, `.NET` `AIAgent`, Codex action, or Claude session can merge a pull request, issue a synthetic approval, or edit protected control-plane files (`FORBIDDEN_CONTROL_PLANE_PATHS`, including `.github/workflows`, `.lock.yml`, `.github/rulesets`, `.github/softwarefactory-policy.json`, `config/policy`, `core.mjs`, `protected-squash.mjs`, `coverage-evidence.mjs`, `platform-merge-gates.mjs`, `review-history.mjs`, `review-batch.mjs`, `budget.mjs`, and `mcp-agent-connector.mjs`).
   - All merge-eligibility decisions remain outside every agent loop in `tools/engineering-factory/core.mjs` (`evaluate`) and `tools/engineering-factory/protected-squash.mjs` (`guardedSquashEvidence`) feeding **GitHub Native Squash Merge Queue**.
2. **Read-only stateless JSON-RPC `2.0` surface:**
   - Payloads are capped at `65,536` UTF-8 bytes (`MAX_MCP_REQUEST_BYTES`), rejecting oversized envelopes (`-32600`) and malformed JSON (`-32700`) before evaluation.
   - All inputs pass Proxy-first (`types.isProxy(v)` checked prior to `Array.isArray(v)`), prototype-exact (`Object.prototype` / `Array.prototype`), own-enumerable-data-descriptor validation so untrusted getters, Proxies, sparse arrays, and `__proto__` gadgets never execute.
   - Every exposed tool carries `annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }`.

---

## JSON-RPC `2.0` MCP Protocol Surface & Framed Stdio Transport

`handleMcpConnectorRequest(rawOrObject, context)` handles standard JSON-RPC `2.0` envelopes, optional validated `_meta` request metadata (`initialize`, `ping`, `tools/list`, and `tools/call`), and notifications (`id === undefined` always returns `null` without unsolicited error responses, even when notification `params` are invalid).

`processMcpFramedMessages(lines, context)` provides a deterministic, bounded newline-delimited JSON-RPC `2.0` batch/stdio processor ready for MCP stdio pipes (`.NET` `IChatClient` MCP clients, `openai/codex-action`, and `anthropics/claude-code-action`):

- Accepts either a dense plain array of single-line JSON strings or a `\n` / `\r\n`-delimited stream chunk, enforcing `MAX_MCP_FRAMED_LINES = 100` (`FRAMED_BATCH_LIMIT_EXCEEDED` above `100` lines), rejecting empty batches (`EMPTY_FRAMED_BATCH`) and embedded `\r` / `\n` frame-injection characters (`EMBEDDED_NEWLINE_IN_FRAME`), and validating `context` fail-closed (`INVALID_CONNECTOR_CONTEXT`).
- Enforces `MAX_MCP_REQUEST_BYTES = 65,536` UTF-8 bytes per line (`-32600` `PAYLOAD_TOO_LARGE` without parsing oversized frames), omits responses for JSON-RPC notifications, and escapes `\u2028` / `\u2029` so every entry in `responses` (and `framedOutput`) is guaranteed newline-free.

`startMcpStdioServer({ input, output, env, context })` streams both newline-delimited JSON-RPC `2.0` frames and `Content-Length: <bytes>\r\n\r\n<json>` header-framed messages over `input` / `output` (defaulting to `process.stdin` / `process.stdout`), enforces `MAX_MCP_REQUEST_BYTES` and fatal UTF-8 decoding before parsing, preserves request ordering under backpressure, awaits write completion callbacks and observes stream errors/closure across the server lifetime, omits notification responses, and keeps `output` strictly reserved for JSON-RPC frames. `runMcpCli({ input, output, stderr, env, argv })` and `runMcpStdioCli({ input, output, stderr, env })` back `bin/softwarefactory-mcp.mjs` with bounded enrollment validation and `stderr`-only diagnostics.

`handleMcpFetchRequest(request, options)` and `createMcpHttpServer(options)` implement stateless **MCP Streamable HTTP (`2025-06-18`)** bound strictly to numeric loopback (`127.0.0.1` / `::1`):
- `POST /mcp`: Enforces loopback `Host` + `Origin` allowlists (`403` `NON_LOOPBACK_HOST_FORBIDDEN` / `FORBIDDEN_ORIGIN` / `CROSS_SITE_REQUEST_FORBIDDEN`), rejects `Authorization` and `Proxy-Authorization` headers (`403` `CREDENTIAL_HEADER_FORBIDDEN`), validates `MCP-Protocol-Version: 2025-06-18` (`400`), `Accept` (`406`), `Content-Type: application/json` (`415`), and streaming `64 KiB` body bounds (`413` `PAYLOAD_TOO_LARGE`), returns `202 Accepted` with empty body on JSON-RPC notifications, `400` on malformed JSON / invalid JSON-RPC envelopes, `404` `SESSION_NOT_FOUND` on stateful `Mcp-Session-Id` headers, and `200 OK` `application/json` on valid JSON-RPC requests.
- `GET /mcp` & `DELETE /mcp`: Return `405 Method Not Allowed` (`Allow: POST`) per stateless MCP `2025-06-18` specification.
- `GET /healthz`: Returns sanitized read-only status (`loopbackOnly: true`, `remoteHostingAccepted: false`, `allowDirectMergeOrPolicyWrite: false`).

| Method | Purpose | Response Contract |
| --- | --- | --- |
| `initialize` | Negotiate MCP `2025-06-18` capabilities | Returns `{ protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "softwarefactory-mcp-connector", version: "1.0.0" } }` |
| `ping` | Liveness check | Returns `{}` |
| `tools/list` | Enumerate read-only tools | Returns the 8 read-only tool descriptors and their input schemas |
| `tools/call` | Invoke a read-only tool | Returns `{ isError, content: [{ type: "text", text }], structuredContent }`; fails closed with `CONNECTOR_STOPPED` if `context.killSwitch` or `context.stop` is active |

### Read-Only Tools (`tools/call`)

1. **`get_repo_knowledge_map`**:
   - Validates `repositoryId` (and optional `repository` / `revision`) against `context.authorizedRepositories`. Cross-repository queries, missing authorization contexts, `defaultBranch` conflicts between enrollment and `projectConfig` (`BRANCH_METADATA_CONFLICT`), or `Jamula/SoftwareFactory` repository-ID mismatches (`1471342715`) fail closed (`UNAUTHORIZED_REPOSITORY`, `CROSS_REPO_ACCESS_DENIED`, `REPOSITORY_IDENTITY_MISMATCH`).
   - Requires an explicit safe-integer freshness clock from `args.nowMs` or `context.nowMs` (never substituting `generatedAtMs`), failing closed with `FRESHNESS_TIMESTAMP_REQUIRED` if omitted or `CLOCK_MISMATCH` if caller and trusted context disagree.
   - Enforces `98%` line / `95%` branch coverage floors on `Jamula/SoftwareFactory` and `95%` line / `90%` branch (or stricter consumer policy, such as `97%/92%`) on enrolled consumers (`COVERAGE_FLOOR_VIOLATION` on any attempt to lower floors).
   - Returns sanitized lane ownership, component boundaries (via `softwareFactoryCatalog` with `tests/engineering-factory/mcp-agent-connector.test.mjs` included in the test inventory, or `validateProjectConfig` + `validateKnowledgeMap`), and immutable `architectureInvariants`.
2. **`evaluate_gate_status`**:
   - Enforces the enrolled repository's `coverageThresholds` (including stricter consumer gates such as `97%/92%`, plus `98%/95%` on `Jamula/SoftwareFactory` and `95%/90%` baseline) against `args.policy` (`mode: "candidate"`) and `args.evidence.policy` (`mode: "protected-squash"`) before delegating to `evaluate` (`core.mjs`) or `guardedSquashEvidence` (`protected-squash.mjs`).
   - Stamps `externalMergeAuthorityOnly: true`, `liveMerge: false`, and `allowDirectMergeOrPolicyWrite: false` on every response.
3. **`get_bounded_work_item_context`**:
   - Validates W3C Trace Context `traceparent` (`00-<32 lowercase hex>-<16 lowercase hex>-<2 lowercase hex>`, rejecting all-zero `traceId` or `parentId` with `INVALID_TRACEPARENT`).
   - Rejects (`secretHandling: "reject"`, default) or redacts (`secretHandling: "strip"`) secret-like tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `sk-`, `sk-ant-`, and case-insensitive HTTP `Bearer ` schemes such as `Bearer`, `BEARER`, `bEaReR`) in text fields without false-positiving hyphenated English terms such as `task-1` or `risk-class`, and unconditionally rejects secret-bearing `ownedPaths` or `additionalForbiddenPaths` in both `"reject"` and `"strip"` modes (`SECRET_TOKEN_REJECTED`).
   - Rejects any `ownedPaths` overlapping `FORBIDDEN_CONTROL_PLANE_PATHS` or `.lock.yml` (`FORBIDDEN_CONTROL_PLANE_PATH`), returning bounded `{ ownedPaths, forbiddenControlPlanePaths, maxRepairIterations }`.
4. **`validate_provider_isolation`**:
   - Executes `validateMultiAgentConnectorConfig(arguments)` for `github-copilot`, `openai-codex`, or `anthropic-claude` adapters.
5. **`plan_disjoint_lanes`**:
   - Wraps `planLanes` (`tools/engineering-coordinator/planner.mjs`) to verify non-overlapping lane ownership, DAG dependencies, protected-path exclusions, and exact enrolled `trustedFiles` inventories without dispatching agents.
6. **`build_consumer_onboarding_plan`**:
   - Wraps `buildReadOnlyOnboardingPlan` and optional `evaluateConsumerOnboardingSuccess` (`tools/engineering-factory/consumer-onboarding.mjs`), binding outcomes to enrolled identity, stricter coverage floors, and discovered repository security gates without enrolling or activating a consumer.
7. **`select_scoped_guidance_and_lessons`**:
   - Wraps `selectScopedGuidanceAndLessons` (`tools/engineering-factory/curated-lessons.mjs`) within the enrolled repository, revision, clock, and coverage floors; selection is not authorization.
8. **`get_factory_board_snapshot`**:
   - Wraps `fetchFactoryBoardSnapshot` (`tools/engineering-factory/factory-board.mjs`) for read-only milestone, issue, PR, and Merge Queue inspection when a trusted read-only `boardTransport` is explicitly injected into `startMcpStdioServer`. The default CLI makes zero live provider calls and fails closed (`BOARD_TRANSPORT_REQUIRED`) when no transport is injected; board data does not authorize actions.

---

## `.NET 11` `Microsoft.Extensions.AI` (`IChatClient`) & `Microsoft.Agents.AI` Bridge

In `M02`, inner specialist orchestration runs on `.NET 11` with **Microsoft Agent Framework** (`Microsoft.Agents.AI` and `Microsoft.Agents.AI.Workflows` `1.28.0+` GA, paired with `Microsoft.Agents.AI.GitHub.Copilot` and local **Aspire 17** `ActivitySource` OTLP spans):

- `Microsoft.Extensions.AI.IChatClient` and `AIAgent` workers consume SoftwareFactory's MCP tools as read-only context providers (`adapter: "microsoft-agents-ai-ichatclient"` or `"microsoft-extensions-ai-ichatclient"`).
- Note that GitHub Models was retired in July 2026; `IChatClient` pipelines bind only to supported Copilot (`Microsoft.Agents.AI.GitHub.Copilot`) or separately owner-authorized vendor adapters that pass `validateMultiAgentConnectorConfig`.
- Local OpenTelemetry spans stay confined to the authenticated loopback Aspire Dashboard; third-party cloud tracing remains disabled (`telemetryExportAllowed: false`).

---

## Provider Isolation Rules & `$0` Unapproved Spend Gate

Every connector configuration must declare `externalMergeAuthorityOnly: true`, `allowDirectMergeOrPolicyWrite: false`, and `unapprovedSpendUsdCents: 0` (`UNAPPROVED_SPEND_FORBIDDEN` otherwise). Raw credential tokens and separator-normalized / compact case-insensitive credential and authorization keys (`authorization`, `authheader`, `access_token`, `api_key`, `APIKey`, `APIKEY`, `CLIENTSECRET`, `token`, and any `*token` alias except MCP `progressToken`, including `GH_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `GITHUB_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, etc.) across configs, `env`, and MCP `_meta` are rejected fail-closed (`SECRET_MATERIAL_REJECTED` / `INVALID_MCP_META`). Included subscription / OAuth capacity is represented exclusively via boolean metadata (`includedQuotaVerified === true` or `oauthEntitlementVerified === true`, rejecting `false` with `OAUTH_ENTITLEMENT_UNVERIFIED` and non-booleans with `INVALID_OAUTH_ENTITLEMENT`).

| Provider Family | Supported Adapters | Mandatory Isolation & Budget Invariants |
| --- | --- | --- |
| `github-copilot` (default) | `copilot-cloud-agent`, `microsoft-agents-ai-ichatclient`, `microsoft-extensions-ai-ichatclient` | `includedQuotaVerified === true`, `overageHardStopUsdCents === 0` (GitHub Billing `$0` overage hard-stops on AI Credits, Premium Requests, and Cloud Sandboxes/Actions), `unapprovedSpendUsdCents === 0`, optional `oauthEntitlementVerified === true`. |
| `openai-codex` | `openai-codex-action`, `openai-agents-sdk`, `microsoft-extensions-ai-ichatclient` | `ownerAuthorized === true`, `unapprovedSpendUsdCents === 0`, `includedQuotaVerified === true` or `oauthEntitlementVerified === true` (or explicit `authorizedSpendCapUsdCents > observedSpendUsdCents` with verified remaining cap), `env.OPENAI_AGENTS_DISABLE_TRACING === "1"` (fails closed with `EXTERNAL_TRACING_NOT_DISABLED` if missing or not `"1"`), `externalTelemetryDisabled === true`, and `trustedBaseConfigRestored === true` (restoring `.codex/` configuration from the trusted base branch before execution so untrusted PR branches cannot tamper with sandbox or network settings). |
| `anthropic-claude` | `claude-code-action`, `claude-agent-sdk`, `microsoft-extensions-ai-ichatclient` | `ownerAuthorized === true`, `unapprovedSpendUsdCents === 0`, `includedQuotaVerified === true` or `oauthEntitlementVerified === true` (or explicit `authorizedSpendCapUsdCents > observedSpendUsdCents` with verified remaining cap; OAuth/API secrets never embedded in metadata), `preToolUseOnFailure === "block"` (fails closed with `PRE_TOOL_HOOK_NOT_FAIL_CLOSED` if `"ignore"` or omitted), `externalTelemetryDisabled === true`, `trustedBaseConfigRestored === true`, and optional `SessionStore` `sessionCheckpoint` integrity requiring `serializedState` bytes (`CHECKPOINT_STATE_MISSING` if omitted), `64`-hex SHA-256 cryptographic digest verification, and matching `40`-hex `headSha`. |

---

## Heterogeneous Cross-Model Independent Review & Specialist Fallback

`evaluateCrossModelReviewEligibility(input)` validates heterogeneous multi-vendor review (`mode: "independent-review"`, default) and specialist worker fallback (`mode: "specialist-fallback"`):

- **True cross-model independence:** Requires `reviewerProvider !== authorProvider` OR case-normalized `reviewerModelFamily !== authorModelFamily` (`SELF_MODEL_REVIEW_FORBIDDEN` on self-model review, and `SELF_IDENTITY_REVIEW_FORBIDDEN` if optional `authorIdentity` and `reviewerIdentity` match).
- **Dual harness & entitlement verification:** Validates both `authorConfig` and `reviewerConfig` through `validateMultiAgentConnectorConfig` (reporting `failedSide: "author" | "reviewer"`), checks provider alignment (`PROVIDER_CONFIG_MISMATCH`), role separation (`INVALID_AUTHOR_ROLE`, `INVALID_REVIEWER_ROLE`), exact candidate `headSha` binding (requiring `input.headSha`, `authorConfig.headSha`, and `reviewerConfig.headSha` to all be present and identical in `"independent-review"` mode via `CANDIDATE_HEAD_SHA_REQUIRED` / `CROSS_MODEL_HEAD_MISMATCH`, while preserving optional aligned `headSha` in `"specialist-fallback"`), verified subscription/OAuth metadata (`oauthEntitlementVerified === true` or `includedQuotaVerified === true` or remaining `authorizedSpendCapUsdCents`) with zero raw secrets (`SECRET_MATERIAL_REJECTED`), and `$0` unapproved spend.
- **Sole external merge authority & instant rollback:** Requires `externalMergeGateAuthoritative === true` (`EXTERNAL_MERGE_AUTHORITY_REQUIRED`), keeps `tools/engineering-factory/core.mjs` and `tools/engineering-factory/protected-squash.mjs` as the sole merge authority (`syntheticApprovalAllowed: false`, `liveMerge: false`), and attaches a frozen Copilot-only fallback via `createCopilotOnlyRollbackState` (activating immediately on `rollbackToCopilotOnly`, `killSwitch`, `stop`, or any harness/isolation failure without fabricating Copilot budget evidence).

---

## Instant Rollback to Copilot-Only Execution

`createCopilotOnlyRollbackState(reason, verifiedCopilotBudget)` provides deterministic single-step rollback whenever an external vendor adapter experiences quota exhaustion, hook/tracing misconfiguration, or operator revocation:

- Immediately sets `externalConnectorsEnabled: false` and `disabledProviders: ["openai-codex", "anthropic-claude"]`.
- Preserves `activeProviderFamily: "github-copilot"` without fabricating Copilot budget evidence: when previously verified Copilot budget evidence (`includedQuotaVerified === true`, `overageHardStopUsdCents === 0`, `unapprovedSpendUsdCents === 0`) is supplied, `fallbackConfig` remains execution-ready (`budgetVerified: true`, `budgetRevalidationRequired: false`); when omitted or unverified, `fallbackConfig` sets `includedQuotaVerified: false`, `overageHardStopUsdCents: null`, and `budgetRevalidationRequired: true` so `validateMultiAgentConnectorConfig` fails closed until Copilot budget is re-verified.
- Automatically redacts any accidental secret-like token in `reason` to `REDACTED_ROLLBACK_REASON`.

## Local Validation

```bash
npm run test:coverage
```
