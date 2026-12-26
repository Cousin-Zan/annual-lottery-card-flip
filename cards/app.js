/* ===========================================================
   年会抽奖 · 幸运翻牌
   每轮 9 张卡：一等奖 1 / 二等奖 3 / 三等奖 5
   =========================================================== */
const $ = (id) => document.getElementById(id);
const API_BASE = new URLSearchParams(location.search).get('api') || '';

let participants = [];   // 本轮 9 位幸运儿
let cardRound = null;    // { roundNo, assigned, flipped, revealed, createdAt }
let winners = [];
let eligibleLeft = 0;
let confirmResolver = null;
let toastTimer = null;
let revealTimer = null;

const TIERS = {
  first:  { key: 'first',  name: '一等奖', color: 'gold',   medal: '🥇' },
  second: { key: 'second', name: '二等奖', color: 'silver', medal: '🥈' },
  third:  { key: 'third',  name: '三等奖', color: 'bronze', medal: '🥉' },
};
const TIER_COLOR_CLASSES = ['wa-gold', 'wa-silver', 'wa-bronze', 'wa-red', 'wa-teal', 'wa-blue', 'wa-purple', 'wa-pink', 'wa-orange', 'wa-lime'];

/* ---------- API ---------- */
async function api(path, options = {}) {
  const opts = { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } };
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, opts);
  } catch (e) {
    throw new Error('无法连接后端，请先启动 Python 服务');
  }
  let data;
  try { data = await res.json(); } catch (e) { throw new Error('后端返回格式错误'); }
  if (!data.ok) throw new Error(data.error || '请求失败');
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

/* ---------- 工具 ---------- */
function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}
function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/* ---------- 状态与渲染 ---------- */
async function loadState() {
  const [state, win, cards] = await Promise.all([
    api('/api/state'), api('/api/winners'), api('/api/cards/state'),
  ]);
  winners = win.winners;
  cardRound = cards.round;
  participants = cards.people || [];
  $('statTotal').textContent = state.total;
  $('statWon').textContent = state.won;
  eligibleLeft = state.remaining != null ? state.remaining : state.left;
  $('statLeft').textContent = eligibleLeft;
  $('demoBanner').hidden = !state.demo;
  renderPrizeLegend(state.awards || []);
  renderCards();
  renderWinners();
  updateButtons();
}

function renderPrizeLegend(awards) {
  const prize = (name) => {
    const a = awards.find((x) => x.name === name);
    return a && a.prize ? a.prize : '奖品未填写';
  };
  $('prizeFirst').textContent = prize('一等奖');
  $('prizeSecond').textContent = prize('二等奖');
  $('prizeThird').textContent = prize('三等奖');
}

/* ---------- 奖项礼品设置 ---------- */
async function openPrizes() {
  const data = await api('/api/awards');
  const prize = (name) => {
    const a = (data.awards || []).find((x) => x.name === name);
    return a ? (a.prize || '') : '';
  };
  $('prizeFirstInput').value = prize('一等奖');
  $('prizeSecondInput').value = prize('二等奖');
  $('prizeThirdInput').value = prize('三等奖');
  $('prizesModal').hidden = false;
}

function syncCurrentPrizes(awards) {
  if (!cardRound || !cardRound.revealed) return;
  cardRound.revealed.forEach((mark, i) => {
    if (!mark) return;
    const a = awards.find((x) => x.name === mark.name);
    mark.prize = a ? (a.prize || '') : '';
    const slot = document.querySelector(`.card-slot[data-index="${i}"]`);
    const el = slot && slot.querySelector('.front-prize');
    if (el) el.textContent = mark.prize;
  });
  fitCardText();
}

async function savePrizes() {
  const prizes = {
    '一等奖': $('prizeFirstInput').value.trim(),
    '二等奖': $('prizeSecondInput').value.trim(),
    '三等奖': $('prizeThirdInput').value.trim(),
  };
  try {
    const data = await post('/api/cards/prizes', { prizes });
    renderPrizeLegend(data.awards);
    syncCurrentPrizes(data.awards);
    $('prizesModal').hidden = true;
    toast('礼品设置已保存');
  } catch (err) {
    toast('保存失败：' + err.message);
  }
}

