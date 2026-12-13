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
const scroll = () => log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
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

/**
 * Yada's replies may use a little Markdown: **bold**, "- " list lines and
 * links. Turn it into pieces to show, never HTML: each piece becomes a
 * text node, <strong>, <a> or the "Connect wallet" <button>, so nothing in a
 * reply can run as code.
 * Returns the pieces (words and spaces) and the plain text for screen readers.
 */
function rich(text) {
  const pieces = [];
  let plain = "";
  const add = (t, kind, href) => {
    plain += t;
    for (const part of t.split(/(\s+)/)) if (part) pieces.push({ t: part, kind: part.trim() ? kind : "space", href });
  };
  const lines = text.replace(/\r/g, "").split("\n");
  lines.forEach((raw, n) => {
    if (n > 0) add("\n", "space");
    const line = raw.replace(/^(\s*)[-*]\s+/, "$1• ").replace(/^#{1,6}\s+/, "");
    const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)|\b([Cc]onnect (?:your )?wallet)\b/g;
    let at = 0;
    for (let m; (m = re.exec(line)); ) {
      if (m.index > at) add(line.slice(at, m.index), "text");
      if (m[1] !== undefined) add(m[1], "bold");
      else if (m[5] !== undefined) {
        // "Connect wallet" in a reply is a button that opens the wallet list.
        plain += m[5];
        pieces.push({ t: m[5], kind: "connect" });
      }
      else if (m[2] !== undefined) {
        plain += m[2];
        pieces.push({ t: m[2], kind: "link", href: m[3] });
      } else {
        // A bare link: keep a full stop or comma after it out of the link.
        const url = m[4].replace(/[.,;:!?]+$/, "");
        plain += url;
        pieces.push({ t: url, kind: "link", href: url });
        if (url.length < m[4].length) add(m[4].slice(url.length), "text");
      }
      at = re.lastIndex;
    }
    if (at < line.length) add(line.slice(at), "text");
  });
  return { pieces, plain };
}

/** A "Connect wallet" link was clicked: open the wallet list. */
function openConnect(e) {
  e.stopPropagation();
  // Already connected: show the wallet instead (the sidebar button would disconnect).
  if (wallet) return show("wallet");
  document.body.classList.remove("menu-open");
  connectBtn.click();
}

