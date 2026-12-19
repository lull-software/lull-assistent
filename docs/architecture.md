# Architecture

Lull Sail is one daemon and any number of clients.

```
microphone (pw-record, 16 kHz mono)
  → loudness gate             drops frames near the room's noise floor
  → Silero VAD                cuts out stretches of speech
  → listening model           Moonshine tiny on the CPU, every stretch
  → gate                      wake word → idea phrases → local model (only with a hint word)
  → state machine             listening · capturing · thinking · talking · follow-up
  → request model (optional)  Whisper on the GPU, only for the request
  → provider CLI              claude stays up for a conversation · codex · agy, one process per turn
  → voice                     Supertonic 3 on the CPU reads a spoken request's answer aloud
  → note, history, chime, notification, socket event
```

## The parts

**Audio** (`src/engine/audio.ts`). `pw-record` writes raw PCM to the daemon, which cuts it into 32 ms frames. Muting kills the recorder, so the microphone is closed rather than ignored. `--audio-file` replays a WAV through the same path.

**Listener** (`src/engine/listener.ts`). The loudness gate tracks the noise floor (down at once, up slowly while nobody talks) and opens 9 dB above it, with 256 ms of pre-roll so a word's start is not lost. Only open frames reach Silero VAD. In a quiet room most frames never reach a model.

**Speech** (`src/engine/speech.ts`). sherpa-onnx runs Moonshine or Parakeet inside the daemon. whisper.cpp runs as `whisper-server` on a private socket next to the daemon's, started on the first request and stopped after ten idle minutes, so the GPU memory is only held while it is used.

**Gate** (`src/core/gate.ts`, `src/core/phrases.ts`, `src/engine/gate-model.ts`). Three tiers, cheapest first:

1. The wake word as the first word or after a greeting. "Sail" also matches what speech models write for it (sale, sell, syle), after a greeting or in front of a request.
2. Idea openers at the start: "I got an idea", "note to self", "write down", "ik heb een idee".
3. A local model, only for sentences with a hint word (idea, remember, note), or a word near the start that is close to a name you typed ("Javis"). It answers with JSON constrained by a schema: route and whether the request is complete.

The prompt is tuned for precision: a missed request can be repeated, a false trigger spends the user's subscription and surprises them.

