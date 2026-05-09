#!/usr/bin/env bash
# One-shot vault pipeline health check, scheduled via `at` for the morning
# after a host-sweep / step-4.6 change. Drops a markdown report into
# vault/Inbox/ so it shows up in Obsidian. Reads a baseline file captured at
# schedule time so ceiling-event counts are deltas, not absolutes.
set -euo pipefail

VAULT="${VAULT:-$HOME/vault}"
NANOCLAW="${NANOCLAW:-$HOME/nanoclaw}"
LOG="$NANOCLAW/logs/nanoclaw.log"
BASELINE="/tmp/vault-healthcheck-baseline"
TODAY="$(date +%Y-%m-%d)"
YESTERDAY="$(date -d yesterday +%Y-%m-%d)"
REPORT="$VAULT/Inbox/${TODAY}-vault-pipeline-healthcheck.md"
LAST_RUN="$VAULT/Inbox/processed/last-run.md"
VAULT_AG="ag-dd6c3e869f79"

mkdir -p "$VAULT/Inbox"

count_events() {
    grep -F "$VAULT_AG" "$LOG" 2>/dev/null \
        | grep -E "absolute-ceiling|container not running" \
        | wc -l \
        || echo 0
}

current_events=$(count_events)
baseline_events=$(cat "$BASELINE" 2>/dev/null || echo 0)
delta_events=$((current_events - baseline_events))

{
    echo "# Vault Pipeline Health Check — $TODAY"
    echo ""
    echo "Generated $(date -u +%Y-%m-%dT%H:%M:%SZ) by \`scripts/check-vault-pipeline-health.sh\`."
    echo "Target nightly run: $YESTERDAY's daily note → processed at \`03:15\`, results in \`Inbox/processed/last-run.md\`."
    echo ""

    echo "## 1. Step 4.6 — Decisions extraction"
    echo ""
    if [ -f "$LAST_RUN" ]; then
        last_run_target=$(sed -n 's/^\*\*Target date:\*\* *//p' "$LAST_RUN" | head -1 | tr -d ' ')
        if [ "$last_run_target" = "$YESTERDAY" ]; then
            echo "\`last-run.md\` target date matches expected ($YESTERDAY) ✓"
        else
            echo "**WARNING:** \`last-run.md\` target date is \`$last_run_target\`, expected \`$YESTERDAY\`. The 03:15 run may have been delayed or skipped."
        fi
        echo ""

        if grep -q "^## Decisions Created" "$LAST_RUN"; then
            echo "\`## Decisions Created\` section present ✓"
            echo ""
            echo "Excerpt:"
            echo ""
            echo '```'
            awk '/^## Decisions Created/{flag=1; print; next} /^## /{flag=0} flag' "$LAST_RUN"
            echo '```'
        else
            echo "**MISSING:** \`## Decisions Created\` section absent from \`last-run.md\`."
            echo "Per step 4.6 the section must be present (with \`None — no items met the significance threshold\` if zero). Step 4.6 may have been skipped — check the agent run."
        fi
    else
        echo "**MISSING:** \`$LAST_RUN\` not found. Nightly may not have run."
    fi
    echo ""

    echo "## 2. New decision files dated $YESTERDAY"
    echo ""
    found=$(find "$VAULT/Decisions" -maxdepth 1 -name "${YESTERDAY}-*.md" -type f 2>/dev/null | sort)
    if [ -n "$found" ]; then
        echo "$found" | while IFS= read -r f; do
            echo "- \`$(basename "$f")\`"
        done
    else
        echo "_No new decision files dated $YESTERDAY._ (May be correct if the day had no substantive decisions — Sunday is typically sparse.)"
    fi
    echo ""

    echo "## 3. Vault-session ceiling activity (delta since schedule time)"
    echo ""
    echo "Baseline: $baseline_events  ·  Current: $current_events  ·  **Delta: $delta_events**"
    echo ""
    if [ "$delta_events" -eq 0 ]; then
        echo "No new \`absolute-ceiling\` or \`container not running\` events on the vault session ✓"
    else
        echo "$delta_events new events. Sample (last $((delta_events < 10 ? delta_events : 10))):"
        echo ""
        echo '```'
        grep -F "$VAULT_AG" "$LOG" \
            | grep -E "absolute-ceiling|container not running" \
            | tail -n "$((delta_events < 10 ? delta_events : 10))"
        echo '```'
        echo ""
        echo "_With the 2026-04-26 host-sweep fix, infra-reason resets no longer count toward MAX_TRIES, so transient events here aren't fatal._"
    fi
    echo ""

    echo "## 4. Dream cycle"
    echo ""
    dreams=$(find /home/claude-agent/nanoclaw/ops/dream-cycles -maxdepth 1 -name "${TODAY}-*.md" -type f 2>/dev/null | sort)
    if [ -n "$dreams" ]; then
        echo "$dreams" | while IFS= read -r f; do
            echo "- \`$(basename "$f")\`"
        done
    else
        echo "_No dream-cycle files for today._ Check \`/tmp/dream-cycle.log\`."
    fi
    echo ""

    echo "---"
    echo "_Self-removing one-shot. Re-arm by running \`scripts/check-vault-pipeline-health.sh\` after capturing a fresh baseline._"
} > "$REPORT"

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] healthcheck report → $REPORT (delta_events=$delta_events)"
