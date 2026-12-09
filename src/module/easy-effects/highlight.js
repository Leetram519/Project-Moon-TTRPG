import { KEYWORDS as LEXER_KEYWORDS } from "./lexer.js";

const ACTIONS = new Set([
  "gain", "spend", "lose", "require", "inflict", "reduce", "increase",
  "convert", "create", "dialog", "message", "burst", "proc", "deal", "heal", "add", "remove",
  "set", "clear", "halve", "double", "regen", "power", "dice", "range", "roll", "pause",
  "advantage", "disadvantage", "let",
]);

const CALLS = new Set(["min", "max", "clamp", "abs"]);
const TAGS = new Set(["instant"]);

const HOSTS = new Set([
  "self", "target", "ally", "attacker", "originator", "burster", "burstee", "healer",
  "enemies", "allies",
  "event", "item", "combat",
]);

const PATH_SEGMENTS = new Set([
  "status", "flag", "amount", "pool", "originalpool", "origin", "pending",
  "source", "damagetype", "attack",
  "before", "after", "max",
  "squares", "spaces", "movement", "forced", "method",
  "value", "rolledvalue", "number", "tag", "tags",
  "uuid", "name", "id", "faction",
  "attr", "stat", "rank", "resistance",
  "hp", "st", "sp", "light",
  "reaction", "kind", "consumed", "offturn", "recycled", "reactionsused",
  ...HOSTS,
]);

const KEYWORDS = new Set([
  ...[...LEXER_KEYWORDS].map((word) => word.toLowerCase()),
  "action", "actions", "reaction", "reactions", "reactionsused",
  "universal", "block", "evade", "counter", "opportunity", "defensive", "any", "or", "this",
  "movement", "square", "squares", "sqr", "sqrs",
  "within", "adjacent", "except", "for", "each", "count",
  "hp", "st", "sp", "light", "stagger", "sanity",
  "temphp", "tempst", "tempsp",
  "maxhp", "maxst", "maxsp", "maxlight",
  "dashsquares", "reducestatusstacks",
  "resistance", "resistances",
  "fatal", "weak", "normal", "endured", "ineffective", "immune",
  "slash", "pierce", "blunt", "force",
  "incoming", "damage", "heal", "changed", "depleted", "moved", "clash", "burst",
  "round", "pendingroll", "flag",
  "status", "uuid", "name", "id", "origin",
  "true", "false",
  "formula",
]);

const WORD_RE = /^[A-Za-z_][A-Za-z0-9_]*/;
const NUMBER_RE = /^\d+(?:\.\d+)?(?:d\d+(?:[kd][hl]\d*)*)?/i;

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function span(cls, text) {
  return `<span class="pm-ee-tok pm-ee-tok--${cls}">${escapeHtml(text)}</span>`;
}

/*
 * After a dot, only known path fields are highlighted. User-defined keys stay
 * plain. min/max/clamp/abs count as calls only when followed by `(` so names like
 * `dice max` and `self.hp.max` are not misclassified. (big brain ik)
 */
export function classifyEasyEffectsIdent(
  raw,
  { afterDot = false, followedByParen = false } = {}
) {
  const lower = String(raw ?? "").toLowerCase();
  if (!lower) return null;

  if (afterDot) return PATH_SEGMENTS.has(lower) ? "keyword" : null;
  if (followedByParen && CALLS.has(lower)) return "call";
  if (TAGS.has(lower)) return "tag";
  if (ACTIONS.has(lower)) return "action";
  if (HOSTS.has(lower)) return "host";
  if (lower === "n") return "number";
  if (KEYWORDS.has(lower)) return "keyword";

  return null;
}

export function highlightEasyEffects(source) {
  const text = String(source ?? "");
  if (!text) return "";

  let out = "";
  let i = 0;
  let lineStart = true;

  while (i < text.length) {
    const ch = text[i];

    if (ch === "\n") {
      out += "\n";
      i++;
      lineStart = true;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      out += escapeHtml(ch);
      i++;
      continue;
    }

    if (ch === "#") {
      let j = i + 1;
      while (j < text.length && text[j] !== "\n") j++;
      out += span("comment", text.slice(i, j));
      i = j;
      lineStart = false;
      continue;
    }

    if (ch === "[") {
      const end = text.indexOf("]", i);
      if (end === -1) {
        out += span(lineStart ? "trigger" : "tag", text.slice(i));
        break;
      }
      out += span(lineStart ? "trigger" : "tag", text.slice(i, end + 1));
      i = end + 1;
      lineStart = false;
      continue;
    }

    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"' && text[j] !== "\n") j++;
      if (j < text.length && text[j] === '"') j++;
      out += span("string", text.slice(i, j));
      i = j;
      lineStart = false;
      continue;
    }

    if (ch === "$") {
      const rest = text.slice(i + 1).match(WORD_RE);
      if (rest) {
        out += span("variable", `$${rest[0]}`);
        i += 1 + rest[0].length;
        lineStart = false;
        continue;
      }
    }

    const num = text.slice(i).match(NUMBER_RE);
    if (num) {
      out += span("number", num[0]);
      i += num[0].length;
      lineStart = false;
      continue;
    }

    const word = text.slice(i).match(WORD_RE);
    if (word) {
      const raw = word[0];
      const cls = classifyEasyEffectsIdent(raw, {
        afterDot: i > 0 && text[i - 1] === ".",
        followedByParen: text[i + raw.length] === "(",
      });

      out += cls ? span(cls, raw) : escapeHtml(raw);
      i += raw.length;
      lineStart = false;
      continue;
    }

    out += escapeHtml(ch);
    i++;
    lineStart = false;
  }

  return out.endsWith("\n") ? `${out}\n` : `${out}\n`;
}

