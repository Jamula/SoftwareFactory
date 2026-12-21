---
name: Factory gh-aw outer orchestrator
description: Default-off GitHub Agentic Workflow outer orchestrator for SoftwareFactory
engine: copilot
if: "vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == 'Jamula/SoftwareFactory' && github.repository_id == '1471342715' && github.ref == 'refs/heads/main' && github.ref_protected == true && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715)"
on:
  workflow_dispatch:
    inputs:
      issue_number:
        description: Optional issue number for read-only dry-run evaluation
        required: false
        type: string
        default: ''
      mode:
        description: Orchestrator execution mode (shadow reconciliation, synthetic smoke, or lock verification)
        required: false
        type: choice
        default: shadow
        options:
          - shadow
          - smoke
          - verify-lock
  schedule:
    - cron: '3,13,23,33,43,53 * * * *'
  issues:
    types: [opened, edited, labeled, unlabeled, closed, reopened]
  workflow_run:
    workflows: ["Factory validation", "Windows Aspire runtime", ".NET MAF specialist agents"]
    types: [completed]
    branches: [main, "gh-readonly-queue/main/**", "u/**", "copilot/**", "dependabot/**", "renovate/**", "feature/**", "fix/**", "build/**", "chore/**", "docs/**", "release/**"]
  push:
    branches: [main]
concurrency:
  group: "gh-aw-factory-orchestrator-${{ github.ref }}"
  cancel-in-progress: false
  queue: max
  job-discriminator: "${{ github.ref }}"
checkout:
  ref: "${{ github.workflow_sha }}"
  pull-request: false
permissions:
  contents: read
  issues: read
  pull-requests: read
  actions: read
  copilot-requests: write
  id-token: none
env:
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318"
  GH_AW_DEFAULT_OTLP_ENDPOINT: ""
  GH_AW_DEFAULT_OTLP_HEADERS: ""
  GH_AW_OTLP_ENDPOINTS: "[]"
  GH_AW_OTLP_LOGS_ENABLED: "false"
  OTEL_EXPORTER_OTLP_HEADERS: ""
