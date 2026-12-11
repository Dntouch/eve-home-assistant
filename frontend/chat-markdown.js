/* Shared EVE chat renderer. Marked parses GFM; DOMPurify returns inert DOM. */
(() => {
  "use strict";
  const tags = ["p", "br", "strong", "em", "del", "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "li", "input", "code", "pre", "blockquote", "a", "hr", "table", "thead", "tbody", "tr", "th", "td"];
  const attrs = ["href", "title", "class", "start", "align", "type", "checked", "disabled"];
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const renderer = globalThis.marked ? new globalThis.marked.Renderer() : null;
  if (renderer) {
    renderer.html = token => escape(token.text);
    renderer.image = ({href,text,title}) => '<a class="eve-markdown-image" href="' + escape(href)
      + '"' + (title ? ' title="' + escape(title) + '"' : '') + '>' + escape(text || "Bild") + '</a>';
  }

  function allowLink(anchor) {
    const raw = anchor.getAttribute("href") || "";
    try {
      if (!raw) throw new TypeError("Empty link");
      const url = new URL(raw, document.baseURI);
      if (!["http:", "https:", "mailto:"].includes(url.protocol)) throw new TypeError("Unsupported link");
      if (url.username || url.password) throw new TypeError("Unsupported credentials");
      anchor.href = url.href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      return url;
    } catch {
      anchor.replaceWith(document.createTextNode(anchor.textContent || ""));
      return null;
    }
  }

  function prepareImage(anchor, url) {
    if (url.protocol !== "https:") return;
    const frame = document.createElement("span");
    frame.className = "eve-markdown-picture";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Bildvorschau laden";
    anchor.replaceWith(frame);
    frame.append(anchor, button);
    button.onclick = () => {
      button.disabled = true;
      button.textContent = "Lädt …";
      const image = document.createElement("img");
      image.alt = anchor.textContent;
      image.referrerPolicy = "no-referrer";
      image.decoding = "async";
      image.onload = () => button.replaceWith(image);
      image.onerror = () => { button.textContent = "Vorschau nicht verfügbar"; };
      image.src = url.href;
    };
  }

  function render(target, source) {
    const text = String(source ?? "");
    if (!renderer || !globalThis.DOMPurify?.isSupported) {
      target.append(document.createTextNode(text));
      return;
    }
    try {
      const parsed = globalThis.marked.parse(text, {renderer, breaks:true, gfm:true, async:false});
      const fragment = globalThis.DOMPurify.sanitize(parsed, {
        RETURN_DOM_FRAGMENT:true, ALLOWED_TAGS:tags, ALLOWED_ATTR:attrs,
        ALLOW_DATA_ATTR:false, ALLOW_ARIA_ATTR:false,
      });
      for (const anchor of fragment.querySelectorAll("a")) {
        const url = allowLink(anchor);
        if (url && anchor.classList.contains("eve-markdown-image")) prepareImage(anchor, url);
      }
      for (const input of fragment.querySelectorAll("input")) {
        input.type = "checkbox";
        input.disabled = true;
      }
      for (const table of fragment.querySelectorAll("table")) {
        const wrapper = document.createElement("div");
        wrapper.className = "eve-markdown-table";
        wrapper.tabIndex = 0;
        wrapper.setAttribute("role", "region");
        wrapper.setAttribute("aria-label", "Tabelle");
        for (const header of table.querySelectorAll("thead th")) header.scope = "col";
        table.replaceWith(wrapper);
        wrapper.append(table);
      }
      target.append(fragment);
    } catch {
      target.append(document.createTextNode(text));
    }
  }
  globalThis.EveChatMarkdown = Object.freeze({render});
})();
