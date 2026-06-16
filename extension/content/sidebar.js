(function () {
  const CONFIG = globalThis.OUTREACHKIT_CONFIG || { BACKEND_URL: "http://localhost:8000" };
  let cachedEmails = [];
  let gmailConnected = false;

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function runtimeRequest(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response?.ok) {
          reject(new Error(response?.error || "Extension background request failed"));
          return;
        }
        resolve(response);
      });
    });
  }

  async function getAuthToken(interactive) {
    const response = await runtimeRequest({
      type: "OUTREACHKIT_GET_AUTH_TOKEN",
      interactive
    });
    return response.token;
  }

  async function removeCachedAuthToken(token) {
    await runtimeRequest({
      type: "OUTREACHKIT_REMOVE_AUTH_TOKEN",
      token
    });
  }

  async function authorizedFetch(url) {
    let token = await getAuthToken(false);
    let response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 401) {
      await removeCachedAuthToken(token);
      token = await getAuthToken(true);
      response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    }
    return response;
  }

  function statusText(email) {
    if (email.click_count > 0) {
      return `<span class="outkit-badge-clicked">${email.click_count} click${email.click_count === 1 ? "" : "s"}</span>`;
    }
    if (email.open_count > 0) {
      return `<span class="outkit-badge-opened">Opened ${email.open_count}x</span>`;
    }
    return '<span class="outkit-badge-pending">Not opened</span>';
  }

  function renderEmailList(emails) {
    const list = document.getElementById("outkit-email-list");
    if (!list) return;

    if (!emails.length) {
      list.innerHTML =
        '<div class="outkit-empty">No tracked emails yet. Enable tracking from a compose window.</div>';
      return;
    }

    list.innerHTML = emails
      .map(
        (email) => `
          <div class="outkit-email-row">
            <div class="outkit-email-subject">${escapeHtml(email.subject || "(no subject)")}</div>
            <div class="outkit-email-meta">
              To: ${escapeHtml(email.recipient_email || "")} · ${statusText(email)}
            </div>
          </div>
        `
      )
      .join("");
  }

  function applySearch() {
    const input = document.getElementById("outkit-search");
    const query = input?.value.trim().toLowerCase() || "";
    if (!query) {
      renderEmailList(cachedEmails);
      return;
    }

    renderEmailList(
      cachedEmails.filter((email) =>
        [email.subject, email.recipient_email].some((value) =>
          String(value || "").toLowerCase().includes(query)
        )
      )
    );
  }

  async function loadTrackedEmails() {
    const list = document.getElementById("outkit-email-list");
    if (list) list.innerHTML = '<div class="outkit-empty">Loading...</div>';

    try {
      const response = await authorizedFetch(`${CONFIG.BACKEND_URL}/emails/tracked`);
      if (!response.ok) throw new Error("Could not load tracked emails");
      const data = await response.json();
      cachedEmails = data.emails || [];
      applySearch();
    } catch (error) {
      if (list) {
        list.innerHTML = `
          <div class="outkit-empty">
            <button id="outkit-sign-in" class="outkit-primary">Sign in</button>
          </div>
        `;
        document.getElementById("outkit-sign-in")?.addEventListener("click", async () => {
          await getAuthToken(true);
          await loadTrackedEmails();
        });
      }
    }
  }

  function renderGmailStatus(connected, email, message) {
    gmailConnected = connected;
    const status = document.getElementById("outkit-gmail-status");
    const button = document.getElementById("outkit-connect-gmail");
    if (!status || !button) return;

    status.classList.toggle("connected", connected);
    status.textContent = connected
      ? `Sending from ${email || "connected Gmail"}`
      : message || "Gmail not connected";
    button.textContent = connected ? "Reconnect Gmail" : "Connect Gmail";
  }

  async function loadGmailStatus() {
    try {
      const response = await authorizedFetch(`${CONFIG.BACKEND_URL}/auth/gmail/status`);
      if (!response.ok) throw new Error("Could not check Gmail");
      const data = await response.json();
      renderGmailStatus(Boolean(data.connected), data.email);
    } catch (error) {
      renderGmailStatus(false, "", "Sign in and connect Gmail");
    }
  }

  async function connectGmail() {
    renderGmailStatus(false, "", "Connecting Gmail...");
    try {
      const response = await runtimeRequest({
        type: "OUTREACHKIT_CONNECT_GMAIL",
        interactive: true
      });
      renderGmailStatus(true, response.email);
      await loadTrackedEmails();
    } catch (error) {
      renderGmailStatus(false, "", error.message || "Could not connect Gmail");
    }
  }

  function openGmailCompose() {
    const selectors = [
      '[gh="cm"]',
      '.T-I.T-I-KE.L3',
      'div[role="button"][aria-label^="Compose"]'
    ];
    const composeButton = selectors
      .map((selector) => document.querySelector(selector))
      .find(Boolean);

    if (composeButton) {
      composeButton.click();
    } else {
      window.location.hash = "inbox?compose=new";
    }
  }

  function injectSidebar() {
    const existing = document.getElementById("outkit-sidebar");
    if (existing) {
      existing.style.display = "flex";
      return;
    }

    const sidebar = document.createElement("aside");
    sidebar.id = "outkit-sidebar";
    sidebar.innerHTML = `
      <div class="outkit-sidebar-header">
        <span>OutreachKit</span>
        <div class="outkit-header-actions">
          <button id="outkit-refresh" class="outkit-icon-btn" type="button" title="Refresh">Refresh</button>
          <button id="outkit-sidebar-close" class="outkit-icon-btn" type="button" title="Close">Close</button>
        </div>
      </div>
      <div class="outkit-search-wrap">
        <input id="outkit-search" type="search" placeholder="Search tracked emails" />
      </div>
      <div id="outkit-email-list"></div>
      <div class="outkit-sidebar-footer">
        <div id="outkit-gmail-status" class="outkit-gmail-status">Checking Gmail...</div>
        <button id="outkit-connect-gmail" class="outkit-secondary" type="button">Connect Gmail</button>
        <button id="outkit-new-campaign" class="outkit-primary" type="button">Compose Campaign</button>
      </div>
    `;

    document.body.appendChild(sidebar);
    document.getElementById("outkit-sidebar-close").addEventListener("click", () => {
      sidebar.style.display = "none";
    });
    document.getElementById("outkit-refresh").addEventListener("click", loadTrackedEmails);
    document.getElementById("outkit-search").addEventListener("input", applySearch);
    document.getElementById("outkit-connect-gmail").addEventListener("click", connectGmail);
    document.getElementById("outkit-new-campaign").addEventListener("click", () => {
      openGmailCompose();
    });

    loadTrackedEmails();
    loadGmailStatus();
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "OUTREACHKIT_REFRESH") {
      loadTrackedEmails();
      loadGmailStatus();
    }
  });

  globalThis.OutreachKitSidebar = { injectSidebar };
})();
