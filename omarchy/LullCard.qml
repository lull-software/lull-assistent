import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Logic.js" as Logic

// The card a right click opens: the state, a question that waits, what needs fixing, how to
// start Lull, and the last request with its answer. Every text from the daemon is plain text.

Column {
  id: content
  // The bar widget: its state, its stateText and send().
  required property var widget
  readonly property var lull: widget.lull
  readonly property var turn: lull ? lull.turn : null
  readonly property var question: lull ? lull.question : null
  readonly property color quiet: Qt.darker(Commons.Color.popups.text, 1.3)

  spacing: Style.space(10)

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  component PlainText: Text {
    textFormat: Text.PlainText
    width: parent ? parent.width : implicitWidth
    wrapMode: Text.Wrap
    color: Commons.Color.popups.text
    font.family: Style.font.family
    font.pixelSize: Style.font.body
  }

  function turnLabel(t) {
    var label = strings.t(t.route === "idea" ? "turn.idea" : t.typed ? "turn.typed" : "turn.asked")
    if (!t.startedAt) return label
    var time = new Date(t.startedAt).toLocaleTimeString(Qt.locale(Commons.I18n.formatLocale), Locale.ShortFormat)
    return label + "  ·  " + time
  }

  function turnResult(t) {
    if (t.status === "failed") return strings.t(Logic.failureKey(t.errorCode)).arg(Logic.providerName(t.provider))
    if (t.status === "cancelled") return strings.t("turn.cancelled")
    if (t.status !== "done" && !t.reply) return strings.t("turn.waiting")
    return t.reply
  }

  Column {
    width: parent.width
    spacing: Style.space(2)

    PlainText {
      text: strings.t("title")
      font.pixelSize: Style.font.subtitle
      font.bold: true
    }
    PlainText {
      text: content.widget.stateText
      color: content.quiet
    }
  }

  PlainText {
    visible: content.widget.mode === "off"
    text: strings.t("off.help")
    font.pixelSize: Style.font.bodySmall
  }

  Column {
    visible: content.question !== null
    width: parent.width
    spacing: Style.space(6)

    PlainText {
      text: strings.t("question.label").arg(Logic.providerName(content.lull ? content.lull.provider : ""))
      font.pixelSize: Style.font.caption
      color: content.quiet
    }
    PlainText {
      text: content.question ? content.question.title : ""
      font.bold: true
    }
    PlainText {
      visible: text !== ""
      text: content.question ? content.question.detail : ""
    }
    Row {
      spacing: Style.space(6)

      Button {
        text: strings.t("action.allow")
        foreground: Commons.Color.popups.text
        bordered: true
        onClicked: content.widget.answer(true)
      }
      Button {
        text: strings.t("action.deny")
        foreground: Commons.Color.popups.text
        bordered: true
        onClicked: content.widget.answer(false)
      }
    }
    PlainText {
      text: strings.t("question.hint")
      font.pixelSize: Style.font.caption
      color: content.quiet
    }
  }

  PlainText {
    visible: content.widget.mode === "capturing" && content.lull.draft !== ""
    text: content.lull && content.lull.draft ? "“" + content.lull.draft + "”" : ""
  }

  Repeater {
    model: content.lull ? content.lull.problems : []
    PlainText {
      required property var modelData
      text: modelData.message
      font.bold: true
    }
  }

  Column {
    visible: content.turn !== null
    width: parent.width
    spacing: Style.space(4)

    PlainText {
      text: content.turn ? content.turnLabel(content.turn) : ""
      font.pixelSize: Style.font.caption
      color: content.quiet
    }
    PlainText {
      text: content.turn ? content.turn.said : ""
      color: Qt.darker(Commons.Color.popups.text, 1.15)
    }
    PlainText {
      text: content.turn ? content.turnResult(content.turn) : ""
      font.bold: content.turn !== null && content.turn.status === "failed"
    }
    PlainText {
      visible: content.turn !== null && content.turn.route === "idea" && content.turn.status === "done"
      text: strings.t("turn.saved")
      font.pixelSize: Style.font.caption
      color: content.quiet
    }
  }

  Row {
    visible: content.widget.connected
    spacing: Style.space(6)

    Button {
      text: content.lull && content.lull.muted ? strings.t("action.unmute") : strings.t("action.mute")
      foreground: Commons.Color.popups.text
      bordered: true
      onClicked: content.widget.send("toggle")
    }
    Button {
      visible: content.widget.busy
      text: content.widget.mode === "talking" ? strings.t("action.stop") : strings.t("action.cancel")
      foreground: Commons.Color.popups.text
      bordered: true
      onClicked: content.widget.send("cancel")
    }
  }
}
