/* Frontend for HA only. Account identity and EVE credentials stay on the server. */
const terminal = new Set(["completed", "failed", "cancelled"]);
const paused = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const requestId = () => globalThis.crypto?.randomUUID?.() ??
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, "0")).join("");

function addText(host, input) {
  // Text is untrusted. Only explicit HTTP(S) links become anchors.
  const text = String(input ?? "");
  const links = /\[([^\]\n]+)\]\((https?:\/\/[^\s<>()]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;!?])/g;
  let end = 0;
  for (const match of text.matchAll(links)) {
    host.append(document.createTextNode(text.slice(end, match.index)));
    const link = document.createElement("a");
    link.href = match[2] || match[3];
    link.textContent = match[1] || link.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    host.append(link);
    end = match.index + match[0].length;
  }
  host.append(document.createTextNode(text.slice(end)));
}

class EveChatPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({mode: "open"});
    this.shadowRoot.innerHTML = `
      <style>
        :host { display:block; min-height:100%; color:var(--primary-text-color,#eee); }
        main { box-sizing:border-box; display:grid; grid-template-rows:auto minmax(12rem,1fr) auto; gap:.75rem;
          max-width:52rem; height:100dvh; margin:auto; padding:.75rem .85rem calc(.75rem + env(safe-area-inset-bottom)); }
        header, .actions { display:flex; gap:.55rem; align-items:center; flex-wrap:wrap; }
        h1 { margin:.12rem .4rem; font-size:1.55rem; }
        select { flex:1; min-width:7rem; }
        select, textarea, button { font:inherit; color:inherit; background:var(--card-background-color,#17242c);
          border:1px solid var(--divider-color,#567); border-radius:.55rem; padding:.55rem; }
        button { cursor:pointer; min-height:2.55rem; }
        button:disabled { cursor:default; opacity:.5; }
        textarea { box-sizing:border-box; width:100%; resize:vertical; min-height:3.4rem; }
        #messages { overflow:auto; display:flex; flex-direction:column; gap:.6rem; padding:.3rem; }
        article { border-radius:.65rem; background:var(--card-background-color,#17242c); padding:.65rem .8rem;
          white-space:pre-wrap; overflow-wrap:anywhere; }
        article.user { margin-left:12%; border:1px solid var(--divider-color,#567); }
        article.assistant { margin-right:12%; }
        article strong { display:block; opacity:.8; font-size:.86rem; padding-bottom:.3rem; }
        a { color:var(--primary-color,#64ccee); }
        #status { margin:.2rem 0 .4rem; min-height:1.25em; color:var(--secondary-text-color,#aaccd0); }
        #status[data-waiting] { color:var(--warning-color,#ffd895); font-weight:600; }
        [hidden] { display:none !important; }
      </style>
      <main>
        <header><ha-menu-button></ha-menu-button><h1>EVE</h1>
          <select id="chats" aria-label="Meine EVE-Unterhaltungen"></select>
          <button type="button" id="new">Neuer Chat</button>
        </header>
        <section id="messages" role="log" aria-label="Unterhaltung"></section>
        <form>
          <p id="status" role="status" aria-live="polite"></p>
          <label><textarea id="draft" rows="2" placeholder="Frag EVE …" aria-label="Nachricht an EVE"></textarea></label>
          <div class="actions">
            <button type="submit" id="send">Senden</button>
            <button type="button" id="direct" hidden>Jetzt senden</button>
            <button type="button" id="cancel" hidden>Abbrechen</button>
          </div>
        </form>
      </main>`;
    this.$ = (id) => this.shadowRoot.getElementById(id);
    this._drafts = new Map();
    this._optimistic = [];
    this._generation = 0;
    this.$("new").onclick = () => this.newChat();
    this.$("chats").onchange = () => this.openChat(this.$("chats").value);
    this.shadowRoot.querySelector("form").onsubmit = (ev) => { ev.preventDefault(); this.send(false); };
    this.$("direct").onclick = () => this.send(true);
    this.$("cancel").onclick = () => this.cancel();
    this.$("draft").oninput = () => this.controls();
  }

  set hass(value) {
    const next = value?.user?.id;
    if (this._user && next && next !== this._user) {
      this._generation++;
      this._chat = this._turn = this._receipt = null;
      this._drafts.clear();
      this._optimistic = [];
      this._messages = [];
      this.$("draft").value = "";
      this.render();
      this._started = false;
    }
    this._user = next;
    this._hass = value;
    this.shadowRoot.querySelector("ha-menu-button").hass = value;
    this.activate();
  }
  set panel(value) { this._entry = value?.config?.entry_id; this.activate(); }
  set narrow(value) { this.shadowRoot.querySelector("ha-menu-button").narrow = value; }
  connectedCallback() { this.activate(); }
  disconnectedCallback() { this._generation++; this._started = false; }

  activate() {
    if (this.isConnected && this._entry && this._hass && !this._started) {
      this._started = true;
      this.initialize();
    }
  }

  async api(action, fields = {}) {
    const user = this._user, entry = this._entry;
    const result = await this._hass.callApi("POST", "eve_agent/chat", {entry_id:entry, action, ...fields});
    if (user !== this._user || entry !== this._entry) throw new Error("HA-Konto gewechselt.");
    return result;
  }

  say(value, waiting = false) {
    const field = this.$("status");
    field.textContent = value;
    field.toggleAttribute("data-waiting", waiting);
  }

  async loadList() {
    const result = await this.api("list");
    this.$("chats").replaceChildren(new Option("Unterhaltung auswählen", ""), ...result.conversations.map(
      (chat) => new Option(chat.title, chat.id)
    ));
    this.$("chats").value = this._chat || "";
    return result;
  }

  async initialize() {
    try {
      const result = await this.loadList();
      const last = result.conversations.find(chat => chat.id === this._chat);
      if (last || result.conversations[0]) await this.openChat((last || result.conversations[0]).id);
      else this.say(result.busy ? "EVE arbeitet bereits." : "Bereit für einen neuen Chat.");
    } catch { this.say("EVE ist über Home Assistant gerade nicht erreichbar."); }
    this.controls();
  }

  controls() {
    const running = this._turn?.status === "running";
    const text = this.$("draft").value.trim();
    this.$("send").disabled = !!this._sending || !text;
    this.$("send").textContent = this._turn ? "Vormerken" : "Senden";
    this.$("direct").hidden = !running;
    this.$("direct").disabled = !!this._sending || !text;
    this.$("cancel").hidden = !this._turn?.cancellable;
    this.$("cancel").disabled = !!this._cancelling;
    this.$("new").disabled = this.$("chats").disabled = !!this._sending;
  }

  render() {
    const host = this.$("messages");
    const nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 100;
    const displayed = [...(this._messages || [])];
    for (const item of this._optimistic || []) {
      if (item.chat === this._chat && !displayed.some(old => old.turn_id === item.turn && old.role === "user" && old.content === item.content))
        displayed.push({role:"user", content:item.content, turn_id:item.turn, queued:item.queued});
    }
    const turn = this._turn;
    if (turn?.input && !displayed.some(old => old.turn_id === turn.turn_id && old.role === "user"))
      displayed.push({role:"user", content:turn.input, queued:turn.status === "queued"});
    if (turn?.answer && !displayed.some(old => old.turn_id === turn.turn_id && old.role === "assistant"))
      displayed.push({role:"assistant", content:turn.answer});
    host.replaceChildren(...displayed.map(row => {
      const line = document.createElement("article");
      line.className = row.role;
      const label = document.createElement("strong");
      label.textContent = row.role === "user" ? (row.queued ? "Du · Vorgemerkt" : "Du") : "EVE";
      line.append(label);
      addText(line, row.content);
      return line;
    }));
    if (nearBottom) host.scrollTop = host.scrollHeight;
  }

  async openChat(id, {keepDraft = true} = {}) {
    const generation = ++this._generation;
    if (keepDraft && this._chat && this._chat !== id) this._drafts.set(this._chat, this.$("draft").value);
    if (this._chat !== id) this.$("draft").value = this._drafts.get(id) || "";
    this._chat = id;
    this._turn = null;
    this._messages = [];
    this._watched = null;
    this.$("chats").value = id;
    this.render();
    this.controls();
    if (!id) { this.say("Bereit für einen neuen Chat."); return; }
    try {
      const data = await this.api("read", {conversation_id:id});
      if (generation !== this._generation) return;
      this._messages = data.messages;
      this._turn = data.turn;
      this.render();
      this.controls();
      if (this._turn) this.watch(this._turn, generation);
      else this.say(data.busy ? "EVE arbeitet bereits." : "Bereit.");
    } catch {
      if (generation === this._generation) this.say("Die Unterhaltung konnte nicht geladen werden.");
    }
  }

  async newChat() {
    if (this._sending) return;
    this._sending = true;
    this.controls();
    try {
      const result = await this.api("create");
      await this.loadList();
      await this.openChat(result.conversation.id);
      this.$("draft").focus();
    } catch { this.say("Der neue Chat konnte nicht angelegt werden."); }
    finally { this._sending = false; this.controls(); }
  }

  async send(direct) {
    const text = this.$("draft").value.trim();
    if (!text || this._sending) return;
    this._sending = true;
    this.controls();
    try {
      if (!this._chat) {
        const created = await this.api("create");
        this._chat = created.conversation.id;
        await this.loadList();
      }
      const conversation_id = this._chat;
      const turn_id = direct && this._turn?.status === "running" ? this._turn.turn_id : undefined;
      const fingerprint = JSON.stringify([conversation_id, text, turn_id]);
      const request_id = this._receipt?.key === fingerprint ? this._receipt.id : requestId();
      this._receipt = {key:fingerprint, id:request_id};
      const response = await this.api("send", {conversation_id, text, request_id, ...(turn_id ? {turn_id} : {})});
      this._receipt = null;
      if (this.$("draft").value.trim() === text) this.$("draft").value = "";
      this._optimistic.push({chat:conversation_id, turn:response.turn_id, content:text, queued:response.status === "queued"});
      if (response.joined) {
        this.say("Nachricht an den laufenden Turn ergänzt.");
      } else if (response.status === "queued" && this._turn?.status === "running") {
        this.say("EVE arbeitet bereits · Deine Nachricht ist vorgemerkt.", true);
      } else {
        this._turn = response;
        this.watch(response, this._generation);
      }
      this.render();
    } catch {
      this.say("Annahme nicht bestätigt. Dein Text ist noch im Eingabefeld.");
    } finally { this._sending = false; this.controls(); }
  }

  async watch(snapshot, generation) {
    const chat = this._chat, id = snapshot.turn_id;
    if (this._watched === id) return;
    this._watched = id;
    let current = snapshot;
    while (this.isConnected && generation === this._generation && this._watched === id) {
      this._turn = current;
      if (current.status === "queued") this.say("EVE arbeitet bereits · Deine Nachricht ist vorgemerkt.", true);
      else if (current.status === "running") {
        for (const item of this._optimistic) if (item.turn === id) item.queued = false;
        this.say("EVE bearbeitet jetzt diesen Turn …");
      }
      this.render();
      this.controls();
      if (terminal.has(current.status)) {
        const old = current;
        this._optimistic = this._optimistic.filter(item => item.turn !== id);
        await this.openChat(chat);
        if (!this._turn && this._chat === chat) {
          if (old.status === "failed") this.say(old.error || "Die Antwort ist fehlgeschlagen.");
          if (old.status === "cancelled") this.say("Turn abgebrochen.");
          this.render();
        }
        return;
      }
      try {
        current = await this.api("status", {conversation_id:chat, turn_id:id, version:current.version});
      } catch {
        if (generation !== this._generation) return;
        this.say("Verbindung unterbrochen · EVE arbeitet weiter.");
        await paused(2000);
        // Re-read scoped history so a restarted backend cannot leave an obsolete
        // in-memory turn id spinning forever.
        if (this.isConnected && generation === this._generation) await this.openChat(chat);
        return;
      }
    }
  }

  async cancel() {
    if (!this._turn?.cancellable) return;
    this._cancelling = true;
    this.controls();
    try { await this.api("cancel", {conversation_id:this._chat, turn_id:this._turn.turn_id}); }
    catch { this.say("Der Abbruch konnte nicht bestätigt werden."); }
    finally { this._cancelling = false; this.controls(); }
  }
}

if (!customElements.get("eve-agent-chat-panel"))
  customElements.define("eve-agent-chat-panel", EveChatPanel);
