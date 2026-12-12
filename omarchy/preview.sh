#!/usr/bin/env bash
# Draws the bar widget, its tooltip and its card in every state, with the current Omarchy theme
# and language. It runs Quickshell offscreen, without a daemon and without a window on screen:
# the states are made-up statuses that go through Logic.readStatus like real ones.
# Usage: omarchy/preview.sh <out-dir> [language code, such as nl]
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
out=$(realpath -m "${1:?usage: omarchy/preview.sh <out-dir>}")
mkdir -p "$out"
work=$(mktemp -d)
trap 'pkill -f -- "quickshell -p $work/config" 2>/dev/null; rm -rf "$work"' EXIT

mkdir -p "$work/config"
for item in "$OMARCHY_PATH"/shell/*; do
  [[ $(basename "$item") == shell.qml ]] || ln -s "$item" "$work/config/$(basename "$item")"
done
ln -s "$here/Logic.js" "$work/config/LullLogic.js"

url() { jq -Rn --arg path "$1" '"file://" + ($path | split("/") | map(@uri) | join("/"))'; }

now=$(($(date +%s) * 1000))
read -r -d '' states <<EOF || true
[
  { "name": "off", "status": null },
  { "name": "listening", "status": { "phase": "listening", "provider": "claude", "turn": {
      "route": "ask", "provider": "claude", "request": "How far away is the moon?", "status": "done",
      "reply": "On average about 384,400 kilometres. Light covers that in a little over a second.",
      "startedAt": $((now - 240000)) } } },
  { "name": "listening-name", "status": { "phase": "listening", "name": "mister AI", "provider": "claude", "turn": null } },
  { "name": "followup-name", "status": { "phase": "followup", "name": "mister AI", "route": "ask", "provider": "claude", "turn": null } },
  { "name": "muted", "status": { "phase": "listening", "muted": true, "provider": "claude", "turn": null } },
  { "name": "capturing", "status": { "phase": "capturing", "route": "idea", "provider": "claude",
      "draft": { "route": "idea", "text": "a lamp that dims itself when the room goes quiet" }, "turn": null } },
  { "name": "thinking", "status": { "phase": "thinking", "route": "ask", "provider": "claude", "turn": {
      "route": "ask", "provider": "claude", "request": "What is the capital of Australia?", "status": "thinking",
      "reply": "Canberra. It was built as a compromise", "startedAt": $now } } },
  { "name": "asking", "status": { "phase": "thinking", "route": "ask", "provider": "claude",
      "question": { "id": "q1", "title": "Use create_event from calendar",
        "detail": "title: Dentist\\nstart: Friday 10:00\\nlength: 30 minutes" }, "turn": {
      "route": "ask", "provider": "claude", "request": "Put the dentist on Friday at ten in my calendar",
      "status": "thinking", "reply": "", "startedAt": $now } } },
  { "name": "talking", "status": { "phase": "talking", "route": "ask", "provider": "claude", "turn": {
      "route": "ask", "provider": "claude", "request": "What is the capital of Australia?", "status": "done",
      "reply": "Canberra. It was built as a compromise between Sydney and Melbourne.", "startedAt": $now } } },
  { "name": "followup", "status": { "phase": "followup", "route": "ask", "provider": "claude", "turn": {
      "route": "ask", "provider": "claude", "request": "What is the capital of Australia?", "status": "done",
      "reply": "Canberra. It was built as a compromise between Sydney and Melbourne.", "startedAt": $now } } },
  { "name": "idea-saved", "status": { "phase": "listening", "provider": "claude", "turn": {
      "route": "idea", "provider": "claude", "request": "I got an idea. A lamp that dims itself when the room goes quiet.",
      "status": "done", "startedAt": $((now - 60000)),
      "reply": "# A lamp that dims when the room goes quiet\\n\\nA bedside lamp that fades out when the talking stops." } } },
  { "name": "problem", "status": { "phase": "listening", "provider": "codex",
      "problems": [ { "code": "mic", "message": "pw-record stopped (1): no microphone found" } ], "turn": {
      "route": "ask", "provider": "codex", "request": "Translate good morning into Japanese", "status": "failed",
      "error": { "code": "limit", "message": "usage limit" }, "startedAt": $((now - 120000)) } } },
  { "name": "markup", "status": { "phase": "listening", "provider": "claude", "turn": {
      "route": "ask", "provider": "claude", "status": "done", "startedAt": $now,
      "request": "<img src=\\"https://example.invalid/t.png\\"> and <b>bold</b>",
      "reply": "<a href=\\"https://example.invalid\\">a link</a> stays text, <i>so does this</i>." } } }
]
EOF

cat > "$work/config/shell.qml" <<EOF
import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "LullLogic.js" as Logic

ShellRoot {
  id: root
  property var states: $states
  property int index: -1
  property var widget: null
  property var card: null

  FloatingWindow {
    implicitWidth: 520
    implicitHeight: 900
    color: Commons.Color.background

    Column {
      id: shot
      padding: 16
      spacing: 12

      Rectangle {
        width: Style.space(320) + 2 * frame.padding
        height: Style.bar.sizeHorizontal + 8
        color: Commons.Color.bar.background
        Item { id: host; anchors.fill: parent; anchors.margins: 4 }
      }

      Rectangle {
        width: tip.implicitWidth + 20
        height: tip.implicitHeight + 12
        radius: Style.cornerRadius
        color: Commons.Color.tooltip.background
        Text {
          id: tip
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: root.widget ? root.widget.tooltip : ""
          color: Commons.Color.tooltip.text
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
        }
      }

      BorderSurface {
        id: frame
        width: Style.space(320) + contentLeftInset + contentRightInset
        height: (root.card ? root.card.implicitHeight : 0) + contentTopInset + contentBottomInset
        color: Commons.Color.popups.background
        borderSpec: Border.localOrSurfaceSpec("popups", "border", Commons.Color.popups.border, Commons.Color.popups.border, Math.max(1, Style.space(2)))
        padding: Style.spacing.popupPadding
        radius: Style.cornerRadius
        Item { id: cardHost; x: frame.contentLeftInset; y: frame.contentTopInset; width: Style.space(320) }
      }
    }
  }

  // One state per second: set it, then draw it half a second later.
  property bool drawNext: false
  Timer {
    interval: 500
    repeat: true
    running: true
    onTriggered: {
      if (!root.widget) {
        var bar = Qt.createComponent($(url "$here/BarWidget.qml"))
        var card = Qt.createComponent($(url "$here/LullCard.qml"))
        if (bar.status !== Component.Ready || card.status !== Component.Ready) {
          console.log("PREVIEW_ERROR " + bar.errorString() + card.errorString())
          Qt.quit()
          return
        }
        root.widget = bar.createObject(host, { moduleName: "preview", height: Style.bar.sizeHorizontal })
        // No reconnecting while the states are drawn.
        root.widget.retryMs = 3600000
        root.widget.anchors.right = host.right
        root.widget.anchors.verticalCenter = host.verticalCenter
        root.card = card.createObject(cardHost, { widget: root.widget, width: Style.space(320) })
        return
      }
      if (root.drawNext) {
        var name = root.states[root.index].name
        shot.grabToImage(function(result) {
          result.saveToFile("$out/" + name + ".png")
          console.log("PREVIEW_SAVED " + name)
        })
        root.drawNext = false
        return
      }
      root.index++
      if (root.index >= root.states.length) {
        running = false
        quitSoon.start()
        return
      }
      var s = root.states[root.index].status
      root.widget.lull = s ? Logic.readStatus(s) : null
      root.widget.connected = s !== null
      root.drawNext = true
    }
  }

  Timer { id: quitSoon; interval: 600; onTriggered: Qt.quit() }
}
EOF

# Omarchy's own way to pin a language for tests; without one, the user's language.
language=()
if [[ -n ${2:-} ]]; then
  printf '%s\n' "$2" >"$work/language"
  language=(OMARCHY_LANGUAGE_FILE="$work/language")
fi

# A socket path where nothing listens, so a running daemon cannot change what is drawn.
env "${language[@]}" LULL_ASSISTENT_SOCKET="$work/none.sock" QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software QT_SCALE_FACTOR=2 \
  QT_QPA_PLATFORMTHEME= QT_STYLE_OVERRIDE= \
  timeout 60 quickshell -p "$work/config" --no-color >"$work/log" 2>&1 </dev/null || true

grep -E "PREVIEW_ERROR|ERROR|WARN" "$work/log" | grep -v "none.sock" | sort -u | head -20 >&2 || true
grep -c PREVIEW_SAVED "$work/log" | xargs -I{} echo "{} images in $out"
