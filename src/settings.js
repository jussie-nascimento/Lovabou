// AI and account settings.
//
// - Provider and model list are preferences: saved in Supabase (user_settings),
//   so they follow the user to other devices.
// - The OpenRouter key stays in this browser's localStorage only. It is never
//   sent to Supabase and never put in code.

import * as store from "./store.js";
import * as ai from "./ai.js";
import * as auth from "./auth.js";
import { DEFAULT_FREE_MODELS } from "./providers/openrouter.js";

const KEY_STORAGE = "lovabou-openrouter-key";
const PREF_PROVIDER = "ai.provider";
// Versioned key: lists saved by older builds (with models that are gone) are ignored.
const PREF_MODELS = "ai.models.v2";

function readKey() {
  try { return localStorage.getItem(KEY_STORAGE) || ""; } catch (e) { return ""; }
}

function writeKey(v) {
  try {
    if (v) localStorage.setItem(KEY_STORAGE, v);
    else localStorage.removeItem(KEY_STORAGE);
  } catch (e) {}
}

/**
 * Loads the saved AI settings and hands them to the router. Call once after
 * sign-in, before the first generation.
 */
export async function loadAiSettings() {
  const savedProvider = await store.getSetting(PREF_PROVIDER, "");
  const savedModels = await store.getSetting(PREF_MODELS, null);

  // Inside Perchance the built-in engine is the natural default; elsewhere, OpenRouter.
  const provider = savedProvider || (ai.perchanceAvailable() ? "perchance" : "openrouter");
  const models = Array.isArray(savedModels) && savedModels.length ? savedModels : DEFAULT_FREE_MODELS;

  ai.configure({ provider, openrouterKey: readKey(), openrouterModels: models });
  return ai.getConfig();
}

const CSS = `
  #aiFab { position: fixed; right: 14px; bottom: 14px; z-index: 900; padding: 8px 12px; border-radius: 999px;
    border: 1px solid #8886; background: var(--card, #1c1c22); color: var(--fg, #ececf1); font: 600 13px system-ui, sans-serif; cursor: pointer; }
  #aiPanelBack { position: fixed; inset: 0; z-index: 1000; background: rgba(0,0,0,.45); display: grid; place-items: center; padding: 16px; }
  #aiPanelBack[hidden] { display: none; }
  #aiPanel { width: 100%; max-width: 460px; max-height: 90vh; overflow: auto; background: var(--card, #1c1c22); color: var(--fg, #ececf1);
    border-radius: 14px; padding: 22px; font: 15px/1.5 system-ui, sans-serif; }
  #aiPanel h2 { font-size: 18px; margin: 0 0 12px; }
  #aiPanel label { display: block; font-size: 13px; margin: 14px 0 6px; color: var(--muted, #9a9aa6); }
  #aiPanel input, #aiPanel textarea, #aiPanel select { width: 100%; padding: 9px 10px; border-radius: 8px; border: 1px solid #8884; background: transparent; color: inherit; font: inherit; box-sizing: border-box; }
  #aiPanel textarea { min-height: 96px; font-family: ui-monospace, monospace; font-size: 13px; }
  #aiPanel .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 18px; }
  #aiPanel button { padding: 9px 14px; border-radius: 8px; border: 1px solid #8886; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  #aiPanel button.primary { background: var(--accent, #7c7cf0); border-color: transparent; color: #fff; font-weight: 600; }
  #aiPanel .hint { font-size: 12px; color: var(--muted, #9a9aa6); margin-top: 6px; }
  #aiPanel .msg { font-size: 13px; min-height: 1.3em; margin-top: 10px; }
  #aiPanel .msg.err { color: #ff7b6b; }
  #aiPanel .account { font-size: 13px; color: var(--muted, #9a9aa6); margin-bottom: 4px; word-break: break-all; }
`;