jobs:
  agent:
    if: "false"
    needs: [evaluate]
  evaluate:
    needs: [pre_activation]
    if: ${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == 'Jamula/SoftwareFactory' && github.repository_id == '1471342715' && github.ref == 'refs/heads/main' && github.ref_protected == true && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    outputs:
      expected_work_queue_oid: ${{ steps.shadow_eval.outputs.expected_work_queue_oid }}
      handoff_sha256: ${{ steps.shadow_eval.outputs.handoff_sha256 }}
      evaluation_completed: ${{ steps.shadow_eval.outputs.evaluation_completed }}
      evaluation_reason: ${{ steps.shadow_eval.outputs.evaluation_reason }}
    steps:
      - name: Checkout immutable protected-branch workflow revision
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: Jamula/SoftwareFactory
          ref: ${{ github.workflow_sha }}
          persist-credentials: false
      - name: Setup pinned Node runtime
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: '26.13.1'
          package-manager-cache: false
      - name: Verify gh-aw workflow lock and execute shadow evaluation
        id: shadow_eval
        env:
          FACTORY_GHAW_ENABLED: ${{ vars.FACTORY_GHAW_ENABLED }}
          FACTORY_GHAW_MODE: ${{ inputs.mode || 'shadow' }}
          FACTORY_EXPECTED_WORKFLOW_PATH: .github/workflows/factory-orchestrator.lock.yml
          FACTORY_ISSUE_NUMBER: ${{ github.event.issue.number || inputs.issue_number || '' }}
          FACTORY_PULL_NUMBER: ${{ github.event.pull_request.number || '' }}
          FACTORY_PULL_HEAD: ${{ github.event.pull_request.head.sha || '' }}
          FACTORY_WORKFLOW_RUN_ID: ${{ github.event.workflow_run.id || '' }}
          FACTORY_CHECK_HEAD: ${{ github.event.workflow_run.head_sha || '' }}
          FACTORY_WORKFLOW_HEAD_REPO_ID: ${{ github.event.workflow_run.head_repository.id || '' }}
          FACTORY_MAIN_HEAD: ${{ github.sha }}
        run: |
          set -euo pipefail
          test "$FACTORY_GHAW_ENABLED" = true
          test "$GITHUB_REPOSITORY" = Jamula/SoftwareFactory
          test "$GITHUB_REPOSITORY_ID" = 1471342715
          test "$GITHUB_REF" = refs/heads/main
          test "$GITHUB_REF_PROTECTED" = true
          test "$GITHUB_WORKFLOW_REF" = Jamula/SoftwareFactory/.github/workflows/factory-orchestrator.lock.yml@refs/heads/main
          if [ "$GITHUB_EVENT_NAME" = workflow_run ]; then
            test "$FACTORY_WORKFLOW_HEAD_REPO_ID" = 1471342715
          fi
          FACTORY_GHAW_MODE="${FACTORY_GHAW_MODE:-shadow}"
          case "$FACTORY_GHAW_MODE" in
            shadow|smoke|verify-lock) ;;
            *) echo "::error::Unsupported orchestrator mode"; exit 1 ;;
          esac
          if [ -n "$FACTORY_ISSUE_NUMBER" ] && ! printf '%s' "$FACTORY_ISSUE_NUMBER" | grep -Eq '^[1-9][0-9]{0,9}$'; then
            echo "::error::Invalid issue_number input"
            exit 1
          fi
          for numeric_id in "$FACTORY_PULL_NUMBER" "$FACTORY_WORKFLOW_RUN_ID"; do
            if [ -n "$numeric_id" ] && ! printf '%s' "$numeric_id" | grep -Eq '^[1-9][0-9]{0,15}$'; then
              echo "::error::Invalid numeric event identifier"
              exit 1
            fi
          done
          for commit_sha in "$GITHUB_WORKFLOW_SHA" "$FACTORY_PULL_HEAD" "$FACTORY_CHECK_HEAD" "$FACTORY_MAIN_HEAD"; do
            if [ -n "$commit_sha" ] && ! printf '%s' "$commit_sha" | grep -Eq '^[a-f0-9]{40}$'; then
              echo "::error::Invalid event commit SHA"
              exit 1
            fi
          done
          # Hosted runners have no node_modules. Install the locked tree before importing yaml.
          if [ ! -d node_modules/yaml ]; then
            npm ci --ignore-scripts
          fi
          test -d node_modules
          test -d node_modules/yaml
          node --input-type=module -e '
            import {readFileSync} from "node:fs";
            import {verifyEventTriggerMatrix, verifyGhAwWorkflowLock} from "./tools/engineering-factory/gh-aw-lock-verifier.mjs";
            const markdownSource = readFileSync(".github/workflows/factory-orchestrator.md", "utf8");
            const lockYamlSource = readFileSync(".github/workflows/factory-orchestrator.lock.yml", "utf8");
            const verdict = verifyGhAwWorkflowLock({markdownSource, lockYamlSource});
            const matrixVerdict = verifyEventTriggerMatrix(lockYamlSource);
            if (!verdict.valid || !matrixVerdict.valid) {
              console.error(JSON.stringify({verdict, matrixVerdict}));
              process.exit(1);
            }
            console.log(JSON.stringify({verdict, matrixVerdict}));
          '
          if [ "$FACTORY_GHAW_MODE" = smoke ]; then
            node tools/engineering-factory/run.mjs --smoke
          elif [ "$FACTORY_GHAW_MODE" = shadow ]; then
            case "$GITHUB_EVENT_NAME" in
              schedule|workflow_dispatch|issues|workflow_run|push) ;;
              *) echo "::error::Unsupported orchestrator event"; exit 1 ;;
            esac
            test -n "$GITHUB_WORKFLOW_SHA"
            FACTORY_CHECKOUT_SHA="$(git rev-parse HEAD)"
            test "$FACTORY_CHECKOUT_SHA" = "$GITHUB_WORKFLOW_SHA"
            export FACTORY_CHECKOUT_SHA
            SNAPSHOT_WORK_FILE="${RUNNER_TEMP:-/tmp}/factory-event-journal-snapshot.json"
            CURSOR_WORK_FILE="${RUNNER_TEMP:-/tmp}/factory-recovery-cursor.json"
            HANDOFF_FILE="${RUNNER_TEMP:-/tmp}/factory-work-queue-handoff.json"
            EXPECTED_WORK_QUEUE_OID="0000000000000000000000000000000000000000"
            if git ls-remote --exit-code --heads origin refs/heads/work-queue >/dev/null 2>&1; then
              if ! git fetch --quiet --no-tags --depth=1 origin refs/heads/work-queue; then
                echo "::error::Failed to fetch existing refs/heads/work-queue"
                exit 1
              fi
              EXPECTED_WORK_QUEUE_OID="$(git rev-parse FETCH_HEAD)"
              if [ -e "$SNAPSHOT_WORK_FILE" ]; then
                test -s "$SNAPSHOT_WORK_FILE"
                test "$(stat -c %s "$SNAPSHOT_WORK_FILE")" -le 2097152
              else
                git show FETCH_HEAD:state/event-journal-snapshot.json > "$SNAPSHOT_WORK_FILE" 2>/dev/null || rm -f "$SNAPSHOT_WORK_FILE"
              fi
              if [ -e "$CURSOR_WORK_FILE" ]; then
                test -s "$CURSOR_WORK_FILE"
                test "$(stat -c %s "$CURSOR_WORK_FILE")" -le 4096
              else
                git show FETCH_HEAD:state/recovery-cursor.json > "$CURSOR_WORK_FILE" 2>/dev/null || rm -f "$CURSOR_WORK_FILE"
              fi
            else
              WORK_QUEUE_REF_STATUS="$?"
              if [ "$WORK_QUEUE_REF_STATUS" -ne 2 ]; then
                echo "::error::Failed to verify refs/heads/work-queue existence"
                exit 1
              fi
            fi
            export SNAPSHOT_WORK_FILE CURSOR_WORK_FILE HANDOFF_FILE EXPECTED_WORK_QUEUE_OID
            node --input-type=module -e '
              import {appendFileSync, existsSync, renameSync, statSync, writeFileSync, readFileSync} from "node:fs";
              import {buildShadowJournalHandoff, reconcileShadowOrchestratorRun} from "./tools/engineering-factory/shadow-runtime.mjs";
              const snapPath = process.env.SNAPSHOT_WORK_FILE;
              const cursorPath = process.env.CURSOR_WORK_FILE;
              const handoffPath = process.env.HANDOFF_FILE;
              const expectedWorkQueueOid = process.env.EXPECTED_WORK_QUEUE_OID;
              let priorSnapshot;
              if (snapPath && existsSync(snapPath)) {
                const st = statSync(snapPath);
                if (st.size <= 0 || st.size > 2097152) process.exit(1);
                priorSnapshot = JSON.parse(readFileSync(snapPath, "utf8"));
              }
              let priorCursor = 0;
              if (cursorPath && existsSync(cursorPath)) {
                const cst = statSync(cursorPath);
                if (cst.size <= 0 || cst.size > 4096) process.exit(1);
                const parsedCursor = JSON.parse(readFileSync(cursorPath, "utf8"));
                if (!Number.isSafeInteger(parsedCursor?.pullCursor) ||
                    parsedCursor.pullCursor < 0) process.exit(1);
                priorCursor = parsedCursor.pullCursor;
              }
              const {snapshot, ...publicResult} = await reconcileShadowOrchestratorRun(
                process.env,
                {
                  pullCursor: priorCursor,
                  ...(priorSnapshot !== undefined ? {snapshot: priorSnapshot} : {})
                }
              );
              let checkpointVerified = false;
              if (snapshot && snapshot.exported && snapPath && handoffPath) {
                const nextCursor = Number.isSafeInteger(publicResult.pullCursor) ? publicResult.pullCursor : priorCursor;
                const built = buildShadowJournalHandoff({
                  expectedWorkQueueOid,
                  snapshot,
                  pullCursor: nextCursor,
                  repositoryId: publicResult.repositoryId ?? 1471342715
                });
                if (!built.ok) process.exit(1);
                writeFileSync(`${snapPath}.tmp`, JSON.stringify(built.handoff.snapshot), "utf8");
                renameSync(`${snapPath}.tmp`, snapPath);
                if (cursorPath) {
                  writeFileSync(`${cursorPath}.tmp`, JSON.stringify({schemaVersion: 1, pullCursor: nextCursor}), "utf8");
                  renameSync(`${cursorPath}.tmp`, cursorPath);
                }
                writeFileSync(`${handoffPath}.tmp`, built.serialized, "utf8");
                renameSync(`${handoffPath}.tmp`, handoffPath);
                if (process.env.GITHUB_OUTPUT) {
                  appendFileSync(
                    process.env.GITHUB_OUTPUT,
                    `expected_work_queue_oid=${expectedWorkQueueOid}\nhandoff_sha256=${built.sha256}\n`,
                    "utf8"
                  );
                }
                checkpointVerified = true;
              }
              const harmlessCompletedReasons = new Set([
                "DUPLICATE_DELIVERY",
                "SHADOW_HEAD_SUPERSEDED"
              ]);
              const evaluationCompleted =
                publicResult.reconciled === true ||
                harmlessCompletedReasons.has(publicResult.reason);
              if (process.env.GITHUB_OUTPUT) {
                appendFileSync(
                  process.env.GITHUB_OUTPUT,
                  `evaluation_completed=${evaluationCompleted}\nevaluation_reason=${publicResult.reason}\n`,
                  "utf8"
                );
              }
              console.log(JSON.stringify(publicResult));
              if (!evaluationCompleted && !checkpointVerified) {
                console.error(JSON.stringify({outcome: "blocked", ...publicResult}));
                process.exit(1);
              }
            '
          fi
      - name: Upload verified shadow journal handoff artifact
        if: ${{ always() && steps.shadow_eval.outputs.handoff_sha256 != '' }}
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: factory-work-queue-handoff
          path: ${{ runner.temp }}/factory-work-queue-handoff.json
          if-no-files-found: error
          retention-days: 1

  threat-and-policy-scan:
    needs: [evaluate]
    if: ${{ vars.FACTORY_GHAW_ENABLED == 'true' && needs.evaluate.result == 'success' && !endsWith(github.actor, '[bot]') }}
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    outputs:
      scan_verified: ${{ steps.policy_scan.outputs.scan_verified }}
    steps:
      - name: Checkout immutable protected-branch workflow revision for policy scan
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: Jamula/SoftwareFactory
          ref: ${{ github.workflow_sha }}
          persist-credentials: false
      - name: Setup pinned Node runtime
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: '26.13.1'
          package-manager-cache: false
      - name: Install locked policy-scan dependencies
        run: |
          set -euo pipefail
          npm ci --ignore-scripts
          test -d node_modules
          test -d node_modules/yaml
      - name: Verify non-mutation and protected-control-plane posture
        id: policy_scan
        run: |
          set -euo pipefail
          node --input-type=module -e '
            import {readFileSync} from "node:fs";
            import {verifyEventTriggerMatrix, verifyGhAwWorkflowLock} from "./tools/engineering-factory/gh-aw-lock-verifier.mjs";
            const markdownSource = readFileSync(".github/workflows/factory-orchestrator.md", "utf8");
            const lockYamlSource = readFileSync(".github/workflows/factory-orchestrator.lock.yml", "utf8");
            const verdict = verifyGhAwWorkflowLock({markdownSource, lockYamlSource});
            const matrixVerdict = verifyEventTriggerMatrix(lockYamlSource);
            if (!verdict.valid || !matrixVerdict.valid || verdict.liveDispatch !== false || verdict.liveMerge !== false) {
              process.exit(1);
            }
          '
          echo "scan_verified=true" >> "$GITHUB_OUTPUT"

  # Staged Compare-and-Swap candidate & optional ref-scoped broker persistence stage:
  # workflow GITHUB_TOKEN stays strictly contents:read (safe-outputs: staged:true; never contents:write
  # or unauthenticated git push). By default this job stages the verified merged-tree CAS candidate
  # artifact preserving all existing refs/heads/work-queue files; live CAS writes occur only when both
  # vars.FACTORY_GHAW_PERSIST_ENABLED == 'true' and vars.FACTORY_WORK_QUEUE_BROKER_URL are provisioned.
  safe-outputs-persist-journal:
    needs: [evaluate, threat-and-policy-scan]
    if: ${{ vars.FACTORY_GHAW_ENABLED == 'true' && needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' && needs.threat-and-policy-scan.outputs.scan_verified == 'true' && needs.evaluate.outputs.handoff_sha256 != '' && !endsWith(github.actor, '[bot]') }}
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - name: Checkout immutable protected-branch workflow revision for CAS staging
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: Jamula/SoftwareFactory
          ref: ${{ github.workflow_sha }}
          persist-credentials: false
      - name: Setup pinned Node runtime
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: '26.13.1'
          package-manager-cache: false
      - name: Download verified shadow journal handoff artifact
        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: factory-work-queue-handoff
          path: ${{ runner.temp }}/factory-handoff
      - name: Persist journal snapshot to refs/heads/work-queue via non-force CAS
        env:
          EXPECTED_HANDOFF_SHA256: ${{ needs.evaluate.outputs.handoff_sha256 }}
          EXPECTED_WORK_QUEUE_OID: ${{ needs.evaluate.outputs.expected_work_queue_oid }}
          FACTORY_GHAW_PERSIST_ENABLED: ${{ vars.FACTORY_GHAW_PERSIST_ENABLED }}
          FACTORY_WORK_QUEUE_BROKER_URL: ${{ vars.FACTORY_WORK_QUEUE_BROKER_URL }}
        run: |
          set -euo pipefail
          HANDOFF_INPUT="${RUNNER_TEMP:-/tmp}/factory-handoff/factory-work-queue-handoff.json"
          STAGE_DIR="${RUNNER_TEMP:-/tmp}/factory-work-queue-stage"
          STAGED_OUT_DIR="${RUNNER_TEMP:-/tmp}/factory-work-queue-staged"
          rm -rf "$STAGE_DIR" "$STAGED_OUT_DIR"
          mkdir -p "$STAGE_DIR" "$STAGED_OUT_DIR"
          export HANDOFF_INPUT STAGE_DIR STAGED_OUT_DIR
          node --input-type=module -e '
            import {readFileSync, writeFileSync} from "node:fs";
            import {join} from "node:path";
            import {verifyShadowJournalHandoff} from "./tools/engineering-factory/shadow-runtime.mjs";
            const raw = readFileSync(process.env.HANDOFF_INPUT, "utf8");
            const checked = verifyShadowJournalHandoff(
              raw,
              process.env.EXPECTED_HANDOFF_SHA256,
              process.env.EXPECTED_WORK_QUEUE_OID
            );
            if (!checked.ok) {
              console.error(JSON.stringify(checked));
              process.exit(1);
            }
            writeFileSync(join(process.env.STAGE_DIR, "event-journal-snapshot.json"), JSON.stringify(checked.snapshot), "utf8");
            writeFileSync(join(process.env.STAGE_DIR, "recovery-cursor.json"), JSON.stringify({schemaVersion: 1, pullCursor: checked.pullCursor}), "utf8");
          '
          ACTUAL_OID="0000000000000000000000000000000000000000"
          if git ls-remote --exit-code --heads origin refs/heads/work-queue >/dev/null 2>&1; then
            if ! git fetch --quiet --no-tags --depth=1 origin refs/heads/work-queue; then
              echo "::error::Failed to fetch existing refs/heads/work-queue"
              exit 1
            fi
            ACTUAL_OID="$(git rev-parse FETCH_HEAD)"
          else
            WORK_QUEUE_REF_STATUS="$?"
            if [ "$WORK_QUEUE_REF_STATUS" -ne 2 ]; then
              echo "::error::Failed to verify refs/heads/work-queue existence"
              exit 1
            fi
          fi
          if [ "$ACTUAL_OID" != "$EXPECTED_WORK_QUEUE_OID" ]; then
            echo "::error::CAS conflict on refs/heads/work-queue (expected $EXPECTED_WORK_QUEUE_OID, actual $ACTUAL_OID)"
            exit 1
          fi
          SNAP_BLOB="$(git hash-object -w "$STAGE_DIR/event-journal-snapshot.json")"
          CURSOR_BLOB="$(git hash-object -w "$STAGE_DIR/recovery-cursor.json")"
          WQ_INDEX="$STAGE_DIR/work-queue.index"
          rm -f "$WQ_INDEX"
          if [ "$EXPECTED_WORK_QUEUE_OID" != "0000000000000000000000000000000000000000" ]; then
            GIT_INDEX_FILE="$WQ_INDEX" git read-tree "$EXPECTED_WORK_QUEUE_OID"
          fi
          GIT_INDEX_FILE="$WQ_INDEX" git update-index --add --cacheinfo "100644,$SNAP_BLOB,state/event-journal-snapshot.json"
          GIT_INDEX_FILE="$WQ_INDEX" git update-index --add --cacheinfo "100644,$CURSOR_BLOB,state/recovery-cursor.json"
          EXPECTED_TREE_OID="$(GIT_INDEX_FILE="$WQ_INDEX" git write-tree)"
          export EXPECTED_TREE_OID
          node --input-type=module -e '
            import {readFileSync, writeFileSync} from "node:fs";
            import {join} from "node:path";
            import {persistShadowJournalViaBroker} from "./tools/engineering-factory/shadow-runtime.mjs";
            const rawHandoff = readFileSync(process.env.HANDOFF_INPUT, "utf8");
            const stagedCandidate = {
              schemaVersion: 1,
              protocol: "v3",
              staged: process.env.FACTORY_GHAW_PERSIST_ENABLED !== "true",
              ref: "refs/heads/work-queue",
              expectedOid: process.env.EXPECTED_WORK_QUEUE_OID,
              expectedTreeOid: process.env.EXPECTED_TREE_OID,
              handoffSha256: process.env.EXPECTED_HANDOFF_SHA256
            };
            writeFileSync(
              join(process.env.STAGED_OUT_DIR, "work-queue-cas-staged.json"),
              JSON.stringify(stagedCandidate),
              "utf8"
            );
            if (process.env.FACTORY_GHAW_PERSIST_ENABLED === "true") {
              const outcome = await persistShadowJournalViaBroker({
                brokerUrl: process.env.FACTORY_WORK_QUEUE_BROKER_URL ?? "",
                rawHandoff,
                expectedHandoffSha256: process.env.EXPECTED_HANDOFF_SHA256,
                expectedWorkQueueOid: process.env.EXPECTED_WORK_QUEUE_OID,
                expectedTreeOid: process.env.EXPECTED_TREE_OID,
                repository: process.env.GITHUB_REPOSITORY || "Jamula/SoftwareFactory",
                inActions: process.env.GITHUB_ACTIONS === "true"
              });
              if (!outcome.ok) {
                console.error(JSON.stringify(outcome));
                process.exit(1);
              }
              console.log(JSON.stringify(outcome));
            } else {
              console.log(JSON.stringify({...stagedCandidate, reason: "CAS_CANDIDATE_STAGED"}));
            }
          '
      - name: Upload staged work-queue CAS candidate artifact
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: factory-work-queue-cas-staged
          path: ${{ runner.temp }}/factory-work-queue-staged/work-queue-cas-staged.json
          if-no-files-found: error
          retention-days: 1
      - name: Surface shadow evaluation outcome after checkpoint persistence
        env:
          FACTORY_EVALUATION_COMPLETED: ${{ needs.evaluate.outputs.evaluation_completed }}
          FACTORY_EVALUATION_REASON: ${{ needs.evaluate.outputs.evaluation_reason }}
        run: |
          set -euo pipefail
          case "$FACTORY_EVALUATION_COMPLETED" in
            true) ;;
            false)
              echo "::error::Shadow evaluation blocked after verified checkpoint persistence: $FACTORY_EVALUATION_REASON"
              exit 1
              ;;
            *)
              echo "::error::Missing shadow evaluation outcome"
              exit 1
              ;;
          esac
