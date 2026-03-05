(function bootstrap() {
  if (window.__leetsyncAutoPushInjected) {
    log("bridge already initialized");
    return;
  }

  window.__leetsyncAutoPushInjected = true;
  log("bootstrapping content script");

  window.addEventListener("message", handlePageMessage);
  injectBridge();
})();

function injectBridge() {
  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("injected.js");
  script.dataset.source = "leetsync-auto-push";
  script.async = false;
  script.onload = () => script.remove();
  (document.head || document.documentElement).appendChild(script);
  log("injected page bridge script", { src: script.src });
}

function handlePageMessage(event) {
  if (event.source !== window) {
    return;
  }

  const message = event.data;

  if (!message || message.source !== "leetsync-auto-push-page") {
    return;
  }

  if (message.type !== "LEETCODE_SUBMIT" && message.type !== "LEETCODE_ACCEPTED") {
    return;
  }

  if (!chrome?.runtime?.id) {
    log("extension context unavailable; refresh the page after reloading the extension", {
      type: message.type
    });
    return;
  }

  log("forwarding page event to background", {
    type: message.type,
    payload: message.payload
  });

  try {
    chrome.runtime.sendMessage(
      {
        type: message.type,
        payload: message.payload
      },
      (response) => {
        if (chrome.runtime.lastError) {
          log("background response error", {
            type: message.type,
            error: chrome.runtime.lastError.message
          });
          return;
        }

        log("background response received", {
          type: message.type,
          response
        });
      }
    );
  } catch (error) {
    log("failed to send message to background", {
      type: message.type,
      error: error.message
    });
  }
}

function log(message, details) {
  if (details === undefined) {
    console.info(`[LeetSync Auto Push][content] ${message}`);
    return;
  }

  console.info(`[LeetSync Auto Push][content] ${message}`, details);
}
