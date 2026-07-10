/**
 * content.js — isolated world content script.
 *
 * Responsibilities:
 *  1. Listen for 'dfb:network-log' events dispatched by injector.js (MAIN world).
 *  2. Listen for messages from background.js (webRequest) for cross-origin frame requests.
 *  3. Accumulate a log store of all captured network requests (filtered for http/https).
 *  4. Inject the action button and the slide-in log panel inside a Shadow DOM.
 *  5. Render logs in the panel styled with Tailwind CSS.
 *
 * Security notes:
 * - Zero innerHTML / outerHTML / document.write usage.
 * - All text inserted via textContent.
 * - All structural HTML built with createElement + setAttribute.
 * - No external requests made.
 * - No credentials, cookies, or auth tokens are read or stored.
 */

(function () {
  'use strict';

  /* ── Constants ─────────────────────────────────────────────── */
  const LOG_EVENT = 'dfb:network-log';
  const MAX_LOGS = 500; // ring-buffer cap

  /* ── Log store ─────────────────────────────────────────────── */
  const logs = [];

  /** Deduplicate and add log records to store, updating panel in real time. */
  function addLog(record) {
    if (!record || !record.url) return;

    // Filter to only display videoplayback requests (Google Drive video streaming segments)
    if (!record.url.includes('videoplayback')) {
      return;
    }

    // Run stream detection first so we always update latest video/audio stream URL and sizes
    const recSize = record.size || 0;
    let isVideo = record.url.includes('mime=video');
    let isAudio = record.url.includes('mime=audio');

    // Fallback stream detection using itag for UMP streams
    if (!isVideo && !isAudio && record.url.includes('videoplayback')) {
      const itagType = getStreamTypeFromItag(record.url);
      if (itagType === 'audio') {
        isAudio = true;
      } else if (itagType === 'video') {
        isVideo = true;
      }
    }

    if (isVideo) {
      if (recSize >= maxVideoSize || !latestVideoUrl) {
        latestVideoUrl = record.url;
        latestPreparedVideoUrl = prepareStreamUrl(record.url);
        maxVideoSize = recSize;
        if (preparedVideoVal && preparedVideoCopyBtn) {
          preparedVideoVal.textContent = 'Direct stream URL captured';
          preparedVideoVal.classList.remove('text-slate-500');
          preparedVideoVal.classList.add('text-emerald-400');
          preparedVideoCopyBtn.removeAttribute('disabled');
          preparedVideoCopyBtn.classList.remove('opacity-30', 'cursor-not-allowed');
        }
        if (preparedVideoDownloadBtn) {
          preparedVideoDownloadBtn.removeAttribute('disabled');
          preparedVideoDownloadBtn.classList.remove('opacity-30', 'cursor-not-allowed', 'bg-indigo-600/15', 'border-indigo-500/20', 'text-indigo-400');
          preparedVideoDownloadBtn.classList.add('bg-indigo-600', 'border-indigo-500', 'text-white', 'hover:bg-indigo-500');
        }
        if (videoSizeBadge) {
          videoSizeBadge.textContent = formatSize(maxVideoSize);
          videoSizeBadge.classList.remove('hidden');
        }
        if (videoQualityBadge) {
          const qual = getQualityFromItag(record.url);
          if (qual) {
            videoQualityBadge.textContent = qual;
            videoQualityBadge.classList.remove('hidden');
          } else {
            videoQualityBadge.classList.add('hidden');
          }
        }
        updateMergeButtons();
      }
    } else if (isAudio) {
      if (recSize >= maxAudioSize || !latestAudioUrl) {
        latestAudioUrl = record.url;
        latestPreparedAudioUrl = prepareStreamUrl(record.url);
        maxAudioSize = recSize;
        if (preparedAudioVal && preparedAudioCopyBtn) {
          preparedAudioVal.textContent = 'Direct stream URL captured';
          preparedAudioVal.classList.remove('text-slate-500');
          preparedAudioVal.classList.add('text-amber-400');
          preparedAudioCopyBtn.removeAttribute('disabled');
          preparedAudioCopyBtn.classList.remove('opacity-30', 'cursor-not-allowed');
        }
        if (preparedAudioDownloadBtn) {
          preparedAudioDownloadBtn.removeAttribute('disabled');
          preparedAudioDownloadBtn.classList.remove('opacity-30', 'cursor-not-allowed', 'bg-indigo-600/15', 'border-indigo-500/20', 'text-indigo-400');
          preparedAudioDownloadBtn.classList.add('bg-indigo-600', 'border-indigo-500', 'text-white', 'hover:bg-indigo-500');
        }
        if (audioSizeBadge) {
          audioSizeBadge.textContent = formatSize(maxAudioSize);
          audioSizeBadge.classList.remove('hidden');
        }
        if (audioQualityBadge) {
          const qual = getQualityFromItag(record.url);
          if (qual) {
            audioQualityBadge.textContent = qual;
            audioQualityBadge.classList.remove('hidden');
          } else {
            audioQualityBadge.classList.add('hidden');
          }
        }
        updateMergeButtons();
      }
    }

    // Check if we have a duplicate request captured in the last 2 seconds
    const isDup = logs.some(
      (r) =>
        r.method === record.method &&
        r.url === record.url &&
        Math.abs(r.timestamp - record.timestamp) < 2000
    );

    if (record.source === 'webRequest') {
      // Discard background logs if we already have detailed page-world logs
      if (isDup) return;
    } else {
      // If we got a background log first, replace it with the detailed page-world log
      const idx = logs.findIndex(
        (r) =>
          r.source === 'webRequest' &&
          r.method === record.method &&
          r.url === record.url &&
          Math.abs(r.timestamp - record.timestamp) < 2000
      );
      if (idx !== -1) {
        logs[idx] = record;
        if (panel && !panel.classList.contains('translate-x-[105%]')) {
          renderLogs(currentFilter);
        }
        return;
      }
    }

    logs.push(record);
    if (logs.length > MAX_LOGS) logs.shift();

    // If panel is open, render live.
    if (panel && !panel.classList.contains('translate-x-[105%]')) {
      if (currentFilter) {
        // Filter active — full re-render so search matches stay accurate.
        renderLogs(currentFilter);
      } else {
        // No filter — prepend a single animated card.
        prependCard(record);
        if (logCountBadge) logCountBadge.textContent = String(logs.length);

        // If the user has scrolled away from the top, show the pill.
        if (logList && logList.scrollTop > 80) {
          pendingNew++;
          showScrollIndicator();
        } else if (logList) {
          // At the top — scroll to 0 to reveal the new card.
          logList.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
    }
  }

  /** 1. Accumulate incoming log records from the MAIN world (injector.js). */
  document.addEventListener(LOG_EVENT, function (e) {
    if (!e.detail) return;
    addLog(e.detail);
  });

  /** 2. Accumulate incoming log records from the Background Script (webRequest). */
  chrome.runtime.onMessage.addListener(function (message) {
    if (message && message.type === 'dfb:network-log') {
      addLog(message.detail);
    }
  });

  /* ── State ─────────────────────────────────────────────────── */
  let panel = null;
  let logList = null;
  let filterInput = null;
  let logCountBadge = null;
  let scrollIndicator = null;
  let currentFilter = '';
  let pendingNew = 0; // new-log count while user is scrolled away from top
  let shadowRoot = null;

  let latestVideoUrl = '';
  let latestPreparedVideoUrl = '';
  let latestAudioUrl = '';
  let latestPreparedAudioUrl = '';
  let maxVideoSize = 0;
  let maxAudioSize = 0;
  let videoSizeBadge = null;
  let videoQualityBadge = null;
  let preparedVideoVal = null;
  let preparedVideoCopyBtn = null;
  let preparedVideoDownloadBtn = null;
  let audioSizeBadge = null;
  let audioQualityBadge = null;
  let preparedAudioVal = null;
  let preparedAudioCopyBtn = null;
  let preparedAudioDownloadBtn = null;
  let downloadBothBtn = null;
  let ffmpegLocalBtn = null;

  /** Pretty print byte count. */
  function formatSize(bytes) {
    if (!bytes || isNaN(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  /** Detect stream type from itag query parameter. */
  function getStreamTypeFromItag(url) {
    try {
      const u = new URL(url, window.location.href);
      const itagStr = u.searchParams.get('itag');
      if (itagStr) {
        const itag = parseInt(itagStr, 10);
        // Common audio-only itags
        const audioItags = [139, 140, 141, 249, 250, 251, 171, 172];
        if (audioItags.includes(itag)) {
          return 'audio';
        }
        return 'video';
      }
    } catch (_) { }
    return null;
  }

  /** Get human-readable stream quality from itag query parameter. */
  function getQualityFromItag(url) {
    try {
      const u = new URL(url, window.location.href);
      const itag = u.searchParams.get('itag');
      if (itag) {
        const qualities = {
          137: "1080p",
          136: "720p",
          135: "480p",
          134: "360p",
          133: "240p",
          160: "144p",
          298: "720p60",
          299: "1080p60",
          264: "1440p",
          266: "2160p",
          139: "48kbps AAC",
          140: "128kbps AAC",
          141: "256kbps AAC",
          249: "50kbps Opus",
          250: "70kbps Opus",
          251: "160kbps Opus",
          171: "128kbps Vorbis",
          172: "192kbps Vorbis",
        };
        return qualities[itag] || `Quality ${itag}`;
      }
    } catch (_) { }
    return '';
  }

  /** Prepare direct stream URL (video/audio) by stripping range, ump, and srfvp parameters. */
  function prepareStreamUrl(url) {
    if (!url) return '';
    let cleaned = url;
    cleaned = cleaned.replace(/([?&])range=[^&]*&?/, '$1');
    cleaned = cleaned.replace(/([?&])ump=[^&]*&?/, '$1');
    cleaned = cleaned.replace(/([?&])srfvp=[^&]*&?/, '$1');
    cleaned = cleaned.replace(/[?&]$/, '');
    cleaned = cleaned.replace(/&&+/g, '&');
    cleaned = cleaned.replace(/\?&/g, '?');

    // Append &ump to the end
    if (!cleaned.includes('ump')) {
      cleaned += (cleaned.includes('?') ? '&' : '?') + 'ump';
    }
    return cleaned;
  }

  /** Automatically compute sanitized filename based on tab title and stream type/quality. */
  function getSuggestedFilename(type, url) {
    let baseName = 'video';
    try {
      let title = document.title || 'video';
      if (title.endsWith(' - Google Drive')) {
        title = title.slice(0, -15);
      }
      const extensions = ['.mp4', '.mkv', '.avi', '.mov', '.mp3', '.m4a', '.webm', '.flv'];
      for (const ext of extensions) {
        if (title.toLowerCase().endsWith(ext)) {
          title = title.slice(0, -ext.length);
          break;
        }
      }
      baseName = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'video';
    } catch (e) {
      baseName = 'video';
    }

    const qual = getQualityFromItag(url);
    const suffix = qual ? `_${qual.replace(/\s+/g, '_')}` : `_${type}`;
    const ext = type === 'audio' ? 'm4a' : 'mp4';
    return `${baseName}${suffix}.${ext}`;
  }

  /** Update download-both and copy-ffmpeg-command buttons state depending on stream availability. */
  function updateMergeButtons() {
    const bothAvailable = latestPreparedVideoUrl && latestPreparedAudioUrl;
    if (bothAvailable) {
      if (downloadBothBtn) {
        downloadBothBtn.removeAttribute('disabled');
        downloadBothBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      }
      if (ffmpegLocalBtn) {
        ffmpegLocalBtn.removeAttribute('disabled');
        ffmpegLocalBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      }
    } else {
      if (downloadBothBtn) {
        downloadBothBtn.setAttribute('disabled', 'true');
        downloadBothBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
      if (ffmpegLocalBtn) {
        ffmpegLocalBtn.setAttribute('disabled', 'true');
        ffmpegLocalBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
    }
  }

  /* ── Helper: safe text node ────────────────────────────────── */
  function txt(str) {
    return document.createTextNode(String(str));
  }

  /* ── Helper: createElement shorthand with class support ────── */
  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    for (const child of children) {
      if (typeof child === 'string') node.appendChild(txt(child));
      else if (child instanceof Node) node.appendChild(child);
    }
    return node;
  }

  /* ── Status colour helper ──────────────────────────────────── */
  function statusClass(status) {
    if (status >= 200 && status < 300) return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
    if (status >= 300 && status < 400) return 'bg-amber-500/10 text-amber-400 border-amber-500/20';
    if (status >= 400 && status < 500) return 'bg-orange-500/10 text-orange-400 border-orange-500/20';
    if (status >= 500) return 'bg-red-500/10 text-red-400 border-red-500/20';
    return 'bg-slate-500/10 text-slate-400 border-slate-500/20';
  }

  /* ── Method colour helper ──────────────────────────────────── */
  function methodClass(method) {
    const map = {
      GET: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
      POST: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
      PUT: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
      PATCH: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
      DELETE: 'bg-red-500/10 text-red-400 border-red-500/20',
    };
    return map[method] || 'bg-slate-500/10 text-slate-400 border-slate-500/20';
  }

  /* ── Format timestamp ──────────────────────────────────────── */
  function formatTime(ts) {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour12: false }) +
      '.' + String(d.getMilliseconds()).padStart(3, '0');
  }

  /* ── Format URL: show only path + query ───────────────────── */
  function shortUrl(url) {
    try {
      const u = new URL(url);
      return u.pathname + (u.search ? u.search : '');
    } catch (_) {
      return url;
    }
  }

  /* ── Build a single log entry card ────────────────────────── */
  function buildLogCard(record) {
    const card = el('div', { class: 'border border-white/5 rounded-lg overflow-hidden bg-white/[0.03] transition-all duration-150 hover:border-white/10 origin-top' });

    // Natural height — py-2.5 gives comfortable padding, no fixed height.
    const summary = el('div', { class: 'flex items-center gap-2.5 px-3 py-2.5 cursor-pointer select-none hover:bg-white/[0.02]' });

    // Method badge
    const methodBadge = el('span', {
      class: 'inline-flex items-center justify-center h-5 min-w-[44px] px-1.5 rounded text-[10px] font-bold tracking-[0.5px] uppercase flex-shrink-0 border ' + methodClass(record.method),
    });
    methodBadge.textContent = record.method;

    // Status badge
    const statusBadge = el('span', {
      class: 'inline-flex items-center justify-center h-5 min-w-[34px] px-1 rounded text-[10px] font-bold tracking-[0.5px] uppercase flex-shrink-0 border ' + statusClass(record.status),
    });
    statusBadge.textContent = record.status ? String(record.status) : 'ERR';

    // URL
    const urlSpan = el('span', { class: 'flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[11px] text-slate-400' });
    urlSpan.textContent = shortUrl(record.url);
    urlSpan.setAttribute('title', record.url);

    // Size
    const sizeSpan = el('span', { class: 'text-[11px] text-slate-400 whitespace-nowrap tabular-nums bg-white/[0.04] px-1.5 py-0.5 rounded border border-white/5' });
    sizeSpan.textContent = formatSize(record.size);

    // Duration
    const dur = el('span', { class: 'text-[11px] text-slate-500 whitespace-nowrap tabular-nums' });
    dur.textContent = record.duration + ' ms';

    // Timestamp
    const time = el('span', { class: 'text-[10px] text-slate-600 whitespace-nowrap tabular-nums' });
    time.textContent = formatTime(record.timestamp);

    // Expand chevron
    const chevron = el('span', { class: 'text-[16px] text-slate-600 transition-transform duration-200 flex-shrink-0 leading-none' });
    chevron.textContent = '›';

    // Quality (if available)
    const qual = getQualityFromItag(record.url);
    let qualSpan = null;
    if (qual) {
      const isVideo = record.url.includes('mime=video') || getStreamTypeFromItag(record.url) === 'video';
      const badgeBg = isVideo ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-amber-500/10 text-amber-400 border-amber-500/20';
      qualSpan = el('span', { class: 'text-[9px] font-bold px-1.5 py-0.5 rounded border uppercase tracking-wider flex-shrink-0 ' + badgeBg });
      qualSpan.textContent = qual;
    }

    summary.appendChild(methodBadge);
    summary.appendChild(statusBadge);
    if (qualSpan) summary.appendChild(qualSpan);
    summary.appendChild(urlSpan);
    summary.appendChild(sizeSpan);
    summary.appendChild(dur);
    summary.appendChild(time);
    summary.appendChild(chevron);

    /* ── Detail panel (hidden until expanded) ─────────────────── */
    // Start hidden via display:none — toggled by style.display in click handler.
    const detail = el('div', { class: 'px-3 pb-3 pt-2 border-t border-white/5 flex flex-col gap-1.5 bg-black/20' });
    detail.style.display = 'none';

    // Full URL row
    const urlRow = el('div', { class: 'flex items-start gap-3 py-0.5' });
    const urlLabel = el('span', { class: 'flex-shrink-0 w-16 text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-0.5' });
    urlLabel.textContent = 'URL';
    const urlVal = el('code', { class: 'font-mono text-[10.5px] text-indigo-300 break-all leading-normal' });
    urlVal.textContent = record.url;
    urlRow.appendChild(urlLabel);
    urlRow.appendChild(urlVal);
    detail.appendChild(urlRow);

    // Source row (fetch / xhr / webRequest)
    const srcRow = el('div', { class: 'flex items-start gap-3 py-0.5' });
    const srcLabel = el('span', { class: 'flex-shrink-0 w-16 text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-0.5' });
    srcLabel.textContent = 'Source';
    const srcVal = el('span', { class: 'text-[12px] text-slate-300' });
    srcVal.textContent = record.source.toUpperCase();
    srcRow.appendChild(srcLabel);
    srcRow.appendChild(srcVal);
    detail.appendChild(srcRow);

    // Status text row
    if (record.statusText) {
      const stRow = el('div', { class: 'flex items-start gap-3 py-0.5' });
      const stLabel = el('span', { class: 'flex-shrink-0 w-16 text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-0.5' });
      stLabel.textContent = 'Status';
      const stVal = el('span', { class: 'text-[12px] text-slate-300' });
      stVal.textContent = record.status + ' ' + record.statusText;
      stRow.appendChild(stLabel);
      stRow.appendChild(stVal);
      detail.appendChild(stRow);
    }

    // Error row
    if (record.error) {
      const errRow = el('div', { class: 'flex items-start gap-3 py-0.5' });
      const errLabel = el('span', { class: 'flex-shrink-0 w-16 text-[10px] font-bold uppercase tracking-wider text-red-400 pt-0.5' });
      errLabel.textContent = 'Error';
      const errVal = el('span', { class: 'text-[12px] text-red-300 font-semibold' });
      errVal.textContent = record.error;
      errRow.appendChild(errLabel);
      errRow.appendChild(errVal);
      detail.appendChild(errRow);
    }

    // Response body
    if (record.responseBody) {
      const bodyLabel = el('div', { class: 'mt-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500' });
      bodyLabel.textContent = 'Response Body';
      const pre = el('pre', { class: 'mt-1 p-2.5 bg-black/30 border border-white/5 rounded-md font-mono text-[10.5px] text-lime-400 overflow-x-auto max-h-[220px] overflow-y-auto leading-relaxed dfb-scrollbar' });
      pre.textContent = record.responseBody;
      detail.appendChild(bodyLabel);
      detail.appendChild(pre);
    }

    /* ── Toggle expand on summary click ──────────────────────── */
    summary.addEventListener('click', function () {
      const isOpen = detail.style.display !== 'none';
      if (isOpen) {
        detail.style.display = 'none';
        chevron.classList.remove('rotate-90', 'text-indigo-400');
        card.classList.remove('border-indigo-500/30', 'bg-indigo-500/[0.04]');
      } else {
        detail.style.display = 'flex';
        detail.style.flexDirection = 'column';
        detail.style.gap = '6px';
        chevron.classList.add('rotate-90', 'text-indigo-400');
        card.classList.add('border-indigo-500/30', 'bg-indigo-500/[0.04]');
      }
    });

    card.appendChild(summary);
    card.appendChild(detail);
    return card;
  }

  /* ── Prepend a single card with entrance animation ────────── */
  function prependCard(record) {
    if (!logList) return;
    const empty = logList.querySelector('.dfb-empty');
    if (empty) empty.remove();

    const card = buildLogCard(record);
    card.classList.add('dfb-card-enter');
    logList.insertBefore(card, logList.firstChild);

    card.addEventListener('animationend', function () {
      card.classList.remove('dfb-card-enter');
    }, { once: true });
  }

  /* ── Scroll indicator ("↑ N new") ─────────────────────────── */
  function showScrollIndicator() {
    if (!scrollIndicator) return;
    const label = scrollIndicator.querySelector('.dfb-scroll-indicator-text');
    if (label) label.textContent = '↑ ' + pendingNew + ' new';
    scrollIndicator.classList.remove('opacity-0', 'translate-y-2.5', 'pointer-events-none');
  }

  function hideScrollIndicator() {
    pendingNew = 0;
    if (scrollIndicator) {
      scrollIndicator.classList.add('opacity-0', 'translate-y-2.5', 'pointer-events-none');
    }
  }

  /* ── Render / re-render the log list ──────────────────────── */
  function renderLogs(filter) {
    // Sync detected streams UI status on render with maximum size
    let maxVideoLog = null;
    let maxAudioLog = null;
    for (const r of logs) {
      let isVideo = r.url.includes('mime=video');
      let isAudio = r.url.includes('mime=audio');

      // Fallback stream detection using itag for UMP streams
      if (!isVideo && !isAudio && r.url.includes('videoplayback')) {
        const itagType = getStreamTypeFromItag(r.url);
        if (itagType === 'audio') {
          isAudio = true;
        } else if (itagType === 'video') {
          isVideo = true;
        }
      }

      if (isVideo) {
        if (!maxVideoLog || (r.size || 0) > (maxVideoLog.size || 0)) {
          maxVideoLog = r;
        }
      } else if (isAudio) {
        if (!maxAudioLog || (r.size || 0) > (maxAudioLog.size || 0)) {
          maxAudioLog = r;
        }
      }
    }

    if (maxVideoLog) {
      latestVideoUrl = maxVideoLog.url;
      latestPreparedVideoUrl = prepareStreamUrl(maxVideoLog.url);
      maxVideoSize = maxVideoLog.size || 0;
      if (videoSizeBadge) {
        videoSizeBadge.textContent = formatSize(maxVideoSize);
        videoSizeBadge.classList.remove('hidden');
      }
      if (videoQualityBadge) {
        const qual = getQualityFromItag(maxVideoLog.url);
        if (qual) {
          videoQualityBadge.textContent = qual;
          videoQualityBadge.classList.remove('hidden');
        } else {
          videoQualityBadge.classList.add('hidden');
        }
      }
      if (preparedVideoVal && preparedVideoCopyBtn) {
        preparedVideoVal.textContent = 'Direct stream URL captured';
        preparedVideoVal.classList.remove('text-slate-500');
        preparedVideoVal.classList.add('text-emerald-400');
        preparedVideoCopyBtn.removeAttribute('disabled');
        preparedVideoCopyBtn.classList.remove('opacity-30', 'cursor-not-allowed');
      }
      if (preparedVideoDownloadBtn) {
        preparedVideoDownloadBtn.removeAttribute('disabled');
        preparedVideoDownloadBtn.classList.remove('opacity-30', 'cursor-not-allowed', 'bg-indigo-600/15', 'border-indigo-500/20', 'text-indigo-400');
        preparedVideoDownloadBtn.classList.add('bg-indigo-600', 'border-indigo-500', 'text-white', 'hover:bg-indigo-500');
      }
    } else {
      if (videoSizeBadge) {
        videoSizeBadge.classList.add('hidden');
      }
      if (videoQualityBadge) {
        videoQualityBadge.classList.add('hidden');
      }
      if (preparedVideoVal) {
        preparedVideoVal.textContent = 'Waiting for video playback...';
        preparedVideoVal.classList.add('text-slate-500');
        preparedVideoVal.classList.remove('text-emerald-400');
      }
      if (preparedVideoCopyBtn) {
        preparedVideoCopyBtn.setAttribute('disabled', 'true');
        preparedVideoCopyBtn.classList.add('opacity-30', 'cursor-not-allowed');
      }
      if (preparedVideoDownloadBtn) {
        preparedVideoDownloadBtn.setAttribute('disabled', 'true');
        preparedVideoDownloadBtn.classList.add('opacity-30', 'cursor-not-allowed', 'bg-indigo-600/15', 'border-indigo-500/20', 'text-indigo-400');
        preparedVideoDownloadBtn.classList.remove('bg-indigo-600', 'border-indigo-500', 'text-white', 'hover:bg-indigo-500');
      }
    }

    if (maxAudioLog) {
      latestAudioUrl = maxAudioLog.url;
      latestPreparedAudioUrl = prepareStreamUrl(maxAudioLog.url);
      maxAudioSize = maxAudioLog.size || 0;
      if (audioSizeBadge) {
        audioSizeBadge.textContent = formatSize(maxAudioSize);
        audioSizeBadge.classList.remove('hidden');
      }
      if (audioQualityBadge) {
        const qual = getQualityFromItag(maxAudioLog.url);
        if (qual) {
          audioQualityBadge.textContent = qual;
          audioQualityBadge.classList.remove('hidden');
        } else {
          audioQualityBadge.classList.add('hidden');
        }
      }
      if (preparedAudioVal && preparedAudioCopyBtn) {
        preparedAudioVal.textContent = 'Direct stream URL captured';
        preparedAudioVal.classList.remove('text-slate-500');
        preparedAudioVal.classList.add('text-amber-400');
        preparedAudioCopyBtn.removeAttribute('disabled');
        preparedAudioCopyBtn.classList.remove('opacity-30', 'cursor-not-allowed');
      }
      if (preparedAudioDownloadBtn) {
        preparedAudioDownloadBtn.removeAttribute('disabled');
        preparedAudioDownloadBtn.classList.remove('opacity-30', 'cursor-not-allowed', 'bg-indigo-600/15', 'border-indigo-500/20', 'text-indigo-400');
        preparedAudioDownloadBtn.classList.add('bg-indigo-600', 'border-indigo-500', 'text-white', 'hover:bg-indigo-500');
      }
    } else {
      if (audioSizeBadge) {
        audioSizeBadge.classList.add('hidden');
      }
      if (audioQualityBadge) {
        audioQualityBadge.classList.add('hidden');
      }
      if (preparedAudioVal) {
        preparedAudioVal.textContent = 'Waiting for audio playback...';
        preparedAudioVal.classList.add('text-slate-500');
        preparedAudioVal.classList.remove('text-amber-400');
      }
      if (preparedAudioCopyBtn) {
        preparedAudioCopyBtn.setAttribute('disabled', 'true');
        preparedAudioCopyBtn.classList.add('opacity-30', 'cursor-not-allowed');
      }
      if (preparedAudioDownloadBtn) {
        preparedAudioDownloadBtn.setAttribute('disabled', 'true');
        preparedAudioDownloadBtn.classList.add('opacity-30', 'cursor-not-allowed', 'bg-indigo-600/15', 'border-indigo-500/20', 'text-indigo-400');
        preparedAudioDownloadBtn.classList.remove('bg-indigo-600', 'border-indigo-500', 'text-white', 'hover:bg-indigo-500');
      }
    }

    updateMergeButtons();

    if (!logList) return;
    hideScrollIndicator();
    logList.replaceChildren(); // clears safely

    const q = filter ? filter.toLowerCase() : '';
    const filtered = q
      ? logs.filter(
        (r) =>
          r.url.toLowerCase().includes(q) ||
          r.method.toLowerCase().includes(q) ||
          String(r.status).includes(q)
      )
      : logs;

    // Update count badge
    if (logCountBadge) {
      logCountBadge.textContent = String(filtered.length);
    }

    if (filtered.length === 0) {
      const empty = el('div', { class: 'dfb-empty' });
      empty.textContent =
        logs.length === 0
          ? 'No network requests captured yet. Interact with the page to generate traffic.'
          : 'No requests match your filter.';
      logList.appendChild(empty);
      return;
    }

    // Render newest first, stagger entrance animation.
    for (let i = filtered.length - 1; i >= 0; i--) {
      const card = buildLogCard(filtered[i]);
      card.classList.add('dfb-card-enter');
      const delay = Math.min((filtered.length - 1 - i) * 30, 300);
      card.style.animationDelay = delay + 'ms';
      logList.appendChild(card);
      card.addEventListener('animationend', function () {
        card.classList.remove('dfb-card-enter');
        card.style.animationDelay = '';
      }, { once: true });
    }
  }

  /* ── Build the slide-in log panel ─────────────────────────── */
  function buildPanel() {
    const p = el('div', { id: 'dfb-panel', class: 'dfb-panel-transition dfb-panel-hidden dfb-scrollbar' });

    /* Header */
    const header = el('div', { class: 'dfb-panel-header' });

    const titleWrap = el('div', { class: 'dfb-panel-title-wrap' });
    const title = el('h2', { class: 'dfb-panel-title' });
    title.textContent = 'Detected Streams';
    titleWrap.appendChild(title);

    const actions = el('div', { class: 'dfb-panel-actions' });

    // Clear button
    const clearBtn = el('button', {
      class: 'dfb-panel-btn-clear',
      type: 'button',
      title: 'Clear logs',
      'aria-label': 'Clear logs',
    });
    clearBtn.textContent = '🗑 Clear';
    clearBtn.addEventListener('click', function () {
      logs.length = 0;
      latestVideoUrl = '';
      latestPreparedVideoUrl = '';
      latestAudioUrl = '';
      latestPreparedAudioUrl = '';
      maxVideoSize = 0;
      maxAudioSize = 0;
      if (videoSizeBadge) {
        videoSizeBadge.classList.add('hidden');
      }
      if (videoQualityBadge) {
        videoQualityBadge.classList.add('hidden');
      }
      if (preparedVideoVal) {
        preparedVideoVal.textContent = 'Waiting for video playback...';
        preparedVideoVal.classList.add('text-slate-500');
        preparedVideoVal.classList.remove('text-indigo-400');
      }
      if (preparedVideoCopyBtn) {
        preparedVideoCopyBtn.setAttribute('disabled', 'true');
        preparedVideoCopyBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
      if (preparedVideoDownloadBtn) {
        preparedVideoDownloadBtn.setAttribute('disabled', 'true');
        preparedVideoDownloadBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
      if (audioSizeBadge) {
        audioSizeBadge.classList.add('hidden');
      }
      if (audioQualityBadge) {
        audioQualityBadge.classList.add('hidden');
      }
      if (preparedAudioVal) {
        preparedAudioVal.textContent = 'Waiting for audio playback...';
        preparedAudioVal.classList.add('text-slate-500');
        preparedAudioVal.classList.remove('text-indigo-400');
      }
      if (preparedAudioCopyBtn) {
        preparedAudioCopyBtn.setAttribute('disabled', 'true');
        preparedAudioCopyBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
      if (preparedAudioDownloadBtn) {
        preparedAudioDownloadBtn.setAttribute('disabled', 'true');
        preparedAudioDownloadBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
      if (downloadBothBtn) {
        downloadBothBtn.setAttribute('disabled', 'true');
        downloadBothBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
      if (ffmpegLocalBtn) {
        ffmpegLocalBtn.setAttribute('disabled', 'true');
        ffmpegLocalBtn.classList.add('opacity-50', 'cursor-not-allowed');
      }
      renderLogs(currentFilter);
    });

    // Close button
    const closeBtn = el('button', {
      class: 'dfb-panel-btn-close',
      type: 'button',
      title: 'Close panel',
      'aria-label': 'Close panel',
    });
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', closePanel);

    actions.appendChild(clearBtn);
    actions.appendChild(closeBtn);

    header.appendChild(titleWrap);
    header.appendChild(actions);

    /* Detected Streams Card */
    const streamsCard = el('div', { class: 'dfb-card' });
    const streamsTitle = el('div', { class: 'dfb-card-title' });
    streamsTitle.textContent = 'Streams Available';
    streamsCard.appendChild(streamsTitle);

    const videoIconHtml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="w-4 h-4" stroke-linecap="round" stroke-linejoin="round"><path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/></svg>';
    const audioIconHtml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="w-4 h-4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
    const copyIconHtml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-4 h-4" stroke-linecap="round" stroke-linejoin="round"><rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>';
    const downloadIconHtml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-4 h-4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>';

    const parser = new DOMParser();
    function parseSvg(html) {
      return parser.parseFromString(html, 'image/svg+xml').documentElement;
    }

    function triggerCopiedState(btn, originalIconHtml) {
      const checkIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="w-4 h-4 text-emerald-400" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
      btn.replaceChildren();
      btn.appendChild(parseSvg(checkIcon));
      btn.classList.add('border-emerald-500/30', 'bg-emerald-500/10');

      setTimeout(() => {
        btn.replaceChildren();
        btn.appendChild(parseSvg(originalIconHtml));
        btn.classList.remove('border-emerald-500/30', 'bg-emerald-500/10');
      }, 2000);
    }

    // Video Row (Direct Stream)
    const preparedVideoRow = el('div', { class: 'dfb-stream-row' });

    // Video Left side: Avatar + Info
    const videoLeft = el('div', { class: 'dfb-stream-row-left' });
    const videoAvatar = el('div', { class: 'dfb-avatar dfb-avatar-video' });
    videoAvatar.appendChild(parseSvg(videoIconHtml));

    const videoInfo = el('div', { class: 'dfb-stream-info' });

    const videoTitleLine = el('div', { class: 'dfb-stream-title-line' });
    const videoTitle = el('span', { class: 'dfb-stream-title' });
    videoTitle.textContent = 'VIDEO STREAM';
    videoTitleLine.appendChild(videoTitle);

    videoQualityBadge = el('span', { class: 'dfb-badge dfb-badge-video hidden' });
    videoSizeBadge = el('span', { class: 'dfb-badge dfb-badge-size hidden' });
    videoTitleLine.appendChild(videoQualityBadge);
    videoTitleLine.appendChild(videoSizeBadge);

    preparedVideoVal = el('span', { class: 'dfb-stream-val' });
    preparedVideoVal.textContent = 'Waiting for video playback...';

    videoInfo.appendChild(videoTitleLine);
    videoInfo.appendChild(preparedVideoVal);
    videoLeft.appendChild(videoAvatar);
    videoLeft.appendChild(videoInfo);

    // Video Right side: Action Buttons
    const videoRight = el('div', { class: 'dfb-stream-row-right' });

    preparedVideoCopyBtn = el('button', {
      class: 'dfb-action-btn-copy',
      type: 'button',
      title: 'Copy stream URL',
    });
    preparedVideoCopyBtn.setAttribute('disabled', 'true');
    preparedVideoCopyBtn.appendChild(parseSvg(copyIconHtml));
    preparedVideoCopyBtn.addEventListener('click', () => {
      if (latestPreparedVideoUrl) {
        navigator.clipboard.writeText(latestPreparedVideoUrl);
        triggerCopiedState(preparedVideoCopyBtn, copyIconHtml);
      }
    });

    preparedVideoDownloadBtn = el('button', {
      class: 'dfb-action-btn-download',
      type: 'button',
      title: 'Download stream',
    });
    preparedVideoDownloadBtn.setAttribute('disabled', 'true');
    preparedVideoDownloadBtn.appendChild(parseSvg(downloadIconHtml));
    preparedVideoDownloadBtn.addEventListener('click', () => {
      if (latestPreparedVideoUrl) {
        const filename = getSuggestedFilename('video', latestPreparedVideoUrl);
        chrome.runtime.sendMessage({ type: 'dfb:download', url: latestPreparedVideoUrl, filename });
      }
    });

    videoRight.appendChild(preparedVideoCopyBtn);
    videoRight.appendChild(preparedVideoDownloadBtn);

    preparedVideoRow.appendChild(videoLeft);
    preparedVideoRow.appendChild(videoRight);
    streamsCard.appendChild(preparedVideoRow);

    // Audio Row (Direct Stream)
    const preparedAudioRow = el('div', { class: 'dfb-stream-row' });

    // Audio Left side: Avatar + Info
    const audioLeft = el('div', { class: 'dfb-stream-row-left' });
    const audioAvatar = el('div', { class: 'dfb-avatar dfb-avatar-audio' });
    audioAvatar.appendChild(parseSvg(audioIconHtml));

    const audioInfo = el('div', { class: 'dfb-stream-info' });

    const audioTitleLine = el('div', { class: 'dfb-stream-title-line' });
    const audioTitle = el('span', { class: 'dfb-stream-title' });
    audioTitle.textContent = 'AUDIO STREAM';
    audioTitleLine.appendChild(audioTitle);

    audioQualityBadge = el('span', { class: 'dfb-badge dfb-badge-audio hidden' });
    audioSizeBadge = el('span', { class: 'dfb-badge dfb-badge-size dfb-badge-size-audio hidden' });
    audioTitleLine.appendChild(audioQualityBadge);
    audioTitleLine.appendChild(audioSizeBadge);

    preparedAudioVal = el('span', { class: 'dfb-stream-val' });
    preparedAudioVal.textContent = 'Waiting for audio playback...';

    audioInfo.appendChild(audioTitleLine);
    audioInfo.appendChild(preparedAudioVal);
    audioLeft.appendChild(audioAvatar);
    audioLeft.appendChild(audioInfo);

    // Audio Right side: Action Buttons
    const audioRight = el('div', { class: 'dfb-stream-row-right' });

    preparedAudioCopyBtn = el('button', {
      class: 'dfb-action-btn-copy',
      type: 'button',
      title: 'Copy stream URL',
    });
    preparedAudioCopyBtn.setAttribute('disabled', 'true');
    preparedAudioCopyBtn.appendChild(parseSvg(copyIconHtml));
    preparedAudioCopyBtn.addEventListener('click', () => {
      if (latestPreparedAudioUrl) {
        navigator.clipboard.writeText(latestPreparedAudioUrl);
        triggerCopiedState(preparedAudioCopyBtn, copyIconHtml);
      }
    });

    preparedAudioDownloadBtn = el('button', {
      class: 'dfb-action-btn-download',
      type: 'button',
      title: 'Download stream',
    });
    preparedAudioDownloadBtn.setAttribute('disabled', 'true');
    preparedAudioDownloadBtn.appendChild(parseSvg(downloadIconHtml));
    preparedAudioDownloadBtn.addEventListener('click', () => {
      if (latestPreparedAudioUrl) {
        const filename = getSuggestedFilename('audio', latestPreparedAudioUrl);
        chrome.runtime.sendMessage({ type: 'dfb:download', url: latestPreparedAudioUrl, filename });
      }
    });

    audioRight.appendChild(preparedAudioCopyBtn);
    audioRight.appendChild(preparedAudioDownloadBtn);

    preparedAudioRow.appendChild(audioLeft);
    preparedAudioRow.appendChild(audioRight);
    streamsCard.appendChild(preparedAudioRow);

    /* Download & Merge Card */
    const downloadCard = el('div', { class: 'dfb-card' });
    const downloadTitle = el('div', { class: 'dfb-card-title' });
    downloadTitle.textContent = 'Download & Merge Streams';
    downloadCard.appendChild(downloadTitle);

    // Download Both Button
    const dlBothRow = el('div', { class: 'dfb-download-row' });
    const dlBothLabel = el('div', { class: 'dfb-download-label' });
    dlBothLabel.textContent = 'Browser Download';
    downloadBothBtn = el('button', {
      class: 'dfb-btn-primary',
      type: 'button',
    });
    downloadBothBtn.setAttribute('disabled', 'true');
    downloadBothBtn.textContent = 'Download both streams (video.mp4 & audio.m4a)';
    downloadBothBtn.addEventListener('click', () => {
      if (latestPreparedVideoUrl && latestPreparedAudioUrl) {
        const videoFilename = getSuggestedFilename('video', latestPreparedVideoUrl);
        const audioFilename = getSuggestedFilename('audio', latestPreparedAudioUrl);
        chrome.runtime.sendMessage({ type: 'dfb:download', url: latestPreparedVideoUrl, filename: videoFilename });
        chrome.runtime.sendMessage({ type: 'dfb:download', url: latestPreparedAudioUrl, filename: audioFilename });
      }
    });
    dlBothRow.appendChild(dlBothLabel);
    dlBothRow.appendChild(downloadBothBtn);
    downloadCard.appendChild(dlBothRow);

    // FFmpeg Local Command Button
    const ffmpegLocalRow = el('div', { class: 'dfb-download-row' });
    const ffmpegLocalLabel = el('div', { class: 'dfb-download-label' });
    ffmpegLocalLabel.textContent = 'FFmpeg Command (Local Files Merge)';
    const ffmpegLocalDesc = el('div', { class: 'dfb-download-desc' });
    ffmpegLocalDesc.textContent = 'Merges downloaded files in your local directory.';
    ffmpegLocalBtn = el('button', {
      class: 'dfb-btn-secondary',
      type: 'button',
    });
    ffmpegLocalBtn.setAttribute('disabled', 'true');
    ffmpegLocalBtn.textContent = 'Copy Local Merge Command';
    ffmpegLocalBtn.addEventListener('click', () => {
      const videoFilename = latestPreparedVideoUrl ? getSuggestedFilename('video', latestPreparedVideoUrl) : 'video.mp4';
      const audioFilename = latestPreparedAudioUrl ? getSuggestedFilename('audio', latestPreparedAudioUrl) : 'audio.m4a';
      let outName = 'output.mp4';
      try {
        let title = document.title || 'video';
        if (title.endsWith(' - Google Drive')) {
          title = title.slice(0, -15);
        }
        const extensions = ['.mp4', '.mkv', '.avi', '.mov', '.mp3', '.m4a', '.webm', '.flv'];
        for (const ext of extensions) {
          if (title.toLowerCase().endsWith(ext)) {
            title = title.slice(0, -ext.length);
            break;
          }
        }
        outName = (title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'video') + '_merged.mp4';
      } catch (e) {}

      const cmd = `ffmpeg -i "${videoFilename}" -i "${audioFilename}" -c copy "${outName}"`;
      navigator.clipboard.writeText(cmd);
      ffmpegLocalBtn.textContent = 'Copied Command!';
      setTimeout(() => { ffmpegLocalBtn.textContent = 'Copy Local Merge Command'; }, 2000);
    });
    ffmpegLocalRow.appendChild(ffmpegLocalLabel);
    ffmpegLocalRow.appendChild(ffmpegLocalDesc);
    ffmpegLocalRow.appendChild(ffmpegLocalBtn);
    downloadCard.appendChild(ffmpegLocalRow);

    // Chrono Download Manager details
    const chronoRow = el('div', { class: 'dfb-download-row', style: 'margin-top: 8px; border-top: 1px solid rgba(255, 255, 255, 0.05); padding-top: 8px;' });
    const chronoLabel = el('div', { class: 'dfb-download-label' });
    chronoLabel.textContent = 'High-Speed Segmented Downloads';
    const chronoDesc = el('div', { class: 'dfb-download-desc' });
    chronoDesc.textContent = 'For ultra-fast multi-threaded downloads without authorization/403 errors, we recommend installing ';
    const chronoLink = el('a', {
      href: 'https://chromewebstore.google.com/detail/chrono-download-manager/mciiogijmgnkpcbfedhgimpoofbplcee',
      target: '_blank',
      style: 'color: #818cf8; text-decoration: underline;'
    });
    chronoLink.textContent = 'Chrono Download Manager';
    chronoDesc.appendChild(chronoLink);
    chronoDesc.appendChild(document.createTextNode(' from the Chrome Web Store. It inherits your browser login cookies automatically.'));
    chronoRow.appendChild(chronoLabel);
    chronoRow.appendChild(chronoDesc);
    downloadCard.appendChild(chronoRow);



    p.appendChild(header);
    p.appendChild(streamsCard);
    p.appendChild(downloadCard);

    return p;
  }

  /* ── Open / close helpers ──────────────────────────────────── */
  function openPanel() {
    panel.classList.remove('dfb-panel-hidden');
    currentFilter = '';
    pendingNew = 0;
    if (filterInput) filterInput.value = '';
    renderLogs('');
    if (logList) logList.scrollTop = 0;
  }

  function closePanel() {
    panel.classList.add('dfb-panel-hidden');
  }

  /* ── Build the toggle button ───────────────────────────────── */
  function buildButton() {
    const btn = el('button', {
      id: 'dfb-action-btn',
      type: 'button',
      title: 'Show Network Logs',
      'aria-label': 'Show Network Logs',
      class: 'dfb-btn-enter'
    });

    /* SVG icon (built safely via DOMParser) */
    const svgSrc =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ' +
      'fill="none" stroke="currentColor" stroke-width="2" ' +
      'style="width: 16px; height: 16px; flex-shrink: 0;" ' +
      'stroke-linecap="round" stroke-linejoin="round">' +
      '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>' +
      '</svg>';
    const doc = new DOMParser().parseFromString(svgSrc, 'image/svg+xml');
    btn.appendChild(doc.documentElement);

    const label = el('span', { style: 'line-height: 1;' });
    label.textContent = 'Detected Streams';
    btn.appendChild(label);

    btn.addEventListener('click', function () {
      const isOpen = !panel.classList.contains('dfb-panel-hidden');
      if (isOpen) {
        closePanel();
      } else {
        openPanel();
      }
    });

    return btn;
  }

  /* ── Bootstrap ─────────────────────────────────────────────── */
  function init() {
    if (document.getElementById('dfb-panel-host')) return; // guard

    // 1. Create and inject Overlay Panel Shadow Host
    const panelHost = document.createElement('div');
    panelHost.setAttribute('id', 'dfb-panel-host');
    document.body.appendChild(panelHost);

    const panelShadow = panelHost.attachShadow({ mode: 'open' });
    const panelStyle = document.createElement('style');
    panelShadow.appendChild(panelStyle);

    panel = buildPanel();
    panelShadow.appendChild(panel);

    // 2. Create Button Shadow Host
    const buttonHost = document.createElement('div');
    buttonHost.setAttribute('id', 'dfb-button-host');

    const buttonShadow = buttonHost.attachShadow({ mode: 'open' });
    const buttonStyle = document.createElement('style');
    buttonShadow.appendChild(buttonStyle);

    const btn = buildButton();
    buttonShadow.appendChild(btn);

    // Fetch and inject CSS to both components
    fetch(chrome.runtime.getURL('styles.css'))
      .then(response => response.text())
      .then(css => {
        panelStyle.textContent = css;
        buttonStyle.textContent = css;
      })
      .catch(err => {
        console.error('[Drive File Button] Failed to load stylesheet:', err);
      });

    // 3. Poll for profile button to insert the toggle button next to it
    let attempts = 0;
    function tryInjectButton() {
      const profileBtn = document.querySelector('a[href*="SignOutOptions"]') || 
                         document.querySelector('[aria-label*="Google Account"]') || 
                         document.querySelector('[aria-label*="Google account"]') ||
                         document.querySelector('.gb_A') || 
                         document.querySelector('.gb_d') ||
                         document.querySelector('[role="banner"] img') ||
                         document.querySelector('header img');
      if (profileBtn && profileBtn.parentElement) {
        let target = profileBtn;
        if (profileBtn.parentElement.tagName === 'DIV' && profileBtn.parentElement.childElementCount === 1) {
          target = profileBtn.parentElement;
        }
        if (target.parentElement) {
          target.parentElement.insertBefore(buttonHost, target);
          btn.classList.add('dfb-native-btn');
          return;
        }
      }
      attempts++;
      if (attempts < 30) {
        setTimeout(tryInjectButton, 500);
      } else {
        // Fallback: append to body as a fixed overlay button
        document.body.appendChild(buttonHost);
        btn.classList.add('dfb-fixed-btn');
      }
    }

    tryInjectButton();
  }

  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init);
  }
})();
