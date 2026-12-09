// Full-screen sign-in shown instead of the editor when there is no session.
// Login is by e-mail magic link (see auth.js). Once the link is opened, the
// page loads again with a session and boot() goes on as usual.

import { signInWithEmail } from "./auth.js";

export function mountAuthGate() {
  if (document.getElementById("authGate")) return;

  const gate = document.createElement("div");
  gate.id = "authGate";
  gate.setAttribute("role", "dialog");
  gate.setAttribute("aria-modal", "true");
  gate.innerHTML = `
    <div class="authCard">
      <h1>Lóvabou</h1>
      <p class="authSub">Entre com seu e-mail. Enviaremos um link de acesso, sem senha. Se você ainda não tem conta, ela é criada agora.</p>
      <form id="authForm" novalidate>
        <label for="authEmail">E-mail</label>
        <input id="authEmail" type="email" autocomplete="email" required placeholder="voce@exemplo.com" />
        <button id="authSend" type="submit">Enviar link de acesso</button>
      </form>
      <div id="authMsg" class="authMsg" role="status"></div>
    </div>`;

  const style = document.createElement("style");
  style.textContent = `
    #authGate { position: fixed; inset: 0; z-index: 10000; display: grid; place-items: center;
      background: var(--bg, #111114); color: var(--fg, #ececf1); padding: 16px; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
    #authGate .authCard { width: 100%; max-width: 380px; background: var(--card, #1c1c22); border-radius: 14px; padding: 28px; box-shadow: 0 6px 28px rgba(0,0,0,.25); }
    #authGate h1 { font-size: 22px; margin: 0 0 6px; }
    #authGate .authSub { margin: 0 0 20px; color: var(--muted, #9a9aa6); font-size: 14px; }
    #authGate label { display: block; font-size: 14px; margin-bottom: 6px; }
    #authGate input { width: 100%; padding: 11px 12px; border-radius: 9px; border: 1px solid #8884; background: transparent; color: inherit; font: inherit; }
    #authGate button { width: 100%; margin-top: 14px; padding: 11px; border: 0; border-radius: 9px; background: var(--accent, #7c7cf0); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
    #authGate button:disabled { opacity: .6; cursor: default; }
    #authGate .authMsg { margin-top: 14px; font-size: 14px; min-height: 1.4em; }
    #authGate .authMsg.err { color: #ff7b6b; }`;

  document.head.appendChild(style);
  document.body.appendChild(gate);

  const form = gate.querySelector("#authForm");
  const btn = gate.querySelector("#authSend");
  const msg = gate.querySelector("#authMsg");

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    msg.className = "authMsg";
    btn.disabled = true;
    btn.textContent = "Enviando…";
    const res = await signInWithEmail(gate.querySelector("#authEmail").value);
    btn.disabled = false;
    btn.textContent = "Enviar link de acesso";
    if (res.ok) {
      msg.textContent = "Link enviado. Abra o e-mail e clique no link para entrar.";
    } else {
      msg.textContent = res.error;
      msg.classList.add("err");
    }
  });
}

export function unmountAuthGate() {
  const gate = document.getElementById("authGate");
  if (gate) gate.remove();
}
