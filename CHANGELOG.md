# Changelog

## 0.1.0 (unreleased)

- Files: Claude can read the Markdown and text files you said yes to, such as a task list. "What is on my todo list?" finds the file, shows its path and asks once. The files are in `tools.files`.
- A welcome when the computer starts: Sail greets you and tells you what you chose, such as the weather and the emails that need an answer. "Hey Sail, set up my welcome" chooses it, by talking or typing, the app asks for it on Home the first time, and `lull-sail welcome` says it now. Sail's own MCP server now always runs next to Claude Code, for about 55 MB each.
- Apps and sound: with `tools.desktop`, "open Spotify", "pause the music", "next song" and "set the volume to 30" happen at once, with a chime. Apps start the way the launcher starts them, music goes through MPRIS and the volume through `wpctl`. After a web page, an email or a song title in the same conversation, it asks first.
- The project is called Lull Sail now: the repository, the command `lull-sail`, the service, the bar widget `software.lull.sail` and the folders. Settings, history and models stay when you stop the old daemon with `lull-assistent service uninstall` and rename `lull-assistent` to `lull-sail` in `~/.config`, `~/.local/share` and `~/.local/state`.
- Parakeet runs on two threads, so Sail hears a request about 0.13 s sooner, for a third more processor time per sentence. A config without `threads` gets two, and "English and Dutch" in Settings picks two.
- Faster answers: Sail asks Claude as soon as it hears a question and keeps the answer until you are done, so the first word comes about 1.3 s sooner, 2.7 s after you stop instead of 4.0 s (measured with replayed answers). If you go on talking, it asks again with all you said.
- T3 Code orders run at once: "have an agent in app add a dark mode" starts the thread without a yes-or-no question. Once Claude has read a web page or used another tool, such as your email, in that conversation, it asks again.
- Quiet when it just did what you asked: a clear order that Claude carried out with a tool gets a soft chime and its text on screen, and a saved idea gets the chime only. Questions, problems and unclear orders are still spoken.
- Talk over Sail: it goes quiet as soon as you speak. "Mhm" or a cough lets it go on from the sentence it stopped in, and anything else is your next request in the same conversation. On speakers Sail removes its own voice from the microphone with PipeWire's echo canceller. Without the canceller, only "stop" counts there, as before. `speak.talkOver: false` turns it off.
- Claude answers sooner: Sail keeps a Claude Code started for the next question, and a conversation keeps its own, so its first words come about 0.6 s sooner. Cancel interrupts Claude instead of ending it, and the conversation goes on. It takes about 130 MB of memory while it waits. `providers.claude.ready: false` turns it off.
- The assistant is called Sail: "Hey Sail, ...". Speech models write "sale", which counts after a greeting or in front of a request. The first name in `wakeWords` is the one the app and the bar show. "Stop", "yes", "no" and "thanks" now also work with a name of your own ("Jarvis, stop").
- Tools: Claude can use MCP servers from `tools.servers`. Tools in `allow` run at once, and every other tool waits for a spoken "yes", the app, the bar card or `lull-sail allow`.
- Dutch: pick "English and Dutch" in Settings, and the daemon downloads Parakeet and switches to it when it is ready. Dutch replies ("ja, doe maar", "nee", "dank je"), greetings ("hallo", "zeg", "oké") and gate examples.
- Names of your own, also of more than one word, such as "mister AI". "Mr." counts as "mister", letters spoken one by one as one word, and a name that comes out a little wrong goes to the local model. The app and the bar say "Hey" with your name.
- Speakers: Sail talks and chimes on the system's default output or on the devices picked in Settings or with `lull-sail speakers`, all at once. A picked device that is switched off is skipped, and with none connected Sail uses the default output.
- T3 Code: with `tools.t3`, Claude can read T3 Code projects and threads, and start a thread or send it a message after you say yes.

- The daemon: loudness gate, Silero VAD, Moonshine tiny, a three-tier gate with a local model in Ollama, and a state machine for requests, ideas, follow-ups and cancelling.
- Providers: Claude Code, Codex and Antigravity, through their CLIs, with resumed sessions for follow-ups.
- Ideas are saved as Markdown notes with frontmatter, also when the provider fails.
- Optional Whisper on the GPU for the request.
- A Unix-socket JSON API and the `lull-sail` CLI: `daemon`, `status`, `watch`, `mute`, `say`, `history`, `setup`, `doctor`, `service`.
