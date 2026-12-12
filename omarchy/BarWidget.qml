import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Logic.js" as Logic

// Lull assistent in the bar: whether it listens, a click to mute, and the last answer on a right
// click. It follows the daemon over its socket (docs/protocol.md). It never hears audio itself,
// and it sends only fixed requests: subscribe, toggle, cancel, and yes or no to a question.
// While Lull reads an answer aloud, a click stops it instead of muting.

BarWidget {
  id: root
  moduleName: "software.lull.assistent"
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  readonly property string socketPath: Quickshell.env("LULL_ASSISTENT_SOCKET")
    || (Quickshell.env("XDG_RUNTIME_DIR") + "/lull-assistent/daemon.sock")

  // What the daemon last said, checked by Logic.readStatus. Null while it is not connected.
  property var lull: null
  property bool connected: false
  property bool popupOpen: false
  property int nextId: 1
  property int retryMs: 1000

  readonly property string mode: Logic.modeOf(connected, lull)
  readonly property bool busy: mode === "capturing" || mode === "thinking" || mode === "asking"
    || mode === "talking"

  readonly property string stateText: {
    if (mode === "thinking") return strings.t("state.thinking").arg(Logic.providerName(lull.provider))
    if (mode === "capturing" && lull.route === "idea") return strings.t("state.capturingIdea")
    return strings.t("state." + mode)
  }

  readonly property string tooltip: stateText + "\n" + Logic.withName(strings.t("hint." + mode), lull ? lull.name : "")

  function close() { popupOpen = false }

  function send(method) {
    if (!socket.connected) return
    socket.write(Logic.request(nextId++, method))
    socket.flush()
  }

  function answer(allow) {
    if (!socket.connected) return
    socket.write(Logic.answerRequest(nextId++, allow))
    socket.flush()
  }

  function tryNow() {
    retry.stop()
    if (!socket.connected) socket.connected = true
  }

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  Socket {
    id: socket
    path: root.socketPath
    parser: SplitParser {
      splitMarker: "\n"
      onRead: function(data) {
        var status = Logic.parse(data)
        if (status) root.lull = status
      }
    }
    onConnectionStateChanged: {
      root.connected = connected
      if (connected) {
        root.retryMs = 1000
        root.send("subscribe")
      } else {
        root.lull = null
        retry.restart()
      }
    }
    onError: if (!connected) retry.restart()
  }

  // Runs only while the daemon is away: tries after 1 s, 2 s, 4 s, ... and then every 30 s.
  Timer {
    id: retry
    interval: root.retryMs
    onTriggered: {
      root.retryMs = Math.min(root.retryMs * 2, 30000)
      socket.connected = true
    }
  }

  Component.onCompleted: socket.connected = true

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: Logic.glyph(root.mode)
    active: root.mode === "capturing" || root.mode === "asking" || root.mode === "problem"
      || root.mode === "talking"
    dimmed: root.mode === "off"
    tooltipText: root.tooltip
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton || root.mode === "asking") {
        root.popupOpen = !root.popupOpen
      } else if (root.mode === "talking") {
        root.send("cancel")
      } else if (root.connected) {
        root.send("toggle")
      } else {
        root.tryNow()
        root.popupOpen = true
      }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(320))
    contentHeight: popup.fittedContentHeight(card.implicitHeight)

    LullCard {
      id: card
      widget: root
      width: parent.width
    }
  }
}
