import Script from "next/script";

// The landing page (/). Its look lives in public/landing.css and public/home.css,
// its small animations in public/home.js.
export default function Home() {
  return (
    <>
      <header className="nav">
        <div className="wrap">
          <a className="brand" href="/">
            <img src="img/head-sm.webp" alt="" width="68" height="60" />
            Yada
          </a>
          <nav>
            <a href="#how">How it works</a>
            <a href="#safe">Safety</a>
            <a href="#agents">For agents</a>
            <a href="#pricing">Pricing</a>
          </nav>
          <a className="btn small" href="/app">
            Open app
          </a>
          <button className="nav-toggle" id="nav-toggle" aria-label="Menu" aria-expanded="false" aria-controls="nav-drop">
            <span />
            <span />
          </button>
        </div>
      </header>
      {/* The phone menu: a card that drops under the nav (public/home.js opens it). */}
      <div className="nav-scrim" id="nav-scrim" hidden />
      <nav className="nav-drop" id="nav-drop" aria-label="Menu" hidden>
        <a href="#how">
          <i>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 5h16v11H8l-4 4z" />
            </svg>
          </i>
          How it works
        </a>
        <a href="#safe">
          <i>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z" />
            </svg>
          </i>
          Safety
        </a>
        <a href="#agents">
          <i>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="5" y="8" width="14" height="11" rx="3" />
              <path d="M12 4v4M9 13h.01M15 13h.01" />
            </svg>
          </i>
          For agents
        </a>
        <a href="#pricing">
          <i>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 12V4h8l10 10-8 8z" />
              <circle cx="7.5" cy="8.5" r="1.2" />
            </svg>
          </i>
          Pricing
        </a>
      </nav>

      <main>
        <section className="hero">
          <div className="wrap">
            <div>
              <h1>
                Say it. <span>Yada does it.</span>
              </h1>
              <p className="lead">
                Tell Yada what you want.
                <br />
                Yada makes it happen{" "}
                <span className="nowrap">
                  on <img className="cdn-mark" src="img/cardano-wordmark.svg" alt="Cardano" width="145" height="29" />.
                </span>
              </p>
              <div className="cta">
                <a className="btn" href="/app">
                  Say hi to Yada <span className="arr">&rarr;</span>
                </a>
                <a className="btn ghost" href="#how">
                  See how it works
                </a>
              </div>
            </div>
            <div className="stage">
              <div className="say" id="say">
                <span className="shadow" />
                <span className="glass" />
                <svg className="shape" aria-hidden="true">
                  <path fill="none" stroke="rgba(255,255,255,.95)" strokeWidth={1} />
                </svg>
                <span className="txt">Hi! I&apos;m Yada, your friendly Cardano agent.</span>
              </div>
              <img
                className="mascot"
                src="img/wave.webp"
                alt="Yada, a fluffy blue baby alien"
                width="840"
                height="840"
                fetchPriority="high"
              />
            </div>
          </div>
          <div className="clouds" aria-hidden="true">
            <div className="cloud" style={{ width: 400, height: 110, left: "-80px", bottom: "0" }} />
            <div className="cloud" style={{ width: 340, height: 90, left: "22%", bottom: "-30px" }} />
            <div className="cloud" style={{ width: 300, height: 80, right: "18%", bottom: "-20px" }} />
            <div className="cloud" style={{ width: 400, height: 110, right: "-90px", bottom: 5 }} />
          </div>
        </section>

        <section id="how">
          <div className="wrap">
            <div className="section-head">
              <span className="eyebrow">How it works</span>
              <h2>One chat for all of Cardano.</h2>
              <p>No dashboards, no jargon. Just tell Yada what you need.</p>
            </div>
            <div className="features">
              <div className="feature blue">
                <h3>Swap</h3>
                <p>
                  Say &quot;Swap 10 ADA to USDM.&quot; Yada finds a fair price, shows you the offer, and you tap
                  Confirm.
                </p>
                <div className="art">
                  <img src="img/swap.webp" alt="" width="960" height="720" loading="lazy" decoding="async" />
                </div>
              </div>
              <div className="feature pink">
                <h3>Stake</h3>
                <p>
                  Say &quot;Stake my ADA.&quot; Yada sets it up in one tap. Staking keeps your ADA in your own wallet,
                  and you can stop any time.
                </p>
                <div className="art">
                  <img src="img/stake.webp" alt="" width="960" height="720" loading="lazy" decoding="async" />
                </div>
              </div>
              <div className="feature mint">
                <h3>Find yields</h3>
                <p>
                  Ask &quot;Where do I earn the most?&quot; Yada compares what each pool really paid lately. Facts, not
                  advice.
                </p>
                <div className="art">
                  <img src="img/find.webp" alt="" width="960" height="720" loading="lazy" decoding="async" />
                </div>
              </div>
            </div>
            <p className="features-more">
              <span className="dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              And more on the way
            </p>
          </div>
        </section>

        <section id="safe">
          <div className="wrap">
            <div className="zig">
              <div className="zig-text">
                <span className="eyebrow">Safe by design</span>
                <h2>Easy, and safe.</h2>
                <p>You approve every move. Built-in rules make sure your money only ever goes to you.</p>
                <div className="points">
                  <div>
                    <h3>You stay in control</h3>
                    <p>Every transaction needs your approval.</p>
                  </div>
                  <div>
                    <h3>Your funds stay protected</h3>
                    <p>Smart wallet rules only let money go back to you, or into a fair-price swap that pays you.</p>
                  </div>
                  <div>
                    <h3>Fees stay predictable</h3>
                    <p>No swap fees today. Any future fee is capped at 0.3% on-chain.</p>
                  </div>
                </div>
                <a className="spec" href="https://github.com/web3xDev/yada/blob/master/spec/yada-guard.md">
                  Read the smart wallet rules <span className="arr">&rarr;</span>
                </a>
              </div>
              <div className="panel" data-chat>
                <div className="who you">You</div>
                <div className="msg user">Swap 10 ADA to USDM</div>
                <div className="who">
                  <img src="img/head-sm.webp" alt="" width="68" height="60" loading="lazy" decoding="async" />
                  Yada
                </div>
                <div className="msg yada">Here&apos;s the offer. Tap Confirm if it looks right.</div>
                <div className="offer-a">
                  <div className="tok">
                    <span className="coin ada">
                      <img src="img/ada.svg" alt="Cardano" />
                    </span>
                    <div>
                      <small>You pay</small>
                      <b>
                        10 <span>ADA</span>
                      </b>
                    </div>
                  </div>
                  <div className="tok">
                    <span className="coin usdm">
                      <img src="img/usdm.png" alt="USDM" />
                    </span>
                    <div>
                      <small>You get about</small>
                      <b>
                        6.21 <span>USDM</span>
                      </b>
                    </div>
                  </div>
                  <hr />
                  <div className="row">
                    <span>At least</span>
                    <b>6.15 USDM</b>
                  </div>
                </div>
                <a className="btn confirm" href="/app">
                  Confirm
                </a>
              </div>
            </div>
          </div>
        </section>

        <section id="agents" className="dark">
          <div className="wrap agent-grid">
            <div>
              <div
                className="agent-art"
                role="img"
                aria-label="A robot agent pays Yada a coin at a counter, and Yada hands it a data card"
              >
                <img src="img/agents-1.webp" alt="" width="660" height="550" loading="lazy" decoding="async" />
                <img className="f2" src="img/agents-2.webp" alt="" width="660" height="550" loading="lazy" decoding="async" />
                <img className="f3" src="img/agents-3.webp" alt="" width="660" height="550" loading="lazy" decoding="async" />
                <img className="f4" src="img/agents-4.webp" alt="" width="660" height="550" loading="lazy" decoding="async" />
              </div>
              <span className="pill">Pay-as-you-go on Cardano</span>
              <h2 style={{ fontSize: "clamp(28px,3.2vw,38px)", margin: "12px 0 10px" }}>Built for agents, too.</h2>
              <p style={{ fontSize: 16, margin: "0" }}>
                AI agents call Yada in one line and pay about 1.6 cents per request, 80 cents per AI question, in ADA.
              </p>
            </div>
            <div className="kit">
              <div className="tabs" role="tablist" aria-label="Ways to add Yada">
                <button type="button" role="tab" aria-selected="true" data-tab="prompt">
                  Prompt
                </button>
                <button type="button" role="tab" aria-selected="false" data-tab="mcp">
                  MCP
                </button>
                <button type="button" role="tab" aria-selected="false" data-tab="cli">
                  CLI
                </button>
                <button type="button" role="tab" aria-selected="false" data-tab="sdk">
                  SDK
                </button>
              </div>
              {/* Code samples keep their line breaks (.code is white-space: pre). */}
              <div className="code-box">
                {/* Copies the open tab's command, without the "#" comment lines (public/home.js). */}
                <button type="button" className="copy" aria-label="Copy command">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path d="M5 15V6a2 2 0 0 1 2-2h9" />
                  </svg>
                  <span>Copy</span>
                </button>
                <div className="code" role="tabpanel" data-panel="prompt">
                  <span className="c"># paste this to your AI agent</span>
                  {"\n"}
                  Read <span className="s">https://heyyada.xyz/llms.txt</span> and follow it to use Yada.
                </div>
                <div className="code" role="tabpanel" data-panel="mcp" hidden>
                  <span className="c"># get a token in the app, under Agents</span>
                  {"\n"}
                  <span className="k">claude</span> mcp add yada \{"\n"}
                  {"  "}-e YADA_AGENT_TOKEN=<span className="s">yada_agent_...</span> \{"\n"}
                  {"  "}-- npx -y -p yada-agent yada-mcp
                </div>
                <div className="code" role="tabpanel" data-panel="cli" hidden>
                  <span className="c"># 1. install</span>
                  {"\n"}
                  <span className="k">npm</span> install -g yada-agent{"\n"}
                  <span className="c"># 2. add your token (app, Agents page)</span>
                  {"\n"}
                  <span className="k">export</span> YADA_AGENT_TOKEN=<span className="s">yada_agent_...</span>
                  {"\n"}
                  <span className="c"># 3. ask Yada</span>
                  {"\n"}
                  <span className="k">yada</span> staking 3{"\n"}
                  <span className="k">yada</span> ask <span className="s">&quot;Which pool is best?&quot;</span>
                </div>
                <div className="code" role="tabpanel" data-panel="sdk" hidden>
                  <span className="c">{"// first run: npm install yada-agent"}</span>
                  {"\n"}
                  <span className="c">{"// and set YADA_AGENT_TOKEN"}</span>
                  {"\n"}
                  <span className="k">import</span> {"{ Yada }"} <span className="k">from</span>{" "}
                  <span className="s">&quot;yada-agent&quot;</span>
                  {"\n"}
                  <span className="k">const</span> {"{ data }"} = <span className="k">await</span>{" "}
                  <span className="k">new</span> Yada().staking(3)
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="pricing">
          <div className="wrap">
            <div className="section-head">
              <span className="eyebrow">Pricing</span>
              <h2>Free to start.</h2>
              <p>Simple pricing for people and agents.</p>
            </div>
            <div className="plans">
              <div className="plan">
                <h3>For people</h3>
                <p className="big">$0</p>
                <p className="sub">Free to start. No sign-up, no swap fee.</p>
                <a className="plan-btn" href="/app">
                  Open the app
                </a>
                <ul>
                  <li>
                    <Tick />
                    Chat, swap and stake
                  </li>
                  <li>
                    <Tick />
                    Finding the best yields
                  </li>
                  <li>
                    <Tick />
                    Your wallet&rsquo;s limits live on-chain
                  </li>
                  <li>
                    <Tick />
                    Daily free limits
                  </li>
                </ul>
              </div>
              <div className="plan">
                <h3>
                  Pro <span className="soon">coming soon</span>
                </h3>
                <p className="big">
                  $10 <small>/ month</small>
                </p>
                <p className="sub">Paid in ADA or USDM.</p>
                <span className="plan-btn off" aria-disabled="true">
                  Coming soon
                </span>
                <ul>
                  <li>
                    <Tick />
                    Everything in Free
                  </li>
                  <li>
                    <Tick />
                    Higher daily limits
                  </li>
                  <li>
                    <Tick />
                    Automatic swaps on a schedule
                  </li>
                  <li>
                    <Tick />
                    Alerts when a better pool appears
                  </li>
                </ul>
              </div>
              <div className="plan hot">
                <h3>For agents</h3>
                <p className="big">
                  $0.016 <small>/ request</small>
                </p>
                <p className="sub">$0.80 per AI question, paid in ADA at the live rate.</p>
                <a className="plan-btn" href="#agents">
                  See the agent kit
                </a>
                <ul>
                  <li>
                    <Tick />
                    Paid through a payment channel on Cardano
                  </li>
                  <li>
                    <Tick />
                    No sign-up, no API keys
                  </li>
                  <li>
                    <Tick />
                    Staking data and swap quotes
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section className="closing white">
          <div className="wrap">
            <img src="img/rest.webp" alt="Yada relaxing on a cloud" width="960" height="720" loading="lazy" decoding="async" />
            <h2>Cardano, as easy as a chat.</h2>
            <p style={{ color: "var(--muted)", fontSize: 18 }}>
              Swap, stake and earn in plain words. Try it free on testnet.
            </p>
            <a className="btn" href="/app">
              Open the app <span className="arr">&rarr;</span>
            </a>
            <div className="stores">
              <figure className="badge">
                <div className="store">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.040 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
                  </svg>
                  <span>
                    Coming soon<b>App Store</b>
                  </span>
                </div>
              </figure>
              <figure className="badge">
                <div className="store">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M22.018 13.298l-3.919 2.218-3.515-3.493 3.543-3.521 3.891 2.202a1.49 1.49 0 0 1 0 2.594zM1.337.924a1.486 1.486 0 0 0-.112.568v21.017c0 .217.045.419.124.6l11.155-11.087L1.337.924zm12.207 10.065l3.258-3.238L3.45.195a1.466 1.466 0 0 0-.946-.179l11.04 10.973zm0 2.067l-11 10.933c.298.036.612-.016.906-.183l13.324-7.54-3.23-3.21z" />
                  </svg>
                  <span>
                    Coming soon<b>Google Play</b>
                  </span>
                </div>
              </figure>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap">
          <div className="foot-grid">
            <div className="foot-brand">
              <a className="brand" href="/">
                <img src="img/head-sm.webp" alt="" width="68" height="60" loading="lazy" decoding="async" />
                Yada
              </a>
              <p className="foot-tagline">Your friendly AI agent for Cardano.</p>
            </div>
            <div>
              <h4>Product</h4>
              <a href="/app">Open app</a>
              <a href="#how">How it works</a>
              <a href="#pricing">Pricing</a>
            </div>
            <div>
              <h4>Developers</h4>
              <a href="/api/agent">Agent API</a>
              <a href="https://github.com/web3xDev/yada">GitHub</a>
              <a href="https://github.com/web3xDev/yada/blob/master/spec/yada-guard.md">Smart contract spec</a>
            </div>
            <div>
              <h4>Community</h4>
              <a href="https://github.com/web3xDev/yada/issues">Feedback</a>
            </div>
            <div>
              <h4>Legal</h4>
              <a href="/privacy">Privacy</a>
              <a href="/terms">Terms</a>
              <a href="/risk">Risk disclosure</a>
            </div>
          </div>
          <div className="foot-note">
            <span>&copy; 2026 Yada &middot; Built on Cardano</span>
            <span>Demo runs on the preprod test network</span>
          </div>
          <p className="disclaimer">
            <b>Disclaimer:</b> Testnet demo. Not financial advice. AI can make mistakes. <a href="/risk">Read the risk disclosure</a>
          </p>
        </div>
        <div className="wordmark" aria-hidden="true">
          Yada
        </div>
        <div className="clouds" aria-hidden="true">
          <div className="cloud" style={{ width: 460, height: 120, left: "-90px", bottom: "-20px" }} />
          <div className="cloud" style={{ width: 380, height: 100, left: "30%", bottom: "-40px" }} />
          <div className="cloud" style={{ width: 460, height: 120, right: "-90px", bottom: "-20px" }} />
        </div>
      </footer>
      <Script src="/home.js" strategy="afterInteractive" />
    </>
  );
}

/** The round check mark in front of each plan feature. */
function Tick() {
  return (
    <svg className="tick" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="10" />
      <path d="M6 10.5l2.5 2.5L14 7.5" />
    </svg>
  );
}
