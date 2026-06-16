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
    const lines = csv
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length < 2) throw new Error("Add a header row and at least one recipient.");

    const headers = splitCsvLine(lines[0]).map((header) => header.trim());
    const emailIndex = headers.findIndex((header) => header.toLowerCase() === "email");
    if (emailIndex === -1) throw new Error("Recipients CSV must include an email column.");

    return lines.slice(1).map((line) => {
      const values = splitCsvLine(line);
      const email = values[emailIndex];
      if (!email) throw new Error("Every recipient row needs an email.");

      const variables = {};
      headers.forEach((header, index) => {
        if (index !== emailIndex && header) variables[header] = values[index] || "";
      });

      return { email, variables };
    });
  }

  function personalize(template, variables) {
    return String(template || "").replace(/{{\s*([A-Za-z0-9_.-]+)\s*}}/g, (match, key) =>
      Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : match
    );
  }

  function buildFollowupRules() {
    const subject = $("fu1-subject").value.trim();
    const body = $("fu1-body").value.trim();
    if (!subject && !body) return [];
    if (!subject || !body) throw new Error("Follow-up subject and body are both required.");

    return [
      {
        delay_days: Number($("fu1-days").value || 3),
        trigger: $("fu1-trigger").value,
        subject_template: subject,
        body_template: body
      }
    ];
  }

  function buildCampaignPayload() {
    const recipients = parseRecipients($("recipients").value);
    const name = $("campaign-name").value.trim();
    const subject = $("subject").value.trim();
    const body = $("body").value.trim();

    if (!name) throw new Error("Campaign name is required.");
    if (!subject) throw new Error("Subject line is required.");
    if (!body) throw new Error("Email body is required.");

    return {
      name,
      subject_template: subject,
      body_template: body,
      recipients,
      followup_rules: buildFollowupRules()
    };
  }

  function getAuthToken(interactive) {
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

  async function apiFetch(path, options) {
    let token = await getAuthToken(true);
    let response = await fetch(`${CONFIG.BACKEND_URL}${path}`, withAuth(options, token));
    if (response.status === 401) {
      await chrome.identity.removeCachedAuthToken({ token });
      token = await getAuthToken(true);
      response = await fetch(`${CONFIG.BACKEND_URL}${path}`, withAuth(options, token));
    }
    return response;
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

  async function sendCampaign() {
    clearStatus();
    const button = $("send-btn");
    button.disabled = true;
    button.textContent = "Sending...";

    try {
      const payload = buildCampaignPayload();
      const createResponse = await apiFetch("/send/campaign", {
        method: "POST",
        body: JSON.stringify(payload)
      });

      if (!createResponse.ok) {
        const error = await createResponse.json().catch(() => ({}));
        throw new Error(error.detail || "Campaign creation failed.");
      }

      const campaign = await createResponse.json();
      const sendResponse = await apiFetch("/send/campaign/send", {
        method: "POST",
        body: JSON.stringify({ campaign_id: campaign.campaign_id })
      });

      if (!sendResponse.ok) {
        const error = await sendResponse.json().catch(() => ({}));
        throw new Error(error.detail || "Campaign send failed.");
      }

      const result = await sendResponse.json();
      showStatus(`Campaign sent to ${result.sent} recipient${result.sent === 1 ? "" : "s"}.`, "success");
    } catch (error) {
      showStatus(error.message || "Could not send campaign.", "error");
    } finally {
      button.disabled = false;
      button.textContent = "Send Campaign";
    }
  }

  function previewFirstEmail() {
    clearStatus();
    try {
      const payload = buildCampaignPayload();
      const first = payload.recipients[0];
      const subject = personalize(payload.subject_template, first.variables);
      const body = personalize(payload.body_template, first.variables);
      const preview = $("preview");
      preview.className = "visible";
      preview.innerHTML = `
        <strong>${subject.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</strong>
        <div style="margin-top: 8px">${body}</div>
      `;
    } catch (error) {
      showStatus(error.message || "Could not build preview.", "error");
    }
  }

  $("send-btn").addEventListener("click", sendCampaign);
  $("preview-btn").addEventListener("click", previewFirstEmail);
})();
