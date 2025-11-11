async function send(msg) {
  return await browser.runtime.sendMessage(msg);
}

async function loadSettings() {
  const s = await send({ type: 'wt_get_settings' });
  document.getElementById('idleTimeoutSec').value = s?.idleTimeoutSec ?? 60;
  document.getElementById('trackPassive').checked = !!(s?.trackPassive ?? true);
  document.getElementById('includeBackgroundMedia').checked = !!(s?.includeBackgroundMedia ?? true);
}

async function saveSettings() {
  const idleTimeoutSec = Number(document.getElementById('idleTimeoutSec').value) || 60;
  const trackPassive = document.getElementById('trackPassive').checked;
  const includeBackgroundMedia = document.getElementById('includeBackgroundMedia').checked;
  const resp = await send({ type: 'wt_set_settings', payload: { idleTimeoutSec, trackPassive, includeBackgroundMedia } });
  if (resp?.ok) {
    alert('Saved');
  }
}

document.getElementById('save').addEventListener('click', saveSettings);

loadSettings();