/** One piece of a reply as a DOM node (text only, never parsed as HTML). */
function pieceNode(p, cls) {
  if (p.kind === "space") return document.createTextNode(p.t);
  if (p.kind === "link") {
    const a = el("a", cls, p.t);
    a.href = p.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  if (p.kind === "connect") {
    const b = el("button", cls ? `${cls} connect-link` : "connect-link", p.t);
    b.type = "button";
    b.onclick = openConnect;
    return b;
  }
  if (p.kind === "bold") return el("strong", cls, p.t);
  return cls ? el("span", cls, p.t) : document.createTextNode(p.t);
}

/** A paragraph of app text where "Connect wallet" opens the wallet list. */
function richP(text) {
  const p = el("p");
  p.append(...rich(text).pieces.map((x) => pieceNode(x)));
  return p;
}

/**
 * Add a message. With `flow`, Yada's words fade in one after another (the
 * server sends the whole reply at once, this only paces how it appears);
 * the promise resolves when the last word is in.
 */
function say(role, text, flow = false) {
  if (role === "user") {
    msgs.append(el("div", "who you", "You"), el("div", "msg user", text));
    scroll();
    return Promise.resolve();
  }
  const who = el("div", "who");
  const img = el("img");
  img.src = "img/head.png";
  img.alt = "";
  who.append(img, "Yada");
  const m = el("div", "msg yada");
  msgs.append(who, m);
  const { pieces, plain } = rich(text);
  // Words flow in even with "reduce motion" on: it is a gentle fade, nothing moves across the screen.
  if (!flow) {
    m.append(...pieces.map((p) => pieceNode(p)));
    scroll();
    return Promise.resolve();
  }
  m.setAttribute("aria-label", plain);
  const words = pieces.filter((p) => p.kind !== "space").length;
  // About 1.2 s for a usual reply, never slower than 45 ms a word.
  const gap = Math.max(14, Math.min(45, 1200 / Math.max(1, words)));
  return new Promise((done) => {
    let i = 0;
    const next = () => {
      while (i < pieces.length && pieces[i].kind === "space") m.append(pieceNode(pieces[i++]));
      if (i >= pieces.length) {
        m.removeAttribute("aria-label");
        return done();
      }
      m.append(pieceNode(pieces[i++], "w"));
      scroll();
      setTimeout(next, gap);
    };
    next();
  });
}

/** The pools Yada listed, each with a Stake button that asks Yada to prepare it. */
function poolsCard(pools) {
  const card = el("div", "offer-a pools");
  card.append(el("h4", "", "Pick a pool"));
  for (const p of pools) {
    const name = p.ticker ?? p.poolId.slice(0, 14) + "…";
    const line = el("div", "pool");
    const info = el("div", "info");
    info.append(el("b", "", name), el("small", "", `${p.avgRosPct}% a year lately · ${Math.round(p.margin * 100)}% margin · ${p.saturationPct}% full`));
    const btn = el("button", "btn", "Stake");
    btn.onclick = () => {
      for (const b of card.querySelectorAll("button")) b.disabled = true;
      ask(`Stake with ${name} (${p.poolId})`, `Stake with ${name}`);
    };
    line.append(info, btn);
    card.append(line);
  }
  msgs.append(card);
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
function leg(label, amount, logo, unit, arrow, sub) {
  const l = el("div", "leg");
  if (arrow) l.append(el("span", "arrow", "↓"));
  const v = el("div", "v");
  const n = el("span", "", String(amount));
  if (sub) n.append(el("em", "", sub));
  v.append(n);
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
  const acct = document.getElementById("acct");
  const name = document.getElementById("acct-name");
  const subline = document.getElementById("acct-sub");
  const dot = document.querySelector(".acct i");
  dot.textContent = "";
  acct.classList.toggle("out", !wallet);
  acct.classList.toggle("warn", Boolean(wallet && me && me.stage !== "ready"));
  document.getElementById("acct-more").hidden = !wallet;
  acct.title = wallet ? "Your wallet" : "";
  if (!wallet) {
    name.textContent = "Connect wallet";
    subline.textContent = "Cardano preprod";
    delete subline.dataset.value;
    closeAcctMenu();
    return;
  }
  const ready = me?.stage === "ready" && me?.balances?.yadaWallet;
  if (ready) rollTo(subline, me.balances.yadaWallet.ada, " ADA");
  else {
    delete subline.dataset.value;
    subline.textContent = me ? "Set up needed" : "Connecting…";
  }
  const addr = me?.owner ?? "";
  name.textContent = addr ? `${addr.slice(0, 9)}…${addr.slice(-4)}` : wallet.name;
  if (wallet.icon) {
    const img = el("img");
    img.src = wallet.icon;
    img.alt = "";
    dot.append(img);
  }
}

function showConnected() {
  showAccount();
  updateBanner();
  connectBtn.textContent = "";
  connectBtn.classList.toggle("on", Boolean(wallet));
  connectBtn.classList.toggle("gone", Boolean(wallet));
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

/** Popular Cardano wallets, offered with an Install link when this browser lacks them. */
const SUGGESTED_WALLETS = [
  { name: "Lace", match: "lace", url: "https://www.lace.io", color: "linear-gradient(135deg, #7f5af0, #ff8a5c)" },
  { name: "Eternl", match: "eternl", url: "https://eternl.io", color: "linear-gradient(135deg, #1b3cff, #ff7a1a)" },
  { name: "Yoroi", match: "yoroi", url: "https://yoroi-wallet.com", color: "#1a44b7" },
  { name: "VESPR", match: "vespr", url: "https://vespr.xyz", color: "#3b1d6e" },
];

connectBtn.onclick = () => {
  if (wallet) return disconnect();
  picker.textContent = "";
  const list = installedWallets();
  const have = (m) => list.some((w) => w.key.toLowerCase().includes(m) || w.name.toLowerCase().includes(m));
  const missing = SUGGESTED_WALLETS.filter((s) => !have(s.match));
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
  if (missing.length) {
    picker.append(el("h5", "", list.length ? "More wallets" : "Get a Cardano wallet"));
    for (const s of missing) {
      const a = el("a", "get");
      a.href = s.url;
      a.target = "_blank";
      a.rel = "noopener";
      const badge = el("span", "badge", s.name[0]);
      badge.style.background = s.color;
      a.append(badge, el("span", "", s.name), el("small", "", "Install"));
      picker.append(a);
    }
    if (!list.length) picker.append(el("p", "", "Install one, switch it to the preprod test network, then reload this page."));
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
  document.body.classList.remove("menu-open");
  for (const b of document.querySelectorAll(".menu button")) b.classList.toggle("on", b.dataset.view === view);
}
for (const b of document.querySelectorAll(".menu button")) b.onclick = () => show(b.dataset.view);
// Cmd/Ctrl 1-5 switch pages; "/" jumps to the message box.
const views = ["chat", "wallet", "activity", "agents", "rules"];
document.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "");
  if ((e.metaKey || e.ctrlKey) && /^[1-5]$/.test(e.key)) {
    e.preventDefault();
    show(views[Number(e.key) - 1]);
  } else if (e.key === "/" && !typing) {
    e.preventDefault();
    show("chat");
  }
});

/** Count a number up or down to its new value, so a balance change is seen. */
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
function rollTo(node, value, suffix) {
  const from = Number(node.dataset.value ?? value);
  node.dataset.value = String(value);
  if (still || from === value) {
    node.textContent = `${value.toFixed(2)}${suffix}`;
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 600);
    const k = 1 - Math.pow(1 - t, 3);
    node.textContent = `${(from + (value - from) * k).toFixed(2)}${suffix}`;
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
// The account at the bottom of the sidebar is the wallet's one home.
const acctMenu = document.getElementById("acct-menu");
const ico = {
  add: '<path d="M12 5v14M5 12h14"/>',
  out: '<path d="M7 17 17 7M9 7h8v8"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  rules: '<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z"/>',
  bye: '<path d="M15 17l5-5-5-5M20 12H9M12 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7"/>',
};
function item(icon, label, act, cls = "") {
  const b = el("button", cls);
  b.setAttribute("role", "menuitem");
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ico[icon]}</svg>`;
  b.append(label);
  b.onclick = (e) => {
    e.stopPropagation();
    act(b);
  };
  return b;
}
function closeAcctMenu() {
  document.getElementById("acct-menu").hidden = true;
  document.getElementById("acct").setAttribute("aria-expanded", "false");
}
function openAcctMenu() {
  acctMenu.textContent = "";
  const yw = me?.balances?.yadaWallet;
  const ready = me?.stage === "ready" && yw;
  const head = el("div", "head");
  head.append(el("b", "", ready ? `${yw.ada.toFixed(2)} ADA` : "No Yada wallet yet"));
  head.append(el("small", "", ready ? "Yada wallet" : "Set it up to let Yada move money for you"));
  acctMenu.append(head);
  const go = (view) => () => {
    closeAcctMenu();
    show(view);
  };
  if (ready) {
    acctMenu.append(item("add", "Add money", go("wallet")), item("out", "Withdraw", go("wallet")));
  } else if (me) {
    acctMenu.append(item("add", "Set up Yada wallet", go("wallet")));
  }
  const addr = me?.owner;
  if (addr) {
    acctMenu.append(item("copy", "Copy address", async (b) => {
      try {
        await navigator.clipboard.writeText(addr);
        b.lastChild.textContent = "Copied ✓";
      } catch {
        b.lastChild.textContent = "Could not copy";
      }
      setTimeout(() => (b.lastChild.textContent = "Copy address"), 1400);
    }));
  }
  acctMenu.append(item("rules", "Rules", go("rules")), el("hr"));
  acctMenu.append(item("bye", "Disconnect", () => {
    closeAcctMenu();
    disconnect();
  }, "red"));
  acctMenu.hidden = false;
  document.getElementById("acct").setAttribute("aria-expanded", "true");
  acctMenu.querySelector("button")?.focus({ preventScroll: true });
}
document.getElementById("acct").onclick = (e) => {
  e.stopPropagation();
  if (!wallet) return connectBtn.click();
  picker.hidden = true;
  acctMenu.hidden ? openAcctMenu() : closeAcctMenu();
};
document.addEventListener("click", (e) => {
  if (!acctMenu.hidden && !acctMenu.contains(e.target)) closeAcctMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !acctMenu.hidden) {
    closeAcctMenu();
    document.getElementById("acct").focus();
  }
});
document.getElementById("menu").onclick = () => document.body.classList.toggle("menu-open");

// On wide screens the sidebar folds into a narrow strip of icons with small
// names under them, and opens again. The choice is kept in this browser.
const fold = document.getElementById("fold");
function setFold(folded) {
  document.documentElement.classList.toggle("folded", folded);
  const label = folded ? "Expand sidebar" : "Collapse sidebar";
  fold.setAttribute("aria-label", label);
  fold.title = label;
  fold.setAttribute("aria-expanded", String(!folded));
}
setFold(document.documentElement.classList.contains("folded"));
fold.onclick = () => {
  const folded = !document.documentElement.classList.contains("folded");
  // "settling" plays the button's short fade while it moves to its new spot.
  const root = document.documentElement;
  root.classList.add("settling");
  clearTimeout(fold.settle);
  fold.settle = setTimeout(() => root.classList.remove("settling"), 450);
  setFold(folded);
  closeAcctMenu();
  try { localStorage.setItem("yada.side", folded ? "folded" : "open"); } catch {}
};
document.getElementById("scrim").onclick = () => document.body.classList.remove("menu-open");

function renderRules(b) {
  rules.textContent = "";
  if (!b?.yadaWallet) {
    rules.append(richP(wallet ? "Set up your Yada wallet first. Its rules show up here." : "Connect your wallet to see your Yada wallet's rules."));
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

function renderSideBalance() {
  showAccount();
}

function renderVault() {
  renderAgents();
  vaultBody.textContent = "";
  const b = me?.balances;
  renderRules(wallet && me ? b : null);
  renderSideBalance(wallet && me ? b : null);
  if (!wallet || !me) {
    const go = el("button", "btn small full", "Connect wallet");
    go.onclick = (e) => {
      e.stopPropagation();
      document.body.classList.remove("menu-open");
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
  go.onclick = () => runSetup(me.stage === "wallet" ? 2 : 1);
  vaultBody.append(
    el("p", "", "It holds the ADA Yada swaps for you. Only you can sign, and its rules only ever pay you."),
    line("Your own wallet", `${b.owner.ada.toFixed(2)} ADA`),
    go,
    note,
  );
  go.style.marginTop = "10px";
}

/**
 * Setting up the Yada wallet takes two signatures and about two minutes, so
 * it runs in a window in the middle of the screen that shows both steps. It
 * can't be closed while a step is being signed or confirmed; on an error it
 * offers "Try again" and "Close" (setup then resumes with "Finish setup").
 */
function setupModal(first) {
  const back = el("div", "setup-back");
  const box = el("div", "setup");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", "setup-title");
  const title = el("h3", "", "Setting up your Yada wallet");
  title.id = "setup-title";
  const intro = el("p", "", "Two signatures in your wallet. Keep this page open; it takes about two minutes.");
  const list = el("ol", "steps");
  const steps = [
    ["Choose who can sign", "Records your wallet's key as the only signer."],
    ["Create the wallet", "With its rules: a limit per move, and money only ever goes back to you."],
  ].map(([t, sub], i) => {
    const li = el("li");
    li.append(el("span", "dot", String(i + 1)), el("div", "", ""));
    li.lastChild.append(el("b", "", t), el("small", "", sub));
    list.append(li);
    return li;
  });
  const status = el("div", "status");
  status.append(el("span", "spin"), el("span", "", "Preparing…"));
  const actions = el("div", "actions");
  box.append(title, intro, list, status, actions);
  back.append(box);
  document.body.append(back);
  const prevFocus = document.activeElement;
  const at = (n) =>
    steps.forEach((li, i) => {
      li.className = i + 1 < n ? "done" : i + 1 === n ? "now" : "";
      li.firstChild.textContent = i + 1 < n ? "✓" : String(i + 1);
    });
  at(first);
  const close = () => {
    back.remove();
    prevFocus?.focus?.({ preventScroll: true });
  };
  const button = (label, cls, act) => {
    const b = el("button", `btn small ${cls}`, label);
    b.onclick = act;
    actions.append(b);
    return b;
  };
  return {
    step: at,
    say(text) {
      status.className = "status";
      status.lastChild.textContent = text;
    },
    fail(text, retry) {
      status.className = "status bad";
      status.lastChild.textContent = text;
      actions.textContent = "";
      button("Close", "ghost", close);
      if (retry) button("Try again", "", () => (close(), retry())).focus();
    },
    done() {
      at(3);
      title.textContent = "Your Yada wallet is ready";
      intro.textContent = "Add some ADA to it, then ask Yada for a swap.";
      status.className = "status ok";
      status.lastChild.textContent = "Both steps are on the chain.";
      actions.textContent = "";
      button("Done", "", close).focus();
    },
  };
}

async function runSetup(first) {
  const m = setupModal(first);
  try {
    for (let i = 0; i < 2; i++) {
      m.say("Preparing…");
      const { step, tx } = await post("/api/me/setup", { wallet: wallet.ident });
      const n = step === "settings" ? 1 : 2;
      m.step(n);
      await signAndSend(tx, (t) => m.say(t));
      await refresh();
      if (me?.stage === "ready") break;
      m.step(n + 1);
    }
    if (me?.stage === "ready") {
      logActivity("Yada wallet set up");
      m.done();
    } else m.fail("Almost there: the network is still catching up. Try again in a minute.", () => runSetup(2));
  } catch (e) {
    m.fail(errorText(e), () => runSetup(me?.stage === "wallet" ? 2 : 1));
  }
}

// -------------------------------------------------------------------- chat

/** Offers being confirmed right now, in this page (their chat-history entries). */
const sending = new Set();
// A reload or a closed tab cuts the request off; that isn't a failed send.
let leaving = false;
for (const ev of ["beforeunload", "pagehide"]) addEventListener(ev, () => (leaving = true));

/**
 * An offer card. `saved` is its entry in the chat history: a confirmed offer
 * keeps its link there. Offers reopened from history can't be confirmed again
 * (the server forgets offers), so they show their outcome or "expired".
 */
function offerCard(p, saved, restored = false) {
  const card = el("div", "offer-a");
  if (p.kind === "swap") {
    const unit = p.symbol.replace(/^t/, "");
    card.classList.add("swap");
    const own = p.mode === "wallet";
    // USDM tracks the dollar, so its quote is also what the ADA is worth. Other tokens get no dollar hint.
    const usd = unit === "USDM" ? `≈ $${p.quote.toFixed(2)}` : "";
    const logo = unit === "USDM" ? "img/usdm.png" : unit === "MIN" ? "img/min.svg" : "img/ada.svg";
    card.append(
      leg(own ? "You give · from your Yada wallet" : "You give · from the shared test wallet", p.adaIn, "img/ada.svg", "ADA", false, usd),
      leg("You get · about", p.quote.toFixed(2), logo, unit, true, `at least ${p.minimum.toFixed(2)}`),
    );
  } else {
    card.append(
      el("h4", "", "Stake"),
      tok("pool", "img/head.png", "Pool", p.ticker ?? p.poolId.slice(0, 14) + "…", ""),
      el("hr"),
      p.mode === "wallet" ? row("Your ADA", "stays in your wallet") : row("The ADA", "stays in the shared test wallet"),
    );
    if (p.needsRegistration) card.append(row("One-time deposit", "2 ADA (refundable)"));
  }
  const own = p.mode === "wallet";
  const btn = el("button", "btn confirm", own ? "Confirm and sign" : "Confirm");
  if (own) btn.append(el("small", "", "in your wallet"));
  else btn.append(el("small", "", "from the shared test wallet"));
  const note = el("div", "status");
  card.append(btn, note);
  // While a confirm is in flight the note carries a spinner.
  const busy = (on) => note.classList.toggle("busy", on);
  const showDone = (link) => {
    busy(false);
    note.textContent = "Done ✓ ";
    note.append(txLinkEl(link));
  };
  if (restored) {
    btn.remove();
    if (saved?.done) showDone(saved.done);
    else if (saved && sending.has(saved)) {
      // Reopened while this offer is still being sent: follow it to the end.
      note.textContent = "Sending… this takes about a minute.";
      busy(true);
      const timer = setInterval(() => {
        if (saved.done) showDone(saved.done);
        else if (!sending.has(saved)) {
          busy(false);
          note.textContent = "This didn't go through. Ask again for a fresh offer.";
        } else return;
        clearInterval(timer);
      }, 1000);
    } else if (saved?.sending) {
      // The page was closed or reloaded while sending, so the answer was lost.
      note.textContent = "Sent while the page was closed. Check your balance in a minute to see it arrive.";
    } else note.textContent = "This offer has expired. Ask again for a fresh one.";
  }
  btn.onclick = async () => {
    btn.disabled = true;
    busy(true);
    if (saved) {
      sending.add(saved);
      saved.sending = Date.now();
      saveChats();
    }
    try {
      let sent;
      if (own) {
        if (!wallet) throw new Error("Connect your wallet first.");
        notBusy();
        note.textContent = "Preparing…";
        const { tx } = await post("/api/me/confirm", { wallet: wallet.ident, id: p.id });
        sent = await signAndSend(tx, (t) => (note.textContent = t));
        setTimeout(refresh, 3000);
      } else {
        note.textContent = "Sending… this takes about a minute.";
        sent = await post("/api/confirm", { id: p.id });
      }
      showDone(sent.link);
      if (saved) {
        saved.done = sent.link;
        delete saved.sending;
        sending.delete(saved);
        saveChats();
      }
      logActivity(p.kind === "swap" ? `Swapped ${p.adaIn} ADA → ${p.quote.toFixed(2)} ${p.symbol.replace(/^t/, "")}` : `Staking with ${p.ticker ?? "a pool"}`, sent.link);
      btn.remove();
    } catch (e) {
      if (leaving) return;
      busy(false);
      note.textContent = errorText(e);
      btn.disabled = false;
      if (saved) {
        delete saved.sending;
        sending.delete(saved);
        saveChats();
      }
    }
  };
  msgs.append(card);
  scroll();
}

// ----------------------------------------------------------- chat history

// Past chats live in this browser (localStorage), newest first. Each is
// { id, title, at, items: [{ t: "user" | "yada", text } | { t: "offer", p, done?, sending? }] }.
const CHATS = "yada.chats";
const chatList = document.getElementById("chats");
let chats = [];
try {
  chats = JSON.parse(localStorage.getItem(CHATS) ?? "[]");
  if (!Array.isArray(chats)) chats = [];
} catch {}
let chat = null; // the open chat, once its first message is sent

function saveChats() {
  chats = chats.slice(0, 30);
  try {
    localStorage.setItem(CHATS, JSON.stringify(chats));
  } catch {}
  renderChats();
}

function renderChats() {
  chatList.textContent = "";
  document.getElementById("recent").hidden = chats.length === 0;
  for (const c of chats) {
    const li = el("li");
    const open = el("button", "open", c.title);
    open.title = c.title;
    open.onclick = () => openChat(c.id);
    const del = el("button", "del", "×");
    del.setAttribute("aria-label", `Delete "${c.title}"`);
    del.onclick = () => {
      chats = chats.filter((x) => x.id !== c.id);
      if (chat?.id === c.id) newChat();
      saveChats();
    };
    li.classList.toggle("on", chat?.id === c.id);
    li.append(open, del);
    chatList.append(li);
  }
}

function openChat(id) {
  const c = chats.find((x) => x.id === id);
  if (!c) return;
  newChat();
  leaveOpening();
  chat = c;
  title.textContent = c.title;
  for (const it of c.items) {
    if (it.t === "user" || it.t === "yada") {
      say(it.t, it.text);
      history.push({ role: it.t === "user" ? "user" : "assistant", content: it.said ?? it.text });
    } else if (it.t === "offer") offerCard(it.p, it, true);
    else if (it.t === "pools") poolsCard(it.pools);
  }
  show("chat");
  renderChats();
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
  document.body.classList.remove("menu-open");
  chat = null;
  renderChats();
  title.textContent = "New chat";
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

const title = document.getElementById("title");
/** Send `text` to Yada; `shown` is what the chat shows instead (e.g. a pool's name without its long id). */
async function ask(text, shown = text) {
  if (history.length === 0) title.textContent = shown.length > 48 ? shown.slice(0, 47) + "…" : shown;
  leaveOpening();
  history.push({ role: "user", content: text });
  say("user", shown);
  if (!chat) {
    chat = { id: Date.now().toString(36), title: title.textContent, at: Date.now(), items: [] };
    chats.unshift(chat);
  }
  const mine = chat;
  mine.items.push(shown === text ? { t: "user", text } : { t: "user", text: shown, said: text });
  const typing = el("div", "typing");
  typing.setAttribute("aria-label", "Yada is thinking");
  typing.append(el("i"), el("i"), el("i"));
  msgs.append(typing);
  scroll();
  send.disabled = true;
  try {
    const data = await post("/api/chat", { messages: history, wallet: wallet?.ident });
    history.push({ role: "assistant", content: data.reply });
    typing.remove();
    await say("yada", data.reply, true);
    mine.items.push({ t: "yada", text: data.reply });
    for (const p of data.proposals ?? []) {
      const item = { t: "offer", p };
      mine.items.push(item);
      offerCard(p, item);
      await wait(120);
    }
    if (data.pools?.length) {
      mine.items.push({ t: "pools", pools: data.pools });
      poolsCard(data.pools);
    }
    mine.at = Date.now();
    chats = [mine, ...chats.filter((x) => x !== mine)];
    saveChats();
  } catch (e) {
    typing.remove();
    history.pop();
    mine.items.pop();
    if (mine.items.length === 0) {
      chats = chats.filter((x) => x !== mine);
      if (chat === mine) chat = null;
    }
    saveChats();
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
renderChats();

// ------------------------------------------------------------------ agents

// "Connect an agent": the person gives an AI agent a budget from their own
// wallet. The agent's key is made here, in this browser, and never sent to
// the server: only its public half is. The person's wallet signs one
// transaction that locks the budget in a Yada channel whose vouchers that key
// signs and whose rest always comes back to the person. The token shown once
// (key + channel) goes into the agent's config as YADA_AGENT_TOKEN.

const agentNew = document.getElementById("agent-new");
const agentList = document.getElementById("agent-list");
const hexOf = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const base64url = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const adaText = (lovelace) => `${(Number(lovelace) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })} ADA`;
const dayText = (ms) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
let agentsLoading = 0;

/** A fresh ed25519 key: its 32-byte seed and public key, hex. */
async function newAgentKey() {
  if (!crypto?.subtle) throw new Error("This page needs a secure (https) connection to make an agent key.");
  let pair;
  try {
    pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  } catch {
    throw new Error("This browser can't make an Ed25519 key. Try a recent Chrome, Firefox or Safari.");
  }
  const pub = hexOf(await crypto.subtle.exportKey("raw", pair.publicKey));
  // PKCS#8 for Ed25519 ends with the 32-byte seed.
  const seed = hexOf((await crypto.subtle.exportKey("pkcs8", pair.privateKey)).slice(-32));
  return { pub, seed };
}

function renderAgents() {
  agentNew.textContent = "";
  if (!wallet) {
    const go = el("button", "btn small full", "Connect wallet");
    go.onclick = (e) => {
      e.stopPropagation();
      connectBtn.click();
    };
    agentNew.append(el("p", "", "Connect your wallet (preprod test network) to give an agent a budget."), go);
    agentList.textContent = "";
    agentList.append(el("li", "none", "Connect your wallet to see your agents."));
    return;
  }
  const note = el("div", "note");
  const tell = (t) => (note.textContent = t);
  const amount = el("input");
  amount.type = "number";
  amount.min = "5";
  amount.step = "1";
  amount.value = "20";
  amount.setAttribute("aria-label", "Budget in ADA");
  const go = el("button", "btn small", "Connect an agent");
  const row = el("div", "move");
  row.append(amount, go);
  const out = el("div");
  go.onclick = async () => {
    const ada = Number(amount.value);
    if (!(ada >= 5)) return tell("The budget must be at least 5 ADA.");
    go.disabled = true;
    out.textContent = "";
    try {
      notBusy();
      tell("Making the agent's key in this browser…");
      const key = await newAgentKey();
      const open = await post("/api/me/agents/open", { wallet: wallet.ident, agentKey: key.pub, ada });
      tell("Check your wallet and sign…");
      const witness = await wallet.api.signTx(open.tx, true);
      tell("Sending…");
      const sent = await post("/api/me/submit", { tx: open.tx, witness });
      const token = "yada_agent_" + base64url(JSON.stringify({
        v: 1, k: key.seed, c: open.channel, y: open.yadaKeyHash, l: open.locked, e: open.expires, u: location.origin,
      }));
      showToken(out, token);
      tell(`Agent connected with ${ada} ADA ✓ It's ready once the network confirms it (about a minute).`);
      logActivity(`Connected an agent with ${ada} ADA`, sent.link);
      for (let i = 0; i < 30; i++) {
        await wait(6000);
        const r = await fetch(`/api/me/tx/${sent.txHash}`).then((r) => r.json()).catch(() => ({}));
        if (r.confirmed) break;
      }
      loadAgents();
    } catch (e) {
      tell(errorText(e));
    } finally {
      go.disabled = false;
    }
  };
  agentNew.append(
    el("h5", "", "Budget"),
    el("p", "", `The agent can spend up to this much (about $0.016 per data request and $0.80 per question, paid in ADA) for 30 days. Stop it any time; whatever it hasn't spent comes back to you.`),
    row,
    note,
    out,
  );
  loadAgents();
}

