import "../config.js";

const CONFIG = globalThis.OUTREACHKIT_CONFIG || { BACKEND_URL: "http://localhost:8000" };
const TOKEN_REFRESH_ALARM = "outreachkit-token-refresh";
const UI_REFRESH_ALARM = "outreachkit-refresh";

function configuredChromeClientId() {
  const clientId = chrome.runtime.getManifest()?.oauth2?.client_id || "";
  if (!clientId || clientId.includes("YOUR_") || clientId.includes("PASTE_")) {
    throw new Error("Set oauth2.client_id in extension/manifest.json to your Chrome Extension OAuth client ID.");
  }
  return clientId;
}

function getAuthToken(interactive = false) {
  configuredChromeClientId();
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(new Error(chrome.runtime.lastError?.message || "Could not get Google token"));
        return;
      }
      resolve(token);
    });
  });
}

async function removeCachedToken(token) {
  if (!token) return;
  await chrome.identity.removeCachedAuthToken({ token });
}

async function connectGmail(interactive = false) {
  let token = await getAuthToken(interactive);
  let response = await fetch(`${CONFIG.BACKEND_URL}/auth/connect`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ access_token: token })
  });

  if (response.status === 401) {
    await removeCachedToken(token);
    token = await getAuthToken(interactive);
    response = await fetch(`${CONFIG.BACKEND_URL}/auth/connect`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ access_token: token })
    });
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.detail || "Could not connect Gmail");
  }
  return { ...payload, token };
}

async function refreshTokenQuietly() {
  try {
    await connectGmail(false);
  } catch (_error) {
    // Silent refresh is best-effort; the UI will ask interactively when needed.
  }
}

function createAlarms() {
  chrome.alarms.create(TOKEN_REFRESH_ALARM, { delayInMinutes: 1, periodInMinutes: 30 });
  chrome.alarms.create(UI_REFRESH_ALARM, { periodInMinutes: 5 });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ outreachkitInstalledAt: Date.now() });
  createAlarms();
  refreshTokenQuietly();
});

chrome.runtime.onStartup.addListener(() => {
  createAlarms();
  refreshTokenQuietly();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TOKEN_REFRESH_ALARM) {
    refreshTokenQuietly();
  }
  if (alarm.name === UI_REFRESH_ALARM) {
    chrome.runtime.sendMessage({ type: "OUTREACHKIT_REFRESH" }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "OUTREACHKIT_GET_AUTH_TOKEN") {
    getAuthToken(Boolean(message.interactive))
      .then((token) => sendResponse({ ok: true, token }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "OUTREACHKIT_CONNECT_GMAIL") {
    connectGmail(Boolean(message.interactive))
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "OUTREACHKIT_REMOVE_AUTH_TOKEN") {
    removeCachedToken(message.token)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});
