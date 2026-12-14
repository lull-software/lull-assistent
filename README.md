# Lull assistent

Lull assistent is a voice assistant that listens on your own computer and only asks a cloud AI when you talk to it. Say "Hey Lull, how long should I boil an egg" and Claude answers. Say "I got an idea" and the idea is saved as a Markdown note. Everything else you say stays on the machine and is forgotten.

It uses the subscriptions you already have. Lull runs the official command-line tools you are signed in to, Claude Code, Codex or Antigravity, and never sees a password, token or API key.

It is one of Lull's apps. The central Lull app is [`lull-software/lull-app`](https://github.com/lull-software/lull-app).

## How it decides

Speech goes through four steps. Each step is cheaper than the next and lets less through:

1. A loudness gate drops silence before anything else runs.
2. Silero voice detection cuts out stretches of speech.
3. Moonshine tiny writes each stretch down, on the CPU, in about 42 ms. With Dutch on, Parakeet does, in about 0.35 s.
4. A gate decides whether the sentence is for Lull. "Hey Lull" and idea phrases ("I got an idea", "note to self") count at once. Sentences with a hint word ("idea", "remember", something close to the name) go to a small local model in Ollama, llama3.2:1b by default. Everything else is dropped.

Only a request reaches Claude, Codex or Antigravity. Optionally, a request is first transcribed again with Whisper large-v3-turbo on the GPU, for a better transcript than the listening model's.

The answer comes back as text, and Lull reads it aloud with Supertonic 3, a voice that runs on the CPU and speaks English and Dutch. It needs a median of 636 ms for the first sentence and about 0.36 s of CPU per second of speech (2 threads, 3 runs). It can talk faster: at 1.3 times its own pace the same answers take a fifth less time to say, and a few short words get lost. Lull starts at the answer's first whole sentence while the rest still streams in: the first word came a median of 5.1 s after a spoken question ended, down from 6.5 s (12 questions each, Claude answers replayed with their timing).

On a Ryzen 7 5800X, listening in a quiet room costs 0.22% of one CPU core (median of five 60-second runs) and 213 MB of memory. Replaying a 75-second recording with background talk and four requests used about 1 s of CPU. On the synthetic test speech the gate sent none of 88 background sentences on and missed 12 of 80 requests. In Dutch it sent 1 of 96 on and missed 2 of 80. See [docs/benchmarks.md](docs/benchmarks.md) for how this was measured and where it falls short.

## What you can say

- **"Hey Lull, ..."** asks a question. Lull reads the answer aloud and shows it as a notification, in the app and in the bar.
- **"Hey Lull, write an email to Sam that I'm running late"** writes a draft: an email, a message or a prompt for a coding agent. Lull says only the sentence before it, and the app shows the draft in a box with a Copy button. "Make it shorter" right after changes it.
- **"Stop"** while Lull reads cuts it short, as do "hou op", a click on the bar icon and the app's Stop button. A question you type gets no spoken answer.
- **A name of your own.** Type any name in Settings, such as "mister AI" or "Jarvis". "Heyyy mister AI" and "Mr. A.I." both count. When the speech model gets the name a little wrong, as "Mr. Aye" or "Javis", the local model decides. A word you often say for other reasons makes a poor name.
- **"I got an idea, ..."**, **"note to self, ..."**, **"write down ..."** saves a note in `~/Documents/Lull/Ideas`. The provider gives it a title and up to three open questions. If the provider is unavailable, your own words are saved anyway.
- For a few seconds after an answer you can go on without "Hey Lull": "and what about New Zealand?". "Thanks" ends it.
- **"Never mind"** cancels. **"That's it"** sends right away.
- **Dutch** works once you pick "English and Dutch" under Settings, Language. Say "Hé Lull, hoe laat is het in Tokio?", "ik heb een idee", "ja, doe maar" or "dank je". Lull downloads Parakeet for it, 464 MB, and listens in English until that is done. Parakeet holds about 1 GB of memory and takes about nine times the processor time per sentence. With Dutch on, "lol" and "lul" only count as Lull after a greeting, because they are everyday Dutch words.

A follow-up resumes the provider's own session, so the context stays with the provider and Lull sends only the new sentence. A new question within five minutes continues the last one. A new idea always starts a new note.

## Install

Lull assistent needs Linux with PipeWire, Node 22.18 or later, and at least one provider CLI that you are signed in to:

