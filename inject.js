(() => {
  if (window.__X_TL_VC_INJECTED__) return;
  window.__X_TL_VC_INJECTED__ = true;

  const MAX_CACHE_SIZE = 6000;
  const cache = new Map();
  window.__X_TL_VC_CACHE__ = cache;

  function setCount(tweetId, rawCount) {
    if (!tweetId || rawCount === undefined || rawCount === null) return false;
    const id = String(tweetId);
    if (!/^\d{5,}$/.test(id)) return false;
    const num = Number(rawCount);
    if (!Number.isFinite(num) || num < 0) return false;

    const prev = cache.get(id);
    if (prev === num) return false;

    if (cache.size >= MAX_CACHE_SIZE) {
      const firstKey = cache.keys().next().value;
      if (firstKey !== undefined) cache.delete(firstKey);
    }
    cache.set(id, num);
    return true;
  }

  function extractViewCount(node) {
    if (!node || typeof node !== "object") return undefined;
    if (node.views && node.views.count !== undefined && node.views.count !== null) {
      return node.views.count;
    }
    if (node.ext_views && node.ext_views.count !== undefined && node.ext_views.count !== null) {
      return node.ext_views.count;
    }
    if (node.views_count !== undefined && node.views_count !== null) {
      return node.views_count;
    }
    if (node.viewCount !== undefined && node.viewCount !== null) {
      return node.viewCount;
    }
    if (node.viewsCount !== undefined && node.viewsCount !== null) {
      return node.viewsCount;
    }
    if (node.liveCounts && node.liveCounts.viewCount !== undefined && node.liveCounts.viewCount !== null) {
      return node.liveCounts.viewCount;
    }
    if (node.engagement && node.engagement.viewCount !== undefined && node.engagement.viewCount !== null) {
      return node.engagement.viewCount;
    }
    if (node.metrics && node.metrics.viewCount !== undefined && node.metrics.viewCount !== null) {
      return node.metrics.viewCount;
    }
    return undefined;
  }

  function extractTweetId(node) {
    if (!node || typeof node !== "object") return null;
    const raw =
      node.rest_id ||
      node.restId ||
      node.id_str ||
      node.idStr ||
      node.tweetId ||
      (node.legacy && (node.legacy.id_str || node.legacy.idStr)) ||
      (typeof node.id === "string" && /^\d{10,}$/.test(node.id) ? node.id : null);
    return raw ? String(raw) : null;
  }

  function emitUpdates(updated) {
    if (Object.keys(updated).length > 0) {
      window.dispatchEvent(new CustomEvent("x-tl-vc-data", { detail: updated }));
    }
  }

  function extractFromObject(root) {
    const updated = {};
    const stack = [root];
    const visited = new Set();

    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (visited.has(node)) continue;
      visited.add(node);

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          if (node[i] && typeof node[i] === "object") stack.push(node[i]);
        }
        continue;
      }

      const id = extractTweetId(node);
      const viewCount = extractViewCount(node);
      if (id && viewCount !== undefined && viewCount !== null) {
        if (setCount(id, viewCount)) {
          updated[id] = Number(viewCount);
        }
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const val = node[keys[i]];
        if (val && typeof val === "object") {
          stack.push(val);
        }
      }
    }

    emitUpdates(updated);
  }

  // Extract from raw text (handles SSR/Next.js Flight payloads & non-standard JSON)
  function extractFromRawText(text) {
    if (typeof text !== "string" || text.length < 20) return;
    if (!text.includes("views") && !text.includes("viewCount") && !text.includes("views_count")) {
      return;
    }

    // Unescape \" if it's an embedded JS string (e.g. RSC flight chunks)
    const normalized = text.includes('\\"') ? text.replace(/\\"/g, '"') : text;
    const updated = {};

    // Pattern 1: "rest_id":"12345..." ... "views":{"count":"678"
    const p1 = /"(?:rest_id|restId|id_str|idStr|tweetId)"\s*:\s*"(\d{10,22})"[\s\S]{0,1200}?"(?:views|ext_views)"\s*:\s*\{[^{}]{0,120}?"count"\s*:\s*"?(\d+)"?/g;
    let m;
    while ((m = p1.exec(normalized)) !== null) {
      if (setCount(m[1], m[2])) updated[m[1]] = Number(m[2]);
    }

    // Pattern 2: "views":{"count":"678"} ... "rest_id":"12345..."
    const p2 = /"(?:views|ext_views)"\s*:\s*\{[^{}]{0,120}?"count"\s*:\s*"?(\d+)"?[\s\S]{0,1200}?"(?:rest_id|restId|id_str|idStr|tweetId)"\s*:\s*"(\d{10,22})"/g;
    while ((m = p2.exec(normalized)) !== null) {
      if (setCount(m[2], m[1])) updated[m[2]] = Number(m[1]);
    }

    // Pattern 3: camelCase viewCount near id
    const p3 = /"(?:rest_id|restId|id_str|idStr|tweetId|id)"\s*:\s*"(\d{10,22})"[\s\S]{0,1200}?"(?:viewCount|viewsCount|views_count)"\s*:\s*"?(\d+)"?/g;
    while ((m = p3.exec(normalized)) !== null) {
      if (setCount(m[1], m[2])) updated[m[1]] = Number(m[2]);
    }

    emitUpdates(updated);
  }

  function isTargetApiUrl(url) {
    if (typeof url !== "string") return false;
    return (
      url.includes("/i/api/") ||
      url.includes("/graphql/") ||
      url.includes("api.x.com") ||
      url.includes("api.twitter.com") ||
      url.includes("_rsc=")
    );
  }

  // Hook fetch
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (...args) {
      const req = args[0];
      const url = typeof req === "string" ? req : req && req.url;
      const promise = origFetch.apply(this, args);
      if (isTargetApiUrl(url)) {
        promise
          .then((res) => {
            if (!res || !res.ok) return;
            const ct = (res.headers && res.headers.get("content-type")) || "";
            if (ct.includes("json")) {
              res
                .clone()
                .json()
                .then((data) => extractFromObject(data))
                .catch(() => {});
            } else if (
              ct.includes("text/x-component") ||
              ct.includes("text/plain") ||
              ct.includes("javascript")
            ) {
              res
                .clone()
                .text()
                .then((txt) => extractFromRawText(txt))
                .catch(() => {});
            }
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xTlVcUrl = typeof url === "string" ? url : "";
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    if (isTargetApiUrl(this.__xTlVcUrl)) {
      this.addEventListener("load", function () {
        try {
          if (this.status >= 200 && this.status < 300) {
            if (this.responseType === "" || this.responseType === "text") {
              if (this.responseText) {
                try {
                  extractFromObject(JSON.parse(this.responseText));
                } catch (_) {
                  extractFromRawText(this.responseText);
                }
              }
            } else if (this.responseType === "json" && this.response) {
              extractFromObject(this.response);
            }
          }
        } catch (_) {}
      });
    }
    return origSend.apply(this, args);
  };

  // Fallback 1: Inspect React Fiber on both legacy and new-UI <article> elements
  function extractFromReactFiber(articleEl) {
    const fiberKey = Object.keys(articleEl).find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactProps$")
    );
    if (!fiberKey) return null;

    let node = articleEl[fiberKey];
    let steps = 0;
    while (node && steps < 30) {
      const props = node.memoizedProps || node;
      if (props && typeof props === "object") {
        const candidates = [
          props.tweet,
          props.post,
          props.focalTweet,
          props.data,
          props.entry,
          props.item,
          props.item && props.item.content && props.item.content.tweet,
          props.item && props.item.tweet,
          props.children && props.children.props && props.children.props.tweet,
          props.children && props.children.props && props.children.props.post
        ];
        for (const c of candidates) {
          if (!c || typeof c !== "object") continue;
          const id = extractTweetId(c);
          const count = extractViewCount(c);
          if (id && count !== undefined && count !== null) {
            setCount(id, count);
            return { id, count: Number(count) };
          }
        }
      }
      node = node.return;
      steps++;
    }
    return null;
  }

  // Fallback 2: Scan inline SSR <script> tags once for initial timeline tweets
  let ssrScanned = false;
  function scanInitialScripts() {
    if (ssrScanned) return;
    ssrScanned = true;
    const scripts = document.querySelectorAll("script:not([src])");
    for (const s of scripts) {
      if (s.textContent && s.textContent.length > 100) {
        extractFromRawText(s.textContent);
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanInitialScripts, { once: true });
  } else {
    scanInitialScripts();
  }

  window.addEventListener("x-tl-vc-probe", () => {
    scanInitialScripts();
    const articles = document.querySelectorAll("article");
    const found = {};
    for (const article of articles) {
      if (article.parentElement && article.parentElement.closest("article")) continue;
      const res = extractFromReactFiber(article);
      if (res) {
        found[res.id] = res.count;
      }
    }
    // Also flush cached values so content.js never misses early responses
    for (const [id, count] of cache.entries()) {
      found[id] = count;
    }
    emitUpdates(found);
  });
})();
