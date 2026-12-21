(() => {
  if (window.__X_TL_VC_INJECTED__) return;
  window.__X_TL_VC_INJECTED__ = true;

  const MAX_CACHE_SIZE = 5000;
  const cache = new Map();
  window.__X_TL_VC_CACHE__ = cache;

  function setCount(tweetId, rawCount) {
    if (!tweetId || rawCount === undefined || rawCount === null) return false;
    const id = String(tweetId);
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

  function extractFromObject(root) {
    const updated = {};
    let hasUpdate = false;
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

      // Direct tweet object: { rest_id, views: { count } } or { id_str, ext_views: { count } }
      const id =
        node.rest_id ||
        node.id_str ||
        (node.legacy && node.legacy.id_str);

      const viewCount =
        (node.views && node.views.count) ??
        (node.ext_views && node.ext_views.count) ??
        node.views_count;

      if (id && viewCount !== undefined && viewCount !== null) {
        if (setCount(id, viewCount)) {
          updated[String(id)] = Number(viewCount);
          hasUpdate = true;
        }
      }

      // Traverse nested objects (handles TweetWithVisibilityResults, retweets, quotes, timelines)
      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const val = node[keys[i]];
        if (val && typeof val === "object") {
          stack.push(val);
        }
      }
    }

    if (hasUpdate) {
      window.dispatchEvent(
        new CustomEvent("x-tl-vc-data", { detail: updated })
      );
    }
  }

  function isTargetApiUrl(url) {
    if (typeof url !== "string") return false;
    return (
      url.includes("/i/api/graphql/") ||
      url.includes("/i/api/2/") ||
      url.includes("/i/api/1.1/")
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
            const ct = res.headers && res.headers.get("content-type");
            if (ct && !ct.includes("json")) return;
            res
              .clone()
              .json()
              .then((data) => extractFromObject(data))
              .catch(() => {});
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
                extractFromObject(JSON.parse(this.responseText));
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

  // Fallback: inspect React Fiber on visible <article data-testid="tweet"> elements
  function extractFromReactFiber(articleEl) {
    const fiberKey = Object.keys(articleEl).find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactProps$")
    );
    if (!fiberKey) return null;

    let node = articleEl[fiberKey];
    let steps = 0;
    while (node && steps < 25) {
      const props = node.memoizedProps || node;
      if (props && typeof props === "object") {
        const candidates = [
          props.tweet,
          props.focalTweet,
          props.data,
          props.item && props.item.content && props.item.content.tweet,
          props.children && props.children.props && props.children.props.tweet
        ];
        for (const c of candidates) {
          if (!c || typeof c !== "object") continue;
          const id = c.id_str || c.rest_id || (c.legacy && c.legacy.id_str);
          const count =
            (c.views && c.views.count) ??
            (c.ext_views && c.ext_views.count) ??
            c.views_count;
          if (id && count !== undefined && count !== null) {
            setCount(id, count);
            return { id: String(id), count: Number(count) };
          }
        }
      }
      node = node.return;
      steps++;
    }
    return null;
  }

  window.addEventListener("x-tl-vc-probe", () => {
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    const found = {};
    let hasNew = false;
    for (const article of articles) {
      const res = extractFromReactFiber(article);
      if (res) {
        found[res.id] = res.count;
        hasNew = true;
      }
    }
    // Also flush full cache snapshot if requested
    if (hasNew) {
      window.dispatchEvent(
        new CustomEvent("x-tl-vc-data", { detail: found })
      );
    }
  });
})();
