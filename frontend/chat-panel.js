/* Frontend for HA only. Account identity and EVE credentials stay on the server. */
const terminal = new Set(["completed", "failed", "cancelled"]);
const paused = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const requestId = () => globalThis.crypto?.randomUUID?.() ??
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, "0")).join("");

const messageDay = new Intl.DateTimeFormat("de-DE", {dateStyle:"long"});
const messageTime = new Intl.DateTimeFormat("de-DE", {hour:"2-digit", minute:"2-digit"});

function messageDate(value) {
  // Persisted message timestamps carry an explicit UTC offset. The local
  // fallback for an optimistic send is already an ISO string.
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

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

function linkPreview(url) {
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname;
  let videoId;
  if (host === "youtu.be") videoId = url.pathname.split("/")[1];
  if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)) {
    if (url.pathname === "/watch") videoId = url.searchParams.get("v");
    else videoId = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1];
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(videoId || "")) {
    // Thumbnail URL form documented in the YouTube Data API examples.
    return {title:"YouTube-Video", source:"https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"};
  }
  if (/\.(?:png|jpe?g|gif|webp|avif)$/i.test(url.pathname)) {
    return {title:"Bildlink", source:url.href};
  }
  return null;
}

function buildLinkPreview(link, preview) {
  const box = document.createElement("aside"), meta = document.createElement("div");
  box.className = "link-preview";
  const label = link.cloneNode(false);
  label.textContent = preview.title;
  const host = document.createElement("small");
  host.textContent = new URL(link.href).hostname;
  meta.append(label, host);
  const load = document.createElement("button");
  load.type = "button";
  load.textContent = "Vorschau laden";
  load.onclick = () => {
    load.disabled = true;
    load.textContent = "Lädt …";
    const image = document.createElement("img");
    image.alt = preview.title === "YouTube-Video" ? "YouTube-Vorschaubild" : "Bildvorschau";
    image.referrerPolicy = "no-referrer";
    image.decoding = "async";
    image.onload = () => {
      const open = link.cloneNode(false);
      open.append(image);
      load.replaceWith(open);
    };
    image.onerror = () => {
      const unavailable = document.createElement("small");
      unavailable.textContent = "Vorschau nicht verfügbar";
      load.replaceWith(unavailable);
    };
    image.src = preview.source;
  };
  box.append(meta, load);
  return box;
}

const MAX_PHOTO_BYTES = 1_500_000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 17 * 1024 * 1024;
function attachmentBytes(value) {
  const b64 = value.slice(value.indexOf(",")+1);
  return Math.floor(b64.length*3/4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
}
function safeFileName(value) {
  return typeof value === "string" && value.trim() && value.length <= 255 &&
    value !== "." && value !== ".." && !/[\/\\\x00-\x1f\x7f]/.test(value);
}
async function prepareFile(file) {
  if (!safeFileName(file.name) || !file.size || file.size > MAX_FILE_BYTES)
    throw Error("Datei ist leer, zu groß (max. 5 MiB) oder hat einen ungültigen Namen.");
  return {filename:file.name,content:await dataURL(new Blob([file],{type:"application/octet-stream"}))};
}
const DICTATION_SECONDS = 60;
const DICTATION_RATE = 16000;

async function dictationPCM(parts, mimeType) {
  const blob = new Blob(parts, {type:mimeType});
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const decoded = await new Offline(1, 1, DICTATION_RATE).decodeAudioData(await blob.arrayBuffer());
  const length = Math.min(DICTATION_SECONDS * DICTATION_RATE, Math.round(decoded.duration * DICTATION_RATE));
  if (!length) throw new Error("Keine Audioaufnahme");
  const ctx = new Offline(1, length, DICTATION_RATE);
  const source = ctx.createBufferSource();
  source.buffer = decoded;
  source.connect(ctx.destination);
  source.start();
  const audio = (await ctx.startRendering()).getChannelData(0);
  const pcm = new DataView(new ArrayBuffer(length * 2));
  for (let i=0;i<length;i++) {
    const sample = Math.max(-1, Math.min(1, audio[i]));
    pcm.setInt16(i*2, sample * (sample < 0 ? 32768 : 32767), true);
  }
  return (await dataURL(new Blob([pcm.buffer]))).split(",")[1];
}
const SAFE_PHOTO = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function dataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function preparePhoto(file) {
  const format = /^image\/(png|jpeg|webp|gif)$/i;
  if (format.test(file.type) && file.size <= MAX_PHOTO_BYTES) return dataURL(file);
  if (!/^image\/(png|jpeg|webp|gif|heic|heif|avif)$/i.test(file.type)) throw new Error("Bildformat nicht unterstützt.");
  const ref = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = ref;
    await image.decode();
    const canvas = document.createElement("canvas");
    for (const [bounds,quality] of [[2048,.86],[1600,.77],[1024,.72]]) {
      const ratio = Math.min(1, bounds / Math.max(image.naturalWidth,image.naturalHeight));
      canvas.width = Math.max(1,Math.round(image.naturalWidth * ratio));
      canvas.height = Math.max(1,Math.round(image.naturalHeight * ratio));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve,"image/jpeg",quality));
      if (blob?.size && blob.size <= MAX_PHOTO_BYTES) return dataURL(blob);
    }
    throw new Error("Bild konnte nicht vorbereitet werden.");
  } finally { URL.revokeObjectURL(ref); }
}

class EveChatPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({mode: "open"});
    this.shadowRoot.innerHTML = `
<style>
  :host {display:block; height:var(--eve-panel-height,100vh); height:var(--eve-panel-height,100dvh);
    container:eve-panel / inline-size; overflow:clip; box-shadow:0 var(--eve-ha-bottom,0px) 0 #0b141f; color:#e7f2fa; background:#0b141f; color-scheme:dark; font-family:var(--primary-font-family,system-ui,-apple-system,"Segoe UI",sans-serif);
    --edge:#263746; --muted:#a9bfce; --accent:#7fe7e0; }
  .workspace {position:relative;height:100%; min-width:0;}
  #desktopHistory,#sidebarDivider,#desktopBrand {display:none;}
  #brainView {position:absolute;z-index:2;inset:4.7rem .75rem auto auto;width:min(16rem,70cqi);
    margin:0;padding:.6rem;border:1px solid var(--edge);border-radius:1rem;background:#111e2a;}
  #brainView figcaption {color:var(--muted);font-size:.77rem;padding:.3rem .4rem;}
  #brainCanvas {width:100%;height:min(12rem,30dvh);display:block;}
  #brainToggle[aria-pressed="true"] {color:var(--accent);border-color:#326368;}
  main {min-width:0;box-sizing:border-box; display:grid; grid-template-rows:auto minmax(0,1fr) auto; gap:.68rem;
    max-width:55rem; height:100%; margin:auto;
    padding:.65rem .85rem calc(.75rem + var(--eve-own-bottom,env(safe-area-inset-bottom))); }
  header,.actions,.composer,.attachments,.photo-menu {display:flex; align-items:center; gap:.55rem;}
  header {padding:.35rem 0 .45rem; border-bottom:1px solid var(--edge);}
  .brand-text {min-width:0;}
  .brand-name {display:block;font-weight:700;letter-spacing:.08em;}
  .brand {display:grid; grid-template-columns:2.1rem minmax(0,1fr); align-items:center; gap:.45rem; flex:1; min-width:0;}
  .emblem,.badge-eve {background:#0d343d;color:var(--accent);border:1px solid #2e6267;border-radius:50%;
    display:grid;place-items:center;flex:none;}
  .emblem {width:2rem;height:2rem;}
  .emblem svg,.badge-eve svg {width:54%;height:54%;}
  #historyToggle {display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center;
    justify-self:start; gap:.3rem; max-width:100%; min-width:0; text-align:left; border:0;
    background:transparent; padding:.12rem .34rem; border-radius:.6rem; min-height:2.75rem;}
  #historyToggle:hover {background:#152330;}
  #chatTitle,#desktopTitle {display:block; font-size:.8rem; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;}
  #historyToggle svg {width:.8rem;height:.8rem;fill:none;stroke:var(--muted);stroke-width:1.9;}
  [hidden] {display:none!important;}
  button,textarea {font:inherit;color:inherit;}
  button {border:1px solid var(--edge);background:#152330;border-radius:.9rem;min-height:2.6rem;padding:.45rem .72rem;cursor:pointer;}
  button:disabled {opacity:.5;cursor:default;}
  button:focus-visible,textarea:focus-visible {outline:2px solid var(--accent);outline-offset:2px;}
  .icon {padding:0;min-width:2.75rem;min-height:2.75rem;display:grid;place-items:center;}
  .icon svg {width:1.23rem;height:1.23rem;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;}
  #send {background:#78e6db;color:#062c34;border-color:#78e6db;border-radius:50%;width:2.65rem;height:2.65rem;}
  #attach {border:0;background:#233541;border-radius:50%;width:2.45rem;min-width:2.45rem;min-height:2.45rem;}
  #messages {overflow:auto; min-width:0; overscroll-behavior:contain; padding:.15rem .1rem .75rem;}
  #timeline {display:flex;flex-direction:column;gap:.72rem;}
  .row {display:flex;flex-direction:column;align-items:flex-start;}
  .row.user {align-items:flex-end;}
  article {max-width:min(86%,38rem);box-sizing:border-box;border-radius:1.2rem 1.2rem 1.2rem .38rem;
    white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.48;padding:.65rem .85rem;background:#1a2938;}
  article.formatted {white-space:normal;}
  .formatted p,.formatted li,.formatted blockquote {white-space:pre-wrap;}
  .formatted > :not(.message-images, .link-previews) {margin:0 0 .58rem;}
  .formatted > :last-child {margin-bottom:0;}
  .formatted ul,.formatted ol {padding-inline-start:1.55rem;}
  .formatted li + li {margin-top:.2rem;}
  .formatted h1,.formatted h2,.formatted h3,.formatted h4,.formatted h5,.formatted h6 {
    font-size:1.05em; letter-spacing:normal;}
  .formatted blockquote {border-inline-start:2px solid #547985;padding-inline-start:.6rem;color:#c7dce8;}
  .formatted code {font-family:ui-monospace,monospace;font-size:.88em;background:#0e1b28;padding:.08rem .25rem;border-radius:.28rem;}
  .formatted pre {background:#0e1b28;border:1px solid var(--edge);border-radius:.58rem;
    padding:.58rem;overflow:auto;white-space:pre;overflow-wrap:normal;max-width:100%;}
  .formatted pre > code {display:block;padding:0;white-space:inherit;}
  .link-previews:not(:empty) {display:grid;gap:.45rem;margin-top:.62rem;}
  .link-preview {background:#0e1c29;border:1px solid #33505f;border-radius:.72rem;
    padding:.48rem .6rem;display:grid;gap:.4rem;white-space:normal;}
  .link-preview a {display:block;text-decoration:none;}
  .link-preview a:hover {text-decoration:underline;}
  .link-preview small {color:var(--muted);font-size:.74rem;overflow-wrap:anywhere;}
  .link-preview button {justify-self:start;min-height:2.35rem;font-size:.81rem;padding:.2rem .65rem;}
  .link-preview img {display:block;max-width:100%;max-height:14rem;border-radius:.45rem;object-fit:contain;}
  .row.user article {background:#125d63;border-radius:1.2rem 1.2rem .38rem 1.2rem;}
  .date-divider {align-self:center; padding:.23rem .65rem; margin:.25rem 0 .1rem;
    color:var(--muted); background:#152330; border:1px solid var(--edge);
    border-radius:1rem; font-size:.75rem; line-height:1.3;}
  .message-time {color:var(--muted); font-size:.69rem; line-height:1.2;
    margin:.19rem .33rem 0; font-variant-numeric:tabular-nums;}
  .message-meta {font-size:.76rem;color:#cbd9ac;margin:.2rem .28rem 0;}
  .typing {display:flex;align-items:center;gap:.42rem;width:fit-content;background:#1a2938;border-radius:1.25rem 1.25rem 1.25rem .4rem;
    padding:.35rem .65rem .35rem .42rem;margin:.75rem 0 .1rem;}
  .badge-eve {width:1.6rem;height:1.6rem;}
  .typing i {width:.42rem;height:.42rem;background:var(--accent);border-radius:50%;opacity:.4;
    animation:eve-ha-pulse 1.35s ease-in-out infinite;}
  .typing i:nth-of-type(2){animation-delay:.17s;} .typing i:nth-of-type(3){animation-delay:.34s;}
  @keyframes eve-ha-pulse {0%,60%,100% {opacity:.35;transform:translateY(0)} 30% {opacity:1;transform:translateY(-.22rem)}}
  @media(prefers-reduced-motion:reduce){.typing i {animation:none;opacity:.72}}
  a {color:#b4fffc;}
  form {display:grid;gap:.4rem;}
  .composer {background:#192734;border:1px solid var(--edge);border-radius:1.65rem;align-items:flex-end;padding:.34rem;}
  .composer[data-expanded] {flex-wrap:wrap;row-gap:.2rem;}
  .composer[data-expanded] textarea {order:-1;flex:0 0 100%;padding-inline:.65rem;}
  #dictate,.composer[data-expanded] #dictate[hidden]+#send {margin-left:auto;}
  #dictate[data-recording] {color:#ffd3d0;background:#602d36;}
  #dictate [data-stop],#dictate[data-recording] [data-mic] {display:none;}
  #dictate[data-recording] [data-stop] {display:block;}
  #draftAudioStatus {margin:0 .4rem;color:var(--muted);font-size:.82rem;}
  #draftAudioStatus:empty {display:none;}
  textarea {box-sizing:border-box;flex:1;min-width:0;resize:none;background:transparent;border:0;min-height:2.4rem;
    max-height:min(9rem,max(3.2rem,calc(var(--eve-panel-height,100dvh) * .28)));overflow-y:auto;
    padding:.52rem .1rem .38rem;font:inherit;}
  textarea::placeholder {color:var(--muted);}
  #status {margin:0;color:var(--muted);font-size:.82rem;}
  #status:empty {display:none;}
  .actions {justify-content:flex-end;min-height:0;}
  .actions:has(button:not([hidden])) {margin:.04rem .22rem 0;}
  .actions button,.photo-menu button {font-size:.81rem;min-height:2.1rem;padding:.3rem .65rem;border-radius:1rem;}
  .attachments:empty {display:none;}
  .attachments {overflow:auto;padding:.1rem .25rem;}
  .draft-photo {position:relative;flex:none;width:3.55rem;height:3.55rem;}
  .draft-photo img {width:100%;height:100%;object-fit:cover;border-radius:.65rem;}
  .draft-photo button {position:absolute;right:0;top:0;padding:0;min-width:1.5rem;min-height:1.5rem;border-radius:50%;background:#10212c;}
  .draft-file {display:flex;align-items:center;gap:.45rem;flex:none;max-width:14rem;padding:.4rem;border:1px solid var(--edge);border-radius:.65rem;}
  .draft-file span {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .draft-file button {flex:none;min-width:1.6rem;min-height:1.6rem;padding:0;}
  .message-files {display:flex;gap:.35rem;flex-wrap:wrap;margin:.1rem 0 .4rem;}
  .file-download {max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .message-images:empty {display:none;}
  .message-images {display:flex;gap:.4rem;flex-wrap:wrap;margin:.1rem 0 .28rem;}
  .message-images img {max-width:100%;max-height:18rem;object-fit:contain;display:block;border-radius:.7rem;}
  .message-images button {min-height:2.2rem;padding:0;overflow:hidden;border:0;background:transparent;}
  dialog {border:0;padding:.6rem;border-radius:1rem;background:#0b141f; color:#eee;max-width:calc(100vw - 1.2rem);}
  dialog::backdrop {background:#000b;}
  dialog img {display:block;max-width:84vw;max-height:80vh;object-fit:contain;}
  #imageView[data-expanded] {position:fixed;inset:0;margin:0;width:100%;height:100%;
    max-width:none;max-height:none;box-sizing:border-box;border-radius:0;}
  #imageView[data-expanded] #imageStage,#imageStage:fullscreen {display:grid;grid-template-rows:minmax(0,1fr) auto;
    height:100%;min-height:0;box-sizing:border-box;}
  #imageStage:fullscreen {background:#0b141f;padding:1rem;}
  #imageView[data-expanded] img,#imageStage:fullscreen img {width:100%;height:100%;min-height:0;max-width:none;max-height:none;}
  #imageView .image-tools {display:flex;justify-content:flex-end;gap:.45rem;margin-top:.45rem;}
  #imageView .image-tools a {box-sizing:border-box;border:1px solid var(--edge);
    background:#152330;border-radius:.9rem;color:inherit;text-decoration:none;}
  #imageView .image-tools a:focus-visible {outline:2px solid var(--accent);outline-offset:2px;}
  #history {position:fixed;inset:var(--history-top,4rem) auto auto var(--history-left,.75rem);
    box-sizing:border-box;margin:0;width:var(--history-width,min(30rem,calc(100% - 1.5rem)));
    max-width:100%;max-height:var(--history-height,60dvh);padding:.75rem;
    border:1px solid var(--edge);border-radius:1.1rem;background:#142230;color:inherit;
    box-shadow:0 .8rem 2rem #0008;}
  #history::backdrop {background:#0005;}
  #history[open] {display:flex;flex-direction:column;gap:.45rem;overflow:hidden;}
  #history .chat-list {min-height:0;}
  .sheet-head {display:flex;align-items:center;justify-content:space-between;gap:.75rem;padding:0 .15rem .4rem;}
  .sheet-head h2 {margin:0;font-size:1.08rem;}
  #closeHistory {background:transparent;}
  .chat-list {display:flex;flex-direction:column;gap:.3rem;overflow:auto;overscroll-behavior:contain;
    margin:0;padding:3px;list-style:none;}
  .chat-list button {width:100%;min-height:2.85rem;display:grid;grid-template-columns:minmax(0,1fr) auto;
    gap:.6rem;align-items:center;text-align:left;background:transparent;border-color:transparent;}
  .chat-list button:hover {background:#1b2e3c;}
  .chat-list button[aria-current="true"] {background:#193840;border-color:#326368;}
  .chat-name {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .chat-check {color:var(--accent);}
  .empty-history {font-size:.92rem;color:var(--muted);padding:.5rem .3rem;margin:0;}
  @container eve-panel (min-width:832px) {
    .workspace {display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:clamp(192px,var(--eve-chat-list-width,252px),min(448px,42cqi)) 12px minmax(0,1fr);}
    .workspace[data-brain-dock] {grid-template-columns:clamp(192px,var(--eve-chat-list-width,252px),min(448px,42cqi)) 12px minmax(0,1fr) clamp(300px,22cqi,416px);}
    #brainView {position:static;width:auto;align-self:start;margin:1.55rem .85rem 0 0;
      border:0;background:transparent;padding:.1rem;}
    #brainView figcaption {text-align:center;}
    #brainCanvas {height:clamp(17rem,34dvh,24rem);}
    #desktopHistory {box-sizing:border-box;display:flex;flex-direction:column;gap:.45rem;min-height:0;
      padding:.95rem .6rem .75rem .8rem;background:#111e2a;}
    #desktopHistory h2 {margin:.3rem .6rem .45rem;font-size:1rem;}
    #desktopHistory .chat-list {overflow:auto;scrollbar-gutter:stable;}
    #sidebarDivider {position:relative;display:grid;place-items:center;cursor:col-resize;touch-action:none;user-select:none;}
    #sidebarDivider::before {content:"";position:absolute;inset:0 auto;width:1px;background:var(--edge);}
    #sidebarDivider::after {content:"";position:relative;width:4px;height:2.2rem;border-radius:4px;background:#49626e;}
    #sidebarDivider:hover::after,#sidebarDivider:focus-visible::after {background:var(--accent);}
    #sidebarDivider:focus-visible {outline:1px solid var(--accent);outline-offset:-2px;}
    #desktopBrand {display:block;padding:.12rem .34rem;}
    #historyToggle {display:none;}
    main {width:100%;max-width:none;}
    header,form {box-sizing:border-box; width:100%; max-width:53.3rem; margin-inline:auto;}
    #messages {margin-inline:-.85rem; padding-inline:2rem; scrollbar-gutter:stable;}
    #messageFlow {max-width:51.9rem; margin-inline:auto;}
  }
  @container eve-panel (max-width:831px) {
    #brainView {inset:4.7rem .75rem auto; box-sizing:border-box; width:auto;
      border:0;background:#0b141f;box-shadow:0 .55rem 1.65rem #0005;}
    #brainView figcaption {text-align:center;}
    #brainCanvas {height:min(18rem, 42dvh, max(0px, calc(var(--eve-panel-height, 100dvh) - 17rem)));}
  }

.eve-markdown-table {max-width:100%; overflow-x:auto; margin:.6em 0; border:1px solid #355060; border-radius:.55rem;}
.eve-markdown-table table {width:max-content; min-width:100%; border-spacing:0; border-collapse:separate; font-size:.94em;}
.eve-markdown-table th,.eve-markdown-table td {padding:.37em .62em; border-bottom:1px solid #355060; vertical-align:top; text-align:start;}
.eve-markdown-table th {background:#142735;}
.eve-markdown-table th[align="center"],.eve-markdown-table td[align="center"] {text-align:center;}
.eve-markdown-table th[align="right"],.eve-markdown-table td[align="right"] {text-align:right;}
.eve-markdown-table tbody tr:last-child td {border-bottom:0;}
.eve-markdown-picture {display:inline-flex; flex-direction:column; align-items:flex-start; gap:.3em; max-width:100%; vertical-align:top;}
.eve-markdown-picture img {display:block; max-width:100%; max-height:18rem; object-fit:contain; border-radius:.55rem;}
.eve-markdown-picture button {padding:.25em .6em; border:1px solid #355060; border-radius:.55rem; background:#142735; color:inherit; font:inherit; cursor:pointer;}
.assistant-markdown ul:has(> li > input[type="checkbox"]),.formatted ul:has(> li > input[type="checkbox"]) {list-style:none;padding-inline-start:1.2em;}

</style>
<div class="workspace">
  <nav id="desktopHistory" aria-label="Deine Chats">
    <h2>Deine Chats</h2>
    <p id="emptyDesktopHistory" class="empty-history" hidden>Noch keine Chats.</p>
    <ul class="chat-list" id="desktopChats"></ul>
  </nav>
  <div id="sidebarDivider" role="separator" aria-orientation="vertical" aria-label="Breite der Chatliste"
    aria-controls="desktopHistory" aria-valuemin="192" aria-valuemax="448" aria-valuenow="252" tabindex="0"></div>
<main>
  <header><ha-menu-button></ha-menu-button>
    <div class="brand"><div class="emblem" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1 14.8 9.2 23 12 14.8 14.8 12 23 9.2 14.8 1 12 9.2 9.2z"/></svg></div>
      <button type="button" id="historyToggle" aria-label="Unterhaltungen öffnen" aria-haspopup="dialog" aria-controls="history" aria-expanded="false">
        <span class="brand-text"><span class="brand-name">EVE</span><span id="chatTitle">Neuer Chat</span></span>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>
      </button>
      <span class="brand-text" id="desktopBrand"><span class="brand-name">EVE</span><span class="chat-name" id="desktopTitle">Neuer Chat</span></span>
    </div>
    <button class="icon" id="brainToggle" type="button" aria-label="Brain-Avatar" title="Brain-Avatar" aria-pressed="false" aria-controls="brainView" hidden>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5a4 4 0 0 0-7 2 4 4 0 0 0-1 7 4 4 0 0 0 4 5c2 2 4 1 4-1V5Zm0 0a4 4 0 0 1 7 2 4 4 0 0 1 1 7 4 4 0 0 1-4 5c-2 2-4 1-4-1M7 10l2 2m8-2-2 2"/></svg>
    </button>
    <button class="icon" type="button" id="new" aria-label="Neuer Chat" title="Neuer Chat">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 5H5v14h14v-8M11 13l1-4 6-6 3 3-6 6-4 1Z"/></svg>
    </button>
  </header>
  <section id="messages" role="log" aria-label="Unterhaltung"><div id="messageFlow"><div id="timeline"></div>
    <div class="typing" id="typing" role="status" aria-label="EVE arbeitet" hidden>
      <span class="badge-eve" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 15 9 22 12 15 15 12 22 9 15 2 12 9 9z"/></svg></span>
      <i aria-hidden="true"></i><i aria-hidden="true"></i><i aria-hidden="true"></i>
    </div>
  </div></section>
  <form>
    <p id="status" role="status" aria-live="polite"></p>
    <p id="draftAudioStatus" role="status" aria-live="polite"></p>
    <div id="photos" class="attachments" aria-label="Anhänge"></div>
    <div id="photoMenu" class="photo-menu" hidden><button type="button" id="photoPick">Fotos auswählen</button>
      <button type="button" id="photoCamera">Foto aufnehmen</button><button type="button" id="filePick" hidden>Dateien auswählen</button></div>
    <input id="files" type="file" accept="image/*" multiple hidden>
    <input id="documents" type="file" multiple hidden><input id="camera" type="file" accept="image/*" capture="environment" hidden>
    <div class="composer">
      <button type="button" id="attach" class="icon" aria-label="Anhänge hinzufügen" aria-expanded="false" aria-controls="photoMenu" hidden><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
      <textarea id="draft" rows="1" placeholder="Frag EVE …" aria-label="Nachricht an EVE"></textarea>
      <button type="button" id="dictate" class="icon" aria-label="Diktieren" title="Diktieren" hidden>
        <svg data-mic viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3"/></svg>
        <svg data-stop viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
      </button>
      <button type="submit" id="send" class="icon" hidden aria-label="Senden"><svg viewBox="0 0 24 24"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button>
    </div>
    <div class="actions"><button type="button" id="direct" hidden>Jetzt senden</button>
      <button type="button" id="cancel" hidden>Abbrechen</button></div>
  </form>
  <dialog id="history" aria-labelledby="historyTitle">
    <div class="sheet-head"><h2 id="historyTitle">Deine Chats</h2>
      <button class="icon" type="button" id="closeHistory" aria-label="Chat-Auswahl schließen">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </div>
    <p id="emptyHistory" class="empty-history" hidden>Noch keine Chats.</p>
    <ul id="chats" class="chat-list"></ul>
  </dialog>
  <dialog id="imageView" aria-label="Bildansicht"><div id="imageStage"><img id="fullImage" alt="Bild in Originalansicht">
    <div class="image-tools">
      <a id="downloadImage" class="icon" aria-label="Bild herunterladen" title="Bild herunterladen">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>
      </a>
      <button id="fullscreenImage" class="icon" type="button" aria-label="Vollbild öffnen" title="Vollbild öffnen" aria-pressed="false">
        <svg id="fullscreenEnter" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/></svg>
        <svg id="fullscreenExit" viewBox="0 0 24 24" aria-hidden="true" hidden><path d="M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5"/></svg>
      </button>
      <button id="closeImage" class="icon" type="button" aria-label="Bildansicht schließen" title="Bildansicht schließen" autofocus>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </div>
  </div></dialog>
</main>
  <figure id="brainView" aria-label="EVEs Brain-Avatar" hidden>
    <canvas id="brainCanvas" role="img" aria-label="EVEs vernetzte Erinnerungen ohne Inhalte"></canvas>
    <figcaption id="brainStatus">Brain-Avatar</figcaption>
  </figure>
</div>
`;
    this.$ = (id) => this.shadowRoot.getElementById(id);
    this._queueLayout = () => {
      if (this._layoutFrame == null) this._layoutFrame = requestAnimationFrame(() => {
        this._layoutFrame = null;
        this.fitViewport();
        if (this.$("history").open) this.positionHistory();
      });
    };
    this._drafts = new Map();
    this._draftPhotos = []; this._draftFiles = [];
    this._assets = new Map();
    this._linkCards = new Map();
    this._optimistic = [];
    this._assetObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) {
        this._assetObserver.unobserve(e.target);
        e.target.loadEveImage?.();
      }
    }, {root:this.$("messages"), rootMargin:"160px"}) : null;
    this._conversations = [];
    this._emptyChatChecks = new WeakMap();
    this._brainEnabled = false;
    this._brainVisible = false;
    this._brainGeneration = 0;
    this._brainVisibilityChange = () => this.updateBrain();
    this.$("brainToggle").onclick = () => {
      this._brainEnabled = !this._brainEnabled;
      this.updateBrain();
    };
    const divider = this.$("sidebarDivider");
    const widthKey = "eve-ha-chat-sidebar-width";
    try { this._sidebarWidth = Number(localStorage.getItem(widthKey)) || 252; }
    catch { this._sidebarWidth = 252; }
    const saveWidth = () => {
      try { localStorage.setItem(widthKey, String(this._sidebarWidth)); } catch {}
    };
    divider.onpointerdown = (ev) => {
      if (ev.button !== 0 || !ev.isPrimary) return;
      divider.focus({preventScroll:true});
      divider.setPointerCapture(ev.pointerId);
      this._resizeStart = {x:ev.clientX, width:this.$("desktopHistory").offsetWidth};
      ev.preventDefault();
    };
    divider.onpointermove = (ev) => {
      if (divider.hasPointerCapture(ev.pointerId) && this._resizeStart)
        this.setSidebarWidth(this._resizeStart.width + ev.clientX - this._resizeStart.x);
    };
    divider.onlostpointercapture = () => {
      this._resizeStart = null;
      saveWidth();
    };
    divider.onkeydown = (ev) => {
      const current = this.$("desktopHistory").offsetWidth;
      const widths = {ArrowLeft:current-16, ArrowRight:current+16, Home:192, End:448};
      if (!Object.hasOwn(widths, ev.key)) return;
      ev.preventDefault();
      this.setSidebarWidth(widths[ev.key]);
      saveWidth();
    };
    this._paneObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => this.syncSidebar()) : null;
    const history = this.$("history");
    this.$("historyToggle").onclick = () => {
      if (history.open) return;
      this.positionHistory();
      this.renderHistory();
      history.showModal();
      this.$("historyToggle").setAttribute("aria-expanded","true");
      this.checkOldEmptyChats();
      (this.$("chats").querySelector('[aria-current="true"]') ||
        this.$("chats").querySelector("button") || this.$("closeHistory")).focus();
      this.$("chats").querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest"});
    };
    history.addEventListener("close", () => this.$("historyToggle").setAttribute("aria-expanded","false"));
    this.$("closeHistory").onclick = () => history.close();
    history.onclick = ev => {
      // Only a click outside the sheet bounds dismisses its backdrop.
      const bounds = history.getBoundingClientRect();
      if (ev.target === history && (ev.clientX < bounds.left || ev.clientX > bounds.right ||
          ev.clientY < bounds.top || ev.clientY > bounds.bottom)) history.close();
    };
    this.$("attach").onclick = () => this.toggleMenu("photoMenu", "attach");
    this.$("photoPick").onclick = () => { this.toggleMenu("photoMenu", "attach", false); this.$("files").click(); };
    this.$("photoCamera").onclick = () => { this.toggleMenu("photoMenu", "attach", false); this.$("camera").click(); };
    for (const id of ["files","camera"]) this.$(id).onchange = ev => this.addPhotos(ev.currentTarget);
    this.$("filePick").onclick = () => { this.toggleMenu("photoMenu", "attach", false); this.$("documents").click(); };
    this.$("documents").onchange = ev => this.addDocuments(ev.currentTarget);
    const imageView = this.$("imageView"), imageStage = this.$("imageStage");
    const isFullscreen = () => this.shadowRoot.fullscreenElement === imageStage;
    const syncFullscreen = () => {
      const expanded = isFullscreen() || imageView.hasAttribute("data-expanded");
      const label = expanded ? "Vollbild verlassen" : "Vollbild öffnen";
      const button = this.$("fullscreenImage");
      button.title = label;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(expanded));
      this.$("fullscreenEnter").hidden = expanded;
      this.$("fullscreenExit").hidden = !expanded;
    };
    imageStage.addEventListener("fullscreenchange", syncFullscreen);
    this.$("fullscreenImage").onclick = async () => {
      if (isFullscreen()) {
        await document.exitFullscreen().catch(() => {});
      } else if (imageView.hasAttribute("data-expanded")) {
        imageView.removeAttribute("data-expanded");
      } else {
        try {
          if (!imageStage.requestFullscreen || document.fullscreenElement) throw new Error("Fullscreen unavailable");
          await imageStage.requestFullscreen();
        } catch {
          if (imageView.open) imageView.setAttribute("data-expanded", "");
        }
      }
      syncFullscreen();
    };
    imageView.addEventListener("cancel", event => {
      if (!imageView.hasAttribute("data-expanded")) return;
      event.preventDefault();
      imageView.removeAttribute("data-expanded");
      syncFullscreen();
    });
    this.$("closeImage").onclick = () => imageView.close();
    this.$("imageView").addEventListener("close", () => {
      if (imageView.open) return;
      if (isFullscreen()) document.exitFullscreen().catch(() => {});
      imageView.removeAttribute("data-expanded");
      syncFullscreen();
      this.$("fullImage").removeAttribute("src");
      this.$("downloadImage").removeAttribute("href");
      this.$("downloadImage").removeAttribute("download");
    });
    this._generation = 0;
    this.$("new").onclick = () => this.newChat();
    this.shadowRoot.querySelector("form").onsubmit = (ev) => { ev.preventDefault(); this.send(false); };
    this.$("direct").onclick = () => this.send(true);
    this.$("dictate").onclick = () => this.toggleDictation();
    this.$("cancel").onclick = () => this.cancel();
    this.$("draft").addEventListener("keydown", (ev) => {
      if (!matchMedia("(any-pointer:fine)").matches || ev.key !== "Enter" ||
          ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey ||
          ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      const send = this.$("send");
      if (!ev.repeat && !send.disabled) send.form.requestSubmit(send);
    });
    this.$("draft").oninput = () => this.controls();
    this.$("draft").addEventListener("focus", this._queueLayout);
    this.$("draft").addEventListener("blur", this._queueLayout);
  }

  set hass(value) {
    const next = value?.user?.id;
    if (this._user && next && next !== this._user) {
      this._generation++;
      this._chat = this._turn = this._receipt = null;
      if (this.$("history").open) this.$("history").close();
      this._conversations = [];
      this._brainSupported = false; this._filesSupported = false; this._imagesSupported = false;
      this._brainEnabled = false;
      this.updateBrain();
      this.renderHistory();
      this.cancelDictation();
      this._drafts.clear();
      this._draftPhotos = []; this._draftFiles = [];
      this._assets.clear();
      this._linkCards.clear();
      if (this.$("imageView").open) this.$("imageView").close();
      this.updatePhotos();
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
  set panel(value) {
    const entry = value?.config?.entry_id;
    if (entry !== this._entry) this.cancelDictation();
    this._entry = entry;
    this.activate();
  }
  set narrow(value) { this.shadowRoot.querySelector("ha-menu-button").narrow = value; }
  connectedCallback() {
    document.addEventListener("visibilitychange", this._brainVisibilityChange);
    window.addEventListener("resize", this._queueLayout);
    window.addEventListener("scroll", this._queueLayout, {passive:true});
    window.visualViewport?.addEventListener("resize", this._queueLayout);
    window.visualViewport?.addEventListener("scroll", this._queueLayout);
    this._queueLayout();
    this._paneObserver?.observe(this);
    this.syncSidebar();
    this.activate();
  }

  disconnectedCallback() {
    this.cancelDictation();
    document.removeEventListener("visibilitychange", this._brainVisibilityChange);
    this.updateBrain();
    this._brainRenderer?.dispose();
    this._brainRenderer = null;
    this._brainSignature = null;
    window.removeEventListener("resize", this._queueLayout);
    window.removeEventListener("scroll", this._queueLayout);
    window.visualViewport?.removeEventListener("resize", this._queueLayout);
    window.visualViewport?.removeEventListener("scroll", this._queueLayout);
    if (this._layoutFrame != null) cancelAnimationFrame(this._layoutFrame);
    this._layoutFrame = null;
    if (this.$("history").open) this.$("history").close();
    this._generation++;
    this._started = false;
    this._assetObserver?.disconnect();
    this._paneObserver?.disconnect();
  }

  fitViewport() {
    if (!this.isConnected || !this.getClientRects().length) return;
    const viewport = window.visualViewport;
    // Do not resize or recenter the chat while the reader is pinch-zoomed.
    if (viewport && Math.abs(viewport.scale - 1) > .02) return;

    const root = document.scrollingElement;
    const scrollers = [];
    let top = this.getBoundingClientRect().top + (root?.scrollTop || 0);
    for (let node = this.parentNode; node; node = node.parentNode || node.host) {
      if (node !== root && node instanceof Element && node.scrollTop > 0) {
        top += node.scrollTop;
        scrollers.push(node);
      }
    }
    const container = this.parentElement;
    const bottom = container?.localName === "ha-panel-custom" ?
      parseFloat(getComputedStyle(container).paddingBottom) || 0 : 0;
    this.style.setProperty("--eve-ha-bottom", bottom + "px");
    if (bottom) this.style.setProperty("--eve-own-bottom", "0px");
    else this.style.removeProperty("--eve-own-bottom");

    const height = Math.floor(Math.min(window.innerHeight, viewport?.height ?? window.innerHeight)
      - Math.max(0, top) - bottom);
    if (height <= 0) return;
    const history = this.$("messages");
    const nearBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 60;
    const size = height + "px";
    if (this.style.getPropertyValue("--eve-panel-height") !== size) {
      this.style.setProperty("--eve-panel-height", size);
      this.sizeDraft();
      if (nearBottom) history.scrollTop = history.scrollHeight;
    }
    // Focus scrolling may leave HA's outer page displaced after the keyboard
    // closes. Restore only enough outer scroll to reveal this panel's header.
    const visibleTop = this.getBoundingClientRect().top;
    let hidden = visibleTop < 0 ? top - visibleTop : 0;
    for (const node of [...scrollers, root]) {
      if (!node || hidden <= 0) break;
      const delta = Math.min(node.scrollTop, hidden);
      node.scrollTo({top:node.scrollTop - delta, behavior:"instant"});
      hidden -= delta;
    }
  }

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

  toggleMenu(id, trigger, open = this.$(id).hidden) {
    this.$(id).hidden = !open;
    this.$(trigger).setAttribute("aria-expanded", String(open));
  }

  updatePhotos() {
    this.$("photos").replaceChildren(...this._draftPhotos.map((photo,index) => {
      const tile = document.createElement("div");
      tile.className = "draft-photo";
      const image = document.createElement("img");
      image.src = photo;
      image.alt = "Bildvorschau";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Bild entfernen");
      remove.onclick = () => {
        this._draftPhotos = this._draftPhotos.filter((_,idx) => idx !== index);
        this.updatePhotos();
        this.controls();
      };
      tile.append(image,remove);
      return tile;
    }), ...this._draftFiles.map((file,index) => {
      const tile = document.createElement("div");
      tile.className = "draft-file";
      const label = document.createElement("span");
      label.textContent = file.filename;
      label.title = file.filename;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", file.filename + " entfernen");
      remove.onclick = () => {
        this._draftFiles = this._draftFiles.filter((_,idx) => idx !== index);
        this.updatePhotos(); this.controls();
      };
      tile.append(label,remove);
      return tile;
    }));
  }

  async addPhotos(input) {
    const files = Array.from(input.files || []);
    input.value = "";
    if (!files.length) return;
    if (files.length + this._draftPhotos.length + this._draftFiles.length > 4) {
      this.say("Bis zu vier Anhänge pro Nachricht.");
      return;
    }
    const chat = this._chat, user = this._user;
    const sameDraft = () => this._chat === chat && this._user === user;
    this._preparing = true;
    this.controls();
    try {
      const photos = await Promise.all(files.map(preparePhoto));
      if (sameDraft() && photos.every(value => SAFE_PHOTO.test(value))) {
        if (!this.checkAttachmentSize([...this._draftPhotos,...photos],this._draftFiles)) return;
        this._draftPhotos = [...this._draftPhotos,...photos];
        this.updatePhotos();
      }
    } catch { if (sameDraft()) this.say("Das Bild konnte nicht geöffnet werden. Versuch es mit JPG oder PNG."); }
    finally { this._preparing = false; this.controls(); }
  }

  checkAttachmentSize(photos, files) {
    const total = [...photos,...files.map(file => file.content)].reduce((sum,value) => sum + attachmentBytes(value),0);
    if (total <= MAX_TOTAL_BYTES) return true;
    this.say("Anhänge sind zusammen größer als 17 MiB.");
    return false;
  }
  async addDocuments(input) {
    const files = Array.from(input.files || []);
    input.value = "";
    if (!files.length || !this._filesSupported || this._preparing) return;
    if (files.length + this._draftPhotos.length + this._draftFiles.length > 4) {
      this.say("Bis zu vier Anhänge pro Nachricht."); return;
    }
    const chat = this._chat, user = this._user;
    const sameDraft = () => this._chat === chat && this._user === user;
    this._preparing = true; this.controls();
    try {
      const prepared = await Promise.all(files.map(prepareFile));
      if (sameDraft() && this.checkAttachmentSize(this._draftPhotos,[...this._draftFiles,...prepared])) {
        this._draftFiles = [...this._draftFiles,...prepared]; this.updatePhotos();
      }
    } catch (error) { if (sameDraft()) this.say(error.message || "Datei konnte nicht gelesen werden."); }
    finally { this._preparing = false; this.controls(); }
  }
  fileNode(ref) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "file-download";
    button.textContent = "↓ " + (ref.filename || "Datei herunterladen");
    const chat = this._chat, user = this._user;
    button.onclick = async () => {
      button.disabled = true;
      try {
        const file = ref.content ? ref : await this.api("file",{conversation_id:chat,
          ...(ref.asset_id ? {asset_id:ref.asset_id} : {turn_id:ref.turn_id,index:ref.index})});
        if (chat !== this._chat || user !== this._user) return;
        if (!safeFileName(file.filename) || typeof file.content !== "string" ||
            !/^data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(file.content) ||
            attachmentBytes(file.content) > MAX_FILE_BYTES) throw Error("Ungültige Datei");
        const bytes = Uint8Array.from(atob(file.content.split(",")[1]),c=>c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"}));
        const a = document.createElement("a");
        a.href = url; a.download = file.filename; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch { if (chat === this._chat && user === this._user) this.say("Datei konnte nicht heruntergeladen werden."); }
      finally { button.disabled = false; }
    };
    return button;
  }
  imageNode(ref) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label","Bild öffnen");
    const image = document.createElement("img");
    image.alt = "Bild im Chat";
    button.append(image);
    let known;
    const show = value => {
      if (SAFE_PHOTO.test(value)) { known = value; image.src = value; }
      else { image.alt = "Bild nicht verfügbar"; }
    };
    button.onclick = () => {
      if (!known || this.$("imageView").open) return;
      const type = SAFE_PHOTO.exec(known)[1].toLowerCase();
      const download = this.$("downloadImage");
      download.href = known;
      download.download = "eve-bild." + (type === "jpeg" ? "jpg" : type);
      this.$("fullImage").src = known;
      this.$("imageView").showModal();
    };
    if (typeof ref === "string") show(ref);
    else if (this._imagesSupported) {
      const chat = this._chat;
      const key = JSON.stringify([chat,ref]);
      button.loadEveImage = () => {
        if (!this._assets.has(key)) {
          if (this._assets.size >= 24) this._assets.delete(this._assets.keys().next().value);
          this._assets.set(key,this.api("asset",{conversation_id:chat,...ref})
            .then(result => result.data_url).catch(() => { this._assets.delete(key); return ""; }));
        }
        this._assets.get(key).then(value => { if (button.isConnected && this._chat === chat) show(value); });
      };
      if (this._assetObserver) queueMicrotask(() => { if (button.isConnected) this._assetObserver.observe(button); });
      else queueMicrotask(button.loadEveImage);
    }
    return button;
  }

  syncSidebar() {
    const max = Math.min(448, Math.floor(this.clientWidth * .42));
    const divider = this.$("sidebarDivider");
    this.style.setProperty("--eve-chat-list-width", this._sidebarWidth + "px");
    divider.setAttribute("aria-valuemax", String(Math.max(192, max)));
    divider.setAttribute("aria-valuenow", String(Math.max(192, Math.min(this._sidebarWidth, max))));
    if (this.$("desktopHistory").offsetWidth) {
      if (this.$("history").open) this.$("history").close();
    } else if (this.$("history").open) this.positionHistory();
    this.updateBrain();
    this.sizeDraft();
  }

  updateBrain() {
    const sidebar = this.$("desktopHistory").offsetWidth;
    // Keep room for the unchanged 55rem conversation column.
    const chatWidth = 55 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    const brainWidth = Math.max(300, Math.min(416, this.clientWidth * .22));
    const dock = sidebar > 0 && this.clientWidth - sidebar - 12 >= chatWidth + brainWidth;
    const available = !!this._brainSupported && (!sidebar || dock);
    const shown = this.isConnected && available && this._brainEnabled;
    const running = shown && !document.hidden;
    const button = this.$("brainToggle");
    button.hidden = !available;
    button.setAttribute("aria-pressed", String(shown));
    this.$("brainView").hidden = !shown;
    this.shadowRoot.querySelector(".workspace").toggleAttribute("data-brain-dock", shown && dock);
    if (running === this._brainVisible) return;
    this._brainVisible = running;
    clearTimeout(this._brainTimer);
    this._brainRenderer?.setVisible(running);
    const generation = ++this._brainGeneration;
    if (running) this.readBrain(generation);
  }

  async readBrain(generation) {
    const status = this.$("brainStatus");
    if (!this._brainRenderer) {
      this._brainRenderer = new window.EveNeuroCloud.NeuroCloudRenderer(this.$("brainCanvas"), {
        spatialShape:"anatomy", orbitMode:"sway", cameraYaw:-.12, transparentBackground:true,
        cameraDistance:this._brainSceneSupported ? 36 : 30, intensity:.92, haloStrength:.14, fogStrength:.38,
        activityTimeScale:2.2, autoRotateSpeed:.014,
        densityAwareExposure:true, densityReference:460, relationStrength:2.4,
        boundedBaseBlend:true, additiveRelations:true,
        animationFps:18, continuousAmbientMotion:true, depthMotion:true,
        powerPreference:"low-power", quality:"medium",
      });
      if (!this._brainRenderer.supported) {
        status.textContent = "Brain-Avatar: WebGL nicht verfügbar";
        return;
      }
    }
    if (!this._brainRenderer.supported) return;
    this._brainRenderer.setVisible(true);
    try {
      const shared = this._brainSceneSupported;
      const snapshot = await this.api(shared ? "avatar_scene" : "avatar");
      if (generation !== this._brainGeneration || !this._brainVisible) return;
      const signature = snapshot.scene_key || JSON.stringify(snapshot);
      if (signature !== this._brainSignature) {
        if (shared) window.EveAvatarScene.show(this._brainRenderer, snapshot);
        else this._brainRenderer.setData(snapshot.nodes, snapshot.edges);
        this._brainSignature = signature;
      }
      const count = shared ? snapshot.counts.nodes : snapshot.nodes.length;
      status.textContent = count ? "EVEs Brain-Avatar" : "Brain-Avatar: noch keine Knoten";
    } catch {
      if (generation === this._brainGeneration) status.textContent = "Brain-Avatar nicht erreichbar";
    } finally {
      if (generation === this._brainGeneration && this._brainVisible)
        this._brainTimer = setTimeout(() => this.readBrain(generation), this._brainSceneSupported ? 5000 : 12000);
    }
  }

  setSidebarWidth(width) {
    this._sidebarWidth = Math.round(Math.max(192, Math.min(width, 448, this.clientWidth * .42)));
    this.syncSidebar();
  }

  positionHistory() {
    const trigger = this.$("historyToggle").getBoundingClientRect();
    const host = this.getBoundingClientRect(), view = window.visualViewport;
    const minLeft = Math.max(host.left,view?.offsetLeft || 0) + 10;
    const maxRight = Math.min(host.right,(view?.offsetLeft || 0)+(view?.width || innerWidth)) - 10;
    const width = Math.min(480,Math.max(0,maxRight-minLeft));
    const top = Math.max(trigger.bottom + 6, view?.offsetTop || 0);
    const bottom = Math.min(host.bottom,(view?.offsetTop || 0)+(view?.height || innerHeight));
    const history = this.$("history");
    history.style.setProperty("--history-left", Math.max(minLeft,Math.min(trigger.left,maxRight-width)) + "px");
    history.style.setProperty("--history-top", top + "px");
    history.style.setProperty("--history-width", width + "px");
    history.style.setProperty("--history-height", Math.max(0,Math.min(460,bottom-top-10)) + "px");
  }

  hasLocalChatContent(chatId) {
    const draft = this._drafts.get(chatId);
    return chatId === this._chat || !!draft?.text?.trim() || !!draft?.photos?.length || !!draft?.files?.length ||
      this._optimistic.some(item => item.chat === chatId);
  }

  olderEmptyChats() {
    const newest = Math.max(...this._conversations.map(chat => Date.parse(chat.created_at) || 0));
    return this._conversations.filter(chat =>
      chat.message_count === 0 && Date.parse(chat.created_at) < newest && !this.hasLocalChatContent(chat.id));
  }

  async checkOldEmptyChats() {
    const candidates = this.olderEmptyChats().filter(chat => {
      const check = this._emptyChatChecks.get(chat);
      return !check || (!check.pending && Date.now() - check.at > 15000);
    });
    if (!candidates.length) return;
    const rows = this._conversations;
    for (const chat of candidates) this._emptyChatChecks.set(chat,{pending:true});
    const worker = async () => {
      while (candidates.length && this.isConnected && this._conversations === rows) {
        const chat = candidates.shift();
        let empty = false;
        try {
          const data = await this.api("read",{conversation_id:chat.id});
          // An unfinished turn may not yet be a stored message, especially
          // when queued from another device. Unknown state stays visible.
          empty = Array.isArray(data.messages) && data.messages.length === 0 && data.turn === null;
        } catch { /* Leave the chat visible when emptiness was not verified. */ }
        this._emptyChatChecks.set(chat,{empty,at:Date.now()});
      }
    };
    await Promise.all(Array.from({length:Math.min(4,candidates.length)},worker));
    if (this.isConnected && this._conversations === rows) this.renderHistory();
  }

  renderHistory() {
    const hidden = new Set(this.olderEmptyChats().filter(chat => this._emptyChatChecks.get(chat)?.empty).map(chat=>chat.id));
    const chats = this._conversations.filter(chat => !hidden.has(chat.id));
    this.$("chatTitle").textContent = this.$("desktopTitle").textContent = this._conversations.find(chat => chat.id === this._chat)?.title ||
      (this._chat ? "Unterhaltung" : "Neuer Chat");
    for (const id of ["emptyHistory","emptyDesktopHistory"]) this.$(id).hidden = chats.length > 0;
    for (const id of ["chats","desktopChats"]) {
      const list = this.$(id), scroll = list.scrollTop, focused = this.shadowRoot.activeElement?.dataset?.chatId;
      list.replaceChildren(...chats.map(chat => {
      const row = document.createElement("li"), button = document.createElement("button");
        button.type = "button";
        button.dataset.chatId = chat.id;
        const title = document.createElement("span");
        title.className = "chat-name";
        title.textContent = chat.title || "Unterhaltung";
        button.append(title);
        if (chat.id === this._chat) {
          button.setAttribute("aria-current", "true");
          const check = document.createElement("span");
          check.className = "chat-check";
          check.textContent = "✓";
          check.setAttribute("aria-hidden", "true");
          button.append(check);
        }
        button.onclick = () => {
          if (this.$("history").open) this.$("history").close();
          if (chat.id !== this._chat && !this._sending) this.openChat(chat.id);
        };
        row.append(button);
        return row;
      }));
      list.scrollTop = scroll;
      if (focused && list.clientWidth) Array.from(list.querySelectorAll("button"))
        .find(button => button.dataset.chatId === focused)?.focus({preventScroll:true});
    }
  }

  async loadList() {
    const result = await this.api("list");
    this._imagesSupported = result.images_supported === true;
    this._filesSupported = result.files_supported === true;
    this._dictationSupported = result.dictation_supported === true;
    this._brainSupported = result.avatar_supported === true;
    this._brainSceneSupported = result.avatar_scene_supported === true;
    this.updateBrain();
    this._conversations = result.conversations;
    this.renderHistory();
    this.checkOldEmptyChats();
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

  sizeDraft() {
    const draft = this.$("draft"), composer = draft.parentElement, history = this.$("messages");
    if (!draft.clientWidth) return;
    const nearBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 60;
    const priorTop = draft.scrollTop;
    composer.removeAttribute("data-expanded");
    draft.style.height = "auto";
    const single = draft.clientHeight;
    if (draft.scrollHeight > single + 1) composer.setAttribute("data-expanded", "");
    draft.style.height = Math.max(single, draft.scrollHeight) + "px";
    draft.scrollTop = priorTop;
    if (nearBottom) history.scrollTop = history.scrollHeight;
  }

  cancelDictation() {
    const current = this._dictation;
    this._dictation = null;
    clearTimeout(current?.timer);
    if (current?.recorder?.state === "recording") current.recorder.stop();
    current?.stream?.getTracks().forEach(track => track.stop());
    this.$("draftAudioStatus").textContent = "";
  }

  async toggleDictation() {
    const status = this.$("draftAudioStatus");
    if (this._dictation) {
      if (this._dictation.recorder?.state === "recording") this._dictation.recorder.stop();
      return;
    }
    if (!window.isSecureContext) {
      status.textContent = "Für das Mikrofon Home Assistant per HTTPS öffnen.";
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder ||
        !(window.OfflineAudioContext || window.webkitOfflineAudioContext)) {
      status.textContent = "Diese App unterstützt keine Aufnahme. Nutze das Mikrofon deiner Tastatur.";
      return;
    }
    const current = {parts:[], state:"permission"};
    this._dictation = current;
    const owns = () => this._dictation === current && this.isConnected;
    const finish = message => {
      if (!owns()) return;
      this.cancelDictation();
      status.textContent = message;
      this.controls();
    };
    this.controls();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (!owns()) { stream.getTracks().forEach(track => track.stop()); return; }
      current.stream = stream;
      const recorder = new MediaRecorder(stream);
      current.recorder = recorder;
      recorder.ondataavailable = ({data}) => { if (data.size && owns()) current.parts.push(data); };
      recorder.onerror = () => finish("Die Mikrofonaufnahme ist fehlgeschlagen.");
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        clearTimeout(current.timer);
        if (!owns()) return;
        current.state = "transcribing";
        status.textContent = "Diktat wird transkribiert …";
        this.controls();
        try {
          const audio = await dictationPCM(current.parts, recorder.mimeType);
          if (!owns()) return;
          const {text} = await this.api("dictate", {audio});
          if (!owns()) return;
          const draft = this.$("draft");
          const addition = typeof text === "string" ? text.trim() : "";
          if (addition) {
            const separator = draft.value && !/\s$/.test(draft.value) ? " " : "";
            draft.setRangeText(separator + addition, draft.value.length, draft.value.length, "end");
          }
          finish(addition ? "" : "Keine Sprache erkannt.");
        } catch { finish("Das Diktat konnte nicht transkribiert werden."); }
      };
      recorder.start();
      current.state = "recording";
      current.timer = setTimeout(() => { if (recorder.state === "recording") recorder.stop(); },
        DICTATION_SECONDS * 1000);
      status.textContent = "Aufnahme läuft …";
      this.controls();
    } catch { finish("Mikrofon nicht verfügbar oder die Berechtigung fehlt."); }
  }

  controls() {
    const running = this._turn?.status === "running";
    const text = this.$("draft").value.trim(), hasPhotos = this._draftPhotos.length > 0 || this._draftFiles.length > 0;
    this.$("send").hidden = !text && !hasPhotos;
    this.$("send").disabled = !!this._sending || this._preparing || !!this._dictation || (!text && !hasPhotos);
    const mic = this.$("dictate"), recording = this._dictation?.state === "recording";
    mic.hidden = !this._dictationSupported;
    mic.disabled = !!this._sending || (!!this._dictation && !recording);
    mic.toggleAttribute("data-recording", recording);
    mic.title = recording ? "Aufnahme beenden" : "Diktieren";
    mic.setAttribute("aria-label", mic.title);
    this.$("send").setAttribute("aria-label", this._turn ? "Vormerken" : "Senden");
    const desktopShortcut = matchMedia("(any-pointer:fine)").matches;
    this.$("send").title = (this._turn ? "Vormerken" : "Senden") + (desktopShortcut ? " (Return)" : "");
    if (desktopShortcut) this.$("send").setAttribute("aria-keyshortcuts", "Enter");
    else this.$("send").removeAttribute("aria-keyshortcuts");
    this.$("attach").hidden = !this._imagesSupported && !this._filesSupported;
    this.$("photoPick").hidden = this.$("photoCamera").hidden = !this._imagesSupported;
    this.$("filePick").hidden = !this._filesSupported;
    this.$("attach").disabled = !!this._sending || this._preparing;
    this.$("direct").hidden = !running || hasPhotos;
    this.$("direct").disabled = !!this._sending || !!this._dictation || !text;
    this.$("cancel").hidden = !this._turn?.cancellable;
    this.$("cancel").disabled = !!this._cancelling;
    this.$("new").disabled = this.$("historyToggle").disabled = !!this._sending;
    this.sizeDraft();
  }

  render() {
    const host = this.$("messages");
    this._assetObserver?.disconnect();
    const nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 100;
    const displayed = [...(this._messages || [])];
    for (const item of this._optimistic || []) {
      if (item.chat === this._chat && !displayed.some(old => old.turn_id === item.turn && old.role === "user" && old.content === item.content))
        displayed.push({role:"user", content:item.content, turn_id:item.turn, queued:item.queued, images:item.images, files:item.files, created_at:item.createdAt});
    }
    const turn = this._turn;
    if ((turn?.input || turn?.image_count || turn?.file_count) && !displayed.some(old => old.turn_id === turn.turn_id && old.role === "user"))
      displayed.push({role:"user", content:turn.input, queued:turn.status === "queued",
        images:Array.from({length:turn.image_count || 0}, (_,index) => ({turn_id:turn.turn_id,index})),
        files:Array.from({length:turn.file_count || 0}, (_,index) => ({turn_id:turn.turn_id,index}))});
    if (turn?.answer && !displayed.some(old => old.turn_id === turn.turn_id && old.role === "assistant"))
      displayed.push({role:"assistant", content:turn.answer});
    let previousDay;
    const cards = new Map();
    this.$("timeline").replaceChildren(...displayed.flatMap((row, index) => {
      const nodes = [];
      const date = messageDate(row.created_at);
      if (date) {
        const day = messageDay.format(date);
        if (day !== previousDay) {
          const divider = document.createElement("div");
          divider.className = "date-divider";
          divider.textContent = day;
          nodes.push(divider);
          previousDay = day;
        }
      }
      const wrapper = document.createElement("div");
      wrapper.className = "row " + row.role;
      const line = document.createElement("article");
      line.className = row.role;
      line.setAttribute("aria-label", row.role === "user" ? "Deine Nachricht" : "Antwort von EVE");
      if (row.images?.length) {
        const images = document.createElement("div");
        images.className = "message-images";
        images.append(...row.images.map(ref => this.imageNode(ref)));
        line.append(images);
      }
      if (row.files?.length) {
        const files = document.createElement("div");
        files.className = "message-files";
        files.append(...row.files.map(ref => this.fileNode(ref)));
        line.append(files);
      }
      if (row.role === "assistant") {
        line.classList.add("formatted");
        window.EveChatMarkdown.render(line, row.content);
      } else {
        addText(line, row.content);
      }
      const previews = document.createElement("div");
      previews.className = "link-previews";
      const seen = new Set();
      for (const link of line.querySelectorAll("a[href]:not(.eve-markdown-image)")) {
        const url = new URL(link.href), preview = linkPreview(url);
        if (!preview || seen.has(preview.source)) continue;
        seen.add(preview.source);
        const key = JSON.stringify([row.id ?? row.turn_id ?? index, row.role, url.href]);
        const card = this._linkCards.get(key) || buildLinkPreview(link, preview);
        cards.set(key, card);
        previews.append(card);
        if (seen.size >= 2) break;
      }
      if (previews.childElementCount) line.append(previews);
      wrapper.append(line);
      if (date) {
        const time = document.createElement("time");
        time.className = "message-time";
        time.dateTime = date.toISOString();
        time.textContent = messageTime.format(date);
        time.title = messageDay.format(date) + ", " + time.textContent;
        wrapper.append(time);
      }
      if (row.queued) {
        const queued = document.createElement("small");
        queued.className = "message-meta";
        queued.textContent = "Vorgemerkt · EVE arbeitet bereits";
        wrapper.append(queued);
      }
      return [...nodes, wrapper];
    }));
    this._linkCards = cards;
    this.$("typing").hidden = turn?.status !== "running" || !!turn.answer;
    if (nearBottom) host.scrollTop = host.scrollHeight;
  }

  async openChat(id, {keepDraft = true} = {}) {
    const generation = ++this._generation;
    if (keepDraft && this._chat !== id) this._drafts.set(this._chat, {text:this.$("draft").value,photos:this._draftPhotos,files:this._draftFiles});
    if (this._chat !== id) {
      this.cancelDictation();
      this._linkCards.clear();
      const draft = this._drafts.get(id);
      this.$("draft").value = draft?.text || "";
      this._draftPhotos = draft?.photos || [];
      this._draftFiles = draft?.files || [];
      this.updatePhotos();
    }
    this._chat = id;
    this._turn = null;
    this._messages = [];
    this._watched = null;
    this.renderHistory();
    this.render();
    this.controls();
    if (!id) { this.say("Bereit für einen neuen Chat."); return; }
    try {
      const data = await this.api("read", {conversation_id:id});
      if (generation !== this._generation) return;
      this._messages = data.messages;
      const listed = this._conversations.find(chat => chat.id === id);
      if (listed && data.conversation?.title && listed.title !== data.conversation.title) {
        listed.title = data.conversation.title;
        this.renderHistory();
      }
      this._turn = data.turn;
      if (listed && this._messages.length > 0) {
        listed.message_count = this._messages.length;
        this.renderHistory();
      }
      this.checkOldEmptyChats();
      this.render();
      this.controls();
      if (this._turn) this.watch(this._turn, generation);
      else this.say(data.busy ? "EVE arbeitet bereits." : "");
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
      this.$("draft").focus({preventScroll:true});
    } catch { this.say("Der neue Chat konnte nicht angelegt werden."); }
    finally { this._sending = false; this.controls(); }
  }

  async send(direct) {
    const text = this.$("draft").value.trim(), photos = this._draftPhotos, files = this._draftFiles;
    if ((!text && !photos.length && !files.length) || this._sending || this._preparing || this._dictation) return;
    this._sending = true;
    this.controls();
    const createdAt = new Date().toISOString();
    try {
      if (!this._chat) {
        const created = await this.api("create");
        this._chat = created.conversation.id;
        await this.loadList();
      }
      const conversation_id = this._chat;
      const turn_id = direct && !photos.length && !files.length && this._turn?.status === "running" ? this._turn.turn_id : undefined;
      const fingerprint = JSON.stringify([conversation_id, text, turn_id, photos, files]);
      const request_id = this._receipt?.key === fingerprint ? this._receipt.id : requestId();
      this._receipt = {key:fingerprint, id:request_id};
      const response = await this.api("send", {conversation_id,text,request_id,
        ...(turn_id ? {turn_id} : {}), ...(photos.length ? {images:photos} : {}), ...(files.length ? {files} : {})});
      this._receipt = null;
      if (this.$("draft").value.trim() === text) this.$("draft").value = "";
      this._draftPhotos = this._draftPhotos.filter(photo => !photos.includes(photo));
      this._draftFiles = this._draftFiles.filter(file => !files.includes(file));
      this.updatePhotos();
      this._optimistic.push({chat:conversation_id,turn:response.turn_id,content:text,images:photos,files,createdAt,queued:response.status==="queued"});
      if (response.joined) {
        this.say("Nachricht an den laufenden Turn ergänzt.");
      } else if (response.status === "queued" && this._turn?.status === "running") {
        this.say("");
      } else {
        this._turn = response;
        this.watch(response, this._generation);
      }
      this.render();
    } catch {
      this.say("Annahme nicht bestätigt. Dein Entwurf ist noch da.");
    } finally { this._sending = false; this.controls(); }
  }

  async watch(snapshot, generation) {
    const chat = this._chat, id = snapshot.turn_id;
    if (this._watched === id) return;
    this._watched = id;
    let current = snapshot;
    while (this.isConnected && generation === this._generation && this._watched === id) {
      this._turn = current;
      if (current.status === "queued") this.say("");
      else if (current.status === "running") {
        for (const item of this._optimistic) if (item.turn === id) item.queued = false;
        this.say("");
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
