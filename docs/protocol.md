# The daemon's socket API

The daemon listens on a Unix socket:

- `$LULL_SAIL_SOCKET`, if set,
- else `$XDG_RUNTIME_DIR/lull-sail/daemon.sock`,
- else `/tmp/lull-sail-<uid>/daemon.sock`.

The folder is mode 700 and the socket 600, so only the user who runs the daemon can connect. There is no authentication beyond that. One daemon runs per user: a second one finds the socket answering and exits.

Both sides send JSON objects, one per line, each line at most 256 KB. The types are in [`src/core/protocol.ts`](../src/core/protocol.ts), and [`src/client.ts`](../src/client.ts) is a small client.

## Requests and responses

```json
{"id": 1, "method": "status"}
{"id": 1, "result": {"phase": "listening", "muted": false, ...}}
```

`id` is any number or string, echoed in the response. An error looks like this:

```json
{ "id": 2, "error": { "code": "busy", "message": "Sail is still answering. Cancel it first." } }
```

| Method                     | Params                                               | Result                                                                   |
| -------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| `status`                   |                                                      | `Status`                                                                 |
| `subscribe`                |                                                      | `Status`, then events on the same connection                             |
| `mute`, `unmute`, `toggle` |                                                      | `Status`. Muting stops the recorder, so the microphone is closed         |
| `cancel`                   |                                                      | `Status`. Drops a capture, stops a running request or stops Sail talking |
| `say`                      | `{"text": "...", "route": "ask" \| "idea", "aloud"}` | `{"turnId": "..."}`. A typed request                                     |
| `welcome`                  |                                                      | `{"turnId": "..."}`. Says the welcome now                                |
| `history`                  | `{"limit": 50}`                                      | `TurnRecord[]`, oldest first                                             |
| `clearHistory`             |                                                      | `null`                                                                   |
| `config`                   |                                                      | `{"path", "config", "problems"}`                                         |
| `configure`                | `{"patch": {...}}`                                   | Same as `config`. Merges the patch into the config file and applies it   |
| `reload`                   |                                                      | Same as `config`. Reads the config file again                            |
| `ask`                      | `{"title": "...", "detail": "...", "tool"}`          | `{"allow", "reason"}` once the user answered, or after a minute          |
| `answer`                   | `{"allow": true \| false}`                           | `Status`. Answers the question that waits                                |
| `previewVoice`             |                                                      | `Status`. Says a sample sentence in the chosen voice                     |
| `speakers`                 |                                                      | `Speaker[]`, the output devices. Fails without PipeWire                  |
| `threads`                  |                                                      | `T3Thread[]`, the T3 Code threads of the last week. Needs `tools.t3`     |

Error codes: `bad_request`, `unknown_method`, `busy`, `invalid_config`, `too_long`, `failed`.

`ask` is for Sail's own MCP server: Claude Code calls it before a tool that is not allowed outright. `tool`, optional, is the tool's full name, such as `mcp__lull__t3_start_thread`. Sail's own tools that change something are allowed at once, without a question, while the conversation has used no tool that brings in outside text: any tool but Sail's own, and `desktop_status`, which returns song and video titles. It is refused at once when no request is running or another question waits. A question also ends with no when the request is cancelled or ends.

Sail starts reading an answer aloud while it still streams in, and the phase is `talking` from then on. `cancel` then stops the voice and the answer still arrives. A second `cancel` stops the request.

A `Speaker` is `{"name", "description", "default", "connected"}`. `name` is what `speakers` in the config holds, `default` marks the system's default output now, and a picked device that is not there, such as a speaker that is switched off, comes with `"connected": false`. The list is sorted by `description`.

A `T3Thread` is `{"id", "title", "project", "status", "waitingForInput", "settled", "snoozed", "updatedAt", "link"}`, newest first. `status` is T3 Code's own word, such as `running`, `completed` or `failed`. `settled` means the user marked it done, `updatedAt` is in ms and `link` opens the thread in T3 Code. The daemon asks `t3` for the threads of each project that changed in the last week, 8 projects at a time, and keeps the answer for a minute.

With `"aloud": true`, optional, `say` starts a new conversation as if the request was spoken: Sail reads the answer aloud and listens for a follow-up, and the turn has `"typed": false`. `welcome` fails with `bad_request` while `welcome.items` in the config is empty. Once after each start of the computer the daemon makes that request itself.

`configure` merges objects key by key and replaces anything else, so `{"patch": {"timing": {"followUpMs": 0}}}` changes one setting. A patch that would not parse is refused and nothing is written.

## Events

After `subscribe`, the daemon sends events without an `id`:

```json
{"event": "status", "data": { ...Status }}
{"event": "turn", "data": { ...TurnRecord }}
```

`status` comes whenever something a client shows changes: the phase, muting, someone starting or stopping talking, the live text of an answer, a problem. Bursts are merged, at most one every 40 ms. `turn` comes once per finished request: answered, failed or cancelled.

## Status

| Field      | Meaning                                                                                                                                                                                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phase`    | `listening`, `capturing` (taking down a request), `thinking` (waiting for the provider), `talking` (reading the answer or a voice sample aloud, also while the answer still streams in) or `followup` (a few seconds after an answer, when speech continues the conversation) |
| `name`     | The first of the assistant's names, as typed, such as `mister AI`. `Sail` when there is none                                                                                                                                                                                  |
| `muted`    | The microphone is closed                                                                                                                                                                                                                                                      |
| `speaking` | Someone is talking right now. It never says what                                                                                                                                                                                                                              |
| `route`    | `ask` or `idea` while capturing, thinking, talking about an answer or in a follow-up, else `null`                                                                                                                                                                             |
| `provider` | `claude`, `codex` or `antigravity`                                                                                                                                                                                                                                            |
| `draft`    | While capturing: `{"route", "text"}`, the request as heard so far                                                                                                                                                                                                             |
| `turn`     | The request in progress, else the last one. `heard`, `request`, `reply` (grows while the answer streams), `status`, `error`                                                                                                                                                   |
| `question` | While thinking: `{"id", "title", "detail", "askedAt"}`, a tool call that waits for the user's yes or no. Else `null`                                                                                                                                                          |
| `problems` | `[{"code", "message"}]`: things the user can fix, such as a missing model or a microphone that failed                                                                                                                                                                         |
| `engines`  | `{"listen", "request", "gate", "voice"}`: the models in use. `voice` is `null` when answers are not read aloud                                                                                                                                                                |
| `download` | `{"model", "done", "total"}` in bytes while the daemon downloads the listening model or the voice you chose, else `null`. Sail listens and shows answers meanwhile                                                                                                            |
| `stats`    | Counts since the daemon started, and its CPU (`cpuPercent` over the last minute) and memory                                                                                                                                                                                   |

Background speech never appears in a status or event. `draft` and `turn` only hold speech the gate sent on.

## Compatibility

`protocol` in the status is 1. Fields may be added without a new version, so clients must ignore fields they do not know. A change that breaks a client raises the version.
