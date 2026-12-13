# Changelog

## 0.1.0 (unreleased)

- Tools: Claude can use MCP servers from `tools.servers`. Tools in `allow` run at once, and every other tool waits for a spoken "yes", the app, the bar card or `lull-assistent allow`.
- Dutch: pick "English and Dutch" in Settings, and the daemon downloads Parakeet and switches to it when it is ready. Dutch replies ("ja, doe maar", "nee", "dank je"), greetings ("hallo", "zeg", "oké") and gate examples. With Dutch on, "lol" and "lul" count as Lull only after a greeting.
- Names of your own, also of more than one word, such as "mister AI". "Mr." counts as "mister", letters spoken one by one as one word, and a name that comes out a little wrong goes to the local model. The app and the bar say "Hey" with your name.
- Speakers: Lull talks and chimes on the system's default output or on the devices picked in Settings or with `lull-assistent speakers`, all at once. A picked device that is switched off is skipped, and with none connected Lull uses the default output.
- T3 Code: with `tools.t3`, Claude can read T3 Code projects and threads, and start a thread or send it a message after you say yes.

- The daemon: loudness gate, Silero VAD, Moonshine tiny, a three-tier gate with a local model in Ollama, and a state machine for requests, ideas, follow-ups and cancelling.
- Providers: Claude Code, Codex and Antigravity, through their CLIs, with resumed sessions for follow-ups.
- Ideas are saved as Markdown notes with frontmatter, also when the provider fails.
- Optional Whisper on the GPU for the request.
- A Unix-socket JSON API and the `lull-assistent` CLI: `daemon`, `status`, `watch`, `mute`, `say`, `history`, `setup`, `doctor`, `service`.
