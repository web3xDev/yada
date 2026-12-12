const msgs = document.getElementById("msgs");
const log = document.getElementById("log");
const form = document.getElementById("form");
const input = document.getElementById("input");
const send = document.getElementById("send");
const banner = document.getElementById("banner");
const connectBtn = document.getElementById("connect");
const picker = document.getElementById("picker");
const vault = document.getElementById("vault");
const vaultBody = vault;
const history = [];

// Two ways to use Yada:
//   • your own wallet (Eternl, Lace…): your Yada wallet belongs to you and
//     every move is signed by you, in your wallet. The server only prepares.
//   • demo: without a wallet, a shared test wallet that the server signs for.
let server = { demo: false, ai: false };
let wallet = null; // { name, icon, api, ident: { change, used, reward } }
let me = null; // the last /api/me answer

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const scroll = () => (log.scrollTop = log.scrollHeight);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Something went wrong");
  return data;
}

function say(role, text) {
  if (role === "user") {
    msgs.append(el("div", "who you", "You"), el("div", "msg user", text));
  } else {
    const who = el("div", "who");
    const img = el("img");
    img.src = "img/head.png";
    img.alt = "";
    who.append(img, "Yada");
    msgs.append(who, el("div", "msg yada", text));
  }
  scroll();
}

/** A token line of an offer card: coin logo, label, amount. */
function tok(coin, logo, label, amount, unit) {
  const t = el("div", "tok");
  const c = el("span", `coin ${coin}`);
  const img = el("img");
  img.src = logo;
  img.alt = unit;
  c.append(img);
  const b = el("b", "", `${amount} `);
  b.append(el("span", "", unit));
  const text = el("div");
  text.append(el("small", "", label), b);
  t.append(c, text);
  return t;
}

/** One box of the swap offer: what you give or what you get. */
function leg(label, amount, logo, unit, arrow) {
  const l = el("div", "leg");
  if (arrow) l.append(el("span", "arrow", "↓"));
  const v = el("div", "v", String(amount));
  const pick = el("span", "pick");
  const img = el("img");
  img.src = logo;
  img.alt = "";
  pick.append(img, unit);
  v.append(pick);
  l.append(el("small", "", label), v);
  return l;
}

function row(label, value) {
  const r = el("div", "row");
  r.append(el("span", "", label), el("b", "", value));
  return r;
}

