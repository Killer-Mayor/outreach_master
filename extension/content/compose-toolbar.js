(function () {
  const CONFIG = globalThis.OUTREACHKIT_CONFIG || { BACKEND_URL: "http://localhost:8000" };
  const stateByBody = new WeakMap();

  function findComposeRoot(bodyEl) {
    return (
      bodyEl.closest('div[role="dialog"]') ||
      bodyEl.closest(".M9") ||
      bodyEl.closest(".AD") ||
      bodyEl.parentElement
    );
  }

  function findSendButton(root) {
    const selectors = [
      'div[role="button"][data-tooltip^="Send"]',
      'div[role="button"][aria-label^="Send"]',
      ".T-I.J-J5-Ji.aoO"
    ];
    for (const selector of selectors) {
      const found = root.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  function getAuthToken(interactive) {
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

  async function authorizedFetch(url, options) {
    let token = await getAuthToken(true);
    let response = await fetch(url, withAuth(options, token));

    if (response.status === 401) {
      await chrome.identity.removeCachedAuthToken({ token });
      token = await getAuthToken(true);
      response = await fetch(url, withAuth(options, token));
    }

    return response;
  }

  function withAuth(options, token) {
    return {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`
      }
    };
  }

  function extractSubject(root) {
    return root.querySelector('[name="subjectbox"]')?.value || "";
  }

  function extractRecipients(root) {
    const emails = new Set();

    root.querySelectorAll("[email]").forEach((node) => {
      const email = node.getAttribute("email");
      if (email) emails.add(email);
    });

    root.querySelectorAll("[data-hovercard-id]").forEach((node) => {
      const email = node.getAttribute("data-hovercard-id");
      if (email && email.includes("@")) emails.add(email);
    });

    root.querySelectorAll("textarea[name=to], input[name=to]").forEach((node) => {
      String(node.value || "")
        .split(/[,\s;]+/)
        .filter((value) => value.includes("@"))
        .forEach((email) => emails.add(email));
    });

    return Array.from(emails).join(", ");
  }

  function showNotification(message, tone = "info") {
    const existing = document.querySelector(".outkit-notification");
    existing?.remove();

    const notice = document.createElement("div");
    notice.className = `outkit-notification outkit-notification-${tone}`;
    notice.textContent = message;
    document.body.appendChild(notice);
    setTimeout(() => notice.remove(), 3500);
  }

  function makeTrackId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (char) =>
      (
        Number(char) ^
        (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(char) / 4)))
      ).toString(16)
    );
  }

  async function handleTrackedSend(bodyEl) {
    const root = findComposeRoot(bodyEl);
    const subject = extractSubject(root);
    const to = extractRecipients(root);
    const body = bodyEl.innerHTML;

    if (!to) {
      showNotification("Add at least one recipient before sending.", "error");
      return;
    }

    const trackId = makeTrackId();
    const response = await authorizedFetch(`${CONFIG.BACKEND_URL}/send/single`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trackId, subject, body, to })
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.detail || "Tracked send failed");
    }

    showNotification("Sent with tracking.", "success");
  }

  function wireSendButton(bodyEl, attempt = 0) {
    const root = findComposeRoot(bodyEl);
    if (!root || root.dataset.outkitSendWired === "true") return;

    const sendButton = findSendButton(root);
    if (!sendButton) {
      if (attempt < 20) {
        setTimeout(() => wireSendButton(bodyEl, attempt + 1), 250);
      }
      return;
    }

    root.dataset.outkitSendWired = "true";
    sendButton.addEventListener(
      "click",
      async (event) => {
        const state = stateByBody.get(bodyEl);
        if (!state?.enabled) return;

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        sendButton.setAttribute("aria-disabled", "true");
        try {
          await handleTrackedSend(bodyEl);
        } catch (error) {
          showNotification(error.message || "Tracked send failed.", "error");
        } finally {
          sendButton.removeAttribute("aria-disabled");
        }
      },
      true
    );
  }

  function injectComposeToolbar(toolbarEl, bodyEl) {
    if (!toolbarEl || !bodyEl || toolbarEl.dataset.outkitInjected === "true") return;

    const wrapper = document.createElement("div");
    wrapper.className = "outkit-track-btn";
    wrapper.innerHTML = `
      <button class="outkit-toggle" type="button" aria-pressed="false" title="Track opens and clicks">
        <span class="outkit-eye-icon" aria-hidden="true"></span>
        <span class="outkit-label">Track</span>
        <span class="outkit-switch" data-enabled="false" aria-hidden="true">
          <span class="outkit-knob"></span>
        </span>
      </button>
    `;

    const toggleButton = wrapper.querySelector(".outkit-toggle");
    const switchEl = wrapper.querySelector(".outkit-switch");

    stateByBody.set(bodyEl, { enabled: false });
    toggleButton.addEventListener("click", () => {
      const current = stateByBody.get(bodyEl)?.enabled || false;
      const next = !current;
      stateByBody.set(bodyEl, { enabled: next });
      toggleButton.setAttribute("aria-pressed", String(next));
      switchEl.dataset.enabled = String(next);
      switchEl.classList.toggle("active", next);
    });

    toolbarEl.prepend(wrapper);
    toolbarEl.dataset.outkitInjected = "true";
    wireSendButton(bodyEl);
  }

  globalThis.OutreachKitCompose = { injectComposeToolbar };
})();
