// Content script: engagement signals + instant blocking + usage toasts
(function () {
  const state = {
    visible: !document.hidden,
    focused: document.hasFocus(),
    lastActivityTs: Date.now(),
    hasMedia: false,
  };

  let pingInterval = null;
  let mediaInterval = null;
  let blockInterval = null;
  let blockTriggered = false;

  function updateActivity() {
    state.lastActivityTs = Date.now();
  }

  function scanMedia() {
    let playing = false;
    document.querySelectorAll('video,audio').forEach((el) => {
      try {
        const isPlaying = !el.paused && !el.ended && el.currentTime > 0;
        if (isPlaying) playing = true;
      } catch (_) {}
    });
    state.hasMedia = playing;
  }

  function handleVisibilityChange() {
    state.visible = !document.hidden;
  }

  function handleFocus() {
    state.focused = true;
    updateActivity();
  }

  function handleBlur() {
    state.focused = false;
  }

  function ensureStyles() {
    if (document.getElementById('wt-toast-style')) return;
    const style = document.createElement('style');
    style.id = 'wt-toast-style';
    style.textContent = `
      .wt-toast { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647; background: rgba(10,16,32,0.9); color: #e7eefc; border: 1px solid #1f2a44; padding: 10px 16px; border-radius: 999px; box-shadow: 0 10px 30px rgba(0,0,0,0.35); font-family: Inter, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; font-size: 13px; opacity: 0; transition: opacity 200ms ease, transform 200ms ease; pointer-events: none; }
      .wt-toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
      .wt-toast.hide { opacity: 0; transform: translateX(-50%) translateY(-6px); }
    `;
    document.documentElement.appendChild(style);
  }

  function showToast(message) {
    try {
      ensureStyles();
      const t = document.createElement('div');
      t.className = 'wt-toast';
      t.textContent = message;
      document.documentElement.appendChild(t);
      // force reflow
      void t.offsetWidth;
      t.classList.add('show');
      setTimeout(() => {
        t.classList.add('hide');
        setTimeout(() => t.remove(), 300);
      }, 2600);
    } catch (_) {}
  }

  async function checkBlock() {
    if (blockTriggered) return;
    try {
      const host = new URL(location.href).hostname.toLowerCase();
      const blocked = await browser.runtime.sendMessage({ type: 'wt_get_blocked_domains' });
      if (blocked && typeof blocked === 'object') {
        for (const base of Object.keys(blocked)) {
          const info = blocked[base];
          if (!info || !info.blocked) continue;
          const match = host === base || host.endsWith('.' + base.toLowerCase());
          if (match) {
            blockTriggered = true;
            const redirectUrl = browser.runtime.getURL(`pages/blocked/index.html?d=${encodeURIComponent(base)}&url=${encodeURIComponent(location.href)}`);
            location.replace(redirectUrl);
            return;
          }
        }
      }
    } catch (_) {}
  }

  
  function start() {
    ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'wheel'].forEach((ev) => {
      window.addEventListener(ev, updateActivity, { passive: true });
    });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);

    if (mediaInterval) clearInterval(mediaInterval);
    mediaInterval = setInterval(scanMedia, 2000);

    if (pingInterval) clearInterval(pingInterval);
    pingInterval = setInterval(() => {
      try {
        browser.runtime.sendMessage({
          type: 'wt_ping',
          url: location.href,
          visible: state.visible,
          focused: state.focused,
          lastActivityTs: state.lastActivityTs,
          hasMedia: state.hasMedia,
        });
      } catch (_) {}
    }, 5000);

    if (blockInterval) clearInterval(blockInterval);
    blockInterval = setInterval(checkBlock, 1500);

    
    // Initial kick
    scanMedia();
    checkBlock();
  }

  // Listen for background-driven actions (future-proof)
  browser.runtime.onMessage.addListener((msg) => {
    try {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'wt_notice' && msg.text) {
        showToast(msg.text);
      }
      if (msg.type === 'wt_block_now' && msg.base) {
        if (!blockTriggered) {
          blockTriggered = true;
          const redirectUrl = browser.runtime.getURL(`pages/blocked/index.html?d=${encodeURIComponent(msg.base)}&url=${encodeURIComponent(location.href)}`);
          location.replace(redirectUrl);
        }
      }
    } catch (_) {}
  });

  start();
})();