function txLinkEl(link) {
  const a = el("a", "", "View on Cardanoscan");
  a.href = link;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

// ------------------------------------------------------------------ wallet

/** CIP-30 wallets this browser has (one entry per wallet). */
function installedWallets() {
  const found = [];
  const seen = new Set();
  for (const [key, w] of Object.entries(window.cardano ?? {})) {
    if (!w || typeof w.enable !== "function" || !w.name || seen.has(w.name)) continue;
    seen.add(w.name);
    found.push({ key, name: w.name, icon: w.icon });
  }
  return found;
}

async function connect(key, quiet = false) {
  const w = window.cardano?.[key];
  if (!w) return;
  try {
    const api = await w.enable();
    if ((await api.getNetworkId()) !== 0) throw new Error("Switch your wallet to the preprod test network, then connect again.");
    const change = await api.getChangeAddress();
    const used = await api.getUsedAddresses().catch(() => []);
    const reward = (await api.getRewardAddresses().catch(() => []))[0] ?? null;
    wallet = { key, name: w.name, icon: w.icon, api, ident: { change, used, reward } };
    localStorage.setItem("yada.wallet", key);
    showConnected();
    await refresh();
  } catch (e) {
    if (!quiet) alertBanner(e?.info ?? e?.message ?? "Your wallet didn't connect.");
  }
}

function disconnect() {
  wallet = null;
  me = null;
  localStorage.removeItem("yada.wallet");
  showConnected();
  renderVault();
  updateBanner();
}

function showAccount() {
  const name = document.getElementById("acct-name");
  const dot = document.querySelector(".acct i");
  dot.textContent = "";
  if (!wallet) {
    name.textContent = "Connect wallet";
    return;
  }
  const addr = me?.owner ?? "";
  name.textContent = addr ? `${addr.slice(0, 12)}…${addr.slice(-4)}` : wallet.name;
  if (wallet.icon) {
    const img = el("img");
    img.src = wallet.icon;
    img.alt = "";
    dot.append(img);
  }
}

function showConnected() {
  showAccount();
  connectBtn.textContent = "";
  connectBtn.classList.toggle("on", Boolean(wallet));
  if (!wallet) {
    connectBtn.textContent = "Connect wallet";
    connectBtn.title = "";
    return;
  }
  if (wallet.icon) {
    const img = el("img");
    img.src = wallet.icon;
    img.alt = "";
    connectBtn.append(img);
  }
  const addr = me?.owner ?? "";
  connectBtn.append(addr ? `${addr.slice(0, 12)}…${addr.slice(-4)}` : wallet.name);
  connectBtn.title = "Disconnect";
}

connectBtn.onclick = () => {
  if (wallet) return disconnect();
  picker.textContent = "";
  const list = installedWallets();
  if (list.length === 0) {
    picker.append(el("p", "", "No Cardano wallet found in this browser. Install Eternl or Lace, switch it to the preprod test network, then reload."));
  }
  for (const w of list) {
    const b = el("button");
    if (w.icon) {
      const img = el("img");
      img.src = w.icon;
      img.alt = "";
      b.append(img);
    }
    b.append(w.name);
    b.onclick = () => {
      picker.hidden = true;
      connect(w.key);
    };
    picker.append(b);
  }
  picker.hidden = !picker.hidden;
};
document.addEventListener("click", (e) => {
  if (!picker.contains(e.target) && !connectBtn.contains(e.target) && !document.getElementById("acct").contains(e.target)) picker.hidden = true;
});

// One transaction at a time: the next one must see the last one's result.
let pending = false;
function notBusy() {
  if (pending) throw new Error("Wait until your last transaction is through (about a minute).");
}

/** Sign `tx` in the person's wallet, send it, wait until the network has it. */
async function signAndSend(tx, note) {
  notBusy();
  note("Check your wallet and sign…");
  const witness = await wallet.api.signTx(tx, true);
  note("Sending…");
  const sent = await post("/api/me/submit", { tx, witness });
  note("Waiting for the network (about a minute)…");
  pending = true;
  try {
    for (let i = 0; i < 90; i++) {
      const r = await fetch(`/api/me/tx/${sent.txHash}`).then((r) => r.json()).catch(() => ({}));
      if (r.confirmed) return sent;
      await wait(4000);
    }
    return sent;
  } finally {
    pending = false;
  }
}

const errorText = (e) => e?.info ?? e?.message ?? String(e);

// ---------------------------------------------------- the person's Yada wallet

const recordKey = (owner) => `yada.record.${owner}`;

async function refresh() {
  if (!wallet) return;
  const owner = me?.owner;
  me = await post("/api/me", {
    wallet: wallet.ident,
    record: owner ? localStorage.getItem(recordKey(owner)) : undefined,
  }).catch((e) => {
    alertBanner(e.message);
    return null;
  });
  if (!me) return;
  // Keep a copy of the (public) wallet description in this browser too.
  if (me.record) localStorage.setItem(recordKey(me.owner), me.record);
  else if (!owner && localStorage.getItem(recordKey(me.owner))) return refresh();
  showConnected();
  renderVault();
  updateBanner();
}

/** The coming "let Yada act on its own" choice: shown, not yet switchable. */
function autopilot() {
  const a = el("label", "auto");
  const box = el("input");
  box.type = "checkbox";
  box.disabled = true;
  const t = el("span", "", "Let Yada act without asking, within these rules");
  t.append(el("span", "soon", "Coming soon"));
  a.append(box, t);
  a.title = "You'll be able to add Yada as a second signer and remove it at any time.";
  return a;
}

const line = (label, value) => {
  const r = el("div", "line");
  r.append(el("span", "", label), el("b", "", value));
  return r;
};

// --------------------------------------------------------------- activity

const activityEl = document.getElementById("activity");
let activity = [];
try { activity = JSON.parse(localStorage.getItem("yada.activity") ?? "[]"); } catch {}
function renderActivity() {
  activityEl.textContent = "";
  if (activity.length === 0) activityEl.append(el("li", "none", "Nothing yet. Your moves show up here."));
  for (const a of activity.slice(0, 8)) {
    const li = el("li");
    li.append(el("i"), el("span", "", a.text));
    if (a.link) {
      const l = el("a", "", "View");
      l.href = a.link;
      l.target = "_blank";
      l.rel = "noopener";
      li.append(l);
    }
    activityEl.append(li);
  }
}
function logActivity(text, link) {
  activity.unshift({ text, link, at: Date.now() });
  activity = activity.slice(0, 20);
  try { localStorage.setItem("yada.activity", JSON.stringify(activity)); } catch {}
  renderActivity();
}
renderActivity();

// ------------------------------------------------------------------ sidebar

const rules = document.getElementById("rules");
function show(view) {
  document.body.dataset.view = view;
  document.body.classList.remove("menu");
  for (const b of document.querySelectorAll(".menu button")) b.classList.toggle("on", b.dataset.view === view);
  if (view === "chat") input.focus();
}
for (const b of document.querySelectorAll(".menu button")) b.onclick = () => show(b.dataset.view);
document.getElementById("bal").onclick = () => show("wallet");
document.getElementById("acct").onclick = (e) => {
  e.stopPropagation();
  connectBtn.click();
};
document.getElementById("menu").onclick = () => document.body.classList.toggle("menu");
document.getElementById("scrim").onclick = () => document.body.classList.remove("menu");

function renderRules(b) {
  rules.textContent = "";
  if (!b?.yadaWallet) {
    rules.append(el("p", "", wallet ? "Set up your Yada wallet first. Its rules show up here." : "Connect your wallet to see your Yada wallet's rules."));
    return;
  }
  const change = el("button", "btn small ghost", "Change rules");
  change.disabled = true;
  change.append(el("span", "soon", "Coming soon"));
  const act = el("div", "actions");
  act.append(change);
  rules.append(
    line("Most per move", `${(b.yadaWallet.perTxLimitAda - 1).toFixed(0)} ADA`),
    line("Price may slip", "1% at most"),
    line("Money can go to", "only you"),
    autopilot(),
    act,
  );
}

function renderSideBalance(b) {
  const bal = document.getElementById("bal");
  bal.hidden = !b?.yadaWallet;
  if (bal.hidden) return;
  document.getElementById("bal-ada").textContent = `${b.yadaWallet.ada.toFixed(2)} ADA`;
  document.getElementById("bal-own").textContent = `Your own wallet: ${b.owner.ada.toFixed(2)} ADA`;
}

function renderVault() {
  vaultBody.textContent = "";
  const b = me?.balances;
  renderRules(wallet && me ? b : null);
  renderSideBalance(wallet && me ? b : null);
  if (!wallet || !me) {
    const go = el("button", "btn small full", "Connect wallet");
    go.onclick = (e) => {
      e.stopPropagation();
      document.body.classList.remove("menu");
      connectBtn.click();
    };
    vaultBody.append(el("p", "", "Connect your wallet (preprod test network) to set up your Yada wallet."), go);
    return;
  }
  const note = el("div", "note");
  const tell = (t) => (note.textContent = t);
  const usdm = b.owner.tokens.map((t) => `${t.amount.toFixed(2)} ${t.symbol.replace(/^t/, "")}`).join(", ");

  if (me.stage === "ready" && b.yadaWallet) {
    const big = el("div", "big", `${b.yadaWallet.ada.toFixed(2)} `);
    big.append(el("span", "", "ADA"));
    const amount = el("input");
    amount.type = "number";
    amount.min = "1";
    amount.step = "1";
    amount.placeholder = "ADA";
    amount.setAttribute("aria-label", "Amount in ADA");
    const add = el("button", "btn small", "Add");
    const take = el("button", "btn small ghost", "Withdraw");
    const move = (path, done) => async () => {
      const ada = Number(amount.value);
      if (!(ada > 0)) return tell("Enter an amount of ADA first.");
      add.disabled = take.disabled = true;
      try {
        notBusy();
        const { tx } = await post(path, { wallet: wallet.ident, ada });
        const sent = await signAndSend(tx, tell);
        tell(done(ada) + " ✓");
        logActivity(done(ada), sent.link);
        amount.value = "";
        setTimeout(refresh, 3000);
      } catch (e) {
        tell(errorText(e));
      } finally {
        add.disabled = take.disabled = false;
      }
    };
    add.onclick = move("/api/me/deposit", (ada) => `Added ${ada} ADA`);
    take.onclick = move("/api/me/withdraw", (ada) => `Withdrew ${ada} ADA`);
    const row3 = el("div", "move");
    row3.append(amount, add, take);
    vaultBody.append(big, line("Your own wallet", `${b.owner.ada.toFixed(2)} ADA`), line("", usdm), row3, note);
    return;
  }

  // Not set up yet (or half-way): two signatures, settings then wallet.
  const started = me.stage === "settings" || me.stage === "wallet";
  const go = el("button", "btn small full", started ? "Finish setup" : "Set up (2 signatures)");
  go.onclick = async () => {
    go.disabled = true;
    try {
      for (let i = 0; i < 2; i++) {
        const { step, tx } = await post("/api/me/setup", { wallet: wallet.ident });
        await signAndSend(tx, (t) => tell(`Step ${step === "settings" ? 1 : 2} of 2: ${t}`));
        await refresh();
        if (me?.stage === "ready") break;
      }
      if (me?.stage === "ready") logActivity("Yada wallet set up");
      else tell("Almost there: the network is still catching up. Refresh in a minute.");
    } catch (e) {
      tell(errorText(e));
      go.disabled = false;
    }
  };
  vaultBody.append(
    el("p", "", "It holds the ADA Yada swaps for you. Only you can sign, and its rules only ever pay you."),
    line("Your own wallet", `${b.owner.ada.toFixed(2)} ADA`),
    go,
    note,
  );
  go.style.marginTop = "10px";
}

// -------------------------------------------------------------------- chat

function offerCard(p) {
  const card = el("div", "offer-a");
  if (p.kind === "swap") {
    const unit = p.symbol.replace(/^t/, "");
    card.classList.add("swap");
    const own = p.mode === "wallet";
    card.append(
      leg(own ? "You give · from your Yada wallet" : "You give", p.adaIn, "img/ada.svg", "ADA", false),
      leg("You get · about", p.quote.toFixed(2), "img/usdm.png", unit, true),
      row("At least", `${p.minimum.toFixed(2)} ${unit}`),
      row("Yada fee", p.feeAda > 0 ? `${p.feeAda} ADA` : "None"),
    );
  } else {
    card.append(
      el("h4", "", "Stake"),
      tok("pool", "img/head.png", "Pool", p.ticker ?? p.poolId.slice(0, 14) + "…", ""),
      el("hr"),
      row("Your ADA", "stays in your wallet"),
    );
    if (p.needsRegistration) card.append(row("One-time deposit", "2 ADA (refundable)"));
  }
  const own = p.mode === "wallet";
  const btn = el("button", "btn confirm", own ? "Confirm and sign" : "Confirm");
  const note = el("div", "status");
  card.append(btn, note);
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      let sent;
      if (own) {
        if (!wallet) throw new Error("Connect your wallet first.");
        notBusy();
        const { tx } = await post("/api/me/confirm", { wallet: wallet.ident, id: p.id });
        sent = await signAndSend(tx, (t) => (note.textContent = t));
        setTimeout(refresh, 3000);
      } else {
        note.textContent = "Sending… this takes about a minute.";
        sent = await post("/api/confirm", { id: p.id });
      }
      note.textContent = "Done ✓ ";
      note.append(txLinkEl(sent.link));
      logActivity(p.kind === "swap" ? `Swapped ${p.adaIn} ADA → ${p.quote.toFixed(2)} USDM` : `Staking with ${p.ticker ?? "a pool"}`, sent.link);
      btn.remove();
    } catch (e) {
      note.textContent = errorText(e);
      btn.disabled = false;
    }
  };
  msgs.append(card);
  scroll();
}

