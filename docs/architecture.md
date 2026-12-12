# Architecture

Lull assistent is one daemon and any number of clients.

```
microphone (pw-record, 16 kHz mono)
  → loudness gate             drops frames near the room's noise floor
  → Silero VAD                cuts out stretches of speech
  → listening model           Moonshine tiny on the CPU, every stretch
  → gate                      wake word → idea phrases → local model (only with a hint word)
  → state machine             listening · capturing · thinking · follow-up
  → request model (optional)  Whisper on the GPU, only for the request
  → provider CLI              claude · codex · agy, one process per turn, resumed for follow-ups
  → note, history, chime, notification, socket event
```

## The parts

**Audio** (`src/engine/audio.ts`). `pw-record` writes raw PCM to the daemon, which cuts it into 32 ms frames. Muting kills the recorder, so the microphone is closed rather than ignored. `--audio-file` replays a WAV through the same path.

**Listener** (`src/engine/listener.ts`). The loudness gate tracks the noise floor (down at once, up slowly while nobody talks) and opens 9 dB above it, with 256 ms of pre-roll so a word's start is not lost. Only open frames reach Silero VAD. In a quiet room most frames never reach a model.

**Speech** (`src/engine/speech.ts`). sherpa-onnx runs Moonshine or Parakeet inside the daemon. whisper.cpp runs as `whisper-server` on a private socket next to the daemon's, started on the first request and stopped after ten idle minutes, so the GPU memory is only held while it is used.

**Gate** (`src/core/gate.ts`, `src/core/phrases.ts`, `src/engine/gate-model.ts`). Three tiers, cheapest first:

1. The wake word as the first word or after a greeting. "Lull" also matches how speech models write it: lol, lul, lo.
2. Idea openers at the start: "I got an idea", "note to self", "write down", "ik heb een idee".
3. A local model, only for sentences with a hint word (idea, remember, note), a name-like word near the start (low, law, hello), or a short l-word after a greeting ("Hey Lowe"). It answers with JSON constrained by a schema: route and whether the request is complete.

The prompt is tuned for precision: a missed request can be repeated, a false trigger spends the user's subscription and surprises them.

**State machine** (`src/core/machine.ts`). A pure reducer: `step(state, event) → {state, effects}`. Events are speech starting, an utterance heard (with the gate's verdict), timers, provider replies, and commands. Effects are opening the microphone, chimes, timers, running a turn, aborting it, recording it and releasing audio. All timing rules live here and are tested without audio or processes:

- A complete request is sent after 1.4 s of silence; after only an opener ("Hey Lull") Lull waits 7 s for the rest.
- Speech that starts during a capture holds the send, up to 60 s in total.
- "Never mind" cancels, "that's it" sends at once.
- After an answer, 8 s of follow-up: speech continues the conversation without the name; "thanks" ends it.
- A follow-up and a new question within five minutes resume the provider's session. A new idea starts a new conversation and a new note. A session the provider lost is forgotten.

**Providers** (`src/engine/providers/`). One process per turn, with the prompt on stdin where the CLI allows it. Each adapter parses the CLI's JSON stream into the reply so far, the final answer and the session id, and sorts errors into `limit`, `not_signed_in`, `not_installed`, `session_lost`, `timeout` and `failed`. Variables a parent Claude Code session or Electron sets are removed from the child's environment. Context lives in the provider's own session: a follow-up sends only the new sentence and the session id, as T3 Code does.

**Daemon** (`src/engine/daemon.ts`) runs the effects. Utterance audio is kept in memory by id until the machine releases it: at once for a sentence the gate dropped, after the second transcription for a request. Anything left over is dropped two minutes later. A fast file replay uses an audio clock: time moves with the samples, and the replay waits for transcription and for the provider, so timers behave as they would live.

**Server** (`src/engine/server.ts`). The socket API in [protocol.md](protocol.md).

## Why a daemon and not the Electron app

The daemon has to run all day. Electron costs a browser's memory and wakes up for rendering; the bar widget and the CLI need no window at all. So the daemon is plain Node, and the app and the bar widget are clients that can come and go. The daemon has no UI dependencies.

## Why CLIs and not APIs

The user's Claude, ChatGPT and Google AI subscriptions are usable from their official CLIs, not from an API key. Lull starts those CLIs as the user would in a terminal, so it never handles credentials and the provider's own terms and limits apply.