function applyCardLayout() {
  const grid = $('cardGrid');
  const compute = () => {
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 10;
    const availW = grid.clientWidth - 2 * gap;
    const availH = grid.clientHeight - 2 * gap;
    if (availW <= 0 || availH <= 0) return;
    const ratio = 0.74; // 卡片宽高比
    let w = availW / 3;
    let h = w / ratio;
    if (h * 3 > availH) { h = availH / 3; w = h * ratio; }
    grid.style.setProperty('--card-w', Math.floor(w) + 'px');
    grid.style.setProperty('--card-h', Math.floor(h) + 'px');
    fitCardText();
  };
  compute();
  requestAnimationFrame(compute);
}

// 姓名 / 部门 / 奖品字数不定，自动缩小到卡片宽度以内，完整显示不截断
function fitCardText() {
  document.querySelectorAll('.card-slot.flipped').forEach((slot) => {
    const front = slot.querySelector('.card-front');
    const avail = front.clientWidth * 0.92;
    if (!avail) return;
    ['.front-prize', '.front-name', '.front-no', '.front-dept'].forEach((sel) => {
      const el = front.querySelector(sel);
      if (!el || !el.textContent.trim()) return;
      el.style.fontSize = '';
      let size = parseFloat(getComputedStyle(el).fontSize) || 14;
      let guard = 0;
      while (el.scrollWidth > avail && size > 7 && guard++ < 80) {
        size -= 1;
        el.style.fontSize = size + 'px';
      }
    });
  });
}
window.addEventListener('resize', () => {
  if (cardRound && cardRound.assigned && cardRound.assigned.length) applyCardLayout();
});

function frontHtml(tier, person, mark) {
  const t = tier || TIERS.third;
  return `
    <div class="card-shine"></div>
    <div class="front-medal">${t.medal}</div>
    <div class="front-tier">${t.name}</div>
    <div class="front-prize">${escapeHtml(mark && mark.prize ? mark.prize : '')}</div>
    <div class="front-name">${escapeHtml(person && person.name ? person.name : '???')}</div>
    <div class="front-no">${escapeHtml(person && person.workNo ? person.workNo : '')}</div>
    <div class="front-dept">${escapeHtml(person && person.dept ? person.dept : '')}</div>`;
}

function renderCards(animate = false) {
  const grid = $('cardGrid');
  grid.innerHTML = '';
  grid.classList.remove('dealing');
  const hasRound = !!(cardRound && cardRound.assigned && cardRound.assigned.length);
  $('emptyState').hidden = hasRound;
  if (!hasRound) {
    $('stageCount').textContent = '0 / 9';
    return;
  }
  applyCardLayout();
  cardRound.assigned.forEach((workNo, i) => {
    const person = participants[i] || {};
    const flipped = !!cardRound.flipped[i];
    const mark = flipped ? cardRound.revealed[i] : null;
    const tier = mark ? TIERS[mark.tier] : null;
    const slot = document.createElement('div');
    slot.className = 'card-slot' + (flipped ? ' flipped' : '');
    slot.dataset.index = i;
    slot.innerHTML = `
      <div class="card-inner">
        <div class="card-face card-back">
          <div class="back-frame">
            <div class="back-emblem">✦</div>
            <div class="back-title">LUCKY</div>
            <div class="back-sub">2026 年会抽奖</div>
          </div>
        </div>
        <div class="card-face card-front ${tier ? 'tier-' + tier.color : ''}">${frontHtml(tier, person, mark)}</div>
      </div>`;
    if (!flipped) slot.addEventListener('click', onCardClick);
    if (animate) slot.style.setProperty('--i', i);
    grid.appendChild(slot);
  });
  if (animate) {
    grid.classList.add('dealing');
    setTimeout(() => grid.classList.remove('dealing'), 9 * 90 + 700);
  }
  $('stageCount').textContent = `${cardRound.flipped.filter(Boolean).length} / ${cardRound.assigned.length}`;
  fitCardText();
}