function showToken(box, token) {
  box.textContent = "";
  const t = el("code", "token", token);
  const copy = el("button", "btn small", "Copy token");
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(token);
      copy.textContent = "Copied ✓";
    } catch {
      copy.textContent = "Select and copy it";
    }
  };
  const mcp = el("code", "token", `claude mcp add yada -e YADA_AGENT_TOKEN=<the token> -- npx -y -p yada-agent yada-mcp`);
  box.append(
    el("h5", "", "Your agent's token"),
    el("p", "warn", "Shown only once: copy it now. Anyone with it can spend this agent's budget (never more), so keep it like a password."),
    t,
    copy,
    el("p", "", "Put it in your agent's config as YADA_AGENT_TOKEN, instead of a wallet. For Claude Code:"),
    mcp,
    el("p", "", "Or the CLI: YADA_AGENT_TOKEN=… npx -p yada-agent yada staking"),
  );
}

async function loadAgents() {
  if (!wallet) return;
  const mine = ++agentsLoading;
  let list;
  try {
    list = (await post("/api/me/agents", { wallet: wallet.ident })).agents;
  } catch (e) {
    if (mine !== agentsLoading) return;
    agentList.textContent = "";
    agentList.append(el("li", "none", errorText(e)));
    return;
  }
  if (mine !== agentsLoading) return;
  agentList.textContent = "";
  if (list.length === 0) agentList.append(el("li", "none", "No agents yet."));
  for (const a of list) {
    const li = el("li", "agent");
    const what = el("span", "what");
    const ended = a.state === "closed";
    what.append(
      el("b", "", `Agent ${a.channel.slice(0, 8)}…`),
      el("small", "", ended
        ? `Spent ${adaText(a.paid)} of ${adaText(a.locked)} · stopped, the rest came back to you`
        : `Spent ${adaText(a.paid)} of ${adaText(a.locked)} · ${adaText(a.left)} left · ends ${dayText(a.expires)}`),
    );
    li.append(what);
    if (a.closedTx) {
      const l = el("a", "", "View");
      l.href = `https://preprod.cardanoscan.io/transaction/${a.closedTx}`;
      l.target = "_blank";
      l.rel = "noopener";
      li.append(l);
    } else {
      const stop = el("button", "btn small ghost", "Stop");
      stop.onclick = () => stopAgent(a, stop);
      li.append(stop);
    }
    agentList.append(li);
  }
}

