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

  function findSubjectInput(root) {
    return root?.querySelector('[name="subjectbox"]') || null;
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

  function ensureState(bodyEl) {
    const current = stateByBody.get(bodyEl) || {};
    const next = {
      trackingEnabled: false,
      recipients: [],
      headers: [],
      panel: null,
      lastInsertTarget: bodyEl,
      ...current
    };
    stateByBody.set(bodyEl, next);
    return next;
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

  async function authorizedFetch(url, options) {
    let token = await getAuthToken(true);
    let response = await fetch(url, withAuth(options, token));

    if (response.status === 401) {
      await removeCachedAuthToken(token);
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

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function splitCsvLine(line) {
    const result = [];
    let current = "";
    let inQuotes = false;

    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      const next = line[index + 1];

      if (char === '"' && next === '"') {
        current += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }

    result.push(current.trim());
    return result;
  }

  function parseRecipients(csv) {
    const lines = String(csv || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length < 2) throw new Error("Add a header row and at least one recipient.");

    const headers = splitCsvLine(lines[0]).map((header) => header.trim());
    const emailIndex = headers.findIndex((header) => header.toLowerCase() === "email");
    if (emailIndex === -1) throw new Error("CSV must include an email column.");

    const recipients = lines.slice(1).map((line) => {
      const values = splitCsvLine(line);
      const email = values[emailIndex];
      if (!email) throw new Error("Every row needs an email.");

      const variables = {};
      headers.forEach((header, index) => {
        if (index !== emailIndex && header) variables[header] = values[index] || "";
      });

      return { email, variables };
    });

    return {
      headers: headers.filter((header, index) => index !== emailIndex && header),
      recipients
    };
  }

  function personalize(template, variables) {
    return String(template || "").replace(/{{\s*([A-Za-z0-9_.-]+)\s*}}/g, (match, key) =>
      Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : match
    );
  }

  function extractSubject(root) {
    return findSubjectInput(root)?.value || "";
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

  function setPanelStatus(panel, message, tone = "info") {
    const status = panel.querySelector(".outkit-merge-status");
    if (!status) return;
    status.textContent = message || "";
    status.dataset.tone = tone;
  }

  function insertTextIntoElement(target, text) {
    if (!target) return;

    if (target.matches?.("input, textarea")) {
      target.focus();
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      target.setRangeText(text, start, end, "end");
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }

    target.focus();
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !target.contains(selection.anchorNode)) {
      const range = document.createRange();
      range.selectNodeContents(target);
      range.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    document.execCommand("insertText", false, text);
  }

  function getInsertTarget(root, bodyEl, panel) {
    const active = document.activeElement;
    if (
      active &&
      panel.contains(active) &&
      active.matches("input[type='text'], textarea")
    ) {
      return active;
    }
    if (active && active === findSubjectInput(root)) return active;
    return ensureState(bodyEl).lastInsertTarget || bodyEl;
  }

  function renderVariables(panel, headers) {
    const container = panel.querySelector(".outkit-variable-list");
    if (!container) return;

    if (!headers.length) {
      container.innerHTML = '<span class="outkit-variable-empty">No variables</span>';
      return;
    }

    container.innerHTML = headers
      .map(
        (header) =>
          `<button class="outkit-variable-chip" type="button" data-variable="${escapeHtml(header)}">{{${escapeHtml(header)}}}</button>`
      )
      .join("");
  }

  function renderRecipientSelect(panel, recipients) {
    const select = panel.querySelector(".outkit-preview-recipient");
    if (!select) return;

    if (!recipients.length) {
      select.innerHTML = '<option value="">No recipients</option>';
      return;
    }

    select.innerHTML = recipients
      .map(
        (recipient, index) =>
          `<option value="${index}">${escapeHtml(recipient.email)}</option>`
      )
      .join("");
  }

  function refreshCsvState(bodyEl, panel) {
    const csv = panel.querySelector(".outkit-csv-text")?.value || "";
    const state = ensureState(bodyEl);
    const parsed = parseRecipients(csv);
    state.headers = parsed.headers;
    state.recipients = parsed.recipients;
    renderVariables(panel, state.headers);
    renderRecipientSelect(panel, state.recipients);
    panel.querySelector(".outkit-recipient-count").textContent = `${state.recipients.length} recipient${state.recipients.length === 1 ? "" : "s"}`;
    setPanelStatus(panel, "CSV loaded.", "success");
    updatePreview(bodyEl, panel);
  }

  function selectedPreviewRecipient(bodyEl, panel) {
    const state = ensureState(bodyEl);
    const index = Number(panel.querySelector(".outkit-preview-recipient")?.value || 0);
    return state.recipients[index] || state.recipients[0] || null;
  }

  function updatePreview(bodyEl, panel) {
    const root = findComposeRoot(bodyEl);
    const recipient = selectedPreviewRecipient(bodyEl, panel);
    const subjectPreview = panel.querySelector(".outkit-preview-subject");
    const bodyPreview = panel.querySelector(".outkit-preview-body");

    if (!recipient) {
      subjectPreview.textContent = "No recipient selected";
      bodyPreview.innerHTML = "";
      return;
    }

    const subject = personalize(extractSubject(root), recipient.variables);
    const body = personalize(bodyEl.innerHTML, recipient.variables);
    subjectPreview.textContent = subject || "(no subject)";
    bodyPreview.innerHTML = body || "<span>(empty body)</span>";
  }

  function buildFollowupRules(panel) {
    const enabled = panel.querySelector(".outkit-followup-enabled")?.checked;
    if (!enabled) return [];

    const subject = panel.querySelector(".outkit-followup-subject")?.value.trim() || "";
    const body = panel.querySelector(".outkit-followup-body")?.value.trim() || "";
    if (!subject || !body) throw new Error("Follow-up subject and body are required.");

    return [
      {
        delay_days: Number(panel.querySelector(".outkit-followup-days")?.value || 3),
        trigger: panel.querySelector(".outkit-followup-trigger")?.value || "no_reply",
        subject_template: subject,
        body_template: body
      }
    ];
  }

  function buildCampaignPayload(bodyEl, panel) {
    const root = findComposeRoot(bodyEl);
    const state = ensureState(bodyEl);
    const subject = extractSubject(root).trim();
    const body = bodyEl.innerHTML.trim();

    if (!state.recipients.length) refreshCsvState(bodyEl, panel);
    if (!subject) throw new Error("Add a Gmail subject.");
    if (!body) throw new Error("Add a Gmail body.");
    if (!state.recipients.length) throw new Error("Add recipients.");

    return {
      name: subject || `Gmail campaign ${new Date().toLocaleString()}`,
      subject_template: subject,
      body_template: body,
      recipients: state.recipients,
      followup_rules: buildFollowupRules(panel)
    };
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

  async function sendMergeCampaign(bodyEl, panel) {
    const sendButton = panel.querySelector(".outkit-send-merge");
    sendButton.disabled = true;
    sendButton.textContent = "Sending...";
    setPanelStatus(panel, "Creating campaign...", "info");

    try {
      const payload = buildCampaignPayload(bodyEl, panel);
      const createResponse = await authorizedFetch(`${CONFIG.BACKEND_URL}/send/campaign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (!createResponse.ok) {
        const error = await createResponse.json().catch(() => ({}));
        throw new Error(error.detail || "Campaign creation failed.");
      }

      const campaign = await createResponse.json();
      setPanelStatus(panel, "Sending emails...", "info");
      const sendResponse = await authorizedFetch(`${CONFIG.BACKEND_URL}/send/campaign/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaign_id: campaign.campaign_id })
      });

      if (!sendResponse.ok) {
        const error = await sendResponse.json().catch(() => ({}));
        throw new Error(error.detail || "Campaign send failed.");
      }

      const result = await sendResponse.json();
      const count = result.sent || 0;
      setPanelStatus(panel, `Sent ${count} email${count === 1 ? "" : "s"}.`, "success");
      showNotification(`Campaign sent to ${count} recipient${count === 1 ? "" : "s"}.`, "success");
    } catch (error) {
      setPanelStatus(panel, error.message || "Could not send campaign.", "error");
      showNotification(error.message || "Could not send campaign.", "error");
    } finally {
      sendButton.disabled = false;
      sendButton.textContent = "Send campaign";
    }
  }

  function makeMergePanel(bodyEl) {
    const panel = document.createElement("section");
    panel.className = "outkit-merge-panel";
    panel.innerHTML = `
      <div class="outkit-merge-header">
        <span>OutreachKit merge</span>
        <button class="outkit-merge-close" type="button" title="Close">X</button>
      </div>
      <div class="outkit-merge-body">
        <label class="outkit-merge-label">Recipients CSV</label>
        <input class="outkit-csv-file" type="file" accept=".csv,text/csv" />
        <textarea class="outkit-csv-text" spellcheck="false" placeholder="email,first_name,company"></textarea>
        <div class="outkit-merge-row">
          <button class="outkit-load-csv" type="button">Load CSV</button>
          <span class="outkit-recipient-count">0 recipients</span>
        </div>

        <label class="outkit-merge-label">Variables</label>
        <div class="outkit-variable-list"><span class="outkit-variable-empty">No variables</span></div>

        <div class="outkit-preview-head">
          <label class="outkit-merge-label">Preview</label>
          <select class="outkit-preview-recipient"><option value="">No recipients</option></select>
        </div>
        <div class="outkit-preview-box">
          <div class="outkit-preview-subject">No recipient selected</div>
          <div class="outkit-preview-body"></div>
        </div>

        <div class="outkit-followup-box">
          <label class="outkit-check-row">
            <input class="outkit-followup-enabled" type="checkbox" />
            <span>Follow-up</span>
          </label>
          <div class="outkit-followup-grid">
            <input class="outkit-followup-days" type="number" min="1" value="3" />
            <select class="outkit-followup-trigger">
              <option value="no_reply">No reply</option>
              <option value="no_open">No open</option>
            </select>
          </div>
          <input class="outkit-followup-subject outkit-merge-field" type="text" placeholder="Follow-up subject" />
          <textarea class="outkit-followup-body outkit-merge-field" placeholder="Follow-up body"></textarea>
        </div>

        <div class="outkit-merge-actions">
          <button class="outkit-refresh-preview" type="button">Refresh preview</button>
          <button class="outkit-send-merge" type="button">Send campaign</button>
        </div>
        <div class="outkit-merge-status" data-tone="info"></div>
      </div>
    `;

    panel.querySelector(".outkit-merge-close").addEventListener("click", () => {
      panel.remove();
      ensureState(bodyEl).panel = null;
    });

    panel.querySelector(".outkit-csv-file").addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.addEventListener("load", () => {
        panel.querySelector(".outkit-csv-text").value = String(reader.result || "");
        try {
          refreshCsvState(bodyEl, panel);
        } catch (error) {
          setPanelStatus(panel, error.message || "Could not read CSV.", "error");
        }
      });
      reader.readAsText(file);
    });

    panel.querySelector(".outkit-load-csv").addEventListener("click", () => {
      try {
        refreshCsvState(bodyEl, panel);
      } catch (error) {
        setPanelStatus(panel, error.message || "Could not load CSV.", "error");
      }
    });

    panel.querySelector(".outkit-variable-list").addEventListener("click", (event) => {
      const button = event.target.closest(".outkit-variable-chip");
      if (!button) return;
      const root = findComposeRoot(bodyEl);
      const target = getInsertTarget(root, bodyEl, panel);
      insertTextIntoElement(target, `{{${button.dataset.variable}}}`);
      updatePreview(bodyEl, panel);
    });

    panel.querySelector(".outkit-preview-recipient").addEventListener("change", () => {
      updatePreview(bodyEl, panel);
    });
    panel.querySelector(".outkit-refresh-preview").addEventListener("click", () => {
      updatePreview(bodyEl, panel);
    });
    panel.querySelector(".outkit-send-merge").addEventListener("click", () => {
      sendMergeCampaign(bodyEl, panel);
    });
    panel.addEventListener("focusin", (event) => {
      if (event.target.matches("input[type='text'], textarea")) {
        ensureState(bodyEl).lastInsertTarget = event.target;
      }
    });

    return panel;
  }

  function toggleMergePanel(bodyEl) {
    const state = ensureState(bodyEl);
    const root = findComposeRoot(bodyEl);

    if (state.panel?.isConnected) {
      state.panel.remove();
      state.panel = null;
      return;
    }

    const panel = makeMergePanel(bodyEl);
    state.panel = panel;

    const bodyContainer = bodyEl.closest(".Ar.Au") || bodyEl.parentElement;
    if (bodyContainer?.parentElement) {
      bodyContainer.parentElement.insertBefore(panel, bodyContainer.nextSibling);
    } else {
      root.appendChild(panel);
    }

    const subject = findSubjectInput(root);
    subject?.addEventListener("focus", () => {
      ensureState(bodyEl).lastInsertTarget = subject;
    });
    bodyEl.addEventListener("focus", () => {
      ensureState(bodyEl).lastInsertTarget = bodyEl;
    });
    bodyEl.addEventListener("input", () => updatePreview(bodyEl, panel));
    subject?.addEventListener("input", () => updatePreview(bodyEl, panel));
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
        const state = ensureState(bodyEl);
        if (!state.trackingEnabled) return;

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
    wrapper.className = "outkit-compose-tools";
    wrapper.innerHTML = `
      <button class="outkit-toggle" type="button" aria-pressed="false" title="Track opens and clicks">
        <span class="outkit-eye-icon" aria-hidden="true"></span>
        <span class="outkit-label">Track</span>
        <span class="outkit-switch" data-enabled="false" aria-hidden="true">
          <span class="outkit-knob"></span>
        </span>
      </button>
      <button class="outkit-merge-button" type="button" title="Mail merge">Merge</button>
    `;

    const toggleButton = wrapper.querySelector(".outkit-toggle");
    const switchEl = wrapper.querySelector(".outkit-switch");
    const mergeButton = wrapper.querySelector(".outkit-merge-button");

    ensureState(bodyEl);
    toggleButton.addEventListener("click", () => {
      const state = ensureState(bodyEl);
      const next = !state.trackingEnabled;
      state.trackingEnabled = next;
      toggleButton.setAttribute("aria-pressed", String(next));
      switchEl.dataset.enabled = String(next);
      switchEl.classList.toggle("active", next);
    });

    mergeButton.addEventListener("click", () => {
      toggleMergePanel(bodyEl);
    });

    toolbarEl.prepend(wrapper);
    toolbarEl.dataset.outkitInjected = "true";
    wireSendButton(bodyEl);
  }

  globalThis.OutreachKitCompose = { injectComposeToolbar };
})();
