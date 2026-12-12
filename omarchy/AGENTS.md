# omarchy/AGENTS.md

Rules for the Omarchy bar widget. The root [`AGENTS.md`](../AGENTS.md) applies too. The widget runs inside Omarchy's long-lived, unsandboxed shell, so everything the daemon sends is untrusted, even though the daemon is ours.

## Shape

- `BarWidget.qml` holds the socket (`Quickshell.Io` `Socket`), the state and the bar icon. `LullCard.qml` is the card a right click opens. `Logic.js` holds the pure helpers and is tested in `test/omarchy.test.ts`.
- The widget sends only fixed requests: `subscribe`, `toggle`, `cancel` and `answer`, built by `Logic.request` and `Logic.answerRequest`. Nothing the daemon sent goes back to it, and the widget runs no commands.
- Status lines go through `Logic.parse` and `Logic.readStatus`, which check every field and trim every text. Add a field there before the QML uses it.
- The manifest is `manifest.json` at the repository root, because `omarchy plugin add` clones the repository and reads it there.

## UI rules (from Omarchy's plugin guide)

- Every `Text` sets `textFormat: Text.PlainText`. Use the `PlainText` component in `LullCard.qml`; never `Label`, rich text or Markdown.
- Every string comes from `strings.t()` and exists in `i18n/en.json` and `i18n/nl.json`. Keep `%1` whole. Words Lull must hear stay in English in every language ("thanks"), because its speech model is English.
- Left click mutes, as Omarchy's microphone widget does, except while Lull asks a question: then it opens the card with Allow and Don't. Right click opens the card, as the media widget does.
- Every animation duration is `Style.duration(ms)`.

## Testing

```sh
npm test                          # Logic.js and the static checks
omarchy plugin validate <copy>    # a copy with manifest.json and omarchy/ only: node_modules has symlinks
omarchy/preview.sh /tmp/preview   # every state with the current theme, offscreen
omarchy/preview.sh /tmp/preview nl
```

`omarchy agent look plugin` draws only the bar strip, so `preview.sh` draws the icon, its tooltip and the card for each state, with made-up statuses and no window on screen. Look at every image after a change.

To try it against a daemon, point `LULL_ASSISTENT_SOCKET` at a daemon replaying a file (`--audio-file ... --realtime --fake-provider`) with scratch `XDG_*` folders. Never install the plugin into a developer's running shell without asking, and never drive it with synthetic input.
