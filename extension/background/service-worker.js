chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ outreachkitInstalledAt: Date.now() });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "outreachkit-refresh") {
    chrome.runtime.sendMessage({ type: "OUTREACHKIT_REFRESH" }).catch(() => {});
  }
});
