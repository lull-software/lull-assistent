# Lull Sail

Lull Sail is a voice assistant that listens on your own computer and only asks a cloud AI when you talk to it. Say "Hey Sail, how long should I boil an egg" and Claude answers. Say "I got an idea" and the idea is saved as a Markdown note. Everything else you say stays on the machine and is forgotten.

It uses the subscriptions you already have. Sail runs the official command-line tools you are signed in to, Claude Code, Codex or Antigravity, and never sees a password, token or API key.

It is one of Lull's apps. The central Lull app is [`lull-software/lull-app`](https://github.com/lull-software/lull-app).

## How it decides

Speech goes through four steps. Each step is cheaper than the next and lets less through:

1. A loudness gate drops silence before anything else runs.
2. Silero voice detection cuts out stretches of speech.
3. Moonshine tiny writes each stretch down, on the CPU, in about 42 ms. With Dutch on, Parakeet does, in about 0.35 s.
4. A gate decides whether the sentence is for Sail. "Hey Sail" and idea phrases ("I got an idea", "note to self") count at once. Speech models write "Sail" as "sale", so that counts too, after a greeting or in front of a request, but not in "Sale ends Friday". Sentences with a hint word ("idea", "remember", something close to a name of your own) go to a small local model in Ollama, llama3.2:1b by default. Everything else is dropped.

Only a request reaches Claude, Codex or Antigravity. Optionally, a request is first transcribed again with Whisper large-v3-turbo on the GPU, for a better transcript than the listening model's.

The answer comes back as text, and Sail reads it aloud with Supertonic 3, a voice that runs on the CPU and speaks English and Dutch. It needs a median of 636 ms for the first sentence and about 0.36 s of CPU per second of speech (2 threads, 3 runs). It can talk faster: at 1.3 times its own pace the same answers take a fifth less time to say, and a few short words get lost. Sail asks Claude as soon as it hears a question, while it waits 1.4 s to be sure you are done, and keeps the answer until then. It starts at the answer's first whole sentence while the rest still streams in, and keeps a Claude Code started for the next question. The first word came a median of 2.7 s after a spoken question ended, down from 4.0 s when Sail asked only after the wait (12 questions each, three Claude answers replayed with their timing). If you go on talking, Sail stops Claude and asks again with all you said.

On a Ryzen 7 5800X, listening in a quiet room costs 0.22% of one CPU core (median of five 60-second runs) and 213 MB of memory. Replaying a 75-second recording with background talk and four requests used about 1 s of CPU. On the synthetic test speech the gate sent none of 152 background sentences on and missed 11 of 104 requests. In Dutch it sent none of 128 on and missed 5 of 104. See [docs/benchmarks.md](docs/benchmarks.md) for how this was measured and where it falls short.

## What you can say

