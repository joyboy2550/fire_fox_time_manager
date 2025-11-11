function msToHMS(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(ss)}`;
}

async function send(msg) {
  return await browser.runtime.sendMessage(msg);
}

function drawBarChart(canvas, labels, values, { color = '#93c5fd' } = {}) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0,0,W,H);
  const max = Math.max(1, ...values);
  const pad = 28; const gap = 10;
  const count = values.length;
  const barW = Math.max(6, (W - pad*2 - gap*(count-1)) / Math.max(count,1));
  ctx.font = '12px Inter, sans-serif';
  ctx.fillStyle = '#a3b4d6';
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText(msToHMS(max), pad - 4, pad);
  ctx.fillText('0', pad - 4, H - pad);
  // axis
  ctx.strokeStyle = '#1f2a44'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, H - pad); ctx.lineTo(W - pad, H - pad); ctx.stroke();
  // bars
  let x = pad;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  labels.forEach((lb, i) => {
    const v = values[i];
    const h = Math.round(((H - pad*2) * v) / max);
    ctx.fillStyle = color;
    ctx.fillRect(x, H - pad - h, barW, h);
    ctx.fillStyle = '#a3b4d6';
    const label = lb.length > 12 ? lb.slice(0,10) + '…' : lb;
    ctx.fillText(label, x + barW/2, H - pad + 4);
    x += barW + gap;
  });
}

function drawPieChart(canvas, labels, values, colors = ['#5eead4', '#93c5fd', '#fca5a5', '#fde68a', '#c4b5fd']) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0,0,W,H);
  const cx = W/2, cy = H/2; const r = Math.min(W,H)/2 - 20;
  const total = values.reduce((a,b)=>a+b,0) || 1;
  let start = -Math.PI/2;
  values.forEach((v, i) => {
    const ang = (v/total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, start+ang);
    ctx.closePath();
    ctx.fillStyle = colors[i % colors.length];
    ctx.fill();
    start += ang;
  });
  // legend
  ctx.font = '12px Inter, sans-serif';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  let ly = 12;
  labels.forEach((l,i)=>{
    ctx.fillStyle = colors[i % colors.length];
    ctx.fillRect(10, ly-6, 10, 10);
    ctx.fillStyle = '#a3b4d6';
    ctx.fillText(l + ` (${msToHMS(values[i])})`, 26, ly);
    ly += 16;
  });
}

function drawLineChart(canvas, labels, values, { color = '#5eead4' } = {}) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0,0,W,H);
  const pad = 28;
  const max = Math.max(1, ...values);
  // axes
  ctx.strokeStyle = '#1f2a44'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, H - pad); ctx.lineTo(W - pad, H - pad); ctx.stroke();
  // line
  ctx.strokeStyle = color; ctx.lineWidth = 2;
  const n = values.length;
  const step = (W - pad*2) / Math.max(n-1, 1);
  ctx.beginPath();
  values.forEach((v,i)=>{
    const x = pad + step*i;
    const y = H - pad - ((H - pad*2) * v)/max;
    if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
  });
  ctx.stroke();
  // labels
  ctx.font = '12px Inter, sans-serif'; ctx.fillStyle = '#a3b4d6';
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  labels.forEach((l,i)=>{
    const x = pad + step*i;
    const label = l.slice(5); // MM-DD
    ctx.fillText(label, x, H - pad + 4);
  });
}

async function load() {
  const usage = await send({ type: 'wt_get_usage_today' });
  const limits = await send({ type: 'wt_get_limits' });

  const total = (usage?.totals?.activeMs || 0) + (usage?.totals?.passiveMs || 0);
  document.getElementById('today-total').textContent = msToHMS(total);
  document.getElementById('today-active').textContent = msToHMS(usage?.totals?.activeMs || 0);
  document.getElementById('today-passive').textContent = msToHMS(usage?.totals?.passiveMs || 0);

  // Top sites bar chart
  const domains = Object.entries(usage?.domains || {}).map(([d,v])=>({
    domain: d,
    total: (v.activeMs||0)+(v.passiveMs||0),
    active: v.activeMs||0,
    passive: v.passiveMs||0,
  })).sort((a,b)=>b.total-a.total).slice(0,8);
  const topLabels = domains.map(d=>d.domain);
  const topValues = domains.map(d=>d.total);
  drawBarChart(document.getElementById('chart-top'), topLabels, topValues, { color: '#93c5fd' });

  // Active vs Passive pie
  drawPieChart(document.getElementById('chart-ap'), ['Active','Passive'], [usage?.totals?.activeMs||0, usage?.totals?.passiveMs||0]);

  // History trend
  const hist = await send({ type: 'wt_get_history', limit: 14 });
  const entries = Object.entries(hist || {}).sort(([a],[b]) => a.localeCompare(b));
  const trendLabels = entries.map(([d])=>d);
  const trendValues = entries.map(([,u])=> (u?.totals?.activeMs||0) + (u?.totals?.passiveMs||0));
  drawLineChart(document.getElementById('chart-trend'), trendLabels, trendValues, { color: '#5eead4' });

  // Domains table
  const tbody = document.querySelector('#domain-table tbody');
  tbody.innerHTML = '';
  for (const d of Object.values(domains)) {
    const tr = document.createElement('tr');
    const limit = limits?.[d.domain] || Object.entries(limits || {}).find(([base]) => d.domain === base || d.domain.endsWith('.' + base))?.[1];
    const limitStr = limit ? `${limit.minutesPerDay}m/day` : '-';
    const usagePct = limit ? Math.min(100, Math.round((d.total / (limit.minutesPerDay*60_000)) * 100)) : 0;

    tr.innerHTML = `
      <td>${d.domain}</td>
      <td>${msToHMS(d.active)}</td>
      <td>${msToHMS(d.passive)}</td>
      <td>${msToHMS(d.total)}</td>
      <td>${limitStr}</td>
      <td>
        ${limit ? `<div style="width:120px; height:8px; background:#1f2a44; border-radius:4px; overflow:hidden;"><div style="width:${usagePct}%; height:100%; background:${usagePct>=100?'#f87171':'#5eead4'}"></div></div>` : '-'}
      </td>
      <td>
        <input type="number" min="1" placeholder="min" style="width:80px;" />
        <button class="btn set-limit">Set</button>
        <button class="btn danger remove-limit">Remove</button>
      </td>`;

    const [minInput, setBtn, delBtn] = tr.querySelectorAll('input,button');
    setBtn.addEventListener('click', async () => {
      const minutesPerDay = Number(minInput.value);
      if (!minutesPerDay || minutesPerDay <= 0) return;
      await send({ type: 'wt_set_limit', payload: { domain: d.domain, minutesPerDay } });
      await load();
    });
    delBtn.addEventListener('click', async () => {
      await send({ type: 'wt_remove_limit', payload: { domain: d.domain } });
      await load();
    });

    tbody.appendChild(tr);
  }
}

// Export / Import / Reset

document.addEventListener('click', (e) => {
  const t = e.target;
  if (t && t.id === 'export') {
    (async ()=>{
      const data = await send({ type: 'wt_export_data' });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `webtime-export-${new Date().toISOString().slice(0,10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    })();
  }
});

const importFile = document.getElementById('import-file');
importFile.addEventListener('change', async () => {
  const file = importFile.files[0];
  if (!file) return;
  const text = await file.text();
  try {
    const data = JSON.parse(text);
    const resp = await send({ type: 'wt_import_data', payload: data });
    if (resp?.ok) await load();
  } catch (e) {
    console.error('Invalid JSON', e);
  } finally {
    importFile.value = '';
  }
});

document.getElementById('reset').addEventListener('click', async () => {
  if (!confirm('Reset all data?')) return;
  const resp = await send({ type: 'wt_clear_data' });
  if (resp?.ok) await load();
});

load();
setInterval(load, 10000);