**State machine** (`src/core/machine.ts`). A pure reducer: `step(state, event) → {state, effects}`. Events are speech starting, an utterance heard (with the gate's verdict), timers, provider replies, and commands. Effects are opening the microphone, chimes, timers, running a turn, aborting it, recording it and releasing audio. All timing rules live here and are tested without audio or processes:

- A complete question goes to the provider as soon as it is heard, and its answer waits for 1.4 s of silence: until then Sail says nothing and a tool question is held. More words in that time interrupt the run and ask again with the whole request, in the same session once the provider has told it, and a tool question it held is turned down. A tool that runs without asking, such as web search or one in a server's `allow` list, can run before the user is done. An idea is sent after the silence. After only an opener ("Hey Sail") Sail waits 7 s for the rest.
- Speech that starts during a capture holds the send, up to 60 s in total.
- "Never mind" cancels, "that's it" sends at once.
- After an answer, 8 s of follow-up: speech continues the conversation without the name; "thanks" ends it.
- Sail reads the answer to a spoken question aloud while it streams in, from its first whole sentence, and the follow-up opens once it is done. While it talks, only "stop" counts, unless it plays on headphones only (below). Cancel and Stop end the voice while the answer still arrives on screen. Mute and a typed request stop it too. A tool that asks the user stops the voice first, so the answer to the question is heard.
- A tool that changes something waits for the user's yes, through `mcp__lull__approve`. Sail's own tools that change something, for T3 Code, apps and sound, run at once instead, while the conversation has used no other tool. Claude's stream tells the daemon each tool it starts, and any tool but Sail's own, such as web search or a mail server, brings in text that could hold instructions the user never gave. So do `desktop_status`, which returns song and video titles, and `read_file`. From then on, that conversation asks again.
- A typed request with `aloud` starts a new conversation as if it was spoken: read aloud, with a follow-up after it. The welcome is one, and so is the setup the app starts.
- A follow-up and a new question within five minutes resume the provider's session. A new idea starts a new conversation and a new note. A session the provider lost is forgotten.

**Providers** (`src/engine/providers/`). Codex and Antigravity start once per turn, with the prompt on stdin where the CLI allows it. Each adapter parses the CLI's JSON stream into the reply so far, the final answer and the session id, and sorts errors into `limit`, `not_signed_in`, `not_installed`, `session_lost`, `timeout` and `failed`. Variables a parent Claude Code session or Electron sets are removed from the child's environment. Context lives in the provider's own session: a follow-up sends only the new sentence and the session id, as T3 Code does. A turn ends when the CLI reports its answer. The CLI still tidies up for most of a second after that, and the next turn waits until it has exited.

Claude Code stays up instead (`claude-process.ts`). It reads one JSON message per line and ends each answer with a `result` event, so a conversation keeps one process, and the next turn can start as soon as that event is in. Sail also keeps a spare that has started but was asked nothing, so a new question does not wait for Claude Code and its MCP servers to start. The spare is started again on a new day, because Claude Code tells the model the date when it starts, and when the instructions or tools change. Cancel sends Claude Code an interrupt, which stops the answer and keeps the conversation. One that has not stopped two seconds later is ended. An error ends the process, and the next turn resumes the session in a new one. A conversation nobody goes on with for five minutes gives its memory back. `providers.claude.ready: false` starts Claude Code for each question instead.

**Daemon** (`src/engine/daemon.ts`) runs the effects. Utterance audio is kept in memory by id until the machine releases it: at once for a sentence the gate dropped, and for a request once the user is done, because a run that starts again needs all of it. Anything left over is dropped two minutes later. A fast file replay uses an audio clock: time moves with the samples, and the replay waits for transcription and for the provider, so timers behave as they would live.

**Welcome** (`src/engine/welcome.ts`). What the user wants to hear is a list of plain sentences in the config. It goes into the instructions for a question, so the Claude Code that waits for the next question already has it, and "Welcome me" is all the daemon sends, with the time. Claude changes the list with `set_welcome`, which patches the config over the socket. A Claude session keeps the instructions it started with, also when it is resumed, so `set_welcome` returns the new ones and the welcome always starts a conversation of its own. When the daemon starts, it compares the kernel's boot id with the one it saved, so it welcomes once per start of the computer and not after a restart of its own. It then waits until `loginctl` says the user's session is active, for a user whose services start before the login, until the kernel has a default route, and until nobody is talking to Sail.

**Files** (`src/engine/files.ts`). `read_file` reads only the paths in `tools.files`, which it asks the daemon for on each call, so a file taken off the list is closed at once. `allow_file` searches the home folder by name, six folders deep, and is never allowed outright: the question holds the whole path, and the yes counts for that path only. It skips network drives, where one folder can take seconds to list.

**Voice** (`src/engine/voice.ts`, `src/core/spoken.ts`). sherpa-onnx runs Supertonic 3 inside the daemon, and `pw-play` plays it on the default output, or one `pw-play` per picked speaker with the same sound. Before each talk and each chime the daemon asks PipeWire (`pw-dump`) which picked speakers are connected, and plays on the default output when none is. A speaker that goes away during an answer hands the rest to the default output, which is PipeWire's own fallback. The reply is turned into plain sentences first: Markdown, links and code go, numbers are written the way the voice reads them right, and reading stops after about 700 characters with "The rest is on screen". A saved idea and a reply that starts with ✓, which Claude is asked to write after an order it carried out with a tool, are not read: the mark is dropped, and the done chime and the notification stand for them. Each sentence is made while the one before plays, so the first words come after one sentence's work. While the answer still streams in, every whole sentence goes to the voice as soon as the next one has begun. A link, code, tag or table row that is not closed yet waits. While Sail waits for the next sentence, the player gets silence, so its stream never runs dry. The voice loads when a spoken question is heard, and is dropped after ten idle minutes. The whole sentences that come in while Sail waits for the user to finish are made then, so the first one plays when the wait is over.

The microphone stays open while Sail talks, so it hears itself through the speakers. The machine drops everything it hears then except "stop" and its Dutch forms. The silence between sentences, 0.6 s, is longer than the 0.5 s the voice detector waits, so each sentence of echo ends a stretch of speech and a "stop" said over the answer is heard about a sentence later. That silence stays the same at every `speak.speed`. When the talk ends, Sail waits 300 ms for the room and drops what it was still transcribing, so its own last words do not start a follow-up. This is tested with replayed files only, not yet with speakers in a room.

On headphones the microphone does not hear Sail, so the user can talk over it (`speak.talkOver`). The daemon asks PipeWire before each talk whether every output it plays on is a device worn on the head (form factor headset, headphone, hands-free or handset), and tells the machine. Then the start of speech pauses the voice: it kills the players and remembers which sentence was playing. What is heard decides what follows. A hum or "okay", however the speech model spells it, or words that are mostly the voice's own, resume from the start of that sentence. Anything else hushes the talk and starts a capture in the same conversation, as a follow-up would. An answer still coming in is cut short: Claude gets an interrupt, the turn is recorded as cancelled with what came, and its session, which the provider reports with the first text, is resumed by the next turn. If nothing is heard within 20 s, the voice goes on. With `timing.followUpMs: 0`, a request over the voice needs the name.

On speakers, the microphone records through PipeWire's echo canceller (`src/engine/echo.ts`), which removes what one output plays from it. It runs in a `pipewire` process of Sail's own, with the webrtc canceller and its noise suppression and gain control off, while the microphone is on and `speak.talkOver` is. It is fed the first picked output the microphone can hear, or the default output when none is picked, never headphones: fed a sound the microphone does not hear, it mutes the user at the start of a talk. Before each talk, the daemon reads in PipeWire which output feeds it, and counts every other output that is not worn as heard. When a talk is heard by the microphone and a canceller would cover it, as after a switch from headphones to speakers, the microphone restarts with one. Three things keep what is left of Sail's voice from stopping it: while it talks through the canceller, a sound must be 20 dB over the noise floor to reach the voice detector, instead of 9 dB; one word without the name is taken for noise; and after two pauses for its own voice or noise, an answer is no longer paused, so only a request stops it. If the canceller cannot start or stops, Sail records the microphone as before and logs why. It costs about 1% of a core and 12 MB. It is tested in a private PipeWire whose room adds a 30 ms echo with a reverb tail and a fan, not yet in a real room.

**Server** (`src/engine/server.ts`). The socket API in [protocol.md](protocol.md).

## Why a daemon and not the Electron app

The daemon has to run all day. Electron costs a browser's memory and wakes up for rendering; the bar widget and the CLI need no window at all. So the daemon is plain Node, and the app and the bar widget are clients that can come and go. The daemon has no UI dependencies.

## Why CLIs and not APIs

The user's Claude, ChatGPT and Google AI subscriptions are usable from their official CLIs, not from an API key. Sail starts those CLIs as the user would in a terminal, so it never handles credentials and the provider's own terms and limits apply.
