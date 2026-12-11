const msgs = document.getElementById("msgs");
const log = document.getElementById("log");
const form = document.getElementById("form");
const input = document.getElementById("input");
const send = document.getElementById("send");
const history = [];

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const scroll = () => (log.scrollTop = log.scrollHeight);

function say(role, text) {
  if (role === "user") {
    msgs.append(el("div", "msg user", text));
  } else {
    const row = el("div", "who");
    const img = el("img");
    img.src = "img/yada-small.png";
    img.alt = "";
    row.append(img, el("div", "msg yada", text));
    msgs.append(row);
  }
  scroll();
}

function row(label, value) {
  const r = el("div", "row");
  r.append(el("span", "", label), el("b", "", value));
  return r;
}

function offerCard(p) {
  const card = el("div", "offer");
  if (p.kind === "swap") {
    card.append(
      el("h4", "", "Swap"),
      row("You pay", `${p.adaIn} ADA`),
      row("You get about", `${p.quote.toFixed(2)} ${p.symbol}`),
      row("At least", `${p.minimum.toFixed(2)} ${p.symbol}`),
      row("Yada fee", `${p.feeAda} ADA`),
    );
  } else {
    card.append(
      el("h4", "", "Stake"),
      row("Pool", p.ticker ?? p.poolId.slice(0, 16) + "…"),
      row("Your ADA", "stays in your wallet"),
    );
    if (p.needsRegistration) card.append(row("One-time deposit", "2 ADA (refundable)"));
  }
  const actions = el("div", "actions");
  const btn = el("button", "btn small", "Confirm");
  const note = el("span");
  actions.append(btn, note);
  card.append(actions);
  btn.onclick = async () => {
    btn.disabled = true;
    note.textContent = "Sending… this takes about a minute.";
    try {
      const res = await fetch("/api/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: p.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed");
      note.textContent = "Done ✓ ";
      const a = el("a", "", "View on Cardanoscan");
      a.href = data.link;
      a.target = "_blank";
      a.rel = "noopener";
      note.append(a);
      btn.remove();
    } catch (e) {
      note.textContent = e.message;
      btn.disabled = false;
    }
  };
  msgs.append(card);
  scroll();
}

async function ask(text) {
  document.querySelector(".hello")?.remove();
  history.push({ role: "user", content: text });
  say("user", text);
  const typing = el("div", "typing", "Yada is thinking…");
  msgs.append(typing);
  scroll();
  send.disabled = true;
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: history }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Something went wrong");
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
for (const chip of document.querySelectorAll(".chip")) chip.onclick = () => ask(chip.textContent);

fetch("/api/status")
  .then((r) => r.json())
  .then((s) => {
    const b = document.getElementById("banner");
    if (!s.wallet) {
      b.textContent = "This server has no Yada wallet configured, so Yada can only chat.";
      b.hidden = false;
    } else if (!s.ai) {
      b.textContent = "Simple mode: no AI key on this server, so Yada understands only basic requests.";
      b.hidden = false;
    }
  })
  .catch(() => {});
input.focus();
