// Local setup: when Yada runs on this machine without an AI key, offer to add
// one or to try the hosted Yada instead. "Continue without AI" keeps the
// simulated chat, and the banner says so for as long as it is on.

const SKIP = "yada.simulated";

const css = `
.setup-veil { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; padding: 16px;
  background: rgba(13,27,61,.32); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); }
.setup-card { width: min(440px, 100%); box-sizing: border-box; background: white; border-radius: 28px; padding: 28px;
  box-shadow: 0 24px 60px -20px rgba(20,60,140,.45); color: var(--ink, #0d1b3d); font: 15px/1.5 "Inter", sans-serif; }
.setup-card img { width: 44px; display: block; margin-bottom: 10px; }
.setup-card h2 { font: 700 22px "Outfit", sans-serif; margin: 0 0 6px; }
.setup-card p { margin: 0 0 16px; color: var(--muted, #5b6b8c); }
.setup-card input { width: 100%; box-sizing: border-box; border: 1px solid #d6e2f5; border-radius: 14px; padding: 12px 14px; font: 14px "Inter", sans-serif; }
.setup-card input:focus { outline: 2px solid #8fb8ff; border-color: transparent; }
.setup-card .row { display: flex; gap: 8px; margin-top: 10px; }
.setup-card .setup-btn { display: flex; justify-content: center; align-items: center; flex: 1; border: 0; border-radius: 999px; padding: 12px 16px; font: 600 15px "Outfit", sans-serif; cursor: pointer; text-align: center; text-decoration: none; }
.setup-card .primary { background: var(--ink, #0d1b3d); color: white; }
.setup-card .primary:disabled { opacity: .6; cursor: wait; }
.setup-card .secondary { background: #eaf6ff; color: var(--ink, #0d1b3d); }
.setup-card .or { text-align: center; margin: 14px 0 10px; font-size: 13px; color: var(--muted, #5b6b8c); }
.setup-card .err { color: #c0392b; font-size: 13.5px; margin: 8px 0 0; min-height: 1em; }
.setup-card .skip { display: block; margin: 18px auto 0; background: none; border: 0; color: var(--muted, #5b6b8c); font-size: 13px; text-decoration: underline; cursor: pointer; }
`;

function show(live) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);

  const veil = document.createElement("div");
  veil.className = "setup-veil";
  veil.innerHTML = `
    <div class="setup-card" role="dialog" aria-modal="true" aria-labelledby="setup-title">
      <img src="img/head.png" alt="">
      <h2 id="setup-title">Give Yada its brain</h2>
      <p>Yada's chat runs on Claude. Add an Anthropic API key to use it here, or try the live Yada, where it is already set up.</p>
      <form>
        <input type="password" name="key" placeholder="sk-ant-..." autocomplete="off" spellcheck="false" aria-label="Anthropic API key">
        <p class="err" aria-live="polite"></p>
        <div class="row"><button class="setup-btn primary" type="submit">Use this key</button></div>
      </form>
      <div class="or">or</div>
      <div class="row"><a class="setup-btn secondary" href="${live}/app">Try the live Yada</a></div>
      <button class="skip" type="button">Continue without AI (simulated chat)</button>
    </div>`;
  document.body.append(veil);

  const form = veil.querySelector("form");
  const input = form.querySelector("input");
  const err = form.querySelector(".err");
  const submit = form.querySelector("button");
  input.focus();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    submit.disabled = true;
    submit.textContent = "Checking…";
    try {
      const r = await fetch("/api/setup/key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: input.value }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "Something went wrong");
      location.reload();
    } catch (x) {
      err.textContent = x.message;
      submit.disabled = false;
      submit.textContent = "Use this key";
    }
  });

  veil.querySelector(".skip").addEventListener("click", () => {
    sessionStorage.setItem(SKIP, "1");
    veil.remove();
  });
}

fetch("/api/status")
  .then((r) => r.json())
  .then((s) => {
    if (!s.ai && s.local && !sessionStorage.getItem(SKIP)) show(s.live);
  })
  .catch(() => {});
