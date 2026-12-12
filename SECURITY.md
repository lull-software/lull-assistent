# Security

Lull assistent listens to a microphone all day, so mistakes here matter. Please report a vulnerability privately through GitHub's "Report a vulnerability" on this repository, not in a public issue.

## What it promises

- Audio and transcripts of speech the gate drops stay in the daemon's memory and are released as soon as the gate has decided, which takes well under a second. They are never written to disk, logged, sent over the socket or sent to a provider.
- Only the user who runs the daemon can open its socket (folder mode 700, socket 600).
- Lull never reads or stores provider credentials. It starts the provider's own CLI.
- The provider CLIs run without tools that edit files or run commands: Claude with `--restricted` and only the configured tools, Codex in a read-only sandbox with approvals off, Antigravity sandboxed and without auto-approval. They run in an empty folder.
- Text from a provider is escaped before it goes into a desktop notification.
- Every downloaded model is checked against a pinned SHA-256 before it is used.

## What it does not protect against

- Anyone who can speak near the microphone, or play audio through a speaker it hears, can send a request to your provider as you. Muting closes the microphone.
- A request goes to the provider you chose and is handled under that provider's terms.
- Other programs running as your user can connect to the socket and read your request history, as they can read your files.
