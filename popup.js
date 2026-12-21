const DEFAULT_SETTINGS = {
  enabled: true,
  format: "compact",
  locale: "ja"
};

const enabledEl = document.getElementById("enabled");
const formatEl = document.getElementById("format");
const localeEl = document.getElementById("locale");
const localeRow = document.getElementById("localeRow");

function syncVisibility() {
  localeRow.style.opacity = formatEl.value === "compact" ? "1" : "0.45";
  localeEl.disabled = formatEl.value !== "compact";
}

chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
  enabledEl.checked = Boolean(stored.enabled);
  formatEl.value = stored.format || "compact";
  localeEl.value = stored.locale || "ja";
  syncVisibility();
});

function save() {
  syncVisibility();
  chrome.storage.sync.set({
    enabled: enabledEl.checked,
    format: formatEl.value,
    locale: localeEl.value
  });
}

enabledEl.addEventListener("change", save);
formatEl.addEventListener("change", save);
localeEl.addEventListener("change", save);