function updateButtons() {
  const pending = cardRound && cardRound.flipped
    ? cardRound.flipped.filter((v) => !v).length : 0;
  const busy = $('btnDraw').dataset.busy === '1';
  $('btnDraw').disabled = busy || pending > 0;
  $('btnDraw').title = pending > 0 ? `请先翻完当前轮次剩余的 ${pending} 张卡片` : '';
}

function renderWinners() {
  const list = $('winnerList');
  list.innerHTML = '';
  $('winnerCount').textContent = winners.length;
  $('winnerEmpty').hidden = winners.length > 0;
  const usedColors = new Set();
  const colorMap = new Map();
  [...new Set(winners.map((w) => w.award).filter(Boolean))].forEach((name) => {
    const fixed = { '一等奖': 'wa-gold', '二等奖': 'wa-silver', '三等奖': 'wa-bronze' }[name];
    const cls = (fixed && !usedColors.has(fixed))
      ? fixed
      : (TIER_COLOR_CLASSES.find((c) => !usedColors.has(c)) || 'wa-red');
    colorMap.set(name, cls);
    usedColors.add(cls);
  });
  winners.forEach((w) => {
    const li = document.createElement('li');
    li.className = 'winner-item';
    li.innerHTML = `
      <div class="winner-avatar">${escapeHtml((w.name || '?').charAt(0))}</div>
      <div class="winner-info">
        <div class="winner-name">${escapeHtml(w.name)}</div>
        <div class="winner-meta">${w.award ? `<span class="winner-award ${colorMap.get(w.award) || 'wa-gold'}">${escapeHtml(w.award)}</span>` : ''}${w.workNo ? escapeHtml(w.workNo) + ' · ' : ''}${escapeHtml(w.dept || '未分组')} · 第 ${w.round} 轮 · 第 ${w.card} 张卡</div>
      </div>
      <div class="winner-time">${fmtTime(w.wonAt)}</div>`;
    list.appendChild(li);
  });
}

/* ---------- 中央展示 ---------- */
function showReveal(winner) {
  const tier = TIERS[winner.tier && winner.tier.key]
    || Object.values(TIERS).find((t) => t.name === winner.award) || TIERS.third;
  const card = $('revealCard');
  $('reveal').dataset.tier = tier.color;
  card.className = 'reveal-card tier-' + tier.color;
  $('revealLabel').textContent = `${tier.medal} 恭喜获得${tier.name} 🎉`;
  $('revealAward').textContent = winner.prize ? `奖品：${winner.prize}` : (winner.award || '');
  $('revealName').textContent = winner.name;
  $('revealDept').textContent = winner.dept || '未分组';
  $('revealMeta').textContent = `${winner.workNo ? '工号 ' + winner.workNo + ' · ' : ''}第 ${winner.round} 轮 · 第 ${winner.card} 张卡`;
  $('reveal').hidden = false;
  card.style.animation = 'none';
  void card.offsetWidth;
  card.style.animation = '';
  clearTimeout(revealTimer);
  revealTimer = setTimeout(hideReveal, 3000);
}
function hideReveal() { $('reveal').hidden = true; }
$('reveal').addEventListener('click', hideReveal);