| Provider              | CLI                                                                 | Sign in                 |
| --------------------- | ------------------------------------------------------------------- | ----------------------- |
| Claude (Pro or Max)   | [Claude Code](https://docs.claude.com/en/docs/claude-code) `claude` | `claude`, then `/login` |
| ChatGPT (Plus or Pro) | [Codex](https://github.com/openai/codex) `codex`                    | `codex login`           |
| Google AI (Gemini)    | [Antigravity](https://antigravity.google) `agy`                     | `agy`                   |

The Gemini CLI no longer serves individual accounts, so Gemini goes through Antigravity.

```sh
git clone https://github.com/lull-software/lull-assistent
cd lull-assistent
npm install
npm link                  # puts lull-assistent on your PATH
lull-assistent setup      # downloads the speech models and the voice (150 MB), checks their SHA-256
lull-assistent doctor     # checks the microphone, Ollama and the provider CLI
lull-assistent daemon     # starts listening
```

For the local model, install [Ollama](https://ollama.com) and run `ollama pull llama3.2:1b`. Without it, only "Hey Lull" and the idea phrases trigger.

To start it with your session, run `lull-assistent service install`. It writes a systemd user service with your Node and your PATH, so the provider CLIs are found as they are in your terminal. Run it again after you move the repository or upgrade Node.

## Using it

```sh
lull-assistent status          # what it is doing, CPU and memory
lull-assistent watch           # follow it live
lull-assistent mute            # closes the microphone; unmute, toggle
lull-assistent say "what is 12% of 85"
lull-assistent say --idea "a bar widget that shows the moon phase"
lull-assistent history
lull-assistent speakers        # the output devices; speakers 1 3 talks on two at once
```

Muting stops the recorder process, so the microphone is closed, not ignored.

Lull talks and chimes on the system's default output, or on the devices you pick under Speakers in the app's Settings or with `lull-assistent speakers`. With more than one picked, each plays the same sound at the same time. A picked device that is switched off is skipped, and when none of them is connected Lull talks on the default output.

## Settings

Settings live in `~/.config/lull-assistent/config.json`. The file holds only what you change:

```json
{
	"provider": "codex",
	"wakeWords": ["lull", "jarvis"],
	"ideasDir": "~/Notes/Ideas",
	"request": { "engine": "whisper.cpp", "model": "whisper-large-v3-turbo" },
	"timing": { "followUpMs": 0 }
}
```

| Setting                   | Default                            | What it does                                                                                    |
| ------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| `provider`                | `claude`                           | `claude`, `codex` or `antigravity`                                                              |
| `providers.claude`        | `sonnet`, web search and fetch     | The model and the only tools Claude may use                                                     |
| `wakeWords`               | `["lull"]`                         | Names it answers to. A name can be more than one word, like `"mister AI"`                       |
| `listen`                  | Moonshine tiny, 1 thread           | The model that transcribes everything. `parakeet-v3` also hears Dutch                           |
| `request`                 | `null`                             | A second, better model for requests only. `null` reuses the listening transcript                |
| `gate`                    | Ollama, `llama3.2:1b`              | The local model. `"model": null` turns it off                                                   |
| `ideasDir`                | `~/Documents/Lull/Ideas`           | Where idea notes go                                                                             |
| `historySize`             | `500`                              | Requests kept in the history. `0` keeps none                                                    |
| `speak`                   | on, voice `F1`, speed 1, 2 threads | Reads answers to spoken requests aloud. Voices `F1` to `F5` and `M1` to `M5`. Speed 0.85 to 1.3 |
| `timing.followUpMs`       | `8000`                             | How long after an answer you can go on without the name. `0` turns follow-ups off               |
| `sounds`, `notifications` | `true`                             | Chimes and desktop notifications                                                                |
| `microphone`              | `null`                             | A PipeWire source name, or the default microphone                                               |
| `speakers`                | `[]`                               | PipeWire output names to talk and chime on, all at once. Empty plays on the default output      |
| `tools.servers`           | `{}`                               | MCP servers Claude may use. See [Tools](#tools)                                                 |
| `tools.t3`                | `false`                            | Lets Claude see and start T3 Code threads. See [T3 Code](#t3-code)                              |

Whisper on the GPU needs `whisper-server` from [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on your PATH, built with Vulkan or ROCm. `lull-assistent setup` then downloads the model.

## Tools

Claude can use MCP servers while it answers, such as one that reads your email. Add them under `tools.servers`, in the format Claude Code uses, plus two fields of Lull's own:

```json
{
	"tools": {
		"servers": {
			"mail": {
				"command": "uv",
				"args": ["run", "--script", "/path/to/mail-server.py"],
				"allow": ["search_emails", "read_email"]
			}
		}
	}
}
```

- `allow` names the tools that run without asking. Give it the tools that only read.
- Every other tool asks you first. Lull plays the listening chime and shows what Claude wants to do in a notification, the app and the bar. Say "yes" or "no", or answer in the app, the bar card or with `lull-assistent allow` or `deny`. With no answer, Lull says no after a minute.
- A "yes" counts only when it is all you say. "Yes, I think so too" from across the room does not approve anything.
- `"enabled": false` keeps a server in the list without giving it to Claude. The app's settings turn servers on and off.
- Only Claude can use tools so far. Lull starts its own small MCP server, `lull-assistent mcp`, for the questions.

### T3 Code

With `"tools": { "t3": true }`, or the T3 Code switch in the app's settings, Claude can work with [T3 Code](https://github.com/pingdotgg/t3code) through the `t3` command:

- `t3_recent` lists the threads of the last week in every project, those that wait for you first. `t3_projects`, `t3_threads` and `t3_thread` read your projects, their threads and a thread's latest messages. They run without asking.
- `t3_start_thread` gives a coding agent a new task in a project, and `t3_send_message` adds to a thread. Both ask you first, with the project or thread name and the whole message.

Say "Hey Lull, what is waiting for me in T3 Code?" for the threads that need you. Say "Hey Lull, have an agent in my app project add a dark mode" and Lull asks "Start a T3 Code thread in app" before anything starts. T3 Code has to be installed and running. Lull reads the project list from T3 Code's database, read-only, because `t3` has no command for it. `lull-assistent doctor` checks both.

The app's Home lists the threads that changed in the last week. A thread waits for you when its agent asked something, or when it stopped and you have not marked it done in T3 Code. A click opens it in T3 Code. `t3` lists one project at a time, so Lull reads T3 Code's thread table, read-only as well, to ask only the projects that changed.

## Privacy

- Audio never touches the disk. It stays in memory until the gate has decided, and is dropped right after.
- Background speech is never logged, saved or sent anywhere. Only requests are kept, in `~/.local/state/lull-assistent/history.jsonl`, readable by you only.
- A request goes to the provider you chose, under that provider's terms. Lull adds no server of its own.
- The voice that reads answers aloud runs on your computer. Nothing is sent anywhere to be spoken.
- Claude runs with `--restricted`, web search and web fetch, and the MCP servers you turned on. A tool that is not in `allow` waits for your yes. Codex runs in a read-only sandbox. Antigravity runs sandboxed and is never given permission to use tools.
- What a tool returns, such as an email or a T3 Code thread, goes to Claude as part of the request.

## What it talks to

| Destination                                             | When                                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------------------- |
| The provider CLI you chose, and through it the provider | Only for a request                                                         |
| Ollama on `127.0.0.1:11434`                             | For sentences with a hint word                                             |
| github.com and huggingface.co                           | `lull-assistent setup`, to download models                                 |
| github.com                                              | When a model you chose is missing, such as Parakeet for Dutch or the voice |

## Clients

The daemon is the only part that listens. Clients talk to it over a Unix socket, `$XDG_RUNTIME_DIR/lull-assistent/daemon.sock`, with JSON lines. See [docs/protocol.md](docs/protocol.md).

- The CLI in this repository.
- The Lull assistent app, in `app/`. See below.
- The Omarchy bar widget, in `omarchy/`. See below.

## The app

![The app's Home tab while Lull listens: a greeting, the last idea and the T3 Code threads](docs/app-listening.png)

The app has three tabs. Home shows what Lull is doing and the last answer, with a button to mute the microphone, and with T3 Code on, the threads that wait for you and the ones you worked on lately. Chat holds today's questions and answers above a box to type a question or an idea in. History holds everything you asked before, and the gear opens the settings. It is a client like the others, so closing it never stops Lull. When Lull is not running, the app offers to start it.

```sh
cd app
npm install
npm start             # builds and opens the app
npm run demo          # the app against a stand-in daemon with made-up requests
npm run screenshots   # every state at desktop and phone width, into app/out/screenshots
```

There is no installable package yet. Run it from the checkout.

## The Omarchy bar widget

![The bar widget and the card it opens, while listening, taking down an idea, and with a problem](docs/omarchy-widget.png)

On Omarchy, a small icon in the bar shows what Lull is doing. Click it to mute or unmute. Right-click it for the last request and answer, and for anything that needs fixing. The icon lights up while Lull takes down your words for a provider. It follows Omarchy's theme and language, with English and Dutch strings so far.

```sh
omarchy plugin add https://github.com/lull-software/lull-assistent.git --enable
```

The widget only talks to the daemon's socket, so start the daemon too, with `lull-assistent service install`.

## Development

```sh
npm install
npm test                 # unit tests
npm run check            # TypeScript
lull-assistent daemon --audio-file test.wav --fake-provider --exit-when-done
```

`--audio-file` replays a 16 kHz WAV as if it were the microphone, with time taken from the samples, so a 75-second recording runs in about 2 seconds. A replay never plays sound. Add `--speak-to said.wav` to hear what Lull would have said. `bench/session.py` builds such a recording from Piper voices. [docs/architecture.md](docs/architecture.md) explains the parts.

## Licence

MIT. See [LICENSE](LICENSE). The models are downloaded under their own licences. The voice, Supertonic 3, comes under OpenRAIL-M, which forbids some uses. The licence does not cover the name Lull or the Lull logo. lull.software keeps all rights to both. If you fork Lull assistent, give your fork another name and another mark.
