.pragma library

// Pure helpers for the bar widget: reading the daemon's JSON lines and choosing what to show.
// Everything from the socket is untrusted. It is checked and trimmed here, and the widget shows
// it as plain text only. Tested in test/omarchy.test.ts.

var PHASES = ["listening", "capturing", "thinking", "followup"];
var TURN_STATUSES = ["transcribing", "thinking", "done", "failed", "cancelled"];
var FAILURES = ["limit", "not_signed_in", "not_installed", "session_lost", "timeout"];
var PROVIDERS = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

// Material Design glyphs from the bar's Nerd Font.
var GLYPHS = {
  off: "\u{F0ED4}", // md-account_voice_off, dimmed by the widget
  muted: "\u{F0ED4}", // md-account_voice_off
  listening: "\u{F05CB}", // md-account_voice
  problem: "\u{F1989}", // md-microphone_question
  capturing: "\u{F036C}", // md-microphone
  thinking: "\u{F0B7B}", // md-chat_processing
  followup: "\u{F0368}", // md-message_reply_text
  asking: "\u{F0817}" // md-comment_question
};

/** One line of plain text, at most max characters. Anything but a string gives "". */
function clip(text, max) {
  var s = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function providerName(id) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? PROVIDERS[id] : "Claude";
}

function knownProvider(id) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? id : "claude";
}

function clipLines(text, max, maxLines) {
  if (typeof text !== "string") return "";
  var lines = text.split("\n").map(function (l) { return l.replace(/\s+/g, " ").trim(); });
  var kept = lines.filter(function (l) { return l; }).slice(0, maxLines).join("\n");
  return kept.length > max ? kept.slice(0, max - 1) + "…" : kept;
}

/** The heading of an idea note, or "". */
function noteTitle(markdown) {
  if (typeof markdown !== "string") return "";
  var match = /^#\s+(.+)$/m.exec(markdown);
  return match ? match[1].trim() : "";
}

/** A reply without Markdown marks, for one plain paragraph. */
function plainReply(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*]|\d+\.)\s+/gm, "")
    .replace(/\*\*|__|`/g, "");
}

function readTurn(raw) {
  if (!raw || typeof raw !== "object") return null;
  var idea = raw.route === "idea";
  var error = raw.error && typeof raw.error === "object" ? raw.error : null;
  var said = typeof raw.request === "string" && raw.request.trim() ? raw.request : raw.heard;
  return {
    route: idea ? "idea" : "ask",
    provider: knownProvider(raw.provider),
    said: clip(said, 300),
    reply: idea ? clip(noteTitle(raw.reply) || plainReply(raw.reply), 120) : clip(plainReply(raw.reply), 600),
    status: TURN_STATUSES.indexOf(raw.status) >= 0 ? raw.status : "done",
    errorCode: error && typeof error.code === "string" ? error.code : "",
    startedAt: typeof raw.startedAt === "number" && isFinite(raw.startedAt) ? raw.startedAt : 0,
    typed: raw.typed === true
  };
}

function readQuestion(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.title !== "string" || !raw.title.trim()) return null;
  return { title: clip(raw.title, 160), detail: clipLines(raw.detail, 400, 8) };
}

/** The name the user gave the assistant: one line of at most 40 characters, else "Lull". */
function readName(raw) {
  return clip(raw, 40) || "Lull";
}

/** A hint with the assistant's name in place of %1. */
function withName(text, name) {
  return String(text).split("%1").join(name || "Lull");
}

/** The parts of the daemon's status the widget uses, or null when it does not look like one. */
function readStatus(raw) {
  if (!raw || typeof raw !== "object" || PHASES.indexOf(raw.phase) < 0) return null;
  var problems = [];
  var list = Array.isArray(raw.problems) ? raw.problems : [];
  for (var i = 0; i < list.length && problems.length < 4; i++) {
    var p = list[i];
    if (p && typeof p.message === "string" && p.message.trim())
      problems.push({ code: clip(String(p.code), 40), message: clip(p.message, 240) });
  }
  return {
    name: readName(raw.name),
    muted: raw.muted === true,
    speaking: raw.speaking === true,
    phase: raw.phase,
    route: raw.route === "idea" || raw.route === "ask" ? raw.route : "",
    provider: knownProvider(raw.provider),
    draft: raw.draft && typeof raw.draft === "object" ? clip(raw.draft.text, 200) : "",
    turn: readTurn(raw.turn),
    question: raw.phase === "thinking" ? readQuestion(raw.question) : null,
    problems: problems
  };
}

/** A line from the socket: a status event, or the status a method answered with. Else null. */
function parse(line) {
  var message;
  try {
    message = JSON.parse(line);
  } catch (e) {
    return null;
  }
  if (!message || typeof message !== "object") return null;
  if (message.event === "status") return readStatus(message.data);
  if (message.event === undefined && message.result) return readStatus(message.result);
  return null;
}

function modeOf(connected, status) {
  if (!connected || !status) return "off";
  // A question waits for an answer even while muted: the card has the buttons.
  if (status.question) return "asking";
  if (status.muted) return "muted";
  if (status.phase !== "listening") return status.phase;
  return status.problems.length ? "problem" : "listening";
}

function glyph(mode) {
  return Object.prototype.hasOwnProperty.call(GLYPHS, mode) ? GLYPHS[mode] : GLYPHS.off;
}

/** The translation key for why a turn failed. */
function failureKey(code) {
  return FAILURES.indexOf(code) >= 0 ? "failure." + code : "failure.other";
}

/** A request for the socket. Only fixed method names; nothing the daemon sent goes back. */
function request(id, method) {
  return JSON.stringify({ id: id, method: method }) + "\n";
}

function answerRequest(id, allow) {
  return JSON.stringify({ id: id, method: "answer", params: { allow: allow === true } }) + "\n";
}