/* ---------- 音效（Web Audio 实时合成） ---------- */
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(freq, at, dur, vol, type = 'sine') {
  const ctx = getAudioCtx();
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(vol, at + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(ctx.destination);
  o.start(at); o.stop(at + dur + 0.02);
}
function playShuffleSound() {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime;
    for (let i = 0; i < 14; i++) tone(320 + i * 34, now + i * 0.115, 0.09, 0.05, 'triangle');
    tone(880, now + 1.55, 0.5, 0.075, 'sine');
    tone(1320, now + 1.62, 0.45, 0.05, 'sine');
  } catch (e) { console.warn('洗牌音效不可用：', e); }
}
function playFlipSound() {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * 0.16);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(2600, now + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.12, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(now);
  } catch (e) { console.warn('翻牌音效不可用：', e); }
}
function playWinSound(tier) {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime + 0.35;
    const notes = tier && tier.key === 'first' ? [523, 659, 784, 1047]
      : tier && tier.key === 'second' ? [523, 659, 784] : [523, 659];
    notes.forEach((f, i) => tone(f, now + i * 0.11, 0.42, 0.09, 'triangle'));
  } catch (e) { console.warn('中奖音效不可用：', e); }
}

/* ---------- 彩带（颜色随奖等变化） ---------- */
const CONFETTI_COLORS = {
  gold:   ['#ffd166', '#fff0ad', '#ffbe3c', '#fff8dc', '#e9a72f'],
  silver: ['#e6edf7', '#ffffff', '#cbd9e8', '#dce8f8', '#a9bacd'],
  bronze: ['#f3b87e', '#ffd0a6', '#d98a4a', '#ffe6cc', '#c27a3c'],
};
function burstConfetti(slot, tierColor) {
  const rect = slot.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const colors = CONFETTI_COLORS[tierColor] || CONFETTI_COLORS.gold;
  const layer = $('confettiLayer');
  for (let i = 0; i < 30; i++) {
    const c = document.createElement('span');
    c.className = 'confetti';
    c.style.left = x + 'px';
    c.style.top = y + 'px';
    c.style.background = colors[i % colors.length];
    c.style.setProperty('--cx', `${(Math.random() - 0.5) * 320}px`);
    c.style.setProperty('--cy', `${70 + Math.random() * 260}px`);
    c.style.setProperty('--cr', `${(Math.random() - 0.5) * 900}deg`);
    c.style.animationDelay = `${Math.random() * 0.12}s`;
    layer.appendChild(c);
    setTimeout(() => c.remove(), 1500);
  }
}

/* ---------- 抽奖核心 ---------- */
async function onDraw() {
  $('btnDraw').dataset.busy = '1';
  updateButtons();
  hideReveal();
  const started = Date.now();
  const stage = $('shuffleStage');
  stage.innerHTML = Array.from({ length: 9 }, (_, i) => `<div class="shuffle-card" style="--i:${i}"></div>`).join('');
  $('shuffleSub').textContent = `第 ${(cardRound ? cardRound.roundNo : 0) + 1} 轮 · 正在抽出 9 位幸运儿`;
  const progress = $('shuffleOverlay').querySelector('.shuffle-progress i');
  progress.style.animation = 'none';
  void progress.offsetWidth;
  progress.style.animation = '';
  $('shuffleOverlay').hidden = false;
  $('cardGrid').innerHTML = '';
  $('cardGrid').classList.add('busy');
  $('emptyState').hidden = true;
  $('stageCount').textContent = '洗牌中…';
  playShuffleSound();
  try {
    const data = await post('/api/cards/draw', {});
    const wait = Math.max(0, 1900 - (Date.now() - started));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    cardRound = data.round;
    participants = data.people;
    eligibleLeft = data.remaining;
    $('statLeft').textContent = eligibleLeft;
    renderCards(true);
    toast(`第 ${cardRound.roundNo} 轮洗牌完成，9 张幸运卡已就位，开始翻牌！`);
  } catch (e) {
    console.error(e);
    toast('洗牌失败：' + e.message);
    await loadState().catch(() => {});
  } finally {
    $('shuffleOverlay').hidden = true;
    delete $('btnDraw').dataset.busy;
    setTimeout(() => $('cardGrid').classList.remove('busy'), 9 * 90 + 650);
    updateButtons();
  }
}