// Opening: the message box sits under the greeting until the chat starts.
const slot = document.getElementById("slot");
const opening = document.querySelector(".hello").cloneNode(true);
slot.replaceWith(form);
function bindChips() {
  for (const chip of document.querySelectorAll(".chip")) chip.onclick = () => ask(chip.textContent);
}
document.getElementById("newchat").onclick = newChat;
function newChat() {
  document.body.classList.remove("menu");
  history.length = 0;
  msgs.textContent = "";
  const hello = opening.cloneNode(true);
  msgs.append(hello);
  hello.querySelector("#slot").replaceWith(form);
  document.body.classList.add("empty");
  bindChips();
  input.value = "";
  input.focus();
}
function leaveOpening() {
  if (!document.body.classList.contains("empty")) return;
  document.body.append(form);
  document.body.classList.remove("empty");
  document.querySelector(".hello")?.remove();
}

async function ask(text) {
  leaveOpening();
  history.push({ role: "user", content: text });
  say("user", text);
  const typing = el("div", "typing", "Yada is thinking…");
  msgs.append(typing);
  scroll();
  send.disabled = true;
  try {
    const data = await post("/api/chat", { messages: history, wallet: wallet?.ident });
    history.push({ role: "assistant", content: data.reply });
    typing.remove();
    say("yada", data.reply);
    for (const p of data.proposals ?? []) offerCard(p);
  } catch (e) {
    typing.remove();
    history.pop();
    say("yada", `Oops: ${e.message}`);
  } finally {
    send.disabled = false;
    input.focus();
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  ask(text);
});
bindChips();
renderVault();

// ------------------------------------------------------------------ banner

let alertText = "";
function alertBanner(text) {
  alertText = text;
  updateBanner();
  setTimeout(() => {
    if (alertText === text) {
      alertText = "";
      updateBanner();
    }
  }, 8000);
}

function updateBanner() {
  let text = alertText;
  if (!text && !server.ai) text = "Simulated chat: no AI here, Yada answers with fixed replies. Your transactions are still real on preprod.";
  banner.textContent = text;
  banner.hidden = !text;
}

fetch("/api/status")
  .then((r) => r.json())
  .then((s) => {
    server = s;
    updateBanner();
  })
  .catch(() => {});

// Reconnect a wallet the person already allowed, without a prompt.
// Wallets inject themselves a moment after the page loads.
const last = localStorage.getItem("yada.wallet");
setTimeout(() => {
  if (last && window.cardano?.[last]?.isEnabled) {
    window.cardano[last]
      .isEnabled()
      .then((ok) => ok && connect(last, true))
      .catch(() => {});
  }
}, 600);
updateBanner();
input.focus();
