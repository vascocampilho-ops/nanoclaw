# `nclaw` — NanoClaw TUI

Per-window chat client that talks to a running NanoClaw host over
`data/cli.sock`. One terminal = one agent.

## Quick start

```bash
nclaw                  # default to the owner's DM-wired agent
nclaw nando            # fuzzy-match on agent name or folder
nclaw fitness          # same — separate window, independent session
nclaw --list-agents    # enumerate known agents
nclaw --help
```

Exit with `Ctrl+D` or `/exit`.

## Installing on `$PATH`

The wrapper at `scripts/nclaw` works from any cwd (it cd's into the repo
root before invoking `pnpm exec tsx`). To call it as `nclaw` from any
shell, symlink it:

```bash
ln -sfn "$(pwd)/scripts/nclaw" ~/.local/bin/nclaw
# (or wherever your $PATH points)
```

The NanoClaw service must be running for `nclaw` to connect:

```bash
systemctl --user status nanoclaw   # Linux
launchctl list | grep nanoclaw     # macOS
```

If the service is down, `nclaw` prints `socket closed: ECONNREFUSED`
and exits.

## How it works

`nclaw <name>` runs three steps before the TUI renders:

1. **Resolve agent.** Open `data/v2.db`, fuzzy-match `<name>` against
   `agent_groups.name`/`folder`. With no arg, look up the global owner
   in `user_roles`, find their primary `user_dms` row, take the agent
   wired to that messaging group. Falls back to first agent
   alphabetically with a `WARN` on stderr.
2. **Auto-wire.** Ensure a `cli/local-<folder>` messaging group exists
   in `data/v2.db` and is wired 1:1 to the resolved agent. Idempotent.
3. **Connect.** Open `data/cli.sock`, send `claim_chat` RPC to hold the
   chat slot, then send routed frames targeting the per-agent mg with
   `reply_to=cli/local`. The host delivers agent replies back over the
   same socket.

See [`PROTOCOL.md`](./PROTOCOL.md) for the wire-format details and
[`docs/superpowers/plans/2026-05-10-tui-port.md`](../../docs/superpowers/plans/2026-05-10-tui-port.md)
for the phased implementation history.

## Architecture

```
                                ┌─────────────┐
                                │  data/v2.db │  (central DB)
                                └──────┬──────┘
                                       │ read: agent_groups,
                                       │       user_roles, user_dms
                                       │ write: messaging_groups,
                                       │        messaging_group_agents
                                       │
   scripts/nclaw                       ▼
        │                ┌──────────────────────────┐
        ▼                │  scripts/tui/index.ts    │
  pnpm exec tsx ────────▶│  resolveAgent +          │
                         │  ensureCliWiringForAgent │
                         │  + runTui                │
                         └────────────┬─────────────┘
                                      │ new CliSocketChatClient(sockPath, …)
                                      ▼
                         ┌──────────────────────────┐
                         │ cli-socket-chat.ts       │
                         │   start() ── claim_chat ─▶│
                         │   sendChat() ── routed ─▶│ ──┐
                         │   onEvent({chat}) ───────┤   │
                         └─────────▲────────────────┘   │
                                   │                    │
                                   │  reply (deliver()) │
                                   │                    ▼
                          ┌────────┴────────────────────────────┐
                          │  data/cli.sock  (nanoclaw service)  │
                          │  src/channels/cli.ts                │
                          └─────────────────────────────────────┘
```

## File map

| File | Role |
|------|------|
| `index.ts` | Entry point; argv parsing; DB open; resolve+auto-wire+connect |
| `cli-socket-chat.ts` | `TuiBackend` impl over `cli.sock` — routed sends + `claim_chat` |
| `auto-wire.ts` | `ensureCliWiringForAgent(ag)` — creates `cli/local-<folder>` mg + wiring if missing |
| `agent-resolve.ts` | `resolveAgent(query?)` + `resolveOwnerSenderId()` — name fuzzy match + owner-DM default |
| `tui.ts` and friends | Ported openclaw TUI (MIT-attributed; see `THIRD-PARTY-LICENSES/`) |
| `PROTOCOL.md` | `cli.sock` wire format — envelopes, RPCs, claim_chat |

## Known limitations (Phase 4 backlog)

- ~~`/agent <name>` and `/agents` slash commands intercept inside the
  TUI but don't swap the active agent yet.~~ Fixed in Phase 4.6 — in-TUI
  `/agent <name>` swap.
- ~~No session resume: each launch starts a fresh session.~~ Fixed in
  Phase 4.7 — `~/.nanoclaw/state/tui/last-session.json` stores the
  last `(sessionKey, sessionId)` per agent group and `nclaw <agent>`
  reads it on launch. Scrollback itself is still empty (the host has
  no chat-history RPC; the agent still recalls via `CLAUDE.local.md`).
- ~~Model name and session id in the footer show as `?`.~~ Fixed in
  Phase 4.7 — the new `sessionInfo` RPC populates them. **Token counts
  remain `?`:** the host doesn't track per-session input/output/total
  token usage anywhere today. See PROTOCOL.md for the rationale.
- Socket-drop reconnection is passive — surface a status, but no auto-retry.

See the Phase 4 task list in
[`docs/superpowers/plans/2026-05-10-tui-port.md`](../../docs/superpowers/plans/2026-05-10-tui-port.md)
for what's planned.

## Attribution

The TUI components, theme, formatters, scrollback, editor, pickers, and
session-key handling are adapted from
[openclaw/openclaw](https://github.com/openclaw/openclaw) (MIT). Each
ported file carries a `// Adapted from openclaw/openclaw (MIT)` header.
The upstream LICENSE is preserved at
`scripts/tui/THIRD-PARTY-LICENSES/openclaw-LICENSE`.

The nanoclaw-specific pieces are the `cli-socket-chat.ts` backend,
`auto-wire.ts`, `agent-resolve.ts`, and the `cli.sock` protocol
extensions (`claim_chat`, routed frames with `reply_to=cli/local`,
`{event, payload}` envelopes).
