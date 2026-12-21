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

  function parseStatusHref(href) {
    if (typeof href !== "string") return null;
    const m = href.match(/\/([^/]+)\/status\/(\d+)/);
    if (!m) return null;
    return { user: m[1], id: m[2] };
  }

  function extractTweetInfo(article) {
    // 1. New 2026 UI: wrapper <div role="link" data-href="/user/status/id">
    const dataHrefWrapper = article.closest('[data-href*="/status/"]');
    if (dataHrefWrapper) {
      const info = parseStatusHref(dataHrefWrapper.getAttribute("data-href"));
      if (info) return info;
    }

    // 2. New 2026 UI: sibling hidden <a aria-hidden="true" href="/user/status/id">
    if (article.parentElement) {
      const siblingLink = article.parentElement.querySelector(':scope > a[href*="/status/"]');
      if (siblingLink) {
        const info = parseStatusHref(siblingLink.getAttribute("href"));
        if (info) return info;
      }
    }

    // 3. Legacy UI: <time> wrapped in <a href="/user/status/id">
    const timeEl = article.querySelector("time");
    if (timeEl && timeEl.closest("article") === article) {
      const link = timeEl.closest('a[href*="/status/"]');
      if (link) {
        const info = parseStatusHref(link.getAttribute("href"));
        if (info) return info;
      }
    }

    // 4. Fallback: direct status link belonging to this article (excluding nested quoted articles)
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const link of links) {
      if (link.closest("article") !== article) continue;
      if (link.closest('[data-slot="embedded-tweet-frame"]')) continue;
      const href = link.getAttribute("href") || "";
      if (/^\/[^/]+\/status\/\d+$/.test(href)) {
        const info = parseStatusHref(href);
        if (info) return info;
      }
    }

    return null;
  }

  function findActionBarAndAnchor(article) {
    // A. Legacy UI: [role="group"] with [data-testid="like"|"unlike"|"reply"]
    const groups = article.querySelectorAll('[role="group"]');
    for (const group of groups) {
      if (group.closest("article") !== article) continue;
      const likeBtn =
        group.querySelector('[data-testid="like"]') ||
        group.querySelector('[data-testid="unlike"]');
      const replyBtn = group.querySelector('[data-testid="reply"]');
      if (likeBtn || replyBtn) {
        const anchor = likeBtn ? likeBtn.closest('[role="group"] > div') : null;
        return {
          mode: "legacy",
          actionBar: group,
          anchor: anchor && anchor.parentNode === group ? anchor : null
        };
      }
    }

    // B. New 2026 Tailwind UI: [data-engagement-action="like"|"unlike"|"reply"]
    const newLike =
      article.querySelector('[data-engagement-action="like"]') ||
      article.querySelector('[data-engagement-action="unlike"]');
    const newReply = article.querySelector('[data-engagement-action="reply"]');
    const targetBtn =
      (newLike && newLike.closest("article") === article ? newLike : null) ||
      (newReply && newReply.closest("article") === article ? newReply : null);

    if (targetBtn && targetBtn.parentElement) {
      // Walk up at most 2 levels if the engagement item is wrapped in a single-child container
      let anchor = targetBtn;
      let bar = targetBtn.parentElement;
      if (bar.children.length === 1 && bar.parentElement) {
        anchor = bar;
        bar = bar.parentElement;
      }
      return {
        mode: "new",
        actionBar: bar,
        anchor: anchor && anchor.parentNode === bar ? anchor : null
      };
    }

    return null;
  }

  function isFocalDetailTweet(article, tweetId) {
    const pathMatch = window.location.pathname.match(/\/status\/(\d+)/);
    if (!pathMatch || pathMatch[1] !== tweetId) return false;
    // Legacy focal tweet has no <time> inside header link; New UI focal tweet has no data-href wrapper
    const hasLegacyTime = !!article.querySelector('a[href*="/status/' + tweetId + '"] time');
    const hasNewWrapper = !!article.closest('[data-href*="/status/' + tweetId + '"]');
    if (!hasLegacyTime && !hasNewWrapper) {
      return true;
    }
    return false;
  }

  function removeAllBadges() {
    document.querySelectorAll(".x-tl-vc-wrapper").forEach((el) => el.remove());
  }

  function updateArticle(article) {
    if (!settings.enabled) return;
    // Skip nested quoted tweets
    if (article.parentElement && article.parentElement.closest("article")) return;

    const info = extractTweetInfo(article);
    if (!info) return;

    const { user, id } = info;
    if (isFocalDetailTweet(article, id)) return;

    const barInfo = findActionBarAndAnchor(article);
    if (!barInfo) return;

    const { mode, actionBar, anchor } = barInfo;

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
    wrapper.className = `x-tl-vc-wrapper ${mode === "new" ? "x-tl-vc-new-ui" : "x-tl-vc-legacy-ui"}`;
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

    if (anchor && anchor.parentNode === actionBar) {
      actionBar.insertBefore(wrapper, anchor.nextSibling);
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

    const articles = document.querySelectorAll("article");
    let missingCount = false;

    for (const article of articles) {
      if (article.parentElement && article.parentElement.closest("article")) continue;
      const info = extractTweetInfo(article);
      if (info && !viewCounts.has(info.id)) {
        missingCount = true;
      }
      updateArticle(article);
    }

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

  const observer = new MutationObserver(() => {
    scheduleRender();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  // Trigger initial probe right away so early-loaded cache/SSR data is picked up
  window.dispatchEvent(new CustomEvent("x-tl-vc-probe"));
  scheduleRender();
})();