tools:
  edit: false
  bash: []
  cli-proxy: false
  github: false
safe-outputs:
  staged: true
  github-token: ${{ secrets.GITHUB_TOKEN }}
  create-issue: false
  activation-comments: false
  report-failure-as-issue: false
  report-failed-jobs: false
  report-incomplete:
    create-issue: false
  report-missing-tool:
    create-issue: false
  report-missing-data:
    create-issue: false
  noop:
    max: 1
    report-as-issue: false
  threat-detection:
    enabled: true
    max-ai-credits: 100
    continue-on-error: false
    report-as-issue: false
max-ai-credits: 50
max-daily-ai-credits: 200
---

# SoftwareFactory outer orchestrator (`github/gh-aw`)

Operate strictly as a **default-off, read-only outer evaluator** for `Jamula/SoftwareFactory` (`repository_id: 1471342715`).

## Non-negotiable invariants

1. **Default-off & loop-safe**: Never execute unless `vars.FACTORY_GHAW_ENABLED == 'true'` on protected `refs/heads/main`, never self-trigger on `*[bot]` actors, do not register `pull_request_target` or direct `pull_request_review` triggers so PR merge refs (`refs/pull/*/merge`) never execute PR-modified workflow YAML, and restrict `workflow_run` reconciliation to allowlisted source branches (including completed `gh-readonly-queue/main/**` Merge Queue validation heads) and same-repository runs (`head_repository.id == 1471342715`) alongside the default-off 10-minute off-minute recovery schedule (`3,13,23,33,43,53 * * * *`).
2. **Metadata-only evaluation**: Never check out or execute untrusted pull request code, never interpolate GitHub expressions inside shell scripts, and never self-modify `.github/workflows/`, `.lock.yml`, rulesets, policy files, gate evaluators, or kill switches.
3. **Durable git-ref CAS & deterministic moat**: Coordinate cross-run queue claims exclusively through the repository's verified Protocol v3 Compare-and-Swap (`CAS`) adapter on ruleset-protected `refs/heads/work-queue` (`work-queue-cas.mjs`) gated by `planner.mjs` non-overlapping file-set/lane ownership and `coordinator.mjs` bounded execution TTL (`<= 3,600,000 ms`). Do not enable the `github/gh-aw` v1.4.8 built-in v5 work-queue reader before a separately reviewed queue migration.
4. **Privilege separation & native Merge Queue only**: Keep evaluation and threat/policy scan jobs strictly `contents: read`. Never configure `merge-pull-request` or invoke `gh pr merge`; **GitHub Native Squash Merge Queue** behind `98%/95%` exact-head coverage and summary-only independent review is the sole merge path to `main`.
