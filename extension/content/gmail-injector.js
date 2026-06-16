(function () {
  const COMPOSE_BODY_SELECTOR =
    'div[aria-label="Message Body"][contenteditable="true"], .Am.Al.editable';
  const TOOLBAR_SELECTOR = ".gU.Up, .aDh";
  let sidebarInjected = false;

  function candidateBodies(node) {
    const bodies = [];
    if (node.matches?.(COMPOSE_BODY_SELECTOR)) bodies.push(node);
    node.querySelectorAll?.(COMPOSE_BODY_SELECTOR).forEach((body) => bodies.push(body));
    return bodies;
  }

  function findToolbar(bodyEl) {
    const root =
      bodyEl.closest('div[role="dialog"]') ||
      bodyEl.closest(".M9") ||
      bodyEl.closest(".AD") ||
      bodyEl.parentElement;
    return root?.querySelector(TOOLBAR_SELECTOR) || null;
  }

  function injectCompose(bodyEl, attempt = 0) {
    const toolbar = findToolbar(bodyEl);
    if (!toolbar) {
      if (attempt < 20) setTimeout(() => injectCompose(bodyEl, attempt + 1), 250);
      return;
    }
    globalThis.OutreachKitCompose?.injectComposeToolbar(toolbar, bodyEl);
  }

  function scan(root = document) {
    candidateBodies(root).forEach((body) => injectCompose(body));

    if (!sidebarInjected && document.querySelector(".nH.bkL, div[role=main]")) {
      globalThis.OutreachKitSidebar?.injectSidebar();
      sidebarInjected = true;
    }
  }

  function observeGmail() {
    scan(document);
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) scan(node);
        });
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });

    let retries = 0;
    const interval = setInterval(() => {
      scan(document);
      retries += 1;
      if (retries > 20 || sidebarInjected) clearInterval(interval);
    }, 1000);
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    observeGmail();
  } else {
    window.addEventListener("DOMContentLoaded", observeGmail, { once: true });
  }
})();