const INDENT = "  ";
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

function columnsOf(text) {
  let columns = 0;
  for (const ch of text) columns += ch === "\t" ? INDENT.length - (columns % INDENT.length) : 1;
  return columns;
}

function spacesToLastStop(value, caret) {
  const lead = value.slice(value.lastIndexOf("\n", caret - 1) + 1, caret);
  if (!lead || /[^ ]/.test(lead)) return 0;
  return lead.length % INDENT.length || INDENT.length;
}

// Attempt at tab inserting
function indentEdit(value, start, end, outdent) {
  const from = value.lastIndexOf("\n", start - 1) + 1;
  if (!outdent && start === end) {
    const insert = " ".repeat(INDENT.length - (columnsOf(value.slice(from, start)) % INDENT.length));
    const caret = start + insert.length;
    return { from: start, to: start, insert, selectionStart: caret, selectionEnd: caret };
  }

  const lastChar = end > start && value[end - 1] === "\n" ? end - 1 : end;
  let to = value.indexOf("\n", lastChar);
  if (to === -1) to = value.length;

  const before = value.slice(from, to);
  const rows = before.split("\n").map((line) => {
    const lead = line.match(/^[ \t]*/)[0];
    const columns = columnsOf(lead);
    let shifted = lead;
    if (outdent) {
      const stop = columns - (columns % INDENT.length || INDENT.length);
      while (shifted && columnsOf(shifted) > stop) shifted = shifted.slice(0, -1);
    } else if (line.length > lead.length) {
      shifted = lead + " ".repeat(INDENT.length - (columns % INDENT.length));
    }
    return { line, lead, shifted };
  });
  const after = rows.map(({ line, lead, shifted }) => shifted + line.slice(lead.length)).join("\n");
  if (after === before) return null;

  const moved = (position) => {
    if (position <= from) return position;
    if (position > to) return position + after.length - before.length;
    let oldStart = from;
    let newStart = from;
    for (const { line, lead, shifted } of rows) {
      const column = position - oldStart;
      if (column <= line.length) {
        if (column < lead.length) return newStart + Math.min(column, shifted.length);
        return newStart + column + shifted.length - lead.length;
      }
      oldStart += line.length + 1;
      newStart += line.length + shifted.length - lead.length + 1;
    }
    return position;
  };

  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shortest - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return {
    from: from + head,
    to: to - tail,
    insert: after.slice(head, after.length - tail),
    selectionStart: moved(start),
    selectionEnd: moved(end),
  };
}

/*
 * Keeps the syntax layer aligned with each EasyEffects textarea. AbortSignal
 * lets a re-render tear down the binding without leaving stale listeners.
 */
export function bindEasyEffectsHighlighter(root, { signal } = {}) {
  if (!root?.querySelectorAll) return;

  for (const shell of root.querySelectorAll(".pm-ee-code")) {
    const textarea = shell.querySelector(".pm-ee-code__source");
    const highlight = shell.querySelector(".pm-ee-code__highlight");
    if (!textarea || !highlight) continue;

    const paint = () => {
      highlight.innerHTML = highlightEasyEffects(textarea.value);
    };

    let raf = 0;
    const syncScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;

        // Move the mirror instead of scrolling it to avoid scrollbar-gutter drift.
        highlight.style.transform =
          `translate3d(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px, 0)`;
      });
    };

    paint();
    syncScroll();

    if (textarea.dataset.pmEeHighlightBound === "true") continue;
    textarea.dataset.pmEeHighlightBound = "true";

    const opts = signal ? { signal } : undefined;
    textarea.addEventListener("input", () => {
      paint();
      syncScroll();
    }, opts);
    textarea.addEventListener("scroll", syncScroll, opts);
    textarea.addEventListener("select", syncScroll, opts);
    textarea.addEventListener("keyup", syncScroll, opts);
    textarea.addEventListener("mousemove", (ev) => {
      if (ev.buttons) syncScroll();
    }, opts);

    let tabLeaves = false;
    const tabStays = () => {
      tabLeaves = false;
    };
    textarea.addEventListener("blur", tabStays, opts);
    textarea.addEventListener("pointerdown", tabStays, opts);
    textarea.addEventListener("keydown", (ev) => {
      if (MODIFIER_KEYS.has(ev.key)) return;
      const leaving = tabLeaves;
      tabLeaves = ev.key === "Escape";
      if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.isComposing || textarea.readOnly) return;

      if (ev.key === "Backspace" && textarea.selectionStart === textarea.selectionEnd) {
        const caret = textarea.selectionStart;
        const spaces = spacesToLastStop(textarea.value, caret);
        if (spaces > 1) textarea.setSelectionRange(caret - spaces, caret);
        return;
      }

      if (ev.key !== "Tab" || leaving) return;
      ev.preventDefault();

      const { selectionStart, selectionEnd, selectionDirection, scrollLeft, scrollTop } = textarea;
      const edit = indentEdit(textarea.value, selectionStart, selectionEnd, ev.shiftKey);
      if (!edit) return;
      textarea.setSelectionRange(edit.from, edit.to);
      const command = edit.insert ? "insertText" : "delete";
      if (!textarea.ownerDocument.execCommand(command, false, edit.insert)) {
        textarea.setRangeText(edit.insert, edit.from, edit.to);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      }
      textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd, selectionDirection);

      if (ev.shiftKey || selectionStart !== selectionEnd) {
        textarea.scrollLeft = scrollLeft;
        textarea.scrollTop = scrollTop;
      }
    }, opts);

    signal?.addEventListener("abort", () => {
      if (raf) cancelAnimationFrame(raf);
      delete textarea.dataset.pmEeHighlightBound;
      highlight.style.transform = "";
    }, { once: true });
  }
}
