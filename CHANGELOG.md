# Changelog

## 0.1.0 (unreleased)

- Tools: Claude can use MCP servers from `tools.servers`. Tools in `allow` run at once, and every other tool waits for a spoken "yes", the app, the bar card or `lull-assistent allow`.
- T3 Code: with `tools.t3`, Claude can read T3 Code projects and threads, and start a thread or send it a message after you say yes.

- The daemon: loudness gate, Silero VAD, Moonshine tiny, a three-tier gate with a local model in Ollama, and a state machine for requests, ideas, follow-ups and cancelling.
- Providers: Claude Code, Codex and Antigravity, through their CLIs, with resumed sessions for follow-ups.
- Ideas are saved as Markdown notes with frontmatter, also when the provider fails.
- Optional Whisper on the GPU for the request.
- A Unix-socket JSON API and the `lull-assistent` CLI: `daemon`, `status`, `watch`, `mute`, `say`, `history`, `setup`, `doctor`, `service`.
