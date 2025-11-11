function msToHMS(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(ss)}`;
}

(async function init() {
  const params = new URLSearchParams(location.search);
  const base = params.get('d') || '';
  const blockedUrl = params.get('url') || '';
  document.getElementById('domain').textContent = base || new URL(blockedUrl).hostname;

  const data = await browser.runtime.sendMessage({ type: 'wt_get_blocked_domains' });
  const info = data?.[base];
  if (info) {
    document.getElementById('used').textContent = msToHMS(info.usedMs || 0);
    document.getElementById('limit').textContent = msToHMS(info.limitMs || 0);
  }
})();