async function stopAgent(a, button) {
  button.disabled = true;
  button.textContent = "Sign in your wallet…";
  try {
    const message = `Stop my Yada agent ${a.channel}`;
    const signed = await wallet.api.signData(wallet.ident.change, hexOf(new TextEncoder().encode(message)));
    button.textContent = "Stopping…";
    const r = await post("/api/me/agents/stop", { wallet: wallet.ident, channel: a.channel, signed });
    logActivity(`Stopped an agent: ${adaText(r.left)} comes back to you`, r.closedTx ? `https://preprod.cardanoscan.io/transaction/${r.closedTx}` : undefined);
    loadAgents();
  } catch (e) {
    button.disabled = false;
    button.textContent = "Stop";
    alertBanner(errorText(e));
  }
}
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
  const shared = !wallet && server.demo; // no wallet: Yada uses the shared test wallet
  const demo = !alertText && (!server.ai || shared);
  banner.classList.toggle("demo", demo);
  if (demo && !server.ai) {
    banner.innerHTML =
      '<span class="tag">Demo</span>' +
      "<span><b>Simulated chat.</b> Yada answers with fixed replies, no AI here.</span>" +
      '<span class="real">Real transactions on preprod</span>' +
      (shared ? '<span class="shared">Please <button type="button" class="connect-link">connect your wallet</button>: you&rsquo;re using a <b>shared test wallet</b>.</span>' : "");
  } else if (demo) {
    banner.innerHTML =
      '<span class="tag">Test</span>' +
      '<span>Please <button type="button" class="connect-link">connect your wallet</button>: you&rsquo;re using a <b>shared test wallet</b>.</span>' +
      '<span class="real">Real transactions on preprod</span>';
  } else banner.textContent = alertText;
  for (const b of banner.querySelectorAll(".connect-link")) b.onclick = openConnect;
  banner.hidden = !alertText && !demo;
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
