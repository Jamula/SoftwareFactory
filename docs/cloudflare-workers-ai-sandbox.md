# Cloudflare Workers AI sandbox

This is a disabled, isolated experiment for [#280](https://github.com/Jamula/SoftwareFactory/issues/280), not an approved consumer rollout or dispatch integration. It requires separate owner authorization for Durable Objects, credentials, deployment, paid-service exposure, and each repository's activation, plus the independent security review required by the engineering standards. Do not deploy or enable on a paid plan. No workflow deploys it.

## Contract and limitations

Each repository gets its own Worker named `sf-ai-<GitHub repository ID>`, its own Worker secret and SQLite-backed Durable Object namespace. Repository ID is mandatory, including for repositories whose ID is not yet known. Both `x-repository` and `x-repository-id` must exactly match the Worker configuration; the secret authenticates the caller, while those headers do **not** independently prove GitHub identity. Issue unique random secrets to authorized callers per repository. Never share a namespace, Worker, secret, configuration or inference context between repositories. The two example configs use **synthetic IDs**, not actual GitHub IDs.

`GET /health` is public and read-only; it only reports whether the switch is set, not readiness or authorization. `POST /task` requires `LIVE_ENABLED=true`, the exact identity, `Authorization: Bearer <secret>`, current budget evidence, and `Content-Type: application/json`. The only accepted bodies are `{"fixture":"positive"}` and `{"fixture":"negative"}`. There is no arbitrary prompt, code, consumer data, model selection, streaming, or paid fallback. The fixed, short public strings go to Cloudflare's native `@cf/huggingface/distilbert-sst-2-int8` sentiment classifier; the response contains only `OK` and `POSITIVE` or `NEGATIVE`. Output is not deterministic even though admission is. This classifier has no generated output tokens; no arbitrary output text is returned. The body is capped at 128 bytes and three seconds, quota reservation at three seconds, and the model response at five seconds. A timeout does **not** guarantee the remote inference was cancelled or unbilled.

The per-Worker Durable Object atomically reserves one call and 512 input-token **reservation units** before inference. The 512-unit reserve is the [published upstream DistilBERT tokenizer's maximum input length](https://huggingface.co/Intel/distilbert-base-uncased-finetuned-sst-2-english-int8-static/raw/main/tokenizer_config.json), not a measurement or a Cloudflare-enforced token count. Both `MAX_CALLS_PER_DAY` (1–100) and `MAX_RESERVED_INPUT_TOKENS_PER_DAY` (512–51200) must be configured; exhaustion returns 429. Failed, timed-out, and invalid-output model calls still consume their reservations. Deleting a namespace, changing Worker identity, or restoring old storage can reset accounting and is prohibited during an active day. The Worker does not use Workers KV: its eventual consistency cannot enforce a concurrent hard limit. Namespace unavailability returns 503.

The owner must manually verify the account's Free plan and actual remaining account-wide Neurons; set `FREE_PLAN_VERIFIED_DATE` to today's UTC date, `USAGE_VERIFIED_AT` to the exact UTC verification time, and `NEURONS_REMAINING` to a positive integer no greater than 10000. Evidence expires after five minutes. These values are **operator assertions**, not a quota API, and cannot detect concurrent account-wide consumption or prove the next request fits. The counter is per-repository and does not reserve the account's shared quota. Therefore the only acceptable cost boundary is an independently verified **Workers Free plan with no paid or prepaid fallback**, whose provider-enforced free limit must stop overage. If plan, prepaid billing, remaining usage, actual pricing, included capacity, model availability, token bounds, or free-limit behavior is unknown, do not enable. The Worker cannot itself verify these account controls. Cloudflare documents [10,000 account-wide Neurons/day](https://developers.cloudflare.com/workers-ai/platform/pricing/), [Free-plan Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/pricing/), and [remote AI even during local Wrangler development](https://developers.cloudflare.com/workers-ai/configuration/bindings/). Confirm current provider terms before use.

No application logs or telemetry are emitted. Responses expose only fixed reason codes, never request text, secret, provider error, or model output. Counts and token reservations are the only persisted data. Do not turn on request-body logging, Cloudflare AI Gateway logging, external telemetry, or any consumer prompt source. After every experiment disable the switch; delete no quota state until its UTC day has ended.

## Offline validation

Run from the repository root with Node.js 26.13.1:

```powershell
node --test --experimental-test-coverage --test-coverage-include="tools/cloudflare-ai/*.mjs" --test-coverage-lines=98 --test-coverage-branches=95 tests\engineering-factory\cloudflare-ai.test.mjs
```

This uses Node's in-memory SQLite and a mock AI binding; it makes no Cloudflare calls. The general Node suite also includes the contract tests, but its existing coverage inventory does not include this separate Worker; run the explicit coverage command above as well. Wrangler is not required for offline tests.

## Owner-only preparation, preview, and deployment

These are instructions, **not authorization** to perform any action. Require a separately approved Free-plan account and verified zero-overage controls before even a disabled deployment, then approve each repository independently. Never paste secrets into a command, file, chat, logs, or configuration. From the repository root, an owner with a locally installed, reviewed Wrangler CLI can check:

```powershell
wrangler --version
wrangler whoami
```

If `wrangler whoami` is unavailable or not authenticated, stop: the owner must install/sign in to Wrangler and verify the intended account and plan. Do not add an account ID or token to this repository. Do not continue to deployment based on local tests alone.

For each approved repository, run the following separately, replacing only the repository value. The GitHub lookup returns its real immutable ID; stop on lookup failure. The generated, gitignored file is per-repository and remains disabled:

```powershell
$repo = 'Jamula/SoftwareFactory' # repeat separately for Jamula/Spellbook only after its own approval
$id = gh api "repos/$repo" --jq .id
if ($LASTEXITCODE -ne 0 -or $id -notmatch '^[1-9][0-9]*$') { throw 'Repository ID unavailable' }
$config = "tools\cloudflare-ai\.local-$id.json"
if (Test-Path $config) { throw 'Config already exists; inspect it rather than overwriting' }
$c = Get-Content tools\cloudflare-ai\wrangler.softwarefactory.example.jsonc -Raw | ConvertFrom-Json
$c.name = "sf-ai-$id"
$c.vars.REPOSITORY = $repo
$c.vars.REPOSITORY_ID = "$id"
$accountId = Read-Host 'Exact approved Cloudflare account ID'
if ($accountId -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid account ID' }
$c | Add-Member -NotePropertyName account_id -NotePropertyValue $accountId
$c | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $config
```

The account ID is stored only in the ignored local config. Confirm it against the separately approved account; neither the repository name nor a local config proves account ownership.

For each config, locally bundle and preview **disabled only**:

```powershell
wrangler deploy --config $config --dry-run --outdir "$env:TEMP\sf-ai-$id-dryrun"
wrangler dev --config $config --local
# In a second terminal:
Invoke-RestMethod http://127.0.0.1:8787/health
```

Stop the preview with Ctrl+C. `wrangler dev` is not an offline inference simulator: never enable it or call `/task` in preview without the same explicit live authorization and verified budget controls as deployment.

Only after separate owner approval, create the **disabled** Worker and its private secret, independently for each config. `secret put` prompts interactively; use a different cryptographically random printable secret of 32–128 characters per Worker.

```powershell
wrangler deploy --config $config
wrangler secret put REQUEST_SECRET --config $config
```

For a separately authorized live test, immediately after verifying the real plan and remaining usage, enter the real positive remaining Neuron count at the prompt. Set the UTC evidence time **when the usage was verified**, not later. Adjust limits downward if required by the owner; never exceed included capacity. This is a new explicit deployment and is not automated:

```powershell
$remaining = Read-Host 'Verified remaining account Neurons (1-10000)'
if ($remaining -notmatch '^[1-9][0-9]*$' -or [int]$remaining -gt 10000) { throw 'Invalid evidence' }
$c = Get-Content $config -Raw | ConvertFrom-Json
$c.vars.FREE_PLAN_VERIFIED_DATE = [DateTime]::UtcNow.ToString('yyyy-MM-dd')
$c.vars.USAGE_VERIFIED_AT = [DateTime]::UtcNow.ToString('o')
$c.vars.NEURONS_REMAINING = $remaining
$c.vars.LIVE_ENABLED = 'true'
$c | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $config
wrangler deploy --config $config
```

Record the actual Worker URL returned by Wrangler, and provide its own request secret interactively; never use one Worker's secret against another. Only run this within the five-minute evidence window:

```powershell
$url = Read-Host 'Worker URL'
$secure = Read-Host 'Repository-scoped request secret' -AsSecureString
$plain = [System.Net.NetworkCredential]::new('', $secure).Password
try {
  Invoke-RestMethod -Method Post -Uri "$url/task" -ContentType 'application/json' `
    -Headers @{ Authorization = "Bearer $plain"; 'x-repository' = $repo; 'x-repository-id' = "$id" } `
    -Body '{"fixture":"positive"}'
} finally { Remove-Variable plain,secure -ErrorAction SilentlyContinue }
```

### Stop one repository

The offline stop creates a separate `.local-stopped-<repository ID>.json` in the same directory; it never replaces the source or an existing different output. It writes an exclusively created `.local-stop-tmp-<random ID>.json` first, then publishes using a hard link without replacing an existing entry; a filesystem without hard-link support fails closed. An interruption may leave the ignored temporary file, which also contains the account ID and must not be committed. Repeating it with the same input is idempotent; an existing different output requires owner investigation. It requires the exact Worker name, repository name, immutable repository ID and 32-character lowercase hexadecimal account ID; it rejects unrecognized config fields, environment overrides, duplicate keys, multiple repositories, mismatches and invalid targets. It needs no credentials or fresh budget evidence, makes no network calls, and leaves Durable Object state intact. Use an owner-controlled config directory and do not modify the config concurrently; the command does not synchronize with other local writers. Run it from the repository root, with the values independently verified by the owner:

```powershell
node tools\cloudflare-ai\stop.mjs $config "sf-ai-$id" $repo "$id" $accountId
if ($LASTEXITCODE -ne 0) { throw 'Offline stop failed; do not deploy' }
$stoppedConfig = Join-Path (Split-Path $config -Parent) ".local-stopped-$id.json"
```

If the command reports `OUTPUT_CONFLICT`, a prior stopped artifact may differ after re-enabling, or an interrupted write may have left a partial artifact. Do not deploy it. With all local writers stopped, independently verify the target and inspect the exact output path without following links; if it is a link or other non-regular file, stop and investigate. For a regular file, inspect its contents as potentially incomplete and archive **only that output file** to a unique, non-existing name in an owner-controlled location outside all Git checkouts, without overwriting an archive. The artifact contains the account ID and must not be committed. Do not move or alter the source, another repository's files, Worker, Durable Object namespace, migration, or quota counter. Rerun the offline command and verify the newly created stopped config before any separately authorized deployment. If the artifact or target cannot be verified, stop and investigate rather than removing or replacing it.

Set `$accountId` to the independently verified account ID, not a guessed or shared account. A successful offline command **does not stop a deployed Worker**. To stop the live Worker later, an authorized owner must first verify the authenticated Wrangler account, exact Worker and repository, that the local config and source represent the intended deployment, and that no `CLOUDFLARE_ACCOUNT_ID` or other environment override changes the target. Then, from the same directory and with no `--env` or name override, the single live-owner command is:

```powershell
node tools\cloudflare-ai\stop.mjs $config "sf-ai-$id" $repo "$id" $accountId
if ($LASTEXITCODE -ne 0) { throw 'Offline stop failed; do not deploy' }
$stoppedConfig = Join-Path (Split-Path $config -Parent) ".local-stopped-$id.json"
wrangler deploy --config $stoppedConfig
```

This deployment is a separate human approval and credential gate, not performed by the stop script. Confirm successful deployment and `GET /health` reports `liveEnabled: false`; a failed or uncertain deployment is not proof of a stop. Requests already in flight may still reach the model, and the health check alone does not establish that all old requests have drained. Do not delete the Worker, namespace, migration, or counter to stop it. A later re-enable requires a separate authorized deployment and fresh evidence.

A 401/403 denies authentication/identity, 429 denies a spent local reservation limit, and 503 denies disabled, missing/stale evidence, unavailable quota, or invalid/unavailable model output. Investigate without printing secret-bearing headers. The live Worker depends on Cloudflare, not a developer laptop; daily re-verification and enabling remain explicit owner operations, not automatic activation.
