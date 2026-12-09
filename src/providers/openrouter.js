// OpenRouter provider: same streaming interface as the Perchance wrapper in
// src/ai.js, so the rest of the app does not need to know which one is active.
//
//   start({ instruction, options, onStart, onChunk, onFinish, onError })
//     -> handle { stop() }
//
// Free-model rotation: the app keeps a list of candidate models. If one fails
// before it produces anything (rate limit, provider down, model removed), the
// next one is tried. Once text has started streaming, a failure is reported
// as an error instead, because mixing two models in one document would be
// worse than a clean retry from the caller.

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

// Candidate free models. OpenRouter changes which free models exist, so this
// list lives in one place and can be replaced from the settings screen.
// "openrouter/free" lets OpenRouter pick a free model that is available right
// now, so this list does not go stale the way fixed model IDs do. The named
// models after it are fallbacks if the router itself is unavailable.
export const DEFAULT_FREE_MODELS = [
  "openrouter/free",
  "nvidia/nemotron-3.5-super-vl:free",
  "baidu/ernie-5.5-flash-preview:free",
];

// Errors that mean "try the next model" rather than "give up".
const ROTATE_STATUS = new Set([402, 404, 408, 429, 500, 502, 503, 504]);

const TIMEOUT_MS = 90000; // no response headers within this window -> rotate

export function isConfigured(apiKey) {
  return typeof apiKey === "string" && apiKey.trim().length > 20;
}

/**
 * start({ apiKey, models, instruction, options, onStart, onChunk, onFinish, onError })
 *
 * `options` mirrors the Perchance options the app already uses:
 *   startWith      -> sent as a prefilled assistant message, so output begins there
 *   stopSequences  -> forwarded as `stop`
 */
export function start({
  apiKey,
  models = DEFAULT_FREE_MODELS,
  instruction,
  options = {},
  onStart,
  onChunk,
  onFinish,
  onError,
}) {
  const controller = new AbortController();
  const handle = { stop: () => controller.abort() };

  if (!isConfigured(apiKey)) {
    queueMicrotask(() =>
      onError && onError(new Error("Falta a chave da OpenRouter. Adicione-a em Configurações."))
    );
    return handle;
  }

  let fullText = "";
  let started = false;

  const run = async () => {
    const failures = [];

    for (const model of models) {
      if (controller.signal.aborted) return;

      try {
        const result = await streamOnce({
          apiKey,
          model,
          instruction,
          options,
          signal: controller.signal,
          onFirstToken: () => {
            if (!started) {
              started = true;
              if (onStart) onStart({ model });
            }
          },
          onDelta: (delta) => {
            fullText += delta;
            if (onChunk) onChunk({ fullTextSoFar: fullText, model });
          },
        });

        // A user stop is not a completion: never hand over a partial document as if it were whole.
        if (controller.signal.aborted) return;
        if (onFinish) onFinish({ text: fullText, model, finishReason: result.finishReason });
        return;
      } catch (err) {
        if (controller.signal.aborted) return;

        // Mid-stream failure: do not silently switch models.
        if (started) {
          if (onError) onError(err);
          return;
        }

        failures.push(`${model}: ${err.message}`);
        if (err.rotate === false) break; // auth/config errors: stop rotating
        // otherwise fall through to the next model
      }
    }

    if (onError) {
      const detail = failures.length ? "\n" + failures.join("\n") : "";
      onError(new Error("Nenhum modelo respondeu." + detail));
    }
  };

  run();
  return handle;
}

async function streamOnce({ apiKey, model, instruction, options, signal, onFirstToken, onDelta }) {
  const messages = [{ role: "user", content: instruction }];
  if (options.startWith) {
    // Prefill: the model continues from this text. Support varies by model.
    messages.push({ role: "assistant", content: options.startWith });
  }

  const body = {
    model,
    messages,
    stream: true,
    max_tokens: options.maxTokens || 16000,
  };
  if (options.stopSequences && options.stopSequences.length) {
    body.stop = options.stopSequences;
  }

  // One controller per attempt, linked to the user's stop button.
  // The timeout only guards the wait for response headers; once the stream
  // is flowing, it is not cut short.
  const attempt = new AbortController();
  const onUserAbort = () => attempt.abort();
  if (signal.aborted) throw abortError();
  signal.addEventListener("abort", onUserAbort);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    attempt.abort();
  }, TIMEOUT_MS);

  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "Lóvabou",
      },
      body: JSON.stringify(body),
      signal: attempt.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    signal.removeEventListener("abort", onUserAbort);
    if (signal.aborted) throw abortError();
    const e = new Error(timedOut
      ? `O modelo ${model} demorou demais para responder.`
      : "Falha de rede ao falar com a OpenRouter.");
    e.rotate = true;
    throw e;
  }
  clearTimeout(timer);

  if (!res.ok) {
    signal.removeEventListener("abort", onUserAbort);
    const detail = await safeText(res);
    const err = new Error(`OpenRouter ${res.status} (${model}): ${detail.slice(0, 200)}`);
    err.status = res.status;
    // Bad key or forbidden: rotating models will not help.
    err.rotate = ROTATE_STATUS.has(res.status) && res.status !== 401 && res.status !== 403;
    throw err;
  }

  if (!res.body) {
    signal.removeEventListener("abort", onUserAbort);
    throw Object.assign(new Error("Resposta sem corpo."), { rotate: true });
  }

  let finishReason = null;
  let tokenSeen = false;
  if (options.startWith) {
    tokenSeen = true;
    onFirstToken();
    onDelta(options.startWith);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Make sure a stop always unblocks a pending read, whatever fetch does.
  const onStreamAbort = () => { reader.cancel().catch(() => {}); };
  attempt.signal.addEventListener("abort", onStreamAbort);

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") return { finishReason };

        let json;
        try { json = JSON.parse(payload); } catch (e) { continue; }

        if (json.error) {
          const err = new Error(`OpenRouter: ${json.error.message || "erro no stream"}`);
          err.rotate = !tokenSeen;
          throw err;
        }

        const choice = json.choices && json.choices[0];
        if (!choice) continue;
        const piece = choice.delta && choice.delta.content;
        if (piece) {
          if (!tokenSeen) {
            tokenSeen = true;
            onFirstToken();
          }
          onDelta(piece);
        }
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
    }
  } catch (err) {
    if (signal.aborted) throw abortError();
    throw err;
  } finally {
    signal.removeEventListener("abort", onUserAbort);
    attempt.signal.removeEventListener("abort", onStreamAbort);
  }

  return { finishReason };
}

function abortError() {
  const e = new Error("Geração interrompida.");
  e.name = "AbortError";
  e.rotate = false;
  return e;
}

async function safeText(res) {
  try { return await res.text(); } catch (e) { return ""; }
}
