/**
 * background.js — Extension Service Worker (Manifest V3)
 *
 * Listens to webRequest events to capture network requests from all frames
 * (including cross-origin video player iframes) and forwards them to the content script.
 */

const requestTimes = new Map();

// Capture request start to calculate duration
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId >= 0 && details.url.includes('videoplayback')) {
      requestTimes.set(details.requestId, performance.now());
    }
  },
  { urls: ["<all_urls>"] }
);

/** Safely parse request size from URL query parameters. */
function getRequestSizeFromUrl(url) {
  try {
    const u = new URL(url);
    const range = u.searchParams.get('range');
    if (range) {
      const parts = range.split('-');
      if (parts.length === 2) {
        const start = parseInt(parts[0], 10);
        const end = parseInt(parts[1], 10);
        if (!isNaN(start) && !isNaN(end)) {
          return end - start + 1;
        }
      }
    }
    const clen = u.searchParams.get('clen');
    if (clen) {
      return parseInt(clen, 10);
    }
    // If it's a stream request and has no range parameter, it requests the entire file.
    // We return a high default size (1 GB) to prioritize full streams over ranged segments.
    return 1024 * 1024 * 1024; 
  } catch (_) {}
  return 0;
}

// Capture successful request completions
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId >= 0 && details.url.includes('videoplayback')) {
      const startTime = requestTimes.get(details.requestId);
      const duration = startTime ? Math.round(performance.now() - startTime) : 0;
      requestTimes.delete(details.requestId);

      // Safely extract request size from URL parameters (more reliable than headers due to MV3/CORS)
      const size = getRequestSizeFromUrl(details.url);

      chrome.tabs.sendMessage(details.tabId, {
        type: 'dfb:network-log',
        detail: {
          id: details.requestId,
          source: 'webRequest',
          method: details.method,
          url: details.url,
          status: details.statusCode,
          statusText: details.statusLine || 'OK',
          duration: duration,
          size: size || 0,
          responseBody: '(Binary or external request - body not captured)',
          timestamp: details.timeStamp
        }
      }).catch(() => {
        // Ignore errors when sending to tabs that don't have content script loaded
      });
    }
  },
  { urls: ["<all_urls>"] }
);

// Capture failed/blocked requests
chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    if (details.tabId >= 0 && details.url.includes('videoplayback')) {
      const startTime = requestTimes.get(details.requestId);
      const duration = startTime ? Math.round(performance.now() - startTime) : 0;
      requestTimes.delete(details.requestId);

      chrome.tabs.sendMessage(details.tabId, {
        type: 'dfb:network-log',
        detail: {
          id: details.requestId,
          source: 'webRequest',
          method: details.method,
          url: details.url,
          status: 0,
          statusText: 'Failed',
          duration: duration,
          size: 0,
          responseBody: '',
          error: details.error || 'Connection failed',
          timestamp: details.timeStamp
        }
      }).catch(() => {
        // Ignore errors
      });
    }
  },
  { urls: ["<all_urls>"] }
);

// Listen for direct download messages from content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'dfb:download') {
    chrome.downloads.download({
      url: message.url,
      filename: message.filename,
      saveAs: false
    }, (downloadId) => {
      if (chrome.runtime.lastError) {
        console.error('Download failed:', chrome.runtime.lastError.message);
      }
    });
  }
});