export function mountAiSettings() {
  if (document.getElementById("aiFab")) return;

  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  const fab = document.createElement("button");
  fab.id = "aiFab";
  fab.type = "button";
  fab.textContent = "Configurações de IA";
  document.body.appendChild(fab);

  const back = document.createElement("div");
  back.id = "aiPanelBack";
  back.hidden = true;
  back.innerHTML = `
    <div id="aiPanel" role="dialog" aria-modal="true" aria-labelledby="aiPanelTitle">
      <h2 id="aiPanelTitle">Configurações</h2>
      <div class="account" id="aiAccount"></div>

      <label for="aiProvider">Motor de IA</label>
      <select id="aiProvider">
        <option value="openrouter">OpenRouter (modelos gratuitos, sua chave)</option>
        <option value="perchance">Perchance (só dentro do Perchance)</option>
      </select>

      <label for="aiKey">Chave da OpenRouter</label>
      <input id="aiKey" type="password" autocomplete="off" placeholder="sk-or-v1-…" />
      <div class="hint">Fica só neste navegador. Não é enviada ao banco de dados.</div>

      <label for="aiModels">Modelos, um por linha (tentados em ordem)</label>
      <textarea id="aiModels" spellcheck="false"></textarea>
      <div class="hint">Modelos gratuitos mudam com frequência. Se um sair do ar, troque por outro da lista da OpenRouter.</div>

      <div class="msg" id="aiMsg" role="status"></div>
      <div class="row">
        <button type="button" id="aiSignOut">Sair da conta</button>
        <button type="button" id="aiCancel">Fechar</button>
        <button type="button" id="aiSave" class="primary">Salvar</button>
      </div>
    </div>`;
  document.body.appendChild(back);

  const $ = (id) => back.querySelector("#" + id);

  const open = async () => {
    const cfg = ai.getConfig();
    $("aiAccount").textContent = "";
    auth.currentUser().then((u) => { $("aiAccount").textContent = u ? "Conta: " + (u.email || "") : ""; });
    $("aiProvider").value = cfg.provider;
    $("aiKey").value = readKey();
    $("aiModels").value = (cfg.openrouterModels || []).join("\n");
    $("aiMsg").textContent = "";
    $("aiMsg").className = "msg";
    back.hidden = false;
  };

  const close = () => { back.hidden = true; };

  fab.addEventListener("click", open);
  $("aiCancel").addEventListener("click", close);
  back.addEventListener("click", (ev) => { if (ev.target === back) close(); });

  $("aiSave").addEventListener("click", async () => {
    const provider = $("aiProvider").value;
    const key = $("aiKey").value.trim();
    const models = $("aiModels").value.split("\n").map((s) => s.trim()).filter(Boolean);
    const msg = $("aiMsg");

    if (provider === "perchance" && !ai.perchanceAvailable()) {
      msg.textContent = "O motor do Perchance só funciona dentro do Perchance. Escolha OpenRouter para usar este site.";
      msg.className = "msg err";
      return;
    }
    if (provider === "openrouter" && key && !/^sk-or-/.test(key)) {
      msg.textContent = "Essa chave não parece uma chave da OpenRouter (começa com sk-or-).";
      msg.className = "msg err";
      return;
    }

    writeKey(key);
    ai.configure({ provider, openrouterKey: key, openrouterModels: models.length ? models : DEFAULT_FREE_MODELS });
    await store.setSetting(PREF_PROVIDER, provider);
    await store.setSetting(PREF_MODELS, models.length ? models : DEFAULT_FREE_MODELS);

    msg.textContent = ai.isReady() ? "Salvo." : ai.notReadyReason();
    msg.className = ai.isReady() ? "msg" : "msg err";
    if (ai.isReady()) setTimeout(close, 500);
  });

  $("aiSignOut").addEventListener("click", async () => {
    const res = await auth.signOut();
    if (res.ok) {
      store.resetUserCache();
      window.location.reload();
    } else {
      $("aiMsg").textContent = res.error;
      $("aiMsg").className = "msg err";
    }
  });
}
