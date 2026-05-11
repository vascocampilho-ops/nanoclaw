# `cli.sock` wire protocol

The CLI channel (`src/channels/cli.ts`) listens on a Unix socket at
`data/cli.sock` (chmod 0600 — local owner only). This document is the
contract that `scripts/tui/` and any other client (`scripts/chat.ts`,
ad-hoc `nc -U` calls) rely on. Pinned by `src/channels/cli.test.ts`.

## Connection

- **Path:** `data/cli.sock` (relative to the nanoclaw working directory).
- **Permissions:** `0600`. Connecting at all implies operator privilege —
  the socket is the trust boundary, not the message contents.
- **Framing:** newline-delimited JSON. One JSON object per line, in
  both directions. Lines that are empty or unparseable are dropped.

## Single-client semantics

Only one **chat client** at a time. A chat client is any connection that
sends a plain message (a frame with a `text` field but no `to`). A
second chat connection causes the first to receive
`{"text":"[superseded by a newer client]"}` and then a socket close.

**Routed connections** (frames with a `to` field — admin transports
injecting messages targeting another channel) are one-shot and do
**not** participate in the supersede dance. An active chat client is
preserved across any number of routed sends.

**RPC frames** (frames with an `rpc` field) also do not claim the chat
slot. A TUI client can hold the chat slot for streamed replies while
issuing RPC calls on the same connection.

## Inbound: client → server

### Plain chat

```json
{"text": "your message"}
```

Routes through the standard inbound path as if the user typed it on the
wired chat. Claims the chat slot.

### Routed message (admin transport)

```json
{
  "text": "...",
  "to": {"channelType": "telegram", "platformId": "tg:1", "threadId": null},
  "reply_to": {"channelType": "cli", "platformId": "local", "threadId": null},
  "sender": "vasco",
  "senderId": "cli:local"
}
```

`to` selects the destination wiring; `reply_to` (optional) overrides
where the reply is delivered. `sender` / `senderId` (both optional)
attribute the message; defaults are `"cli"` and `"cli:<PLATFORM_ID>"`.

### RPC

```json
{"rpc": "<command>", "id": "<correlation-id>", ...args}
```

The `id` field is opaque to the server and echoed verbatim on the
response. Use any string — UUIDs, monotonic counters, etc. The TUI
correlates responses by `id` because RPC and chat events share the
same outbound stream.

Available commands:

| Command        | Args                                              | Returns                                              |
|----------------|---------------------------------------------------|------------------------------------------------------|
| `claim_chat`   | —                                                 | `{ok: true}` (always; idempotent)                    |
| `listAgents`   | —                                                 | `Array<{id, name, folder}>` (alphabetical by name)   |
| `listSessions` | `agentGroupId: string`                            | `Array<Session>` (recent first by `last_active`)     |
| `sessionInfo`  | `agentGroupId: string, sessionId?: string`        | `{sessionId, model, agentProvider, lastActive}`      |

`claim_chat` is the explicit slot-claim primitive used by TUI clients
that want to hold the chat slot while sending routed frames. Plain
chat frames already claim implicitly; `claim_chat` makes the claim
silent (no fake user message) and runs the same supersede dance as
plain chat — a previously connected chat client receives
`{"text":"[superseded by a newer client]"}` and is closed.