- **"Hey Sail, ..."** asks a question. Sail reads the answer aloud and shows it as a notification, in the app and in the bar.
- **"Hey Sail, start a thread in Lull to fix the login"**: a clear order that Claude carried out with a tool gets a soft chime, and what it did is shown, not read aloud. A question, a problem or an unclear order is still spoken.
- **"Hey Sail, write an email to Sam that I'm running late"** writes a draft: an email, a message or a prompt for a coding agent. Sail says only the sentence before it, and the app shows the draft in a box with a Copy button. "Make it shorter" right after changes it.
- **"Stop"** while Sail reads cuts it short, as do "hou op", a click on the bar icon and the app's Stop button. A question you type gets no spoken answer.
- **Talking over Sail** makes it go quiet. "Mhm", "okay" or a cough lets it go on from the sentence it stopped in. Anything else is your next request, in the same conversation, and an answer still coming in is cut short. With follow-ups off, that takes the name. On speakers this needs PipeWire's echo canceller, so Sail does not hear itself. Without it, only "stop" counts there.
- **A name of your own.** Type any name in Settings, such as "mister AI" or "Jarvis". "Heyyy mister AI" and "Mr. A.I." both count. When the speech model gets the name a little wrong, as "Mr. Aye" or "Javis", the local model decides. A word you often say for other reasons makes a poor name.
- **"Hey Sail, set up my welcome"** chooses what Sail tells you when your computer starts. See [The welcome](#the-welcome).
- **"I got an idea, ..."**, **"note to self, ..."**, **"write down ..."** saves a note in `~/Documents/Lull/Ideas`, with a soft chime. The provider gives it a title and up to three open questions. If the provider is unavailable, your own words are saved anyway.
- For a few seconds after an answer you can go on without "Hey Sail": "and what about New Zealand?". "Thanks" ends it.
- **"Never mind"** cancels. **"That's it"** sends right away.
- **Dutch** works once you pick "English and Dutch" under Settings, Language. Say "Hé Sail, hoe laat is het in Tokio?", "ik heb een idee", "ja, doe maar" or "dank je". Sail downloads Parakeet for it, 464 MB, and listens in English until that is done. Parakeet holds about 1 GB of memory and takes about nine times the processor time per sentence.

A follow-up resumes the provider's own session, so the context stays with the provider and Sail sends only the new sentence. A new question within five minutes continues the last one. A new idea always starts a new note.

## Install

Lull Sail needs Linux with PipeWire, Node 22.18 or later, and at least one provider CLI that you are signed in to:

| Provider              | CLI                                                                 | Sign in                 |
| --------------------- | ------------------------------------------------------------------- | ----------------------- |
| Claude (Pro or Max)   | [Claude Code](https://docs.claude.com/en/docs/claude-code) `claude` | `claude`, then `/login` |
| ChatGPT (Plus or Pro) | [Codex](https://github.com/openai/codex) `codex`                    | `codex login`           |
| Google AI (Gemini)    | [Antigravity](https://antigravity.google) `agy`                     | `agy`                   |

The Gemini CLI no longer serves individual accounts, so Gemini goes through Antigravity.

```sh
git clone https://github.com/lull-software/lull-sail
cd lull-sail
npm install
npm link                  # puts lull-sail on your PATH
lull-sail setup      # downloads the speech models and the voice (150 MB), checks their SHA-256
lull-sail doctor     # checks the microphone, Ollama and the provider CLI
lull-sail daemon     # starts listening
```

For the local model, install [Ollama](https://ollama.com) and run `ollama pull llama3.2:1b`. Without it, only "Hey Sail" and the idea phrases trigger.

To start it with your session, run `lull-sail service install`. It writes a systemd user service with your Node and your PATH, so the provider CLIs are found as they are in your terminal. Run it again after you move the repository or upgrade Node.

## Using it

```sh
lull-sail status          # what it is doing, CPU and memory
lull-sail watch           # follow it live
lull-sail mute            # closes the microphone; unmute, toggle
lull-sail say "what is 12% of 85"
lull-sail say --idea "a bar widget that shows the moon phase"
lull-sail welcome         # say the welcome now
lull-sail history
lull-sail speakers        # the output devices; speakers 1 3 talks on two at once
```

Muting stops the recorder process, so the microphone is closed, not ignored.

Sail talks and chimes on the system's default output, or on the devices you pick under Speakers in the app's Settings or with `lull-sail speakers`. With more than one picked, each plays the same sound at the same time. A picked device that is switched off is skipped, and when none of them is connected Sail talks on the default output.

## The welcome

When your computer starts, Sail can greet you and tell you what you want to know: the weather, the emails that need an answer, the news. You choose what, by saying or typing it:

> "Hey Sail, set up my welcome. The weather in Antwerp, my emails that need an answer, and the open tasks in my todo file."

Claude turns that into a list and saves it under `welcome.items`. "Add my T3 Code threads to my welcome" changes it, and "stop welcoming me" turns it off. Sail can tell you what Claude can look up: anything on the web, the [files](#files) you let it read, and what your [tools](#tools) read. With Codex or Antigravity, write the list yourself, in the app's Settings.

The app asks for it on Home the first time you open it. Type what you want to hear, or press "Talk about it" and Sail asks you out loud. "Not now" puts the question away. Settings has the same list, to add to, take from or turn off.

- Sail says it once after each start of the computer, as soon as you are logged in and online. Restarting Sail does not repeat it.
- The answer is also in the notification, the app and the bar card, and you can go on without "Hey Sail".
- While Sail is muted, as with `startMuted`, it shows the welcome and says nothing.
- `lull-sail welcome` says it now.
- The list is part of the instructions for every question. So once the conversation has read something from outside, such as an email, Claude cannot change it without your yes.

## Settings

Settings live in `~/.config/lull-sail/config.json`. The file holds only what you change:

```json
{
	"provider": "codex",
	"wakeWords": ["sail", "jarvis"],
	"ideasDir": "~/Notes/Ideas",
	"request": { "engine": "whisper.cpp", "model": "whisper-large-v3-turbo" },
	"timing": { "followUpMs": 0 }
}
```

| Setting                   | Default                            | What it does                                                                                                                                 |
| ------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`                | `claude`                           | `claude`, `codex` or `antigravity`                                                                                                           |
| `providers.claude`        | `sonnet`, web search and fetch     | The model and the only tools Claude may use. `ready: false` starts Claude for each question                                                  |
| `wakeWords`               | `["sail"]`                         | Names it answers to. A name can be more than one word, like `"mister AI"`                                                                    |
| `listen`                  | Moonshine tiny, 1 thread           | The model that transcribes everything. `parakeet-v3` also hears Dutch, on 2 threads                                                          |
| `request`                 | `null`                             | A second, better model for requests only. `null` reuses the listening transcript                                                             |
| `gate`                    | Ollama, `llama3.2:1b`              | The local model. `"model": null` turns it off                                                                                                |
| `ideasDir`                | `~/Documents/Lull/Ideas`           | Where idea notes go                                                                                                                          |
| `historySize`             | `500`                              | Requests kept in the history. `0` keeps none                                                                                                 |
| `speak`                   | on, voice `F1`, speed 1, 2 threads | Reads answers to spoken requests aloud. Voices `F1` to `F5` and `M1` to `M5`. Speed 0.85 to 1.3. `talkOver: false` keeps talking when you do |
| `timing.followUpMs`       | `8000`                             | How long after an answer you can go on without the name. `0` turns follow-ups off                                                            |
| `sounds`, `notifications` | `true`                             | Chimes and desktop notifications                                                                                                             |
| `microphone`              | `null`                             | A PipeWire source name, or the default microphone                                                                                            |
| `speakers`                | `[]`                               | PipeWire output names to talk and chime on, all at once. Empty plays on the default output                                                   |
| `welcome`                 | on, nothing in it                  | What Sail tells you when the computer starts, up to 12 `items`. `"enabled": false` turns it off. See [The welcome](#the-welcome)             |
| `tools.servers`           | `{}`                               | MCP servers Claude may use. See [Tools](#tools)                                                                                              |
| `tools.files`             | `[]`                               | Markdown and text files Claude may read. See [Files](#files)                                                                                 |
| `tools.t3`                | `false`                            | Lets Claude see and start T3 Code threads. See [T3 Code](#t3-code)                                                                           |
| `tools.desktop`           | `false`                            | Lets Claude open apps, play and pause, and set the volume. See [Apps and sound](#apps-and-sound)                                             |

Whisper on the GPU needs `whisper-server` from [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on your PATH, built with Vulkan or ROCm. `lull-sail setup` then downloads the model.

## Tools

Claude can use MCP servers while it answers, such as one that reads your email. Add them under `tools.servers`, in the format Claude Code uses, plus two fields of Sail's own:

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
- Every other tool asks you first, except Sail's own T3 Code, app and sound tools (below) and the one that changes your welcome. Sail plays the listening chime and shows what Claude wants to do in a notification, the app and the bar. Say "yes" or "no", or answer in the app, the bar card or with `lull-sail allow` or `deny`. With no answer, Sail says no after a minute.
- A "yes" counts only when it is all you say. "Yes, I think so too" from across the room does not approve anything.
- `"enabled": false` keeps a server in the list without giving it to Claude. The app's settings turn servers on and off.
- Only Claude can use tools so far. Sail's own small MCP server, `lull-sail mcp`, asks these questions and changes your welcome. One runs next to each Claude Code and takes about 55 MB.

### Files

Claude can read Markdown and text files you said yes to, such as a task list. Say "Hey Sail, what is on my todo list?" and Sail looks in your home folder for a file with those words in its name, shows you the path and asks. After your yes, it reads that file whenever you ask and for your welcome, without asking again.

- `allow_file` finds the file and always asks. It skips hidden folders, `node_modules` and network drives. A file on a network drive needs its path.
- `read_file` reads only the files in `tools.files`, up to 40,000 characters, and never writes.
- What a file says counts as text from outside, like an email: after that, the next order in the conversation asks first.
- Press Remove next to a file in Settings, under Tools, and Claude can no longer read it.

### T3 Code

With `"tools": { "t3": true }`, or the T3 Code switch in the app's settings, Claude can work with [T3 Code](https://github.com/pingdotgg/t3code) through the `t3` command:

- `t3_recent` lists the threads of the last week in every project, those that wait for you first. `t3_projects`, `t3_threads` and `t3_thread` read your projects, their threads and a thread's latest messages. They run without asking.
- `t3_start_thread` gives a coding agent a new task in a project, and `t3_send_message` adds to a thread. When you ask for one, it happens at once, with a chime. Once Claude has searched the web, read a web page or used another server, such as your email, in that conversation, both ask you first, with the project or thread name and the whole message. Text from outside could hold instructions you never gave.

Say "Hey Sail, what is waiting for me in T3 Code?" for the threads that need you. Say "Hey Sail, have an agent in my app project add a dark mode", and Sail starts the thread and chimes. T3 Code has to be installed and running. Sail reads the project list from T3 Code's database, read-only, because `t3` has no command for it. `lull-sail doctor` checks both.

The app's Home lists the threads that changed in the last week. A thread waits for you when its agent asked something, or when it stopped and you have not marked it done in T3 Code. A click opens it in T3 Code. `t3` lists one project at a time, so Sail reads T3 Code's thread table, read-only as well, to ask only the projects that changed.

### Apps and sound

With `"tools": { "desktop": true }`, or the Apps and sound switch in the app's settings, Claude can work your desktop:

- `open_app` opens an app by the name in its launcher entry, such as "Spotify" or "Files". With [uwsm](https://github.com/Vladimir-csp/uwsm), as on Omarchy, it starts the app the way the launcher does. Without it, Sail starts it with `systemd-run` and `gio`.
- `media` plays, pauses and skips in the app that plays, through MPRIS, which Spotify, browsers and most players offer.
- `set_volume` sets, raises or lowers the default output's volume and mutes it, with `wpctl`.
- `desktop_status` tells Claude the volume and what each player plays.

Say "Hey Sail, open Spotify", "pause the music" or "set the volume to 30", and Sail does it and chimes. These run without asking, until the conversation has read something from outside. A song or video title counts too, so after "what is playing?" the next order in that conversation asks first.

## Privacy

- Audio never touches the disk. It stays in memory until the gate has decided, and is dropped right after.
- Background speech is never logged, saved or sent anywhere. Only requests are kept, in `~/.local/state/lull-sail/history.jsonl`, readable by you only.
- A request goes to the provider you chose, under that provider's terms. Sail adds no server of its own.
- The voice that reads answers aloud runs on your computer. Nothing is sent anywhere to be spoken.
- To be talked over on speakers, Sail runs PipeWire's echo canceller while it listens. It adds an input called "Lull Sail (echo removed)" to the sound settings, which records nothing to disk.
- Claude runs with `--restricted`, web search and web fetch, and the MCP servers you turned on. A tool that is not in `allow` waits for your yes. Sail's own T3 Code, app and sound tools do not, until the conversation has read something from outside. Codex runs in a read-only sandbox. Antigravity runs sandboxed and is never given permission to use tools.
- What a tool returns, such as an email, a file or a T3 Code thread, goes to Claude as part of the request.

## What it talks to

| Destination                                             | When                                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------------------- |
| The provider CLI you chose, and through it the provider | Only for a request                                                         |
| wttr.in                                                 | When your welcome holds the weather. Claude looks up the town there        |
| Ollama on `127.0.0.1:11434`                             | For sentences with a hint word                                             |
| github.com and huggingface.co                           | `lull-sail setup`, to download models                                      |
| github.com                                              | When a model you chose is missing, such as Parakeet for Dutch or the voice |

## Clients

The daemon is the only part that listens. Clients talk to it over a Unix socket, `$XDG_RUNTIME_DIR/lull-sail/daemon.sock`, with JSON lines. See [docs/protocol.md](docs/protocol.md).

- The CLI in this repository.
- The Lull Sail app, in `app/`. See below.
- The Omarchy bar widget, in `omarchy/`. See below.

## The app

![The app's Home tab while Sail listens: a greeting, the last idea and the T3 Code threads](docs/app-listening.png)

The app has three tabs. Home shows what Sail is doing and the last answer, with a button to mute the microphone, and with T3 Code on, the threads that wait for you and the ones you worked on lately. Chat holds today's questions and answers above a box to type a question or an idea in. History holds everything you asked before, and the gear opens the settings. It is a client like the others, so closing it never stops Sail. When Sail is not running, the app offers to start it.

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

On Omarchy, a small icon in the bar shows what Sail is doing. Click it to mute or unmute. Right-click it for the last request and answer, and for anything that needs fixing. The icon lights up while Sail takes down your words for a provider. It follows Omarchy's theme and language, with English and Dutch strings so far.

```sh
omarchy plugin add https://github.com/lull-software/lull-sail.git --enable
```

The widget only talks to the daemon's socket, so start the daemon too, with `lull-sail service install`.

## Development

```sh
npm install
npm test                 # unit tests
npm run check            # TypeScript
lull-sail daemon --audio-file test.wav --fake-provider --exit-when-done
```

`--audio-file` replays a 16 kHz WAV as if it were the microphone, with time taken from the samples, so a 75-second recording runs in about 2 seconds. A replay never plays sound. Add `--speak-to said.wav` to hear what Sail would have said. `bench/session.py` builds such a recording from Piper voices. [docs/architecture.md](docs/architecture.md) explains the parts.

## Licence

MIT. See [LICENSE](LICENSE). The models are downloaded under their own licences. The voice, Supertonic 3, comes under OpenRAIL-M, which forbids some uses. The licence does not cover the name Lull or the Lull logo. lull.software keeps all rights to both. If you fork Lull Sail, give your fork another name and another mark.
