(() => {
  const DEFAULT_SETTINGS = {
    enabled: true,
    format: "compact", // "compact" | "exact"
    locale: "ja"       // "ja" | "en"
  };

  let settings = { ...DEFAULT_SETTINGS };
  const viewCounts = new Map();
  let renderScheduled = false;
  let lastProbeTime = 0;

  const ANALYTICS_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" class="x-tl-vc-icon">' +
    '<g><path d="M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z"></path></g>' +
    "</svg>";

  function formatCount(count, format, locale) {
    if (format === "exact") {
      return count.toLocaleString("en-US");
    }

    if (locale === "ja") {
      if (count >= 100000000) {
        const v = (count / 100000000).toFixed(1).replace(/\.0$/, "");
        return `${v}億`;
      }
      if (count >= 10000) {
        const v = (count / 10000).toFixed(1).replace(/\.0$/, "");
        return `${v}万`;
      }
      return count.toLocaleString("en-US");
    }

    // English compact
    if (count >= 1000000000) {
      return `${(count / 1000000000).toFixed(1).replace(/\.0$/, "")}B`;
    }
    if (count >= 1000000) {
      return `${(count / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
    }
    if (count >= 1000) {
      return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}K`;
    }
    return String(count);
  }

  function extractTweetInfo(article) {
    // Primary tweet timestamp link (avoids picking up quoted tweet status links)
    const timeEl = article.querySelector("time");
    if (timeEl) {
      const link = timeEl.closest('a[href*="/status/"]');
      if (link) {
        const m = link.getAttribute("href").match(/^\/([^/]+)\/status\/(\d+)/);
        if (m) return { user: m[1], id: m[2] };
      }
    }

    // Fallback: first status link that is not inside a quoted tweet container
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const link of links) {
      const href = link.getAttribute("href") || "";
      const m = href.match(/^\/([^/]+)\/status\/(\d+)$/);
      if (m) return { user: m[1], id: m[2] };
    }
    return null;
  }

  function findActionBar(article) {
    const groups = article.querySelectorAll('[role="group"]');
    for (const group of groups) {
      if (
        group.querySelector('[data-testid="reply"]') ||
        group.querySelector('[data-testid="like"]') ||
        group.querySelector('[data-testid="unlike"]')
      ) {
        return group;
      }
    }
    return null;
  }

  function isFocalDetailTweet(article, tweetId) {
    // On a tweet detail page, X natively shows views on the main focal tweet
    const pathMatch = window.location.pathname.match(/\/status\/(\d+)/);
    if (!pathMatch || pathMatch[1] !== tweetId) return false;
    // Focal tweet usually has tabindex="-1" or lacks a <time> inside the header link
    if (!article.querySelector('a[href*="/status/' + tweetId + '"] time')) {
      return true;
    }
    return false;
  }

  function removeAllBadges() {
    document.querySelectorAll(".x-tl-vc-wrapper").forEach((el) => el.remove());
  }

  function updateArticle(article) {
    if (!settings.enabled) return;

    const info = extractTweetInfo(article);
    if (!info) return;

    const { user, id } = info;
    if (isFocalDetailTweet(article, id)) return;

    const actionBar = findActionBar(article);
    if (!actionBar) return;

    // Skip if X natively renders an analytics link inside this action bar
    const nativeAnalytics = actionBar.querySelector('a[href$="/analytics"]:not(.x-tl-vc-link)');
    if (nativeAnalytics) return;

    const count = viewCounts.get(id);
    if (count === undefined) return;

    const displayText = formatCount(count, settings.format, settings.locale);
    const exactLabel = `${count.toLocaleString("en-US")} 件の表示`;

    let wrapper = actionBar.querySelector(".x-tl-vc-wrapper");
    if (wrapper) {
      const textEl = wrapper.querySelector(".x-tl-vc-text");
      const linkEl = wrapper.querySelector(".x-tl-vc-link");
      if (textEl && textEl.textContent !== displayText) {
        textEl.textContent = displayText;
      }
      if (linkEl && linkEl.title !== exactLabel) {
        linkEl.title = exactLabel;
        linkEl.setAttribute("aria-label", exactLabel);
      }
      return;
    }

    wrapper = document.createElement("div");
    wrapper.className = "x-tl-vc-wrapper";
    wrapper.dataset.tweetId = id;

    const link = document.createElement("a");
    link.className = "x-tl-vc-link";
    link.href = `/${user}/status/${id}/analytics`;
    link.title = exactLabel;
    link.setAttribute("aria-label", exactLabel);
    link.setAttribute("role", "link");
    link.innerHTML =
      `<div class="x-tl-vc-icon-wrap">${ANALYTICS_SVG}</div>` +
      `<span class="x-tl-vc-text">${displayText}</span>`;

    link.addEventListener("click", (e) => {
      e.stopPropagation();
    });

    wrapper.appendChild(link);

    // Insert right after the Like button container (where views used to sit)
    const likeBtn =
      actionBar.querySelector('[data-testid="like"]') ||
      actionBar.querySelector('[data-testid="unlike"]');
    const likeContainer = likeBtn ? likeBtn.closest('[role="group"] > div') : null;

    if (likeContainer && likeContainer.parentNode === actionBar) {
      actionBar.insertBefore(wrapper, likeContainer.nextSibling);
    } else {
      actionBar.appendChild(wrapper);
    }
  }

  function processAllArticles() {
    renderScheduled = false;
    if (!settings.enabled) {
      removeAllBadges();
      return;
    }

    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    let missingCount = false;

    for (const article of articles) {
      const info = extractTweetInfo(article);
      if (info && !viewCounts.has(info.id)) {
        missingCount = true;
      }
      updateArticle(article);
    }

    // If any visible tweet wasn't in our fetch/XHR map, trigger a throttled React Fiber probe
    const now = Date.now();
    if (missingCount && now - lastProbeTime > 1200) {
      lastProbeTime = now;
      window.dispatchEvent(new CustomEvent("x-tl-vc-probe"));
    }
  }

  function scheduleRender() {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(processAllArticles);
  }

  // Receive intercepted data from MAIN world
  window.addEventListener("x-tl-vc-data", (event) => {
    const data = event.detail;
    if (!data || typeof data !== "object") return;
    let changed = false;
    for (const [id, count] of Object.entries(data)) {
      if (viewCounts.get(id) !== count) {
        viewCounts.set(id, count);
        changed = true;
      }
    }
    if (changed) scheduleRender();
  });

  // Load and watch settings
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
      settings = { ...DEFAULT_SETTINGS, ...stored };
      scheduleRender();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      for (const [key, change] of Object.entries(changes)) {
        if (key in settings) {
          settings[key] = change.newValue;
        }
      }
      if (!settings.enabled) {
        removeAllBadges();
      } else {
        scheduleRender();
      }
    });
  }

  // Observe DOM changes as user scrolls timeline
  const observer = new MutationObserver(() => {
    scheduleRender();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  // Initial pass
  scheduleRender();
})();