function applyFlip(slot, data) {
  const person = participants[Number(slot.dataset.index)] || {};
  const tier = TIERS[data.tier && data.tier.key] || data.tier || TIERS.third;
  const mark = data.round.revealed[Number(slot.dataset.index)];
  slot.querySelector('.card-front').className = 'card-face card-front tier-' + tier.color;
  slot.querySelector('.card-front').innerHTML = frontHtml(tier, person, mark);
  slot.classList.add('flipped');
  slot.removeEventListener('click', onCardClick);
  fitCardText();
}

async function onCardClick(e) {
  const slot = e.currentTarget;
  const idx = Number(slot.dataset.index);
  if (!cardRound || cardRound.flipped[idx] || slot.dataset.busy === '1') return;
  slot.dataset.busy = '1';
  playFlipSound();
  try {
    const data = await post('/api/cards/flip', { index: idx });
    cardRound.flipped = data.flipped;
    cardRound.revealed = data.round.revealed;
    setTimeout(() => {
      applyFlip(slot, data);
      burstConfetti(slot, data.tier && data.tier.color);
      showReveal(data.winner);
      playWinSound(data.tier);
      delete slot.dataset.busy;
    }, 260);
    winners = (await api('/api/winners')).winners;
    renderWinners();
    $('statWon').textContent = winners.length;
    $('stageCount').textContent = `${cardRound.flipped.filter(Boolean).length} / ${cardRound.assigned.length}`;
    updateButtons();
  } catch (err) {
    console.error(err);
    toast('翻牌失败：' + err.message);
    delete slot.dataset.busy;
  }
}

/* ---------- 名单管理 ---------- */
function parseRoster(text) {
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const seen = new Set();
  const list = [];
  lines.forEach((line) => {
    const parts = line.split(/[,，\t]+|\s{2,}/).map((s) => s.trim()).filter(Boolean);
    let workNo = '';
    let name = '';
    let dept = '未分组';
    if (parts.length >= 3) {
      workNo = parts[0]; name = parts[1]; dept = parts[2] || '未分组';
    } else {
      name = parts[0] || ''; dept = parts[1] || '未分组';
    }
    if (/^(工号|员工工号|编号|no\.?|id|employee\s*id)$/i.test(workNo)) return;
    if (/^(姓名|名字|name|员工姓名)$/i.test(name)) return;
    if (!name && !workNo) return;
    if (!name) name = workNo;
    const key = workNo || ('N:' + name + '|' + dept);
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ workNo, name, dept });
  });
  return list;
}
function updateRosterPreview() {
  const list = parseRoster($('rosterText').value);
  $('rosterPreview').textContent = list.length
    ? `已解析 ${list.length} 人，例如：${list.slice(0, 3).map((p) => `${p.workNo ? p.workNo + ' ' : ''}${p.name}（${p.dept}）`).join('、')}${list.length > 3 ? ' …' : ''}`
    : '';
}
async function openRoster() {
  const state = await api('/api/state');
  $('rosterCount').textContent = state.total;
  $('rosterPreview').textContent = '';
  $('rosterModal').hidden = false;
  try {
    const files = await api('/api/local-files');
    $('localFileInfo').textContent = `中奖 ${files.winners} 人 · 日志 ${files.logLines} 条`;
  } catch (e) {
    $('localFileInfo').textContent = '';
  }
}
function askConfirm(title, text) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmModal').hidden = false;
  return new Promise((resolve) => { confirmResolver = resolve; });
}
function resolveConfirm(value) {
  $('confirmModal').hidden = true;
  const r = confirmResolver;
  confirmResolver = null;
  if (r) r(value);
}

