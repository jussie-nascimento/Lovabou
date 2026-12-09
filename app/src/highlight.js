// A small, dependency-free syntax highlighter for the generated document.
//
// The document is first split into HTML / CSS / JS regions (so a `<` inside
// JavaScript can never be mistaken for a tag), then each region is tokenised
// with a deliberately conservative regex. This is a code *viewer*, so the goal
// is pleasant, stable colour — not a full parser.

import { escapeHtml } from "./util.js";

const span = (cls, text) => `<span class="${cls}">${text}</span>`;

const HTML_SCAN = /<!--[\s\S]*?-->|<\/?[a-zA-Z!][^<>\n]*>/g;

const CSS_SCAN = /\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|#[0-9a-fA-F]{3,8}\b|@[a-zA-Z-]+|--[a-zA-Z0-9-]+|[a-zA-Z-]+(?=\s*:)|-?\d*\.?\d+(?:px|em|rem|%|s|ms|vh|vw|fr|deg|ch|pt|ex)?\b/g;

const JS_KEYWORDS =
  "const|let|var|function|return|if|else|for|while|do|switch|case|default|break|continue|new|class|extends|super|this|typeof|instanceof|in|of|try|catch|finally|throw|async|await|yield|import|export|from|null|undefined|true|false|delete|void|static|get|set";

const JS_SCAN = new RegExp(
  [
    "\\/\\*[\\s\\S]*?\\*\\/",
    "\\/\\/[^\\n]*",
    "`(?:[^`\\\\]|\\\\.)*`",
    '"(?:[^"\\\\\\n]|\\\\.)*"',
    "'(?:[^'\\\\\\n]|\\\\.)*'",
    "\\b(?:" + JS_KEYWORDS + ")\\b",
    "\\b\\d+(?:\\.\\d+)?\\b",
    "#[0-9a-fA-F]{3,8}\\b",
  ].join("|"),
  "g",
);

function renderTag(raw) {
  const lead = raw.match(/^(?:<!|<\/?)/);
  const head = lead ? lead[0] : "<";
  const body = raw.slice(head.length, raw.lastIndexOf(">"));
  const tail = raw.slice(raw.lastIndexOf(">"));
  let out = span("tk-punct", escapeHtml(head));
  const re = /(\s+)|("[^"]*"|'[^']*')|([a-zA-Z_:][\w:.-]*)|([^\s"']+)/g;
  let m;
  while ((m = re.exec(body))) {
    if (m[1]) out += escapeHtml(m[1]);
    else if (m[2]) out += span("tk-str", escapeHtml(m[2]));
    else if (m[3]) {
      const isAttr = /^\s*=/.test(body.slice(re.lastIndex));
      out += isAttr ? span("tk-attr", escapeHtml(m[3])) : span("tk-name", escapeHtml(m[3]));
    } else out += span("tk-punct", escapeHtml(m[4]));
  }
  out += span("tk-punct", escapeHtml(tail));
  return out;
}

function scan(source, re, classify) {
  let out = "";
  let last = 0;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(source))) {
    if (m.index > last) out += escapeHtml(source.slice(last, m.index));
    out += classify(m[0], m);
    last = re.lastIndex;
    if (m[0] === "") re.lastIndex++;
  }
  out += escapeHtml(source.slice(last));
  return out;
}

function classifyCss(text) {
  if (text.startsWith("/*")) return span("tk-com", escapeHtml(text));
  if (/^["']/.test(text)) return span("tk-str", escapeHtml(text));
  if (/^#[0-9a-fA-F]{3,8}$/.test(text)) return span("tk-num", escapeHtml(text));
  if (/^@/.test(text)) return span("tk-kw", escapeHtml(text));
  if (/^--/.test(text)) return span("tk-var", escapeHtml(text));
  if (/^-?[\d.]/.test(text)) return span("tk-num", escapeHtml(text));
  if (/\($/.test(text)) return span("tk-fn", escapeHtml(text));
  return span("tk-prop", escapeHtml(text));
}

function classifyJs(text) {
  if (text.startsWith("/*") || text.startsWith("//")) return span("tk-com", escapeHtml(text));
  if (/^["'`]/.test(text)) return span("tk-str", escapeHtml(text));
  if (/^#[0-9a-fA-F]{3,8}$/.test(text)) return span("tk-num", escapeHtml(text));
  if (/^[\d.]/.test(text)) return span("tk-num", escapeHtml(text));
  return span("tk-kw", escapeHtml(text));
}

const BLOCK = /(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)|(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;

export function highlightHtml(code) {
  const src = String(code == null ? "" : code);
  let out = "";
  let last = 0;
  BLOCK.lastIndex = 0;
  let m;
  while ((m = BLOCK.exec(src))) {
    out += scan(src.slice(last, m.index), HTML_SCAN, (t) => renderTag(t));
    if (m[1]) {
      out += renderTag(m[1]);
      out += scan(m[2], JS_SCAN, classifyJs);
      out += renderTag(m[3]);
    } else {
      out += renderTag(m[4]);
      out += scan(m[5], CSS_SCAN, classifyCss);
      out += renderTag(m[6]);
    }
    last = BLOCK.lastIndex;
  }
  out += scan(src.slice(last), HTML_SCAN, (t) => renderTag(t));
  return out;
}

export function codeStats(code) {
  const src = String(code || "");
  const lines = src ? src.split("\n").length : 0;
  return { lines, chars: src.length, bytes: new Blob([src]).size };
}
