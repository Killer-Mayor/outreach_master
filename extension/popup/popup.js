(function () {
  const CONFIG = globalThis.OUTREACHKIT_CONFIG || { BACKEND_URL: "http://localhost:8000" };

  function $(id) {
    return document.getElementById(id);
  }

  function showStatus(message, tone) {
    const status = $("status");
    status.className = tone;
    status.textContent = message;
  }

  function clearStatus() {
    const status = $("status");
    status.className = "";
    status.textContent = "";
  }

  function configuredChromeClientId() {
    const clientId = chrome.runtime.getManifest()?.oauth2?.client_id || "";
    if (!clientId || clientId.includes("YOUR_") || clientId.includes("PASTE_")) {
      throw new Error("Set oauth2.client_id in extension/manifest.json to your Chrome Extension OAuth client ID.");
    }
    return clientId;
  }

  function getAuthToken(interactive) {
    configuredChromeClientId();
    return new Promise((resolve, reject) => {
      chrome.identity.getAuthToken({ interactive }, (token) => {
        if (chrome.runtime.lastError || !token) {
          reject(new Error(chrome.runtime.lastError?.message || "Could not sign in"));
          return;
        }
        resolve(token);
      });
    });
  }

  function withAuth(options, token) {
    return {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`
      }
    };
  }

  async function apiFetch(path, options = {}, interactive = false) {
    let token = await getAuthToken(interactive);
    let response = await fetch(`${CONFIG.BACKEND_URL}${path}`, withAuth(options, token));
    if (response.status === 401) {
      await chrome.identity.removeCachedAuthToken({ token });
      token = await getAuthToken(true);
      response = await fetch(`${CONFIG.BACKEND_URL}${path}`, withAuth(options, token));
    }
    return response;
  }

  async function connectToken(interactive) {
    let token = await getAuthToken(interactive);
    let response = await fetch(
      `${CONFIG.BACKEND_URL}/auth/connect`,
      withAuth(
        {
          method: "POST",
          body: JSON.stringify({ access_token: token })
        },
        token
      )
    );

    if (response.status === 401) {
      await chrome.identity.removeCachedAuthToken({ token });
      token = await getAuthToken(true);
      response = await fetch(
        `${CONFIG.BACKEND_URL}/auth/connect`,
        withAuth(
          {
            method: "POST",
            body: JSON.stringify({ access_token: token })
          },
          token
        )
      );
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.detail || "Could not connect Gmail.");
    }
    return payload;
  }

  function setGmailStatus(connected, email, message) {
    $("gmail-connect-title").textContent = connected ? "Gmail connected" : "Gmail not connected";
    $("gmail-connect-meta").textContent = connected
      ? `${email || "Your Gmail account"} is ready.`
      : message || "Connect the Gmail account OutreachKit should use.";
    $("connect-gmail-btn").textContent = connected ? "Reconnect Gmail" : "Connect Gmail";
  }

  async function refreshGmailStatus() {
    try {
      const response = await apiFetch("/auth/gmail/status", { method: "GET" });
      if (!response.ok) throw new Error("Could not check Gmail connection.");
      const data = await response.json();
      setGmailStatus(Boolean(data.connected), data.email);
    } catch (error) {
      setGmailStatus(false, "", error.message || "Sign in with Chrome and connect Gmail.");
    }
  }

  async function connectGmail() {
    clearStatus();
    $("connect-gmail-btn").disabled = true;
    $("connect-gmail-btn").textContent = "Connecting...";

    try {
      const data = await connectToken(true);
      setGmailStatus(true, data.email);
      showStatus("Gmail connected.", "success");
    } catch (error) {
      setGmailStatus(false, "", error.message || "Could not connect Gmail.");
      showStatus(error.message || "Could not connect Gmail.", "error");
    } finally {
      $("connect-gmail-btn").disabled = false;
    }
  }

  function openGmailCompose() {
    chrome.tabs.create({ url: "https://mail.google.com/mail/u/0/#inbox?compose=new" });
  }

  $("connect-gmail-btn").addEventListener("click", connectGmail);
  $("open-compose-btn").addEventListener("click", openGmailCompose);
  refreshGmailStatus();
})();