/* ---------- 事件绑定 ---------- */
$('btnDraw').addEventListener('click', onDraw);
$('btnPrizes').addEventListener('click', () => openPrizes().catch((e) => toast(e.message)));
$('btnSavePrizes').addEventListener('click', savePrizes);
$('btnRoster').addEventListener('click', () => openRoster().catch((e) => toast(e.message)));
$('bannerImport').addEventListener('click', () => openRoster().catch((e) => toast(e.message)));
$('rosterText').addEventListener('input', updateRosterPreview);
$('rosterFile').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    $('rosterText').value = await file.text();
    updateRosterPreview();
  } catch (err) { toast('读取文件失败：' + err.message); }
});
$('btnImportRoster').addEventListener('click', async () => {
  const text = $('rosterText').value.trim();
  if (!text) { toast('请先粘贴名单或上传文件'); return; }
  const list = parseRoster(text);
  if (!list.length) { toast('未解析到有效人员'); return; }
  const ok = await askConfirm('导入名单', '将覆盖数据库中现有名单，并清空全部中奖记录与当前轮次。确定继续吗？');
  if (!ok) return;
  try {
    const data = await post('/api/roster/import', { people: list });
    await loadState();
    $('rosterModal').hidden = true;
    $('rosterText').value = '';
    $('rosterFile').value = '';
    hideReveal();
    toast(`已导入 ${data.count} 人，可以开始抽奖`);
  } catch (err) { toast('导入失败：' + err.message); }
});
$('btnDemoRoster').addEventListener('click', async () => {
  const ok = await askConfirm('生成演示名单', '将生成 2000 人演示名单，并覆盖现有名单、中奖记录和当前轮次。确定继续吗？');
  if (!ok) return;
  try {
    await post('/api/roster/demo');
    await loadState();
    $('rosterModal').hidden = true;
    hideReveal();
    toast('已生成 2000 人演示名单');
  } catch (err) { toast('生成失败：' + err.message); }
});
$('btnClear').addEventListener('click', async () => {
  if (!winners.length && !cardRound) { toast('当前没有中奖记录'); return; }
  const ok = await askConfirm('清空中奖记录', `将清空 ${winners.length} 条中奖记录与当前轮次，所有人重新进入抽奖池。人员名单保留。确定继续吗？`);
  if (!ok) return;
  try {
    await post('/api/clear');
    await loadState();
    hideReveal();
    toast('已清空，所有人重新进入抽奖池');
  } catch (err) { toast('清空失败：' + err.message); }
});

/* ---------- 背景音乐 ---------- */
const bgm = $('bgm');
bgm.volume = 0.25;
function setMusicUI(playing) {
  $('btnMusic').classList.toggle('playing', playing);
  $('btnMusic').setAttribute('aria-pressed', String(playing));
  const label = playing ? '暂停音乐' : '播放音乐';
  $('btnMusic').setAttribute('aria-label', label);
  $('btnMusic').title = label;
  $('musicIcon').textContent = playing ? '♪' : '♫';
  $('musicText').textContent = label;
}
bgm.addEventListener('play', () => setMusicUI(true));
bgm.addEventListener('pause', () => setMusicUI(false));
bgm.addEventListener('error', () => toast('音乐文件加载失败，请确认 Bingo.mp3 存在'));
$('btnMusic').addEventListener('click', async () => {
  if (!bgm.paused) { bgm.pause(); return; }
  try { await bgm.play(); } catch (e) { toast('音乐播放失败：' + e.message); }
});

$('confirmOk').addEventListener('click', () => resolveConfirm(true));
$('confirmCancel').addEventListener('click', () => resolveConfirm(false));
document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => { $(btn.dataset.close).hidden = true; });
});
document.querySelectorAll('.modal').forEach((modal) => {
  modal.addEventListener('click', (e) => {
    if (e.target === modal && modal.id !== 'confirmModal') modal.hidden = true;
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('rosterModal').hidden = true;
    $('prizesModal').hidden = true;
    if (confirmResolver) resolveConfirm(false);
  }
});

/* ---------- 初始化 ---------- */
async function init() {
  try {
    await loadState();
    if (Number($('statTotal').textContent || 0) === 0) {
      await post('/api/roster/demo');
      await loadState();
    }
  } catch (err) {
    console.error(err);
    toast(err.message);
  }
}
init();
