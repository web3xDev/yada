// The app (/app): chat, wallet, activity and rules. public/app.js drives it
// (wallet connection, chat, confirmations); loaded by (chat)/layout.tsx.
export default function App() {
  return (
    <>
      <aside className="side" id="side">
        <div className="side-top">
          <a className="brand" href="/">
            <img src="img/head.png" alt="" />
            <span>Yada</span>
          </a>
          <button className="fold" id="fold" aria-label="Collapse sidebar" title="Collapse sidebar" aria-expanded="true">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M9 4v16" />
            </svg>
          </button>
        </div>
        <nav className="menu">
          <button data-view="chat" className="on">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 5h16v11H8l-4 4z" />
            </svg>
            <span>Chat</span>
            <small aria-hidden="true">Chat</small>
          </button>
          <button data-view="wallet">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="6" width="18" height="13" rx="3" />
              <path d="M16 12h2" />
            </svg>
            <span>Wallet</span>
            <small aria-hidden="true">Wallet</small>
          </button>
          <button data-view="activity">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="8" />
              <path d="M12 7v5l3 2" />
            </svg>
            <span>Activity</span>
            <small aria-hidden="true">Activity</small>
          </button>
          <button data-view="agents">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="5" y="8" width="14" height="11" rx="3" />
              <path d="M12 4v4M9 13h.01M15 13h.01" />
            </svg>
            <span>Agents</span>
            <small aria-hidden="true">Agents</small>
          </button>
          <button data-view="rules">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z" />
            </svg>
            <span>Rules</span>
            <small aria-hidden="true">Rules</small>
          </button>
        </nav>
        <div className="recent" id="recent" hidden>
          <h6>Recent chats</h6>
          <ul id="chats" />
        </div>
        <button className="acct" id="acct" aria-haspopup="menu" aria-expanded="false">
          <i />
          <span>
            <b id="acct-name">Connect wallet</b>
            <small id="acct-sub">Cardano preprod</small>
          </span>
          <svg className="plug" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="6" width="18" height="13" rx="3" />
            <path d="M16 12h2" />
          </svg>
          <em className="more" id="acct-more" hidden aria-hidden="true">
            {"\u22EF"}
          </em>
        </button>
      </aside>
      <div className="acct-menu" id="acct-menu" role="menu" hidden />
      <div className="scrim" id="scrim" />
      <header className="nav">
        <div className="wrap">
          <button id="menu" aria-label="Menu">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
          <a className="brand" href="/">
            <img src="img/head.png" alt="" />
            Yada
          </a>
          <span className="net" id="net">
            Cardano preprod &middot; test ADA
          </span>
          <button className="btn small" id="connect">
            Connect wallet
          </button>
        </div>
      </header>
      <div className="picker" id="picker" hidden />
      <div className="bar" id="bar">
        <span id="title">New chat</span>
        <span className="r">
          <button className="newchat" id="newchat">
            + New chat
          </button>
        </span>
      </div>
      <div className="top">
        <div className="banner" id="banner" hidden />
      </div>

      <div id="log">
        <div className="wrap" id="msgs">
          <div className="hello">
            <img className="mascot" src="img/hello.jpg" alt="" />
            <h1>What would you like to do on Cardano?</h1>
            <div id="slot" />
            <div className="chips">
              <button className="chip">Swap 10 ADA to USDM</button>
              <button className="chip">Swap 10 ADA to MIN</button>
              <button className="chip">Find me the best place to stake</button>
              <button className="chip">What&apos;s my balance?</button>
            </div>
            <p className="fine">
              Yada asks before every move. By chatting, you agree to our <a href="/terms">Terms</a> and{" "}
              <a href="/privacy">Privacy Policy</a>.
            </p>
          </div>
        </div>
      </div>

      <section className="page" id="page-wallet">
        <div className="in">
          <h2>Your Yada wallet</h2>
          <p className="lead">
            It holds the ADA Yada swaps for you. Only you can sign, and its rules only ever pay you.
          </p>
          <div className="card" id="vault" />
        </div>
      </section>
      <section className="page" id="page-activity">
        <div className="in">
          <h2>Activity</h2>
          <p className="lead">Every move you confirmed, newest first.</p>
          <div className="card">
            <ul id="activity" />
          </div>
        </div>
      </section>
      <section className="page" id="page-agents">
        <div className="in">
          <h2>Connect an agent</h2>
          <p className="lead">
            Give an AI agent (Claude, a script, any MCP client) a budget to pay for Yada&apos;s data, without giving it
            your wallet. It can spend only up to the budget; what it doesn&apos;t spend comes back to you.
          </p>
          <div className="card" id="agent-new" />
          <div className="card">
            <h5>Your agents</h5>
            <ul id="agent-list" />
          </div>
        </div>
      </section>
      <section className="page" id="page-rules">
        <div className="in">
          <h2>Your wallet&apos;s rules</h2>
          <p className="lead">Yada can only move money inside these rules. The blockchain checks them on every move.</p>
          <div className="card" id="rules" />
        </div>
      </section>

      <form id="form" autoComplete="off">
        <div className="wrap">
          <input id="input" placeholder="Message Yada…" maxLength={600} />
          <button className="btn" id="send" aria-label="Send">
            &uarr;
          </button>
        </div>
      </form>
    </>
  );
}
