# Vault Watcher Tests

Run tests:

    .venv-scripts/bin/pytest scripts/tests/ -v

These cover the vault-watcher cron scripts only. No tests for the `@Nando`
agent prompts themselves — those are exercised in production.
