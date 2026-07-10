/**
 * injector.js — runs in the page's MAIN world.
 *
 * Wraps window.fetch and XMLHttpRequest so every network request is captured
 * and forwarded to the isolated content script via a CustomEvent.
 *
 * Security notes:
 * - Only dispatches data; never reads or mutates cookies / credentials.
 * - Response bodies are truncated to 4 KB to avoid memory pressure.
 * - No innerHTML usage anywhere in this file.
 */
(function () {
  'use strict';

  const LOG_EVENT = 'dfb:network-log';
  const BODY_LIMIT = 4096; // bytes

  /** Safely stringify — falls back to raw text if not valid JSON. */
  function tryPretty(text) {
    if (!text) return '';
    const trimmed = text.slice(0, BODY_LIMIT);
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch (_) {
      return trimmed;
    }
  }

  /** Safely parse request size from URL query parameters. */
  function getRequestSizeFromUrl(url) {
    try {
      const u = new URL(url, window.location.href);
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

  /** Dispatch a structured log record to the content-script world. */
  function emit(record) {
    document.dispatchEvent(
      new CustomEvent(LOG_EVENT, { detail: record })
    );
  }

  /* ── Patch fetch ───────────────────────────────────────────── */
  const _fetch = window.fetch;

  window.fetch = async function (...args) {
    const t0 = performance.now();
    let method = 'GET';
    let url = '';

    try {
      const req = new Request(...args);
      method = req.method.toUpperCase();
      url = req.url;
    } catch (_) {
      url = String(args[0]);
    }

    try {
      const response = await _fetch.apply(this, args);
      const duration = Math.round(performance.now() - t0);

      // Clone so we don't consume the original body stream.
      // (Skip reading body for binary video/audio streams to avoid blocking the video playback)
      let responseBody = '';
      const isMedia = url.includes('videoplayback') || 
                      (response.headers && response.headers.get('content-type') && 
                       (response.headers.get('content-type').includes('video') || 
                        response.headers.get('content-type').includes('audio')));
      if (!isMedia) {
        try {
          const clone = response.clone();
          const raw = await clone.text();
          responseBody = tryPretty(raw);
          if (raw.length > BODY_LIMIT) responseBody += '\n\n… (truncated)';
        } catch (_) {}
      } else {
        responseBody = '(Binary media stream - body not captured)';
      }

      // Calculate size
      let size = 0;
      try {
        const clen = response.headers.get('content-length');
        if (clen) {
          size = parseInt(clen, 10);
        } else {
          const crange = response.headers.get('content-range');
          if (crange) {
            const match = crange.match(/bytes\s+(\d+)-(\d+)/);
            if (match) {
              size = parseInt(match[2], 10) - parseInt(match[1], 10) + 1;
            }
          }
        }
      } catch (_) {}

      if (!size || isNaN(size)) {
        size = getRequestSizeFromUrl(url);
      }

      emit({
        id: crypto.randomUUID(),
        source: 'fetch',
        method,
        url,
        status: response.status,
        statusText: response.statusText || '',
        duration,
        size: size || 0,
        responseBody,
        timestamp: Date.now(),
      });

      return response;
    } catch (err) {
      emit({
        id: crypto.randomUUID(),
        source: 'fetch',
        method,
        url,
        status: 0,
        statusText: 'Network Error',
        duration: Math.round(performance.now() - t0),
        size: 0,
        responseBody: '',
        error: err.message,
        timestamp: Date.now(),
      });
      throw err;
    }
  };

  /* ── Patch XMLHttpRequest ───────────────────────────────────── */
  const _XHR = window.XMLHttpRequest;

  function PatchedXHR() {
    const xhr = new _XHR();
    let _method = 'GET';
    let _url = '';
    let _t0 = 0;

    /* open — record method + url */
    const _open = xhr.open.bind(xhr);
    xhr.open = function (method, url, ...rest) {
      _method = (method || 'GET').toUpperCase();
      _url = String(url);
      return _open(method, url, ...rest);
    };

    /* send — attach listener then forward */
    const _send = xhr.send.bind(xhr);
    xhr.send = function (...rest) {
      _t0 = performance.now();

      xhr.addEventListener('loadend', function () {
        const duration = Math.round(performance.now() - _t0);
        let responseBody = '';
        try {
          responseBody = tryPretty(xhr.responseText);
          if (xhr.responseText.length > BODY_LIMIT)
            responseBody += '\n\n… (truncated)';
        } catch (_) {}

        // Calculate size
        let size = 0;
        try {
          const clen = xhr.getResponseHeader('content-length');
          if (clen) {
            size = parseInt(clen, 10);
          } else {
            const crange = xhr.getResponseHeader('content-range');
            if (crange) {
              const match = crange.match(/bytes\s+(\d+)-(\d+)/);
              if (match) {
                size = parseInt(match[2], 10) - parseInt(match[1], 10) + 1;
              }
            }
          }
        } catch (_) {}

        if (!size || isNaN(size)) {
          size = getRequestSizeFromUrl(_url);
        }

        emit({
          id: crypto.randomUUID(),
          source: 'xhr',
          method: _method,
          url: _url,
          status: xhr.status,
          statusText: xhr.statusText || '',
          duration,
          size: size || 0,
          responseBody,
          timestamp: Date.now(),
        });
      });

      return _send(...rest);
    };

    return xhr; // returning an object from a constructor uses this object
  }

  PatchedXHR.prototype = _XHR.prototype;
  window.XMLHttpRequest = PatchedXHR;
})();