`sessionInfo` returns metadata the TUI footer renders. When
`sessionId` is omitted (or doesn't belong to the agent group), the
host picks the most recent session in the `sessions` table for
`agentGroupId`. All response fields can be `null`:

```json
{
  "sessionId":     "sess-...",            // null when no session exists yet
  "model":         "claude-sonnet-4-6",   // from container_configs.model
  "agentProvider": "claude",              // session-level if set, else container_configs.provider
  "lastActive":    "2026-05-11T08:40:28.830Z"
}
```

**Token counts deliberately not returned.** The host does not track
per-session input/output/total token usage anywhere today —
`outbound.db.session_state` only carries provider continuation IDs
(`continuation:<provider>`, legacy `sdk_session_id`), and
`messages_out` has no token columns. The fields `contextTokens`,
`inputTokens`, `outputTokens`, and `totalTokens` are reserved for a
future host-side accounting addition; until then the TUI renders the
tokens field blank rather than faking values.

Future commands intended (not yet implemented): `listModels`,
`patchSession`, `resetSession`.

## Outbound: server → client

All outbound frames carry an `event` discriminator so clients can
dispatch on shape rather than guessing from field presence.

### Chat reply

```json
{"event": "chat", "payload": {"text": "agent reply"}}
```

Emitted by `deliver()` when the host has a reply for the connected
chat client. No `id` — chat is not request-scoped.

### RPC result

```json
{"event": "rpc.result", "id": "<correlation-id>", "payload": <command-result>}
```

`id` is the same string the client sent on the request. `payload` shape
depends on the command (see table above).

### RPC error

```json
{"event": "rpc.error", "id": "<correlation-id>", "payload": {"message": "..."}}
```

Returned for unknown commands, malformed args, and any thrown error
inside a handler. `id` may be `null` if the client did not send one.

### Legacy raw text

Pre-envelope clients (none remaining in trunk) wrote `{"text": "..."}`
with no event. New clients SHOULD reject untagged frames; existing
clients (`scripts/chat.ts`) accept both shapes during the transition.

## TUI client behavior

`scripts/tui/cli-socket-chat.ts` (`CliSocketChatClient`) is the TUI's
implementation of openclaw's `TuiBackend` against this protocol.

**Connect.** `start()` opens a `net.connect(socketPath)` and fires
`onConnected` on the socket's `'connect'` event. `'close'` and `'error'`
both feed `onDisconnected` (the close handler is authoritative; the
error handler only forwards a reason).

**Chat send.** `sendChat({sessionKey, message, runId?})` writes a plain
chat frame `{text: message}` and remembers the `(sessionKey, runId)`
pair as the latest pending. Plain chat frames claim the chat slot via
existing cli.ts semantics — that is what makes `deliver()` route
replies back to this socket.

**Chat receive.** Incoming `{event:'chat', payload:{text}}` envelopes
are translated into a TuiEvent of the shape the openclaw event handler
expects:

```ts
{
  event: 'chat',
  seq: <monotonic>,
  payload: {
    sessionKey: <last sendChat sessionKey>,
    runId:     <last sendChat runId>,
    state:     'final',
    message:   { content: <text> },
  }
}
```

The `(sessionKey, runId)` are stamped from the most recent `sendChat`
because cli.sock has no per-message correlation token. After emit, the
slot is cleared — a second chat envelope without a fresh `sendChat` is
dropped, on the assumption it is unsolicited.

**Concurrency.** Concurrent `sendChat` calls are not supported (single
slot). The TUI prevents this naturally via `state.pendingChatRunId` /
`state.queuedMessages`.

**RPC.** `listAgents` / `listSessions` go through the RPC envelope. A
`Map<id, {resolve, reject}>` correlates responses; `rpc.error` rejects
with the `payload.message` field. Calls before connect throw
`"CliSocketChatClient: not connected"`.

**Claiming the chat slot from a TUI.** Routed frames (`to: ...`) do
**not** claim the chat slot, so a TUI that wants replies from a
routed agent target must call the `claim_chat` RPC first. The TUI
backend (`CliSocketChatClient.start()`) issues `claim_chat` after the
socket `'connect'` event fires and only resolves `onConnected` once
the RPC ack arrives — anything sent before that is buffered. The
slot is held until the socket closes or another chat client (either
plain-chat or another `claim_chat`) supersedes it.

## Stability and versioning

This is a fork-local protocol today (no upstream consumers). Once the
TUI port stabilizes, the envelope/RPC additions are intended for
upstream contribution — see `docs/superpowers/plans/2026-05-10-tui-port.md`
for context.

Until then: changes are free, but update this doc + `src/channels/cli.test.ts`
in the same commit.
