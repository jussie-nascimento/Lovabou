// Small DOM / misc helpers shared by every Studio panel.

export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(9)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...a) => {
    clearTimeout(t);
    wrapped.pending = true;
    t = setTimeout(() => { t = null; wrapped.pending = false; fn(...a); }, ms);
  };
  wrapped.pending = false;
  wrapped.cancel = () => { clearTimeout(t); t = null; wrapped.pending = false; };
  // Run the pending call now, if there is one. A flush with nothing pending is a
  // no-op, so it is safe to call on pagehide / visibilitychange.
  wrapped.flush = (...a) => {
    if (t == null) return;
    clearTimeout(t);
    t = null;
    wrapped.pending = false;
    fn(...a);
  };
  return wrapped;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function dataUrlToBlob(dataUrl) {
  const [head, body] = dataUrl.split(",");
  const mime = (head.match(/:(.*?);/) || [, "application/octet-stream"])[1];
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export function download(filename, data, mime = "application/octet-stream") {
  let url;
  if (data instanceof Blob) url = URL.createObjectURL(data);
  else if (typeof data === "string" && data.startsWith("data:")) url = URL.createObjectURL(dataUrlToBlob(data));
  else url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = h("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function formatWhen(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return "agora mesmo";
  if (mins < 60) return "há " + mins + " min";
  const days = Math.round(mins / 1440);
  if (days < 1) return d.toLocaleTimeString("pt-BR", { hour: "numeric", minute: "2-digit" });
  if (days < 7) return d.toLocaleDateString("pt-BR", { weekday: "short" }) + " " + d.toLocaleTimeString("pt-BR", { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString("pt-BR", { month: "short", day: "numeric", year: "numeric" });
}

export function bytes(n) {
  if (n == null) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}

// ── tiny markdown renderer (AI prose output) ─────────────────────────
// List items are marked with an indent, then assembled into nested <ul>/<ol>
// after the inline passes have run. A flat marker (what this used to be) loses
// the one thing a nested list says: a `- ` bullet under `1. ` belongs to that
// step, and grouping every bullet into one <ul> turns the model's outline into
// three disconnected lists with the numbering restarting — which is exactly the
// shape a plan or a set of steps is written in.
const MD_ITEM = /^\u0001([UO])(\d+)\u0001([\s\S]*)\u0002$/;
const mdIndent = (s) => {
  let n = 0;
  for (const ch of String(s)) { if (ch === " ") n++; else if (ch === "\t") n += 4; else break; }
  return n;
};
function mdListHtml(items) {
  let i = 0;
  let out = "";
  while (i < items.length) {
    const [html, next] = mdRenderList(items, i, items[i].indent);
    out += html;
    i = next;
  }
  return out;
}
function mdRenderList(items, from, indent) {
  const ordered = items[from].ordered;
  let html = ordered ? "<ol>" : "<ul>";
  let i = from;
  while (i < items.length) {
    const it = items[i];
    if (it.indent < indent) break;
    if (it.indent === indent && it.ordered !== ordered) break;
    html += "<li>" + it.text;
    i++;
    if (i < items.length && items[i].indent > indent) {
      const [child, next] = mdRenderList(items, i, items[i].indent);
      html += child;
      i = next;
    }
    html += "</li>";
  }
  html += ordered ? "</ol>" : "</ul>";
  return [html, i];
}
function mdAssembleLists(text) {
  const lines = String(text).split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (!MD_ITEM.test(lines[i])) { out.push(lines[i]); i++; continue; }
    const items = [];
    while (i < lines.length) {
      const m = MD_ITEM.exec(lines[i]);
      if (!m) break;
      items.push({ ordered: m[1] === "O", indent: +m[2], text: m[3] });
      i++;
    }
    // Blank lines around the assembled list make it its own block, so prose
    // before or after it stays a paragraph rather than joining the list.
    out.push("", mdListHtml(items), "");
  }
  return out.join("\n");
}

export function mdToHtml(src) {
  const codeBlocks = [];
  let text = escapeHtml(String(src == null ? "" : src));
  text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, (m, code) => {
    codeBlocks.push(code.replace(/\n$/, ""));
    // Blank lines on both sides, so a fenced block is always its own block even
    // when it sits directly under a line of prose — otherwise it lands inside a
    // <p> and is parsed as <p><pre>, which browsers split into an empty
    // paragraph plus the block, leaving a gap above every code block.
    return "\n\n\u0000CB" + (codeBlocks.length - 1) + "\u0000\n\n";
  });
  text = text
    .replace(/^###### (.*)$/gm, "<h6>$1</h6>")
    .replace(/^##### (.*)$/gm, "<h5>$1</h5>")
    .replace(/^#### (.*)$/gm, "<h4>$1</h4>")
    .replace(/^### (.*)$/gm, "<h4>$1</h4>")
    .replace(/^## (.*)$/gm, "<h3>$1</h3>")
    .replace(/^# (.*)$/gm, "<h2>$1</h2>")
    .replace(/^\s*(?:---|\*\*\*)\s*$/gm, "<hr>")
    .replace(/^&gt; ?(.*)$/gm, "<blockquote>$1</blockquote>")
    .replace(/^([ \t]*)[-*+] (.*)$/gm, (m, ind, rest) => "\u0001U" + mdIndent(ind) + "\u0001" + rest + "\u0002")
    // Numbered items carry their own marker so they can be wrapped in <ol> — a
    // numbered list rendered as bullets loses the one thing that distinguishes
    // it, which is the ordering the model actually wrote.
    .replace(/^([ \t]*)\d+[.)] (.*)$/gm, (m, ind, rest) => "\u0001O" + mdIndent(ind) + "\u0001" + rest + "\u0002")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  text = mdAssembleLists(text);
  text = text
    .split(/\n{2,}/)
    .map((para) => {
      const t = para.trim();
      if (!t) return "";
      // A code-block placeholder is a block of its own — wrapping it in <p>
      // produces <p><pre>, which the parser silently splits into an empty
      // paragraph plus the block, leaving a gap above every code block.
      if (t.indexOf("\u0000CB") === 0) return t;
      if (/^<(h\d|ul|ol|pre|blockquote|hr|table|div)/.test(t)) return t;
      return "<p>" + t.replace(/\n/g, "<br>") + "</p>";
    })
    .join("");
  return text.replace(/\u0000CB(\d+)\u0000/g, (m, i) => '<pre class="mdPre"><code>' + codeBlocks[+i] + "</code></pre>");
}

// ── event bus (panel <-> app coordination) ───────────────────────────
const listeners = new Map();
export const bus = {
  on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => listeners.get(evt).delete(fn);
  },
  emit(evt, data) {
    const fns = listeners.get(evt);
    if (fns) for (const fn of [...fns]) { try { fn(data); } catch (e) { console.error(e); } }
  },
};

// ── toast notifications ──────────────────────────────────────────────
export function toast(msg, kind = "info", ms) {
  const ctn = document.getElementById("toastCtn");
  if (!ctn) return;
  const el = h("div", { class: "toast toast-" + kind, html: icon(kind === "error" ? "alert" : kind === "success" ? "check" : "info", 16) }, h("span", { text: msg }));
  ctn.append(el);
  // Keep the stack short: a run of toasts (a multi-pass build narrates several)
  // must never grow into a wall of them covering the app.
  while (ctn.children.length > 4) ctn.firstElementChild.remove();
  requestAnimationFrame(() => el.classList.add("in"));
  setTimeout(() => {
    el.classList.remove("in");
    setTimeout(() => el.remove(), 300);
  }, ms || (kind === "error" ? 5200 : 3000));
}

// ── modal ────────────────────────────────────────────────────────────
// Modals stack: a confirm dialog opened from inside another modal must not
// destroy it. Each modal appends its own backdrop and removes only that.
const modalStack = [];

export function modal({ title, body, actions = [], wide = false, onClose }) {
  const ctn = document.getElementById("modalCtn");
  const card = h("div", { class: "modalCard" + (wide ? " wide" : "") });
  const backdrop = h("div", { class: "modalBackdrop", onclick: (e) => { if (e.target === backdrop) close(); } }, card);
  let entry = null;
  const prevFocus = document.activeElement;
  const close = () => {
    if (entry) {
      const i = modalStack.indexOf(entry);
      if (i >= 0) modalStack.splice(i, 1);
    }
    backdrop.remove();
    document.removeEventListener("keydown", onKey);
    ctn.hidden = !modalStack.length;
    // Hand focus back to whatever opened this, so a keyboard user does not end
    // up at the top of the document after closing a dialog.
    if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
      try { prevFocus.focus(); } catch (e) {}
    }
    onClose && onClose();
  };
  const focusables = () =>
    [...card.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((x) => x.offsetWidth || x.offsetHeight || x === document.activeElement);
  const onKey = (e) => {
    // Only the topmost dialog reacts — a confirm opened from the library closes
    // itself and must not also close the library behind it.
    if (modalStack[modalStack.length - 1] !== entry) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    // Keep Tab inside the dialog: without this, tabbing walks onto the page
    // behind a modal, which is invisible and confusing.
    if (e.key === "Tab") {
      const f = focusables();
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !card.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !card.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  card.append(h("div", { class: "modalHead" }, h("h3", { text: title }), h("button", { class: "iconBtn", html: icon("x", 18), onclick: close, title: "Fechar" })));
  const bodyEl = h("div", { class: "modalBody" });
  if (typeof body === "string") bodyEl.innerHTML = body;
  else if (body) bodyEl.append(body);
  card.append(bodyEl);
  if (actions.length) {
    const row = h("div", { class: "modalFoot" });
    for (const a of actions) {
      row.append(h("button", { class: "btn " + (a.kind || "ghost"), text: a.label, onclick: async () => { const r = a.onClick ? await a.onClick() : undefined; if (r !== false) close(); } }));
    }
    card.append(row);
  }
  entry = { close };
  modalStack.push(entry);
  ctn.append(backdrop);
  ctn.hidden = false;
  document.addEventListener("keydown", onKey);
  const focusable = card.querySelector("input, textarea, select, button.primary");
  if (focusable) setTimeout(() => focusable.focus(), 30);
  return { close, card, body: bodyEl };
}

export function confirmDialog(title, message, confirmLabel = "Excluir") {
  return new Promise((resolve) => {
    modal({
      title,
      body: h("p", { class: "modalText", text: message }),
      actions: [
        { label: "Cancelar", onClick: () => resolve(false) },
        { label: confirmLabel, kind: "danger", onClick: () => resolve(true) },
      ],
      onClose: () => resolve(false),
    });
  });
}

export function promptDialog(title, { label = "", value = "", placeholder = "", multiline = false } = {}) {
  return new Promise((resolve) => {
    const input = multiline ? h("textarea", { class: "input", rows: 6, placeholder, value }) : h("input", { class: "input", value, placeholder, spellcheck: "false" });
    // `value` is set as a property as well as an attribute: a textarea's value
    // attribute is ignored by the parser, so a multiline dialog would otherwise
    // open empty.
    input.value = value;
    const body = h("div", {}, label ? h("label", { class: "fieldLabel", text: label }) : null, input);
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const m = modal({
      title, body,
      actions: [
        { label: "Cancelar", onClick: () => finish(null) },
        { label: "OK", kind: "primary", onClick: () => finish(input.value) },
      ],
      onClose: () => finish(null),
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); m.close(); finish(input.value); }
      e.stopPropagation();
    });
  });
}

export function spinner(label) {
  return h("span", { class: "spinnerWrap" }, h("span", { class: "spinner" }), label ? h("span", { class: "spinnerLabel", text: label }) : null);
}

// ── icons ────────────────────────────────────────────────────────────
const P = {
  select: '<path d="M4 3l7 17 2.4-7.2L21 10.5 4 3z"/>',
  pen: '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5z"/>',
  eraser: '<path d="M8 20H21M13.5 4.5l6 6a1.5 1.5 0 0 1 0 2.1L12 20H7.5l-4-4a1.5 1.5 0 0 1 0-2.1L13.5 4.5z"/><path d="M9 9l6 6"/>',
  square: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/>',
  circle: '<circle cx="12" cy="12" r="8.5"/>',
  triangle: '<path d="M12 3.5l9 17H3l9-17z"/>',
  line: '<path d="M5 19L19 5"/>',
  arrow: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  text: '<path d="M4 7V5h16v2M12 5v14M9 19h6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 16l5-5 4 4 3-3 6 6"/><circle cx="9" cy="9" r="1.4"/>',
  undo: '<path d="M4 10h11a5 5 0 0 1 0 10H9"/><path d="M4 10l5-5M4 10l5 5"/>',
  redo: '<path d="M20 10H9a5 5 0 0 0 0 10h6"/><path d="M20 10l-5-5M20 10l-5 5"/>',
  trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 3.5v11M7.5 10.5l4.5 4.5 4.5-4.5M4 20.5h16"/>',
  upload: '<path d="M12 20.5v-11M7.5 13.5L12 9l4.5 4.5M4 4h16"/>',
  folder: '<path d="M3 6.5h6l2 2.5h10v11H3z"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M7 3v6h9M7 21v-6h10v6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4 12H2M22 12h-2M5.6 5.6L4.2 4.2M19.8 19.8l-1.4-1.4M18.4 5.6l1.4-1.4M4.2 19.8l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  code: '<path d="M8.5 6.5L3 12l5.5 5.5M15.5 6.5L21 12l-5.5 5.5M13.5 4l-3 16"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 5.5v-1a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h1"/>',
  sparkles: '<path d="M11 3.5l1.7 4.3 4.3 1.7-4.3 1.7L11 15.5 9.3 11.2 5 9.5l4.3-1.7L11 3.5z"/><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z"/>',
  play: '<path d="M7 4.5l12 7.5-12 7.5z"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M12 3.5l9 16H3l9-16z"/><path d="M12 9v5M12 17h.01"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.6 2.6 0 1 1 3.4 2.5c-.6.2-.9.7-.9 1.3v.4M12 17h.01"/>',
  duplicate: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4.5 16V5.5A1.5 1.5 0 0 1 6 4h10"/>',
  front: '<rect x="3.5" y="3.5" width="10" height="10" rx="1.5"/><path d="M10.5 20.5h10v-10"/>',
  back: '<rect x="10.5" y="10.5" width="10" height="10" rx="1.5"/><path d="M13.5 3.5h-10v10"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="M20.5 20.5l-4.5-4.5M11 8.5v5M8.5 11h5"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="M20.5 20.5l-4.5-4.5M8.5 11h5"/>',
  fit: '<path d="M4 9.5V4h5.5M20 9.5V4h-5.5M4 14.5V20h5.5M20 14.5V20h-5.5"/>',
  doc: '<path d="M14 3.5H6.5A1.5 1.5 0 0 0 5 5v14a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5L14 3.5z"/><path d="M13.5 3.5V9H19"/>',
  write: '<path d="M4 20l3.5-.8L19.4 7.3a1.9 1.9 0 0 0-2.7-2.7L4.8 16.5 4 20z"/><path d="M13.5 6.5l4 4"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3.5 12.5L12 17l8.5-4.5"/>',
  panelRight: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M14.5 4.5v15"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5.5V11h-5.5"/>',
  insert: '<path d="M12 3.5v11M8 7l4-3.5L16 7"/><path d="M4 16v3.5h16V16"/>',
  replace: '<path d="M4 8.5h11a4 4 0 0 1 0 8H8"/><path d="M16 12.5l-3.5 4 3.5 4"/>',
  scissors: '<circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><path d="M8 8.5L20 19M8 15.5L20 5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M4 4l16 16"/><path d="M9.5 6.2A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.6M6.2 8.4A16.6 16.6 0 0 0 2.5 12S6 18 12 18c1 0 1.9-.2 2.7-.4"/>',
  star: '<path d="M12 3.5l2.6 5.6 6 .7-4.4 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.4 9.8l6-.7L12 3.5z"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.2 2.4 3.3 5.3 3.3 8.5S14.2 18.1 12 20.5c-2.2-2.4-3.3-5.3-3.3-8.5S9.8 5.9 12 3.5z"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16.5V11M12.5 16.5V6.5M17 16.5v-3.5"/>',
  note: '<path d="M6 3.5h9L19.5 8v12.5h-13z"/><path d="M14.5 3.5V8H19M9 12.5h6M9 16h4"/>',
  music: '<path d="M9.5 18.5V6.2l9-1.7v12.3"/><circle cx="6.6" cy="18.6" r="2.9"/><circle cx="15.6" cy="16.8" r="2.9"/>',
  gamepad: '<rect x="2.5" y="7.5" width="19" height="9.5" rx="4.5"/><path d="M8 10.5v3M6.5 12h3M15.5 11.5h.01M18 13.5h.01"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3.5V7M16 3.5V7"/>',
  coffee: '<path d="M4 7.5h12v6.5a4.5 4.5 0 0 1-4.5 4.5h-3A4.5 4.5 0 0 1 4 14V7.5z"/><path d="M16 9h1.5a2.5 2.5 0 0 1 0 5H16M4.5 21.5h11"/>',
  book: '<path d="M4 4.5h6.5A2.5 2.5 0 0 1 13 7v13a2 2 0 0 0-2-2H4z"/><path d="M20 4.5h-6.5A2.5 2.5 0 0 0 11 7v13a2 2 0 0 1 2-2h7z"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4.2l2.6 2M9 2.5h6"/>',
  wallet: '<rect x="3" y="6" width="18" height="13.5" rx="2.5"/><path d="M3 10.5h18M16 15h1.5"/>',
  puzzle: '<path d="M9.5 4.5a2 2 0 0 1 4 0v.8h3.2a1 1 0 0 1 1 1v3.2h.8a2 2 0 0 1 0 4h-.8v3.2a1 1 0 0 1-1 1h-3.2v-.8a2 2 0 0 0-4 0v.8H6.3a1 1 0 0 1-1-1v-3.2h-.8a2 2 0 0 1 0-4h.8V6.3a1 1 0 0 1 1-1h3.2z"/>',
  brush: '<path d="M14.5 4.5l5 5-8 8a4 4 0 0 1-2 1l-3.5.8.8-3.5a4 4 0 0 1 1-2z"/><path d="M12.5 6.5l5 5"/>',
  rocket: '<path d="M12 3.5c3.2 1.6 5 4.6 5 8l-2.6 2.6H9.6L7 11.5c0-3.4 1.8-6.4 5-8z"/><path d="M9 14l-2.5 2.5M15 14l2.5 2.5M12 17v3.5"/>',
  mapPin: '<path d="M12 21s6.5-6 6.5-10.5A6.5 6.5 0 0 0 5.5 10.5C5.5 15 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.4"/>',
  user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  mail: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20.5 20.5L16 16"/>',
  bolt: '<path d="M13.5 3L5 13.5h5.5L10 21l8.5-10.5H13z"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-9.4A4.1 4.1 0 0 1 12 7.9a4.1 4.1 0 0 1 7.5 2.7C19.5 15.4 12 20 12 20z"/>',
  list: '<path d="M8 6.5h12M8 12h12M8 17.5h12M4 6.5h.01M4 12h.01M4 17.5h.01"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>',
  printer: '<path d="M7 8.5V3.5h10v5"/><rect x="3.5" y="8.5" width="17" height="8.5" rx="2"/><path d="M7 14h10v6.5H7z"/>',
  sliders: '<path d="M4 7.5h10M18 7.5h2M4 16.5h5M13 16.5h7"/><circle cx="16" cy="7.5" r="2"/><circle cx="11" cy="16.5" r="2"/>',
  film: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M8 4.5v15M16 4.5v15M3 12h18"/>',
  pen2: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/>',
  anvil: '<path d="M3 8.5h6c1 0 1.6.6 2.4 1.4.8.8 1.6 1.6 2.8 1.9l6.3 1.5c.6.2.7 1 .2 1.4l-3.7 2.6c-.7.5-1.5.7-2.3.7H12l.6 3.5H9.4L8.7 18H6.4a2 2 0 0 1-2-1.6L3.6 10.4A2 2 0 0 1 3 8.5z"/><path d="M4.5 5.5h13M6 5.5V3.5"/>',
  monitor: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M9 20.5h6M12 17v3.5"/>',
  tablet: '<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M11.5 18.5h1"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  send: '<path d="M20.5 3.5L3 10.8l7 2.6 2.6 7z"/><path d="M20.5 3.5l-10.5 10"/>',
  wand: '<path d="M4 20l9-9M15.5 3.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9zM18.5 14l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  link: '<path d="M10 14a4 4 0 0 1 0-5.7l2.8-2.8a4 4 0 0 1 5.7 5.7l-1.4 1.4"/><path d="M14 10a4 4 0 0 1 0 5.7l-2.8 2.8a4 4 0 0 1-5.7-5.7l1.4-1.4"/>',
  terminal: '<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="M7 10l2.5 2.5L7 15M12.5 15.5H17"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  external: '<path d="M14 4.5h5.5V10"/><path d="M19.5 4.5L11 13"/><path d="M18 14.5v4a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 18.5v-10A1.5 1.5 0 0 1 6.5 7h4"/>',
  sparkle2: '<path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z"/>',
  paperclip: '<path d="M20 11.5l-8.2 8.2a4.6 4.6 0 0 1-6.5-6.5l8.6-8.6a3.1 3.1 0 0 1 4.4 4.4l-8.6 8.6a1.6 1.6 0 0 1-2.2-2.2l7.9-7.9"/>',
};

export function icon(name, size = 18, cls = "") {
  const body = P[name] || P.info;
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
