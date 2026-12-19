# AGENTS.md

Guide for coding agents (and people) working in this repository.

## What this is

Lull Sail is a voice assistant daemon for Linux, written in TypeScript and run by Node directly (type stripping, no build step). It listens all the time, transcribes locally and sends only requests to Claude Code, Codex or Antigravity, the CLIs the user is signed in to. Clients (the CLI, an Electron app, an Omarchy bar widget) talk to the daemon over a Unix socket.

## Rules

1. Ambient speech never leaves the daemon's memory. No audio and no transcript of speech the gate dropped goes to a file, a log, the socket or a provider. Tests use synthetic voices (`bench/session.py`), never a recording of a person.
2. `src/core/` is pure: no I/O, no clocks, no processes. The state machine (`machine.ts`) takes events and returns effects; `src/engine/daemon.ts` carries the effects out. A new behaviour starts as a machine test.
3. Sail never handles provider credentials. It spawns the provider's own CLI with `childEnv()` and parses its stream. A new provider gets an adapter in `src/engine/providers/` with parser tests built from a real run, trimmed to the fields the parser reads and stripped of paths and account details.
4. A provider CLI runs with the smallest tool set that answers a question: Claude `--restricted` with only the configured tools, Codex in a read-only sandbox with approvals off, Antigravity sandboxed without auto-approval. Never pass a flag that lets a provider edit files or run commands. MCP tools reach Claude only through `tools` in the config, except Sail's own `set_welcome`, `allow_file` and `read_file`, and a tool outside a server's `allow` list goes through `mcp__lull__approve`, which asks the user. Sail's own tools that change something, such as starting a T3 Code thread or changing the welcome, run without asking only while the conversation has used no other tool: a web page or an email could hold instructions the user never gave. `read_file` reads only the files in `tools.files`, and only the user's yes to the whole path puts one there.
5. A number in the README or `docs/benchmarks.md` comes from a run in `bench/` that anyone can repeat, with the run count and what it does not cover.
6. The socket is the only API. A new method goes in `src/core/protocol.ts` and `docs/protocol.md` together, and clients must ignore fields they do not know.
7. Never test on the user's live desktop with synthetic input. Replay a WAV with `--audio-file`, and point `XDG_*` and `LULL_SAIL_SOCKET` at a scratch folder.
8. Every model download is pinned by SHA-256 in `src/engine/models.ts` and checked before it is moved into place.

## Repo map

```
src/core/            pure logic: types, the state machine, phrases and the gate rules, config, prompts, protocol
src/engine/          the daemon: audio in, listener (loudness gate + VAD), speech engines, gate model client,
                     providers, notes, history, sounds and notifications, the socket server, the welcome, Sail's MCP server and its tools
src/engine/providers claude.ts, codex.ts, antigravity.ts, fake.ts (tests and replays)
src/cli.ts           the lull-sail command
src/client.ts        socket client for the CLI and the apps
bench/               gate benchmark, session builder, speech-to-text benchmark scripts
test/                vitest: machine, gate, providers, notes, history, config
docs/                architecture, protocol, benchmarks
app/                 the Electron app: src/main holds the socket, src/renderer is Svelte 5 with the
                     lull-brand tokens, scripts/fake-daemon.mjs serves made-up data for the demo and screenshots
omarchy/             the Omarchy bar widget (QML), with its own AGENTS.md; manifest.json at the root
```

## Checks

```sh
npm test && npm run check && npm run lint
cd app && npm run check && npm run lint && npm run screenshots
```

`npm run screenshots` runs Electron on Chromium's headless platform against the fake daemon. Look at every image after a change to the window.

An end-to-end check, with no network and no microphone:

```sh
uv run --with piper-tts --with numpy python -I bench/session.py <piper-voices> /tmp/session.wav
lull-sail daemon --audio-file /tmp/session.wav --fake-provider --exit-when-done --no-socket
```

It must print 11 utterances, 4 turns and no turn for the background sentences.
